// The plot of one bottle: its track as a magenta line that draws itself and is stronger toward today,
// a tick and a date at each first of the month, a small circle where it was dropped, and the week
// ahead as a dotted line.

import { clamp, copiesFor, sizeAt, worldX, worldY, wrapLon } from "./projection.js";

export const MAGENTA = "#B01F6E";
/** The line goes from a pale magenta, where it is oldest, to the full one in this many steps. */
const SHADES = 8;
const [PALE, FULL] = [[222, 154, 190], [176, 31, 110]];
const INK = "#23303B";
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
/** How long the line takes to draw itself, in ms. */
export const DRAW_MS = 1500;
const TICK_LENGTH = 9;
/** A month whose first is not written has a short tick, if the one before it is this far along the line, in pixels. */
const SHORT_TICK = 6;
const SHORT_GAP = 14;
/** Half the width of the ring around the bottle at the end of the line, with a little room. */
const END_REACH = 24;
/** How far a date stays from the edge of the window, where the scale of degrees is. */
const EDGE = 26;
const LABEL_SIZE = 13;
const LABEL_FONT = `500 ${LABEL_SIZE}px "Alegreya Sans", sans-serif`;

/** The track [[hour, lat, lon], ...] as world coordinates, the longitudes not wrapped at 180. */
export function trackWorld(track) {
  const n = track.length;
  const [hours, wx, wy] = [new Float64Array(n), new Float64Array(n), new Float64Array(n)];
  let lon = 0;
  for (let i = 0; i < n; i++) {
    const [hour, lat, l] = track[i];
    lon = i === 0 ? l : lon + wrapLon(l - lon);
    [hours[i], wx[i], wy[i]] = [hour, worldX(lon), worldY(lat)];
  }
  return { hours, wx, wy };
}

/** The forecast's places [[lat, lon], ...] continuing from a world x, in world coordinates. */
export function forecastWorld(points, fromX) {
  const n = points.length;
  const [wx, wy] = [new Float64Array(n), new Float64Array(n)];
  let lon = fromX * 360 - 180;
  for (let i = 0; i < n; i++) {
    lon += wrapLon(points[i][1] - lon);
    [wx[i], wy[i]] = [worldX(lon), worldY(points[i][0])];
  }
  return { wx, wy };
}

/** The length of the line up to each point, in world units. */
export function lengths(wx, wy) {
  const out = new Float64Array(wx.length);
  for (let i = 1; i < wx.length; i++) out[i] = out[i - 1] + Math.hypot(wx[i] - wx[i - 1], wy[i] - wy[i - 1]);
  return out;
}

/**
 * The first of each month (UTC) that the track passes: where, which way the line goes there, how
 * far along it is, and how important the tick is (a January first, a quarter, any other).
 */
export function monthTicks({ hours, wx, wy }, cum) {
  const ticks = [];
  const n = hours.length;
  if (n < 2) return ticks;
  const first = new Date(hours[0] * 3_600_000);
  let [year, month] = [first.getUTCFullYear(), first.getUTCMonth() + 1];
  let i = 0;
  for (;;) {
    if (month > 11) [year, month] = [year + 1, 0];
    const hour = Date.UTC(year, month, 1) / 3_600_000;
    if (hour > hours[n - 1]) break;
    while (i < n - 2 && hours[i + 1] < hour) i++;
    const span = hours[i + 1] - hours[i];
    const f = span > 0 ? clamp((hour - hours[i]) / span, 0, 1) : 0;
    const [dx, dy] = [wx[i + 1] - wx[i], wy[i + 1] - wy[i]];
    const length = Math.hypot(dx, dy) || 1;
    ticks.push({
      hour,
      wx: wx[i] + dx * f,
      wy: wy[i] + dy * f,
      dx: dx / length,
      dy: dy / length,
      s: cum[i] + (cum[i + 1] - cum[i]) * f,
      label: `${MONTHS[month]} ${year}`,
      rank: month === 0 ? 0 : month % 3 === 0 ? 1 : 2,
    });
    month++;
  }
  return ticks;
}

