// The animals, drawn from above, in millimeters, on a 2D canvas. Everything
// faces right (along +x) at heading 0. What differs from one animal to the next
// comes from its id, so it looks the same to everyone.

import { TAU, dice, flower, mix, pick, speckle, sprite, stamp, starArms, starShape, surge } from "./brush.js";
import { coast } from "./coast.js";
import { TOPSHELL, SHELLS as CORNWALL, cornwall } from "./cornwall.js";
import { DOGWHELK, SHELLS as MAINE, SMOOTH, lobster, maine } from "./maine.js";
import { DRUPE, NERITE, SNAILS, aama, opihi, reef } from "./reef.js";

const { sin, cos, PI, max, abs } = Math;

const PERIWINKLE = [
  ["#4b4740", "#777063", "#2c2a26"],
  ["#5b4a36", "#8f7753", "#33291e"],
  ["#4d5140", "#7f8464", "#2b2e24"],
  ["#6b5f55", "#a39584", "#3b342e"],
];
/** The black shells of turban snails, worn to orange and pearl at the top. */
const TURBAN = [
  ["#2c2833", "#6d6678", "#121016"],
  ["#342c31", "#7a6c6c", "#161114"],
  ["#262a33", "#626c7a", "#0f1116"],
];
const SHELLS = {
  periwinkle: PERIWINKLE,
  turban: TURBAN,
  nerite: NERITE,
  drupe: DRUPE,
  dogwhelk: DOGWHELK,
  smooth: SMOOTH,
  topshell: TOPSHELL,
};
/** Shells that have a drawing of their own. */
const OWN = { ...SNAILS, ...MAINE, ...CORNWALL };
// Oyster drills.
const WHELK = [
  ["#8f8877", "#c4bda9", "#565042"],
  ["#a08a62", "#cdb88c", "#5f4e33"],
  ["#7a6c60", "#b0a090", "#453a32"],
  ["#99968a", "#cfccbf", "#5e5b50"],
];

/** A snail shell 100 long, mouth to the right, tip to the left. */
function snail(kind, variant) {
  if (OWN[kind]) return OWN[kind](variant);
  const whelk = kind === "whelk";
  const [body, light, dark] = (SHELLS[kind] ?? WHELK)[variant];
  return sprite(`${kind}${variant}`, 130, (c) => {
    // Whorls, from the last and largest to the tip.
    const whorls = whelk
      ? [
          [18, 0, 29],
          [-6, -2, 23.5],
          [-23, -3, 17],
          [-36, -3, 11],
          [-46, -2, 6.5],
        ]
      : [
          [11, 3, 38],
          [-14, -5, 26],
          [-29, -6, 15.5],
          [-38, -5, 8],
          [-43, -4, 4],
        ];
    for (const [i, [x, y, r]] of whorls.entries()) {
      const shade = c.createRadialGradient(x - r * 0.2, y - r * 0.45, r * 0.1, x, y, r * 1.05);
      shade.addColorStop(0, light);
      shade.addColorStop(0.55, body);
      shade.addColorStop(1, dark);
      c.fillStyle = shade;
      c.beginPath();
      c.ellipse(x, y, r * (whelk && i === 0 ? 1.12 : 1), r * (whelk ? 0.86 : 0.94), 0.1, 0, TAU);
      c.fill();
      // Bands around the whorl.
      c.save();
      c.clip();
      c.globalAlpha = 0.3;
      c.strokeStyle = dark;
      c.lineWidth = r * 0.06;
      for (let band = -2; band <= 2; band++) {
        c.beginPath();
        c.ellipse(x - r * 1.5, y, r * (1.5 + band * 0.32), r * 1.5, 0, -1.2, 1.2);
        c.stroke();
      }
      if (whelk) {
        // The ribs of a drill, along the shell, each lit on one side.
        for (let rib = -3; rib <= 3; rib++)
          for (const [color, off] of [
            [dark, 0.06],
            [light, -0.03],
          ]) {
            c.globalAlpha = 0.42;
            c.strokeStyle = color;
            c.lineWidth = r * 0.1;
            c.beginPath();
            c.moveTo(x - r, y + r * (rib * 0.2 + off));
            c.quadraticCurveTo(x, y + r * (rib * 0.32 + off), x + r * 1.2, y + r * (rib * 0.24 + off));
            c.stroke();
          }
      }
      c.restore();
    }
    if (kind === "turban") {
      const worn = c.createRadialGradient(-30, -6, 1, -28, -5, 19);
      worn.addColorStop(0, "#f3ddc0");
      worn.addColorStop(0.4, "rgba(214,140,84,0.85)");
      worn.addColorStop(1, "rgba(120,70,60,0)");
      c.fillStyle = worn;
      // Only on the shell, not around it.
      c.globalCompositeOperation = "source-atop";
      c.beginPath();
      c.arc(-28, -5, 19, 0, TAU);
      c.fill();
      c.globalCompositeOperation = "source-over";
    }
    // The lip of the mouth.
    c.strokeStyle = whelk ? "#efe6d2" : "#b3a894";
    c.lineWidth = 3;
    c.beginPath();
    c.ellipse(20, whelk ? 1 : 3, 29, whelk ? 22 : 32, 0.1, -0.9, 0.9);
    c.stroke();
    if (!whelk) speckle(c, variant + 40, 14, 34, "rgba(255,255,255,0.13)", 2);
  });
}

/**
 * An oyster drill in the sand for the winter: a small mound, the end of the siphon, and of some of
 * them a part of the shell.
 */
function dugIn(c, a) {
  const s = a.size;
  // Light and shadow on the sand that is there, from the same side however the drill lies.
  c.save();
  c.rotate(-a.heading);
  const cast = (x, y, r, color, stops) => {
    const shade = c.createRadialGradient(s * x, s * y, 0, s * x, s * y, s * r);
    for (const [at, alpha] of stops) shade.addColorStop(at, `rgba(${color},${alpha})`);
    c.fillStyle = shade;
    c.beginPath();
    c.arc(s * x, s * y, s * r, 0, TAU);
    c.fill();
  };
  cast(0.08, 0.1, 0.62, "48,38,24", [[0, 0], [0.5, 0.5], [0.78, 0.38], [1, 0]]);
  cast(-0.06, -0.08, 0.48, "236,220,184", [[0, 0.62], [0.55, 0.42], [1, 0]]);
  c.restore();
  if (dice(a.id, 7) > 0.5) {
    c.save();
    // The sand lies around it unevenly.
    c.beginPath();
    for (let i = 0; i < 14; i++) {
      const far = 0.82 + dice(a.id, 20 + i) * 0.36;
      const turn = (i / 14) * TAU;
      c.lineTo(s * (cos(turn) * 0.27 * far - 0.06), s * sin(turn) * 0.15 * far);
    }
    c.closePath();
    c.lineJoin = "round";
    c.strokeStyle = "rgba(92,76,52,0.35)";
    c.lineWidth = s * 0.05;
    c.stroke();
    c.clip();
    stamp(c, snail("whelk", variantOf("whelk", a.id)), s / 92);
    c.restore();
  }
  speckle(c, a.id, 34, s * 0.46, "rgba(96,80,56,0.4)", s * 0.018);
  speckle(c, a.id + 9, 26, s * 0.42, "rgba(246,236,210,0.5)", s * 0.016);
  c.fillStyle = "#4f4433";
  c.strokeStyle = "#cbbd9f";
  c.lineWidth = s * 0.022;
  c.beginPath();
  c.ellipse(s * 0.4, 0, s * 0.024, s * 0.03, 0, 0, TAU);
  c.fill();
  c.stroke();
}

const variantOf = (kind, id) => Math.floor(dice(id, 1) * (SHELLS[kind] ?? WHELK).length);

function mussel(state, variant) {
  return sprite(`mussel${state}${variant}`, 120, (c) => {
    const valve = (side, open) => {
      c.save();
      c.scale(1, side);
      c.rotate(open);
      const shade = c.createLinearGradient(-50, 0, 50, 20);
      shade.addColorStop(0, "#5d6a8a");
      shade.addColorStop(0.35, ["#232a40", "#1d2233", "#2f2a33"][variant]);
      shade.addColorStop(1, "#11141f");
      c.fillStyle = shade;
      c.beginPath();
      c.moveTo(-50, 0);
      c.bezierCurveTo(-34, 18, 6, 27, 34, 22);
      c.bezierCurveTo(54, 17, 54, 4, 46, 0);
      c.closePath();
      c.fill();
      c.strokeStyle = "rgba(150,165,205,0.28)";
      c.lineWidth = 1.1;
      for (let ring = 1; ring < 6; ring++) {
        const k = ring / 6;
        c.beginPath();
        c.moveTo(-50 + 6 * k, 1);
        c.bezierCurveTo(-50 + 18 * k, 18 * k, -40 + 50 * k, 28 * k, -40 + 78 * k, 20 * k);
        c.stroke();
      }
      c.restore();
    };
    if (state === "empty") {
      // Two halves lying open, blue white inside.
      for (const side of [1, -1]) {
        c.save();
        c.scale(1, side);
        c.rotate(0.22);
        const inside = c.createLinearGradient(-40, 0, 40, 24);
        inside.addColorStop(0, "#e6e9ee");
        inside.addColorStop(0.7, "#b8c0d2");
        inside.addColorStop(1, "#57607c");
        c.fillStyle = inside;
        c.strokeStyle = "#1a1f2e";
        c.lineWidth = 2.5;
        c.beginPath();
        c.moveTo(-48, 0);
        c.bezierCurveTo(-34, 24, 6, 36, 34, 30);
        c.bezierCurveTo(54, 24, 54, 6, 44, 0);
        c.closePath();
        c.fill();
        c.stroke();
        c.restore();
      }
      return;
    }
    if (state === "open") {
      c.fillStyle = "#b98d5c";
      c.beginPath();
      c.ellipse(18, 0, 34, 6.5, 0, 0, TAU);
      c.fill();
      c.strokeStyle = "#e0bd8a";
      c.lineWidth = 1.6;
      c.beginPath();
      for (let x = -12; x <= 48; x += 3) c.lineTo(x, (x / 3) % 2 ? 3 : -3);
      c.stroke();
    }
    const gap = state === "open" ? 0.09 : 0;
    valve(1, gap);
    valve(-1, gap);
    c.strokeStyle = "rgba(0,0,0,0.6)";
    c.lineWidth = 1.2;
    c.beginPath();
    c.moveTo(-50, 0);
    c.lineTo(state === "open" ? -20 : 46, 0);
    c.stroke();
  });
}

