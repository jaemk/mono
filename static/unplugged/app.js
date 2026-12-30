// The page: puzzles, the machine and its controls, the steps, and the checker.
import {
  Engine,
  EMPTY_STEPS,
  EMPTY_TEXT,
  PAY_STEPS,
  PAY_TEXT,
  asked,
  validName,
} from "./engine.js";
import { drawData, drawLog, drawMemory, setupTip } from "./machine.js";

const $ = (id) => document.getElementById(id);

const WHY = [
  "A payment changes two pages. When only one of them reaches the disk, the coins are gone from one account and never arrive in the other.",
  "The log was still waiting to be written when the payment was confirmed.",
  "The data file already had part of the payment, and nothing on the disk said that the rest was missing.",
  "The commit record reached the disk before the pages it stands for, and the database took what it found in their place. PostgreSQL and SQLite put checksums on their log records for this.",
  "The old log was already gone while the data file was still being written.",
  "The log is written over from the start, and older records stay behind the new ones. SQLite changes two numbers in the log's header each time so that it can tell them apart.",
  'The new header did not reach the disk, so the old records counted again, and some of them had been written over. SQLite syncs the header for this reason. Its source says that otherwise "an out-of-order write following a WAL restart could result in database corruption".',
];

const BEFORE = "This database has one mistake. Pull the plug at a moment when it loses a confirmed payment or comes back with the wrong accounts.";
const AFTER = "Now repair it. Change the steps and check them.";
const BENCH =
  "The sound design, with payments of your own to try it on. Change the steps and check them. The checker tries your payments first and then six lists of its own.";

const params = new URLSearchParams(location.search);
/** Milliseconds between the actions of a played example, and between the steps of Run. */
const PACE = params.has("pace") ? Number(params.get("pace")) : 550;
const REDUCED = matchMedia("(prefers-reduced-motion: reduce)").matches;

const svg = (path) =>
  `<svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true" focusable="false"><path d="${path}" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
const ICONS = {
  up: svg("M3 10l5-5 5 5"),
  down: svg("M3 6l5 5 5-5"),
  remove: svg("M4 4l8 8M12 4l-8 8"),
};

const clone = (design) => ({ ...design, pay: [...design.pay], empty: [...design.empty] });
const number = (n) => n.toLocaleString("en-US");
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const S = {
  engine: null,
  puzzles: [],
  sound: null,
  /** The puzzle that is open, or "bench". */
  open: 0,
  part: "break",
  design: null,
  list: [],
  machine: null,
  state: null,
  groups: [],
  picks: [],
  running: false,
  timer: 0,
  token: 0,
  checkId: 0,
  failure: null,
  checked: null,
  broken: new Set(),
  solved: new Set(),
};

// ---------------------------------------------------------------- marks that are kept

function loadSolved() {
  try {
    const kept = JSON.parse(localStorage.getItem("unplugged.solved") ?? "[]");
    if (Array.isArray(kept)) kept.forEach((n) => Number.isInteger(n) && S.solved.add(n));
  } catch {
    // Storage that throws loses only the marks.
  }
}

function saveSolved() {
  try {
    localStorage.setItem("unplugged.solved", JSON.stringify([...S.solved]));
  } catch {
    // Same.
  }
}

// ---------------------------------------------------------------- opening a puzzle

const isBench = () => S.open === "bench";
const puzzle = () => (isBench() ? null : S.puzzles[S.open]);
const original = () => (isBench() ? S.sound : puzzle().design);
/** The design that the machine runs. */
const active = () => (S.part === "fix" || isBench() ? S.design : original());

function route() {
  const hash = location.hash.slice(1);
  if (hash === "workbench") return "bench";
  const n = Number(hash);
  return Number.isInteger(n) && n >= 1 && n <= S.puzzles.length ? n - 1 : 0;
}

function openPuzzle(which, part = "break") {
  S.open = which;
  S.part = isBench() ? "fix" : part;
  S.design = clone(original());
  S.list = isBench() ? [] : puzzle().list.map((t) => ({ ...t }));
  S.failure = null;
  S.checked = null;
  cancelChecks();
  $("how-text").textContent = "";
  const target = isBench() ? "#workbench" : `#${which + 1}`;
  if (location.hash !== target) history.replaceState(null, "", target);
  restart();
  renderChrome();
}

