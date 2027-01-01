import {
  STANDINGS,
  dayOf,
  longest,
  months,
  numberOn,
  pattern,
  shareText,
  solved,
  standing,
  streak,
  tries,
} from "./game.js";
import { WAYS, conflicts, settle, sides } from "./merge.js";
import { playsOf } from "./plays.js";

const $ = (id) => document.getElementById(id);
const LEVELS = ["", "easy", "medium", "hard"];
const TIME_LIMIT = 2000;
/** After this many tries that fail, an answer is offered. */
const PATIENCE = 3;
/** How long typing pauses before what was typed is sent. */
const PAUSE = 2000;
/** How often a page left open looks whether a day began. */
const LOOK = 60_000;
const format = (options) => new Intl.DateTimeFormat("en-GB", { ...options, timeZone: "UTC" });
const dates = format({ day: "numeric", month: "long" });
const monthNames = format({ month: "long", year: "numeric" });

/** The puzzles so far, without what is in them, and those that were opened. */
let days = [];
const opened = new Map();
/** The last day there is a puzzle for, which is today unless they ran out. */
let today = 1;
/** The day it was when the page last asked for the days. */
let asked = 1;
/** The day on the page, and the one asked for last, which may still be loading. */
let number = 1;
let wanted = 1;
let puzzle = null;
let login = null;
let plays = null;
let pause = null;

/** The browser's storage, or null where even naming it is refused. */
function ownStorage() {
  try {
    return localStorage;
  } catch {
    return null;
  }
}

class Refused extends Error {
  constructor(what, status) {
    super(`${what}: ${status}`);
    this.status = status;
  }
}

async function api(what, method = "GET", body = undefined) {
  const response = await fetch(`api/${what}`, {
    method,
    ...(body && {
      body: JSON.stringify(body),
      headers: { "content-type": "application/json" },
      // The last of it is sent as the page closes, when it is small enough for that.
      keepalive: JSON.stringify(body).length < 60_000,
    }),
  });
  if (!response.ok) throw new Refused(what, response.status);
  return response.status === 204 ? null : response.json();
}

function save(change) {
  plays.save(number, change);
  clearTimeout(pause);
  pause = setTimeout(send, "tries" in change || "done" in change ? 0 : PAUSE);
}

async function send() {
  clearTimeout(pause);
  try {
    await plays.send();
  } catch (error) {
    // What was not sent stays in the browser until the next time.
    console.warn(error);
    if (error.status === 401) {
      // The session ended. Signing in again picks up what is waiting here.
      $("player").hidden = true;
      $("sign-in").hidden = false;
    }
  }
}

async function open(which) {
  const opening = Math.min(today, Math.max(1, Math.trunc(which)));
  wanted = opening;
  if (!opened.has(opening)) opened.set(opening, await api(`puzzles/${opening}`));
  // Another day was asked for while this one came in.
  if (wanted === opening) show(opening);
}

/** Opens a day when a button asks for it, and says so when it can't be. */
async function turnTo(which) {
  try {
    await open(which);
  } catch (error) {
    console.error(error);
    $("verdict").textContent = "That puzzle did not load. Try again.";
  }
}

function show(which) {
  number = which;
  puzzle = opened.get(number);
  const play = plays.all[number];
  const late = number === today && numberOn(new Date()) > today;
  place(late ? "There's no new puzzle today. This is the last one. " : "");
  $("title").textContent = `${puzzle.title} (${LEVELS[puzzle.level]})`;
  for (const side of ["ours", "theirs"]) {
    $(`${side}-says`).textContent = puzzle.says[side];
    paintDiff($(`${side}-diff`), puzzle[side]);
  }
  $("text").value = play?.text ?? puzzle.file;
  $("solution").querySelector("pre").textContent = puzzle.merged;
  $("solution").open = Boolean(play?.gaveUp);
  $("results").replaceChildren();
  $("verdict").textContent = "";
  paint();
  finish();
}

/** Says which day is on the page, and where it is among the others. */
function place(news) {
  const clean = conflicts(puzzle.file).length === 0;
  $("which").textContent = `Number ${number}, ${dates.format(dayOf(number))}`;
  $("earlier").disabled = number === 1;
  $("later").disabled = number === today;
  $("brief").textContent =
    news +
    (clean
      ? "Git merged these two commits without a conflict, but the result is broken. Edit the file " +
        "so it does what both commits were meant to do. Hidden tests check both."
      : "Two commits changed the same lines, and git couldn't merge them. Edit the file so it does " +
        "what both commits were meant to do. Hidden tests check both.");
  history.replaceState(null, "", number === today ? location.pathname : `?n=${number}`);
  for (const link of document.querySelectorAll('a[href^="login"]'))
    link.setAttribute("href", number === today ? "login" : `login?n=${number}`);
}

