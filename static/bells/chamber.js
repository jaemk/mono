// The tower cut open: the bells in the belfry, and under it the ringing chamber with a rope for
// each (BELLS-14).

import { bellAt } from "./rope.js";

const LIMEWASH = "#dde4e2";
const RED = "#b3262e";
const BLUE = "#24478f";
const GILT = "#d9b25f";
const HEMP = "#b8a47e";
const WOOL = ["#b3262e", "#f4f1ea", "#24478f"];
const TURN = Math.PI * 2;

/** How long a bell and its plate stay lit after a blow, in seconds. */
const LIT = 0.3;

/** The last of `blows` (in order of time) that is at or before `t`, or null. */
export function lastBefore(blows, t) {
  let lo = 0;
  let hi = blows.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (blows[mid].t <= t) lo = mid + 1;
    else hi = mid;
  }
  return lo ? blows[lo - 1] : null;
}

/** The sky for an hour of the day (0 to 24): day, dusk, or night. */
export function skyAt(hour) {
  if (hour >= 8 && hour < 16) return "day";
  if ((hour >= 16 && hour < 18) || (hour >= 6 && hour < 8)) return "dusk";
  return "night";
}

const SKIES = {
  day: { sky: ["#8fb9d6", "#e6f1f5"], belfry: ["#5f6a67", "#7d8985"], oak: "#6d5238", dark: 0, lamp: 0 },
  dusk: { sky: ["#3d4f7c", "#e6a27c"], belfry: ["#393b49", "#5d5257"], oak: "#543e2b", dark: 0.5, lamp: 0.7 },
  night: { sky: ["#0d1830", "#34507f"], belfry: ["#10182a", "#1d2941"], oak: "#3f3022", dark: 1, lamp: 1 },
};

/** The board hangs on the wall at the left, unless it is stacked above the picture. */
const boardEnd = (width) => 0.04 * width + Math.min(360, 0.38 * width) + 40;

/** Where the ropes are: `{ x, depth }` for each of `n`, with `depth` from -1 (far) to 1 (near). */
export function slots(n, width, stacked) {
  const left = stacked ? 12 : boardEnd(width);
  const step = (width - (stacked ? 12 : 26) - left) / n;
  const centre = left + (step * n) / 2;
  const radius = (step * (n - 1)) / 2;
  // the ringers stand in a circle that is open toward the viewer: the ends in front, the middle at
  // the back, the bells above them side by side
  return Array.from({ length: n }, (_, i) => {
    const x = left + step * (i + 0.5);
    const across = radius ? (x - centre) / radius : 0;
    return { x, depth: stacked ? 0.3 : 0.5 - 1.5 * Math.sqrt(Math.max(0, 1 - across * across)) };
  });
}

/** The parts of the picture for a size, in pixels. */
export function plan(n, width, height, stacked) {
  const ropes = slots(n, width, stacked);
  const step = ropes[1].x - ropes[0].x;
  // how far the tenor reaches from its pivot
  const sweep = Math.min(step * 0.49, height * 0.135);
  const belfry = Math.round(2 * sweep + (stacked ? 14 : 36));
  const beam = stacked ? 22 : 30;
  const floor = Math.round(height * (stacked ? 0.9 : 0.87));
  return {
    n, width, height, stacked, ropes, step, sweep, belfry, beam, floor,
    pivot: belfry / 2 + (stacked ? 0 : 3),
    ceiling: belfry + beam,
    unit: (floor - belfry - beam) / 4.1,
    lamp: ropes[0].x - step / 2 + step * Math.floor(n / 2),
  };
}

/** How large bell `i` of `n` is against the tenor. */
const sizeOf = (i, n) => 1 - (0.3 * (n - i)) / 7;

export class Chamber {
  constructor(canvas) {
    this.canvas = canvas;
    this.ctx = canvas.getContext("2d");
    this.width = 0;
    this.height = 0;
    this.back = null;
    this.backKey = "";
    this.stackedQuery = window.matchMedia("(max-width: 999px)");
    /** The x of each rope on the last draw, for pressing it, and where each bell was. */
    this.ropes = [];
    this.swings = [];
  }

