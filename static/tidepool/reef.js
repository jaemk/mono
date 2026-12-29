// The animals of Oahu, drawn as those in draw.js are.

import { TAU, dice, mix, pick, speckle, sprite, stamp, surge } from "./brush.js";

const { sin, cos, PI, max, min, abs, sqrt } = Math;

// ---- shells, 100 long, mouth to the right, tip to the left

/** The colors of snail shells: body, light, dark. */
export const NERITE = [
  ["#1d1f26", "#5c6370", "#08090c"],
  ["#24221f", "#6a6458", "#0c0b09"],
  ["#1b2226", "#51666b", "#07090b"],
];
export const DRUPE = [
  ["#8c8474", "#d3cab4", "#332d28"],
  ["#7a7468", "#c2baa8", "#2a2623"],
  ["#99896f", "#dccba6", "#3b3026"],
];

/** Nearly all of a nerite is its last whorl. */
function nerite(variant) {
  return sprite(`nerite${variant}`, 130, (c) => {
    const [body, light, dark] = NERITE[variant];
    for (const [x, y, r] of [
      [5, 1, 43],
      [-27, -9, 19],
      [-36, -10, 9],
    ]) {
      const shade = c.createRadialGradient(x - r * 0.25, y - r * 0.4, r * 0.06, x, y, r * 1.05);
      shade.addColorStop(0, light);
      shade.addColorStop(0.4, body);
      shade.addColorStop(1, dark);
      c.fillStyle = shade;
      c.beginPath();
      c.ellipse(x, y, r * 1.04, r * 0.92, 0.1, 0, TAU);
      c.fill();
      // Fine grooves that run with the whorl.
      c.save();
      c.clip();
      c.strokeStyle = "rgba(150,165,180,0.16)";
      c.lineWidth = r * 0.035;
      for (let i = -4; i <= 4; i++) {
        c.beginPath();
        c.ellipse(x - r * 1.4, y, r * (1.4 + i * 0.22), r * 1.5, 0, -1.2, 1.2);
        c.stroke();
      }
      c.restore();
    }
    c.strokeStyle = "#c9c8bd";
    c.lineWidth = 3;
    c.beginPath();
    c.ellipse(16, 3, 31, 32, 0.1, -0.85, 0.85);
    c.stroke();
  });
}

/** A drupe is a stout spindle set with rows of dark knobs. */
function drupe(variant) {
  return sprite(`drupe${variant}`, 130, (c) => {
    const [body, light, dark] = DRUPE[variant];
    const shade = c.createLinearGradient(0, -32, 0, 32);
    shade.addColorStop(0, body);
    shade.addColorStop(0.35, light);
    shade.addColorStop(1, dark);
    c.fillStyle = shade;
    c.beginPath();
    c.moveTo(-50, -3);
    c.quadraticCurveTo(-24, -26, 6, -32);
    c.quadraticCurveTo(38, -26, 50, 3);
    c.quadraticCurveTo(36, 25, 4, 31);
    c.quadraticCurveTo(-26, 23, -50, -3);
    c.fill();
    c.save();
    c.clip();
    for (let column = 0; column < 9; column++) {
      const x = 40 - column * 10.5;
      const wide = 31 * sqrt(max(0.05, 1 - ((x - 5) / 57) ** 2));
      for (let row = -2; row <= 2; row++) {
        const y = row * wide * 0.42 + (column % 2) * 2;
        const r = 4.6 * sqrt(wide / 31);
        c.fillStyle = dark;
        c.beginPath();
        c.arc(x, y, r, 0, TAU);
        c.fill();
        c.fillStyle = "rgba(255,250,235,0.35)";
        c.beginPath();
        c.arc(x - r * 0.25, y - r * 0.35, r * 0.36, 0, TAU);
        c.fill();
      }
    }
    c.restore();
    // The mouth has a violet edge.
    c.strokeStyle = "#a690b4";
    c.lineWidth = 3;
    c.beginPath();
    c.ellipse(22, 4, 24, 21, 0.2, -0.8, 1);
    c.stroke();
  });
}

export const SNAILS = { nerite, drupe };

const OPIHI = [
  ["#4a4640", "#b3a88f", "#1f1c1a"],
  ["#3e4240", "#9da394", "#191b1b"],
  ["#5a4a38", "#c4ab82", "#271d15"],
];

/** An opihi 100 long: a cone with ribs from its top to a scalloped edge. */
export function opihi(variant, empty) {
  return sprite(`opihi${variant}${empty}`, 120, (c) => {
    const [body, light, dark] = OPIHI[variant];
    const ribs = 34;
    const [tx, ty] = [7, -2];
    const edge = (i) => {
      const turn = (i / (ribs * 2)) * TAU;
      const out = i % 2 ? 0.93 : 1;
      return [cos(turn) * 50 * out, sin(turn) * 41 * out];
    };
    c.beginPath();
    for (let i = 0; i < ribs * 2; i++) c.lineTo(...edge(i));
    c.closePath();
    const shade = c.createRadialGradient(tx - 6, ty - 8, 1, 0, 0, 52);
    if (empty) {
      // Silver inside, and dark where the muscle was.
      shade.addColorStop(0, "#6b5a4c");
      shade.addColorStop(0.42, "#a59c94");
      shade.addColorStop(0.6, "#dcdbd8");
      shade.addColorStop(1, "#8d8880");
    } else {
      shade.addColorStop(0, light);
      shade.addColorStop(0.3, body);
      shade.addColorStop(1, dark);
    }
    c.fillStyle = shade;
    c.fill();
    c.strokeStyle = dark;
    c.lineWidth = 1.6;
    c.stroke();
    for (let i = 0; i < ribs * 2; i += 2) {
      const [ex, ey] = edge(i);
      const long = i % 4 ? 0.62 : 0.84;
      c.strokeStyle = light;
      c.globalAlpha = empty ? 0.3 : 0.7 + 0.2 * dice(variant + 30, i);
      c.lineWidth = i % 4 ? 1.1 : 1.9;
      c.beginPath();
      c.moveTo(mix(ex, tx, long), mix(ey, ty, long));
      c.lineTo(ex, ey);
      c.stroke();
    }
    c.globalAlpha = 1;
    if (empty) return;
    c.fillStyle = "#d6cfbd";
    c.beginPath();
    c.ellipse(tx, ty, 6, 5, 0, 0, TAU);
    c.fill();
  });
}

// ---- other things that do not change

const CORALS = [
  ["#8a5f4a", "#c79a78", "#47291f"],
  ["#93626c", "#d09ba0", "#4a2831"],
  ["#7d6a45", "#bfa974", "#3f3320"],
];

