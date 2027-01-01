// The page: the choices, the ringing, and what is shown of it.

import * as address from "./address.js";
import { Chamber, lastBefore } from "./chamber.js";
import { clock, hear, isEveDay, join, midnightAfter, plan as evePlan, where } from "./eve.js";
import { Lines, placeText } from "./lines.js";
import { EXTENTS, METHODS, find, prepare, rows as methodRows } from "./methods.js";
import { course, falseText, firstRepeat, parse as parseNotation } from "./notation.js";
import { AHEAD_HAND, AHEAD_SHOWN, Ringing, Sounder, Strikes, warm } from "./player.js";
import { Ringer } from "./ringer.js";
import { sentences, summary } from "./striking.js";
import { INTRO, Pacer, standard } from "./touch.js";

const $ = (id) => document.getElementById(id);
const els = Object.fromEntries(
  [
    "chamber", "lines", "place", "board-method", "board-detail", "board-change", "board-call", "board-record",
    "ring", "method", "extent", "speed", "speed-out", "follow", "own", "own-bells", "own-notation", "own-note",
    "hand", "sound", "striking", "striking-line", "striking-note", "striking-missed", "announce", "eve-status",
    "eve-wait", "eve-hear", "eve-top", "pull", "pull-wrap", "pull-say", "pull-how", "pull-bar", "controls", "year", "key",
    "key-followed", "example-rows", "hand-text",
  ].map((id) => [id, $(id)]),
);
const lengthRadios = [...document.querySelectorAll("input[name=length]")];

// The clock of the page, which `?now=` sets (BELLS-24).
const nowParam = new URLSearchParams(location.search).get("now");
const nowOffset = (() => {
  if (!nowParam) return 0;
  const at = new Date(nowParam).getTime();
  return Number.isNaN(at) ? 0 : at - Date.now();
})();
const wallNow = () => Date.now() + nowOffset;

const sounder = new Sounder();
const chamber = new Chamber(els.chamber);
const lines = new Lines(els.lines);
const reducedQuery = window.matchMedia("(prefers-reduced-motion: reduce)");

const WORDS = ["", "", "", "three", "four", "five", "six", "seven", "eight"];
const LEAD_IN = 4.2;
const EVE_BELLS = 6;
/** How far the audio clock and the wall clock may come apart while the ringing goes on (seconds). */
const DRIFT = 0.25;
/** The start of the ringing is waited for until it is this close (seconds), on a hidden and a shown page. */
const START_HIDDEN = 130;
const START_SHOWN = 12;
const LEAD_MS = 600;
/** How long the page is still drawn at full rate after something changed, and how often once it rests (BELLS-26). */
const SETTLE_MS = 6000;
const REST_MS = 500;
const NOTE_FALLBACK = "Enter the place notation of a method.";

let state = address.parse(location.hash);
let view = null;
let runs = [];
let programme = null;
let lastRun = null;
let busy = false;
let waiting = false;
let wakeLock = null;
/** A touch that starts when the visitor takes hold of the rope, and what is on the rope. */
let ready = null;
let grip = null;
let lastCall = "";
let stirredAt = performance.now();
let resting = 0;

/* what is chosen */

/** The method for `state`: `{ method, note, error }`. */
function resolve() {
  if (state.method !== "own") {
    const method = prepare(find(state.method), state.extent);
    return { method, note: "", error: "" };
  }
  const bells = state.bells;
  const parsed = parseNotation(state.notation, bells);
  if (!state.notation.trim()) return { method: null, note: "", error: NOTE_FALLBACK };
  if (!parsed.ok) {
    return { method: null, note: "", error: `${parsed.message} (character ${parsed.at + 1})` };
  }
  const method = prepare({ id: "own", name: "Your own method", bells, notation: state.notation, changes: 0 });
  const { rows, returned } = course(method.changes, bells, method.n);
  if (!returned) {
    return { method: null, note: "", error: "This does not come back to rounds within 5040 changes." };
  }
  const repeat = firstRepeat(rows);
  return { method, note: repeat ? falseText(repeat, bells) : "", error: "" };
}

