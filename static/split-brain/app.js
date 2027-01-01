import { Engine, rulesBits, setupOf } from "./engine.js";
import { HOW, INTRO, LEVELS, PROOF, PROOF_TEXT, RULES, WORKBENCH_TEXT } from "./levels.js";
import * as W from "./words.js";

const $ = (id) => document.getElementById(id);
const LETTERS = "ABCD";
const STORE = "split-brain";
const LEVEL_11_STATES = 1_295_641;

const params = new URLSearchParams(location.search);
// How many states the checker tries for a hint, a give up, or the workbench; `?limit=` makes it small.
const HINT_LIMIT = Number(params.get("limit")) || 1_300_000;
const reduced = matchMedia("(prefers-reduced-motion: reduce)").matches;
// The time between the moves of a shown way: long enough to read a sentence, also with reduced motion.
const pace = params.has("pace") ? Number(params.get("pace")) : 1500;
const motion = !reduced && pace !== 0;

function h(tag, props = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v == null || v === false) continue;
    if (k === "class") el.className = v;
    else if (k.startsWith("on")) el.addEventListener(k.slice(2), v);
    else el.setAttribute(k, v === true ? "" : v);
  }
  for (const kid of kids.flat()) if (kid != null && kid !== false) el.append(kid);
  return el;
}

const link = (href, text) => h("a", { href, rel: "noopener" }, text);

// What is kept between visits. Storage that throws loses only this.

function readStore() {
  try {
    return JSON.parse(localStorage.getItem(STORE)) ?? {};
  } catch {
    return {};
  }
}

function writeStore() {
  try {
    localStorage.setItem(
      STORE,
      JSON.stringify({ solved: [...ui.solved], best: ui.best, seen: [...ui.seen] }),
    );
  } catch {
    // The page works without it.
  }
}

const kept = readStore();

const ui = {
  engine: null,
  catalog: null,
  level: 1,
  game: null,
  moves: [],
  solved: new Set(kept.solved ?? []),
  best: kept.best ?? {},
  seen: new Set(kept.seen ?? []),
  shown: false,
  hint: null,
  giveUp: null,
  bench: null,
  benchSearch: null,
  playToken: 0,
  playing: null,
  skip: false,
  folds: new Set(),
  howOpen: false,
  pace,
};
// The handle that the page's tests use. `render` is for a test that sets a state that the game does not reach by itself.
ui.render = (options) => render(options);
window.splitBrain = ui;

// The checker, in a worker that is replaced when a search is cancelled

let worker = null;
let searchId = 0;

function search(job, onUpdate) {
  cancelSearch();
  const id = searchId;
  worker = new Worker(new URL("worker.js", import.meta.url), { type: "module" });
  worker.onmessage = (event) => event.data.id === id && onUpdate(event.data);
  worker.onerror = () => onUpdate({ id, state: "error" });
  worker.postMessage({ id, ...job });
}

function cancelSearch() {
  searchId++;
  worker?.terminate();
  worker = null;
}

// The game

const level = () => (ui.level === "workbench" ? null : ui.catalog.levels[ui.level - 1]);
const isWorkbench = () => ui.level === "workbench";
const levelNumber = () => (isWorkbench() ? 0 : ui.level);

function setGame(game) {
  ui.game = game;
  ui.texts = W.sentences(game);
  ui.info = W.replay(game.history, game.setup);
}

function stopEverything() {
  ui.playToken++;
  ui.playing = null;
  cancelSearch();
  ui.hint = null;
  ui.giveUp = null;
  ui.benchSearch = null;
}

/** `focus` is where the keyboard focus goes: "title" for the task's title, "level" for the level's button. */
function open(which, { fromHash = false, focus = "none" } = {}) {
  stopEverything();
  ui.level = which;
  ui.shown = false;
  ui.moves = [];
  ui.folds = new Set();
  if (which === "workbench") {
    ui.bench ??= { rules: Array(10).fill(true), servers: 3, bookings: 1, restarts: 1, copies: 1 };
    setGame(startBench());
  } else {
    setGame(ui.engine.level(which));
  }
  const hash = which === "workbench" ? "#workbench" : `#${which}`;
  if (!fromHash && location.hash !== hash) history.replaceState(null, "", hash);
  render({ focus });
  window.scrollTo(0, 0);
  scrollLevelsToOpen();
}

function benchSetup() {
  const b = ui.bench;
  return { servers: b.servers, bookings: b.bookings, restarts: b.restarts, copies: b.copies, rounds: 4, rules: rulesBits(b.rules) };
}

function startBench() {
  return ui.engine.custom(benchSetup());
}

function replace(game, moves) {
  ui.moves = moves;
  setGame(game);
  ui.hint = null;
}

function afterFailure() {
  const f = ui.game.failure;
  if (!f) return;
  const n = levelNumber();
  if (n && !ui.shown) {
    ui.solved.add(n);
    const best = ui.best[n];
    if (best == null || ui.moves.length < best) ui.best[n] = ui.moves.length;
    writeStore();
  }
}

/** Makes a move. False when it can't be made. */
function play(mv) {
  const before = captureMail();
  const message = ui.game.messages.find((m) => m.id === mv.arg);
  const server = mv.move === "deliver" || mv.move === "copy" ? message?.to : LETTERS[mv.arg];
  const game = ui.engine.move(mv);
  if (!game) return false;
  ui.moves.push(mv);
  setGame(game);
  ui.hint = null;
  afterFailure();
  render({ focus: focusAfter(mv, server), before, mv });
  if (motion) ringCard(game.history.at(-1)?.actor);
  return true;
}

