// The animals of Monterey, drawn as those in draw.js are.

import { TAU, dice, flower, mix, pick, speckle, sprite, stamp, starArms, starShape, surge } from "./brush.js";

const { sin, cos, PI, max, min, abs } = Math;

const OCHRE = [
  ["#6d3f78", "#a26fae", "#42234c"],
  ["#c4622a", "#e8944f", "#7e3714"],
  ["#7a3f5c", "#b06c8a", "#4a2238"],
  ["#8a5a34", "#bd8a58", "#54331b"],
];

/** A lined chiton 100 long, front to the right. */
function chiton(variant) {
  return sprite(`chiton${variant}`, 120, (c) => {
    const [plate, light, line] = [
      ["#b0566a", "#d98a94", "#3b2c66"],
      ["#a8503f", "#d88a6c", "#4a2a52"],
      ["#8c5a7c", "#bf8fae", "#2c3a66"],
    ][variant];
    // The soft band around the plates, dark and light in turn.
    c.fillStyle = "#3f2a30";
    c.beginPath();
    c.ellipse(0, 0, 50, 31, 0, 0, TAU);
    c.fill();
    c.save();
    c.clip();
    c.strokeStyle = "#cfa98e";
    c.lineWidth = 4.5;
    c.beginPath();
    for (let i = 0; i < 26; i++) {
      const turn = ((i + 0.3 * dice(variant, i)) / 26) * TAU;
      c.moveTo(cos(turn) * 34, sin(turn) * 18);
      c.lineTo(cos(turn) * 52, sin(turn) * 33);
    }
    c.stroke();
    c.restore();
    // Eight plates, each lying over the one behind it.
    for (let i = 7; i >= 0; i--) {
      const x = 33 - i * 9.4;
      const wide = 22.5 * Math.sqrt(max(0.15, 1 - ((x - 1) / 44) ** 2));
      c.save();
      c.beginPath();
      c.moveTo(x + 5, -wide * 0.86);
      c.quadraticCurveTo(x + 9.5, 0, x + 5, wide * 0.86);
      c.lineTo(x - 6, wide);
      c.quadraticCurveTo(x - 9, 0, x - 6, -wide);
      c.closePath();
      const shade = c.createLinearGradient(0, -wide, 0, wide);
      shade.addColorStop(0, plate);
      shade.addColorStop(0.42, light);
      shade.addColorStop(1, plate);
      c.fillStyle = shade;
      c.fill();
      c.clip();
      // The zigzag lines it has its name from.
      for (const [color, off] of [
        [line, 0],
        ["#f1dfd2", 1.7],
      ]) {
        c.strokeStyle = color;
        c.lineWidth = off ? 0.8 : 1.5;
        c.beginPath();
        for (let k = -3; k <= 3; k++) {
          const y = k * 7 + off;
          c.moveTo(x - 9, y);
          c.lineTo(x - 4, y + 3.4);
          c.lineTo(x + 1, y - 1.6);
          c.lineTo(x + 8, y + 2.2);
        }
        c.stroke();
      }
      c.restore();
      c.strokeStyle = "rgba(38,16,30,0.7)";
      c.lineWidth = 1.2;
      c.beginPath();
      c.moveTo(x - 6, wide);
      c.quadraticCurveTo(x - 9, 0, x - 6, -wide);
      c.stroke();
    }
  });
}

