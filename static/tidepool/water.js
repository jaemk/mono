// The rock, the water over it, and the light, in WebGL. The animals come in as
// a picture that draw.js made.

import { COLUMNS, HEIGHT, ROWS, WIDTH } from "./sim.js";

/** Pixels of the baked rock for each millimeter. */
const BAKED = 2;

// No uniform may have the name of its input: Chromium's own check, where it is in use, refuses to
// link such a program.
const VERTEX = `#version 300 es
in vec2 vertex;
out vec2 at;
void main() {
  at = vertex * 0.5 + 0.5;
  gl_Position = vec4(vertex, 0.0, 1.0);
}`;

const NOISE = `
float dice(vec2 p) {
  vec3 q = fract(vec3(p.xyx) * 0.1031);
  q += dot(q, q.yzx + 33.33);
  return fract((q.x + q.y) * q.z);
}
vec2 dice2(vec2 p) {
  vec3 q = fract(vec3(p.xyx) * vec3(0.1031, 0.1030, 0.0973));
  q += dot(q, q.yzx + 33.33);
  return fract((q.xx + q.yz) * q.zy);
}
float noise(vec2 p) {
  vec2 i = floor(p), f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(mix(dice(i), dice(i + vec2(1, 0)), f.x),
             mix(dice(i + vec2(0, 1)), dice(i + vec2(1, 1)), f.x), f.y);
}
float rough(vec2 p) {
  float sum = 0.0, weight = 0.5;
  for (int i = 0; i < 5; i++) {
    sum += weight * noise(p);
    p = mat2(1.6, 1.2, -1.2, 1.6) * p;
    weight *= 0.5;
  }
  return sum;
}`;

