// A made up sea for the browser tests of the page: 100 bottles (ids 1 to 100, those of the fleet) with
// random walks of 5 years from a fixed seed, in the currents of a few gyres and a jet off Cape Cod.
// 70 are at sea now and 30 are ashore. It answers like the server does: `sea()` is /api/sea,
// `detail(id)` is /api/bottles/ID, `flow()` is /api/flow, and `words()` is /api/words.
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

const FIRST = ["Patient", "Quiet", "Bright", "Slow", "Lucky", "Brave", "Calm", "Gentle", "Steady", "Plain"];
const SECOND = ["Lantern", "Heron", "Anchor", "Compass", "Harbor", "Pebble", "Ember", "Sparrow", "Ladder", "Orchard"];
const GLASSES = ["green", "amber", "blue", "clear"];
const TOWNS = ["Newport, Rhode Island", "Horta, Portugal", "Funchal, Portugal", "Nuuk, Greenland", "Rethymno, Greece", "Hilo, Hawaii"];

/** The land that the page's server has, as the made up sea needs it. */
function loadLand() {
  const bytes = readFileSync(new URL("../data/land.bin", import.meta.url));
  return buildIndex(parseLand(new Uint8Array(bytes)));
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

/** 100 bottles, 70 at sea and 30 ashore, at `now` (seconds since 1970). */
export function madeUpSea({ now = 1_798_700_000, seed = 20_261_231 } = {}) {
  const land = loadLand();
  const rng = mulberry(seed);
  const hourNow = Math.floor(now / HOUR);
  const byId = new Map();
  const random = (lo, hi) => lo + rng() * (hi - lo);

  for (let id = 1; id <= 100; id++) {
    const wantAshore = id % 10 >= 7; // 3 of each 10
    for (let tries = 0; tries < 4000; tries++) {
      // a third of them start in the North Atlantic, where the page opens
      const atlantic = id % 3 === 0;
      const [lat, lon] = atlantic ? [random(27, 48), random(-70, -15)] : [random(-55, 62), random(-180, 180)];
      if (isLand(land, lat, lon) || nearestLand(land, lat, lon, 150)) continue;
      const days = wantAshore ? Math.floor(random(40, DAYS)) : Math.floor(random(30, DAYS));
      const { places, ashore } = walk(land, rng, lat, lon, days);
      if (ashore !== wantAshore) continue;
      byId.set(id, bottleFrom(id, places, ashore));
      break;
    }
    if (!byId.has(id)) throw new Error(`no walk for bottle ${id}`);
  }

  /** Where a bottle came to, with the hour of each place; ashore ones ended some days before now. */
  function bottleFrom(id, places, ashore) {
    const days = places.length - 1;
    // a bottle that came ashore did so some days before now, at least 3
    const endedDaysAgo = ashore ? Math.floor(random(3, Math.max(4, DAYS - days))) : 0;
    const lastHour = hourNow - endedDaysAgo * 24;
    const firstHour = lastHour - days * 24;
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
    let [lat, lon] = [b.lat, b.lon];
    const points = [];
    for (let h = 0; h < 168; h++) {
      const [u, v] = currentAt(lat, lon);
      lat += (v * 3.6) / KM_PER_DEGREE;
      lon = normLon(lon + (u * 3.6) / (KM_PER_DEGREE * Math.max(Math.cos((lat * Math.PI) / 180), 0.1)));
      points.push([Math.round(lat * 1e4) / 1e4, Math.round(lon * 1e4) / 1e4]);
    }
    return { made: now - 3600, hour: b.lastHour, ashore: false, points };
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
        from_place: null,
        lat: b.lat,
        lon: b.lon,
        hour: b.lastHour,
        km: b.km,
        crest: b.crest,
        ended: b.state === "sea" ? null : b.lastHour * HOUR,
        place: b.state === "sea" ? `Near ${b.town}` : `4 km from ${b.town}`,
        current: c ? { u: c[0], v: c[1], wave: 1.8 } : null,
        track: trackOf(b),
        passed: [],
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
    /** The answer of /api/words. */
    words: () => ({ first: FIRST, second: SECOND }),
  };
}