/** An oystercatcher's body, 100 from breast to tail, without its head. */
function blackBird() {
  return sprite("oystercatcher", 130, (c) => {
    const shade = c.createRadialGradient(12, -9, 3, 0, 0, 56);
    shade.addColorStop(0, "#4a403c");
    shade.addColorStop(0.55, "#2e2725");
    shade.addColorStop(1, "#171314");
    c.fillStyle = shade;
    c.beginPath();
    c.moveTo(46, 0);
    c.bezierCurveTo(43, 21, 16, 27, -10, 22);
    c.bezierCurveTo(-32, 17, -48, 9, -60, 5);
    c.lineTo(-60, -5);
    c.bezierCurveTo(-48, -9, -32, -17, -10, -22);
    c.bezierCurveTo(16, -27, 43, -21, 46, 0);
    c.closePath();
    c.fill();
    c.save();
    c.clip();
    // Brown wings over a black back.
    c.lineWidth = 1;
    for (let row = 8; row >= 0; row--)
      for (const side of [1, -1])
        for (let i = 0; i < 3; i++) {
          const tone = 38 + 18 * dice(row * 5 + i, side + 2);
          c.fillStyle = `rgb(${tone + 12},${tone + 3},${tone})`;
          c.strokeStyle = "rgba(150,128,116,0.13)";
          c.beginPath();
          c.ellipse(24 - row * 8.5, side * (6 + i * 6.5) * (1 - row * 0.055), 12, 4.6, side * -0.16, 0, TAU);
          c.fill();
          c.stroke();
        }
    c.restore();
    c.strokeStyle = "rgba(8,6,6,0.75)";
    c.lineWidth = 1.5;
    c.beginPath();
    for (const side of [1, -1]) {
      c.moveTo(26, side * 3);
      c.quadraticCurveTo(-14, side * 6, -56, side * 1);
    }
    c.stroke();
  });
}

