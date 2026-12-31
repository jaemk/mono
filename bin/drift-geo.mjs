// The sphere, the grid of the currents, and the land of Natural Earth, as the server (crates/drift)
// has them. The two are kept the same: crates/drift/tests/steps.json and land.json are read by both.
//
// land.bin: "DLND", u32 version, u32 length of the header text, the header text (what it was made
// from and when), u32 rings, then for each ring a varint count and that many vertices as zigzag
// varint differences of (x, y) from the vertex before (the first from 0, 0), in whole 1e-5 degrees.
// The ring is closed in memory. After the rings come the land state of each cell's reference point
// (bits, row by row from the south and west, 360 x 180).

export const RADIUS_KM = 6371;
export const KM_PER_DEGREE = (RADIUS_KM * Math.PI) / 180;
export const ROWS = 2041;
export const COLUMNS = 4320;
const UNIT = 1e5;
const CELLS_X = 360;
const CELLS_Y = 180;

export const rad = (degrees) => (degrees * Math.PI) / 180;
export const deg = (radians) => (radians * 180) / Math.PI;

/** Longitude in [-180, 180). */
export function normLon(lon) {
  let r = (lon + 180) % 360;
  if (r < 0) r += 360;
  return r - 180;
}

/** The nearest cell of the 1/12 degree grid: latitude from -80, longitude from -180. */
export function cellOf(lat, lon) {
  const row = Math.floor((lat + 80) * 12 + 0.5);
  const col = Math.floor((normLon(lon) + 180) * 12 + 0.5);
  return [Math.min(Math.max(row, 0), ROWS - 1), ((col % COLUMNS) + COLUMNS) % COLUMNS];
}

export function centerOf(row, col) {
  return [row / 12 - 80, col / 12 - 180];
}

// ---- reading and writing the file ----

export function writeVarint(out, n) {
  while (n >= 0x80) {
    out.push((n & 0x7f) | 0x80);
    n = Math.floor(n / 128);
  }
  out.push(n);
}

export const zigzag = (n) => (n >= 0 ? n * 2 : -n * 2 - 1);
export const unzigzag = (n) => (n % 2 === 0 ? n / 2 : -(n + 1) / 2);

/** A cursor over bytes that reads varints. */
export class Reader {
  constructor(bytes) {
    this.bytes = bytes;
    this.at = 0;
  }
  varint() {
    let result = 0;
    let scale = 1;
    for (;;) {
      const b = this.bytes[this.at++];
      result += (b & 0x7f) * scale;
      if (b < 0x80) return result;
      scale *= 128;
    }
  }
  u32() {
    const b = this.bytes;
    const v = b[this.at] | (b[this.at + 1] << 8) | (b[this.at + 2] << 16) | (b[this.at + 3] << 24);
    this.at += 4;
    return v >>> 0;
  }
  take(n) {
    const slice = this.bytes.subarray(this.at, this.at + n);
    this.at += n;
    return slice;
  }
}

export function u32bytes(n) {
  return [n & 255, (n >>> 8) & 255, (n >>> 16) & 255, (n >>> 24) & 255];
}

/** Rings of [x, y] whole 1e-5 degrees, not closed, written with the state bits of an index. */
export function encodeLand(header, rings, state) {
  const out = [...Buffer.from("DLND"), ...u32bytes(1)];
  const text = Buffer.from(header);
  out.push(...u32bytes(text.length), ...text, ...u32bytes(rings.length));
  for (const ring of rings) {
    writeVarint(out, ring.length);
    let [px, py] = [0, 0];
    for (const [x, y] of ring) {
      writeVarint(out, zigzag(x - px));
      writeVarint(out, zigzag(y - py));
      [px, py] = [x, y];
    }
  }
  const bits = new Uint8Array(Math.ceil((CELLS_X * CELLS_Y) / 8));
  for (let i = 0; i < CELLS_X * CELLS_Y; i++) if (state[i]) bits[i >> 3] |= 1 << (i & 7);
  return Buffer.concat([Buffer.from(out), Buffer.from(bits)]);
}

