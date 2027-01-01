// The page: the time that is shown, the scene, the charts, the controls, and the words.

import { MINUTE, boardFish, createCounter, result } from "./count.js";
import { MAX_WAITING, atLadder, hourAt, inPondAt, waitingAt, wentUp } from "./fish.js";
import { AREA, busiestDay, busiestHour, firstFish, hourData, hourTemp, hourly, makeInputs, marks, perDay, simulate, yearCount } from "./run.js";
import { H, createScene, high } from "./scene.js";
import {
  WHO_TEXT,
  dayNumber,
  dayOf,
  dayOfYear,
  iced,
  localParts,
  localToMs,
  monthDay,
  sun,
  trees,
  who as whoIsThere,
  yearOfDay,
} from "./season.js";
import { about, age, clock, fahrenheit, herringLine, line, number, when } from "./words.js";
import { createCountChart, createYearChart } from "./year.js";

const $ = (id) => document.getElementById(id);
const HOUR = 3_600_000;
const reduced = matchMedia("(prefers-reduced-motion: reduce)").matches;
const now = () => Date.now();
/** At the present, a row older than this has no weather in the scene. */
const WEATHER_FRESH = 3 * 3600_000;
/** The page asks for the next hour from this long before the last one it has ends. */
const ASK_BEFORE = MINUTE;
/** After a failure, or an answer with nothing newer, it waits this long. */
const RETRY_AFTER = 5 * MINUTE;
/** The server answers within this, or the request is given up. */
const REQUEST_LIMIT = 10_000;
/** The first year with rows, and how long before a year ends the next year's rows are asked for (rows are written up to 8 minutes before their hour). */
const FIRST_YEAR = 2026;
const NEXT_YEAR_MINUTES = 3;

const TEXTS = {
  herring: "A river herring, an alewife or a blueback, 10 to 12 inches long. Each one on the ladder stands for one fish of the run.",
  ladder: "A fish ladder: a sloping channel with plates inside it that slow the water so that fish can swim up.",
  ramp: "A wet, rough ramp for young eels, which come from the sea too but need a slower way up than herring.",
  board: "A white board across the top of the ladder. The fish cross it one by one and people count them. Press Count them yourself to try.",
  heron: "A great blue heron. It stands in the shallow water below the ladder and catches herring that gather there.",
  osprey: "An osprey. Ospreys come back from the south around the time when the herring do, and catch them near the surface.",
  mergansers: "Hooded mergansers, small diving ducks that spend the winter on ponds here.",
  turtles: "Painted turtles. They warm themselves on logs when the sun is up.",
  eels: "Young eels, a few inches long. They climb the ramp at night.",
  mill: "The Gilbert Stuart Birthplace and Museum. The painter was born here, and the first snuff mill in the colonies stood at this dam.",
  hint: "Tap one of these in the picture, or its name, to see what it is.",
};

// ---------------------------------------------------------------------------
// What is known: the committed days, and the server's newer ones.
// ---------------------------------------------------------------------------

const known = {
  file: null,
  inputs: null,
  /** The rows of the server by hour (since 1970), and what `hourly` makes of them. */
  rows: new Map(),
  hours: null,
  /** The seconds of the newest temperature, flow, and weather. */
  latest: null,
  apiOk: false,
  askedAt: 0,
  /** The UTC years that are over and have been asked for after they ended. */
  closed: new Set(),
  /** Not before this time: set after a failure and after an answer with nothing newer. */
  notBefore: 0,
};

async function getJson(path, cache = "default") {
  const response = await fetch(path, { cache, signal: AbortSignal.timeout(REQUEST_LIMIT) });
  if (!response.ok) throw new Error(`${path}: ${response.status}`);
  return response.json();
}

const utcYearStart = (year) => Date.UTC(year, 0, 1);

