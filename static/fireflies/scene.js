// The meadow on a canvas: sky, two lines of trees, rows of grass, lights, glow, and the flights
// that the visitor follows. Trees and grass are drawn once each on their own canvases and only
// moved and sheared by the frame, so a frame is a few dozen blits and the lights.

import { project, focal, horizonOf, LIGHT_DEPTH, LIGHT_HEIGHT, PAN_LIMIT } from "./camera.js";
import { TRAIL_SECONDS } from "./world.js";
import { mulberry32 } from "./random.js";

export const COLORS = {
  trees: "#10182C",
  treesBack: "#1C2742",
  grassFar: "#2C405A",
  grassNear: "#0A111E",
  visitor: "#FFF1B8",
  ring: "#EFE9D8",
};

// Sky at the top and at the horizon, by minutes after sunset (FIREFLY brief: Look).
const SKY = [
  { m: 0, top: "#5E6E96", low: "#E0A27C" },
  { m: 30, top: "#2B3A63", low: "#8A6A78" },
  { m: 75, top: "#131D3A", low: "#2A3453" },
];

const rgb = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
const mix = (a, b, t) => a.map((v, i) => Math.round(v + (b[i] - v) * t));
const css = (c, a = 1) => `rgba(${c[0]},${c[1]},${c[2]},${a})`;
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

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

const hash = (n) => {
  let x = Math.imul(n ^ 0x9e3779b9, 0x85ebca6b);
  x ^= x >>> 13;
  x = Math.imul(x, 0xc2b2ae35);
  x ^= x >>> 16;
  return (x >>> 0) / 4294967296;
};

/** Smooth noise in 0..1 with a cell of one unit. */
const noise = (x, seed) => {
  const cell = Math.floor(x);
  const t = x - cell;
  const s = t * t * (3 - 2 * t);
  return hash(cell * 7 + seed) * (1 - s) + hash((cell + 1) * 7 + seed) * s;
};

/** The height of the line of trees at `x` meters, in meters (2 to 14): clumps of tall and short. */
export function treeHeight(x) {
  return 2 + 4 * noise(x / 1.4, 1) + 8 * Math.pow(noise(x / 6, 5), 1.4);
}

const TREE_DEPTH = 30;
const BACK_TREE_DEPTH = 42;
const GRASS_ROWS = 11;
/** The time that a flash that was answered takes to come up in the picture. */
const PICTURE_FADE = 0.6;
const SNOW_FAR = [142, 154, 184];
const SNOW_NEAR = [90, 102, 133];