/** A move that the player makes. What comes of a way that was shown is the player's from then on. */
function press(mv) {
  ui.shown = false;
  play(mv);
}

/** A ring in the tone of the server that the last move changed, for a moment. */
function ringCard(server) {
  document.querySelector(`.card[data-server="${server}"]`)?.classList.add("ring");
}

function undo() {
  ui.playToken++;
  ui.playing = null;
  if (ui.moves.length === 0) return;
  goBack(ui.moves.length - 1);
}

function goBack(n) {
  ui.playToken++;
  ui.playing = null;
  cancelSearch();
  ui.giveUp = null;
  const game = ui.engine.back(n);
  if (!game) return;
  replace(game, ui.moves.slice(0, n));
  render({ focus: "bar" });
}

function startAgain() {
  ui.playToken++;
  ui.playing = null;
  cancelSearch();
  ui.giveUp = null;
  ui.shown = false;
  ui.folds = new Set();
  const game = ui.engine.back(0);
  replace(game, []);
  render({ focus: "bar" });
}

const indexOf = (letter) => LETTERS.indexOf(letter);

/** What the least way that the checker found plays like, a move at a time, with the bar telling where it is. */
async function playWay(moves) {
  const token = ++ui.playToken;
  cancelSearch();
  ui.giveUp = null;
  ui.shown = true;
  ui.skip = false;
  ui.folds = new Set();
  replace(ui.engine.back(0), []);
  ui.playing = { total: moves.length };
  render({ focus: "playing" });
  $("bar").scrollIntoView({ block: "nearest" });
  for (const mv of moves) {
    if (pace && !ui.skip) await new Promise((resolve) => setTimeout(resolve, pace));
    if (token !== ui.playToken) return;
    if (!play(mv)) break;
  }
  if (token === ui.playToken) {
    ui.playing = null;
    render({ focus: ui.game.failure ? "result" : "bar" });
  }
}

/** Stops a shown way where it is. */
function stopWay() {
  if (!ui.playing) return;
  ui.playToken++;
  ui.playing = null;
  render({ focus: "bar" });
}

function skipWay() {
  ui.skip = true;
}

// Hint, the level 11 search, and the workbench's checker

function commonPrefix() {
  const way = level()?.way;
  if (!way) return 0;
  let n = 0;
  while (n < ui.moves.length && n < way.length && way[n].move === ui.moves[n].move && way[n].arg === ui.moves[n].arg) n++;
  return n;
}

function jobFor(moves, limit) {
  return isWorkbench()
    ? { setup: ui.game.setup, moves, limit }
    : { level: ui.level, moves, limit };
}

function askForHint() {
  if (ui.game.failure) return;
  ui.hint = { state: "running", tried: 0 };
  renderBar();
  search(jobFor(ui.moves, HINT_LIMIT), (r) => {
    if (r.state === "running") {
      ui.hint = { state: "running", tried: r.tried };
    } else if (r.state === "found") {
      ui.hint = { state: "found", way: r.moves, tried: r.tried };
    } else {
      ui.hint = { state: r.state, tried: r.tried ?? 0, back: commonPrefix() };
    }
    renderBar();
    renderDeskMarks();
    // The bar has grown by the hint, so what it marks may be behind it.
    if (r.state === "found") requestAnimationFrame(showHinted);
  });
}

/** Scrolls to what the hint marks, if it is off the screen or behind the bar. */
function showHinted() {
  measureBar();
  document.querySelector(".hinted")?.scrollIntoView({ block: "nearest", behavior: motion ? "smooth" : "auto" });
}

function giveUp() {
  ui.giveUp = { tried: 0, state: "running" };
  renderBar();
  search(jobFor([], HINT_LIMIT), (r) => {
    ui.giveUp = { ...r, tried: r.tried ?? 0 };
    if (r.state === "none") {
      ui.solved.add(11);
      writeStore();
    }
    render({ focus: "none" });
  });
}

function stopGiveUp() {
  cancelSearch();
  ui.giveUp = null;
  renderBar();
}

function checkBench() {
  ui.benchSearch = { state: "running", tried: 0 };
  renderBench();
  search({ setup: ui.game.setup, moves: [], limit: HINT_LIMIT }, (r) => {
    ui.benchSearch = { ...r, tried: r.tried ?? 0 };
    renderBench();
  });
}

function stopBench() {
  cancelSearch();
  ui.benchSearch = null;
  renderBench();
}

// Drawing

const toneOf = (letter) => `s${indexOf(letter)}`;

function render({ focus = "none", before = null, mv = null } = {}) {
  if (ui.playing) focus = "playing";
  renderTop();
  renderLevels();
  renderTask();
  renderBench();
  renderBar();
  renderDesk();
  renderCustomers();
  renderHistory();
  renderResult();
  placeBar();
  document.body.classList.toggle("failed", Boolean(ui.game.failure));
  animate(before, mv);
  restoreFocus(focus);
}

function renderLevels() {
  const list = $("level-list");
  list.replaceChildren(
    ...ui.catalog.levels.map((l, i) => {
      const n = i + 1;
      const solved = ui.solved.has(n);
      const label = `Level ${n}, ${l.name}${solved ? ", solved" : ""}`;
      return h(
        "li",
        {},
        h(
          "button",
          {
            type: "button",
            class: `level${solved ? " solved" : ""}`,
            "aria-label": label,
            "aria-current": ui.level === n ? "true" : null,
            title: l.name,
            "data-level": n,
            onclick: () => open(n, { focus: "level" }),
          },
          String(n),
        ),
      );
    }),
  );
  const bench = $("workbench-link");
  if (isWorkbench()) bench.setAttribute("aria-current", "true");
  else bench.removeAttribute("aria-current");
}

