// Web Mercator for the chart, with pure helpers for the view, the scales, and the degree scale.
//
// A view is { cx, cy, zoom }: the middle of the window in world units (0 to 1 around the world, 0 at
// 180 W and at the top, so cx may leave [0, 1) and means the same place a world further on) and a
// zoom, where the world is 256 * 2^zoom pixels wide. Longitudes that are not wrapped (a track that
// goes round the date line) are kept as they are, so a line is never cut at 180.

export const MIN_LAT = -72;
export const MAX_LAT = 78;
export const TILE = 256;
export const MAX_ZOOM = 13;
/** The circumference of the earth in km, as the server (6371 km radius) has it. */
export const EARTH_KM = 40030.17;
const LIMIT = 85.0511287798;
/** How far a place stays from a control, in pixels: the ring around a bottle, and a little. */
const CLEAR = 28;

export const rad = (degrees) => (degrees * Math.PI) / 180;
export const deg = (radians) => (radians * 180) / Math.PI;
export const clamp = (x, lo, hi) => Math.min(Math.max(x, lo), hi);

/** Longitude in [-180, 180). */
export function wrapLon(lon) {
  return ((((lon + 180) % 360) + 360) % 360) - 180;
}

export const worldX = (lon) => (lon + 180) / 360;

export function worldY(lat) {
  const s = Math.sin(rad(clamp(lat, -LIMIT, LIMIT)));
  return 0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI);
}

export const lonOfX = (x) => x * 360 - 180;
export const latOfY = (y) => deg(Math.atan(Math.sinh(Math.PI * (1 - 2 * y))));
export const sizeAt = (zoom) => TILE * 2 ** zoom;

/** The smallest zoom, at which 72 S to 78 N is as high as the window. */
export function minZoomFor(height) {
  return Math.log2(height / (TILE * (worldY(MIN_LAT) - worldY(MAX_LAT))));
}

export const viewAt = (lat, lon, zoom) => ({ cx: worldX(lon), cy: worldY(lat), zoom });

/**
 * The view kept inside the zoom limits and the latitudes, with cx in [0, 1). `sheet` is the height of
 * a panel that covers the bottom of the window from side to side: the limits are those of the window
 * above it.
 */
export function clampView(view, w, h, sheet = 0) {
  const zoom = clamp(view.zoom, minZoomFor(h - sheet), MAX_ZOOM);
  const half = h / 2 / sizeAt(zoom);
  const lo = worldY(MAX_LAT) + half;
  const hi = worldY(MIN_LAT) - half + sheet / sizeAt(zoom);
  const cy = lo > hi ? (lo + hi) / 2 : clamp(view.cy, lo, hi);
  return { cx: view.cx - Math.floor(view.cx), cy, zoom };
}

/** Where a place is in the window, in the copy of the world that is nearest to its middle. */
export function toScreen(view, w, h, lat, lon) {
  const size = sizeAt(view.zoom);
  let dx = worldX(lon) - view.cx;
  dx -= Math.round(dx);
  return [w / 2 + dx * size, h / 2 + (worldY(lat) - view.cy) * size];
}

/** The place at a point of the window: { lat, lon } with lon in [-180, 180). */
export function fromScreen(view, w, h, x, y) {
  const size = sizeAt(view.zoom);
  return {
    lat: latOfY(clamp(view.cy + (y - h / 2) / size, 0, 1)),
    lon: wrapLon(lonOfX(view.cx + (x - w / 2) / size)),
  };
}

/** The view with the place under (px, py) kept there at the new zoom. */
export function zoomAbout(view, w, h, px, py, zoom, sheet = 0) {
  const z = clamp(zoom, minZoomFor(h - sheet), MAX_ZOOM);
  const [s0, s1] = [sizeAt(view.zoom), sizeAt(z)];
  const wx = view.cx + (px - w / 2) / s0;
  const wy = view.cy + (py - h / 2) / s0;
  return clampView({ cx: wx - (px - w / 2) / s1, cy: wy - (py - h / 2) / s1, zoom: z }, w, h, sheet);
}