function setPart(part) {
  S.part = part;
  S.failure = null;
  cancelChecks();
  $("how-text").textContent = "";
  restart();
  renderChrome();
}

/** A new machine with the design that is showing and the transactions so far. */
function restart() {
  stopRun();
  S.token++;
  S.foreign = false;
  S.machine = S.engine.machine(active(), S.list);
  S.groups = [];
  S.picks = [];
  S.state = S.machine.state();
  render();
}

// ---------------------------------------------------------------- drawing

function renderChrome() {
  const p = puzzle();
  const bench = isBench();
  document.body.classList.toggle("bench", bench);
  $("task-title").textContent = bench ? "Workbench" : p.title;
  $("parts").hidden = bench;
  $("part-break").setAttribute("aria-pressed", String(S.part === "break"));
  $("part-fix").setAttribute("aria-pressed", String(S.part === "fix"));
  const editing = S.part === "fix" || bench;
  $("switches").hidden = !editing;
  $("check-row").hidden = !editing;
  $("check-out").hidden = !editing || !S.checked;
  $("how").hidden = editing;
  $("bench").hidden = !bench;
  $("checksums").checked = S.design.checksums;
  $("new-round").checked = S.design.newRound;
  $("pick").value = String(bench ? "bench" : S.open);
  [...$("puzzles").children].forEach((li, i) => {
    const b = li.firstChild;
    if (!isBench() && i === S.open) b.setAttribute("aria-current", "page");
    else b.removeAttribute("aria-current");
  });
  if (bench) $("workbench-link").setAttribute("aria-current", "page");
  else $("workbench-link").removeAttribute("aria-current");
  renderTask();
  renderDesign();
}

function renderTask() {
  const p = puzzle();
  if (isBench()) {
    $("task-text").textContent = BENCH;
  } else {
    const done = S.part === "fix" || S.broken.has(S.open) || S.solved.has(S.open);
    $("task-text").textContent = done ? AFTER : BEFORE;
    $("go-fix").hidden = !done || S.part === "fix" || failedNow();
  }
  if (isBench()) $("go-fix").hidden = true;
  $("result-fix").hidden = !failedNow();
  const why = $("why");
  why.hidden = !p || !S.solved.has(S.open);
  if (!why.hidden) {
    why.replaceChildren(textElement("h3", "Why"), textElement("p", WHY[S.open]));
  }
  const names = [...$("puzzles").children];
  names.forEach((li, i) => {
    li.lastChild.hidden = !S.solved.has(i);
  });
  [...$("pick").options].forEach((o) => {
    if (o.value === "bench") return;
    o.textContent = `${Number(o.value) + 1} ${S.puzzles[Number(o.value)].title}${S.solved.has(Number(o.value)) ? " (solved)" : ""}`;
  });
}

function textElement(tag, text) {
  const e = document.createElement(tag);
  e.textContent = text;
  return e;
}

/** The first payment that is still waiting. */
function nextWaiting(state) {
  return state.payments.find((p) => p.state === "waiting");
}

/** The payment that is under way, or the last one that began. */
function current(state) {
  let found = null;
  state.payments.forEach((p) => {
    if (p.state !== "waiting") found = p;
  });
  return found;
}

/** Whether the machine ended with a payment lost or the accounts wrong, with the power on. */
function failedNow() {
  const v = S.state?.verdict;
  return Boolean(v && !v.fine && S.state.power && !isBench() && S.part === "break");
}

/** Which step comes next: the list it is in and where. */
function nextStep(state) {
  if (!state.power) return null;
  const design = active();
  switch (state.task) {
    case "payment":
      return state.at < design.pay.length
        ? { list: "pay", i: state.at }
        : { list: "empty", i: state.at - design.pay.length };
    case "emptying":
      return { list: "empty", i: state.at };
    case "recovery":
      return state.at === 0 ? { list: "read", i: 0 } : { list: "empty", i: state.at - 1 };
    default: {
      const waiting = nextWaiting(state);
      if (!waiting) return null;
      return waiting.text === "Empty the log" ? { list: "empty", i: 0 } : { list: "pay", i: 0 };
    }
  }
}

