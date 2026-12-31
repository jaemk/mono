// The page: wires the meadow, the tray, the settings, the field notes, and sound together.

import { KINDS, kindById, SOURCES, ESTIMATES } from "./species.js";
import { World } from "./world.js";
import { Scene, SHARPNESS } from "./scene.js";
import { Pace } from "./pace.js";
import { drawStrip, drawChoice, drawLine, PAST } from "./strip.js";
import { flashTrain } from "./flight.js";
import { answerWindow, MAX_HOLD } from "./answer.js";
import { dayOfYear, dateOfDay, daysInYear, clockText, inFlyingSeason, warmEnough, nextStart, laterStart, seasonWeight } from "./evening.js";
import { mulberry32 } from "./random.js";
import { tonight, PLACE, usualTemp, dateInRhodeIsland } from "./tonight.js";
import { loadNotes, mark, markEaten } from "./notes.js";
import { Crickets } from "./sound.js";
import * as words from "./words.js";

const params = new URLSearchParams(location.search);
const $ = (id) => document.getElementById(id);
const manual = params.has("manual");
const reduced = matchMedia("(prefers-reduced-motion: reduce)").matches;

function clock() {
  const raw = params.get("now");
  if (raw) {
    const ms = /^\d+$/.test(raw) ? Number(raw) : Date.parse(raw);
    if (Number.isFinite(ms)) return ms;
  }
  return Date.now();
}
const nowMs = clock();
const year = dateInRhodeIsland(new Date(nowMs)).y;

const storage = (() => {
  try {
    return window.localStorage;
  } catch {
    return { getItem: () => null, setItem: () => {} };
  }
})();
const notes = loadNotes(storage);

function opening() {
  const [m, d] = (params.get("date") || "6-28").split("-").map(Number);
  return {
    y: year,
    m: m || 6,
    d: d || 28,
    minutes: params.has("minutes") ? Number(params.get("minutes")) : 15,
    tempF: params.has("temp") ? Number(params.get("temp")) : 72,
  };
}

const world = new World({ seed: Number(params.get("seed")) || 1, evening: opening(), reduced });
const canvas = $("meadow");
const scene = new Scene(canvas, world, { reduced });
const crickets = new Crickets();

const el = {
  tray: $("tray"),
  line: $("line"),
  dontKnow: $("dontknow"),
  fliers: $("fliers"),
  nextRow: $("next-row"),
  next: $("next"),
  stripWrap: $("strip-wrap"),
  strip: $("strip"),
  result: $("result"),
  choices: $("choices"),
  answerRow: $("answer-row"),
  answer: $("answer"),
  feedback: $("feedback"),
  landedRow: $("landed-row"),
  settings: $("settings"),
  evening: $("evening"),
  eveningText: $("evening-text"),
  announce: $("announce"),
};

// ---------------------------------------------------------------- state

/** What is followed: `{ id, kindId, named, picked, ended }`; `ended` is `landed` or `eaten`. */
let follow = null;
let tonightInfo = null;
const called = {};
let trains = { key: "", from: 0, list: new Map() };

const evening = () => world.evening;
const tempF = () => world.evening.tempF;

function say(text) {
  if (follow && !follow.named) showResult(text);
  else el.feedback.textContent = text;
}

function announce(text) {
  el.announce.textContent = "";
  setTimeout(() => (el.announce.textContent = text), 30);
}

// ---------------------------------------------------------------- following

function startFollow(id) {
  const male = world.follow(id);
  if (!male) return;
  follow = { id, kindId: male.kind.id, named: false, picked: new Set(), ended: null, top: null, right: "", pressed: false };
  announce(words.followedText(male.interval));
  el.result.hidden = true;
  render();
}

function stopFollow() {
  world.goOn();
  follow = null;
  render();
}

