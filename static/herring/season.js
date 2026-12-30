// Time at the stream, the sun, the trees, ice, and who is there. Plain functions of the time, with
// no page. Times are milliseconds since 1970; "local" is the clock of Rhode Island.

export const ZONE = "America/New_York";
const LAT = 41.52;
const LON = -71.45;
const DAY = 86_400_000;

let format;
/** The local year, month (1-12), day, hour, and minute of an instant. */
export function localParts(ms) {
  format ??= new Intl.DateTimeFormat("en-US", {
    timeZone: ZONE,
    hourCycle: "h23",
    year: "numeric",
    month: "numeric",
    day: "numeric",
    hour: "numeric",
    minute: "numeric",
  });
  const out = {};
  for (const { type, value } of format.formatToParts(new Date(ms))) out[type] = Number(value);
  return { y: out.year, m: out.month, d: out.day, h: out.hour, mi: out.minute };
}

/** The instant of a local wall clock time. A time the clock skips is read as the hour after. */
export function localToMs(y, m, d, h = 0, mi = 0) {
  const wall = Date.UTC(y, m - 1, d, h, mi);
  for (const offset of [5, 4]) {
    const t = wall + offset * 3_600_000;
    const p = localParts(t);
    if (p.y === y && p.m === m && p.d === d && p.h === h && p.mi === mi) return t;
  }
  return wall + 5 * 3_600_000;
}

/** Whole days since 1970 of a calendar day. */
export const dayNumber = (y, m, d) => Math.round(Date.UTC(y, m - 1, d) / DAY);
export const dayKey = (n) => new Date(n * DAY).toISOString().slice(0, 10);
export const dayOfKey = (key) => dayNumber(+key.slice(0, 4), +key.slice(5, 7), +key.slice(8, 10));
export const dayOfYear = (n) => n - dayNumber(new Date(n * DAY).getUTCFullYear(), 1, 1) + 1;
export const yearOfDay = (n) => new Date(n * DAY).getUTCFullYear();
/** The number of the local day an instant is in. */
export const dayOf = (ms) => {
  const p = localParts(ms);
  return dayNumber(p.y, p.m, p.d);
};

export const MONTHS = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
];
export const monthDay = (n) => {
  const d = new Date(n * DAY);
  return `${MONTHS[d.getUTCMonth()]} ${d.getUTCDate()}`;
};

const rad = Math.PI / 180;
const ramp = (x, a, b) => Math.min(1, Math.max(0, (x - a) / (b - a)));

/**
 * The sun over the stream: `sin` of its height over the horizon, and `hour` angle in radians (from
 * -pi at midnight, 0 at noon).
 */
export function sun(ms) {
  const date = new Date(ms);
  const start = Date.UTC(date.getUTCFullYear(), 0, 1);
  const doy = (ms - start) / DAY;
  const g = ((2 * Math.PI) / 365) * doy;
  const equation =
    229.18 *
    (0.000075 + 0.001868 * Math.cos(g) - 0.032077 * Math.sin(g) - 0.014615 * Math.cos(2 * g) - 0.040849 * Math.sin(2 * g));
  const declination =
    0.006918 -
    0.399912 * Math.cos(g) +
    0.070257 * Math.sin(g) -
    0.006758 * Math.cos(2 * g) +
    0.000907 * Math.sin(2 * g) -
    0.002697 * Math.cos(3 * g) +
    0.00148 * Math.sin(3 * g);
  const minutes = date.getUTCHours() * 60 + date.getUTCMinutes() + date.getUTCSeconds() / 60;
  const solar = (minutes + equation + 4 * LON + 1440 * 2) % 1440;
  const hour = (solar / 4 - 180) * rad;
  const lat = LAT * rad;
  const sin = Math.sin(lat) * Math.sin(declination) + Math.cos(lat) * Math.cos(declination) * Math.cos(hour);
  return { sin, hour, declination };
}

/** The moon's age as a share of its cycle, 0 at new moon. Good to about a day. */
export const moonPhase = (ms) => {
  const cycle = 29.530588853 * DAY;
  const known = Date.UTC(2000, 0, 6, 18, 14);
  return ((((ms - known) % cycle) + cycle) % cycle) / cycle;
};

/**
 * The trees on a day of the year: how much of the canopy is leaves (`leaf`), how much of those have
 * turned (`turned`), and how much the shadbush is in bloom (`bloom`, the second half of April).
 */
export function trees(doy) {
  const bloom = ramp(doy, 104, 110) * (1 - ramp(doy, 121, 127));
  const leaf = ramp(doy, 118, 140) * (1 - ramp(doy, 296, 320));
  const turned = ramp(doy, 266, 300);
  let name = "bare";
  if (bloom > 0.5) name = "shadbush in bloom";
  else if (leaf > 0.3 && turned > 0.3) name = "colored";
  else if (leaf > 0.3) name = "green";
  return { bloom, leaf, turned, name };
}

/** Ice lies on the pond after three days with means under 1 C, which `means` (by day) gives. */
export const iced = (means, i) => [1, 2, 3].every((back) => {
  const mean = means[i - back];
  return mean !== null && mean !== undefined && mean < 1;
});

const sunIsUp = (s) => s.sin > 0.02;

/**
 * Who is at the stream. `at` has `ms`, the water's `temp` (C), and `up` (the herring going up
 * the ladder in the hour). Each is a function of the time and those.
 */
export function who({ ms, temp, up }) {
  const { m } = localParts(ms);
  const s = sun(ms);
  const day = sunIsUp(s);
  const night = s.sin < -0.1;
  const out = {};
  out.mergansers = [11, 12, 1, 2, 3].includes(m);
  out.heron = day && up > 0;
  out.osprey = day && m >= 4 && m <= 9;
  out.turtles = day && m >= 4 && m <= 10 && temp !== null && temp > 12;
  out.eels = night && m >= 3 && m <= 6 && temp !== null && temp > 7;
  return out;
}

export const WHO_TEXT = {
  mergansers: "Hooded mergansers on the pond",
  heron: "A great blue heron at the pool",
  osprey: "An osprey over the pond",
  turtles: "Painted turtles on a log",
  eels: "Young eels on the ramp",
};