function renderDesign() {
  const editing = S.part === "fix" || isBench();
  const design = active();
  const next = S.state ? nextStep(S.state) : null;
  const box = $("design");
  const lists = [
    ["pay", "For each payment", design.pay, PAY_TEXT, PAY_STEPS],
    ["empty", "When the log is emptied", design.empty, EMPTY_TEXT, EMPTY_STEPS],
  ];
  const parts = [];
  for (const [name, title, steps, texts, all] of lists) {
    const h = textElement("h3", title);
    h.id = `h-${name}`;
    const ol = document.createElement("ol");
    ol.setAttribute("aria-labelledby", h.id);
    steps.forEach((id, i) => {
      const li = document.createElement("li");
      const isNext = next && next.list === name && next.i === i;
      if (isNext) {
        li.className = "next";
        li.setAttribute("aria-current", "step");
      }
      const line = document.createElement("div");
      line.className = "line";
      line.append(textElement("span", isNext ? `${texts[id]} (next)` : texts[id]));
      if (editing) line.append(editButtons(name, i, steps.length, texts[id]));
      li.append(line);
      ol.append(li);
    });
    if (!steps.length) ol.append(textElement("li", "No steps."));
    parts.push(h, ol);
    if (editing) parts.push(addRow(name, texts, all, steps.length));
    if (name === "empty") {
      const h2 = textElement("h3", "When the power comes back");
      const p = document.createElement("p");
      p.className = next && next.list === "read" ? "next recovery" : "recovery";
      p.textContent = "Read the log and replay its commits, then the steps for emptying the log.";
      if (next && next.list === "read") p.append(" (next)");
      parts.push(h2, p);
    }
  }
  const focused = document.activeElement?.dataset?.key;
  box.replaceChildren(...parts);
  if (focused) box.querySelector(`[data-key="${CSS.escape(focused)}"]`)?.focus();
}

function editButtons(list, i, n, text) {
  const wrap = document.createElement("span");
  wrap.className = "edit";
  const make = (act, label, disabled) => {
    const b = document.createElement("button");
    b.type = "button";
    b.disabled = disabled;
    b.dataset.key = `${list}-${i}-${act}`;
    b.title = label;
    b.setAttribute("aria-label", `${label}: ${text}`);
    b.innerHTML = ICONS[act];
    b.addEventListener("click", () => edit(list, i, act));
    return b;
  };
  wrap.append(make("up", "Move up", i === 0), make("down", "Move down", i === n - 1), make("remove", "Remove", false));
  return wrap;
}

function addRow(list, texts, all, count) {
  const row = document.createElement("div");
  row.className = "row add";
  const select = document.createElement("select");
  select.id = `add-${list}`;
  select.setAttribute("aria-label", `Step to add ${list === "pay" ? "to each payment" : "when the log is emptied"}`);
  for (const id of all) {
    const o = document.createElement("option");
    o.value = id;
    o.textContent = texts[id];
    select.append(o);
  }
  const button = textElement("button", "Add the step");
  button.type = "button";
  button.disabled = count >= 10;
  button.dataset.key = `${list}-add`;
  button.addEventListener("click", () => {
    S.design[list].push(select.value);
    designChanged();
  });
  row.append(select, button);
  return row;
}

function edit(list, i, act) {
  const steps = S.design[list];
  if (act === "remove") steps.splice(i, 1);
  else {
    const j = act === "up" ? i - 1 : i + 1;
    [steps[i], steps[j]] = [steps[j], steps[i]];
  }
  designChanged();
}

/** Drops a check that is under way, so that its answer is not shown. */
function cancelChecks() {
  S.checkId++;
  worker?.postMessage({ id: S.checkId });
  $("check").disabled = false;
  $("how").disabled = false;
}

function designChanged() {
  S.failure = null;
  S.checked = null;
  cancelChecks();
  $("check-out").hidden = true;
  restart();
}

