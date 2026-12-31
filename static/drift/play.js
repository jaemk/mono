// Playing trips: one bottle's trip from its start, or all of the fleet's from the first day, with a bar at the
// bottom that has the date, a count or a distance, a slider, and a sentence. The chart is used as it is; this page
// only hides the bottles of the sea and draws its own.

import { app } from "./app.js";
import { GLASS, bottleHeight, drawBottleAt, unit } from "./bottles.js";
import { bottleIcon, crossIcon, el, glue } from "./dom.js";
import { logOf } from "./log.js";
import { centerView, copiesFor, sizeAt } from "./projection.js";
import {
  DAY,
  TAIL_DAYS,
  TAIL_POINTS,
  beginSentence,
  countText,
  endings,
  eventAt,
  finalSentence,
  fleetTracks,
  kmAt,
  paceOf,
  parseTracks,
  stillAt,
  tailOf,
  thinEvents,
  tripEvents,
  tripTrack,
  worldAt,
} from "./tracks.js";
import { MONTHS, longDate, weekSentence } from "./words.js";

const { chart, panels, units, bottles, plot, water, api, store, reduced } = app;
const $ = (id) => document.getElementById(id);
const root = document.documentElement;
const ui = {
  bar: $("play-bar"),
  who: $("play-who"),
  date: $("play-date"),
  now: document.querySelector("#play-date .now"),
  count: $("play-count"),
  toggle: $("play-toggle"),
  slider: $("play-slider"),
  line: $("play-line"),
  close: $("play-close"),
};

/** How long the chart takes to settle after it has been fitted (ms), before a trip starts. */
const SETTLE_MS = 850;
/** A frame that comes after a longer gap than this counts as this long (ms). */
const LONGEST_FRAME_MS = 100;
const PICK_PX = 24;
/** How strong the tail of a bottle is, from the bottle to its end, in steps. */
const TAIL_ALPHA = [0.6, 0.42, 0.26, 0.13];
const GLASSES = Object.keys(GLASS);
const rgba = (hex, a) => `rgba(${[1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)).join(", ")}, ${a})`;
const TAIL_COLORS = GLASSES.map((g) => TAIL_ALPHA.map((a) => rgba(GLASS[g], a)));
const SLIDER_KEYS = new Set(["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Home", "End", "PageUp", "PageDown"]);
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

// the longest date, so that the bar keeps its size whatever date it shows
for (const text of [...MONTHS.map((m) => `${m} 28, 2026`), "Today"]) {
  ui.date.append(el("span", { class: "sizer", "aria-hidden": "true" }, text));
}
ui.close.replaceChildren(crossIcon());

/** What is playing: null, or the session of `enter`. */
let s = null;
/** The answer of api/tracks, once it has come. */
let tracksFile = null;

// ---- the session ----

function newSession(mode, id, pushed, old) {
  return {
    mode,
    id,
    pushed,
    phase: "loading",
    ready: false,
    touched: false,
    resume: false,
    before: old?.before ?? null,
    t: 0,
    D: 0,
    N: 1,
    k: 0,
    perSecond: 0,
    start: 0,
    last: null,
    sayTimer: 0,
    shown: {},
    events: [],
    items: [],
    tracks: [],
    total: 0,
    track: null,
    detail: null,
  };
}

/** Starts playing: all trips (`id` null) or one. `pushed` says that the address was added to the history. */
async function enter(mode, id, pushed) {
  const old = s;
  if (old) teardown(old, { keepPlace: true });
  const me = (s = newSession(mode, id, pushed, old));
  panels.close("play");
  app.leaveFirst();
  me.before ??= { view: { ...chart.view }, lines: water.enabled };
  water.setEnabled(false);
  bottles.setHidden(true);
  chart.setPicker(pick);
  chart.freeze(true);
  app.quiet = true;
  root.dataset.play = mode;
  ui.bar.hidden = false;
  ui.who.hidden = true;
  ui.bar.setAttribute("aria-label", mode === "all" ? "Playing all trips" : "Playing a trip");
  setPhase(me, "loading");
  show(me, { date: "\u00a0", side: "", line: mode === "all" ? "Loading the trips" : "Loading the trip" });
  app.layout();
  ui.close.focus({ preventScroll: true });
  await (mode === "all" ? loadAll(me) : loadTrip(me));
}

