import assert from "node:assert/strict";
import { test } from "node:test";
import {
  MASTER,
  MUFFLED_LEVEL,
  PARTIALS,
  RATE,
  SCALE,
  TENOR_PRIME,
  bellSamples,
  decay,
  mix,
  prime,
  reverbImpulse,
} from "../../../../static/bells/bell.js";
import { find, prepare } from "../../../../static/bells/methods.js";
import { FADE } from "../../../../static/bells/player.js";
import { allBlows, build } from "../../../../static/bells/touch.js";

/** The amplitude of the sine of `freq` in `samples` from second `from` for `length` seconds. */
function amplitude(samples, freq, from, length = 0.4) {
  const start = Math.floor(from * RATE);
  const size = Math.floor(length * RATE);
  let re = 0;
  let im = 0;
  let norm = 0;
  for (let k = 0; k < size; k++) {
    const hann = 0.5 - 0.5 * Math.cos((2 * Math.PI * k) / (size - 1));
    const phase = (2 * Math.PI * freq * k) / RATE;
    re += samples[start + k] * hann * Math.cos(phase);
    im += samples[start + k] * hann * Math.sin(phase);
    norm += hann;
  }
  return (2 * Math.hypot(re, im)) / norm;
}

const peak = (samples) => samples.reduce((max, x) => Math.max(max, Math.abs(x)), 0);

test("rounds is the scale coming down, on the lowest bells of the eight", () => {
  assert.equal(TENOR_PRIME, 329.6);
  for (const n of [4, 5, 6, 7, 8]) {
    const primes = Array.from({ length: n }, (_, k) => prime(k + 1, n));
    for (let k = 1; k < n; k++) assert.ok(primes[k] < primes[k - 1], `${n} bells, bell ${k + 1}`);
    assert.equal(primes[n - 1], TENOR_PRIME, "the tenor is E");
  }
  // the eight are the major scale in just intonation
  const eight = Array.from({ length: 8 }, (_, k) => prime(8 - k, 8) / TENOR_PRIME);
  eight.forEach((ratio, k) => assert.ok(Math.abs(ratio - SCALE[k]) < 1e-12));
  [1, 9 / 8, 5 / 4, 4 / 3, 3 / 2, 5 / 3, 15 / 8, 2].forEach((ratio, k) => assert.equal(SCALE[k], ratio));
  // six bells are the lowest six of the eight
  for (let i = 1; i <= 6; i++) assert.equal(prime(i, 6), prime(i + 2, 8));
});

test("the computed bell has the partials of the table at their loudness", () => {
  const tenor = bellSamples(6, 6, { beats: false });
  const at = (partial, from) => amplitude(tenor, TENOR_PRIME * partial.ratio, from);
  const rest = PARTIALS.filter((p) => p.ratio < 4);
  for (const partial of rest) {
    const expected = partial.gain * Math.exp(-0.2 / partial.tau);
    const measured = at(partial, 0.05);
    // 0.2 is the middle of the window; the figure is the loudness in the units of the table
    const unit = at(PARTIALS[4], 0.05) / (PARTIALS[4].gain * Math.exp(-0.2 / PARTIALS[4].tau));
    assert.ok(Math.abs(measured / unit - expected) < 0.12 * Math.max(expected, 0.2), `${partial.name}: ${measured / unit} vs ${expected}`);
  }
  // the nominal is the loudest of the partials in the first moments
  const nominal = at(PARTIALS[4], 0.05);
  for (const partial of rest) if (partial.name !== "nominal") assert.ok(at(partial, 0.05) < nominal, partial.name);
});

test("each partial dies away at its own rate, smaller bells faster", () => {
  const tenor = bellSamples(6, 6, { beats: false, length: 9 });
  for (const partial of PARTIALS.filter((p) => p.tau >= 1)) {
    const freq = TENOR_PRIME * partial.ratio;
    const early = amplitude(tenor, freq, 0.05);
    const later = amplitude(tenor, freq, 0.05 + partial.tau);
    // 1/e a time constant later
    const ratio = later / early;
    assert.ok(Math.abs(ratio - Math.exp(-1)) < 0.05, `${partial.name}: ${ratio}`);
  }
  // the 2nd, an octave and a bit above, dies away by the square root of its pitch
  const treble = bellSamples(1, 6, { beats: false });
  const freq = prime(1, 6) * 2;
  const tau = decay(PARTIALS[4], 1, 6);
  assert.ok(Math.abs(tau - PARTIALS[4].tau / Math.sqrt(5 / 3)) < 1e-9);
  const ratio = amplitude(treble, freq, 0.05 + tau) / amplitude(treble, freq, 0.05);
  assert.ok(Math.abs(ratio - Math.exp(-1)) < 0.06, `treble nominal ${ratio}`);
  assert.ok(decay(PARTIALS[4], 1, 6) < decay(PARTIALS[4], 6, 6));
});

test("each partial is a close pair, so that the bell beats slowly", () => {
  const steady = bellSamples(6, 6, { beats: false });
  const beating = bellSamples(6, 6);
  const freq = TENOR_PRIME * 0.5;
  // the hum beats at 0.4 Hz: its loudness over two seconds goes up and down
  const swell = [];
  for (let t = 0.1; t < 2.5; t += 0.25) swell.push(amplitude(beating, freq, t, 0.25));
  const flat = [];
  for (let t = 0.1; t < 2.5; t += 0.25) flat.push(amplitude(steady, freq, t, 0.25) / Math.exp(-t / 6));
  const wave = swell.map((x, k) => x / Math.exp(-(0.1 + k * 0.25) / 6));
  const range = (xs) => Math.max(...xs) - Math.min(...xs);
  assert.ok(range(wave) > 3 * range(flat), `beating ${range(wave)} against ${range(flat)}`);
});

