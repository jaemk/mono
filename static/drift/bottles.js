// The bottles of /api/sea on the chart: where they are now, their tails, how they are drawn, and
// which ones are under a press.

import { clamp, copiesFor, rad, sizeAt, worldX, worldY, wrapLon } from "./projection.js";

export const GLASS = { green: "#3E7D5A", amber: "#B5702A", blue: "#2F6DA3", clear: "#8FA3A8" };
export const INK = "#23303B";
const TAIL_COLOR = "rgba(91, 104, 114, 0.35)";
const METERS_PER_DEGREE = 111194.9;
/** A bottle moves on with its current for at most this long after its last full hour. */
export const MOVE_ON_SECONDS = 5400;
/** How long a bottle takes to get from where it was shown to a new position. */
export const SETTLE_MS = 10_000;
export const PICK_RADIUS = 24;

/** The places of a tail in /api/sea: [[lat, lon], ...] from the first place and the steps after it. */
export function decodeTail(tail) {
  const out = [];
  let [lat, lon] = [0, 0];
  for (let i = 0; i + 1 < tail.length; i += 2) {
    lat += tail[i];
    lon += tail[i + 1];
    out.push([lat / 1000, lon / 1000]);
  }
  return out;
}

/** The places of a tail with the place of the bottle after them, going the short way round 180. */
export function tailWithEnd(tail, lat, lon) {
  const places = decodeTail(tail);
  const last = places.length ? places[places.length - 1][1] : lon;
  places.push([lat, last + wrapLon(lon - last)]);
  return places;
}

/** Where a bottle is `seconds` after the hour of its last position, carried on by its current. */
export function movedOn(b, seconds) {
  if (b.state !== "sea" || !b.current) return [b.lat, b.lon];
  const t = clamp(seconds, 0, MOVE_ON_SECONDS);
  const [u, v] = b.current;
  const lat = b.lat + (v * t) / METERS_PER_DEGREE;
  const cos = Math.max(Math.cos(rad(b.lat)), 0.01);
  return [clamp(lat, -89.9, 89.9), wrapLon(b.lon + (u * t) / (METERS_PER_DEGREE * cos))];
}

/** The height of a bottle in pixels for a zoom: 20 at the opening of a wide window, 30 when zoomed in. */
export const bottleHeight = (zoom) => clamp(20 + 3.2 * (zoom - 4.6), 13, 30);
/** How strong the other bottles are while one is open. */
const OTHERS = 0.3;

/** A number from an id that is always the same, in [0, 1). */
export function unit(id, salt = 0) {
  let h = (Math.imul(id + 1, 0x9e3779b1) ^ Math.imul(salt + 7, 0x85ebca6b)) >>> 0;
  h = Math.imul(h ^ (h >>> 15), 0x2c1b3c6d) >>> 0;
  h = Math.imul(h ^ (h >>> 12), 0x297a2d39) >>> 0;
  return ((h ^ (h >>> 15)) >>> 0) / 4294967296;
}

/**
 * The bottles that are within `radius` pixels of a press, the nearest first. `items` are what
 * `layout` gives: { bottle, x, y }.
 */
export function pickAt(items, x, y, radius = PICK_RADIUS) {
  const hits = [];
  for (const item of items) {
    const dist = Math.hypot(item.x - x, item.y - y);
    if (dist <= radius) hits.push({ ...item, dist });
  }
  return hits.sort((a, b) => a.dist - b.dist || a.bottle.id - b.bottle.id);
}

/**
 * The bottles that are close together at a press: those within `radius` of it, and every bottle
 * that is within `gap` pixels of one of them, again and again. Nearest to the press first.
 */
export function crowdAt(items, x, y, radius = PICK_RADIUS, gap = 16) {
  const group = pickAt(items, x, y, radius);
  const seen = new Set(group.map((h) => h.bottle.id));
  for (let i = 0; i < group.length; i++) {
    for (const item of items) {
      if (seen.has(item.bottle.id)) continue;
      if (Math.hypot(item.x - group[i].x, item.y - group[i].y) <= gap) {
        seen.add(item.bottle.id);
        group.push({ ...item, dist: Math.hypot(item.x - x, item.y - y) });
      }
    }
  }
  return group.sort((a, b) => a.dist - b.dist || a.bottle.id - b.bottle.id);
}

