import assert from "node:assert/strict";
import test from "node:test";
import { createUnits } from "../../../static/drift/units.js";
import {
  bearingOfCurrent, bearingTo, compass, count, dayOfYear, distanceKm, headSentences, isoDate, leadSentence,
  longDate, nowSentence, rowLine, shortDate, span, weekSentence, withThe, yoursLine,
} from "../../../static/drift/words.js";

const mi = createUnits({ language: "en-US" });
const km = createUnits({ language: "de" });
const DAY = 86400;
const T0 = Date.UTC(2026, 5, 4) / 1000;

test("compass words come from a bearing, on every side of 360", () => {
  assert.equal(compass(0), "north");
  assert.equal(compass(44), "northeast");
  assert.equal(compass(180), "south");
  assert.equal(compass(-90), "west");
  assert.equal(compass(359), "north");
  assert.equal(compass(-45), "northwest");
});

test("a current goes to the side it flows to", () => {
  assert.equal(compass(bearingOfCurrent(1, 0)), "east");
  assert.equal(compass(bearingOfCurrent(0, 1)), "north");
  assert.equal(compass(bearingOfCurrent(-1, -1)), "southwest");
});

test("distance and bearing between places", () => {
  assert.ok(Math.abs(distanceKm([0, 0], [0, 1]) - 111.19) < 0.1);
  assert.equal(compass(bearingTo([0, 0], [10, 0])), "north");
  assert.equal(compass(bearingTo([0, 0], [0, -10])), "west");
  assert.equal(distanceKm([10, 179], [10, -179]) < 250, true);
});

test("counts, dates, and spans", () => {
  assert.equal(count(1, "day"), "1 day");
  assert.equal(count(0, "day"), "0 days");
  assert.equal(count(1825, "day"), "1,825 days");
  assert.equal(shortDate(T0), "Jun 4, 2026");
  assert.equal(longDate(T0), "June 4, 2026");
  assert.equal(dayOfYear(T0), "June 4");
  assert.equal(isoDate("2026-12-31"), "December 31, 2026");
  assert.equal(isoDate("soon"), null);
  assert.equal(isoDate(null), null);
  assert.equal(span(3600), "less than a day");
  assert.equal(span(DAY), "1 day");
  assert.equal(span(88 * DAY + 5), "88 days");
});

test("the goes before the names of seas that English has it before", () => {
  assert.equal(withThe("Sargasso Sea"), "the Sargasso Sea");
  assert.equal(withThe("North Atlantic Ocean"), "the North Atlantic Ocean");
  assert.equal(withThe("Bay of Biscay"), "the Bay of Biscay");
  assert.equal(withThe("English Channel"), "the English Channel");
  assert.equal(withThe("Hudson Bay"), "Hudson Bay");
  assert.equal(withThe("Gulf of Mexico"), "the Gulf of Mexico");
  assert.equal(withThe("The Solent"), "the Solent");
  assert.equal(withThe("Caribbean Sea"), "the Caribbean Sea");
});

const bottle = (over = {}) => ({
  state: "sea", dropped: T0, ended: null, hour: (T0 + 40 * DAY) / 3600, km: 800, lat: 30, lon: -60,
  from: [40, -70], place: null, current: { u: 0.2, v: 0.1, wave: 2 }, land: { km: 190, bearing: 90 }, ...over,
});

test("the lead sentence of a bottle at sea", () => {
  const now = T0 + 40 * DAY;
  assert.match(leadSentence(bottle(), km, now), /^At sea for 40 days\. It has traveled 800 km and is [\d,]+ km from where it was dropped\.$/);
  assert.equal(leadSentence(bottle({ dropped: now - 3700, km: 3 }), km, now), "At sea for 1 hour. It has traveled 3 km.");
  assert.equal(leadSentence(bottle({ dropped: now - 5.5 * 3600, km: 12 }), mi, now), "At sea for 5 hours. It has traveled 7.5 miles.");
  assert.match(leadSentence(bottle({ dropped: now - DAY }), km, now), /^At sea for 1 day\./);
  assert.equal(leadSentence(bottle({ dropped: now - 600, km: 0 }), km, now), "It was dropped less than an hour ago and has not moved yet.");
  assert.equal(leadSentence(bottle({ dropped: now - 2 * 3600, km: 0.04 }), km, now), "At sea for 2 hours. It has hardly moved so far.");
  assert.match(leadSentence(bottle(), mi, now), /miles from where/);
});

