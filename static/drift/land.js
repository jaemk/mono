// The land of the chart: the files of map/, the paths of land and coast for a view, the pale band
// along the coast, and the names of seas. The drawing works on three canvases that the chart moves
// with CSS while the view changes: `sea` (the band, a small picture that is scaled up), `land` (land
// and coast), and `names`.

import { cornerOf, isBorderEdge, parseMap, tilesIn } from "./map.js";
import { clamp, copiesFor, latOfY, lonOfX, sizeAt, worldY, wrapLon } from "./projection.js";

export const COLORS = {
  land: "#EBDDB4",
  coast: "#6F6547",
  band: [207, 228, 236],
  names: "#4A5862",
  halo: "rgba(251, 251, 246, 0.85)",
};
/** The land of 1:50m is used from this zoom, and the tiles of 1:10m from the next. */
export const MID_ZOOM = 3.4;
export const TILE_ZOOM = 6;

export const coarseAt = (zoom) => (zoom < MID_ZOOM ? "land110" : "land50");
export const usesTiles = (zoom) => zoom >= TILE_ZOOM;

/** Whether an edge of a coarse ring lies along the edge of the world (180 degrees, or the poles). */
export function onFrame(xa, ya, xb, yb, scale) {
  return (xa === xb && Math.abs(xa) === 180 * scale) || (ya === yb && Math.abs(ya) === 90 * scale);
}

/** The rings of a map as world coordinates, with their boxes and the edges that are not coast. */
export function prepare(map, tile = null) {
  const out = [];
  for (const ring of map.rings) {
    const n = ring.xs.length;
    if (n < 3) continue;
    const [wx, wy, seam] = [new Float64Array(n), new Float64Array(n), new Uint8Array(n)];
    let any = false;
    let [x0, x1, y0, y1] = [Infinity, -Infinity, Infinity, -Infinity];
    for (let i = 0; i < n; i++) {
      wx[i] = (ring.xs[i] / map.scale + 180) / 360;
      wy[i] = worldY(ring.ys[i] / map.scale);
      const j = (i + 1) % n;
      const border = tile
        ? isBorderEdge(tile, ring.xs[i], ring.ys[i], ring.xs[j], ring.ys[j], map.scale)
        : onFrame(ring.xs[i], ring.ys[i], ring.xs[j], ring.ys[j], map.scale);
      if (border) {
        seam[i] = 1;
        any = true;
      }
      x0 = Math.min(x0, wx[i]);
      x1 = Math.max(x1, wx[i]);
      y0 = Math.min(y0, wy[i]);
      y1 = Math.max(y1, wy[i]);
    }
    out.push({ wx, wy, seam: any ? seam : null, box: [x0, x1, y0, y1] });
  }
  if (tile) dropSpikes(map, out);
  return out;
}

/** The mark of an edge along a tile's border that has no land beside it: neither coast nor seam. */
const SPIKE = 2;

/**
 * A tile is cut out of bigger shapes, which leaves edges along its border that go out and back
 * through water. Only where the edges there add up to a line that has land beside it is the edge a
 * seam (1 in `seam`); the others are marked 2 and are not drawn, except for the parts of them that
 * have land beside them, which a ring keeps in `spans` as [x1, y1, x2, y2] in world coordinates.
 */