const changesOf = (method) => methodRows(method).rows.length - 1;

function describe(method) {
  const count = changesOf(method);
  const bells = WORDS[method.bells];
  const cover = method.n !== method.bells ? " and a cover" : "";
  return `${count} changes on ${bells} bells${cover}`;
}

function fillMethods() {
  const groups = new Map();
  for (const m of METHODS) {
    if (!groups.has(m.bells)) groups.set(m.bells, []);
    groups.get(m.bells).push(m);
  }
  for (const [bells, list] of groups) {
    const group = document.createElement("optgroup");
    group.label = `${WORDS[bells][0].toUpperCase()}${WORDS[bells].slice(1)} bells`;
    for (const m of list) group.append(new Option(m.name, m.id));
    els.method.append(group);
  }
  els.method.append(new Option("Your own method", "own"));
}

/** The bells to follow, a number for each, and the one that is chosen. */
function fillFollow(n) {
  if (els.follow.children.length !== n) {
    els.follow.replaceChildren(
      ...Array.from({ length: n }, (_, k) => {
        const label = document.createElement("label");
        const input = document.createElement("input");
        Object.assign(input, { type: "radio", name: "follow", value: String(k + 1) });
        const tag = k === 0 ? ", the treble" : k === n - 1 ? ", the tenor" : "";
        input.setAttribute("aria-label", `Bell ${k + 1}${tag}`);
        const number = document.createElement("span");
        number.textContent = String(k + 1);
        label.append(input, number);
        return label;
      }),
    );
  }
  state.bell = Math.min(state.bell, n);
  showFollowed();
}

function showFollowed() {
  for (const input of els.follow.querySelectorAll("input")) input.checked = Number(input.value) === state.bell;
  setText(els["hand-text"], `Ring bell ${state.bell} yourself`);
}

const showSpeed = () => setText(els["speed-out"], `${state.pull.toFixed(1)} s for two rows`);

function remember() {
  history.replaceState(null, "", `${location.pathname}${location.search}${address.format(state)}`);
}

/** Brings the page in line with `state`. */
function refresh({ fresh = false } = {}) {
  view = resolve();
  els.method.value = state.method;
  els.own.hidden = state.method !== "own";
  els["own-bells"].value = String(state.bells);
  if (document.activeElement !== els["own-notation"]) els["own-notation"].value = state.notation;
  const canExtent = Boolean(EXTENTS[state.method]);
  els.extent.disabled = !canExtent;
  if (!canExtent) state.extent = false;
  for (const radio of lengthRadios) radio.checked = (radio.value === "extent") === state.extent;
  els.speed.value = String(state.pull);
  showSpeed();
  els["own-note"].textContent = view.error || view.note;
  els["own-note"].classList.toggle("bad", Boolean(view.error));
  els.ring.disabled = !view.method && !running();
  if (view.method) {
    view.n = view.method.n;
    view.touch = standard(view.method);
    fillFollow(view.n);
    setTimeout(() => warm(view.n), 300);
  } else {
    view.n = address.bellsOf(state);
    view.touch = null;
    fillFollow(view.n);
  }
  if (!running()) showStanding();
  if (!fresh) remember();
}

function showStanding() {
  lastRun = null;
  els["board-record"].hidden = true;
  if (view.method) {
    els["board-method"].textContent = view.method.name;
    els["board-detail"].textContent = describe(view.method) + (view.method.extent ? ", every order" : "");
  } else {
    els["board-method"].textContent = "Your own method";
    els["board-detail"].textContent = `${WORDS[state.bells]} bells`;
  }
  els["board-change"].textContent = "";
  els["board-call"].textContent = "";
  els.striking.hidden = true;
}

/* ringing */

const running = () => busy || ready !== null || runs.some((run) => !run.finished);
/** The run that the visitor rings a bell in, while it goes on. */
const handRun = () => runs.find((run) => run.ringer && !run.finished);
/** True while the visitor has a bell to ring, or a rope to take hold of. */
const handOn = () => ready !== null || Boolean(handRun());

function audioOf(anchor, ms) {
  return anchor.audio + (ms - anchor.wall) / 1000;
}

