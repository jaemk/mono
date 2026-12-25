// Writes static/outside/map.json, the map under the weather page's radar, from
// Natural Earth's public domain shapes (https://www.naturalearthdata.com).
//
//   node bin/radar-map.mjs <dir with the geojson files below>
//
// They are at https://github.com/nvkelso/natural-earth-vector/tree/master/geojson

import { readFileSync, mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";

const dir = process.argv[2];
const read = (name) => JSON.parse(readFileSync(path.join(dir, `${name}.geojson`), "utf8")).features;

// everything that a map around a spot in the lower 48 states can show
const [WEST, SOUTH, EAST, NORTH] = [-141, 17, -51, 55];
// degrees per step of the whole numbers in the file
const UNIT = 0.005;
// how far a simplified line may stray, and the least area that is kept
const STRAY = 0.005;
const LEAST = 0.001;

/** Douglas-Peucker. */
function simplify(points, stray) {
  if (points.length < 3) return points;
  const keep = new Uint8Array(points.length);
  keep[0] = keep[points.length - 1] = 1;
  const spans = [[0, points.length - 1]];
  while (spans.length) {
    const [a, b] = spans.pop();
    const [ax, ay] = points[a];
    const dx = points[b][0] - ax;
    const dy = points[b][1] - ay;
    const length = Math.hypot(dx, dy);
    let far = 0;
    let at = 0;
    for (let i = a + 1; i < b; i++) {
      const [x, y] = points[i];
      const d = length ? Math.abs(dy * (x - ax) - dx * (y - ay)) / length : Math.hypot(x - ax, y - ay);
      if (d > far) [far, at] = [d, i];
    }
    if (far > stray) {
      keep[at] = 1;
      spans.push([a, at], [at, b]);
    }
  }
  return points.filter((_, i) => keep[i]);
}

/** The part of a ring that is on the map (Sutherland-Hodgman). */
function clip(ring) {
  const edges = [
    [0, WEST, 1], [0, EAST, -1], [1, SOUTH, 1], [1, NORTH, -1],
  ];
  for (const [axis, limit, sign] of edges) {
    const inside = (p) => (p[axis] - limit) * sign >= 0;
    const out = [];
    for (let i = 0; i < ring.length; i++) {
      const [p, q] = [ring[(i + ring.length - 1) % ring.length], ring[i]];
      if (inside(p) !== inside(q)) {
        const t = (limit - p[axis]) / (q[axis] - p[axis]);
        out.push([p[0] + t * (q[0] - p[0]), p[1] + t * (q[1] - p[1])]);
      }
      if (inside(q)) out.push(q);
    }
    ring = out;
  }
  return ring;
}

const area = (ring) =>
  Math.abs(ring.reduce((sum, [x, y], i) => {
    const [u, v] = ring[(i + 1) % ring.length];
    return sum + x * v - u * y;
  }, 0)) / 2;

/** Whole numbers from the southwest corner, each point as a step from the last. */
function pack(points) {
  const out = [];
  let [px, py] = [0, 0];
  for (const [lon, lat] of points) {
    const x = Math.round((lon - WEST) / UNIT);
    const y = Math.round((lat - SOUTH) / UNIT);
    if (out.length && x === px && y === py) continue;
    out.push(x - px, y - py);
    [px, py] = [x, y];
  }
  return out;
}

const parts = (g, whole, many) => (g.type === whole ? [g.coordinates] : g.type === many ? g.coordinates : []);
const onMap = ([x, y]) => x >= WEST && x <= EAST && y >= SOUTH && y <= NORTH;

const shapes = (features, least) =>
  features
    .flatMap((f) => parts(f.geometry, "Polygon", "MultiPolygon"))
    .flat()
    .map(clip)
    .filter((ring) => ring.length > 3 && area(ring) >= least)
    .map((ring) => pack(simplify([...ring, ring[0]], STRAY)))
    .filter((packed) => packed.length > 6);

const lines = (features) =>
  features
    .flatMap((f) => parts(f.geometry, "LineString", "MultiLineString"))
    .filter((line) => line.some(onMap))
    .map((line) => pack(simplify(line.filter(onMap), STRAY)))
    .filter((packed) => packed.length > 2);

const towns = read("ne_10m_populated_places_simple")
  .map((f) => f.properties)
  .filter((p) => onMap([p.longitude, p.latitude]) && ["USA", "CAN", "MEX"].includes(p.adm0_a3))
  .filter((p) => p.pop_max >= 90000)
  .sort((a, b) => a.scalerank - b.scalerank || b.pop_max - a.pop_max)
  .map((p) => [p.name.replace(/\s+/g, " "), ...pack([[p.longitude, p.latitude]])]);

const map = {
  source: "Made with Natural Earth by bin/radar-map.mjs",
  unit: UNIT,
  west: WEST,
  south: SOUTH,
  land: shapes(read("ne_10m_land"), LEAST),
  lakes: shapes(read("ne_10m_lakes"), 0.15),
  lines: lines([
    ...read("ne_10m_admin_1_states_provinces_lines").filter((f) => ["USA", "CAN", "MEX"].includes(f.properties.ADM0_A3)),
    ...read("ne_10m_admin_0_boundary_lines_land"),
  ]),
  towns,
};
mkdirSync("static/outside", { recursive: true });
writeFileSync("static/outside/map.json", `${JSON.stringify(map)}\n`);
const points = (all) => all.reduce((n, p) => n + p.length / 2, 0);
console.log(`land ${points(map.land)}, lakes ${points(map.lakes)}, lines ${points(map.lines)} points, ${towns.length} towns`);