/**
 * Where the name of a bottle stands beside it: the box { x0, y0, x1, y1, side } to the right, to the
 * left, above, or below, whichever covers the fewest other bottles and panels and is in the window.
 * The side it is on now is kept unless another is clearly better.
 */
export function tagBox({ x, y }, width, height, reach, others, { w, h, covered = [], now = null }) {
  const boxes = [
    { side: "right", x0: x + reach, y0: y - height / 2 },
    { side: "left", x0: x - reach - width, y0: y - height / 2 },
    { side: "above", x0: x - width / 2, y0: y - reach - height },
    { side: "below", x0: x - width / 2, y0: y + reach },
  ];
  let best = null;
  for (const b of boxes) {
    [b.x1, b.y1] = [b.x0 + width, b.y0 + height];
    b.cost = b.side === now ? -1.5 : 0;
    if (b.x0 < 26 || b.x1 > w - 26 || b.y0 < 26 || b.y1 > h - 26) b.cost += 20;
    for (const c of covered) if (b.x0 < c.x1 && b.x1 > c.x0 && b.y0 < c.y1 && b.y1 > c.y0) b.cost += 10;
    for (const o of others) if (o.x > b.x0 - 5 && o.x < b.x1 + 5 && o.y > b.y0 - 8 && o.y < b.y1 + 8) b.cost += 1;
    if (!best || b.cost < best.cost) best = b;
  }
  return best;
}

let shapes = null;

/** The outline of a bottle, 9 wide and 20 high, upright, around (0, 0). Made when it is first needed. */
function glyphs() {
  if (shapes) return shapes;
  const body = new Path2D();
  body.moveTo(-1.7, -8.6);
  body.lineTo(1.7, -8.6);
  body.lineTo(1.7, -4.4);
  body.bezierCurveTo(1.7, -2.6, 4.5, -2.6, 4.5, 0.6);
  body.lineTo(4.5, 7);
  body.quadraticCurveTo(4.5, 10, 1.5, 10);
  body.lineTo(-1.5, 10);
  body.quadraticCurveTo(-4.5, 10, -4.5, 7);
  body.lineTo(-4.5, 0.6);
  body.bezierCurveTo(-4.5, -2.6, -1.7, -2.6, -1.7, -4.4);
  body.closePath();
  const cork = new Path2D();
  cork.rect(-2, -10.4, 4, 2.2);
  const shine = new Path2D();
  shine.moveTo(-2.9, 1.4);
  shine.lineTo(-2.9, 6.6);
  shapes = { body, cork, shine };
  return shapes;
}

const sprites = new Map();

/**
 * A bottle drawn once, upright, on a canvas of its own: `scale` is device pixels for each unit of
 * the outline. Drawing a copy of it, turned, costs far less than drawing the outline each frame.
 */
function spriteFor(glass, ashore, scale) {
  const key = `${glass}|${ashore}|${Math.round(scale * 4)}`;
  let canvas = sprites.get(key);
  if (canvas) return canvas;
  const glyph = glyphs();
  canvas = document.createElement("canvas");
  canvas.width = Math.ceil(13 * scale);
  canvas.height = Math.ceil(25 * scale);
  const ctx = canvas.getContext("2d");
  ctx.setTransform(scale, 0, 0, scale, canvas.width / 2, canvas.height / 2);
  ctx.lineJoin = "round";
  ctx.fillStyle = GLASS[glass] ?? GLASS.clear;
  ctx.strokeStyle = INK;
  ctx.lineWidth = 1 / scale;
  ctx.fill(glyph.body);
  ctx.stroke(glyph.body);
  ctx.fillStyle = "#6F6547";
  ctx.fill(glyph.cork);
  ctx.stroke(glyph.cork);
  if (!ashore) {
    ctx.strokeStyle = "rgba(255, 255, 255, 0.55)";
    ctx.lineWidth = 1.2 / scale;
    ctx.lineCap = "round";
    ctx.stroke(glyph.shine);
  }
  sprites.set(key, canvas);
  return canvas;
}