/** The intro is whole until the first level is solved, then "How it works" stands beside the title. */
function renderTop() {
  const intro = !isWorkbench() && ui.level === 1 && !ui.solved.has(1);
  $("top").classList.toggle("intro-on", intro);
  $("intro").hidden = !intro;
  $("how").hidden = !ui.howOpen;
  $("how-button").setAttribute("aria-expanded", String(ui.howOpen));
}

/** On a phone the levels are one row that scrolls sideways: the open one is brought into view, a number cut at the edge. */
function scrollLevelsToOpen() {
  const nav = $("levels");
  if (nav.scrollWidth <= nav.clientWidth) return;
  const open = isWorkbench() ? $("workbench-link") : nav.querySelector(`[data-level="${ui.level}"]`);
  if (!open) return;
  const target = open.offsetLeft - (nav.clientWidth - open.offsetWidth) / 2;
  nav.scrollLeft = Math.max(0, target);
}

function renderTask() {
  $("task").hidden = isWorkbench();
  if (isWorkbench()) return;
  const n = ui.level;
  const l = level();
  const copy = LEVELS[n];
  $("task-title").textContent = `Level ${n}. ${l.name}`;
  $("goal").replaceChildren(h("strong", {}, "Goal. "), copy.goal);
  $("mistake").replaceChildren(h("strong", {}, "Their mistake. "), copy.mistake);
  const hello = [];
  if (n === 1 && !ui.seen.has("timeout")) hello.push("timeout");
  if (ui.game.setup.restarts > 0 && !ui.seen.has("restart")) hello.push("restart");
  if (ui.game.setup.copies > 0 && !ui.seen.has("copies")) hello.push("copies");
  if (ui.game.setup.bookings > 0 && !ui.seen.has("bookings")) hello.push("bookings");
  $("notes").replaceChildren(...(hello.length ? [noteBox(hello)] : []));
}

/** One box for all the notes that are to be read, with one "Got it". */
function noteBox(keys) {
  return h(
    "div",
    { class: "note", "data-note": keys.join(" ") },
    h("div", { class: "note-text" }, keys.map((key) => h("p", {}, W.note(key, ui.game)))),
    h(
      "button",
      {
        type: "button",
        onclick: () => {
          for (const key of keys) ui.seen.add(key);
          writeStore();
          renderTask();
          renderBar();
          restoreFocus("bar");
        },
      },
      "Got it",
    ),
  );
}

function renderBench() {
  $("bench").hidden = !isWorkbench();
  if (!isWorkbench()) return;
  $("bench-text").textContent = WORKBENCH_TEXT;
  const rules = $("bench-rules");
  if (!rules.dataset.built) {
    rules.dataset.built = "yes";
    const list = h("div", { class: "rule-list" });
    RULES.forEach((name, i) => {
      list.append(
        h(
          "label",
          { class: "switch" },
          h("input", {
            type: "checkbox",
            checked: ui.bench.rules[i],
            "data-rule": i,
            onchange: (event) => {
              ui.bench.rules[i] = event.target.checked;
              restartBench();
            },
          }),
          h("span", { class: "rule-text" }, name),
          h("span", { class: "off", "aria-hidden": "true" }, "off"),
        ),
      );
    });
    rules.append(
      list,
      h(
        "button",
        {
          type: "button",
          id: "rules-all",
          onclick: () => {
            ui.bench.rules.fill(true);
            restartBench();
          },
        },
        "All on",
      ),
    );
    const fill = (id, key, max) => {
      const select = $(id);
      select.replaceChildren(...Array.from({ length: max + 1 }, (_, v) => h("option", { value: v, selected: ui.bench[key] === v }, String(v))));
      select.onchange = () => {
        ui.bench[key] = Number(select.value);
        restartBench();
      };
    };
    fill("bench-bookings", "bookings", 4);
    fill("bench-restarts", "restarts", 3);
    fill("bench-copies", "copies", 3);
    for (const input of document.querySelectorAll("input[name=servers]")) {
      input.onchange = () => {
        ui.bench.servers = Number(input.value);
        restartBench();
      };
    }
  }
  for (const input of rules.querySelectorAll("input[data-rule]")) {
    const on = ui.bench.rules[Number(input.dataset.rule)];
    input.checked = on;
    input.closest("label").classList.toggle("is-off", !on);
  }
  $("rules-all").disabled = ui.bench.rules.every(Boolean);
  const out = ui.benchSearch;
  $("bench-out").hidden = !out;
  $("bench-stop").hidden = out?.state !== "running";
  $("bench-check").disabled = out?.state === "running";
  if (!out) return;
  $("bench-progress").value = out.state === "running" ? Math.min(out.tried / HINT_LIMIT, 0.99) : 1;
  const show = $("bench-show");
  show.hidden = out.state !== "found";
  const limits = W.searchLimits(ui.game.setup);
  let text;
  if (out.state === "running") text = `Looking. It has tried ${W.format(out.tried)} situations so far.`;
  else if (out.state === "found") text = `Found a way to break them in ${W.moveCount(out.moves.length)}. There is no shorter one.`;
  else if (out.state === "none") text = `Nothing found. The checker tried all ${W.format(out.tried)} situations that are possible with ${limits}, and these servers made no mistake in any of them.`;
  else if (out.state === "limit") text = `Nothing found. The checker stopped after ${W.format(out.tried)} situations, which is as far as it looks. There may still be a longer way.`;
  else text = "The checker could not run.";
  $("bench-status").textContent = text;
}

