// The sound of one bell, computed (BELLS-11, BELLS-12). Pure: numbers in, a Float32Array out.

/** The sample rate that the bells are computed at. The browser plays them at its own rate. */
export const RATE = 22050;
/** The seconds that a bell is computed for. The end is faded out. */
export const LENGTH = 7;
/** The prime of the tenor of eight, in Hz (E). */
export const TENOR_PRIME = 329.6;
/** The major scale in just intonation from the tenor up, as ratios of the tenor's prime. */
export const SCALE = [1, 9 / 8, 5 / 4, 4 / 3, 3 / 2, 5 / 3, 15 / 8, 2];

/**
 * The partials of a bell, as ratios of its prime, with loudness, the seconds that each takes to
 * fall to 1/e on the tenor, and the beat of its pair in Hz.
 */
export const PARTIALS = [
  { name: "hum", ratio: 0.5, gain: 0.25, tau: 4, beat: 0.4 },
  { name: "prime", ratio: 1, gain: 0.32, tau: 1.8, beat: 0.6 },
  { name: "tierce", ratio: 1.2, gain: 0.58, tau: 1.3, beat: 0.9 },
  { name: "quint", ratio: 1.5, gain: 0.15, tau: 0.7, beat: 1.1 },
  { name: "nominal", ratio: 2, gain: 1, tau: 0.75, beat: 1.4 },
  { name: "superquint", ratio: 3, gain: 0.8, tau: 0.42, beat: 1.8 },
  { name: "octave nominal", ratio: 4.17, gain: 0.58, tau: 0.26, beat: 2.3 },
  { name: "higher 1", ratio: 5.43, gain: 0.36, tau: 0.16, beat: 2.9 },
  { name: "higher 2", ratio: 6.8, gain: 0.24, tau: 0.095, beat: 3.5 },
  { name: "higher 3", ratio: 8.21, gain: 0.15, tau: 0.06, beat: 4.2 },
];

/** A muffled blow has these left, and is this much quieter. */
const MUFFLED_BELOW = 4;
export const MUFFLED_LEVEL = 1 / 2;
/** What the sum of all the bells is multiplied by, so that it stays below 1. */
export const MASTER = 0.85;
/** The loudness of one bell; the sum of its partials is never as loud as the sum of their figures. */
const LEVEL = 0.2;
/** One of a pair is this much louder than the other, so that the beat is not all or nothing. */
const SPLIT = 0.58;

/** The prime of bell `i` (1 is the treble) of `n`, in Hz: the lowest `n` bells of the eight. */
export function prime(i, n) {
  return TENOR_PRIME * SCALE[n - i];
}

/** The seconds that a partial of bell `i` of `n` takes to fall to 1/e. */
export function decay(partial, i, n) {
  return partial.tau / Math.sqrt(SCALE[n - i]);
}

function random(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * The samples of bell `i` of `n` struck once. `muffled` takes the knock and the highest partials
 * away and makes it quieter. `beats` false leaves the pairs of partials in tune, for measuring.
 */
export function bellSamples(i, n, { muffled = false, beats = true, rate = RATE, length = LENGTH } = {}) {
  const size = Math.floor(rate * length);
  const out = new Float32Array(size);
  const base = prime(i, n);
  const level = LEVEL * (muffled ? MUFFLED_LEVEL : 1);
  for (const [k, partial] of PARTIALS.entries()) {
    if (muffled && partial.ratio >= MUFFLED_BELOW) continue;
    const tau = decay(partial, i, n) * (muffled ? 0.6 : 1);
    const fall = Math.exp(-1 / (tau * rate));
    const f = base * partial.ratio;
    const half = beats ? partial.beat / 2 : 0;
    for (const [freq, share] of [
      [f - half, SPLIT],
      [f + half, 1 - SPLIT],
    ]) {
      const step = (Math.PI * 2 * freq) / rate;
      const phase = (k * 1.3 + i * 0.7) % (Math.PI * 2);
      let amplitude = (level * partial.gain * share) / 1.85;
      for (let s = 0; s < size; s++) {
        out[s] += amplitude * Math.sin(phase + step * s);
        amplitude *= fall;
      }
    }
  }
  if (!muffled) knock(out, base, rate, i);
  const tail = Math.floor(rate * 1);
  for (let s = 0; s < size; s++) {
    // a few milliseconds up at the start, a second down at the end
    const up = Math.min(1, s / (rate * 0.002));
    const down = s > size - tail ? (size - 1 - s) / tail : 1;
    out[s] *= up * down;
  }
  return out;
}

/** The knock of the clapper: a short burst of filtered noise with a ring of the nominal in it. */
function knock(out, base, rate, i) {
  const noise = random(1000 + i);
  const size = Math.floor(rate * 0.04);
  let low = 0;
  for (let s = 0; s < size; s++) {
    const t = s / rate;
    low += 0.35 * (noise() * 2 - 1 - low);
    out[s] += 0.35 * LEVEL * low * Math.exp(-t / 0.008);
    out[s] += 0.12 * LEVEL * Math.sin(Math.PI * 2 * base * 2.4 * t) * Math.exp(-t / 0.012);
  }
}

/** One channel of the impulse response of a tower: noise that dies away. */
export function reverbImpulse(channel, { rate = RATE, seconds = 1.8, tau = 0.45 } = {}) {
  const size = Math.floor(rate * seconds);
  const noise = random(77 + channel * 31);
  const out = new Float32Array(size);
  const delay = Math.floor(rate * 0.012);
  let low = 0;
  for (let s = delay; s < size; s++) {
    const t = (s - delay) / rate;
    low += 0.6 * (noise() * 2 - 1 - low);
    out[s] = low * Math.exp(-t / tau) * 0.5;
  }
  return out;
}

/**
 * The sum of `blows` (`{ t, bell, muffled }`, in seconds) on `n` bells as samples, the way the
 * player would hear it with no fading of the bells that strike twice; for measuring the level.
 */
export function mix(blows, n, { rate = RATE, length = 4 } = {}) {
  const last = blows.reduce((max, blow) => Math.max(max, blow.t), 0);
  const out = new Float32Array(Math.floor(rate * (last + length)));
  const cache = new Map();
  for (const blow of blows) {
    const key = `${blow.bell}${blow.muffled ? "m" : ""}`;
    if (!cache.has(key)) cache.set(key, bellSamples(blow.bell, n, { muffled: blow.muffled, rate, length }));
    const samples = cache.get(key);
    const at = Math.floor(blow.t * rate);
    for (let s = 0; s < samples.length && at + s < out.length; s++) out[at + s] += samples[s];
  }
  return out;
}
