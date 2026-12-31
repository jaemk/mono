// The meadow at one evening: the males, the visitor's light, a female predator, who is followed,
// and what the visitor's presses do. No DOM and no clock of its own: `step(dt)` moves it on.

import { KINDS, kindById, IMITATED, answerOf } from "./species.js";
import { Male, BOUNDS } from "./flight.js";
import {
  answerWindow,
  judge,
  isFlicker,
  lengthVerdict,
  MAX_HOLD,
  PREDATOR_CHANCE,
  PREDATOR_RANGE,
} from "./answer.js";
import { population, headcount, dayOfYear, inSeason, warmEnough, whoFlies } from "./evening.js";
import { mulberry32, between } from "./random.js";
import { createCamera, focal, project, onScreen, clampPan, LIGHT_DEPTH, LIGHT_HEIGHT, PAN_LIMIT } from "./camera.js";

/** How long the trail of the followed firefly lasts, in seconds. */
export const TRAIL_SECONDS = 10;
/** A light is picked when it is within this many pixels, and up to this many seconds after it went out. */
export const PICK_PIXELS = 40;
export const PICK_SECONDS = 2;
const PREDATOR_FROM = 40;

const dist2 = (a, b) => Math.hypot(a.x - b.x, a.d - b.d);

export class World {
  /** `evening`: `{ y, m, d, minutes, tempF }`. */
  constructor({ seed = 1, evening, reduced = false }) {
    this.seed = seed;
    this.rng = mulberry32(seed);
    this.evening = { ...evening };
    this.reduced = reduced;
    this.cam = createCamera();
    this.time = 0;
    this.males = new Map();
    this.light = { on: false, since: 0, x: 0, d: LIGHT_DEPTH, h: LIGHT_HEIGHT };
    this.starts = [];
    this.presses = [];
    this.followed = null;
    this.trail = [];
    this.pictureSamples = [];
    this.picture = null;
    this.female = null;
    this.everFollowed = false;
    /** The flash that a ring points at until the visitor has followed one: `{ id, until }`. */
    this.hint = null;
    this.events = [];
    this.running = true;
    this.sinceSync = 1;
    this.planKey = "";
    this.rebuild();
  }

  setViewport(w, h) {
    const cam = this.cam;
    if (cam.safeRight === cam.w || cam.safeRight > w) cam.safeRight = w;
    if (cam.safeBottom === cam.h || cam.safeBottom > h) cam.safeBottom = h;
    cam.w = w;
    cam.h = h;
  }

  /** Changes the evening: `{ y, m, d, minutes, tempF }`, any of them. */
  setEvening(patch) {
    Object.assign(this.evening, patch);
    this.rebuild();
  }

  rebuild() {
    const { y, m, d } = this.evening;
    const key = `${y}-${m}-${d}`;
    if (key !== this.planKey) {
      this.planKey = key;
      const day = dayOfYear(y, m, d);
      this.plans = KINDS.flatMap((kind, i) =>
        population(kind, headcount(kind, y, m, d), mulberry32(this.seed * 7919 + day * 101 + i)),
      );
      this.female = null;
      this.femaleChecked = false;
      this.males.clear();
      if (this.followed) this.unfollow();
    }
    this.sync();
  }

  /** The males of the plan that are out now come out; the others go in, but for the one followed. */
  sync() {
    const e = this.evening;
    const wanted = new Map();
    if (warmEnough(e.tempF)) {
      for (const plan of this.plans) if (plan.start <= e.minutes && e.minutes < plan.end) wanted.set(plan.id, plan);
    }
    for (const [id, male] of this.males) {
      if (wanted.has(id)) continue;
      const planned = warmEnough(e.tempF) && this.plans.some((plan) => plan.id === id);
      if (id === this.followed && planned) continue;
      if (id === this.followed) this.unfollow();
      if (male.state === "landed") continue;
      this.males.delete(id);
    }
    for (const [id, plan] of wanted) {
      if (this.males.has(id)) continue;
      const kind = kindById(plan.kind);
      const x = between(this.rng, Math.max(BOUNDS.xmin, this.cam.x - 9), Math.min(BOUNDS.xmax, this.cam.x + 9));
      this.males.set(id, new Male(kind, this.rng, { id, tempF: e.tempF, minutes: e.minutes, t: this.time, x }));
    }
    this.checkFemale();
  }