/**
 * Goes on to the new day in a page that was left open overnight. Whoever comes
 * back to it gets the new puzzle, unless they were working on the last one.
 * That one stays, with the new one after it.
 */
async function turnDay(back) {
  const day = numberOn(new Date());
  if (day <= asked || document.visibilityState === "hidden") return;
  const before = asked;
  asked = day;
  try {
    if (days.length < day) days = await api("days");
  } catch (error) {
    // It looks again in a minute.
    asked = before;
    console.warn(error);
    return;
  }
  const last = today;
  today = Math.min(day, days.length);
  if (today === last) return;
  const play = plays.all[number];
  if (back && number === last && wanted === last && (!play || play.done)) {
    try {
      await open(today);
      return;
    } catch (error) {
      // The button to the day after is there to try again.
      console.warn(error);
      wanted = number;
    }
  }
  place(number === last ? "There's a new puzzle today, after this one. " : "");
  drawGraph();
}

/** Shows how things stand: still open, merged, or given up on. */
function finish() {
  const play = plays.all[number];
  const won = solved(play);
  document.body.classList.toggle("merged", won);
  // Once it is merged there is nothing left to commit, so nothing to start over for.
  $("reset").hidden = won;
  $("share").hidden = !play?.done;
  $("share").textContent = "Copy the result";
  $("solution").hidden = !play?.done;
  $("answer").hidden = Boolean(play?.done) || (play?.tries.length ?? 0) < PATIENCE;
  if (won) $("verdict").textContent = `Merged in ${tries(play.tries.length)}`;
  drawGraph();
}

function paintDiff(box, lines) {
  box.replaceChildren(
    ...lines.map((line) => {
      const span = element("span", line.slice(1) || " ");
      span.dataset.sign = line[0];
      span.className = { "+": "add", "-": "cut" }[line[0]] ?? "";
      return span;
    }),
  );
}

/** Colors the text behind the textarea, and puts the buttons on the conflicts. */
function paint() {
  const text = $("text").value;
  const kinds = sides(text);
  $("paint").replaceChildren(
    ...text.split("\n").map((line, i) => {
      const span = element("span", line);
      span.className = kinds[i];
      return span;
    }),
  );
  $("ways").replaceChildren(
    ...conflicts(text).map((conflict) => {
      const row = element("div");
      row.style.top = `calc(var(--line) * ${conflict.start})`;
      for (const way of Object.keys(WAYS)) {
        const button = element("button", way);
        button.className = way;
        button.setAttribute("aria-label", `Keep ${way}`);
        button.addEventListener("click", () => {
          replaceText(settle(text, conflict, WAYS[way](conflict)));
          $("text").focus({ preventScroll: true });
        });
        row.append(button);
      }
      return row;
    }),
  );
  drawGraph();
}

/** Changes the text the way typing would, so that undo takes it back. */
function replaceText(text) {
  const box = $("text");
  box.focus({ preventScroll: true });
  box.select();
  if (!document.execCommand("insertText", false, text)) {
    box.value = text;
    edited();
  }
  // The caret goes to the end of what was inserted. Leave the page where it is.
  box.setSelectionRange(0, 0);
}

function edited() {
  save({ text: $("text").value });
  paint();
}

/** Runs the tests in a worker, and stops it if it takes too long. */
function check(code) {
  return new Promise((resolve) => {
    const worker = new Worker("worker.js", { type: "module" });
    const end = (outcome) => {
      clearTimeout(timer);
      worker.terminate();
      resolve(outcome);
    };
    const timer = setTimeout(
      () => end({ broken: "The tests did not finish. Is there a loop that never ends?" }),
      TIME_LIMIT,
    );
    worker.addEventListener("message", (event) => end(event.data));
    worker.addEventListener("error", () => end({ broken: "The tests could not run." }));
    worker.postMessage({ code, tests: puzzle.tests });
  });
}