function choose(kindId) {
  const male = world.male;
  if (!follow || !male) return;
  const actual = male.kind;
  const guess = kindById(kindId);
  follow.picked.add(kindId);
  const fromChoices = el.choices.contains(document.activeElement) || document.activeElement === el.dontKnow;
  if (kindId === actual.id) {
    follow.named = true;
    follow.right = words.rightText(actual, world.flying(), tempF());
    mark(notes, storage, actual.id, "named");
    render();
    el.feedback.textContent = "";
    if (fromChoices && !el.answerRow.hidden) el.answer.focus();
    announce(`${el.line.textContent} ${el.result.textContent}`);
    return;
  }
  follow.top = words.wrongLine(actual, guess, tempF());
  render();
}

/** The text above the strip, for what a press said before he is named, and after he is. */
function showResult(text) {
  el.result.hidden = text === "";
  el.result.textContent = text;
}

function dontKnow() {
  const male = world.male;
  if (!male || !follow) return;
  follow.top = words.hintText(male.kind);
  render();
}

// ---------------------------------------------------------------- tray

const flyingKinds = () => {
  const out = world.flying();
  const male = world.male;
  if (male && !out.includes(male.kind)) out.push(male.kind);
  return KINDS.filter((kind) => out.includes(kind));
};

function trainFor(kind) {
  const key = `${Math.round(tempF())}`;
  const t = world.time;
  if (trains.key !== key || t > trains.from + 3000 || t < trains.from) {
    trains = { key, from: Math.floor(t), list: new Map() };
  }
  if (!trains.list.has(kind.id)) {
    const rng = mulberry32(KINDS.indexOf(kind) + 3);
    trains.list.set(kind.id, flashTrain(kind, tempF(), { rng, from: trains.from - 20, to: trains.from + 3600 }));
  }
  return trains.list.get(kind.id);
}

function button(text, className, onClick) {
  const b = document.createElement("button");
  b.type = "button";
  b.className = className;
  b.textContent = text;
  b.addEventListener("click", onClick);
  return b;
}

function setEvening(patch) {
  world.setEvening(patch);
  syncSky();
  crickets.setTemp(tempF());
  render();
  updateEveningText(true);
}

/** What the winter text and the snow go by: tonight's reading, or what is usual for the month. */
function winterAir(e) {
  const known = tonightInfo && tonightInfo.m === e.m && tonightInfo.d === e.d && tonightInfo.tempF === e.tempF;
  return { usual: known ? tonightInfo.usual : true, tempF: known && !tonightInfo.usual ? e.tempF : usualTemp(e.m), tonight: Boolean(tonightInfo && tonightInfo.m === e.m && tonightInfo.d === e.d) };
}

function syncSky() {
  const e = evening();
  const winter = !inFlyingSeason(e.y, e.m, e.d);
  scene.setSky({ winter: winter && winterAir(e).tempF <= 32, cloudy: Boolean(tonightInfo && tonightInfo.cloudy) });
}

function renderWatch() {
  const e = evening();
  el.fliers.replaceChildren();
  el.next.hidden = true;
  let action = null;
  if (!inFlyingSeason(e.y, e.m, e.d)) {
    const air = winterAir(e);
    el.line.textContent = words.winterText({ place: PLACE, tempF: air.tempF, usual: air.usual, month: e.m, tonight: air.tonight });
    action = ["Show me June", () => setEvening({ m: 6, d: 28, minutes: 15, tempF: 72 })];
  } else if (!warmEnough(e.tempF)) {
    el.line.textContent = words.COLD_LINE;
    action = ["Make it warmer", () => setEvening({ tempF: 68 })];
  } else if (world.flying().length === 0) {
    const next = nextStart(e);
    el.line.textContent = words.noneText(next && { kind: next.kind, from: next.from }, e.minutes);
    action = next ? ["Go there", () => setEvening({ minutes: next.from + 1 })] : ["Earlier", () => setEvening({ minutes: 15 })];
  } else {
    el.line.textContent = words.FIRST_LINE;
    for (const kind of world.flying()) {
      el.fliers.append(button(`Follow ${words.withArticle(kind.name)}`, "", () => followKind(kind)));
    }
  }
  if (action) {
    el.next.textContent = action[0];
    el.next.onclick = action[1];
    el.next.hidden = false;
  }
  el.nextRow.hidden = !action;
}

