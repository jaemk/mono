// The streaks of the water: a fixed number of short lines for the area of the window, carried by
// the daily surface currents of /api/flow. They are drawn on the canvas under the land, so they
// are never seen on land.

import { clamp, latOfY, lonOfX, sizeAt, worldX, worldY } from "./projection.js";

export const ROWS = 180;
export const COLUMNS = 360;
/** Meters a second for each step of a byte of the flow file. */
export const STEP = 0.02;
const COLOR = [127, 169, 188];
/** The strongest line, as a share of opaque. */
const MAX_ALPHA = 0.5;
/** Pixels a second for a current of 1 m/s. */
const PIXELS_PER_MS = 55;
const BUCKETS = 4;

/** The grid of the file: { day, rows, cols, data } with a byte each for u and v, row 0 at 90 S. */
export function parseFlow(buffer) {
  const bytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const magic = String.fromCharCode(...bytes.subarray(0, 4));
  if (magic !== "DFLW") throw new Error("not a flow file");
  if (view.getUint32(4, true) !== 1) throw new Error("unknown version of the flow file");
  const [day, rows, cols] = [view.getUint32(8, true), view.getUint32(12, true), view.getUint32(16, true)];
  if (bytes.length < 20 + rows * cols * 2) throw new Error("the flow file ends too soon");
  return { day, rows, cols, data: new Int8Array(bytes.buffer, bytes.byteOffset + 20, rows * cols * 2) };
}

const has = (flow, row, col) => flow.data[(row * flow.cols + col) * 2] !== -128;

/**
 * The current at a place in m/s, [east, north], from the four cells around it (those that have a
 * current), or null where the cell that holds the place has none.
 */
export function flowAt(flow, lat, lon) {
  const { rows, cols, data } = flow;
  const fy = clamp(lat + 90, 0, rows - 1e-6);
  const fx = (((lon + 180) % 360) + 360) % 360;
  const [row, col] = [Math.floor(fy), Math.floor(fx) % cols];
  if (!has(flow, row, col)) return null;
  const [gy, gx] = [fy - 0.5, fx - 0.5];
  const [y0, x0] = [Math.floor(gy), Math.floor(gx)];
  const [ty, tx] = [gy - y0, gx - x0];
  let [u, v, total] = [0, 0, 0];
  for (const [dy, dx, weight] of [
    [0, 0, (1 - ty) * (1 - tx)],
    [0, 1, (1 - ty) * tx],
    [1, 0, ty * (1 - tx)],
    [1, 1, ty * tx],
  ]) {
    const r = clamp(y0 + dy, 0, rows - 1);
    const c = (((x0 + dx) % cols) + cols) % cols;
    if (weight <= 0 || !has(flow, r, c)) continue;
    u += data[(r * cols + c) * 2] * weight;
    v += data[(r * cols + c) * 2 + 1] * weight;
    total += weight;
  }
  return total > 0 ? [(u / total) * STEP, (v / total) * STEP] : null;
}

/** How many lines there are for a window: the same for every view of it. */
export const particleCount = (w, h) => clamp(Math.round((w * h) / 2400), 90, 700);