function dropSpikes(map, out) {
  const lines = new Map();
  const rings = map.rings.filter((r) => r.xs.length >= 3);
  rings.forEach((ring, r) => {
    const n = ring.xs.length;
    for (let i = 0; i < n; i++) {
      if (!out[r].seam?.[i]) continue;
      const j = (i + 1) % n;
      const vertical = ring.xs[i] === ring.xs[j];
      const [a, b] = vertical ? [ring.ys[i], ring.ys[j]] : [ring.xs[i], ring.xs[j]];
      const key = vertical ? `x${ring.xs[i]}` : `y${ring.ys[i]}`;
      if (!lines.has(key)) lines.set(key, []);
      lines.get(key).push({ r, i, lo: Math.min(a, b), hi: Math.max(a, b), up: b > a ? 1 : -1 });
    }
  });
  const netAt = (edges, at) => edges.reduce((sum, o) => (o.lo <= at && at < o.hi ? sum + o.up : sum), 0);
  for (const [key, edges] of lines) {
    const vertical = key[0] === "x";
    const world = (e, v) => (vertical ? [out[e.r].wx[e.i], worldY(v / map.scale)] : [(v / map.scale + 180) / 360, out[e.r].wy[e.i]]);
    for (const e of edges) {
      // the parts of the edge, between the ends of the edges that lie along it, that have land beside them
      const cuts = [e.lo, ...edges.flatMap((o) => [o.lo, o.hi]).filter((v) => v > e.lo && v < e.hi), e.hi].sort((a, b) => a - b);
      const keep = [];
      for (let c = 0; c + 1 < cuts.length; c++) {
        if (cuts[c + 1] > cuts[c] && netAt(edges, (cuts[c] + cuts[c + 1]) / 2) !== 0) keep.push([cuts[c], cuts[c + 1]]);
      }
      if (keep.length === 1 && keep[0][0] === e.lo && keep[0][1] === e.hi) continue;
      out[e.r].seam[e.i] = SPIKE;
      out[e.r].spans ??= [];
      for (const [a, b] of keep) out[e.r].spans.push([...world(e, a), ...world(e, b)]);
    }
  }
}

/** The sea names of seas.bin, each with its rings (`parts`) and the box of the biggest, in world units. */
/** `box` of a sea is that of its largest part, the first one: an ocean that the date line cuts has two large ones. */
export function prepareSeas(map) {
  const seas = map.labels.map((l) => ({ name: l.name, kind: l.kind, lat: l.lat, lon: l.lon, box: null, parts: [] }));
  for (const ring of map.rings) {
    const sea = seas[ring.label - 1];
    if (!sea) continue;
    const [wx, wy] = [new Float64Array(ring.xs.length), new Float64Array(ring.xs.length)];
    let [x0, x1, y0, y1] = [Infinity, -Infinity, Infinity, -Infinity];
    for (let i = 0; i < wx.length; i++) {
      wx[i] = (ring.xs[i] / map.scale + 180) / 360;
      wy[i] = worldY(ring.ys[i] / map.scale);
      x0 = Math.min(x0, wx[i]);
      x1 = Math.max(x1, wx[i]);
      y0 = Math.min(y0, wy[i]);
      y1 = Math.max(y1, wy[i]);
    }
    const box = [x0, x1, y0, y1];
    sea.parts.push({ wx, wy, box });
    sea.box ??= box;
  }
  return seas.filter((s) => s.box);
}

/** Whether a place in world units (any copy of the world) is inside a sea. */
export function inSea(sea, x, y) {
  const px = x - Math.floor(x);
  let inside = false;
  for (const { wx, wy, box } of sea.parts) {
    if (px < box[0] || px > box[1] || y < box[2] || y > box[3]) continue;
    for (let i = 0, j = wx.length - 1; i < wx.length; j = i++) {
      if (wy[i] > y !== wy[j] > y && px < ((wx[j] - wx[i]) * (y - wy[i])) / (wy[j] - wy[i]) + wx[i]) inside = !inside;
    }
  }
  return inside;
}

/** Loads the maps, and the tiles that are asked for, a few at a time. */
export class LandStore {
  constructor({ base = new URL("map/", import.meta.url), fetcher = (url) => fetch(url), limit = 4 } = {}) {
    this.base = base;
    this.fetcher = fetcher;
    this.limit = limit;
    this.coarse = {};
    this.seas = null;
    this.listed = new Set();
    this.tiles = new Map();
    this.queue = [];
    this.active = 0;
    this.failed = new Map();
    this.onChange = () => {};
  }

  async bytes(path) {
    const answer = await this.fetcher(new URL(path, this.base));
    if (!answer.ok) throw new Error(`${path}: ${answer.status}`);
    return new Uint8Array(await answer.arrayBuffer());
  }

  async start() {
    const load = async (path, then) => {
      try {
        then(parseMap(await this.bytes(path)));
        this.onChange();
      } catch (error) {
        console.warn(`map ${path}: ${error.message}`);
      }
    };
    await load("land110.bin", (m) => (this.coarse.land110 = prepare(m)));
    await Promise.all([
      load("seas.bin", (m) => (this.seas = prepareSeas(m))),
      load("land50.bin", (m) => (this.coarse.land50 = prepare(m))),
      this.bytes("tiles.json").then(
        (b) => (this.listed = new Set(JSON.parse(new TextDecoder().decode(b)).tiles)),
        () => {},
      ),
    ]);
    this.onChange();
  }