export const coast = {
  grass(c, a, scene) {
    // Surfgrass: long, narrow blades that lie the way the water goes.
    const flat = a.doing === "shut";
    const push = flat ? 0 : surge(scene, a.x, a.y);
    const [wx, wy] = scene.way;
    const phase = scene.time * 0.95 - (a.x * wx + a.y * wy) * 0.006;
    const rush = flat ? 0 : 0.5 * push + scene.waves * (0.3 + 0.8 * sin(phase));
    const main = dice(a.id, 9) * TAU;
    const count = 78;
    const layers = [[], [], []];
    for (let i = 0; i < count; i++) {
      const turn = main + (dice(a.id, i + 100) - 0.5) * (i % 6 ? 1.7 : 4.4);
      const long = a.size * (0.42 + 0.42 * dice(a.id, i + 200));
      const [ox, oy] = [(dice(a.id, i + 300) - 0.5) * a.size * 0.2, (dice(a.id, i + 400) - 0.5) * a.size * 0.2];
      const curl = (dice(a.id, i + 500) - 0.5) * 0.9 + 0.07 * sin(scene.time * 0.7 + i) + 0.35 * push;
      // The tips go with the water, the middle only a little.
      const [dx, dy] = [wx * rush * a.size * 0.42, wy * rush * a.size * 0.42];
      const at = (t, bend) => [
        ox + cos(turn + curl * bend) * long * t + dx * t * t,
        oy + sin(turn + curl * bend) * long * t + dy * t * t,
      ];
      layers[i % 3].push([ox, oy, ...at(0.36, 0), ...at(0.7, 0.5), ...at(1, 1.2)]);
    }
    c.lineCap = "round";
    const colors = flat ? ["#294d20", "#3d6a2a", "#5a853a"] : ["#1a4f24", "#2b6c30", "#4b8f3e"];
    for (const [i, blades] of layers.entries())
      for (const [color, wide] of [
        ["rgba(8,28,14,0.6)", 0.0145],
        [colors[i], 0.0092],
      ]) {
        c.strokeStyle = color;
        c.lineWidth = a.size * wide;
        c.beginPath();
        for (const [x, y, ...curve] of blades) {
          c.moveTo(x, y);
          c.bezierCurveTo(...curve);
        }
        c.stroke();
      }
  },

  green(c, a, scene) {
    flower(c, a, scene, {
      coat: ["#47632f", "#4fae5c", "#3f9a58"],
      edge: "#20301a",
      disc: 0.46,
      grit: true,
      tips: "#8ede8a",
      rings: [
        [40, 1.0, 0.075],
        [34, 0.84, 0.08],
        [26, 0.68, 0.085],
      ],
    });
  },

  cluster(c, a, scene) {
    flower(c, a, scene, {
      coat: ["#6d7a55", "#b9cda0", "#8fa578"],
      edge: "#2c3320",
      disc: 0.38,
      grit: true,
      tips: pick(["#d58ab4", "#c77fc0", "#dd97a6"], a.id, 7),
      rings: [
        [24, 1.04, 0.085],
        [18, 0.8, 0.09],
      ],
    });
  },

  ochre(c, a, scene) {
    const long = a.size / 2;
    const coat = pick(OCHRE, a.id, 5);
    const arms = starArms(a, scene, 0.3, 0.64);
    starShape(c, arms, long, coat);
    // Short white spines, in a net along the arms and a ring in the middle.
    c.fillStyle = "rgba(248,240,232,0.85)";
    c.beginPath();
    const dot = (x, y, r) => {
      c.moveTo(x + r, y);
      c.arc(x, y, r, 0, TAU);
    };
    for (const [i, spots] of arms.entries())
      for (let k = 1; k <= 30; k++) {
        const t = k / 30;
        const j = min(7, Math.floor(t * 8));
        const f = t * 8 - j;
        const [p, q] = [spots[j], spots[j + 1]];
        const [x, y, at, wide] = p.map((n, field) => mix(n, q[field], f));
        for (const row of [-1, 0, 1]) {
          if (t < 0.24 && row) continue;
          const side = row ? row * (0.52 + 0.24 * sin(k * 1.5 + i)) : 0.2 * sin(k * 1.9 + i);
          dot(x + cos(at + PI / 2) * wide * side, y + sin(at + PI / 2) * wide * side, long * 0.0125);
        }
      }
    for (let i = 0; i < 15; i++) {
      const turn = a.heading + (i / 15) * TAU;
      const out = long * (0.17 + 0.05 * cos(((i % 3) / 3) * TAU));
      dot(cos(turn) * out, sin(turn) * out, long * 0.013);
    }
    c.fill();
  },

  sculpin(c, a, scene) {
    c.rotate(a.heading);
    const s = a.size;
    const [body, light, dark] = pick(
      [
        ["#6a6242", "#a49a6e", "#37321f"],
        ["#5c6650", "#95a07c", "#2d3426"],
        ["#74524a", "#b18a78", "#3d2826"],
      ],
      a.id,
      6,
    );
    const swims = a.moving ? 1 : 0;
    const spine = Array.from({ length: 13 }, (_, i) => {
      const t = i / 12;
      const wave = sin(t * 4 - scene.time * (swims ? 16 : 0.9) + a.id) * s * (swims ? 0.07 : 0.012) * t * t;
      // It rests with its tail to one side.
      const lie = swims ? 0 : (dice(a.id, 8) - 0.5) * 0.3 * s * t * t;
      return [s * (0.5 - t * 0.84), wave + lie];
    });
    const width = (t) => s * (0.13 * Math.sqrt(min(1, 0.12 + t * 5)) * (t < 0.28 ? 1 : 1 - 0.86 * ((t - 0.28) / 0.72) ** 0.8));
    // Fins like fans, which it props itself up on.
    for (const side of [1, -1]) {
      const fold = swims ? 0.55 : 1;
      c.save();
      c.translate(s * 0.2, side * s * 0.1);
      c.scale(1, side);
      c.rotate(swims ? 0.5 : 0.08 * sin(scene.time * 0.6 + a.id));
      c.fillStyle = light;
      c.globalAlpha = 0.62;
      c.beginPath();
      c.moveTo(0, 0);
      c.arc(0, 0, s * 0.2, PI * (0.62 - 0.4 * fold), PI * (0.62 + 0.28 * fold));
      c.closePath();
      c.fill();
      c.globalAlpha = 0.8;
      c.strokeStyle = dark;
      c.lineWidth = s * 0.007;
      c.beginPath();
      for (let i = 0; i <= 7; i++) {
        const turn = PI * mix(0.62 - 0.4 * fold, 0.62 + 0.28 * fold, i / 7);
        c.moveTo(0, 0);
        c.lineTo(cos(turn) * s * 0.21, sin(turn) * s * 0.21);
      }
      c.stroke();
      c.restore();
    }
    const [tx, ty] = spine[12];
    const flick = (ty - spine[10][1]) * 1.6;
    c.fillStyle = light;
    c.globalAlpha = 0.65;
    c.beginPath();
    c.moveTo(tx + s * 0.02, ty - s * 0.02);
    c.quadraticCurveTo(tx - s * 0.08, ty - s * 0.05 + flick, tx - s * 0.15, ty - s * 0.04 + flick);
    c.lineTo(tx - s * 0.15, ty + s * 0.04 + flick);
    c.quadraticCurveTo(tx - s * 0.08, ty + s * 0.05 + flick, tx + s * 0.02, ty + s * 0.02);
    c.fill();
    c.globalAlpha = 1;
    const shade = c.createRadialGradient(s * 0.3, -s * 0.03, s * 0.02, 0, 0, s * 0.5);
    shade.addColorStop(0, light);
    shade.addColorStop(0.4, body);
    shade.addColorStop(1, dark);
    c.fillStyle = shade;
    c.beginPath();
    for (const [i, [x, y]] of spine.entries()) c.lineTo(x, y - width(i / 12));
    for (const [i, [x, y]] of [...spine.entries()].reverse()) c.lineTo(x, y + width(i / 12));
    c.quadraticCurveTo(s * 0.54, 0, s * 0.5, -width(0));
    c.fill();
    // Dark saddles over a mottled back.
    c.save();
    c.clip();
    c.strokeStyle = dark;
    c.globalAlpha = 0.55;
    c.lineCap = "butt";
    for (const [i, wide] of [
      [4, 0.075],
      [6, 0.055],
      [8, 0.05],
      [10, 0.04],
    ]) {
      const [x, y] = spine[i];
      c.lineWidth = s * wide;
      c.beginPath();
      c.moveTo(x - s * 0.02, y - s * 0.14);
      c.quadraticCurveTo(x + s * 0.02, y, x - s * 0.02, y + s * 0.14);
      c.stroke();
    }
    c.globalAlpha = 1;
    speckle(c, a.id + 940, 34, s * 0.42, "rgba(238,226,190,0.4)", s * 0.012);
    speckle(c, a.id + 950, 26, s * 0.42, "rgba(24,20,12,0.4)", s * 0.013);
    c.restore();
    for (const side of [1, -1]) {
      c.fillStyle = light;
      c.beginPath();
      c.arc(s * 0.37, side * s * 0.062, s * 0.036, 0, TAU);
      c.fill();
      c.fillStyle = "#100d08";
      c.beginPath();
      c.arc(s * 0.375, side * s * 0.067, s * 0.021, 0, TAU);
      c.fill();
    }
  },

  opal(c, a, scene) {
    c.rotate(a.heading);
    const s = a.size;
    const push = surge(scene, a.x, a.y);
    const bend = (x) => s * 0.05 * sin(scene.time * 0.35 + a.id + (x / s) * 4);
    c.lineCap = "round";
    // The body, tapering to a long tail.
    c.fillStyle = "rgba(226,232,236,0.92)";
    c.beginPath();
    c.moveTo(s * 0.46, bend(s * 0.46));
    c.quadraticCurveTo(s * 0.4, s * 0.1 + bend(0), s * 0.1, s * 0.075 + bend(0));
    c.quadraticCurveTo(-s * 0.25, s * 0.05 + bend(-s * 0.2), -s * 0.52, bend(-s * 0.5));
    c.quadraticCurveTo(-s * 0.25, -s * 0.05 + bend(-s * 0.2), s * 0.1, -s * 0.075 + bend(0));
    c.quadraticCurveTo(s * 0.4, -s * 0.1 + bend(0), s * 0.46, bend(s * 0.46));
    c.fill();
    // Fingers in bunches: brown to orange, with a pale ring and a gold tip.
    const fingers = [];
    for (let row = 0; row < 11; row++)
      for (const side of [1, -1])
        for (let k = 0; k < 3; k++) {
          const x = s * (0.2 - row * 0.054);
          const y = side * s * 0.035 + bend(x);
          const long = s * (0.2 - row * 0.008) * (0.75 + 0.35 * dice(a.id, row * 9 + k));
          const turn = side * (PI / 2 + 0.55 - k * 0.42) + 0.12 * sin(scene.time * 0.8 + row + k * 2) + 0.4 * push;
          fingers.push([x, y, x + cos(turn) * long, y + sin(turn) * long]);
        }
    const part = (from, to, color, wide) => {
      c.strokeStyle = color;
      c.lineWidth = s * wide;
      c.beginPath();
      for (const [x, y, ex, ey] of fingers) {
        c.moveTo(mix(x, ex, from), mix(y, ey, from));
        c.lineTo(mix(x, ex, to), mix(y, ey, to));
      }
      c.stroke();
    };
    part(0, 1, "#8a4a22", 0.034);
    part(0.45, 0.8, "#e07a26", 0.028);
    part(0.9, 1, "#fff3d0", 0.026);
    // An orange line down its back between two of electric blue.
    for (const [y, color, wide] of [
      [0, "#f28a2a", 0.022],
      [0.032, "#4fb4f5", 0.013],
      [-0.032, "#4fb4f5", 0.013],
    ]) {
      c.strokeStyle = color;
      c.lineWidth = s * wide;
      c.beginPath();
      for (let i = 0; i <= 12; i++) {
        const x = s * (0.42 - i * 0.075);
        c.lineTo(x, s * y * (1 - i / 13) + bend(x));
      }
      c.stroke();
    }
    c.lineWidth = s * 0.02;
    c.beginPath();
    c.strokeStyle = "#bfe2f7";
    for (const side of [1, -1]) {
      const feel = 0.03 * sin(scene.time * 0.9 + side);
      c.moveTo(s * 0.44, side * s * 0.03 + bend(s * 0.44));
      c.quadraticCurveTo(s * 0.56, side * s * 0.05, s * 0.68, side * s * (0.17 + feel) + bend(s * 0.44));
    }
    c.stroke();
    c.strokeStyle = "#e9a45c";
    c.beginPath();
    for (const side of [1, -1]) {
      c.moveTo(s * 0.33, side * s * 0.025 + bend(s * 0.33));
      c.lineTo(s * 0.37, side * s * 0.1 + bend(s * 0.33));
    }
    c.stroke();
  },

  rose(c, a, scene) {
    c.rotate(a.heading);
    const s = a.size;
    const push = surge(scene, a.x, a.y);
    c.fillStyle = "#e0558e";
    c.beginPath();
    c.ellipse(0, 0, s * 0.45, s * 0.17, 0, 0, TAU);
    c.fill();
    // Long soft fingers all over, so that it looks like a flower.
    c.lineCap = "round";
    for (const [layer, color] of ["#c23a78", "#ef6aa2", "#ff9dc4"].entries()) {
      c.strokeStyle = color;
      c.lineWidth = s * (0.062 - layer * 0.008);
      c.beginPath();
      for (let i = 0; i < 26; i++) {
        const turn = ((i + layer * 0.33) / 26) * TAU;
        const [x, y] = [cos(turn) * s * (0.34 - layer * 0.1), sin(turn) * s * (0.12 - layer * 0.03)];
        const long = s * (0.3 - layer * 0.055) * (0.8 + 0.4 * dice(a.id, i + layer * 30));
        const way = turn + 0.25 * sin(scene.time * 0.7 + i * 1.3 + layer) + 0.5 * push;
        c.moveTo(x, y);
        c.lineTo(x + cos(way) * long, y + sin(way) * long);
      }
      c.stroke();
    }
    c.strokeStyle = "#a82763";
    c.lineWidth = s * 0.05;
    c.beginPath();
    for (const side of [1, -1]) {
      c.moveTo(s * 0.34, side * s * 0.05);
      c.lineTo(s * 0.47, side * s * 0.1);
    }
    c.stroke();
  },

  chiton(c, a) {
    c.rotate(a.heading);
    stamp(c, chiton(a.id % 3), a.size / 100);
  },

  octopus(c, a, scene) {
    c.rotate(a.heading);
    const s = a.size;
    const hides = a.doing === "hide" || a.doing === "rest";
    // It takes on the color of the rock when it sits still.
    const [skin, light, dark] = hides ? ["#7d6452", "#ab9078", "#463429"] : ["#a3452c", "#d27a50", "#5e2115"];
    c.lineCap = "round";
    c.lineJoin = "round";
    const arms = [0.3, 0.85, 1.45, 2.1].flatMap((turn, i) => [
      [turn, i * 2, 1],
      [-turn, i * 2 + 1, -1],
    ]);
    for (const [turn, i, side] of arms) {
      const long = s * (hides ? 0.3 : 0.5) * (0.86 + 0.2 * dice(a.id, i));
      const flow = scene.time * (a.moving ? 2.2 : 0.5) + i * 1.7 + a.id;
      const curl = side * (hides ? 2.6 : 1.1) + 0.55 * sin(flow);
      const points = Array.from({ length: 13 }, (_, k) => k / 12);
      let [x, y] = [s * 0.05 + cos(turn) * s * 0.05, sin(turn) * s * 0.05];
      const path = points.map((t) => {
        const way = turn + curl * t * t + 0.3 * sin(t * 5 - flow);
        x += (cos(way) * long) / 12;
        y += (sin(way) * long) / 12;
        return [x, y, way, s * 0.027 * (1 - t * 0.85)];
      });
      // Pale suckers show along one edge.
      for (const [color, k] of [
        [dark, 1.25],
        [skin, 1],
      ])
        for (let j = 1; j < path.length; j++) {
          c.strokeStyle = color;
          c.lineWidth = path[j][3] * 2 * k;
          c.beginPath();
          c.moveTo(path[j - 1][0], path[j - 1][1]);
          c.lineTo(path[j][0], path[j][1]);
          c.stroke();
        }
      c.fillStyle = "rgba(255,226,206,0.75)";
      c.beginPath();
      for (const [px, py, way, wide] of path.slice(1, 11)) {
        const [dx, dy] = [px + cos(way + side * 1.57) * wide * 0.7, py + sin(way + side * 1.57) * wide * 0.7];
        c.moveTo(dx + wide * 0.28, dy);
        c.arc(dx, dy, wide * 0.28, 0, TAU);
      }
      c.fill();
    }
    // The mantle goes behind the eyes, and swells as it breathes.
    const breath = 1 + 0.04 * sin(scene.time * 1.4 + a.id);
    const shade = c.createRadialGradient(-s * 0.08, -s * 0.03, s * 0.01, -s * 0.07, 0, s * 0.17);
    shade.addColorStop(0, light);
    shade.addColorStop(0.5, skin);
    shade.addColorStop(1, dark);
    c.fillStyle = shade;
    c.beginPath();
    c.moveTo(s * 0.08, 0);
    c.bezierCurveTo(s * 0.08, s * 0.06, s * 0.0, s * 0.045, -s * 0.03, s * 0.055 * breath);
    c.bezierCurveTo(-s * 0.12, s * 0.105 * breath, -s * 0.23, s * 0.07 * breath, -s * 0.23, 0);
    c.bezierCurveTo(-s * 0.23, -s * 0.07 * breath, -s * 0.12, -s * 0.105 * breath, -s * 0.03, -s * 0.055 * breath);
    c.bezierCurveTo(s * 0.0, -s * 0.045, s * 0.08, -s * 0.06, s * 0.08, 0);
    c.fill();
    c.save();
    c.clip();
    c.translate(-s * 0.07, 0);
    speckle(c, a.id + 960, 40, s * 0.16, "rgba(255,214,180,0.3)", s * 0.006);
    speckle(c, a.id + 970, 40, s * 0.16, "rgba(50,14,8,0.35)", s * 0.006);
    c.restore();
    for (const side of [1, -1]) {
      c.fillStyle = light;
      c.beginPath();
      c.arc(s * 0.025, side * s * 0.042, s * 0.02, 0, TAU);
      c.fill();
      c.fillStyle = "#140a06";
      c.beginPath();
      c.ellipse(s * 0.027, side * s * 0.046, s * 0.012, s * 0.005, 0, 0, TAU);
      c.fill();
    }
  },

  oystercatcher(c, a, scene) {
    c.rotate(a.heading);
    const flying = a.moving > 1;
    const s = a.size * (1 + 0.4 * (flying ? a.moving - 1 : 0));
    const walking = a.moving === 1;
    const pink = "#d9a08c";
    c.lineCap = "round";
    c.lineJoin = "round";
    for (const side of [1, -1]) {
      if (flying) {
        c.save();
        c.scale(1, side * (0.66 + 0.34 * sin(scene.time * 26)));
        c.fillStyle = "#241e1d";
        c.beginPath();
        c.moveTo(s * 0.16, s * 0.05);
        c.quadraticCurveTo(s * 0.26, s * 0.4, -s * 0.02, s * 0.86);
        c.quadraticCurveTo(-s * 0.13, s * 0.46, -s * 0.2, s * 0.07);
        c.closePath();
        c.fill();
        c.restore();
        continue;
      }
      // Thick pale legs with three toes.
      const swing = walking ? sin(a.stride * 0.05 + (side > 0 ? 0 : PI)) * 0.12 : side * 0.025;
      const [fx, fy] = [s * (0.02 + swing), side * s * 0.12];
      c.strokeStyle = pink;
      c.lineWidth = s * 0.02;
      c.beginPath();
      c.moveTo(-s * 0.04, side * s * 0.05);
      c.lineTo(fx, fy);
      for (const toe of [-0.45, 0, 0.45]) {
        c.moveTo(fx, fy);
        c.lineTo(fx + s * 0.07 * cos(toe), fy + s * 0.07 * sin(toe));
      }
      c.stroke();
    }
    c.save();
    c.translate(-s * 0.13, 0);
    stamp(c, blackBird(), (s * 0.6) / 100);
    c.restore();
    const busy = a.doing === "seek" || a.doing === "eat";
    const peck = busy && !flying ? max(0, sin(scene.time * 4)) * 0.04 : 0;
    const look = flying || busy ? 0 : 0.4 * sin(scene.time * 0.6 + a.id) * abs(sin(scene.time * 0.27));
    c.translate(s * 0.1, 0);
    c.rotate(look);
    c.translate(s * peck, 0);
    const head = c.createRadialGradient(s * 0.06, -s * 0.025, 0, s * 0.05, 0, s * 0.11);
    head.addColorStop(0, "#3a3230");
    head.addColorStop(1, "#100d0e");
    c.fillStyle = head;
    c.beginPath();
    c.ellipse(s * 0.05, 0, s * 0.1, s * 0.066, 0, 0, TAU);
    c.fill();
    // A long bill as red as sealing wax, flat from side to side like a knife.
    c.fillStyle = "#e2401f";
    c.beginPath();
    c.moveTo(s * 0.135, -s * 0.017);
    c.quadraticCurveTo(s * 0.24, -s * 0.013, s * 0.335, -s * 0.004);
    c.lineTo(s * 0.335, s * 0.004);
    c.quadraticCurveTo(s * 0.24, s * 0.013, s * 0.135, s * 0.017);
    c.fill();
    c.strokeStyle = "rgba(255,190,130,0.7)";
    c.lineWidth = s * 0.004;
    c.beginPath();
    c.moveTo(s * 0.14, 0);
    c.lineTo(s * 0.32, 0);
    c.stroke();
    for (const side of [1, -1])
      for (const [color, r] of [
        ["#e2401f", 0.0165],
        ["#f6cf3a", 0.0125],
        ["#0c0a0a", 0.006],
      ]) {
        c.fillStyle = color;
        c.beginPath();
        c.arc(s * 0.09, side * s * 0.05, s * r, 0, TAU);
        c.fill();
      }
  },
};
