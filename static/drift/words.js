// The sentences of the page that have numbers, places, or dates in them. Pure: they take the
// units (`units.js`) and the answers of the server, and give text.

export const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const HOUR = 3600;
const DAY = 86_400;
const EARTH_KM = 6371;
const DIRECTIONS = ["north", "northeast", "east", "southeast", "south", "southwest", "west", "northwest"];

const rad = (d) => (d * Math.PI) / 180;
const grouped = (n) => n.toLocaleString("en-US");

/** `1 day`, `3 days`. */
export const count = (n, one, many = `${one}s`) => `${grouped(n)} ${n === 1 ? one : many}`;

/** The eight-point word for a bearing in degrees clockwise from north: `northeast`. */
export function compass(bearing) {
  return DIRECTIONS[Math.round((((bearing % 360) + 360) % 360) / 45) % 8];
}

/** The bearing that a current (east and north, m/s) goes to, in degrees. */
export const bearingOfCurrent = (u, v) => (Math.atan2(u, v) * 180) / Math.PI;

/** Kilometers between two places, along the great circle. */
export function distanceKm(a, b) {
  const [la, lb] = [rad(a[0]), rad(b[0])];
  const dlon = rad(b[1] - a[1]);
  const dlat = lb - la;
  const h = Math.sin(dlat / 2) ** 2 + Math.cos(la) * Math.cos(lb) * Math.sin(dlon / 2) ** 2;
  return 2 * EARTH_KM * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** The bearing from one place to another, in degrees clockwise from north. */
export function bearingTo(a, b) {
  const [la, lb] = [rad(a[0]), rad(b[0])];
  const dlon = rad(b[1] - a[1]);
  const y = Math.sin(dlon) * Math.cos(lb);
  const x = Math.cos(la) * Math.sin(lb) - Math.sin(la) * Math.cos(lb) * Math.cos(dlon);
  return (Math.atan2(y, x) * 180) / Math.PI;
}

/** `Jan 1, 2027`, from seconds since 1970 (UTC). */
export function shortDate(seconds) {
  const d = new Date(seconds * 1000);
  return `${MONTHS[d.getUTCMonth()].slice(0, 3)} ${d.getUTCDate()}, ${d.getUTCFullYear()}`;
}

/** `June 4, 2026`. */
export function longDate(seconds) {
  const d = new Date(seconds * 1000);
  return `${MONTHS[d.getUTCMonth()]} ${d.getUTCDate()}, ${d.getUTCFullYear()}`;
}

/** `January 3`, for a day of this year or the last. */
export function dayOfYear(seconds) {
  const d = new Date(seconds * 1000);
  return `${MONTHS[d.getUTCMonth()]} ${d.getUTCDate()}`;
}

/** The date `2026-12-31` of a header, as `December 31, 2026`. */
export function isoDate(text) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text ?? "");
  return m ? `${MONTHS[Number(m[2]) - 1]} ${Number(m[3])}, ${m[1]}` : null;
}

/** `less than a day`, `1 day`, `88 days`, for a time in seconds. */
export function span(seconds) {
  const days = Math.floor(seconds / DAY);
  return days < 1 ? "less than a day" : count(days, "day");
}

/** The days a bottle has been at sea, or was before it ended. */
export const daysAtSea = (bottle, now) => Math.floor(Math.max((bottle.ended ?? now) - bottle.dropped, 0) / DAY);

/** The name of a sea with `the` where English has it: `the Bay of Biscay`, `Hudson Bay`. */
export function withThe(name) {
  if (/^the /i.test(name)) return `the ${name.slice(4)}`;
  if (/\b(Oceans?|Seas?|Channel|Straits?|Passages?|Bight|Reef|River|Dardanelles|Bosporus|Kattegat|Skagerrak|Persian Gulf)\b|\bof\b/.test(name)) return `the ${name}`;
  return name;
}