  resize() {
    const ratio = window.devicePixelRatio || 1;
    const width = this.canvas.clientWidth;
    const height = this.canvas.clientHeight;
    if (!width || !height) return false;
    if (width === this.width && height === this.height && this.ratio === ratio) return true;
    this.width = width;
    this.height = height;
    this.ratio = ratio;
    this.canvas.width = Math.round(width * ratio);
    this.canvas.height = Math.round(height * ratio);
    this.backKey = "";
    return true;
  }

  /** The tower without the bells and the ropes, drawn once for a size, a sky, and a number of bells. */
  room(p, sky) {
    const key = `${p.width}x${p.height}:${sky}:${p.stacked}:${p.n}:${this.ratio}`;
    if (this.backKey === key) return this.back;
    const back = document.createElement("canvas");
    back.width = this.canvas.width;
    back.height = this.canvas.height;
    const g = back.getContext("2d");
    g.scale(this.ratio, this.ratio);
    paintBelfry(g, p, sky);
    paintRoom(g, p, sky);
    paintBeam(g, p, sky);
    this.back = back;
    this.backKey = key;
    // the board hangs under the beam
    this.canvas.parentElement.style.setProperty("--ceiling", `${p.ceiling}px`);
    return back;
  }

  /**
   * Draws the tower. `state`: `n`, `follow` (the bell followed), `byBell` (the blows of each
   * bell), `t` (the time that can be heard), `reduced`, `hour`, and for a bell that the visitor
   * rings `hand`: `bell`, its `strokes`, whether the rope is `held`, and `say` and `fill` as
   * `Ringer.cue` gives them.
   */
  draw(state) {
    if (!this.resize()) return;
    const { ctx, width, height } = this;
    const sky = skyAt(state.hour);
    const p = plan(state.n, width, height, this.stackedQuery.matches);
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.drawImage(this.room(p, sky), 0, 0);
    ctx.setTransform(this.ratio, 0, 0, this.ratio, 0, 0);
    this.ropes = p.ropes.map((slot) => slot.x);
    const bells = p.ropes.map((slot, i) => {
      const bell = i + 1;
      const blows = (state.hand?.bell === bell ? state.hand.strokes : state.byBell.get(bell)) ?? [];
      const struck = lastBefore(blows, state.t);
      return {
        slot,
        bell,
        swing: state.reduced ? { y: 0, a: 0, angle: 0, hand: true } : bellAt(blows, state.t),
        lit: struck && state.t - struck.t < LIT ? 1 - (state.t - struck.t) / LIT : 0,
        mark: bell === 1 ? RED : bell === state.follow ? BLUE : null,
      };
    });
    this.swings = bells.map((b) => b.swing);
    for (const b of bells) if (b.lit) glow(ctx, b, p);
    for (const b of bells) bellOnWheel(ctx, b, p, sky);
    for (const b of [...bells].sort((a, c) => a.slot.depth - c.slot.depth)) rope(ctx, b, p);
    if (state.hand && !state.reduced) hold(ctx, bells[state.hand.bell - 1], p, state.hand);
    for (const b of bells) plate(ctx, b, p);
  }
}

/* what moves */

/** The light round a bell that has just struck. */
function glow(g, { slot, bell, lit }, p) {
  const r = p.sweep * sizeOf(bell, p.n) * 1.5;
  const light = g.createRadialGradient(slot.x, p.pivot, 0, slot.x, p.pivot, r);
  light.addColorStop(0, `rgba(255,222,150,${0.55 * lit})`);
  light.addColorStop(1, "rgba(255,222,150,0)");
  g.save();
  g.beginPath();
  g.rect(0, 0, p.width, p.belfry);
  g.clip();
  g.fillStyle = light;
  g.fillRect(slot.x - r, p.pivot - r, r * 2, r * 2);
  g.restore();
}