function restartBench() {
  stopEverything();
  ui.moves = [];
  ui.shown = false;
  setGame(startBench());
  render({ focus: "none" });
}

function barLines() {
  const g = ui.game;
  const say = W.lastLine(g);
  const n = ui.level;
  let next;
  if (g.failure) next = "";
  else if (n === 11) next = "No mistake is known in these servers. Play, or press \"I give up\" and the checker tries every way.";
  else if (n === 1 && !ui.solved.has(1)) next = W.levelOneStep(g).text;
  else next = W.generalStep(g);
  return { say, next };
}

function renderBar() {
  const g = ui.game;
  let { say, next } = barLines();
  const playing = ui.playing;
  if (playing) {
    const done = ui.moves.length;
    say = done === 0 ? `Showing the shortest way, ${W.moveCount(playing.total)}.` : `Showing the shortest way, move ${done} of ${playing.total}.`;
    next = done === 0 ? "" : W.lastLine(g);
  }
  $("say").textContent = ui.giveUp ? "" : say;
  $("next").textContent = ui.giveUp ? "" : next;
  $("bar").hidden = false;
  $("controls").hidden = Boolean(playing);
  $("playing").hidden = !playing;
  $("count").textContent = W.moveCount(ui.moves.length);
  $("undo").disabled = ui.moves.length === 0;
  $("again").disabled = ui.moves.length === 0;
  $("hint-button").disabled = Boolean(ui.hint?.state === "running") || Boolean(g.failure);
  $("give-up").hidden = ui.level !== 11;
  $("give-up").disabled = Boolean(ui.giveUp);
  const out = ui.giveUp;
  $("give-up-out").hidden = !out || out.state !== "running";
  if (out?.state === "running") {
    $("give-up-progress").value = Math.min(out.tried / LEVEL_11_STATES, 0.99);
    $("give-up-status").textContent = `The checker has tried ${W.format(out.tried)} situations.`;
  }
  renderHint();
  const keys = [];
  if (!ui.seen.has("pale") && g.messages.some((m) => m.nothing)) keys.push("pale");
  if (!ui.seen.has("different") && W.differentRounds(g)) keys.push("different");
  $("bar-notes").replaceChildren(...(keys.length && !playing && !g.failure ? [noteBox(keys)] : []));
}

function renderHint() {
  const box = $("hint");
  const hint = ui.hint;
  box.hidden = !hint;
  if (!hint) return;
  const back = hint.state !== "running" && hint.state !== "found";
  const buttons = [];
  let text;
  if (hint.state === "running") {
    text = `Looking for the shortest way from here. The checker has tried ${W.format(hint.tried)} situations.`;
  } else if (hint.state === "found") {
    const first = hint.way[0];
    const rest = hint.way.length - 1;
    text = `Hint: ${W.moveText(first, ui.game)} ${rest === 0 ? "That breaks them." : `After that, ${rest} more ${rest === 1 ? "move is" : "moves are"} enough.`}`;
  } else if (hint.state === "none") {
    text = `From here these servers can't be broken anymore, as far as the checker looks. It tried ${W.format(hint.tried)} situations.`;
  } else if (hint.state === "limit") {
    text = `The checker tried ${W.format(hint.tried)} situations from here and found no way. That is as far as it looks.`;
  } else {
    text = "The checker could not run.";
  }
  if (back) {
    const n = hint.back;
    if (level()?.way && n < ui.moves.length) {
      buttons.push(h("button", { type: "button", id: "hint-back", onclick: () => goBack(n) }, "Go back to where it can still be done"));
    }
    buttons.push(h("button", { type: "button", id: "hint-again", onclick: startAgain }, "Start again"));
  }
  box.replaceChildren(h("p", {}, text), ...buttons, h("button", { type: "button", class: "quiet", onclick: () => { ui.hint = null; renderBar(); renderDeskMarks(); } }, "Close"));
}

// The desk

function crown() {
  const span = h("span", { class: "crown", "aria-hidden": "true" });
  span.innerHTML =
    '<svg viewBox="0 0 18 14" width="18" height="14" focusable="false"><path d="M1 12 L2 3 L6 7 L9 1 L12 7 L16 3 L17 12 Z" fill="currentColor"/></svg>';
  return span;
}

function ticket(entry, extra = "") {
  const c = W.customer(entry.id);
  return h(
    "li",
    { class: `ticket${entry.confirmed ? " confirmed" : ""}${extra}`, "aria-label": `${c.name}, round ${entry.round}${entry.confirmed ? ", confirmed" : ""}` },
    h("span", { class: "tname" }, c.name),
    h("span", { class: "tround" }, `round ${entry.round}`),
    entry.confirmed ? h("span", { class: "tick" }, "confirmed") : null,
  );
}

function markOf(server) {
  const f = ui.game.failure;
  if (!f) return null;
  if (f.kind === "two-leaders") {
    return f.leaders.some((c) => c.server === server.id) ? `One of two leaders of round ${f.round}` : null;
  }
  return f.leader?.server === server.id ? `Elected without ${W.customer(f.booking).name}'s booking` : null;
}

