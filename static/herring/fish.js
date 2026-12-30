// Each herring that is drawn on the ladder stands for one fish of the run (HERRING-8). Its moment,
// size, and path follow from the year, the hour, and its number, so the scene is a function of the
// time. Positions are in units of the scene (the page maps them): this module has no drawing.

const HOUR = 3_600_000;
/** How long a fish takes to reach the foot of the ladder from the pool, and to leave it at the top. */
export const APPROACH = 9000;
export const LEAVE = 12_000;
/** The most fish that are drawn waiting at the foot, and in the pond. */
export const MAX_WAITING = 250;
export const MAX_POND = 90;
/** How long a grown fish stays above the dam: all stay 10 days, most are gone after 35. */
const STAY_FULL = 10;
const STAY_GONE = 35;

/** A 32 bit hash of up to four whole numbers. */
export function hash(a, b = 0, c = 0, d = 0) {
  let h = 0x9e3779b9 ^ a;
  for (const x of [b, c, d]) {
    h = Math.imul(h ^ (x + 0x7f4a7c15), 0x85ebca6b);
    h ^= h >>> 13;
    h = Math.imul(h, 0xc2b2ae35);
    h ^= h >>> 16;
  }
  return h >>> 0;
}

/** A stream of numbers in [0, 1) from a seed. */
export function random(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** The index of the hour of `spring` that holds `ms`, or -1. */
export function hourAt(spring, ms) {
  const n = spring.hours;
  if (!n || ms < spring.startMs[0]) return -1;
  let lo = 0;
  let hi = n - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (spring.startMs[mid] <= ms) lo = mid;
    else hi = mid - 1;
  }
  return ms < spring.startMs[lo] + HOUR ? lo : -1;
}

/** The fish of hour `i`: when each goes up the ladder, how big it is, and how long it takes. */
export function fishOfHour(spring, i) {
  const out = [];
  const n = spring.count[i];
  for (let k = 0; k < n; k++) {
    const r = random(hash(spring.year, i, k));
    out.push({
      id: hash(spring.year, i, k),
      at: spring.startMs[i] + r() * HOUR,
      // 11 inches, give or take
      size: 0.88 + r() * 0.24,
      lane: r(),
      duration: 26_000 + r() * 30_000,
      steps: 6 + Math.floor(r() * 3),
    });
  }
  return out;
}

const smooth = (x) => x * x * (3 - 2 * x);

/** How far up the ladder (0 to 1) a fish is `p` (0 to 1) of the way through its climb: in bursts. */
export function burst(p, steps) {
  const x = Math.min(Math.max(p, 0), 1) * steps;
  const whole = Math.min(Math.floor(x), steps - 1);
  const part = Math.min((x - whole) / 0.4, 1);
  return (whole + smooth(part)) / steps;
}

/**
 * The fish that are at the ladder at `ms`: on their way to its foot, climbing, or leaving it at the
 * top. Each has a `phase` and `u` (0 to 1 through the phase).
 */
export function atLadder(spring, ms) {
  const i = hourAt(spring, ms);
  if (i < 0) return [];
  const out = [];
  const near = [i];
  if (ms - spring.startMs[i] < 70_000) near.push(i - 1);
  if (spring.startMs[i] + HOUR - ms < APPROACH) near.push(i + 1);
  for (const j of near) {
    if (j < 0 || j >= spring.hours) continue;
    for (const fish of fishOfHour(spring, j)) {
      const t = ms - fish.at;
      if (t < -APPROACH || t > fish.duration + LEAVE) continue;
      if (t < 0) out.push({ ...fish, phase: "approach", u: 1 + t / APPROACH });
      else if (t < fish.duration) out.push({ ...fish, phase: "climb", u: burst(t / fish.duration, fish.steps) });
      else out.push({ ...fish, phase: "leave", u: (t - fish.duration) / LEAVE });
    }
  }
  return out;
}

/** The number of fish that went up (reached the foot of the ladder's top) between two moments. */
export function wentUp(spring, from, to) {
  let n = 0;
  const first = Math.max(hourAt(spring, from), 0);
  for (let i = first; i < spring.hours && spring.startMs[i] < to; i++) {
    if (spring.startMs[i] >= from && spring.startMs[i] + HOUR <= to) {
      n += spring.count[i];
    } else {
      for (const fish of fishOfHour(spring, i)) if (fish.at >= from && fish.at < to) n++;
    }
  }
  return n;
}

/** How many herring wait at the foot of the ladder at `ms`. */
export function waitingAt(spring, ms) {
  const i = hourAt(spring, ms);
  if (i < 0) return 0;
  const f = (ms - spring.startMs[i]) / HOUR;
  return Math.max(0, spring.waitStart[i] + (spring.waitEnd[i] - spring.waitStart[i]) * f);
}

