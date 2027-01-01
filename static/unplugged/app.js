// The page: puzzles, the machine and its controls, the steps, and the checker.
import {
  Engine,
  EMPTY_NOTE,
  EMPTY_STEPS,
  EMPTY_TEXT,
  PAY_NOTE,
  PAY_STEPS,
  PAY_TEXT,
  asked,
  validName,
} from "./engine.js";
import { drawData, drawLog, drawMemory, setupTip } from "./machine.js";
import { ABOUT, ALL_SOLVED, BENCH, BREAK, FIX, REPAIR, WHY, coach } from "./words.js";

const $ = (id) => document.getElementById(id);

const params = new URLSearchParams(location.search);
const PACED = params.has("pace");
/** Milliseconds between the steps that the page takes by itself. */
const PACE = PACED ? Number(params.get("pace")) : 700;
/** The same for the last steps of an example, which are the ones to watch. */
const WATCH = PACED ? PACE : 1600;
const REDUCED = matchMedia("(prefers-reduced-motion: reduce)").matches;

const svg = (path) =>
  `<svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true" focusable="false"><path d="${path}" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
const ICONS = {
  earlier: svg("M10 3L5 8l5 5"),
  later: svg("M6 3l5 5-5 5"),
  remove: svg("M4 4l8 8M12 4l-8 8"),
};

const clone = (design) => ({ ...design, pay: [...design.pay], empty: [...design.empty] });
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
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
  /** What to say while an example is played, or null when none is. */
  playing: null,
  checkId: 0,
  failure: null,
  checked: null,
  /** The steps that show while a puzzle is broken: a title, the steps, and how many are done. */
  flow: null,
  /** What the last cut found: whether the customer had been told, and how many blocks were open. */
  cut: null,
  /** The verdict that was last shown, and at which step. */
  shown: null,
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
const isLast = () => S.open === S.puzzles.length - 1;
const puzzle = () => (isBench() ? null : S.puzzles[S.open]);
const original = () => (isBench() ? S.sound : puzzle().design);
/** Whether the steps can be changed. */
const editing = () => S.part === "fix" || isBench();
/** The design that the machine runs. */
const active = () => (editing() ? S.design : original());

function route() {
  const hash = location.hash.slice(1);
  if (hash === "workbench") return "bench";
  const n = Number(hash);
  return Number.isInteger(n) && n >= 1 && n <= S.puzzles.length ? n - 1 : 0;
}

function openPuzzle(which) {
  S.open = which;
  S.part = isBench() ? "fix" : "break";
  S.design = clone(original());
  S.list = isBench() ? [] : puzzle().list.map((t) => ({ ...t }));
  forgetCheck();
  const target = isBench() ? "#workbench" : `#${which + 1}`;
  if (location.hash !== target) history.replaceState(null, "", target);
  // the emptying of the log is out of the way when the mistake is in the steps of a payment
  $("more").open = isBench() || same(original().pay, S.sound.pay);
  restart();
  renderChrome();
}

function setPart(part) {
  S.part = part;
  forgetCheck();
  restart();
  renderChrome();
}

/** A new machine with the design that is showing and the transactions so far. */
function restart() {
  stopRun();
  S.token++;
  S.playing = null;
  S.foreign = false;
  S.machine = S.engine.machine(active(), S.list);
  S.groups = [];
  S.picks = [];
  S.flow = null;
  S.cut = null;
  S.shown = null;
  S.state = S.machine.state();
  render();
}

// ---------------------------------------------------------------- drawing

function renderChrome() {
  const p = puzzle();
  const bench = isBench();
  document.body.classList.toggle("bench", bench);
  document.body.classList.toggle("editing", editing());
  $("task-title").textContent = bench ? "Workbench" : p.title;
  $("parts").hidden = bench;
  $("part-break").setAttribute("aria-pressed", String(S.part === "break"));
  $("part-fix").setAttribute("aria-pressed", String(S.part === "fix"));
  $("task-text").textContent = bench ? BENCH : S.part === "fix" ? FIX : `${ABOUT[S.open]} ${BREAK}`;
  $("how-row").hidden = editing();
  $("how-text").textContent = "";
  $("more").hidden = !editing();
  $("check-row").hidden = !editing();
  $("check-out").hidden = true;
  $("repair").hidden = bench;
  $("bench").hidden = !bench;
  $("pick").value = String(bench ? "bench" : S.open);
  [...$("puzzles").children].forEach((li, i) => {
    const b = li.firstChild;
    if (i === S.open) b.setAttribute("aria-current", "page");
    else b.removeAttribute("aria-current");
  });
  if (bench) $("workbench-link").setAttribute("aria-current", "page");
  else $("workbench-link").removeAttribute("aria-current");
  renderMarks();
  renderDesign();
}