/** `Gulf of Mexico` or the like, as the place of a sentence: `in the Gulf of Mexico`. */
export const inSeaText = (name) => `in ${withThe(name)}`;

/** The sentence about where a bottle is expected in a week, or null when there is nothing to say. */
export function weekSentence(bottle, units) {
  const f = bottle.forecast;
  if (!f || bottle.state !== "sea") return null;
  if (f.ashore) return "It is expected to wash ashore within the week.";
  const end = f.points?.[f.points.length - 1];
  if (!end) return null;
  const here = [bottle.lat, bottle.lon];
  const km = distanceKm(here, end);
  if (km < 5) return "In a week it should be about where it is now.";
  const shown = units.imperial ? km * 0.621371 : km;
  const step = shown >= 50 ? 10 : shown >= 10 ? 5 : 1;
  return `In a week it should be about ${units.distance(km, step)} to the ${compass(bearingTo(here, end))}.`;
}

/** A text about a place without the island, when a distance to a town comes after it: `on Crete, 3 km from Rethymno, Greece`. */
export const withoutIsland = (text) => text.replace(/\bon [^,\d]+, (?=\d)/, "");

/** The first sentences of a card: how long and how far, or how it ended. */
export function leadSentence(bottle, units, now) {
  const days = span(Math.max((bottle.ended ?? bottle.hour * 3600) - bottle.dropped, 0));
  const place = bottle.place ? units.place(bottle.place) : null;
  if (bottle.state === "ashore") {
    const where = place ? ` ${place},` : "";
    return `Washed ashore${where} on ${longDate(bottle.ended)}, after ${days} and ${units.distance(bottle.km)}.`;
  }
  if (bottle.state === "stuck") {
    const where = place ? ` ${place},` : "";
    return `Stuck since ${longDate(bottle.ended)},${where} in ice or a harbor, where the model has no current.`;
  }
  const away = distanceKm(bottle.from, [bottle.lat, bottle.lon]);
  const age = Math.max(now - bottle.dropped, 0);
  const moved = bottle.km >= 0.1;
  if (age < HOUR && !moved) return "It was dropped less than an hour ago and has not moved yet.";
  const at = `At sea for ${age < DAY ? count(Math.max(Math.floor(age / HOUR), 1), "hour") : count(Math.floor(age / DAY), "day")}.`;
  if (!moved) return `${at} It has hardly moved so far.`;
  if (age < DAY) return `${at} It has traveled ${units.distance(bottle.km)}.`;
  return `${at} It has traveled ${units.distance(bottle.km)} and is ${units.distance(away)} from where it was dropped.`;
}

/** The current, the waves, and the nearest land of a bottle at sea. */
export function nowSentence(bottle, units) {
  const parts = [];
  const c = bottle.current;
  if (!c) parts.push("The current there is not known yet.");
  else {
    const ms = Math.hypot(c.u, c.v);
    parts.push(ms < 0.02 ? "It is hardly moving." : `It is going ${compass(bearingOfCurrent(c.u, c.v))} at ${units.speed(ms)}.`);
    if (c.wave != null) parts.push(`Waves are ${units.height(c.wave)} high.`);
  }
  if (bottle.land) parts.push(`The nearest land is ${units.distance(bottle.land.km)} to the ${compass(bottle.land.bearing)}.`);
  else parts.push(`There is no land within ${units.distance(300, 10)}.`);
  return parts.join(" ");
}

/** The line of a bottle in a list: `1,821 days, 29,394 miles`, `Ashore 3 miles from Tulum, Mexico, after 62 days`. */
export function rowLine(bottle, units, now) {
  if (bottle.state === "sea") {
    const days = daysAtSea(bottle, now);
    if (days < 1) return bottle.km < 0.1 ? "Dropped today" : `Dropped today, ${units.distance(bottle.km)} so far`;
    return `${count(days, "day")}, ${units.distance(bottle.km)}`;
  }
  const place = bottle.place ? ` ${units.place(bottle.place)},` : "";
  const after = `after ${span((bottle.ended ?? now) - bottle.dropped)}`;
  const verb = bottle.state === "stuck" ? "Stuck" : "Ashore";
  return place ? `${verb}${place} ${after}` : `${verb} ${after}`;
}

