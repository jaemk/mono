// The scene: a cut through the stream from the side, drawn on a canvas in flat inks like a park
// poster. The pool is at the left, the pond above it at the right, the dam and the fish ladder
// between them. Everything is a function of the state given to `draw` (HERRING-10, HERRING-11).

import { MAX_POND, MAX_WAITING, SHOAL_DEPTH, atLadder, hash, holdBack, inPondAt, random, shoalOf, swimmer, waitingAt } from "./fish.js";
import { moonPhase, sun, trees } from "./season.js";

export const W = 1600;
export const H = 800;

const INK = {
  water: "#2f6f73",
  deep: "#1f5257",
  foam: "#eef2ea",
  barn: "#8f2f27",
  stone: "#7c8078",
  green: "#8fae5b",
  rust: "#b5652a",
  winter: "#c9d3d6",
  ochre: "#d09a3a",
  dark: "#2c3a38",
  bark: "#4a4540",
  summer: "#5c8a47",
};

const hexRgb = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
export function mix(a, b, t) {
  const [r1, g1, b1] = hexRgb(a);
  const [r2, g2, b2] = hexRgb(b);
  const k = Math.min(1, Math.max(0, t));
  const c = (x, y) => Math.round(x + (y - x) * k);
  return `rgb(${c(r1, r2)},${c(g1, g2)},${c(b1, b2)})`;
}
// mix() gives rgb() strings; this turns one back into hex for further mixing.
const toHex = (rgb) =>
  "#" +
  rgb
    .match(/\d+/g)
    .map((n) => Number(n).toString(16).padStart(2, "0"))
    .join("");
const mixHex = (a, b, t) => toHex(mix(a, b, t));
const ramp = (x, a, b) => Math.min(1, Math.max(0, (x - a) / (b - a)));

/** Where the water stands, from the flow of the stream in cubic feet a second: 0 for a trickle, 1 for high water. */
export const high = (q) => ramp(Math.log(Math.max(q, 0) + 1), Math.log(3), Math.log(161));

const REF_POOL = 540;
const REF_POND = 360;
const DAM_X = 790;
const POOL_RISE = 46;
const POND_RISE = 12;
/** The trees are planted this far beyond both edges, so that they are the same ones at every width. */
const FOREST = 1600;
/** Where the heron stands, in the shallows left of the ladder's foot. */
const HERON_X = 312;
/** The opening in the dam that the ladder ends at, in units under the level of the pond. */
const GATE = 38;
/** The ladder is drawn this much thicker than a plain channel. */
const THICK = 1.5;

/** The bed of the pool and of the pond at x: the pool is shallower to the left, the pond deepest at x 1150. */
export const poolBed = (x) => 728 + 16 * ramp(x, 0, DAM_X);
export const pondBed = (x) => {
  const d = x < 1150 ? (1150 - x) / 290 : Math.min(1, (x - 1150) / 450);
  return 578 - 58 * Math.min(1, d) ** 2;
};

/** The geometry of the ladder, ramp, and board for the water at `fl` (0 to 1). */
export function geometry(fl) {
  const pool = REF_POOL - POOL_RISE * fl;
  const pond = REF_POND - POND_RISE * fl;
  const foot = { x: 390, y: pool + 10 };
  const top = { x: DAM_X + 4, y: pond + 8 };
  const dx = top.x - foot.x;
  const dy = top.y - foot.y;
  const len = Math.hypot(dx, dy);
  const dir = { x: dx / len, y: dy / len };
  // The normal points down and right, away from the water above the ladder.
  const norm = { x: -dir.y, y: dir.x };
  return { pool, pond, foot, top, len, dir, norm, angle: Math.atan2(dy, dx) };
}

const along = (g, u, off = 0) => ({
  x: g.foot.x + g.dir.x * g.len * u + g.norm.x * off,
  y: g.foot.y + g.dir.y * g.len * u + g.norm.y * off,
});

/** Where each tappable thing is, in scene units. Used for tapping. */
export function targets(fl) {
  const g = geometry(fl);
  return { g, mill: { x0: 900, x1: 1200, y0: 150, y1: 330 } };
}

function polygon(ctx, points) {
  ctx.beginPath();
  points.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
  ctx.closePath();
}

// ---------------------------------------------------------------------------
// The fish
// ---------------------------------------------------------------------------

const SPRITES = new Map();

/** The picture of a herring that is at least `px` pixels long. Hundreds are drawn in a frame, so each size is painted once. */
function sprite(px) {
  const size = Math.max(16, Math.ceil(px / 8) * 8);
  let picture = SPRITES.get(size);
  if (!picture) {
    picture = document.createElement("canvas");
    picture.width = Math.ceil(size * 1.1);
    picture.height = Math.ceil(size * 0.5);
    const ctx = picture.getContext("2d");
    ctx.translate(picture.width / 2, picture.height / 2);
    ctx.scale(size, size);
    paintFish(ctx);
    SPRITES.set(size, picture);
  }
  return { picture, size };
}

/** A herring of length `len` with its middle at (x, y). `flip` is -1 when it swims to the left. */
function drawFish(ctx, x, y, angle, len, flip = 1, alpha = 1) {
  const m = ctx.getTransform();
  const { picture, size } = sprite(len * m.a);
  const w = (picture.width * len) / size;
  const h = (picture.height * len) / size;
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(angle);
  ctx.scale(flip, 1);
  ctx.globalAlpha = alpha;
  ctx.drawImage(picture, -w / 2, -h / 2, w, h);
  ctx.restore();
}

/**
 * Paints a herring of length 1, head to the right, with its middle at the origin: silver, a
 * blue-green back, a dark spot behind the gill, a forked tail, and a saw edge along the belly.
 */
function paintFish(ctx) {
  const body = new Path2D();
  body.moveTo(0.5, 0.005);
  body.bezierCurveTo(0.34, -0.15, -0.08, -0.175, -0.34, -0.055);
  body.lineTo(-0.38, -0.025);
  body.lineTo(-0.5, -0.13);
  body.lineTo(-0.445, 0.005);
  body.lineTo(-0.5, 0.135);
  body.lineTo(-0.38, 0.03);
  // the belly, with a saw edge
  const teeth = 9;
  for (let i = 0; i <= teeth; i++) {
    const x1 = -0.34 + (0.78 * i) / teeth;
    const base = 0.03 + 0.125 * Math.sin((Math.PI * (x1 + 0.4)) / 0.98) ** 0.7;
    body.lineTo(x1, base + (i % 2 ? 0.014 : 0));
  }
  body.closePath();
  ctx.fillStyle = "#dfe8e7";
  ctx.fill(body);
  ctx.save();
  ctx.clip(body);
  ctx.fillStyle = "#3a7a82";
  ctx.fillRect(-0.6, -0.3, 1.2, 0.255);
  ctx.fillStyle = "#6fa0a6";
  ctx.fillRect(-0.6, -0.05, 1.2, 0.03);
  ctx.restore();
  // dorsal fin
  ctx.fillStyle = "#2f666d";
  polygon(ctx, [
    [0.02, -0.16],
    [-0.12, -0.215],
    [-0.16, -0.14],
  ]);
  ctx.fill();
  ctx.fillStyle = "#1d3a40";
  ctx.beginPath();
  ctx.arc(0.21, -0.012, 0.027, 0, 6.3);
  ctx.fill();
  ctx.strokeStyle = "#8aa6a8";
  ctx.lineWidth = 0.008;
  ctx.beginPath();
  ctx.moveTo(0.26, -0.1);
  ctx.quadraticCurveTo(0.29, -0.02, 0.26, 0.07);
  ctx.stroke();
  ctx.fillStyle = "#14282c";
  ctx.beginPath();
  ctx.arc(0.4, -0.035, 0.016, 0, 6.3);
  ctx.fill();
}