function followKind(kind) {
  const here = [...world.males.values()].filter((m) => m.kind === kind && world.visible(m) && m.state !== "eaten");
  const male = here.find((m) => m.light(world.time) > 0) || here[0];
  if (male) startFollow(male.id);
  else announce(`No ${kind.name} is on the screen. Move the view with the arrow keys.`);
}

/** The list of kinds to choose from. The same kinds keep their buttons, and so the focus. */
function renderChoices() {
  const kinds = flyingKinds();
  const key = kinds.map((kind) => kind.id).join();
  el.choices.style.setProperty("--cols", String(kinds.length <= 4 ? kinds.length : 3));
  if (el.choices.dataset.key === key && el.choices.children.length === kinds.length) {
    for (const b of el.choices.querySelectorAll(".choice[data-kind]")) b.classList.toggle("picked", follow.picked.has(b.dataset.kind));
    return;
  }
  const active = document.activeElement;
  const had = el.choices.contains(active) ? active.dataset.kind : null;
  el.choices.dataset.key = key;
  el.choices.replaceChildren();
  for (const kind of kinds) {
    const li = document.createElement("li");
    const b = document.createElement("button");
    b.type = "button";
    b.className = `choice${follow.picked.has(kind.id) ? " picked" : ""}`;
    b.dataset.kind = kind.id;
    const title = document.createElement("b");
    title.textContent = words.titleOf(kind);
    const strip = document.createElement("canvas");
    strip.setAttribute("aria-hidden", "true");
    const about = document.createElement("span");
    about.textContent = words.describe(kind, tempF());
    b.append(title, strip, about);
    b.addEventListener("click", () => choose(kind.id));
    li.append(b);
    el.choices.append(li);
  }
  if (had) (el.choices.querySelector(`.choice[data-kind="${had}"]`) || el.dontKnow).focus();
}

function renderFollowed() {
  const male = world.male;
  el.nextRow.hidden = true;
  el.fliers.replaceChildren();
  el.stripWrap.hidden = false;
  el.landedRow.hidden = true;
  el.dontKnow.hidden = true;
  el.choices.hidden = follow.named || follow.ended !== null;
  el.answerRow.hidden = !follow.named || follow.ended !== null;
  if (follow.ended) el.stripWrap.hidden = true;
  if (follow.ended === "landed") {
    el.line.textContent = words.landedText(male.kind, tempF());
    showResult("");
    el.result.hidden = true;
    el.landedRow.replaceChildren(button("Follow another one", "solid", stopFollow), button("Keep this picture", "plain", keepPicture));
    el.landedRow.hidden = false;
    return;
  }
  if (follow.ended === "eaten") {
    el.line.textContent = notes.eaten && !follow.first ? words.EATEN : words.FIRST_EATEN;
    el.result.hidden = true;
    el.landedRow.replaceChildren(button("Follow another one", "solid", stopFollow));
    el.landedRow.hidden = false;
    return;
  }
  if (!follow.named) {
    // after a wrong choice or `I don't know` the top line says what is different
    el.line.textContent = follow.top || words.FOLLOW_LINE;
    el.dontKnow.hidden = false;
    renderChoices();
  } else if (follow.pressed) {
    el.line.textContent = words.ANSWER_LINE;
    showResult("");
  } else {
    el.line.textContent = follow.right;
    showResult(words.thenText(male.kind, tempF()));
  }
}

function render(keepScroll = false) {
  if (!follow) {
    el.dontKnow.hidden = true;
    el.stripWrap.hidden = true;
    el.choices.hidden = true;
    el.answerRow.hidden = true;
    el.landedRow.hidden = true;
    el.result.hidden = true;
    renderWatch();
  } else {
    renderFollowed();
  }
  if (!keepScroll) el.tray.scrollTop = 0;
  layoutTray();
}