/** The rings of a file, closed, and the state bits when it has them. */
export function parseLand(bytes) {
  const r = new Reader(bytes);
  if (Buffer.from(r.take(4)).toString() !== "DLND") throw new Error("not a land file");
  if (r.u32() !== 1) throw new Error("unknown version of the land file");
  const header = Buffer.from(r.take(r.u32())).toString();
  const count = r.u32();
  const rings = [];
  let total = 0;
  const start = r.at;
  for (let i = 0; i < count; i++) {
    const n = r.varint();
    total += n + 1;
    for (let j = 0; j < 2 * n; j++) r.varint();
  }
  const xs = new Int32Array(total);
  const ys = new Int32Array(total);
  const ends = new Uint32Array(count);
  r.at = start;
  let at = 0;
  for (let i = 0; i < count; i++) {
    const n = r.varint();
    const first = at;
    let [x, y] = [0, 0];
    for (let j = 0; j < n; j++) {
      x += unzigzag(r.varint());
      y += unzigzag(r.varint());
      xs[at] = x;
      ys[at] = y;
      at++;
    }
    xs[at] = xs[first];
    ys[at] = ys[first];
    at++;
    ends[i] = at;
  }
  const state = new Uint8Array(CELLS_X * CELLS_Y);
  const bits = r.take(Math.ceil((CELLS_X * CELLS_Y) / 8));
  for (let i = 0; i < state.length; i++) state[i] = (bits[i >> 3] >> (i & 7)) & 1;
  return { header, xs, ys, ends, rings: count, state };
}

// ---- the index ----

const cellX = (x) => Math.min(Math.max(Math.floor((x + 18_000_000) / UNIT), 0), CELLS_X - 1);
const cellY = (y) => Math.min(Math.max(Math.floor((y + 9_000_000) / UNIT), 0), CELLS_Y - 1);

/** A reference point of a cell, a hair inside it, where no vertex (a whole number) can lie. */
const refX = (cx) => cx * UNIT - 18_000_000 + 0.37;
const refY = (cy) => cy * UNIT - 9_000_000 + 0.61;

const cross = (ax, ay, bx, by, cx, cy) => (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);

/** Whether the segments a-b and c-d cross. */
function crosses(ax, ay, bx, by, cx, cy, dx, dy) {
  const d1 = cross(cx, cy, dx, dy, ax, ay) > 0;
  const d2 = cross(cx, cy, dx, dy, bx, by) > 0;
  if (d1 === d2) return false;
  const d3 = cross(ax, ay, bx, by, cx, cy) > 0;
  const d4 = cross(ax, ay, bx, by, dx, dy) > 0;
  return d3 !== d4;
}

/** The edges of each cell of 1 degree that they touch. `state` comes from the file or `sweep`. */
export function buildIndex(land) {
  const { xs, ys, ends } = land;
  const cells = CELLS_X * CELLS_Y;
  const count = new Uint32Array(cells + 1);
  const each = (visit) => {
    let first = 0;
    for (let i = 0; i < ends.length; i++) {
      for (let e = first; e < ends[i] - 1; e++) {
        const [x0, x1] = xs[e] < xs[e + 1] ? [xs[e], xs[e + 1]] : [xs[e + 1], xs[e]];
        const [y0, y1] = ys[e] < ys[e + 1] ? [ys[e], ys[e + 1]] : [ys[e + 1], ys[e]];
        for (let cy = cellY(y0); cy <= cellY(y1); cy++) {
          for (let cx = cellX(x0); cx <= cellX(x1); cx++) visit(cy * CELLS_X + cx, e);
        }
      }
      first = ends[i];
    }
  };
  each((cell) => count[cell + 1]++);
  for (let i = 0; i < cells; i++) count[i + 1] += count[i];
  const fill = count.slice(0, cells);
  const edges = new Uint32Array(count[cells]);
  each((cell, e) => {
    edges[fill[cell]++] = e;
  });
  return { ...land, start: count, edges };
}

/**
 * The land state of every cell's reference point, from the edges alone: a ray from beyond the west
 * edge of the world, and from each reference point to the next one to its east.
 */
