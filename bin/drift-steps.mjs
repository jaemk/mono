// The steps of a bottle in the currents of a grid, as crates/drift/src/steps.rs takes them
// (crates/drift/tests/steps.json is read by both). No clock, no network.
//
// A `field` answers look(row, col, hour) for the cell of the 1/12 degree grid and the hour (whole
// hours since 1970): undefined when it does not know the cell, null when the cell has no current,
// else { u, v, wave } in mm/s east, mm/s north, and cm (or null).

import {
  COLUMNS,
  KM_PER_DEGREE,
  RADIUS_KM,
  ROWS,
  cellOf,
  centerOf,
  deg,
  normLon,
  rad,
} from "./drift-geo.mjs";

export const FORMULA = 1;
export const STEP = 600;
export const STEPS_PER_HOUR = 6;
export const PIECE_M = 200;
export const NEAR_KM = 15;
/** Hours without a current, in a row, after which a bottle is stuck. */
export const STUCK_HOURS = 168;

/** The cell and hour that a field did not know. */
export class Need extends Error {
  constructor(row, col, hour) {
    super(`needs cell ${row},${col} at hour ${hour}`);
    this.row = row;
    this.col = col;
    this.hour = hour;
  }
}

const half = (x) => Math.floor(x + 0.5);

/** The field of cell (row, col) at `hour`, and `rem` seconds after it. */
function lookAt(field, row, col, hour, rem) {
  const a = field.look(row, col, hour);
  if (a === undefined || a === null || rem === 0) return a;
  const b = field.look(row, col, hour + 1);
  if (b === undefined || b === null) return b;
  const f = rem / 3600;
  return { u: a.u + (b.u - a.u) * f, v: a.v + (b.v - a.v) * f, wave: a.wave };
}

/** The cells around (row, col) that are at most NEAR_KM from (lat, lon), nearest first. */
function around(row, col, lat, lon) {
  const cos = Math.max(Math.cos(rad(lat)), 0.05);
  const reach = Math.ceil(1.7 / cos);
  const found = [];
  for (let dr = -2; dr <= 2; dr++) {
    const r = row + dr;
    if (r < 0 || r >= ROWS) continue;
    for (let dc = -reach; dc <= reach; dc++) {
      if (dr === 0 && dc === 0) continue;
      const c = (((col + dc) % COLUMNS) + COLUMNS) % COLUMNS;
      const [clat, clon] = centerOf(r, c);
      let dlon = clon - lon;
      if (dlon > 180) dlon -= 360;
      if (dlon < -180) dlon += 360;
      const x = dlon * KM_PER_DEGREE * cos;
      const y = (clat - lat) * KM_PER_DEGREE;
      const km = Math.sqrt(x * x + y * y);
      if (km <= NEAR_KM) found.push({ km, dr, dc, r, c });
    }
  }
  found.sort((p, q) => p.km - q.km || p.dr - q.dr || p.dc - q.dc);
  return found;
}

/**
 * The current of the cell that the position is in, or else the nearest cell within NEAR_KM that has
 * one: { u, v, wave } or null. Throws Need.
 */
export function currentAt(field, lat, lon, hour, rem) {
  const [row, col] = cellOf(lat, lon);
  const own = lookAt(field, row, col, hour, rem);
  if (own === undefined) throw new Need(row, col, hour);
  if (own !== null) return own;
  for (const { r, c } of around(row, col, lat, lon)) {
    const there = lookAt(field, r, c, hour, rem);
    if (there === undefined) throw new Need(r, c, hour);
    if (there !== null) return there;
  }
  return null;
}

const wrap = (d) => (((d + 540) % 360) + 360) % 360 - 180;

/**
 * One step of STEP seconds from (lat, lon) at `rem` seconds after `hour`. { lat, lon, meters, calm }
 * and, when it ran ashore, `landed` with the last point in the water and the seconds into the step.
 */