async function loadAll(me) {
  try {
    tracksFile ??= parseTracks(await (await api("tracks")).arrayBuffer());
  } catch {
    tracksFile = null;
    if (s !== me) return;
    return fail(me, "The trips can't be loaded right now.", true);
  }
  if (s !== me) return;
  // what is known now stays what plays, whatever the sea says in an hour
  const now = app.nowSeconds();
  const tracks = fleetTracks(tracksFile, bottles.list, now);
  if (!tracks.length) return fail(me, "The trips can't be loaded right now.", true);
  me.tracks = tracks;
  me.total = tracks.length;
  me.start = Math.min(...tracks.map((t) => t.t[0]));
  const end = Math.max(...tracks.map((t) => t.t[t.n - 1]));
  setLength(me, (end - me.start) / DAY);
  buildEvents(me);
  const near = centerView(15, -25, chart.minZoom(), chart.width, chart.height, app.freeInsets());
  chart.glideTo(near);
  await ready(me);
}

async function loadTrip(me) {
  let detail;
  try {
    detail = await (await api(`bottles/${me.id}`)).json();
  } catch (error) {
    if (s !== me) return;
    return fail(me, error.status === 404 ? error.message : "The trip can't be loaded right now.", error.status !== 404);
  }
  if (s !== me) return;
  const track = tripTrack(detail);
  if (!track.n) return fail(me, "The trip can't be loaded right now.", true);
  me.detail = detail;
  me.track = track;
  me.start = track.t[0];
  setLength(me, (track.t[track.n - 1] - me.start) / DAY);
  buildEvents(me);
  ui.who.replaceChildren(bottleIcon(detail.glass, { scale: 0.7 }), el("span", { class: "name" }, detail.name));
  ui.who.hidden = false;
  ui.bar.setAttribute("aria-label", `Playing the trip of ${detail.name}`);
  plot.set(detail);
  plot.setThin(false);
  syncPlot(me);
  chart.quietNames(true);
  app.layout();
  app.fitTrip(detail, 9);
  await ready(me);
}

/** The trip is loaded: it shows its first day, and plays after a moment unless motion is reduced or somebody has taken it in hand. */
async function ready(me) {
  me.ready = true;
  me.phase = "paused";
  ui.slider.max = String(me.N);
  setPhase(me, "paused");
  if (document.activeElement === ui.close || document.activeElement === document.body) ui.toggle.focus({ preventScroll: true });
  render(me, true);
  chart.invalidate();
  if (reduced) return;
  await sleep(SETTLE_MS);
  if (s === me && me.phase === "paused" && !me.touched) resume(me);
}

function fail(me, text, again) {
  me.ready = false;
  setPhase(me, "failed");
  ui.toggle.hidden = !again;
  show(me, { date: "\u00a0", side: "", line: text });
  chart.invalidate();
}

/** Sets how long it is: `D` days, the slider's `N` steps of `k` = 1 day (the last step ends it), and the pace that goes with it. */
function setLength(me, days) {
  me.D = days;
  me.N = Math.max(Math.ceil(days), 1);
  me.k = 1;
  me.perSecond = paceOf(days).perSecond;
}

/** The sentences that are shown when, from what is known: they are written again when the units change. */
function buildEvents(me) {
  if (me.mode === "all") {
    const end = me.start + me.D * DAY;
    me.begin = beginSentence(me.total, me.start);
    const final = { at: me.D, text: finalSentence(stillAt(me.tracks, end), me.total) };
    me.events = thinEvents([...endings(me.tracks, me.start, units), final], me.perSecond);
    return;
  }
  const entries = logOf(me.detail, store.seas, units).reverse();
  const last = me.detail.state === "sea" ? ["It is still at sea.", weekSentence(me.detail, units)].filter(Boolean).join(" ") : null;
  me.events = thinEvents(tripEvents(entries, me.start, me.D, last), me.perSecond);
}

units.onChange(() => {
  if (!s?.ready) return;
  buildEvents(s);
  s.shown = {};
  render(s);
});

// ---- time ----

function setPhase(me, phase) {
  me.phase = phase;
  const state = { loading: "play", paused: "play", playing: "pause", ended: "again", failed: "retry" }[phase];
  ui.toggle.dataset.state = state;
  ui.toggle.hidden = false;
  ui.toggle.disabled = phase === "loading";
  ui.slider.disabled = !me.ready;
  // a smooth knob while it plays, whole days when it is still
  ui.slider.step = phase === "playing" ? "any" : "1";
  me.shown.value = null;
  me.last = null;
  if (phase === "playing") nextFrame(me);
}

/** The chart draws nothing by itself while a trip is open: what plays asks for each frame, and only for what moves in it. */
const nextFrame = (me) => chart.tick({ trail: me.mode === "trip" });

