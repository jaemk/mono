// The animals and the algae of Bar Harbor, drawn as those in draw.js are.

import {
  TAU,
  bodyOf,
  dice,
  flower,
  mix,
  pick,
  snailHead,
  speckle,
  spineOf,
  sprite,
  stamp,
  starArms,
  starShape,
  surge,
} from "./brush.js";

const { sin, cos, PI, max, min, abs, sqrt } = Math;

// ---- shells, 100 long, mouth to the right, tip to the left

/** The colors of snail shells: body, light, dark, and bands if there are any. */
export const DOGWHELK = [
  ["#cfc6b2", "#f2ecdd", "#847a66"],
  ["#d9a03c", "#f4cf80", "#8a5a1c"],
  ["#8a5a3c", "#bd8a64", "#4c2d1c"],
  ["#d8cfba", "#f4eee0", "#8b7c64", "#6b4029"],
  ["#c96f34", "#eba56b", "#7c3c18"],
  ["#a8a294", "#d6d1c4", "#625c50", "#4b3a34"],
];
export const SMOOTH = [
  ["#e0a81f", "#ffe07a", "#94640c"],
  ["#d9791f", "#ffb765", "#8a430c"],
  ["#8d8a35", "#c9c673", "#4d4a18"],
  ["#c9a13a", "#f3dc92", "#7a5a18"],
  ["#5c4a2e", "#957c54", "#2f2415"],
];

/** A dogwhelk: stout, thick, and pointed, with fine ridges along the whorls. */
function dogwhelk(variant) {
  return sprite(`dogwhelk${variant}`, 130, (c) => {
    const [body, light, dark, band] = DOGWHELK[variant];
    for (const [i, [x, y, r]] of [
      [17, 1, 32],
      [-12, -2, 24],
      [-29, -3, 15],
      [-41, -3, 8],
      [-48, -2, 4],
    ].entries()) {
      const shade = c.createRadialGradient(x - r * 0.15, y - r * 0.5, r * 0.08, x, y, r * 1.12);
      shade.addColorStop(0, light);
      shade.addColorStop(0.5, body);
      shade.addColorStop(1, dark);
      c.fillStyle = shade;
      c.beginPath();
      c.ellipse(x, y, r * (i ? 1 : 1.06), r * 0.9, 0.06, 0, TAU);
      c.fill();
      c.save();
      c.clip();
      if (band) {
        c.strokeStyle = band;
        c.globalAlpha = 0.85;
        c.lineWidth = r * 0.2;
        for (const off of [-0.42, 0.24]) {
          c.beginPath();
          c.ellipse(x - r * 1.5, y, r * (1.5 + off), r * 1.5, 0, -1.2, 1.2);
          c.stroke();
        }
      }
      c.globalAlpha = 0.28;
      c.strokeStyle = dark;
      c.lineWidth = r * 0.045;
      for (let ridge = -5; ridge <= 5; ridge++) {
        c.beginPath();
        c.ellipse(x - r * 1.5, y, r * (1.5 + ridge * 0.17), r * 1.5, 0, -1.2, 1.2);
        c.stroke();
      }
      c.restore();
    }
    // A thick pale lip.
    c.strokeStyle = "#f3ead8";
    c.lineWidth = 5;
    c.beginPath();
    c.ellipse(20, 3, 29, 24, 0.1, -0.85, 0.95);
    c.stroke();
  });
}

/** A smooth periwinkle is nearly round, and shines. */
function smooth(variant) {
  return sprite(`smooth${variant}`, 130, (c) => {
    const [body, light, dark] = SMOOTH[variant];
    for (const [x, y, r] of [
      [4, 1, 44],
      [-24, -8, 20],
      [-31, -9, 9],
    ]) {
      const shade = c.createRadialGradient(x - r * 0.25, y - r * 0.4, r * 0.05, x, y, r * 1.05);
      shade.addColorStop(0, light);
      shade.addColorStop(0.5, body);
      shade.addColorStop(1, dark);
      c.fillStyle = shade;
      c.beginPath();
      c.ellipse(x, y, r, r * 0.94, 0.1, 0, TAU);
      c.fill();
    }
    c.fillStyle = "rgba(255,255,255,0.5)";
    c.beginPath();
    c.ellipse(-2, -21, 11, 5.5, -0.3, 0, TAU);
    c.fill();
    c.strokeStyle = dark;
    c.globalAlpha = 0.55;
    c.lineWidth = 2.5;
    c.beginPath();
    c.ellipse(12, 3, 34, 34, 0.1, -0.85, 0.85);
    c.stroke();
  });
}

