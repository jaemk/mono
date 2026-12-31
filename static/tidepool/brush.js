// What the drawings in draw.js, coast.js, reef.js, maine.js, and cornwall.js share.

export const TAU = Math.PI * 2;
const { sin, cos, PI } = Math;

/** A number from 0 to 1 that belongs to an id. */
export function dice(id, n = 0) {
  let x = Math.imul(id ^ (n * 0x9e3779b9), 0x85ebca6b);
  x = Math.imul(x ^ (x >>> 13), 0xc2b2ae35);
  return ((x ^ (x >>> 16)) >>> 0) / 2 ** 32;
}

export const pick = (list, id, n) => list[Math.floor(dice(id, n) * list.length)];
export const mix = (a, b, t) => a + (b - a) * t;

/** Where the surge pushes things at a place, about -1 to 1. */
export function surge(scene, x, y) {
  const t = scene.time;
  return (
    scene.surge *
    (0.7 * sin(t * 0.62 + x * 0.004 + y * 0.003) + 0.3 * sin(t * 1.13 + x * 0.009 - y * 0.006))
  );
}

/** Where the water takes the tips of something that grows, in millimeters. */
export function rushOf(a, scene, still, strong) {
  const [wx, wy] = scene.way;
  const phase = scene.time * 0.95 - (a.x * wx + a.y * wy) * 0.006;
  const by = still * surge(scene, a.x, a.y) + scene.waves * (0.3 + strong * sin(phase));
  return [wx * by * a.size, wy * by * a.size];
}

// ---- things that do not change get painted once

const sprites = new Map();

/** Calls `paint` for a picture `span` millimeters wide, once for each key. */
export function sprite(key, span, paint, pixels = 256) {
  let made = sprites.get(key);
  if (!made) {
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = pixels;
    const c = canvas.getContext("2d");
    c.scale(pixels / span, pixels / span);
    c.translate(span / 2, span / 2);
    paint(c);
    made = { canvas, span };
    sprites.set(key, made);
  }
  return made;
}

/** Draws a sprite made for something `of` millimeters long at another size. */
export function stamp(c, { canvas, span }, scale) {
  const wide = span * scale;
  c.drawImage(canvas, -wide / 2, -wide / 2, wide, wide);
}

export function speckle(c, seed, count, reach, color, size) {
  c.fillStyle = color;
  for (let i = 0; i < count; i++) {
    const turn = dice(seed, i * 3) * TAU;
    const out = Math.sqrt(dice(seed, i * 3 + 1)) * reach;
    c.beginPath();
    c.arc(cos(turn) * out, sin(turn) * out, size * (0.4 + dice(seed, i * 3 + 2)), 0, TAU);
    c.fill();
  }
}

// ---- shapes of more than one kind

/**
 * An anemone. `coat` has the colors of its foot, arms, and mouth. Each of `rings` has the number of
 * arms, how far they reach, and how wide they are. `disc` is how much of it the middle takes,
 * `tips` a color for the ends of the arms, `grit` whether bits of shell stick to its side, and
 * `beads` a color for what is in a ring under the arms. Returns how open it is.
 */
export function flower(c, a, scene, { coat: [foot, arm, mouth], edge, rings, disc = 0.3, tips, grit, beads }) {
  const r = a.size / 2;
  const open = scene.openness(a.id, a.doing === "shut" ? 0 : 1);
  const wet = a.doing === "shut" && open < 0.3 ? 0.5 : 0.62;
  const base = r * mix(wet, 0.5, open);
  const shade = c.createRadialGradient(-base * 0.3, -base * 0.35, 0, 0, 0, base);
  shade.addColorStop(0, arm);
  shade.addColorStop(0.5, foot);
  shade.addColorStop(1, edge);
  c.fillStyle = shade;
  c.beginPath();
  c.arc(0, 0, base, 0, TAU);
  c.fill();
  if (grit && open < 0.5) {
    speckle(c, a.id + 900, 26, base * 0.95, "rgba(226,214,190,0.75)", r * 0.045);
    speckle(c, a.id + 910, 14, base * 0.9, "rgba(60,52,44,0.6)", r * 0.04);
  }
  if (open < 0.04) {
    c.strokeStyle = "rgba(0,0,0,0.45)";
    c.lineWidth = r * 0.05;
    c.beginPath();
    c.arc(0, 0, base * 0.16, 0, TAU);
    c.stroke();
    return open;
  }
  const push = surge(scene, a.x, a.y);
  const lean = [push * r * 0.32, push * r * 0.14];
  c.lineCap = "round";
  for (const [ring, [count, reach, wide]] of rings.entries()) {
    const ends = [];
    c.strokeStyle = arm;
    c.globalAlpha = 0.62 + ring * 0.16;
    c.lineWidth = r * wide;
    c.beginPath();
    for (let i = 0; i < count; i++) {
      const turn = ((i + ring * 0.4) / count) * TAU + 0.1 * dice(a.id, i + ring * 50);
      const wave = 0.16 * sin(scene.time * 0.55 + i * 1.9 + ring + a.id);
      const long = r * reach * open * (0.84 + 0.24 * dice(a.id, i + ring * 40));
      const from = r * (disc - 0.02) * open;
      const [bx, by] = [cos(turn) * from, sin(turn) * from];
      const [ex, ey] = [cos(turn + wave) * long + lean[0] * reach, sin(turn + wave) * long + lean[1] * reach];
      const [mx, my] = [cos(turn - wave) * long * 0.62, sin(turn - wave) * long * 0.62];
      c.moveTo(bx, by);
      c.quadraticCurveTo(mx, my, ex, ey);
      ends.push([mix(mx, ex, 0.72), mix(my, ey, 0.72), ex, ey]);
    }
    c.stroke();
    if (beads && !ring) {
      // Under all but the outer arms, so that they show between those.
      c.globalAlpha = 1;
      c.fillStyle = beads;
      c.beginPath();
      for (let i = 0; i < 26; i++) {
        const turn = (i / 26) * TAU + a.id;
        const [px, py] = [cos(turn) * base * 1.04, sin(turn) * base * 1.04];
        c.moveTo(px + r * 0.05, py);
        c.arc(px, py, r * 0.05, 0, TAU);
      }
      c.fill();
    }
    if (!tips) continue;
    c.strokeStyle = tips;
    c.beginPath();
    for (const [x, y, ex, ey] of ends) {
      c.moveTo(x, y);
      c.lineTo(ex, ey);
    }
    c.stroke();
  }
  c.globalAlpha = 1;
  const [x, y] = [lean[0] * 0.2, lean[1] * 0.2];
  c.fillStyle = mouth;
  c.beginPath();
  c.arc(x, y, r * disc * open, 0, TAU);
  c.fill();
  if (disc > 0.35) {
    // Fine lines from the mouth to the arms.
    c.strokeStyle = "rgba(20,50,24,0.28)";
    c.lineWidth = r * 0.014;
    c.beginPath();
    for (let i = 0; i < 30; i++) {
      const turn = (i / 30) * TAU;
      c.moveTo(x + cos(turn) * r * 0.12 * open, y + sin(turn) * r * 0.12 * open);
      c.lineTo(x + cos(turn) * r * disc * open, y + sin(turn) * r * disc * open);
    }
    c.stroke();
  }
  c.strokeStyle = "rgba(50,20,10,0.6)";
  c.lineWidth = r * 0.05;
  c.beginPath();
  c.ellipse(x, y, r * 0.12 * open, r * 0.05 * open, dice(a.id) * PI, 0, TAU);
  c.stroke();
  return open;
}