function makeRun({ kind, touch, source, intro, from = 0, total = 0, label, detail, hand = null, cover = false }) {
  const ringing = new Ringing(sounder, source, touch, { hand, muffle: true, ahead: hand ? AHEAD_HAND : AHEAD_SHOWN });
  const run = {
    kind, touch, source, ringing, intro, from, total, label, detail, hand,
    ringer: hand ? new Ringer(() => ringing.byBell.get(hand) ?? [], touch.rows.length) : null,
    finished: false,
    first: kind === "touch" ? source.nextStart : source.times[0],
    cover,
    wall: wallNow(),
  };
  ringing.start();
  runs.push(run);
  return run;
}

/** The time that a run of a touch ends, or Infinity while pulls are still to be handed over. */
function endOf(run) {
  if (run.kind === "strikes") return run.source.times[run.source.times.length - 1] + 2.5;
  if (!run.source.done) return Infinity;
  return run.source.endOf(run.touch.pulls - 1) ?? Infinity;
}

async function ring() {
  if (busy || !view.method) return;
  busy = true;
  try {
    stopAll();
    updateButtons();
    await sounder.start();
    await warm(view.n);
    if (els.hand.checked) {
      ready = { touch: view.touch, method: view.method, bell: state.bell };
      announce(`Press and hold the space bar to take the rope of bell ${state.bell}.`);
    } else {
      begin(view.touch, view.method);
    }
    els["board-record"].hidden = true;
    await keepAwake();
  } finally {
    busy = false;
    updateButtons();
  }
}

/** Starts the calls and the ringing of a touch, with bell `hand` rung by the visitor if it is given. */
function begin(touch, method, hand = null) {
  const start = sounder.now() + LEAD_IN;
  const run = makeRun({
    kind: "touch",
    touch,
    source: new Pacer(touch, { start, pull: state.pull }),
    intro: INTRO.map(({ at, text }) => ({ time: start + at, text })),
    label: method.name,
    detail: describe(method),
    hand,
    cover: method.n !== method.bells,
  });
  announce(`Ringing ${method.name}.`);
  return run;
}

function stopAll() {
  ready = null;
  for (const run of runs) run.ringing.stop();
  runs = [];
  programme = null;
  lastRun = null;
  releaseAwake();
  lastCall = "";
  updateButtons();
  if (view) showStanding();
}

async function keepAwake() {
  try {
    wakeLock = (await navigator.wakeLock?.request("screen")) ?? null;
    wakeLock?.addEventListener?.("release", () => {
      wakeLock = null;
    });
  } catch {
    wakeLock = null;
  }
}

function releaseAwake() {
  wakeLock?.release?.().catch?.(() => {});
  wakeLock = null;
}

function announce(text) {
  els.announce.textContent = text;
}

function updateButtons() {
  stir();
  const on = running();
  els.ring.textContent = on ? "Stop" : "Ring";
  els.ring.classList.toggle("on", on);
  els.ring.disabled = !on && !view?.method;
  const byHand = handOn();
  els["pull-wrap"].hidden = !byHand;
  document.body.classList.toggle("hand-ringing", byHand);
}

/* what the page shows at a time */

function position(run, t) {
  if (run.kind !== "touch") return { pos: 0, w: null };
  const handed = run.source.handed;
  let entry = null;
  for (let k = handed.length - 1; k >= 0; k--) {
    if (handed[k].start <= t) {
      entry = handed[k];
      break;
    }
  }
  if (!entry) return { pos: 2 * run.from, w: null };
  const n = run.touch.n;
  const gap = entry.pull / (2 * n + 1);
  const dt = t - entry.start;
  let r = 2 * entry.w;
  let frac = dt / (n * gap);
  if (dt >= n * gap) {
    r += 1;
    frac = (dt - n * gap) / (n * gap);
  }
  const pos = Math.min(r + Math.min(frac, 0.999), run.touch.rows.length - 1);
  return { pos, w: entry.w };
}

function currentRun(t) {
  let pick = null;
  for (const run of runs) {
    const begin = run.intro?.length ? run.intro[0].time : run.first;
    if (begin <= t) pick = run;
  }
  return pick ?? runs[0] ?? lastRun;
}

