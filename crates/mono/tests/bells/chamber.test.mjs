import assert from "node:assert/strict";
import { test } from "node:test";
import { lastBefore, skyAt, slots } from "../../../../static/bells/chamber.js";

test("on a wide screen the ropes run from left to right on a half circle open toward the viewer", () => {
  for (const width of [900, 1080, 1500]) {
    for (const n of [4, 5, 6, 7, 8]) {
      const ropes = slots(n, width, false);
      assert.equal(ropes.length, n);
      for (let i = 1; i < n; i++) assert.ok(ropes[i].x > ropes[i - 1].x, `${n} bells at ${width}: bell ${i + 1}`);
      // the board is on the left, and the last rope is not cut off at the right
      assert.ok(ropes[0].x >= 0.04 * width + Math.min(360, 0.38 * width), `${n} bells at ${width}: the first is under the board`);
      assert.ok(ropes[n - 1].x <= width - 30, `${n} bells at ${width}: the last is cut off`);
      // the ends are in front (depth near 1), the middle at the back
      const depth = ropes.map((rope) => rope.depth);
      const back = Math.min(...depth);
      assert.ok(depth[0] > 0 && depth[n - 1] > 0);
      assert.ok(depth[0] > back && depth[n - 1] > back);
      assert.ok(depth.slice(1, -1).every((d) => d < depth[0]));
    }
  }
});

test("on a phone the ropes stand side by side in order", () => {
  const ropes = slots(6, 390, true);
  for (let i = 1; i < 6; i++) assert.ok(ropes[i].x > ropes[i - 1].x);
  assert.ok(ropes[0].x > 0 && ropes[5].x < 390);
});

test("the last blow at or before a time, and the sky by the hour", () => {
  const blows = [{ t: 1 }, { t: 3 }, { t: 5 }];
  assert.equal(lastBefore(blows, 0.5), null);
  assert.equal(lastBefore(blows, 3).t, 3);
  assert.equal(lastBefore(blows, 4.9).t, 3);
  assert.equal(lastBefore(blows, 99).t, 5);
  assert.equal(skyAt(12), "day");
  assert.equal(skyAt(17), "dusk");
  assert.equal(skyAt(23.9), "night");
  assert.equal(skyAt(3), "night");
});