export const SHELLS = { dogwhelk, smooth };

/** A patch of breadcrumb sponge, 100 across, with chimneys that the water goes out of. */
function crumb(variant) {
  return sprite(`crumb${variant}`, 130, (c) => {
    const [body, light, dark] = [
      ["#8d9a3c", "#c3cc72", "#59631f"],
      ["#7c8f45", "#b0c27c", "#495a24"],
      ["#b39b3f", "#dcc97a", "#746221"],
      ["#97a354", "#cfd694", "#5d682c"],
    ][variant];
    const edge = (k) => {
      c.beginPath();
      for (let i = 0; i <= 44; i++) {
        const turn = (i / 44) * TAU;
        const far =
          (37 + 8 * sin(turn * 2 + variant) + 5 * sin(turn * 3 + variant * 2.1) + 2.4 * sin(turn * 7 + variant)) * k;
        c.lineTo(cos(turn) * far, sin(turn) * far * 0.86);
      }
      c.closePath();
    };
    c.fillStyle = dark;
    edge(1.03);
    c.fill();
    const shade = c.createRadialGradient(-10, -12, 3, 0, 0, 52);
    shade.addColorStop(0, light);
    shade.addColorStop(0.55, body);
    shade.addColorStop(1, dark);
    c.fillStyle = shade;
    edge(0.97);
    c.fill();
    c.save();
    c.clip();
    speckle(c, variant + 1200, 170, 46, "rgba(255,255,220,0.2)", 1);
    speckle(c, variant + 1210, 170, 46, "rgba(44,50,14,0.24)", 1);
    c.restore();
    for (let i = 0; i < 13; i++) {
      const turn = i * 2.4 + variant;
      const out = 8.6 * sqrt(i + 0.4);
      const [x, y] = [cos(turn) * out, sin(turn) * out * 0.86];
      const r = 4.6 + 2 * dice(variant + 60, i);
      const cone = c.createRadialGradient(x - r * 0.3, y - r * 0.4, r * 0.1, x, y, r * 1.2);
      cone.addColorStop(0, light);
      cone.addColorStop(0.7, body);
      cone.addColorStop(1, "rgba(80,90,30,0)");
      c.fillStyle = cone;
      c.beginPath();
      c.arc(x, y, r * 1.2, 0, TAU);
      c.fill();
      c.fillStyle = "#33390f";
      c.beginPath();
      c.arc(x + r * 0.06, y + r * 0.06, r * 0.36, 0, TAU);
      c.fill();
    }
  });
}

/** Green above, with orange along the edges and red at the joints. One in many is blue. */
const LOBSTER = [
  ["#3c4a35", "#74835a", "#1a2219", "#b5622c"],
  ["#4d4028", "#8c7747", "#231c10", "#bd6a2c"],
  ["#36433f", "#697c70", "#171e1d", "#a9562c"],
  ["#424a2c", "#7f8a4d", "#1d2213", "#b8662e"],
  ["#554030", "#94735a", "#261b14", "#c0652f"],
  ["#3a4636", "#6f7f5f", "#19201a", "#b05c2a"],
  ["#1f4f8c", "#5d9ad6", "#0f2748", "#cf8f5a"],
];