/** A cauliflower coral 100 wide: a head of stout, warty branches with wavy ends. */
function coral(variant, tone) {
  return sprite(
    `coral${variant}${tone}`,
    116,
    (c) => {
      const [body, light, dark] = CORALS[tone];
      c.fillStyle = dark;
      c.beginPath();
      for (let i = 0; i < 40; i++) {
        const turn = (i / 40) * TAU;
        const out = 43 + 4 * sin(turn * 5 + variant) + 3 * dice(variant, i);
        c.lineTo(cos(turn) * out, sin(turn) * out);
      }
      c.fill();
      // The branches lean outward, so the ones in the middle are seen from their ends. Each is a
      // short wavy row of knobs.
      const branches = [];
      for (const [ring, [count, out]] of [
        [15, 41],
        [12, 30],
        [8, 18.5],
        [4, 7],
      ].entries())
        for (let i = 0; i < count; i++) {
          const n = ring * 40 + i;
          const turn = ((i + 0.7 * dice(variant + 5, n)) / count) * TAU + ring;
          const far = out + 6 * (dice(variant + 6, n) - 0.5);
          // Some along the edge, some across it.
          const lie = turn + PI / 2 + 2.4 * (dice(variant + 7, n) - 0.5);
          const bend = 1.6 * (dice(variant + 9, n) - 0.5);
          const knobs = 3 + Math.floor(2.4 * dice(variant + 8, n));
          branches.push(
            Array.from({ length: knobs }, (_, k) => {
              const along = (k - (knobs - 1) / 2) * 4.1;
              const way = lie + bend * (k / knobs - 0.5);
              return [
                cos(turn) * far + cos(way) * along,
                sin(turn) * far + sin(way) * along,
                3.5 + 1.9 * dice(variant + 10, n * 6 + k),
              ];
            }),
          );
        }
      const knob = ([x, y, r], color, k, dx = 0, dy = 0) => {
        c.fillStyle = color;
        c.beginPath();
        c.arc(x + dx, y + dy, r * k, 0, TAU);
        c.fill();
      };
      for (const [n, branch] of branches.entries()) {
        for (const at of branch) knob(at, "rgba(18,8,8,0.42)", 1.3, 0.9, 1.3);
        for (const at of branch) knob(at, body, 1.06);
        for (const at of branch) knob(at, light, 0.74, -0.5, -0.7);
        for (const at of branch) knob(at, "rgba(255,240,224,0.3)", 0.4, -0.9, -1.2);
        // Warts, each with polyps on it.
        for (const [k, [x, y, r]] of branch.entries()) {
          c.save();
          c.translate(x, y);
          speckle(c, variant * 900 + n * 7 + k, 7, r * 0.95, "rgba(255,242,226,0.62)", 0.52);
          speckle(c, variant * 900 + n * 7 + k + 700, 5, r, "rgba(60,28,22,0.42)", 0.5);
          c.restore();
        }
      }
    },
    640,
  );
}

/** A piece of dead coral 100 wide that a brittle star lives under. */
function rubble(variant) {
  return sprite(
    `rubble${variant}`,
    116,
    (c) => {
      const outline = () => {
        c.beginPath();
        for (let i = 0; i < 26; i++) {
          const turn = (i / 26) * TAU;
          const out = 40 + 9 * sin(turn * 2 + variant * 2) + 6 * sin(turn * 5 + variant) + 4 * dice(variant + 60, i);
          c.lineTo(cos(turn) * out, sin(turn) * out * 0.78);
        }
        c.closePath();
      };
      outline();
      const shade = c.createRadialGradient(-12, -14, 3, 0, 0, 56);
      shade.addColorStop(0, "#d9d0bd");
      shade.addColorStop(0.6, "#aea48f");
      shade.addColorStop(1, "#6d6555");
      c.fillStyle = shade;
      c.fill();
      c.save();
      outline();
      c.clip();
      // Pink algae have grown over a part of it.
      c.fillStyle = "rgba(188,112,134,0.5)";
      for (let i = 0; i < 7; i++) {
        c.beginPath();
        c.ellipse(60 * (dice(variant + 61, i) - 0.5), 46 * (dice(variant + 62, i) - 0.5), 12, 7, i, 0, TAU);
        c.fill();
      }
      speckle(c, variant + 630, 90, 50, "rgba(72,62,50,0.5)", 1.5);
      speckle(c, variant + 640, 60, 50, "rgba(250,245,232,0.5)", 1.1);
      c.restore();
      c.strokeStyle = "rgba(44,36,28,0.7)";
      c.lineWidth = 1.6;
      outline();
      c.stroke();
    },
    384,
  );
}

/** A helmet urchin 100 long: blunt spines like tiles over its back, and a skirt of flat ones. */
function helmet(variant) {
  return sprite(
    `helmet${variant}`,
    120,
    (c) => {
      const [body, light, dark] = [
        ["#3f2333", "#7f5468", "#1b0d16"],
        ["#352842", "#6d5a80", "#160f1e"],
        ["#472a26", "#87605a", "#1f100e"],
      ][variant];
      const petals = 26;
      for (let i = 0; i < petals; i++) {
        c.save();
        c.rotate((i / petals) * TAU);
        c.scale(1, 0.92);
        c.fillStyle = i % 2 ? body : light;
        c.strokeStyle = dark;
        c.lineWidth = 1.2;
        c.beginPath();
        c.moveTo(32, -3);
        c.quadraticCurveTo(45, -6.6, 51 + 2 * dice(variant + 80, i), 0);
        c.quadraticCurveTo(45, 6.6, 32, 3);
        c.closePath();
        c.fill();
        c.stroke();
        c.restore();
      }
      const dome = c.createRadialGradient(-10, -12, 2, 0, 0, 42);
      dome.addColorStop(0, light);
      dome.addColorStop(0.55, body);
      dome.addColorStop(1, dark);
      c.fillStyle = dark;
      c.beginPath();
      c.ellipse(0, 0, 40, 37, 0, 0, TAU);
      c.fill();
      c.fillStyle = dome;
      // Tiles in a sunflower's order, smaller toward the edge.
      for (let i = 0; i < 150; i++) {
        const out = sqrt((i + 0.5) / 150);
        const turn = i * 2.39996;
        c.beginPath();
        const r = 3.5 - 0.7 * out;
        for (let k = 0; k < 6; k++) {
          const at = (k / 6) * TAU + turn;
          c.lineTo(cos(turn) * out * 37.5 + cos(at) * r, sin(turn) * out * 34.5 + sin(at) * r);
        }
        c.fill();
      }
    },
    384,
  );
}

/** A snakehead cowrie 100 long, front to the right. */
function cowrie(variant) {
  return sprite(`cowrie${variant}`, 120, (c) => {
    const oval = (k) => {
      c.beginPath();
      c.ellipse(0, 0, 50 * k, 38 * k, 0, 0, TAU);
    };
    c.fillStyle = "#2b1811";
    oval(1);
    c.fill();
    // Pale at both ends.
    c.fillStyle = "#cbb79d";
    for (const side of [1, -1]) {
      c.beginPath();
      c.ellipse(side * 47, 0, 5, 10, 0, 0, TAU);
      c.fill();
    }
    const shade = c.createRadialGradient(-6, -9, 1, 0, 0, 38);
    shade.addColorStop(0, "#9a6238");
    shade.addColorStop(0.7, "#6b3d22");
    shade.addColorStop(1, "#3a2016");
    c.fillStyle = shade;
    oval(0.77);
    c.fill();
    c.fillStyle = "#efe3cb";
    for (let i = 0; i < 58; i++) {
      const out = sqrt((i + 0.6) / 58);
      const turn = i * 2.39996 + variant;
      const r = (0.8 + 1.7 * dice(variant + 85, i)) * (1.15 - 0.5 * out);
      c.beginPath();
      c.arc(cos(turn) * out * 33, sin(turn) * out * 24, r, 0, TAU);
      c.fill();
    }
    // Polished, so it mirrors the sky.
    c.fillStyle = "rgba(255,255,255,0.32)";
    c.beginPath();
    c.ellipse(-12, -14, 13, 4.5, -0.35, 0, TAU);
    c.fill();
  });
}

