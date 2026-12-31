// The plot of a bottle: its track, the ticks of the months, and which of them are shown.

import assert from "node:assert/strict";
import test from "node:test";
import { controls, crosses, forecastWorld, labelBox, lengthAt, lengths, monthTicks, shade, thinTicks, trackWorld } from "../../../static/drift/plot.js";
import { worldX } from "../../../static/drift/projection.js";

const hours = (iso) => Date.parse(iso) / 3_600_000;
const near = (a, b, eps = 1e-9) => assert.ok(Math.abs(a - b) <= eps, `${a} is not ${b}`);

/** A track along the equator from east to west, a point a day, between two dates. */
function straight(from, to, lon0 = 10, step = 0.1) {
  const track = [];
  for (let h = hours(from), i = 0; h <= hours(to); h += 24, i++) track.push([h, 0, lon0 + i * step]);
  return track;
}

test("a track over the date line has longitudes that go on", () => {
  const world = trackWorld([[0, 5, 179.5], [24, 5, -179.8], [48, 5, -179.1]]);
  assert.ok(world.wx[1] > world.wx[0] && world.wx[2] > world.wx[1]);
  near(world.wx[1] - world.wx[0], 0.7 / 360, 1e-9);
  assert.ok(world.wx[2] > 1);
  const back = trackWorld([[0, 5, -179.5], [24, 5, 179.8]]);
  assert.ok(back.wx[1] < back.wx[0]);
});

test("a forecast goes on from where the track ends, also over the date line", () => {
  const f = forecastWorld([[5, 179.9], [5, -179.9], [5, -179.7]], worldX(179.6));
  assert.ok(f.wx[0] < f.wx[1] && f.wx[1] < f.wx[2]);
  near(f.wx[1] - f.wx[0], 0.2 / 360, 1e-9);
  near(f.wx[0], worldX(179.9), 1e-9);
});

test("the length of the line grows with each point", () => {
  const l = lengths(new Float64Array([0, 0.3, 0.3]), new Float64Array([0, 0, 0.4]));
  near(l[1], 0.3);
  near(l[2], 0.7);
});

test("there is a tick at each first of a month that the track passes, in the right place", () => {
  const world = trackWorld(straight("2024-01-15T00:00:00Z", "2024-04-10T00:00:00Z"));
  const ticks = monthTicks(world, lengths(world.wx, world.wy));
  assert.deepEqual(ticks.map((t) => t.label), ["Feb 2024", "Mar 2024", "Apr 2024"]);
  assert.deepEqual(ticks.map((t) => t.rank), [2, 2, 1]);
  // Feb 1 is 17 days after the first point, which has moved 0.1 degrees a day
  near(ticks[0].wx, worldX(10 + 17 * 0.1), 1e-9);
  near(ticks[0].dx, 1);
  near(ticks[0].dy, 0);
  assert.ok(ticks[0].s < ticks[1].s && ticks[1].s < ticks[2].s);
});

test("a january is a year's tick, the months of a quarter are next", () => {
  const world = trackWorld(straight("2023-12-01T00:00:00Z", "2025-01-20T00:00:00Z"));
  const ticks = monthTicks(world, lengths(world.wx, world.wy));
  assert.equal(ticks.length, 13);
  assert.deepEqual(ticks.filter((t) => t.rank === 0).map((t) => t.label), ["Jan 2024", "Jan 2025"]);
  assert.deepEqual(ticks.filter((t) => t.rank === 1).map((t) => t.label), ["Apr 2024", "Jul 2024", "Oct 2024"]);
  assert.equal(ticks[0].label, "Jan 2024");
});

test("a track that is too short has no ticks", () => {
  const world = trackWorld(straight("2024-02-02T00:00:00Z", "2024-02-20T00:00:00Z"));
  assert.deepEqual(monthTicks(world, lengths(world.wx, world.wy)), []);
  assert.deepEqual(monthTicks(trackWorld([[0, 0, 0]]), new Float64Array(1)), []);
});