/** The line of one of the visitor's bottles: `312 miles so far, 84 since January 3`. */
export function yoursLine(bottle, since, units) {
  if (bottle.state !== "sea") return `${bottle.state === "stuck" ? "Stuck" : "Washed ashore"} after ${units.distance(bottle.km)}`;
  if (bottle.km < 1) return "Has hardly moved yet";
  const so = `${units.distance(bottle.km)} so far`;
  // from the start there is nothing to compare with, and a bottle that has not moved has nothing to tell
  if (!since || since.km < 1 || bottle.km - since.km < 1) return so;
  // the unit stands in the first part already
  return `${so}, ${units.distance(bottle.km - since.km).split(" ")[0]} since ${dayOfYear(since.at)}`;
}

/** A current slower than this (m/s) is not moving, for the page. */
export const STILL_MS = 0.05;

/** The sentence about the water at a place that a bottle may be dropped at, from `{ u, v }` (m/s) or null. */
export function waterSentence(current, units) {
  if (!current) return "The current there can't be shown right now. You can still drop a bottle here.";
  const ms = Math.hypot(current.u, current.v);
  if (ms < STILL_MS) return "The water here is hardly moving now.";
  return `The water here is going ${compass(bearingOfCurrent(current.u, current.v))} at ${units.speed(ms)}.`;
}

/** The sentence of the server about a place that does not work, with how far the place that does is, when it has one. */
export function refusedSentence(message, from, suggest, units) {
  const why = units.place(message);
  if (!suggest) return why;
  const to = [suggest.lat, suggest.lon];
  return `${why} It is ${units.distance(distanceKm(from, to))} to the ${compass(bearingTo(from, to))}.`;
}

/** The time of the next full hour, as the visitor writes times, with the space before AM or PM that does not break. */
export function nextHourText(seconds, { locale, timeZone } = {}) {
  const next = (Math.floor(seconds / HOUR) + 1) * HOUR * 1000;
  const text = new Date(next).toLocaleTimeString(locale, { hour: "numeric", minute: "2-digit", timeZone });
  return text.replace(/[\u202f\u00a0 ]+(?=[AaPp]\.?[Mm])/, "\u00a0");
}

/** The first sentences of the card of a bottle that was just dropped. */
export function freshSentence(bottle, units, now, options) {
  let place = bottle.from_place ? withoutIsland(units.place(bottle.from_place)) : null;
  if (place?.startsWith("on ")) place = null;
  const at = `It is at sea${place ? `, ${place}` : ""}.`;
  return `${at} The currents move it once an hour, for the first time at about ${nextHourText(now, options)}. Come back tomorrow and see how far it got.`;
}

/** The words of the head's first sentence, for the long form and the short one. */
export function headSentences(fleetAtSea, fleetSize, visitorsAtSea) {
  const known = fleetAtSea !== null;
  const still = fleetAtSea === 1 ? "1 is still at sea" : fleetAtSea === 0 ? "none are still at sea" : `${grouped(fleetAtSea ?? 0)} are still at sea`;
  const long = `On January 1, 2022, ${grouped(fleetSize)} imaginary bottles were dropped into the oceans. The real currents have carried them since, hour by hour${known ? `, and ${still}.` : "."}`;
  const short = `${grouped(fleetSize)} imaginary bottles, carried by the real ocean currents since 2022.${known ? ` ${still[0].toUpperCase()}${still.slice(1)}.` : ""}`;
  const others = visitorsAtSea
    ? visitorsAtSea === 1
      ? " One that a visitor dropped is out there too."
      : ` ${grouped(visitorsAtSea)} that visitors dropped are out there too.`
    : "";
  return { long: long + others, short };
}