function barnacle(variant, empty) {
  return sprite(`barnacle${variant}${empty}`, 120, (c) => {
    const plates = 6;
    const rim = (i) => 44 * (0.86 + 0.24 * dice(variant + 70, i % plates));
    for (let i = 0; i < plates; i++) {
      const [from, to] = [(i / plates) * TAU, ((i + 1) / plates) * TAU];
      const lit = 0.5 + 0.5 * cos((from + to) / 2 + 2.2);
      const tone = 150 + lit * 85;
      c.fillStyle = `rgb(${tone},${tone * 0.97},${tone * 0.9})`;
      c.beginPath();
      c.moveTo(cos(from) * 17, sin(from) * 13);
      c.lineTo(cos(from) * rim(i), sin(from) * rim(i));
      const middle = (from + to) / 2;
      c.lineTo(cos(middle) * rim(i) * 1.08, sin(middle) * rim(i) * 1.08);
      c.lineTo(cos(to) * rim(i + 1), sin(to) * rim(i + 1));
      c.lineTo(cos(to) * 17, sin(to) * 13);
      c.closePath();
      c.fill();
      c.strokeStyle = "rgba(70,64,54,0.55)";
      c.lineWidth = 2.2;
      c.stroke();
      c.lineWidth = 1;
      for (const k of [0.3, 0.6]) {
        const turn = mix(from, to, k);
        c.beginPath();
        c.moveTo(cos(turn) * 20, sin(turn) * 16);
        c.lineTo(cos(turn) * rim(i) * 0.96, sin(turn) * rim(i) * 0.96);
        c.stroke();
      }
    }
    c.fillStyle = "#1d1a17";
    c.beginPath();
    c.ellipse(0, 0, 18, 13.5, 0, 0, TAU);
    c.fill();
    if (empty) return;
    c.fillStyle = "#c9c2b2";
    for (const side of [1, -1]) {
      c.beginPath();
      c.moveTo(-16, 0);
      c.quadraticCurveTo(0, side * 13, 16, 0);
      c.quadraticCurveTo(0, side * 2, -16, 0);
      c.fill();
    }
  });
}

const LIMPET = [
  ["#8d8468", "#c9bf9d", "#4a3b28"],
  ["#7b7a63", "#b9b596", "#3a3324"],
  ["#93795a", "#d2b78e", "#4f3521"],
];

/** A tortoiseshell limpet 100 long, front to the right. */
function limpet(variant, empty) {
  return sprite(`limpet${variant}${empty}`, 120, (c) => {
    const [body, light, dark] = LIMPET[variant];
    const outline = () => {
      c.beginPath();
      c.ellipse(0, 0, 50, 40, 0, 0, TAU);
    };
    // The top of the cone sits a little toward the front.
    const [tx, ty] = [9, -2];
    const shade = c.createRadialGradient(tx - 6, ty - 8, 2, 0, 0, 52);
    shade.addColorStop(0, light);
    shade.addColorStop(0.55, body);
    shade.addColorStop(1, dark);
    c.fillStyle = empty ? "#d9d4c4" : shade;
    outline();
    c.fill();
    c.save();
    c.clip();
    if (empty) {
      const inside = c.createRadialGradient(tx, ty, 3, 0, 0, 48);
      inside.addColorStop(0, "rgba(92,58,34,0.9)");
      inside.addColorStop(0.45, "rgba(170,140,110,0.5)");
      inside.addColorStop(1, "rgba(255,255,255,0)");
      c.fillStyle = inside;
      outline();
      c.fill();
    } else {
      // Rays from the top, broken into checks.
      const rays = 22;
      for (let i = 0; i < rays; i++) {
        const turn = (i / rays) * TAU + 0.1 * dice(variant + 90, i);
        for (let k = 0; k < 4; k++) {
          if (dice(variant + 91, i * 5 + k) < 0.38) continue;
          const [from, to] = [0.24 + k * 0.2, 0.24 + k * 0.2 + 0.17];
          const [ex, ey] = [cos(turn) * 50, sin(turn) * 40];
          c.strokeStyle = dark;
          c.globalAlpha = 0.4 + 0.35 * dice(variant + 92, i * 5 + k);
          c.lineWidth = 2 + 5 * to;
          c.beginPath();
          c.moveTo(mix(tx, ex, from), mix(ty, ey, from));
          c.lineTo(mix(tx, ex, to), mix(ty, ey, to));
          c.stroke();
        }
      }
      c.globalAlpha = 0.3;
      c.strokeStyle = dark;
      c.lineWidth = 1;
      for (const k of [0.4, 0.6, 0.8]) {
        c.beginPath();
        c.ellipse(mix(tx, 0, k), mix(ty, 0, k), 50 * k, 40 * k, 0, 0, TAU);
        c.stroke();
      }
      c.globalAlpha = 0.8;
      c.fillStyle = light;
      c.beginPath();
      c.arc(tx, ty, 4.5, 0, TAU);
      c.fill();
    }
    c.restore();
    c.strokeStyle = empty ? "#8a7d66" : dark;
    c.lineWidth = 2.4;
    outline();
    c.stroke();
  });
}

/** Slate feathers with pale edges, from the shoulder back to the tail. */
function feathers(c, rows, wide, long, seed) {
  for (let row = rows - 1; row >= 0; row--) {
    const t = row / (rows - 1);
    const across = 3 + Math.round(3 * sin(PI * (0.2 + 0.65 * t)));
    for (let i = 0; i < across; i++) {
      const side = across === 1 ? 0 : (i / (across - 1)) * 2 - 1;
      const x = long * (0.4 - 0.85 * t);
      const y = side * wide * sin(PI * (0.22 + 0.6 * t)) * 0.84;
      const tone = 44 + 30 * dice(seed, row * 9 + i);
      c.fillStyle = `rgb(${tone + 8},${tone + 2},${tone + 12})`;
      c.strokeStyle = "rgba(196,188,196,0.26)";
      c.lineWidth = long * 0.009;
      c.beginPath();
      c.ellipse(x, y, long * 0.15, wide * 0.2, side * -0.12, 0, TAU);
      c.fill();
      c.beginPath();
      c.ellipse(x, y, long * 0.15, wide * 0.2, side * -0.12, PI / 2, (3 * PI) / 2);
      c.stroke();
    }
  }
}

/** A purple sandpiper's body, 100 from breast to tail, without its head. */
function bird(variant) {
  return sprite(`bird${variant}`, 130, (c) => {
    // The tail, under the wing tips.
    c.fillStyle = "#2e2a30";
    c.beginPath();
    c.moveTo(-34, -9);
    c.quadraticCurveTo(-58, -7, -60, 0);
    c.quadraticCurveTo(-58, 7, -34, 9);
    c.fill();
    const shade = c.createRadialGradient(10, -8, 4, 0, 0, 52);
    shade.addColorStop(0, "#77707b");
    shade.addColorStop(0.6, "#544e59");
    shade.addColorStop(1, "#35313a");
    c.fillStyle = shade;
    c.beginPath();
    c.moveTo(44, 0);
    c.bezierCurveTo(42, 20, 16, 27, -10, 22);
    c.bezierCurveTo(-32, 17, -46, 8, -54, 2);
    c.lineTo(-54, -2);
    c.bezierCurveTo(-46, -8, -32, -17, -10, -22);
    c.bezierCurveTo(16, -27, 42, -20, 44, 0);
    c.closePath();
    c.fill();
    c.save();
    c.clip();
    feathers(c, 8, 26, 88, variant + 500);
    c.restore();
    // The folded wings meet over the back.
    c.strokeStyle = "rgba(20,17,24,0.7)";
    c.lineWidth = 1.6;
    c.beginPath();
    for (const side of [1, -1]) {
      c.moveTo(22, side * 5);
      c.quadraticCurveTo(-14, side * 7, -52, side * 1);
    }
    c.stroke();
  });
}

