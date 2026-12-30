// The audio clock, and handing blows over to it and taking them back (BELLS-10, BELLS-12,
// BELLS-13).

import { MASTER, RATE, bellSamples, reverbImpulse } from "./bell.js";
import { isMuffled } from "./touch.js";

/** How far ahead of the audio clock blows are handed over, in seconds. */
export const AHEAD_SHOWN = 1.5;
/** The same when the visitor rings a bell, who has to know in time when to pull. */
export const AHEAD_HAND = 2.5;
/** A hidden page is woken by its timers only about once a minute. */
export const AHEAD_HIDDEN = 75;
/** A blow that strikes again fades out over this long. */
export const FADE = 0.1;
/** Longer than any bell sounds. */
const LONG = 30;
/** A blow handed over more than this long (seconds) after its time is not struck. */
export const LATE = 0.03;

const samples = new Map();

/** The computed samples of bell `i` of `n`, kept. */
export function samplesOf(i, n, muffled) {
  const key = `${n}:${i}${muffled ? "m" : ""}`;
  if (!samples.has(key)) samples.set(key, bellSamples(i, n, { muffled }));
  return samples.get(key);
}

const later = () => new Promise((resolve) => setTimeout(resolve, 0));

/**
 * Computes the bells of `n` that are not yet computed, one at a time, so that the page stays
 * quick to answer. `order` says which are wanted first.
 */
export async function warm(n, muffled = false, order = null) {
  const bells = order ?? Array.from({ length: n }, (_, k) => k + 1);
  for (const i of bells) {
    const key = `${n}:${i}${muffled ? "m" : ""}`;
    if (samples.has(key)) continue;
    samplesOf(i, n, muffled);
    await later();
  }
}

/** The page's sound: a context, and a place to hand blows over to. */
export class Sounder {
  constructor() {
    this.ctx = null;
    this.on = true;
    /** What is handed over and not yet struck, as `{ t, bell, source, gain, before }`. */
    this.ledger = [];
    /** The last blow of each bell. */
    this.last = new Map();
    this.buffers = new Map();
    this.fallback = null;
  }

  /** True once the audio clock runs. */
  get running() {
    return this.ctx !== null && this.ctx.state === "running";
  }

  /**
   * Starts the audio clock. Call it from a press of a button. Without audio the page goes by the
   * time of the browser instead and nothing sounds.
   */
  async start() {
    if (!this.ctx) {
      const Context = globalThis.AudioContext ?? globalThis.webkitAudioContext;
      try {
        // on an iPhone this is what makes a page sound while the phone is set to silent
        if (navigator.audioSession) navigator.audioSession.type = "playback";
      } catch {
        // it sounds as the phone is set
      }
      try {
        this.ctx = new Context({ latencyHint: "interactive" });
      } catch {
        this.ctx = null;
      }
      if (this.ctx) this.build();
    }
    if (this.ctx && this.ctx.state !== "running") {
      try {
        // a browser that wants a press of a button first leaves this open, so do not wait for ever
        await Promise.race([this.ctx.resume(), new Promise((resolve) => setTimeout(resolve, 1000))]);
      } catch {
        // the clock stays where it is
      }
    }
    if (!this.ctx && !this.fallback) this.fallback = performance.now() / 1000;
    return this.running;
  }

  build() {
    const { ctx } = this;
    this.bus = ctx.createGain();
    const dry = ctx.createGain();
    dry.gain.value = 0.8;
    const wet = ctx.createGain();
    wet.gain.value = 0.28;
    const tower = ctx.createConvolver();
    const impulse = ctx.createBuffer(2, Math.floor(ctx.sampleRate * 1.8), ctx.sampleRate);
    for (const channel of [0, 1]) {
      impulse.copyToChannel(reverbImpulse(channel, { rate: ctx.sampleRate }), channel);
    }
    tower.buffer = impulse;
    this.master = ctx.createGain();
    this.master.gain.value = this.on ? MASTER : 0;
    const limiter = ctx.createDynamicsCompressor();
    limiter.threshold.value = -6;
    limiter.knee.value = 3;
    limiter.ratio.value = 20;
    limiter.attack.value = 0.003;
    limiter.release.value = 0.15;
    this.bus.connect(dry).connect(this.master);
    this.bus.connect(tower).connect(wet).connect(this.master);
    this.master.connect(limiter).connect(ctx.destination);
  }