  /** The coast for a zoom, or the nearest coarser one that is loaded. */
  coarseRings(zoom) {
    return this.coarse[coarseAt(zoom)] ?? this.coarse.land50 ?? this.coarse.land110 ?? [];
  }

  /** The names of the tiles with a file that a box covers. */
  tilesFor(box) {
    return tilesIn(box.south, box.west, box.north, box.east).filter((t) => this.listed.has(t));
  }

  /** Starts loading the tiles that are not there yet; the last list asked for goes first. */
  want(names) {
    this.queue = names.filter((n) => !this.tiles.has(n) && !(this.failed.get(n) > Date.now()));
    this.pump();
  }

  pump() {
    while (this.active < this.limit && this.queue.length) {
      const name = this.queue.shift();
      if (this.tiles.has(name)) continue;
      this.active++;
      this.bytes(`l10/${name}.bin`)
        .then((b) => this.tiles.set(name, prepare(parseMap(b), name)))
        .catch(() => this.failed.set(name, Date.now() + 15_000))
        .finally(() => {
          this.active--;
          this.onChange();
          this.pump();
        });
    }
  }
}

// ---- paths ----

/**
 * Adds rings to the paths for a canvas. `geo` has the position of the world's left edge and top in
 * device pixels (x0, y0), the size of the world in device pixels (ax, ay), the copies of the world
 * (copies), the canvas size (W, H), eps, the distance under which a vertex is left out, and `seam`,
 * the path that gets the edges that are not coast. `fill` gets every ring, `edge` the coast.
 */
export function addRings(rings, geo, fill, edge) {
  const { x0, y0, ax, ay, W, H, eps } = geo;
  const pad = 8;
  for (const r of rings) {
    const [bx0, bx1, by0, by1] = r.box;
    const ya = y0 + by0 * ay;
    const yb = y0 + by1 * ay;
    if (yb < -pad || ya > H + pad) continue;
    if ((bx1 - bx0) * ax < 0.6 && yb - ya < 0.6) continue;
    for (const k of geo.copies) {
      const xa = x0 + (bx0 + k) * ax;
      const xb = x0 + (bx1 + k) * ax;
      if (xb < -pad || xa > W + pad) continue;
      ringPath(r, x0 + k * ax, y0, ax, ay, eps, fill, edge, geo.seam);
    }
  }
}

function ringPath(r, ox, oy, ax, ay, eps, fill, edge, seamPath) {
  const { wx, wy, seam } = r;
  for (const [x1, y1, x2, y2] of r.spans ?? []) {
    seamPath.moveTo(ox + x1 * ax, oy + y1 * ay);
    seamPath.lineTo(ox + x2 * ax, oy + y2 * ay);
  }
  const n = wx.length;
  const p = new Path2D();
  const q = seam ? new Path2D() : null;
  let lx = ox + wx[0] * ax;
  let ly = oy + wy[0] * ay;
  let run = false;
  p.moveTo(lx, ly);
  for (let i = 1; i <= n; i++) {
    const j = i % n;
    const X = ox + wx[j] * ax;
    const Y = oy + wy[j] * ay;
    const cut = seam ? seam[i - 1] : 0;
    if (i < n && !cut && !(seam && seam[j]) && Math.abs(X - lx) + Math.abs(Y - ly) < eps) continue;
    if (i < n) p.lineTo(X, Y);
    if (seam) {
      if (cut) {
        if (cut === 1) {
          seamPath.moveTo(lx, ly);
          seamPath.lineTo(X, Y);
        }
        run = false;
      } else {
        if (!run) {
          q.moveTo(lx, ly);
          run = true;
        }
        q.lineTo(X, Y);
      }
    }
    lx = X;
    ly = Y;
  }
  p.closePath();
  fill.addPath(p);
  edge.addPath(q ?? p);
}

// ---- names ----