/** A bell on its headstock with its wheel, turned as far as it is, and the rope from the wheel. */
function bellOnWheel(g, { slot, bell, swing, lit }, p, sky) {
  const R = p.sweep * sizeOf(bell, p.n);
  const wheel = R * 0.8;
  // up at the handstroke balance, one whole turn on at the other
  const turned = Math.PI + (swing.hand ? swing.angle : TURN - swing.angle);
  g.save();
  g.translate(slot.x, p.pivot);

  g.strokeStyle = HEMP;
  g.lineWidth = p.stacked ? 1.6 : 2.2;
  g.beginPath();
  g.moveTo(0, wheel);
  g.lineTo(0, p.belfry - p.pivot);
  g.stroke();

  g.rotate(turned);
  g.strokeStyle = sky === "night" ? "#7d6242" : "#9a7b55";
  g.lineWidth = Math.max(1.6, R * 0.055);
  g.beginPath();
  g.arc(0, 0, wheel, 0, TURN);
  g.stroke();
  g.lineWidth = Math.max(1, R * 0.035);
  g.beginPath();
  for (let k = 0; k < 4; k++) {
    const angle = (k * Math.PI) / 4 + Math.PI / 8;
    g.moveTo(Math.cos(angle) * wheel, Math.sin(angle) * wheel);
    g.lineTo(-Math.cos(angle) * wheel, -Math.sin(angle) * wheel);
  }
  g.stroke();

  // the bell
  const bronze = g.createLinearGradient(-R * 0.5, 0, R * 0.5, 0);
  bronze.addColorStop(0, "#5a4220");
  bronze.addColorStop(0.3, "#b48a43");
  bronze.addColorStop(0.46, "#e8cb8a");
  bronze.addColorStop(0.7, "#a57b39");
  bronze.addColorStop(1, "#4c371a");
  const outline = () => {
    g.beginPath();
    g.moveTo(-R * 0.15, R * 0.12);
    g.bezierCurveTo(-R * 0.34, R * 0.13, -R * 0.31, R * 0.32, -R * 0.34, R * 0.5);
    g.bezierCurveTo(-R * 0.36, R * 0.68, -R * 0.45, R * 0.75, -R * 0.5, R * 0.9);
    g.quadraticCurveTo(0, R * 0.95, R * 0.5, R * 0.9);
    g.bezierCurveTo(R * 0.45, R * 0.75, R * 0.36, R * 0.68, R * 0.34, R * 0.5);
    g.bezierCurveTo(R * 0.31, R * 0.32, R * 0.34, R * 0.13, R * 0.15, R * 0.12);
    g.closePath();
  };
  outline();
  g.fillStyle = bronze;
  g.fill();
  if (lit > 0) {
    g.fillStyle = `rgba(255,240,200,${0.45 * lit})`;
    g.fill();
  }
  g.strokeStyle = "rgba(40,26,8,0.55)";
  g.lineWidth = 1;
  g.stroke();
  g.strokeStyle = "rgba(60,40,14,0.55)";
  for (const [y, half] of [[0.27, 0.3], [0.33, 0.315], [0.78, 0.44]]) {
    g.beginPath();
    g.moveTo(-R * half, R * y);
    g.quadraticCurveTo(0, R * (y + 0.035), R * half, R * y);
    g.stroke();
  }

  // the clapper crosses from one side to the other and meets the bell at the blow
  const over = Math.min(1, Math.max(0, (swing.a - 0.45) / 0.3));
  const side = (swing.hand ? 1 : -1) * (1 - 2 * over * over * (3 - 2 * over));
  g.fillStyle = "#2a2a2c";
  g.beginPath();
  g.arc(Math.sin(side * 0.42) * R * 0.94, Math.cos(side * 0.42) * R * 0.94, Math.max(1.6, R * 0.075), 0, TURN);
  g.fill();

  // the headstock
  g.fillStyle = "#4a3523";
  roundRect(g, -R * 0.22, -R * 0.1, R * 0.44, R * 0.24, R * 0.04);
  g.fill();
  g.fillStyle = "#8d8f8e";
  g.beginPath();
  g.arc(0, 0, Math.max(1.2, R * 0.045), 0, TURN);
  g.fill();
  g.restore();
}