async function commit() {
  const playing = number;
  const code = $("text").value;
  $("commit").disabled = true;
  const { broken, results } = await check(code);
  $("commit").disabled = false;
  if (playing !== number) return;

  // A file that does not run is not a try. Git would not take it either.
  if (broken) {
    $("results").replaceChildren();
    $("verdict").textContent = broken;
    drawGraph();
    return;
  }
  const failed = results.filter((r) => !r.ok).length;
  const done = failed === 0;
  const before = plays.all[number]?.tries ?? [];
  if (!plays.all[number]?.done)
    save({
      text: code,
      tries: [...before, pattern(results)],
      done,
      ...(done && { on: numberOn(new Date()) }),
    });
  $("results").replaceChildren(
    ...results.map((result) => {
      const item = element("li");
      item.append(element("span", result.name));
      if (!result.ok) {
        item.className = "fails";
        item.append(element("small", result.why));
      }
      return item;
    }),
  );
  $("verdict").textContent = `${results.length - failed} of ${results.length} tests pass`;
  finish();
  if (done)
    $("verdict").scrollIntoView({ block: "center", behavior: calm.matches ? "auto" : "smooth" });
}

const calm = matchMedia("(prefers-reduced-motion: reduce)");

/**
 * Draws the two branches around the page: apart at the base, down past their
 * own side, and back to the commit button. They only join once it is merged.
 */
function drawGraph() {
  if ($("game").hidden) return;
  const page = document.body.getBoundingClientRect();
  const box = (node) => {
    const r = node.getBoundingClientRect();
    return {
      left: r.left - page.left,
      right: r.right - page.left,
      top: r.top - page.top,
      bottom: r.bottom - page.top,
    };
  };
  const won = document.body.classList.contains("merged");
  const middle = page.width / 2;
  const start = box($("which")).bottom + 9;
  const main = box($("game"));
  const pad = parseFloat(getComputedStyle($("game")).paddingLeft);
  const [left, right] = [main.left + pad / 2, main.right - pad / 2];
  const work = box($("work"));
  const wide = box(document.querySelector(".side.ours")).right < work.left;
  const low = wide
    ? Math.max(
        work.bottom,
        box(document.querySelector(".side.ours")).bottom,
        box(document.querySelector(".side.theirs")).bottom,
      )
    : work.bottom;

  const r = wide ? 34 : 18;
  // The bend back in, level with the commit button or where it was.
  const button = won ? null : box($("commit"));
  const turn = won ? low + 46 : (button.top + button.bottom) / 2;
  const line = (side) => {
    const x = side < 0 ? left : right;
    const s = Math.sign(x - middle);
    const out =
      `M ${middle} ${start} H ${x - s * r} Q ${x} ${start} ${x} ${start + r} ` +
      `V ${turn - r} Q ${x} ${turn} ${x - s * r} ${turn}`;
    // Not there yet: each stops short of the button, at its own height.
    if (!won) {
      const stop = s < 0 ? button.left - 26 : button.right + 26;
      return `${out} H ${stop} Q ${stop} ${turn} ${stop} ${turn} V ${turn}`;
    }
    return `${out} H ${middle + s * r} Q ${middle} ${turn} ${middle} ${turn + r} V ${turn + r + 34}`;
  };
  const graph = $("graph");
  for (const [name, side] of [
    ["ours", -1],
    ["theirs", 1],
  ]) {
    const path = graph.querySelector(`path.${name}`);
    path.setAttribute("d", line(side));
    path.style.d = `path("${line(side)}")`;
  }
  const base = graph.querySelector(".base");
  base.setAttribute("cx", middle);
  base.setAttribute("cy", start);
}

function listAll() {
  const all = plays.all;
  const length = streak(all, today);
  const most = longest(all, today);
  $("streak").textContent =
    length > 1 ? `${length} days in a row` : length === 1 ? "Merged today" : "All puzzles so far";
  if (length === 1 && standing(all, today) !== "merged") $("streak").textContent = "Merged yesterday";
  $("longest").textContent = `The most in a row is ${most}.`;
  $("longest").hidden = most <= Math.max(1, length);

  const numbers = Array.from({ length: today }, (_, i) => today - i);
  const standings = new Map(numbers.map((n) => [n, standing(all, n)]));
  $("key").replaceChildren(
    ...Object.entries(STANDINGS).flatMap(([name, words]) => {
      const count = numbers.filter((n) => standings.get(n) === name).length;
      if (!count) return [];
      const item = element("li", `${count} ${words}`);
      item.className = name;
      return item;
    }),
  );
  const toDay = (n, button) => {
    button.addEventListener("click", () => {
      $("all").close();
      turnTo(n);
    });
    return button;
  };
  $("calendar").replaceChildren(
    ...months(today).map(({ month, blank, numbers }) => {
      const box = element("section");
      const weeks = element("div");
      for (const n of numbers) {
        const button = toDay(n, element("button", String(dayOf(n).getUTCDate())));
        button.className = standings.get(n);
        button.title = `${days[n - 1].title}, ${STANDINGS[standings.get(n)]}`;
        button.setAttribute("aria-label", `${dates.format(dayOf(n))}: ${button.title}`);
        if (n === number) button.setAttribute("aria-current", "true");
        weeks.append(button);
      }
      weeks.firstChild.style.gridColumnStart = blank + 1;
      box.append(element("h2", monthNames.format(month)), weeks);
      return box;
    }),
  );
  $("list").replaceChildren(
    ...numbers.map((n) => {
      const button = toDay(n, element("button"));
      const state = solved(all[n]) ? tries(all[n].tries.length) : STANDINGS[standings.get(n)];
      button.append(
        element("span", String(n)),
        element("b", days[n - 1].title),
        element("span", state),
      );
      const item = element("li");
      item.append(button);
      return item;
    }),
  );
  $("all").showModal();
}

