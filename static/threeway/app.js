import { dayOf, numberOn, pattern, pick, shareText, solved, streak, tries } from "./game.js";
import { WAYS, conflicts, settle, sides } from "./merge.js";

const $ = (id) => document.getElementById(id);
const LEVELS = ["", "easy", "medium", "hard"];
const TIME_LIMIT = 2000;
/** After this many tries that fail, an answer is offered. */
const PATIENCE = 3;
const STORE = "threeway";
const today = numberOn(new Date());
const dates = new Intl.DateTimeFormat("en-GB", {
  day: "numeric",
  month: "long",
  timeZone: "UTC",
});

let puzzles = [];
let number = today;
let puzzle = null;
let plays = {};

try {
  plays = JSON.parse(localStorage.getItem(STORE)) ?? {};
} catch {
  // Private windows can refuse storage. The game works without it.
}

function save(change) {
  plays[number] = { tries: [], ...plays[number], ...change };
  try {
    localStorage.setItem(STORE, JSON.stringify(plays));
  } catch {
    // As above.
  }
}

function open(which) {
  number = Math.min(today, Math.max(1, which));
  puzzle = pick(puzzles, number);
  const play = plays[number];
  const clean = conflicts(puzzle.file).length === 0;

  $("which").textContent = `Number ${number}, ${dates.format(dayOf(number))}`;
  $("earlier").disabled = number === 1;
  $("later").disabled = number === today;
  $("brief").textContent = clean
    ? "Git merged these two commits without a conflict, but the result is broken. Edit the file so " +
      "it does what both commits were meant to do. Hidden tests check both."
    : "Two commits changed the same lines, and git couldn't merge them. Edit the file so it does " +
      "what both commits were meant to do. Hidden tests check both.";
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
  history.replaceState(null, "", number === today ? location.pathname : `?n=${number}`);
}

/** Shows how things stand: still open, merged, or given up on. */
function finish() {
  const play = plays[number];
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
  const before = plays[number]?.tries ?? [];
  if (!plays[number]?.done)
    save({ text: code, tries: [...before, pattern(results)], done, ...(done && { on: today }) });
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
  const length = streak(plays, today);
  $("streak").textContent =
    length > 1 ? `${length} days in a row` : length === 1 ? "Merged today" : "All puzzles so far";
  if (length === 1 && !solved(plays[today])) $("streak").textContent = "Merged yesterday";
  $("list").replaceChildren(
    ...Array.from({ length: today }, (_, i) => today - i).map((n) => {
      const button = element("button");
      const play = plays[n];
      const state = solved(play)
        ? tries(play.tries.length)
        : play?.gaveUp
          ? "answer shown"
          : play?.tries?.length
            ? "in conflict"
            : "";
      button.append(
        element("span", String(n)),
        element("b", pick(puzzles, n).title),
        element("span", state),
      );
      button.addEventListener("click", () => {
        $("all").close();
        open(n);
      });
      const item = element("li");
      item.append(button);
      return item;
    }),
  );
  $("all").showModal();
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
      if (!$("commit").disabled && !solved(plays[number])) commit();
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
  $("earlier").addEventListener("click", () => open(number - 1));
  $("later").addEventListener("click", () => open(number + 1));
  $("which").addEventListener("click", listAll);
  $("answer").addEventListener("click", () => {
    save({ done: true, gaveUp: true });
    $("solution").open = true;
    finish();
  });
  $("share").addEventListener("click", async () => {
    const url = `${location.origin}${location.pathname}?n=${number}`;
    const text = shareText(number, plays[number], url);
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
  const response = await fetch("puzzles.json");
  if (!response.ok) throw new Error(`puzzles.json: ${response.status}`);
  puzzles = await response.json();
  // On a phone the messages say enough to start, and the file is what counts.
  if (matchMedia("(max-width: 68rem)").matches)
    for (const details of document.querySelectorAll(".side details")) details.open = false;
  $("game").hidden = false;
  bind();
  open(Number(new URLSearchParams(location.search).get("n")) || today);
} catch (error) {
  console.error(error);
  $("trouble").hidden = false;
}
