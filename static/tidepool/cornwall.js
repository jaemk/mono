// The animals and the algae of Porthleven, drawn as those in draw.js are.

import {
  TAU,
  bodyOf,
  dice,
  flower,
  mix,
  pick,
  rushOf,
  snailHead,
  speckle,
  spineOf,
  sprite,
  stamp,
  surge,
} from "./brush.js";

const { sin, cos, PI, max, min, sqrt } = Math;

/** The colors of purple topshells: body, light, dark, and stripes. */
export const TOPSHELL = [
  ["#a8a78e", "#dedcc8", "#5b5a49", "#8a3a62"],
  ["#98a28a", "#d0d6c0", "#515947", "#7a3154"],
  ["#b2a592", "#e4d9c8", "#62574b", "#99455f"],
  ["#a39d94", "#d9d3ca", "#57524c", "#70345f"],
];

/** A purple topshell, 100 long: a low cone, so from above it is round, with the tip near the middle. */
function topshell(variant) {
  return sprite(`topshell${variant}`, 130, (c) => {
    const [body, light, dark, stripe] = TOPSHELL[variant];
    for (const [i, [x, y, r]] of [
      [3, 1, 43],
      [-4, -3, 29],
      [-8, -5, 17],
      [-10, -6, 8.5],
    ].entries()) {
      const shade = c.createRadialGradient(x - r * 0.3, y - r * 0.45, r * 0.05, x, y, r * 1.06);
      shade.addColorStop(0, light);
      shade.addColorStop(0.55, body);
      shade.addColorStop(1, dark);
      c.fillStyle = shade;
      c.beginPath();
      c.ellipse(x, y, r, r * 0.94, 0.1, 0, TAU);
      c.fill();
      // Stripes across each whorl, at a slant.
      c.save();
      c.clip();
      c.strokeStyle = stripe;
      c.globalAlpha = 0.82;
      const count = [19, 15, 11, 7][i];
      for (let k = 0; k < count; k++) {
        const turn = (k / count) * TAU + 0.12 * dice(variant + 30 + i, k);
        c.lineWidth = r * (0.09 + 0.06 * dice(variant + 40 + i, k));
        c.beginPath();
        c.moveTo(x + cos(turn - 0.34) * r * 0.5, y + sin(turn - 0.34) * r * 0.47);
        c.quadraticCurveTo(
          x + cos(turn - 0.12) * r * 0.8,
          y + sin(turn - 0.12) * r * 0.75,
          x + cos(turn) * r * 1.05,
          y + sin(turn) * r,
        );
        c.stroke();
      }
      c.restore();
    }
    // The tip wears down to the pearl.
    const worn = c.createRadialGradient(-11, -7, 0.5, -10, -6, 9);
    worn.addColorStop(0, "#f7efe6");
    worn.addColorStop(0.5, "rgba(236,214,206,0.85)");
    worn.addColorStop(1, "rgba(220,190,190,0)");
    c.fillStyle = worn;
    c.beginPath();
    c.arc(-10, -6, 9, 0, TAU);
    c.fill();
  });
}

export const SHELLS = { topshell };

const variantOf = (list, id) => Math.floor(dice(id, 1) * list.length);

/** Olive, orange, or brown, and mottled. */
const CUSHION = [
  ["#7f8045", "#b7b577", "#4a4b26", "#c98a4a"],
  ["#c0733a", "#e8ab72", "#7c4420", "#7a7a42"],
  ["#8a6a44", "#c2a176", "#4f3a22", "#b9b483"],
  ["#99924f", "#cfc88a", "#5b562b", "#8a4f38"],
];

