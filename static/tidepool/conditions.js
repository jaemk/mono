// What was measured around a pool: when to ask for it, and how to say it.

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

/** How hard it rains by what the airport says, from 0 to 1. */
export function rainOf(sky = "") {
  const falls = (part) => {
    if (/vicinity|snow/i.test(part) || !/rain|drizzle|shower|thunderstorm/i.test(part)) return 0;
    if (/heavy/i.test(part)) return 1;
    if (/drizzle/i.test(part)) return 0.15;
    return /light/i.test(part) ? 0.35 : 0.65;
  };
  return Math.max(...sky.split(" and ").map(falls));
}

/** How hard it snows, in the same way. What the wind only lifts off the ground is not counted. */
export function snowOf(sky = "") {
  const falls = (part) => {
    if (/vicinity|blowing|drifting/i.test(part) || !/snow/i.test(part)) return 0;
    if (/heavy/i.test(part)) return 1;
    return /light/i.test(part) ? 0.35 : 0.65;
  };
  return Math.max(...sky.split(" and ").map(falls));
}

/** What is only drawn changes within the first ten minutes of an hour, not all at once. */
function turning(rows, time, name) {
  const i = rows.findLastIndex((r) => r.from <= time && r[name] !== undefined);
  if (i < 0) return null;
  const before = rows.slice(0, i).findLast((r) => r[name] !== undefined) ?? rows[i];
  return { from: before[name], to: rows[i][name], part: Math.min(1, (time - rows[i].from) / 600) };
}

function falling(rows, time, of) {
  const sky = turning(rows, time, "sky");
  if (!sky) return 0;
  const [from, to] = [of(sky.from), of(sky.to)];
  return from + (to - from) * sky.part;
}

/** How hard it rains or snows at a time, from 0 to 1. */
export const rain = (rows, time) => falling(rows, time, rainOf);
export const snow = (rows, time) => falling(rows, time, snowOf);

/** Where something comes from at a time, in degrees, or `usual` when nobody says. */
function comesFrom(rows, time, name, usual) {
  const way = turning(rows, time, name);
  if (!way) return usual;
  // The short way around.
  const turn = ((way.to - way.from + 540) % 360) - 180;
  return (way.from + turn * way.part + 360) % 360;
}

export const windFrom = (rows, time, place) => comesFrom(rows, time, "windFrom", place.wind);

/** Where the waves over the pool come from: the sea, or the wind where the sea does not get in. */
export const wavesFrom = (rows, time, place) =>
  place.open ? comesFrom(rows, time, "wavesFrom", place.waves) : windFrom(rows, time, place);

const fahrenheit = (tenths) => Math.round(tenths * 0.18 + 32);
const miles = (tenths) => Math.round(tenths / 16.09344);

const feet = (cm) => Math.round(cm / 30.48);

const POINTS = ["north", "northeast", "east", "southeast", "south", "southwest", "west", "northwest"];

export const degrees = (tenths) => `${fahrenheit(tenths)}\u00a0\u00b0F`;

export function wind(tenths, from) {
  const speed = miles(tenths);
  if (speed === 0) return "Calm";
  return `${speed} mph${fromThe(from)}`;
}

const fromThe = (from) => (from === undefined ? "" : ` from the ${POINTS[Math.round(from / 45) % 8]}`);

/** How high the waves are out at sea, from centimeters. */
export function waves(cm, from) {
  const high = feet(cm);
  if (high === 0) return "Hardly any";
  return `${high} ${high === 1 ? "foot" : "feet"}${fromThe(from)}`;
}

/** Where the sea stands beside the predicted tide, from millimeters. */
export function surge(mm) {
  const inches = Math.round(Math.abs(mm) / 25.4);
  if (inches === 0) return "As predicted";
  return `${inches} ${inches === 1 ? "inch" : "inches"} ${mm > 0 ? "higher" : "lower"} than predicted`;
}

/** All of it at a time, as rows of a name, words, and when and where that was measured. */
export function conditions(rows, time, { gauge, water = gauge, stations, airport, buoy }) {
  const get = (name, at) => latest(rows, time, name, at);
  const all = [];
  const add = (name, found, words, source) =>
    found && all.push({ name, words: words(found.value), at: found.at, source });
  const { waterStation } = rows.findLast((r) => r.from <= time && r.water !== undefined) ?? {};
  add("Water", get("water", "waterAt"), degrees, stations?.[waterStation] ?? water);
  add("Air", get("air", "weatherAt"), degrees, airport);
  const row = rows.findLast((r) => r.from <= time && r.wind !== undefined);
  const gusts = row?.gust > row?.wind ? `, gusts of ${miles(row.gust)}` : "";
  add("Wind", get("wind", "weatherAt"), (value) => wind(value, row.windFrom) + gusts, airport);
  add("Sky", get("sky", "weatherAt"), (value) => value, airport);
  add("Sea", get("surge", "seaAt"), surge, gauge);
  const sea = rows.findLast((r) => r.from <= time && r.waves !== undefined);
  add("Waves", get("waves", "wavesAt"), (value) => waves(value, sea.wavesFrom), stations?.[sea?.wavesStation] ?? buoy);
  return all;
}

/** The same in a line, or nothing when nothing was measured. */
export function inShort(rows, time, place) {
  const words = Object.fromEntries(conditions(rows, time, place).map((c) => [c.name, c.words]));
  const air = [words.Sky, words.Air].filter(Boolean).join(", ");
  const blows = words.Wind && (words.Wind === "Calm" ? "calm" : `wind ${words.Wind.replace(/ from.*|,.*/, "")}`);
  const line = [air?.replace(/ and Fog\/Mist/, ""), blows, words.Water && `water ${words.Water}`].filter(Boolean).join(", ");
  // A number and its unit stay on one line.
  return line && (line[0].toUpperCase() + line.slice(1)).replace(/(\d) /g, "$1\u00a0");
}
