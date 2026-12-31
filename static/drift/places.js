// The places that a bottle can be dropped at from a list, and the reading of coordinates that a visitor types.
// Every place of the list is one of the fleet's starting places (bin/drift-fleet.mjs), which are known to work.

/** [{ group, places: [{ name, lat, lon }] }] */
export const GROUPS = [
  {
    group: "North Atlantic",
    places: [
      { name: "Off Rhode Island", lat: 41.28, lon: -71.62 },
      { name: "The Gulf Stream off Virginia", lat: 37, lon: -72 },
      { name: "South of the Grand Banks", lat: 42, lon: -50 },
      { name: "The Sargasso Sea", lat: 30, lon: -50 },
      { name: "West of Ireland", lat: 50, lon: -15 },
    ],
  },
  {
    group: "South Atlantic",
    places: [
      { name: "Off Brazil", lat: -5, lon: -30 },
      { name: "Off Rio de Janeiro", lat: -25, lon: -40 },
      { name: "The middle of the South Atlantic", lat: -30, lon: -10 },
      { name: "The Benguela Current", lat: -30, lon: 12 },
    ],
  },
  {
    group: "Indian Ocean",
    places: [
      { name: "East of Madagascar", lat: -25, lon: 55 },
      { name: "The Arabian Sea", lat: 10, lon: 60 },
      { name: "East of Sri Lanka", lat: 8, lon: 85 },
      { name: "Southwest of Java", lat: -12, lon: 100 },
      { name: "Off Western Australia", lat: -20, lon: 110 },
    ],
  },
  {
    group: "Pacific",
    places: [
      { name: "East of Japan", lat: 38, lon: 146 },
      { name: "West of Hawaii", lat: 19, lon: -160 },
      { name: "Off Southern California", lat: 33, lon: -122 },
      { name: "North of the Galapagos", lat: 5, lon: -90 },
      { name: "French Polynesia", lat: -20, lon: -150 },
    ],
  },
  {
    group: "Mediterranean and Caribbean",
    places: [
      { name: "The central Mediterranean", lat: 35, lon: 18 },
      { name: "The Alboran Sea", lat: 36, lon: -3.5 },
      { name: "The Caribbean", lat: 14, lon: -75 },
      { name: "The Gulf of Mexico", lat: 25, lon: -90 },
      { name: "The Florida Straits", lat: 26, lon: -79.5 },
    ],
  },
];

/** What is said beside a field that has something else in it. */
export const DEGREES_HELP = {
  lat: "Latitude goes from 90 S to 90 N.",
  lon: "Longitude goes from 180 W to 180 E.",
};

const LIMIT = { lat: 90, lon: 180 };
const LETTERS = { lat: { n: 1, s: -1 }, lon: { e: 1, w: -1 } };

/**
 * A latitude (`axis` "lat") or a longitude ("lon") as a number of degrees, from `41.3`, `-71.6`, `41.3 N`,
 * `71.6 W`, and the same with a comma for the decimal point. Null for anything else, a letter of the other
 * axis, a letter together with a minus sign, and a number out of range.
 */
export function parseDegrees(text, axis) {
  const m = /^([+-]?)(\d+(?:[.,]\d+)?|[.,]\d+)\s*\u00b0?\s*([a-z]?)$/i.exec(String(text ?? "").trim());
  if (!m) return null;
  const [, sign, digits, letter] = m;
  const value = Number(digits.replace(",", "."));
  if (!Number.isFinite(value) || value > LIMIT[axis]) return null;
  if (!letter) return sign === "-" ? -value : value;
  const side = LETTERS[axis][letter.toLowerCase()];
  return side === undefined || sign === "-" ? null : side * value;
}
