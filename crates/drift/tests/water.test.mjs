// The streaks of the water: reading the flow file, the current at a place, and the lines' looks.

import assert from "node:assert/strict";
import test from "node:test";
import { STEP, fade, flowAt, lookOf, parseFlow, particleCount, random } from "../../../static/drift/water.js";

const near = (a, b, eps = 1e-9) => assert.ok(Math.abs(a - b) <= eps, `${a} is not ${b}`);

/** A flow file of the 1 degree grid where every cell is `cell(row, col) -> [u, v] | null`. */
function file(cell, day = 20_000) {
  const out = new Uint8Array(20 + 180 * 360 * 2);
  const view = new DataView(out.buffer);
  out.set([68, 70, 76, 87], 0);
  [1, day, 180, 360].forEach((x, i) => view.setUint32(4 + i * 4, x, true));
  for (let row = 0; row < 180; row++) {
    for (let col = 0; col < 360; col++) {
      const [u, v] = cell(row, col) ?? [-128, -128];
      view.setInt8(20 + (row * 360 + col) * 2, u);
      view.setInt8(20 + (row * 360 + col) * 2 + 1, v);
    }
  }
  return out;
}

test("the flow file has its day, its size and the bytes of each cell", () => {
  const flow = parseFlow(file(() => [10, -5], 20_123));
  assert.equal(flow.day, 20_123);
  assert.equal(flow.rows, 180);
  assert.equal(flow.cols, 360);
  assert.equal(flow.data[0], 10);
  assert.equal(flow.data[1], -5);
  assert.equal(flow.data.length, 180 * 360 * 2);
  assert.equal(parseFlow(file(() => [1, 1]).buffer).rows, 180);
});

test("a file that is not a flow file, or is cut short, is refused", () => {
  const bad = file(() => [1, 1]);
  bad[0] = 88;
  assert.throws(() => parseFlow(bad), /not a flow file/);
  const v2 = file(() => [1, 1]);
  v2[4] = 2;
  assert.throws(() => parseFlow(v2), /unknown version/);
  assert.throws(() => parseFlow(file(() => [1, 1]).subarray(0, 1000)), /too soon/);
});

test("in the middle of a cell the current is the cell's, in meters a second", () => {
  const flow = parseFlow(file(() => [25, -10]));
  const [u, v] = flowAt(flow, 10.5, 20.5);
  near(u, 25 * STEP);
  near(v, -10 * STEP);
});

test("between cells the current is between theirs", () => {
  // east current 10 steps west of 0 degrees, 30 steps east of it
  const flow = parseFlow(file((row, col) => [col < 180 ? 10 : 30, 0]));
  near(flowAt(flow, 0.5, -0.001)[0], 20 * STEP, 0.01);
  near(flowAt(flow, 0.5, -0.5)[0], 10 * STEP);
  near(flowAt(flow, 0.5, 0.5)[0], 30 * STEP);
  const mid = flowAt(flow, 0.5, 0.2)[0];
  assert.ok(mid > 10 * STEP && mid < 30 * STEP);
});

test("a cell without a current gives none, and its neighbours do not count it", () => {
  const flow = parseFlow(file((row, col) => (col === 180 ? null : [50, 0])));
  assert.equal(flowAt(flow, 0.5, 0.5), null);
  const [u] = flowAt(flow, 0.5, -0.1);
  near(u, 50 * STEP);
});

test("the current at 180 degrees and at the poles is found", () => {
  const flow = parseFlow(file(() => [5, 5]));
  assert.deepEqual(flowAt(flow, 0, 180).map((x) => Math.round(x * 100)), [10, 10]);
  assert.ok(flowAt(flow, 90, -180));
  assert.ok(flowAt(flow, -90, 540));
});

test("the number of lines is the same for a window at any view, and has limits", () => {
  assert.equal(particleCount(390, 844), Math.round((390 * 844) / 2400));
  assert.equal(particleCount(10, 10), 90);
  assert.equal(particleCount(4000, 3000), 700);
  assert.ok(particleCount(1280, 800) > particleCount(390, 844));
});

test("random numbers are in [0, 1) and the same for the same seed", () => {
  const [a, b, c] = [random(5), random(5), random(6)];
  const first = [a(), a(), a()];
  assert.deepEqual([b(), b(), b()], first);
  assert.notDeepEqual([c(), c(), c()], first);
  const r = random(1);
  for (let i = 0; i < 1000; i++) {
    const x = r();
    assert.ok(x >= 0 && x < 1);
  }
});

test("a line fades in and out over its life", () => {
  near(fade(0, 100), 0);
  near(fade(100, 100), 0, 1e-9);
  near(fade(50, 100), 1);
  assert.ok(fade(10, 100) < fade(30, 100));
  assert.ok(fade(90, 100) < fade(70, 100));
  assert.equal(fade(-5, 100), 0);
  near(fade(500, 100), 0);
});

test("faster water has longer, stronger lines, up to a limit", () => {
  const slow = lookOf(0.05);
  const fast = lookOf(0.5);
  assert.ok(fast.length > slow.length && fast.alpha > slow.alpha);
  assert.ok(slow.length >= 5 && lookOf(5).length <= 26);
  assert.equal(lookOf(2).alpha, lookOf(5).alpha);
  assert.ok(lookOf(0).alpha > 0);
});