test("the lead sentence of a bottle ashore or stuck", () => {
  const e = T0 + 62 * DAY;
  const ashore = bottle({ state: "ashore", ended: e, place: "3 km from Tulum, Mexico" });
  assert.equal(leadSentence(ashore, mi, e), "Washed ashore 1.9 miles from Tulum, Mexico, on August 5, 2026, after 62 days and 497 miles.");
  assert.match(leadSentence({ ...ashore, place: null }, km, e), /^Washed ashore on August 5, 2026, after 62 days and 800 km\.$/);
  const stuck = bottle({ state: "stuck", ended: e });
  assert.match(leadSentence(stuck, km, e), /^Stuck since August 5, 2026, in ice or a harbor/);
});

test("the sentence about now: current, waves, and land", () => {
  assert.equal(nowSentence(bottle(), km), "It is going northeast at 0.8 km/h. Waves are 2 m high. The nearest land is 190 km to the east.");
  assert.match(nowSentence(bottle({ current: { u: 0, v: 0, wave: null } }), km), /^It is hardly moving\. The nearest/);
  assert.match(nowSentence(bottle({ current: null }), km), /^The current there is not known yet\./);
  assert.match(nowSentence(bottle({ land: null }), km), /There is no land within 300 km\.$/);
  assert.match(nowSentence(bottle({ land: null }), mi), /There is no land within 190 miles\.$/);
});

test("the week ahead is a distance and a side, or nothing", () => {
  const f = (end, ashore = false) => ({ ashore, points: [[30, -60], end] });
  assert.equal(weekSentence(bottle({ forecast: null }), km), null);
  assert.equal(weekSentence(bottle({ state: "ashore", forecast: f([31, -60]) }), km), null);
  assert.equal(weekSentence(bottle({ forecast: f([31, -60], true) }), km), "It is expected to wash ashore within the week.");
  assert.equal(weekSentence(bottle({ forecast: f([30.01, -60]) }), km), "In a week it should be about where it is now.");
  assert.equal(weekSentence(bottle({ forecast: f([31, -60]) }), km), "In a week it should be about 110 km to the north.");
});

test("a row of the list says days and miles, or where and after how long", () => {
  const now = T0 + 40 * DAY;
  assert.equal(rowLine(bottle(), km, now), "40 days, 800 km");
  assert.equal(rowLine(bottle({ dropped: now - 5 * 3600, km: 8 }), km, now), "Dropped today, 8 km so far");
  assert.equal(rowLine(bottle({ dropped: now - 100, km: 0 }), km, now), "Dropped today");
  assert.equal(rowLine(bottle({ state: "ashore", ended: T0 + DAY, place: "8 km from Horta, Portugal" }), mi, now), "Ashore 5 miles from Horta, Portugal, after 1 day");
  assert.equal(rowLine(bottle({ state: "stuck", ended: T0 + 3 * DAY }), km, now), "Stuck after 3 days");
});

test("a line of the visitor's own bottle", () => {
  const b = bottle({ km: 312 });
  assert.equal(yoursLine(b, null, km), "312 km so far");
  assert.equal(yoursLine(b, { km: 100, at: T0 }, km), "312 km so far, 212 since June 4");
  assert.equal(yoursLine(b, { km: 0, at: T0 }, km), "312 km so far");
  assert.equal(yoursLine(b, { km: 311.5, at: T0 }, km), "312 km so far");
  assert.equal(yoursLine(bottle({ state: "ashore", km: 40 }), null, km), "Washed ashore after 40 km");
  assert.equal(yoursLine(bottle({ state: "stuck", km: 40 }), null, km), "Stuck after 40 km");
});

test("the first sentence of the head, for none, one, and many", () => {
  assert.match(headSentences(26, 100, 0).long, /^On January 1, 2022, 100 imaginary bottles were dropped into the oceans\..*, and 26 are still at sea\.$/);
  assert.match(headSentences(1, 100, 0).long, /and 1 is still at sea\.$/);
  assert.match(headSentences(0, 100, 0).long, /and none are still at sea\.$/);
  assert.match(headSentences(null, 100, 0).long, /hour by hour\.$/);
  assert.equal(headSentences(26, 100, 0).short, "100 imaginary bottles, carried by the real ocean currents since 2022. 26 are still at sea.");
  assert.equal(headSentences(1, 100, 0).short.endsWith("1 is still at sea."), true);
  assert.equal(headSentences(0, 100, 0).short.endsWith("None are still at sea."), true);
  assert.equal(headSentences(null, 100, 0).short.endsWith("since 2022."), true);
  assert.ok(headSentences(26, 100, 1).long.endsWith(" One that a visitor dropped is out there too."));
  assert.ok(headSentences(26, 100, 3).long.endsWith(" 3 that visitors dropped are out there too."));
});