/** Which puzzles are solved, in the lists of them, and why this one's mistake matters. */
function renderMarks() {
  [...$("puzzles").children].forEach((li, i) => {
    li.lastChild.hidden = !S.solved.has(i);
  });
  [...$("pick").options].forEach((o) => {
    if (o.value === "bench") return;
    const i = Number(o.value);
    o.textContent = `${i + 1}. ${S.puzzles[i].title}${S.solved.has(i) ? " (solved)" : ""}`;
  });
}

function textElement(tag, text, className) {
  const e = document.createElement(tag);
  e.textContent = text;
  if (className) e.className = className;
  return e;
}

/** The first payment that is still waiting. */
const nextWaiting = (state) => state.payments.find((p) => p.state === "waiting");

/** The payment that is under way, or the last one that began. */
const current = (state) => state.payments.findLast((p) => p.state !== "waiting");

/** Blocks with a write that may not be on the disk. */
const striped = (state) => (state.power ? [...state.log, ...state.data].filter((b) => b.unsynced).length : 0);

/** The verdict, until the next step after it. */
function verdict(state) {
  const v = state.verdict;
  if (!v || !state.power || state.task === "recovery") {
    S.shown = null;
    return null;
  }
  const key = `${v.way} ${v.text}`;
  if (S.shown?.key !== key) S.shown = { key, steps: state.steps };
  return state.task === "idle" && S.shown.steps === state.steps ? v : null;
}

/** Which step comes next: the list it is in and where. */
function nextStep(state) {
  if (!state.power) return null;
  const design = active();
  const emptying = state.plan.length - design.empty.length;
  switch (state.task) {
    case "payment":
      return { list: "pay", i: state.at };
    case "emptying":
      return { list: "empty", i: state.at - emptying };
    case "recovery":
      return state.at === 0 ? { list: "read", i: 0 } : { list: "empty", i: state.at - 1 };
    default:
      return null;
  }
}

const EMPTY_LOG = "Empty the log";
const AFTER_POWER = "What the database does when the power is back";
const stepByStep = (text) => `${text}, step by step`;
const READ = { what: "Read the log", note: "Puts back every payment in it that is complete." };
const payStep = (id) => ({ what: PAY_TEXT[id], note: PAY_NOTE[id] });
const emptyStep = (id) => ({ what: EMPTY_TEXT[id], note: EMPTY_NOTE[id] });

/** Brings the steps that show while a puzzle is broken up to the state of the machine. */
function followFlow(state) {
  const { pay, empty } = active();
  const next = nextStep(state);
  if (!state.power) {
    if (S.flow) S.flow.stopped = true;
  } else if (state.task === "recovery") {
    S.flow = { title: AFTER_POWER, steps: [READ, ...empty.map(emptyStep)], at: state.at };
  } else if (next?.list === "pay") {
    S.flow = { title: stepByStep(current(state).text), steps: pay.map(payStep), at: next.i };
  } else if (next) {
    S.flow = { title: stepByStep(EMPTY_LOG), steps: empty.map(emptyStep), at: next.i };
  } else if (!S.flow) {
    const first = nextWaiting(state);
    const emptyFirst = first?.text === EMPTY_LOG;
    S.flow = {
      title: first ? stepByStep(first.text) : "",
      steps: emptyFirst ? empty.map(emptyStep) : pay.map(payStep),
      at: 0,
    };
  } else if (state.steps > 0) {
    // a database that can't be read stops after reading
    const stopped = state.verdict?.way === "broken";
    S.flow = { ...S.flow, at: stopped ? 1 : S.flow.steps.length, stopped };
  }
}

function card({ what, note }, className, tag) {
  const li = document.createElement("li");
  li.className = className;
  if (className === "next") li.setAttribute("aria-current", "step");
  li.append(textElement("span", what, "what"), textElement("span", note, "note"));
  if (tag) li.append(textElement("span", tag, "tag"));
  return li;
}