function callAt(run, t, w) {
  if (run.kind !== "touch") return "";
  if (w === null) {
    let text = "";
    for (const call of run.intro) if (call.time <= t) text = call.text;
    return text;
  }
  return run.touch.calls
    .filter((call) => call.pull === w)
    .map((call) => call.text)
    .join(". ");
}

function segmentTotal(run, segment) {
  run.totals ??= new Map();
  if (!run.totals.has(segment)) {
    let top = 0;
    for (const mark of run.touch.marks) if (mark.segment === segment) top = Math.max(top, mark.change);
    run.totals.set(segment, top);
  }
  return run.totals.get(segment);
}

function setText(el, text) {
  if (el.textContent !== text) el.textContent = text;
}

function frame() {
  const t = sounder.heard();
  const hour = (() => {
    const d = new Date(wallNow());
    return d.getHours() + d.getMinutes() / 60;
  })();
  const run = currentRun(t);
  const reduced = reducedQuery.matches;
  const follow = Math.min(state.bell, run ? run.touch.n : view.n);
  if (!run) {
    els.year.hidden = true;
    const touch = view.touch;
    showKey(follow, Boolean(touch));
    const hand = ready ? { bell: ready.bell, strokes: [], held: false, say: "take", fill: 0 } : null;
    if (hand) {
      showPull(hand);
      setText(els["board-change"], `Take hold of rope ${ready.bell} to start`);
    }
    chamber.draw({ n: view.n, follow, byBell: new Map(), t: 0, reduced, hour, hand });
    if (touch) {
      lines.draw({
        rows: touch.rows, marks: touch.marks, n: view.n, follow, pos: 0, place: -1, reduced,
        cover: view.method.n !== view.method.bells,
      });
      showPlace(touch.rows[0].indexOf(follow), follow, "Standing");
    } else {
      lines.draw({ rows: [], marks: [], n: view.n, follow, pos: 0, place: -1, reduced });
      els.place.innerHTML = "";
    }
    nextFrame();
    return;
  }
  let hand = null;
  if (run.ringer) {
    const { strokes, held } = run.ringer;
    hand = { bell: run.hand, strokes, held, ...(run.finished ? { say: "done", fill: 0 } : run.ringer.cue(t)) };
    showPull(hand);
  }
  chamber.draw({ n: run.touch.n, follow, byBell: run.ringing.byBell, t, reduced, hour, hand });
  const { pos, w } = position(run, t);
  const here = Math.floor(pos);
  if (run.kind === "touch") {
    const blow = lastBefore(run.ringing.blows, t);
    const place = blow && blow.r === here ? blow.p : -1;
    lines.draw({
      rows: run.touch.rows, marks: run.touch.marks, n: run.touch.n, follow, pos, place, reduced,
      cover: run.cover, press: run.ringer?.press,
    });
    const mark = run.touch.marks[here];
    // the place that the bell strikes in next: once its blow in this row is due, that of the next row
    const own = run.ringing.byBell.get(follow)?.find((b) => b.r === here);
    const nextRow = own && own.t <= t && here + 1 < run.touch.rows.length ? here + 1 : here;
    showPlace(run.touch.rows[nextRow].indexOf(follow), follow, `Row ${here + 1} of ${run.touch.rows.length}`);
    if (w === null) setText(els["board-change"], "");
    else if (mark.change > 0) setText(els["board-change"], `Change ${mark.change} of ${segmentTotal(run, mark.segment)}`);
    else setText(els["board-change"], "Rounds");
    const call = callAt(run, t, w);
    setText(els["board-call"], call);
    if (call && call !== lastCall) announce(call);
    lastCall = call;
  } else {
    lines.draw({ rows: [], marks: [], n: run.touch.n, follow, pos: 0, place: -1, reduced });
    els.place.innerHTML = "";
    const struck = run.ringing.blows.filter((blow) => blow.t <= t).length;
    setText(els["board-change"], struck ? `Stroke ${run.from + struck} of ${run.total}` : "");
    setText(els["board-call"], "");
    if (struck) setText(els.year, String(run.year));
  }
  els.year.hidden = run.kind === "touch" || !els.year.textContent;
  showKey(follow, run.kind === "touch");
  setText(els["board-method"], run.label);
  setText(els["board-detail"], run.detail);
  nextFrame();
}