/** A generator of numbers in [0, 1) that gives the same ones for the same seed. */
export function random(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** The share of full strength of a line of a given age: it fades in and out. */
export const fade = (age, life) => Math.sin(Math.PI * clamp(age / life, 0, 1)) ** 0.6;

/** { alpha, length } of a line for a speed in m/s. */
export function lookOf(speed) {
  return { alpha: MAX_ALPHA * (0.3 + 0.7 * clamp(speed / 0.7, 0, 1)), length: clamp(5 + speed * 28, 5, 26) };
}

export function createWater({ reduced = false, seed = 7 } = {}) {
  const rng = random(seed);
  let flow = null;
  let enabled = true;
  let count = 0;
  let [wx, wy, age, life, spd, ux, uy] = [];
  let buckets = [];
  let last = 0;
  /** Whether the lines that are put down next get any age, so that they do not all start and end together. */
  let spread = true;

  const allocate = (n) => {
    count = n;
    [wx, wy] = [new Float64Array(n), new Float64Array(n)];
    [age, life, spd, ux, uy] = [new Float32Array(n), new Float32Array(n), new Float32Array(n), new Float32Array(n), new Float32Array(n)];
    buckets = Array.from({ length: BUCKETS }, () => new Float32Array(n * 8));
    life.fill(0);
    spread = true;
  };

  /** Puts line i at a random place of the window where there is water. Returns whether it found one. */
  const place = (i, chart, spread) => {
    const { width: w, height: h } = chart;
    for (let t = 0; t < 6; t++) {
      const { lat, lon } = chart.fromScreen(rng() * w, rng() * h);
      const c = flowAt(flow, lat, lon);
      if (!c) continue;
      [wx[i], wy[i]] = [worldX(lon), worldY(lat)];
      life[i] = 2.5 + rng() * 3.5;
      age[i] = spread ? rng() * life[i] : 0;
      return true;
    }
    life[i] = 0;
    return false;
  };

  const water = {
    get enabled() {
      return enabled;
    },
    get count() {
      return count;
    },
    get ready() {
      return flow !== null;
    },
    /** Turns the lines on or off. */
    setEnabled(on) {
      enabled = Boolean(on);
      last = 0;
    },
    setFlow(next) {
      flow = next;
      this.reseed();
    },
    /** Puts every line at a new place, for a still picture after the view has changed. */
    reseed() {
      life?.fill(0);
      spread = true;
      last = 0;
    },
    /**
     * Draws a frame on the context of the canvas under the land. A line is seeded over the window
     * when it is needed, moves with the current of its place, and is put somewhere else when it
     * leaves the window, comes to land, or gets old.
     */
    draw(ctx, chart, now) {
      if (!enabled || !flow) return;
      const { width: w, height: h, view } = chart;
      const wanted = particleCount(w, h);
      if (wanted !== count) allocate(wanted);
      const dt = last ? Math.min((now - last) / 1000, 0.05) : 0;
      last = now;
      const size = sizeAt(view.zoom);
      const fill = new Int32Array(BUCKETS);
      for (let i = 0; i < count; i++) {
        if (reduced) {
          if (life[i] === 0 && !place(i, chart, false)) continue;
          age[i] = life[i] / 2;
        } else if (age[i] >= life[i] || life[i] === 0) {
          if (!place(i, chart, spread)) continue;
        }
        const c = flowAt(flow, latOfY(wy[i]), lonOfX(wx[i]));
        if (!c) {
          life[i] = 0;
          continue;
        }
        const speed = Math.hypot(c[0], c[1]);
        if (speed < 1e-3) {
          life[i] = 0;
          continue;
        }
        [ux[i], uy[i], spd[i]] = [c[0] / speed, -c[1] / speed, speed];
        if (!reduced) {
          const move = (Math.min(speed, 1.6) * PIXELS_PER_MS * dt) / size;
          wx[i] += ux[i] * move;
          wy[i] += uy[i] * move;
          age[i] += dt;
        }
        let dx = wx[i] - view.cx;
        dx -= Math.round(dx);
        const [x, y] = [w / 2 + dx * size, h / 2 + (wy[i] - view.cy) * size];
        if (x < -30 || x > w + 30 || y < -30 || y > h + 30) {
          if (!reduced) life[i] = 0;
          continue;
        }
        const look = lookOf(speed);
        const a = look.alpha * (reduced ? 1 : fade(age[i], life[i]));
        const b = Math.min(BUCKETS - 1, Math.floor((a / MAX_ALPHA) * BUCKETS));
        if (a < 0.03) continue;
        // the head half is drawn in its own strength, the tail half in the one below
        const [tx, ty] = [x - ux[i] * look.length, y - uy[i] * look.length];
        const [mx, my] = [x - (ux[i] * look.length) / 2, y - (uy[i] * look.length) / 2];
        const tb = Math.max(b - 1, 0);
        let o = fill[b]++ * 4;
        buckets[b][o] = mx;
        buckets[b][o + 1] = my;
        buckets[b][o + 2] = x;
        buckets[b][o + 3] = y;
        o = fill[tb]++ * 4;
        buckets[tb][o] = tx;
        buckets[tb][o + 1] = ty;
        buckets[tb][o + 2] = mx;
        buckets[tb][o + 3] = my;
      }
      spread = false;
      ctx.lineCap = "round";
      ctx.lineWidth = 1.3;
      for (let b = 0; b < BUCKETS; b++) {
        if (!fill[b]) continue;
        ctx.strokeStyle = `rgba(${COLOR[0]}, ${COLOR[1]}, ${COLOR[2]}, ${(((b + 1) / BUCKETS) * MAX_ALPHA).toFixed(3)})`;
        ctx.beginPath();
        const data = buckets[b];
        for (let k = 0; k < fill[b] * 4; k += 4) {
          ctx.moveTo(data[k], data[k + 1]);
          ctx.lineTo(data[k + 2], data[k + 3]);
        }
        ctx.stroke();
      }
    },
  };
  return water;
}