  /** Whether a female predator is in the grass this evening. She is there or not for the whole evening. */
  checkFemale() {
    const e = this.evening;
    const predator = kindById("photuris");
    if (this.female || !warmEnough(e.tempF) || e.minutes < PREDATOR_FROM || !inSeason(predator, e.y, e.m, e.d)) return;
    if (this.femaleChecked) return;
    this.femaleChecked = true;
    const rng = mulberry32(this.seed * 31 + dayOfYear(e.y, e.m, e.d));
    if (rng() < 0.85) {
      this.female = { x: between(rng, -8, 8), d: between(rng, 6, 12), h: 0.05, pending: [], flashes: [], quiet: 0 };
    }
  }

  get male() {
    return this.followed ? this.males.get(this.followed) : undefined;
  }

  emit(event) {
    this.events.push(event);
  }

  takeEvents() {
    const events = this.events;
    this.events = [];
    return events;
  }

  /** The kinds that are out now. */
  flying() {
    return whoFlies(this.evening);
  }

  visible(male) {
    return onScreen(this.cam, male.x, male.d, male.h);
  }

  /** The males that are out on the screen. */
  onScreenMales() {
    return [...this.males.values()].filter((male) => male.state !== "eaten" && this.visible(male));
  }

  /** The male whose light is nearest to a point of the screen, within reach, or null. */
  pickAt(sx, sy) {
    let best = null;
    let bestAway = PICK_PIXELS;
    for (const male of this.males.values()) {
      const lit = male.light(this.time) > 0.02 ? { x: male.x, d: male.d, h: male.h, t: this.time } : male.lastLit;
      if (!lit || this.time - lit.t > PICK_SECONDS) continue;
      const at = project(this.cam, lit.x, lit.d, lit.h);
      const away = Math.hypot(at.x - sx, at.y - sy);
      if (away <= bestAway) {
        best = male;
        bestAway = away;
      }
    }
    return best;
  }

  follow(id) {
    const male = this.males.get(id);
    if (!male) return null;
    this.followed = id;
    this.everFollowed = true;
    this.hint = null;
    this.trail = [];
    this.pictureSamples = [];
    this.picture = null;
    this.emit({ type: "follow", id, kind: male.kind.id });
    return male;
  }

  unfollow() {
    if (!this.followed) return;
    this.followed = null;
    this.trail = [];
    this.pictureSamples = [];
    this.emit({ type: "unfollow" });
  }

  /** Lets a male that has landed fly on, and drops what is followed. */
  goOn() {
    const male = this.male;
    if (male && (male.state === "landed" || male.state === "landing")) male.leave(this.time);
    this.picture = null;
    this.unfollow();
  }

  /** Moves the view to the side by `meters`. */
  pan(meters) {
    this.cam.x = clampPan(this.cam.x + meters);
  }

  /** The visitor's light goes on: the males that are on the screen decide what they take it for. */
  lightOn() {
    if (this.light.on) return;
    const now = this.time;
    this.light.on = true;
    this.light.since = now;
    this.starts = this.starts.filter((s) => now - s <= 10);
    this.starts.push(now);
    for (const male of this.males.values()) {
      const followed = male.id === this.followed;
      const seen = this.visible(male);
      if (!followed && !seen) continue;
      const result = this.hearsPress(male, seen, isFlicker(this.starts, now, male.interval), now);
      if (followed) this.emit({ type: "press", id: male.id, kind: male.kind.id, ...result });
    }
  }

  hearsPress(male, seen, flicker, now) {
    const kind = male.kind;
    if (!answerWindow(kind, male.tempF, 0)) return { verdict: "unknown", by: 0 };
    if (!seen) return { verdict: "unseen", by: 0 };
    if (male.state === "landed" || male.state === "landing") return { verdict: "landed", by: 0 };
    if (male.state === "leaving" || male.state === "eaten") return { verdict: "leaving", by: 0 };
    if (!male.cycle) return { verdict: "early", by: 0, answers: male.answers };
    if (flicker) return { verdict: "flicker", by: 0, answers: male.answers };
    const result = judge({
      kind,
      tempF: male.tempF,
      pulses: male.cycle.pulses,
      flashEnd: male.flashEnd,
      start: now,
    });
    if (result.verdict === "right") {
      if (male.answered) return { verdict: "repeat", by: result.by, answers: male.answers };
      const answers = male.hear(now, this.lightPlace());
      // the picture is of the male that is followed: another one hearing his first answer is not
      if (answers === 1 && male.id === this.followed) this.pictureSamples = [];
      return { verdict: "right", by: result.by, answers, delay: answerOf(kind, male.tempF).delay };
    }
    if (result.verdict === "during") return { verdict: "during", by: 0, answers: male.answers };
    const engaged = male.answers > 0 || male.id === this.followed;
    const flewOn = engaged ? male.miss(now) : false;
    return { verdict: result.verdict, by: result.by, answers: male.answers, flewOn };
  }

