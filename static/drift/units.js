// Distances, speeds, and heights in the visitor's units: miles, miles per hour, and feet for
// American English, kilometers, kilometers per hour, and meters elsewhere. A choice made in the
// notes is kept in `localStorage` ("drift-units") and wins. Every number that the page writes goes
// through here.

export const KEY = "drift-units";
export const MILES_PER_KM = 0.621371;
const FEET_PER_METER = 3.28084;
const KMH_PER_MS = 3.6;
const MPH_PER_MS = 2.23694;
const FEET_PER_MILE = 5280;

const grouped = (n) => n.toLocaleString("en-US");

/** A number with one decimal under 10 and none from 10, without a trailing .0. */
function figure(value) {
  if (value >= 10) return grouped(Math.round(value));
  const rounded = Math.round(value * 10) / 10;
  return rounded >= 10 ? grouped(Math.round(rounded)) : String(rounded);
}

/** `value` rounded to a multiple of `step` (none for 0). */
const stepped = (value, step) => (step > 0 ? Math.round(value / step) * step : value);

/** The longest round length (1, 2, or 5 times a power of ten) that is at most `limit`. */
function nice(limit) {
  const power = 10 ** Math.floor(Math.log10(limit));
  let best = power;
  for (const m of [2, 5, 10]) if (power * m <= limit) best = power * m;
  return best;
}

/**
 * The units of a visitor. `storage` is anything with getItem and setItem (or null, or one that
 * throws, when the browser does not allow it).
 */
export function createUnits({ language = "en", storage = null } = {}) {
  const read = () => {
    try {
      const value = storage?.getItem(KEY);
      return value === "imperial" || value === "metric" ? value : null;
    } catch {
      return null;
    }
  };
  let system = read() ?? (language === "en-US" ? "imperial" : "metric");
  const listeners = new Set();

  const units = {
    get system() {
      return system;
    },
    get imperial() {
      return system === "imperial";
    },
    /** Chooses a system and remembers it. */
    set(next) {
      if (next !== "imperial" && next !== "metric") return;
      if (next === system) return;
      system = next;
      try {
        storage?.setItem(KEY, next);
      } catch {
        // the choice lasts until the page is closed
      }
      for (const fn of listeners) fn(system);
    },
    onChange(fn) {
      listeners.add(fn);
    },
    /** `312 miles`, `1 mile`, `0.6 miles`, `1,240 km`. `step` rounds to a multiple of it, in the unit shown. */
    distance(km, step = 0) {
      if (system === "imperial") {
        const text = figure(stepped(km * MILES_PER_KM, step));
        return `${text} ${text === "1" ? "mile" : "miles"}`;
      }
      return `${figure(stepped(km, step))} km`;
    },
    /** A speed in m/s: `1.2 mph`, `1.9 km/h`. */
    speed(ms) {
      const value = Math.round(ms * (system === "imperial" ? MPH_PER_MS : KMH_PER_MS) * 10) / 10;
      return `${value} ${system === "imperial" ? "mph" : "km/h"}`;
    },
    /** A height in meters: `7 feet`, `1 foot`, `2.1 m`. */
    height(m) {
      if (system === "imperial") {
        const feet = Math.round(m * FEET_PER_METER);
        return `${feet} ${feet === 1 ? "foot" : "feet"}`;
      }
      return `${Math.round(m * 10) / 10} m`;
    },
    /** A sentence of the server with kilometers in it, in the units shown: `8 km from X` is `5 miles from X`. */
    place(text) {
      if (system !== "imperial" || !text) return text;
      return text.replace(/(\d[\d,]*(?:\.\d+)?) km\b/g, (_, n) => units.distance(Number(n.replace(/,/g, ""))));
    },
    /** The scale of the chart for a length of a pixel in km: { px, text } of the longest round length of at most `maxPx`. */
    scale(kmPerPx, maxPx = 110) {
      if (system === "imperial") {
        const miles = kmPerPx * MILES_PER_KM;
        if (miles * maxPx < 1) {
          const feet = nice((miles * FEET_PER_MILE) * maxPx);
          return { px: feet / (miles * FEET_PER_MILE), text: `${grouped(feet)} ft` };
        }
        const length = nice(miles * maxPx);
        return { px: length / miles, text: `${grouped(length)} mi` };
      }
      if (kmPerPx * maxPx < 1) {
        const meters = nice(kmPerPx * 1000 * maxPx);
        return { px: meters / (kmPerPx * 1000), text: `${grouped(meters)} m` };
      }
      const length = nice(kmPerPx * maxPx);
      return { px: length / kmPerPx, text: `${grouped(length)} km` };
    },
  };
  return units;
}