/** The years (UTC) to ask for: 2026 to the present, the next in the last minutes of a year. A year that is over is asked for once. */
function yearsToAsk() {
  const t = now();
  const last = new Date(t + NEXT_YEAR_MINUTES * MINUTE).getUTCFullYear();
  const years = [];
  for (let y = FIRST_YEAR; y <= last; y++) if (!known.closed.has(y)) years.push(y);
  return years;
}

/** The end of the last hour that has a row, in ms, or 0 when there is none. */
function knownUntil() {
  return known.hours?.last == null ? 0 : (known.hours.last + 1) * HOUR;
}

/** The path of a year's rows: all of them, or those after the last one the page has, as a row never changes. */
function hoursPath(year) {
  const end = utcYearStart(year + 1) / HOUR;
  let last = utcYearStart(year) / HOUR - 1;
  const none = last;
  for (const hour of known.rows.keys()) if (hour > last && hour < end) last = hour;
  return `api/hours/${year}${last > none ? `?after=${last}` : ""}`;
}

/** Asks the server for the hours of the years. What it had stays when there is no answer. */
async function loadHours() {
  const asked = now();
  known.askedAt = asked;
  const before = known.hours?.last ?? null;
  const years = yearsToAsk();
  const answers = await Promise.all(
    years.map(async (year) => {
      try {
        const answer = await getJson(hoursPath(year));
        if (!Array.isArray(answer?.hours)) throw new Error("no hours");
        return { year, answer };
      } catch {
        return null;
      }
    }),
  );
  let latest = known.latest ?? 0;
  for (const got of answers) {
    if (!got) continue;
    for (const row of got.answer.hours) known.rows.set(row[0], row);
    for (const sec of Object.values(got.answer.latest ?? {})) if (sec) latest = Math.max(latest, sec);
    if (now() >= utcYearStart(got.year + 1)) known.closed.add(got.year);
  }
  const ok = answers.every((got) => got !== null);
  known.hours = hourly([...known.rows.values()]);
  known.inputs = makeInputs(known.file, known.hours);
  known.latest = latest || null;
  if (ok) known.apiOk = true;
  // After a failure, or an answer with no newer hour, the next try waits.
  known.notBefore = !ok || (known.hours.last ?? null) === before ? asked + RETRY_AFTER : 0;
  springs.clear();
  return ok;
}

async function load() {
  known.file = await getJson("days.json", "no-cache");
  known.inputs = makeInputs(known.file);
  await loadHours();
}

/**
 * A page that stays open, or is looked at again, asks for what was measured in the meantime: when
 * the present is within a minute of the end of the last hour it has, or past it.
 */
async function askAgain() {
  if (document.hidden) return;
  render();
  if (loading || now() < known.notBefore || now() < knownUntil() - ASK_BEFORE) return;
  loading = true;
  try {
    await loadHours();
    refresh(true);
  } finally {
    loading = false;
  }
}

let loading = false;

// ---------------------------------------------------------------------------
// The time that is shown
// ---------------------------------------------------------------------------

const view = { base: null, setAt: 0 };
let playing = null;

function shown() {
  if (view.base === null) return now();
  const t = view.base + (now() - view.setAt);
  return Math.min(t, now());
}

const stepped = (ms) => (reduced ? Math.floor(ms / 20_000) * 20_000 : ms);

/** Puts the time in the address. Some browsers refuse when it changes very often, and the next change makes up for it. */
function address(url) {
  try {
    history.replaceState(null, "", url);
  } catch {
    // nothing to do
  }
}

function setShown(ms) {
  view.base = Math.min(ms, now());
  view.setAt = now();
  const p = localParts(view.base);
  address(`#${p.y}-${String(p.m).padStart(2, "0")}-${String(p.d).padStart(2, "0")}T${String(p.h).padStart(2, "0")}`);
  refresh(true);
}

function setNow() {
  stopPlay();
  view.base = null;
  address(location.pathname + location.search);
  refresh(true);
}