/** The ring around a bottle, as a share of the bottle's height. */
const RING = 0.82;
const TAG_FONT = '500 15px "Alegreya Sans", sans-serif';

/** The ring around a bottle at (0, 0) of the context's transform. */
function strokeRing(ctx, radius) {
  ctx.beginPath();
  ctx.arc(0, 0, radius, 0, 6.2832);
  ctx.lineWidth = 3.5;
  ctx.strokeStyle = "rgba(255, 255, 255, 0.9)";
  ctx.stroke();
  ctx.lineWidth = 1.25;
  ctx.strokeStyle = INK;
  ctx.stroke();
}

/**
 * One bottle in its glass at a point of the window, for what is not one of the sea's bottles: `height`
 * in pixels, `angle` in radians, with a ring around it or not, as one that is ashore (no shine) or not. Leaves the
 * context as the chart has it.
 */
export function drawBottleAt(ctx, x, y, glass, { height, dpr, angle = 0, ring = false, alpha = 1, ashore = false }) {
  if (ring) {
    ctx.setTransform(dpr, 0, 0, dpr, x * dpr, y * dpr);
    strokeRing(ctx, height * RING);
  }
  const scale = height / 20;
  const step = Math.max(Math.round(scale * dpr * 4) / 4, 0.25);
  const picture = spriteFor(glass, ashore, step);
  const r = (scale * dpr) / step;
  const [c, s] = [Math.cos(angle), Math.sin(angle)];
  ctx.setTransform(c * r, s * r, -s * r, c * r, x * dpr, y * dpr);
  ctx.globalAlpha = alpha;
  ctx.drawImage(picture, -picture.width / 2, -picture.height / 2);
  ctx.globalAlpha = 1;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
}