const OUT =
  "The power is out. The blocks with an orange edge had writes that were not synced. Press them to choose which writes reached the disk.";
const OUT_NONE = "The power is out. No write was waiting, so the disk holds what it held at the last sync.";

/** What the status line says: which payment this is about, then what the last step did. */
function sayText(s) {
  if (!s.power) return s.groups.length ? OUT : OUT_NONE;
  if (s.task === "recovery") return s.text;
  const next = nextWaiting(s);
  if (s.steps === 0) {
    return next ? `${s.text} Next: ${sentence(next.text)}` : s.text;
  }
  const now = current(s);
  if (s.task === "payment" || s.task === "emptying") {
    return now ? `${sentence(now.text)} ${s.text}` : s.text;
  }
  return next ? `${s.text} Next: ${sentence(next.text)}` : s.text;
}

const sentence = (text) => `${text}.`;

function render() {
  const s = S.state;
  drawMemory($("memory"), s);
  drawLog($("log"), s, S.groups, S.picks, choose);
  drawData($("data"), s, S.groups, S.picks, choose);
  $("log-used").textContent = `${s.used} of ${s.log.length} sectors in use`;
  document.body.classList.toggle("out", !s.power);
  $("say").textContent = sayText(s);
  renderResult(s);
  renderMoney(s);
  renderPayments(s);
  renderControls(s);
  renderDesign();
  placePlug();
  drawCord();
}

function renderResult(s) {
  const r = $("result");
  const v = s.verdict;
  r.hidden = !v || !s.power;
  if (!r.hidden) {
    $("result-text").textContent = v.text;
    r.className = `result ${v.fine ? "fine" : "failed"}`;
    if (!v.fine && !isBench() && S.part === "break" && !S.broken.has(S.open)) {
      S.broken.add(S.open);
      renderTask();
    }
  }
  $("result-fix").hidden = !failedNow();
}

function renderMoney(s) {
  const body = $("accounts").tBodies[0];
  if (s.accounts) {
    body.replaceChildren(
      ...s.accounts.map((a) => {
        const tr = document.createElement("tr");
        tr.append(textElement("th", a.name), textElement("td", String(a.coins)));
        tr.firstChild.scope = "row";
        return tr;
      }),
    );
    $("total").textContent = String(s.total);
    $("names").replaceChildren(
      ...s.accounts.map((a) => {
        const o = document.createElement("option");
        o.value = a.name;
        return o;
      }),
    );
  } else {
    const tr = document.createElement("tr");
    tr.append(textElement("td", "Not in memory"));
    tr.firstChild.colSpan = 2;
    body.replaceChildren(tr);
    $("total").textContent = "";
  }
  $("accounts").classList.toggle("dark", !s.accounts);
}

function renderPayments(s) {
  const list = $("payments");
  if (!s.payments.length) {
    const li = textElement("li", "Nothing added yet.");
    li.className = "none";
    list.replaceChildren(li);
    return;
  }
  list.replaceChildren(
    ...s.payments.map((p) => {
      const li = document.createElement("li");
      li.className = `st-${p.state}`;
      const what = textElement("span", p.text);
      what.className = "what";
      const state = textElement("span", p.words);
      state.className = "state";
      li.append(what, state);
      return li;
    }),
  );
}

function renderControls(s) {
  const out = !s.power;
  $("step").hidden = out;
  $("run").hidden = out;
  $("pull").hidden = out;
  $("plug-in").hidden = !out;
  const choosing = out && S.groups.length > 0;
  $("shuffle").hidden = $("all").hidden = $("none").hidden = !choosing;
  $("run").textContent = S.running ? "Stop" : "Run";
  $("run").setAttribute("aria-pressed", String(S.running));
}

// ---------------------------------------------------------------- stepping

function stopRun() {
  S.running = false;
  clearInterval(S.timer);
  S.timer = 0;
}

function doStep() {
  const before = S.state.steps;
  S.state = S.machine.step();
  render();
  return S.state.steps !== before;
}

