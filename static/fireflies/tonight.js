// `Tonight` (FIREFLY-11): today's date, and the air and sky that tidepool has for Westerly airport.

export const PLACE = "Westerly";
/** About what the evening air is in each month, in F, for when tidepool does not answer. */
export const USUAL_F = [27, 29, 35, 44, 54, 64, 70, 69, 62, 51, 42, 32];

export const usualTemp = (month) => USUAL_F[month - 1];

/** F from tenths of a degree C, as tidepool keeps it. */
export const fahrenheit = (tenthsC) => Math.round((tenthsC / 10) * 1.8 + 32);

/** The newest reading with an air temperature in an answer of `/tidepool/api/inputs`, or null. */
export function latestAir(answer) {
  const readings = Array.isArray(answer?.readings) ? answer.readings : [];
  let best = null;
  for (const reading of readings) {
    if (!Number.isFinite(reading?.air)) continue;
    const at = reading.weatherAt ?? reading.from ?? 0;
    if (!best || at >= best.at) best = { at, tempF: fahrenheit(reading.air), sky: reading.sky ?? null };
  }
  return best ? { tempF: best.tempF, sky: best.sky } : null;
}

/** The date it is in Rhode Island at `now`, whatever the time zone of the visitor. */
export function dateInRhodeIsland(now) {
  const parts = new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", year: "numeric", month: "numeric", day: "numeric" }).formatToParts(now);
  const get = (type) => Number(parts.find((part) => part.type === type).value);
  return { y: get("year"), m: get("month"), d: get("day") };
}

export const isCloudy = (sky) => /cloud|overcast|fog|rain|snow|drizzle|shower|storm/i.test(sky ?? "");

/**
 * What tonight is: `{ y, m, d, tempF, sky, usual, cloudy }`. `fetchJson(url)` gives the parsed
 * answer or throws; with no answer the usual temperature of the month is used.
 */
export async function tonight(now, fetchJson) {
  const { y, m, d } = dateInRhodeIsland(now);
  const to = Math.floor(now.getTime() / 1000);
  let found = null;
  try {
    found = latestAir(await fetchJson(`/tidepool/api/inputs?from=${to - 6 * 3600}&to=${to}`));
  } catch {
    found = null;
  }
  if (!found) return { y, m, d, tempF: usualTemp(m), sky: null, usual: true, cloudy: false };
  return { y, m, d, tempF: found.tempF, sky: found.sky, usual: false, cloudy: isCloudy(found.sky) };
}
