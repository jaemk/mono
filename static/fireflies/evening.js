// An evening: sunset for the meadow, the season of each kind, and who flies when.

import { KINDS, LATITUDE, LONGITUDE, MIN_FLIGHT_F } from "./species.js";

const DAY_MS = 86400000;
const rad = (degrees) => (degrees * Math.PI) / 180;

/** The day of the year, 1 to 366. */
export function dayOfYear(y, m, d) {
  return Math.round((Date.UTC(y, m - 1, d) - Date.UTC(y, 0, 1)) / DAY_MS) + 1;
}

/** The date of the nth day of a year. */
export function dateOfDay(y, n) {
  const date = new Date(Date.UTC(y, 0, n));
  return { y: date.getUTCFullYear(), m: date.getUTCMonth() + 1, d: date.getUTCDate() };
}

export const daysInYear = (y) => dayOfYear(y, 12, 31);

/** The instant of sunset (unix milliseconds) at 41.4 N, 71.6 W, by the sunrise equation. */
export function sunsetMs(y, m, d) {
  const noon = Date.UTC(y, m - 1, d, 12) / DAY_MS + 2440587.5;
  const n = noon - 2451545.0;
  const mean = (n - LONGITUDE / 360) * 0.98560028 + 357.5291;
  const anomaly = rad(mean % 360);
  const center = 1.9148 * Math.sin(anomaly) + 0.02 * Math.sin(2 * anomaly) + 0.0003 * Math.sin(3 * anomaly);
  const lambda = rad((mean + center + 180 + 102.9372) % 360);
  const transit = 2451545.0 + n - LONGITUDE / 360 + 0.0053 * Math.sin(anomaly) - 0.0069 * Math.sin(2 * lambda);
  const declination = Math.asin(Math.sin(lambda) * Math.sin(rad(23.4397)));
  const hour =
    (Math.sin(rad(-0.833)) - Math.sin(rad(LATITUDE)) * Math.sin(declination)) /
    (Math.cos(rad(LATITUDE)) * Math.cos(declination));
  const angle = Math.acos(Math.max(-1, Math.min(1, hour)));
  const set = transit + (angle * 180) / Math.PI / 360;
  return Math.round((set - 2440587.5) * DAY_MS);
}

/** Whether daylight saving time has started by the evening of this date (United States rules). */
export function isDaylightTime(y, m, d) {
  if (m > 3 && m < 11) return true;
  const firstSunday = (month) => {
    const day = new Date(Date.UTC(y, month - 1, 1)).getUTCDay();
    return 1 + ((7 - day) % 7);
  };
  if (m === 3) return d >= firstSunday(3) + 7;
  if (m === 11) return d < firstSunday(11);
  return false;
}

/** Sunset as the clock in Rhode Island shows it. */
export function sunsetClock(y, m, d) {
  const dst = isDaylightTime(y, m, d);
  const local = new Date(sunsetMs(y, m, d) + (dst ? -4 : -5) * 3600000);
  return { hour: local.getUTCHours(), minute: local.getUTCMinutes(), second: local.getUTCSeconds(), dst };
}

/** The clock at `minutes` after sunset, as `8:25 pm`. */
export function clockText(y, m, d, minutes) {
  const set = sunsetClock(y, m, d);
  const total = Math.round(set.hour * 60 + set.minute + set.second / 60 + minutes);
  const day = ((total % 1440) + 1440) % 1440;
  const hour = Math.floor(day / 60);
  const pm = hour >= 12;
  const twelve = hour % 12 === 0 ? 12 : hour % 12;
  return `${twelve}:${String(day % 60).padStart(2, "0")} ${pm ? "pm" : "am"}`;
}

/** How many minutes after sunset the instant `ms` is, on the day of its own date. */
export function minutesAfterSunset(ms, y, m, d) {
  return (ms - sunsetMs(y, m, d)) / 60000;
}

/**
 * How many of a kind fly on a date, as a fraction of the most: 0 outside its season, then 0.2 at
 * the first and last day, rising to 1 at the peak.
 */