function readHash() {
  const m = /^#(\d{4})-(\d\d)-(\d\d)T(\d\d)$/.exec(location.hash);
  if (!m) return false;
  const [y, mo, d, h] = m.slice(1).map(Number);
  if (y < 2018 || mo < 1 || mo > 12 || d < 1 || d > 31 || h > 23) return false;
  const ms = localToMs(y, mo, d, h, 0);
  if (!Number.isFinite(ms) || ms > now()) return false;
  view.base = ms;
  view.setAt = now();
  return true;
}

// ---------------------------------------------------------------------------
// Springs
// ---------------------------------------------------------------------------

const springs = new Map();

function springOf(year) {
  const nowYear = localParts(now()).y;
  let hours = Infinity;
  if (year === nowYear) {
    const feb = localToMs(year, 2, 1, 0, 0);
    hours = Math.max(0, Math.floor((now() - feb) / HOUR) + 2);
  }
  const key = `${year}:${hours}`;
  if (!springs.has(key)) {
    for (const k of springs.keys()) if (k.startsWith(`${year}:`)) springs.delete(k);
    springs.set(key, simulate(known.inputs, year, yearCount(year).n, { hours }));
  }
  return springs.get(key);
}

let coming = null;
function comingStats(forYear) {
  const years = [];
  for (let y = 2018; y < forYear; y++) years.push(y);
  const key = years.join();
  if (coming?.key !== key) coming = { key, value: firstFish(known.inputs, years) };
  return coming.value;
}

// ---------------------------------------------------------------------------
// The state at a moment
// ---------------------------------------------------------------------------

function stateAt(ms, present) {
  const p = localParts(ms);
  const day = dayNumber(p.y, p.m, p.d);
  const k = Math.min(Math.max(day - known.inputs.first, 0), known.inputs.temp.length - 1);
  const meanT = known.inputs.temp[k];
  const meanQ = known.inputs.flow[k] * AREA;
  // The present and an hour with a row have what its row measured.
  const hourNo = Math.floor(ms / HOUR);
  const row = present || known.rows.has(hourNo) ? hourData(known.hours, hourNo) : null;
  const temp = row?.temp ?? hourTemp(meanT, p.h);
  const flow = row?.flow ?? meanQ;
  const spring = springOf(p.y);
  const inSpring = ms >= spring.startMs[0] && p.m <= 6 && p.m >= 2;
  const dayStart = localToMs(p.y, p.m, p.d, 0, 0);
  let up = 0;
  let upDay = 0;
  if (inSpring) {
    upDay = wentUp(spring, dayStart, ms);
    up = atLadder(spring, ms).filter((f) => f.phase === "climb").length;
  }
  const s = sun(ms);
  const hour = inSpring ? hourAt(spring, ms) : -1;
  const who = whoIsThere({ ms, temp, up: hour >= 0 ? spring.count[hour] : 0 });
  // The weather is that of the row, and at the present not older than 3 hours.
  const w = row?.weather ?? null;
  const fresh = w && (!present || now() - (known.hours.last + 1) * HOUR < WEATHER_FRESH);
  return {
    ms,
    p,
    day,
    k,
    spring: inSpring ? spring : null,
    yearSpring: spring,
    temp,
    flow,
    fl: high(flow),
    trees: trees(day - dayNumber(p.y, 1, 1) + 1),
    sun: s,
    night: 1 - Math.min(1, Math.max(0, (s.sin + 0.12) / 0.22)),
    iced: iced(known.inputs.temp, k),
    who,
    cloud: fresh ? (w.cloud ?? 0) / 100 : present ? 0.1 : 0.12,
    precip: fresh ? w.precip : null,
    sky: fresh ? w.sky : null,
    flowNow: flow,
    upDay,
    upNow: up,
    present,
  };
}

