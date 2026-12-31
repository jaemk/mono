// The meadow on a canvas: sky, two lines of trees, rows of grass, lights, glow, and the flights
// that the visitor follows. Trees and grass are drawn once each on their own canvases (plants.js) and
// only moved by the frame, so a frame is a few dozen blits and the lights.

import { project, focal, horizonOf, LIGHT_DEPTH, LIGHT_HEIGHT, PAN_LIMIT } from "./camera.js";
import { TRAIL_SECONDS } from "./world.js";
import { mulberry32 } from "./random.js";
import { clamp, css, grassStrip, hash, mix, rgb, treeLine } from "./plants.js";

export const COLORS = {
  trees: "#10182C",
  treesBack: "#1C2742",
  grassFar: "#2A3A52",
  grassNear: "#0A111E",
  tipFar: "#34495F",
  tipNear: "#1D3340",
  visitor: "#FFF1B8",
  ring: "#EFE9D8",
};

// Sky at the top and at the horizon, by minutes after sunset (FIREFLY brief: Look).
const SKY = [
  { m: 0, top: "#5E6E96", low: "#E0A27C" },
  { m: 30, top: "#2B3A63", low: "#8A6A78" },
  { m: 75, top: "#131D3A", low: "#2A3453" },
];

/** The two colors of the sky `minutes` after sunset: blue, not black, at any hour. */
export function skyColors(minutes) {
  if (minutes <= SKY[0].m) return { top: rgb(SKY[0].top), low: rgb(SKY[0].low) };
  for (let i = 1; i < SKY.length; i++) {
    if (minutes <= SKY[i].m) {
      const a = SKY[i - 1];
      const b = SKY[i];
      const t = (minutes - a.m) / (b.m - a.m);
      return { top: mix(rgb(a.top), rgb(b.top), t), low: mix(rgb(a.low), rgb(b.low), t) };
    }
  }
  const last = SKY[SKY.length - 1];
  return { top: rgb(last.top), low: rgb(last.low) };
}

// The wood begins where the grass ends.
const TREE_DEPTH = 30;
const BACK_TREE_DEPTH = 40;
const GRASS_ROWS = 11;
/** The time that a flash that was answered takes to come up in the picture. */
const PICTURE_FADE = 0.6;
/** The share of the canvas pixels across that is drawn, by level of detail (pace.js). */
export const SHARPNESS = [1, 0.75, 0.55];
const SNOW_FAR = [142, 154, 184];
const SNOW_NEAR = [90, 102, 133];
const STALKS = [70, 72, 92];
/** The mist over the far rows is drawn after this many of them. */
const MIST_ROW = 6;

export class Scene {
  constructor(canvas, world, { reduced = false } = {}) {
    this.canvas = canvas;
    this.ctx = canvas.getContext("2d");
    this.world = world;
    this.reduced = reduced;
    this.dpr = 1;
    this.level = 0;
    this.sprites = new Map();
    this.back = document.createElement("canvas");
    this.backKey = "";
    this.extraTop = 0;
    this.winter = false;
    this.cloudy = false;
    /** The app sets these: the idle light is drawn once the visitor is named, with a label. */
    this.visitorShown = false;
    this.showLabel = false;
    this.grassKey = "";
    this.skyKey = "";
    this.skyCanvas = null;
    this.strips = [];
    this.treeKey = "";
    this.layers = [];
    this.snow = Array.from({ length: 160 }, (_, i) => ({ x: hash(i * 3 + 1), y: hash(i * 3 + 2), s: 0.5 + hash(i * 3 + 3) }));
    this.rows = Array.from({ length: GRASS_ROWS }, (_, j) => 1.5 * Math.pow(30 / 1.5, 1 - j / (GRASS_ROWS - 1)));
    this.stars = (() => {
      const rng = mulberry32(11);
      return Array.from({ length: 220 }, () => ({ x: rng(), y: rng() ** 1.4, r: 0.4 + rng() * 0.9, a: 0.4 + rng() * 0.6 }));
    })();
  }