/** A cushion star 100 across: five arms so short that it is nearly a pentagon. */
function cushion(variant) {
  return sprite(`cushion${variant}`, 120, (c) => {
    const [body, light, dark, other] = CUSHION[variant];
    const outline = (k) => {
      c.beginPath();
      for (let i = 0; i < 5; i++) {
        const [turn, next] = [(i / 5) * TAU, ((i + 1) / 5) * TAU];
        const dent = (turn + next) / 2;
        // Around the blunt tip, then in toward the middle and out again.
        const [left, right] = [turn - 0.15, turn + 0.15];
        if (!i) c.moveTo(cos(left) * 47 * k, sin(left) * 47 * k);
        c.quadraticCurveTo(cos(turn) * 53 * k, sin(turn) * 53 * k, cos(right) * 47 * k, sin(right) * 47 * k);
        c.quadraticCurveTo(cos(dent) * 25 * k, sin(dent) * 25 * k, cos(next - 0.15) * 47 * k, sin(next - 0.15) * 47 * k);
      }
      c.closePath();
    };
    const shade = c.createRadialGradient(-6, -8, 2, 0, 0, 50);
    shade.addColorStop(0, light);
    shade.addColorStop(0.5, body);
    shade.addColorStop(1, dark);
    c.fillStyle = shade;
    c.strokeStyle = dark;
    c.lineWidth = 2.4;
    outline(1);
    c.fill();
    c.stroke();
    c.save();
    c.clip();
    // Blotches of another color, and small tufts of spines in rows over all of it.
    c.globalAlpha = 0.42;
    speckle(c, variant + 1400, 9, 34, other, 8);
    c.globalAlpha = 1;
    c.fillStyle = "rgba(255,238,196,0.55)";
    c.beginPath();
    for (let i = 0; i < 5; i++) {
      const turn = (i / 5) * TAU;
      for (let row = 1; row < 11; row++)
        for (let k = -4; k <= 4; k++) {
          const across = k * 4.6;
          const along = row * 4.5 + Math.abs(k) * 0.7;
          if (Math.abs(across) > along * 0.7) continue;
          const [x, y] = [cos(turn) * along - sin(turn) * across, sin(turn) * along + cos(turn) * across];
          c.moveTo(x + 0.95, y);
          c.arc(x, y, 0.95, 0, TAU);
        }
    }
    c.fill();
    c.restore();
    // A paler ridge down each arm, and the small plate that lets water in.
    c.strokeStyle = light;
    c.globalAlpha = 0.5;
    c.lineWidth = 2.6;
    c.lineCap = "round";
    c.beginPath();
    for (let i = 0; i < 5; i++) {
      const turn = (i / 5) * TAU;
      c.moveTo(cos(turn) * 7, sin(turn) * 7);
      c.lineTo(cos(turn) * 40, sin(turn) * 40);
    }
    c.stroke();
    c.globalAlpha = 1;
    c.fillStyle = "#f1e6c4";
    c.beginPath();
    c.arc(cos(0.63) * 10, sin(0.63) * 10, 2.4, 0, TAU);
    c.fill();
  });
}

/** A tail like a paddle at the end of a spine. */
function paddle(c, spine, s, wide, color, rays) {
  const [x, y] = spine.at(-1);
  const flick = (y - spine.at(-3)[1]) * 1.4;
  c.fillStyle = color;
  c.beginPath();
  c.moveTo(x + s * 0.03, y - s * wide * 0.45);
  c.quadraticCurveTo(x - s * 0.06, y - s * wide + flick, x - s * 0.13, y - s * wide * 0.7 + flick);
  c.quadraticCurveTo(x - s * 0.165, y + flick, x - s * 0.13, y + s * wide * 0.7 + flick);
  c.quadraticCurveTo(x - s * 0.06, y + s * wide + flick, x + s * 0.03, y + s * wide * 0.45);
  c.fill();
  c.strokeStyle = rays;
  c.lineWidth = s * 0.006;
  c.beginPath();
  for (const k of [-0.6, -0.2, 0.2, 0.6]) {
    c.moveTo(x, y + k * s * wide * 0.4);
    c.lineTo(x - s * 0.135, y + k * s * wide + flick);
  }
  c.stroke();
}