/** Where a rope hangs: the top of its sally, the lengths of the sally and the tail, how thick they are. */
function hang({ slot, swing }, p) {
  const scale = 0.84 + 0.16 * slot.depth;
  const unit = p.unit * scale;
  const foot = p.floor + slot.depth * p.height * (p.stacked ? 0.02 : 0.035);
  return {
    scale,
    unit,
    top: foot - (1.75 + swing.y) * unit,
    length: 0.9 * unit,
    tail: 0.95 * unit,
    width: Math.max(1.8, 2.6 * scale * (p.stacked ? 0.8 : 1)),
    wool: Math.max(6, 12.5 * scale * (p.stacked ? 0.72 : 1)),
  };
}

/**
 * The hand of the visitor on the rope: a ring where it holds, the sally or the end of the tail,
 * filled in while the rope is held. Another ring closes in on it until the next pull is due.
 */
function hold(g, b, p, { held, say, fill }) {
  if (say === "done") return;
  const { unit, top, length, tail, wool } = hang(b, p);
  const { x } = b.slot;
  // how far the rope is up, from the handstroke balance (0) to the backstroke balance (1)
  const up = b.swing.hand ? b.swing.a : 1 - b.swing.a;
  const y = top + length / 2 + up * (length / 2 + tail - unit * 0.12);
  const r = wool * 0.5 + (p.stacked ? 7 : 9);
  const ring = (radius, width, colour) => {
    g.beginPath();
    g.arc(x, y, radius, 0, TURN);
    g.lineWidth = width + 2.5;
    g.strokeStyle = "rgba(255,255,255,0.85)";
    g.stroke();
    g.lineWidth = width;
    g.strokeStyle = colour;
    g.stroke();
  };
  g.save();
  if (held) {
    g.globalAlpha = 0.55;
    g.fillStyle = b.mark;
    g.beginPath();
    g.arc(x, y, r, 0, TURN);
    g.fill();
    g.globalAlpha = 1;
  }
  ring(r, 2.5, b.mark);
  if (say === "take") {
    ring(r + 7, 1.5, b.mark);
  } else if (fill > 0) {
    g.globalAlpha = Math.min(1, fill * 1.6);
    ring(r + (1 - fill) * (p.stacked ? 26 : 40), fill < 1 ? 2 : 5, b.mark);
  }
  g.restore();
}

/** One rope, from the beam to the end of its tail, and its shadow on the wall. */
function rope(g, { slot, swing }, p) {
  const { scale, unit, top, length, tail, width, wool } = hang({ slot, swing }, p);
  const { x } = slot;

  g.save();
  g.beginPath();
  g.rect(0, p.ceiling, p.width, p.floor - p.ceiling);
  g.clip();
  g.strokeStyle = "rgba(29,42,43,0.11)";
  g.lineCap = "round";
  g.lineWidth = width;
  g.beginPath();
  g.moveTo(x + wool * 0.8, p.ceiling);
  g.lineTo(x + wool * 1.5, top + length + tail);
  g.stroke();
  g.lineWidth = wool;
  g.beginPath();
  g.moveTo(x + wool * 1.15, top + wool / 2);
  g.lineTo(x + wool * 1.3, top + length - wool / 2);
  g.stroke();
  g.restore();

  g.lineCap = "butt";
  hemp(g, x, p.ceiling, top, width);
  sally(g, x, top, length, wool);
  hemp(g, x, top + length, top + length + tail, width);
  // the end is doubled back into a loop
  g.strokeStyle = HEMP;
  g.lineWidth = Math.max(1.2, 1.6 * scale);
  g.beginPath();
  g.ellipse(x + width * 0.9, top + length + tail - unit * 0.12, width * 1.1, unit * 0.14, 0, 0, TURN);
  g.stroke();
}

function hemp(g, x, from, to, width) {
  g.strokeStyle = HEMP;
  g.lineWidth = width;
  g.beginPath();
  g.moveTo(x, from);
  g.lineTo(x, to);
  g.stroke();
  g.strokeStyle = "rgba(60,45,20,0.42)";
  g.lineWidth = 1;
  g.setLineDash([2, 3]);
  g.beginPath();
  g.moveTo(x, from);
  g.lineTo(x, to);
  g.stroke();
  g.setLineDash([]);
}

