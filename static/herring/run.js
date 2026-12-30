// The run of the herring, calculated hour by hour from the measured temperature and flow
// (spec/herring.md, HERRING-6 to HERRING-8, HERRING-19). A plain module: nothing here knows the page.

import { dayKey, dayNumber, dayOf, dayOfKey, localToMs, sun } from "./season.js";

/** Flow of the stand-in gauge (Chipuxet River, 9.99 square miles) to this stream (4.81). */
export const AREA = 4.81 / 9.99;
const HOUR_MS = 3_600_000;

/**
 * The state's counts at the ladder, which the page charts. `kind` is `counted` for a published
 * count, `under` for the one year with only "under 5,000" (shown as 4,500), and `assumed` for the
 * years without any (shown as 36,000, about the count of 2019).
 */
export const COUNTED = {
  1998: 262315, 1999: 259336, 2000: 290814, 2001: 254948, 2002: 152056, 2003: 67172, 2004: 15376,
  2005: 7776, 2006: 21744, 2007: 36864, 2008: 58640, 2009: 34835, 2010: 110287, 2011: 64500,
  2012: 107901, 2013: 91240, 2014: 102408, 2015: 11135, 2016: 74304, 2017: 72664, 2018: 86520,
  2019: 35832, 2020: 125196, 2023: 4104,
};
export const ASSUMED = 36000;
export const UNDER = 4500;

export function yearCount(year) {
  if (COUNTED[year] !== undefined) return { n: COUNTED[year], kind: "counted" };
  if (year === 2022) return { n: UNDER, kind: "under" };
  return { n: ASSUMED, kind: "assumed" };
}

const ramp = (x, a, b) => Math.min(1, Math.max(0, (x - a) / (b - a)));