  resize(w, h, dpr) {
    // above 1.5 the sky is the same to the eye, and the pixels to fill grow with the square
    this.dpr = Math.min(Math.min(w, h) < 600 ? 1.25 : 1.5, dpr || 1) * SHARPNESS[this.level];
    this.canvas.width = Math.round(w * this.dpr);
    this.canvas.height = Math.round(h * this.dpr);
    this.canvas.style.width = `${w}px`;
    this.canvas.style.height = `${h}px`;
    this.world.setViewport(w, h);
    this.backKey = "";
    this.grassKey = "";
    this.treeKey = "";
  }

  setSky({ winter, cloudy }) {
    if (winter !== this.winter) this.grassKey = "";
    this.winter = winter;
    this.cloudy = cloudy;
    this.backKey = "";
  }

  sprite(color) {
    let one = this.sprites.get(color);
    if (!one) {
      const size = 128;
      one = document.createElement("canvas");
      one.width = one.height = size;
      const c = one.getContext("2d");
      const [r, g, b] = rgb(color);
      const grad = c.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
      grad.addColorStop(0, `rgba(${r},${g},${b},1)`);
      grad.addColorStop(0.12, `rgba(${r},${g},${b},0.6)`);
      grad.addColorStop(0.35, `rgba(${r},${g},${b},0.2)`);
      grad.addColorStop(0.65, `rgba(${r},${g},${b},0.05)`);
      grad.addColorStop(1, `rgba(${r},${g},${b},0)`);
      c.fillStyle = grad;
      c.fillRect(0, 0, size, size);
      this.sprites.set(color, one);
    }
    return one;
  }