export function panPixels(view, w, h, dx, dy, sheet = 0) {
  const size = sizeAt(view.zoom);
  return clampView({ ...view, cx: view.cx - dx / size, cy: view.cy - dy / size }, w, h, sheet);
}

/**
 * The whole numbers k for which the copy of the world k places on from the first one has something
 * of [minX, maxX] (world units) in the window, `pad` pixels beyond it included.
 */
export function copiesFor(view, w, minX, maxX, pad = 0) {
  const size = sizeAt(view.zoom);
  const first = Math.ceil((-pad - w / 2) / size + view.cx - maxX) + 0;
  const last = Math.floor((w + pad - w / 2) / size + view.cx - minX);
  const out = [];
  for (let k = first; k <= last && out.length < 8; k++) out.push(k);
  return out;
}

/** The box { south, west, north, east } of places [[lat, lon]], going the short way round the date line. */
export function boxOf(points) {
  let [south, north] = [Infinity, -Infinity];
  let [west, east] = [Infinity, -Infinity];
  let last = null;
  for (const [lat, lon] of points) {
    let l = lon;
    if (last !== null) l = last + wrapLon(lon - last);
    last = l;
    south = Math.min(south, lat);
    north = Math.max(north, lat);
    west = Math.min(west, l);
    east = Math.max(east, l);
  }
  return { south, west, north, east };
}

/**
 * The view that shows a box (west <= east, not wrapped) in the part of the window that the insets
 * { top, right, bottom, left, sheet } leave free, with `padding` pixels around it.
 */
export function fitView(box, w, h, insets = {}, { padding = 32, maxZoom = 9 } = {}) {
  const { top = 0, right = 0, bottom = 0, left = 0, sheet = 0 } = insets;
  const availW = Math.max(w - left - right - 2 * padding, 40);
  const availH = Math.max(h - top - bottom - 2 * padding, 40);
  const boxW = (box.east - box.west) / 360;
  const boxH = worldY(box.south) - worldY(box.north);
  const fit = Math.min(boxW > 0 ? availW / (boxW * TILE) : Infinity, boxH > 0 ? availH / (boxH * TILE) : Infinity);
  const zoom = clamp(Number.isFinite(fit) ? Math.log2(fit) : maxZoom, minZoomFor(h - sheet), maxZoom);
  const size = sizeAt(zoom);
  const bx = (worldX(box.west) + worldX(box.east)) / 2;
  const by = (worldY(box.south) + worldY(box.north)) / 2;
  const [ax, ay] = [left + (w - left - right) / 2, top + (h - top - bottom) / 2];
  return clampView({ cx: bx - (ax - w / 2) / size, cy: by - (ay - h / 2) / size, zoom }, w, h, sheet);
}

/**
 * The view of `fitView` that also keeps places [[lat, lon], ...] out from under the `controls`
 * [{ x0, y0, x1, y1 }, ...] that stand in the free part: the closest one that does, with the room beside
 * or above some of them left empty, or the plain one when none does. The first place is in view also
 * when the box is too wide for the window.
 */
