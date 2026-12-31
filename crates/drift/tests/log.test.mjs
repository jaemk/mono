import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { prepareSeas } from "../../../static/drift/land.js";
import { parseMap } from "../../../static/drift/map.js";
import { daily, logOf, seaAt, townsTold } from "../../../static/drift/log.js";
import { createUnits } from "../../../static/drift/units.js";
import { distanceKm } from "../../../static/drift/words.js";

const km = createUnits({ language: "de" });
const mi = createUnits({ language: "en-US" });
const H0 = 455_832;

/** A track with a point each day: `place(i)` gives [lat, lon]. */
const trackOf = (days, place) => Array.from({ length: days + 1 }, (_, i) => [H0 + 24 * i, ...place(i)]);

const pathKm = (track) => {
  let sum = 0;
  for (let i = 1; i < track.length; i++) sum += distanceKm([track[i - 1][1], track[i - 1][2]], [track[i][1], track[i][2]]);
  return sum;
};

const bottle = (track, over = {}) => ({
  state: "sea", dropped: H0 * 3600, ended: null, km: pathKm(track), from: [track[0][1], track[0][2]],
  lat: track.at(-1)[1], lon: track.at(-1)[2], from_place: null, place: null, track, waves: [], passed: [], ...over,
});

const slow = (i) => [10, -60 + 0.5 * i];
const texts = (b, u = km) => logOf(b, null, u).map((e) => e.text);

test("a track is cut to a point a day, and its last point is kept", () => {
  const t = [];
  for (let h = 0; h <= 100; h += 6) t.push([h, 0, h]);
  assert.deepEqual(daily(t).map((p) => p[0]), [0, 24, 48, 72, 96]);
  t.push([110, 0, 110]);
  assert.deepEqual(daily(t).map((p) => p[0]), [0, 24, 48, 72, 96, 110]);
  assert.deepEqual(daily([]), []);
});

test("the first entry says where the bottle was dropped, with the server's words when it has them", () => {
  const t = trackOf(3, slow);
  assert.equal(texts(bottle(t)).at(-1), "Dropped in open water.");
  assert.equal(texts(bottle(t, { from_place: "8 km from Charlestown, Rhode Island" })).at(-1), "Dropped 8 km from Charlestown, Rhode Island.");
  assert.equal(texts(bottle(t, { from_place: "8 km from Charlestown, Rhode Island" }), mi).at(-1), "Dropped 5 miles from Charlestown, Rhode Island.");
});

test("a bottle that ended has its end on top, a bottle at sea has none", () => {
  const t = trackOf(30, slow);
  const ended = (H0 + 24 * 30) * 3600;
  const ashore = logOf(bottle(t, { state: "ashore", ended, place: "3 km from Tulum, Mexico" }), null, km)[0];
  assert.equal(ashore.text, "Washed ashore 3 km from Tulum, Mexico.");
  assert.equal(ashore.kind, "end");
  assert.equal(texts(bottle(t, { state: "stuck", ended }))[0], "Got stuck.");
  assert.ok(!logOf(bottle(t), null, km).some((e) => e.kind === "end"));
});

test("the equator and the date line are told when they are crossed", () => {
  const south = trackOf(10, (i) => [3 - 0.7 * i, -30]);
  assert.ok(texts(bottle(south)).includes("Crossed the equator, going south."));
  const north = trackOf(10, (i) => [-3 + 0.7 * i, -30]);
  assert.ok(texts(bottle(north)).includes("Crossed the equator, going north."));
  const east = trackOf(6, (i) => [10, 177 + i]);
  const eastLon = east.map((p) => [p[0], p[1], p[2] > 180 ? p[2] - 360 : p[2]]);
  assert.ok(texts(bottle(eastLon)).includes("Crossed the date line, going east."));
  const west = eastLon.map((p) => [p[0], p[1], -p[2]]);
  assert.ok(texts(bottle(west)).includes("Crossed the date line, going west."));
});

test("a line is crossed when the bottle stays on the other side, so the directions alternate", () => {
  const crossed = (track) => logOf(bottle(track), null, km).filter((e) => e.kind === "cross").map((e) => [(e.hour - H0) / 24, e.text.match(/\w+(?=\.$)/)[0]]).reverse();
  // back and forth for a week and then where it was
  assert.deepEqual(crossed(trackOf(60, (i) => [i < 8 && i % 2 ? 1 : -1, -30])), []);
  // back and forth for a week and then on the other side
  assert.deepEqual(crossed(trackOf(60, (i) => [i < 8 && i % 2 ? -1 : i ? 1 : -1, -30])), [[8, "north"]]);
  // west, a short way back, west, and east 100 days later
  const lon = (i) => (i < 5 ? -179 : i < 40 ? 179 : i < 45 ? -179 : i < 150 ? 179 : -179);
  assert.deepEqual(crossed(trackOf(200, (i) => [10, lon(i)])), [[5, "west"], [150, "east"]]);
  // the last crossing is told at once
  assert.deepEqual(crossed(trackOf(41, (i) => [i < 40 ? 1 : -1, -30])), [[40, "south"]]);
  // on the line itself it is on neither side
  assert.deepEqual(crossed(trackOf(80, (i) => [i < 5 ? 1 : i < 9 ? 0 : -1, -30])), [[9, "south"]]);
});