function serverCard(s) {
  const mark = markOf(s);
  const buttons = [];
  const left = ui.game.left;
  const act = (kind, text) =>
    h(
      "button",
      { type: "button", class: "act", "data-act": kind, "data-server": s.id, "aria-label": `${text} ${s.id}`, onclick: () => press({ move: kind, arg: indexOf(s.id) }) },
      text,
    );
  if (s.moves.includes("timeout")) buttons.push(act("timeout", "Time out"));
  if (ui.game.setup.restarts > 0) {
    buttons.push(s.moves.includes("restart") ? act("restart", "Restart") : null);
  }
  if (ui.game.setup.bookings > 0 && s.role === "leader") {
    buttons.push(left.bookings > 0 && s.moves.includes("book") ? act("book", "Take a booking") : null);
  }
  const unheard = W.unheardRound(s, ui.game);
  const voted = W.votedLine(s);
  return h(
    "div",
    {
      class: `card ${toneOf(s.id)} role-${s.role}${unheard ? " stale" : ""}${mark ? " mark" : ""}`,
      "data-server": s.id,
      tabindex: "-1",
    },
    h("div", { class: "head" }, h("span", { class: `badge ${toneOf(s.id)}` }, s.id), h("span", { class: "who" }, `Server ${s.id}`)),
    h("p", { class: "role" }, s.role === "leader" ? crown() : null, W.roleLine(s)),
    unheard ? h("p", { class: "unheard" }, W.unheardLine(unheard)) : null,
    voted ? h("p", { class: "voted" }, voted) : null,
    mark ? h("p", { class: "flag" }, mark) : null,
    h(
      "ul",
      { class: "list", "aria-label": `List of ${s.id}` },
      s.list.length === 0 ? h("li", { class: "empty" }, "List: empty") : s.list.map((e) => ticket(e)),
    ),
    buttons.length ? h("div", { class: "buttons" }, buttons) : null,
  );
}

function envelope(m) {
  const e = W.envelope(m);
  const why = W.reason(m);
  const hinted = ui.hint?.state === "found" && ["deliver", "copy"].includes(ui.hint.way[0].move) && ui.hint.way[0].arg === m.id;
  const copies = ui.game.left.copies > 0;
  const main = h(
    "button",
    {
      type: "button",
      class: `env ${toneOf(m.from)}${why ? " pale" : ""}${hinted && ui.hint.way[0].move === "deliver" ? " hinted" : ""}`,
      "data-msg": m.id,
      "data-deliver": m.id,
      // Once the servers have failed there is nothing more to deliver.
      disabled: Boolean(ui.game.failure),
      "aria-label": `${W.envelopeLabel(m)} Deliver.`,
      onclick: () => press({ move: "deliver", arg: m.id }),
    },
    h("span", { class: "etitle" }, e.title),
    h("span", { class: "esub" }, e.sub),
    why ? h("span", { class: "ewhy" }, why) : null,
  );
  const kids = [main];
  if (ui.game.setup.copies > 0 && !ui.game.failure) {
    kids.push(
      h(
        "button",
        {
          type: "button",
          class: `copy${hinted && ui.hint.way[0].move === "copy" ? " hinted" : ""}`,
          "data-copy": m.id,
          disabled: !copies,
          "aria-label": `Deliver, keep a copy. ${W.envelopeLabel(m)}`,
          onclick: () => press({ move: "copy", arg: m.id }),
        },
        "Keep a copy",
      ),
    );
  }
  return h("li", { class: `slot${kids.length > 1 ? " with-copy" : ""}` }, kids);
}

/** The mail of one server: what would do something, then a closed fold of what would change nothing. */
function mailList(s, mail) {
  if (mail.length === 0) return h("p", { class: "none" }, "No mail");
  const live = mail.filter((m) => !m.nothing);
  const folded = mail.filter((m) => m.nothing);
  const parts = [];
  if (live.length) parts.push(h("ul", {}, live.map(envelope)));
  if (folded.length) {
    const hinted = ui.hint?.state === "found" && folded.some((m) => m.id === ui.hint.way[0].arg && ["deliver", "copy"].includes(ui.hint.way[0].move));
    if (hinted) ui.folds.add(s.id);
    const fold = h(
      "details",
      { class: "fold", "data-server": s.id, open: ui.folds.has(s.id) },
      h("summary", {}, W.foldLine(folded)),
      h("ul", {}, folded.map(envelope)),
    );
    fold.addEventListener("toggle", () => (fold.open ? ui.folds.add(s.id) : ui.folds.delete(s.id)));
    parts.push(fold);
  }
  return h("div", { class: "mail-list" }, parts);
}