function renderDesign() {
  const box = $("design");
  const focused = document.activeElement?.dataset?.key;
  if (!editing()) {
    const { title, steps, at, stopped } = S.flow;
    $("steps-title").textContent = title;
    const ol = textElement("ol", "", "flow");
    ol.append(
      ...steps.map((step, i) => {
        if (i < at) return card(step, "done", "done");
        if (stopped) return card(step, "never", "not done");
        return i === at ? card(step, "next", "next") : card(step, "later", "");
      }),
    );
    box.replaceChildren(ol);
    return;
  }
  const next = S.state.steps > 0 ? nextStep(S.state) : null;
  $("steps-title").textContent = "The steps for each payment";
  $("checksums").checked = S.design.checksums;
  $("new-round").checked = S.design.newRound;
  $("reset-design").disabled = same(S.design, original());
  box.replaceChildren(editor("pay", next), addRow("pay"));
  const after = textElement("p", "The same steps follow when the power is back and the log has been read.", "about");
  $("design-more").replaceChildren(
    textElement("h3", "The steps when the log is emptied"),
    editor("empty", next),
    addRow("empty"),
    after,
  );
  if (focused) $("steps").querySelector(`[data-key="${CSS.escape(focused)}"]`)?.focus();
}

/** A list of steps that can be changed. */
function editor(list, next) {
  const steps = S.design[list];
  if (!steps.length) return textElement("p", "No steps.");
  const ol = textElement("ol", "", "flow");
  ol.append(
    ...steps.map((id, i) => {
      const step = list === "pay" ? payStep(id) : emptyStep(id);
      const isNext = next?.list === list && next.i === i;
      const li = card(step, isNext ? "next" : "later", isNext ? "next" : "");
      li.append(editButtons(list, i, steps.length, step.what));
      return li;
    }),
  );
  return ol;
}

function editButtons(list, i, n, text) {
  const wrap = textElement("span", "", "edit");
  const make = (act, label, disabled) => {
    const b = document.createElement("button");
    b.type = "button";
    b.className = act;
    b.disabled = disabled;
    b.dataset.key = `${list}-${i}-${act}`;
    b.title = label;
    b.setAttribute("aria-label", `${label}: ${text}`);
    b.innerHTML = ICONS[act];
    b.addEventListener("click", () => edit(list, i, act));
    return b;
  };
  wrap.append(
    make("earlier", "Move earlier", i === 0),
    make("later", "Move later", i === n - 1),
    make("remove", "Remove", false),
  );
  return wrap;
}

function addRow(list) {
  const texts = list === "pay" ? PAY_TEXT : EMPTY_TEXT;
  const row = textElement("div", "", "row add");
  const select = document.createElement("select");
  select.id = `add-${list}`;
  select.setAttribute("aria-label", `Step to add ${list === "pay" ? "to each payment" : "when the log is emptied"}`);
  for (const id of list === "pay" ? PAY_STEPS : EMPTY_STEPS) {
    const o = textElement("option", texts[id]);
    o.value = id;
    select.append(o);
  }
  const button = textElement("button", "Add this step");
  button.type = "button";
  button.disabled = S.design[list].length >= 10;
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
  if (act === "remove") {
    steps.splice(i, 1);
    designChanged();
    return;
  }
  const j = act === "earlier" ? i - 1 : i + 1;
  [steps[i], steps[j]] = [steps[j], steps[i]];
  designChanged();
  // the focus goes with the step
  const button = (which) => $("steps").querySelector(`[data-key="${list}-${j}-${which}"]`);
  const to = button(act);
  (to.disabled ? button(act === "earlier" ? "later" : "earlier") : to).focus();
}

/** Drops a check that is under way, so that its answer is not shown, and what the last one found. */
function forgetCheck() {
  S.failure = null;
  S.checked = null;
  S.checkId++;
  worker?.postMessage({ id: S.checkId });
  $("check").disabled = false;
  $("check").classList.add("primary");
  $("how").disabled = false;
  $("check-out").hidden = true;
}

function designChanged() {
  forgetCheck();
  restart();
}

