// What was measured around the pond: when to ask for it, and how to say it.

const HOUR = 3600;

/** The latest of something at a time: its value, and when it was measured. */
export function latest(rows, time, name, at) {
  const row = rows.findLast((r) => r.from <= time && r[name] !== undefined);
  return row && { value: row[name], at: row[at] };
}

/**
 * When to ask again. The reading of the next hour is there a minute and a half before it or not
 * at all, so once in the last minute, at a time that not every page picks. And once some minutes
 * into the hour, in case the clock here is off.
 */
export function nextAsk(now, random = Math.random()) {
  const hour = Math.floor(now / HOUR) * HOUR;
  const times = [hour + 90 + random * 300, hour + HOUR - 50 + random * 35, hour + HOUR + 90 + random * 300];
  return times.find((time) => time > now + 30);
}

const fahrenheit = (tenths) => Math.round(tenths * 0.18 + 32);
const miles = (tenths) => Math.round(tenths / 16.09344);

const POINTS = ["north", "northeast", "east", "southeast", "south", "southwest", "west", "northwest"];

export const degrees = (tenths) => `${fahrenheit(tenths)}\u00a0\u00b0F`;

export function wind(tenths, from) {
  const speed = miles(tenths);
  if (speed === 0) return "Calm";
  const way = from === undefined ? "" : ` from the ${POINTS[Math.round(from / 45) % 8]}`;
  return `${speed} mph${way}`;
}

/** Where the sea stands beside the predicted tide, from millimeters. */
export function surge(mm) {
  const inches = Math.round(Math.abs(mm) / 25.4);
  if (inches === 0) return "As high as predicted";
  return `${inches} ${inches === 1 ? "inch" : "inches"} ${mm > 0 ? "above" : "below"} the predicted tide`;
}

/** All of it at a time, as rows of a name, words, and when and where that was measured. */
export function conditions(rows, time) {
  const [montauk, westerly] = ["Montauk", "Westerly airport"];
  const get = (name, at) => latest(rows, time, name, at);
  const all = [];
  const add = (name, found, words, place) =>
    found && all.push({ name, words: words(found.value), at: found.at, place });
  add("Water", get("water", "waterAt"), degrees, montauk);
  add("Air", get("air", "weatherAt"), degrees, westerly);
  const row = rows.findLast((r) => r.from <= time && r.wind !== undefined);
  const gusts = row?.gust > row?.wind ? `, gusts of ${miles(row.gust)}` : "";
  add("Wind", get("wind", "weatherAt"), (value) => wind(value, row.windFrom) + gusts, westerly);
  add("Sky", get("sky", "weatherAt"), (value) => value, westerly);
  add("Sea", get("surge", "seaAt"), surge, montauk);
  return all;
}

/** The same in a line, or nothing when nothing was measured. */
export function inShort(rows, time) {
  const words = Object.fromEntries(conditions(rows, time).map((c) => [c.name, c.words]));
  const air = [words.Sky, words.Air].filter(Boolean).join(", ");
  const blows = words.Wind && (words.Wind === "Calm" ? "calm" : `wind ${words.Wind.replace(/ from.*|,.*/, "")}`);
  const line = [air?.replace(/ and Fog\/Mist/, ""), blows, words.Water && `water ${words.Water}`].filter(Boolean).join(", ");
  // A number and its unit stay on one line.
  return line && (line[0].toUpperCase() + line.slice(1)).replace(/(\d) /g, "$1\u00a0");
}