/** Nothing moves while no bell rings, so the page is then drawn twice a second. */
function nextFrame() {
  if (running() || performance.now() - stirredAt < SETTLE_MS) requestAnimationFrame(frame);
  else resting = setTimeout(stir, REST_MS, false);
}

/** Draws at once, and at full rate for a while if something `changed`. */
function stir(changed = true) {
  if (changed) stirredAt = performance.now();
  if (!resting) return;
  clearTimeout(resting);
  resting = 0;
  requestAnimationFrame(frame);
}

/** Which line is whose. The treble has one line, also when it is the bell that is followed. */
function showKey(follow, shown) {
  els.key.hidden = !shown;
  els["key-followed"].hidden = follow === 1;
  setText(els["key-followed"], `Bell ${follow}, followed`);
}

/** The digits of the example in the notes, on the grid that its line is drawn on. */
function drawExample() {
  const rows = ["123456", "214365", "241635", "426153", "462513", "645231"];
  for (const [r, row] of rows.entries()) {
    for (const [p, bell] of [...row].entries()) {
      const digit = document.createElementNS("http://www.w3.org/2000/svg", "text");
      digit.setAttribute("x", String(16 + p * 28));
      digit.setAttribute("y", String(14 + r * 26));
      if (bell === "2") digit.setAttribute("class", "two");
      digit.textContent = bell;
      els["example-rows"].append(digit);
    }
  }
}

function showPlace(place, follow, small) {
  const key = `${place}:${follow}:${small}`;
  if (els.place.dataset.key === key) return;
  els.place.dataset.key = key;
  const small_ = document.createElement("small");
  small_.textContent = `Bell ${follow}. ${small}`;
  els.place.replaceChildren(document.createTextNode(placeText(place)), small_);
}

/* things that need to happen when no frame is drawn */

function housekeeping() {
  const audio = sounder.now();
  eveCheck();
  if (programme) {
    const expected = programme.anchor.audio + (wallNow() - programme.anchor.wall) / 1000;
    if (programme.real && !busy && Math.abs(audio - expected) > DRIFT) {
      // the audio clock stood still or ran away from the wall clock: join again at the right place
      joinEve();
      return;
    }
    spawnDue(audio);
  }
  for (const run of runs) {
    run.ringer?.miss(sounder.heard());
    if (!run.finished && audio >= endOf(run)) finish(run);
  }
  const byHand = handRun() ?? (lastRun?.ringer ? lastRun : null);
  if (byHand) showStriking(byHand);
  if (programme && runs.every((run) => run.finished) && programme.next >= programme.plan.parts.length) {
    if (programme.real) showEveRecord(programme.plan);
    programme = null;
    releaseAwake();
    updateButtons();
  }
}

function showEveRecord(planned) {
  const day = new Date(planned.midnight - 3_600_000).toLocaleDateString("en-US", {
    weekday: "long", month: "long", day: "numeric", year: "numeric",
  });
  const method = prepare(find("plain-bob-minor"), true);
  const text = `On ${day}, the old year was rung out with ${changesOf(method)} changes of ${method.name}. The new year was rung in at midnight.`;
  els["board-record"].textContent = text;
  els["board-record"].hidden = false;
  announce(text);
}

function finish(run) {
  run.finished = true;
  if (!programme) {
    // the record stays on the board
    lastRun = run;
    const seconds = Math.round(endOf(run) - run.first);
    const minutes = Math.floor(seconds / 60);
    const rest = seconds % 60;
    const took = minutes
      ? `${minutes} ${minutes === 1 ? "minute" : "minutes"} and ${rest} ${rest === 1 ? "second" : "seconds"}`
      : `${rest} ${rest === 1 ? "second" : "seconds"}`;
    const day = new Date(run.wall).toLocaleDateString("en-US", {
      weekday: "long", month: "long", day: "numeric", year: "numeric",
    });
    let text = `On ${day}, ${changesOf(view.method)} changes of ${run.label} were rung in ${took}.`;
    if (run.hand) text += ` Bell ${run.hand} was rung by you.`;
    els["board-record"].textContent = text;
    els["board-record"].hidden = false;
    announce(text);
    if (run.hand) announce(`${text} ${strikingText(run)}`);
    runs = runs.filter((r) => r !== run);
    run.ringing.stop();
    releaseAwake();
  } else {
    run.ringing.stop();
  }
  updateButtons();
}