// In the pond, granite boulders with cobbles around them, which the glacier left along
// that coast and people piled up beside the breachway. In Monterey, a ledge of
// granodiorite, which has crystals of feldspar as long as a thumb. On Oahu, dark lava full of
// holes that gas has left in it, and white sand of coral and shells. Near Bar Harbor, coarse
// pink granite in blocks, and cobbles of it that the sea has rolled round. In Porthleven, dark
// slate whose layers stand on edge, with veins of white quartz.
//
// Which of them it is, by the number of the ground, and the angle that the layers of slate run at are
// constants, so that what the other pools need is left out.
const rockOf = (ground, lean) => `#version 300 es
precision highp float;
in vec2 at;
out vec4 color;
uniform sampler2D heights;
// 1 where the rock is that. Boulders where it is none of them.
const float ledge = ${ground === 1 ? "1.0" : "0.0"}, lava = ${ground === 2 ? "1.0" : "0.0"};
const float blocks = ${ground === 3 ? "1.0" : "0.0"}, slate = ${ground === 4 ? "1.0" : "0.0"};
const float lean = ${lean.toFixed(4)};
const float seed = 3.7; // The rocks stay the same, so this does too
${NOISE}
// The pebble at p: how far inside, a number of its own, and how round it is there.
vec3 pebbles(vec2 p, float share) {
  vec2 cell = floor(p);
  vec3 found = vec3(-1.0, 0.0, 0.0);
  for (int y = -1; y <= 1; y++)
    for (int x = -1; x <= 1; x++) {
      vec2 c = cell + vec2(x, y);
      vec2 r = dice2(c + seed);
      if (dice(c * 1.7 + seed) > share) continue;
      vec2 d = p - c - 0.2 - 0.6 * r;
      float turn = r.x * 6.3;
      d = mat2(cos(turn), -sin(turn), sin(turn), cos(turn)) * d;
      d.y *= 1.2 + r.y * 0.9;
      float size = 0.22 + 0.32 * dice(c + 7.7);
      d += 0.09 * (vec2(noise(p * 3.1 + c), noise(p * 3.1 - c)) - 0.5);
      float inside = 1.0 - length(d) / size;
      if (inside > found.x) found = vec3(inside, dice(c + 3.3), sqrt(max(0.0, inside * (2.0 - inside))));
    }
  return found;
}
// Feldspar, quartz, and flakes of black mica. n is what sets one stone apart
// from the next: pink or gray, light or dark, and now and then with bands.
vec3 granite(vec2 p, float n) {
  vec3 feldspar = mix(vec3(0.60, 0.58, 0.55), vec3(0.68, 0.50, 0.43), smoothstep(0.35, 0.75, n));
  float grain = noise(p * 0.55 + n * 70.0);
  vec3 made = mix(feldspar * 0.86, feldspar * 1.12, smoothstep(0.35, 0.65, grain));
  made = mix(made, vec3(0.50, 0.50, 0.51), 0.7 * smoothstep(0.62, 0.74, noise(p * 0.42 + n * 31.0 + 9.0)));
  made = mix(made, vec3(0.80, 0.77, 0.72), 0.6 * smoothstep(0.70, 0.80, noise(p * 0.36 + n * 53.0 + 21.0)));
  float mica = 0.70 - 0.12 * smoothstep(0.7, 1.0, dice(vec2(n * 91.0, 3.0)));
  // Turned, and of two sizes, so that no grid shows.
  vec2 q = mat2(0.80, 0.60, -0.60, 0.80) * p;
  float flakes = 0.62 * noise(q * 0.5 + n * 17.0 + 40.0) + 0.38 * noise(p * 0.83 + n * 29.0);
  made = mix(made, vec3(0.15, 0.145, 0.15), 0.8 * smoothstep(mica - 0.03, mica + 0.08, flakes));
  if (fract(n * 13.7) > 0.8) made *= 0.82 + 0.3 * noise(vec2(p.x + p.y * 0.4, p.y * 9.0) * 0.03 + n);
  return made * (0.84 + 0.3 * fract(n * 7.3));
}
// The granite of Mount Desert: pink feldspar, gray quartz, and black hornblende, each in grains as
// large as a pea. n is as above.
vec3 coarse(vec2 p, float n) {
  vec2 q = mat2(0.80, 0.60, -0.60, 0.80) * p;
  vec3 feldspar = mix(vec3(0.74, 0.55, 0.47), vec3(0.69, 0.60, 0.55), smoothstep(0.55, 0.95, n));
  vec3 made = feldspar * (0.84 + 0.32 * noise(p * 0.24 + n * 70.0));
  float quartz = 0.6 * noise(q * 0.27 + n * 31.0 + 9.0) + 0.4 * noise(p * 0.46 + n * 11.0);
  made = mix(made, vec3(0.55, 0.54, 0.55), 0.8 * smoothstep(0.56, 0.61, quartz));
  float dark = 0.6 * noise(q * 0.33 + n * 17.0 + 40.0) + 0.4 * noise(p * 0.60 + n * 29.0 + 5.0);
  made = mix(made, vec3(0.15, 0.145, 0.15), 0.85 * smoothstep(0.65, 0.69, dark));
  return made * (0.88 + 0.22 * fract(n * 7.3));
}
// Slate, from its layers: q.x is along them and q.y across. Mud and sand settled in turn, so some
// layers are paler and coarser. n is as above.
vec3 slated(vec2 q, float n) {
  vec3 made = mix(vec3(0.235, 0.255, 0.29), vec3(0.37, 0.385, 0.41), noise(vec2(q.x * 0.004, q.y * 0.075) + n * 31.0));
  float sandy = noise(vec2(q.x * 0.003, q.y * 0.042) + n * 17.0 + 9.0);
  made = mix(made, vec3(0.50, 0.475, 0.42), 0.55 * smoothstep(0.64, 0.74, sandy));
  made = mix(made, vec3(0.31, 0.37, 0.34), 0.5 * smoothstep(0.60, 0.75, noise(vec2(q.x * 0.005, q.y * 0.03) + n * 23.0 + 50.0)));
  made *= 0.76 + 0.46 * noise(vec2(q.x * 0.022, q.y * 0.85) + n * 40.0);
  return made * (0.88 + 0.22 * fract(n * 7.3));
}
// The large crystals: how far inside, and a number of its own.
vec2 crystals(vec2 p) {
  vec2 cell = floor(p);
  vec2 found = vec2(-1.0, 0.0);
  for (int y = -1; y <= 1; y++)
    for (int x = -1; x <= 1; x++) {
      vec2 c = cell + vec2(x, y);
      vec2 r = dice2(c + seed + 5.0);
      if (dice(c * 1.3 + seed) > 0.42) continue;
      vec2 d = p - c - 0.2 - 0.6 * r;
      float turn = r.y * 6.3;
      d = abs(mat2(cos(turn), -sin(turn), sin(turn), cos(turn)) * d);
      vec2 size = vec2(0.20 + 0.24 * r.x, 0.09 + 0.09 * r.y);
      float inside = min(size.x - d.x, size.y - d.y) - 0.03 * noise(p * 7.0);
      if (inside > found.x) found = vec2(inside, r.x);
    }
  return found;
}
void main() {
  vec2 p = at * vec2(${WIDTH}.0, ${HEIGHT}.0);
  float z = texture(heights, at).r;
  if (lava > 0.0) {
    // Its walls are steep, and would show the steps between the places that the height is known at.
    vec2 off = 16.0 * (vec2(rough(p * 0.045 + 70.0), rough(p * 0.045 + 170.0)) - 0.48);
    z = 0.0;
    for (int i = 0; i < 8; i++) {
      float turn = float(i) * 2.399;
      vec2 q = p + off + 13.0 * sqrt((float(i) + 0.5) / 8.0) * vec2(cos(turn), sin(turn));
      z += texture(heights, q / vec2(${WIDTH}.0, ${HEIGHT}.0)).r / 8.0;
    }
  }
  // The boulders, worn smooth, with a stain here and a crack there.
  vec3 base = granite(p, 0.25 + 0.5 * fract(seed * 0.27)) * (0.72 + 0.5 * rough(p * 0.02 + seed));
  base = mix(base, base * vec3(1.05, 0.90, 0.72), smoothstep(0.45, 0.7, rough(p * 0.009 + seed + 5.0)));
  float bump = 0.40 + 0.10 * rough(p * 0.12) + 0.03 * noise(p * 0.7);
  float crack = abs(noise(p * vec2(0.0032, 0.0058) + seed + 11.0) + 0.05 * noise(p * 0.045) - 0.52);
  float split = smoothstep(0.0045, 0.0, crack) * smoothstep(0.40, 0.60, noise(p * 0.006 + seed + 3.0));
  if (ledge > 0.0) {
    // Tan rather than pink, and the crystals standing out a little.
    base = mix(vec3(dot(base, vec3(0.34, 0.45, 0.21))), base, 0.58) * vec3(1.09, 1.02, 0.90);
    vec2 one = crystals(p * 0.034);
    float crystal = smoothstep(0.0, 0.03, one.x);
    vec3 pale = mix(vec3(0.80, 0.74, 0.64), vec3(0.82, 0.68, 0.58), one.y) * (0.86 + 0.24 * noise(p * 0.5));
    base = mix(base, pale, crystal * 0.62);
    bump += 0.05 * crystal;
  }
  if (lava > 0.0) {
    // Gray basalt, brown where the iron in it rusts, in folds from when it flowed.
    vec2 flow = p * 0.006 + 1.8 * vec2(rough(p * 0.004 + seed), rough(p * 0.004 - seed));
    float folds = 0.5 + 0.5 * sin(flow.x * 9.0 + 7.0 * rough(p * 0.007 + seed + 8.0));
    base = mix(vec3(0.185, 0.18, 0.185), vec3(0.31, 0.285, 0.265), rough(p * 0.03 + seed));
    base *= 0.84 + 0.2 * folds + 0.22 * noise(p * 0.9);
    base = mix(base, base * vec3(1.32, 0.98, 0.74), smoothstep(0.42, 0.70, rough(p * 0.010 + seed + 5.0)));
    bump = 0.40 + 0.12 * rough(p * 0.10) + 0.05 * folds + 0.03 * noise(p * 0.7);
    // The holes: some as large as a fingertip, many as small as a pinhead.
    vec3 large = pebbles(p * 0.055 + 21.0, 0.42 * smoothstep(0.30, 0.62, rough(p * 0.012 + seed + 60.0)));
    vec3 small = pebbles(p * 0.19 + 43.0, 0.34);
    float pit = max(smoothstep(0.0, 0.35, large.x), 0.75 * smoothstep(0.0, 0.4, small.x));
    base *= 1.0 - 0.62 * pit;
    bump -= 0.16 * pit;
    // Green grains of olivine.
    base = mix(base, vec3(0.46, 0.52, 0.24), 0.7 * smoothstep(0.93, 0.97, noise(p * 0.8 + 90.0)));
  }
  if (blocks > 0.0) {
    base = coarse(p, 0.3 + 0.4 * fract(seed * 0.27)) * (0.74 + 0.46 * rough(p * 0.02 + seed));
    // Rusty where water runs down it, and gray where it has weathered.
    base = mix(base, base * vec3(1.06, 0.86, 0.66), smoothstep(0.48, 0.72, rough(p * 0.010 + seed + 5.0)));
    base = mix(base, vec3(dot(base, vec3(0.33))) * 0.92, 0.6 * smoothstep(0.46, 0.66, rough(p * 0.008 + seed + 95.0)));
    bump = 0.40 + 0.09 * rough(p * 0.10) + 0.05 * noise(p * 0.3);
  }
  vec2 lay = vec2(dot(p, vec2(cos(lean), sin(lean))), dot(p, vec2(-sin(lean), cos(lean))));
  if (slate > 0.0) {
    lay.y += 26.0 * (rough(p * 0.0042 + seed) - 0.5) + 3.0 * noise(p * 0.03);
    base = slated(lay, 0.3) * (0.74 + 0.46 * rough(p * 0.02 + seed));
    // Rusty where water has run between the layers.
    float rust = smoothstep(0.50, 0.74, rough(vec2(lay.x * 0.006, lay.y * 0.016) + seed + 5.0));
    base = mix(base, base * vec3(1.42, 1.02, 0.70), 0.8 * rust);
    // Broken layers: each rises to an edge and drops to the next.
    float edges = lay.y * 0.058 + 1.6 * noise(vec2(lay.x * 0.007, lay.y * 0.035) + 3.0);
    float up = fract(edges);
    float strong = 0.35 + 0.65 * dice(vec2(floor(edges), 5.0));
    bump = 0.36 + 0.16 * up * strong + 0.05 * noise(vec2(lay.x * 0.03, lay.y * 0.7)) + 0.06 * rough(p * 0.09);
    base *= 1.0 - 0.42 * strong * smoothstep(0.12, 0.0, up);
    // Quartz fills what were cracks: long ones between the layers, and short ones across them.
    float between = abs(noise(vec2(lay.x * 0.0035, lay.y * 0.013) + seed + 31.0) + 0.03 * noise(p * 0.09) - 0.52);
    float gash = abs(noise(vec2(lay.x * 0.017 + lay.y * 0.006, lay.y * 0.004) + seed + 71.0) + 0.03 * noise(p * 0.08) - 0.52);
    float vein = smoothstep(0.013, 0.004, between) * smoothstep(0.50, 0.62, noise(p * 0.006 + seed + 17.0));
    vein = max(vein, smoothstep(0.016, 0.005, gash) * smoothstep(0.60, 0.70, noise(p * 0.009 + seed + 57.0)));
    base = mix(base, vec3(0.80, 0.78, 0.74) * (0.80 + 0.28 * noise(p * 0.45)), 0.88 * vein);
    bump += 0.05 * vein;
    split = 0.0;
  }
  base *= 1.0 - 0.6 * split;
  bump -= 0.12 * split;
  // Cobbles lie in the hollows. Large ones last, on top.
  float deep = 60.0 * ledge + 85.0 * lava + 75.0 * blocks + 70.0 * slate;
  float hollow = smoothstep(-20.0 - deep, -85.0 - deep + 15.0 * (lava + blocks + slate), z + 60.0 * (rough(p * 0.011 + seed + 30.0) - 0.5));
  for (int i = 0; i < 3; i++) {
    float scale = i == 0 ? 0.070 : i == 1 ? 0.030 : 0.0125;
    vec3 cobble = pebbles(p * scale + float(i) * 17.0, i == 2 ? 0.55 : 0.8);
    float edge = smoothstep(0.0, 0.07, cobble.x) * step(0.5, hollow);
    vec3 its = granite(p, cobble.y) * (0.8 + 0.3 * rough(p * 0.07 + cobble.y * 90.0));
    if (lava > 0.0) {
      // Bits of dead coral among rounded lava.
      vec3 chalk = vec3(0.84, 0.79, 0.70) * (0.72 + 0.4 * rough(p * 0.16 + cobble.y * 50.0));
      vec3 dark = vec3(0.33, 0.315, 0.31) * (0.7 + 0.6 * noise(p * 0.5 + cobble.y * 70.0));
      its = mix(dark, chalk, step(0.45, fract(cobble.y * 9.1)));
    }
    // Most are of the same granite, and some of darker stone from elsewhere.
    if (blocks > 0.0 && fract(cobble.y * 9.1) < 0.7)
      its = coarse(p, cobble.y) * (0.8 + 0.3 * rough(p * 0.07 + cobble.y * 90.0));
    if (slate > 0.0 && fract(cobble.y * 9.1) < 0.82) {
      // Mostly chips of the slate itself, each lying its own way, and some of quartz.
      float turn = cobble.y * 6.3;
      its = slated(mat2(cos(turn), -sin(turn), sin(turn), cos(turn)) * p, cobble.y) * (0.95 + 0.3 * rough(p * 0.07));
      if (fract(cobble.y * 23.0) > 0.86) its = vec3(0.76, 0.74, 0.70) * (0.78 + 0.3 * noise(p * 0.3));
    }
    base = mix(base * (1.0 - 0.4 * smoothstep(-0.2, 0.0, cobble.x) * hollow), its, edge);
    bump = mix(bump, 0.35 + 0.5 * cobble.z, edge);
  }
  // Coralline algae, pink, where it never dries.
  float crust = smoothstep(0.50 - 0.10 * ledge - 0.03 * lava - 0.05 * slate, 0.62 - 0.10 * ledge - 0.04 * slate, rough(p * 0.021 + 40.0 + seed));
  crust *= smoothstep(-25.0, -55.0, z) * smoothstep(-165.0, -140.0, z);
  vec3 pink = mix(vec3(0.70, 0.44, 0.50), vec3(0.86, 0.68, 0.70), noise(p * 0.35));
  pink = mix(pink, pink * vec3(1.02, 0.84, 0.95), ledge);
  pink = mix(pink, pink * vec3(0.98, 0.80, 0.86), lava);
  base = mix(base, pink, crust * (0.75 + 0.07 * ledge));
  // Sand with broken shell in the deepest part.
  float sandy = smoothstep(-152.0, -163.0, z + 14.0 * (rough(p * 0.05) - 0.5));
  // Between cobbles there is only a patch of it here and there.
  sandy *= 1.0 - (blocks + slate) * smoothstep(0.36, 0.44, rough(p * 0.0075 + seed + 70.0));
  float ripple = 0.5 + 0.5 * sin(p.y * 0.22 + 5.0 * rough(p * 0.014 + seed));
  ripple = mix(ripple, 0.5, blocks + slate);
  if (lava > 0.0) {
    // Fainter, and bent around the rock.
    float bent = sin(dot(p, vec2(0.05, 0.17)) + 26.0 * rough(p * 0.0055 + seed) + 3.0 * rough(p * 0.03));
    ripple = 0.5 + 0.34 * bent * smoothstep(0.30, 0.60, rough(p * 0.008 + seed + 80.0));
  }
  vec3 grains = mix(vec3(0.68, 0.61, 0.50), vec3(0.92, 0.83, 0.68), lava) * (0.74 + 0.36 * noise(p * 1.1) + 0.12 * ripple);
  vec3 bit = pebbles(p * 0.16 + 60.0, 0.06);
  grains = mix(grains, vec3(0.93, 0.90, 0.86), smoothstep(0.35, 0.5, bit.x) * 0.8);
  base = mix(base, grains, sandy);
  bump = mix(bump, 0.3 + 0.07 * ripple + 0.04 * noise(p * 1.1), sandy);
  color = vec4(base, bump);
}`;