/** The labels that fit: in the order given (largest first), none on another, none on land. */
export function placeNames(candidates, bounds, blocked, pad = 6) {
  const placed = [];
  const overlaps = (a, b) => a.x0 < b.x1 + pad && a.x1 > b.x0 - pad && a.y0 < b.y1 + pad * 0.6 && a.y1 > b.y0 - pad * 0.6;
  for (const c of candidates) {
    for (const [dx, dy] of c.tries ?? [[0, 0]]) {
      const [x, y] = [c.x + dx, c.y + dy];
      const rect = { x0: x - c.w / 2, x1: x + c.w / 2, y0: y - c.h / 2, y1: y + c.h / 2 };
      if (rect.x0 < bounds.x0 || rect.x1 > bounds.x1 || rect.y0 < bounds.y0 || rect.y1 > bounds.y1) continue;
      if (placed.some((p) => overlaps(rect, p.rect))) continue;
      if (blocked(rect)) continue;
      placed.push({ ...c, x, y, rect });
      break;
    }
  }
  return placed;
}

/** The share of land in a rect (css pixels of the canvas) from a mask whose pixels are `scale` css pixels. */
export function landShare(mask, rect) {
  const { data, width, height, scale } = mask;
  let [land, all] = [0, 0];
  for (let y = rect.y0; y <= rect.y1; y += 2) {
    for (let x = rect.x0; x <= rect.x1; x += 2) {
      const [mx, my] = [Math.floor(x / scale), Math.floor(y / scale)];
      all++;
      if (mx >= 0 && my >= 0 && mx < width && my < height && data[(my * width + mx) * 4 + 3] > 127) land++;
    }
  }
  return all ? land / all : 0;
}

const SIZES = [22, 18, 16, 15, 14, 13, 13];
export const nameSize = (kind) => SIZES[clamp(kind, 0, SIZES.length - 1)];
const fontFor = (size) => `italic 400 ${size}px "Alegreya Sans", Georgia, serif`;

/** How far from the edge of the window a name stays: the scale of degrees is there. */
const EDGE = 26;

const rectAt = (x, y, w, h) => ({ x0: x - w / 2, x1: x + w / 2, y0: y - h / 2, y1: y + h / 2 });
const within = (r, b) => r.x0 >= b.x0 && r.x1 <= b.x1 && r.y0 >= b.y0 && r.y1 <= b.y1;
const apart = (r, b) => r.x1 < b.x0 || r.x0 > b.x1 || r.y1 < b.y0 || r.y0 > b.y1;

/** Whether a name would be cut by the edge of the window `win`, or stand on its scale of degrees. */
export const isCut = (rect, win) => !apart(rect, win) && !within(rect, { x0: win.x0 + EDGE, y0: win.y0 + EDGE, x1: win.x1 - EDGE, y1: win.y1 - EDGE });

/**
 * The names that could be drawn on a canvas: how large, spread over how many pixels, and where, with
 * the other places to `try`. `geo.window` is the part of the canvas that is seen (all of it when it is
 * missing). A name stands at the middle of its sea. When that is out of the window or at its edge, a
 * sea that fills enough of the window has its name in there.
 */