function drawTray() {
  const male = world.male;
  if (!follow || !male || el.stripWrap.hidden) return;
  const kind = male.kind;
  const t = world.time;
  let markWindow = null;
  if (follow.named && !follow.ended) {
    const w = answerWindow(kind, tempF(), male.flashEnd);
    // the first three answers of each kind say what the mark is
    if (w && w.to > t - 1) markWindow = { from: w.from, to: w.to, label: (called[kind.id] || 0) < 3 ? "answer here" : "" };
  }
  drawStrip(el.strip, { now: t, pulses: male.pulsesSince(t - PAST - 1), color: kind.color, presses: world.recentPresses(PAST + 1), mark: markWindow, named: follow.named });
  if (!el.choices.hidden) {
    for (const b of el.choices.querySelectorAll(".choice[data-kind]")) {
      const k = kindById(b.dataset.kind);
      const pulses = trainFor(k).filter((p) => p.at + p.dur >= t - PAST - 1 && p.at <= t + 1);
      drawChoice(b.querySelector("canvas"), { now: t, pulses, color: k.color });
    }
  }
}

/** Tells the camera where the tray begins, so the light and the followed firefly stay above it. */
function layoutTray() {
  const box = el.tray.getBoundingClientRect();
  const side = box.left > innerWidth * 0.4 && innerHeight < 521 && innerWidth > innerHeight;
  const cam = world.cam;
  cam.safeBottom = side ? innerHeight : Math.min(innerHeight, box.top);
  cam.safeRight = side ? box.left : innerWidth;
  cam.covered = !side && box.width > innerWidth * 0.85;
  cam.safeTop = $("top").getBoundingClientRect().bottom;
  el.tray.classList.toggle("more", el.tray.scrollHeight > el.tray.clientHeight + 2 && el.tray.scrollTop + el.tray.clientHeight < el.tray.scrollHeight - 2);
  scene.visitorShown = Boolean(follow && follow.named);
  scene.showLabel = !Object.values(notes.kinds).some((one) => one.called);
}

// ---------------------------------------------------------------- events

function handle(ev) {
  switch (ev.type) {
    case "seen":
      mark(notes, storage, ev.kind, "seen");
      break;
    case "press": {
      if (!follow || ev.id !== follow.id) break;
      const kind = kindById(ev.kind);
      if (ev.verdict === "right") called[ev.kind] = (called[ev.kind] || 0) + 1;
      if (follow.named && !follow.pressed && !follow.ended) {
        // the first press: the long text goes, and the line says what to do
        follow.pressed = true;
        el.line.textContent = words.ANSWER_LINE;
        showResult("");
        layoutTray();
      }
      follow.last = words.pressText(ev, kind, tempF());
      say(follow.last);
      announce(follow.last);
      break;
    }
    case "held": {
      if (!follow || ev.kind !== follow.kindId) break;
      const text = words.lengthText(ev.length, kindById(ev.kind), tempF());
      if (text && follow.last) {
        say(`${follow.last} ${text}`);
        announce(text);
      }
      break;
    }
    case "flew-on":
      if (follow && ev.id === follow.id && !follow.ended) {
        say(words.FLY_ON);
        announce(words.FLY_ON);
      }
      break;
    case "landed":
      if (follow && ev.id === follow.id) {
        const inTray = el.tray.contains(document.activeElement);
        follow.ended = "landed";
        mark(notes, storage, ev.kind, "called");
        render();
        if (inTray) el.landedRow.querySelector("button").focus();
        announce(el.line.textContent);
      }
      break;
    case "eaten":
      if (follow && ev.id === follow.id) {
        const inTray = el.tray.contains(document.activeElement);
        follow.ended = "eaten";
        follow.first = markEaten(notes, storage);
        render();
        if (inTray) el.landedRow.querySelector("button").focus();
        announce(el.line.textContent);
      }
      break;
    case "unfollow":
      if (follow && !world.followed) {
        follow = null;
        render();
      }
      break;
    default:
  }
}

