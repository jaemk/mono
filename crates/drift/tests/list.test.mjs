import assert from "node:assert/strict";
import test from "node:test";
import { groupsOf, sorted } from "../../../static/drift/list.js";

const DAY = 86400;
const b = (id, over = {}) => ({ id, state: "sea", km: 100, dropped: 0, ended: null, lat: 0, lon: 0, ...over });
const ctx = { now: 100 * DAY, middle: [0, 0] };

test("bottles are sorted by distance traveled, by time at sea, or by nearness, and ties go by number", () => {
  const list = [b(3, { km: 10 }), b(1, { km: 500 }), b(2, { km: 500 }), b(4, { km: 20 })];
  assert.deepEqual(sorted(list, "far", ctx).map((x) => x.id), [1, 2, 4, 3]);
  const old = [b(1, { dropped: 50 * DAY }), b(2, { dropped: 10 * DAY }), b(3, { dropped: 10 * DAY, ended: 20 * DAY })];
  assert.deepEqual(sorted(old, "long", ctx).map((x) => x.id), [2, 1, 3]);
  const near = [b(1, { lat: 40 }), b(2, { lat: 5 }), b(3, { lat: -20 })];
  assert.deepEqual(sorted(near, "near", ctx).map((x) => x.id), [2, 3, 1]);
});

test("the list has the visitor's bottles first, then at sea, ashore, and stuck, each with its count", () => {
  const list = [b(1), b(2, { state: "ashore" }), b(3, { state: "stuck" }), b(1001), b(1002, { state: "ashore" }), b(4)];
  const groups = groupsOf(list, [1002, 1001], "far", ctx);
  assert.deepEqual(groups.map((g) => g.label), ["Yours","At sea, 2", "Ashore, 1", "Stuck, 1"]);
  assert.deepEqual(groups[0].bottles.map((x) => x.id), [1002, 1001]);
  assert.deepEqual(groups[1].bottles.map((x) => x.id), [1, 4]);
});

test("a group with no bottles is left out, and a count over a thousand has a comma", () => {
  assert.deepEqual(groupsOf([b(1)], [], "far", ctx).map((g) => g.label), ["At sea, 1"]);
  const many = Array.from({ length: 1200 }, (_, i) => b(i + 1));
  assert.equal(groupsOf(many, [], "far", ctx)[0].label, "At sea, 1,200");
  assert.deepEqual(groupsOf([], [], "far", ctx), []);
});