/** In each frame of the chart: time goes on by the time of the frames, and a long gap counts as a short one. */
chart.onDraw("frame", (_, c, ms) => {
  const me = s;
  if (me?.phase !== "playing") return;
  const gap = me.last === null ? 0 : Math.min(ms - me.last, LONGEST_FRAME_MS);
  me.last = ms;
  me.t = Math.min(me.t + (gap / 1000) * me.perSecond, me.D);
  if (me.t >= me.D) return finish(me);
  syncPlot(me);
  render(me);
  nextFrame(me);
});

function finish(me) {
  me.t = me.D;
  syncPlot(me);
  setPhase(me, "ended");
  render(me, true);
  announce(me);
  chart.invalidate();
}

function pause(me) {
  if (me.phase !== "playing") return;
  setPhase(me, "paused");
  render(me, true);
  announce(me);
}

function resume(me) {
  if (!me.ready || me.phase === "playing") return;
  if (me.phase === "ended" || me.t >= me.D) me.t = 0;
  setPhase(me, "playing");
  syncPlot(me);
  render(me, true);
}

function toggle() {
  const me = s;
  if (!me) return;
  me.touched = true;
  if (me.phase === "playing") pause(me);
  else if (me.phase === "failed") retry(me);
  else resume(me);
}

function retry(me) {
  setPhase(me, "loading");
  ui.toggle.hidden = false;
  show(me, { date: "\u00a0", side: "", line: me.mode === "all" ? "Loading the trips" : "Loading the trip" });
  if (me.mode === "all") loadAll(me);
  else loadTrip(me);
}

/** What the screen reader is told: the date and the count or distance, a moment after the last change. */
function announce(me) {
  const text = describe(me);
  if (text) app.say(text);
}

function describe(me) {
  if (!me.ready) return "";
  const { date, side } = texts(me);
  return me.mode === "all" ? `${date}. ${side}.` : `${date}. ${me.detail.name}: ${side} traveled.`;
}

// ---- what is shown ----

/** The date, the count or distance, and the sentence for the time of a session. */
function texts(me) {
  const done = me.t >= me.D;
  const seconds = me.start + me.t * DAY;
  if (me.mode === "all") {
    return {
      date: done ? "Today" : longDate(seconds),
      side: countText(stillAt(me.tracks, seconds), me.total),
      line: eventAt(me.events, me.t)?.text ?? me.begin,
    };
  }
  const event = eventAt(me.events, me.t) ?? me.events[0];
  return {
    date: done && me.detail.state === "sea" ? "Today" : longDate(seconds),
    side: units.distance(kmAt(me.track, seconds)),
    line: event?.text ?? "",
    when: event?.when ?? "",
  };
}

/** Writes the text in the bar, the sentence with the date `when` it has; what has not changed is left alone. */
function show(me, { date, side, line, when = "" }) {
  const old = me.shown;
  if (old.date !== date) {
    ui.now.textContent = date;
    ui.slider.setAttribute("aria-valuetext", date.trim());
    old.date = date;
  }
  if (old.side !== side) ui.count.textContent = old.side = glue(side);
  if (old.line !== when + line) {
    old.line = when + line;
    ui.line.replaceChildren(...(when ? [el("span", { class: "when" }, when), " "] : []), glue(line));
  }
}

function render(me, force = false) {
  if (!me.ready) return;
  if (force) me.shown.value = null;
  show(me, texts(me));
  const value = me.phase === "ended" ? me.N : me.k > 0 ? me.t / me.k : 0;
  const shown = me.phase === "playing" ? value.toFixed(3) : String(Math.round(value));
  if (me.shown.value !== shown) {
    me.shown.value = shown;
    ui.slider.value = shown;
    ui.slider.style.setProperty("--fill", `${(Number(shown) / me.N) * 100}%`);
  }
}

/** The line of a trip is drawn up to its time. */
function syncPlot(me) {
  if (me.mode !== "trip") return;
  const end = me.track.t[me.track.n - 1] / 3600;
  plot.setUntil(me.t >= me.D ? end : Math.min((me.start + me.t * DAY) / 3600, end));
}

// ---- the slider ----

/** A press or a key on the slider takes hold of the time, and lets it go again when it is done. */
function hold() {
  const me = s;
  if (me?.phase !== "playing") return;
  me.resume = true;
  me.touched = true;
  pause(me);
}

function letGo() {
  const me = s;
  if (!me?.resume) return;
  me.resume = false;
  if (me.phase === "paused") resume(me);
}