  /** A canvas for strips and layers, `w` by `h` in screen pixels at the scale of the cache. */
  layer(w, h) {
    const sd = Math.min(this.dpr, 1.5);
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.ceil(w * sd));
    canvas.height = Math.max(1, Math.ceil(h * sd));
    const c = canvas.getContext("2d");
    c.setTransform(sd, 0, 0, sd, 0, 0);
    return { canvas, c, w, h };
  }

  /**
   * The sky, the stars, and the ground, drawn again only when the minutes or the size change. It
   * reaches 0.3 of the height above and below the screen, for a view that moves up or down.
   */
  backdrop() {
    const cam = this.world.cam;
    const e = this.world.evening;
    const key = [cam.w, cam.h, this.dpr, Math.round(e.minutes * 2), this.winter, this.cloudy].join();
    if (key === this.backKey) return this.back;
    this.backKey = key;
    const extra = Math.round(cam.h * 0.3);
    this.extraTop = extra;
    const back = this.back;
    back.width = Math.round(cam.w * this.dpr);
    back.height = Math.round((cam.h + 2 * extra) * this.dpr);
    const c = back.getContext("2d");
    c.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    const horizon = horizonOf(cam) + extra;
    const { top, low } = skyColors(e.minutes);
    c.fillStyle = css(top);
    c.fillRect(0, 0, cam.w, extra + 1);
    const sky = c.createLinearGradient(0, extra, 0, horizon);
    sky.addColorStop(0, css(top));
    sky.addColorStop(1, css(low));
    c.fillStyle = sky;
    c.fillRect(0, extra, cam.w, horizon - extra + 1);
    // stars come out as it gets dark
    const dark = Math.min(1, Math.max(0, (e.minutes - 22) / 40)) * (this.cloudy ? 0.35 : 1);
    if (dark > 0) {
      c.fillStyle = "#EFE9D8";
      for (const star of this.stars) {
        c.globalAlpha = dark * star.a;
        c.beginPath();
        c.arc(star.x * cam.w, extra + star.y * (horizon - extra) * 0.95, star.r, 0, Math.PI * 2);
        c.fill();
      }
      c.globalAlpha = 1;
    }
    const bottom = cam.h + 2 * extra;
    const ground = c.createLinearGradient(0, horizon, 0, bottom);
    const far = rgb(COLORS.grassFar);
    const near = rgb(COLORS.grassNear);
    ground.addColorStop(0, css(this.winter ? SNOW_FAR : far));
    ground.addColorStop(1, css(this.winter ? SNOW_NEAR : near));
    c.fillStyle = ground;
    c.fillRect(0, horizon, cam.w, bottom - horizon);
    return back;
  }

  /** The two lines of the wood, the one behind paler. */
  buildTrees() {
    const cam = this.world.cam;
    const key = [cam.w, cam.h, this.dpr, this.winter].join();
    if (key === this.treeKey) return;
    this.treeKey = key;
    const line = (depth, offset, color, scale) => {
      const per = focal(cam) / depth;
      const wide = 2 * PAN_LIMIT + cam.w / per + 2;
      return treeLine((w, h) => this.layer(w, h), { from: -wide / 2, wide, per, offset, color, scale, winter: this.winter });
    };
    const back = mix(rgb(COLORS.treesBack), rgb(SKY[1].low), 0.05);
    this.layers = [line(BACK_TREE_DEPTH, 57, back, 0.52), line(TREE_DEPTH, 0, rgb(COLORS.trees), 0.46)];
  }

  /**
   * The sky and the trees, as one picture that is made again only when the view or the minutes
   * change: most frames are a single blit.
   */
  sky(c, cam) {
    const back = this.backdrop();
    this.buildTrees();
    const key = [this.backKey, this.treeKey, Math.round(cam.x * 100), Math.round(cam.lift * 2)].join();
    if (key !== this.skyKey) {
      this.skyKey = key;
      if (!this.skyCanvas) this.skyCanvas = document.createElement("canvas");
      const sky = this.skyCanvas;
      const w = Math.round(cam.w * this.dpr);
      const h = Math.round(cam.h * this.dpr);
      if (sky.width !== w || sky.height !== h) {
        sky.width = w;
        sky.height = h;
      }
      const k = sky.getContext("2d");
      k.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
      k.drawImage(back, 0, -cam.lift - this.extraTop, cam.w, back.height / this.dpr);
      this.trees(k, cam);
    }
    c.drawImage(this.skyCanvas, 0, 0, cam.w, cam.h);
  }

  /** The two lines of trees, in front of the sky and behind the grass, and the haze at the foot. */
  trees(c, cam) {
    this.buildTrees();
    const horizon = horizonOf(cam) - cam.lift;
    for (const layer of this.layers) {
      const x = Math.round(cam.w / 2 - cam.x * layer.per - layer.width / 2);
      c.drawImage(layer.canvas, x, Math.round(horizon + layer.per + 4 - layer.height), layer.width, layer.height);
    }
    const { low } = skyColors(this.world.evening.minutes);
    const foot = horizon + focal(cam) / TREE_DEPTH;
    const band = 0.13 * cam.h;
    // half the color of the far grass, so that the wood has no hard edge where the meadow begins
    const tint = this.winter ? low : mix(low, rgb(COLORS.grassFar), 0.5);
    const haze = c.createLinearGradient(0, foot - band, 0, foot + 4);
    haze.addColorStop(0, css(tint, 0));
    haze.addColorStop(0.5, css(tint, 0.12));
    haze.addColorStop(1, css(tint, this.winter ? 0.34 : 0.62));
    c.fillStyle = haze;
    c.fillRect(0, foot - band, cam.w, band + 8);
  }

  /** The mist that lies on the far end of the meadow, thickest at the edge of the wood. */
  mist(c, cam) {
    const { low } = skyColors(this.world.evening.minutes);
    const foot = horizonOf(cam) + focal(cam) / TREE_DEPTH - cam.lift;
    const top = foot - 0.045 * cam.h;
    const bottom = foot + 0.13 * cam.h;
    const mist = c.createLinearGradient(0, top, 0, bottom);
    mist.addColorStop(0, css(low, 0));
    mist.addColorStop(0.3, css(low, 0.26));
    mist.addColorStop(0.55, css(low, 0.13));
    mist.addColorStop(0.8, css(low, 0.035));
    mist.addColorStop(1, css(low, 0));
    c.fillStyle = mist;
    c.fillRect(0, top, cam.w, bottom - top);
  }

  /** One strip of grass for each row, built once, with taller plants in the nearest rows. */
  buildGrass() {
    const cam = this.world.cam;
    const key = [cam.w, cam.h, this.dpr, this.winter].join();
    if (key === this.grassKey) return;
    this.grassKey = key;
    const f = focal(cam);
    const horizon = horizonOf(cam);
    const width = Math.ceil(cam.w);
    // on a tall narrow screen the nearest row is closer, so that grass reaches the bottom edge
    const near = clamp(f / (0.66 * cam.h), 0.7, 1.5);
    this.rows = Array.from({ length: GRASS_ROWS }, (_, j) => near * Math.pow(30 / near, 1 - j / (GRASS_ROWS - 1)));
    const n = this.rows.length;
    const winter = this.winter;
    const layer = (w, h) => this.layer(w, h);
    const tone = (far, close, u) => mix(rgb(far), rgb(close), Math.pow(u, 0.75));
    const ground = (u) => (winter ? mix(SNOW_FAR, SNOW_NEAR, Math.pow(u, 0.8)) : tone(COLORS.grassFar, COLORS.grassNear, u));
    this.strips = this.rows.map((d, j) => {
      const per = f / d;
      const u = j / (n - 1);
      const foot = horizon + per;
      const gap = (j < n - 1 ? horizon + f / this.rows[j + 1] : Math.max(cam.h * 1.35, foot + 40)) - foot + 8;
      const tones = {
        tip: winter ? mix(ground(u), STALKS, 0.55) : tone(COLORS.tipFar, COLORS.tipNear, u),
        foot: ground(u),
        next: ground(Math.min(1, (j + 1) / (n - 1))),
      };
      const strip = grassStrip(layer, { width, per, u, gap, seed: j * 7919 + 13, tones, winter, tall: j >= n - 4 });
      return { ...strip, d, per, width };
    });
  }

  /** One row of grass: moved sideways by the view, and swaying a little in the wind. */
  grassRow(c, cam, j, time, sway) {
    const strip = this.strips[j];
    const foot = horizonOf(cam) + strip.per - cam.lift;
    const x0 = (((cam.w / 2 - cam.x * strip.per) % strip.width) + strip.width) % strip.width;
    // The wind moves a row a few pixels to the side: a straight blit costs far less than a sheared
    // one, and the next row hides the feet of the blades.
    let shift = 0;
    if (sway) {
      const wave = Math.sin(time * 1.05 - j * 0.45) + 0.5 * Math.sin(time * 0.37 + 1.3 - j * 0.3);
      shift = (this.winter ? 0.003 : 0.009) * strip.up * wave * (0.35 + j / (this.rows.length - 1));
    }
    const top = Math.round(foot) - strip.up;
    for (let k = -2; k <= 1; k++) {
      const x = Math.round(x0 + k * strip.width);
      if (x > cam.w + 12 || x + strip.width < -12) continue;
      c.drawImage(strip.canvas, Math.round(x + shift), top, strip.width, strip.height);
    }
  }

  /** A glow with a core. `scale` is the strength and `core` false for the halo only. */
  light(c, x, y, size, color, b, scale = 1, core = true) {
    if (b <= 0.01) return;
    const glow = this.sprite(color);
    const r = size * (0.7 + 0.9 * b);
    c.globalAlpha = Math.min(1, b * 0.95) * scale;
    c.drawImage(glow, x - r, y - r, r * 2, r * 2);
    if (!core) {
      c.globalAlpha = 1;
      return;
    }
    const radius = Math.max(1.3, size * 0.12) * (0.7 + 0.5 * b);
    c.fillStyle = "#FFFFFF";
    c.globalAlpha = Math.min(1, b);
    c.beginPath();
    c.arc(x, y, radius * 0.7, 0, Math.PI * 2);
    c.fill();
    c.fillStyle = color;
    c.globalAlpha = Math.min(1, b * 1.1);
    c.beginPath();
    c.arc(x, y, radius, 0, Math.PI * 2);
    c.fill();
    c.globalAlpha = 1;
  }

  /**
   * What gives light now, deepest first: `{ x, y, s, d, size, color, b }`, the faint lines that
   * the other males leave behind them (`glow`), and the visitor's light.
   */
  lights(cam, still) {
    const world = this.world;
    const out = [];
    for (const male of world.males.values()) {
      const b = male.light(world.time);
      if (male.glow && male.glow.length > 1 && male.id !== world.followed) {
        out.push({ d: male.d, glow: male.glow, color: male.kind.color });
      }
      if (b <= 0.01) continue;
      const p = project(cam, male.x, male.d, male.h);
      out.push({ ...p, d: male.d, size: Math.max(14, 0.26 * p.s), color: male.kind.color, b });
    }
    const female = world.female;
    if (female) {
      for (const flash of female.flashes) {
        const b = Math.max(0, Math.min(1, 1 - (world.time - flash.at) / flash.dur));
        if (world.time < flash.at || b <= 0) continue;
        const p = project(cam, female.x, female.d, female.h);
        out.push({ ...p, d: female.d, size: Math.max(14, 0.26 * p.s), color: flash.color, b: 0.9 * b });
      }
    }
    const light = world.light;
    if (light.on) {
      const grow = Math.min(1, (world.time - light.since) / 0.08 + 0.2);
      out.push({ ...project(cam, light.x, light.d, light.h), d: light.d, size: 34 * grow, color: COLORS.visitor, b: 1 });
    }
    return out.sort((a, b) => b.d - a.d);
  }

  /** The thin line behind a male whose light was on a moment ago. */
  glowLine(c, cam, l) {
    const world = this.world;
    const bins = [new Path2D(), new Path2D(), new Path2D(), new Path2D()];
    let before = null;
    let width = 1;
    for (const s of l.glow) {
      const p = project(cam, s.x, s.d, s.h);
      width = clamp(0.012 * p.s, 1, 2.6);
      if (before && s.t - before.t < 0.1 && s.b > 0.03 && before.b > 0.03) {
        const bin = Math.min(3, Math.floor((world.time - s.t) / 0.5));
        bins[bin].moveTo(before.p.x, before.p.y);
        bins[bin].lineTo(p.x, p.y);
      }
      before = { ...s, p };
    }
    c.strokeStyle = l.color;
    c.lineCap = "butt";
    c.lineWidth = width;
    bins.forEach((path, k) => {
      c.globalAlpha = 0.45 * (1 - (k + 0.5) * 0.25);
      c.stroke(path);
    });
    c.globalAlpha = 1;
  }

  drawEntry(c, cam, l, again) {
    if (l.glow) {
      if (!again) this.glowLine(c, cam, l);
    } else if (again) {
      this.light(c, l.x, l.y, l.size, l.color, l.b, 0.33, false);
    } else {
      this.light(c, l.x, l.y, l.size, l.color, l.b);
    }
  }

  /**
   * One flash as one shape in the kind's color: a ribbon along the way he flew, as wide as the
   * light was bright, and a thin lighter line through the middle.
   */
  runs(c, cam, samples, color, alphaOf, gain = 1) {
    const core = css(mix(rgb(color), [255, 255, 255], 0.7));
    let run = [];
    const flush = () => {
      if (run.length) this.ribbon(c, run, color, core, alphaOf(run));
      run = [];
    };
    for (const s of samples) {
      if (s.b <= 0.03) {
        flush();
        continue;
      }
      const p = project(cam, s.x, s.d, s.h);
      const last = run[run.length - 1];
      const w = clamp(Math.min(1, s.b * gain) * 0.05 * p.s, 1.6, 9) / 2;
      if (last && Math.abs(last.x - p.x) < 0.2 && Math.abs(last.y - p.y) < 0.2) {
        last.w = Math.max(last.w, w);
        continue;
      }
      run.push({ x: p.x, y: p.y, w, t: s.t });
    }
    flush();
  }

  ribbon(c, run, color, core, alpha) {
    if (alpha <= 0.01) return;
    const wide = Math.max(...run.map((p) => p.w));
    const across = (key) => Math.max(...run.map((p) => p[key])) - Math.min(...run.map((p) => p[key]));
    // a flash of a male who hardly moved is a spot, and not a ribbon folded over itself
    const spot = Math.hypot(across("x"), across("y")) < 5 * wide;
    c.globalAlpha = alpha * 0.85;
    c.fillStyle = color;
    c.beginPath();
    if (spot) {
      const middle = (key) => run.reduce((sum, p) => sum + p[key] * p.w, 0) / run.reduce((sum, p) => sum + p.w, 0);
      const x = middle("x");
      const y = middle("y");
      c.arc(x, y, wide * 0.9, 0, Math.PI * 2);
      c.fill();
      this.light(c, x, y, wide * 4, color, 0.7, alpha * 0.7, false);
      c.globalAlpha = 1;
      return;
    }
    const left = [];
    const right = [];
    run.forEach((p, i) => {
      const a = run[Math.max(0, i - 1)];
      const b = run[Math.min(run.length - 1, i + 1)];
      const len = Math.hypot(b.x - a.x, b.y - a.y) || 1;
      const nx = -(b.y - a.y) / len;
      const ny = (b.x - a.x) / len;
      left.push([p.x + nx * p.w, p.y + ny * p.w]);
      right.push([p.x - nx * p.w, p.y - ny * p.w]);
    });
    c.moveTo(left[0][0], left[0][1]);
    for (const [x, y] of left) c.lineTo(x, y);
    for (let i = right.length - 1; i >= 0; i--) c.lineTo(right[i][0], right[i][1]);
    c.closePath();
    c.fill();
    c.globalAlpha = alpha * 0.6;
    c.strokeStyle = core;
    c.lineWidth = 1;
    c.lineJoin = "round";
    c.beginPath();
    c.moveTo(run[0].x, run[0].y);
    for (const p of run) c.lineTo(p.x, p.y);
    c.stroke();
    c.globalAlpha = 1;
  }

  trail(c, cam) {
    const world = this.world;
    const male = world.male;
    if (!male) return;
    this.runs(c, cam, world.trail, male.kind.color, (run) => {
      const age = (world.time - run[run.length - 1].t) / TRAIL_SECONDS;
      return Math.max(0, 1 - age) ** 1.3;
    });
  }

  /** The picture of the flashes since the first answer, with one small light for each answer. */
  picture(c, cam, fade) {
    const picture = this.world.picture;
    // after an answer he flashes dimmer, and the picture is what the flashes add up to
    this.runs(c, cam, picture.samples, picture.color, () => fade, 2.2);
    const p = project(cam, picture.light.x, LIGHT_DEPTH, LIGHT_HEIGHT);
    const n = Math.max(1, picture.answers);
    for (let i = 0; i < n; i++) {
      this.light(c, p.x + (i - (n - 1) / 2) * 11, p.y, 9, COLORS.visitor, 0.8 * fade);
    }
  }

  ring(c, cam) {
    const world = this.world;
    const male = world.male;
    c.lineWidth = 1.2;
    c.strokeStyle = COLORS.ring;
    if (male && male.state !== "eaten") {
      const p = project(cam, male.x, male.d, male.h);
      c.globalAlpha = 0.7;
      c.beginPath();
      c.arc(p.x, p.y, 15, 0, Math.PI * 2);
      c.stroke();
    }
    const hint = world.hint;
    if (hint && hint.until > world.time && !world.everFollowed) {
      const other = world.males.get(hint.id);
      if (other && other.id !== world.followed) {
        const p = project(cam, other.x, other.d, other.h);
        c.globalAlpha = 0.75 * Math.min(1, (hint.until - world.time) / 0.4);
        c.lineWidth = 1;
        c.beginPath();
        c.arc(p.x, p.y, 16, 0, Math.PI * 2);
        c.stroke();
      }
    }
    c.globalAlpha = 1;
  }

  /** The visitor's light while it is off: a small lamp that nothing hides, so that it is found. */
  lamp(c, cam) {
    const { light } = this.world;
    const p = project(cam, light.x, light.d, light.h);
    c.fillStyle = COLORS.visitor;
    c.strokeStyle = COLORS.visitor;
    c.lineWidth = 1.2;
    c.beginPath();
    c.arc(p.x, p.y, 4, 0, Math.PI * 2);
    c.globalAlpha = 0.3;
    c.fill();
    c.globalAlpha = 0.85;
    c.stroke();
    c.globalAlpha = 1;
  }

  label(c, cam) {
    const light = this.world.light;
    const p = project(cam, light.x, light.d, light.h);
    c.font = "13px Rosario, serif";
    c.fillStyle = COLORS.ring;
    c.globalAlpha = 0.85;
    const text = "your light";
    const width = c.measureText(text).width;
    const right = p.x + 18 + width < cam.w - 8;
    c.textAlign = right ? "left" : "right";
    c.fillText(text, right ? p.x + 18 : p.x - 18, p.y + 4);
    c.textAlign = "left";
    c.globalAlpha = 1;
  }

  snowfall(c, cam, time) {
    c.fillStyle = "#DDE3F2";
    for (const flake of this.snow) {
      const fall = this.reduced ? 0 : time * (20 + 30 * flake.s);
      const y = (flake.y * cam.h + fall) % cam.h;
      const x = (flake.x * cam.w + (this.reduced ? 0 : Math.sin(time * 0.6 + flake.y * 20) * 14)) % cam.w;
      c.globalAlpha = 0.35 + 0.4 * flake.s;
      c.fillRect(x, y, 1.6 * flake.s + 0.8, 1.6 * flake.s + 0.8);
    }
    c.globalAlpha = 1;
  }

  draw(time) {
    const c = this.ctx;
    c.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    this.paint(c, this.world.cam, time, false);
  }

  /** The whole meadow on `c`. `still`: the picture that is kept, without the hints. */
  paint(c, cam, time, still) {
    const world = this.world;
    c.globalCompositeOperation = "source-over";
    c.globalAlpha = 1;
    // a tray that covers the width of the screen hides what is under it: that is not drawn
    const stop = !still && cam.covered ? Math.max(0, Math.min(cam.h, Math.floor(cam.safeBottom))) : cam.h;
    if (stop < cam.h) {
      c.fillStyle = css(rgb(COLORS.grassNear));
      c.fillRect(0, stop, cam.w, cam.h - stop);
      c.save();
      c.beginPath();
      c.rect(0, 0, cam.w, stop);
      c.clip();
    }
    this.sky(c, cam);
    this.buildGrass();
    const lights = this.lights(cam, still);
    const sway = !this.reduced;
    let next = 0;
    for (let j = 0; j < this.rows.length; j++) {
      const d = this.rows[j];
      const first = next;
      c.globalCompositeOperation = "lighter";
      while (next < lights.length && lights[next].d >= d) this.drawEntry(c, cam, lights[next++], false);
      c.globalCompositeOperation = "source-over";
      this.grassRow(c, cam, j, time, sway);
      if (j === MIST_ROW - 1) this.mist(c, cam);
      // the halo reaches through the blades of the next row, a third as strong
      c.globalCompositeOperation = "lighter";
      for (let k = first; k < next; k++) this.drawEntry(c, cam, lights[k], true);
    }
    c.globalCompositeOperation = "lighter";
    for (; next < lights.length; next++) this.drawEntry(c, cam, lights[next], false);
    if (world.picture) {
      const fade = this.reduced || still ? 1 : Math.min(1, (world.time - world.picture.at) / PICTURE_FADE);
      this.picture(c, cam, fade);
    } else {
      this.trail(c, cam);
    }
    c.globalCompositeOperation = "source-over";
    if (!still) {
      this.ring(c, cam);
      if (this.visitorShown && !world.light.on && !world.picture) this.lamp(c, cam);
      if (this.showLabel && (this.visitorShown || world.light.on)) this.label(c, cam);
    }
    if (this.winter) this.snowfall(c, cam, time);
    if (stop < cam.h) c.restore();
  }

  /** The picture of the flashes since the first answer, over the meadow, as a canvas. */
  snapshot(caption) {
    const cam = this.world.cam;
    const out = document.createElement("canvas");
    out.width = Math.round(cam.w * this.dpr);
    out.height = Math.round(cam.h * this.dpr);
    const c = out.getContext("2d");
    c.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    this.paint(c, cam, this.world.time, true);
    c.fillStyle = COLORS.ring;
    c.font = "16px Rosario, serif";
    c.fillText(caption, 16, cam.h - 16);
    return out;
  }
}