export function nameCandidates(ctx, seas, geo) {
  const out = [];
  const { x0, y0, ax, ay, dpr } = geo;
  const canvas = { x0: 0, y0: 0, x1: geo.W / dpr, y1: geo.H / dpr };
  const win = geo.window ?? canvas;
  const [winW, winH] = [win.x1 - win.x0, win.y1 - win.y0];
  const margin = EDGE + 1;
  for (const sea of seas) {
    const size = nameSize(sea.kind);
    const [bx0, bx1, by0, by1] = sea.box;
    const [bw, bh] = [((bx1 - bx0) * ax) / dpr, ((by1 - by0) * ay) / dpr];
    if (bh < size * 1.4) continue;
    ctx.font = fontFor(size);
    const w0 = ctx.measureText(sea.name).width;
    if (bw < w0 * (sea.kind < 2 ? 0.75 : 1)) continue;
    const gaps = Math.max(sea.name.length - 1, 1);
    const spacing = clamp((Math.min(bw * 0.5, winW * 0.6) - w0) / gaps, size * 0.12, size * 0.8);
    const w = w0 + spacing * gaps;
    const h = size * 1.15;
    const name = { text: sea.name, size, spacing, w, h };
    const isIn = (px, py) => inSea(sea, (px * dpr - x0) / ax, (py * dpr - y0) / ay);
    const aside = clamp((bw - w) / 2, 0, w * 0.35);
    const near = [[0, -h * 1.6], [0, h * 1.6], [-aside, 0], [aside, 0], [-aside, h * 1.6], [aside, -h * 1.6]];

    let seen = false;
    const beside = [];
    for (const k of geo.copies) {
      const x = (x0 + ((wrapLon(sea.lon) + 180) / 360 + k) * ax) / dpr;
      const y = (y0 + worldY(sea.lat) * ay) / dpr;
      if (x < 0 || y < 0 || x > canvas.x1 || y > canvas.y1) continue;
      const home = { ...name, x, y, tries: [[0, 0], ...near.filter(([dx, dy]) => isIn(x + dx, y + dy))] };
      const rect = rectAt(x, y, w, h);
      if (apart(rect, win)) {
        beside.push(home);
        continue;
      }
      if (isCut(rect, win)) {
        // pushed in from the edge, as long as it stays in its sea
        const dx = clamp(x, win.x0 + margin + w / 2, win.x1 - margin - w / 2) - x;
        const dy = clamp(y, win.y0 + margin + h / 2, win.y1 - margin - h / 2) - y;
        if (w > winW - 2 * margin || !isIn(x + dx, y + dy)) continue;
        home.tries = [[dx, dy]];
      }
      seen = true;
      out.push(home);
    }
    if (seen) continue;

    // a sea that fills the window, or much of it, is named in there: near its middle, if that is free
    const tries = [];
    const [spanX, spanY] = [winW - 2 * margin - w, winH - 2 * margin - h];
    if (spanX >= 0 && spanY >= 0) {
      const [cx, cy] = [(win.x0 + win.x1) / 2, (win.y0 + win.y1) / 2];
      for (let r = -4; r <= 4; r++) {
        for (let c = -2; c <= 2; c++) {
          const [dx, dy] = [(c / 4) * spanX, (r / 8) * spanY];
          const [px, py] = [cx + dx, cy + dy];
          if (isIn(px, py) && isIn(px - w * 0.45, py) && isIn(px + w * 0.45, py)) tries.push([dx, dy]);
        }
      }
      tries.sort((a, b) => Math.hypot(...a) - Math.hypot(...b));
      if (tries.length) out.push({ ...name, x: cx, y: cy, tries });
    }
    if (!tries.length) out.push(...beside);
  }
  return out;
}

function drawName(ctx, n) {
  ctx.font = fontFor(n.size);
  ctx.textBaseline = "middle";
  ctx.textAlign = "left";
  ctx.lineJoin = "round";
  ctx.lineWidth = 3.5;
  ctx.strokeStyle = COLORS.halo;
  ctx.fillStyle = COLORS.names;
  const chars = [...n.text];
  const left = n.x - n.w / 2;
  for (let i = 0; i < chars.length; i++) {
    const x = left + ctx.measureText(chars.slice(0, i).join("")).width + n.spacing * i;
    ctx.strokeText(chars[i], x, n.y);
    ctx.fillText(chars[i], x, n.y);
  }
}

// ---- the drawing ----

/** The band is made in a picture with a pixel for this many of the window, each way. */
const BAND_SCALE = 4;
const BAND_RADIUS = 5;
const BAND_ALPHA = 0.92;

/**
 * How strong the band is at each pixel, from 0 to 1, for a picture of the land (the same numbers for
 * how much of a pixel is land): the land blurred three times. Along a coast it goes from 1 to 0 over
 * about 40 pixels of the window, and a small island has only a faint one.
 */