export function step(field, land, lat, lon, hour, rem) {
  const now = currentAt(field, lat, lon, hour, rem);
  if (now === null) return { lat, lon, meters: 0, calm: true };
  const east = (now.u / 1000) * STEP;
  const north = (now.v / 1000) * STEP;
  const d = Math.sqrt(east * east + north * north);
  if (d === 0) return { lat, lon, meters: 0, calm: false };
  const theta = Math.atan2(east, north);
  const delta = d / (RADIUS_KM * 1000);
  const phi = rad(lat);
  const lat2 = Math.asin(
    Math.sin(phi) * Math.cos(delta) + Math.cos(phi) * Math.sin(delta) * Math.cos(theta),
  );
  const lon2 =
    rad(lon) +
    Math.atan2(
      Math.sin(theta) * Math.sin(delta) * Math.cos(phi),
      Math.cos(delta) - Math.sin(phi) * Math.sin(lat2),
    );
  const toLat = deg(lat2);
  const toLon = normLon(deg(lon2));
  const pieces = Math.ceil(d / PIECE_M);
  const dlon = wrap(toLon - lon);
  const point = (i) =>
    i === pieces
      ? [toLat, toLon]
      : [lat + (toLat - lat) * (i / pieces), normLon(lon + dlon * (i / pieces))];
  for (let i = 1; i <= pieces; i++) {
    const [plat, plon] = point(i);
    if (land(plat, plon)) {
      const [qlat, qlon] = point(i - 1);
      return {
        lat: i === 1 ? lat : qlat,
        lon: i === 1 ? lon : qlon,
        meters: (d * (i - 1)) / pieces,
        calm: false,
        landed: true,
        at: Math.floor((STEP * (i - 1)) / pieces),
      };
    }
  }
  return { lat: toLat, lon: toLon, meters: d, calm: false };
}

const whole = (x) => half(x * 1e6);
const wrapMicro = (x) => (x >= 180_000_000 ? x - 360_000_000 : x < -180_000_000 ? x + 360_000_000 : x);

/**
 * The hour `hour` to `hour + 1` for a bottle at (latU, lonU), in whole 1e-6 degrees. { latU, lonU,
 * meters, calm, u, v, wave } for the full hour, with `u`, `v` (whole mm/s) and `wave` (cm) there, or
 * { ended: { kind, latU, lonU, at }, meters } when it ran ashore. Throws Need.
 */
export function hourly(field, land, latU, lonU, hour) {
  let [lat, lon] = [latU / 1e6, lonU / 1e6];
  let meters = 0;
  let calm = true;
  for (let k = 0; k < STEPS_PER_HOUR; k++) {
    const s = step(field, land, lat, lon, hour, k * STEP);
    meters += s.meters;
    if (s.landed) {
      return {
        ended: {
          kind: "ashore",
          latU: whole(s.lat),
          lonU: wrapMicro(whole(s.lon)),
          at: hour * 3600 + k * STEP + s.at,
        },
        meters,
      };
    }
    calm = calm && s.calm;
    [lat, lon] = [s.lat, s.lon];
  }
  const [toLat, toLon] = [whole(lat), wrapMicro(whole(lon))];
  const there = currentAt(field, toLat / 1e6, toLon / 1e6, hour + 1, 0);
  return {
    latU: toLat,
    lonU: toLon,
    meters,
    calm,
    u: there && half(there.u),
    v: there && half(there.v),
    wave: there ? there.wave : null,
  };
}

/** The positions of a trip of up to `hours` hours: [[latU, lonU], ...] from the start. */
export function trip(field, land, latU, lonU, hour, hours) {
  const track = [[latU, lonU]];
  let meters = 0;
  let ended = null;
  let last = null;
  for (let i = 0; i < hours; i++) {
    const out = hourly(field, land, latU, lonU, hour + i);
    meters += out.meters;
    if (out.ended) {
      ended = out.ended;
      break;
    }
    [latU, lonU] = [out.latU, out.lonU];
    track.push([latU, lonU]);
    last = { u: out.u, v: out.v, wave: out.wave };
  }
  return { track, meters: half(meters), ended, last };
}

// ---- made up water, for the tests of both languages ----

/**
 * A field from a description: { kind: "uniform" | "circle" | "tide" | "none", ... , only? }.
 * `only` is [south, west, north, east], the cells that have a current at all.
 */
export function fieldOf(spec) {
  const inside = (clat, clon) =>
    !spec.only ||
    (clat >= spec.only[0] && clon >= spec.only[1] && clat < spec.only[2] && clon < spec.only[3]);
  return {
    look(row, col, hour) {
      const [clat, clon] = centerOf(row, col);
      if (spec.kind === "none" || !inside(clat, clon)) return null;
      if (spec.kind === "uniform") return { u: spec.u, v: spec.v, wave: spec.wave ?? null };
      if (spec.kind === "circle") {
        return {
          u: half(-spec.k * (clat - spec.lat)),
          v: half(spec.k * (clon - spec.lon)),
          wave: null,
        };
      }
      if (spec.kind === "tide") {
        const phase = ((hour % spec.period) + spec.period) % spec.period;
        const factor = (2 * phase - (spec.period - 1)) / (spec.period - 1);
        return {
          u: spec.drift_u + half(spec.u * factor),
          v: spec.drift_v + half(spec.v * factor),
          wave: null,
        };
      }
      throw new Error(`unknown water ${spec.kind}`);
    },
  };
}

/** Land from a list of boxes [south, west, north, east]. */
export function landOf(boxes) {
  return (lat, lon) =>
    boxes.some(([s, w, n, e]) => lat >= s && lon >= w && lat < n && lon < e);
}