/**
 * Where the label of a tick lies in pixels relative to the tick: { x0, y0, x1, y1, left, ax, ay, ty }.
 * It is on the side of the line that is up, or on the other one with `side` -1.
 */
export function labelBox(tick, textWidth, side = 1, size = LABEL_SIZE) {
  let [nx, ny] = [-tick.dy, tick.dx];
  if (ny > 0 || (ny === 0 && nx < 0)) [nx, ny] = [-nx, -ny];
  [nx, ny] = [nx * side, ny * side];
  const reach = TICK_LENGTH / 2 + 3;
  const [ax, ay] = [nx * reach, ny * reach];
  const left = nx >= 0;
  const x0 = left ? ax : ax - textWidth;
  const y0 = ay - size / 2 + ny * (size / 2);
  return { x0, y0, x1: x0 + textWidth, y1: y0 + size, left, ax, ay, ty: y0 + size / 2 };
}

/** The color of a step of the line, from 0 (the oldest) to SHADES - 1. */
export function shade(step) {
  const f = clamp(step / (SHADES - 1), 0, 1) ** 0.8;
  return `rgb(${PALE.map((p, i) => Math.round(p + (FULL[i] - p) * f)).join(", ")})`;
}

/**
 * The control points of a smooth line through points: for the piece from i to i + 1 of `xs` and `ys`
 * (of which there are n), [x1, y1, x2, y2] for `bezierCurveTo`. It leaves each point in the direction
 * between the ones beside it and does not go past a corner by more than a third of a piece.
 */
export function controls(xs, ys, n, i) {
  const toward = (j) => {
    const [a, b] = [Math.max(j - 1, 0), Math.min(j + 1, n - 1)];
    const length = Math.hypot(xs[j] - xs[a], ys[j] - ys[a]) + Math.hypot(xs[b] - xs[j], ys[b] - ys[j]) || 1;
    return [(xs[b] - xs[a]) / length, (ys[b] - ys[a]) / length];
  };
  const reach = Math.hypot(xs[i + 1] - xs[i], ys[i + 1] - ys[i]) / 3;
  const [[ax, ay], [bx, by]] = [toward(i), toward(i + 1)];
  return [xs[i] + ax * reach, ys[i] + ay * reach, xs[i + 1] - bx * reach, ys[i + 1] - by * reach];
}

/** Whether the line from (xa, ya) to (xb, yb) goes through a box. */
export function crosses(box, xa, ya, xb, yb) {
  if (Math.max(xa, xb) < box.x0 || Math.min(xa, xb) > box.x1 || Math.max(ya, yb) < box.y0 || Math.min(ya, yb) > box.y1) return false;
  let [t0, t1] = [0, 1];
  for (const [from, by, lo, hi] of [[xa, xb - xa, box.x0, box.x1], [ya, yb - ya, box.y0, box.y1]]) {
    if (by === 0) continue;
    const [a, b] = [(lo - from) / by, (hi - from) / by];
    t0 = Math.max(t0, Math.min(a, b));
    t1 = Math.min(t1, Math.max(a, b));
  }
  return t0 <= t1;
}

/**
 * The ticks that have their date written at a zoom, without any touching another or its label, and
 * without `line` ({ wx, wy }) going through the date: the January ones first, then the quarters,
 * then the rest. Dates also stay off both ends of the line, where the circle and the bottle are.
 * Returns [{ i, side }] in time order, `i` the index into `ticks`. Positions are relative to the
 * world's size in pixels, so panning does not change them.
 */