function startRun() {
  if (!S.state.power) return;
  S.running = true;
  renderControls(S.state);
  const tick = () => {
    const moved = doStep();
    if (!moved || S.state.task === "idle" || !S.state.power) stopRun();
    renderControls(S.state);
  };
  tick();
  if (S.running) S.timer = setInterval(tick, Math.max(PACE, 0) || 1);
}

function pull() {
  if (!S.state.power) return;
  stopRun();
  S.state = S.machine.cut();
  S.groups = S.state.groups;
  S.picks = S.groups.map(() => 0);
  render();
  revealChoices();
}

/** Brings the first block that can be chosen into view when it is not. */
function revealChoices() {
  const first = document.querySelector(".blk.choose");
  if (!first) return;
  const r = first.getBoundingClientRect();
  const bar = $("bar").getBoundingClientRect();
  const phone = getComputedStyle($("bar")).position === "fixed";
  const top = phone ? 0 : bar.bottom;
  const bottom = phone ? bar.top : window.innerHeight;
  if (r.top >= top && r.bottom <= bottom) return;
  const target = window.scrollY + r.top + r.height / 2 - (top + bottom) / 2;
  window.scrollTo({ top: Math.max(0, target), behavior: REDUCED ? "auto" : "smooth" });
}

/** A block with writes that were not synced: cycles through what it may hold. */
function choose(b) {
  const gi = Number(b.dataset.group);
  const g = S.groups[gi];
  if (!g) return;
  S.picks[gi] = (S.picks[gi] + 1) % (g.values.length + 1);
  render();
  const again = document.querySelector(`.blk[data-file="${b.dataset.file}"][data-sector="${b.dataset.sector}"]`);
  if (again && document.activeElement !== again && b.isConnected === false) again.focus();
}

function setPicks(f) {
  S.picks = S.groups.map((g, i) => f(g, i));
  render();
}

function plugIn() {
  if (S.state.power) return;
  if (S.groups.length) S.state = S.machine.settle(S.picks);
  S.state = S.machine.plugIn();
  S.groups = [];
  S.picks = [];
  render();
  if (!$("step").hidden) $("step").focus({ preventScroll: true });
}

// ---------------------------------------------------------------- the plug and the cord

function placePlug() {
  const plug = $("plug");
  plug.classList.toggle("out", !S.state.power);
  plug.setAttribute("aria-label", S.state.power ? "Pull the cord out of the socket" : "Put the cord back in the socket");
  animateCord();
}

let cordUntil = 0;
function animateCord() {
  if (REDUCED) return drawCord();
  const now = performance.now();
  const running = cordUntil > now;
  cordUntil = now + 450;
  if (!running) {
    const frame = () => {
      drawCord();
      if (performance.now() < cordUntil) requestAnimationFrame(frame);
    };
    requestAnimationFrame(frame);
  }
}

function drawCord() {
  const svg = $("cord");
  const doc = document.documentElement;
  const height = Math.max(doc.scrollHeight, window.innerHeight);
  svg.setAttribute("height", String(height));
  svg.setAttribute("width", String(doc.clientWidth));
  svg.setAttribute("viewBox", `0 0 ${doc.clientWidth} ${height}`);
  const y0 = window.scrollY;
  const plug = $("plug").querySelector(".body").getBoundingClientRect();
  const mem = document.querySelector(".memory").getBoundingClientRect();
  const side = document.querySelector(".side").getBoundingClientRect();
  const wide = side.left > mem.right;
  const sx = plug.left + 2;
  const sy = plug.top + plug.height / 2 + y0;
  const gx = wide ? (mem.right + side.left) / 2 : doc.clientWidth - 8;
  const ey = Math.min(mem.top + y0 + 70, mem.bottom + y0 - 20);
  const ex = mem.right - 6;
  const turn = Math.min(26, Math.abs(gx - ex));
  const line = $("cord-line");
  // on a phone it turns back under the plug and runs down the edge, clear of the text
  const under = plug.bottom + y0 + 13;
  const start = wide
    ? [`M ${sx} ${sy}`, `C ${sx - 70} ${sy}, ${gx} ${sy + 30}, ${gx} ${sy + 150}`]
    : [`M ${sx} ${sy}`, `C ${sx - 34} ${sy}, ${sx - 34} ${under}, ${sx + 12} ${under}`, `L ${gx - 22} ${under}`, `Q ${gx} ${under}, ${gx} ${under + 22}`];
  const d = [
    ...start,
    `L ${gx} ${ey - turn}`,
    `Q ${gx} ${ey}, ${gx - turn} ${ey}`,
    `L ${ex} ${ey}`,
  ].join(" ");
  line.setAttribute("d", d);
}