/** A lobster, facing right, its body `a.size` long. */
export function lobster(c, a, scene, empty) {
  const s = a.size;
  const [shell, light, dark, orange] = pick(LOBSTER, a.id, 12);
  const low = a.doing === "hide" || empty;
  const step = a.stride * 0.11;
  c.lineCap = "round";
  c.lineJoin = "round";
  const line = (color, wide, points) => {
    c.strokeStyle = color;
    c.lineWidth = s * wide;
    c.beginPath();
    for (const [x, y] of points) c.lineTo(x * s, y * s);
    c.stroke();
  };
  if (!empty)
    for (const side of [1, -1]) {
      // Feelers longer than it is, red, and never still.
      const feel = 0.1 * sin(scene.time * 0.9 + a.id + side * 1.3) + (a.moving ? 0.05 : 0);
      c.strokeStyle = "#8e3d24";
      c.lineWidth = s * 0.011;
      c.beginPath();
      c.moveTo(s * 0.45, side * s * 0.035);
      c.bezierCurveTo(
        s * 0.72,
        side * s * (0.1 + feel),
        s * (low ? 0.8 : 0.96),
        side * s * (0.24 + feel),
        s * (low ? 0.66 : 1.08),
        side * s * ((low ? 0.44 : 0.4) + feel * 1.6),
      );
      c.stroke();
    }
  for (const side of [1, -1])
    for (let i = 0; i < 4; i++) {
      const swing = a.moving && !empty ? sin(step + i * 1.7 + (side > 0 ? 0 : PI)) : 0;
      const turn = 0.72 + i * 0.4 + swing * 0.18;
      const [hx, hy] = [0.24 - i * 0.055, 0.07];
      const reach = low ? 0.1 : 0.14;
      const [kx, ky] = [hx + cos(turn) * reach, hy + sin(turn) * reach];
      const [ex, ey] = [kx + cos(turn + 0.35) * reach * 0.95, ky + sin(turn + 0.35) * reach * 0.95];
      const leg = [
        [hx, hy * side],
        [kx, ky * side],
        [ex, ey * side],
      ];
      line(dark, 0.026, leg);
      line(light, 0.015, leg);
    }
  // The tail: a fan, then six rings, each lying over the next.
  for (const [turn, long] of [
    [0.62, 0.13],
    [-0.62, 0.13],
    [0.3, 0.15],
    [-0.3, 0.15],
    [0, 0.15],
  ]) {
    c.save();
    c.translate(-s * 0.36, 0);
    c.rotate(turn);
    c.fillStyle = shell;
    c.strokeStyle = orange;
    c.lineWidth = s * 0.008;
    c.beginPath();
    c.ellipse(-s * long * 0.55, 0, s * long * 0.56, s * 0.036, 0, 0, TAU);
    c.fill();
    c.stroke();
    c.restore();
  }
  const curl = a.moving && !empty ? 0.012 * sin(step) : 0;
  for (let i = 5; i >= 0; i--) {
    const x = 0.0 - i * 0.066;
    const wide = 0.1 - i * 0.0075;
    const y = curl * i;
    const shade = c.createLinearGradient(0, -s * wide, 0, s * wide);
    shade.addColorStop(0, dark);
    shade.addColorStop(0.38, light);
    shade.addColorStop(0.62, shell);
    shade.addColorStop(1, dark);
    c.fillStyle = shade;
    c.beginPath();
    c.moveTo(s * (x + 0.045), s * (y - wide * 0.94));
    c.lineTo(s * (x - 0.03), s * (y - wide));
    c.quadraticCurveTo(s * (x - 0.056), s * y, s * (x - 0.03), s * (y + wide));
    c.lineTo(s * (x + 0.045), s * (y + wide * 0.94));
    c.closePath();
    c.fill();
    c.strokeStyle = orange;
    c.globalAlpha = 0.75;
    c.lineWidth = s * 0.007;
    c.beginPath();
    c.moveTo(s * (x - 0.03), s * (y - wide));
    c.quadraticCurveTo(s * (x - 0.056), s * y, s * (x - 0.03), s * (y + wide));
    c.stroke();
    c.globalAlpha = 1;
  }
  // Two claws, a stout one that crushes and a slim one that cuts. The stout one is on the left of
  // some and on the right of others.
  const stout = dice(a.id, 14) < 0.5 ? 1 : -1;
  for (const side of [1, -1]) {
    if (!empty && a.claw === (side < 0 ? 1 : 2)) continue;
    const eat = a.doing === "eat" ? 0.03 * sin(scene.time * 2.2 + side) : 0;
    const [ex, ey] = low ? [0.42, 0.13] : [0.46, 0.2];
    const [cx, cy] = low ? [0.5, 0.085] : [0.6 - abs(eat), 0.17 + eat];
    const arm = [
      [0.3, 0.06 * side],
      [ex, ey * side],
      [cx, cy * side],
    ];
    line(dark, 0.062, arm);
    line(shell, 0.046, arm);
    c.fillStyle = orange;
    c.beginPath();
    c.arc(ex * s, ey * side * s, s * 0.018, 0, TAU);
    c.fill();
    const big = side === stout ? 1 : 0.76;
    const gape = 0.1 + (a.doing === "eat" ? 0.1 * (1 + sin(scene.time * 3 + side)) : 0.03);
    c.save();
    c.translate(cx * s, cy * side * s);
    c.scale(1, side);
    c.rotate(low ? -0.32 : -0.16);
    const shade = c.createRadialGradient(s * 0.07, -s * 0.03, s * 0.01, s * 0.09, 0, s * 0.17);
    shade.addColorStop(0, light);
    shade.addColorStop(0.55, shell);
    shade.addColorStop(1, dark);
    // The finger that moves, on the inside.
    c.save();
    c.translate(s * 0.13, -s * 0.026 * big);
    c.rotate(-gape);
    c.fillStyle = shell;
    c.beginPath();
    c.moveTo(-s * 0.02, -s * 0.022);
    c.quadraticCurveTo(s * 0.08, -s * 0.042 * big, s * 0.135, s * 0.012);
    c.quadraticCurveTo(s * 0.06, s * 0.008, -s * 0.02, s * 0.018);
    c.fill();
    c.restore();
    c.fillStyle = shade;
    c.strokeStyle = dark;
    c.lineWidth = s * 0.006;
    c.beginPath();
    c.moveTo(-s * 0.01, -s * 0.024);
    c.quadraticCurveTo(s * 0.06, -s * 0.066 * big, s * 0.14, -s * 0.034 * big);
    c.quadraticCurveTo(s * 0.15, s * 0.004, s * 0.16, s * 0.004);
    c.quadraticCurveTo(s * 0.23, s * 0.004, s * 0.275, -s * 0.012);
    c.quadraticCurveTo(s * 0.24, s * 0.056 * big, s * 0.13, s * 0.07 * big);
    c.quadraticCurveTo(s * 0.03, s * 0.07 * big, -s * 0.01, s * 0.024);
    c.closePath();
    c.fill();
    c.stroke();
    // Reddish at the tips.
    c.fillStyle = orange;
    c.globalAlpha = 0.8;
    c.beginPath();
    c.ellipse(s * 0.25, s * 0.002, s * 0.024, s * 0.009, -0.3, 0, TAU);
    c.fill();
    c.restore();
  }
  // The front half in one piece, with a point between the eyes.
  const shade = c.createRadialGradient(s * 0.2, -s * 0.035, s * 0.01, s * 0.18, 0, s * 0.26);
  shade.addColorStop(0, light);
  shade.addColorStop(0.45, shell);
  shade.addColorStop(1, dark);
  c.fillStyle = shade;
  c.beginPath();
  c.moveTo(s * 0.5, 0);
  c.lineTo(s * 0.42, s * 0.022);
  c.bezierCurveTo(s * 0.38, s * 0.07, s * 0.2, s * 0.118, s * 0.03, s * 0.1);
  c.quadraticCurveTo(s * 0.0, 0, s * 0.03, -s * 0.1);
  c.bezierCurveTo(s * 0.2, -s * 0.118, s * 0.38, -s * 0.07, s * 0.42, -s * 0.022);
  c.closePath();
  c.fill();
  c.strokeStyle = dark;
  c.lineWidth = s * 0.008;
  c.stroke();
  c.save();
  c.clip();
  c.translate(s * 0.2, 0);
  speckle(c, a.id + 1300, 44, s * 0.22, "rgba(12,16,10,0.4)", s * 0.008);
  speckle(c, a.id + 1310, 22, s * 0.22, "rgba(226,190,130,0.32)", s * 0.006);
  c.restore();
  // The groove across its neck, and the seam that splits when it molts.
  c.strokeStyle = "rgba(10,12,8,0.6)";
  c.lineWidth = s * 0.007;
  c.beginPath();
  c.moveTo(s * 0.2, -s * 0.09);
  c.quadraticCurveTo(s * 0.13, 0, s * 0.2, s * 0.09);
  c.moveTo(s * 0.16, 0);
  c.lineTo(s * 0.025, 0);
  c.stroke();
  if (empty) return;
  c.fillStyle = "#0d0b08";
  for (const side of [1, -1]) {
    c.beginPath();
    c.arc(s * 0.43, side * s * 0.036, s * 0.014, 0, TAU);
    c.fill();
  }
}