export function thinTicks(ticks, size, textWidth, line = null, gap = 10) {
  const order = ticks.map((t, i) => i).sort((a, b) => ticks[a].rank - ticks[b].rank || a - b);
  const kept = [];
  const boxes = [];
  if (line?.wx.length) {
    const last = line.wx.length - 1;
    for (const [i, reach] of [[0, 8], [last, END_REACH]]) {
      const [x, y] = [line.wx[i] * size, line.wy[i] * size];
      boxes.push({ x0: x - reach, x1: x + reach, y0: y - reach, y1: y + reach });
    }
  }
  const free = (t, side) => {
    if (!line) return true;
    const box = labelBox(t, textWidth, side);
    const [x, y] = [t.wx * size, t.wy * size];
    const at = { x0: x + box.x0 - 1, x1: x + box.x1 + 1, y0: y + box.y0, y1: y + box.y1 };
    for (let i = 1; i < line.wx.length; i++) {
      if (crosses(at, line.wx[i - 1] * size, line.wy[i - 1] * size, line.wx[i] * size, line.wy[i] * size)) return false;
    }
    return true;
  };
  const rectOf = (t, side) => {
    const box = labelBox(t, textWidth, side);
    const [x, y] = [t.wx * size, t.wy * size];
    const half = TICK_LENGTH / 2;
    return {
      x0: x + Math.min(box.x0, -half) - gap / 2,
      x1: x + Math.max(box.x1, half) + gap / 2,
      y0: y + Math.min(box.y0, -half) - gap / 2,
      y1: y + Math.max(box.y1, half) + gap / 2,
    };
  };
  for (const i of order) {
    for (const side of [1, -1]) {
      const r = rectOf(ticks[i], side);
      if (boxes.some((b) => r.x0 < b.x1 && r.x1 > b.x0 && r.y0 < b.y1 && r.y1 > b.y0) || !free(ticks[i], side)) continue;
      boxes.push(r);
      kept.push({ i, side });
      break;
    }
  }
  return kept.sort((a, b) => a.i - b.i);
}

const ease = (t) => 1 - (1 - t) ** 3;

/** The length of the line up to an hour: `cum` is the length up to each point, at `hours`. */
export function lengthAt(hours, cum, hour) {
  const n = hours.length;
  if (n === 0 || hour <= hours[0]) return 0;
  if (hour >= hours[n - 1]) return cum[n - 1];
  let [lo, hi] = [0, n - 1];
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (hours[mid] <= hour) lo = mid;
    else hi = mid;
  }
  const span = hours[hi] - hours[lo];
  return cum[lo] + (cum[hi] - cum[lo]) * (span > 0 ? (hour - hours[lo]) / span : 0);
}