ui.slider.addEventListener("pointerdown", hold);
ui.slider.addEventListener("keydown", (e) => SLIDER_KEYS.has(e.key) && hold());
for (const type of ["change", "pointerup", "pointercancel", "keyup"]) ui.slider.addEventListener(type, letGo);
ui.slider.addEventListener("input", () => {
  const me = s;
  if (!me?.ready) return;
  me.touched = true;
  const v = Number(ui.slider.value);
  me.t = v >= me.N ? me.D : Math.min(v * me.k, me.D);
  if (me.phase === "playing") pause(me);
  me.phase = me.t >= me.D ? "ended" : "paused";
  setPhase(me, me.phase);
  syncPlot(me);
  render(me, true);
  clearTimeout(me.sayTimer);
  me.sayTimer = setTimeout(() => s === me && announce(me), 400);
  chart.invalidate();
});

ui.toggle.addEventListener("click", toggle);
ui.close.addEventListener("click", () => closeByUser());

document.addEventListener("keydown", (e) => {
  if (!s || e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey) return;
  if (e.key === "Escape") {
    e.preventDefault();
    closeByUser();
  } else if (e.key === " " && !(e.target instanceof Element && e.target.closest("button, input, select, textarea, a, summary"))) {
    e.preventDefault();
    toggle();
  }
});

// ---- drawing ----

const buf = { t: new Float64Array(TAIL_POINTS), x: new Float64Array(TAIL_POINTS), y: new Float64Array(TAIL_POINTS) };
const spot = [0, 0];

/** The angle of a bottle that lies on a shore, as the chart has it. */
const lying = (id, state) => (state === "stuck" ? (unit(id, 3) - 0.5) * 2 : (unit(id, 3) < 0.5 ? 1 : -1) * (Math.PI / 2 + (unit(id, 4) - 0.5) * 0.5));
const resting = (id) => (unit(id, 2) - 0.5) * 0.9;

/** All trips: the tails, one stroke for each glass and step of strength, and then the bottles. */
function paintAll(ctx, c, me) {
  const { view, width: w, height: h, dpr } = c;
  const size = sizeAt(view.zoom);
  const seconds = me.start + me.t * DAY;
  const height = bottleHeight(view.zoom);
  const window = TAIL_DAYS * DAY;
  const paths = new Array(GLASSES.length * TAIL_ALPHA.length).fill(null);
  const bottlesHere = [];
  me.items.length = 0;
  for (const track of me.tracks) {
    const m = tailOf(track, seconds, TAIL_DAYS, buf);
    let [x0, x1, y0, y1] = [Infinity, -Infinity, Infinity, -Infinity];
    for (let j = 0; j < m; j++) {
      x0 = Math.min(x0, buf.x[j]);
      x1 = Math.max(x1, buf.x[j]);
      y0 = Math.min(y0, buf.y[j]);
      y1 = Math.max(y1, buf.y[j]);
    }
    if (h / 2 + (y1 - view.cy) * size < -30 || h / 2 + (y0 - view.cy) * size > h + 30) continue;
    const glass = track.bottle?.glass ?? "clear";
    const g = Math.max(GLASSES.indexOf(glass), 0);
    const ashore = track.ended !== null && seconds >= track.ended;
    const py = (y) => h / 2 + (y - view.cy) * size;
    for (const k of copiesFor(view, w, x0, x1, 30)) {
      const px = (x) => w / 2 + (x + k - view.cx) * size;
      let step = -1;
      for (let j = 1; j < m; j++) {
        const age = (seconds - (buf.t[j - 1] + buf.t[j]) / 2) / window;
        const next = Math.min(Math.max(Math.floor(age * TAIL_ALPHA.length), 0), TAIL_ALPHA.length - 1);
        const path = (paths[g * TAIL_ALPHA.length + next] ??= new Path2D());
        if (next !== step) path.moveTo(px(buf.x[j - 1]), py(buf.y[j - 1]));
        path.lineTo(px(buf.x[j]), py(buf.y[j]));
        step = next;
      }
      const [x, y] = [px(buf.x[m - 1]), py(buf.y[m - 1])];
      bottlesHere.push({ id: track.id, glass, state: track.state, ashore, x, y });
      if (x >= 0 && x <= w && y >= 0 && y <= h) me.items.push({ id: track.id, x, y });
    }
  }
  ctx.lineJoin = "round";
  ctx.lineCap = "round";
  ctx.lineWidth = 1.5;
  paths.forEach((path, i) => {
    if (!path) return;
    ctx.strokeStyle = TAIL_COLORS[Math.floor(i / TAIL_ALPHA.length)][i % TAIL_ALPHA.length];
    ctx.stroke(path);
  });
  // those that lie ashore first, so that the ones at sea are never under them
  for (const pass of [true, false]) {
    for (const b of bottlesHere) {
      if (b.ashore !== pass) continue;
      if (b.ashore) drawBottleAt(ctx, b.x, b.y, b.glass, { height, dpr, ashore: true, alpha: 0.5, angle: lying(b.id, b.state) });
      else drawBottleAt(ctx, b.x, b.y, b.glass, { height, dpr, angle: resting(b.id) });
    }
  }
}