// ---- the animals

/** The colors of what lives in more than one place: spines and body of an urchin, legs, claws, bands,
 * and feelers of a hermit crab. */
const COATS = {
  quonnie: {
    urchin: ["#3d2236", "#86546f", "#76475f", "#28141f", "#4a2a3d"],
    hermit: ["#a5613b", "#c98a5c", "#b77648", "#b9744a", null, "#c98a5c"],
  },
  monterey: {
    urchin: ["#3a1c5c", "#8d5fc4", "#6d4399", "#1f0f35", "#4a2b73"],
    hermit: ["#5d6238", "#7f8450", "#6c7142", "#6c6f42", "#4f9fe0", "#d9412c"],
  },
  oahu: {
    hermit: ["#3c2a22", "#4a3228", "#59402f", "#4a362b", "#e6ddcf", "#d9782c"],
    // This one has its large claw on the left.
    left: true,
  },
  "bar-harbor": {
    hermit: ["#8f4a30", "#b87048", "#a5613b", "#a8623e", null, "#c98a5c"],
  },
  porthleven: {
    hermit: ["#a4492a", "#cf7a4a", "#b86238", "#b5603a", "#e4c3a0", "#d98a5c"],
  },
};

const draw = {
  ...coast,
  ...reef,
  ...maine,
  ...cornwall,

  barnacle(c, a, scene) {
    c.rotate(dice(a.id, 2) * TAU);
    stamp(c, barnacle(a.id % 5, false), a.size / 90);
    if (a.doing !== "open" || a.size < 6) return;
    // A net of legs that sweeps, rests, and sweeps again.
    const beat = (scene.time * (0.5 + 0.35 * dice(a.id, 3)) + dice(a.id, 4) * 9) % 2.4;
    const out = beat < 1 ? sin(beat * PI) : 0;
    if (out < 0.05) return;
    c.strokeStyle = "rgba(60,48,40,0.8)";
    c.lineWidth = a.size * 0.022;
    c.beginPath();
    for (let i = -3; i <= 3; i++) {
      const turn = i * 0.2 + (beat - 0.5) * 0.7;
      const long = a.size * 0.62 * out * (1 - abs(i) * 0.07);
      c.moveTo(0, 0);
      c.quadraticCurveTo(
        long * 0.6 * cos(turn),
        long * 0.6 * sin(turn),
        long * cos(turn + 0.25 * i),
        long * sin(turn + 0.25 * i),
      );
    }
    c.stroke();
  },

  mussel(c, a) {
    c.rotate(a.heading);
    stamp(c, mussel(a.doing === "open" ? "open" : "shut", a.id % 3), a.size / 100);
  },

  shell(c, a) {
    c.rotate(a.heading);
    c.globalAlpha = 0.92;
    if (a.grewIt === "mussel") stamp(c, mussel("empty", 0), a.size / 100);
    else if (a.grewIt === "barnacle") stamp(c, barnacle(a.id % 5, true), a.size / 90);
    else if (a.grewIt === "limpet") stamp(c, limpet(0, true), a.size / 100);
    else if (a.grewIt === "opihi") stamp(c, opihi(0, true), a.size / 100);
    else {
      stamp(c, snail(a.grewIt, variantOf(a.grewIt, a.id)), a.size / 88);
      c.fillStyle = "rgba(10,8,6,0.75)";
      c.beginPath();
      c.ellipse(a.size * 0.3, a.size * 0.04, a.size * 0.13, a.size * 0.2, 0.1, 0, TAU);
      c.fill();
    }
  },

  periwinkle(c, a, scene) {
    c.rotate(a.heading);
    const s = a.size;
    if (a.doing === "graze" || a.doing === "wander") {
      const nod = sin(scene.time * 0.9 + a.id) * 0.12;
      const dark = a.kind === "turban";
      c.fillStyle = dark ? "#1b181d" : "#3a352d";
      c.beginPath();
      c.ellipse(s * 0.42, 0, s * 0.24, s * 0.2, 0, 0, TAU);
      c.fill();
      c.strokeStyle = dark ? "#2a262c" : "#4b4438";
      c.lineWidth = s * 0.045;
      c.beginPath();
      for (const side of [1, -1]) {
        c.moveTo(s * 0.56, side * s * 0.09);
        c.quadraticCurveTo(s * 0.7, side * s * 0.14, s * 0.84, side * s * (0.24 + nod * side));
      }
      c.stroke();
    }
    stamp(c, snail(a.kind, variantOf(a.kind, a.id)), s / 88);
  },

  turban(c, a, scene) {
    draw.periwinkle(c, a, scene);
  },

  whelk(c, a, scene) {
    c.rotate(a.heading);
    if (a.doing === "winter") return dugIn(c, a);
    const s = a.size;
    if (a.doing !== "shut" && a.doing !== "rest") {
      c.fillStyle = "#d9d0bb";
      c.beginPath();
      c.ellipse(s * 0.4, 0, s * 0.22, s * 0.17, 0, 0, TAU);
      c.fill();
      // The siphon, tasting the water.
      c.strokeStyle = "#e8e0cd";
      c.lineWidth = s * 0.075;
      c.lineCap = "round";
      c.beginPath();
      c.moveTo(s * 0.45, 0);
      c.lineTo(s * 0.8, s * 0.14 * sin(scene.time * 0.7 + a.id));
      c.stroke();
    }
    stamp(c, snail("whelk", variantOf("whelk", a.id)), s / 92);
  },

  urchin(c, a, scene) {
    const r = a.size / 2;
    const [outer, inner, light, dark, top] = COATS[scene.place].urchin;
    // Fewer and thicker spines than a green urchin has.
    const count = 62;
    const push = surge(scene, a.x, a.y) * 0.05;
    for (const layer of [0, 1]) {
      c.strokeStyle = layer ? inner : outer;
      c.lineCap = "round";
      c.lineWidth = r * (layer ? 0.045 : 0.062);
      c.beginPath();
      for (let i = layer; i < count; i += 2) {
        const turn = (i / count) * TAU + 0.05 * sin(scene.time * 0.5 + i * 1.7 + a.id);
        const long = r * (layer ? 0.86 : 1) * (0.86 + 0.18 * dice(a.id, i));
        const from = r * (layer ? 0.24 : 0.45);
        c.moveTo(cos(turn) * from, sin(turn) * from);
        c.lineTo(cos(turn + push) * long, sin(turn + push) * long);
      }
      c.stroke();
      if (!layer) {
        const shade = c.createRadialGradient(-r * 0.15, -r * 0.2, 0, 0, 0, r * 0.62);
        shade.addColorStop(0, light);
        shade.addColorStop(1, dark);
        c.fillStyle = shade;
        c.beginPath();
        c.arc(0, 0, r * 0.54, 0, TAU);
        c.fill();
      }
    }
    // The bare top.
    c.fillStyle = top;
    c.beginPath();
    c.arc(0, 0, r * 0.1, 0, TAU);
    c.fill();
  },

  star(c, a, scene) {
    const long = a.size / 2;
    const tone = pick(
      [
        ["#a4502f", "#d88a5a", "#6b2f1c"],
        ["#7d4a63", "#b98299", "#4d2a3d"],
        ["#9a6a3a", "#d3a56a", "#5f3f20"],
      ],
      a.id,
      5,
    );
    const arms = starArms(a, scene, 0.19, 0.72);
    starShape(c, arms, long, tone);
    c.fillStyle = "rgba(255,236,210,0.62)";
    c.beginPath();
    for (const spots of arms)
      for (const [k, [x, y, at, wide]] of spots.entries())
        for (const side of k < 7 ? [-0.55, 0, 0.55] : [0]) {
          const [px, py] = [x + cos(at + PI / 2) * wide * side, y + sin(at + PI / 2) * wide * side];
          c.moveTo(px + long * 0.018, py);
          c.arc(px, py, long * 0.018, 0, TAU);
        }
    c.fill();
    // The bright spot that sets Forbes' sea star apart.
    c.fillStyle = "#f08a2c";
    c.beginPath();
    c.arc(cos(a.heading + 0.6) * long * 0.11, sin(a.heading + 0.6) * long * 0.11, long * 0.035, 0, TAU);
    c.fill();
  },

  crab(c, a, scene) {
    c.rotate(a.heading + PI / 2);
    crab(c, a, scene, false);
  },

  husk(c, a, scene) {
    c.globalAlpha = 0.6;
    if (a.grewIt === "lobster") {
      c.rotate(a.heading);
      return lobster(c, a, scene, true);
    }
    c.rotate(a.heading + PI / 2);
    if (a.grewIt === "crab") crab(c, a, scene, true);
    else if (a.grewIt === "aama") aama(c, a, scene, true);
    else shoreCrab(c, a, scene, true, a.grewIt === "striped");
  },

  striped(c, a, scene) {
    c.rotate(a.heading + PI / 2);
    shoreCrab(c, a, scene, false, true);
  },

  shorecrab(c, a, scene) {
    c.rotate(a.heading + PI / 2);
    shoreCrab(c, a, scene, false);
  },

  limpet(c, a, scene) {
    c.rotate(a.heading);
    const s = a.size;
    if (a.doing === "graze" || a.doing === "seek") {
      // Lifted off the rock a little, with its head out.
      c.fillStyle = "#b9ad8c";
      c.beginPath();
      c.ellipse(s * 0.44, 0, s * 0.13, s * 0.14, 0, 0, TAU);
      c.fill();
      c.strokeStyle = "#cfc4a4";
      c.lineWidth = s * 0.035;
      c.lineCap = "round";
      c.beginPath();
      for (const side of [1, -1]) {
        c.moveTo(s * 0.5, side * s * 0.07);
        c.lineTo(s * 0.68, side * s * (0.15 + 0.03 * sin(scene.time * 0.8 + a.id + side)));
      }
      c.stroke();
    }
    stamp(c, limpet(a.id % LIMPET.length, false), s / 100);
  },

  lumpfish(c, a, scene) {
    c.rotate(a.heading);
    const s = a.size;
    const [body, light, dark] = pick(
      [
        ["#6f8f4e", "#b3c777", "#3f5a30"],
        ["#8d8a45", "#cdc67a", "#55522a"],
        ["#5b8a7c", "#a0c9b4", "#335248"],
      ],
      a.id,
      11,
    );
    const still = a.doing === "rest";
    const beat = sin(scene.time * (still ? 1.2 : 13) + a.id) * (still ? 0.12 : 0.5);
    // Tail and fins, thin enough to see through.
    c.fillStyle = light;
    c.globalAlpha = 0.6;
    c.save();
    c.translate(-s * 0.34, 0);
    c.rotate(beat);
    c.beginPath();
    c.moveTo(0, -s * 0.05);
    c.quadraticCurveTo(-s * 0.16, -s * 0.12, -s * 0.21, -s * 0.05);
    c.lineTo(-s * 0.21, s * 0.05);
    c.quadraticCurveTo(-s * 0.16, s * 0.12, 0, s * 0.05);
    c.fill();
    c.restore();
    for (const side of [1, -1]) {
      const fan = 0.16 * sin(scene.time * (still ? 2.4 : 11) + a.id + side);
      c.beginPath();
      c.ellipse(s * 0.06, side * s * 0.29, s * 0.13, s * 0.08, side * (2.2 + fan), 0, TAU);
      c.fill();
    }
    c.globalAlpha = 1;
    // Nearly a ball.
    const shade = c.createRadialGradient(s * 0.06, -s * 0.09, s * 0.02, 0, 0, s * 0.42);
    shade.addColorStop(0, light);
    shade.addColorStop(0.55, body);
    shade.addColorStop(1, dark);
    c.fillStyle = shade;
    c.beginPath();
    c.moveTo(s * 0.45, 0);
    c.bezierCurveTo(s * 0.43, s * 0.23, s * 0.2, s * 0.31, 0, s * 0.27);
    c.bezierCurveTo(-s * 0.2, s * 0.22, -s * 0.3, s * 0.07, -s * 0.37, s * 0.05);
    c.lineTo(-s * 0.37, -s * 0.05);
    c.bezierCurveTo(-s * 0.3, -s * 0.07, -s * 0.2, -s * 0.22, 0, -s * 0.27);
    c.bezierCurveTo(s * 0.2, -s * 0.31, s * 0.43, -s * 0.23, s * 0.45, 0);
    c.fill();
    // Rows of bumps, and the crest along its back.
    for (const [y, count, size] of [
      [0, 6, 0.032],
      [0.1, 5, 0.022],
      [-0.1, 5, 0.022],
      [0.19, 4, 0.02],
      [-0.19, 4, 0.02],
    ])
      for (let i = 0; i < count; i++) {
        const x = s * (0.2 - (i / count) * 0.5);
        const row = s * y * (1 - max(0, -x / s) * 1.7);
        c.fillStyle = dark;
        c.beginPath();
        c.arc(x - s * 0.008, row + s * 0.008, s * size, 0, TAU);
        c.fill();
        c.fillStyle = light;
        c.beginPath();
        c.arc(x, row, s * size * 0.7, 0, TAU);
        c.fill();
      }
    for (const side of [1, -1]) {
      c.fillStyle = "#e9c46a";
      c.beginPath();
      c.arc(s * 0.3, side * s * 0.17, s * 0.065, 0, TAU);
      c.fill();
      c.fillStyle = "#14110c";
      c.beginPath();
      c.arc(s * 0.315, side * s * 0.18, s * 0.038, 0, TAU);
      c.fill();
    }
  },

  sandpiper(c, a, scene) {
    c.rotate(a.heading);
    const flying = a.moving > 1;
    const up = flying ? a.moving - 1 : 0;
    const s = a.size * (1 + 0.45 * up);
    const step = a.stride * 0.09;
    const walking = a.moving === 1;
    const orange = "#d98a2b";
    c.lineCap = "round";
    c.lineJoin = "round";
    if (flying) {
      // Open wings, dark along the tips and with a white bar.
      const flap = 0.62 + 0.38 * sin(scene.time * 46);
      for (const side of [1, -1]) {
        c.save();
        c.scale(1, side * flap);
        c.fillStyle = "#3a353f";
        c.beginPath();
        c.moveTo(s * 0.24, s * 0.06);
        c.quadraticCurveTo(s * 0.34, s * 0.42, s * 0.02, s * 0.92);
        c.quadraticCurveTo(-s * 0.1, s * 0.5, -s * 0.2, s * 0.08);
        c.closePath();
        c.fill();
        c.strokeStyle = "rgba(240,238,236,0.85)";
        c.lineWidth = s * 0.028;
        c.beginPath();
        c.moveTo(-s * 0.08, s * 0.16);
        c.quadraticCurveTo(s * 0.06, s * 0.44, s * 0.0, s * 0.76);
        c.stroke();
        c.restore();
      }
    } else {
      for (const side of [1, -1]) {
        const swing = walking ? sin(step + (side > 0 ? 0 : PI)) * 0.13 : side * 0.03;
        const [fx, fy] = [s * (0.03 + swing), side * s * 0.125];
        c.strokeStyle = orange;
        c.lineWidth = s * 0.018;
        c.beginPath();
        c.moveTo(-s * 0.02, side * s * 0.05);
        c.lineTo(fx, fy);
        for (const toe of [-0.5, 0, 0.5]) {
          c.moveTo(fx, fy);
          c.lineTo(fx + s * 0.075 * cos(toe), fy + s * 0.075 * sin(toe));
        }
        c.stroke();
      }
    }
    c.save();
    c.translate(-s * 0.1, 0);
    stamp(c, bird(a.id % 3), (s * 0.68) / 100);
    c.restore();
    // It looks around as it stands, and pecks as it goes for something.
    const busy = a.doing === "seek" || a.doing === "eat";
    const peck = busy && !flying ? max(0, sin(scene.time * 5)) * 0.05 : 0;
    const look = flying || busy ? 0 : 0.35 * sin(scene.time * 0.7 + a.id) * abs(sin(scene.time * 0.31));
    c.translate(s * 0.17, 0);
    c.rotate(look);
    c.translate(s * peck, 0);
    // The neck fades into the back.
    const neck = c.createRadialGradient(s * 0.05, 0, s * 0.03, s * 0.02, 0, s * 0.13);
    neck.addColorStop(0, "#5a525e");
    neck.addColorStop(0.55, "#514a55");
    neck.addColorStop(1, "rgba(76,69,80,0)");
    c.fillStyle = neck;
    c.beginPath();
    c.ellipse(s * 0.02, 0, s * 0.13, s * 0.1, 0, 0, TAU);
    c.fill();
    const head = c.createRadialGradient(s * 0.1, -s * 0.03, 0, s * 0.1, 0, s * 0.09);
    head.addColorStop(0, "#7d7580");
    head.addColorStop(1, "#454049");
    c.fillStyle = head;
    c.beginPath();
    c.ellipse(s * 0.1, 0, s * 0.082, s * 0.066, 0, 0, TAU);
    c.fill();
    // The bill: orange at the base, dark and a little bent at the tip.
    c.strokeStyle = orange;
    c.lineWidth = s * 0.026;
    c.beginPath();
    c.moveTo(s * 0.17, 0);
    c.lineTo(s * 0.23, 0);
    c.stroke();
    c.strokeStyle = "#2a231f";
    c.lineWidth = s * 0.018;
    c.beginPath();
    c.moveTo(s * 0.23, 0);
    c.quadraticCurveTo(s * 0.29, 0, s * 0.33, s * 0.006);
    c.stroke();
    for (const side of [1, -1]) {
      c.fillStyle = "#e6e1e4";
      c.beginPath();
      c.arc(s * 0.125, side * s * 0.05, s * 0.014, 0, TAU);
      c.fill();
      c.fillStyle = "#0e0c10";
      c.beginPath();
      c.arc(s * 0.127, side * s * 0.051, s * 0.01, 0, TAU);
      c.fill();
    }
  },

  horseshoe(c, a, scene) {
    // The middle is that of the shell, and the tail comes after it.
    c.rotate(a.heading);
    const s = a.size;
    const [shell, light, dark] = pick(
      [
        ["#6b5a35", "#a08d5a", "#352b18"],
        ["#5c5236", "#8f845c", "#2d281a"],
        ["#75573a", "#ab8759", "#3a2919"],
      ],
      a.id,
      13,
    );
    c.lineCap = "round";
    c.lineJoin = "round";
    const sway = 0.1 * sin(scene.time * 0.5 + a.id) * (a.moving ? 1 : 0.4);
    c.strokeStyle = dark;
    c.lineWidth = s * 0.022;
    c.beginPath();
    c.moveTo(-s * 0.2, 0);
    c.quadraticCurveTo(-s * 0.4, s * sway * 0.25, -s * 0.6, s * sway);
    c.stroke();
    c.lineWidth = s * 0.01;
    c.beginPath();
    c.moveTo(-s * 0.55, s * sway * 0.8);
    c.lineTo(-s * 0.7, s * sway * 1.35);
    c.stroke();

    const shade = (x, r) => {
      const made = c.createRadialGradient(x + s * 0.02, -s * 0.05, s * 0.01, x, 0, r);
      made.addColorStop(0, light);
      made.addColorStop(0.55, shell);
      made.addColorStop(1, dark);
      return made;
    };
    // The back half: six movable spines on each side, and a notch for the tail.
    c.strokeStyle = shell;
    c.lineWidth = s * 0.012;
    c.beginPath();
    for (const side of [1, -1])
      for (let i = 0; i < 6; i++) {
        const [x, y] = [s * (0.0 - i * 0.033), side * s * (0.165 - i * 0.018)];
        c.moveTo(x, y);
        c.lineTo(x - s * 0.045, y + side * s * 0.022);
      }
    c.stroke();
    c.fillStyle = shade(-s * 0.08, s * 0.22);
    c.beginPath();
    c.moveTo(s * 0.05, -s * 0.16);
    c.lineTo(-s * 0.01, -s * 0.175);
    c.quadraticCurveTo(-s * 0.14, -s * 0.12, -s * 0.22, -s * 0.055);
    c.lineTo(-s * 0.185, 0);
    c.lineTo(-s * 0.22, s * 0.055);
    c.quadraticCurveTo(-s * 0.14, s * 0.12, -s * 0.01, s * 0.175);
    c.lineTo(s * 0.05, s * 0.16);
    c.closePath();
    c.fill();
    c.strokeStyle = dark;
    c.lineWidth = s * 0.006;
    c.stroke();
    // The front, which gave it its name.
    c.fillStyle = shade(s * 0.1, s * 0.29);
    c.beginPath();
    c.moveTo(s * 0.28, 0);
    c.bezierCurveTo(s * 0.28, s * 0.15, s * 0.17, s * 0.25, s * 0.03, s * 0.25);
    c.quadraticCurveTo(-s * 0.05, s * 0.245, -s * 0.11, s * 0.205);
    c.quadraticCurveTo(-s * 0.03, s * 0.19, s * 0.02, s * 0.125);
    c.quadraticCurveTo(s * 0.035, 0, s * 0.02, -s * 0.125);
    c.quadraticCurveTo(-s * 0.03, -s * 0.19, -s * 0.11, -s * 0.205);
    c.quadraticCurveTo(-s * 0.05, -s * 0.245, s * 0.03, -s * 0.25);
    c.bezierCurveTo(s * 0.17, -s * 0.25, s * 0.28, -s * 0.15, s * 0.28, 0);
    c.closePath();
    c.fill();
    c.stroke();
    c.save();
    c.clip();
    speckle(c, a.id + 800, 30, s * 0.27, "rgba(28,22,10,0.22)", s * 0.007);
    c.restore();
    // Three ridges, with the eyes on the outer ones.
    c.strokeStyle = "rgba(24,18,8,0.5)";
    c.lineWidth = s * 0.008;
    c.beginPath();
    c.moveTo(s * 0.2, 0);
    c.lineTo(-s * 0.16, 0);
    for (const side of [1, -1]) {
      c.moveTo(s * 0.17, side * s * 0.075);
      c.quadraticCurveTo(s * 0.12, side * s * 0.135, s * 0.02, side * s * 0.12);
      c.moveTo(-s * 0.01, side * s * 0.075);
      c.lineTo(-s * 0.14, side * s * 0.04);
    }
    c.stroke();
    for (const side of [1, -1]) {
      c.fillStyle = "#15110a";
      c.beginPath();
      c.ellipse(s * 0.1, side * s * 0.128, s * 0.017, s * 0.009, side * -0.3, 0, TAU);
      c.fill();
    }
    // Old shells carry barnacles and slipper shells.
    for (let i = 0; i < 4; i++) {
      if (dice(a.id, 820 + i) < 0.4) continue;
      const turn = (dice(a.id, 830 + i) - 0.5) * 2.6;
      const out = s * (0.1 + 0.1 * dice(a.id, 840 + i));
      c.save();
      c.translate(s * 0.05 + cos(turn) * out, sin(turn) * out);
      stamp(c, barnacle(i, false), (s * 0.022) / 90);
      c.restore();
    }
  },

  hermit(c, a, scene) {
    c.rotate(a.heading);
    const s = a.size;
    const inside = a.doing === "shut";
    const { hermit: coat, left } = COATS[scene.place];
    const [leg, claw, small, face, band, feeler] = coat;
    if (!inside) {
      const step = a.stride * 0.55;
      c.lineCap = "round";
      c.lineWidth = s * 0.13;
      for (const side of [1, -1])
        for (let i = 0; i < 2; i++) {
          const swing = a.moving ? sin(step + i * PI + (side > 0 ? 0 : PI)) * 0.35 : 0;
          const turn = side * (0.75 + i * 0.5) + swing * side;
          const [kx, ky] = [s * (0.35 + 0.62 * cos(turn)), s * 0.75 * sin(turn)];
          c.strokeStyle = leg;
          c.beginPath();
          c.moveTo(s * 0.35, side * s * 0.12);
          c.lineTo(kx, ky);
          c.lineTo(kx + s * 0.42, ky + side * s * 0.1);
          c.stroke();
          if (!band) continue;
          // The bright bands near the tips of its legs.
          c.strokeStyle = band;
          c.beginPath();
          c.moveTo(kx + s * 0.2, ky + side * s * 0.048);
          c.lineTo(kx + s * 0.3, ky + side * s * 0.071);
          c.stroke();
        }
      // The right claw is the large one, or the left.
      const large = left ? -1 : 1;
      for (const [side, big] of [
        [large, 1],
        [-large, 0.62],
      ]) {
        const reach = a.doing === "inspect" ? 0.2 * sin(scene.time * 3 + side) : 0;
        c.save();
        c.translate(s * (0.95 + reach), side * s * 0.33);
        c.rotate(-side * 0.25);
        c.fillStyle = big === 1 ? claw : small;
        c.beginPath();
        c.ellipse(0, 0, s * 0.36 * big, s * 0.2 * big, 0, 0, TAU);
        c.fill();
        c.beginPath();
        c.moveTo(s * 0.2 * big, -s * 0.17 * big);
        c.lineTo(s * 0.62 * big, -s * 0.02);
        c.lineTo(s * 0.2 * big, s * 0.02);
        c.lineTo(s * 0.58 * big, s * 0.08);
        c.lineTo(s * 0.18 * big, s * 0.18 * big);
        c.fill();
        if (left) {
          c.fillStyle = band;
          c.beginPath();
          c.ellipse(s * 0.46 * big, s * 0.03, s * 0.14 * big, s * 0.075 * big, 0, 0, TAU);
          c.fill();
        }
        c.restore();
      }
      c.fillStyle = face;
      c.beginPath();
      c.ellipse(s * 0.55, 0, s * 0.34, s * 0.24, 0, 0, TAU);
      c.fill();
      c.lineWidth = s * 0.06;
      c.strokeStyle = feeler;
      for (const side of [1, -1]) {
        const flick = 0.2 * sin(scene.time * 5 + a.id * side) * max(0, sin(scene.time * 0.7 + a.id));
        c.beginPath();
        c.moveTo(s * 0.8, side * s * 0.07);
        c.lineTo(s * 1.02, side * s * 0.13);
        c.stroke();
        c.save();
        c.lineWidth = s * 0.03;
        c.beginPath();
        c.moveTo(s * 0.8, side * s * 0.12);
        c.quadraticCurveTo(s * 1.3, side * s * 0.4, s * 1.75, side * s * (0.45 + flick));
        c.stroke();
        c.restore();
        c.fillStyle = "#15120f";
        c.beginPath();
        c.arc(s * 1.04, side * s * 0.13, s * 0.06, 0, TAU);
        c.fill();
      }
    }
    c.translate(-a.shell * 0.28, 0);
    c.rotate(0.12 * (a.moving ? sin(a.stride * 0.5) : 0));
    stamp(c, snail(a.grewIt, variantOf(a.grewIt, a.id)), a.shell / 88);
  },

  shrimp(c, a, scene) {
    c.rotate(a.heading);
    const s = a.size;
    const curl = a.moving ? 0.5 : 0.08 * sin(scene.time * 0.8 + a.id);
    c.lineCap = "round";
    // Glass, with rust colored lines.
    for (let i = 0; i < 7; i++) {
      const t = i / 6;
      c.fillStyle = `rgba(214,206,186,${0.5 - t * 0.16})`;
      c.beginPath();
      c.ellipse(s * (0.22 - t * 0.62), curl * t * t * s * 0.5, s * 0.1, s * (0.085 - t * 0.04), 0, 0, TAU);
      c.fill();
    }
    c.strokeStyle = "rgba(142,84,52,0.65)";
    c.lineWidth = s * 0.014;
    c.beginPath();
    for (let i = 0; i < 6; i++) {
      const t = i / 6;
      c.moveTo(s * (0.2 - t * 0.6), -s * 0.06 + curl * t * t * s * 0.5);
      c.lineTo(s * (0.16 - t * 0.6), s * 0.06 + curl * t * t * s * 0.5);
    }
    for (const side of [1, -1]) {
      const wave = 0.08 * sin(scene.time * 1.3 + a.id + side);
      c.moveTo(s * 0.3, side * s * 0.03);
      c.quadraticCurveTo(s * 0.6, side * s * 0.12, s * 1.05, side * s * (0.3 + wave));
      for (let i = 0; i < 3; i++) {
        c.moveTo(s * (0.18 - i * 0.09), side * s * 0.05);
        c.lineTo(s * (0.24 - i * 0.1), side * s * 0.17);
      }
    }
    c.stroke();
    c.fillStyle = "rgba(214,206,186,0.5)";
    for (const turn of [-0.35, 0, 0.35]) {
      c.beginPath();
      c.ellipse(-s * 0.47, curl * s * 0.5 + turn * s * 0.2, s * 0.09, s * 0.03, -turn, 0, TAU);
      c.fill();
    }
    c.fillStyle = scene.lamp > 0.2 ? "#ffb45e" : "#1a1512";
    for (const side of [1, -1]) {
      c.beginPath();
      c.arc(s * 0.29, side * s * 0.055, s * 0.024, 0, TAU);
      c.fill();
    }
  },

  fish(c, a, scene) {
    c.rotate(a.heading);
    const long = a.size;
    // A mummichog: stout, blunt at both ends, and barred if it is a male.
    const male = dice(a.id, 6) < 0.5;
    const [back, flank, belly] = male
      ? ["#3f4426", "#5f6636", "#b39a45"]
      : ["#59563c", "#7d7855", "#aaa27c"];
    const points = 18;
    const swim = a.moving ? 1 : 0.2;
    const spine = [];
    for (let i = 0; i <= points; i++) {
      const t = i / points;
      const wave = sin(t * 4.5 - scene.time * (a.moving ? 15 : 1.6) + a.id) * long * 0.06 * t * t * swim;
      spine.push([long * (0.5 - t * 0.84), wave]);
    }
    // Half as wide as this at each point, from the snout to the root of the tail.
    const width = (t) => long * 0.112 * Math.sqrt(Math.min(1, 0.16 + t * 4.2)) * (1 - 0.66 * max(0, t - 0.25) ** 0.9);
    const ribbon = (k, color) => {
      c.fillStyle = color;
      c.beginPath();
      spine.forEach(([x, y], i) => c.lineTo(x, y - width(i / points) * k));
      const [[nx, ny], [ex, ey]] = [spine[0], spine[points]];
      c.quadraticCurveTo(ex - long * 0.05 * k, ey, ex, ey + width(1) * k);
      [...spine].reverse().forEach(([x, y], i) => c.lineTo(x, y + width(1 - i / points) * k));
      c.quadraticCurveTo(nx + long * 0.055 * k, ny, nx, ny - width(0) * k);
      c.fill();
    };
    // The fins, which let light through.
    c.fillStyle = belly;
    c.globalAlpha = 0.55;
    const [tx, ty] = spine[points];
    const flick = (ty - spine[points - 3][1]) * 1.4;
    c.beginPath();
    c.moveTo(tx + long * 0.02, ty - width(1) * 0.8);
    c.quadraticCurveTo(tx - long * 0.1, ty - long * 0.085 + flick, tx - long * 0.155, ty + flick);
    c.quadraticCurveTo(tx - long * 0.1, ty + long * 0.085 + flick, tx + long * 0.02, ty + width(1) * 0.8);
    c.fill();
    for (const side of [1, -1]) {
      const fan = 0.2 * sin(scene.time * (a.moving ? 9 : 3) + a.id + side);
      c.beginPath();
      c.ellipse(long * 0.17, side * long * 0.125, long * 0.075, long * 0.035, side * (2.45 + fan), 0, TAU);
      c.fill();
    }
    c.globalAlpha = 1;
    ribbon(1, belly);
    ribbon(0.86, flank);
    if (male) {
      // Silver bars down the sides.
      c.strokeStyle = "rgba(214,218,190,0.6)";
      c.lineWidth = long * 0.011;
      c.beginPath();
      for (let i = 6; i < points; i++) {
        const [x, y] = spine[i];
        const wide = width(i / points);
        for (const side of [1, -1]) {
          c.moveTo(x, y + side * wide * 0.42);
          c.lineTo(x - long * 0.006, y + side * wide * 0.92);
        }
      }
      c.stroke();
    }
    ribbon(0.45, back);
    // The fin on its back, seen from above.
    c.strokeStyle = flank;
    c.lineWidth = long * 0.014;
    c.lineCap = "round";
    c.beginPath();
    for (const [x, y] of spine.slice(10, 15)) c.lineTo(x, y);
    c.stroke();
    for (const side of [1, -1]) {
      c.fillStyle = "#c9b45c";
      c.beginPath();
      c.arc(long * 0.42, spine[2][1] + side * long * 0.072, long * 0.021, 0, TAU);
      c.fill();
      c.fillStyle = "#14110b";
      c.beginPath();
      c.arc(long * 0.422, spine[2][1] + side * long * 0.075, long * 0.013, 0, TAU);
      c.fill();
    }
  },

  slug(c, a, scene) {
    c.rotate(a.heading);
    const s = a.size;
    c.fillStyle = "#cfc3ad";
    c.beginPath();
    c.ellipse(0, 0, s * 0.5, s * 0.13, 0, 0, TAU);
    c.fill();
    // The shag: rows of soft fingers on its back.
    c.lineCap = "round";
    const push = surge(scene, a.x, a.y);
    for (let row = 0; row < 13; row++) {
      const x = s * (0.3 - row * 0.062);
      const wide = s * 0.21 * sin((PI * (row + 2)) / 16);
      for (const side of [1, -1])
        for (let k = 0; k < 4; k++) {
          const grey = 104 + 60 * dice(a.id, row * 9 + k);
          c.strokeStyle = `rgb(${grey + 12},${grey},${grey - 14})`;
          c.lineWidth = s * 0.028;
          const from = side * (0.02 + k * 0.03) * s;
          const sway = 0.03 * sin(scene.time * 0.9 + row + k) + 0.05 * push;
          c.beginPath();
          c.moveTo(x, from);
          c.lineTo(x - s * (0.07 + sway), from + side * wide * (0.35 + k * 0.17));
          c.stroke();
        }
    }
    c.fillStyle = "#efe6d6";
    c.beginPath();
    c.ellipse(s * 0.4, 0, s * 0.09, s * 0.07, 0, 0, TAU);
    c.fill();
    c.strokeStyle = "#d8ccb6";
    c.lineWidth = s * 0.022;
    c.beginPath();
    for (const side of [1, -1]) {
      c.moveTo(s * 0.45, side * s * 0.04);
      c.lineTo(s * 0.62, side * s * (0.15 + 0.02 * sin(scene.time + side)));
      c.moveTo(s * 0.37, side * s * 0.02);
      c.lineTo(s * 0.42, side * s * 0.09);
    }
    c.stroke();
  },

  anemone(c, a, scene) {
    flower(c, a, scene, {
      coat: pick(
        [
          ["#7a4a2c", "#d9a878", "#a65f34"],
          ["#8f8a7c", "#efe9da", "#c9a48a"],
          ["#5f4630", "#b88f63", "#7d5030"],
          ["#8a4433", "#e2a08a", "#a9523d"],
        ],
        a.id,
        7,
      ),
      edge: "#2c1d12",
      rings: [
        [34, 1.08, 0.05],
        [26, 0.84, 0.055],
        [16, 0.58, 0.06],
      ],
    });
  },

  weed(c, a, scene) {
    // Bladder wrack: flat olive fronds that fork, with floats in pairs.
    const flat = a.doing === "shut";
    const push = flat ? 0 : surge(scene, a.x, a.y);
    // The floats lift it when there is water over it, so from above it is narrower, and its tips
    // go back and forth with the waves. A storm bends it over, the way they run.
    const deep = flat ? 0 : Math.min(1, max(0, (scene.level - a.ground - 30) / 350));
    const [wx, wy] = scene.way;
    const phase = scene.time * 0.95 - (a.x * wx + a.y * wy) * 0.006;
    const rush = scene.waves * (0.35 + 0.75 * sin(phase) + 0.2 * sin(phase * 2 + a.id));
    const sweep = flat ? 0 : a.size * 0.4 * (0.35 * push + rush) * (0.6 + 0.4 * deep);
    /** Where a place on a frond goes, by how far up it is, from 0 to 1. */
    const swept = (x, y, up) => {
      const [narrow, by] = [1 - 0.24 * deep * up, sweep * up * up];
      return [x * narrow + wx * by, y * narrow + wy * by];
    };
    const fronds = 5 + (a.id % 3);
    c.lineCap = "round";
    c.lineJoin = "round";
    const [dark, light] = pick(
      [
        ["#3b3d17", "#6b6a2a"],
        ["#463a18", "#7d6a2c"],
        ["#2f3a19", "#5d6d2f"],
      ],
      a.id,
      8,
    );
    const main = dice(a.id, 9) * TAU;
    const parts = [];
    const tips = [];
    const floats = [];
    const branch = (x, y, turn, long, wide, depth, seed) => {
      const sway = push * (0.24 + 0.16 * (3 - depth)) + 0.05 * sin(scene.time * 0.4 + seed) + 0.09 * scene.waves * sin(scene.time * 2.6 + seed);
      const to = turn + (flat ? 0 : sway);
      const [ex, ey] = [x + cos(to) * long, y + sin(to) * long];
      const bend = turn + (dice(seed, 1) - 0.5) * 0.7;
      const [mx, my] = [x + cos(bend) * long * 0.55, y + sin(bend) * long * 0.55];
      const up = (2 - depth) / 3;
      const middle = swept(mx, my, up + 1 / 6);
      parts.push([...swept(x, y, up), ...middle, ...swept(ex, ey, up + 1 / 3), wide]);
      if (depth === 0) {
        tips.push([...swept(ex, ey, 1), wide, to]);
        return;
      }
      if (depth === 1 && dice(seed, 2) > 0.4)
        for (const side of [1, -1])
          floats.push([
            middle[0] - sin(to) * side * wide * 0.5,
            middle[1] + cos(to) * side * wide * 0.5,
            wide * 0.42,
          ]);
      for (const side of [1, -1])
        branch(
          ex,
          ey,
          to + side * (0.3 + 0.22 * dice(seed, 3)),
          long * (0.68 + 0.2 * dice(seed, 4 + side)),
          wide * 0.82,
          depth - 1,
          seed * 2 + (side > 0 ? 1 : 0) + 11,
        );
    };
    for (let i = 0; i < fronds; i++) {
      const turn = main + (i / fronds - 0.5) * 3.4 + 0.5 * dice(a.id, i + 60);
      const long = a.size * 0.3 * (0.75 + 0.5 * dice(a.id, i + 70));
      branch(0, 0, turn, long, a.size * 0.066, 2, a.id * 97 + i * 13);
    }
    // All of the blade first, then all of its midrib, so that forks have no seams.
    for (const [color, share] of [
      [dark, 1.12],
      [light, 0.88],
      [dark, 0.2],
    ]) {
      c.strokeStyle = color;
      for (const [x, y, mx, my, ex, ey, wide] of parts) {
        c.lineWidth = wide * share;
        c.beginPath();
        c.moveTo(x, y);
        c.quadraticCurveTo(mx, my, ex, ey);
        c.stroke();
      }
    }
    // Floats in pairs, and swollen, paler tips.
    c.strokeStyle = dark;
    c.lineWidth = a.size * 0.006;
    c.fillStyle = "#85813c";
    for (const [x, y, r] of floats) {
      c.beginPath();
      c.arc(x, y, r, 0, TAU);
      c.fill();
      c.stroke();
    }
    c.fillStyle = "#a09a4e";
    for (const [x, y, wide, to] of tips) {
      c.beginPath();
      c.ellipse(x, y, wide * 0.95, wide * 0.52, to, 0, TAU);
      c.fill();
    }
    c.fillStyle = dark;
    c.beginPath();
    c.arc(0, 0, a.size * 0.045, 0, TAU);
    c.fill();
  },
};