function renderDesk() {
  const g = ui.game;
  const desk = $("desk");
  desk.dataset.servers = g.servers.length;
  desk.style.setProperty("--n", g.servers.length);
  const f = g.failure;
  let split = -1;
  if (f?.kind === "two-leaders") {
    const at = f.leaders.map((c) => indexOf(c.server)).sort();
    split = at[1];
  }
  desk.classList.toggle("torn", split >= 0);
  const columns = g.servers.map((s, i) => {
    const mail = g.messages.filter((m) => m.to === s.id);
    return h(
      "section",
      { class: `col${split >= 0 ? (i < split ? " away-left" : " away-right") : ""}`, "aria-label": `Server ${s.id}` },
      serverCard(s),
      h(
        "div",
        { class: "mail" },
        h("h3", {}, `Mail for ${s.id}`),
        mailList(s, mail),
      ),
    );
  });
  desk.replaceChildren(...columns);
  if (split >= 0) {
    const tear = h("div", { class: "tear", "aria-hidden": "true", style: `left: ${(split / g.servers.length) * 100}%` });
    tear.innerHTML =
      '<svg viewBox="0 0 14 100" preserveAspectRatio="none" focusable="false"><path class="gap" d="M7 0 L3 8 L10 16 L4 25 L11 33 L3 42 L10 51 L4 60 L11 68 L3 77 L10 86 L5 94 L7 100 L9 100 L7 94 L12 86 L5 77 L12 68 L6 60 L12 51 L5 42 L12 33 L6 25 L12 16 L5 8 L9 0 Z"/><path class="edge" d="M7 0 L3 8 L10 16 L4 25 L11 33 L3 42 L10 51 L4 60 L11 68 L3 77 L10 86 L5 94 L7 100" /></svg>';
    desk.append(tear);
  }
  renderDeskMarks();
  $("left").textContent = W.leftLine(g.setup, g.left);
}

/** The hinted element is marked after the desk is drawn, and again when the hint arrives. A fold that holds it opens. */
function renderDeskMarks() {
  for (const el of document.querySelectorAll(".hinted")) el.classList.remove("hinted");
  const way = ui.hint?.state === "found" ? ui.hint.way : null;
  if (!way) return;
  const mv = way[0];
  let target;
  if (mv.move === "deliver") target = document.querySelector(`[data-deliver="${mv.arg}"]`);
  else if (mv.move === "copy") target = document.querySelector(`[data-copy="${mv.arg}"]`);
  else target = document.querySelector(`[data-act="${mv.move}"][data-server="${LETTERS[mv.arg]}"]`);
  const fold = target?.closest("details.fold");
  if (fold) fold.open = true;
  target?.classList.add("hinted");
}

function renderCustomers() {
  const list = $("customers");
  const n = ui.game.bookings.length;
  list.hidden = n === 0;
  list.replaceChildren(
    ...ui.game.bookings.map((b) => {
      const { name, seat, state } = W.customerLine(b);
      return h(
        "li",
        { class: `customer ${b.state}`, "aria-label": `${name}, ${seat}, ${state}` },
        h("span", { class: "tmain" }, h("strong", {}, name), h("span", { class: "cstate" }, state)),
        h("span", { class: "stub" }, seat),
      );
    }),
  );
}

// What has happened

function renderHistory() {
  const g = ui.game;
  const n = g.servers.length;
  const marked = new Set(g.failure?.moves ?? []);
  const x = (letter) => ((indexOf(letter) + 0.5) / n) * 100;
  $("history-about").textContent =
    g.history.length === 0
      ? "Nothing yet. Each move you make is a row here, with the latest at the top."
      : "Each row is one move, with the latest at the top. An arrow goes from the server that sent a message to the one that got it." +
        (marked.size ? " The moves with a red edge led to the failure." : "");
  $("lanes").hidden = g.history.length === 0;
  const rows = g.history.map((r, i) => {
    const lines = g.servers.map((s, k) => h("i", { class: `line ${toneOf(s.id)}`, style: `left: ${((k + 0.5) / n) * 100}%` }));
    const parts = [...lines];
    if (r.msg && r.move !== undefined) {
      const [from, to] = [x(r.msg.from), x(r.actor)];
      parts.push(
        h("b", {
          class: `arrow ${toneOf(r.msg.from)}${from > to ? " back" : ""}`,
          style: `left: ${Math.min(from, to)}%; width: ${Math.abs(from - to)}%`,
          title: `Sent in move ${r.msg.sentAt}`,
        }),
      );
    }
    parts.push(h("span", { class: `dot ${toneOf(r.actor)} m-${r.move}`, style: `left: ${x(r.actor)}%` }, String(r.n)));
    return h(
      "li",
      { class: `row${marked.has(r.n) ? " mark" : ""}`, "data-n": r.n },
      h("div", { class: "strip", "aria-hidden": "true" }, parts),
      h(
        "div",
        { class: "words" },
        h("p", { class: "what" }, h("span", { class: "num" }, `Move ${r.n}. `), ui.texts[i], marked.has(r.n) ? h("span", { class: "sr-only" }, " This led to the failure.") : null),
        i < g.history.length - 1
          ? h(
              "button",
              { type: "button", class: "goback", "aria-label": `Back to here, after move ${r.n}`, onclick: () => goBack(r.n) },
              h("span", { class: "long" }, "Back to here"),
              h("span", { class: "short", "aria-hidden": "true" }, "Back"),
            )
          : null,
      ),
    );
  });
  // The names of the lanes, in a row that stays at the top while the rows scroll.
  $("lanes").replaceChildren(
    h(
      "div",
      { class: "strip lane-names" },
      g.servers.map((s, k) => h("span", { class: `badge ${toneOf(s.id)}`, style: `left: ${((k + 0.5) / n) * 100}%` }, s.id)),
    ),
  );
  $("rows").replaceChildren(...rows.reverse());
}

// The result of a failure