export function createBottles({ reduced = false } = {}) {
  /** @type {Map<number, any>} */
  const byId = new Map();
  let skew = 0;
  let selected = null;
  let marked = null;
  let items = [];
  let still = reduced;
  let hidden = false;

  /** Seconds since 1970 by the server's clock. */
  const clock = (ms) => ms / 1000 + skew;

  const place = (b, ms) => movedOn(b, clock(ms) - b.hour * 3600);

  /** Where the bottle is shown at a time: its place, plus what is left of the move from where it was. */
  const shown = (b, ms) => {
    const [lat, lon] = place(b, ms);
    if (!b.off) return [lat, lon];
    const left = 1 - clamp((ms - b.offAt) / SETTLE_MS, 0, 1);
    const k = left * left;
    return [lat + b.off[0] * k, wrapLon(lon + b.off[1] * k)];
  };

  /** The name of the marked bottle on a small piece of paper beside the copy of it that is nearest to the middle. */
  const drawTag = (ctx, chart, mine, others, reach) => {
    const { width: w, height: h } = chart;
    const [item] = mine.sort((a, b) => Math.abs(a.x - w / 2) - Math.abs(b.x - w / 2));
    if (!item || !marked.name) return (marked.box = null);
    ctx.font = TAG_FONT;
    const width = Math.ceil(ctx.measureText(marked.name).width) + 14;
    const b = tagBox(item, width, 24, reach, others, { w, h, covered: chart.covered, now: marked.box?.side });
    marked.box = b;
    ctx.beginPath();
    ctx.roundRect(b.x0, b.y0, width, 24, 3);
    ctx.fillStyle = "#fff";
    ctx.fill();
    ctx.lineWidth = 1;
    ctx.strokeStyle = "rgba(35, 48, 59, 0.45)";
    ctx.stroke();
    ctx.fillStyle = INK;
    ctx.textAlign = "left";
    ctx.textBaseline = "middle";
    ctx.fillText(marked.name, b.x0 + 7, b.y0 + 13);
  };

  const bottles = {
    get list() {
      return [...byId.values()];
    },
    get items() {
      return items;
    },
    get(id) {
      return byId.get(id) ?? null;
    },
    get selected() {
      return selected;
    },
    set still(value) {
      still = Boolean(value);
    },
    /** While hidden the bottles and their tails are not drawn and have no places in the window (the page draws its own). */
    setHidden(on) {
      hidden = Boolean(on);
      if (hidden) items = [];
    },
    get hidden() {
      return hidden;
    },
    /** Takes the answer of /api/sea. A bottle that was shown somewhere else moves to its new place slowly. */
    update(sea, ms = Date.now()) {
      skew = sea.now - ms / 1000;
      const next = new Map();
      for (const raw of sea.bottles) {
        const old = byId.get(raw.id);
        const b = { ...raw, tailPlaces: tailWithEnd(raw.tail ?? [], raw.lat, raw.lon) };
        const last = b.tailPlaces[b.tailPlaces.length - 1];
        b.tw = new Float64Array(b.tailPlaces.length * 2);
        b.tailPlaces.forEach(([lat, lon], i) => {
          b.tw[i * 2] = worldX(lon) - worldX(last[1]);
          b.tw[i * 2 + 1] = worldY(lat) - worldY(last[0]);
        });
        if (old) {
          const [lat, lon] = shown(old, ms);
          const [nlat, nlon] = place(b, ms);
          const off = [lat - nlat, wrapLon(lon - nlon)];
          if (Math.abs(off[0]) + Math.abs(off[1]) > 1e-6) {
            b.off = off;
            b.offAt = ms;
          }
        }
        next.set(b.id, b);
      }
      byId.clear();
      for (const [id, b] of next) byId.set(id, b);
    },
    select(id) {
      selected = id;
      if (id !== null) marked = null;
    },
    /** Puts a ring around a bottle, with its name beside it (null for none). A press on the name is one on the bottle. */
    mark(id, name = "") {
      marked = id === null ? null : { id, name, box: null };
    },
    get marked() {
      return marked?.id ?? null;
    },
    /** Where the name of the marked bottle stands in the window, once it is drawn. */
    get tag() {
      return marked?.box ?? null;
    },
    /** The place a bottle is shown at. */
    placeOf(id, ms = Date.now()) {
      const b = byId.get(id);
      return b ? shown(b, ms) : null;
    },
    /** Where each bottle is in the window now, in every copy of the world that shows it. */
    layout(chart, ms = Date.now()) {
      const { width: w, height: h, view } = chart;
      const size = sizeAt(view.zoom);
      items = [];
      if (hidden) return items;
      for (const b of byId.values()) {
        const [lat, lon] = shown(b, ms);
        const y = h / 2 + (worldY(lat) - view.cy) * size;
        if (y < -40 || y > h + 40) continue;
        const wx = worldX(lon);
        for (const k of copiesFor(view, w, wx, wx, 30)) {
          items.push({ bottle: b, x: w / 2 + (wx + k - view.cx) * size, y, lat, lon });
        }
      }
      return items;
    },
    pickAt(x, y, radius = PICK_RADIUS) {
      const hits = pickAt(items, x, y, radius);
      const b = marked?.box;
      if (!b || x < b.x0 || x > b.x1 || y < b.y0 || y > b.y1) return hits;
      return [...items.filter((i) => i.bottle.id === marked.id).map((i) => ({ ...i, dist: 0, tag: true })), ...hits.filter((h) => h.bottle.id !== marked.id)];
    },
    crowdAt: (x, y, radius = PICK_RADIUS, gap = 16) => crowdAt(items, x, y, radius, gap),
    /** The tails of 30 days, all of them in one stroke. The bottle that is selected has its plot instead. */
    drawTails(ctx, chart) {
      if (hidden) return;
      const size = sizeAt(chart.view.zoom);
      const { width: w, height: h } = chart;
      ctx.beginPath();
      for (const { bottle: b, x, y } of items) {
        if (b.id === selected || b.tw.length < 4) continue;
        let [x0, x1, y0, y1] = [0, 0, 0, 0];
        for (let i = 0; i < b.tw.length; i += 2) {
          x0 = Math.min(x0, b.tw[i]);
          x1 = Math.max(x1, b.tw[i]);
          y0 = Math.min(y0, b.tw[i + 1]);
          y1 = Math.max(y1, b.tw[i + 1]);
        }
        if (x + x1 * size < -4 || x + x0 * size > w + 4 || y + y1 * size < -4 || y + y0 * size > h + 4) continue;
        let [lx, ly] = [NaN, NaN];
        for (let i = 0; i < b.tw.length; i += 2) {
          const px = x + b.tw[i] * size;
          const py = y + b.tw[i + 1] * size;
          if (i === 0) ctx.moveTo(px, py);
          else if (Math.abs(px - lx) + Math.abs(py - ly) > 0.6 || i === b.tw.length - 2) ctx.lineTo(px, py);
          else continue;
          [lx, ly] = [px, py];
        }
      }
      ctx.strokeStyle = TAIL_COLOR;
      ctx.lineWidth = 1;
      ctx.lineJoin = "round";
      ctx.globalAlpha = selected === null ? 1 : OTHERS;
      ctx.stroke();
      ctx.globalAlpha = 1;
    },
    /** The bottles themselves, the one that is selected or marked last. The others are faint while one is selected. */
    draw(ctx, chart, ms = Date.now(), dpr = chart.dpr) {
      if (hidden) return;
      const height = bottleHeight(chart.view.zoom);
      const s = height / 20;
      const t = ms / 1000;
      const main = selected ?? marked?.id ?? null;
      const order = items.filter((i) => i.bottle.id !== main);
      const others = order.length;
      for (const item of items) if (item.bottle.id === main) order.push(item);
      ctx.lineJoin = "round";
      for (const { bottle: b, x, y } of order) {
        const ashore = b.state !== "sea";
        const phase = unit(b.id, 1) * 6.28;
        let angle = (unit(b.id, 2) - 0.5) * 0.9;
        let bob = 0;
        if (ashore) {
          angle = (unit(b.id, 3) < 0.5 ? 1 : -1) * (Math.PI / 2 + (unit(b.id, 4) - 0.5) * 0.5);
          if (b.state === "stuck") angle = (unit(b.id, 3) - 0.5) * 2;
        } else if (!still) {
          angle += 0.07 * Math.sin(t * 1.3 + phase);
          bob = 0.6 * Math.sin(t * 0.9 + phase * 1.7);
        }
        const scale = (b.id === selected ? 1.25 : 1) * s;
        const [c, sn] = [Math.cos(angle), Math.sin(angle)];
        if (b.id === main) {
          ctx.setTransform(dpr, 0, 0, dpr, x * dpr, (y + bob) * dpr);
          strokeRing(ctx, height * RING);
        }
        // sprites come in steps of a quarter pixel a unit, and are scaled the little that is left
        const step = Math.max(Math.round(scale * dpr * 4) / 4, 0.25);
        const picture = spriteFor(b.glass, ashore, step);
        const r = (scale * dpr) / step;
        ctx.setTransform(c * r, sn * r, -sn * r, c * r, x * dpr, (y + bob) * dpr);
        ctx.globalAlpha = (ashore && b.id !== main ? 0.5 : 1) * (selected !== null && b.id !== selected ? OTHERS : 1);
        ctx.drawImage(picture, -picture.width / 2, -picture.height / 2);
        ctx.globalAlpha = 1;
      }
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      if (marked) drawTag(ctx, chart, order.slice(others), order.slice(0, others), height * RING + 5);
    },
    /** The places [lat, lon] of some bottles, for fitting the chart to them. */
    placesOf(ids, ms = Date.now()) {
      return ids.map((id) => bottles.placeOf(id, ms)).filter(Boolean);
    },
  };
  return bottles;
}