// ---------------------------------------------------------------------------
// Sky
// ---------------------------------------------------------------------------

const NIGHT_SKY = ["#0f2630", "#143039", "#1b3c46", "#24505a"];

function skyBands(sinAlt, trees_, cloud) {
  const leafy = Math.max(trees_.leaf, trees_.bloom * 0.7);
  let day = mixHex(INK.winter, "#a9d0d6", leafy);
  day = mixHex(day, "#d8cfbd", trees_.turned * 0.7 * ramp(trees_.leaf, 0.1, 0.5));
  day = mixHex(day, "#b9c2c4", cloud * 0.5);
  const dl = ramp(sinAlt, -0.12, 0.1);
  const dusk = Math.max(0, 1 - Math.abs(sinAlt + 0.02) / 0.16);
  return [0, 1, 2, 3].map((i) => {
    const dayBand = mixHex(day, "#ffffff", i * 0.08);
    let c = mixHex(NIGHT_SKY[i], dayBand, dl);
    if (i >= 2) c = mixHex(c, i === 3 ? "#f0c98d" : "#e0a15f", dusk * 0.8);
    else c = mixHex(c, "#6b8f9a", dusk * 0.4);
    return c;
  });
}

/** How high the sun or the moon is drawn for the sine of its height: at the hills when it rises, under the top edge in June. */
export const skyY = (sin) => 365 - 290 * Math.sin((Math.PI / 2) * Math.min(1, sin / 0.93));

function drawSky(ctx, ext, s) {
  const bands = skyBands(s.sun.sin, s.trees, s.cloud);
  const ys = [0, 90, 190, 270, 400];
  for (let i = 0; i < 4; i++) {
    ctx.fillStyle = bands[i];
    // each band runs a unit into the next, so no seam of the canvas's background shows between them
    ctx.fillRect(-ext, ys[i], W + 2 * ext, ys[i + 1] - ys[i] + 1);
  }
  const dl = ramp(s.sun.sin, -0.12, 0.1);
  if (dl < 0.8) {
    const r = random(7);
    ctx.fillStyle = INK.foam;
    for (let i = 0; i < 70; i++) {
      const x = -300 + r() * (W + 600);
      const y = r() * 250;
      ctx.globalAlpha = (1 - dl) * (0.35 + r() * 0.65) * (1 - s.cloud * 0.8);
      ctx.fillRect(x, y, r() < 0.2 ? 3 : 2, r() < 0.2 ? 3 : 2);
    }
    ctx.globalAlpha = 1;
  }
  // the sun
  if (s.sun.sin > -0.06) {
    const x = 800 + (s.sun.hour / Math.PI) * 1700;
    const y = skyY(s.sun.sin);
    const low = ramp(s.sun.sin, 0.1, 0.0);
    const warm = mixHex("#fff3c7", "#f2a65a", low);
    ctx.fillStyle = warm;
    ctx.globalAlpha = 0.3 * (1 - s.cloud * 0.7);
    ctx.beginPath();
    ctx.arc(x, y, 62, 0, 6.3);
    ctx.fill();
    ctx.globalAlpha = 1 - s.cloud * 0.55;
    ctx.beginPath();
    ctx.arc(x, y, 36, 0, 6.3);
    ctx.fill();
    ctx.globalAlpha = 1;
  }
  // the moon, which is above the horizon about half of the time
  const phase = moonPhase(s.ms);
  const moonHour = s.sun.hour - phase * 2 * Math.PI;
  const lat = (41.52 * Math.PI) / 180;
  const moonSin = Math.sin(lat) * 0.1 + Math.cos(lat) * 0.995 * Math.cos(moonHour);
  if (moonSin > 0.04 && dl < 0.9) {
    const x = 800 + (Math.atan2(Math.sin(moonHour), Math.cos(moonHour)) / Math.PI) * 1700;
    const y = skyY(moonSin);
    const r = 26;
    ctx.globalAlpha = (1 - dl) * (1 - s.cloud * 0.6);
    ctx.fillStyle = "#e9eee4";
    const k = Math.cos(2 * Math.PI * phase);
    const waxing = phase < 0.5;
    ctx.beginPath();
    ctx.arc(x, y, r, -Math.PI / 2, Math.PI / 2, !waxing);
    ctx.ellipse(x, y, Math.abs(k) * r, r, 0, Math.PI / 2, -Math.PI / 2, (k > 0) === waxing);
    ctx.fill();
    ctx.globalAlpha = (1 - dl) * 0.18;
    ctx.beginPath();
    ctx.arc(x, y, r, 0, 6.3);
    ctx.fill();
    ctx.globalAlpha = 1;
  }
}

function drawClouds(ctx, s) {
  if (s.cloud < 0.12) return;
  const r = random(3);
  const dl = ramp(s.sun.sin, -0.12, 0.1);
  const col = mixHex(mixHex("#2a3d46", "#e9efec", dl), "#aab4b6", s.cloud * 0.5);
  const n = Math.round(3 + s.cloud * 9);
  ctx.fillStyle = col;
  for (let i = 0; i < n; i++) {
    const w = 220 + r() * 260;
    const x = ((r() * (W + 600) + s.t * 5 * (0.5 + r())) % (W + 700)) - 400;
    const y = 40 + r() * 170;
    ctx.globalAlpha = 0.55 + s.cloud * 0.4;
    ctx.beginPath();
    ctx.ellipse(x, y, w / 2, 26, 0, 0, 6.3);
    ctx.ellipse(x - w * 0.18, y - 18, w * 0.25, 26, 0, 0, 6.3);
    ctx.ellipse(x + w * 0.16, y - 14, w * 0.3, 24, 0, 0, 6.3);
    ctx.fill();
  }
  ctx.globalAlpha = 1;
}

// ---------------------------------------------------------------------------
// The land: hills, trees, banks, and the mill house. Drawn once for a season and size.
// ---------------------------------------------------------------------------

const groundY = (x) => {
  const t = ramp(x, 760, 880);
  const smooth = t * t * (3 - 2 * t);
  // the pool bank stands above the highest water of the pool
  const left = REF_POOL - POOL_RISE - 22;
  return left + (REF_POND - 40 - left) * smooth;
};

function treeColors(tr) {
  const ground = mixHex(mixHex("#a9a58f", INK.green, tr.leaf), INK.ochre, tr.turned * 0.6 * ramp(tr.leaf, 0.1, 0.6));
  return ground;
}