/** A turnstone's body in its winter coat, 100 from breast to tail, without its head. */
function brownBird(variant) {
  return sprite(`turnstone${variant}`, 130, (c) => {
    const outline = () => {
      c.beginPath();
      c.moveTo(45, 0);
      c.bezierCurveTo(43, 23, 16, 29, -10, 23);
      c.bezierCurveTo(-32, 18, -46, 9, -56, 4);
      c.lineTo(-56, -4);
      c.bezierCurveTo(-46, -9, -32, -18, -10, -23);
      c.bezierCurveTo(16, -29, 43, -23, 45, 0);
      c.closePath();
    };
    c.fillStyle = "#6b5644";
    outline();
    c.fill();
    c.save();
    c.clip();
    // The dark bib comes around the shoulders.
    c.fillStyle = "#2f2520";
    c.beginPath();
    c.ellipse(40, 0, 17, 30, 0, 0, TAU);
    c.fill();
    c.lineWidth = 1;
    for (let row = 8; row >= 0; row--)
      for (const side of [1, -1])
        for (let i = 0; i < 3; i++) {
          const tone = 66 + 40 * dice(variant * 50 + row * 5 + i, side + 2);
          c.fillStyle = `rgb(${tone + 26},${tone + 6},${tone - 12})`;
          c.strokeStyle = "rgba(226,206,178,0.5)";
          c.beginPath();
          c.ellipse(24 - row * 8.3, side * (5 + i * 7) * (1 - row * 0.055), 10.5, 4.8, side * -0.16, 0, TAU);
          c.fill();
          c.beginPath();
          c.ellipse(24 - row * 8.3, side * (5 + i * 7) * (1 - row * 0.055), 10.5, 4.8, side * -0.16, PI / 2, (3 * PI) / 2);
          c.stroke();
        }
    c.restore();
    c.strokeStyle = "rgba(24,16,12,0.7)";
    c.lineWidth = 1.5;
    c.beginPath();
    for (const side of [1, -1]) {
      c.moveTo(24, side * 4);
      c.quadraticCurveTo(-14, side * 6.5, -54, side * 1.5);
    }
    c.stroke();
  });
}

// ---- shapes of more than one of them

/** From the snout back, places along a body that swims or lies still. */
function spineOf(a, scene, { points = 14, from = 0.5, long = 0.86, beat = 15, wave = 0.06, still = 0.01 }) {
  const s = a.size;
  const strong = a.moving ? wave : still;
  return Array.from({ length: points + 1 }, (_, i) => {
    const t = i / points;
    return [s * (from - t * long), sin(t * 4.4 - scene.time * (a.moving ? beat : 1.1) + a.id) * s * strong * t * t];
  });
}

/** Fills a body around its spine, `width` being half as wide as it is at 0 to 1. */
function bodyOf(c, spine, width, fill) {
  const last = spine.length - 1;
  c.fillStyle = fill;
  c.beginPath();
  for (const [i, [x, y]] of spine.entries()) c.lineTo(x, y - width(i / last));
  for (const [i, [x, y]] of [...spine.entries()].reverse()) c.lineTo(x, y + width(i / last));
  const [x, y] = spine[0];
  c.quadraticCurveTo(x + width(0) * 1.3, y, x, y - width(0));
  c.fill();
}

/**
 * An a'ama, facing up: a flat round shell, long legs, and small claws. What one has shed turns red
 * in the sun.
 */
export function aama(c, a, scene, empty) {
  const s = a.size;
  const [shell, light, dark, line] = empty
    ? ["#b8402a", "#e07a4e", "#6e1f14", "rgba(255,206,170,0.55)"]
    : pick(
        [
          ["#1f2b29", "#4a5f58", "#0a100f", "rgba(150,190,164,0.5)"],
          ["#26272c", "#555a63", "#0d0e11", "rgba(170,186,176,0.45)"],
          ["#2d2523", "#635450", "#120d0c", "rgba(186,176,150,0.45)"],
        ],
        a.id,
        12,
      );
  const low = a.doing === "hide" || empty;
  const step = a.stride * 0.13;
  c.lineCap = "round";
  c.lineJoin = "round";
  for (const side of [1, -1])
    for (let i = 0; i < 4; i++) {
      const swing = a.moving && !empty ? sin(step + i * 1.7 + (side > 0 ? 0 : PI)) : 0;
      const turn = 0.62 - i * 0.46 + swing * 0.16;
      const [hx, hy] = [side * s * 0.36, s * (-0.12 + i * 0.13)];
      const out = low ? 0.34 : 0.5;
      const [kx, ky] = [hx + side * s * out * cos(turn), hy - s * out * sin(turn) - s * 0.03];
      const tip = turn - 0.6;
      const reach = (low ? 0.26 : 0.42) + swing * 0.03;
      const [ex, ey] = [kx + side * s * reach * cos(tip), ky - s * reach * sin(tip)];
      // Flat thighs, and thin feet with pale spots.
      for (const [color, k] of [
        [dark, 1],
        [shell, 0.72],
      ]) {
        c.strokeStyle = color;
        c.lineWidth = s * 0.12 * k;
        c.beginPath();
        c.moveTo(hx, hy);
        c.lineTo(kx, ky);
        c.stroke();
        c.lineWidth = s * 0.05 * k;
        c.beginPath();
        c.moveTo(kx, ky);
        c.lineTo(ex, ey);
        c.stroke();
      }
      c.strokeStyle = line;
      c.lineWidth = s * 0.035;
      c.setLineDash([s * 0.02, s * 0.08]);
      c.beginPath();
      c.moveTo(hx, hy);
      c.lineTo(kx, ky);
      c.stroke();
      c.setLineDash([]);
    }
  for (const side of [1, -1]) {
    if (!empty && a.claw === (side < 0 ? 1 : 2)) continue;
    const eat = a.doing === "eat" || a.doing === "wander" ? 0.05 * sin(scene.time * 2.6 + side) : 0;
    c.strokeStyle = shell;
    c.lineWidth = s * 0.1;
    c.beginPath();
    c.moveTo(side * s * 0.28, -s * 0.28);
    c.lineTo(side * s * 0.36, -s * 0.46);
    c.stroke();
    c.save();
    c.translate(side * s * (0.27 + eat), -s * (0.55 - abs(eat)));
    c.scale(side, 1);
    c.fillStyle = empty ? light : "#7d3f52";
    c.beginPath();
    c.ellipse(0, 0, s * 0.12, s * 0.09, -0.4, 0, TAU);
    c.fill();
    c.fillStyle = "#e9d8cf";
    for (const jaw of [1, -1]) {
      c.beginPath();
      c.ellipse(-s * 0.12, -s * 0.03 + jaw * s * 0.034, s * 0.07, s * 0.022, 0.25 * jaw, 0, TAU);
      c.fill();
    }
    c.restore();
  }
  c.beginPath();
  c.moveTo(0, -s * 0.37);
  c.lineTo(s * 0.24, -s * 0.36);
  c.bezierCurveTo(s * 0.42, -s * 0.28, s * 0.5, -s * 0.1, s * 0.47, s * 0.06);
  c.bezierCurveTo(s * 0.44, s * 0.26, s * 0.3, s * 0.4, s * 0.16, s * 0.41);
  c.lineTo(-s * 0.16, s * 0.41);
  c.bezierCurveTo(-s * 0.3, s * 0.4, -s * 0.44, s * 0.26, -s * 0.47, s * 0.06);
  c.bezierCurveTo(-s * 0.5, -s * 0.1, -s * 0.42, -s * 0.28, -s * 0.24, -s * 0.36);
  c.closePath();
  const shade = c.createRadialGradient(-s * 0.08, -s * 0.12, s * 0.02, 0, 0, s * 0.54);
  shade.addColorStop(0, light);
  shade.addColorStop(0.5, shell);
  shade.addColorStop(1, dark);
  c.fillStyle = shade;
  c.fill();
  c.strokeStyle = dark;
  c.lineWidth = s * 0.016;
  c.stroke();
  c.save();
  c.clip();
  // Short pale lines, slanting back from the middle.
  c.strokeStyle = line;
  c.lineWidth = s * 0.014;
  c.beginPath();
  for (let i = 0; i < 9; i++)
    for (const side of [1, -1])
      for (const from of [0.2 + 0.08 * dice(a.id, i + 20), 0.36]) {
        const y = s * (-0.26 + i * 0.07);
        c.moveTo(side * s * from, y);
        c.lineTo(side * s * (from + 0.1), y - s * 0.028);
      }
  c.stroke();
  speckle(c, a.id + 600, 24, s * 0.4, line, s * 0.012);
  c.restore();
  if (empty) return;
  for (const side of [1, -1]) {
    c.fillStyle = "#8f4a35";
    c.beginPath();
    c.arc(side * s * 0.22, -s * 0.385, s * 0.045, 0, TAU);
    c.fill();
    c.fillStyle = "#0f0b0a";
    c.beginPath();
    c.arc(side * s * 0.225, -s * 0.395, s * 0.026, 0, TAU);
    c.fill();
  }
}

