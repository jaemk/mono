// A made up sea for the browser tests of the page: 100 bottles (ids 1 to 100, those of the fleet) with
// random walks of 5 years from a fixed seed, in the currents of a few gyres and a jet off Cape Cod, and
// two of a visitor's (1001, 1002). 26 of the fleet are at sea now and 74 are ashore, as the real one
// is after five years. It answers like the server does: `sea()` is /api/sea,
// `detail(id)` is /api/bottles/ID, `flow()` is /api/flow, `tracks()` is /api/tracks, and `words()` is /api/words.
//
// Usage: const sea = madeUpSea({ now: 1798700000 }); sea.sea(); sea.detail(7);

import { readFileSync } from "node:fs";
import { KM_PER_DEGREE, buildIndex, isLand, nearestLand, normLon, parseLand } from "../../../bin/drift-geo.mjs";

export const DAYS = 5 * 365;
const HOUR = 3600;

/** A generator of numbers in [0, 1) that gives the same ones for the same seed. */
export function mulberry(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// center latitude, center longitude, sense (1 is clockwise), size in degrees
const GYRES = [
  [30, -45, 1, 22],
  [30, -150, 1, 28],
  [-28, -15, -1, 22],
  [-28, -110, -1, 28],
  [-28, 80, -1, 25],
  [58, -38, -1, 14],
];

/** The current of the made up sea in m/s at a place: [east, north]. */
export function currentAt(lat, lon) {
  let [u, v] = [0, 0];
  for (const [clat, clon, sense, sigma] of GYRES) {
    let dlon = lon - clon;
    dlon -= 360 * Math.round(dlon / 360);
    const [dx, dy] = [dlon * Math.cos((lat * Math.PI) / 180), lat - clat];
    const f = (0.45 * Math.exp(-(dx * dx + dy * dy) / (2 * sigma * sigma))) / sigma;
    u += sense * f * dy;
    v -= sense * f * dx;
  }
  // a jet from Cape Hatteras across the Atlantic
  if (lon > -78 && lon < -30) {
    const ridge = 36 + (lon + 78) * 0.2;
    u += 0.9 * Math.exp(-((lat - ridge) ** 2) / (2 * 2.2 ** 2)) * Math.min((lon + 78) / 6, 1) * Math.min((-30 - lon) / 10, 1);
  }
  return [u, v];
}

const wrapMilli = (x) => (((x + 180000) % 360000) + 360000) % 360000 - 180000;

/** The tail of /api/sea from places [[lat, lon], ...]: the first in 1e-3 degrees, then the steps. */
export function encodeTail(places) {
  const out = [];
  let [la, lo] = [0, 0];
  for (const [lat, lon] of places) {
    const [a, o] = [Math.round(lat * 1000), Math.round(lon * 1000)];
    out.push(a - la, wrapMilli(o - lo));
    [la, lo] = [a, o];
  }
  return out;
}

/**
 * The bytes of /api/tracks for `today` (days since 1970) and bottles `{ id, first, places: [[lat, lon], ...] }`,
 * one place for each day from the day `first`. Longitudes go on past 180 where a trip crosses it.
 */
export function encodeTracks(today, list) {
  const parts = [Buffer.alloc(16)];
  parts[0].write("DTRK", 0, "latin1");
  [1, today, list.length].forEach((x, i) => parts[0].writeUInt32LE(x, 4 + i * 4));
  for (const { id, first, places } of list) {
    const head = Buffer.alloc(20);
    [id, first, places.length].forEach((x, i) => head.writeUInt32LE(x, i * 4));
    const milli = places.map(([lat, lon]) => [Math.round(lat * 1000), Math.round(lon * 1000)]);
    head.writeInt32LE(milli[0][0], 12);
    head.writeInt32LE(milli[0][1], 16);
    const steps = Buffer.alloc((places.length - 1) * 4);
    for (let i = 1; i < milli.length; i++) {
      steps.writeInt16LE(Math.max(-32768, Math.min(32767, milli[i][0] - milli[i - 1][0])), (i - 1) * 4);
      steps.writeInt16LE(Math.max(-32768, Math.min(32767, wrapMilli(milli[i][1] - milli[i - 1][1]))), (i - 1) * 4 + 2);
    }
    parts.push(head, steps);
  }
  return Buffer.concat(parts);
}

const FIRST = ["Patient", "Quiet", "Bright", "Slow", "Lucky", "Brave", "Calm", "Gentle", "Steady", "Plain"];
const SECOND = ["Lantern", "Heron", "Anchor", "Compass", "Harbor", "Pebble", "Ember", "Sparrow", "Ladder", "Orchard"];
const GLASSES = ["green", "amber", "blue", "clear"];
const TOWNS = ["Newport, Rhode Island", "Horta, Portugal", "Funchal, Portugal", "Nuuk, Greenland", "Rethymno, Greece", "Hilo, Hawaii"];

/** The land that the page's server has, as the made up sea needs it. */
function loadLand() {
  const bytes = readFileSync(new URL("../data/land.bin", import.meta.url));
  return buildIndex(parseLand(new Uint8Array(bytes)));
}

let sharedLand = null;
const four = (x) => Math.round(x * 1e4) / 1e4;

/** The places of the week after a place, one for each hour, in the currents of the made up sea. */
export function weekFrom(lat, lon) {
  const points = [];
  for (let h = 0; h < 168; h++) {
    const [u, v] = currentAt(lat, lon);
    lat += (v * 3.6) / KM_PER_DEGREE;
    lon = normLon(lon + (u * 3.6) / (KM_PER_DEGREE * Math.max(Math.cos((lat * Math.PI) / 180), 0.1)));
    points.push([four(lat), four(lon)]);
  }
  return points;
}

/** The answer of /api/preview for a place: { status, body }, as the server answers it. */
export function previewAt(lat, lon) {
  sharedLand ??= loadLand();
  const fails = (la, lo) => isLand(sharedLand, la, lo) || nearestLand(sharedLand, la, lo, 3) !== null;
  if (!fails(lat, lon)) {
    const [u, v] = currentAt(lat, lon);
    return { status: 200, body: { lat, lon, current: { u: Math.round(u * 20) / 20, v: Math.round(v * 20) / 20 } } };
  }
  const why = isLand(sharedLand, lat, lon) ? "That place is on land." : "That place is less than 3 km from land.";
  for (let km = 1; km <= 300; km += km < 20 ? 1 : 5) {
    for (let k = 0; k < 16; k++) {
      const a = (k * 22.5 * Math.PI) / 180;
      const la = four(lat + (km * Math.cos(a)) / KM_PER_DEGREE);
      const lo = four(normLon(lon + (km * Math.sin(a)) / (KM_PER_DEGREE * Math.max(Math.cos((la * Math.PI) / 180), 0.1))));
      if (Math.abs(la) < 89 && !fails(la, lo)) {
        return { status: 422, body: { error: `${why} The nearest place that works is marked.`, suggest: { lat: la, lon: lo } } };
      }
    }
  }
  return { status: 422, body: { error: `${why} There is no place that works nearby.` } };
}

/**
 * Walks a bottle for up to `days` days from a place, one day a step, with a little noise. Returns the
 * places, one for each day including the first, and whether it came ashore (the last place is on
 * land then, the one before it still in water).
 */
function walk(land, rng, lat, lon, days) {
  const places = [[lat, lon]];
  for (let d = 0; d < days; d++) {
    const [u, v] = currentAt(lat, lon);
    const [nu, nv] = [u + (rng() - 0.5) * 0.16, v + (rng() - 0.5) * 0.16];
    const nlat = lat + (nv * 86.4) / KM_PER_DEGREE;
    const nlon = normLon(lon + (nu * 86.4) / (KM_PER_DEGREE * Math.max(Math.cos((lat * Math.PI) / 180), 0.1)));
    if (Math.abs(nlat) > 68) {
      lat = lat > 0 ? 68 : -68;
      places.push([lat, lon]);
      continue;
    }
    if (isLand(land, nlat, nlon)) {
      places.push([nlat, nlon]);
      return { places, ashore: true };
    }
    [lat, lon] = [nlat, nlon];
    places.push([lat, lon]);
  }
  return { places, ashore: false };
}

const distanceKm = (a, b) => {
  const dlon = normLon(b[1] - a[1]);
  return Math.hypot(dlon * Math.cos((a[0] * Math.PI) / 180), b[0] - a[0]) * KM_PER_DEGREE;
};

/** The hour of January 1, 2022 at 00:00 UTC, when the fleet was dropped. */
export const FLEET_HOUR = 455_832;
/** The visitors' bottles that the made up sea has besides the fleet. */
export const VISITORS = [1001, 1002];

/**
 * 100 bottles dropped on January 1, 2022, of which 26 are at sea at `now` (seconds since 1970) and 74
 * ashore, the last of them ended some time since. Two of a visitor's: 1001 at sea, dropped 20 days ago,
 * and 1002, ashore for 4 days.
 */
export function madeUpSea({ now = 1_798_700_000, seed = 20_261_231 } = {}) {
  const land = loadLand();
  const rng = mulberry(seed);
  const hourNow = Math.floor(now / HOUR);
  const byId = new Map();
  const random = (lo, hi) => lo + rng() * (hi - lo);

  for (let id = 1; id <= 100; id++) {
    const atSea = id === 1 || id % 4 === 2; // 26 of 100
    for (let tries = 0; tries < 6000; tries++) {
      // a third of them start in the North Atlantic, where the page opens
      const atlantic = id % 3 === 0 || (atSea && id % 8 === 2);
      const [lat, lon] = atlantic ? [random(27, 48), random(-70, -15)] : [random(-55, 62), random(-180, 180)];
      if (isLand(land, lat, lon) || nearestLand(land, lat, lon, 150)) continue;
      const days = atSea ? DAYS : Math.floor(random(40, DAYS));
      const { places, ashore } = walk(land, rng, lat, lon, days);
      if (ashore === atSea) continue;
      const firstHour = FLEET_HOUR;
      byId.set(id, bottleFrom(id, places, ashore, firstHour, ashore ? firstHour + (places.length - 1) * 24 : hourNow));
      break;
    }
    if (!byId.has(id)) throw new Error(`no walk for bottle ${id}`);
  }

  // a visitor's bottles: one at sea since 20 days, one that came ashore 4 days ago after 30
  for (const [id, atSea] of [[1001, true], [1002, false]]) {
    for (let tries = 0; tries < 6000; tries++) {
      const [lat, lon] = atSea ? [random(30, 45), random(-68, -40)] : [random(36, 42), random(-74, -66)];
      if (isLand(land, lat, lon) || nearestLand(land, lat, lon, atSea ? 150 : 5)) continue;
      const { places, ashore } = walk(land, rng, lat, lon, atSea ? 20 : 60);
      if (ashore === atSea || (!atSea && places.length < 12)) continue;
      const lastHour = atSea ? hourNow : hourNow - 4 * 24;
      const b = bottleFrom(id, places, ashore, lastHour - (places.length - 1) * 24, lastHour);
      b.fromPlace = "8 km from Charlestown, Rhode Island";
      byId.set(id, b);
      break;
    }
    if (!byId.has(id)) throw new Error(`no walk for bottle ${id}`);
  }

  /** A bottle from the places of its walk, one for each day from `firstHour` to `lastHour`. */
  function bottleFrom(id, places, ashore, firstHour, lastHour) {
    let km = 0;
    for (let i = 1; i < places.length; i++) km += distanceKm(places[i - 1], places[i]);
    const [lat, lon] = places[places.length - 1];
    return {
      id,
      name: `${FIRST[Math.floor(rng() * FIRST.length)]} ${SECOND[Math.floor(rng() * SECOND.length)]}`,
      glass: GLASSES[Math.floor(rng() * 4)],
      state: ashore ? "ashore" : "sea",
      places,
      firstHour,
      lastHour,
      km: Math.round(km),
      lat: Math.round(lat * 1e4) / 1e4,
      lon: Math.round(lon * 1e4) / 1e4,
      crest: rng() < 0.4 ? Math.round(random(6, 9) * 10) / 10 : null,
      town: TOWNS[Math.floor(rng() * TOWNS.length)],
      fromPlace: null,
    };
  }

  const current = (b) => {
    if (b.state !== "sea" || b.id % 23 === 0) return null;
    const [u, v] = currentAt(b.lat, b.lon);
    return [Math.round(u * 20) / 20, Math.round(v * 20) / 20];
  };

  /** The places of a bottle for each hour from its first, the last 3 days by the hour. */
  function trackOf(b) {
    const out = [];
    const n = b.places.length;
    for (let i = 0; i < n; i++) {
      const hour = b.firstHour + i * 24;
      if (i < n - 4) out.push([hour, ...b.places[i].map((x) => Math.round(x * 1e4) / 1e4)]);
      else if (i < n - 1) {
        for (let h = 0; h < 24; h++) {
          const f = h / 24;
          const [a, c] = [b.places[i], b.places[i + 1]];
          out.push([hour + h, a[0] + (c[0] - a[0]) * f, a[1] + normLon(c[1] - a[1]) * f].map((x, k) => (k ? Math.round(x * 1e4) / 1e4 : x)));
        }
      }
    }
    out.push([b.lastHour, b.lat, b.lon]);
    return out;
  }

  function forecastOf(b) {
    if (b.state !== "sea") return null;
    return { made: now - 3600, hour: b.lastHour, ashore: false, points: weekFrom(b.lat, b.lon) };
  }

  const tailOf = (b) => {
    const days = Math.min(b.places.length - 1, 30);
    if (b.state !== "sea") return [];
    return encodeTail(b.places.slice(b.places.length - 1 - days, b.places.length - 1));
  };

  return {
    now,
    ids: [...byId.keys()],
    bottle: (id) => byId.get(id),
    atSea: () => [...byId.values()].filter((b) => b.state === "sea").length,
    /** The answer of /api/sea. */
    sea() {
      return {
        now,
        bottles: [...byId.values()].map((b) => ({
          id: b.id,
          name: b.name,
          glass: b.glass,
          state: b.state,
          from: b.places[0].map((x) => Math.round(x * 1e4) / 1e4),
          lat: b.lat,
          lon: b.lon,
          hour: b.lastHour,
          current: current(b),
          km: b.km,
          dropped: b.firstHour * HOUR,
          ended: b.state === "sea" ? null : b.lastHour * HOUR,
          place: b.state === "sea" ? null : `4 km from ${b.town}`,
          tail: tailOf(b),
        })),
      };
    },
    /** The answer of /api/bottles/ID/forecast: a new forecast, made at `now`. */
    forecast(id) {
      const f = byId.has(id) ? forecastOf(byId.get(id)) : null;
      return f && { ...f, made: now };
    },
    /** The answer of /api/bottles/ID, or null for a number that nobody has. */
    detail(id) {
      const b = byId.get(id);
      if (!b) return null;
      const c = current(b);
      const near = nearestLand(land, b.lat, b.lon, 300);
      return {
        id: b.id,
        name: b.name,
        glass: b.glass,
        state: b.state,
        dropped: b.firstHour * HOUR,
        from: b.places[0],
        from_place: b.fromPlace,
        lat: b.lat,
        lon: b.lon,
        hour: b.lastHour,
        km: b.km,
        crest: b.crest,
        ended: b.state === "sea" ? null : b.lastHour * HOUR,
        place: b.state === "sea" ? `Near ${b.town}` : `4 km from ${b.town}`,
        current: c ? { u: c[0], v: c[1], wave: 1.8 } : null,
        track: trackOf(b),
        // two passes of one town 20 days apart (one of them the closer), and one of another, each in the last 120 days
        passed: b.places.length > 150 ? [[b.lastHour - 24 * 100, 31, b.town], [b.lastHour - 24 * 80, 18, b.town], [b.lastHour - 24 * 50, 44, "Horta, Portugal"]] : [],
        waves: b.crest ? [[b.firstHour + 24 * 40, b.crest]] : [],
        forecast: forecastOf(b),
        land: near ? { km: Math.round(near.km * 10) / 10, bearing: 90 } : null,
      };
    },
    /** The bytes of /api/flow: the made up currents on the grid of 1 degree, none on land. */
    flow() {
      const out = Buffer.alloc(20 + 180 * 360 * 2);
      out.write("DFLW", 0, "latin1");
      [1, Math.floor(now / 86400), 180, 360].forEach((x, i) => out.writeUInt32LE(x, 4 + i * 4));
      for (let row = 0; row < 180; row++) {
        for (let col = 0; col < 360; col++) {
          const [lat, lon] = [row - 89.5, col - 179.5];
          const at = 20 + (row * 360 + col) * 2;
          if (Math.abs(lat) > 80 || isLand(land, lat, lon)) {
            out.writeInt8(-128, at);
            out.writeInt8(-128, at + 1);
          } else {
            const [u, v] = currentAt(lat, lon);
            out.writeInt8(Math.max(-127, Math.min(127, Math.round(u / 0.02))), at);
            out.writeInt8(Math.max(-127, Math.min(127, Math.round(v / 0.02))), at + 1);
          }
        }
      }
      return out;
    },
    /** The bytes of /api/tracks: a place a day for each bottle up to yesterday, and the end of those that are ashore. */
    tracks() {
      const today = Math.floor(now / 86400);
      const list = [...byId.values()]
        .sort((a, b) => a.id - b.id)
        .map((b) => {
          const first = Math.floor(b.firstHour / 24);
          const last = b.state === "sea" ? Math.min(b.places.length - 1, today - 1 - first) : b.places.length - 1;
          return { id: b.id, first, places: b.places.slice(0, last + 1) };
        });
      return encodeTracks(today, list);
    },
    /** The answer of /api/words. */
    words: () => ({ first: FIRST, second: SECOND }),
  };
}