function drawTree(ctx, x, base, h, seed, tr, kind) {
  const r = random(seed);
  const trunkW = 5 + h * 0.035;
  const lean = (r() - 0.5) * 0.1;
  const birch = kind === "birch";
  const shadbush = kind === "shad";
  ctx.save();
  ctx.translate(x, base);
  // trunk
  ctx.fillStyle = birch ? INK.foam : INK.bark;
  const top = h * (shadbush ? 0.5 : 0.62);
  polygon(ctx, [
    [-trunkW, 4],
    [-trunkW * 0.55 + lean * top, -top],
    [trunkW * 0.55 + lean * top, -top],
    [trunkW, 4],
  ]);
  ctx.fill();
  if (birch) {
    ctx.fillStyle = INK.dark;
    for (let i = 0; i < 6; i++) {
      ctx.fillRect(-trunkW * 0.9 + r() * trunkW, -top * (0.1 + r() * 0.8), trunkW * (0.5 + r() * 0.5), 2.5);
    }
  }
  // branches
  const tipX = lean * top;
  ctx.strokeStyle = birch ? "#6c6a62" : INK.bark;
  ctx.lineCap = "round";
  const branches = 9;
  const tips = [];
  for (let i = 0; i < branches; i++) {
    const a = -Math.PI / 2 + (i / (branches - 1) - 0.5) * (shadbush ? 2.3 : 2.0) + (r() - 0.5) * 0.25;
    const l = h * (0.22 + r() * 0.2) * (shadbush ? 0.8 : 1);
    const sx = tipX * (0.6 + r() * 0.4);
    const sy = -top * (0.55 + r() * 0.45);
    const ex = sx + Math.cos(a) * l;
    const ey = sy + Math.sin(a) * l;
    ctx.lineWidth = Math.max(1.2, trunkW * 0.45 * (1 - i * 0.04));
    ctx.beginPath();
    ctx.moveTo(sx, sy);
    ctx.lineTo(ex, ey);
    ctx.stroke();
    ctx.lineWidth = 1.2;
    for (let k = 0; k < 3; k++) {
      const a2 = a + (k - 1) * 0.6 + (r() - 0.5) * 0.3;
      const l2 = l * (0.35 + r() * 0.25);
      const x2 = ex + Math.cos(a2) * l2;
      const y2 = ey + Math.sin(a2) * l2;
      ctx.beginPath();
      ctx.moveTo(ex, ey);
      ctx.lineTo(x2, y2);
      ctx.stroke();
      tips.push([x2, y2]);
    }
    tips.push([ex, ey]);
  }
  // leaves, blossoms, and turned leaves sit on the tips
  const blobs = [];
  for (const [bx, by] of tips) blobs.push([bx, by, h * (0.1 + r() * 0.07)]);
  blobs.push([tipX, -top - h * 0.1, h * 0.17]);
  if (tr.leaf > 0.02) {
    for (const [bx, by, br] of blobs) {
      if (r() > tr.leaf + 0.05) continue;
      const turned = r() < tr.turned ? 1 : 0;
      const pick = r();
      let c;
      if (turned) c = pick < 0.4 ? INK.rust : pick < 0.75 ? INK.ochre : INK.barn;
      else c = mixHex(INK.green, INK.summer, ramp(tr.leaf, 0.35, 1) * (0.6 + pick * 0.4));
      ctx.fillStyle = c;
      ctx.beginPath();
      ctx.ellipse(bx, by, br * (0.6 + 0.4 * tr.leaf), br * 0.8 * (0.6 + 0.4 * tr.leaf), 0, 0, 6.3);
      ctx.fill();
    }
  }
  if (tr.bloom > 0.05 && (shadbush || kind === "tree") && (shadbush || r() < 0.3)) {
    ctx.fillStyle = INK.foam;
    for (const [bx, by, br] of blobs) {
      if (r() > tr.bloom) continue;
      ctx.globalAlpha = 0.9;
      for (let k = 0; k < 5; k++) {
        ctx.beginPath();
        ctx.arc(bx + (r() - 0.5) * br * 1.6, by + (r() - 0.5) * br * 1.2, 2.4 + r() * 2.4, 0, 6.3);
        ctx.fill();
      }
      ctx.globalAlpha = 1;
    }
  }
  ctx.restore();
}

function hills(ctx, ext, tr, seed, base, amp, color, step) {
  const r = random(seed);
  const pts = [];
  for (let x = -ext; x <= W + ext; x += step) pts.push([x, base - amp * (0.5 + 0.5 * Math.sin(x * 0.0041 + seed) + 0.25 * Math.sin(x * 0.011 + r()))]);
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.moveTo(-ext, 520);
  pts.forEach(([x, y]) => ctx.lineTo(x, y));
  ctx.lineTo(W + ext, 520);
  ctx.closePath();
  ctx.fill();
}

function millHouse(ctx) {
  const x0 = 900;
  const x1 = 1190;
  const base = groundY(1000) + 8;
  // foundation
  ctx.fillStyle = INK.stone;
  ctx.fillRect(x0 - 6, base - 22, x1 - x0 + 12, 30);
  ctx.fillStyle = "#6a6e68";
  const r = random(11);
  for (let i = 0; i < 24; i++) ctx.fillRect(x0 - 4 + r() * (x1 - x0), base - 20 + r() * 24, 14 + r() * 16, 3);
  // red clapboard walls
  const wallTop = base - 108;
  ctx.fillStyle = INK.barn;
  ctx.fillRect(x0, wallTop, x1 - x0, base - 22 - wallTop);
  ctx.strokeStyle = "#762720";
  ctx.lineWidth = 1.5;
  for (let y = wallTop + 8; y < base - 22; y += 9) {
    ctx.beginPath();
    ctx.moveTo(x0, y);
    ctx.lineTo(x1, y);
    ctx.stroke();
  }
  // gambrel roof
  const mid = (x0 + x1) / 2;
  const roof = [
    [x0 - 12, wallTop],
    [x0 + 34, wallTop - 52],
    [mid, wallTop - 78],
    [x1 - 34, wallTop - 52],
    [x1 + 12, wallTop],
  ];
  ctx.fillStyle = "#3d3a38";
  polygon(ctx, roof);
  ctx.fill();
  // the shingle courses are cut off at the edge of the roof
  ctx.save();
  polygon(ctx, roof);
  ctx.clip();
  ctx.fillStyle = "#524e4a";
  polygon(ctx, [
    [x0 - 12, wallTop],
    [x0 + 34, wallTop - 52],
    [x0 + 44, wallTop - 52],
    [x0 + 4, wallTop],
  ]);
  ctx.fill();
  ctx.strokeStyle = "#2a2826";
  ctx.lineWidth = 1.2;
  for (let i = 1; i < 6; i++) {
    const y = wallTop - i * 13;
    ctx.beginPath();
    ctx.moveTo(x0 - 40, y + 2);
    ctx.lineTo(x1 + 40, y + 2);
    ctx.stroke();
  }
  ctx.restore();
  // chimney
  ctx.fillStyle = INK.stone;
  ctx.fillRect(x1 - 90, wallTop - 96, 20, 52);
  // door and white trim
  ctx.fillStyle = INK.foam;
  ctx.fillRect(x0 + 112, base - 88, 40, 68);
  ctx.fillStyle = "#3a2a26";
  ctx.fillRect(x0 + 117, base - 83, 30, 63);
  // trim along the walls
  ctx.fillStyle = INK.foam;
  ctx.fillRect(x0 - 2, wallTop, 5, base - 22 - wallTop);
  ctx.fillRect(x1 - 3, wallTop, 5, base - 22 - wallTop);
}

/** Small-paned windows. Lit ones show at night. */
function millWindows(ctx, lit) {
  const base = groundY(1000) + 8;
  const wallTop = base - 108;
  // clear of the wheel (x up to 954) and of the door (x 1012 to 1052)
  const spots = [
    [975, wallTop + 20],
    [1080, wallTop + 20],
    [1140, wallTop + 20],
    [975, wallTop + 56],
    [1135, wallTop + 56],
  ];
  for (const [x, y] of spots) {
    ctx.fillStyle = INK.foam;
    ctx.fillRect(x - 2, y - 2, 36, 34);
    ctx.fillStyle = lit ? "#f3c66b" : "#3b4a50";
    ctx.fillRect(x, y, 32, 30);
    ctx.strokeStyle = INK.foam;
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(x + 16, y);
    ctx.lineTo(x + 16, y + 30);
    ctx.moveTo(x, y + 10);
    ctx.lineTo(x + 32, y + 10);
    ctx.moveTo(x, y + 20);
    ctx.lineTo(x + 32, y + 20);
    ctx.stroke();
  }
}