function render() {
  const s = S.state;
  followFlow(s);
  drawMemory($("memory"), s);
  drawLog($("log"), s, S.groups, S.picks, choose);
  drawData($("data"), s, S.groups, S.picks, choose);
  // with the power out that depends on which writes reached the disk
  $("log-used").textContent = s.power ? `${s.used} of ${s.log.length} blocks ${s.used === 1 ? "is" : "are"} in use.` : "";
  $("key-old").hidden = !document.querySelector(".blk.old");
  $("key-on").hidden = !s.power;
  $("key-out").hidden = !S.groups.length;
  document.body.classList.toggle("out", !s.power);
  renderNews(s);
  renderMoney(s);
  renderPayments(s);
  renderDesign();
  placePlug();
  drawCord();
}

/** What just happened, what to do now, and the controls, with the one to press next filled in. */
function renderNews(s) {
  const v = verdict(s);
  const failed = Boolean(v && !v.fine);
  if (failed && !editing()) S.broken.add(S.open);
  const news = coach({
    state: s,
    verdict: v,
    striped: striped(s),
    next: nextWaiting(s)?.text,
    last: s.task === "payment" ? active().pay[s.at - 1] : null,
    groups: S.groups.length,
    reached: S.picks.filter((p) => p > 0).length,
    cut: S.cut,
    editing: editing(),
    bench: isBench(),
    // the first puzzle says what to press until it has been broken
    guided: S.open === 0 && !editing() && !S.broken.has(0) && !S.solved.has(0),
    playing: S.playing,
  });
  $("news").className = `news ${v ? (v.fine ? "fine" : "failed") : ""}`;
  $("say").textContent = news.say;
  $("now").textContent = news.now;
  renderControls(s, news.press, failed && !editing());
}

function renderControls(s, press, broke) {
  const had = $("controls").contains(document.activeElement);
  const out = !s.power;
  const waiting = nextWaiting(s);
  $("result-fix").hidden = !broke;
  for (const id of ["step", "run", "pull"]) $(id).hidden = out || broke;
  $("step").disabled = $("run").disabled = s.task === "idle" && !waiting;
  for (const id of ["all", "none", "shuffle"]) $(id).hidden = !out || !S.groups.length || Boolean(S.playing);
  $("plug-in").hidden = !out;
  $("again").disabled = s.steps === 0 && s.power;
  const payment = s.task === "payment" || (s.task === "idle" && waiting?.text !== EMPTY_LOG);
  $("run").textContent = S.running ? "Stop" : payment ? "Finish the payment" : "Finish";
  for (const b of $("controls").children) b.classList.toggle("press", b.id === press);
  if (had && (document.activeElement.hidden || document.activeElement.disabled || document.activeElement === document.body)) {
    const usable = (id) => !$(id).hidden && !$(id).disabled;
    const to = ["result-fix", "plug-in", "step", "again", "pull"].find(usable);
    if (to) $(to).focus({ preventScroll: true });
  }
}

function renderMoney(s) {
  const body = $("accounts").tBodies[0];
  const total = $("total");
  if (s.accounts) {
    body.replaceChildren(
      ...s.accounts.map((a) => {
        const tr = document.createElement("tr");
        tr.append(textElement("th", a.name), textElement("td", String(a.coins)));
        tr.firstChild.scope = "row";
        return tr;
      }),
    );
    const wrong = s.total !== S.total;
    total.textContent = wrong ? `${s.total}, should be ${S.total}` : String(s.total);
    total.classList.toggle("wrong", wrong);
    $("names").replaceChildren(
      ...s.accounts.map((a) => {
        const o = document.createElement("option");
        o.value = a.name;
        return o;
      }),
    );
  } else {
    const tr = document.createElement("tr");
    tr.append(textElement("td", s.power ? "They can't be read." : "They were in memory."));
    tr.firstChild.colSpan = 2;
    body.replaceChildren(tr);
    total.textContent = "";
  }
  $("accounts").classList.toggle("dark", !s.accounts);
}

function renderPayments(s) {
  const list = $("payments");
  if (!s.payments.length) {
    list.replaceChildren(textElement("li", "Nothing added yet.", "none"));
    return;
  }
  list.replaceChildren(
    ...s.payments.map((p) => {
      const li = textElement("li", "", `st-${p.state}`);
      li.append(textElement("span", p.text, "what"), textElement("span", p.words, "state"));
      if (p.why) li.append(textElement("span", p.why, "why"));
      return li;
    }),
  );
}

