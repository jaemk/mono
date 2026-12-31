// The tracks of the fleet: reading api/tracks, a place on a day, the pace, and the sentences of playing.

import assert from "node:assert/strict";
import test from "node:test";
import { madeUpSea, encodeTracks } from "./made-up-sea.mjs";
import {
  DAY,
  TAIL_POINTS,
  beginSentence,
  countText,
  endSentence,
  endings,
  eventAt,
  finalSentence,
  fleetTracks,
  kmAt,
  makeTrack,
  paceOf,
  parseTracks,
  placeAt,
  stillAt,
  tailOf,
  thinEvents,
  tripEvents,
  tripTrack,
  worldAt,
} from "../../../static/drift/tracks.js";
import { worldX, worldY } from "../../../static/drift/projection.js";

const units = { place: (p) => `near ${p}` };
const near = (a, b, eps = 1e-6) => assert.ok(Math.abs(a - b) <= eps, `${a} is not ${b}`);

test("parseTracks reads what the made up sea writes", () => {
  const bytes = encodeTracks(20000, [
    { id: 1, first: 19000, places: [[10, -20], [10.5, -20.25], [11, -21]] },
    { id: 2, first: 19001, places: [[-5, 30]] },
  ]);
  const parsed = parseTracks(bytes);
  assert.equal(parsed.today, 20000);
  assert.equal(parsed.bottles.length, 2);
  assert.deepEqual([parsed.bottles[0].id, parsed.bottles[0].first], [1, 19000]);
  assert.deepEqual([...parsed.bottles[0].lat], [10, 10.5, 11]);
  assert.deepEqual([...parsed.bottles[0].lon], [-20, -20.25, -21]);
  assert.deepEqual([parsed.bottles[1].lat[0], parsed.bottles[1].lon[0]], [-5, 30]);
});

test("parseTracks keeps longitudes going past 180", () => {
  const parsed = parseTracks(encodeTracks(20000, [{ id: 3, first: 19000, places: [[0, 179.5], [0, 180.5], [0, -179]] }]));
  assert.deepEqual([...parsed.bottles[0].lon], [179.5, 180.5, 181]);
});

test("parseTracks refuses what is not a tracks file", () => {
  const good = encodeTracks(20000, [{ id: 1, first: 19000, places: [[1, 2], [2, 3]] }]);
  const bad = Buffer.from(good);
  bad.write("XXXX", 0, "latin1");
  assert.throws(() => parseTracks(bad), /not a tracks file/);
  const version = Buffer.from(good);
  version.writeUInt32LE(2, 4);
  assert.throws(() => parseTracks(version), /unknown version/);
  assert.throws(() => parseTracks(good.subarray(0, good.length - 1)), /ends too soon/);
  assert.throws(() => parseTracks(good.subarray(0, 10)), /not a tracks file/);
  assert.throws(() => parseTracks(Buffer.concat([good, Buffer.from([0])])), /more than it says/);
  const empty = Buffer.from(good);
  empty.writeUInt32LE(0, 24);
  assert.throws(() => parseTracks(empty), /no place/);
  const off = Buffer.from(good);
  off.writeInt32LE(91_000, 28);
  assert.throws(() => parseTracks(off), /off the earth/);
});

test("parseTracks reads the tracks of the made up sea: a bottle for each of the fleet and the visitors", () => {
  const sea = madeUpSea();
  const parsed = parseTracks(sea.tracks());
  assert.equal(parsed.today, Math.floor(sea.now / DAY));
  assert.equal(parsed.bottles.length, 102);
  assert.deepEqual([parsed.bottles[0].id, parsed.bottles[99].id], [1, 100]);
});

const line = (extra = {}) =>
  makeTrack(Float64Array.of(0, DAY, 2 * DAY), Float64Array.of(0, 10, 10), Float64Array.of(170, 190, 190), extra);

test("worldAt goes in a straight line between days, and stays at the ends", () => {
  const track = line();
  const out = worldAt(track, 0.5 * DAY);
  near(out[0], (worldX(170) + worldX(190)) / 2);
  near(out[1], (worldY(0) + worldY(10)) / 2);
  assert.deepEqual(worldAt(track, -5 * DAY), [worldX(170), worldY(0)]);
  assert.deepEqual(worldAt(track, 9 * DAY), [worldX(190), worldY(10)]);
  assert.deepEqual(worldAt(track, 2 * DAY), [worldX(190), worldY(10)]);
});

test("worldAt of one place is that place", () => {
  const track = makeTrack(Float64Array.of(DAY), Float64Array.of(5), Float64Array.of(6));
  assert.deepEqual(worldAt(track, 0), [worldX(6), worldY(5)]);
  assert.deepEqual(worldAt(track, 9 * DAY), [worldX(6), worldY(5)]);
});