/** A green crab, facing up, `a.size` wide. */
function crab(c, a, scene, empty) {
  const s = a.size;
  const [shell, light, dark] = pick(
    [
      ["#4c5a35", "#87935a", "#262e1a"],
      ["#5d5a34", "#a09a5b", "#312f19"],
      ["#6b4a2e", "#b0844f", "#382514"],
    ],
    a.id,
    10,
  );
  const low = a.doing === "hide" || empty;
  const step = a.stride * 0.13;
  c.lineCap = "round";
  c.lineJoin = "round";
  for (const side of [1, -1])
    for (let i = 0; i < 4; i++) {
      const swing = a.moving && !empty ? sin(step + i * 1.7 + (side > 0 ? 0 : PI)) : 0;
      const turn = 0.5 - i * 0.42 + swing * 0.16;
      const [hx, hy] = [side * s * 0.4, s * (-0.06 + i * 0.09)];
      const out = low ? 0.26 : 0.36;
      const [kx, ky] = [hx + side * s * out * cos(turn), hy - s * out * sin(turn) - s * 0.05];
      const tip = turn - 0.75;
      const reach = (low ? 0.2 : 0.34) + swing * 0.03;
      c.strokeStyle = i === 3 ? dark : shell;
      c.lineWidth = s * 0.075;
      c.beginPath();
      c.moveTo(hx, hy);
      c.lineTo(kx, ky);
      c.stroke();
      c.lineWidth = s * 0.042;
      c.beginPath();
      c.moveTo(kx, ky);
      c.lineTo(kx + side * s * reach * cos(tip), ky - s * reach * sin(tip));
      c.stroke();
    }
  for (const side of [1, -1]) {
    if (!empty && a.claw === (side < 0 ? 1 : 2)) continue;
    const eat = a.doing === "eat" ? 0.12 * sin(scene.time * 2.2 + side) : 0;
    const [ex, ey] = [side * s * 0.5, -s * 0.34];
    const [cx, cy] = [side * s * (0.24 + eat), -s * (0.54 - abs(eat))];
    c.strokeStyle = shell;
    c.lineWidth = s * 0.12;
    c.beginPath();
    c.moveTo(side * s * 0.34, -s * 0.12);
    c.lineTo(ex, ey);
    c.lineTo(cx, cy);
    c.stroke();
    c.save();
    c.translate(cx, cy);
    c.scale(side, 1);
    c.rotate(-0.5);
    c.fillStyle = light;
    c.beginPath();
    c.ellipse(-s * 0.06, 0, s * 0.17, s * 0.1, 0, 0, TAU);
    c.fill();
    c.fillStyle = dark;
    const gape = 0.03 + (a.doing === "eat" ? 0.03 * (1 + sin(scene.time * 3 + side)) : 0.02);
    for (const jaw of [1, -1]) {
      c.beginPath();
      c.moveTo(-s * 0.16, jaw * s * 0.08);
      c.quadraticCurveTo(-s * 0.32, jaw * s * 0.1, -s * 0.36, jaw * s * gape);
      c.quadraticCurveTo(-s * 0.26, jaw * s * 0.02, -s * 0.16, jaw * s * 0.01);
      c.fill();
    }
    c.restore();
  }
  // The shell: five teeth on each side of the front, three between the eyes.
  c.beginPath();
  c.moveTo(0, -s * 0.36);
  const front = [
    [0.06, -0.335],
    [0.11, -0.355],
    [0.16, -0.315],
    [0.25, -0.33],
    [0.28, -0.28],
    [0.36, -0.285],
    [0.37, -0.225],
    [0.45, -0.215],
    [0.44, -0.155],
    [0.51, -0.125],
    [0.47, -0.05],
  ];
  for (const [x, y] of front) c.lineTo(x * s, y * s);
  c.bezierCurveTo(s * 0.42, s * 0.16, s * 0.28, s * 0.3, s * 0.15, s * 0.32);
  c.lineTo(-s * 0.15, s * 0.32);
  c.bezierCurveTo(-s * 0.28, s * 0.3, -s * 0.42, s * 0.16, -s * 0.47, -s * 0.05);
  for (const [x, y] of [...front].reverse().slice(1)) c.lineTo(-x * s, y * s);
  c.closePath();
  const shade = c.createRadialGradient(-s * 0.08, -s * 0.14, s * 0.02, 0, 0, s * 0.52);
  shade.addColorStop(0, light);
  shade.addColorStop(0.5, shell);
  shade.addColorStop(1, dark);
  c.fillStyle = shade;
  c.fill();
  c.strokeStyle = dark;
  c.lineWidth = s * 0.014;
  c.stroke();
  c.save();
  c.clip();
  speckle(c, a.id + 300, 34, s * 0.42, "rgba(22,24,10,0.42)", s * 0.02);
  speckle(c, a.id + 400, 20, s * 0.4, "rgba(232,226,160,0.4)", s * 0.014);
  c.strokeStyle = "rgba(20,20,8,0.45)";
  c.lineWidth = s * 0.014;
  c.beginPath();
  c.moveTo(-s * 0.12, -s * 0.06);
  c.quadraticCurveTo(-s * 0.05, s * 0.06, -s * 0.09, s * 0.2);
  c.moveTo(s * 0.12, -s * 0.06);
  c.quadraticCurveTo(s * 0.05, s * 0.06, s * 0.09, s * 0.2);
  c.stroke();
  c.restore();
  if (empty) return;
  for (const side of [1, -1]) {
    c.fillStyle = "#0f0d08";
    c.beginPath();
    c.arc(side * s * 0.135, -s * 0.35, s * 0.026, 0, TAU);
    c.fill();
  }
}