/** One trip: the bottle with its ring at the end of the line, lying down once it has ended on a shore. */
function paintTrip(ctx, c, me) {
  const { view, width: w, height: h, dpr } = c;
  const size = sizeAt(view.zoom);
  worldAt(me.track, me.start + me.t * DAY, spot);
  const ashore = me.detail.state !== "sea" && me.t >= me.D;
  const height = bottleHeight(view.zoom) * 1.25;
  const angle = ashore ? lying(me.id, me.detail.state) : resting(me.id);
  for (const k of copiesFor(view, w, spot[0], spot[0], 40)) {
    drawBottleAt(ctx, w / 2 + (spot[0] + k - view.cx) * size, h / 2 + (spot[1] - view.cy) * size, me.detail.glass, { height, dpr, angle, ring: true, ashore });
  }
}

chart.onDraw("top", (ctx, c) => {
  if (!s?.ready) return;
  if (s.mode === "all") paintAll(ctx, c, s);
  else paintTrip(ctx, c, s);
});

// ---- presses on bottles ----

/** The bottle of all trips that a press is on, while they are still. */
function pick(x, y) {
  const me = s;
  if (!me || me.mode !== "all" || !me.ready || me.phase === "playing") return [];
  let best = null;
  for (const i of me.items) {
    const dist = Math.hypot(i.x - x, i.y - y);
    if (dist <= PICK_PX && (!best || dist < best.dist)) best = { bottle: { id: i.id }, x: i.x, y: i.y, dist };
  }
  return best ? [best] : [];
}

/** A press on a bottle ends playing and opens its card. */
function playHit(hits) {
  const me = s;
  if (!me) return false;
  const id = hits[0]?.bottle?.id;
  if (id) {
    // the address of playing becomes that of the card
    history.replaceState(history.state, "", `#b/${id}`);
    teardown(me);
    app.openBottle(id, { address: false });
  }
  return true;
}

// ---- leaving ----

/** Puts the page back as it was. The address is not touched. */
function teardown(me, { keepPlace = false } = {}) {
  if (s !== me) return;
  s = null;
  clearTimeout(me.sayTimer);
  chart.freeze(false);
  chart.setPicker(app.pickBottles);
  bottles.setHidden(false);
  plot.setUntil(null);
  if (me.mode === "trip") plot.clear();
  chart.quietNames(false);
  if (keepPlace) return;
  water.setEnabled(me.before.lines);
  app.quiet = false;
  ui.bar.hidden = true;
  delete root.dataset.play;
  app.layout();
  if (me.mode === "all") {
    chart.glideTo(me.before.view);
    const again = $("play-all");
    if (again.getClientRects().length) again.focus({ preventScroll: true });
  }
  chart.invalidate();
}

/** The close button or Escape. */
function closeByUser() {
  const me = s;
  if (!me) return;
  // the step that playing added to the history is taken back, and the page goes on from where the address leads
  if (me.pushed) return history.back();
  history.replaceState(history.state, "", me.mode === "trip" ? `#b/${me.id}` : location.pathname + location.search);
  teardown(me);
  if (me.mode === "trip") app.openBottle(me.id, { address: false });
}

// ---- addresses ----

function playAll() {
  if (s?.mode === "all") return;
  history.pushState(null, "", "#play");
  enter("all", null, true);
}

function playTrip(id) {
  if (s?.mode === "trip" && s.id === id) return;
  history.pushState(null, "", `#b/${id}/play`);
  enter("trip", id, true);
}

/** `{ id }` for the address that is open (`id` null for all trips), or null when it is none that plays. */
function routePlay(address) {
  if (address) {
    const mode = address.id === null ? "all" : "trip";
    if (s?.mode === mode && s.id === address.id) return;
    enter(mode, address.id, false);
    return;
  }
  const me = s;
  if (!me) return;
  teardown(me);
  // Back from a trip that was opened without its card leaves no card behind
  if (me.mode === "trip" && !/^#b\/\d+$/.test(location.hash)) app.openBottle(me.id, { address: true });
}

app.play = {
  get state() {
    return s && { mode: s.mode, id: s.id, phase: s.phase, t: s.t, D: s.D, N: s.N };
  },
  /** Where the bottles of all trips are on the screen, for the tests: [{ id, x, y }]. */
  get items() {
    return s ? s.items.map((i) => ({ ...i })) : [];
  },
};
app.provide({ playAll, playTrip, routePlay, playHit });