/** Two oceans side by side with their border at 20 degrees west, and a small sea inside the western one. */
const seas = (() => {
  const box = (label, west, east, south, north) => ({ label, xs: [west, east, east, west], ys: [south, south, north, north] });
  const label = (name) => ({ name, kind: "ocean", lat: 0, lon: 0 });
  return prepareSeas({
    scale: 1,
    labels: [label("West Ocean"), label("East Ocean"), label("Weed Sea")],
    rings: [box(1, -60, -20, -20, 20), box(2, -20, 40, -20, 20), box(3, -50, -40, 5, 15)],
  });
})();
/** The seas that the page has. */
const real = prepareSeas(parseMap(readFileSync(new URL("../../../static/drift/map/seas.bin", import.meta.url))));
const WEST = [10, -30];
const EAST = [10, -10];
const WEED = [10, -45];

/** What the log tells of seas, the oldest first, for a bottle that is for some days at each of some places. */
const seasTold = (...stays) => {
  const days = stays.flatMap(([place, n]) => Array.from({ length: n }, () => place));
  return logOf(bottle(trackOf(days.length - 1, (i) => days[i])), seas, km)
    .filter((e) => e.kind === "sea" || e.kind === "start")
    .map((e) => e.text)
    .reverse();
};

test("the smallest sea around a place is the one that is named", () => {
  assert.equal(seaAt(seas, ...WEED).name, "Weed Sea");
  assert.equal(seaAt(seas, ...WEST).name, "West Ocean");
  assert.equal(seaAt(seas, 60, 0), null);
});

test("an ocean that the date line cuts is one on both of its sides", () => {
  const places = Array.from({ length: 140 }, (_, i) => [30, 150 + i / 2 > 180 ? i / 2 - 210 : 150 + i / 2]);
  for (const place of places) assert.equal(seaAt(real, ...place)?.name, "North Pacific Ocean", place.join(" "));
  const track = trackOf(places.length - 1, (i) => places[i]);
  const told = logOf(bottle(track), real, km).filter((e) => e.kind !== "distance").map((e) => e.text).reverse();
  assert.deepEqual(told, ["Dropped in the North Pacific Ocean.", "Crossed the date line, going east."]);
  // out of a small sea in the smaller part of an ocean into the water around it is no news
  const box = (label, west, east) => ({ label, xs: [west, east, east, west], ys: [-20, -20, 20, 20] });
  const label = (name) => ({ name, kind: "ocean", lat: 0, lon: 0 });
  const two = prepareSeas({ scale: 1, labels: [label("Wide Ocean"), label("Weed Sea")], rings: [box(1, -180, -80), box(1, 130, 180), box(2, 140, 150)] });
  const out = logOf(bottle(trackOf(40, (i) => [10, 145 + i / 2])), two, km).filter((e) => e.kind === "start" || e.kind === "sea").map((e) => e.text);
  assert.deepEqual(out, ["Dropped in the Weed Sea."]);
});

test("the open water of the world has the name of a sea", () => {
  for (const [lat, lon] of [[35, 145], [0, 160], [-40, 170], [-30, 178], [20, 135], [55, 170], [35, -45], [-30, -20], [-20, 80], [-65, 100], [80, 0]]) {
    assert.ok(seaAt(real, lat, lon), `${lat} ${lon}`);
  }
});

test("a sea is told when the bottle has been in it for three days", () => {
  assert.deepEqual(seasTold([WEST, 5], [EAST, 40]), ["Dropped in the West Ocean.", "Came into the East Ocean."]);
  assert.deepEqual(seasTold([WEST, 5], [EAST, 2], [WEST, 40]), ["Dropped in the West Ocean."]);
});

test("coming back is told when the bottle stays for 30 days, and not when it goes to and fro", () => {
  assert.deepEqual(seasTold([WEST, 5], [EAST, 10], [WEST, 40]), ["Dropped in the West Ocean.", "Came into the East Ocean.", "Came back into the West Ocean."]);
  assert.deepEqual(seasTold([WEST, 5], [EAST, 10], [WEST, 10], [EAST, 10], [WEST, 10], [EAST, 40]), ["Dropped in the West Ocean.", "Came into the East Ocean."]);
  // after a long time away it is told at once
  assert.deepEqual(seasTold([WEST, 5], [EAST, 90], [WEST, 5]), ["Dropped in the West Ocean.", "Came into the East Ocean.", "Came back into the West Ocean."]);
});

test("leaving a small sea for the one around it is no news, and coming into it again is", () => {
  assert.deepEqual(seasTold([WEST, 5], [WEED, 10], [WEST, 90], [WEED, 5]), ["Dropped in the West Ocean.", "Came into the Weed Sea.", "Came back into the Weed Sea."]);
});

