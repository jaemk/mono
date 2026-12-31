// What the page takes from the sea: when to ask again, the sentence, the bottle to show, the api calls.

import assert from "node:assert/strict";
import test from "node:test";
import { FIVE_MINUTES, OPENING, api, bestTraveled, nextRefresh, openingFor, seaSentence } from "../../../static/drift/sea.js";

test("the sea is asked again in 5 minutes, or at five past the hour when that comes first", () => {
  const hour = Date.UTC(2026, 11, 31, 10);
  assert.equal(nextRefresh(hour + 10 * 60_000), hour + 15 * 60_000);
  assert.equal(nextRefresh(hour + 58 * 60_000), hour + 63 * 60_000);
  assert.equal(nextRefresh(hour + 62 * 60_000), hour + 65 * 60_000);
  assert.equal(nextRefresh(hour + 1 * 60_000), hour + 5 * 60_000);
  assert.equal(nextRefresh(hour + 5 * 60_000), hour + 10 * 60_000);
  assert.equal(FIVE_MINUTES, 300_000);
});

test("the sentence has the number, with a comma over a thousand, and one or none", () => {
  assert.equal(seaSentence(70), "70 bottles are at sea now.");
  assert.equal(seaSentence(1), "1 bottle is at sea now.");
  assert.equal(seaSentence(0), "No bottles are at sea now.");
  assert.equal(seaSentence(1234), "1,234 bottles are at sea now.");
});

test("the bottle to show is the one at sea that went furthest in the box, else anywhere", () => {
  const list = [
    { id: 1, state: "sea", lat: 40, lon: -50, km: 900 },
    { id: 2, state: "sea", lat: 41, lon: -40, km: 3000 },
    { id: 3, state: "ashore", lat: 40, lon: -45, km: 9000 },
    { id: 4, state: "sea", lat: -20, lon: 100, km: 20000 },
  ];
  assert.equal(bestTraveled(list, OPENING).id, 2);
  assert.equal(bestTraveled(list.slice(2), OPENING).id, 4);
  assert.equal(bestTraveled(list.slice(2, 3), OPENING), null);
  assert.equal(bestTraveled([], OPENING), null);
  assert.equal(bestTraveled(list).id, 2);
});

test("a window that is higher than wide opens on the middle of the same sea", () => {
  assert.equal(openingFor(1280, 800), OPENING);
  const tall = openingFor(390, 844);
  assert.ok(tall.west > OPENING.west && tall.east < OPENING.east);
  assert.ok(tall.east - tall.west < 50);
});

test("the opening is from Cape Cod to Portugal", () => {
  assert.ok(OPENING.west < -70 && OPENING.east < 0 && OPENING.south < 30 && OPENING.north >= 45);
});

test("a call that works gives the answer, to the path under api/", async () => {
  const seen = [];
  globalThis.fetch = async (url, options) => {
    seen.push([url, options]);
    return { ok: true, status: 200 };
  };
  const answer = await api("sea", { cache: "no-store" });
  assert.equal(answer.status, 200);
  assert.deepEqual(seen, [["api/sea", { cache: "no-store" }]]);
});

test("a refusal carries the sentence that the server gave and its status", async () => {
  globalThis.fetch = async () => ({ ok: false, status: 503, json: async () => ({ error: "The sea is being read." }) });
  await assert.rejects(api("sea"), (e) => e.status === 503 && e.message === "The sea is being read.");
  globalThis.fetch = async () => ({ ok: false, status: 502, json: async () => Promise.reject(new Error("x")) });
  await assert.rejects(api("sea"), (e) => e.status === 502 && /can't be reached/.test(e.message));
});

test("no answer at all has status 0 and a sentence for the visitor", async () => {
  globalThis.fetch = async () => {
    throw new TypeError("failed");
  };
  await assert.rejects(api("flow"), (e) => e.status === 0 && e.message === "The sea can't be reached right now.");
});
