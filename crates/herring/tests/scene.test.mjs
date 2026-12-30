// The drawing's numbers: the water, the ladder, and the shoal. Run with `node --test`.

import assert from "node:assert/strict";
import test from "node:test";

import { MAX_WAITING, SHOAL_DEPTH, SHOAL_LAYERS, holdBack, shoalOf, swimmer } from "../../../static/herring/fish.js";
import { geometry, high, poolBed, pondBed, skyY } from "../../../static/herring/scene.js";
import { herringLine, line } from "../../../static/herring/words.js";

test("the water keeps rising up to 160 cubic feet a second", () => {
  assert.equal(high(0), 0);
  assert.equal(high(2), 0);
  assert.ok(high(78) > 0.75 && high(78) < 0.9, `78: ${high(78)}`);
  assert.ok(high(100) > high(78));
  assert.ok(high(120) > high(100));
  assert.equal(high(160), 1);
  assert.equal(high(400), 1);
  assert.ok(high(1) < high(100));
});

test("the pool rises by up to 46 units, the pond by 12, and the ladder follows", () => {
  const low = geometry(0);
  const top = geometry(1);
  assert.equal(low.pool - top.pool, 46);
  assert.equal(low.pond - top.pond, 12);
  assert.ok(Math.abs(low.foot.x - 390) < 1);
  assert.equal(top.foot.y, top.pool + 10);
});

test("the beds slope: the pond is deepest at 1150 and comes up toward the dam and the right edge", () => {
  assert.equal(Math.round(pondBed(1150)), 578);
  assert.ok(pondBed(864) < pondBed(1150) - 30);
  assert.ok(pondBed(1600) < pondBed(1150) - 30);
  assert.ok(poolBed(790) > poolBed(0));
});

test("the sun is in the picture all year, and higher the higher it is", () => {
  // The highest of the year at the stream is 0.93, and its glow is 62 units wide.
  assert.ok(skyY(0.93) - 62 > 0 && skyY(0.93) < 100, `June: ${skyY(0.93)}`);
  assert.equal(skyY(0), 365);
  for (let sin = -0.05; sin < 0.93; sin += 0.01) assert.ok(skyY(sin + 0.01) < skyY(sin));
});

test("the fish of the pond stay clear of the dam", () => {
  for (let id = 1; id < 400; id++) for (let t = 0; t < 400; t += 20) assert.ok(swimmer(id * 7919, t).x > 0, `${id} at ${t}`);
});

test("the shoal is dense at the ladder's foot and thins to the left", () => {
  const all = shoalOf(MAX_WAITING);
  assert.equal(all.length, MAX_WAITING);
  const left = all.filter((f) => f.x < 790 / 4).length;
  assert.ok(left / all.length < 0.1, `left quarter: ${left}`);
  const nearFoot = all.filter((f) => f.x > 330).length;
  assert.ok(nearFoot / all.length > 0.4, `near the foot: ${nearFoot}`);
  // over most of the pool's height: no tenth holds more than 20 percent
  for (let tenth = 0; tenth < 10; tenth++) {
    const n = all.filter((f) => Math.min(9, Math.floor(f.y * 10)) === tenth).length;
    assert.ok(n / all.length <= 0.2, `tenth ${tenth}: ${n}`);
  }
  assert.ok(all.every((f) => f.y > 0 && f.y < 1));
  // there is no edge: fish are spread over the left half too
  assert.ok(all.some((f) => f.x < 250));
});

test("the shoal has three depths, and lengths vary by 25 percent", () => {
  const all = shoalOf(MAX_WAITING);
  for (const [i, { scale }] of SHOAL_LAYERS.entries()) {
    const lens = all.filter((f) => f.layer === i).map((f) => f.len / (50 * scale));
    assert.ok(lens.length > 20, `layer ${i}: ${lens.length}`);
    assert.ok(Math.min(...lens) >= 0.875 - 1e-9 && Math.max(...lens) <= 1.125 + 1e-9);
    assert.ok(Math.max(...lens) - Math.min(...lens) > 0.2);
  }
  assert.equal(SHOAL_LAYERS[0].scale, 0.55);
  assert.equal(SHOAL_LAYERS[2].scale, 1);
});

test("fish of one depth keep apart by at least 0.45 of a length", () => {
  const all = shoalOf(MAX_WAITING);
  for (let i = 0; i < all.length; i++) {
    for (let j = i + 1; j < all.length; j++) {
      const a = all[i];
      const b = all[j];
      if (a.layer !== b.layer) continue;
      const apart = Math.hypot(a.x - b.x, (a.y - b.y) * SHOAL_DEPTH);
      assert.ok(apart >= 0.45 * Math.max(a.len, b.len) - 1e-9, `${a.id} and ${b.id}: ${apart}`);
    }
  }
});

test("with fewer fish the shoal loses its left end, and is the same each time", () => {
  const all = shoalOf(MAX_WAITING);
  const few = shoalOf(20);
  assert.equal(few.length, 20);
  assert.deepEqual(few, all.slice(-20));
  assert.ok(Math.min(...few.map((f) => f.x)) >= Math.min(...shoalOf(100).map((f) => f.x)));
  assert.deepEqual(shoalOf(0), []);
  assert.equal(shoalOf(1000).length, MAX_WAITING);
});

test("a fish holds against the current: it drifts back slowly and swims forward again", () => {
  const slot = shoalOf(1)[0];
  const seen = [];
  for (let t = 0; t < 60; t += 0.25) seen.push(holdBack(slot, t));
  assert.ok(Math.min(...seen) >= 0 && Math.max(...seen) <= 16 + 1e-9);
  assert.ok(Math.max(...seen) > 10);
  // slow drift back, quick return: more steps rise than fall
  let rising = 0;
  let falling = 0;
  for (let i = 1; i < seen.length; i++) {
    if (seen[i] > seen[i - 1]) rising++;
    else if (seen[i] < seen[i - 1]) falling++;
  }
  assert.ok(rising > falling * 2, `${rising} rising, ${falling} falling`);
});

test("out of season the sentence says there are no herring now", () => {
  const herring = herringLine({ present: true, phase: "before", coming: [73, 90] });
  assert.equal(herring, "There are no herring now. The first ones are expected between March 15 and April 1.");
  const sentence = line({ temp: 6.7, flow: 78, present: true, herring });
  assert.match(sentence, /^The water is 44 F and the stream runs very high\. There are no herring now\. /);
});