function buildLand(ctx, ext, tr) {
  // hills
  const far = mixHex(mixHex("#b3c0bf", "#8fae9a", tr.leaf), "#c2a97c", tr.turned * 0.5 * ramp(tr.leaf, 0.1, 0.5));
  const near = mixHex(mixHex("#9fb0ae", "#6f9a7a", tr.leaf), "#b4905a", tr.turned * 0.55 * ramp(tr.leaf, 0.1, 0.5));
  hills(ctx, ext, tr, 2, 300, 80, far, 24);
  hills(ctx, ext, tr, 5, 345, 60, near, 20);
  // the mass of trees on the far hills
  const r = random(21);
  for (let x = -FOREST; x < W + FOREST; x += 34 + r() * 40) {
    const base = 330 + r() * 25;
    const h = 90 + r() * 60;
    if (x > -ext - 120 && x < W + ext + 120) drawTree(ctx, x, base, h, hash(x | 0, 1), tr, "tree");
  }
  millHouse(ctx);
  // the far banks
  const bank = treeColors(tr);
  ctx.fillStyle = bank;
  ctx.beginPath();
  ctx.moveTo(-ext, 800);
  for (let x = -ext; x <= W + ext; x += 20) ctx.lineTo(x, groundY(x) + 4 * Math.sin(x * 0.05));
  ctx.lineTo(W + ext, 800);
  ctx.closePath();
  ctx.fill();
  // grass tufts on the banks
  ctx.strokeStyle = mixHex(bank, INK.dark, 0.35);
  ctx.lineWidth = 2;
  const g = random(33);
  for (let i = 0; i < 260; i++) {
    const x = -ext + g() * (W + 2 * ext);
    const y = groundY(x) + 8 + g() * 16;
    ctx.beginPath();
    ctx.moveTo(x, y);
    ctx.lineTo(x - 3, y - 9);
    ctx.moveTo(x + 2, y);
    ctx.lineTo(x + 5, y - 11);
    ctx.stroke();
  }
  // trees on the banks, with shadbush and birches among them
  // Their feet stand at different depths of the bank, up to 14 units apart; the nearer ones are
  // drawn last and lower.
  const t = random(41);
  const row = [];
  for (let x = -FOREST; x < W + FOREST; x += 70 + t() * 90) {
    const kind = t() < 0.3 ? "birch" : t() < 0.55 ? "shad" : "tree";
    const h = (kind === "shad" ? 110 : 150) + t() * 100;
    const depth = t() * 14;
    // none in front of the house, behind the heron, or out of sight
    if ((x > 740 && x < 1230) || Math.abs(x - HERON_X) < 45 || x < -ext - 150 || x > W + ext + 150) continue;
    row.push({ x, kind, h, seed: hash(x | 0, 2), depth });
  }
  for (const x of [1250, 1330, 1450]) row.push({ x, kind: x === 1330 ? "birch" : "tree", h: 170 + (x % 40), seed: hash(x, 3), depth: t() * 14 });
  row.sort((a, b) => a.depth - b.depth);
  for (const tree of row) {
    const base = groundY(tree.x) + 8 + tree.depth;
    // roots, in the bank under the trunk
    ctx.strokeStyle = "#5a4632";
    ctx.lineWidth = 3;
    ctx.lineCap = "round";
    const rr = random(tree.seed);
    for (let k = 0; k < 3; k++) {
      const dir = k - 1;
      ctx.beginPath();
      ctx.moveTo(tree.x + dir * 4, base);
      ctx.quadraticCurveTo(tree.x + dir * 14, base + 6 + rr() * 6, tree.x + dir * (24 + rr() * 16), base + 14 + rr() * 10);
      ctx.stroke();
    }
    drawTree(ctx, tree.x, base, tree.h, tree.seed, tr, tree.kind);
  }
  drawEarth(ctx, ext);
}

// ---------------------------------------------------------------------------
// The cut earth under the water
// ---------------------------------------------------------------------------

const STRATA = ["#6b5139", "#59432f", "#46352a"];

/** One stretch of earth in three strata, with a slightly wavy border between them, and stones. */
function earth(ctx, x0, x1, bed, seed, stones) {
  const r = random(seed);
  const waves = [0, 1, 2].map(() => [r() * 6.28, 0.012 + r() * 0.01, 3 + r() * 4]);
  const edge = (x, k) => {
    const top = bed(x);
    const frac = k === 0 ? 0 : k === 1 ? 0.36 : 0.7;
    const [p, f, a] = waves[k];
    return top + (H + 4 - top) * frac + (k ? a * Math.sin(x * f + p) : 0);
  };
  for (let k = 0; k < 3; k++) {
    ctx.fillStyle = STRATA[k];
    ctx.beginPath();
    for (let x = x0; x <= x1 + 10; x += 10) (x === x0 ? ctx.moveTo(x, edge(x, k)) : ctx.lineTo(x, edge(x, k)));
    ctx.lineTo(x1 + 10, H + 4);
    ctx.lineTo(x0, H + 4);
    ctx.closePath();
    ctx.fill();
  }
  for (let i = 0; i < stones; i++) {
    const x = x0 + r() * (x1 - x0);
    const k = Math.floor(r() * 3);
    const floor = k < 2 ? edge(x, k + 1) : H;
    const y = edge(x, k) + 10 + r() * Math.max(2, floor - edge(x, k) - 20);
    const rx = 5 + r() * 9;
    ctx.fillStyle = r() < 0.5 ? "#8d806c" : "#7a7060";
    ctx.beginPath();
    ctx.ellipse(x, Math.min(y, H - 8), rx, rx * (0.7 + r() * 0.25), 0, 0, 6.3);
    ctx.fill();
  }
}

function drawEarth(ctx, ext) {
  earth(ctx, -ext, DAM_X + 4, poolBed, 31, 16);
  earth(ctx, DAM_X + 38, W + ext, pondBed, 32, 34);
}

// ---------------------------------------------------------------------------
// Water, dam, ladder
// ---------------------------------------------------------------------------

/** The water's colors, browner as the stream carries more (`fl` is 0 to 1). */
const murk = (c, fl, k = 0.42) => mixHex(c, "#7a6742", k * fl);

function waterBody(ctx, x0, x1, top, bed, s) {
  let low = 0;
  for (let x = x0; x <= x1; x += 20) low = Math.max(low, bed(Math.min(x, W)));
  const depth = low - top;
  const color = murk(INK.water, s.fl);
  const surface = mixHex(mixHex(color, INK.winter, 0.08), "#8ec2bf", s.trees.leaf * 0.08);
  ctx.save();
  ctx.beginPath();
  ctx.moveTo(x0, top);
  ctx.lineTo(x1, top);
  for (let x = x1; x >= x0; x -= 20) ctx.lineTo(x, bed(Math.min(x, W)) + 1);
  ctx.lineTo(x0, bed(Math.min(x0, W)) + 1);
  ctx.closePath();
  ctx.clip();
  ctx.fillStyle = surface;
  ctx.fillRect(x0, top, x1 - x0, depth);
  ctx.fillStyle = mixHex(color, murk(INK.deep, s.fl), 0.5);
  ctx.fillRect(x0, top + depth * 0.38, x1 - x0, depth * 0.62);
  ctx.fillStyle = murk(INK.deep, s.fl);
  ctx.fillRect(x0, top + depth * 0.72, x1 - x0, depth * 0.28);
  ctx.restore();
}