function phaseOf(st) {
  const { p } = st;
  if (p.m >= 7 && p.m <= 10) return "summer";
  const spring = st.yearSpring;
  const total = yearCount(p.y).n;
  if (p.m < 2 || p.m > 6) return "before";
  const i = Math.min(spring.hours - 1, Math.max(0, Math.floor((st.ms - spring.startMs[0]) / HOUR)));
  const gone = spring.cumCount[i];
  if (gone === 0 && waitingAt(spring, st.ms) < 1) return "before";
  if (gone >= total * 0.995 && waitingAt(spring, st.ms) < 1 && st.upDay === 0 && p.m >= 5) return "over";
  return "run";
}

function herringFor(st) {
  const phase = phaseOf(st);
  const { p } = st;
  const spring = st.yearSpring;
  const out = { present: st.present, phase };
  if (phase === "run") {
    out.waiting = waitingAt(spring, st.ms);
    out.up = st.upDay;
  } else if (phase === "over") {
    const days = perDay(spring);
    let lastDay = 0;
    days.forEach((n, i) => {
      if (n > 0) lastDay = i;
    });
    out.last = spring.startDay + lastDay;
  } else if (phase === "before") {
    if (st.present) {
      // from the springs that are over, for the one to come
      const { earliest, latest } = comingStats(p.m >= 7 ? p.y + 1 : p.y);
      out.coming = [earliest, latest];
      out.late = p.m <= 6 && dayOfYear(st.day) > dayOfYear(latest);
    } else if (p.m >= 2 && p.m <= 6) {
      const first = marks(spring, [0.01])[0.01];
      if (first > st.day) out.coming = [first, first];
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// Drawing and text
// ---------------------------------------------------------------------------

const canvas = $("scene");
const scene = createScene(canvas);
let last = { st: null, size: null };
let lastTextKey = "";
/** The scene is not drawn while it is scrolled out of sight. */
let inSight = true;

function sizeOf() {
  const rect = canvas.getBoundingClientRect();
  return { width: rect.width, height: rect.height, ratio: Math.min(window.devicePixelRatio || 1, 2) };
}

function render() {
  if (!known.inputs) return;
  const present = view.base === null;
  const ms = stepped(shown());
  const st = stateAt(ms, present);
  const size = sizeOf();
  if (!size.width) return;
  const t = reduced ? 0 : performance.now() / 1000;
  if (inSight) scene.draw({ ...st, t }, size);
  last = { st, size };
  const minute = Math.floor(ms / MINUTE);
  const key = `${minute}:${present}:${view.base}`;
  if (key !== lastTextKey) {
    lastTextKey = key;
    writeText(st);
    syncControls(st);
  }
}

function describe(st) {
  return line({ temp: st.temp, flow: st.flow, present: st.present, herring: herringLine(herringFor(st)) });
}

function writeText(st) {
  const p = st.p;
  $("line").textContent = describe(st);
  $("when").textContent = `${when({ y: p.y, m: p.m, d: p.d, h: p.h, mi: st.present ? p.mi : null })} Eastern`;
  document.title = "Herring";

  const items = [];
  if (st.spring) {
    const w = Math.round(waitingAt(st.spring, st.ms));
    if (w > MAX_WAITING) items.push(`${MAX_WAITING} of the herring that wait at the foot of the ladder are drawn.`);
    const pond = inPondAt(st.spring, st.ms);
    if (pond > 0) items.push(`In the pond above the dam: ${about(pond)} (calculated).`);
    if (st.upNow > 0) items.push(`On the ladder: ${st.upNow}.`);
  }
  items.push(`The water is ${Math.round(fahrenheit(st.temp))} F (measured at Moswansicut Stream).`);
  items.push(`The stream carries about ${flowText(st.flow)} (measured at the Chipuxet River, reduced to this stream).`);
  items.push(st.sun.sin > 0.02 ? "The sun is up." : st.sun.sin > -0.1 ? "It is dusk or dawn." : "It is night.");
  items.push(`The trees are ${st.trees.name}.`);
  if (st.iced) items.push("Ice lies on the pond.");
  // What the sentence does not say: the sky now, and the animals there.
  const facts = [];
  if (st.sky) facts.push(`The weather at Quonset: ${st.sky.toLowerCase()}.`);
  for (const [id, here] of Object.entries(st.who)) {
    if (here) facts.push(`${WHO_TEXT[id]}.`);
    document.querySelector(`#things [data-thing="${id}"]`).hidden = !here;
  }
  $("facts").textContent = facts.join(" ");
  // The rest is for screen readers: it is what the canvas shows.
  $("scene").setAttribute("aria-label", `The stream on ${$("when").textContent}, drawn from the side. ${describe(st)} ${items.concat(facts).join(" ")}`);
  writeFreshness();
}

/** The flow of the stream in words, as in "78 cubic feet a second". */
function flowText(q) {
  return `${q < 10 ? q.toFixed(1) : number(q)} cubic feet a second`;
}

function writeFreshness() {
  const el = $("freshness");
  const lastDay = known.inputs.last;
  if (!known.apiOk) {
    el.textContent = `The latest measurements could not be fetched. The page has the daily values up to ${monthDay(lastDay)}, ${yearOfDay(lastDay)}.`;
    return;
  }
  if (known.latest) {
    const sec = now() / 1000 - known.latest;
    const at = localParts(known.latest * 1000);
    el.textContent = `The latest measurement is from ${monthDay(dayNumber(at.y, at.m, at.d))}, ${clock(at.h, at.mi)}, ${age(Math.max(sec, 0))} ago.`;
  } else {
    el.textContent = `The latest daily value is from ${monthDay(lastDay)}, ${yearOfDay(lastDay)}.`;
  }
}

// ---------------------------------------------------------------------------
// Controls and charts
// ---------------------------------------------------------------------------

const yearSelect = $("year");
const hourInput = $("hour");
let yearChart;
let countChart;

/** The years to choose from, built again when a year begins while the page is open. */
function buildYears(nowYear) {
  if (yearSelect.options[0]?.value === String(nowYear)) return;
  yearSelect.replaceChildren();
  for (let y = nowYear; y >= 2018; y--) {
    const { kind } = yearCount(y);
    const label = kind === "counted" ? "" : kind === "under" ? " (under 5,000)" : " (no count)";
    const o = document.createElement("option");
    o.value = String(y);
    o.textContent = `${y}${label}`;
    yearSelect.append(o);
  }
}

function yearData(year, shownDay) {
  const first = dayNumber(year, 1, 1);
  const days = dayNumber(year + 1, 1, 1) - first;
  const today = dayOf(now());
  const lastIndex = Math.min(days - 1, today - first);
  const temp = [];
  const flow = [];
  for (let i = 0; i < days; i++) {
    const k = first + i - known.inputs.first;
    const ok = k >= 0 && k < known.inputs.temp.length;
    temp.push(ok && known.inputs.measuredTemp[k] ? known.inputs.temp[k] : null);
    flow.push(ok && known.inputs.measuredFlow[k] ? known.inputs.flow[k] * AREA : null);
  }
  const up = new Int32Array(days);
  const spring = springOf(year);
  perDay(spring).forEach((n, i) => {
    up[spring.startDay - first + i] = n;
  });
  const label = (i) => {
    const t = temp[i] === null ? "no temperature measured" : `water ${Math.round(fahrenheit(temp[i]))} F`;
    const q = flow[i] === null ? "no flow measured" : `flow ${flowText(flow[i])}`;
    const n = up[i] > 0 ? `${number(up[i])} herring went up (calculated)` : "no herring went up (calculated)";
    return `${monthDay(first + i)}: ${t}, ${q}, ${n}`;
  };
  return { year, days, temp, flow, up, shown: shownDay - first, last: lastIndex, label };
}

function syncControls(st) {
  const { p } = st;
  const nowYear = localParts(now()).y;
  buildYears(nowYear);
  yearSelect.value = String(p.y);
  hourInput.value = String(p.h);
  $("hour-text").textContent = clock(p.h);
  yearChart.update(yearData(p.y, st.day));
  countChart.update(p.y, nowYear);
  // Now shows only while another time is shown.
  $("go-now").hidden = st.present;
  if (!playing) $("play").textContent = playText(st);
}

/**
 * Whether the main button plays the last spring that is over: at the present, with no herring in
 * the stream, and on a day of this year before March.
 */
function playsLast(st) {
  return (st.present && phaseOf(st) !== "run") || localToMs(st.p.y, 3, 1, 16) > now();
}

const playText = (st) => (playsLast(st) ? "Watch last spring" : "Play the spring");

/** The year of the last spring that is over. */
function lastSpring() {
  const st = stateAt(now(), true);
  const over = st.p.m >= 6 || phaseOf(st) === "over";
  return over ? st.p.y : st.p.y - 1;
}

function pickDay(index) {
  const st = last.st;
  const year = st.p.y;
  const day = dayNumber(year, 1, 1) + index;
  stopPlay();
  setShown(localToMs(...ymd(day), st.p.h, 0));
}

function pickYear(year) {
  stopPlay();
  const spring = springOf(year);
  const best = busiestDay(spring);
  const day = best.count > 0 ? best.day : dayNumber(year, 4, 24);
  const ms = localToMs(...ymd(day), 16, 0);
  // This year's spring may still be to come.
  if (ms >= now()) setNow();
  else setShown(ms);
}

function stopPlay() {
  if (!playing) return;
  clearInterval(playing);
  playing = null;
  $("play").setAttribute("aria-pressed", "false");
  if (last.st) $("play").textContent = playText(last.st);
}

function play() {
  if (playing) return stopPlay();
  const st = last.st;
  const year = playsLast(st) ? lastSpring() : st.p.y;
  let day = dayNumber(year, 3, 1);
  const end = dayNumber(year, 5, 31);
  $("play").setAttribute("aria-pressed", "true");
  $("play").textContent = "Stop";
  const step = () => {
    if (day > end || localToMs(...ymd(day), 16, 0) > now()) return stopPlay();
    setShown(localToMs(...ymd(day), 16, 0));
    day++;
  };
  playing = setInterval(step, 500);
  step();
}

function ymd(day) {
  const d = new Date(day * 86_400_000);
  return [d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate()];
}

// ---------------------------------------------------------------------------
// Counting
// ---------------------------------------------------------------------------

let counter = null;

function openBoard() {
  const st = last.st;
  let year = st.p.y;
  let spring = springOf(year);
  let day = st.day;
  let { hour, count } = busiestHour(spring, day);
  let note = "";
  if (count < 30) {
    // This year's spring may not have begun.
    if (year === localParts(now()).y && busiestHour(spring, busiestDay(spring).day).count < 30) {
      year = lastSpring();
      spring = springOf(year);
    }
    ({ day } = busiestDay(spring));
    ({ hour } = busiestHour(spring, day));
    note = ` The day shown had fewer than 30 fish in its busiest hour, so this is the busiest day of ${year}.`;
  }
  const from = localToMs(...ymd(day), hour, 20);
  const fish = boardFish(spring, from, from + MINUTE);
  const hourIndex = (day - spring.startDay) * 24 + hour;
  const hourCount = spring.count[hourIndex];
  const board = $("board");
  board.hidden = false;
  stopPlay();
  const text = $("board-text");
  const press = $("press");
  const meter = $("board-meter");
  const bar = $("board-bar");
  text.textContent = `Count the herring that cross the white board for one minute, in the busiest hour of ${monthDay(day)}, ${year}, ${clock(hour)} to ${clock((hour + 1) % 24)}.${note} Press the button for each fish.`;
  press.hidden = false;
  press.textContent = "Start the minute";
  meter.hidden = true;
  let started = false;
  const canvasBoard = $("board-canvas");
  const fit = () => {
    const rect = canvasBoard.getBoundingClientRect();
    const ratio = Math.min(window.devicePixelRatio || 1, 2);
    canvasBoard.width = Math.round(rect.width * ratio);
    canvasBoard.height = Math.round(rect.height * ratio);
  };
  fit();
  counter?.stop();
  counter = createCounter({
    canvas: canvasBoard,
    fish,
    from,
    now,
    onChange: (s) => {
      bar.style.width = `${Math.min(100, (s.elapsed / MINUTE) * 100)}%`;
    },
    onDone: ({ counted, there }) => {
      press.hidden = true;
      meter.hidden = true;
      text.textContent = result({ counted, there, hour: hourCount });
      $("board-close").focus();
    },
  });
  counter.show();
  press.onclick = () => {
    if (!started) {
      started = true;
      meter.hidden = false;
      press.textContent = "Press for each fish";
      text.textContent = "Press the button, or the space bar, for each herring that crosses the board.";
      // The board may be lower with the shorter text.
      fit();
      counter.start();
    } else counter.press();
  };
  press.focus();
}

function closeBoard() {
  counter?.stop();
  counter = null;
  $("board").hidden = true;
  $("count").focus();
}

// ---------------------------------------------------------------------------
// Start
// ---------------------------------------------------------------------------

function wire() {
  const nowYear = localParts(now()).y;
  buildYears(nowYear);
  yearChart = createYearChart($("year-chart"), { onPick: pickDay });
  countChart = createCountChart($("count-chart"), { last: nowYear, onPick: pickYear });
  $("go-now").addEventListener("click", setNow);
  $("play").addEventListener("click", play);
  yearSelect.addEventListener("change", () => pickYear(Number(yearSelect.value)));
  hourInput.addEventListener("input", () => {
    const st = last.st;
    stopPlay();
    const [y, m, d] = ymd(st.day);
    setShown(localToMs(y, m, d, Number(hourInput.value), 0));
  });
  $("count").addEventListener("click", openBoard);
  $("board-close").addEventListener("click", closeBoard);
  window.addEventListener("hashchange", () => {
    if (readHash()) refresh(true);
    else setNow();
  });
  for (const button of document.querySelectorAll("#things button")) {
    button.addEventListener("click", () => say(button.dataset.thing));
  }
  canvas.addEventListener("click", (e) => {
    if (!last.st) return;
    const rect = canvas.getBoundingClientRect();
    const thing = scene.hit(e.clientX - rect.left, e.clientY - rect.top, last.size, last.st.fl);
    if (thing) say(thing);
  });
  $("note").textContent = TEXTS.hint;
  new IntersectionObserver(([entry]) => {
    inSight = entry.isIntersecting;
  }).observe(canvas);
  document.addEventListener("visibilitychange", askAgain);
  setInterval(askAgain, 60_000);
}

function say(thing) {
  $("note").textContent = TEXTS[thing] ?? TEXTS.hint;
}

function refresh(force) {
  if (force) lastTextKey = "";
  render();
}

/** The arrow keys move the picture where it is wider than the window. */
function reachStage() {
  const stage = $("stage");
  stage.tabIndex = stage.scrollWidth > stage.clientWidth ? 0 : -1;
}

function scrollToLadder() {
  const stage = $("stage");
  const scale = canvas.getBoundingClientRect().height / H;
  const wanted = 660 * scale - stage.clientWidth / 2;
  stage.scrollLeft = Math.max(0, wanted);
}

async function start() {
  wire();
  try {
    await load();
  } catch (error) {
    $("line").textContent = "The page could not load its measurements. Try again in a moment.";
    $("line").id = "trouble";
    throw error;
  }
  readHash();
  render();
  scrollToLadder();
  reachStage();
  window.addEventListener("resize", () => {
    reachStage();
    refresh(false);
  });
  if (reduced) setInterval(render, 5000);
  else {
    const frame = () => {
      render();
      requestAnimationFrame(frame);
    };
    requestAnimationFrame(frame);
  }
  document.documentElement.dataset.ready = "true";
}

document.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && !$("board").hidden) closeBoard();
});

start();