export function bandOf(land, width, height, radius = BAND_RADIUS) {
  let a = Float32Array.from(land);
  let b = new Float32Array(a.length);
  const share = 1 / (2 * radius + 1);
  const sums = new Float32Array(width);
  for (let pass = 0; pass < 3; pass++) {
    for (let y = 0; y < height; y++) {
      const row = y * width;
      let sum = a[row] * radius;
      for (let x = 0; x <= radius; x++) sum += a[row + Math.min(x, width - 1)];
      for (let x = 0; x < width; x++) {
        b[row + x] = sum * share;
        sum += a[row + Math.min(x + radius + 1, width - 1)] - a[row + Math.max(x - radius, 0)];
      }
    }
    for (let x = 0; x < width; x++) sums[x] = b[x] * radius;
    for (let y = 0; y <= radius; y++) {
      const row = Math.min(y, height - 1) * width;
      for (let x = 0; x < width; x++) sums[x] += b[row + x];
    }
    for (let y = 0; y < height; y++) {
      const [row, next, last] = [y * width, Math.min(y + radius + 1, height - 1) * width, Math.max(y - radius, 0) * width];
      for (let x = 0; x < width; x++) {
        a[row + x] = sums[x] * share;
        sums[x] += b[next + x] - b[last + x];
      }
    }
  }
  for (let i = 0; i < a.length; i++) a[i] = clamp(a[i] * 2, 0, 1);
  return a;
}

/**
 * Draws the land for a view on the canvases `sea`, `land`, and `names`. `land` and `names` have their
 * size already. `w` and `h` are the window, `mx` and `my` the margins of the canvases around it.
 * `covered` are the parts of the window { x0, y0, x1, y1 } that panels cover, where no name is put.
 * With `fast`, while the view moves, the coast is a little coarser, and the names in `last` are drawn
 * again where they were. Returns the names with their place in window pixels.
 */
export function drawLand({ sea, land, names, maskCanvas, store, view, w, h, mx, my, dpr, covered = [], fast = false, last = [] }) {
  const size = sizeAt(view.zoom);
  const [cw, ch] = [w + 2 * mx, h + 2 * my];
  const [W, H] = [land.width, land.height];
  const geo = {
    x0: (-view.cx * size + cw / 2) * dpr,
    y0: (-view.cy * size + ch / 2) * dpr,
    ax: size * dpr,
    ay: size * dpr,
    W,
    H,
    dpr,
    eps: (fast ? 2 : 1) * dpr,
    copies: copiesFor(view, cw, 0, 1, 8),
    seam: new Path2D(),
    window: { x0: mx, y0: my, x1: mx + w, y1: my + h },
  };
  const [fill, edge, tileFill, tileEdge, clip] = [new Path2D(), new Path2D(), new Path2D(), new Path2D(), new Path2D()];
  // the same with far fewer points, for the small picture
  const rough = { ...geo, eps: BAND_SCALE * 1.5 * dpr, seam: new Path2D() };
  const [roughFill, roughEdge] = [new Path2D(), new Path2D()];
  addRings(store.coarseRings(view.zoom), geo, fill, edge);
  addRings(store.coarseRings(view.zoom), rough, roughFill, roughEdge);
  clip.rect(-8, -8, W + 16, H + 16);
  let holes = 0;
  if (usesTiles(view.zoom)) {
    for (const [name, rings] of store.tiles) {
      const { south, west } = cornerOf(name);
      for (const k of geo.copies) {
        const x = geo.x0 + ((west + 180) / 360 + k) * geo.ax;
        const y = geo.y0 + worldY(south + 10) * geo.ay;
        const [rw, rh] = [(10 / 360) * geo.ax, (worldY(south) - worldY(south + 10)) * geo.ay];
        if (x + rw < 0 || x > W || y + rh < 0 || y > H) continue;
        clip.rect(x, y, rw, rh);
        holes++;
      }
      addRings(rings, geo, tileFill, tileEdge);
    }
  }
  // the coarse map is left out where there are tiles
  const outside = (ctx, draw) => {
    ctx.save();
    if (holes) ctx.clip(clip, "evenodd");
    draw();
    ctx.restore();
  };

  const b = land.getContext("2d");
  b.setTransform(1, 0, 0, 1, 0, 0);
  b.clearRect(0, 0, W, H);
  // the line is thin, and round joins would cost as much as all the rest
  b.lineJoin = "bevel";
  b.fillStyle = COLORS.land;
  outside(b, () => b.fill(fill, "evenodd"));
  if (holes) b.fill(tileFill, "evenodd");
  // over the hairline between two tiles, and under the coast, which may run along it
  b.strokeStyle = COLORS.land;
  b.lineWidth = 1.5 * dpr;
  b.stroke(geo.seam);
  b.strokeStyle = COLORS.coast;
  b.lineWidth = dpr;
  outside(b, () => b.stroke(edge));
  if (holes) b.stroke(tileEdge);

  // a small picture of the land, for the band and to keep names off it
  const [mw, mh] = [Math.ceil(cw / BAND_SCALE), Math.ceil(ch / BAND_SCALE)];
  if (maskCanvas.width !== mw || maskCanvas.height !== mh) [maskCanvas.width, maskCanvas.height] = [mw, mh];
  const m = maskCanvas.getContext("2d", { willReadFrequently: true });
  m.setTransform(1, 0, 0, 1, 0, 0);
  m.clearRect(0, 0, mw, mh);
  m.setTransform(1 / (BAND_SCALE * dpr), 0, 0, 1 / (BAND_SCALE * dpr), 0, 0);
  outside(m, () => m.fill(roughFill, "evenodd"));
  if (holes) m.fill(tileFill, "evenodd");
  const image = m.getImageData(0, 0, mw, mh);

  // the coast is made a little wider first, so that the smallest islands have a band too
  m.lineWidth = 10 * dpr;
  m.lineJoin = "bevel";
  outside(m, () => m.stroke(roughEdge));
  if (holes) m.stroke(tileEdge);
  const wide = m.getImageData(0, 0, mw, mh);
  const share = new Float32Array(mw * mh);
  for (let i = 0; i < share.length; i++) share[i] = wide.data[i * 4 + 3] / 255;
  const band = bandOf(share, mw, mh);
  for (let i = 0; i < band.length; i++) {
    [wide.data[i * 4], wide.data[i * 4 + 1], wide.data[i * 4 + 2]] = COLORS.band;
    wide.data[i * 4 + 3] = band[i] * BAND_ALPHA * 255;
  }
  if (sea.width !== mw || sea.height !== mh) {
    [sea.width, sea.height] = [mw, mh];
    [sea.style.width, sea.style.height] = [`${mw * BAND_SCALE}px`, `${mh * BAND_SCALE}px`];
  }
  sea.getContext("2d").putImageData(wide, 0, 0);

  const n = names.getContext("2d");
  n.setTransform(1, 0, 0, 1, 0, 0);
  n.clearRect(0, 0, W, H);
  n.setTransform(dpr, 0, 0, dpr, 0, 0);
  const placed = fast ? last.map((l) => again(l, view, size, cw, ch)) : findNames(n, store.seas ?? [], geo, { data: image.data, width: mw, height: mh, scale: BAND_SCALE }, covered);
  for (const name of placed) drawName(n, name);
  return placed.map((p) => ({ ...p, wx: view.cx + (p.x - cw / 2) / size, wy: view.cy + (p.y - ch / 2) / size, at: { x: p.x - mx, y: p.y - my } }));
}

