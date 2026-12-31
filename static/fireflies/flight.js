// How a male flies and flashes: the shape of a flash, a cycle of flashes, and his path. Random
// numbers come in as functions, and time as arguments. Positions are in meters: x across the
// meadow, d the distance from the visitor, h the height above the ground.

import { RATE_SPREAD, timeScale, answerOf } from "./species.js";
import { between, gauss } from "./random.js";
import { tolerance } from "./answer.js";

export const BOUNDS = { xmin: -18, xmax: 18 };
/** Answers in a row after which a male lands. */
export const LAND_AFTER = 4;
/** Where a male lands, beside the visitor's light. */
export const LAND_BESIDE = 0.18;

const smooth = (x) => {
  const c = Math.min(1, Math.max(0, x));
  return c * c * (3 - 2 * c);
};

/** The brightness of one pulse at `t`, 0 to its level. Half of it is reached at `at` and `at + dur`. */
export function pulseLight(pulse, t) {
  const rise = Math.min(0.05, pulse.dur * 0.2);
  const fall = Math.min(0.12, pulse.dur * 0.3);
  const up = smooth((t - (pulse.at - rise / 2)) / rise);
  const down = 1 - smooth((t - (pulse.at + pulse.dur - fall / 2)) / fall);
  let value = up * down * pulse.level;
  if (pulse.flicker && value > 0) {
    const s = t - pulse.at;
    value *= 0.8 + 0.2 * ((Math.sin(s * 41) + Math.sin(s * 27 + 1) + Math.sin(s * 63 + 2)) / 3);
  }
  return value;
}

/** The light of a list of pulses at `t`. */
export const lightOf = (pulses, t) => pulses.reduce((most, pulse) => Math.max(most, pulseLight(pulse, t)), 0);

/** A male's own rate: his times are this many times the mean. */
export const newRate = (rng) => 1 + (rng() * 2 - 1) * RATE_SPREAD;

const pick = (rng, spec) => (Array.isArray(spec) ? between(rng, spec[0], spec[1]) : spec);

/**
 * The flashes of one cycle, with times from the start of the cycle: `{ pulses, span }`. A kind
 * with a range of flashes gets one at random.
 */
export function cycle(kind, tempF, rate, rng) {
  const f = kind.flash;
  const k = timeScale(f.refF, tempF) * rate;
  const count = Array.isArray(f.count) ? f.count[0] + Math.floor(rng() * (f.count[1] - f.count[0] + 1)) : f.count;
  const dur = pick(rng, f.dur) * k;
  const pulses = [];
  for (let i = 0; i < count; i++) {
    const level = f.rising ? 0.4 + (0.6 * (i + 1)) / count : 1;
    pulses.push({ at: i * f.gap * k, dur, level, flicker: Boolean(f.flicker) });
  }
  const last = pulses[count - 1];
  return { pulses, span: last.at + last.dur };
}

/** The time from the start of one cycle to the start of the next. */
export function nextInterval(kind, tempF, rate, rng, span = 0) {
  const { mean, sd, refF } = kind.interval;
  const k = timeScale(refF, tempF) * rate;
  let value;
  if (Array.isArray(mean)) value = between(rng, mean[0], mean[1]) * k;
  else {
    const base = mean * k;
    value = Math.min(base * 1.6, Math.max(base * 0.6, base + base * sd * gauss(rng)));
  }
  return Math.max(value, span + 0.4);
}

/** Every pulse of a male of `kind` from `from` to `to`, as they are at `tempF`. */
export function flashTrain(kind, tempF, { rate = 1, rng, from = 0, to = 60 }) {
  const out = [];
  let start = from;
  while (start < to) {
    const one = cycle(kind, tempF, rate, rng);
    for (const pulse of one.pulses) out.push({ ...pulse, at: start + pulse.at });
    start += nextInterval(kind, tempF, rate, rng, one.span);
  }
  return out;
}

/** How high he flies, from the kind's range, higher later in the evening. */
function baseHeight(kind, minutes, rng) {
  const [low, high] = kind.flight.height;
  const { from, to } = kind.start;
  const later = Math.min(1, Math.max(0, (minutes - from) / (to - from + 40)));
  const share = kind.flight.style === "J" || kind.flight.style === "hop" ? 0.1 + 0.6 * later : 0.15 + 0.7 * rng();
  return low + (high - low) * Math.min(1, share + 0.15 * rng());
}

/** The height that a flash adds to the path, by how far through the flash he is, 0 to 1. */
function lift(style, progress, count) {
  const p = Math.min(1, Math.max(0, progress));
  if (style === "J") return 0.7 * p - 0.4 * Math.sin(Math.PI * p);
  if (style === "hop") return 0.12 * Math.sin(Math.PI * p);
  if (style === "level" && count === 2) return 0.15 * smooth((p - 0.5) / 0.4);
  return 0;
}