export function clearView(box, places, controls, w, h, insets = {}, options = {}) {
  const { right = 0, bottom = 0, left = 0, sheet = 0 } = insets;
  const beside = (c) => (c.x0 + c.x1 < w - right + left ? { left: Math.max(left, c.x1) } : { right: Math.max(right, w - c.x0) });
  const above = (c) => ({ bottom: Math.max(bottom, h - c.y0) });
  const tries = [{}, ...controls.map(beside), Object.assign({}, ...controls.map(beside)), ...controls.map(above)];
  const top = Math.min(...controls.map((c) => c.y0));
  if (controls.length) tries.push({ bottom: Math.max(bottom, h - top) });
  const isClear = (view) =>
    places.every(([lat, lon]) => {
      const [x, y] = toScreen(view, w, h, lat, lon);
      return controls.every((c) => x < c.x0 - CLEAR || x > c.x1 + CLEAR || y < c.y0 - CLEAR || y > c.y1 + CLEAR);
    });
  const hold = (view, free) => {
    if (!places.length) return view;
    const [x] = toScreen(view, w, h, ...places[0]);
    // a pixel more than what is asked for below, which rounding would miss
    const to = clamp(x, (free.left ?? 0) + CLEAR + 1, w - (free.right ?? 0) - CLEAR - 1);
    return to === x ? view : panPixels(view, w, h, to - x, 0, sheet);
  };
  const views = tries.map((t) => {
    const free = { ...insets, ...t };
    return hold(fitView(box, w, h, free, options), free);
  });
  return views.filter(isClear).sort((a, b) => b.zoom - a.zoom)[0] ?? views[0];
}

/** The view with (lat, lon) in the middle of the part of the window that the insets leave free. */
export function centerView(lat, lon, zoom, w, h, insets = {}) {
  const { top = 0, right = 0, bottom = 0, left = 0, sheet = 0 } = insets;
  const z = clamp(zoom, minZoomFor(h - sheet), MAX_ZOOM);
  const size = sizeAt(z);
  const [ax, ay] = [left + (w - left - right) / 2, top + (h - top - bottom) / 2];
  return clampView({ cx: worldX(lon) - (ax - w / 2) / size, cy: worldY(lat) - (ay - h / 2) / size, zoom: z }, w, h, sheet);
}

// ---- the scale of kilometers ----

/** Kilometers for a pixel at a latitude. */
export const kmPerPixel = (zoom, lat) => (EARTH_KM * Math.cos(rad(lat))) / sizeAt(zoom);

/** The longest round length (1, 2, or 5 times a power of ten) of at most `maxPx` pixels. */
export function niceScale(kmPerPx, maxPx = 120) {
  const limit = kmPerPx * maxPx;
  const power = 10 ** Math.floor(Math.log10(limit));
  let km = power;
  for (const m of [2, 5, 10]) if (power * m <= limit) km = power * m;
  const text = km >= 1 ? `${km.toLocaleString("en-US")} km` : `${Math.round(km * 1000)} m`;
  return { km, px: km / kmPerPx, text };
}

// ---- the scale of degrees ----

/** Steps of the scale in degrees, each a whole multiple of the one before: 1', 5', 10', 30', 1, ... */
export const STEPS = [1 / 60, 5 / 60, 10 / 60, 30 / 60, 1, 5, 10, 30, 90];

/**
 * The step of the black and white segments (at least `segment` pixels long) and the step of the
 * labels (a multiple of it, at least `label` pixels apart), for a number of pixels in a degree.
 */
export function chooseSteps(pxPerDegree, segment = 9, label = 72) {
  const seg = STEPS.find((s) => s * pxPerDegree >= segment) ?? STEPS[STEPS.length - 1];
  const text = STEPS.find((s) => s >= seg && s * pxPerDegree >= label) ?? STEPS[STEPS.length - 1];
  return { segment: seg, label: text };
}

/** The whole numbers i with i * step in [min, max], and one more at each end. */
export function stepRange(min, max, step) {
  return [Math.floor(min / step), Math.ceil(max / step)];
}

/** `41\u00b0N`, `71\u00b030'W`: the degrees of a latitude or a longitude. */
export function formatDegrees(value, axis) {
  let v = value;
  if (axis === "lon") {
    v = wrapLon(v);
    if (v === -180) v = 180;
  }
  const minutes = Math.round(Math.abs(v) * 60);
  const [d, m] = [Math.floor(minutes / 60), minutes % 60];
  const letter =
    minutes === 0 || (axis === "lon" && d === 180 && m === 0)
      ? ""
      : axis === "lat"
        ? v < 0
          ? "S"
          : "N"
        : v < 0
          ? "W"
          : "E";
  return `${d}\u00b0${m ? `${m}'` : ""}${letter}`;
}