// ---------------------------------------------------------------- the checker

let worker = null;

function check(design, list, onProgress) {
  const id = ++S.checkId;
  return new Promise((resolve) => {
    const message = (m) => {
      if (m.id !== id) return;
      onProgress(m);
      if (m.state !== "running") resolve(m);
    };
    if (!worker && !S.noWorker) {
      try {
        worker = new Worker(new URL("worker.js", import.meta.url), { type: "module" });
      } catch {
        S.noWorker = true;
      }
    }
    if (worker) {
      worker.onmessage = (e) => message(e.data);
      worker.onerror = () => {
        worker = null;
        S.noWorker = true;
        inline(design, list, id, message);
      };
      worker.postMessage({ id, design, list });
    } else {
      inline(design, list, id, message);
    }
  });
}

/** Without a worker, the checker runs on the page's own thread in slices. */
function inline(design, list, id, message) {
  const checker = S.engine.checker(design, list);
  const started = performance.now();
  const slice = () => {
    if (id !== S.checkId) return;
    const r = checker.run(2000);
    message({ id, ms: performance.now() - started, ...r });
    if (r.state === "running") setTimeout(slice);
  };
  setTimeout(slice);
}

function failureSentence(f) {
  const tries = `after ${number(f.tried)} ${f.tried === 1 ? "try" : "tries"}`;
  switch (f.way) {
    case "lost":
      return `Found a way to lose a payment, ${tries}.`;
    case "half":
      return `Found a way to end with accounts that never existed, ${tries}.`;
    case "broken":
      return `Found a way to make the database unreadable, ${tries}.`;
    case "silent":
      return `Found a payment that is never confirmed, ${tries}.`;
    default:
      return `Found a way to fill the log so that it can't be emptied, ${tries}.`;
  }
}

function syncs(design) {
  return design.pay.filter((id) => id.startsWith("sync-")).length;
}

async function checkIt() {
  const design = clone(S.design);
  const list = S.list.map((t) => ({ ...t }));
  S.checked = { design, list };
  S.failure = null;
  const out = $("check-out");
  out.hidden = false;
  $("show").hidden = true;
  $("next").hidden = true;
  $("progress").hidden = false;
  $("progress").value = 0;
  $("check-text").textContent = "Trying ways to lose power.";
  $("check").disabled = true;
  const result = await check(design, list, (m) => {
    $("progress").value = m.progress;
    if (m.state === "running") $("check-text").textContent = `Tried ${number(m.tried)} ways so far.`;
  });
  $("check").disabled = false;
  $("progress").hidden = true;
  S.checked.result = result;
  if (result.state === "passed") {
    const n = syncs(design);
    const extra = n > 1 ? ` Each payment takes ${n} syncs. One is enough.` : ` Each payment takes ${n} sync${n === 1 ? "" : "s"}.`;
    $("check-text").textContent = `Tried ${number(result.tried)} ways to lose power. Every confirmed payment survived.${extra}`;
    if (!isBench() && !S.solved.has(S.open)) {
      S.solved.add(S.open);
      saveSolved();
    }
    renderTask();
    if (!isBench()) {
      $("next").hidden = S.open >= S.puzzles.length - 1;
      const why = $("why");
      const r = why.getBoundingClientRect();
      if (!why.hidden && (r.top < 0 || r.bottom > window.innerHeight)) {
        why.scrollIntoView({ block: "nearest", behavior: REDUCED ? "auto" : "smooth" });
      }
    }
  } else if (result.state === "failed") {
    S.failure = result.failure;
    const f = result.failure;
    const other = f.own ? "" : `With other payments: ${f.with.map((t) => asked(t)).join(", ")}. `;
    $("check-text").textContent = `${other}${failureSentence(f)}`;
    $("show").hidden = false;
  } else {
    $("check-text").textContent = `There are more ways to lose power than can be tried here (${number(result.ways)} at one moment).`;
  }
}