const WATER = `#version 300 es
precision highp float;
in vec2 at;
out vec4 color;
uniform sampler2D rock, heights, film, animals;
uniform vec2 corner;    // of the view, in millimeters
uniform vec2 span;      // of the view, in millimeters
uniform float time, level, wetline, swell, calm;
uniform vec2 way;       // that the waves run
uniform float waves;    // how high they are, from 0 to 1
uniform float rain, falling; // how hard it rains on the pool, and in the air over it
uniform float snowing;  // and how hard it snows
uniform float clear;    // how clear the water is: 0 in the pond, 1 on the open coast, more in Hawaii
uniform float zoomed;   // 1 when more than the rock is in view
uniform vec3 sun, sunlight, skylight; // where it is, and its color and the sky's
uniform vec4 lamp;      // place in millimeters, reach, strength
uniform vec4 gull;      // place in millimeters, heading, strength
${NOISE}
float ground(vec2 p) { return texture(heights, p / vec2(${WIDTH}.0, ${HEIGHT}.0)).r; }
vec4 stone(vec2 p) { return texture(rock, p / vec2(${WIDTH}.0, ${HEIGHT}.0)); }
vec4 life(vec2 p) {
  vec2 uv = (p - corner) / span;
  if (uv.x < 0.0 || uv.y < 0.0 || uv.x > 1.0 || uv.y > 1.0) return vec4(0.0);
  return texture(animals, uv);
}
// The slope of the surface.
vec2 slope(vec2 p) {
  vec2 sum = vec2(0.0);
  float t = time;
  for (int i = 0; i < 5; i++) {
    float k = 0.011 * pow(1.55, float(i));
    float turn = float(i) * 2.399 + 0.6;
    vec2 way = vec2(cos(turn), sin(turn));
    float bent = dot(p, way) * k + 2.2 * noise(p * 0.006 + float(i) * 9.0 + t * 0.05);
    sum += way * cos(bent + t * (0.75 + 0.33 * float(i))) * (0.55 - 0.07 * float(i));
  }
  return sum * calm;
}
// Waves that the wind drives over the pool: their slope, and how near a crest is.
vec3 driven(vec2 p) {
  vec3 sum = vec3(0.0);
  for (int i = 0; i < 3; i++) {
    float turn = (float(i) - 1.0) * 0.42;
    vec2 along = mat2(cos(turn), sin(turn), -sin(turn), cos(turn)) * way;
    float k = 0.016 * pow(1.7, float(i));
    float phase = dot(p, along) * k - time * (1.5 + 0.7 * float(i))
      + 2.6 * noise(p * 0.0055 + float(i) * 13.0 - way * time * 0.08);
    float share = 0.62 - 0.17 * float(i);
    // Steeper in front than behind.
    sum += vec3(-along * cos(phase + 0.45 * sin(phase)), sin(phase)) * share;
  }
  return sum * waves;
}
// Rings where drops fall: their slope, and the splash in the middle.
vec3 rings(vec2 p) {
  vec3 sum = vec3(0.0);
  for (int i = 0; i < 4; i++) {
    float n = float(i);
    float size = 44.0 + 15.0 * n;
    mat2 turned = mat2(cos(n), sin(n), -sin(n), cos(n));
    vec2 q = turned * p / size + n * 31.7;
    vec2 cell = floor(q);
    float t = time * (1.15 + 0.17 * n) + dice(cell + n * 7.0);
    float count = floor(t), f = t - count;
    if (dice(cell + count * 1.37) > rain) continue;
    vec2 d = q - cell - 0.5 - 0.44 * (dice2(cell + count * 0.71 + 3.0) - 0.5);
    float r = length(d);
    float off = (r - 0.27 * f) * size;
    float ring = cos(off * 1.1) * exp(-off * off * 0.09) * (1.0 - f);
    sum.xy += (d / max(r, 0.01)) * turned * ring;
    sum.z += smoothstep(2.6, 0.8, r * size) * smoothstep(0.16, 0.0, f);
  }
  return sum;
}
// Drops in the air, blown aside by the wind.
float streaks() {
  vec2 q = vec2(at.x * span.x / span.y, at.y);
  vec2 down = normalize(vec2(way.x * swell * 0.8, -1.0));
  float sum = 0.0;
  for (int i = 0; i < 2; i++) {
    float n = float(i);
    vec2 s = vec2(dot(q, vec2(-down.y, down.x)) * (75.0 - 25.0 * n), -dot(q, down) * (5.0 - n));
    float column = floor(s.x);
    s.y += time * (7.0 + n) + 40.0 * dice(vec2(column, n));
    if (dice(vec2(column + 50.0 * n, floor(s.y))) > falling * 0.5) continue;
    float y = fract(s.y);
    sum += smoothstep(0.10, 0.0, abs(fract(s.x) - 0.5)) * smoothstep(0.0, 0.08, y) * smoothstep(0.5, 0.1, y);
  }
  return sum;
}
// Snowflakes in the air, near ones large and fast, that sway and drift with the wind.
float flakes() {
  vec2 q = vec2(at.x * span.x / span.y, at.y);
  float sum = 0.0;
  for (int i = 0; i < 4; i++) {
    float n = float(i);
    float many = 5.0 + 4.5 * n;
    vec2 s = q * many;
    s.y += time * (1.05 - 0.12 * n);
    s.x -= time * way.x * (0.15 + 1.1 * swell) + 9.0 * n;
    vec2 cell = floor(s);
    if (dice(cell + 17.0 * n) > 0.15 + 0.75 * snowing) continue;
    vec2 r = dice2(cell + 5.0 + n);
    vec2 d = s - cell - 0.5 - 0.24 * (r - 0.5) - vec2(0.16 * sin(time * (0.7 + r.x) + r.y * 6.3), 0.0);
    float size = 0.055 + 0.055 * r.y;
    sum += smoothstep(size, size * 0.35, length(d)) * (0.95 - 0.16 * n);
  }
  return min(sum, 1.0);
}
// Light bent by the surface and gathered on the bottom.
float caustic(vec2 p) {
  vec2 q = mod(p * 0.021, 6.2831853) - 250.0;
  vec2 i = q;
  float c = 1.0;
  float t = time * 0.55 + 23.0;
  for (int n = 0; n < 4; n++) {
    float s = t * (1.0 - 3.5 / float(n + 1));
    i = q + vec2(cos(s - i.x) + sin(s + i.y), sin(s - i.y) + cos(s + i.x));
    c += 1.0 / length(vec2(q.x / (sin(i.x + s) / 0.005), q.y / (cos(i.y + s) / 0.005)));
  }
  c = 1.17 - pow(c / 4.0, 1.4);
  return pow(abs(c), 8.0);
}
float wing(vec2 p, vec2 a, vec2 b, float wide) {
  vec2 pa = p - a, ba = b - a;
  float h = clamp(dot(pa, ba) / dot(ba, ba), 0.0, 1.0);
  return length(pa - ba * h) - wide * (1.0 - 0.75 * h);
}
float bird(vec2 p) {
  float c = cos(gull.z), s = sin(gull.z);
  p = mat2(c, -s, s, c) * (p - gull.xy);
  p.y = abs(p.y);
  float flap = 40.0 * sin(time * 3.0);
  float d = wing(p, vec2(130.0, 0.0), vec2(-190.0, 0.0), 58.0);
  d = min(d, wing(p, vec2(40.0, 20.0), vec2(95.0, 250.0), 62.0));
  d = min(d, wing(p, vec2(95.0, 250.0), vec2(-60.0 + flap, 560.0), 44.0));
  return 1.0 - smoothstep(-30.0, 45.0, d);
}
void main() {
  // The pool counts from the top, as the picture of the animals does.
  vec2 p = corner + vec2(at.x, 1.0 - at.y) * span;
  float z = ground(p);
  // The waterline goes up and down when there are waves.
  float lap = (6.0 * sin(time * 0.8 + p.x * 0.006) + 16.0 * (noise(p * 0.012 + time * 0.2) - 0.5));
  float top = level + lap * (0.12 + 1.3 * swell * step(1.0, level));
  float depth = top - z - 14.0 * (stone(p).a - 0.45);
  float under = smoothstep(0.0, 4.0, depth);
  vec3 drive = waves > 0.0 ? driven(p) : vec3(0.0);
  vec3 drops = rain > 0.0 ? rings(p) : vec3(0.0);
  vec2 lean = (slope(p) + drive.xy * 1.5 + drops.xy * 0.9) * under;
  vec2 bent = p + lean * min(depth, 260.0) * 0.045;

  // The bottom, or dry rock.
  vec4 here = stone(bent);
  float zb = ground(bent);
  const float e = 1.2;
  vec2 steep = vec2(stone(bent + vec2(e, 0)).a - stone(bent - vec2(e, 0)).a,
                    stone(bent + vec2(0, e)).a - stone(bent - vec2(0, e)).a) * 3.4;
  const float w = 9.0;
  steep += vec2(ground(bent + vec2(w, 0)) - ground(bent - vec2(w, 0)),
                ground(bent + vec2(0, w)) - ground(bent - vec2(0, w))) / (2.0 * w) * 0.8;
  vec3 normal = normalize(vec3(-steep, 1.0));

  vec3 base = here.rgb;
  float green = texture(film, bent / vec2(${WIDTH}.0, ${HEIGHT}.0)).r;
  float fuzz = rough(bent * 0.13);
  float grown = smoothstep(0.03, 0.42, green * (0.45 + 1.1 * fuzz));
  // Where the sand is white, what grows on it is a haze.
  grown *= 1.0 - 1.3 * max(0.0, clear - 1.0) * smoothstep(-142.0, -160.0, zb);
  vec3 algae = mix(vec3(0.30, 0.31, 0.13), vec3(0.22, 0.30, 0.10), noise(bent * 0.03));
  base = mix(base, algae * (0.65 + 0.7 * fuzz), grown * 0.86);

  // Still dark where the sea was not long ago.
  float dry = smoothstep(wetline - 4.0, wetline + 26.0, z + 24.0 * (fuzz - 0.5));
  dry *= 1.0 - 0.9 * min(1.0, rain * 4.0);
  base *= mix(mix(0.6, 1.22, dry), 1.0, under);

  float shade = 0.0;
  vec2 away = -sun.xy * 9.0;
  // Turned by another angle at each pixel, which softens the edge.
  float spin = dice(gl_FragCoord.xy) * 6.2831853;
  for (int i = 0; i < 6; i++) {
    float turn = float(i) * 2.399 + spin;
    float out_ = 3.6 * sqrt((float(i) + 0.5) / 6.0);
    shade += life(bent - away + out_ * vec2(cos(turn), sin(turn))).a / 6.0;
  }
  vec4 alive = life(bent);

  float lit = max(0.0, dot(normal, normalize(sun)));
  float web = caustic(bent + lean * 9.0) * under;
  float reach = 0.45 + 0.55 * exp(-depth / 700.0);
  vec3 direct = sunlight * mix(1.0, 0.72 * reach, under);
  direct *= 1.0 - 0.8 * bird(bent) * gull.w;
  float focus = mix(1.0, 0.60 + 1.9 * web, under * reach);
  float open = 0.62 + 0.38 * normal.z - 0.35 * smoothstep(0.45, 0.2, here.a);
  vec3 light = direct * lit * focus * (1.0 - 0.72 * shade) + skylight * open * (1.0 - 0.45 * shade);
  vec3 onlife = direct * (0.55 + 0.45 * focus) * 0.8 + skylight;

  vec2 d = bent - lamp.xy;
  float glow = lamp.w * exp(-dot(d, d) / (lamp.z * lamp.z));
  glow += lamp.w * 0.10 * exp(-dot(d, d) / (lamp.z * lamp.z * 6.0));
  vec3 warm = vec3(1.0, 0.80, 0.54) * glow;
  vec3 beam = normalize(vec3(-d, 260.0));
  light += warm * (0.35 + 0.85 * max(0.0, dot(normal, beam))) * (1.0 - 0.6 * shade);
  onlife += warm;

  vec3 seen = base * light;
  seen = mix(seen, alive.rgb / max(alive.a, 0.001) * onlife, alive.a);

  // Water takes the red first, and the pond is not quite clear. The open coast is clearer.
  // What is far down counts for less, or high tide would hide it.
  float most = 220.0 + 0.16 * min(level, 900.0);
  float far = most * (1.0 - exp(-max(depth, 0.0) / most));
  seen *= exp(-far * vec3(0.0031, 0.0009, 0.0011) * (1.0 - 0.3 * clear));
  vec3 murk = mix(vec3(0.055, 0.155, 0.150), vec3(0.040, 0.145, 0.185), clear) * (sunlight * 0.5 + skylight * 1.3) + warm * vec3(0.03, 0.05, 0.04);
  // Waves stir up the sand.
  murk += vec3(0.050, 0.040, 0.012) * waves * (sunlight * 0.4 + skylight);
  seen = mix(seen, murk, (1.0 - exp(-far * (1.0 + 0.35 * waves) / (1050.0 + 650.0 * clear))) * under);

  // The sky in the surface, and the sun or the moon in its small waves.
  vec2 fine = lean + 0.35 * calm * (vec2(noise(p * 0.05 + time * 0.5), noise(p * 0.05 - time * 0.4 + 9.0)) - 0.5);
  vec3 face = normalize(vec3(-fine * 0.16, 1.0));
  float glance = pow(1.0 - face.z, 1.5) * 5.0 + 0.025;
  seen += skylight * glance * under * 0.5;
  // The side of a wave that faces the wind has more of the sky in it.
  seen += skylight * (dot(drive.xy, way) * 0.075 + dot(drops.xy, vec2(0.6, -0.8)) * 0.16) * under;
  seen = max(seen, 0.0) + (skylight + sunlight * 0.3) * drops.z * mix(0.35, 0.55, under);
  vec3 half_way = normalize(normalize(sun) + vec3(0.0, 0.0, 1.0));
  seen += sunlight * pow(max(0.0, dot(face, half_way)), 420.0) * 0.55 * under;

  // The edge of the water, and foam when the sea comes in.
  float line = smoothstep(5.0, 1.0, abs(depth - 2.5));
  seen += (skylight * 0.16 + sunlight * 0.10) * line;
  float wash = step(1.0, level) * smoothstep(140.0, 10.0, level) * (0.35 + swell);
  float foam = smoothstep(0.60, 0.72, rough(p * 0.02 + vec2(time * 0.10, -time * 0.06) + lean * 0.15));
  foam *= smoothstep(70.0, 0.0, depth) * under * smoothstep(0.35, 0.6, noise(p * 0.22 + time * 0.3));
  seen = mix(seen, (sunlight + skylight) * 0.72 + warm * 0.4, clamp(foam * wash, 0.0, 0.85));

  // Whitecaps, torn into streaks along the wind.
  vec2 torn = vec2(dot(p, way) * 0.035 - time * 0.6, dot(p, vec2(-way.y, way.x)) * 0.085);
  float cap = smoothstep(0.38, 1.0, drive.z) * smoothstep(0.47, 0.60, rough(torn)) * smoothstep(0.5, 1.0, waves);
  cap *= smoothstep(0.36, 0.58, rough(p * 0.11 + way * time * 0.3));
  seen = mix(seen, (sunlight + skylight) * 0.8 + warm * 0.4, clamp(cap * under * 0.75, 0.0, 0.7));

  // Past the edge of the rock, which shows when zoomed out.
  vec2 past = max(-p, p - vec2(${WIDTH}.0, ${HEIGHT}.0));
  seen = mix(seen, vec3(0.006, 0.030, 0.028), smoothstep(-22.0, 0.0, max(past.x, past.y)) * zoomed);

  if (falling > 0.0) seen += (skylight + 0.04) * 0.17 * streaks();
  if (snowing > 0.0) seen = mix(seen, (skylight + sunlight * 0.3) * 1.15 + 0.03, 0.8 * flakes());

  seen = seen / (1.0 + 0.22 * seen);
  color = vec4(pow(seen, vec3(1.0 / 1.45)), 1.0);
}`;