const STEP = 1 / 30;
function advance(seconds) {
  let left = seconds;
  while (left > 1e-9) {
    const dt = Math.min(STEP, left);
    left -= dt;
    if (keys.size) world.pan(((keys.has("ArrowRight") ? 1 : 0) - (keys.has("ArrowLeft") ? 1 : 0)) * 5 * dt);
    world.step(dt);
    for (const ev of world.takeEvents()) handle(ev);
  }
  checkRoster();
  updateEveningText(false);
}

let roster = "";
function checkRoster() {
  const e = evening();
  const key = `${world.flying().map((k) => k.id)}|${warmEnough(e.tempF)}|${follow ? follow.id : ""}`;
  if (key !== roster) {
    roster = key;
    if (!follow || !follow.named) render(true);
  }
}

// ---------------------------------------------------------------- the evening line and settings

let eveningShown = "";
function updateEveningText(force) {
  const e = evening();
  const date = `${words.dateText(e.m, e.d)}, ${Math.round(e.tempF)} F`;
  const time = words.minutesText(e.minutes);
  const text = `${date}\n${time}`;
  if (text === eveningShown && !force) return;
  eveningShown = text;
  $("evening-date").textContent = date;
  $("evening-time").textContent = time;
  if (!el.settings.hidden) syncSettings();
}

const sliders = { day: $("day"), minutes: $("minutes"), temp: $("temp") };
let dragging = null;

function syncSettings() {
  const e = evening();
  if (dragging !== "day") sliders.day.value = dayOfYear(e.y, e.m, e.d);
  if (dragging !== "minutes") sliders.minutes.value = Math.round(e.minutes);
  if (dragging !== "temp") sliders.temp.value = Math.round(e.tempF);
  $("day-out").textContent = words.dateText(e.m, e.d);
  $("minutes-out").textContent = words.minutesText(e.minutes);
  $("temp-out").textContent = `${Math.round(e.tempF)} F`;
  $("clock-note").textContent = `${clockText(e.y, e.m, e.d, e.minutes)} on the clock there`;
  const later = laterStart(e);
  $("later").hidden = !later;
  if (later) $("later-text").textContent = words.laterText(later);
  drawFlying(e);
  drawSeason();
}

/** `Flying on June 28: big dippers, ...` with a dot in the color of each kind, or that none fly. */
function drawFlying(e) {
  const box = $("flying");
  const kinds = KINDS.filter((kind) => seasonWeight(kind, e.y, e.m, e.d) > 0);
  box.replaceChildren();
  if (kinds.length === 0) {
    box.textContent = words.NONE_ON_DATE;
    return;
  }
  box.append(`Flying on ${words.dateText(e.m, e.d)}: `);
  kinds.forEach((kind, i) => {
    const dot = document.createElement("span");
    dot.className = "dot";
    dot.style.background = kind.color;
    const left = kinds.length - 1 - i;
    // a dot stays on the line of its name
    const one = document.createElement("span");
    one.className = "one";
    one.append(dot, words.plural(kind), left === 0 ? "." : left === 1 && kinds.length === 2 ? "" : ",");
    box.append(one, left === 0 ? "" : left === 1 ? " and " : " ");
  });
}

