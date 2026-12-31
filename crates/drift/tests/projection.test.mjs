// The projection of the page: places and pixels, going round the world, fitting, and the scales.

import assert from "node:assert/strict";
import test from "node:test";
import {
  MAX_LAT,
  MIN_LAT,
  boxOf,
  centerView,
  chooseSteps,
  clampView,
  copiesFor,
  fitView,
  formatDegrees,
  fromScreen,
  kmPerPixel,
  latOfY,
  minZoomFor,
  niceScale,
  panPixels,
  sizeAt,
  stepRange,
  toScreen,
  viewAt,
  worldY,
  wrapLon,
  zoomAbout,
} from "../../../static/drift/projection.js";

const [W, H] = [800, 600];
const near = (a, b, eps = 1e-6) => assert.ok(Math.abs(a - b) <= eps, `${a} is not ${b}`);

test("a place goes to a pixel and back", () => {
  const view = viewAt(41.5, -71.3, 5);
  for (const [lat, lon] of [[41.5, -71.3], [43, -69], [40.1, -73.4], [-30, 20]]) {
    const [x, y] = toScreen(view, W, H, lat, lon);
    const back = fromScreen(view, W, H, x, y);
    near(back.lat, lat, 1e-9);
    near(back.lon, wrapLon(lon), 1e-9);
  }
  const [x, y] = toScreen(view, W, H, 41.5, -71.3);
  near(x, W / 2);
  near(y, H / 2);
});

test("the world goes round: the copy that is nearest is the one used", () => {
  const view = viewAt(10, 179, 4);
  const size = sizeAt(4);
  const [x] = toScreen(view, W, H, 10, -179);
  near(x, W / 2 + (2 / 360) * size, 1e-6);
  assert.equal(fromScreen(view, W, H, x, H / 2).lon > -180 && fromScreen(view, W, H, x, H / 2).lon < -178, true);
  const [x2] = toScreen(viewAt(10, -179, 4), W, H, 10, 179);
  near(x2, W / 2 - (2 / 360) * size, 1e-6);
});

test("longitudes are wrapped to [-180, 180)", () => {
  assert.equal(wrapLon(190), -170);
  assert.equal(wrapLon(-190), 170);
  assert.equal(wrapLon(180), -180);
  assert.equal(wrapLon(0), 0);
  assert.equal(wrapLon(540), -180);
});

test("latitude and world y are the Mercator functions of each other", () => {
  for (const lat of [-72, -30, 0, 41.5, 78]) near(latOfY(worldY(lat)), lat, 1e-9);
  near(worldY(0), 0.5);
  assert.ok(worldY(60) < worldY(30));
});

test("at the smallest zoom 72 S to 78 N is as high as the window", () => {
  const view = clampView({ cx: 0.5, cy: 0.5, zoom: 0 }, 1280, 800);
  assert.equal(view.zoom, minZoomFor(800));
  near(fromScreen(view, 1280, 800, 640, 0).lat, MAX_LAT, 1e-6);
  near(fromScreen(view, 1280, 800, 640, 800).lat, MIN_LAT, 1e-6);
});

test("the view cannot leave 72 S to 78 N, and keeps its longitude in [0, 1)", () => {
  const north = clampView(viewAt(84, 0, 6), W, H);
  assert.ok(fromScreen(north, W, H, W / 2, 0).lat <= MAX_LAT + 1e-9);
  const south = clampView(viewAt(-84, 0, 6), W, H);
  assert.ok(fromScreen(south, W, H, W / 2, H).lat >= MIN_LAT - 1e-9);
  const east = clampView({ cx: 2.25, cy: 0.5, zoom: 4 }, W, H);
  near(east.cx, 0.25);
  const west = clampView({ cx: -0.25, cy: 0.5, zoom: 4 }, W, H);
  near(west.cx, 0.75);
  assert.ok(clampView({ cx: 0, cy: 0.5, zoom: 40 }, W, H).zoom <= 13);
});

test("zooming keeps the place under the pointer where it is", () => {
  const view = viewAt(30, -40, 3);
  const [px, py] = [210, 480];
  const before = fromScreen(view, W, H, px, py);
  for (const zoom of [2.5, 4, 7.25]) {
    const next = zoomAbout(view, W, H, px, py, zoom);
    const after = fromScreen(next, W, H, px, py);
    near(after.lat, before.lat, 1e-7);
    near(after.lon, before.lon, 1e-7);
  }
});

test("dragging by pixels moves the place under the finger with it", () => {
  const view = viewAt(20, 10, 5);
  const [x, y] = toScreen(view, W, H, 22, 12);
  const next = panPixels(view, W, H, 50, -30);
  const [x2, y2] = toScreen(next, W, H, 22, 12);
  near(x2, x + 50, 1e-6);
  near(y2, y - 30, 1e-6);
});