test("placeAt gives the longitude in -180 to 180, also across the date line", () => {
  const track = line();
  const [lat, lon] = placeAt(track, 0.5 * DAY);
  near(lon, -180, 1e-6);
  near(lat, 5, 0.3);
  near(placeAt(track, 2 * DAY)[1], -170);
});

test("fleetTracks ends a bottle that is ashore at its end, and leaves visitors out", () => {
  const parsed = parseTracks(
    encodeTracks(20000, [
      { id: 1, first: 19990, places: [[10, 10], [11, 11], [12, 12]] },
      { id: 1001, first: 19990, places: [[1, 1]] },
    ]),
  );
  const ended = 19992 * DAY + 3600;
  const tracks = fleetTracks(parsed, [{ id: 1, state: "ashore", ended, dropped: 19990 * DAY }], 20000 * DAY);
  assert.equal(tracks.length, 1);
  assert.equal(tracks[0].n, 3);
  assert.equal(tracks[0].t[2], ended);
  assert.equal(tracks[0].ended, ended);
  assert.equal(tracks[0].state, "ashore");
});

test("fleetTracks goes on from the last midnight to where a bottle at sea is now", () => {
  const parsed = parseTracks(encodeTracks(20000, [{ id: 2, first: 19998, places: [[10, 10], [11, 11]] }]));
  const now = 19999 * DAY + 7200;
  const sea = { id: 2, state: "sea", lat: 11.5, lon: 11.5, hour: Math.floor(now / 3600), current: [0, 0] };
  const [track] = fleetTracks(parsed, [sea], now);
  assert.equal(track.n, 3);
  assert.equal(track.t[2], now);
  assert.equal(track.ended, null);
  near(track.lat[2], 11.5);
  near(track.lon[2], 11.5);
});

test("fleetTracks never moves the end of a bottle before its last place", () => {
  const parsed = parseTracks(encodeTracks(20000, [{ id: 3, first: 19990, places: [[0, 0], [1, 1], [2, 2]] }]));
  const [track] = fleetTracks(parsed, [{ id: 3, state: "ashore", ended: 19990 * DAY, dropped: 19990 * DAY }], 20000 * DAY);
  assert.ok(track.t[2] >= track.t[1]);
});

test("fleetTracks of the made up sea has 100 tracks and 26 at sea", () => {
  const sea = madeUpSea();
  const tracks = fleetTracks(parseTracks(sea.tracks()), sea.sea().bottles, sea.now);
  assert.equal(tracks.length, 100);
  assert.equal(tracks.filter((t) => t.ended === null).length, 26);
  for (const t of tracks) for (let i = 1; i < t.n; i++) assert.ok(t.t[i] >= t.t[i - 1]);
});

test("tripTrack counts the distance and ends at the km of the bottle", () => {
  const bottle = { id: 4, km: 300, state: "sea", track: [[0, 0, 0], [24, 0, 1], [48, 0, 3]] };
  const track = tripTrack(bottle);
  assert.equal(track.n, 3);
  assert.equal(track.t[2], 48 * 3600);
  near(track.km[2], 300);
  near(track.km[1], 100, 0.01);
  near(kmAt(track, 12 * 3600), 50, 0.01);
  assert.equal(kmAt(track, -1), 0);
  near(kmAt(track, 99 * 3600), 300);
});

test("tripTrack goes on past 180 degrees", () => {
  const track = tripTrack({ id: 5, km: 0, track: [[0, 0, 179], [24, 0, -179]] });
  assert.deepEqual([...track.lon], [179, 181]);
});

test("tailOf is the places of the last days, oldest first, and shrinks after the end", () => {
  const track = line();
  const buf = { t: new Float64Array(TAIL_POINTS), x: new Float64Array(TAIL_POINTS), y: new Float64Array(TAIL_POINTS) };
  let m = tailOf(track, 1.5 * DAY, 1, buf);
  assert.equal(m, 3);
  assert.equal(buf.t[0], 0.5 * DAY);
  assert.equal(buf.t[1], DAY);
  assert.equal(buf.t[2], 1.5 * DAY);
  m = tailOf(track, 0, 60, buf);
  assert.equal(m, 1);
  m = tailOf(track, 2.5 * DAY, 1, buf);
  assert.equal(buf.t[0], 1.5 * DAY);
  assert.equal(buf.t[m - 1], 2 * DAY);
  m = tailOf(track, 40 * DAY, 1, buf);
  assert.equal(m, 1);
  assert.deepEqual([buf.x[0], buf.y[0]], [worldX(190), worldY(10)]);
});

test("tailOf writes no more points than the buffer holds", () => {
  const n = TAIL_POINTS + 100;
  const t = Float64Array.from({ length: n }, (_, i) => i * DAY);
  const track = makeTrack(t, new Float64Array(n), new Float64Array(n));
  const buf = { t: new Float64Array(TAIL_POINTS), x: new Float64Array(TAIL_POINTS), y: new Float64Array(TAIL_POINTS) };
  assert.equal(tailOf(track, n * DAY, n, buf), TAIL_POINTS);
});

