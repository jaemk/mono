// Where a spot is on the map: the lower 48 states with Alaska, Hawaii, and the territories in panels
// of their own under them, each at its own scale.

const RAD = Math.PI / 180;

/** Albers' equal area conic projection, on a sphere of radius 1, and its inverse. */
function albers([south, north], [lat0, long0]) {
  const n = (Math.sin(south * RAD) + Math.sin(north * RAD)) / 2;
  const c = Math.cos(south * RAD) ** 2 + 2 * n * Math.sin(south * RAD);
  const rho = (lat) => Math.sqrt(c - 2 * n * Math.sin(lat * RAD)) / n;
  const rho0 = rho(lat0);
  return {
    to(lat, long) {
      const theta = n * (long - long0) * RAD;
      return [rho(lat) * Math.sin(theta), rho(lat) * Math.cos(theta) - rho0];
    },
    from(x, y) {
      const down = y + rho0;
      const theta = Math.atan2(x, down);
      const lat = Math.asin((c - (Math.hypot(x, down) * n) ** 2) / (2 * n)) / RAD;
      return [lat, long0 + theta / n / RAD];
    },
  };
}

/** Degrees as they are, narrower by how far from the equator `lat0` is. Good for a few islands. */
function flat(lat0) {
  const narrow = Math.cos(lat0 * RAD);
  return {
    to: (lat, long) => [long * RAD * narrow, -lat * RAD],
    from: (x, y) => [-y / RAD, x / RAD / narrow],
  };
}

/**
 * `box` is the south, west, north, and east that a panel shows. Alaska's goes over the antimeridian,
 * so its Aleutians past that are at less than -180. The `ends` are spots at the edges of the land,
 * which the panel is fitted to. `wide` is the panel's share of the width of its row.
 */
export const PANELS = [
  {
    name: "",
    box: [24.4, -124.9, 49.5, -66.9],
    // Cape Mendocino, Cape Alava, Lake of the Woods, the north and the east of Maine, Key West, Brownsville
    ends: [[40.4, -124.4], [48.2, -124.7], [49.4, -95.1], [47.4, -68.3], [44.8, -66.9], [24.5, -81.8], [25.9, -97.5]],
    ...albers([29.5, 45.5], [37.5, -96]),
  },
  {
    name: "Alaska",
    wide: 0.28,
    box: [51.2, -187.6, 71.4, -129.9],
    // Attu, Adak, Utqiagvik, Metlakatla, Wales
    ends: [[52.9, -187.1], [51.8, -176.6], [71.3, -156.8], [55.1, -131.5], [65.6, -168.1]],
    ...albers([55, 65], [60, -154]),
  },
  { name: "Hawaii", wide: 0.22, box: [18.9, -160.3, 22.3, -154.8], ends: [[18.9, -160.2], [22.2, -154.8]], ...flat(20.6) },
  { name: "Guam", wide: 0.13, box: [13.2, 144.6, 15.4, 145.9], ends: [[13.2, 144.6], [15.3, 145.8]], ...flat(14.3) },
  { name: "Am. Samoa", wide: 0.17, box: [-14.4, -170.9, -14.1, -169.4], ends: [[-14.4, -170.9], [-14.1, -169.4]], ...flat(-14.25) },
  { name: "Puerto Rico", wide: 0.2, box: [17.6, -67.4, 18.6, -64.5], ends: [[17.6, -67.3], [18.6, -64.5]], ...flat(18.2) },
];

const inBox = ([south, west, north, east], lat, long) => lat >= south && lat <= north && long >= west && long <= east;

/** The longitude as `box` counts it. */
const wrapped = (box, long) => (long - 360 >= box[1] ? long - 360 : long);

/** The west, north, east, and south ends of what a panel shows, projected. */
function edges({ ends, to }) {
  const spots = ends.map(([lat, long]) => to(lat, long));
  const [xs, ys] = [spots.map(([x]) => x), spots.map(([, y]) => y)];
  return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
}

/** Pixels around the towns of a panel, so that a mark at an edge is whole, and for its name. */
const PAD = 9;
const NAME = 20;

/** Fits all of it into `width`: how high that is, and the ways from a spot to a point and back. */
export function layOut(width) {
  const [west, top, east, bottom] = edges(PANELS[0]);
  const main = ((width - 2 * PAD) * (bottom - top)) / (east - west) + 2 * PAD;
  const row = width * 0.17 + NAME;
  let left = 0;
  const panels = PANELS.map((panel, i) => {
    const rect = i === 0 ? { x: 0, y: 0, w: width, h: main } : { x: left, y: main, w: width * panel.wide, h: row };
    if (i > 0) left += rect.w;
    const [x0, y0, x1, y1] = edges(panel);
    const room = rect.h - 2 * PAD - (i === 0 ? 0 : NAME);
    const scale = Math.min((rect.w - 2 * PAD) / (x1 - x0), room / (y1 - y0));
    const dx = rect.x + (rect.w - scale * (x1 - x0)) / 2 - scale * x0;
    // the insets stand on their names
    const dy = rect.y + PAD + room - scale * y1;
    return { ...panel, rect, scale, dx, dy };
  });
  return {
    width,
    height: main + row,
    panels,
    /** Where the names of the panels go: the middle of each, and the bottom of its text. */
    names: panels.slice(1).map(({ name, rect }) => [name, rect.x + rect.w / 2, rect.y + rect.h - 4]),
    /** Where a spot is, or null when no panel shows it. */
    point(lat, long) {
      const panel = panels.find((p) => inBox(p.box, lat, wrapped(p.box, long)));
      if (!panel) return null;
      const [x, y] = panel.to(lat, wrapped(panel.box, long));
      return [x * panel.scale + panel.dx, y * panel.scale + panel.dy];
    },
    /** The latitude and longitude at a point, or null when it is outside the panels. */
    spot(x, y) {
      const panel = panels.find(({ rect: r }) => x >= r.x && x <= r.x + r.w && y >= r.y && y <= r.y + r.h);
      if (!panel) return null;
      const [lat, long] = panel.from((x - panel.dx) / panel.scale, (y - panel.dy) / panel.scale);
      return [lat, long < -180 ? long + 360 : long];
    },
  };
}