function drawSeason() {
  const c = $("season");
  const dpr = Math.min(2, devicePixelRatio || 1);
  const w = c.clientWidth;
  const h = c.clientHeight;
  if (!w) return;
  c.width = Math.round(w * dpr);
  c.height = Math.round(h * dpr);
  const g = c.getContext("2d");
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  const e = evening();
  const days = daysInYear(e.y);
  const bars = h - 16;
  const row = bars / KINDS.length;
  g.font = '12px Rosario, serif';
  g.fillStyle = "#B3B8CC";
  g.textBaseline = "alphabetic";
  for (let month = 1; month <= 12; month++) {
    const at = ((dayOfYear(e.y, month, 1) - 1) / days) * w;
    g.textAlign = "left";
    g.fillText(words.MONTHS[month - 1].slice(0, 1), at + 2, h - 3);
    g.fillRect(at, bars, 1, 4);
  }
  // Each day is a rectangle from one whole pixel to the next, so none overlaps or leaves a gap
  // between it and its neighbor, and the bars have no fine stripes. Rows are whole pixels too.
  const whole = (x) => Math.round(x * dpr) / dpr;
  const edge = (n) => whole(((n - 1) / days) * w);
  const tops = Array.from({ length: KINDS.length + 1 }, (_, i) => whole(i * row));
  for (let i = 0; i < KINDS.length; i++) {
    g.fillStyle = KINDS[i].color;
    for (let n = 1; n <= days; n++) {
      const date = dateOfDay(e.y, n);
      const weight = seasonWeight(KINDS[i], date.y, date.m, date.d);
      if (weight === 0) continue;
      g.globalAlpha = 0.3 + 0.7 * weight;
      g.fillRect(edge(n), tops[i] + 1, edge(n + 1) - edge(n), Math.max(1, tops[i + 1] - tops[i] - 2));
    }
  }
  g.globalAlpha = 1;
  g.fillStyle = "#EFE9D8";
  g.fillRect(((dayOfYear(e.y, e.m, e.d) - 0.5) / days) * w - 1, 0, 2, bars);
}

function openSettings(open) {
  el.settings.hidden = !open;
  el.evening.setAttribute("aria-expanded", String(open));
  if (open) syncSettings();
}

el.evening.addEventListener("click", () => openSettings(el.settings.hidden));

for (const [name, slider] of Object.entries(sliders)) {
  slider.addEventListener("input", () => {
    dragging = name;
    const value = Number(slider.value);
    if (name === "day") {
      const date = dateOfDay(evening().y, value);
      const e = evening();
      const wasIn = inFlyingSeason(e.y, e.m, e.d);
      const isIn = inFlyingSeason(e.y, date.m, date.d);
      tonightInfo = null;
      // a new date has the temperature that is usual for its month; coming back into the season, 72 F
      setEvening({ m: date.m, d: date.d, tempF: !wasIn && isIn ? 72 : usualTemp(date.m) });
    } else if (name === "minutes") setEvening({ minutes: value });
    else setEvening({ tempF: value });
    syncSettings();
  });
  slider.addEventListener("change", () => (dragging = null));
  slider.addEventListener("blur", () => (dragging = null));
}

$("later").addEventListener("click", () => {
  const later = laterStart(evening());
  if (later) setEvening({ minutes: later.to });
});

$("tonight").addEventListener("click", async () => {
  $("tonight-note").textContent = "Asking tidepool.";
  const info = await tonight(new Date(nowMs), (url) =>
    fetch(url).then((r) => {
      if (!r.ok) throw new Error(String(r.status));
      return r.json();
    }),
  );
  tonightInfo = info;
  const inSeason = inFlyingSeason(info.y, info.m, info.d);
  setEvening({ y: info.y, m: info.m, d: info.d, minutes: 15, tempF: info.tempF });
  $("tonight-note").textContent = inSeason ? words.tonightText({ place: PLACE, tempF: info.tempF, sky: info.sky, usual: info.usual, month: info.m }) : "";
  announce(inSeason ? $("tonight-note").textContent : el.line.textContent);
});

// ---------------------------------------------------------------- the field notes