/** Plays a failure on a machine: the checker's example, with its pauses. */
async function play(design, list, failure, message) {
  stopRun();
  const token = ++S.token;
  const wait = async () => {
    await pause(PACE);
    return token === S.token;
  };
  const foreign = !failure.own;
  S.foreign = foreign;
  S.machine = S.engine.machine(design, foreign ? failure.with : list);
  S.groups = [];
  S.picks = [];
  S.state = S.machine.state();
  render();
  const cutAndSettle = async (picks) => {
    if (!(await wait())) return false;
    S.state = S.machine.cut();
    S.groups = S.state.groups;
    S.picks = S.groups.map(() => 0);
    render();
    if (!(await wait())) return false;
    S.picks = picks.slice(0, S.groups.length);
    while (S.picks.length < S.groups.length) S.picks.push(0);
    render();
    if (!(await wait())) return false;
    plugIn();
    return true;
  };
  const steps = async (n) => {
    for (let i = 0; i < n; i++) {
      if (!(await wait())) return false;
      S.state = S.machine.step();
      render();
    }
    return true;
  };
  message(`${failureSentence(failure)} Playing it.`);
  if (!(await steps(failure.steps))) return;
  if (failure.way !== "full" && failure.way !== "silent") {
    if (!(await cutAndSettle(failure.first))) return;
    if (failure.second) {
      if (!(await steps(failure.second.steps))) return;
      if (!(await cutAndSettle(failure.second.picks))) return;
    }
  }
  while (S.state.task !== "idle") {
    if (!(await steps(1))) return;
  }
  message(`${failureSentence(failure)} ${S.state.verdict ? S.state.verdict.text : ""}`.trim());
}

async function showHow() {
  const text = $("how-text");
  text.textContent = "Trying ways to lose power.";
  $("how").disabled = true;
  const result = await check(original(), puzzle().list, () => {});
  $("how").disabled = false;
  if (result.state !== "failed" || !result.failure.own) {
    console.error("The checker found no way to lose power with the puzzle's own design.");
    text.textContent = "";
    return;
  }
  await play(original(), S.list, result.failure, (t) => {
    text.textContent = t;
  });
}

async function showMe() {
  const { design, list, result } = S.checked;
  if (!result || result.state !== "failed") return;
  const text = $("check-text");
  const f = result.failure;
  await play(design, list, f, (t) => {
    text.textContent = t;
  });
}

// ---------------------------------------------------------------- the workbench

function addTxn(txn) {
  const error = $(txn.kind === "open" ? "open-error" : "form-error");
  $("form-error").textContent = "";
  $("open-error").textContent = "";
  if (txn.kind !== "empty") {
    if (!validName(txn.from) || !validName(txn.to)) {
      error.textContent = "A name is 1 to 12 letters.";
      return;
    }
    if (!Number.isInteger(txn.coins) || txn.coins < 1 || txn.coins > 999) {
      error.textContent =
        txn.kind === "open"
          ? "A new account has to start with at least 1 coin."
          : "A payment has to be of at least 1 coin.";
      return;
    }
  }
  txn.text = asked(txn);
  S.list.push(txn);
  if (S.foreign) {
    S.foreign = false;
    restart();
  } else {
    S.machine.push(txn);
  }
  S.state = S.machine.state();
  S.checked = null;
  $("check-out").hidden = true;
  render();
}

function formTxn(kind) {
  if (kind === "open") {
    return {
      kind,
      from: $("open-from").value.trim(),
      to: $("open-name").value.trim(),
      coins: Number($("open-coins").value),
    };
  }
  return {
    kind,
    from: $("pay-from").value.trim(),
    to: $("pay-to").value.trim(),
    coins: Number($("pay-coins").value),
  };
}

// ---------------------------------------------------------------- wiring