function renderResult() {
  const box = $("result");
  const g = ui.game;
  const f = g.failure;
  const giveUp = ui.giveUp?.state === "none" && ui.level === 11;
  const nothing = ui.giveUp && ["limit", "error"].includes(ui.giveUp.state);
  box.hidden = !f && !giveUp && !nothing;
  document.body.classList.toggle("resulting", !box.hidden);
  $("task").classList.toggle("quiet", !box.hidden);
  $("bar").hidden = !box.hidden;
  if (box.hidden) return;
  box.classList.toggle("solved", Boolean(f) && !isWorkbench() && !ui.shown);
  if (giveUp) return renderProof(box);
  if (nothing) {
    box.classList.remove("solved");
    box.replaceChildren(h("h2", { id: "result-title", tabindex: "-1" }, "The checker stopped"), h("p", {}, `It tried ${W.format(ui.giveUp.tried)} situations and did not finish.`));
    return;
  }
  const n = levelNumber();
  const copy = n ? LEVELS[n] : null;
  const least = level()?.least ?? null;
  const what = f.kind === "two-leaders" ? `two leaders in round ${f.round}` : `${W.customer(f.booking).name}'s booking is lost`;
  const why = n ? W.whyText(g, n) : null;
  // The player's success is in green, what is broken in red. A way that was shown is not the player's.
  const headline = isWorkbench() ? `They broke: ${what}` : ui.shown ? `The shortest way: ${what}` : `Solved: ${what}`;
  const solved = !isWorkbench() && !ui.shown;
  const best = n && !ui.shown ? ui.best[n] : null;
  const title = h("h2", { id: "result-title", tabindex: "-1" }, solved ? checkIcon() : null, headline);
  const first = [h("h3", {}, "What happened"), h("p", {}, W.whatHappened(g))];
  const second = [];
  if (n) {
    first.push(h("h3", {}, "Why they let it happen"), h("p", {}, [copy.mistake, " ", why ?? ""].join("")));
    second.push(h("h3", {}, "The rule that prevents it"), h("p", {}, copy.rule));
  } else {
    const off = W.offRules(g.setup, RULES);
    second.push(
      h("h3", {}, off.length ? "The rules that were off" : "Which rules"),
      off.length ? h("ul", { class: "off-rules" }, off.map((r) => h("li", {}, r))) : h("p", {}, "No rule was off."),
    );
  }
  second.push(h("p", { class: "moves" }, W.resultMoves(ui.moves.length, least, best)));
  if (n && copy.names) second.push(h("p", { class: "names" }, withLink(copy.names, copy.link)));
  const buttons = [];
  if (n && n < 11) buttons.push(h("button", { type: "button", class: "primary", id: "next-level", onclick: () => open(n + 1, { focus: "title" }) }, "Next level"));
  if (n && level().way && !ui.shown) buttons.push(h("button", { type: "button", id: "show-way", onclick: () => playWay(level().way) }, "Show me the shortest way"));
  if (isWorkbench()) buttons.push(h("button", { type: "button", id: "again-result", onclick: startAgain }, "Start again"));
  buttons.push(h("button", { type: "button", id: "undo-result", onclick: undo }, "Undo"));
  if (!isWorkbench()) buttons.push(h("button", { type: "button", id: "again-result", onclick: startAgain }, "Start again"));
  box.replaceChildren(
    title,
    h("div", { class: "result-grid" }, h("div", { class: "result-main" }, first), h("div", { class: "result-side" }, second)),
    h("div", { class: "actions" }, buttons),
  );
}

/** The text, with the words that the link has in it as a link. */
function withLink(text, to) {
  if (!to) return text;
  const [before, after] = text.split(to.text);
  return [before, link(to.href, to.text), after];
}

function checkIcon() {
  const span = h("span", { class: "check", "aria-hidden": "true" });
  span.innerHTML = '<svg viewBox="0 0 12 12" width="14" height="14" focusable="false"><path d="M2 6.5 5 9.5 10 3" fill="none" stroke="currentColor" stroke-width="2"/></svg>';
  return span;
}

function renderProof(box) {
  const r = ui.giveUp;
  const setup = ui.game.setup;
  box.classList.add("solved");
  box.replaceChildren(
    h("h2", { id: "result-title", tabindex: "-1" }, checkIcon(), "Nothing breaks them"),
    h("p", {}, `The checker tried all ${W.format(r.tried)} situations that are possible with ${W.searchLimits(setup)}, and these servers made no mistake in any of them.`),
    h("p", {}, withLink(PROOF_TEXT, { href: PROOF, text: "a proof" })),
    h(
      "div",
      { class: "actions" },
      h("button", { type: "button", class: "primary", id: "own", onclick: () => open("workbench", { focus: "title" }) }, "Your own servers"),
      h("button", { type: "button", id: "again-result", onclick: startAgain }, "Start again"),
    ),
  );
}

// Phone: the bar is at the bottom of the screen, below the desk

function placeBar() {
  const bar = $("bar");
  const play = $("play");
  const phone = matchMedia("(max-width: 640px)").matches;
  const wrap = document.querySelector(".desk-wrap");
  // The last child of main, so that it sticks to the bottom of the screen wherever the visitor is on the page.
  const main = document.querySelector("main");
  if (phone && bar.parentElement !== main) main.append(bar);
  else if (!phone && bar.parentElement === main) play.insertBefore(bar, wrap);
}

/** How much of the screen the bar covers, at the top, or at the bottom on a phone. */
function measureBar() {
  const bar = $("bar");
  const above = bar.parentElement.id === "play";
  const height = bar.hidden ? 0 : bar.offsetHeight;
  const { style } = document.documentElement;
  style.setProperty("--bar-h", `${above ? height : 0}px`);
  style.setProperty("--bar-below", `${above ? 0 : height}px`);
}

