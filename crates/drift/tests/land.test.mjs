// The land of the chart: which map is used, the edges that are not coast, and the names of seas.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  MID_ZOOM,
  TILE_ZOOM,
  bandOf,
  boxOfView,
  coarseAt,
  inSea,
  isCut,
  landShare,
  nameCandidates,
  nameSize,
  onFrame,
  placeNames,
  prepare,
  prepareSeas,
  usesTiles,
} from "../../../static/drift/land.js";
import { isBorderEdge, parseMap } from "../../../static/drift/map.js";
import { latOfY, viewAt, worldX, worldY } from "../../../static/drift/projection.js";

const read = (path) => readFileSync(new URL(`../../../static/drift/map/${path}`, import.meta.url));

test("each zoom has one coast: 110m, then 50m, then 10m tiles over it", () => {
  assert.equal(coarseAt(1), "land110");
  assert.equal(coarseAt(MID_ZOOM - 0.01), "land110");
  assert.equal(coarseAt(MID_ZOOM), "land50");
  assert.equal(coarseAt(8), "land50");
  assert.equal(usesTiles(TILE_ZOOM - 0.01), false);
  assert.equal(usesTiles(TILE_ZOOM), true);
});

test("edges along 180 degrees and the poles are not coast", () => {
  const s = 100;
  assert.equal(onFrame(18000, 100, 18000, 500, s), true);
  assert.equal(onFrame(-18000, 100, -18000, 500, s), true);
  assert.equal(onFrame(17999, 100, 17999, 500, s), false);
  assert.equal(onFrame(100, -9000, 900, -9000, s), true);
  assert.equal(onFrame(100, -8999, 900, -8999, s), false);
  assert.equal(onFrame(18000, 100, 17000, 500, s), false);
});

test("the rings of a coarse map are world coordinates with a box, and the date line has seams", () => {
  const rings = prepare(parseMap(read("land110.bin")));
  assert.ok(rings.length > 100);
  for (const r of rings) {
    assert.ok(r.box[0] >= 0 && r.box[1] <= 1 && r.box[2] >= 0 && r.box[3] <= 1);
    assert.equal(r.wx.length, r.wy.length);
  }
  assert.ok(rings.some((r) => r.seam && r.seam.some(Boolean)), "some ring is cut at 180");
});

test("the edges of a tile along its border are marked as seams and the others are coast", () => {
  const map = parseMap(read("l10/n40w080.bin"));
  const rings = prepare(map, "n40w080");
  let [seams, coast] = [0, 0];
  map.rings.filter((r) => r.xs.length >= 3).forEach((ring, i) => {
    const n = ring.xs.length;
    for (let k = 0; k < n; k++) {
      const border = isBorderEdge("n40w080", ring.xs[k], ring.ys[k], ring.xs[(k + 1) % n], ring.ys[(k + 1) % n], map.scale);
      const flagged = rings[i].seam ? rings[i].seam[k] !== 0 : false;
      assert.equal(flagged, border);
      border ? seams++ : coast++;
    }
  });
  assert.ok(coast > 50, `${coast}`);
  assert.ok(seams > 0, "the tile is cut at its border");
});

/** The stretches [south, north] of the line at 70 W that a tile has seams along, from its rings. */
function seamsAt70W(name) {
  const map = parseMap(read(`l10/${name}.bin`));
  const rings = prepare(map, name);
  const kept = map.rings.filter((r) => r.xs.length >= 3);
  const out = [];
  kept.forEach((ring, r) => {
    const n = ring.xs.length;
    for (let k = 0; k < n; k++) {
      const j = (k + 1) % n;
      if (rings[r].seam?.[k] !== 1 || ring.xs[k] !== -70 * map.scale || ring.xs[j] !== -70 * map.scale) continue;
      out.push([Math.min(ring.ys[k], ring.ys[j]) / map.scale, Math.max(ring.ys[k], ring.ys[j]) / map.scale]);
    }
    for (const [x1, y1, x2, y2] of rings[r].spans ?? []) {
      if (Math.abs(x1 - 110 / 360) > 1e-9 || Math.abs(x2 - 110 / 360) > 1e-9) continue;
      const [a, b] = [latOfY(y1), latOfY(y2)];
      out.push([Math.min(a, b), Math.max(a, b)]);
    }
  });
  return out;
}

const covers = (stretches, lat) => stretches.some(([a, b]) => a <= lat && lat <= b);

test("a tile's border is a seam only where land is beside it, not across the Gulf of Maine", () => {
  for (const name of ["n40w070", "n40w080"]) {
    const seams = seamsAt70W(name);
    for (const lat of [40.5, 40.9, 41.1, 42.5, 43.2]) assert.equal(covers(seams, lat), false, `${name} at ${lat}: ${JSON.stringify(seams)}`);
  }
  // land is beside it at Maine, and Nantucket
  assert.ok(covers(seamsAt70W("n40w070"), 45));
  assert.ok(covers(seamsAt70W("n40w070"), 41.29));
});