const WANDER = { J: 0.3, hop: 1.1, level: 0.08, drift: 0.25, fast: 0.5 };
const dist = (a, b) => Math.hypot(a.x - b.x, a.d - b.d, a.h - b.h);

export class Male {
  constructor(kind, rng, { id, tempF, minutes, t = 0, depth, x }) {
    this.id = id;
    this.kind = kind;
    this.rng = rng;
    this.rate = newRate(rng);
    this.tempF = tempF;
    const range = kind.flight.depth;
    this.x = x ?? between(rng, BOUNDS.xmin, BOUNDS.xmax);
    this.d = depth ?? between(rng, range[0], range[1]);
    this.base = baseHeight(kind, minutes, rng);
    this.h = this.base;
    this.off = 0;
    this.offStart = 0;
    this.heading = rng() * 2 * Math.PI;
    this.speed = between(rng, ...kind.flight.speed);
    this.state = "free";
    this.answers = 0;
    this.misses = 0;
    this.cycle = null;
    this.flashStart = -Infinity;
    this.flashEnd = -Infinity;
    this.interval = 0;
    this.log = [];
    this.events = [];
    this.leg = null;
    this.dim = 1;
    this.awaiting = false;
    this.answered = false;
    this.missed = false;
    this.lastLit = null;
    const first = nextInterval(kind, tempF, this.rate, rng);
    this.nextCycle = t + rng() * first;
  }

  get pos() {
    return { x: this.x, d: this.d, h: this.h };
  }

  /** The brightness now, 0 to 1. */
  light(t) {
    if (this.state === "eaten") return 0;
    if (this.state === "landed") return 0.35 + 0.1 * Math.sin(t * 2.2);
    return this.cycle ? lightOf(this.cycle.pulses, t) : 0;
  }

  /** How long he waits for an answer, from the end of his flash. */
  holdTime() {
    const answer = answerOf(this.kind, this.tempF);
    return answer ? answer.delay + tolerance(answer.delay) + 0.3 : 1.5;
  }

  /** The kind's flashes now, in times of the world. */
  pulsesSince(t) {
    return this.log.filter((pulse) => pulse.at + pulse.dur >= t);
  }

  retemp(tempF, t) {
    const { refF } = this.kind.interval;
    this.nextCycle = t + (this.nextCycle - t) * (timeScale(refF, tempF) / timeScale(refF, this.tempF));
    this.tempF = tempF;
  }

  startCycle(t) {
    const one = cycle(this.kind, this.tempF, this.rate, this.rng);
    if (this.target && this.dist0) {
      this.dim = Math.min(1, Math.max(0.3, 0.3 + (0.7 * dist(this.pos, this.target)) / this.dist0));
    }
    else this.dim = 1;
    const pulses = one.pulses.map((pulse) => ({ ...pulse, at: t + pulse.at, level: pulse.level * this.dim }));
    this.cycle = { pulses, span: one.span };
    this.flashStart = t;
    this.flashEnd = t + one.span;
    this.interval = nextInterval(this.kind, this.tempF, this.rate, this.rng, one.span);
    this.nextCycle = t + this.interval;
    this.offStart = this.off;
    this.awaiting = true;
    this.answered = false;
    this.missed = false;
    this.log.push(...pulses);
    while (this.log.length && this.log[0].at < t - 20) this.log.shift();
    this.events.push({ type: "flash", t, male: this });
  }

  /** A miss in this cycle: he loses interest after two. Returns whether he flies on. */
  miss(t) {
    if (this.missed || this.answered || this.state === "landed" || this.state === "landing") return false;
    this.missed = true;
    this.misses += 1;
    if (this.misses >= 2) {
      this.leave(t);
      return true;
    }
    return false;
  }

  /**
   * Takes a light for an answer: turns to it and comes a third of the way, or lands. `target` is
   * the place of the light, which may move. Returns the number of answers.
   */
  hear(t, target) {
    this.answers += 1;
    this.misses = 0;
    this.answered = true;
    if (this.answers === 1) this.dist0 = Math.max(0.5, dist(this.pos, target));
    this.target = target;
    if (this.answers >= LAND_AFTER) {
      this.state = "landing";
      this.leg = null;
    } else {
      this.state = "turned";
      const to = {
        x: this.x + (target.x - this.x) / 3,
        d: this.d + (target.d - this.d) / 3,
        h: this.h + (target.h - this.h) / 3,
      };
      const left = Math.max(0.8, Math.min(4, this.nextCycle - t - 0.6));
      this.leg = { to, speed: Math.max(0.3, dist(this.pos, to) / left) };
    }
    return this.answers;
  }

  leave(t) {
    this.state = "leaving";
    this.leaving = { until: t + 8, heading: this.heading + Math.PI * (0.6 + 0.8 * this.rng()) };
    this.leg = null;
    this.answers = 0;
    this.misses = 0;
    this.dist0 = 0;
    this.target = null;
    this.events.push({ type: "flew-on", t, male: this });
  }