  /** The place of the visitor's light, which follows the view. */
  lightPlace() {
    return this.light;
  }

  lightOff() {
    if (!this.light.on) return;
    const held = this.time - this.light.since;
    this.light.on = false;
    this.presses.push({ start: this.light.since, end: this.time });
    const male = this.male;
    if (male) this.emit({ type: "held", kind: male.kind.id, length: lengthVerdict(male.kind, male.tempF, held), held });
  }

  /** The presses of the last `seconds` seconds, with the one that is on now. */
  recentPresses(seconds) {
    const from = this.time - seconds;
    const list = this.presses.filter((p) => p.end >= from);
    if (this.light.on) list.push({ start: this.light.since, end: this.time });
    return list;
  }

  step(dt) {
    this.time += dt;
    if (this.running) this.evening.minutes += dt / 60;
    this.sinceSync += dt;
    if (this.sinceSync >= 0.5) {
      this.sinceSync = 0;
      this.sync();
    }
    // the light is at the middle of the view, and stays where it was while the picture shows
    if (!this.picture) this.light.x = this.cam.x;
    if (this.light.on && this.time - this.light.since >= MAX_HOLD) this.lightOff();
    this.presses = this.presses.filter((p) => p.end > this.time - 30);
    const env = { t: this.time, tempF: this.evening.tempF };
    for (const male of this.males.values()) {
      male.step(dt, env);
      this.sampleGlow(male);
      for (const event of male.takeEvents()) this.handle(event);
    }
    this.stepFemale();
    this.stepFollowed(dt);
  }

  /**
   * Keeps the way a male flew while his light was on, for the faint line that each flash leaves
   * for `PICK_SECONDS`, which is how long it can be pressed.
   */
  sampleGlow(male) {
    const light = male.light(this.time);
    if (!male.glow) male.glow = [];
    if (light > 0.02 && male.state !== "landed") male.glow.push({ x: male.x, d: male.d, h: male.h, b: light, t: this.time });
    while (male.glow.length && male.glow[0].t < this.time - PICK_SECONDS) male.glow.shift();
  }

  /** A ring points at a flash that is well inside the screen, until the visitor follows one. */
  hintAt(male) {
    if (this.everFollowed) return;
    if (this.hint && this.hint.until > this.time) return;
    const cam = this.cam;
    const at = project(cam, male.x, male.d, male.h);
    const top = cam.safeTop + 40;
    const bottom = cam.safeBottom - 40;
    const right = Math.min(cam.w, cam.safeRight) - 40;
    if (at.x < 40 || at.x > right || at.y < top || at.y > bottom) return;
    this.hint = { id: male.id, until: this.time + PICK_SECONDS };
  }

  handle(event) {
    const male = event.male;
    if (event.type === "flash") {
      if (this.visible(male)) this.emit({ type: "seen", kind: male.kind.id });
      this.hintAt(male);
      if (this.light.on && male.answers > 0) male.miss(this.time);
      if (this.light.on && male.id === this.followed) this.emit({ type: "press", id: male.id, kind: male.kind.id, verdict: "during", by: 0 });
      this.maybeFemaleAnswers(male);
    } else if (event.type === "flew-on") {
      if (male.id === this.followed) this.emit({ type: "flew-on", id: male.id, kind: male.kind.id });
    } else if (event.type === "landed") {
      if (male.target === this.female) this.eaten(male);
      else if (male.id === this.followed) this.landed(male);
    }
  }

  landed(male) {
    const samples = this.pictureSamples.slice();
    const flat = { ...this.cam, lift: 0 };
    const spots = [...samples.filter((s) => s.b > 0.03), { x: this.light.x, d: LIGHT_DEPTH, h: LIGHT_HEIGHT }];
    const ys = spots.map((s) => project(flat, s.x, s.d, s.h).y);
    this.picture = {
      id: male.id,
      kind: male.kind.id,
      color: male.kind.color,
      samples,
      x: this.cam.x,
      at: this.time,
      answers: male.answers,
      // where the whole of it is, for the view: where to stand, and rows of pixels without a lift
      cx: this.middleOf(spots),
      yMin: Math.min(...ys),
      yMax: Math.max(...ys),
      light: { x: this.light.x },
    };
    if (this.reduced) this.cam.x = clampPan(this.picture.cx);
    const answer = answerOf(male.kind, male.tempF);
    this.emit({ type: "landed", id: male.id, kind: male.kind.id, delay: answer.delay });
  }