/** The fins behind the head, which it props itself up on: `from` and `to` are where they open. */
function fans(c, a, scene, { at: [x, y], long, from, to, color, rays }) {
  const s = a.size;
  for (const side of [1, -1]) {
    c.save();
    c.translate(s * x, side * s * y);
    c.scale(1, side);
    c.rotate(a.moving ? 0.55 : 0.07 * sin(scene.time * 0.7 + a.id));
    c.fillStyle = color;
    c.beginPath();
    c.moveTo(0, 0);
    // A scalloped edge, as the rays reach a little farther than what is between them.
    for (let i = 0; i <= 14; i++) {
      const turn = PI * mix(from, to, i / 14);
      const far = s * long * (i % 2 ? 0.94 : 1.02);
      c.lineTo(cos(turn) * far, sin(turn) * far);
    }
    c.closePath();
    c.fill();
    c.strokeStyle = rays;
    c.lineWidth = s * 0.007;
    c.beginPath();
    for (let i = 0; i <= 7; i++) {
      const turn = PI * mix(from, to, i / 7);
      c.moveTo(0, 0);
      c.lineTo(cos(turn) * s * long, sin(turn) * s * long);
    }
    c.stroke();
    c.restore();
  }
}

function eyes(c, s, [x, y], r, ring) {
  for (const side of [1, -1]) {
    c.fillStyle = ring;
    c.beginPath();
    c.arc(s * x, side * s * y, s * r, 0, TAU);
    c.fill();
    c.fillStyle = "#0f0c08";
    c.beginPath();
    c.arc(s * (x + 0.003), side * s * (y + 0.002), s * r * 0.58, 0, TAU);
    c.fill();
  }
}

/** It lies in a curve when it rests. */
function lie(a, spine, by) {
  if (a.moving) return spine;
  const bend = (dice(a.id, 8) - 0.5) * by * a.size;
  const last = spine.length - 1;
  return spine.map(([x, y], i) => [x, y + bend * (i / last) ** 2]);
}

// ---- those that live there