/** An Asian shore crab, facing up: a square shell, three teeth, banded legs. Or a striped one. */
function shoreCrab(c, a, scene, empty, striped = false) {
  const s = a.size;
  const [shell, light, dark] = pick(
    striped ? STRIPED : [
      ["#6a4038", "#a97a62", "#331c1c"],
      ["#5a4a34", "#998560", "#2b2217"],
      ["#5b3a4a", "#94707c", "#2c1a24"],
    ],
    a.id,
    12,
  );
  const low = a.doing === "hide" || empty;
  const step = a.stride * 0.16;
  c.lineCap = "round";
  c.lineJoin = "round";
  for (const side of [1, -1])
    for (let i = 0; i < 4; i++) {
      const swing = a.moving && !empty ? sin(step + i * 1.7 + (side > 0 ? 0 : PI)) : 0;
      const turn = 0.42 - i * 0.4 + swing * 0.16;
      const [hx, hy] = [side * s * 0.38, s * (-0.08 + i * 0.12)];
      const out = low ? 0.28 : 0.4;
      const [kx, ky] = [hx + side * s * out * cos(turn), hy - s * out * sin(turn) - s * 0.05];
      const tip = turn - 0.7;
      const reach = (low ? 0.22 : 0.38) + swing * 0.03;
      const [ex, ey] = [kx + side * s * reach * cos(tip), ky - s * reach * sin(tip)];
      // Light, with dark bands over it.
      for (const [color, dash] of [
        [light, []],
        [dark, [s * 0.05, s * 0.11]],
      ]) {
        c.strokeStyle = color;
        c.setLineDash(dash);
        c.lineCap = dash.length ? "butt" : "round";
        c.lineWidth = s * 0.075;
        c.beginPath();
        c.moveTo(hx, hy);
        c.lineTo(kx, ky);
        c.stroke();
        c.lineWidth = s * 0.042;
        c.beginPath();
        c.moveTo(kx, ky);
        c.lineTo(ex, ey);
        c.stroke();
      }
      c.setLineDash([]);
      c.lineCap = "round";
    }
  for (const side of [1, -1]) {
    if (!empty && a.claw === (side < 0 ? 1 : 2)) continue;
    const eat = a.doing === "eat" ? 0.1 * sin(scene.time * 2.4 + side) : 0;
    const [cx, cy] = [side * s * (0.24 + eat), -s * (0.6 - abs(eat))];
    c.strokeStyle = shell;
    c.lineWidth = s * 0.13;
    c.beginPath();
    c.moveTo(side * s * 0.32, -s * 0.2);
    c.lineTo(side * s * 0.46, -s * 0.42);
    c.lineTo(cx, cy);
    c.stroke();
    c.save();
    c.translate(cx, cy);
    c.scale(side, 1);
    c.rotate(-0.35);
    c.fillStyle = striped ? "#8a4a5c" : light;
    c.beginPath();
    c.ellipse(-s * 0.04, 0, s * 0.18, s * 0.13, 0, 0, TAU);
    c.fill();
    speckle(c, a.id + 500, 9, s * 0.1, dark, s * 0.018);
    c.fillStyle = dark;
    const gape = 0.035 + (a.doing === "eat" ? 0.03 * (1 + sin(scene.time * 3 + side)) : 0.015);
    for (const jaw of [1, -1]) {
      c.beginPath();
      c.moveTo(-s * 0.15, jaw * s * 0.1);
      c.quadraticCurveTo(-s * 0.31, jaw * s * 0.11, -s * 0.34, jaw * s * gape);
      c.quadraticCurveTo(-s * 0.25, jaw * s * 0.02, -s * 0.15, jaw * s * 0.01);
      c.fill();
    }
    c.restore();
  }
  const edge = [
    [0.27, -0.37],
    [0.4, -0.36],
    [0.41, -0.27],
    [0.47, -0.26],
    [0.46, -0.16],
    [0.5, -0.14],
    [0.46, -0.02],
  ];
  c.beginPath();
  c.moveTo(0, -s * 0.36);
  for (const [x, y] of edge) c.lineTo(x * s, y * s);
  c.bezierCurveTo(s * 0.43, s * 0.2, s * 0.36, s * 0.36, s * 0.24, s * 0.38);
  c.lineTo(-s * 0.24, s * 0.38);
  c.bezierCurveTo(-s * 0.36, s * 0.36, -s * 0.43, s * 0.2, -s * 0.46, -s * 0.02);
  for (const [x, y] of [...edge].reverse().slice(1)) c.lineTo(-x * s, y * s);
  c.closePath();
  const shade = c.createRadialGradient(-s * 0.08, -s * 0.12, s * 0.02, 0, 0, s * 0.56);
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
  if (striped) {
    // Thin green lines from side to side.
    c.strokeStyle = "rgba(126,190,120,0.75)";
    c.lineWidth = s * 0.017;
    c.beginPath();
    for (let i = 0; i < 9; i++) {
      const y = s * (-0.27 + i * 0.066);
      for (const side of [1, -1]) {
        const from = 0.05 + 0.1 * dice(a.id, i + 20);
        c.moveTo(side * s * from, y);
        c.quadraticCurveTo(side * s * 0.3, y - s * 0.012, side * s * 0.5, y + s * 0.045);
      }
    }
    c.stroke();
  }
  speckle(c, a.id + 600, 26, s * 0.46, "rgba(30,12,14,0.45)", s * 0.028);
  speckle(c, a.id + 700, 16, s * 0.42, "rgba(236,214,186,0.4)", s * 0.016);
  c.restore();
  if (empty) return;
  // The eyes are far apart, at the corners.
  c.fillStyle = "#0f0b0a";
  for (const side of [1, -1]) {
    c.beginPath();
    c.arc(side * s * 0.27, -s * 0.39, s * 0.034, 0, TAU);
    c.fill();
  }
}