  eat(t) {
    this.state = "eaten";
    this.leg = null;
    this.eatenAt = t;
    this.events.push({ type: "eaten", t, male: this });
  }

  /** Advances by `dt` seconds. `env`: `{ t, tempF }`. */
  step(dt, env) {
    const t = env.t;
    if (env.tempF !== this.tempF) this.retemp(env.tempF, t);
    const x0 = this.x;
    const d0 = this.d;
    if (this.state === "landed" || this.state === "eaten") {
      if (this.light(t) > 0.02) this.lastLit = { ...this.pos, t };
      return;
    }
    if (this.state === "leaving" && t >= this.leaving.until) {
      this.state = "free";
      this.heading = this.leaving.heading;
      this.nextCycle = t + this.interval * (0.3 + 0.7 * this.rng());
    }
    if ((this.state === "free" || this.state === "turned") && t >= this.nextCycle) this.startCycle(t);
    if (this.awaiting && t > this.flashEnd + this.holdTime()) {
      this.awaiting = false;
      if (this.answers > 0) this.miss(t);
    }
    this.move(dt, env);
    if (this.light(t) > 0.02) this.lastLit = { x: this.x, d: this.d, h: this.h, t };
    this.moved = Math.hypot(this.x - x0, this.d - d0);
  }

  move(dt, env) {
    const t = env.t;
    const style = this.kind.flight.style;
    const inFlash = this.cycle && t >= this.flashStart && t < this.flashEnd;
    const hovering = this.cycle && !inFlash && t < this.flashEnd + this.holdTime();
    if (this.state === "landing") return this.land(dt, env);
    let speed = this.speed;
    let heading = this.heading;
    if (this.state === "leaving") {
      heading = this.leaving.heading;
      speed = 2.5;
      this.base += 0.3 * dt;
      this.heading = heading;
    } else if (this.leg) {
      const to = this.leg.to;
      const away = dist(this.pos, to);
      if (away < 0.05) this.leg = null;
      else {
        const step = Math.min(away, this.leg.speed * dt) / away;
        this.x += (to.x - this.x) * step;
        this.d += (to.d - this.d) * step;
        this.base += (to.h - this.base) * Math.min(1, step * 1.2);
        this.heading = Math.atan2(to.d - this.d, to.x - this.x);
        return this.vertical(dt, t, inFlash, style);
      }
    }
    if (this.state !== "leaving") {
      this.heading += gauss(this.rng) * (WANDER[style] ?? 0.2) * Math.sqrt(dt);
      heading = this.heading;
      if (hovering) speed *= 0.2;
      else if (inFlash && style === "J") speed *= 1.6;
      else if (inFlash && style === "hop") speed *= 1.5;
    }
    this.x += Math.cos(heading) * speed * dt;
    this.d += Math.sin(heading) * speed * dt;
    this.keepIn();
    this.vertical(dt, t, inFlash, style);
  }

  keepIn() {
    const [d0, d1] = this.kind.flight.depth;
    if (this.x < BOUNDS.xmin && Math.cos(this.heading) < 0) this.heading = Math.PI - this.heading;
    if (this.x > BOUNDS.xmax && Math.cos(this.heading) > 0) this.heading = Math.PI - this.heading;
    if (this.d < d0 && Math.sin(this.heading) < 0) this.heading = -this.heading;
    if (this.d > d1 && Math.sin(this.heading) > 0) this.heading = -this.heading;
  }

  vertical(dt, t, inFlash, style) {
    if (inFlash) {
      const progress = (t - this.flashStart) / Math.max(0.01, this.cycle.span);
      const count = this.cycle.pulses.length;
      const shape = lift(style, progress, count);
      this.off = shape + this.offStart * (1 - Math.min(1, progress));
    } else {
      this.off *= Math.exp(-dt / 2.5);
    }
    const bob = style === "drift" ? 0.08 * Math.sin(t * 1.3 + this.rate * 7) : 0;
    this.h = Math.max(0.03, this.base + this.off + bob);
  }

  land(dt, env) {
    const target = this.target;
    const goal = { x: target.x + LAND_BESIDE, d: target.d, h: target.h + 0.02 };
    const away = dist(this.pos, goal);
    const speed = Math.max(0.8, away / 2.5 + 0.4);
    if (away < 0.05) {
      this.x = goal.x;
      this.d = goal.d;
      this.h = goal.h;
      this.state = "landed";
      this.events.push({ type: "landed", t: env.t, male: this });
      return;
    }
    const step = Math.min(away, speed * dt) / away;
    this.x += (goal.x - this.x) * step;
    this.d += (goal.d - this.d) * step;
    this.h += (goal.h - this.h) * step;
    this.base = this.h;
    this.off = 0;
  }

  takeEvents() {
    const events = this.events;
    this.events = [];
    return events;
  }
}