function drawBedStones(ctx, x0, x1, bed, seed) {
  const r = random(seed);
  ctx.fillStyle = "#7d705f";
  for (let x = x0; x < x1; x += 16 + r() * 30) {
    ctx.beginPath();
    ctx.ellipse(x, bed(Math.min(x, W)) + 3, 9 + r() * 14, 4 + r() * 6, 0, Math.PI, 0);
    ctx.fill();
  }
}

function surfaceLines(ctx, x0, x1, y, depth, t, speed, seed, alpha, color) {
  const r = random(seed);
  ctx.fillStyle = color;
  const rows = Math.round(depth / 22);
  for (let i = 0; i < rows * 6; i++) {
    const row = Math.floor(r() * rows);
    const yy = y + 4 + row * 22 + r() * 10;
    const w = 24 + r() * 60;
    const span = x1 - x0 + 160;
    const xx = x0 + ((((r() * span + t * speed * (0.6 + r() * 0.8)) % span) + span) % span) - 80;
    ctx.globalAlpha = alpha * (0.5 + r() * 0.5);
    ctx.fillRect(xx, yy, w, 2.5);
  }
  ctx.globalAlpha = 1;
}

/** Flat strokes on the pond below the house and the trees of the far bank, moving slowly. */
function drawReflections(ctx, s, g) {
  const tr = s.trees;
  const crown = mixHex(INK.bark, mixHex(INK.green, INK.summer, tr.leaf), ramp(tr.leaf, 0.1, 0.6));
  const r = random(51);
  ctx.globalAlpha = 0.32;
  for (let i = 0; i < 9; i++) {
    const x = 915 + r() * 250 + Math.sin(s.t * 0.25 + i) * 7;
    ctx.fillStyle = INK.barn;
    ctx.fillRect(x, g.pond + 7 + (i % 4) * 8, 26 + r() * 52, 3);
  }
  for (let i = 0; i < 10; i++) {
    const x = 1230 + r() * 260 + Math.sin(s.t * 0.22 + i * 1.3) * 7;
    ctx.fillStyle = crown;
    ctx.fillRect(x, g.pond + 7 + (i % 4) * 8, 22 + r() * 48, 3);
  }
  ctx.globalAlpha = 1;
}

function drawPond(ctx, ext, s, g) {
  const x0 = DAM_X + 40;
  waterBody(ctx, x0, W + ext, g.pond, pondBed, s);
  drawBedStones(ctx, x0, W + ext, pondBed, 5);
  // weeds
  ctx.strokeStyle = "#4f7a4a";
  ctx.lineWidth = 3;
  const r = random(9);
  for (let i = 0; i < 40; i++) {
    const x = x0 + 60 + r() * 900;
    const h = 30 + r() * 50;
    const bed = pondBed(x);
    const sway = Math.sin(s.t * 0.8 + i) * 4;
    ctx.beginPath();
    ctx.moveTo(x, bed);
    ctx.quadraticCurveTo(x + sway, bed - h / 2, x + sway * 1.6, bed - h);
    ctx.stroke();
  }
  surfaceLines(ctx, x0, W + ext, g.pond, 520 - g.pond, s.t, 6, 12, 0.22, "#8ec2bf");
  if (!s.iced) drawReflections(ctx, s, g);
}

function drawPool(ctx, ext, s, g) {
  const x1 = DAM_X + 2;
  waterBody(ctx, -ext, x1, g.pool, poolBed, s);
  drawBedStones(ctx, -ext, x1, poolBed, 6);
  surfaceLines(ctx, -ext, x1, g.pool, 700 - g.pool, s.t, -(25 + 120 * s.fl), 13, 0.25, "#8ec2bf");
}

function drawDam(ctx, s, g) {
  const top = g.pond - 12;
  ctx.fillStyle = INK.stone;
  ctx.fillRect(DAM_X, top, 74, 820 - top);
  // courses of field stone
  ctx.strokeStyle = "#5f635e";
  ctx.lineWidth = 2;
  const r = random(17);
  for (let y = top + 22; y < 800; y += 24) {
    ctx.beginPath();
    ctx.moveTo(DAM_X, y);
    ctx.lineTo(DAM_X + 74, y);
    ctx.stroke();
    for (let x = DAM_X + 10 + r() * 20; x < DAM_X + 74; x += 22 + r() * 18) {
      ctx.beginPath();
      ctx.moveTo(x, y);
      ctx.lineTo(x, y - 24);
      ctx.stroke();
    }
  }
  ctx.fillStyle = "#9a9d94";
  ctx.fillRect(DAM_X - 6, top - 6, 86, 12);
  // the opening through which the ladder's water comes, and the fish get into the pond
  ctx.fillStyle = murk(INK.deep, s.fl);
  ctx.fillRect(DAM_X, g.pond, 74, GATE);
  ctx.fillStyle = murk(INK.water, s.fl);
  ctx.fillRect(DAM_X, g.pond, 74, GATE * 0.6);
  // the water that goes over the sill, beside the ladder
  // At low water a thin sheet; at high water a broad fall that curves out from the sill.
  const width = 4 + 5 * Math.min(1, s.flowNow / 8) + 51 * s.fl ** 1.3;
  const fall = g.pool - top + 6;
  const outline = [];
  for (let k = 0; k <= 16; k++) {
    const v = k / 16;
    outline.push([DAM_X - width * Math.sqrt(v), top + v * fall]);
  }
  ctx.save();
  polygon(ctx, [[DAM_X + 1, top], ...outline, [DAM_X + 1, top + fall]]);
  ctx.fillStyle = mixHex(INK.foam, "#c9b98d", 0.45 * s.fl);
  ctx.globalAlpha = 0.9;
  ctx.fill();
  ctx.globalAlpha = 1;
  ctx.clip();
  ctx.fillStyle = "#b9d6d3";
  const streaks = 9 + Math.round(9 * s.fl);
  for (let i = 0; i < streaks; i++) {
    const y = top + ((((i * 41 + s.t * (60 + 140 * s.fl)) % fall) + fall) % fall);
    ctx.fillRect(DAM_X - width - 2, y, width + 2, 4 + 4 * ((i * 7) % 3));
  }
  ctx.restore();
  // spray and foam at the foot; at high water the foam spreads over a third of the pool surface
  const f = random(19);
  ctx.fillStyle = INK.foam;
  const patches = 10 + Math.round(110 * s.fl);
  const reach = 40 + 230 * s.fl;
  for (let i = 0; i < patches; i++) {
    const d = f() ** (1.4 - 0.6 * s.fl) * reach;
    ctx.globalAlpha = 0.5 + 0.4 * f();
    ctx.beginPath();
    ctx.ellipse(DAM_X - 4 - d - Math.sin(s.t * 1.5 + i) * 3, g.pool + 3 + f() * 9, 7 + f() * 14, 2.5 + f() * 3.5, 0, 0, 6.3);
    ctx.fill();
  }
  const drops = Math.round(34 * s.fl);
  for (let i = 0; i < drops; i++) {
    const life = (s.t * 0.9 + f() * 3) % 1;
    const a = f() * 1.3;
    ctx.globalAlpha = 0.8 * (1 - life);
    ctx.beginPath();
    ctx.arc(DAM_X - width * 0.5 - a * 60 * life, g.pool - 4 - Math.sin(life * Math.PI) * (20 + 30 * a), 2 + f() * 1.6, 0, 6.3);
    ctx.fill();
  }
  ctx.globalAlpha = 1;
}