export class Scene {
  constructor(canvas, world, { reduced = false } = {}) {
    this.canvas = canvas;
    this.ctx = canvas.getContext("2d");
    this.world = world;
    this.reduced = reduced;
    this.dpr = 1;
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
    this.dpr = Math.min(Math.min(w, h) < 600 ? 1.25 : 1.5, dpr || 1);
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

  /** The rounded crowns of a southern Rhode Island wood, with a white pine here and there. */
  buildTrees() {
    const cam = this.world.cam;
    const key = [cam.w, cam.h, this.dpr, this.winter].join();
    if (key === this.treeKey) return;
    this.treeKey = key;
    const f = focal(cam);
    const sky = rgb(SKY[1].low);
    this.layers = [
      this.treeLayer(cam, f / BACK_TREE_DEPTH, 57, mix(rgb(COLORS.treesBack), sky, 0.12), 0.36),
      this.treeLayer(cam, f / TREE_DEPTH, 0, rgb(COLORS.trees), 0.42),
    ];
  }

  treeLayer(cam, per, offset, color, scale) {
    const pan = PAN_LIMIT;
    const width = Math.ceil(cam.w + 2 * pan * per + 20);
    const xMin = -pan - cam.w / 2 / per - 10 / per;
    const crowns = [];
    const pines = [];
    let top = 0;
    for (let xm = xMin; xm < xMin + width / per + 1; xm += 0.7) {
      const at = xm + 0.5 * hash(Math.round(xm * 10) + offset);
      const height = treeHeight(at + offset) * per * scale;
      const r = Math.max(5, height * (0.2 + 0.1 * hash(Math.round(xm * 13) + 3 + offset)));
      crowns.push({ x: (at - xMin) * per, height, r });
      top = Math.max(top, height);
    }
    for (let cell = Math.floor(xMin / 7); cell * 7 < xMin + width / per; cell++) {
      if (hash(cell * 31 + 5 + offset) < 0.4) continue;
      const at = cell * 7 + 7 * hash(cell * 17 + 2 + offset);
      const near = treeHeight(at + offset) * per * scale;
      const height = near * 1.25 + 2 * per * scale;
      pines.push({ x: (at - xMin) * per, height, lean: (hash(cell + 9) - 0.5) * 0.04 });
      top = Math.max(top, height);
    }
    const base = Math.ceil(top + 6);
    const { canvas, c } = this.layer(width, base + 4);
    c.fillStyle = css(color);
    c.beginPath();
    c.moveTo(0, base + 4);
    for (const crown of crowns) {
      c.lineTo(crown.x, base - crown.height + crown.r);
    }
    c.lineTo(width, base + 4);
    c.closePath();
    c.fill();
    c.beginPath();
    for (const crown of crowns) {
      const y = base - crown.height + crown.r;
      c.moveTo(crown.x + crown.r, y);
      c.arc(crown.x, y, crown.r, 0, Math.PI * 2);
      for (const side of [-1, 1]) {
        const rr = crown.r * 0.62;
        const x = crown.x + side * crown.r * 0.85;
        c.moveTo(x + rr, y + crown.r * 0.15);
        c.arc(x, y + crown.r * 0.15, rr, 0, Math.PI * 2);
      }
    }
    c.fill();
    for (const pine of pines) {
      const tiers = 6;
      const step = (pine.height * 0.82) / tiers;
      const topY = base - pine.height;
      const right = [[pine.x, topY]];
      const left = [[pine.x, topY]];
      for (let k = 0; k < tiers; k++) {
        const y = topY + k * step;
        const w = (1 + k * 0.95) * pine.height * 0.05;
        right.push([pine.x + w * 0.5 + k * pine.lean * 40, y + step * 0.55], [pine.x + w, y + step * 1.15]);
        left.push([pine.x - w * 0.5, y + step * 0.55], [pine.x - w * 0.9, y + step * 1.15]);
      }
      c.beginPath();
      c.moveTo(pine.x, topY);
      for (const [x, y] of right) c.lineTo(x, y);
      c.lineTo(pine.x + 2, base + 4);
      c.lineTo(pine.x - 2, base + 4);
      for (let i = left.length - 1; i >= 0; i--) c.lineTo(left[i][0], left[i][1]);
      c.closePath();
      c.fill();
    }
    // the tops catch what is left of the light
    c.globalCompositeOperation = "source-atop";
    const lit = c.createLinearGradient(0, 0, 0, base);
    lit.addColorStop(0, "rgba(130,150,190,0.26)");
    lit.addColorStop(0.5, "rgba(130,150,190,0.06)");
    lit.addColorStop(1, "rgba(130,150,190,0)");
    c.fillStyle = lit;
    c.fillRect(0, 0, width, base + 4);
    c.globalCompositeOperation = "source-over";
    return { canvas, per, width, height: base + 4, base };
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
      const x = Math.round(-(cam.x + PAN_LIMIT) * layer.per);
      c.drawImage(layer.canvas, x, Math.round(horizon + 2 - layer.height), layer.width, layer.height);
    }
    const { low } = skyColors(this.world.evening.minutes);
    const band = 0.07 * cam.h;
    const haze = c.createLinearGradient(0, horizon - band, 0, horizon + 16);
    haze.addColorStop(0, css(low, 0));
    haze.addColorStop(band / (band + 16), css(low, 0.4));
    haze.addColorStop(1, css(low, 0));
    c.fillStyle = haze;
    c.fillRect(0, horizon - band, cam.w, band + 16);
  }