function openNotes(open) {
  const box = $("notes");
  box.hidden = !open;
  for (const id of ["meadow", "top", "tray", "settings"]) $(id).inert = open;
  if (!open) {
    $("notes-open").focus();
    return;
  }
  const body = $("notes-body");
  body.replaceChildren();
  for (const kind of KINDS) {
    const section = document.createElement("article");
    section.className = "kind";
    const h = document.createElement("h3");
    h.append(`${words.titleOf(kind)} `);
    const sci = document.createElement("i");
    sci.textContent = kind.sci;
    h.append(sci);
    const draw = document.createElement("canvas");
    draw.setAttribute("role", "img");
    draw.setAttribute("aria-label", `The path and flashes of a ${kind.name}`);
    // what the visitor has done with this kind, in one short text at the right of the name
    const done = notes.kinds[kind.id];
    const state = document.createElement("span");
    state.className = `marks${done.seen ? " yes" : ""}`;
    state.textContent = words.notesState(done);
    const head = document.createElement("div");
    head.className = "kind-head";
    head.append(h, state);
    section.append(head, draw);
    for (const [text, cls] of [[kind.notes, ""], [kind.measured, "small"], [kind.status, "small"]]) {
      if (!text) continue;
      const p = document.createElement("p");
      p.className = cls;
      p.textContent = text;
      section.append(p);
    }
    body.append(section);
  }
  const help = document.createElement("section");
  const hh = document.createElement("h4");
  hh.textContent = "What helps them";
  const hp = document.createElement("p");
  hp.className = "help";
  hp.textContent =
    "Real fireflies do better with the lights out at night, with long grass, and with the leaves left where they fall. A flashlight disturbs them, so this page is the place to try calling one over.";
  const sh = document.createElement("h4");
  sh.textContent = "Sources";
  const list = document.createElement("ul");
  for (const text of [...SOURCES, ESTIMATES]) {
    const li = document.createElement("li");
    li.textContent = text;
    list.append(li);
  }
  help.append(hh, hp, sh, list);
  body.append(help);
  for (const [i, kind] of KINDS.entries()) drawLine(body.querySelectorAll(".kind canvas")[i], kind, tempF());
  $("notes-close").focus();
}

$("notes-open").addEventListener("click", () => openNotes(true));
$("notes-close").addEventListener("click", () => openNotes(false));

// ---------------------------------------------------------------- sound

$("sound").addEventListener("click", () => {
  const on = $("sound").getAttribute("aria-pressed") !== "true";
  crickets.set(on, tempF());
  $("sound").setAttribute("aria-pressed", String(crickets.on));
});
el.dontKnow.addEventListener("click", dontKnow);

// ---------------------------------------------------------------- the light: pointer, keys, button

function press() {
  world.lightOn();
  el.answer.classList.add("on");
  for (const ev of world.takeEvents()) handle(ev);
}
function release() {
  world.lightOff();
  el.answer.classList.remove("on");
  for (const ev of world.takeEvents()) handle(ev);
}

el.answer.addEventListener("pointerdown", (e) => {
  e.preventDefault();
  el.answer.setPointerCapture?.(e.pointerId);
  press();
});
for (const name of ["pointerup", "pointercancel", "lostpointercapture"]) el.answer.addEventListener(name, release);
el.answer.addEventListener("click", (e) => {
  if (e.detail === 0 && !keyPressed) {
    press();
    setTimeout(release, 300);
  }
});

let keyPressed = false;
const keys = new Set();
addEventListener("keydown", (e) => {
  if (e.key === "Escape") {
    if (!$("notes").hidden) openNotes(false);
    else if (!el.settings.hidden) {
      openSettings(false);
      el.evening.focus();
    }
    return;
  }
  if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
    if (e.target instanceof HTMLInputElement) return;
    keys.add(e.key);
    e.preventDefault();
    return;
  }
  if (e.key === " " || e.code === "Space") {
    const t = e.target;
    const other = (t instanceof HTMLButtonElement && t !== el.answer) || t instanceof HTMLInputElement;
    if (other || !$("notes").hidden) return;
    e.preventDefault();
    if (!e.repeat && !keyPressed) {
      keyPressed = true;
      press();
    }
  }
});
addEventListener("keyup", (e) => {
  keys.delete(e.key);
  if ((e.key === " " || e.code === "Space") && keyPressed) {
    e.preventDefault();
    keyPressed = false;
    release();
  }
});
addEventListener("blur", () => {
  keys.clear();
  if (keyPressed) {
    keyPressed = false;
    release();
  }
});