  /** Sound on or off, without stopping anything. */
  setOn(on) {
    this.on = on;
    if (this.master) this.master.gain.setTargetAtTime(on ? MASTER : 0, this.ctx.currentTime, 0.02);
  }

  /** The audio clock, in seconds. */
  now() {
    if (this.ctx) return this.ctx.currentTime;
    return performance.now() / 1000 - (this.fallback ?? 0);
  }

  /**
   * The time of what can be heard now, as far as the browser can say: the audio clock less the
   * delay of the output.
   */
  heard() {
    const { ctx } = this;
    if (!ctx) return this.now();
    let at = ctx.currentTime;
    if (ctx.getOutputTimestamp) {
      const stamp = ctx.getOutputTimestamp();
      if (stamp.contextTime > 0 && stamp.performanceTime > 0) {
        at = stamp.contextTime + (performance.now() - stamp.performanceTime) / 1000;
      } else {
        at -= ctx.outputLatency || ctx.baseLatency || 0;
      }
    } else {
      at -= ctx.outputLatency || ctx.baseLatency || 0;
    }
    return Math.min(ctx.currentTime, Math.max(0, at));
  }

  /** The delay of the sound that the browser knows of, in seconds. */
  delay() {
    return this.ctx ? this.ctx.currentTime - this.heard() : 0;
  }

  buffer(i, n, muffled) {
    const key = `${n}:${i}${muffled ? "m" : ""}`;
    if (!this.buffers.has(key)) {
      const data = samplesOf(i, n, muffled);
      const buffer = this.ctx.createBuffer(1, data.length, RATE);
      buffer.copyToChannel(data, 0);
      this.buffers.set(key, buffer);
    }
    return this.buffers.get(key);
  }

  /** Strikes bell `i` of `n` at the time `t` (or now, if that has passed). Returns the blow. */
  strike(i, n, t, { muffled = false } = {}) {
    const blow = { t, bell: i, source: null, gain: null, before: null };
    if (!this.ctx) return blow;
    const { ctx } = this;
    const source = ctx.createBufferSource();
    source.buffer = this.buffer(i, n, muffled);
    const gain = ctx.createGain();
    source.connect(gain).connect(this.bus);
    const at = Math.max(t, ctx.currentTime);
    source.start(at);
    // the clapper of a bell rung full circle rests on it, and the last blow stops
    const before = this.last.get(i);
    if (before?.gain && before.t < at) {
      before.gain.gain.setValueAtTime(1, at);
      before.gain.gain.linearRampToValueAtTime(0, at + FADE);
      before.source.stop(at + FADE + 0.02);
    }
    Object.assign(blow, { source, gain, before });
    this.last.set(i, blow);
    this.ledger.push(blow);
    source.onended = () => {
      source.disconnect();
      gain.disconnect();
      const k = this.ledger.indexOf(blow);
      if (k >= 0) this.ledger.splice(k, 1);
    };
    return blow;
  }

  /** Takes back what has been handed over and has not been struck by `t`. */
  takeBack(t = this.now()) {
    for (const blow of [...this.ledger].reverse()) {
      if (blow.t <= t) continue;
      blow.source.onended = null;
      try {
        blow.source.stop();
      } catch {
        // already stopped
      }
      blow.source.disconnect();
      blow.gain.disconnect();
      if (blow.before?.gain) {
        blow.before.gain.gain.cancelScheduledValues(blow.t);
        blow.before.gain.gain.value = 1;
        // the last call of stop is the one that counts
        blow.before.source.stop(this.ctx.currentTime + LONG);
      }
      if (this.last.get(blow.bell) === blow) this.last.set(blow.bell, blow.before);
      this.ledger.splice(this.ledger.indexOf(blow), 1);
    }
  }