/** The number of a bell, on the beam that its rope comes through. */
function plate(g, { slot, bell, lit, mark }, p) {
  const h = p.beam - (p.stacked ? 4 : 6);
  const w = h * 1.05;
  const x = slot.x - w / 2;
  const y = p.belfry + (p.beam - h) / 2;
  g.save();
  g.fillStyle = mark ?? "#22312f";
  roundRect(g, x, y, w, h, 3);
  g.fill();
  g.strokeStyle = GILT;
  g.lineWidth = 1.2;
  g.stroke();
  if (lit > 0) {
    g.globalAlpha = lit;
    g.fillStyle = "#fff3d0";
    g.fill();
    g.globalAlpha = 1;
  }
  g.fillStyle = lit > 0.4 ? "#1d2a2b" : "#f6f1e2";
  g.font = `600 ${Math.round(h * 0.68)}px Cabin, sans-serif`;
  g.textAlign = "center";
  g.textBaseline = "middle";
  g.fillText(String(bell), slot.x, y + h / 2 + 0.5);
  g.restore();
}

/** The woollen grip: a spiral of red, white and blue, with fuzzy ends. */
function sally(g, x, top, length, width) {
  g.save();
  roundRect(g, x - width / 2, top, width, length, width * 0.32);
  g.clip();
  const band = width * 0.55;
  g.lineWidth = band;
  g.lineCap = "butt";
  const count = Math.ceil(length / band) + 4;
  for (let i = -2; i < count; i++) {
    g.strokeStyle = WOOL[((i % 3) + 3) % 3];
    const y = top + i * band;
    g.beginPath();
    g.moveTo(x - width, y + width * 0.7);
    g.lineTo(x + width, y - width * 0.7);
    g.stroke();
  }
  // a little shade on one side, like a rounded thing
  const shade = g.createLinearGradient(x - width / 2, 0, x + width / 2, 0);
  shade.addColorStop(0, "rgba(255,255,255,0.28)");
  shade.addColorStop(0.45, "rgba(255,255,255,0)");
  shade.addColorStop(1, "rgba(0,0,0,0.34)");
  g.fillStyle = shade;
  g.fillRect(x - width / 2, top, width, length);
  g.restore();
  // the ends are not clean
  g.strokeStyle = "rgba(244,241,234,0.85)";
  g.lineWidth = 1;
  for (const end of [top, top + length]) {
    for (let k = -3; k <= 3; k++) {
      g.beginPath();
      g.moveTo(x + k * (width / 7), end);
      g.lineTo(x + k * (width / 7) + k * 0.4, end + (end === top ? -3 : 3) * (1 + ((k * 7) % 3) / 3));
      g.stroke();
    }
  }
}

function roundRect(g, x, y, w, h, r) {
  g.beginPath();
  g.moveTo(x + r, y);
  g.arcTo(x + w, y, x + w, y + h, r);
  g.arcTo(x + w, y + h, x, y + h, r);
  g.arcTo(x, y + h, x, y, r);
  g.arcTo(x, y, x + w, y, r);
  g.closePath();
}

/* what stands still */

/** The same numbers every time: the room does not change when it is drawn again. */
function random(seed) {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), a | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Courses of stone from `from` to `to`: each stone a little lighter or darker, with a soft joint. */
function courses(g, width, from, to, course, rand, strength) {
  for (let top = from; top < to; ) {
    const tall = course * (0.8 + rand() * 0.45);
    for (let left = -rand() * course * 3; left < width; ) {
      const long = course * (1.5 + rand() * 2.6);
      g.fillStyle = `rgba(${rand() < 0.5 ? "255,255,255" : "110,130,128"},${rand() * 0.09 * strength})`;
      roundRect(g, left + 1.5, top + 1.5, long - 3, tall - 3, course * 0.18);
      g.fill();
      g.strokeStyle = `rgba(80,102,100,${0.1 * strength})`;
      g.lineWidth = 1.2;
      g.stroke();
      left += long;
    }
    top += tall;
  }
}