/* ringing a bell yourself */

const HOW = "when the bar is full";
const DO = {
  take: ["Press and hold", "here, on the rope, or with the space bar"],
  go: ["Let go", HOW],
  pull: ["Pull", HOW],
};

/** What the button says and how full its bar is. */
function showPull({ say, fill }) {
  if (!DO[say]) return;
  setText(els["pull-say"], DO[say][0]);
  setText(els["pull-how"], say === "take" && chamber.stackedQuery.matches ? "here or on the rope" : DO[say][1]);
  els["pull-bar"].style.transform = `scaleX(${fill.toFixed(3)})`;
  els.pull.classList.toggle("now", fill >= 1);
}

function strikingText(run) {
  const s = sentences(summary(run.ringer.offsets, run.ringer.missed));
  return [s.line, s.missed].filter(Boolean).join(" ");
}

function showStriking(run) {
  const s = sentences(summary(run.ringer.offsets, run.ringer.missed));
  els.striking.hidden = false;
  setText(els["striking-line"], s.line);
  setText(els["striking-note"], s.note);
  setText(els["striking-missed"], s.missed);
}

/**
 * The hand takes the rope or lets go of it. `stamp` is the time of the event, which is set against
 * what could be heard and seen at that moment.
 */
function rope(held, stamp) {
  els.pull.classList.toggle("down", held);
  if (ready && held) {
    const { touch, method, bell } = ready;
    ready = null;
    begin(touch, method, bell);
    updateButtons();
  }
  const run = handRun();
  if (!run) return;
  const at = sounder.heard() - Math.max(0, performance.now() - stamp) / 1000;
  const stroke = run.ringer.hand(held, at);
  if (!stroke) return;
  sounder.strike(run.hand, run.touch.n, stroke.t);
  showStriking(run);
}

/** Takes the rope with `by`: a pointer's number or the space bar. One of them has it at a time. */
function take(by, stamp) {
  if (grip !== null) return;
  grip = by;
  rope(true, stamp);
}

function letGo(by, stamp) {
  if (grip !== by) return;
  grip = null;
  rope(false, stamp);
}

/* New Year's Eve */

function eveMidnight(wall) {
  const day = new Date(wall);
  const jan = new Date(day.getFullYear(), 0, 1).getTime();
  if (wall >= jan && wall < jan + 15 * 60_000) return jan;
  if (isEveDay(wall)) return new Date(day.getFullYear() + 1, 0, 1).getTime();
  return null;
}

let eve = { midnight: null, plan: null };

function eveCheck() {
  const wall = wallNow();
  const midnight = eveMidnight(wall);
  if (midnight !== eve.midnight) eve = { midnight, plan: midnight ? evePlan(midnight) : null };
  const button = els["eve-wait"];
  if (!eve.plan) {
    button.hidden = true;
    setText(els["eve-status"], "");
    els["eve-top"].hidden = true;
    waiting = false;
    return;
  }
  const at = where(eve.plan, wall);
  if (at.state === "before") {
    const joined = programme?.plan === eve.plan;
    const near = (eve.plan.start - wall) / 1000 < (document.hidden ? START_HIDDEN : START_SHOWN);
    if (waiting && !joined && !busy && near) {
      // a hidden page is woken about once a minute, so the ringing is set up ahead of its start
      waiting = false;
      joinEve();
    }
    button.hidden = joined;
    button.textContent = "Wait for the ringing";
    button.setAttribute("aria-pressed", String(waiting));
    const note = waiting || joined ? "The page is waiting for it." : "";
    setText(els["eve-status"], `The ringing starts at ${clock(eve.plan.start)}. ${note}`.trim());
  } else if (at.state === "ringing") {
    const label = ["The old year is being rung out.", "The tenor is striking midnight.", "The new year is being rung in."];
    setText(els["eve-status"], label[at.part ?? 1]);
    const joined = programme?.plan === eve.plan;
    button.hidden = joined;
    button.textContent = "Join the ringing";
    button.removeAttribute("aria-pressed");
    if (waiting && !joined && !busy) {
      waiting = false;
      joinEve();
    }
  } else {
    button.hidden = true;
    setText(els["eve-status"], "");
    waiting = false;
  }
  els["eve-top"].hidden = !els["eve-status"].textContent;
}