// ---------------------------------------------------------------- stepping

function stopRun() {
  S.running = false;
  clearTimeout(S.timer);
  S.timer = 0;
}

function doStep() {
  const before = S.state.steps;
  S.state = S.machine.step();
  render();
  return S.state.steps !== before;
}

/** Goes on until the payment or the recovery is done, with the first step at once or after a pause. */
function startRun(wait = 0) {
  if (!S.state.power) return;
  S.running = true;
  const tick = () => {
    const moved = doStep();
    if (!moved || S.state.task === "idle") {
      stopRun();
      render();
    } else S.timer = setTimeout(tick, PACE);
  };
  if (wait) {
    render();
    S.timer = setTimeout(tick, wait);
  } else tick();
}

function pull() {
  if (!S.state.power) return;
  stopRun();
  const told = current(S.state)?.state === "confirmed";
  S.state = S.machine.cut();
  S.groups = S.state.groups;
  S.picks = S.groups.map(() => 0);
  S.cut = { told, groups: S.groups.length };
  render();
  if (S.groups.length) reveal(document.querySelector(".disk"), document.querySelector(".blk.choose"));
}

/**
 * Brings an element into the part of the window that the controls leave free, when it is not, or
 * the part of it that matters when there is no room for all of it.
 */
function reveal(element, part) {
  const bar = $("bar").getBoundingClientRect();
  const below = getComputedStyle($("bar")).position === "fixed";
  // where the bar sticks when it is above
  const top = below ? 0 : bar.height + 8;
  const bottom = below ? bar.top : window.innerHeight;
  const all = element.getBoundingClientRect();
  const r = all.height <= bottom - top ? all : part.getBoundingClientRect();
  if (r.top >= Math.max(top, below ? 0 : bar.bottom) && r.bottom <= bottom) return;
  const by = r.top + r.height / 2 - (top + bottom) / 2;
  window.scrollTo({ top: Math.max(0, window.scrollY + by), behavior: REDUCED ? "auto" : "smooth" });
}

/** At the first step, brings the log into view, and as much of what is above it as there is room for. */
function revealMachine() {
  const log = $("log").getBoundingClientRect();
  const below = getComputedStyle($("bar")).position === "fixed";
  const bottom = below ? $("bar").getBoundingClientRect().top : window.innerHeight;
  if (log.top >= 0 && log.bottom <= bottom) return;
  const from = $(editing() ? "bar" : "steps").getBoundingClientRect().top - 8;
  const by = Math.max(from, log.bottom + 8 - bottom);
  window.scrollTo({ top: Math.max(0, window.scrollY + by), behavior: REDUCED ? "auto" : "smooth" });
}

/** A block with writes that were not synced: cycles through what it may hold. */
function choose(b) {
  const gi = Number(b.dataset.group);
  const g = S.groups[gi];
  if (!g || S.playing) return;
  S.picks[gi] = (S.picks[gi] + 1) % (g.values.length + 1);
  render();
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
  // no taller than the cord, so that the page can get shorter again
  const height = Math.ceil(ey + 10);
  svg.setAttribute("height", String(height));
  svg.setAttribute("width", String(doc.clientWidth));
  svg.setAttribute("viewBox", `0 0 ${doc.clientWidth} ${height}`);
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
      return `Found a way to end with accounts that are wrong, ${tries}.`;
    case "broken":
      return `Found a way to make the database unreadable, ${tries}.`;
    case "silent":
      return `Found a payment that is never confirmed, ${tries}.`;
    default:
      return `Found a way to fill the log so that it can't be emptied, ${tries}.`;
  }
}

const syncs = (design) => design.pay.filter((id) => id.startsWith("sync-")).length;