/** The normal distribution function. */
export function normal(x) {
  const t = 1 / (1 + 0.3275911 * Math.abs(x / Math.SQRT2));
  const poly = ((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t;
  const erf = 1 - poly * Math.exp(-(x * x) / 2);
  return 0.5 * (1 + (x >= 0 ? erf : -erf));
}

/** `values` with null filled in between the neighbors. `measured` says which were not null. */
export function fill(values) {
  const out = values.slice();
  const measured = values.map((v) => v !== null && v !== undefined);
  const known = [];
  measured.forEach((m, i) => m && known.push(i));
  if (!known.length) return { values: out.map(() => 0), measured };
  for (let i = 0; i < out.length; i++) {
    if (measured[i]) continue;
    const before = known.filter((k) => k < i).pop();
    const after = known.find((k) => k > i);
    if (before === undefined) out[i] = values[after];
    else if (after === undefined) out[i] = values[before];
    else out[i] = values[before] + ((values[after] - values[before]) * (i - before)) / (after - before);
  }
  return { values: out, measured };
}

/**
 * The hours that were kept (HERRING-18), from the rows of the server, `[hour, temp, flow, sky,
 * cloud, precip, wind]` with the hour in hours since 1970 and null for what was not measured. A
 * value that is missing, or an hour without a row, has what the hour before had, and an hour after
 * the last row has the last one's. Before the first row there is none. The flow is that of this
 * stream. `gotTemp` and `gotFlow` have what a row had itself, null elsewhere.
 */
export function hourly(rows) {
  const byHour = new Map();
  for (const row of rows ?? []) byHour.set(row[0], row);
  const keys = [...byHour.keys()].sort((a, b) => a - b);
  const out = { first: null, last: null, count: 0, temp: [], flow: [], weather: [], gotTemp: [], gotFlow: [] };
  if (!keys.length) return out;
  out.first = keys[0];
  out.last = keys[keys.length - 1];
  out.count = out.last - out.first + 1;
  let temp = null;
  let flow = null;
  let weather = null;
  for (let i = 0; i < out.count; i++) {
    const row = byHour.get(out.first + i);
    const t = row?.[1] ?? null;
    const q = row?.[2] === null || row?.[2] === undefined ? null : row[2] * AREA;
    const w = row && row.slice(3, 7).some((v) => v !== null && v !== undefined) ? { sky: row[3], cloud: row[4], precip: row[5], wind: row[6] } : null;
    temp = t ?? temp;
    flow = q ?? flow;
    weather = w ?? weather;
    out.temp.push(temp);
    out.flow.push(flow);
    out.weather.push(weather);
    out.gotTemp.push(t);
    out.gotFlow.push(q);
  }
  return out;
}

/** What is known of an hour (since 1970): `temp`, `flow` (of this stream), and `weather`, each null when there is none. Null before the first row. */
export function hourData(hours, hour) {
  if (!hours || hours.first === null || hour < hours.first) return null;
  const i = Math.min(hour - hours.first, hours.count - 1);
  return { temp: hours.temp[i], flow: hours.flow[i], weather: hours.weather[i] };
}

/**
 * The days that are known: the committed file (`days.json`), and after it the mean of what the
 * rows of each local day measured, for days that are over (before the day of the last row), null
 * where there is nothing. A day with no value is filled in between its neighbors and not marked
 * measured. `hours` is what `hourly` gives, and `inputs.hours` has it for the formulas that go by
 * the hour.
 */
export function makeInputs(file, hours = null) {
  const first = dayOfKey(file.from);
  const temp = file.temp.slice();
  const flow = file.flow.slice();
  if (hours && hours.first !== null) {
    const over = dayOf(hours.last * HOUR_MS);
    const after = first + temp.length;
    const sums = new Map();
    for (let i = 0; i < hours.count; i++) {
      if (hours.gotTemp[i] === null && hours.gotFlow[i] === null) continue;
      const day = dayOf((hours.first + i) * HOUR_MS);
      if (day < after || day >= over) continue;
      const sum = sums.get(day) ?? { t: 0, nt: 0, q: 0, nq: 0 };
      if (hours.gotTemp[i] !== null) {
        sum.t += hours.gotTemp[i];
        sum.nt++;
      }
      if (hours.gotFlow[i] !== null) {
        sum.q += hours.gotFlow[i] / AREA;
        sum.nq++;
      }
      sums.set(day, sum);
    }
    for (let day = after; day < over; day++) {
      const sum = sums.get(day);
      temp.push(sum?.nt ? sum.t / sum.nt : null);
      flow.push(sum?.nq ? sum.q / sum.nq : null);
    }
  }
  const t = fill(temp);
  const q = fill(flow);
  return {
    first,
    last: first + temp.length - 1,
    temp: t.values,
    flow: q.values,
    measuredTemp: t.measured,
    measuredFlow: q.measured,
    hours,
  };
}

/** The water's temperature at an hour of a day with the given mean. Lowest at 7 am, highest at 5 pm. */
export function hourTemp(mean, hour, swing = FORMULAS[0].swing) {
  const h = hour + 0.5;
  let x;
  if (h < 7) x = Math.cos((Math.PI * (h + 7)) / 14);
  else if (h < 17) x = -Math.cos((Math.PI * (h - 7)) / 10);
  else x = Math.cos((Math.PI * (h - 17)) / 14);
  return mean + swing * x;
}

/** The light for the fish, 0.04 at night and 1 in the late afternoon. */
export function light(ms, hour) {
  return 0.04 + 0.96 * ramp(sun(ms).sin, -0.05, 0.15) * (0.55 + 0.45 * ramp(hour, 11, 16));
}

/** What the temperature does to how many go up: 0 at 6 C, 1 from 11 to 19, 0.2 at 24. */
export const warmthFactor = (t) => ramp(t, 6, 11) * (1 - 0.8 * ramp(t, 19, 24));
/** What the stream's flow does: 0 at 0.8 ft^3/s, 1 from 3 to 30, 0.15 at 70. */
export const flowFactor = (q) => ramp(q, 0.8, 3) * (1 - 0.85 * ramp(q, 30, 70));

/**
 * The formulas of the run (HERRING-19). One belongs to the springs from its `from` on, until the
 * next one, and what a spring that has begun comes to is never changed by a new one: add one for a
 * later year instead. A formula is `by` day or by hour:
 *
 * - by day, the warmth is the sum of the daily means over `base` since February 1, and what it has
 *   brought of the fish (the normal distribution with `mean` and `sd`) reaches the foot of the
 *   ladder over the 24 hours of the day. The temperature of an hour is the day's mean with the
 *   `swing`, and its flow the day's.
 * - by hour, the warmth is the sum over the hours of what their temperature is over `base`, divided
 *   by 24, and a `spread`th of the fish that it has brought and that are not there yet reach the
 *   foot in each hour. The temperature and flow are those of the hour's row, and the day's with the
 *   `swing` where there is none.
 *
 * `light`, `warmth`, and `flow` are the factors of the share of the waiting fish that go up in an
 * hour, which is 1 - exp(-`rate` * light * warmth * flow). None are up before March 1.
 */
export const FORMULAS = [
  {
    from: 2018,
    by: "day",
    base: 4,
    mean: 180,
    sd: 75,
    rate: 0.16,
    swing: 1.2,
    light,
    warmth: warmthFactor,
    flow: flowFactor,
  },
  {
    from: 2027,
    by: "hour",
    base: 4,
    mean: 180,
    sd: 75,
    spread: 12,
    rate: 0.16,
    swing: 1.2,
    light,
    warmth: warmthFactor,
    flow: flowFactor,
  },
];

/** The formula of the spring of `year`. */
export function formulaOf(year) {
  return FORMULAS.reduce((found, f) => (f.from <= year ? f : found), FORMULAS[0]);
}

/**
 * The spring of `year`, from February 1 hour by hour, as far as `hours` (all of it up to June 30
 * by default), by its formula or by `formula`.
 */
export function simulate(inputs, year, total, { hours = Infinity, formula = formulaOf(year) } = {}) {
  const startDay = dayNumber(year, 2, 1);
  const days = dayNumber(year, 7, 1) - startDay;
  const n = Math.min(days * 24, hours);
  const spring = {
    year,
    total,
    startDay,
    hours: n,
    startMs: new Float64Array(n),
    up: new Float64Array(n),
    cum: new Float64Array(n),
    waitStart: new Float64Array(n),
    waitEnd: new Float64Array(n),
    count: new Int32Array(n),
    cumCount: new Int32Array(n),
    temp: new Float32Array(n),
    flow: new Float32Array(n),
    warmth: new Float64Array(days),
  };
  const f = formula;
  let warmth = 0;
  let entered = 0;
  let waiting = 0;
  let cum = 0;
  let prevWhole = 0;
  const March = dayNumber(year, 3, 1);
  for (let d = 0; d * 24 < n; d++) {
    const day = startDay + d;
    const k = day - inputs.first;
    const mean = inputs.temp[Math.min(Math.max(k, 0), inputs.temp.length - 1)];
    const stream = inputs.flow[Math.min(Math.max(k, 0), inputs.flow.length - 1)] * AREA;
    let came = 0;
    if (f.by === "day") {
      warmth += Math.max(0, mean - f.base);
      spring.warmth[d] = warmth;
      const share = day < March ? 0 : normal((warmth - f.mean) / f.sd);
      came = Math.max(0, share * total - entered);
      entered += came;
    }
    for (let h = 0; h < 24 && d * 24 + h < n; h++) {
      const i = d * 24 + h;
      const ms = localToMs(...ymd(day), h, 0);
      spring.startMs[i] = ms;
      let t = hourTemp(mean, h, f.swing);
      let q = stream;
      let arrives = came / 24;
      if (f.by === "hour") {
        const row = hourData(inputs.hours, Math.floor(ms / HOUR_MS));
        t = row?.temp ?? t;
        q = row?.flow ?? q;
        warmth += Math.max(0, t - f.base) / 24;
        spring.warmth[d] = warmth;
        const share = day < March ? 0 : normal((warmth - f.mean) / f.sd);
        arrives = Math.max(0, share * total - entered) / f.spread;
        entered += arrives;
      }
      spring.waitStart[i] = waiting + arrives;
      waiting += arrives;
      const l = f.light(ms + 1_800_000, h);
      const go = waiting * (1 - Math.exp(-f.rate * l * f.warmth(t) * f.flow(q)));
      waiting -= go;
      cum += go;
      spring.up[i] = go;
      spring.cum[i] = cum;
      spring.waitEnd[i] = waiting;
      spring.temp[i] = t;
      spring.flow[i] = q;
      const whole = Math.round(cum);
      spring.count[i] = whole - prevWhole;
      spring.cumCount[i] = whole;
      prevWhole = whole;
    }
  }
  return spring;
}

function ymd(day) {
  const d = new Date(day * 86_400_000);
  return [d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate()];
}

/** The fish that went up on each day of the spring. */
export function perDay(spring) {
  const out = new Int32Array(Math.ceil(spring.hours / 24));
  for (let i = 0; i < spring.hours; i++) out[Math.floor(i / 24)] += spring.count[i];
  return out;
}

/** The days on which `shares` of the fish that went up (by the end of the spring) were up. */
export function marks(spring, shares = [0.01, 0.1, 0.5, 0.9, 0.99]) {
  const out = {};
  const all = spring.cum[spring.hours - 1];
  for (const share of shares) {
    for (let i = 0; i < spring.hours; i++) {
      if (spring.cum[i] >= share * all) {
        out[share] = spring.startDay + Math.floor(i / 24);
        break;
      }
    }
  }
  return out;
}

/** The index of the hour of a day and hour in the spring, or -1 outside it. */
export function hourIndex(spring, day, hour) {
  const i = (day - spring.startDay) * 24 + hour;
  return i >= 0 && i < spring.hours ? i : -1;
}

/** The hour with most fish on a day (0-23), and the day of the spring with most fish. */
export function busiestHour(spring, day) {
  let best = -1;
  let hour = 0;
  for (let h = 0; h < 24; h++) {
    const i = hourIndex(spring, day, h);
    if (i >= 0 && spring.count[i] > best) {
      best = spring.count[i];
      hour = h;
    }
  }
  return { hour, count: Math.max(best, 0) };
}

export function busiestDay(spring) {
  const days = perDay(spring);
  let best = 0;
  days.forEach((n, i) => {
    if (n > days[best]) best = i;
  });
  return { day: spring.startDay + best, count: days[best] ?? 0 };
}

/**
 * The day in each of the springs of `years` on which 1 in 100 of the fish were up, as the earliest
 * and the latest in the year (`earliest` and `latest` are days, each in its own year).
 */
export function firstFish(inputs, years) {
  const days = years.map((year) => {
    const spring = simulate(inputs, year, yearCount(year).n);
    return marks(spring, [0.01])[0.01];
  });
  const offset = (day) => day - dayNumber(new Date(day * 86_400_000).getUTCFullYear(), 1, 1);
  const byOffset = [...days].sort((a, b) => offset(a) - offset(b));
  return { earliest: byOffset[0], latest: byOffset[byOffset.length - 1], years: years.length };
}

export { dayKey };