/**
 * Starts the programme that `choose(wall)` gives, `{ plan, at }` or null. The bells are made ready
 * first and the place to join is worked out after, from the clock at that moment, so that no pull
 * that was meant to start soon has begun before the page can strike it.
 */
async function startProgramme(choose, { real = false } = {}) {
  busy = true;
  try {
    stopAll();
    await sounder.start();
    await warm(EVE_BELLS, true);
    await warm(EVE_BELLS, false);
    const anchor = { audio: sounder.now(), wall: wallNow() };
    const picked = choose(anchor.wall);
    if (!picked) return;
    programme = { plan: picked.plan, anchor, next: picked.at.part, at: picked.at, real };
    els["board-record"].hidden = true;
    spawnDue(sounder.now());
    await keepAwake();
  } finally {
    busy = false;
    updateButtons();
  }
}

/** Starts the parts of the programme that begin soon. */
function spawnDue(audio) {
  const p = programme;
  const ahead = document.hidden ? 130 : 12;
  while (p.next < p.plan.parts.length) {
    const part = p.plan.parts[p.next];
    const first = p.next === p.at.part;
    const begin = audioOf(p.anchor, part.kind === "touch" ? (part.intro?.[0]?.time ?? part.start) : part.start);
    if (!first && begin - ahead > audio) return;
    const index = p.next;
    p.next += 1;
    if (part.kind === "strikes") {
      const from = first ? p.at.from : 0;
      const times = part.times.slice(from).map((ms) => audioOf(p.anchor, ms));
      const source = new Strikes(times, part.bell, part.n);
      const run = makeRun({ kind: "strikes", touch: source.touch, source, intro: [], from, total: part.times.length, label: "Midnight", detail: "The tenor strikes twelve" });
      els.year.textContent = "";
      run.year = new Date(midnightAfter(p.plan.midnight - 3_600_000)).getFullYear();
    } else {
      const from = first ? p.at.from : 0;
      const start = audioOf(p.anchor, part.start + from * part.pull);
      const source = new Pacer(part.touch, { start, pull: part.pull / 1000, from });
      const intro = from === 0 ? part.intro.map(({ time, text }) => ({ time: audioOf(p.anchor, time), text })) : [];
      const detail = index === 0 ? "Plain Bob Minor, half-muffled" : "Cambridge Surprise Minor, then Plain Bob Minor";
      makeRun({ kind: "touch", touch: part.touch, source, intro, from, label: part.label, detail });
    }
  }
}

async function joinEve() {
  const planned = eve.plan;
  await startProgramme((wall) => {
    const at = join(planned, wall, LEAD_MS);
    return at ? { plan: planned, at } : null;
  }, { real: true });
}

/* wiring */

function change(mutate, { stop = true } = {}) {
  if (stop && running()) stopAll();
  mutate();
  refresh();
}