let touch = null;
canvas.addEventListener("pointerdown", (e) => {
  canvas.setPointerCapture(e.pointerId);
  touch = { id: e.pointerId, x: e.clientX, y: e.clientY, moved: false, held: false };
  // Once he has an answer, the meadow is only for the light: another firefly cannot be picked
  // until he has landed or gone.
  const busy = world.male && world.male.answers > 0 && !(follow && follow.ended);
  if (!(follow && follow.ended) && !busy) {
    const male = world.pickAt(e.clientX, e.clientY);
    if (male && male.id !== (follow && follow.id)) {
      startFollow(male.id);
      return;
    }
  }
  // After he is named a press on the grass is the light, at once. Before, it is for picking and
  // moving the view.
  if (follow && follow.named) {
    touch.held = true;
    press();
  }
});
canvas.addEventListener("pointermove", (e) => {
  if (!touch || e.pointerId !== touch.id) return;
  const dx = e.clientX - touch.x;
  if (!touch.moved && Math.hypot(dx, e.clientY - touch.y) > 8 && !touch.held) touch.moved = true;
  if (touch.moved) {
    world.pan((-dx / (world.cam.h * 1.05)) * 6);
    touch.x = e.clientX;
    touch.y = e.clientY;
  }
});
function lift(e) {
  if (!touch || e.pointerId !== touch.id) return;
  if (touch.held) release();
  touch = null;
}
canvas.addEventListener("pointerup", lift);
canvas.addEventListener("pointercancel", lift);

// ---------------------------------------------------------------- the picture

function keepPicture() {
  if (!world.picture) return;
  const male = world.male;
  const caption = `${words.titleOf(male.kind)}, ${words.eveningLine(evening())}`;
  const out = scene.snapshot(caption);
  out.toBlob((blob) => {
    if (!blob) return;
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `fireflies-${male.kind.id}.png`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 4000);
  });
}

// ---------------------------------------------------------------- loop

let last = 0;
let running = !manual;
let raf = 0;
let inView = true;
const pace = new Pace(SHARPNESS.length);

function draw() {
  scene.draw(world.time);
  drawTray();
}

function frame(ts) {
  raf = 0;
  if (!running) return;
  const passed = last ? ts - last : 0;
  const dt = Math.min(0.1, passed / 1000);
  last = ts;
  const level = pace.frame(passed);
  if (level !== null) {
    scene.level = level;
    scene.resize(innerWidth, innerHeight, devicePixelRatio);
  }
  advance(dt);
  draw();
  raf = requestAnimationFrame(frame);
}

function setRunning(on) {
  on = on && !manual;
  if (on === running && (!on || raf)) return;
  running = on;
  last = 0;
  if (on && !raf) raf = requestAnimationFrame(frame);
}

document.addEventListener("visibilitychange", () => setRunning(!document.hidden && inView));
if ("IntersectionObserver" in window) {
  new IntersectionObserver((entries) => {
    inView = entries[entries.length - 1].isIntersecting;
    setRunning(!document.hidden && inView);
  }).observe(canvas);
}

function resize() {
  scene.resize(innerWidth, innerHeight, devicePixelRatio);
  layoutTray();
  if (!el.settings.hidden) drawSeason();
  draw();
}
addEventListener("resize", resize);
if ("ResizeObserver" in window) new ResizeObserver(layoutTray).observe(el.tray);
el.tray.addEventListener("scroll", layoutTray);

// ---------------------------------------------------------------- start

syncSky();
render();
updateEveningText(true);
resize();
document.fonts?.ready.then(draw);
if (!manual) raf = requestAnimationFrame(frame);

/** For the browser tests: steps the world by hand with `?manual`. */
window.fireflies = {
  world,
  scene,
  advance,
  draw,
  get follow() {
    return follow;
  },
  press,
  release,
  setEvening,
  MAX_HOLD,
};