/** How much finer the heights of slate are than those of the simulation. */
const FINER = 3;

/**
 * The heights of slate on a finer grid, each the mean of some along its layer. The steps between
 * the layers run diagonally and would show the grid.
 */
export function alongLayers(values, lean) {
  const [columns, rows] = [COLUMNS * FINER, ROWS * FINER];
  const cell = WIDTH / COLUMNS;
  const at = (x, y) => {
    const u = Math.min(COLUMNS - 1, Math.max(0, x / cell - 0.5));
    const v = Math.min(ROWS - 1, Math.max(0, y / cell - 0.5));
    const [i, j] = [Math.min(COLUMNS - 2, Math.floor(u)), Math.min(ROWS - 2, Math.floor(v))];
    const [s, t] = [u - i, v - j];
    const k = j * COLUMNS + i;
    return (
      (values[k] * (1 - s) + values[k + 1] * s) * (1 - t) +
      (values[k + COLUMNS] * (1 - s) + values[k + COLUMNS + 1] * s) * t
    );
  };
  const way = [Math.cos(lean), Math.sin(lean)];
  const made = new Float32Array(columns * rows);
  for (let row = 0; row < rows; row++)
    for (let column = 0; column < columns; column++) {
      const [x, y] = [((column + 0.5) * cell) / FINER, ((row + 0.5) * cell) / FINER];
      let sum = 0;
      for (let i = -3; i <= 3; i++) sum += at(x + way[0] * i * 6, y + way[1] * i * 6);
      made[row * columns + column] = sum / 7;
    }
  return { values: made, columns, rows };
}