test("the seas have boxes, and the biggest sea comes first", () => {
  const seas = prepareSeas(parseMap(read("seas.bin")));
  assert.ok(seas.length > 50);
  const atlantic = seas.find((s) => s.name === "North Atlantic Ocean");
  assert.ok(atlantic.box[1] - atlantic.box[0] > 0.1);
  assert.ok(seas.indexOf(atlantic) < seas.findIndex((s) => s.name === "Sargasso Sea"));
  assert.ok(nameSize(0) > nameSize(4) && nameSize(99) >= 13);
});

const label = (text, x, y, w = 100, h = 16) => ({ text, x, y, w, h });

test("names are placed largest first and never on each other", () => {
  const bounds = { x0: 0, y0: 0, x1: 800, y1: 600 };
  const placed = placeNames([label("A", 200, 200), label("B", 230, 205), label("C", 500, 300)], bounds, () => false);
  assert.deepEqual(placed.map((p) => p.text), ["A", "C"]);
  for (const p of placed) for (const q of placed) if (p !== q) assert.ok(p.rect.x1 < q.rect.x0 || q.rect.x1 < p.rect.x0 || p.rect.y1 < q.rect.y0 || q.rect.y1 < p.rect.y0);
});

test("a name that would be on land moves to a place that is not, or is left out", () => {
  const bounds = { x0: 0, y0: 0, x1: 800, y1: 600 };
  const water = (rect) => rect.y0 < 150;
  const blocked = (rect) => !water(rect);
  const moved = label("Sea", 300, 160);
  moved.tries = [[0, 0], [0, -40]];
  const [p] = placeNames([moved], bounds, blocked);
  assert.equal(p.y, 120);
  assert.deepEqual(placeNames([label("Land", 300, 400)], bounds, blocked), []);
});

test("a name that is not wholly in the window is not placed", () => {
  const bounds = { x0: 10, y0: 10, x1: 400, y1: 300 };
  assert.deepEqual(placeNames([label("Edge", 20, 100)], bounds, () => false), []);
  assert.equal(placeNames([label("In", 200, 100)], bounds, () => false).length, 1);
});

test("the share of land under a name comes from the picture of the land", () => {
  const [width, height, scale] = [10, 10, 4];
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) for (let x = 5; x < width; x++) data[(y * width + x) * 4 + 3] = 255;
  const mask = { data, width, height, scale };
  assert.equal(landShare(mask, { x0: 0, y0: 0, x1: 16, y1: 30 }), 0);
  assert.equal(landShare(mask, { x0: 24, y0: 0, x1: 36, y1: 30 }), 1);
  const half = landShare(mask, { x0: 8, y0: 0, x1: 32, y1: 30 });
  assert.ok(half > 0.3 && half < 0.7, `${half}`);
});

const ctx = { measureText: (t) => ({ width: t.length * 7 }), font: "" };

/** A sea that is a box in world units, with its name at a place. */
function sea(name, lat, lon, box, kind = 1) {
  const [x0, x1, y0, y1] = box;
  return { name, kind, lat, lon, box, parts: [{ wx: [x0, x1, x1, x0], wy: [y0, y0, y1, y1], box }] };
}

test("names are for seas that are large enough on the screen, spread over their sea, one for each copy of the world", () => {
  const geo = { x0: 0, y0: 0, ax: 1000, ay: 1000, W: 1000, H: 800, dpr: 1, copies: [0], seam: null };
  const big = sea("Big Sea", 0, -170, [0.02, 0.4, 0.1, 0.3]);
  const narrow = sea("Narrow", 0, -170, [0.02, 0.03, 0.1, 0.3]);
  const flat = sea("Flat", 0, -170, [0.02, 0.4, 0.1, 0.105]);
  const out = nameCandidates(ctx, [big, narrow, flat], geo);
  assert.deepEqual(out.map((c) => c.text), ["Big Sea"]);
  assert.ok(out[0].w > 7 * 7 && out[0].w <= 0.5 * 380 + 8);
  assert.ok(out[0].spacing >= nameSize(1) * 0.12);
  const copies = nameCandidates(ctx, [sea("Lake Sea", 0, 0,[0.45, 0.55, 0.4, 0.45])], { ...geo, W: 3000, copies: [0, 1, 2] });
  assert.deepEqual(copies.map((c) => Math.round(c.x)), [500, 1500, 2500]);
});

test("a window shows a box of the world, going round 180 when it has to", () => {
  const box = boxOfView(viewAt(10, -179, 5), 800, 600);
  assert.ok(box.west > 0 && box.east < 0, JSON.stringify(box));
  const whole = boxOfView(viewAt(10, 0, 0), 2000, 1000);
  assert.equal(whole.west, -180);
  const inner = boxOfView(viewAt(41, -71, 7), 800, 600);
  assert.ok(inner.west < -71 && inner.east > -71 && inner.south < 41 && inner.north > 41);
});

/** The parts of a drawing on a canvas of 1000 x 800 with a window of 600 x 400 in the middle of it. */
const windowed = { x0: 0, y0: 0, ax: 1000, ay: 1000, W: 1000, H: 800, dpr: 1, copies: [0], window: { x0: 200, y0: 200, x1: 800, y1: 600 } };
const lonOf = (x) => x * 360 - 180;