const STRIPED = [
  ["#25382c", "#4d7058", "#101a16"],
  ["#30303a", "#5d6474", "#14141b"],
  ["#3a2a34", "#6e5262", "#1a1118"],
];

/** From the bottom up. */
const ORDER = [
  "crumb",
  "coral",
  // Stiff and low, so what crawls goes over it.
  "coralweed",
  "borer",
  "barnacle",
  "mussel",
  "shell",
  "husk",
  "anemone",
  "cluster",
  "green",
  "dahlia",
  "beadlet",
  "snakelocks",
  "urchin",
  "greenurchin",
  "helmet",
  "limpet",
  "opihi",
  "chiton",
  "cucumber",
  "periwinkle",
  "smooth",
  "topshell",
  "turban",
  "nerite",
  "cowrie",
  "ochre",
  "whelk",
  "dogwhelk",
  "drupe",
  "star",
  "bloodstar",
  "cushion",
  "brittle",
  "slug",
  "opal",
  "rose",
  "hermit",
  "shrimp",
  "sucker",
  "gunnel",
  "fish",
  "sculpin",
  "blenny",
  "goby",
  "shanny",
  "octopus",
  "moray",
  "lobster",
  "horseshoe",
  "shorecrab",
  "crab",
  "striped",
  "aama",
  "moss",
  "fork",
  "kelp",
  "weed",
  "grass",
  "limu",
  "lumpfish",
  "tang",
  "sandpiper",
  "turnstone",
  "oystercatcher",
];