const boxesTouch = (a, b) => a.x0 < b.x1 && a.x1 > b.x0 && a.y0 < b.y1 && a.y1 > b.y0;

function rects(ticks, kept, size, textWidth) {
  return kept.map(({ i, side }) => {
    const t = ticks[i];
    const l = labelBox(t, textWidth, side);
    const [x, y] = [t.wx * size, t.wy * size];
    return { x0: x + Math.min(l.x0, -4.5), x1: x + Math.max(l.x1, 4.5), y0: y + Math.min(l.y0, -4.5), y1: y + Math.max(l.y1, 4.5) };
  });
}

test("the ticks that are shown never touch, at any zoom", () => {
  const world = trackWorld(straight("2020-01-01T00:00:00Z", "2025-01-01T00:00:00Z", -60, 0.05));
  const ticks = monthTicks(world, lengths(world.wx, world.wy));
  assert.ok(ticks.length >= 60);
  let last = 0;
  for (const size of [800, 3000, 12000, 50000, 200000, 800000, 3_000_000]) {
    const kept = thinTicks(ticks, size, 60);
    assert.ok(kept.length >= 1);
    assert.ok(kept.length >= last, "more of them when zoomed in");
    last = kept.length;
    const r = rects(ticks, kept, size, 60);
    for (let i = 0; i < r.length; i++) for (let j = i + 1; j < r.length; j++) assert.ok(!boxesTouch(r[i], r[j]), `size ${size}: ${kept[i].i} and ${kept[j].i}`);
    assert.deepEqual(kept, [...kept].sort((a, b) => a.i - b.i));
  }
  assert.equal(thinTicks(ticks, 3_000_000, 60).length, ticks.length);
});

test("when there is room for few, the year's first ticks are the ones that stay", () => {
  const world = trackWorld(straight("2020-01-01T00:00:00Z", "2025-01-01T00:00:00Z", -60, 0.05));
  const ticks = monthTicks(world, lengths(world.wx, world.wy));
  const kept = thinTicks(ticks, 4000, 60);
  assert.ok(kept.length < ticks.length);
  const januaries = ticks.map((t, i) => (t.rank === 0 ? i : -1)).filter((i) => i >= 0);
  for (const i of januaries) assert.ok(kept.some((k) => k.i === i), `${ticks[i].label} stays`);
  const others = kept.filter((k) => ticks[k.i].rank > 0);
  assert.ok(others.length < kept.length);
});

test("the label of a tick is on the side that is up, beside the tick", () => {
  const east = labelBox({ dx: 1, dy: 0 }, 50);
  assert.ok(east.y1 <= 0 + 1e-9 && east.left, JSON.stringify(east));
  const south = labelBox({ dx: 0, dy: 1 }, 50);
  assert.equal(south.left, true);
  assert.ok(south.x0 > 0);
  // a line that goes down to the left has its label to the left of the tick
  const slant = labelBox({ dx: -Math.SQRT1_2, dy: Math.SQRT1_2 }, 50);
  assert.equal(slant.left, false);
  assert.ok(slant.x1 < 0 && slant.y1 < 0);
});

test("a date can be on the other side of the line", () => {
  const up = labelBox({ dx: 1, dy: 0 }, 50, 1);
  const down = labelBox({ dx: 1, dy: 0 }, 50, -1);
  assert.ok(up.y1 <= 0 && down.y0 >= 0, JSON.stringify([up, down]));
  assert.equal(labelBox({ dx: 0, dy: 1 }, 50, -1).left, false);
});

test("a line crosses a box when a part of it is inside", () => {
  const box = { x0: 0, y0: 0, x1: 10, y1: 4 };
  assert.equal(crosses(box, -5, 2, 15, 2), true);
  assert.equal(crosses(box, 5, -5, 5, 9), true);
  assert.equal(crosses(box, 3, 1, 4, 2), true);
  assert.equal(crosses(box, -5, 5, 15, 5), false);
  // its ends are on both sides of a corner, and it goes past it
  assert.equal(crosses(box, -4, 1, 3, 8), false);
  assert.equal(crosses(box, -1, 1, 3, 5), true);
});