export function createPlot({ reduced = false } = {}) {
  let data = null;
  let started = 0;
  let thin = false;
  /** The hour that the line is drawn up to, or null for the whole of it, drawn as it was begun. */
  let until = null;
  let measure = null;
  /** The ticks that have their date, with the side of the line it is on, for a size of the world. */
  const cache = { size: 0, kept: new Map() };

  const widthOf = (ctx, text) => {
    ctx.font = LABEL_FONT;
    return ctx.measureText(text).width;
  };

  const plot = {
    get active() {
      return data !== null;
    },
    get ticks() {
      return data?.ticks ?? [];
    },
    /**
     * Sets the plot of a bottle from the answer of /api/bottles/ID (`track`, `forecast`, `from`).
     * Call `start` to draw it.
     */
    set(bottle) {
      const track = bottle.track ?? [];
      const world = trackWorld(track);
      const cum = lengths(world.wx, world.wy);
      const last = track.length ? world.wx[track.length - 1] : 0;
      const forecast = bottle.forecast?.points?.length ? forecastWorld(bottle.forecast.points, last) : null;
      let [x0, x1] = [Infinity, -Infinity];
      for (const part of [world, forecast]) {
        for (const x of part?.wx ?? []) [x0, x1] = [Math.min(x0, x), Math.max(x1, x)];
      }
      const n = track.length;
      const screen = { px: new Float32Array(n + 1), py: new Float32Array(n + 1), step: new Uint8Array(n + 1) };
      data = { ...world, ...screen, cum, ticks: monthTicks(world, cum), forecast, xr: [x0, x1], ashore: Boolean(bottle.forecast?.ashore), id: bottle.id };
      cache.size = 0;
      started = Date.now();
      return plot;
    },
    clear() {
      data = null;
      until = null;
    },
    /** Draws the line only up to an hour (null for the whole line, as `start` draws it). The week ahead comes with the last hour. */
    setUntil(hour) {
      until = hour === null ? null : Number(hour);
    },
    get until() {
      return until;
    },
    /** Draws the line again from its start at the time. With reduced motion it is there at once. */
    start(ms = Date.now()) {
      started = reduced ? ms - DRAW_MS : ms;
    },
    /** The share of the line that is drawn at a time, from 0 to 1. */
    progress(ms = Date.now()) {
      return reduced ? 1 : ease(clamp((ms - started) / DRAW_MS, 0, 1));
    },
    isDrawing(ms = Date.now()) {
      return data !== null && until === null && !reduced && ms - started < DRAW_MS;
    },
    /** A thin line without ticks (the plot of the first visit), or the bold one with ticks. */
    setThin(on) {
      thin = Boolean(on);
    },
    /** The box { south, west, north, east } that holds the track and the forecast, west and east not wrapped. */
    box() {
      if (!data || !data.wx.length) return null;
      let [x0, x1, y0, y1] = [Infinity, -Infinity, Infinity, -Infinity];
      for (const part of [data, data.forecast]) {
        if (!part) continue;
        for (let i = 0; i < part.wx.length; i++) {
          x0 = Math.min(x0, part.wx[i]);
          x1 = Math.max(x1, part.wx[i]);
          y0 = Math.min(y0, part.wy[i]);
          y1 = Math.max(y1, part.wy[i]);
        }
      }
      const lat = (y) => (Math.atan(Math.sinh(Math.PI * (1 - 2 * y))) * 180) / Math.PI;
      return { south: lat(y1), north: lat(y0), west: x0 * 360 - 180, east: x1 * 360 - 180 };
    },
    /** Draws the plot. Answers true while the line is still drawing itself, so that the next frame draws it again. */
    draw(ctx, chart, ms = Date.now()) {
      if (!data || !data.wx.length) return false;
      const { width: w, height: h, view } = chart;
      const size = sizeAt(view.zoom);
      const n = data.wx.length;
      const total = data.cum[n - 1];
      const timed = until !== null;
      const p = timed ? (until >= data.hours[n - 1] ? 1 : 0) : plot.progress(ms);
      const target = timed ? lengthAt(data.hours, data.cum, until) : total * p;
      const copies = copiesFor(view, w, data.xr[0], data.xr[1], 40);
      const bold = !thin;
      // the dates are placed again once the zoom has settled
      if (bold && cache.size !== size && (!chart.moving || !cache.size)) {
        cache.size = size;
        measure ??= (text) => widthOf(ctx, text);
        const textWidth = Math.max(...data.ticks.map((t) => measure(t.label)), 0);
        cache.kept = new Map(thinTicks(data.ticks, size, textWidth, data).map((k) => [k.i, k.side]));
      }
      ctx.lineJoin = "round";
      ctx.lineCap = "round";
      for (const k of copies) {
        const sx = (x) => w / 2 + (x + k - view.cx) * size;
        const sy = (y) => h / 2 + (y - view.cy) * size;
        // the points of the line that are apart on the screen, up to the one that the pen has reached
        const { px, py, step } = data;
        let m = 0;
        const add = (x, y, i) => {
          const age = (data.hours[i] - data.hours[0]) / (data.hours[n - 1] - data.hours[0] || 1);
          [px[m], py[m], step[m]] = [x, y, Math.min(Math.floor(age * SHADES), SHADES - 1)];
          m++;
        };
        add(sx(data.wx[0]), sy(data.wy[0]), 0);
        for (let i = 1; i < n; i++) {
          if (data.cum[i] > target) {
            const f = (target - data.cum[i - 1]) / (data.cum[i] - data.cum[i - 1] || 1);
            add(sx(data.wx[i - 1] + (data.wx[i] - data.wx[i - 1]) * f), sy(data.wy[i - 1] + (data.wy[i] - data.wy[i - 1]) * f), i);
            break;
          }
          const [x, y] = [sx(data.wx[i]), sy(data.wy[i])];
          if (Math.abs(x - px[m - 1]) + Math.abs(y - py[m - 1]) >= 1.5 || i === n - 1) add(x, y, i);
        }
        const trace = (from, to) => {
          ctx.moveTo(px[from], py[from]);
          for (let i = from; i < to; i++) ctx.bezierCurveTo(...controls(px, py, m, i), px[i + 1], py[i + 1]);
        };
        ctx.beginPath();
        trace(0, m - 1);
        ctx.strokeStyle = "rgba(255, 255, 255, 0.55)";
        ctx.lineWidth = bold ? 5.5 : 3.5;
        ctx.stroke();
        ctx.lineWidth = bold ? 2.5 : 1.5;
        for (let from = 0; from < m - 1; ) {
          let to = from + 1;
          while (to < m - 1 && step[to] === step[from]) to++;
          ctx.beginPath();
          trace(from, to);
          ctx.strokeStyle = shade(step[from]);
          ctx.stroke();
          from = to;
        }

        if (bold) {
          ctx.lineWidth = 1.5;
          ctx.fillStyle = INK;
          ctx.textBaseline = "middle";
          ctx.font = LABEL_FONT;
          let before = -Infinity;
          for (const [i, t] of data.ticks.entries()) {
            if (t.s > target) break;
            const side = cache.kept.get(i);
            if (side === undefined && (t.s - before) * size < SHORT_GAP) continue;
            before = t.s;
            const [x, y] = [sx(t.wx), sy(t.wy)];
            if (x < -80 || x > w + 80 || y < -30 || y > h + 30) continue;
            const half = (side === undefined ? SHORT_TICK : TICK_LENGTH) / 2;
            ctx.beginPath();
            ctx.moveTo(x + t.dy * half, y - t.dx * half);
            ctx.lineTo(x - t.dy * half, y + t.dx * half);
            ctx.strokeStyle = shade(Math.floor(((t.hour - data.hours[0]) / (data.hours[n - 1] - data.hours[0])) * SHADES));
            ctx.stroke();
            if (side === undefined) continue;
            const box = labelBox(t, measure(t.label), side);
            const [bx0, bx1, by0, by1] = [x + box.x0, x + box.x1, y + box.y0, y + box.y1];
            if (bx0 < EDGE || bx1 > w - EDGE || by0 < EDGE || by1 > h - EDGE) continue;
            if (chart.covered.some((c) => bx0 < c.x1 && bx1 > c.x0 && by0 < c.y1 && by1 > c.y0)) continue;
            ctx.textAlign = box.left ? "left" : "right";
            ctx.lineWidth = 3.5;
            ctx.strokeStyle = "rgba(255, 255, 255, 0.85)";
            ctx.strokeText(t.label, x + box.ax, y + box.ty);
            ctx.fillText(t.label, x + box.ax, y + box.ty);
            ctx.lineWidth = 1.5;
          }
        }

        // the forecast, once the line has reached today
        if (data.forecast && p >= 1) {
          const f = data.forecast;
          ctx.beginPath();
          ctx.moveTo(sx(data.wx[n - 1]), sy(data.wy[n - 1]));
          for (let i = 0; i < f.wx.length; i++) ctx.lineTo(sx(f.wx[i]), sy(f.wy[i]));
          ctx.setLineDash([0.1, 6]);
          ctx.lineWidth = bold ? 3 : 2;
          ctx.strokeStyle = MAGENTA;
          ctx.stroke();
          ctx.setLineDash([]);
        }

        // the start
        const [x0, y0] = [sx(data.wx[0]), sy(data.wy[0])];
        ctx.beginPath();
        ctx.arc(x0, y0, 4.5, 0, 6.2832);
        ctx.fillStyle = "#fff";
        ctx.fill();
        ctx.lineWidth = 2;
        ctx.strokeStyle = MAGENTA;
        ctx.stroke();
      }
      return !timed && p < 1;
    },
  };
  return plot;
}