/**
 * Draws the animals of `sim.animals` on a cleared canvas whose units are
 * millimeters. `scene` has the time in seconds, how strong the surge, the waves,
 * and the lamp are, which `place` it is, the way the waves run, the level of the sea, what is
 * `inView`, and the `openness` of an anemone.
 */
export function drawAnimals(c, animals, scene) {
  const layers = new Map(ORDER.map((kind) => [kind, []]));
  for (const animal of animals)
    if (scene.inView(animal.x, animal.y, animal.size * 1.6)) layers.get(animal.kind).push(animal);
  for (const [kind, layer] of layers)
    for (const animal of layer) {
      c.save();
      c.translate(animal.x, animal.y);
      draw[kind](c, animal, scene);
      c.restore();
    }
}

/** What part of its size an animal reaches from its middle, where that is not half. */
const REACH = {
  hermit: 0.9,
  weed: 0.2,
  horseshoe: 0.27,
  grass: 0.15,
  octopus: 0.3,
  rose: 0.6,
  limu: 0.2,
  borer: 0.75,
  brittle: 0.3,
  cucumber: 0.3,
  moray: 0.2,
  moss: 0.3,
  kelp: 0.2,
  lobster: 0.4,
  gunnel: 0.3,
  coralweed: 0.35,
  fork: 0.25,
  goby: 0.4,
};

/** How far from its middle an animal can be tapped. */
export const reachOf = (animal) => max(9, animal.size * (REACH[animal.kind] ?? 0.5));