function paintBelfry(g, p, sky) {
  const { width, belfry, stacked } = p;
  const colors = SKIES[sky];
  const wall = g.createLinearGradient(0, 0, 0, belfry);
  wall.addColorStop(0, colors.belfry[0]);
  wall.addColorStop(1, colors.belfry[1]);
  g.fillStyle = wall;
  g.fillRect(0, 0, width, belfry);
  g.save();
  g.beginPath();
  g.rect(0, 0, width, belfry);
  g.clip();
  courses(g, width, 0, belfry, stacked ? 14 : 28, random(19), sky === "day" ? 1 : 0.6);

  // the openings, with louvres that let the sound out and keep the rain out
  const h = belfry * 0.74;
  const w = stacked ? h * 0.62 : Math.min(92, h * 0.78);
  const end = boardEnd(width) - 30;
  const middles = stacked ? [0.17, 0.5, 0.83].map((f) => f * width) : [end * 0.3, end * 0.74];
  for (const x of middles) louvres(g, x - w / 2, belfry * 0.15, w, h, sky);

  // the frame that the bells hang in
  const post = stacked ? 4 : 8;
  const from = p.ropes[0].x - p.step / 2;
  const to = p.ropes[p.n - 1].x + p.step / 2;
  g.fillStyle = colors.oak;
  g.strokeStyle = colors.oak;
  g.lineWidth = post * 0.8;
  for (let i = 0; i <= p.n; i++) {
    const x = from + p.step * i;
    g.fillRect(x - post / 2, p.pivot, post, belfry - p.pivot);
    if (stacked) continue;
    g.beginPath();
    g.moveTo(x, p.pivot + 6);
    g.lineTo(x + p.step * 0.26, belfry);
    g.moveTo(x, p.pivot + 6);
    g.lineTo(x - p.step * 0.26, belfry);
    g.stroke();
  }
  g.fillRect(from - post, p.pivot - post / 2, to - from + post * 2, post);
  g.fillStyle = "rgba(255,235,200,0.14)";
  g.fillRect(from - post, p.pivot - post / 2, to - from + post * 2, 1.5);
  g.restore();
}

function louvres(g, x, y, w, h, sky) {
  const arch = w * 0.55;
  const path = (grow) => {
    g.beginPath();
    g.moveTo(x - grow, y + h + grow * 0.6);
    g.lineTo(x - grow, y + arch);
    g.quadraticCurveTo(x - grow, y + arch * 0.2 - grow, x + w / 2, y - grow);
    g.quadraticCurveTo(x + w + grow, y + arch * 0.2 - grow, x + w + grow, y + arch);
    g.lineTo(x + w + grow, y + h + grow * 0.6);
    g.closePath();
  };
  path(w * 0.09);
  g.fillStyle = sky === "night" ? "#36435a" : sky === "dusk" ? "#7d7478" : "#aab5b2";
  g.fill();
  g.save();
  path(0);
  g.clip();
  const light = g.createLinearGradient(0, y, 0, y + h);
  light.addColorStop(0, SKIES[sky].sky[0]);
  light.addColorStop(1, SKIES[sky].sky[1]);
  g.fillStyle = light;
  g.fillRect(x, y, w, h);
  if (sky === "night") {
    const rand = random(31 + Math.round(x));
    g.fillStyle = "rgba(255,255,240,0.95)";
    for (let i = 0; i < 14; i++) g.fillRect(x + rand() * w, y + rand() * h, 1.6, 1.6);
  }
  const slat = Math.max(6, h / 9);
  for (let at = y + slat * 0.7; at < y + h; at += slat) {
    g.fillStyle = sky === "night" ? "#1a2233" : sky === "dusk" ? "#453c40" : "#6b6455";
    g.beginPath();
    g.moveTo(x, at + slat * 0.12);
    g.lineTo(x + w, at + slat * 0.12);
    g.lineTo(x + w, at + slat * 0.52);
    g.lineTo(x, at + slat * 0.52);
    g.closePath();
    g.fill();
    g.fillStyle = "rgba(255,255,255,0.16)";
    g.fillRect(x, at + slat * 0.12, w, 1);
  }
  g.restore();
}