/** The head and feelers of a snail that is out of its shell, which goes on top. */
export function snailHead(c, a, scene, [foot, feelers]) {
  const s = a.size;
  c.fillStyle = foot;
  c.beginPath();
  c.ellipse(s * 0.42, 0, s * 0.2, s * 0.18, 0, 0, TAU);
  c.fill();
  c.strokeStyle = feelers;
  c.lineCap = "round";
  c.lineWidth = s * 0.03;
  c.beginPath();
  for (const side of [1, -1]) {
    const nod = 0.04 * sin(scene.time * 0.9 + a.id + side);
    c.moveTo(s * 0.54, side * s * 0.08);
    c.quadraticCurveTo(s * 0.7, side * s * 0.13, s * 0.84, side * s * (0.22 + nod));
  }
  c.stroke();
}

/** From the snout back, places along a body that swims or lies still. */
export function spineOf(
  a,
  scene,
  { points = 14, from = 0.5, long = 0.86, beat = 15, wave = 0.06, still = 0.01 },
) {
  const s = a.size;
  const strong = a.moving ? wave : still;
  return Array.from({ length: points + 1 }, (_, i) => {
    const t = i / points;
    return [s * (from - t * long), sin(t * 4.4 - scene.time * (a.moving ? beat : 1.1) + a.id) * s * strong * t * t];
  });
}

/** Fills a body around its spine, `width` being half as wide as it is at 0 to 1. */
export function bodyOf(c, spine, width, fill) {
  const last = spine.length - 1;
  c.fillStyle = fill;
  c.beginPath();
  for (const [i, [x, y]] of spine.entries()) c.lineTo(x, y - width(i / last));
  for (const [i, [x, y]] of [...spine.entries()].reverse()) c.lineTo(x, y + width(i / last));
  const [x, y] = spine[0];
  c.quadraticCurveTo(x + width(0) * 1.3, y, x, y - width(0));
  c.fill();
}

/** The five arms of a star: places along each, with the way it goes there and half its width. */
export function starArms(a, scene, stout, taper) {
  const long = a.size / 2;
  const walking = a.moving ? 1 : 0.25;
  return Array.from({ length: 5 }, (_, i) => {
    const turn = a.heading + (i / 5) * TAU;
    const reach = long * (0.93 + 0.12 * dice(a.id, i + 20));
    const bend =
      0.34 * (dice(a.id, i + 30) - 0.5) + 0.16 * walking * sin(scene.time * 0.23 + i * 2.2 + a.id);
    const spots = [];
    for (let k = 0; k <= 8; k++) {
      const t = k / 8;
      const at = turn + bend * t * t * 1.6;
      const wide = long * stout * (1 - t * taper) * (t > 0.9 ? 0.75 : 1);
      spots.push([cos(at) * reach * t, sin(at) * reach * t, at, wide]);
    }
    return spots;
  });
}

/** Around all five arms in one line, filled. */
export function starShape(c, arms, long, [body, light, dark]) {
  c.beginPath();
  for (const spots of arms) {
    for (const [x, y, at, wide] of spots.slice(1))
      c.lineTo(x + cos(at - PI / 2) * wide, y + sin(at - PI / 2) * wide);
    const [x, y, at, wide] = spots[8];
    c.arc(x, y, wide, at - PI / 2, at + PI / 2);
    for (const [x, y, at, wide] of spots.slice(1).reverse())
      c.lineTo(x + cos(at + PI / 2) * wide, y + sin(at + PI / 2) * wide);
  }
  c.closePath();
  const shade = c.createRadialGradient(0, 0, 0, 0, 0, long);
  shade.addColorStop(0, light);
  shade.addColorStop(0.45, body);
  shade.addColorStop(1, dark);
  // The outline crosses itself where arms meet. The fill hides that.
  c.strokeStyle = dark;
  c.lineWidth = long * 0.04;
  c.stroke();
  c.fillStyle = shade;
  c.fill();
}
