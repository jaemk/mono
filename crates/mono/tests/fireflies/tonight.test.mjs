// Tonight (FIREFLY-11) and the field notes in localStorage (FIREFLY-9).

import assert from "node:assert/strict";
import { test } from "node:test";
import { dateInRhodeIsland, fahrenheit, isCloudy, latestAir, tonight, usualTemp } from "../../../../static/fireflies/tonight.js";
import { loadNotes, mark, markEaten, KEY } from "../../../../static/fireflies/notes.js";

const memory = () => {
  const data = new Map();
  return { getItem: (k) => data.get(k) ?? null, setItem: (k, v) => data.set(k, v), data };
};
const throwing = {
  getItem() {
    throw new Error("denied");
  },
  setItem() {
    throw new Error("denied");
  },
};

test("tidepool keeps the air in tenths of a degree C", () => {
  assert.equal(fahrenheit(-22), 28);
  assert.equal(fahrenheit(222), 72);
  assert.equal(fahrenheit(0), 32);
});

test("the newest reading with an air temperature is the one", () => {
  const answer = {
    rules: [],
    readings: [
      { from: 100, weatherAt: 90, air: 100, sky: "Clear" },
      { from: 200, weatherAt: 190, air: 200, sky: "Mostly Cloudy" },
      { from: 300 },
    ],
  };
  assert.deepEqual(latestAir(answer), { tempF: 68, sky: "Mostly Cloudy" });
  assert.equal(latestAir({ rules: [], readings: [] }), null);
  assert.equal(latestAir(null), null);
  assert.equal(latestAir({ readings: [{ air: "warm" }] }), null);
});

test("cloud, rain, and snow dim the stars", () => {
  assert.equal(isCloudy("Mostly Cloudy"), true);
  assert.equal(isCloudy("Light Snow"), true);
  assert.equal(isCloudy("Clear"), false);
  assert.equal(isCloudy(null), false);
});

test("tonight takes the date, and the air and sky from tidepool", async () => {
  const now = new Date("2026-07-05T01:00:00Z"); // 9 pm on July 4 in Rhode Island
  const asked = [];
  const found = await tonight(now, async (url) => {
    asked.push(url);
    return { readings: [{ from: 1, weatherAt: 1, air: 180, sky: "Clear" }] };
  });
  assert.deepEqual(found, { y: 2026, m: 7, d: 4, tempF: 64, sky: "Clear", usual: false, cloudy: false });
  assert.equal(asked.length, 1);
  assert.match(asked[0], /^\/tidepool\/api\/inputs\?from=\d+&to=\d+$/);
  const to = Number(asked[0].split("to=")[1]);
  assert.equal(to, Math.floor(now.getTime() / 1000));
});

test("the date is the one in Rhode Island, not the one where the visitor is", () => {
  // 2:30 am in UTC on July 5 is 10:30 pm on July 4 in Rhode Island, in summer time
  assert.deepEqual(dateInRhodeIsland(new Date("2026-07-05T02:30:00Z")), { y: 2026, m: 7, d: 4 });
  // 5:30 am in UTC on January 1 is 12:30 am the same day in winter time
  assert.deepEqual(dateInRhodeIsland(new Date("2026-01-01T05:30:00Z")), { y: 2026, m: 1, d: 1 });
  // 4:30 am in UTC on January 1 is still December 31 there
  assert.deepEqual(dateInRhodeIsland(new Date("2026-01-01T04:30:00Z")), { y: 2025, m: 12, d: 31 });
});

test("without an answer from tidepool it uses what is usual for the month", async () => {
  const now = new Date("2026-12-29T01:00:00Z"); // 8 pm on December 28 in Rhode Island
  for (const fail of [
    async () => {
      throw new Error("offline");
    },
    async () => ({ readings: [] }),
    async () => "not json",
  ]) {
    const found = await tonight(now, fail);
    assert.deepEqual(found, { y: 2026, m: 12, d: 28, tempF: usualTemp(12), sky: null, usual: true, cloudy: false });
  }
  assert.ok(usualTemp(12) < 40 && usualTemp(7) > 60);
});

test("the notes are kept and read back", () => {
  const storage = memory();
  const notes = loadNotes(storage);
  assert.equal(notes.kinds.pyralis.seen, false);
  assert.equal(mark(notes, storage, "pyralis", "seen"), true);
  assert.equal(mark(notes, storage, "pyralis", "seen"), false);
  assert.equal(mark(notes, storage, "ignitus", "called"), true);
  assert.equal(markEaten(notes, storage), true);
  const again = loadNotes(storage);
  assert.equal(again.kinds.pyralis.seen, true);
  assert.equal(again.kinds.pyralis.named, false);
  assert.equal(again.kinds.ignitus.called, true);
  assert.equal(again.eaten, true);
});

test("a storage that throws, or holds something else, loses only the notes", () => {
  const notes = loadNotes(throwing);
  assert.equal(mark(notes, throwing, "pyralis", "named"), true);
  assert.equal(notes.kinds.pyralis.named, true);
  for (const text of ["{", "42", "null", '{"kinds":5}']) {
    const storage = memory();
    storage.data.set(KEY, text);
    assert.equal(loadNotes(storage).kinds.pyralis.seen, false);
  }
});