/** Shows who is signed in, or offers it where the server can. */
function showAccount(offered) {
  $("account").hidden = !offered;
  $("sign-in").hidden = Boolean(login);
  $("player").hidden = !login;
  $("player").textContent = login ?? "";
  $("guest").hidden = !offered || Boolean(login);
  $("signed-in").hidden = !login;
  $("saved").textContent = `Your days are saved to ${login}'s account.`;
}

/** Ends the session, or with it the account, and forgets the days in this browser. */
async function leave(method, what) {
  try {
    if (what === "logout") await plays.send();
    await api(what, method);
  } catch (error) {
    // Signed out already is what was asked for.
    if (error.status !== 401) {
      console.error(error);
      $("saved").textContent = "That did not work. Try again.";
      return;
    }
  }
  clearTimeout(pause);
  plays.forget();
  location.reload();
}

function element(name, text) {
  const node = document.createElement(name);
  if (text !== undefined) node.textContent = text;
  return node;
}

function bind() {
  $("text").addEventListener("input", edited);
  $("text").addEventListener("keydown", (event) => {
    if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) {
      event.preventDefault();
      if (!$("commit").disabled && !solved(plays.all[number])) commit();
    } else if (event.key === "Enter" && !event.isComposing) {
      // Keep the indent of the line above.
      const box = event.target;
      const line = box.value.slice(0, box.selectionStart).split("\n").pop();
      const indent = line.match(/^ */)[0] + (/[{([]$/.test(line) ? "  " : "");
      if (indent && document.execCommand("insertText", false, `\n${indent}`)) event.preventDefault();
    }
  });
  $("commit").addEventListener("click", commit);
  $("reset").addEventListener("click", () => replaceText(puzzle.file));
  $("earlier").addEventListener("click", () => turnTo(number - 1));
  $("later").addEventListener("click", () => turnTo(number + 1));
  $("which").addEventListener("click", listAll);
  $("player").addEventListener("click", listAll);
  $("sign-out").addEventListener("click", () => leave("POST", "logout"));
  $("delete").addEventListener("click", () => {
    if (confirm("Delete your account and every day in it? This can't be undone."))
      leave("DELETE", "me");
  });
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") send();
    else turnDay(true);
  });
  setInterval(() => turnDay(false), LOOK);
  $("answer").addEventListener("click", () => {
    save({ done: true, gaveUp: true });
    $("solution").open = true;
    finish();
  });
  $("share").addEventListener("click", async () => {
    const url = `${location.origin}${location.pathname}?n=${number}`;
    const text = shareText(number, plays.all[number], url);
    try {
      await navigator.clipboard.writeText(text);
      $("share").textContent = "Copied";
    } catch {
      // Not allowed, or not a secure page.
      prompt("Copy the result", text);
    }
  });
  for (const details of document.querySelectorAll("details"))
    details.addEventListener("toggle", drawGraph);
  new ResizeObserver(drawGraph).observe(document.body);
  document.fonts.ready.then(drawGraph);
}

try {
  const [me, found] = await Promise.all([api("me"), api("days")]);
  days = found;
  asked = numberOn(new Date());
  today = Math.min(asked, days.length);
  login = me.login;
  plays = playsOf(login, {
    storage: ownStorage(),
    ask: (method, some) => api("plays", method, some),
  });
  // Without them it goes on with what is in the browser.
  await plays.load().catch((error) => console.warn(error));
  showAccount(me.offered);
  // On a phone the messages say enough to start, and the file is what counts.
  if (matchMedia("(max-width: 68rem)").matches)
    for (const details of document.querySelectorAll(".side details")) details.open = false;
  await open(Number(new URLSearchParams(location.search).get("n")) || today);
  // All of it at once, as a page that fills up moves what is on it.
  $("game").hidden = false;
  document.body.classList.add("ready");
  bind();
  drawGraph();
} catch (error) {
  console.error(error);
  $("trouble").hidden = false;
}