/** The floor of the belfry: the beam that the ropes come through. */
function paintBeam(g, p, sky) {
  const { width, belfry, beam, ceiling } = p;
  const wood = g.createLinearGradient(0, belfry, 0, ceiling);
  const shades = { day: ["#8a6a47", "#5f4730"], dusk: ["#6c5138", "#483523"], night: ["#59432e", "#3a2b1d"] }[sky];
  wood.addColorStop(0, shades[0]);
  wood.addColorStop(1, shades[1]);
  g.fillStyle = wood;
  g.fillRect(0, belfry, width, beam);
  const rand = random(5);
  g.lineWidth = 1;
  for (let i = 0; i < 26; i++) {
    const y = belfry + 3 + rand() * (beam - 6);
    const x = rand() * width;
    g.strokeStyle = `rgba(30,18,8,${0.1 + rand() * 0.16})`;
    g.beginPath();
    g.moveTo(x, y);
    g.lineTo(x + 60 + rand() * 260, y + rand() * 1.6 - 0.8);
    g.stroke();
  }
  g.fillStyle = "rgba(255,236,205,0.28)";
  g.fillRect(0, belfry, width, 1.5);
  g.fillStyle = "rgba(0,0,0,0.3)";
  g.fillRect(0, ceiling - 1.5, width, 1.5);
  const shadow = g.createLinearGradient(0, ceiling, 0, ceiling + 16);
  shadow.addColorStop(0, "rgba(20,28,30,0.34)");
  shadow.addColorStop(1, "rgba(20,28,30,0)");
  g.fillStyle = shadow;
  g.fillRect(0, ceiling, width, 16);
}

function paintRoom(g, p, sky) {
  const { width, height, floor, ceiling, stacked } = p;
  const rand = random(7);
  g.fillStyle = LIMEWASH;
  g.fillRect(0, ceiling, width, floor - ceiling);
  g.save();
  g.beginPath();
  g.rect(0, ceiling, width, height - ceiling);
  g.clip();
  courses(g, width, ceiling, floor, stacked ? 17 : 34, rand, 1);

  // the floor
  const boards = g.createLinearGradient(0, floor, 0, height);
  boards.addColorStop(0, "#7f7260");
  boards.addColorStop(1, "#a89a82");
  g.fillStyle = boards;
  g.fillRect(0, floor, width, height - floor);
  g.lineWidth = 1;
  let gap = 4;
  for (let y = floor; y < height; y += gap, gap *= 1.35) {
    g.strokeStyle = "rgba(40,32,20,0.3)";
    g.beginPath();
    g.moveTo(0, y);
    g.lineTo(width, y);
    g.stroke();
    for (let x = rand() * 200; x < width; x += 160 + rand() * 260) {
      g.beginPath();
      g.moveTo(x, y);
      g.lineTo(x, y + gap);
      g.stroke();
    }
  }
  g.fillStyle = "#6a5a45";
  g.fillRect(0, floor - 6, width, 8);
  g.fillStyle = "rgba(255,240,215,0.22)";
  g.fillRect(0, floor - 6, width, 1.2);

  // the mat under the ropes
  const middle = (p.ropes[0].x + p.ropes[p.n - 1].x) / 2;
  const mat = {
    y: floor + (height - floor) * (stacked ? 0.45 : 0.5),
    rx: (p.ropes[p.n - 1].x - p.ropes[0].x) / 2 + (stacked ? 24 : 30),
    ry: (height - floor) * 0.37,
  };
  const oval = (f, color) => {
    g.fillStyle = color;
    g.beginPath();
    g.ellipse(middle, mat.y, mat.rx * f, mat.ry * f, 0, 0, TURN);
    g.fill();
  };
  g.save();
  g.translate(0, 3);
  oval(1, "rgba(30,22,12,0.35)");
  g.restore();
  for (const [f, color] of [
    [1, "#1f3d36"],
    [0.93, "#8c6f4a"],
    [0.88, "#7c2a2d"],
    [0.6, "#8c6f4a"],
    [0.55, "#7c2a2d"],
    [0.2, "#8c6f4a"],
  ]) oval(f, color);

  if (!stacked) bench(g, 0.04 * width + 40, floor, Math.min(270, 0.28 * width));
  shade(g, p, SKIES[sky]);
  lamp(g, p, SKIES[sky].lamp);
  g.restore();
}