function drawLadder(ctx, s, g) {
  const { foot, top, angle } = g;
  // stilts of the chute stand in the pool
  ctx.strokeStyle = "#5f635e";
  ctx.lineWidth = 7;
  for (const u of [0.25, 0.55, 0.85]) {
    const p = along(g, u, 20 * THICK);
    ctx.beginPath();
    ctx.moveTo(p.x, p.y);
    ctx.lineTo(p.x, poolBed(p.x));
    ctx.stroke();
  }
  ctx.save();
  ctx.translate(foot.x, foot.y);
  ctx.rotate(angle);
  const len = g.len;
  // the eel ramp, rough and wet, beside the chute
  ctx.save();
  ctx.scale(1, THICK);
  ctx.translate(0, 34);
  ctx.fillStyle = "#6a7a5c";
  ctx.fillRect(40, -2, len - 46, 16);
  ctx.fillStyle = "#53684d";
  const r = random(23);
  for (let x = 44; x < len - 10; x += 8 + r() * 10) ctx.fillRect(x, 2 + r() * 8, 5 + r() * 6, 3);
  ctx.fillStyle = INK.stone;
  ctx.fillRect(40, 14, len - 46, 4);
  ctx.restore();
  // the chute: a metal channel open to the side, with the water running down it
  ctx.save();
  ctx.scale(1, THICK);
  ctx.fillStyle = "#4e5654";
  ctx.fillRect(-14, -26, len + 20, 8);
  ctx.fillStyle = murk(INK.deep, s.fl);
  ctx.fillRect(-14, -18, len + 20, 36);
  ctx.fillStyle = murk(INK.water, s.fl);
  ctx.fillRect(-14, -12, len + 20, 26);
  // the running water
  const speed = 40 + 130 * s.fl;
  ctx.fillStyle = "#b9d6d3";
  for (let i = 0; i < 14; i++) {
    const rr = random(40 + i);
    const x = len - ((((rr() * len + s.t * speed * (0.7 + rr() * 0.6)) % len) + len) % len);
    ctx.globalAlpha = 0.5;
    ctx.fillRect(x, -9 + rr() * 22, 14 + rr() * 22, 2.5);
  }
  ctx.globalAlpha = 1;
  // baffles: plates that slow the water
  ctx.fillStyle = "#cfd6d2";
  for (let x = 36; x < len - 20; x += 27) {
    polygon(ctx, [
      [x, 18],
      [x + 5, 18],
      [x + 14, -12],
      [x + 9, -12],
    ]);
    ctx.fill();
  }
  ctx.fillStyle = "#4e5654";
  ctx.fillRect(-14, 16, len + 20, 7);
  ctx.restore();
  ctx.restore();
  // the white board across the top, where fish are counted
  const b = along(g, 0.935, 0);
  ctx.save();
  ctx.translate(b.x, b.y);
  ctx.rotate(angle);
  ctx.scale(1, THICK);
  ctx.fillStyle = INK.foam;
  ctx.fillRect(-18, -22, 36, 8);
  ctx.fillRect(-18, 12, 36, 6);
  ctx.fillStyle = "#c8d2cc";
  ctx.fillRect(-18, -14, 36, 26);
  ctx.restore();
  return { top };
}

// ---------------------------------------------------------------------------
// Animals
// ---------------------------------------------------------------------------

function drawMerganser(ctx, x, y, dir, hue) {
  ctx.save();
  ctx.translate(x, y);
  ctx.scale(dir, 1);
  ctx.fillStyle = "#222c2c";
  ctx.beginPath();
  ctx.ellipse(0, -6, 17, 8, 0, 0, 6.3);
  ctx.fill();
  ctx.fillStyle = INK.foam;
  ctx.beginPath();
  ctx.ellipse(8, -6, 5, 6, 0, 0, 6.3);
  ctx.fill();
  ctx.fillStyle = hue;
  ctx.beginPath();
  ctx.ellipse(-6, -5, 8, 5, 0, 0, 6.3);
  ctx.fill();
  // head and crest
  ctx.fillStyle = "#222c2c";
  ctx.beginPath();
  ctx.arc(15, -17, 6, 0, 6.3);
  ctx.fill();
  ctx.fillStyle = INK.foam;
  ctx.beginPath();
  ctx.ellipse(14, -19, 4, 5, -0.4, 0, 6.3);
  ctx.fill();
  ctx.fillStyle = "#222c2c";
  ctx.fillRect(19, -18, 5, 2);
  ctx.restore();
}

function drawHeron(ctx, x, y, s) {
  ctx.save();
  ctx.translate(x, y);
  const bob = Math.sin(s.t * 0.5) * 1.5;
  ctx.strokeStyle = "#8a7a52";
  ctx.lineWidth = 3;
  ctx.beginPath();
  ctx.moveTo(-4, -64);
  ctx.lineTo(-6, 14);
  ctx.moveTo(6, -64);
  ctx.lineTo(8, 14);
  ctx.stroke();
  ctx.fillStyle = "#6d8791";
  ctx.beginPath();
  ctx.ellipse(0, -84 + bob, 28, 17, -0.35, 0, 6.3);
  ctx.fill();
  ctx.fillStyle = "#4f6770";
  ctx.beginPath();
  ctx.ellipse(-10, -82 + bob, 20, 9, -0.35, 0, 6.3);
  ctx.fill();
  // S shaped neck, head, and beak
  ctx.strokeStyle = "#8aa3ab";
  ctx.lineWidth = 7;
  ctx.beginPath();
  ctx.moveTo(18, -92 + bob);
  ctx.bezierCurveTo(38, -110, 18, -120, 32, -140 + bob);
  ctx.stroke();
  ctx.fillStyle = "#dfe8e7";
  ctx.beginPath();
  ctx.ellipse(36, -145 + bob, 8, 6, 0, 0, 6.3);
  ctx.fill();
  ctx.fillStyle = "#d9b84a";
  polygon(ctx, [
    [42, -148 + bob],
    [66, -140 + bob],
    [42, -142 + bob],
  ]);
  ctx.fill();
  ctx.fillStyle = "#1c2a2e";
  ctx.fillRect(28, -150 + bob, 14, 3);
  ctx.restore();
}

function drawOsprey(ctx, x, y, t, tilt) {
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(tilt);
  const flap = Math.sin(t * 1.4) * 0.12;
  ctx.fillStyle = "#4a3a2e";
  ctx.beginPath();
  ctx.moveTo(-58, 2);
  ctx.quadraticCurveTo(-30, -16 - flap * 60, 0, -4);
  ctx.quadraticCurveTo(30, -16 - flap * 60, 58, 2);
  ctx.quadraticCurveTo(30, -2, 0, 8);
  ctx.quadraticCurveTo(-30, -2, -58, 2);
  ctx.fill();
  ctx.fillStyle = INK.foam;
  ctx.beginPath();
  ctx.ellipse(0, 3, 14, 5, 0, 0, 6.3);
  ctx.fill();
  ctx.fillStyle = "#4a3a2e";
  ctx.fillRect(-3, -5, 6, 3);
  ctx.restore();
}