  /** Where the view has to be for all `spots` to be in the middle of the free part of the screen. */
  middleOf(spots) {
    const f = focal(this.cam);
    const off = this.cam.w / 2 - this.cam.safeRight / 2;
    let lo = -PAN_LIMIT;
    let hi = PAN_LIMIT;
    // the farther a spot is, the less it moves with the view, so the middle is found by halving
    for (let i = 0; i < 24; i++) {
      const x = (lo + hi) / 2;
      const across = spots.map((s) => ((s.x - x) * f) / s.d);
      if (Math.min(...across) + Math.max(...across) + 2 * off > 0) lo = x;
      else hi = x;
    }
    return (lo + hi) / 2;
  }

  eaten(male) {
    male.eat(this.time);
    this.female.quiet = this.time + 60;
    this.emit({ type: "eaten", id: male.id, kind: male.kind.id, followed: male.id === this.followed });
  }

  /** She answers a flash of a male in range, with the answer of his own kind. */
  maybeFemaleAnswers(male) {
    const female = this.female;
    if (!female) return;
    if (!IMITATED.includes(male.kind.id) || (male.state !== "free" && male.state !== "turned")) return;
    if (dist2(male, female) > PREDATOR_RANGE) return;
    const taken = male.target === female;
    if (!taken && (this.time < female.quiet || male.state !== "free" || this.rng() >= PREDATOR_CHANCE)) return;
    if (!taken && this.pendingFor(male)) return;
    const window = answerWindow(male.kind, male.tempF, male.flashEnd);
    female.pending.push({ male, at: window.center, dur: window.dur, color: male.kind.color });
  }

  pendingFor(male) {
    return this.female.pending.some((p) => p.male === male);
  }

  stepFemale() {
    const female = this.female;
    if (!female) return;
    const now = this.time;
    female.pending = female.pending.filter((p) => {
      if (p.at > now) return true;
      const male = p.male;
      if (this.males.get(male.id) === male && (male.state === "free" || male.state === "turned") && !male.answered) {
        male.hear(now, female);
        female.flashes.push({ at: now, dur: p.dur, level: 0.9, color: p.color });
      }
      return false;
    });
    female.flashes = female.flashes.filter((f) => f.at + f.dur > now - 1);
  }

  stepFollowed(dt) {
    const male = this.male;
    const cam = this.cam;
    if (male) {
      const light = male.light(this.time);
      this.trail.push({ x: male.x, d: male.d, h: male.h, b: light, t: this.time });
      while (this.trail.length && this.trail[0].t < this.time - TRAIL_SECONDS) this.trail.shift();
      if (male.answers > 0 && this.picture === null && this.pictureSamples.length < 6000) {
        this.pictureSamples.push({ x: male.x, d: male.d, h: male.h, b: light });
      }
      if (this.picture) {
        const goal = clampPan(this.picture.cx);
        cam.x = this.reduced ? goal : cam.x + (goal - cam.x) * Math.min(1, dt * 3);
      } else if (!this.reduced) {
        const at = project(cam, male.x, male.d, male.h);
        const lo = cam.w * 0.25;
        const hi = Math.max(lo + 40, Math.min(cam.w * 0.75, cam.safeRight - 40));
        const over = at.x < lo ? at.x - lo : at.x > hi ? at.x - hi : 0;
        if (over !== 0) cam.x = clampPan(cam.x + ((over * male.d) / focal(cam)) * Math.min(1, dt * 6));
      }
    }
    this.liftView(dt, male);
  }

  /**
   * Moves the view up or down so that the firefly that is followed (or the picture of his flight)
   * and the visitor's light stay between the header and the tray with 30 px to spare.
   */
  liftView(dt, male) {
    const cam = this.cam;
    const margin = 30;
    const flat = { ...cam, lift: 0 };
    const light = project(flat, 0, LIGHT_DEPTH, LIGHT_HEIGHT).y;
    let minY = Infinity;
    let maxY = -Infinity;
    if (this.picture) {
      minY = this.picture.yMin;
      maxY = this.picture.yMax;
    } else if (male) {
      const y = project(flat, male.x, male.d, male.h).y;
      minY = maxY = y;
    }
    const low = Math.max(light + margin - cam.safeBottom, maxY - (cam.safeBottom - margin));
    const high = Number.isFinite(minY) ? minY - (cam.safeTop + margin) : Infinity;
    const wanted = low <= high ? Math.max(low, Math.min(0, high)) : low;
    const goal = Math.max(-0.3 * cam.h, Math.min(0.3 * cam.h, Number.isFinite(wanted) ? wanted : 0));
    cam.lift = this.reduced ? goal : cam.lift + (goal - cam.lift) * Math.min(1, dt * 5);
  }
}