test("paceOf is a month a second, and never less than 8 seconds", () => {
  const long = paceOf(60 * 30.4375);
  near(long.seconds, 60);
  near(long.perSecond, 30.4375);
  const short = paceOf(3);
  assert.equal(short.seconds, 8);
  near(short.perSecond, 3 / 8);
  assert.equal(paceOf(1 / 24).seconds, 8);
});

test("thinEvents leaves out what comes too soon, and keeps the last", () => {
  const events = [0, 1, 2, 10, 11, 20].map((at) => ({ at, text: `e${at}` }));
  const kept = thinEvents(events, 2, 1.5);
  assert.deepEqual(kept.map((e) => e.at), [0, 10, 20]);
  const close = thinEvents([{ at: 0, text: "a" }, { at: 5, text: "b" }, { at: 5.5, text: "c" }], 2, 1.5);
  assert.deepEqual(close.map((e) => e.text), ["a", "c"]);
  assert.deepEqual(thinEvents([], 2), []);
});

test("thinEvents keeps every sentence at least 1.5 seconds", () => {
  const events = Array.from({ length: 60 }, (_, i) => ({ at: i * 0.7, text: `e${i}` }));
  const perSecond = 3;
  const kept = thinEvents(events, perSecond);
  for (let i = 1; i < kept.length; i++) assert.ok(kept[i].at - kept[i - 1].at >= 1.5 * perSecond - 1e-9);
  assert.equal(kept[kept.length - 1], events[events.length - 1]);
});

test("eventAt is the last event that has come, and null before the first", () => {
  const events = [{ at: 1, text: "a" }, { at: 3, text: "b" }];
  assert.equal(eventAt(events, 0.5), null);
  assert.equal(eventAt(events, 1).text, "a");
  assert.equal(eventAt(events, 2.9).text, "a");
  assert.equal(eventAt(events, 3).text, "b");
  assert.equal(eventAt(events, 99).text, "b");
});

test("tripEvents have their dates, no distances, and an end that comes with the last day", () => {
  const entries = [
    { hour: 0, kind: "start", text: "Dropped." },
    { hour: 48, kind: "distance", text: "Has traveled 1,000 miles." },
    { hour: 72, kind: "sea", text: "Came into the Sargasso Sea." },
    { hour: 245, kind: "end", text: "Washed ashore on Crete, 3 km from Rethymno, Greece." },
  ];
  assert.deepEqual(tripEvents(entries, 0, 10), [
    { at: 0, when: "Jan 1, 1970", text: "Dropped." },
    { at: 3, when: "Jan 4, 1970", text: "Came into the Sargasso Sea." },
    { at: 10, when: "Jan 11, 1970", text: "Washed ashore 3 km from Rethymno, Greece." },
  ]);
  assert.deepEqual(tripEvents(entries.slice(0, 1), 0, 10, "It is still at sea.").at(-1), { at: 10, text: "It is still at sea." });
});

test("endSentence tells how a bottle ended", () => {
  const ashore = { name: "Swift Heron", state: "ashore", place: "p", dropped: 0, ended: 62 * DAY };
  assert.equal(endSentence(ashore, units), "Swift Heron washed ashore near p.");
  const stuck = { ...ashore, state: "stuck" };
  assert.equal(endSentence(stuck, units), "Swift Heron got stuck near p, in ice or a harbor.");
  assert.equal(endSentence({ ...ashore, place: null }, units), "Swift Heron washed ashore.");
  assert.equal(endSentence({ ...stuck, place: null }, units), "Swift Heron got stuck in ice or a harbor.");
});

test("endings, stillAt, and the sentences of the count", () => {
  const mk = (id, state, ended) => ({ id, state, ended, bottle: { id, name: `B${id}`, state, place: null, dropped: 0, ended } });
  const tracks = [mk(1, "ashore", 5 * DAY), mk(2, "sea", null), mk(3, "stuck", 2 * DAY)];
  const list = endings(tracks, 0, units);
  assert.deepEqual(list.map((e) => [e.id, e.at]), [[3, 2], [1, 5]]);
  assert.equal(stillAt(tracks, 0), 3);
  assert.equal(stillAt(tracks, 2 * DAY), 2);
  assert.equal(stillAt(tracks, 9 * DAY), 1);
  assert.equal(countText(41, 100), "41 of 100 still at sea");
  assert.equal(finalSentence(26, 100), "The pale ones are ashore. Press any bottle to see its trip.");
  assert.equal(finalSentence(100, 100), "Press any bottle to see its trip.");
  assert.match(beginSentence(100, 1640995200), /^100 bottles were dropped on January 1, 2022\.$/);
  assert.match(beginSentence(1, 1640995200), /^1 bottle was dropped/);
});