function drawTurtles(ctx, g, s) {
  const y = g.pond - 3;
  ctx.fillStyle = "#4a4036";
  ctx.beginPath();
  ctx.ellipse(1330, y - 2, 96, 11, 0.02, 0, 6.3);
  ctx.fill();
  ctx.fillStyle = "#5a4e42";
  ctx.fillRect(1236, y - 12, 190, 6);
  for (const [x, size] of [
    [1290, 1],
    [1330, 1.25],
    [1372, 0.9],
  ]) {
    ctx.save();
    ctx.translate(x, y - 12);
    ctx.scale(size, size);
    ctx.fillStyle = "#334235";
    ctx.beginPath();
    ctx.ellipse(0, -6, 17, 11, 0, Math.PI, 0);
    ctx.fill();
    ctx.fillStyle = INK.rust;
    ctx.fillRect(-17, -6, 34, 3);
    ctx.fillStyle = "#334235";
    ctx.beginPath();
    ctx.ellipse(19, -7, 5, 4, 0, 0, 6.3);
    ctx.fill();
    ctx.fillStyle = "#d9b84a";
    ctx.fillRect(21, -9, 3, 2);
    ctx.restore();
  }
}

// ---------------------------------------------------------------------------
// The whole scene
// ---------------------------------------------------------------------------

/**
 * @param canvas the page's canvas
 * The drawing keeps what it can between frames: the land is drawn again only when the season or
 * the size changes.
 */