export function seasonWeight(kind, y, m, d) {
  const day = dayOfYear(y, m, d);
  const first = dayOfYear(y, ...kind.season.first);
  const peak = dayOfYear(y, ...kind.season.peak);
  const last = dayOfYear(y, ...kind.season.last);
  if (day < first || day > last) return 0;
  const along = day <= peak ? (day - first) / Math.max(1, peak - first) : (last - day) / Math.max(1, last - peak);
  return 0.2 + 0.8 * Math.min(1, along);
}

export const inSeason = (kind, y, m, d) => seasonWeight(kind, y, m, d) > 0;

/** The kinds that fly on some date at all. */
export const kindsOnDate = (y, m, d) => KINDS.filter((kind) => inSeason(kind, y, m, d));

/** The share of males still out `x` minutes after they started. */
function stays(kind, x) {
  const [a, b, c] = kind.start.stay;
  if (x <= a) return 1;
  if (x <= b) return 0.15 + (0.85 * (b - x)) / (b - a);
  if (x <= c) return (0.15 * (c - x)) / (c - b);
  return 0;
}

/** The share of a kind's males that are out `minutes` after sunset, 0 to 1. */
export function activity(kind, minutes) {
  const { from, to } = kind.start;
  const steps = 60;
  let total = 0;
  for (let i = 0; i < steps; i++) {
    const began = from + ((i + 0.5) / steps) * (to - from);
    if (minutes >= began) total += stays(kind, minutes - began);
  }
  return total / steps;
}

/** How many males a kind has in the evening of a date. */
export function headcount(kind, y, m, d) {
  const weight = seasonWeight(kind, y, m, d);
  return weight === 0 ? 0 : Math.max(1, Math.round(kind.start.count * weight));
}

/** When each male of a kind starts and stops, in minutes after sunset. */
export function population(kind, count, rng) {
  const { from, to, stay } = kind.start;
  const males = [];
  for (let i = 0; i < count; i++) {
    const start = from + rng() * (to - from);
    const long = rng() >= 0.85;
    const lasts = long ? stay[1] + rng() * (stay[2] - stay[1]) : stay[0] + rng() * (stay[1] - stay[0]);
    males.push({ id: `${kind.id}:${i}`, kind: kind.id, start, end: start + lasts });
  }
  return males;
}

/** Whether the evening is warm enough for any to fly. */
export const warmEnough = (tempF) => tempF >= MIN_FLIGHT_F;

const MIN_ACTIVITY = 0.03;

/** The kinds that fly in an evening `{ y, m, d, minutes, tempF }`. */
export function whoFlies(evening) {
  if (!warmEnough(evening.tempF)) return [];
  return KINDS.filter(
    (kind) => inSeason(kind, evening.y, evening.m, evening.d) && activity(kind, evening.minutes) > MIN_ACTIVITY,
  );
}

/**
 * The kind that starts next in an evening, and when, or null: `{ kind, from, to }` in minutes
 * after sunset. Kinds that are out already or out for the night are not counted.
 */
export function nextStart(evening) {
  if (!warmEnough(evening.tempF)) return null;
  let found = null;
  for (const kind of kindsOnDate(evening.y, evening.m, evening.d)) {
    if (kind.start.from <= evening.minutes) continue;
    if (!found || kind.start.from < found.kind.start.from) found = { kind, from: kind.start.from, to: kind.start.to };
  }
  return found;
}

/** The kind that has not finished starting, the earliest first: where `Later` goes. */
export function laterStart(evening) {
  if (!warmEnough(evening.tempF)) return null;
  let found = null;
  for (const kind of kindsOnDate(evening.y, evening.m, evening.d)) {
    if (kind.start.from <= evening.minutes) continue;
    if (!found || kind.start.to < found.kind.start.to) found = { kind, from: kind.start.from, to: kind.start.to };
  }
  return found;
}

/** Whether any kind flies on the date, whatever the hour and the temperature. */
export const inFlyingSeason = (y, m, d) => kindsOnDate(y, m, d).length > 0;