export const cornwall = {
  coralweed(c, a, scene) {
    // Stiff pink tufts of small stony joints, in a row like beads, with side branches on both sides.
    // It hardly bends, wet or dry.
    const flat = a.doing === "shut";
    const push = flat ? 0 : surge(scene, a.x, a.y);
    const [dx, dy] = flat ? [0, 0] : rushOf(a, scene, 0.03, 0.12);
    const [dark, body, pale] = pick(
      [
        ["#6b2c44", "#c0607c", "#f3c3cd"],
        ["#5e2a4a", "#a95a86", "#e6b8d0"],
        ["#74333f", "#cc7480", "#f7d3d0"],
        ["#6d3a40", "#c58a86", "#f6e2d8"],
      ],
      a.id,
      8,
    );
    const half = a.size / 2;
    const stems = [];
    const twigs = [];
    // An outer ring that leans out, and an inner one that points more at whoever looks.
    for (const [ring, [count, long]] of [
      [17, 1],
      [11, 0.62],
    ].entries())
      for (let i = 0; i < count; i++) {
        const seed = i + ring * 40;
        const turn = ((i + 0.5 * ring) / count) * TAU + 0.35 * (dice(a.id, seed) - 0.5) + push * 0.03;
        const reach = half * long * (0.78 + 0.3 * dice(a.id, seed + 100));
        const curl = 0.5 * (dice(a.id, seed + 200) - 0.5);
        const at = (t) => {
          const to = turn + curl * t;
          return [cos(to) * reach * t + dx * t * t, sin(to) * reach * t + dy * t * t, to];
        };
        stems.push([ring, at(0.08), at(0.55), at(1)]);
        for (let k = 0; k < 6; k++) {
          const t = 0.28 + k * 0.125;
          const [x, y, to] = at(t);
          const twig = half * long * 0.27 * (1.15 - t * 0.72);
          for (const side of [1, -1]) {
            const way = to + side * 0.62;
            twigs.push([ring, x, y, x + cos(way) * twig, y + sin(way) * twig]);
          }
        }
      }
    c.lineCap = "round";
    // The dark between the tufts, the pale joints, and the pink stones over them.
    const joint = a.size * 0.034;
    for (const ring of [0, 1])
      for (const [color, k, dash] of [
        [dark, 1.75, []],
        [pale, 1, []],
        [ring ? mixed(body, pale, 0.28) : body, 1.02, [joint, joint * 0.42]],
      ]) {
        c.strokeStyle = color;
        c.setLineDash(dash);
        c.lineCap = dash.length ? "butt" : "round";
        c.lineWidth = a.size * 0.02 * k;
        c.beginPath();
        for (const [its, [x, y], [mx, my], [ex, ey]] of stems)
          if (its === ring) {
            c.moveTo(x, y);
            c.quadraticCurveTo(mx, my, ex, ey);
          }
        c.stroke();
        c.lineWidth = a.size * 0.0145 * k;
        c.beginPath();
        for (const [its, x, y, ex, ey] of twigs)
          if (its === ring) {
            c.moveTo(x, y);
            c.lineTo(ex, ey);
          }
        c.stroke();
      }
    c.setLineDash([]);
  },

  fork(c, a, scene) {
    // Tuning fork weed: round stems, all about as thick, that split in two again and again.
    const flat = a.doing === "shut";
    const push = flat ? 0 : surge(scene, a.x, a.y);
    const [dx, dy] = flat ? [0, 0] : rushOf(a, scene, 0.14, 0.42);
    const [dark, body, pale] = pick(
      [
        ["#3f3009", "#9c7c22", "#d9bd62"],
        ["#3a3310", "#8a7a2a", "#cdbd6a"],
        ["#45300c", "#a87425", "#e0b461"],
      ],
      a.id,
      8,
    );
    const parts = [];
    const tips = [];
    const grow = (x, y, turn, long, depth, seed, up) => {
      const to = turn + (flat ? 0 : push * 0.14 + 0.05 * sin(scene.time * 0.7 + seed));
      const [ex, ey] = [
        x + cos(to) * long + dx * up * up * 0.24,
        y + sin(to) * long + dy * up * up * 0.24,
      ];
      parts.push([x, y, ex, ey]);
      if (depth === 0) return tips.push([ex, ey, to]);
      for (const side of [1, -1])
        grow(
          ex,
          ey,
          to + side * (0.2 + 0.16 * dice(seed, 3)),
          long * (0.8 + 0.16 * dice(seed, 4 + side)),
          depth - 1,
          seed * 2 + (side > 0 ? 1 : 0) + 7,
          up + 0.25,
        );
    };
    const stems = 7 + (a.id % 3);
    const main = dice(a.id, 9) * TAU;
    for (let i = 0; i < stems; i++) {
      const turn = main + (i / stems) * TAU + 0.5 * dice(a.id, i + 60);
      grow(0, 0, turn, a.size * 0.125 * (0.8 + 0.4 * dice(a.id, i + 70)), 3, a.id * 83 + i * 19, 0.2);
    }
    c.lineCap = "round";
    c.lineJoin = "round";
    for (const [color, wide, off] of [
      [dark, 0.036, 0],
      [body, 0.026, 0],
      [pale, 0.007, -0.005],
    ]) {
      c.strokeStyle = color;
      c.lineWidth = a.size * wide;
      c.beginPath();
      for (const [x, y, ex, ey] of parts) {
        c.moveTo(x + off * a.size, y + off * a.size);
        c.lineTo(ex + off * a.size, ey + off * a.size);
      }
      c.stroke();
    }
    // The tips are swollen and paler.
    c.fillStyle = pale;
    c.beginPath();
    for (const [x, y, to] of tips) {
      const [px, py] = [x + cos(to) * a.size * 0.014, y + sin(to) * a.size * 0.014];
      c.moveTo(px + cos(to) * a.size * 0.024, py + sin(to) * a.size * 0.024);
      c.ellipse(px, py, a.size * 0.024, a.size * 0.013, to, 0, TAU);
    }
    c.fill();
  },

  beadlet(c, a, scene) {
    const open = flower(c, a, scene, {
      coat: pick(
        [
          ["#8f1a1c", "#d6493f", "#a92a26"],
          ["#7c1520", "#c53c44", "#94232c"],
          ["#9c2a18", "#df6240", "#b63c24"],
          ["#6b2418", "#b4573c", "#87341f"],
        ],
        a.id,
        7,
      ),
      edge: "#3a0709",
      beads: "#4aa3e8",
      rings: [
        [36, 0.98, 0.06],
        [30, 0.8, 0.064],
        [22, 0.6, 0.068],
      ],
    });
    if (open > 0.35) return;
    // Drawn in, it is a shiny lump of jelly.
    const r = a.size * 0.25;
    c.fillStyle = `rgba(255,226,214,${0.6 * (1 - open / 0.35)})`;
    c.beginPath();
    c.ellipse(-r * 0.42, -r * 0.46, r * 0.3, r * 0.17, -0.7, 0, TAU);
    c.fill();
  },

  snakelocks(c, a, scene) {
    // Long arms that the water takes along. It can't draw them in, so without water over it they
    // lie in a heap.
    const r = a.size / 2;
    const open = scene.openness(a.id, a.doing === "shut" ? 0 : 1);
    const [arm, dark, tip, disc] = pick(
      [
        ["#7fb54a", "#2f5a22", "#a9479f", "#8b8a4a"],
        ["#8cc257", "#33601f", "#b651b0", "#94924e"],
        ["#74a852", "#2b5228", "#9b4a9e", "#858350"],
        ["#a39a72", "#4d4630", "#a5609a", "#8f8157"],
      ],
      a.id,
      7,
    );
    const push = surge(scene, a.x, a.y);
    const [dx, dy] = rushOf(a, scene, 0.06, 0.2);
    const [sx, sy] = [dx * 1.2 + push * r * 0.22, dy * 1.2 + push * r * 0.1];
    c.fillStyle = dark;
    c.beginPath();
    c.arc(0, 0, r * 0.34, 0, TAU);
    c.fill();
    c.lineCap = "round";
    for (const [ring, [count, reach, wide]] of [
      [38, 1, 0.05],
      [32, 0.82, 0.054],
      [24, 0.62, 0.058],
      [14, 0.42, 0.06],
    ].entries()) {
      const arms = [];
      for (let i = 0; i < count; i++) {
        const seed = i + ring * 50;
        const turn = ((i + ring * 0.4) / count) * TAU + 0.16 * dice(a.id, seed);
        const wave = open * 0.3 * sin(scene.time * 0.5 + i * 2.3 + ring + a.id);
        const curl = (dice(a.id, seed + 300) - 0.5) * mix(2.6, 0.9, open);
        const long = r * reach * mix(0.62, 1, open) * (0.8 + 0.28 * dice(a.id, seed + 200));
        const part = (t, way) => [
          cos(turn + way) * long * t + sx * open * reach * t * t,
          sin(turn + way) * long * t + sy * open * reach * t * t,
        ];
        arms.push([part(0.24, 0), part(0.55, curl * 0.1 - wave * 0.6), part(0.84, curl * 0.3 + wave * 0.5), part(1, curl * 0.55 + wave)]);
      }
      for (const [color, k] of [
        [dark, 1.6],
        [arm, 1],
      ]) {
        c.strokeStyle = color;
        c.lineWidth = r * wide * k;
        c.beginPath();
        for (const [from, one, two, to] of arms) {
          c.moveTo(...from);
          c.bezierCurveTo(...one, ...two, ...to);
        }
        c.stroke();
      }
      c.fillStyle = tip;
      c.beginPath();
      for (const [, , , [x, y]] of arms) {
        c.moveTo(x + r * wide * 0.72, y);
        c.arc(x, y, r * wide * 0.72, 0, TAU);
      }
      c.fill();
    }
    const [x, y] = [sx * 0.12, sy * 0.12];
    const shade = c.createRadialGradient(x, y, 0, x, y, r * 0.24);
    shade.addColorStop(0, disc);
    shade.addColorStop(1, dark);
    c.fillStyle = shade;
    c.globalAlpha = 0.9 * max(0.25, open);
    c.beginPath();
    c.arc(x, y, r * 0.2, 0, TAU);
    c.fill();
    c.strokeStyle = "rgba(240,214,226,0.8)";
    c.lineWidth = r * 0.03;
    c.beginPath();
    c.ellipse(x, y, r * 0.07, r * 0.03, dice(a.id) * PI, 0, TAU);
    c.stroke();
    c.globalAlpha = 1;
  },

  topshell(c, a, scene) {
    c.rotate(a.heading);
    if (a.doing === "graze" || a.doing === "wander") snailHead(c, a, scene, ["#6f6a58", "#8a8470"]);
    // Each lies with another side of its stripes up.
    c.rotate(dice(a.id, 4) * 0.7 - 0.35);
    stamp(c, topshell(variantOf(TOPSHELL, a.id)), a.size / 88);
  },

  cushion(c, a) {
    c.rotate(a.heading);
    stamp(c, cushion(variantOf(CUSHION, a.id)), a.size / 100);
  },

  shanny(c, a, scene) {
    c.rotate(a.heading);
    const s = a.size;
    const [body, light, dark] = pick(
      [
        ["#77743f", "#b9b478", "#3b3a1e"],
        ["#7a6a46", "#bcaa7c", "#3d3320"],
        ["#66704a", "#a4ad80", "#323a22"],
      ],
      a.id,
      6,
    );
    const spine = lie(a, spineOf(a, scene, { points: 18, long: 0.86, wave: 0.075, still: 0.008 }), 0.34);
    const width = (t) => s * 0.093 * sqrt(min(1, 0.4 + t * 3.6)) * (1 - 0.8 * max(0, t - 0.2) ** 0.95);
    // The long fin on its back lies over to one side, with a notch in the middle.
    const over = dice(a.id, 4) < 0.5 ? 1 : -1;
    c.fillStyle = light;
    c.globalAlpha = 0.55;
    c.beginPath();
    for (const [i, [x, y]] of spine.entries()) if (i > 3) c.lineTo(x, y);
    for (let i = 18; i > 3; i--) {
      const [x, y] = spine[i];
      const tall = 0.034 * (i === 10 || i === 11 ? 0.45 : 1) * (i === 4 ? 0.5 : 1);
      c.lineTo(x - s * 0.02, y + over * (width(i / 18) + s * tall));
    }
    c.closePath();
    c.fill();
    c.globalAlpha = 1;
    fans(c, a, scene, { at: [0.24, 0.065], long: 0.17, from: 0.22, to: 0.86, color: "rgba(196,186,130,0.6)", rays: "rgba(70,60,34,0.65)" });
    paddle(c, spine, s, 0.05, "rgba(170,160,110,0.72)", "rgba(66,58,34,0.6)");
    bodyOf(c, spine, (t) => width(t) * 1.1, dark);
    const shade = c.createLinearGradient(s * 0.5, 0, -s * 0.4, 0);
    shade.addColorStop(0, light);
    shade.addColorStop(0.24, body);
    shade.addColorStop(1, dark);
    bodyOf(c, spine, width, shade);
    c.save();
    c.clip();
    // Dark saddles with pale ones between them, and blotches.
    for (let i = 4; i < 18; i += 1) {
      const [x, y] = spine[i];
      const wide = width(i / 18);
      c.strokeStyle = i % 3 === 1 ? dark : light;
      if (i % 3 === 0) continue;
      c.globalAlpha = i % 3 === 1 ? 0.6 : 0.4;
      c.lineWidth = s * (0.026 + 0.012 * dice(a.id, i + 50));
      c.beginPath();
      c.moveTo(x, y - wide * 1.1);
      c.quadraticCurveTo(x + s * 0.03 * (dice(a.id, i + 60) - 0.3), y, x - s * 0.006, y + wide * 1.1);
      c.stroke();
    }
    c.globalAlpha = 1;
    c.translate(s * 0.22, 0);
    speckle(c, a.id + 1500, 26, s * 0.2, "rgba(36,32,16,0.42)", s * 0.011);
    speckle(c, a.id + 1510, 16, s * 0.2, "rgba(236,230,188,0.4)", s * 0.008);
    c.restore();
    // The dark spot at the front of the fin on its back.
    const [bx, by] = spine[4];
    c.fillStyle = "rgba(20,18,12,0.8)";
    c.beginPath();
    c.ellipse(bx, by + over * s * 0.012, s * 0.022, s * 0.014, 0, 0, TAU);
    c.fill();
    // A steep head, with thick lips and eyes high on it.
    c.strokeStyle = dark;
    c.globalAlpha = 0.8;
    c.lineWidth = s * 0.011;
    c.lineCap = "round";
    c.beginPath();
    c.moveTo(s * 0.488, -s * 0.045);
    c.quadraticCurveTo(s * 0.53, 0, s * 0.488, s * 0.045);
    c.stroke();
    c.globalAlpha = 1;
    eyes(c, s, [0.435, 0.043], 0.024, "#c65a35");
  },

  goby(c, a, scene) {
    c.rotate(a.heading);
    const s = a.size;
    const [body, light, dark] = pick(
      [
        ["#463b30", "#83735c", "#1d1812"],
        ["#3c3632", "#746a60", "#191613"],
        ["#54422c", "#937a55", "#241b11"],
      ],
      a.id,
      6,
    );
    const spine = lie(a, spineOf(a, scene, { points: 16, long: 0.84, wave: 0.07, still: 0.006 }), 0.24);
    const width = (t) => s * 0.108 * sqrt(min(1, 0.3 + t * 4)) * (1 - 0.86 * max(0, t - 0.18) ** 0.8);
    fans(c, a, scene, { at: [0.2, 0.08], long: 0.17, from: 0.3, to: 0.84, color: "rgba(150,130,100,0.55)", rays: "rgba(34,28,20,0.7)" });
    paddle(c, spine, s, 0.055, "rgba(110,96,76,0.75)", "rgba(24,20,14,0.6)");
    bodyOf(c, spine, (t) => width(t) * 1.08, dark);
    const shade = c.createRadialGradient(s * 0.32, -s * 0.03, s * 0.02, s * 0.1, 0, s * 0.55);
    shade.addColorStop(0, light);
    shade.addColorStop(0.4, body);
    shade.addColorStop(1, dark);
    bodyOf(c, spine, width, shade);
    c.save();
    c.clip();
    for (let i = 4; i < 16; i += 2) {
      const [x, y] = spine[i];
      c.strokeStyle = i % 4 ? dark : light;
      c.globalAlpha = i % 4 ? 0.55 : 0.32;
      c.lineWidth = s * 0.042;
      c.beginPath();
      c.moveTo(x, y - s * 0.12);
      c.quadraticCurveTo(x + s * 0.02, y, x, y + s * 0.12);
      c.stroke();
    }
    c.globalAlpha = 1;
    speckle(c, a.id + 1600, 30, s * 0.42, "rgba(14,11,8,0.4)", s * 0.012);
    speckle(c, a.id + 1610, 22, s * 0.42, "rgba(214,190,150,0.3)", s * 0.008);
    c.restore();
    // Two fins on its back, folded down. The first has a pale band, orange if it is a male.
    c.lineCap = "round";
    for (const [from, to, wide, color] of [
      [5, 7, 0.03, dark],
      [5, 7, 0.013, dice(a.id, 6) < 0.5 ? "#e39a3c" : "#dccaa0"],
      [8, 13, 0.018, light],
    ]) {
      c.strokeStyle = color;
      c.lineWidth = s * wide;
      c.beginPath();
      for (const [x, y] of spine.slice(from, to + 1)) c.lineTo(x, y);
      c.stroke();
    }
    eyes(c, s, [0.4, 0.036], 0.026, "#b99a5a");
  },

  sucker(c, a, scene) {
    c.rotate(a.heading);
    const s = a.size;
    const [body, light, dark] = pick(
      [
        ["#a8483a", "#dd8d6e", "#5b201b"],
        ["#7f7440", "#bfb47a", "#403a1c"],
        ["#9a5a48", "#d49a80", "#512a22"],
      ],
      a.id,
      6,
    );
    // Flat, with a head like a wide triangle, a snout like a duck's bill, and a thin tail.
    const spine = lie(a, spineOf(a, scene, { points: 16, long: 0.84, wave: 0.07, still: 0.006 }), 0.3);
    const width = (t) =>
      s * (t < 0.09 ? 0.05 + t * 0.25 : t < 0.32 ? mix(0.072, 0.15, sin(((t - 0.09) / 0.23) * PI * 0.5)) : mix(0.15, 0.022, ((t - 0.32) / 0.68) ** 0.62));
    // A fin along the back half of its back and belly, joined to the tail.
    c.globalAlpha = 0.6;
    bodyOf(c, spine.slice(8), (t) => s * 0.055 * sin(PI * min(0.93, 0.3 + t * 0.66)) + s * 0.012, light);
    c.globalAlpha = 1;
    paddle(c, spine, s, 0.03, light, dark);
    fans(c, a, scene, { at: [0.14, 0.115], long: 0.1, from: 0.3, to: 0.85, color: light, rays: dark });
    bodyOf(c, spine, (t) => width(t) + s * 0.008, dark);
    const shade = c.createRadialGradient(s * 0.2, -s * 0.03, s * 0.02, s * 0.12, 0, s * 0.55);
    shade.addColorStop(0, light);
    shade.addColorStop(0.42, body);
    shade.addColorStop(1, dark);
    bodyOf(c, spine, width, shade);
    c.save();
    c.clip();
    speckle(c, a.id + 1700, 36, s * 0.44, dark, s * 0.012);
    speckle(c, a.id + 1710, 20, s * 0.44, "rgba(250,226,190,0.45)", s * 0.008);
    c.strokeStyle = dark;
    c.globalAlpha = 0.55;
    c.lineWidth = s * 0.018;
    c.beginPath();
    for (const x of [0.36, 0.29]) {
      c.moveTo(s * x, -s * 0.12);
      c.quadraticCurveTo(s * (x - 0.03), 0, s * x, s * 0.12);
    }
    c.stroke();
    c.restore();
    // The two blue spots behind its eyes, each with a dark and a yellow ring.
    for (const side of [1, -1])
      for (const [r, color] of [
        [0.036, "#e3c25c"],
        [0.028, "#2a1420"],
        [0.019, "#3f8fe6"],
      ]) {
        c.fillStyle = color;
        c.beginPath();
        c.ellipse(s * 0.165, side * s * 0.05, s * r * 1.15, s * r, 0, 0, TAU);
        c.fill();
      }
    eyes(c, s, [0.315, 0.075], 0.024, "#d6b45e");
  },
};

/** A color between two others, both written as `#rrggbb`. */
function mixed(one, other, t) {
  const parts = (color) => [1, 3, 5].map((i) => parseInt(color.slice(i, i + 2), 16));
  const to = parts(other);
  return `rgb(${parts(one).map((n, i) => Math.round(mix(n, to[i], t)))})`;
}