export function createScene(canvas) {
  const ctx = canvas.getContext("2d");
  let land = null;
  let landKey = "";
  let grain = null;
  let fishDrawn = [];
  /** The other animals as they were drawn last: a name and a box for each. */
  let animals = [];

  const makeGrain = () => {
    const c = document.createElement("canvas");
    c.width = c.height = 200;
    const g = c.getContext("2d");
    const r = random(99);
    for (let i = 0; i < 1400; i++) {
      g.fillStyle = r() < 0.5 ? "rgba(20,30,30,0.07)" : "rgba(255,255,240,0.07)";
      g.fillRect(r() * 200, r() * 200, 1 + (r() < 0.2 ? 1 : 0), 1);
    }
    return c;
  };

  /** `view` gives the css size of the canvas and the pixel ratio. */
  function draw(s, view) {
    const { width, height, ratio } = view;
    if (canvas.width !== Math.round(width * ratio) || canvas.height !== Math.round(height * ratio)) {
      canvas.width = Math.round(width * ratio);
      canvas.height = Math.round(height * ratio);
    }
    const scale = height / H;
    const tx = Math.max(0, (width / scale - W) / 2);
    const ext = tx + 40;
    const tr = s.trees;
    const fl = s.fl;
    const g = geometry(fl);
    const at = (c) => {
      c.setTransform(ratio * scale, 0, 0, ratio * scale, ratio * scale * tx, 0);
    };
    at(ctx);
    ctx.clearRect(-ext, 0, W + 2 * ext, H);
    drawSky(ctx, ext, s);
    drawClouds(ctx, s);

    const key = [Math.round(tr.leaf * 24), Math.round(tr.turned * 24), Math.round(tr.bloom * 12), canvas.width, canvas.height, tx | 0].join("/");
    if (key !== landKey) {
      land = document.createElement("canvas");
      land.width = canvas.width;
      land.height = canvas.height;
      const lc = land.getContext("2d");
      at(lc);
      buildLand(lc, ext, tr);
      landKey = key;
    }
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.drawImage(land, 0, 0);
    at(ctx);

    const night = s.night;
    millWindows(ctx, night > 0.3 || s.cloud > 0.85);
    // the wheel of the mill, turning with the stream
    drawWheel(ctx, s);

    const t = s.t;
    const who = s.who;
    animals = [];
    if (who.heron) {
      drawHeron(ctx, HERON_X, g.pool + 4, s);
      animals.push({ name: "heron", x0: HERON_X - 32, x1: HERON_X + 66, y0: g.pool - 152, y1: g.pool });
    }
    drawPool(ctx, ext, s, g);
    drawPond(ctx, ext, s, g);
    if (who.turtles) {
      drawTurtles(ctx, g, s);
      animals.push({ name: "turtles", x0: 1234, x1: 1428, y0: g.pond - 40, y1: g.pond + 10 });
    }
    drawDam(ctx, s, g);

    fishDrawn = [];
    // the pond's fish, under the surface
    const pondFish = s.spring && !s.iced ? Math.min(MAX_POND, Math.round(inPondAt(s.spring, s.ms) / 10)) : 0;
    for (let i = 0; i < pondFish; i++) {
      const f = swimmer(hash(s.spring.year, i, 7), t * 4);
      const x = 900 + f.x * 640;
      const y = Math.min(g.pond + 30 + f.y * 120, pondBed(x) - 14);
      drawFish(ctx, x, y, 0, 36 * f.size, f.dir, 0.8);
    }
    // waiting at the foot: a shoal in three depths, the far ones small, blue, and faint
    const waiting = s.spring ? waitingAt(s.spring, s.ms) : 0;
    const shoal = shoalOf(Math.min(MAX_WAITING, Math.round(waiting)));
    for (let layer = 0; layer < 3; layer++) {
      for (const f of shoal) {
        if (f.layer !== layer) continue;
        const x = f.x - holdBack(f, t);
        const y = g.pool + 36 + f.y * SHOAL_DEPTH;
        drawFish(ctx, x, y, 0.03 * Math.sin(t * 0.6 + f.phase * 6), f.len, 1, layer === 0 ? 0.8 : 0.95);
        if (layer > 0) fishDrawn.push({ x, y, r: Math.max(16, f.len * 0.45) });
      }
      if (layer < 2 && shoal.length) {
        ctx.fillStyle = murk(INK.water, s.fl);
        ctx.globalAlpha = layer === 0 ? 0.4 : 0.2;
        ctx.fillRect(-ext, g.pool, DAM_X + ext, 700 - g.pool);
        ctx.globalAlpha = 1;
      }
    }
    // those on the way to and up the ladder, and leaving it
    const ladder = s.spring ? atLadder(s.spring, s.ms) : [];
    ladder.sort((a, b) => a.u - b.u);
    drawLadder(ctx, s, g);
    for (const f of ladder) {
      let x;
      let y;
      let angle = g.angle;
      if (f.phase === "approach") {
        const rr = random(f.id);
        const sx = 90 + rr() * 230;
        const sy = g.pool + 50 + rr() * 140;
        const e = f.u * f.u * (3 - 2 * f.u);
        const p0 = along(g, 0.02, 0);
        x = sx + (p0.x - sx) * e;
        y = sy + (p0.y + 6 - sy) * e + Math.sin(f.u * 9 + rr() * 6) * 6 * (1 - e);
        angle = Math.atan2(p0.y + 6 - sy, p0.x - sx) * 0.6;
      } else if (f.phase === "climb") {
        const p = along(g, 0.02 + 0.96 * f.u, (2 + (f.lane - 0.5) * 8) * THICK);
        x = p.x;
        y = p.y;
        angle = g.angle + Math.sin(f.u * 40) * 0.06;
      } else {
        const p = along(g, 0.98, 0);
        const e = f.u;
        // level through the opening of the dam, then down into the pond
        const down = Math.max(0, (e - 0.45) / 0.55);
        x = p.x + 20 + e * 170;
        y = p.y + (g.pond + GATE / 2 - p.y) * Math.min(1, e * 4) + down ** 1.5 * (40 + f.lane * 70);
        angle = 0.5 * Math.min(1, down * 2) * (1 - 0.5 * down);
      }
      drawFish(ctx, x, y, angle, 65 * f.size, 1, f.phase === "leave" ? 1 - f.u * 0.4 : 1);
      fishDrawn.push({ x, y, r: 30 });
    }
    // a translucent water layer over what is under the surface of the pool
    ctx.fillStyle = murk(INK.water, s.fl);
    ctx.globalAlpha = 0.28;
    ctx.fillRect(-ext, g.pool, DAM_X + ext, 700 - g.pool);
    ctx.globalAlpha = 1;
    // the surface line of the pool
    ctx.fillStyle = "#cfe3df";
    ctx.globalAlpha = 0.5;
    ctx.fillRect(-ext, g.pool, DAM_X + ext, 3);
    ctx.globalAlpha = 1;

    // on the pond
    if (s.iced) {
      ctx.fillStyle = "#dbe7e6";
      ctx.fillRect(DAM_X + 74, g.pond - 2, W + ext - DAM_X - 74, 22);
      ctx.fillStyle = "#b5c9c8";
      ctx.fillRect(DAM_X + 74, g.pond + 16, W + ext - DAM_X - 74, 6);
      ctx.strokeStyle = "#9db3b3";
      ctx.lineWidth = 1.5;
      const r = random(5);
      for (let i = 0; i < 16; i++) {
        const x = DAM_X + 100 + r() * 700;
        ctx.beginPath();
        ctx.moveTo(x, g.pond);
        ctx.lineTo(x + 20 + r() * 30, g.pond + 8);
        ctx.lineTo(x + 60 + r() * 30, g.pond + 2);
        ctx.stroke();
      }
    } else {
      ctx.fillStyle = "#cfe3df";
      ctx.globalAlpha = 0.5;
      ctx.fillRect(DAM_X + 74, g.pond, W + ext - DAM_X - 74, 3);
      ctx.globalAlpha = 1;
    }
    if (who.mergansers) {
      const y = g.pond + (s.iced ? 0 : 7);
      for (let i = 0; i < 5; i++) {
        const drift = s.iced ? 0 : Math.sin(t * 0.12 + i * 1.7) * 34;
        const dir = s.iced ? (i % 2 ? -1 : 1) : Math.cos(t * 0.12 + i * 1.7) >= 0 ? 1 : -1;
        const x = 1030 + i * 62 + drift;
        drawMerganser(ctx, x, y + (i % 2) * 5, dir, i === 2 ? "#a85a2d" : "#9a8f80");
        animals.push({ name: "mergansers", x0: x - 26, x1: x + 26, y0: y - 30, y1: y + 12 });
      }
    }
    if (who.eels) {
      const rr = random(61);
      ctx.strokeStyle = "#16302c";
      ctx.lineWidth = 3;
      for (let i = 0; i < 7; i++) {
        const u = (rr() + t * 0.012 * (0.6 + rr())) % 1;
        const p = along(g, 0.1 + u * 0.8, 40 * THICK);
        ctx.beginPath();
        ctx.moveTo(p.x - 8, p.y + 1);
        ctx.quadraticCurveTo(p.x - 3, p.y - 5 + Math.sin(t * 3 + i) * 3, p.x + 2, p.y);
        ctx.quadraticCurveTo(p.x + 6, p.y + 4, p.x + 10, p.y - 1);
        ctx.stroke();
      }
    }
    if (who.osprey) {
      const a = t * 0.1 + 1;
      const x = 1150 + Math.cos(a) * 340;
      const y = 130 + Math.sin(a * 2) * 26;
      drawOsprey(ctx, x, y, t, Math.cos(a) * -0.2);
      animals.push({ name: "osprey", x0: x - 62, x1: x + 62, y0: y - 26, y1: y + 26 });
    }
    if (s.precip) drawPrecip(ctx, ext, s);
    // the night
    if (night > 0.02) {
      ctx.fillStyle = "#0a1c28";
      ctx.globalAlpha = night * 0.55;
      ctx.fillRect(-ext, 0, W + 2 * ext, H);
      ctx.globalAlpha = 1;
      // the lit windows stay lit
      if (night > 0.3) millWindows(ctx, true);
    }
    // grain, over everything and in screen units
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    grain ??= ctx.createPattern(makeGrain(), "repeat");
    ctx.fillStyle = grain;
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    return { scale, tx };
  }

  function drawWheel(ctx, s) {
    const cx = 902;
    const base = groundY(1000) + 8;
    const cy = base - 40;
    const r = 52;
    const spin = s.t * (0.15 + 1.2 * s.fl);
    ctx.save();
    ctx.translate(cx, cy);
    ctx.fillStyle = "#3a2d25";
    ctx.beginPath();
    ctx.arc(0, 0, r, 0, 6.3);
    ctx.arc(0, 0, r - 8, 0, 6.3, true);
    ctx.fill();
    ctx.strokeStyle = "#3a2d25";
    ctx.lineWidth = 5;
    for (let i = 0; i < 8; i++) {
      const a = spin + (i * Math.PI) / 4;
      ctx.beginPath();
      ctx.moveTo(0, 0);
      ctx.lineTo(Math.cos(a) * r, Math.sin(a) * r);
      ctx.stroke();
      ctx.fillStyle = "#5a4636";
      ctx.save();
      ctx.rotate(a);
      ctx.fillRect(r - 6, -7, 14, 14);
      ctx.restore();
    }
    ctx.fillStyle = "#2a2018";
    ctx.beginPath();
    ctx.arc(0, 0, 8, 0, 6.3);
    ctx.fill();
    ctx.restore();
  }

  function drawPrecip(ctx, ext, s) {
    const r = random(77);
    const snow = s.precip === "snow";
    ctx.strokeStyle = "#dfe8e7";
    ctx.fillStyle = "#f4f7f2";
    ctx.globalAlpha = 0.8;
    for (let i = 0; i < (snow ? 150 : 200); i++) {
      const x0 = -ext + r() * (W + 2 * ext);
      const speed = snow ? 40 + r() * 30 : 520 + r() * 100;
      const y = (r() * H + s.t * speed) % H;
      const x = x0 + (snow ? Math.sin(s.t + i) * 12 : y * 0.15);
      if (snow) {
        ctx.beginPath();
        ctx.arc(x, y, 2.4, 0, 6.3);
        ctx.fill();
      } else {
        ctx.lineWidth = 1.6;
        ctx.beginPath();
        ctx.moveTo(x, y);
        ctx.lineTo(x + 4, y + 16);
        ctx.stroke();
      }
    }
    ctx.globalAlpha = 1;
  }

  /** What is at a point (css pixels from the canvas's top left), or null. */
  function hit(px, py, view, fl) {
    const scale = view.height / H;
    const tx = Math.max(0, (view.width / scale - W) / 2);
    const x = px / scale - tx;
    const y = py / scale;
    for (const a of animals) if (x > a.x0 && x < a.x1 && y > a.y0 && y < a.y1) return a.name;
    for (const f of fishDrawn) if (Math.hypot(x - f.x, y - f.y) < f.r) return "herring";
    const g = geometry(fl);
    // the point in the frame of the ladder
    const dx = x - g.foot.x;
    const dy = y - g.foot.y;
    const along_ = dx * g.dir.x + dy * g.dir.y;
    const across = dx * g.norm.x + dy * g.norm.y;
    if (along_ > g.len * 0.88 && along_ < g.len * 0.98 && across > -26 * THICK && across < 20 * THICK) return "board";
    if (along_ > -10 && along_ < g.len + 10) {
      if (across > -28 * THICK && across < 24 * THICK) return "ladder";
      if (across > 30 * THICK && across < 56 * THICK) return "ramp";
    }
    const m = targets(fl).mill;
    if (x > m.x0 - 20 && x < m.x1 + 20 && y > m.y0 && y < m.y1) return "mill";
    return null;
  }

  return { draw, hit };
}