// Motion

function captureMail() {
  const out = new Map();
  for (const el of document.querySelectorAll(".env")) out.set(el.dataset.msg, el.getBoundingClientRect());
  return out;
}

function animate(before, mv) {
  if (!motion || !before) return;
  for (const el of document.querySelectorAll(".env")) {
    if (before.has(el.dataset.msg)) continue;
    const from = document.querySelector(`.card[data-server="${ui.game.messages.find((m) => String(m.id) === el.dataset.msg)?.from}"]`);
    if (!from) continue;
    const a = from.getBoundingClientRect();
    const b = el.getBoundingClientRect();
    el.animate(
      [
        { transform: `translate(${a.left - b.left}px, ${a.top - b.top}px)`, opacity: 0 },
        { transform: "none", opacity: 1 },
      ],
      { duration: 250, easing: "ease-out" },
    );
  }
  if (mv?.move === "deliver" && before.has(String(mv.arg))) {
    const rect = before.get(String(mv.arg));
    const ghost = h("div", { class: "ghost", "aria-hidden": "true", style: `left:${rect.left}px;top:${rect.top}px;width:${rect.width}px;height:${rect.height}px` });
    document.body.append(ghost);
    ghost.animate([{ transform: "none", opacity: 1 }, { transform: `translateY(-${Math.min(rect.height + 24, 90)}px)`, opacity: 0 }], { duration: 200, easing: "ease-in" }).finished.then(() => ghost.remove(), () => ghost.remove());
  }
}

// Focus

/** Where the focus goes after a move: the same button if it is still there, else the next one in that server's column. */
function focusAfter(mv, server) {
  const same =
    mv.move === "copy"
      ? `[data-copy="${mv.arg}"]`
      : mv.move === "deliver"
        ? null
        : `[data-act="${mv.move}"][data-server="${server}"]`;
  return { same, server };
}

function restoreFocus(focus) {
  if (focus === "none") return;
  if (focus === "bar") {
    $("undo").disabled ? $("hint-button").focus({ preventScroll: true }) : $("undo").focus({ preventScroll: true });
    return;
  }
  if (focus === "playing") {
    $("stop-way").focus({ preventScroll: true });
    return;
  }
  if (focus === "result") {
    $("result-title")?.focus({ preventScroll: true });
    return;
  }
  if (focus === "title") {
    $(isWorkbench() ? "bench-title" : "task-title").focus({ preventScroll: true });
    return;
  }
  if (focus === "level") {
    document.querySelector(`#level-list [data-level="${ui.level}"]`)?.focus({ preventScroll: true });
    return;
  }
  if (ui.game.failure) {
    $("result-title")?.focus();
    return;
  }
  const again = focus.same && document.querySelector(focus.same);
  if (again && !again.disabled) return again.focus({ preventScroll: true });
  const column = document.querySelector(`.col[aria-label="Server ${focus.server}"]`);
  const next = column?.querySelector(".env, .act");
  (next ?? column?.querySelector(".card"))?.focus({ preventScroll: true });
}

// Start

function bindControls() {
  $("undo").onclick = undo;
  $("again").onclick = startAgain;
  $("hint-button").onclick = askForHint;
  $("give-up").onclick = giveUp;
  $("give-up-stop").onclick = stopGiveUp;
  $("bench-check").onclick = checkBench;
  $("bench-stop").onclick = stopBench;
  $("bench-show").onclick = () => ui.benchSearch?.moves && playWay(ui.benchSearch.moves);
  $("workbench-link").onclick = () => open("workbench");
  $("stop-way").onclick = stopWay;
  $("skip-way").onclick = skipWay;
  $("how-button").onclick = () => {
    ui.howOpen = !ui.howOpen;
    renderTop();
  };
  // A click on anything on the desk stops a way that is being shown, and does nothing else.
  $("desk").addEventListener(
    "click",
    (event) => {
      if (!ui.playing) return;
      event.stopPropagation();
      event.preventDefault();
      stopWay();
    },
    true,
  );
  // The names of the lanes stay under the bar while the history scrolls.
  new ResizeObserver(measureBar).observe($("bar"));
  matchMedia("(max-width: 640px)").addEventListener("change", placeBar);
  addEventListener("hashchange", () => {
    const which = fromHash();
    if (which !== ui.level) open(which, { fromHash: true });
  });
}

function fromHash() {
  const raw = location.hash.slice(1);
  if (raw === "workbench") return "workbench";
  const n = Number(raw);
  return Number.isInteger(n) && n >= 1 && n <= 11 ? n : 1;
}

async function start() {
  $("intro").textContent = INTRO;
  $("how-list").replaceChildren(...HOW.map((line) => h("li", {}, line)));
  // the intro can be read while the engine loads
  ui.level = fromHash();
  renderTop();
  try {
    ui.engine = await Engine.load(new URL("split-brain.wasm", import.meta.url));
    ui.catalog = ui.engine.levels();
  } catch {
    // Without the engine there is nothing to play: say so where the desk would be.
    for (const el of document.querySelectorAll(".task, .history, .bar, .result, .bench, .levels, .how")) el.hidden = true;
    $("desk").replaceChildren(h("p", { class: "load-failed", role: "alert" }, "The page could not load. Reload it to try again."));
    document.body.classList.add("load-failed");
    return;
  }
  bindControls();
  open(fromHash(), { fromHash: true });
  document.body.classList.add("ready");
}

start();