function connect() {
  els.method.addEventListener("change", () => change(() => {
    state.method = els.method.value;
    if (state.method !== "own" && !EXTENTS[state.method]) state.extent = false;
    state.bell = Math.min(state.bell, address.bellsOf(state));
  }));
  for (const radio of lengthRadios) {
    radio.addEventListener("change", () => change(() => { state.extent = radio.value === "extent"; }));
  }
  els["own-bells"].addEventListener("change", () => change(() => {
    state.bells = Math.max(3, Math.min(8, Math.round(Number(els["own-bells"].value) || 6)));
  }));
  els["own-notation"].addEventListener("input", () => change(() => { state.notation = els["own-notation"].value; }));
  els.speed.addEventListener("input", () => {
    state.pull = Number(els.speed.value);
    showSpeed();
    for (const run of runs) if (run.kind === "touch" && !programme) run.source.speed(state.pull);
    remember();
  });
  els.follow.addEventListener("change", (event) => {
    if (handOn()) stopAll();
    state.bell = Number(event.target.value);
    showFollowed();
    remember();
  });
  els.hand.addEventListener("change", () => {
    if (running()) stopAll();
  });
  els.ring.addEventListener("click", () => {
    if (busy) return;
    if (running()) stopAll();
    else ring();
  });
  els.sound.addEventListener("click", () => {
    const on = els.sound.getAttribute("aria-pressed") !== "true";
    els.sound.setAttribute("aria-pressed", String(on));
    els.sound.title = on ? "Turn the sound off" : "Turn the sound on";
    sounder.setOn(on);
  });
  els["eve-hear"].addEventListener("click", async () => {
    await startProgramme((wall) => hear(wall, LEAD_MS));
  });
  els["eve-wait"].addEventListener("click", async () => {
    const at = eve.plan ? where(eve.plan, wallNow()) : null;
    if (at?.state === "ringing") {
      await joinEve();
      return;
    }
    waiting = !waiting;
    if (waiting) {
      await sounder.start();
      await keepAwake();
    } else {
      releaseAwake();
    }
    eveCheck();
  });
  document.addEventListener("visibilitychange", () => {
    // the browser lets go of the wake lock when the page is hidden
    if (!document.hidden && !wakeLock && (waiting || programme || running())) keepAwake();
  });
  for (const type of ["input", "change", "click", "resize", "hashchange"]) window.addEventListener(type, () => stir());
  window.addEventListener("hashchange", () => {
    const next = address.parse(location.hash);
    if (address.format(next) === address.format(state)) return;
    if (running()) stopAll();
    state = next;
    refresh({ fresh: true });
  });

  // the rope of the bell that the visitor rings
  document.addEventListener("keydown", (event) => {
    if (event.code !== "Space" || !handOn()) return;
    const target = event.target;
    if (target instanceof HTMLTextAreaElement || (target instanceof HTMLInputElement && target.type !== "checkbox" && target.type !== "range" && target.type !== "radio")) return;
    event.preventDefault();
    if (!event.repeat) take("space", event.timeStamp);
  });
  document.addEventListener("keyup", (event) => {
    if (event.code !== "Space") return;
    if (grip === "space" || handOn()) event.preventDefault();
    letGo("space", event.timeStamp);
  });
  // a key that comes up while another window has the keyboard is never heard of
  window.addEventListener("blur", () => {
    if (grip !== "space") return;
    grip = null;
    els.pull.classList.remove("down");
    handRun()?.ringer.drop();
  });
  const onRope = (event) => {
    const x = event.clientX - els.chamber.getBoundingClientRect().left;
    return Math.abs(x - chamber.ropes[state.bell - 1]) < 30;
  };
  for (const [el, hit] of [[els.pull, () => true], [els.chamber, onRope]]) {
    el.addEventListener("pointerdown", (event) => {
      if (event.button !== 0 || !handOn() || !hit(event)) return;
      event.preventDefault();
      try {
        // the hand may move off while it holds
        el.setPointerCapture(event.pointerId);
      } catch {
        // the pointer is gone already
      }
      take(event.pointerId, event.timeStamp);
    });
    for (const type of ["pointerup", "pointercancel"]) {
      el.addEventListener(type, (event) => letGo(event.pointerId, event.timeStamp));
    }
    // a long press asks for a menu on a phone
    el.addEventListener("contextmenu", (event) => {
      if (handOn()) event.preventDefault();
    });
  }
}

fillMethods();
drawExample();
refresh({ fresh: true });
connect();
els.sound.setAttribute("aria-pressed", "true");
setInterval(housekeeping, 250);
housekeeping();
requestAnimationFrame(frame);
window.bells = { state: () => state, runs: () => runs, wallNow, sounder, chamber };