test("a muffled blow is half as loud, without the knock and the highest partials", () => {
  const open = bellSamples(3, 6, { beats: false });
  const muffled = bellSamples(3, 6, { beats: false, muffled: true });
  assert.equal(MUFFLED_LEVEL, 1 / 2);
  const f = prime(3, 6);
  // the lower partials are half as loud, and the muffled ones fall faster
  const ratio = amplitude(muffled, f * 2, 0.05) / amplitude(open, f * 2, 0.05);
  assert.ok(ratio > 0.3 && ratio < 0.5, `ratio ${ratio}`);
  // the high ones are gone
  for (const partial of PARTIALS.filter((p) => p.ratio >= 4)) {
    assert.ok(amplitude(muffled, f * partial.ratio, 0.03, 0.1) < 0.002, partial.name);
  }
  assert.ok(amplitude(open, f * 5.43, 0.03, 0.1) > 0.004);
  // no knock: the first millisecond is quiet
  const first = (samples) => samples.slice(0, Math.floor(RATE * 0.04)).reduce((max, x) => Math.max(max, Math.abs(x)), 0);
  assert.ok(first(muffled) < first(open) / 2);
});

test("a bell is computed the same every time and ends in silence", () => {
  const a = bellSamples(2, 6);
  const b = bellSamples(2, 6);
  assert.deepEqual(a, b);
  assert.equal(a[a.length - 1], 0);
  assert.ok(a.every(Number.isFinite));
});

test("the sum of the bells never clips, at the fastest ringing of eight", () => {
  const touch = build([{ rounds: 4 }, { method: prepare(find("plain-bob-major")) }]);
  for (const pull of [3, 3.9, 8]) {
    const blows = allBlows(touch, pull)
      .slice(0, 8 * 2 * 20)
      .map((blow) => ({ t: blow.t, bell: blow.bell, muffled: false }));
    const sum = mix(blows, 8);
    const top = peak(sum) * MASTER;
    assert.ok(top < 0.95, `pull of ${pull}: ${top}`);
    assert.ok(top > 0.1, `pull of ${pull} is not too quiet: ${top}`);
  }
  // a muffled blow with open ones
  const blows = [1, 2, 3, 4, 5, 6, 7, 8].map((bell) => ({ t: bell * 0.02, bell, muffled: bell % 2 === 0 }));
  assert.ok(peak(mix(blows, 8)) * MASTER < 0.95);
});

test("the impulse of the tower is noise that dies away", () => {
  const left = reverbImpulse(0);
  const right = reverbImpulse(1);
  assert.notDeepEqual(left, right);
  assert.deepEqual(left, reverbImpulse(0));
  const energy = (xs, from, to) => xs.slice(Math.floor(from * RATE), Math.floor(to * RATE)).reduce((sum, x) => sum + x * x, 0);
  assert.ok(energy(left, 0, 0.4) > 10 * energy(left, 1.2, 1.6));
  assert.ok(peak(left) <= 0.5);
  assert.ok(left.slice(0, 100).every((x) => x === 0), "a pause before the first reflection");
});

/** The bus of `blows` with the last blow of a bell faded out by the next, as the player does. */
function bus(blows, n) {
  const size = Math.floor(RATE * (blows[blows.length - 1].t + 4));
  const out = new Float64Array(size);
  const cache = new Map();
  const next = new Map();
  for (const blow of [...blows].reverse()) {
    blow.next = next.get(blow.bell) ?? Infinity;
    next.set(blow.bell, blow.t);
  }
  for (const blow of blows) {
    const key = `${blow.bell}${blow.muffled}`;
    if (!cache.has(key)) cache.set(key, bellSamples(blow.bell, n, { muffled: blow.muffled }));
    const data = cache.get(key);
    const at = Math.floor(blow.t * RATE);
    for (let s = 0; s < data.length && at + s < size; s++) {
      const over = (at + s) / RATE - blow.next;
      const gain = over <= 0 ? 1 : 1 - over / FADE;
      if (gain <= 0) break;
      out[at + s] += data[s] * gain;
    }
  }
  return out;
}

const level = (x, from, to) => {
  const a = Math.max(0, Math.floor(from * RATE));
  const b = Math.min(x.length, Math.floor(to * RATE));
  let sum = 0;
  for (let k = a; k < b; k++) sum += x[k] ** 2;
  return Math.sqrt(sum / Math.max(1, b - a));
};
const decibels = (v) => 20 * Math.log10(v);

test("in rounds and changes every blow stands out from what still sounds", () => {
  const touch = build([{ rounds: 2 }, { method: prepare(find("plain-bob-minor")) }], { muffled: "half" });
  const blows = allBlows(touch, 3.9)
    .filter((blow) => blow.w < 10)
    .map((blow) => ({ ...blow, muffled: blow.r % 2 === 1 }));
  const sum = bus(blows, touch.n);
  assert.ok(decibels(peak(sum)) < -3, `the peak is ${decibels(peak(sum))} dB`);
  const rise = { open: [], muffled: [] };
  for (const blow of blows) {
    if (blow.w < 1) continue;
    const gain = decibels(level(sum, blow.t + 0.002, blow.t + 0.05) / level(sum, blow.t - 0.05, blow.t));
    assert.ok(gain > 0, `row ${blow.r} place ${blow.p}: ${gain} dB`);
    rise[blow.muffled ? "muffled" : "open"].push(gain);
  }
  const mean = (xs) => xs.reduce((a, b) => a + b, 0) / xs.length;
  assert.ok(mean(rise.open) >= 4, `open blows rise ${mean(rise.open)} dB`);
  assert.ok(mean(rise.muffled) >= 3, `muffled blows rise ${mean(rise.muffled)} dB`);
});