/** Where the water takes the tips of something that grows, in millimeters. */
function rushOf(a, scene, still, strong) {
  const [wx, wy] = scene.way;
  const phase = scene.time * 0.95 - (a.x * wx + a.y * wy) * 0.006;
  const by = still * surge(scene, a.x, a.y) + scene.waves * (0.3 + strong * sin(phase));
  return [wx * by * a.size, wy * by * a.size];
}

const BLOOD = [
  ["#b8271c", "#ea6044", "#6f120f"],
  ["#cf5a1e", "#f39352", "#7f3010"],
  ["#8f2f5a", "#c86a90", "#551634"],
  ["#c2452f", "#f0896a", "#762116"],
];

// ---- those that live there

export const maine = {
  moss(c, a, scene) {
    // Irish moss: flat fronds that fork again and again and widen into fans, violet to brown, with
    // a shine of blue on the tips under water.
    const flat = a.doing === "shut";
    const push = flat ? 0 : surge(scene, a.x, a.y);
    const [dx, dy] = flat ? [0, 0] : rushOf(a, scene, 0.12, 0.35);
    const [dark, body, pale] = pick(
      [
        ["#2e1018", "#6d2b3c", "#a8566a"],
        ["#331522", "#74344e", "#a5647e"],
        ["#2b1a14", "#6d4a30", "#a58452"],
        ["#28140f", "#7a3230", "#bb6a5c"],
      ],
      a.id,
      8,
    );
    const parts = [];
    const tips = [];
    const [stalk, WIDEN] = [a.size * 0.036, 1.13];
    const grow = (x, y, turn, long, wide, depth, seed, up) => {
      const to = turn + (flat ? 0 : push * 0.16 + 0.04 * sin(scene.time * 0.7 + seed));
      const [ex, ey] = [
        x + cos(to) * long + dx * up * up * 0.3,
        y + sin(to) * long + dy * up * up * 0.3,
      ];
      parts.push([x, y, ex, ey, wide]);
      if (depth === 0) return tips.push([ex, ey, to, wide]);
      for (const side of [1, -1])
        grow(
          ex,
          ey,
          to + side * (0.34 + 0.2 * dice(seed, 3)),
          long * (0.72 + 0.16 * dice(seed, 4 + side)),
          wide * WIDEN,
          depth - 1,
          seed * 2 + (side > 0 ? 1 : 0) + 7,
          up + 0.3,
        );
    };
    const stems = 9 + (a.id % 3);
    const main = dice(a.id, 9) * TAU;
    for (let i = 0; i < stems; i++) {
      const turn = main + (i / stems) * TAU + 0.4 * dice(a.id, i + 60);
      grow(0, 0, turn, a.size * 0.15 * (0.8 + 0.4 * dice(a.id, i + 70)), stalk, 3, a.id * 89 + i * 17, 0.2);
    }
    c.lineCap = "round";
    const fans = (color, k, off = 0) => {
      c.fillStyle = color;
      c.beginPath();
      for (const [x, y, turn, wide] of tips) {
        // Two lobes, where the next fork would be.
        for (const side of [1, -1]) {
          const to = turn + side * 0.5;
          const [px, py] = [x + (cos(to) * 0.55 + off) * wide, y + (sin(to) * 0.55 + off) * wide];
          c.moveTo(px + cos(to) * wide * 0.85 * k, py + sin(to) * wide * 0.85 * k);
          c.ellipse(px, py, wide * 0.85 * k, wide * 0.52 * k, to, 0, TAU);
        }
      }
      c.fill();
    };
    for (const [color, k, off] of [
      [dark, 1.3, 0],
      [body, 1, 0],
      [pale, 0.2, -0.004],
    ]) {
      if (off === 0) fans(color, k * 1.02);
      c.strokeStyle = color;
      // By how wide they are, so that few lines have to be started.
      for (let depth = 0; depth <= 3; depth++) {
        const wide = stalk * WIDEN ** depth;
        c.lineWidth = wide * k;
        c.beginPath();
        for (const [x, y, ex, ey, its] of parts)
          if (abs(its - wide) < 1e-6) {
            c.moveTo(x + off * a.size, y + off * a.size);
            c.lineTo(ex + off * a.size, ey + off * a.size);
          }
        c.stroke();
      }
    }
    c.globalAlpha = 0.55;
    fans(flat ? pale : "#7f86c4", 0.62, -0.08);
    c.globalAlpha = 1;
  },

  kelp(c, a, scene) {
    // Sugar kelp: one long blade for each stalk, with a ruffle down both sides, that swings
    // around where it holds on.
    const flat = a.doing === "shut";
    const push = flat ? 0 : surge(scene, a.x, a.y);
    const [dx, dy] = flat ? [0, 0] : rushOf(a, scene, 0.1, 0.4);
    const main = dice(a.id, 9) * TAU;
    c.lineCap = "round";
    c.lineJoin = "round";
    c.strokeStyle = "#4a3112";
    c.lineWidth = a.size * 0.01;
    c.beginPath();
    for (let i = 0; i < 9; i++) {
      const turn = (i / 9) * TAU + dice(a.id, i);
      c.moveTo(0, 0);
      c.quadraticCurveTo(
        cos(turn) * a.size * 0.03,
        sin(turn) * a.size * 0.03,
        cos(turn + 0.5) * a.size * 0.05,
        sin(turn + 0.5) * a.size * 0.05,
      );
    }
    c.stroke();
    const blades = 2 + (a.id % 2);
    for (let i = 0; i < blades; i++) {
      const [body, light, dark] = pick(
        [
          ["#94651c", "#cf9c3f", "#50330c"],
          ["#7f5a1c", "#b98c3a", "#45300d"],
          ["#9c7026", "#d8ac54", "#573b10"],
        ],
        a.id + i * 31,
        6,
      );
      const turn = main + (i - (blades - 1) / 2) * 1.15 + 0.4 * (dice(a.id, i + 20) - 0.5);
      const long = a.size * (0.94 - 0.24 * dice(a.id, i + 30));
      const curl = 1.1 * (dice(a.id, i + 40) - 0.5) + 0.3 * push;
      const count = 30;
      const spine = Array.from({ length: count + 1 }, (_, k) => {
        const t = k / count;
        const way = turn + curl * t + 0.05 * sin(scene.time * 0.6 - t * 5 + i + a.id) * t * (flat ? 0 : 1);
        return [cos(way) * long * t + dx * t * t * 0.9, sin(way) * long * t + dy * t * t * 0.9, t];
      });
      const side = (k) => {
        const [[x, y], [ex, ey]] = [spine[max(0, k - 1)], spine[min(count, k + 1)]];
        const far = Math.hypot(ex - x, ey - y) || 1;
        return [-(ey - y) / far, (ex - x) / far];
      };
      /** Half as wide as it is. The stalk takes the first tenth. */
      const width = (t) => (t < 0.1 ? 0.008 : 0.008 + 0.068 * sin(PI * min(1, ((t - 0.1) / 0.9) * 0.9 + 0.06)) ** 0.7) * a.size;
      const edge = (k, share) => {
        const [x, y, t] = spine[k];
        const [nx, ny] = side(k);
        const frill = t < 0.12 ? 0 : 0.011 * a.size * sin(k * 2.3 + i + (flat ? 0 : scene.time * 0.8));
        const by = share * (width(t) + frill);
        return [x + nx * by, y + ny * by];
      };
      const outline = (share) => {
        c.beginPath();
        for (let k = 0; k <= count; k++) c.lineTo(...edge(k, share));
        for (let k = count; k >= 0; k--) c.lineTo(...edge(k, -share));
        c.closePath();
      };
      c.globalAlpha = 0.95;
      c.fillStyle = body;
      c.strokeStyle = dark;
      c.lineWidth = a.size * 0.006;
      outline(1);
      c.fill();
      c.stroke();
      // Thicker and darker down the middle, where it is dimpled in two rows.
      c.globalAlpha = 0.5;
      c.fillStyle = dark;
      outline(0.4);
      c.fill();
      c.globalAlpha = 0.7;
      c.strokeStyle = light;
      c.lineWidth = a.size * 0.0065;
      c.beginPath();
      for (let k = 5; k < count; k++)
        for (const across of [0.27, -0.27, 0.8, -0.8]) {
          const [x, y] = edge(k, across);
          const [ex, ey] = edge(min(count, k + 1), across * (abs(across) > 0.5 ? 0.72 : 1));
          c.moveTo(x, y);
          c.lineTo(mix(x, ex, 0.55), mix(y, ey, 0.55));
        }
      c.stroke();
      c.globalAlpha = 1;
    }
  },

  crumb(c, a) {
    c.rotate(dice(a.id, 2) * TAU);
    stamp(c, crumb(a.id % 4), a.size / 100);
  },

  dahlia(c, a, scene) {
    const [foot, arm, mouth] = pick(
      [
        ["#8e1f24", "#c8686a", "#7c8a44"],
        ["#6f3a2a", "#c4766a", "#a33a38"],
        ["#7a2438", "#d08a96", "#98503c"],
      ],
      a.id,
      7,
    );
    flower(c, a, scene, {
      coat: [foot, arm, mouth],
      edge: "#2f0d10",
      disc: 0.44,
      tips: "#f3dcd6",
      rings: [
        [22, 1.0, 0.115],
        [18, 0.84, 0.12],
        [14, 0.68, 0.125],
      ],
    });
  },

  greenurchin(c, a, scene) {
    const r = a.size / 2;
    const [outer, inner, light, dark] = pick(
      [
        ["#3f5228", "#94ab5c", "#7c8f4c", "#26331a"],
        ["#4b5530", "#a9ad6c", "#8a8c52", "#2d3119"],
        ["#474a3a", "#9a9c84", "#7e7f66", "#2a2c20"],
      ],
      a.id,
      5,
    );
    // Many short spines, close together.
    const push = surge(scene, a.x, a.y) * 0.05;
    c.lineCap = "round";
    for (const [layer, [color, count, from, to, wide]] of [
      [outer, 84, 0.5, 1, 0.042],
      [inner, 76, 0.3, 0.86, 0.034],
      [light, 48, 0.12, 0.56, 0.036],
    ].entries()) {
      if (layer === 1) {
        const shade = c.createRadialGradient(-r * 0.15, -r * 0.2, 0, 0, 0, r * 0.7);
        shade.addColorStop(0, light);
        shade.addColorStop(1, dark);
        c.fillStyle = shade;
        c.beginPath();
        c.arc(0, 0, r * 0.66, 0, TAU);
        c.fill();
      }
      c.strokeStyle = color;
      c.lineWidth = r * wide;
      c.beginPath();
      for (let i = 0; i < count; i++) {
        const turn = ((i + layer * 0.37) / count) * TAU + 0.04 * sin(scene.time * 0.5 + i * 1.7 + a.id);
        const long = r * to * (0.86 + 0.16 * dice(a.id, i + layer * 100));
        const start = r * from * (0.8 + 0.4 * dice(a.id, i + layer * 100 + 50));
        c.moveTo(cos(turn) * start, sin(turn) * start);
        c.lineTo(cos(turn + push) * long, sin(turn + push) * long);
      }
      c.stroke();
    }
    // Bits of shell and weed that it holds over itself.
    for (let i = 0; i < 3; i++) {
      if (dice(a.id, 40 + i) < 0.45) continue;
      const turn = dice(a.id, 44 + i) * TAU;
      c.fillStyle = ["#d9d2c2", "#7c3a48", "#a5a08c"][i];
      c.beginPath();
      c.ellipse(cos(turn) * r * 0.42, sin(turn) * r * 0.42, r * 0.17, r * 0.1, turn, 0, TAU);
      c.fill();
    }
  },

  bloodstar(c, a, scene) {
    const long = a.size / 2;
    const [body, light, dark] = pick(BLOOD, a.id, 5);
    const arms = starArms(a, scene, 0.19, 0.6);
    starShape(c, arms, long, [body, light, dark]);
    // Smooth to look at, with a fine grain.
    c.fillStyle = "rgba(255,214,190,0.42)";
    c.beginPath();
    for (const [i, spots] of arms.entries())
      for (let k = 2; k <= 34; k++) {
        const t = (k / 34) * 7.6;
        const [p, q] = [spots[Math.floor(t)], spots[Math.floor(t) + 1]];
        const [x, y, at, wide] = p.map((n, field) => mix(n, q[field], t % 1));
        const off = (dice(a.id + i, k) - 0.5) * 1.3 * wide;
        const [px, py] = [x + cos(at + PI / 2) * off, y + sin(at + PI / 2) * off];
        c.moveTo(px + long * 0.013, py);
        c.arc(px, py, long * 0.013, 0, TAU);
      }
    c.fill();
    c.fillStyle = light;
    c.beginPath();
    c.arc(cos(a.heading + 0.6) * long * 0.1, sin(a.heading + 0.6) * long * 0.1, long * 0.03, 0, TAU);
    c.fill();
  },

  dogwhelk(c, a, scene) {
    c.rotate(a.heading);
    const s = a.size;
    if (!["shut", "rest", "winter"].includes(a.doing)) {
      snailHead(c, a, scene, ["#d8cfba", "#e6dfcd"]);
      c.strokeStyle = "#e8e0cd";
      c.lineWidth = s * 0.07;
      c.beginPath();
      c.moveTo(s * 0.45, 0);
      c.lineTo(s * 0.76, s * 0.12 * sin(scene.time * 0.7 + a.id));
      c.stroke();
    }
    stamp(c, dogwhelk(variantOf(DOGWHELK, a.id)), s / 92);
  },

  smooth(c, a, scene) {
    c.rotate(a.heading);
    if (a.doing === "graze" || a.doing === "wander") snailHead(c, a, scene, ["#d9b45a", "#c79a3a"]);
    stamp(c, smooth(variantOf(SMOOTH, a.id)), a.size / 88);
  },

  lobster(c, a, scene) {
    c.rotate(a.heading);
    lobster(c, a, scene, false);
  },

  gunnel(c, a, scene) {
    c.rotate(a.heading);
    const s = a.size;
    const [body, light, dark] = pick(
      [
        ["#8a5a2c", "#c9964f", "#4c2e14"],
        ["#7a3f28", "#b87650", "#43200f"],
        ["#74682f", "#b0a45c", "#3e3716"],
      ],
      a.id,
      6,
    );
    // Like an eel, but a fish. It lies in a curve when it rests.
    const spine = spineOf(a, scene, { points: 22, long: 1, beat: 11, wave: 0.075, still: 0.008 });
    if (!a.moving) {
      const bend = (dice(a.id, 8) - 0.5) * 1.3;
      for (const point of spine) {
        const back = 0.5 - point[0] / s;
        point[1] += bend * s * 0.55 * back * back;
        point[0] += abs(bend) * s * 0.16 * back * back;
      }
    }
    const width = (t) => s * 0.043 * sqrt(min(1, 0.18 + t * 7)) * (1 - 0.72 * max(0, t - 0.3));
    // One long fin runs all along its back and belly, and around the tail.
    c.globalAlpha = 0.6;
    bodyOf(c, spine, (t) => width(t) + s * 0.017 * min(1, t * 6), light);
    c.globalAlpha = 1;
    const shade = c.createLinearGradient(s * 0.5, 0, -s * 0.5, 0);
    shade.addColorStop(0, light);
    shade.addColorStop(0.3, body);
    shade.addColorStop(1, dark);
    bodyOf(c, spine, width, shade);
    // Pale bars, and the row of black spots it is known by, each with a pale ring.
    c.strokeStyle = light;
    c.globalAlpha = 0.4;
    c.lineWidth = s * 0.008;
    c.beginPath();
    for (let i = 4; i < 21; i++) {
      const [x, y] = spine[i];
      const wide = width(i / 22) * 0.85;
      c.moveTo(x - s * 0.006, y - wide);
      c.quadraticCurveTo(x + s * 0.012, y, x - s * 0.006, y + wide);
    }
    c.stroke();
    c.globalAlpha = 1;
    for (const [color, r] of [
      ["#efdcae", 0.0135],
      ["#15100a", 0.0092],
    ]) {
      c.fillStyle = color;
      c.beginPath();
      for (let i = 3; i < 21; i += 1.6) {
        const [p, q] = [spine[Math.floor(i)], spine[Math.floor(i) + 1]];
        const [x, y] = [mix(p[0], q[0], i % 1), mix(p[1], q[1], i % 1)];
        c.moveTo(x + s * r, y);
        c.arc(x, y, s * r, 0, TAU);
      }
      c.fill();
    }
    for (const side of [1, -1]) {
      const y = spine[1][1] + side * s * 0.022;
      c.fillStyle = "#e7c766";
      c.beginPath();
      c.arc(s * 0.462, y, s * 0.012, 0, TAU);
      c.fill();
      c.fillStyle = "#0e0b07";
      c.beginPath();
      c.arc(s * 0.464, y, s * 0.0075, 0, TAU);
      c.fill();
    }
  },
};

const variantOf = (list, id) => Math.floor(dice(id, 1) * list.length);