/** The head and feelers of a snail that is out of its shell, which goes on top. */
function snailHead(c, a, scene, [foot, feelers]) {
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

/** Whether something with a spot of its own is off it, or at least up from the rock. */
const isOut = (a) => a.doing === "graze" || a.doing === "seek";

// ---- the animals

export const reef = {
  limu(c, a, scene) {
    // Limu kala: stems with leaves that have teeth like those of holly.
    const flat = a.doing === "shut";
    const push = flat ? 0 : surge(scene, a.x, a.y);
    const [wx, wy] = scene.way;
    const phase = scene.time * 0.95 - (a.x * wx + a.y * wy) * 0.006;
    const rush = flat ? 0 : 0.4 * push + scene.waves * (0.3 + 0.75 * sin(phase));
    const [stem, leaf, pale] = pick(
      [
        ["#4c2f12", "#8d6420", "#c49a44"],
        ["#50371a", "#7d6a26", "#b39c4a"],
        ["#472a14", "#95602a", "#c98f4d"],
      ],
      a.id,
      8,
    );
    const stems = 7 + (a.id % 3);
    const main = dice(a.id, 9) * TAU;
    const leaves = [];
    c.lineCap = "round";
    c.strokeStyle = stem;
    c.lineWidth = a.size * 0.018;
    c.beginPath();
    for (let i = 0; i < stems; i++) {
      const turn = main + (i / stems) * TAU + 0.5 * dice(a.id, i + 60);
      const long = a.size * (0.36 + 0.2 * dice(a.id, i + 70));
      const curl = 0.8 * (dice(a.id, i + 80) - 0.5) + 0.3 * push + 0.05 * sin(scene.time * 0.6 + i);
      let [x, y] = [0, 0];
      c.moveTo(0, 0);
      for (let k = 1; k <= 7; k++) {
        const t = k / 7;
        const way = turn + curl * t;
        const at = [
          cos(way) * long * t + wx * rush * a.size * 0.3 * t * t,
          sin(way) * long * t + wy * rush * a.size * 0.3 * t * t,
        ];
        c.lineTo(...at);
        const along = Math.atan2(at[1] - y, at[0] - x);
        [x, y] = at;
        const side = k % 2 ? 1 : -1;
        const sway = 0.12 * sin(scene.time * 1.1 + k * 1.7 + i) + 0.25 * push;
        const reach = a.size * (0.17 - 0.06 * t) * (0.8 + 0.5 * dice(a.id, i * 20 + k));
        leaves.push([x, y, along + side * (flat ? 0.55 : 0.85) + sway, reach]);
        if (k === 7) leaves.push([x, y, along + sway, reach * 1.1]);
        if (k > 2 && dice(a.id, i * 20 + k + 200) > 0.35) leaves.push([x, y, along - side * 0.9 + sway, reach * 0.8]);
      }
    }
    c.stroke();
    /** Five teeth on each side. */
    const blades = (k) => {
      c.beginPath();
      for (const [x, y, turn, long] of leaves) {
        const [ux, uy] = [cos(turn) * long, sin(turn) * long];
        const wide = 0.17 * k;
        const point = (t, side) => c.lineTo(x + ux * t - uy * side, y + uy * t + ux * side);
        c.moveTo(x, y);
        for (let i = 1; i <= 5; i++) {
          const w = wide * sin(PI * min(0.95, i / 5.6 + 0.08));
          point(i / 5.6 - 0.09, w * 0.72);
          point(i / 5.6, w);
        }
        point(1, 0);
        for (let i = 5; i >= 1; i--) {
          const w = wide * sin(PI * min(0.95, i / 5.6 + 0.08));
          point(i / 5.6, -w);
          point(i / 5.6 - 0.09, -w * 0.72);
        }
        c.closePath();
      }
    };
    c.fillStyle = stem;
    blades(1.3);
    c.fill();
    c.fillStyle = leaf;
    blades(1);
    c.fill();
    c.strokeStyle = pale;
    c.lineWidth = a.size * 0.0045;
    c.beginPath();
    for (const [x, y, turn, long] of leaves) {
      c.moveTo(x, y);
      c.lineTo(x + cos(turn) * long * 0.86, y + sin(turn) * long * 0.86);
    }
    c.stroke();
    c.fillStyle = stem;
    c.beginPath();
    c.arc(0, 0, a.size * 0.035, 0, TAU);
    c.fill();
  },

  coral(c, a, scene) {
    c.save();
    c.rotate(dice(a.id, 2) * TAU);
    stamp(c, coral(a.id % 4, Math.floor(dice(a.id, 3) * 3)), a.size / 100);
    const r = a.size / 2;
    const out = scene.openness(a.id, a.doing === "open" ? 1 : 0);
    if (out > 0.03) {
      // The polyps make it look furry.
      const push = surge(scene, a.x, a.y) * 0.5;
      c.strokeStyle = "rgba(236,214,180,0.62)";
      c.lineWidth = r * 0.012;
      c.lineCap = "round";
      c.beginPath();
      for (let i = 0; i < 190; i++) {
        const turn = i * 2.39996;
        const far = r * 0.93 * sqrt((i + 0.5) / 190);
        const [x, y] = [cos(turn) * far, sin(turn) * far];
        for (let k = 0; k < 3; k++) {
          const way = turn + k * 2.1 + push + 0.2 * sin(scene.time * 0.8 + i + k);
          c.moveTo(x, y);
          c.lineTo(x + cos(way) * r * 0.05 * out, y + sin(way) * r * 0.05 * out);
        }
      }
      c.stroke();
    }
    c.restore();
    if (a.doing !== "spawn") return;
    // Eggs and sperm, in a cloud like milk that drifts off with the waves.
    const [wx, wy] = scene.way;
    for (let i = 0; i < 22; i++) {
      const t = (scene.time * 0.055 + i / 22 + 0.3 * dice(a.id, i + 40)) % 1;
      const turn = dice(a.id, i + 50) * TAU + 0.6 * sin(scene.time * 0.2 + i);
      const [x, y] = [cos(turn) * r * (0.5 + t) + wx * r * 2.2 * t, sin(turn) * r * (0.5 + t) + wy * r * 2.2 * t];
      const wide = r * (0.34 + 1.1 * t);
      const puff = c.createRadialGradient(x, y, 0, x, y, wide);
      const thick = 0.5 * sin(PI * min(1, t * 1.05 + 0.06));
      puff.addColorStop(0, `rgba(246,240,232,${thick})`);
      puff.addColorStop(1, "rgba(246,240,232,0)");
      c.fillStyle = puff;
      c.fillRect(x - wide, y - wide, wide * 2, wide * 2);
    }
  },

  nerite(c, a, scene) {
    c.rotate(a.heading);
    if (a.doing === "graze" || a.doing === "wander") snailHead(c, a, scene, ["#1c1d1c", "#35382f"]);
    stamp(c, nerite(Math.floor(dice(a.id, 1) * NERITE.length)), a.size / 92);
  },

  drupe(c, a, scene) {
    c.rotate(a.heading);
    if (a.doing !== "shut" && a.doing !== "rest") snailHead(c, a, scene, ["#5a5540", "#8d8867"]);
    stamp(c, drupe(Math.floor(dice(a.id, 1) * DRUPE.length)), a.size / 100);
  },

  opihi(c, a, scene) {
    c.rotate(a.heading);
    if (isOut(a)) snailHead(c, a, scene, ["#b7a678", "#7d755f"]);
    stamp(c, opihi(a.id % OPIHI.length, false), a.size / 100);
  },

  cowrie(c, a, scene) {
    c.rotate(a.heading);
    const s = a.size;
    if (isOut(a)) {
      // It pulls its shaggy skin up around the shell as it goes.
      snailHead(c, a, scene, ["#6f6455", "#a3957d"]);
      c.fillStyle = "#6b6152";
      c.beginPath();
      c.ellipse(-s * 0.03, 0, s * 0.57, s * 0.45, 0, 0, TAU);
      c.fill();
      c.strokeStyle = "#8b7f6a";
      c.lineWidth = s * 0.02;
      c.beginPath();
      for (let i = 0; i < 34; i++) {
        const turn = (i / 34) * TAU;
        const long = 1 + 0.08 * dice(a.id, i) + 0.02 * sin(scene.time + i);
        c.moveTo(cos(turn) * s * 0.52 - s * 0.03, sin(turn) * s * 0.41);
        c.lineTo(cos(turn) * s * 0.58 * long - s * 0.03, sin(turn) * s * 0.46 * long);
      }
      c.stroke();
    }
    stamp(c, cowrie(a.id % 3), s / 100);
  },

  helmet(c, a) {
    c.rotate(a.heading);
    stamp(c, helmet(a.id % 3), a.size / 104);
  },

  borer(c, a, scene) {
    const r = a.size / 2;
    c.rotate(dice(a.id, 2) * TAU);
    // The hole, oblong and with a pale rim, as nothing grows where the spines scrape.
    c.fillStyle = "rgba(196,176,164,0.5)";
    c.beginPath();
    c.ellipse(0, 0, r * 1.5, r * 1.16, 0, 0, TAU);
    c.fill();
    const hole = c.createRadialGradient(0, 0, r * 0.5, 0, 0, r * 1.4);
    hole.addColorStop(0, "#0c0a0b");
    hole.addColorStop(0.8, "#1d1718");
    hole.addColorStop(1, "rgba(48,40,40,0.75)");
    c.fillStyle = hole;
    c.beginPath();
    c.ellipse(0, 0, r * 1.36, r * 1.04, 0, 0, TAU);
    c.fill();
    const [spine, tip, body] = pick(
      [
        ["#7a8a5e", "#d9dcb4", "#2f2723"],
        ["#a8705e", "#edcdb6", "#33201f"],
        ["#8b6d86", "#dcc6d6", "#2b1f2c"],
      ],
      a.id,
      7,
    );
    const count = 46;
    c.lineCap = "round";
    for (const layer of [0, 1]) {
      const ends = [];
      c.strokeStyle = spine;
      c.lineWidth = r * 0.085;
      c.beginPath();
      for (let i = layer; i < count; i += 2) {
        const move = a.doing === "graze" ? 0.13 : 0.05;
        const turn = (i / count) * TAU + move * sin(scene.time * 0.8 + i * 1.7 + a.id);
        const long = r * (layer ? 0.72 : 1) * (0.88 + 0.16 * dice(a.id, i));
        const [ux, uy] = [cos(turn), sin(turn) * 0.86];
        c.moveTo(ux * r * 0.3, uy * r * 0.3);
        c.lineTo(ux * long, uy * long);
        ends.push([ux, uy, long]);
      }
      c.stroke();
      c.strokeStyle = tip;
      c.lineWidth = r * 0.06;
      c.beginPath();
      for (const [ux, uy, long] of ends) {
        c.moveTo(ux * long * 0.86, uy * long * 0.86);
        c.lineTo(ux * long, uy * long);
      }
      c.stroke();
      c.fillStyle = body;
      c.beginPath();
      c.ellipse(0, 0, r * (layer ? 0.24 : 0.46), r * (layer ? 0.2 : 0.4), 0, 0, TAU);
      c.fill();
    }
  },

  aama(c, a, scene) {
    c.rotate(a.heading + PI / 2);
    aama(c, a, scene, false);
  },

  blenny(c, a, scene) {
    c.rotate(a.heading);
    const s = a.size;
    const still = !a.moving;
    const spine = spineOf(a, scene, { wave: 0.075, still: 0.008 });
    // When it rests, its tail lies to one side.
    if (still) for (const [i, at] of spine.entries()) at[1] += (dice(a.id, 8) - 0.5) * 0.36 * s * (i / 14) ** 2;
    const width = (t) => s * 0.082 * sqrt(min(1, 0.45 + t * 3)) * (1 - 0.72 * max(0, t - 0.2) ** 0.95);
    for (const side of [1, -1]) {
      c.save();
      c.translate(s * 0.27, side * s * 0.06);
      c.scale(1, side);
      c.rotate(still ? 0.06 * sin(scene.time * 0.7 + a.id) : 0.6);
      c.fillStyle = "rgba(150,146,120,0.6)";
      c.beginPath();
      c.moveTo(0, 0);
      c.arc(0, 0, s * 0.13, PI * 0.28, PI * 0.8);
      c.closePath();
      c.fill();
      c.strokeStyle = "rgba(60,54,44,0.6)";
      c.lineWidth = s * 0.006;
      c.beginPath();
      for (let i = 0; i <= 5; i++) {
        const turn = PI * mix(0.28, 0.8, i / 5);
        c.moveTo(0, 0);
        c.lineTo(cos(turn) * s * 0.135, sin(turn) * s * 0.135);
      }
      c.stroke();
      c.restore();
    }
    const [tx, ty] = spine[14];
    c.fillStyle = "rgba(120,114,92,0.75)";
    c.beginPath();
    c.moveTo(tx + s * 0.02, ty - s * 0.018);
    c.quadraticCurveTo(tx - s * 0.08, ty - s * 0.045, tx - s * 0.13, ty);
    c.quadraticCurveTo(tx - s * 0.08, ty + s * 0.045, tx + s * 0.02, ty + s * 0.018);
    c.fill();
    const coat = pick(
      [
        ["#a09c86", "#26231f"],
        ["#8c8f86", "#1f2224"],
        ["#a89a7a", "#2e261c"],
      ],
      a.id,
      6,
    );
    bodyOf(c, spine, (t) => width(t) * 1.12, coat[1]);
    bodyOf(c, spine, width, coat[0]);
    // The bars of a zebra.
    c.strokeStyle = coat[1];
    c.lineCap = "butt";
    for (let i = 2; i < 14; i++) {
      const [x, y] = spine[i];
      const wide = width(i / 14);
      c.lineWidth = s * 0.026;
      c.beginPath();
      c.moveTo(x, y - wide);
      c.quadraticCurveTo(x + s * 0.016, y, x, y + wide);
      c.stroke();
    }
    c.strokeStyle = "rgba(30,26,22,0.6)";
    c.lineWidth = s * 0.012;
    c.beginPath();
    for (const [x, y] of spine.slice(3)) c.lineTo(x, y);
    c.stroke();
    // A blunt head with a frill between the eyes.
    c.strokeStyle = "#c4b68e";
    c.lineCap = "round";
    c.lineWidth = s * 0.008;
    c.beginPath();
    for (const side of [1, -1])
      for (const lean of [-0.5, 0, 0.5]) {
        c.moveTo(s * 0.43, side * s * 0.025);
        c.lineTo(s * 0.43 + s * 0.035 * sin(lean), side * s * (0.025 + 0.028 * cos(lean)));
      }
    c.stroke();
    for (const side of [1, -1]) {
      c.fillStyle = "#d1a24a";
      c.beginPath();
      c.arc(s * 0.45, side * s * 0.048, s * 0.021, 0, TAU);
      c.fill();
      c.fillStyle = "#100d08";
      c.beginPath();
      c.arc(s * 0.453, side * s * 0.052, s * 0.012, 0, TAU);
      c.fill();
    }
  },

  tang(c, a, scene) {
    c.rotate(a.heading);
    const s = a.size;
    const spine = spineOf(a, scene, { points: 16, long: 0.84, beat: 13, wave: 0.045, still: 0.012 });
    // A thin fish as tall as a plate, that leans a little to one side.
    const lean = 0.03 * sin(scene.time * 0.9 + a.id) + 0.035 * (dice(a.id, 4) - 0.5);
    const width = (t) => s * 0.135 * sqrt(min(1, 0.05 + t * 3.4)) * (t < 0.4 ? 1 : 1 - 0.84 * ((t - 0.4) / 0.6) ** 1.2);
    c.fillStyle = "rgba(226,226,170,0.55)";
    const [tx, ty] = spine[16];
    const flick = (ty - spine[13][1]) * 1.3;
    c.beginPath();
    c.moveTo(tx + s * 0.03, ty - s * 0.012);
    c.lineTo(tx - s * 0.13, ty - s * 0.05 + flick);
    c.lineTo(tx - s * 0.1, ty + flick);
    c.lineTo(tx - s * 0.13, ty + s * 0.05 + flick);
    c.lineTo(tx + s * 0.03, ty + s * 0.012);
    c.fill();
    for (const side of [1, -1]) {
      const fan = 0.35 * sin(scene.time * (a.moving ? 8 : 2.6) + a.id + side);
      c.beginPath();
      c.ellipse(s * 0.2, side * s * 0.15, s * 0.075, s * 0.03, side * (2.3 + fan), 0, TAU);
      c.fill();
    }
    const night = a.doing === "hide" && scene.lamp > 0.5;
    const shade = c.createLinearGradient(0, -s * 0.14, 0, s * 0.14);
    shade.addColorStop(0, night ? "#8f9070" : "#b9bd84");
    shade.addColorStop(0.5 + lean * 4, night ? "#a9aa88" : "#eef0cd");
    shade.addColorStop(1, night ? "#83846a" : "#a4ab78");
    bodyOf(c, spine, width, shade);
    c.strokeStyle = "#16150f";
    c.lineCap = "butt";
    c.lineWidth = s * 0.026;
    c.beginPath();
    // Six bars, the first through the eye.
    for (const at of [0.1, 0.27, 0.42, 0.57, 0.72, 0.9]) {
      const [x, y] = spine[Math.round(at * 16)];
      const wide = width(at);
      c.moveTo(x, y - wide);
      c.quadraticCurveTo(x + s * 0.02, y, x, y + wide);
    }
    c.stroke();
    c.strokeStyle = "rgba(120,122,76,0.8)";
    c.lineWidth = s * 0.016;
    c.beginPath();
    for (const [x, y] of spine.slice(4, 15)) c.lineTo(x, y + s * lean);
    c.stroke();
    for (const side of [1, -1]) {
      c.fillStyle = "#e8e6c0";
      c.beginPath();
      c.arc(s * 0.4, side * s * 0.072, s * 0.024, 0, TAU);
      c.fill();
      c.fillStyle = "#0d0c08";
      c.beginPath();
      c.arc(s * 0.402, side * s * 0.076, s * 0.015, 0, TAU);
      c.fill();
    }
  },

  brittle(c, a, scene) {
    const long = a.size / 2;
    const out = scene.openness(a.id, a.doing === "open" ? 1 : 0);
    const main = dice(a.id, 2) * TAU;
    c.lineCap = "round";
    for (let i = 0; i < 5; i++) {
      // By day no more than the tips of two arms show.
      const reach = long * mix(i % 3 ? 0.42 : 0.62, 1 + 0.12 * dice(a.id, i + 20), out);
      const turn = main + (i / 5) * TAU;
      const slow = scene.time * mix(0.25, 0.7, out) + i * 1.9 + a.id;
      const path = Array.from({ length: 15 }, (_, k) => {
        const t = k / 14;
        const at = turn + 0.42 * sin(t * 5.2 - slow) * t + 0.25 * sin(slow * 0.4) * t;
        return [cos(at) * reach * t, sin(at) * reach * t, at + PI / 2, long * 0.052 * (1 - 0.72 * t)];
      });
      // Rows of spines on both sides, which it sweeps the water with.
      c.strokeStyle = "rgba(58,46,44,0.85)";
      c.lineWidth = long * 0.01;
      c.beginPath();
      for (let k = 2; k < 14; k++)
        for (const part of [0, 0.5]) {
          const [p, q] = [path[k], path[k + 1]];
          const [x, y] = [mix(p[0], q[0], part), mix(p[1], q[1], part)];
          for (const side of [1, -1]) {
            const wide = p[3] * 2.5 * side;
            c.moveTo(x, y);
            c.lineTo(x + cos(p[2]) * wide, y + sin(p[2]) * wide);
          }
        }
      c.stroke();
      for (const [color, k] of [
        ["#0f0c0d", 1],
        ["#3a3032", 0.5],
      ])
        for (let j = 1; j < path.length; j++) {
          c.strokeStyle = color;
          c.lineWidth = path[j][3] * 2 * k;
          c.beginPath();
          c.moveTo(path[j - 1][0], path[j - 1][1]);
          c.lineTo(path[j][0], path[j][1]);
          c.stroke();
        }
    }
    c.rotate(dice(a.id, 3) * TAU);
    stamp(c, rubble(a.id % 4), (long * 0.92) / 100);
  },

  cucumber(c, a, scene) {
    c.rotate(a.heading);
    const s = a.size;
    const goes = a.doing === "graze";
    const swell = 1 + 0.03 * sin(scene.time * 0.5 + a.id);
    const bend = (t) => s * 0.09 * sin(t * 2.6 + a.id) * (goes ? 0.7 : 1);
    const points = 48;
    const spine = Array.from({ length: points + 1 }, (_, i) => {
      const t = i / points;
      return [s * (0.48 - t * 0.96), bend(t) - bend(0.5)];
    });
    const width = (t) => s * 0.082 * swell * max(0, 1 - abs(t * 2 - 1) ** 3.4) ** 0.5 * (1 + 0.05 * sin(t * 30 + a.id));
    if (goes) {
      // Feelers that push sand into its mouth, by turns.
      c.strokeStyle = "#4a3b38";
      c.lineCap = "round";
      c.lineWidth = s * 0.014;
      c.beginPath();
      for (let i = -3; i <= 3; i++) {
        const far = s * (0.045 + 0.02 * sin(scene.time * 1.3 + i * 2));
        const [x, y] = spine[0];
        c.moveTo(x - s * 0.02, y + i * s * 0.008);
        c.lineTo(x + far, y + i * s * 0.019);
      }
      c.stroke();
    }
    for (let i = 0; i < 9; i++) {
      const tone = 16 + i * 5.5;
      bodyOf(c, spine, (t) => width(t) * (1 - i * 0.105), `rgb(${tone + 5},${tone},${tone - 3})`);
    }
    // Sand sticks to it, but for round bare spots in two rows.
    for (let i = 0; i < 260; i++) {
      const t = 0.03 + 0.94 * dice(a.id + 70, i * 3);
      const across = 1.8 * (dice(a.id + 70, i * 3 + 1) - 0.5);
      const bare = abs(abs(across) - 0.45) < 0.24 && abs(((t * 9) % 1) - 0.5) < 0.3;
      if (bare) continue;
      const [x, y] = spine[Math.round(t * points)];
      const grain = s * 0.0042 * (0.6 + dice(a.id + 70, i * 3 + 2));
      c.fillStyle = i % 3 ? "rgba(226,212,184,0.66)" : "rgba(170,152,128,0.6)";
      c.beginPath();
      c.arc(x + s * 0.02 * (dice(a.id + 71, i) - 0.5), y + across * width(t), grain, 0, TAU);
      c.fill();
    }
  },

  moray(c, a, scene) {
    c.rotate(a.heading);
    const s = a.size;
    const hides = a.doing === "hide";
    const flow = scene.time * (a.moving ? 3.4 : 0.6) + a.id;
    if (hides) {
      const hole = c.createRadialGradient(-s * 0.05, 0, s * 0.02, -s * 0.05, 0, s * 0.12);
      hole.addColorStop(0, "#050608");
      hole.addColorStop(0.75, "rgba(8,9,12,0.92)");
      hole.addColorStop(1, "rgba(14,14,18,0)");
      c.fillStyle = hole;
      c.beginPath();
      c.ellipse(-s * 0.05, 0, s * 0.13, s * 0.085, 0, 0, TAU);
      c.fill();
    }
    // Out to its neck in a hole. Otherwise all of it winds along behind its head.
    const long = hides ? 0.19 : 0.98;
    const front = hides ? 0.13 + 0.012 * sin(scene.time * 0.7 + a.id) : 0.5;
    const points = hides ? 10 : 44;
    const spine = Array.from({ length: points + 1 }, (_, i) => {
      const t = (i / points) * long;
      const wave = hides ? 0.016 * sin(t * 20 - flow) : 0.075 * sin(t * 11 - flow) * min(1, t * 3.2);
      return [s * (front - t * 0.94), s * wave];
    });
    const half = (t) => {
      const head = sqrt(min(1, 0.16 + t * 11));
      const jaw = 1 + 0.3 * max(0, 1 - abs(t - 0.075) / 0.055);
      return s * 0.0275 * head * jaw * (1 - 0.8 * max(0, (t - 0.35) / 0.65) ** 1.4);
    };
    const width = (share) => half(share * long);
    const shade = c.createLinearGradient(0, -s * 0.05, 0, s * 0.05);
    shade.addColorStop(0, "#b8b4a4");
    shade.addColorStop(0.45, "#f1eee2");
    shade.addColorStop(1, "#aaa695");
    bodyOf(c, spine, (t) => width(t) * 1.1, "#57544a");
    bodyOf(c, spine, width, shade);
    // Two rows of black flakes with a spot of yellow in each.
    const flakes = hides ? 2 : 20;
    for (let i = 0; i < flakes; i++)
      for (const side of [1, -1]) {
        const share = (0.15 + (i + (side > 0 ? 0.5 : 0)) * 0.041) / long;
        if (share > 0.97) continue;
        const [x, y] = spine[Math.round(share * points)];
        const wide = width(share);
        c.fillStyle = "#17161a";
        c.beginPath();
        for (let k = 0; k < 14; k++) {
          const turn = (k / 14) * TAU;
          const out = wide * (k % 2 ? 0.34 : 0.66) * (0.85 + 0.35 * dice(a.id, i * 30 + k));
          c.lineTo(x + cos(turn) * out * 1.25, y + side * wide * 0.44 + sin(turn) * out * 0.78);
        }
        c.fill();
        c.fillStyle = "#e6c23c";
        c.beginPath();
        c.arc(x, y + side * wide * 0.44, wide * 0.15, 0, TAU);
        c.fill();
      }
    if (hides) {
      const dark = c.createLinearGradient(-s * 0.055, 0, s * 0.035, 0);
      dark.addColorStop(0, "#050608");
      dark.addColorStop(0.3, "rgba(5,6,8,0.9)");
      dark.addColorStop(1, "rgba(5,6,8,0)");
      c.fillStyle = dark;
      c.fillRect(-s * 0.07, -s * 0.045, s * 0.11, s * 0.09);
    }
    c.save();
    c.translate(spine[0][0] - s * 0.045, spine[Math.min(2, points)][1]);
    speckle(c, a.id + 980, 16, s * 0.022, "rgba(28,26,30,0.55)", s * 0.0026);
    // Yellow nostrils, and eyes close to them.
    c.strokeStyle = "#f0b92e";
    c.lineCap = "round";
    c.lineWidth = s * 0.006;
    c.beginPath();
    for (const side of [1, -1]) {
      c.moveTo(s * 0.041, side * s * 0.006);
      c.lineTo(s * 0.054, side * s * 0.011);
    }
    c.stroke();
    for (const side of [1, -1]) {
      c.fillStyle = "#e9b83a";
      c.beginPath();
      c.arc(s * 0.018, side * s * 0.0165, s * 0.0068, 0, TAU);
      c.fill();
      c.fillStyle = "#0b0a0c";
      c.beginPath();
      c.arc(s * 0.018, side * s * 0.0175, s * 0.0038, 0, TAU);
      c.fill();
    }
    c.restore();
  },

  turnstone(c, a, scene) {
    c.rotate(a.heading);
    const flying = a.moving > 1;
    const s = a.size * (1 + 0.45 * (flying ? a.moving - 1 : 0));
    const walking = a.moving === 1;
    c.lineCap = "round";
    c.lineJoin = "round";
    for (const side of [1, -1]) {
      if (flying) {
        c.save();
        c.scale(1, side * (0.64 + 0.36 * sin(scene.time * 40)));
        c.fillStyle = "#3b2e27";
        c.beginPath();
        c.moveTo(s * 0.22, s * 0.06);
        c.quadraticCurveTo(s * 0.32, s * 0.42, s * 0.0, s * 0.92);
        c.quadraticCurveTo(-s * 0.1, s * 0.5, -s * 0.2, s * 0.08);
        c.closePath();
        c.fill();
        // White along the wing, and beside the back.
        c.strokeStyle = "#f3efe8";
        c.lineWidth = s * 0.045;
        c.beginPath();
        c.moveTo(-s * 0.04, s * 0.2);
        c.quadraticCurveTo(s * 0.08, s * 0.46, s * 0.01, s * 0.76);
        c.moveTo(s * 0.12, s * 0.09);
        c.lineTo(-s * 0.1, s * 0.1);
        c.stroke();
        c.restore();
        continue;
      }
      // Short orange legs.
      const swing = walking ? sin(a.stride * 0.09 + (side > 0 ? 0 : PI)) * 0.12 : side * 0.028;
      const [fx, fy] = [s * (0.03 + swing), side * s * 0.13];
      c.strokeStyle = "#e8691f";
      c.lineWidth = s * 0.021;
      c.beginPath();
      c.moveTo(-s * 0.02, side * s * 0.06);
      c.lineTo(fx, fy);
      for (const toe of [-0.5, 0, 0.5]) {
        c.moveTo(fx, fy);
        c.lineTo(fx + s * 0.075 * cos(toe), fy + s * 0.075 * sin(toe));
      }
      c.stroke();
    }
    c.save();
    c.translate(-s * 0.1, 0);
    stamp(c, brownBird(a.id % 3), (s * 0.7) / 100);
    if (flying) {
      c.strokeStyle = "#f3efe8";
      c.lineWidth = s * 0.05;
      c.beginPath();
      c.moveTo(s * 0.04, 0);
      c.lineTo(-s * 0.26, 0);
      c.stroke();
    }
    c.restore();
    // It flips things over with a jerk of its head.
    const busy = a.doing === "seek" || a.doing === "eat" || (a.doing === "wander" && !walking);
    const flip = busy && !flying ? max(0, sin(scene.time * 3.2 + a.id)) ** 3 : 0;
    const look = flying || busy ? 0 : 0.35 * sin(scene.time * 0.7 + a.id) * abs(sin(scene.time * 0.31));
    c.translate(s * 0.17, 0);
    c.rotate(look + flip * 0.35);
    c.translate(s * 0.045 * flip, 0);
    const neck = c.createRadialGradient(s * 0.05, 0, s * 0.03, s * 0.02, 0, s * 0.13);
    neck.addColorStop(0, "#41332b");
    neck.addColorStop(0.6, "#352923");
    neck.addColorStop(1, "rgba(47,37,32,0)");
    c.fillStyle = neck;
    c.beginPath();
    c.ellipse(s * 0.02, 0, s * 0.13, s * 0.11, 0, 0, TAU);
    c.fill();
    const head = c.createRadialGradient(s * 0.09, -s * 0.03, 0, s * 0.1, 0, s * 0.09);
    head.addColorStop(0, "#a08a72");
    head.addColorStop(1, "#57453a");
    c.fillStyle = head;
    c.beginPath();
    c.ellipse(s * 0.1, 0, s * 0.084, s * 0.066, 0, 0, TAU);
    c.fill();
    c.strokeStyle = "rgba(50,38,30,0.75)";
    c.lineWidth = s * 0.008;
    c.beginPath();
    for (const y of [-0.024, -0.008, 0.008, 0.024]) {
      c.moveTo(s * 0.05, s * y);
      c.lineTo(s * 0.13, s * y * 0.7);
    }
    c.stroke();
    // A short bill like a chisel.
    c.fillStyle = "#1b1614";
    c.beginPath();
    c.moveTo(s * 0.175, -s * 0.016);
    c.lineTo(s * 0.275, -s * 0.003);
    c.lineTo(s * 0.275, s * 0.003);
    c.lineTo(s * 0.175, s * 0.016);
    c.fill();
    for (const side of [1, -1]) {
      c.fillStyle = "#e9dfd2";
      c.beginPath();
      c.arc(s * 0.155, side * s * 0.036, s * 0.013, 0, TAU);
      c.fill();
      c.fillStyle = "#0e0c0b";
      c.beginPath();
      c.arc(s * 0.125, side * s * 0.051, s * 0.0105, 0, TAU);
      c.fill();
    }
  },
};