test("a place is in a sea by its shape, not by its box", () => {
  const seas = prepareSeas(parseMap(read("seas.bin")));
  const at = (name, lat, lon) => inSea(seas.find((s) => s.name === name), worldX(lon), worldY(lat));
  assert.equal(at("North Atlantic Ocean", 35, -40), true);
  assert.equal(at("North Atlantic Ocean", 36, 18), false);
  assert.equal(at("Sargasso Sea", 28, -60), true);
  assert.equal(at("Mediterranean Sea", 34, 18), true);
  // both halves of the North Pacific, and another copy of the world
  assert.equal(at("North Pacific Ocean", 30, -150), true);
  assert.equal(at("North Pacific Ocean", 30, 170), true);
  assert.equal(at("North Pacific Ocean", 30, 170 - 360), true);
});

test("a name at the edge of the window is pushed in, and is left out when that is not in its sea", () => {
  // the middle of the sea is 20 pixels from the left edge of the window
  const wide = sea("Edge Sea", latOfY(0.4), lonOf(0.22), [0.05, 0.6, 0.3, 0.5]);
  const [c] = nameCandidates(ctx, [wide], windowed);
  const [[dx, dy]] = c.tries;
  assert.ok(c.tries.length === 1 && dx > 0 && Math.abs(dy) < 1e-9, JSON.stringify(c.tries));
  assert.equal(isCut({ x0: c.x + dx - c.w / 2, x1: c.x + dx + c.w / 2, y0: c.y - 8, y1: c.y + 8 }, windowed.window), false);
  const narrow = sea("Edge Sea", latOfY(0.4), lonOf(0.22), [0.14, 0.23, 0.3, 0.5]);
  assert.deepEqual(nameCandidates(ctx, [narrow], windowed), []);
});

test("a sea that fills the window is named in it when its own middle is somewhere else", () => {
  const ocean = sea("Great Ocean", latOfY(0.05), lonOf(0.9), [0, 1, 0, 1], 0);
  const [c, ...more] = nameCandidates(ctx, [ocean], windowed);
  assert.equal(more.length, 0);
  assert.deepEqual([c.x, c.y, c.tries[0]], [500, 400, [0, 0]]);
  // none that is out of the sea: here only the lower right of the window is
  const corner = sea("Great Ocean", latOfY(0.9), lonOf(0.9), [0.45, 1, 0.5, 1], 0);
  const [d] = nameCandidates(ctx, [corner], windowed);
  assert.ok(d.tries.length > 0);
  for (const [dx, dy] of d.tries) assert.ok(d.x + dx > 500 && d.y + dy > 500, `${dx} ${dy}`);
});

test("a small sea keeps its name near its middle", () => {
  const seas = prepareSeas(parseMap(read("seas.bin")));
  const bight = seas.find((s) => s.name === "Great Australian Bight");
  // the whole world in 1228 pixels, as in a window that is 800 high
  const world = { x0: 0, y0: 0, ax: 1228, ay: 1228, W: 1228, H: 1228, dpr: 1, copies: [0] };
  for (const c of nameCandidates(ctx, [bight], world)) {
    for (const [dx, dy] of c.tries) assert.ok(inSea(bight, (c.x + dx) / 1228, (c.y + dy) / 1228), `${dx} ${dy}`);
  }
});

test("a name is cut by the edge of the window or by the scale of degrees, not when it is outside", () => {
  const win = { x0: 0, y0: 0, x1: 400, y1: 300 };
  const box = (x0, x1) => ({ x0, x1, y0: 100, y1: 116 });
  assert.equal(isCut(box(100, 200), win), false);
  assert.equal(isCut(box(-20, 60), win), true);
  assert.equal(isCut(box(10, 90), win), true);
  assert.equal(isCut(box(420, 500), win), false);
});

test("the band is full on the land, gone after 60 pixels, never rises on the way, and is faint around a rock", () => {
  const [width, height] = [120, 40];
  const coast = new Float32Array(width * height);
  for (let y = 0; y < height; y++) for (let x = 0; x < 40; x++) coast[y * width + x] = 1;
  const band = bandOf(coast, width, height);
  const row = 20 * width;
  assert.ok(band[row + 20] === 1 && band[row + 39] > 0.95, `${band[row + 39]}`);
  for (let x = 40; x < width; x++) assert.ok(band[row + x] <= band[row + x - 1] + 1e-6);
  assert.ok(band[row + 43] > 0.3 && band[row + 43] < 0.8, `${band[row + 43]}`);
  assert.ok(band[row + 56] < 1e-3);
  // the same in a row at the edge of the picture
  assert.ok(Math.abs(band[43] - band[row + 43]) < 1e-3);
  const rock = new Float32Array(width * height);
  rock[row + 60] = 1;
  const around = bandOf(rock, width, height);
  assert.ok(around[row + 60] < 0.1 && around[row + 63] > 0);
});