/** How many of the fish that have gone up are still above the dam at `ms`. */
export function inPondAt(spring, ms) {
  const i = hourAt(spring, ms);
  if (i < 0) return 0;
  let n = 0;
  const from = Math.max(0, i - STAY_GONE * 24);
  for (let h = from; h <= i; h++) {
    const age = (ms - spring.startMs[h] - HOUR / 2) / (24 * HOUR);
    if (age < 0) {
      n += spring.count[h] * Math.max(0, (ms - spring.startMs[h]) / HOUR);
      continue;
    }
    const stays = age < STAY_FULL ? 1 : Math.max(0, 1 - (age - STAY_FULL) / (STAY_GONE - STAY_FULL));
    n += spring.count[h] * stays;
  }
  return Math.round(n);
}

/** The depth of the pool that the shoal uses, in scene units below the place it starts at. */
export const SHOAL_DEPTH = 160;
/** The length of a near fish, in scene units, and the three depths: size, and share of the fish. */
export const SHOAL_LENGTH = 50;
export const SHOAL_LAYERS = [
  { scale: 0.55, share: 0.5 },
  { scale: 0.78, share: 0.3 },
  { scale: 1, share: 0.2 },
];
/** The x of the shoal's densest part, near the foot of the ladder. */
const SHOAL_PEAK = 500;
const SHOAL_SPREAD = 130;

let shoalSlots = null;

/**
 * The places of the `n` waiting fish, in scene units: `x` along the pool, `y` from 0 to 1 over
 * SHOAL_DEPTH, `layer` (0 far, 2 near), and `len`. Dense at the foot of the ladder, thinning to
 * the left, and no two fish of one depth closer than 0.45 of a length. The same for every year:
 * fewer fish are the right-hand end of the list, so the shoal loses its left end first.
 */
export function shoalOf(n) {
  if (!shoalSlots) {
    const r = random(2718);
    const slots = [];
    for (let i = 0; i < MAX_WAITING; i++) {
      const pick = r();
      const layer = pick < SHOAL_LAYERS[0].share ? 0 : pick < SHOAL_LAYERS[0].share + SHOAL_LAYERS[1].share ? 1 : 2;
      const len = SHOAL_LENGTH * SHOAL_LAYERS[layer].scale * (0.875 + 0.25 * r());
      let slot = null;
      // Rejection by the fixed seed; the spread widens with each failure so a place is always found.
      for (let k = 0; k < 4000; k++) {
        const widen = 1 + k / 100;
        const z = Math.abs(Math.sqrt(-2 * Math.log(1 - r())) * Math.cos(6.2832 * r()));
        const x = r() < 0.2 ? SHOAL_PEAK + 110 * r() : SHOAL_PEAK - SHOAL_SPREAD * widen * z;
        const y = 0.07 + 0.86 * r();
        if (x < 8) continue;
        slot = { x, y, layer, len, phase: r(), id: i };
        const apart = slots.every((o) => o.layer !== layer || Math.hypot(o.x - x, (o.y - y) * SHOAL_DEPTH) >= 0.45 * Math.max(o.len, len));
        if (apart) break;
      }
      slots.push(slot);
    }
    slots.sort((a, b) => a.x - b.x);
    shoalSlots = slots;
  }
  return shoalSlots.slice(shoalSlots.length - Math.min(Math.max(0, Math.round(n)), shoalSlots.length));
}

/** How far back a fish of the shoal has drifted at time `t` (seconds): it holds against the current, then swims forward. */
export function holdBack(slot, t) {
  const ph = (((t * 0.09 + slot.phase) % 1) + 1) % 1;
  if (ph < 0.8) return 16 * (ph / 0.8);
  const k = (ph - 0.8) / 0.2;
  return 16 * (1 - k * k * (3 - 2 * k));
}

/** A fish of the pond: where it swims at time `t` (seconds), from 0 at the dam, and which way it points. */
export function swimmer(id, t) {
  const r = random(id);
  const [ax, ay, fx, fy, px, py] = [0.2 + r() * 0.3, 0.1 + r() * 0.15, 0.03 + r() * 0.05, 0.05 + r() * 0.06, r() * 6.28, r() * 6.28];
  const cx = 0.32 + r() * 0.6;
  const cy = 0.2 + r() * 0.65;
  const x = cx + ax * Math.sin(t * fx + px) * 0.6;
  const y = cy + ay * Math.sin(t * fy + py);
  const dx = ax * fx * Math.cos(t * fx + px) * 0.6;
  return { x, y, dir: dx >= 0 ? 1 : -1, size: 0.85 + r() * 0.3 };
}