/** A name that was placed for another view, at the same place of the world. */
function again(name, view, size, cw, ch) {
  let dx = name.wx - view.cx;
  dx -= Math.round(dx);
  return { ...name, x: cw / 2 + dx * size, y: ch / 2 + (name.wy - view.cy) * size };
}

function findNames(ctx, seas, geo, mask, covered) {
  const win = geo.window;
  const bounds = { x0: 4, y0: 4, x1: geo.W / geo.dpr - 4, y1: geo.H / geo.dpr - 4 };
  const panels = covered.map((r) => ({ x0: r.x0 + win.x0, x1: r.x1 + win.x0, y0: r.y0 + win.y0, y1: r.y1 + win.y0 }));
  const blocked = (rect) => isCut(rect, win) || (!apart(rect, win) && panels.some((p) => !apart(rect, p))) || landShare(mask, rect) > 0.03;
  return placeNames(nameCandidates(ctx, seas, geo), bounds, blocked);
}

/** The part of the world that a window shows, as `tilesIn` wants it (west > east across 180). */
export function boxOfView(view, w, h) {
  const size = sizeAt(view.zoom);
  const span = w / size;
  const north = latOfY(clamp(view.cy - h / 2 / size, 0, 1));
  const south = latOfY(clamp(view.cy + h / 2 / size, 0, 1));
  if (span >= 1) return { south, west: -180, north, east: 179.999 };
  return { south, west: wrapLon(lonOfX(view.cx - span / 2)), north, east: wrapLon(lonOfX(view.cx + span / 2)) };
}