  /** Stops all that sounds, with a short fade. */
  silence() {
    if (!this.ctx) return;
    const now = this.ctx.currentTime;
    this.takeBack(now);
    for (const blow of this.ledger) {
      blow.gain.gain.cancelScheduledValues(now);
      blow.gain.gain.setValueAtTime(blow.gain.gain.value, now);
      blow.gain.gain.linearRampToValueAtTime(0, now + 0.08);
      blow.source.stop(now + 0.1);
    }
    this.last.clear();
  }
}

/** One bell that strikes at the given times (in seconds): the tenor striking midnight. */
export class Strikes {
  constructor(times, bell, n) {
    this.times = times;
    this.bell = bell;
    this.next = 0;
    this.touch = { n, muffled: "none", rows: [], pulls: 0, marks: [], calls: [] };
  }

  get done() {
    return this.next >= this.times.length;
  }

  take(horizon) {
    const out = [];
    while (!this.done && this.times[this.next] < horizon) {
      const k = this.next++;
      const blow = { t: this.times[k], r: k, p: 0, bell: this.bell, w: k, half: 1, hand: k % 2 === 0 };
      out.push({ w: k, start: blow.t, pull: 4, blows: [blow] });
    }
    return out;
  }

  takeBack(time) {
    while (this.next > 0 && this.times[this.next - 1] > time) this.next--;
  }
}

/**
 * A ringing: the blows of a touch, handed to the audio clock a little ahead of time. `source`
 * gives out pulls (`take(horizon)`, `takeBack(time)`); `hand` is the bell that the visitor rings,
 * which is not struck here.
 */
export class Ringing {
  constructor(sounder, source, touch, { hand = null, shown = () => !document.hidden, muffle = true, ahead = AHEAD_SHOWN } = {}) {
    this.sounder = sounder;
    this.source = source;
    this.touch = touch;
    this.hand = hand;
    this.shown = shown;
    this.muffle = muffle;
    this.ahead = ahead;
    /** Every blow handed over, in order. */
    this.blows = [];
    /** The blows of each bell, for the ropes. */
    this.byBell = new Map();
    /** The time of the start of each row that has been handed over. */
    this.rowStart = [];
    this.timer = null;
    this.stopped = false;
  }

  get done() {
    return this.source.done;
  }

  start() {
    this.tick();
    this.timer = setInterval(() => this.tick(), 200);
    this.onVisible = () => this.tick();
    document.addEventListener?.("visibilitychange", this.onVisible);
  }

  /** Hands over what is due: whole pulls that start within the time that is looked ahead. */
  tick() {
    if (this.stopped) return;
    const ahead = this.shown() ? this.ahead : AHEAD_HIDDEN;
    const out = this.source.take(this.sounder.now() + ahead);
    for (const pull of out) {
      for (const blow of pull.blows) this.add(blow);
    }
  }

  add(blow) {
    const entry = { ...blow, muffled: this.muffle && isMuffled(this.touch, blow.r) };
    this.blows.push(entry);
    if (blow.p === 0) this.rowStart[blow.r] = blow.t;
    if (!this.byBell.has(blow.bell)) this.byBell.set(blow.bell, []);
    this.byBell.get(blow.bell).push(entry);
    // a blow handed over after its time stays silent, so that a page that was late does not
    // strike a pile of them at once
    if (blow.bell !== this.hand && blow.t >= this.sounder.now() - LATE) {
      entry.sound = this.sounder.strike(blow.bell, this.touch.n, blow.t, { muffled: entry.muffled });
    }
  }

  /** Stops the ringing: what was handed over and not yet struck is taken back. */
  stop() {
    this.stopped = true;
    clearInterval(this.timer);
    document.removeEventListener?.("visibilitychange", this.onVisible);
    this.sounder.takeBack(this.sounder.now());
    this.source.takeBack?.(this.sounder.now());
  }
}