function buildPicker() {
  const list = $("puzzles");
  const select = $("pick");
  S.puzzles.forEach((p, i) => {
    const li = document.createElement("li");
    const b = textElement("button", p.title);
    b.type = "button";
    b.className = "pick";
    b.addEventListener("click", () => openPuzzle(i));
    li.append(b, textElement("span", "solved"));
    li.lastChild.className = "solved";
    list.append(li);
    const o = document.createElement("option");
    o.value = String(i);
    select.append(o);
  });
  const o = document.createElement("option");
  o.value = "bench";
  o.textContent = "Workbench";
  select.prepend(o);
  select.addEventListener("change", () => openPuzzle(select.value === "bench" ? "bench" : Number(select.value)));
  $("workbench-link").addEventListener("click", () => openPuzzle("bench"));
}

function wire() {
  $("step").addEventListener("click", () => {
    stopRun();
    doStep();
    renderControls(S.state);
  });
  $("run").addEventListener("click", () => {
    if (S.running) {
      stopRun();
      renderControls(S.state);
    } else startRun();
  });
  $("pull").addEventListener("click", pull);
  $("again").addEventListener("click", restart);
  $("shuffle").addEventListener("click", () => setPicks((g) => Math.floor(Math.random() * (g.values.length + 1))));
  $("all").addEventListener("click", () => setPicks((g) => g.values.length));
  $("none").addEventListener("click", () => setPicks(() => 0));
  $("plug-in").addEventListener("click", plugIn);
  $("part-break").addEventListener("click", () => setPart("break"));
  $("part-fix").addEventListener("click", () => setPart("fix"));
  $("checksums").addEventListener("change", (e) => {
    S.design.checksums = e.target.checked;
    designChanged();
  });
  $("new-round").addEventListener("change", (e) => {
    S.design.newRound = e.target.checked;
    designChanged();
  });
  $("check").addEventListener("click", checkIt);
  $("show").addEventListener("click", showMe);
  $("how").addEventListener("click", showHow);
  $("reset-design").addEventListener("click", () => {
    S.design = clone(original());
    $("checksums").checked = S.design.checksums;
    $("new-round").checked = S.design.newRound;
    designChanged();
  });
  $("pay-form").addEventListener("submit", (e) => {
    e.preventDefault();
    addTxn(formTxn("pay"));
  });
  $("open-form").addEventListener("submit", (e) => {
    e.preventDefault();
    addTxn(formTxn("open"));
  });
  $("go-fix").addEventListener("click", () => setPart("fix"));
  $("result-fix").addEventListener("click", () => setPart("fix"));
  $("next").addEventListener("click", () => openPuzzle(S.open + 1));
  $("add-empty").addEventListener("click", () => addTxn({ kind: "empty" }));
  window.addEventListener("hashchange", () => {
    const r = route();
    if (r !== S.open) openPuzzle(r);
  });
  window.addEventListener("resize", drawCord);
  window.addEventListener("load", drawCord);
  document.fonts?.ready.then(drawCord);

  const plug = $("plug");
  let drag = null;
  let dragged = false;
  plug.addEventListener("pointerdown", (e) => {
    drag = { x: e.clientX, y: e.clientY };
    dragged = false;
    plug.setPointerCapture(e.pointerId);
  });
  plug.addEventListener("pointermove", (e) => {
    if (!drag) return;
    if (Math.hypot(e.clientX - drag.x, e.clientY - drag.y) > 28) {
      drag = null;
      dragged = true;
      if (S.state.power) pull();
    }
  });
  plug.addEventListener("pointerup", () => (drag = null));
  plug.addEventListener("click", () => {
    if (dragged) {
      dragged = false;
      return;
    }
    if (S.state.power) pull();
    else plugIn();
  });
}

async function main() {
  setupTip($("tip"));
  loadSolved();
  S.engine = await Engine.load(new URL("unplugged.wasm", import.meta.url));
  const data = S.engine.puzzles();
  S.puzzles = data.puzzles;
  S.sound = data.sound;
  buildPicker();
  wire();
  openPuzzle(route());
  document.body.classList.add("ready");
  window.unplugged = S;
}

main().catch((error) => {
  document.getElementById("say").textContent = `The database could not start: ${error.message}`;
});
