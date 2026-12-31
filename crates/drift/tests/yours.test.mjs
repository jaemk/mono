import assert from "node:assert/strict";
import test from "node:test";
import { createYours, KEY } from "../../../static/drift/yours.js";

const store = (initial = {}) => {
  const data = { ...initial };
  return { data, getItem: (k) => data[k] ?? null, setItem: (k, v) => void (data[k] = String(v)) };
};
const H = 3600;

test("a new bottle goes first, is kept, and is found again by a new list", () => {
  const s = store();
  const y = createYours(s);
  y.add(1001, 1000);
  y.add(1002, 2000);
  assert.deepEqual(y.ids, [1002, 1001]);
  assert.ok(y.has(1001));
  assert.deepEqual(createYours(s).ids, [1002, 1001]);
  y.remove(1002);
  assert.deepEqual(createYours(s).ids, [1001]);
});

test("adding a bottle again does not list it twice", () => {
  const y = createYours(store());
  y.add(5, 1);
  y.add(6, 2);
  y.add(5, 3);
  assert.deepEqual(y.ids, [5, 6]);
});

test("there is nothing to compare with before a second visit", () => {
  const y = createYours(store());
  y.add(1001, 0, 0);
  assert.equal(y.since(1001), null);
  y.visit(2 * H, () => 100);
  assert.equal(y.since(1001), null);
});

test("a visit more than 6 hours later makes the earlier one the point to compare with", () => {
  const s = store();
  const y = createYours(s);
  y.add(1001, 0, 0);
  y.visit(7 * H, () => 100);
  assert.deepEqual(y.since(1001), { km: 0, at: 0 });
  const again = createYours(s);
  again.visit(8 * H, () => 150);
  assert.deepEqual(again.since(1001), { km: 0, at: 0 });
  again.visit(20 * H, () => 400);
  assert.deepEqual(again.since(1001), { km: 100, at: 7 * H });
});

test("a bottle whose distance is not known keeps its record", () => {
  const y = createYours(store());
  y.add(1, 0, 0);
  y.visit(50 * H, () => null);
  assert.equal(y.since(1), null);
});

test("a broken, odd, or blocked storage gives an empty list and does not throw", () => {
  assert.deepEqual(createYours(store({ [KEY]: "{not json" })).ids, []);
  assert.deepEqual(createYours(store({ [KEY]: '{"a":1}' })).ids, []);
  const odd = JSON.stringify([{ id: 3 }, { id: "x" }, { id: 3 }, null, { id: -2 }, { id: 4, km: "far" }]);
  assert.deepEqual(createYours(store({ [KEY]: odd })).ids, [3, 4]);
  const broken = { getItem: () => { throw new Error("no"); }, setItem: () => { throw new Error("no"); } };
  const y = createYours(broken);
  y.add(9, 1);
  assert.deepEqual(y.ids, [9]);
  assert.deepEqual(createYours(null).ids, []);
});