async function checkIt() {
  const design = clone(S.design);
  const list = S.list.map((t) => ({ ...t }));
  restart();
  S.checked = { design, list };
  S.failure = null;
  $("check-out").hidden = false;
  $("check-out").className = "";
  $("show").hidden = $("next").hidden = $("why").hidden = true;
  $("progress").hidden = false;
  $("progress").value = 0;
  $("check-text").textContent = "Trying every way to lose power.";
  $("check").disabled = true;
  $("check").classList.add("primary");
  const result = await check(design, list, (m) => {
    $("progress").value = m.progress;
    if (m.state === "running") $("check-text").textContent = `Tried ${number(m.tried)} ways to lose power so far.`;
  });
  $("check").disabled = false;
  $("progress").hidden = true;
  S.checked.result = result;
  if (result.state === "passed") {
    const n = syncs(design);
    const extra = n > 1 ? ` Each payment takes ${n} syncs. One is enough.` : ` Each payment takes ${n} sync${n === 1 ? "" : "s"}.`;
    $("check-text").textContent = `Tried ${number(result.tried)} ways to lose power. Every confirmed payment survived.${extra}`;
    $("check-out").className = "passed";
    // the next puzzle is what to press now
    $("check").classList.toggle("primary", isBench());
    if (!isBench()) {
      if (!S.solved.has(S.open)) {
        S.solved.add(S.open);
        saveSolved();
        renderMarks();
      }
      const why = [textElement("h3", "Solved. This was the mistake:"), textElement("p", WHY[S.open])];
      if (S.puzzles.every((_, i) => S.solved.has(i))) why.push(textElement("p", ALL_SOLVED, "all"));
      $("why").replaceChildren(...why);
      $("why").hidden = false;
      $("next").textContent = isLast() ? "Open the workbench" : "Next puzzle";
      $("next").hidden = false;
    }
  } else if (result.state === "failed") {
    S.failure = result.failure;
    const f = result.failure;
    const other = f.own ? "" : `With other payments: ${f.with.map((t) => asked(t)).join(", ")}. `;
    $("check-text").textContent = `${other}${failureSentence(f)}`;
    $("check-out").className = "found";
    $("show").hidden = false;
  } else {
    $("check-text").textContent = `There are more ways to lose power than can be tried here (${number(result.ways)} at one moment).`;
  }
  $("check-out").scrollIntoView({ block: "nearest", behavior: REDUCED ? "auto" : "smooth" });
}

/** Puts a repair in the place of the visitor's steps, and says what is different. */
function showRepair() {
  S.design = clone(S.sound);
  designChanged();
  $("check-out").hidden = false;
  $("check-out").className = "";
  $("show").hidden = $("next").hidden = $("why").hidden = $("progress").hidden = true;
  $("check-text").textContent = `${REPAIR[S.open]} Press Check it to see whether it works.`;
}

/** Plays a failure on a machine: the checker's example, with its pauses. */
async function play(design, list, failure) {
  stopRun();
  const token = ++S.token;
  const wait = async (ms) => {
    await pause(ms);
    return token === S.token;
  };
  S.foreign = !failure.own;
  S.machine = S.engine.machine(design, S.foreign ? failure.with : list);
  S.groups = [];
  S.picks = [];
  S.flow = null;
  S.cut = null;
  S.shown = null;
  S.playing = "steps";
  S.state = S.machine.state();
  render();
  revealMachine();
  const cutAndSettle = async (picks) => {
    if (!(await wait(WATCH))) return false;
    S.playing = "cut";
    S.state = S.machine.cut();
    S.groups = S.state.groups;
    S.picks = S.groups.map(() => 0);
    render();
    if (!(await wait(WATCH))) return false;
    S.playing = "settled";
    S.picks = S.groups.map((_, i) => picks[i] ?? 0);
    render();
    if (!(await wait(WATCH * 1.5))) return false;
    S.playing = "steps";
    plugIn();
    return true;
  };
  // the steps long before the cut go by faster
  const steps = async (n) => {
    for (let i = 0; i < n; i++) {
      if (!(await wait(n - i > 5 ? PACE : WATCH))) return false;
      S.state = S.machine.step();
      render();
    }
    return true;
  };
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
  S.playing = null;
  render();
}

async function showHow() {
  const text = $("how-text");
  text.textContent = "Looking for a way.";
  $("how").disabled = true;
  const result = await check(original(), puzzle().list, () => {});
  $("how").disabled = false;
  if (result.state !== "failed" || !result.failure.own) {
    console.error("The checker found no way to lose power with the puzzle's own design.");
    text.textContent = "";
    return;
  }
  text.textContent = failureSentence(result.failure);
  await play(original(), S.list, result.failure);
}

async function showMe() {
  const { design, list, result } = S.checked;
  if (result?.state === "failed") await play(design, list, result.failure);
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
  takeOver();
  txn.text = asked(txn);
  S.list.push(txn);
  if (S.foreign) restart();
  else S.machine.push(txn);
  S.state = S.machine.state();
  forgetCheck();
  render();
}