  /**
   * One strip of grass for each row, built once: blades that taper to a tip, a few seed heads and
   * umbels in the nearest rows, and a solid body down to the next row.
   */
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
    this.strips = this.rows.map((d, j) => {
      const per = f / d;
      const u = j / (n - 1);
      const rng = mulberry32(j * 7919 + 13);
      const foot = horizon + per;
      const bottom = j < n - 1 ? horizon + f / this.rows[j + 1] + 8 : Math.max(cam.h * 1.35, foot + 40);
      const mean = winter ? 0.07 + 0.2 * Math.pow(u, 1.3) : 0.13 + 0.36 * Math.pow(u, 1.3);
      const tall = j >= n - 3;
      const up = Math.ceil(mean * 1.5 * per) + 6;
      const bodyH = Math.ceil(bottom - foot) + 2;
      const { canvas, c } = this.layer(width, up + bodyH);
      const base = winter
        ? mix(SNOW_FAR, SNOW_NEAR, Math.pow(u, 0.8))
        : mix(rgb(COLORS.grassFar), rgb(COLORS.grassNear), Math.pow(u, 0.75));
      const tones = winter
        ? [mix(base, [70, 72, 92], 0.55), mix(base, [96, 92, 90], 0.5), mix(base, [60, 64, 86], 0.6)]
        : [base, mix(base, [58, 86, 98], 0.22), mix(base, [0, 6, 14], 0.3)];
      // the body runs into the color of the next row, so the rows do not show as steps
      const nextU = Math.min(1, (j + 1) / (n - 1));
      const into = winter
        ? mix(SNOW_FAR, SNOW_NEAR, Math.pow(nextU, 0.8))
        : mix(rgb(COLORS.grassFar), rgb(COLORS.grassNear), Math.pow(nextU, 0.75));
      const body = c.createLinearGradient(0, up, 0, up + bodyH);
      body.addColorStop(0, css(winter ? base : mix(base, [0, 6, 14], 0.1)));
      body.addColorStop(1, css(winter ? into : mix(into, [0, 6, 14], 0.1)));
      c.fillStyle = body;
      c.fillRect(0, up - 1, width, bodyH + 2);
      const spacing = 2 + 0.014 * per;
      const count = Math.round((1.5 * width) / spacing);
      const paths = tones.map(() => new Path2D());
      const bw0 = clamp(0.0085 * per, 0.5, 5.5) * (winter ? 0.6 : 1);
      for (let i = 0; i < count; i++) {
        const x = rng() * width;
        let h = mean * per * (0.55 + 0.75 * rng());
        if (winter && rng() < 0.35) h *= 0.45;
        const lean = (rng() - 0.5) * 0.5 * h;
        const bw = bw0 * (0.7 + 0.6 * rng());
        const path = paths[Math.floor(rng() * 3)];
        const reach = Math.abs(lean) + bw + 2;
        for (const shift of [0, -width, width]) {
          const px = x + shift;
          if (px < -reach || px > width + reach) continue;
          path.moveTo(px - bw, up + 2);
          path.quadraticCurveTo(px + lean * 0.3 - bw * 0.6, up - h * 0.55, px + lean, up - h);
          path.quadraticCurveTo(px + lean * 0.3 + bw * 0.6, up - h * 0.55, px + bw, up + 2);
        }
      }
      tones.forEach((tone, k) => {
        c.fillStyle = css(tone);
        c.fill(paths[k]);
      });
      const seeds = tall ? this.seeds(rng, width, per, base, winter) : [];
      return { canvas, d, per, up, width, height: up + bodyH, foot, seeds, sd: Math.min(this.dpr, 1.5) };
    });
  }

  /**
   * Timothy heads and umbels of Queen Anne's lace that stand above the blades, each on a small
   * canvas of its own: `{ x, canvas, w, h, ox }`, `x` along the strip and `ox` the foot in the sprite.
   */
  seeds(rng, width, per, base, winter) {
    const stem = css(winter ? mix(base, [0, 6, 14], 0.15) : mix(base, [70, 96, 100], 0.35));
    const out = [];
    const sprite = (w, h, draw) => {
      const { canvas, c } = this.layer(w, h);
      c.strokeStyle = stem;
      c.fillStyle = stem;
      c.lineCap = "round";
      draw(c);
      return canvas;
    };
    const heads = Math.max(2, Math.round(width / (0.5 * per)));
    for (let i = 0; i < heads; i++) {
      const h = Math.ceil((0.55 + 0.45 * rng()) * per * (winter ? 0.7 : 1));
      const lean = (rng() - 0.5) * 0.06 * h;
      const pad = Math.ceil(Math.abs(lean) + 0.03 * per + 4);
      const w = 2 * pad;
      const ox = pad - lean / 2;
      const x = rng() * width;
      const top = Math.ceil(0.1 * per);
      const canvas = sprite(w, h + top, (c) => {
        c.lineWidth = Math.max(1, 0.005 * per);
        c.beginPath();
        c.moveTo(ox, h + top);
        c.quadraticCurveTo(ox + lean * 0.2, top + h * 0.5, ox + lean, top);
        c.stroke();
        if (!winter) {
          c.beginPath();
          c.ellipse(ox + lean, top - 0.03 * per, 0.011 * per, 0.05 * per, lean / h, 0, Math.PI * 2);
          c.fill();
        }
      });
      out.push({ x, canvas, w, h: h + top, ox });
    }
    if (winter) return out;
    const umbels = 1 + Math.floor(rng() * 2);
    for (let i = 0; i < umbels; i++) {
      const h = Math.ceil((0.72 + 0.2 * rng()) * per);
      const r = 0.045 * per;
      const pad = Math.ceil(r + 4);
      const w = 2 * pad;
      const top = Math.ceil(r);
      const x = rng() * width;
      const canvas = sprite(w, h + top, (c) => {
        c.lineWidth = Math.max(1, 0.004 * per);
        c.beginPath();
        c.moveTo(pad, h + top);
        c.quadraticCurveTo(pad - 0.02 * per, top + h * 0.5, pad, top);
        c.stroke();
        // a flat head of many small flowers: a faint disc, with the flowers as dots on it
        c.fillStyle = css([150, 160, 188], 0.34);
        c.beginPath();
        c.ellipse(pad, top - r * 0.1, r, r * 0.34, 0, 0, Math.PI * 2);
        c.fill();
        c.fillStyle = css([196, 202, 222], 0.5);
        for (let k = 0; k < 26; k++) {
          const a = rng() * Math.PI * 2;
          const m = Math.sqrt(rng());
          c.beginPath();
          c.arc(pad + Math.cos(a) * r * m, top - r * 0.1 + Math.sin(a) * r * 0.34 * m, Math.max(0.9, 0.009 * per), 0, Math.PI * 2);
          c.fill();
        }
      });
      out.push({ x, canvas, w, h: h + top, ox: pad });
    }
    return out;
  }

  /** One row of grass: moved sideways by the view, and swaying a little in the wind. */
  grassRow(c, cam, j, time, sway) {
    const strip = this.strips[j];
    const horizon = horizonOf(cam);
    const foot = horizon + strip.per - cam.lift;
    const x0 = (((cam.w / 2 - cam.x * strip.per) % strip.width) + strip.width) % strip.width;
    // The wind moves the blades a few pixels sideways, a row at a time, and not the body under
    // them: a straight blit costs far less than a sheared one.
    let shift = 0;
    if (sway) {
      const wave = Math.sin(time * 1.05 - j * 0.45) + 0.5 * Math.sin(time * 0.37 + 1.3 - j * 0.3);
      shift = 0.009 * strip.up * wave * (0.35 + j / (this.rows.length - 1));
    }
    const top = Math.round(foot) - strip.up;
    const sd = strip.sd;
    const bladesH = strip.up + 2;
    for (let k = -2; k <= 1; k++) {
      const x = Math.round(x0 + k * strip.width);
      if (x > cam.w + 12 || x + strip.width < -12) continue;
      c.drawImage(strip.canvas, 0, bladesH * sd, strip.width * sd, (strip.height - bladesH) * sd, x, top + bladesH, strip.width, strip.height - bladesH);
      for (const seed of strip.seeds) {
        const sx = x + seed.x - seed.ox + shift * 1.4;
        if (sx > cam.w || sx + seed.w < 0) continue;
        c.drawImage(seed.canvas, Math.round(sx), Math.round(foot + 2 - seed.h), seed.w, seed.h);
      }
      c.drawImage(strip.canvas, 0, 0, strip.width * sd, bladesH * sd, Math.round(x + shift), top, strip.width, bladesH);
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
    if (light.on || (this.visitorShown && !still)) {
      const p = project(cam, light.x, light.d, light.h);
      if (light.on) {
        const grow = Math.min(1, (world.time - light.since) / 0.08 + 0.2);
        out.push({ ...p, d: light.d, size: 34 * grow, color: COLORS.visitor, b: 1 });
      } else {
        out.push({ ...p, d: light.d, dot: true, color: COLORS.visitor, b: 0.28 });
      }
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
      c.globalAlpha = 0.3 * (1 - (k + 0.5) * 0.25);
      c.stroke(path);
    });
    c.globalAlpha = 1;
  }

  drawEntry(c, cam, l, again) {
    if (l.glow) {
      if (!again) this.glowLine(c, cam, l);
    } else if (l.dot) {
      if (again) return;
      c.fillStyle = l.color;
      c.globalAlpha = l.b;
      c.beginPath();
      c.arc(l.x, l.y, 3, 0, Math.PI * 2);
      c.fill();
      c.globalAlpha = 1;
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
    c.globalAlpha = alpha * 0.85;
    c.fillStyle = color;
    c.beginPath();
    if (run.length === 1) {
      c.arc(run[0].x, run[0].y, run[0].w, 0, Math.PI * 2);
    } else {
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
    }
    c.fill();
    if (run.length > 1) {
      c.globalAlpha = alpha * 0.6;
      c.strokeStyle = core;
      c.lineWidth = 1;
      c.lineJoin = "round";
      c.beginPath();
      c.moveTo(run[0].x, run[0].y);
      for (const p of run) c.lineTo(p.x, p.y);
      c.stroke();
    }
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
