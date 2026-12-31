// The sky and the trees (FIREFLY-7), the parts of the scene that need no canvas.

import assert from "node:assert/strict";
import { test } from "node:test";
import { treeHeight } from "../../../../static/fireflies/plants.js";
import { skyColors } from "../../../../static/fireflies/scene.js";

const light = ([r, g, b]) => r + g + b;

test("the sky gets darker from dusk to night, and is blue and never black", () => {
  let before = Infinity;
  for (const minutes of [-20, 0, 15, 30, 60, 120, 180]) {
    const { top, low } = skyColors(minutes);
    assert.ok(light(top) <= before + 1, `${minutes} min`);
    before = light(top);
    assert.ok(top[2] > top[0], "more blue than red at the top");
    assert.ok(light(low) >= light(top) - 1, "lighter at the horizon");
    assert.ok(light(top) > 30, "not black");
  }
});

test("the line of trees is the same each time and stays within a few meters", () => {
  for (let x = -40; x <= 40; x += 0.7) {
    assert.equal(treeHeight(x), treeHeight(x));
    assert.ok(treeHeight(x) > 0 && treeHeight(x) < 30);
  }
});