const formTxn = (kind, from, to, coins) => ({
  kind,
  from: $(from).value.trim(),
  to: $(to).value.trim(),
  coins: Number($(coins).value),
});

// ---------------------------------------------------------------- wiring

function buildPicker() {
  const list = $("puzzles");
  const select = $("pick");
  S.puzzles.forEach((p, i) => {
    const li = document.createElement("li");
    const b = textElement("button", p.title, "pick");
    b.type = "button";
    b.addEventListener("click", () => openPuzzle(i));
    li.append(b, textElement("span", "solved", "solved"));
    list.append(li);
    const o = document.createElement("option");
    o.value = String(i);
    select.append(o);
  });
  const o = textElement("option", "Workbench");
  o.value = "bench";
  select.append(o);
  select.addEventListener("change", () => openPuzzle(select.value === "bench" ? "bench" : Number(select.value)));
  $("workbench-link").addEventListener("click", () => openPuzzle("bench"));
}

/** The visitor uses the machine, so an example that is being played stops where it is. */
function takeOver() {
  if (!S.playing) return;
  S.token++;
  S.playing = null;
}

function wire() {
  const on = (id, act) =>
    $(id).addEventListener("click", () => {
      takeOver();
      act();
    });
  on("step", () => {
    stopRun();
    if (S.state.steps === 0) revealMachine();
    doStep();
  });
  on("run", () => {
    if (S.running) {
      stopRun();
      render();
      return;
    }
    if (S.state.steps === 0) revealMachine();
    startRun();
  });
  const pullOrPlugIn = () => {
    if (S.state.power) return pull();
    plugIn();
    startRun(PACE);
  };
  on("pull", pullOrPlugIn);
  on("plug-in", pullOrPlugIn);
  on("again", restart);
  on("shuffle", () => setPicks((g) => Math.floor(Math.random() * (g.values.length + 1))));
  on("all", () => setPicks((g) => g.values.length));
  on("none", () => setPicks(() => 0));
  on("result-fix", () => {
    setPart("fix");
    document.querySelector(".task").scrollIntoView({ block: "nearest", behavior: REDUCED ? "auto" : "smooth" });
  });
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
  $("repair").addEventListener("click", showRepair);
  $("reset-design").addEventListener("click", () => {
    S.design = clone(original());
    designChanged();
  });
  $("pay-form").addEventListener("submit", (e) => {
    e.preventDefault();
    addTxn(formTxn("pay", "pay-from", "pay-to", "pay-coins"));
  });
  $("open-form").addEventListener("submit", (e) => {
    e.preventDefault();
    addTxn(formTxn("open", "open-from", "open-name", "open-coins"));
  });
  $("next").addEventListener("click", () => {
    openPuzzle(isLast() ? "bench" : S.open + 1);
    window.scrollTo({ top: 0, behavior: REDUCED ? "auto" : "smooth" });
  });
  $("add-empty").addEventListener("click", () => addTxn({ kind: "empty" }));
  $("more").addEventListener("toggle", drawCord);
  window.addEventListener("hashchange", () => {
    const r = route();
    if (r !== S.open) openPuzzle(r);
  });
  window.addEventListener("resize", () => {
    // a row may have more blocks now, or fewer
    drawLog($("log"), S.state, S.groups, S.picks, choose);
    drawCord();
  });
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
      takeOver();
      if (S.state.power) pull();
    }
  });
  plug.addEventListener("pointerup", () => (drag = null));
  plug.addEventListener("click", () => {
    if (dragged) {
      dragged = false;
      return;
    }
    takeOver();
    pullOrPlugIn();
  });
}

async function main() {
  setupTip($("tip"));
  loadSolved();
  S.engine = await Engine.load(new URL("unplugged.wasm", import.meta.url));
  const data = S.engine.puzzles();
  S.puzzles = data.puzzles;
  S.sound = data.sound;
  S.total = S.engine.machine(S.sound, []).state().total;
  buildPicker();
  wire();
  openPuzzle(route());
  document.body.classList.add("ready");
  window.unplugged = S;
}

main().catch((error) => {
  $("say").textContent = `The database could not start: ${error.message}`;
  document.body.classList.add("stopped");
});