/** The driver of the graphics card doesn't take a program. */
export class CannotDraw extends Error {}

export function createWater(canvas) {
  const gl = canvas.getContext("webgl2", { antialias: false, alpha: false });
  if (!gl) return null;

  const build = (fragment) => {
    const program = gl.createProgram();
    for (const [type, source] of [
      [gl.VERTEX_SHADER, VERTEX],
      [gl.FRAGMENT_SHADER, fragment],
    ]) {
      const shader = gl.createShader(type);
      gl.shaderSource(shader, source);
      gl.compileShader(shader);
      if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS) && !gl.isContextLost())
        throw new CannotDraw(`a shader didn't compile: ${gl.getShaderInfoLog(shader)}`);
      gl.attachShader(program, shader);
      gl.deleteShader(shader);
    }
    gl.bindAttribLocation(program, 0, "vertex");
    gl.linkProgram(program);
    // Without this the program used before would go on drawing in its place.
    if (!gl.getProgramParameter(program, gl.LINK_STATUS) && !gl.isContextLost())
      throw new CannotDraw(`a program didn't link: ${gl.getProgramInfoLog(program)}`);
    const places = {};
    const count = gl.getProgramParameter(program, gl.ACTIVE_UNIFORMS);
    for (let i = 0; i < count; i++) {
      const { name } = gl.getActiveUniform(program, i);
      places[name] = gl.getUniformLocation(program, name);
    }
    return { program, places };
  };

  const texture = () => {
    const made = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, made);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    return made;
  };

  const water = build(WATER);
  const [rock, heights, film, animals] = [texture(), texture(), texture(), texture()];
  const corners = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, corners);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
  gl.enableVertexAttribArray(0);
  gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
  gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);

  return {
    /** Paints the rock of a pool, once: boulders, a ledge, lava, blocks, or slate, by the number of its ground. */
    setRock(values, { ground, lean = 0 }) {
      gl.bindTexture(gl.TEXTURE_2D, heights);
      const grid = ground === 4 ? alongLayers(values, lean) : { values, columns: COLUMNS, rows: ROWS };
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.R16F, grid.columns, grid.rows, 0, gl.RED, gl.FLOAT, grid.values);
      const [w, h] = [WIDTH * BAKED, HEIGHT * BAKED];
      gl.bindTexture(gl.TEXTURE_2D, rock);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
      const target = gl.createFramebuffer();
      gl.bindFramebuffer(gl.FRAMEBUFFER, target);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, rock, 0);
      gl.viewport(0, 0, w, h);
      const { program, places } = build(rockOf(ground, lean));
      gl.useProgram(program);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, heights);
      gl.uniform1i(places.heights, 0);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      gl.deleteFramebuffer(target);
      gl.deleteProgram(program);
      gl.bindTexture(gl.TEXTURE_2D, rock);
      gl.generateMipmap(gl.TEXTURE_2D);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    },

    setFilm(cells) {
      gl.bindTexture(gl.TEXTURE_2D, film);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8, COLUMNS, ROWS, 0, gl.RED, gl.UNSIGNED_BYTE, cells);
    },

    /** Draws the picture of the animals under the water of the moment. */
    draw(picture, scene) {
      gl.viewport(0, 0, canvas.width, canvas.height);
      gl.useProgram(water.program);
      gl.activeTexture(gl.TEXTURE3);
      gl.bindTexture(gl.TEXTURE_2D, animals);
      gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, picture);
      gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
      [rock, heights, film].forEach((made, unit) => {
        gl.activeTexture(gl.TEXTURE0 + unit);
        gl.bindTexture(gl.TEXTURE_2D, made);
      });
      ["rock", "heights", "film", "animals"].forEach((name, unit) =>
        gl.uniform1i(water.places[name], unit),
      );
      for (const [name, value] of Object.entries(scene)) {
        const place = water.places[name];
        if (typeof value === "number") gl.uniform1f(place, value);
        else gl[`uniform${value.length}fv`](place, value);
      }
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    },
  };
}