test("no date is written over the line, and one goes to the other side when the line is on the first", () => {
  // east for a year, then back west a little to the north of it, over the dates of the way there
  const track = [];
  const start = hours("2024-01-15T00:00:00Z");
  for (let d = 0; d <= 340; d++) track.push([start + d * 24, 10, -60 + d * 0.1]);
  for (let d = 0; d <= 340; d++) track.push([start + (341 + d) * 24, 10.45, -26 - d * 0.1]);
  const world = trackWorld(track);
  const ticks = monthTicks(world, lengths(world.wx, world.wy));
  const size = 8000;
  const kept = thinTicks(ticks, size, 60, world);
  assert.ok(kept.some((k) => k.side === -1), "some are on the lower side");
  for (const { i, side } of kept) {
    const [x, y] = [ticks[i].wx * size, ticks[i].wy * size];
    const l = labelBox(ticks[i], 60, side);
    const box = { x0: x + l.x0, x1: x + l.x1, y0: y + l.y0, y1: y + l.y1 };
    for (let k = 1; k < world.wx.length; k++) {
      assert.equal(crosses(box, world.wx[k - 1] * size, world.wy[k - 1] * size, world.wx[k] * size, world.wy[k] * size), false, ticks[i].label);
    }
  }
});

test("no date is at the end of the line, where the bottle is, or on the circle at its start", () => {
  const world = trackWorld(straight("2024-01-30T00:00:00Z", "2024-04-03T00:00:00Z"));
  const ticks = monthTicks(world, lengths(world.wx, world.wy));
  const size = 20_000;
  const kept = thinTicks(ticks, size, 60, world).map((k) => ticks[k.i].label);
  // February 1 is 11 pixels after the start, April 1 is 11 pixels before the end
  assert.deepEqual(kept, ["Mar 2024"]);
});

test("the line is stronger toward today", () => {
  const strength = (step) => shade(step).match(/\d+/g).map(Number)[1];
  for (let s = 1; s < 8; s++) assert.ok(strength(s) < strength(s - 1), `${s}`);
  assert.equal(shade(7), "rgb(176, 31, 110)");
});

test("the smooth line is straight between points in a row and does not go far past a corner", () => {
  const row = controls([0, 10, 20], [0, 0, 0], 3, 0);
  assert.deepEqual(row.map((v) => Math.round(v * 1000) / 1000), [3.333, 0, 6.667, 0]);
  const [xs, ys] = [[0, 10, 10], [0, 0, 10]];
  for (const i of [0, 1]) {
    const [x1, y1, x2, y2] = controls(xs, ys, 3, i);
    for (const [x, y] of [[x1, y1], [x2, y2]]) assert.ok(x > -1 && x < 13.4 && y > -3.4 && y < 11, `${x} ${y}`);
  }
  // a point that is there twice makes no hole
  assert.ok(controls([5, 5, 5], [1, 1, 1], 3, 1).every(Number.isFinite));
});

test("lengthAt is the length of the line up to an hour", () => {
  const [hours, cum] = [[10, 20, 40], [0, 100, 300]];
  assert.equal(lengthAt(hours, cum, 0), 0);
  assert.equal(lengthAt(hours, cum, 10), 0);
  assert.equal(lengthAt(hours, cum, 15), 50);
  assert.equal(lengthAt(hours, cum, 30), 200);
  assert.equal(lengthAt(hours, cum, 40), 300);
  assert.equal(lengthAt(hours, cum, 99), 300);
  assert.equal(lengthAt([], [], 5), 0);
  assert.equal(lengthAt([5, 5], [0, 7], 5), 0);
});
