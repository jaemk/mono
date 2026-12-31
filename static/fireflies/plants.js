// The plants of the meadow, each drawn once on a canvas of its own: the wood behind it (oaks and
// maples, white pines, and bare branches in winter), and the grass with its seed heads and umbels.

import { mulberry32 } from "./random.js";

export const rgb = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
export const mix = (a, b, t) => a.map((v, i) => Math.round(v + (b[i] - v) * t));
export const css = (c, a = 1) => `rgba(${c[0]},${c[1]},${c[2]},${a})`;
export const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

export const hash = (n) => {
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

const dot = (c, x, y, r) => {
  c.moveTo(x + r, y);
  c.arc(x, y, r, 0, Math.PI * 2);
};

/** A crown of leaves: a body, clumps of leaves around it, a loose edge, and some light on top. */
function crown(c, x, y, rx, ry, rng, dark, light) {
  const lobes = [rng() * 6.3, rng() * 6.3, rng() * 6.3];
  const edge = (a) => 1 + 0.13 * Math.sin(2 * a + lobes[0]) + 0.1 * Math.sin(3 * a + lobes[1]) + 0.07 * Math.sin(5 * a + lobes[2]);
  c.fillStyle = dark;
  c.beginPath();
  for (let k = 0; k <= 28; k++) {
    const a = (k / 28) * Math.PI * 2;
    const e = edge(a) * 0.88;
    c.lineTo(x + Math.cos(a) * rx * e, y + Math.sin(a) * ry * e);
  }
  c.fill();
  const clumps = [];
  c.beginPath();
  for (let k = 0; k < 44; k++) {
    // the half that is seen against the sky gets most of them
    const a = -Math.PI * (rng() * 1.3 - 0.15);
    const e = edge(a) * (0.74 + 0.22 * rng());
    const one = { x: x + Math.cos(a) * rx * e, y: y + Math.sin(a) * ry * e, r: Math.max(1.3, rx * (0.05 + 0.1 * rng())) };
    clumps.push(one);
    dot(c, one.x, one.y, one.r);
  }
  for (let k = 0; k < 90; k++) {
    const a = -Math.PI * (rng() * 1.2 - 0.1);
    const e = edge(a) * (0.92 + 0.12 * rng());
    dot(c, x + Math.cos(a) * rx * e, y + Math.sin(a) * ry * e, 0.5 + 0.018 * rx * rng());
  }
  c.fill();
  c.fillStyle = light;
  c.beginPath();
  for (const one of clumps) {
    const up = (y - one.y) / ry;
    if (up < 0.15) continue;
    for (let k = 0; k < 4; k++) {
      dot(c, one.x + (rng() - 0.6) * one.r * 1.2, one.y + (rng() - 0.8) * one.r, one.r * (0.14 + 0.26 * rng()) * (0.6 + up * 0.6));
    }
  }
  c.fill();
}

/**
 * A white pine: a bare trunk low down, and plumes of needles on branches that are almost level,
 * longer on one side than the other, with the sky between them.
 */
function pine(c, x, base, height, rng, color) {
  c.fillStyle = color;
  c.strokeStyle = color;
  const top = base - height;
  const lean = (rng() - 0.5) * 0.05 * height;
  c.beginPath();
  c.moveTo(x + lean - 0.4, top);
  c.lineTo(x + lean + 0.4, top);
  c.lineTo(x + 0.014 * height, base);
  c.lineTo(x - 0.014 * height, base);
  c.fill();
  const long = (t) => height * (0.02 + 0.2 * Math.pow(t, 0.7) * (1 - 0.35 * t));
  c.beginPath();
  // the leader and the first whorls make a narrow tip
  for (let k = 0; k < 7; k++) {
    const s = k / 6;
    const r = Math.max(0.7, height * (0.004 + 0.011 * s));
    c.moveTo(x + lean + r, top + s * 0.09 * height);
    c.ellipse(x + lean, top + s * 0.09 * height, r, r * 1.5, 0, 0, Math.PI * 2);
  }
  const windward = rng() < 0.5 ? -1 : 1;
  for (const side of [-1, 1]) {
    let t = 0.07 + 0.05 * rng();
    while (t < 1) {
      const reach = long(t) * (0.45 + 0.75 * rng()) * (side === windward ? 1.15 : 0.85);
      const y = top + t * 0.78 * height;
      const at = x + lean * (1 - t);
      const rise = reach * (0.05 + 0.3 * rng());
      const thick = Math.max(0.75, 0.0115 * height * (0.7 + 0.6 * rng()));
      const plumes = Math.max(3, Math.round(reach / (thick * 0.9)));
      for (let i = 0; i <= plumes; i++) {
        const q = i / plumes;
        const r = thick * (0.65 + 0.7 * rng()) * (q > 0.85 ? 0.6 : 1) * (q < 0.25 ? 0.6 : 1);
        const px = at + side * reach * q;
        const py = y - rise * q * q + (rng() - 0.6) * thick * 0.9;
        c.moveTo(px + r * 1.5, py);
        c.ellipse(px, py, r * 1.5, r * 0.85, 0, 0, Math.PI * 2);
      }
      t += 0.035 + 0.06 * rng();
    }
  }
  c.fill();
}

/** An oak or maple without leaves: branches that fork `levels` times. */
function bare(c, x, base, height, rng, levels = 6) {
  const paths = Array.from({ length: levels + 1 }, () => new Path2D());
  const grow = (px, py, angle, long, level) => {
    const nx = px + Math.cos(angle) * long;
    const ny = py + Math.sin(angle) * long;
    paths[level].moveTo(px, py);
    paths[level].lineTo(nx, ny);
    if (level === levels) return;
    const forks = level > 0 && rng() < 0.35 ? 3 : 2;
    for (let k = 0; k < forks; k++) {
      const side = forks === 3 ? k - 1 : k * 2 - 1;
      const next = angle + side * (0.2 + 0.32 * rng()) + (rng() - 0.5) * 0.2;
      // a branch at the side bends back up toward the light
      grow(nx, ny, next + (-Math.PI / 2 - next) * 0.12, long * (0.6 + 0.26 * rng()), level + 1);
    }
  };
  grow(x, base, -Math.PI / 2 + (rng() - 0.5) * 0.14, height * 0.27, 0);
  c.lineCap = "round";
  paths.forEach((path, level) => {
    c.lineWidth = Math.max(0.5, 0.026 * height * Math.pow(0.6, level));
    c.stroke(path);
  });
}

/**
 * One line of trees `wide` meters across from `from`, with `per` pixels to a meter: `{ canvas,
 * width, height }`, its foot at the bottom. `layer` makes a canvas, `offset` picks other trees, and
 * `scale` is how tall they are drawn.
 */
export function treeLine(layer, { from, wide, per, offset, color, scale, winter }) {
  const width = Math.ceil(wide * per);
  const rng = mulberry32(offset * 31 + 7);
  const unit = per * scale;
  const dark = css(color);
  const light = css(mix(color, [120, 140, 176], 0.1));
  const trees = [];
  for (let x = from - 2; x < from + wide + 2; x += 1.5 + 1.5 * rng()) {
    const height = treeHeight(x + offset) * unit * (0.9 + 0.2 * rng());
    trees.push({ x: (x - from) * per, height, r: Math.max(6, height * (0.27 + 0.13 * rng())) });
  }
  const pines = [];
  for (let x = from + 5 * rng(); x < from + wide; x += (rng() < 0.3 ? 2.5 : 8) + 9 * rng()) {
    pines.push({ x: (x - from) * per, height: (treeHeight(x + offset) * 1.05 + 3 + 3.5 * rng()) * unit });
  }
  const top = Math.max(...trees.map((t) => t.height * 1.15), ...pines.map((p) => p.height)) + 6;
  const height = Math.ceil(top);
  const { canvas, c } = layer(width, height);
  // the undergrowth at the edge of the wood
  c.strokeStyle = dark;
  if (winter) {
    for (let px = 0; px < width; px += 0.32 * per * (0.5 + rng())) bare(c, px, height, (0.9 + 1.7 * rng()) * unit, rng, 4);
  } else {
    c.fillStyle = dark;
    c.beginPath();
    c.moveTo(0, height);
    for (let px = 0; px <= width + 4; px += 4) {
      const x = from + px / per + offset;
      const low = (1.1 + 0.8 * noise(x * 2.1, 3) + 0.7 * noise(x * 7, 9)) * unit;
      c.lineTo(px, height - Math.max(low, treeHeight(x) * unit * 0.62));
    }
    c.lineTo(width + 4, height);
    c.fill();
  }
  // the tall ones are behind the short ones
  trees.sort((a, b) => b.height - a.height);
  const half = Math.floor(trees.length * 0.55);
  trees.forEach((tree, i) => {
    if (i === half) for (const one of pines) pine(c, one.x, height, one.height, rng, dark);
    c.strokeStyle = dark;
    if (winter) bare(c, tree.x, height, tree.height * 1.05, rng);
    else crown(c, tree.x, height - tree.height + tree.r, tree.r * 1.08, tree.r, rng, dark, light);
  });
  // the tops catch what is left of the light
  c.globalCompositeOperation = "source-atop";
  const lit = c.createLinearGradient(0, 0, 0, height);
  lit.addColorStop(0, "rgba(130,150,190,0.12)");
  lit.addColorStop(0.55, "rgba(130,150,190,0.03)");
  lit.addColorStop(1, "rgba(130,150,190,0)");
  c.fillStyle = lit;
  c.fillRect(0, 0, width, height);
  c.globalCompositeOperation = "source-over";
  return { canvas, per, width, height };
}

/** Adds a blade to a path: wide at the foot, bent toward its tip. */
function blade(path, x, y, h, lean, half) {
  path.moveTo(x - half, y);
  path.quadraticCurveTo(x + lean * 0.12 - half * 0.7, y - h * 0.68, x + lean, y - h);
  path.quadraticCurveTo(x + lean * 0.12 + half * 0.7, y - h * 0.62, x + half, y);
}

/** A timothy head: a thin, rough spike. */
function spike(c, x, y, per, angle) {
  const long = 0.045 * per;
  c.beginPath();
  for (let k = 0; k <= 12; k++) {
    const s = k / 12 - 0.5;
    dot(c, x + Math.sin(angle) * long * 2 * -s, y + Math.cos(angle) * long * 2 * s, Math.max(0.7, 0.0068 * per * (1 - 1.5 * s * s) * (k % 2 ? 0.88 : 1)));
  }
  c.fill();
}

/** A loose head of redtop: thin branches in whorls up the stem, with small seeds along them. */
function panicle(c, x, y, per, angle, rng) {
  const long = (0.1 + 0.06 * rng()) * per;
  const wide = (0.02 + 0.014 * rng()) * per;
  const seeds = [];
  c.lineWidth = Math.max(0.4, 0.0011 * per);
  c.beginPath();
  for (let k = 0; k < 7; k++) {
    const s = (k + 0.4 * rng()) / 7;
    const fx = x - Math.sin(angle) * s * long;
    const fy = y + s * long;
    // widest a third of the way up from the lowest whorl
    const shape = Math.sin(Math.PI * Math.min(1, 0.1 + 0.8 * s));
    for (let i = 0; i < 5; i++) {
      const out = (rng() * 2 - 1) * wide * shape * 1.25;
      const rise = (0.022 + 0.028 * rng()) * per * (0.6 + 0.6 * shape);
      const ex = fx + out;
      const ey = fy - rise;
      c.moveTo(fx, fy);
      c.quadraticCurveTo(fx + out * 0.25, fy - rise * 0.7, ex, ey);
      for (let q = 0; q < 4; q++) {
        const m = 0.5 + 0.5 * rng();
        seeds.push([fx + out * m * m + (rng() - 0.5) * 0.006 * per, fy - rise * m + (rng() - 0.5) * 0.006 * per]);
      }
    }
  }
  c.stroke();
  c.beginPath();
  for (const [sx, sy] of seeds) dot(c, sx, sy, Math.max(0.42, 0.0017 * per));
  c.fill();
}

/** Queen Anne's lace from the side: rays from one point to small heads on a flat dome. */
function umbel(c, x, y, per, rng, stem, flower) {
  const r = 0.043 * per * (0.75 + 0.4 * rng());
  const from = y + r * 0.72;
  const rays = 13;
  const heads = [];
  c.strokeStyle = stem;
  c.lineWidth = Math.max(0.5, 0.0016 * per);
  c.beginPath();
  for (let k = 0; k < rays; k++) {
    const s = (k / (rays - 1)) * 2 - 1;
    const hx = x + s * r * (0.95 + 0.1 * rng());
    const hy = y - r * 0.2 * (1 - s * s) + r * 0.07 * (rng() - 0.5) + r * 0.05;
    heads.push([hx, hy]);
    c.moveTo(x, from);
    c.quadraticCurveTo(x + (hx - x) * 0.5, from - (from - hy) * 0.35, hx, hy);
  }
  c.stroke();
  c.fillStyle = flower;
  c.beginPath();
  for (const [hx, hy] of heads) {
    for (let k = 0; k < 7; k++) {
      dot(c, hx + (rng() - 0.5) * r * 0.2, hy + (rng() - 0.6) * r * 0.1, Math.max(0.5, r * (0.02 + 0.018 * rng())));
    }
  }
  c.fill();
}

/** How high the tallest plant can stand above the foot of its row, in meters, and its head on top of it. */
const TALLEST = 0.92;
const HEAD = 0.07;

/**
 * What stands above the blades of a near row: timothy, redtop, and here and there Queen Anne's lace,
 * from a foot at `y`. One that reaches over an end of the row is drawn at the other end as well.
 */
function tallPlants(c, { width, per, y, seed, tones, winter }) {
  const color = winter ? tones.tip : mix(tones.tip, [112, 128, 132], 0.22);
  // the stems go down into the dark between the blades
  const stem = c.createLinearGradient(0, y - 0.55 * per, 0, y);
  stem.addColorStop(0, css(color));
  stem.addColorStop(1, css(winter ? color : tones.foot));
  const flower = css(mix(tones.tip, [206, 212, 230], 0.62), 0.85);
  const lots = mulberry32(seed);
  const stalks = Math.max(4, Math.round(width / (0.2 * per)));
  const umbels = winter ? 0 : Math.round(width / (2.6 * per) + lots() * 0.7);
  for (let i = 0; i < stalks + umbels; i++) {
    const x = lots() * width;
    for (const shift of [0, -width, width]) {
      if (x + shift < -0.12 * per || x + shift > width + 0.12 * per) continue;
      const rng = mulberry32(seed + 101 * (i + 1));
      const h = (i < stalks ? 0.5 + 0.42 * rng() : 0.62 + 0.24 * rng()) * per * (winter ? 0.62 : 1);
      const lean = (rng() - 0.5) * 0.12 * h;
      const angle = Math.atan2(lean * 1.7, h);
      const foot = x + shift;
      c.strokeStyle = stem;
      c.fillStyle = stem;
      c.lineCap = "round";
      c.lineWidth = Math.max(0.7, 0.0032 * per);
      c.beginPath();
      c.moveTo(foot, y);
      c.quadraticCurveTo(foot + lean * 0.1, y - h * 0.55, foot + lean, y - h);
      c.stroke();
      if (i >= stalks) umbel(c, foot + lean, y - h - 0.031 * per, per, rng, stem, flower);
      else if (rng() < 0.6) panicle(c, foot + lean, y - h, per, angle, rng);
      else spike(c, foot + lean, y - h, per, angle);
    }
  }
}

/**
 * One row of grass that repeats every `width` pixels: `{ canvas, up, height }`, the foot `up` pixels
 * from the top. `u` is 0 for the row farthest away and 1 for the nearest, `gap` the pixels down to
 * the foot of the next row, `tones` the colors `{ tip, foot, next }`, and with `tall` other plants
 * stand between the blades.
 */
export function grassStrip(layer, { width, per, u, gap, seed, tones, winter, tall }) {
  const rng = mulberry32(seed);
  const mean = (winter ? 0.07 + 0.2 * Math.pow(u, 1.3) : 0.14 + 0.35 * Math.pow(u, 1.3)) * per;
  const up = Math.ceil(Math.max(mean * 1.55, tall ? (TALLEST * (winter ? 0.62 : 1) + HEAD) * per : 0)) + 6;
  const height = up + Math.ceil(gap) + 2;
  const { canvas, c } = layer(width, height);
  // The ground under the blades comes up between them little by little, so that a row has no edge.
  const ground = c.createLinearGradient(0, 0, 0, height);
  const at = (y) => clamp(y / height, 0, 1);
  ground.addColorStop(at(up - mean * (winter ? 0.15 : 0.75)), css(tones.foot, 0));
  ground.addColorStop(at(up - mean * (winter ? 0 : 0.2)), css(tones.foot, winter ? 1 : 0.8));
  ground.addColorStop(at(up + 2), css(tones.foot));
  ground.addColorStop(1, css(tones.next));
  c.fillStyle = ground;
  c.fillRect(0, 0, width, height);
  if (tall) tallPlants(c, { width, per, y: up + 2, seed: seed + 5, tones, winter });
  const paths = [new Path2D(), new Path2D(), new Path2D()];
  const count = Math.round(((winter ? 1.1 : 2) * width) / (1.9 + 0.0125 * per));
  const thick = clamp(0.0062 * per, 0.45, 3.4) * (winter ? 0.6 : 1);
  for (let i = 0; i < count; i++) {
    const x = rng() * width;
    const y = winter ? up + rng() * rng() * gap * 0.8 : up + 2;
    let h = mean * (0.5 + 0.85 * rng());
    if (winter && rng() < 0.4) h *= 0.4;
    const lean = (rng() + rng() - 1) * 0.62 * h;
    const half = thick * (0.6 + 0.7 * rng());
    const reach = Math.abs(lean) + half + 2;
    const path = paths[Math.floor(rng() * paths.length)];
    for (const shift of [0, -width, width]) {
      if (x + shift > -reach && x + shift < width + reach) blade(path, x + shift, y, h, lean, half);
    }
  }
  paths.forEach((path, k) => {
    if (winter) {
      c.fillStyle = css([tones.tip, mix(tones.tip, [104, 94, 86], 0.4), mix(tones.tip, [56, 60, 82], 0.4)][k]);
    } else {
      // darker toward the foot, where little light gets
      const tip = [tones.tip, mix(tones.tip, tones.foot, 0.4), mix(tones.tip, tones.foot, 0.75)][k];
      const fill = c.createLinearGradient(0, up - mean * 1.35, 0, up);
      fill.addColorStop(0, css(tip));
      fill.addColorStop(0.5, css(mix(tip, tones.foot, 0.4)));
      fill.addColorStop(1, css(tones.foot));
      c.fillStyle = fill;
    }
    c.fill(path);
  });
  return { canvas, up, height };
}