export function sweep(index) {
  const { xs, ys, start, edges } = index;
  const state = new Uint8Array(CELLS_X * CELLS_Y);
  const parity = (cell, ax, ay, bx, by, seen) => {
    let flips = 0;
    for (let k = start[cell]; k < start[cell + 1]; k++) {
      const e = edges[k];
      if (seen.has(e)) continue;
      seen.add(e);
      if (crosses(ax, ay, bx, by, xs[e], ys[e], xs[e + 1], ys[e + 1])) flips++;
    }
    return flips % 2;
  };
  for (let cy = 0; cy < CELLS_Y; cy++) {
    const y = refY(cy);
    let s = parity(cy * CELLS_X, -18_000_001, y, refX(0), y, new Set());
    state[cy * CELLS_X] = s;
    for (let cx = 1; cx < CELLS_X; cx++) {
      const seen = new Set();
      const cell = cy * CELLS_X + cx;
      s ^= parity(cell - 1, refX(cx - 1), y, refX(cx), y, seen);
      s ^= parity(cell, refX(cx - 1), y, refX(cx), y, seen);
      state[cell] = s;
    }
  }
  return state;
}

/** Whether (lat, lon) is on land. */
export function isLand(index, lat, lon) {
  const x = normLon(lon) * UNIT;
  const y = lat * UNIT;
  const cx = cellX(x);
  const cy = cellY(y);
  const cell = cy * CELLS_X + cx;
  let inside = index.state[cell] === 1;
  const { xs, ys, edges } = index;
  const [rx, ry] = [refX(cx), refY(cy)];
  for (let k = index.start[cell]; k < index.start[cell + 1]; k++) {
    const e = edges[k];
    if (crosses(rx, ry, x, y, xs[e], ys[e], xs[e + 1], ys[e + 1])) inside = !inside;
  }
  return inside;
}

/**
 * The land nearest to (lat, lon) within `maxKm`: { km, lat, lon } at the nearest point of the coast,
 * or null. On land the distance is 0.
 */
export function nearestLand(index, lat, lon, maxKm) {
  if (isLand(index, lat, lon)) return { km: 0, lat, lon };
  const cos = Math.max(Math.cos(rad(lat)), 0.01);
  const dLat = maxKm / KM_PER_DEGREE;
  const dLon = Math.min(maxKm / (KM_PER_DEGREE * cos), 180);
  const y0 = cellY((lat - dLat) * UNIT);
  const y1 = cellY((lat + dLat) * UNIT);
  const x0 = Math.floor((lon - dLon + 180) / 1);
  const x1 = Math.floor((lon + dLon + 180) / 1);
  const { xs, ys, start, edges } = index;
  let best = { km: Infinity, lat: 0, lon: 0 };
  for (let cy = y0; cy <= y1; cy++) {
    for (let gx = x0; gx <= Math.min(x1, x0 + CELLS_X - 1); gx++) {
      const cell = cy * CELLS_X + (((gx % CELLS_X) + CELLS_X) % CELLS_X);
      for (let k = start[cell]; k < start[cell + 1]; k++) {
        const e = edges[k];
        const at = (i) => {
          let d = xs[i] / UNIT - lon;
          if (d > 180) d -= 360;
          if (d < -180) d += 360;
          return [d * KM_PER_DEGREE * cos, (ys[i] / UNIT - lat) * KM_PER_DEGREE];
        };
        const [ax, ay] = at(e);
        const [bx, by] = at(e + 1);
        const [sx, sy] = [bx - ax, by - ay];
        const length = sx * sx + sy * sy;
        const t = length === 0 ? 0 : Math.min(Math.max(-(ax * sx + ay * sy) / length, 0), 1);
        const [px, py] = [ax + t * sx, ay + t * sy];
        const km = Math.sqrt(px * px + py * py);
        if (km < best.km) {
          best = { km, lat: lat + py / KM_PER_DEGREE, lon: normLon(lon + px / (KM_PER_DEGREE * cos)) };
        }
      }
    }
  }
  return best.km <= maxKm ? best : null;
}

export const landWithin = (index, lat, lon, km) => nearestLand(index, lat, lon, km) !== null;