test("distances are told at 1,000, 5,000, and 10,000, in the units shown", () => {
  const t = trackOf(210, slow);
  const b = bottle(t);
  const k = logOf(b, null, km).filter((e) => e.kind === "distance").map((e) => e.text);
  assert.deepEqual(k, ["Has traveled 10,000 km.", "Has traveled 5,000 km.", "Has traveled 1,000 km."]);
  const m = logOf(b, null, mi).filter((e) => e.kind === "distance").map((e) => e.text);
  assert.deepEqual(m, ["Has traveled 5,000 miles.", "Has traveled 1,000 miles."]);
});

test("each 10,000 after the third is told", () => {
  const t = trackOf(430, slow);
  const k = logOf(bottle(t), null, km).filter((e) => e.kind === "distance").map((e) => e.text);
  assert.ok(k.includes("Has traveled 20,000 km."));
  assert.ok(k.includes("Has traveled 10,000 km."));
});

test("a fast current is told with its length and its top speed, and fast days close together are one entry", () => {
  const fast = (i) => [10, -60 + 1.5 * i];
  const t = trackOf(12, (i) => (i < 4 || i > 8 ? [10, -60 + 0.2 * i] : fast(i)));
  const out = logOf(bottle(t), null, km).filter((e) => e.kind === "fast");
  assert.equal(out.length, 1);
  assert.match(out[0].text, /^In a fast current for \d+ days, up to \d+\.\d km\/h\.$/);
  // one day of it is not worth an entry
  const short = trackOf(12, (i) => [10, -60 + 0.2 * i + (i > 5 ? 1.3 : 0)]);
  assert.equal(logOf(bottle(short), null, km).filter((e) => e.kind === "fast").length, 0);
  const none = logOf(bottle(trackOf(12, slow)), null, km).filter((e) => e.kind === "fast");
  assert.equal(none.length, 0);
});

test("high waves are told, low ones are not, in feet or meters", () => {
  const t = trackOf(20, slow);
  const b = bottle(t, { waves: [[H0 + 24 * 5, 7.2], [H0 + 24 * 9, 5.9]] });
  assert.ok(texts(b).includes("Waves of 7.2 m."));
  assert.ok(texts(b, mi).includes("Waves of 24 feet."));
  assert.equal(texts(b).filter((x) => x.startsWith("Waves")).length, 1);
});

test("a town is told once for a visit, at the closest pass", () => {
  const p = [[H0 + 24 * 5, 40, "Horta, Portugal"], [H0 + 24 * 6, 12, "Horta, Portugal"], [H0 + 24 * 7, 30, "Horta, Portugal"]];
  assert.deepEqual(townsTold(p), [[H0 + 24 * 6, 12, "Horta, Portugal"]]);
  const again = [...p, [H0 + 24 * 200, 9, "Horta, Portugal"]];
  assert.equal(townsTold(again).length, 2);
  const b = bottle(trackOf(20, slow), { passed: p });
  assert.ok(texts(b).includes("Passed 12 km from Horta, Portugal."));
  assert.ok(texts(b, mi).includes("Passed 7.5 miles from Horta, Portugal."));
});

test("a day has one entry, and the end wins over the others", () => {
  const t = trackOf(20, slow);
  const day = H0 + 24 * 5;
  const b = bottle(t, { waves: [[day, 8]], passed: [[day + 2, 4, "Horta, Portugal"]] });
  const out = logOf(b, null, km);
  assert.equal(out.filter((e) => Math.floor(e.hour / 24) === Math.floor(day / 24)).length, 1);
  assert.ok(out.some((e) => e.kind === "wave"));
  assert.ok(!out.some((e) => e.kind === "town"));
});

test("the middle of three of one kind in a row is left out", () => {
  const t = trackOf(30, slow);
  const b = bottle(t, { waves: [[H0 + 24 * 5, 7], [H0 + 24 * 10, 8], [H0 + 24 * 15, 9]] });
  const waves = logOf(b, null, km).filter((e) => e.kind === "wave");
  assert.deepEqual(waves.map((e) => e.text), ["Waves of 9 m.", "Waves of 7 m."]);
});

test("the log is newest first and has no entry before the drop", () => {
  const b = bottle(trackOf(40, slow), { waves: [[H0 + 24 * 5, 7]], passed: [[H0 + 24 * 20, 3, "Horta, Portugal"]] });
  const out = logOf(b, null, km);
  for (let i = 1; i < out.length; i++) assert.ok(out[i - 1].hour >= out[i].hour);
  assert.equal(out.at(-1).kind, "start");
  assert.ok(out.every((e) => e.hour >= H0));
});

test("a bottle with no track still has its first entry", () => {
  const out = logOf({ state: "sea", dropped: H0 * 3600, from: [10, 10], km: 0, track: [] }, null, km);
  assert.deepEqual(out.map((e) => e.text), ["Dropped in open water."]);
});