/** A bench against the wall. */
function bench(g, x, floor, long) {
  const seat = floor - 44;
  g.fillStyle = "rgba(29,42,43,0.14)";
  g.fillRect(x + 8, seat + 8, long, 44);
  g.fillStyle = "#5c4430";
  for (const at of [x + 16, x + long - 28]) {
    g.beginPath();
    g.moveTo(at, seat + 8);
    g.lineTo(at + 12, seat + 8);
    g.lineTo(at + 16, floor + 10);
    g.lineTo(at - 4, floor + 10);
    g.closePath();
    g.fill();
  }
  g.fillRect(x + 20, seat + 26, long - 40, 6);
  const wood = g.createLinearGradient(0, seat, 0, seat + 10);
  wood.addColorStop(0, "#a07d55");
  wood.addColorStop(1, "#6c5138");
  g.fillStyle = wood;
  roundRect(g, x, seat, long, 10, 2);
  g.fill();
}

/** The dark of the evening, which the lamp keeps from the middle of the room. */
function shade(g, p, { dark, lamp: on }) {
  const { width, height, ceiling, lamp: x } = p;
  const far = Math.hypot(width, height - ceiling) * 0.62;
  const y = ceiling + p.unit * 0.9;
  const night = g.createRadialGradient(x, y, 0, x, y, far);
  if (dark) {
    night.addColorStop(0, `rgba(18,24,42,${0.04 * dark})`);
    night.addColorStop(0.4, `rgba(18,24,42,${0.3 * dark})`);
    night.addColorStop(1, `rgba(14,20,38,${0.74 * dark})`);
  } else {
    night.addColorStop(0, "rgba(255,255,255,0.12)");
    night.addColorStop(0.5, "rgba(255,255,255,0)");
    night.addColorStop(1, "rgba(60,80,82,0.2)");
  }
  g.fillStyle = night;
  g.fillRect(0, ceiling, width, height - ceiling);
  if (!on) return;
  const warm = g.createRadialGradient(x, y, 0, x, y, far * 0.8);
  warm.addColorStop(0, `rgba(255,206,120,${0.42 * on})`);
  warm.addColorStop(0.45, `rgba(255,190,100,${0.15 * on})`);
  warm.addColorStop(1, "rgba(255,190,100,0)");
  g.fillStyle = warm;
  g.fillRect(0, ceiling, width, height - ceiling);
}

/** A lamp on a cord, between two of the ropes. */
function lamp(g, p, on) {
  const size = p.stacked ? 0.55 : 1;
  const x = p.lamp;
  const y = p.ceiling + 26 * size;
  g.strokeStyle = "#2a2f2e";
  g.lineWidth = 1.4;
  g.beginPath();
  g.moveTo(x, p.ceiling);
  g.lineTo(x, y);
  g.stroke();
  g.fillStyle = on ? "#fff2cc" : "#e9ece6";
  if (on) {
    g.save();
    g.shadowColor = "rgba(255,214,130,0.95)";
    g.shadowBlur = 26 * size;
  }
  g.beginPath();
  g.arc(x, y + 14 * size, 6 * size, 0, TURN);
  g.fill();
  if (on) g.restore();
  g.fillStyle = "#1f3d36";
  g.beginPath();
  g.moveTo(x - 5 * size, y);
  g.lineTo(x + 5 * size, y);
  g.lineTo(x + 22 * size, y + 14 * size);
  g.lineTo(x - 22 * size, y + 14 * size);
  g.closePath();
  g.fill();
  g.fillStyle = "rgba(217,178,95,0.9)";
  g.fillRect(x - 22 * size, y + 13 * size, 44 * size, 1.6 * size);
}