test("the copies of the world that a window shows", () => {
  // the whole world is narrower than the window at the smallest zoom
  const wide = clampView({ cx: 0.5, cy: 0.5, zoom: 0 }, 1920, 800);
  assert.ok(copiesFor(wide, 1920, 0, 1).length >= 2);
  const close = viewAt(0, 0, 8);
  assert.equal(copiesFor(close, W, 0.5, 0.5, 0).length, 1);
  // at the date line a thing at the west edge of the world also shows at the east edge of the next
  const edge = { cx: 0.999, cy: 0.5, zoom: 6 };
  assert.deepEqual(copiesFor(edge, W, 0.002, 0.002, 0), [1]);
  assert.deepEqual(copiesFor(edge, W, 0.9995, 0.9995, 0), [0]);
});

test("a box of places goes the short way round the date line", () => {
  assert.deepEqual(boxOf([[0, 179], [5, -179]]), { south: 0, north: 5, west: 179, east: 181 });
  assert.deepEqual(boxOf([[1, -179], [2, 179]]), { south: 1, north: 2, west: -181, east: -179 });
  const box = boxOf([[41, -71], [38, -9], [45, -30]]);
  assert.deepEqual([box.west, box.east, box.south, box.north], [-71, -9, 38, 45]);
});

test("a box is fitted into the part of the window that the panels leave free", () => {
  const box = { south: 30, north: 40, west: -60, east: -40 };
  const insets = { top: 100, right: 380, bottom: 50, left: 0 };
  const view = fitView(box, 1280, 800, insets, { padding: 20 });
  const [west, north] = toScreen(view, 1280, 800, box.north, box.west);
  const [east, south] = toScreen(view, 1280, 800, box.south, box.east);
  assert.ok(west >= insets.left + 20 - 1e-6 && east <= 1280 - insets.right - 20 + 1e-6, `${west} ${east}`);
  assert.ok(north >= insets.top + 20 - 1e-6 && south <= 800 - insets.bottom - 20 + 1e-6, `${north} ${south}`);
  // and it is as large as it can be there
  assert.ok(east - west > 0.9 * (1280 - 380 - 40) || south - north > 0.9 * (800 - 150 - 40));
  const [cx, cy] = [(west + east) / 2, (north + south) / 2];
  near(cx, (0 + (1280 - 380)) / 2, 1);
  near(cy, (100 + (800 - 50)) / 2, 1);
});

test("a place goes to the middle of the free part, and a box that is a point gets the largest zoom", () => {
  const view = centerView(41, -71, 6, 1000, 700, { right: 400 });
  const [x, y] = toScreen(view, 1000, 700, 41, -71);
  near(x, 300, 1e-6);
  near(y, 350, 1e-6);
  const point = fitView({ south: 10, north: 10, west: 20, east: 20 }, W, H, {}, { maxZoom: 7 });
  assert.equal(point.zoom, 7);
});

test("a kilometer is fewer pixels near the poles, and the scale is a round length that fits", () => {
  near(kmPerPixel(0, 0), 40030.17 / 256, 1e-6);
  assert.ok(kmPerPixel(5, 60) < 0.51 * kmPerPixel(5, 0));
  const world = niceScale(kmPerPixel(0, 0), 120);
  assert.equal(world.km, 10000);
  assert.equal(world.text, "10,000 km");
  assert.ok(world.px <= 120 && world.px > 40);
  assert.equal(niceScale(0.02, 110).text, "2 km");
  assert.equal(niceScale(0.5, 110).text, "50 km");
  assert.equal(niceScale(0.0005, 110).text, "50 m");
  for (const k of [0.001, 0.3, 4, 90, 150]) {
    const s = niceScale(k, 100);
    assert.ok(s.px <= 100 + 1e-9 && s.px > 100 / 2.6, `${k}: ${s.px}`);
  }
});

test("the degree scale has segments of at least 9 pixels and labels 72 pixels apart that are on segments", () => {
  for (const px of [0.5, 3.4, 12, 100, 500, 4000, 60000]) {
    const { segment, label } = chooseSteps(px);
    assert.ok(segment * px >= 9 || segment === 90, `${px}: ${segment}`);
    assert.ok(label * px >= 72 || label === 90, `${px}: ${label}`);
    near(label / segment, Math.round(label / segment), 1e-9);
    assert.ok(label >= segment);
  }
  assert.deepEqual(chooseSteps(3.4), { segment: 5, label: 30 });
  assert.equal(chooseSteps(1000).segment, 1 / 60);
});

test("labels of the scale are written as degrees and minutes with their letters", () => {
  assert.equal(formatDegrees(41, "lat"), "41\u00b0N");
  assert.equal(formatDegrees(-33.5, "lat"), "33\u00b030'S");
  assert.equal(formatDegrees(0, "lat"), "0\u00b0");
  assert.equal(formatDegrees(-71.5, "lon"), "71\u00b030'W");
  assert.equal(formatDegrees(181, "lon"), "179\u00b0W");
  assert.equal(formatDegrees(-180, "lon"), "180\u00b0");
  assert.equal(formatDegrees(180, "lon"), "180\u00b0");
  assert.equal(formatDegrees(41 + 1 / 60, "lat"), "41\u00b01'N");
  assert.equal(formatDegrees(0, "lon"), "0\u00b0");
});

test("the numbers of a range of steps include the ends", () => {
  assert.deepEqual(stepRange(-71.2, -69.9, 0.5), [-143, -139]);
  assert.deepEqual(stepRange(0, 10, 5), [0, 2]);
});
