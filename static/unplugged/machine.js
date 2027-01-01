// Drawing the machine: the pages in memory, and the sectors of the log and the data file.

const HALF = ["First", "Second"];
/** What a kind of page is called. A page of accounts is only its number. */
const PAGE_KIND = { leaf: "", branch: ", the index", broken: ", unreadable" };

/** Text with a rest that a phone has no room for. */
function withMore(element, text, more) {
  element.textContent = text;
  if (!more) return;
  const rest = document.createElement("span");
  rest.className = "wide-only";
  rest.textContent = more;
  element.append(rest);
}

/** What a block holds, in words, for the tip and for screen readers. */
export function describe(block) {
  if (!block) return "Nothing";
  const rows = block.t.join(", ");
  const round = block.round == null ? "" : ` Its number is ${block.round}.`;
  const half = HALF[block.half ?? 0];
  switch (block.k) {
    case "-":
      return "Empty.";
    case "h":
      return `Header no. ${block.round} of the log.`;
    case "i":
      return `Start of a record with page ${block.pg}.${round}`;
    case "p":
      return `${half} half of page ${block.pg}: ${rows || "nothing"}.${round}`;
    case "c":
      return `Commit record, which marks a payment as complete.${round}`;
    case "l":
      return `${half} half of page ${block.pg}: ${rows || "nothing"}.`;
    case "b":
      return `${half} half of page ${block.pg}, the index: ${rows || "nothing"}.`;
    default:
      return "Bytes that are not part of any record.";
  }
}

/** What a block shows in itself, a line at a time. */
function lines(block) {
  switch (block.k) {
    case "h":
      return ["Header", `no. ${block.round}`];
    case "i":
      return [`Page ${block.pg}`];
    case "c":
      return ["Commit"];
    case "p":
    case "l":
    case "b":
      // the pages under the index take a line of their own
      return block.t.length ? block.t.flatMap((t) => (t.startsWith("pages ") ? ["pages", t.slice(6)] : [t])) : [];
    case "x":
      return ["Not a record"];
    default:
      return [];
  }
}

let tip;
let tipFor = null;

export function setupTip(element) {
  tip = element;
  const hide = () => {
    tip.hidden = true;
    tipFor = null;
  };
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") hide();
  });
  document.addEventListener("pointerdown", (e) => {
    if (tipFor && !e.target.closest?.(".blk")) hide();
  });
  // the page also scrolls when a block outside the window gets the focus
  window.addEventListener(
    "scroll",
    () => {
      if (tipFor && tipFor === document.activeElement) showTip(tipFor);
      else hide();
    },
    { passive: true },
  );
}

function showTip(target) {
  tipFor = target;
  tip.textContent = target.dataset.tip;
  tip.hidden = false;
  const r = target.getBoundingClientRect();
  const w = tip.offsetWidth;
  const x = Math.min(Math.max(8, r.left + r.width / 2 - w / 2), document.documentElement.clientWidth - w - 8);
  const below = r.bottom + 8 + tip.offsetHeight < window.innerHeight;
  tip.style.left = `${x}px`;
  tip.style.top = `${below ? r.bottom + 8 : r.top - tip.offsetHeight - 8}px`;
}

function hideTip(target) {
  if (tipFor === target) {
    tip.hidden = true;
    tipFor = null;
  }
}

/** The tip is for what a block holds, and a block that can be chosen takes its click for that. */
function makeBlock(onChoose) {
  const b = document.createElement("button");
  b.type = "button";
  b.className = "blk";
  const text = document.createElement("span");
  text.className = "txt";
  const badge = document.createElement("span");
  badge.className = "badge";
  b.append(text, badge);
  b.addEventListener("mouseenter", () => showTip(b));
  b.addEventListener("mouseleave", () => hideTip(b));
  b.addEventListener("focus", () => showTip(b));
  b.addEventListener("blur", () => hideTip(b));
  b.addEventListener("click", () => {
    if (b.classList.contains("choose")) {
      onChoose(b);
      return;
    }
    if (tipFor === b && !tip.hidden) hideTip(b);
    else showTip(b);
  });
  return b;
}

const caches = new Map();

function block(file, i, onChoose) {
  const key = `${file}-${i}`;
  let b = caches.get(key);
  if (!b) {
    b = makeBlock(onChoose);
    b.dataset.file = file;
    b.dataset.sector = String(i);
    caches.set(key, b);
  }
  return b;
}

/** The disk as it holds the sector, and what the latest write to it holds. */
function sectorOf(state, file, i) {
  return (file === "log" ? state.log : state.data)[i];
}

/**
 * Sets what one block shows. `group` is the choice for the sector while the power is out, and
 * `pick` what is chosen.
 */
function paint(b, file, i, state, group, pick) {
  const s = sectorOf(state, file, i);
  const choosing = !state.power && group;
  const waiting = state.power && s.unsynced;
  let shown = s.disk;
  // the write is what there is to decide about, also while it is not on the disk
  if (choosing) shown = pick > 0 ? group.values[pick - 1] : group.values.at(-1);
  else if (waiting) shown = s.unsynced;
  // the log begins with number 0 until the database has read it
  const old = state.power && file === "log" && state.round > 0 && i >= state.used && shown.k !== "-";
  b.className =
    `blk k-${shown.k}` +
    (old ? " old" : "") +
    (waiting ? " pend" : "") +
    (choosing ? ` choose ${pick > 0 ? "reached" : "kept"}` : "") +
    (!state.power && !group ? " dim" : "");
  const txt = b.firstChild;
  const want = lines(shown);
  while (txt.children.length > want.length) txt.lastChild.remove();
  while (txt.children.length < want.length) txt.append(document.createElement("span"));
  want.forEach((line, k) => {
    if (txt.children[k].textContent !== line) txt.children[k].textContent = line;
  });
  b.lastChild.textContent = choosing ? (pick > 0 ? "on disk" : "lost") : "";
  const name = `${file === "log" ? "Log" : "Data file"}, block ${i + 1}`;
  let text = `${name}. On the disk: ${describe(s.disk)}`;
  if (waiting) text += ` Written, but may not be on the disk yet: ${describe(s.unsynced)}`;
  if (old) text += " Left over from before the log was emptied.";
  let label = text;
  if (choosing) {
    const next = (pick + 1) % (group.values.length + 1);
    const after = next === 0 ? group.disk : group.values[next - 1];
    text = `${name}. This write ${pick > 0 ? "reached the disk" : "was lost"}: ${describe(shown)} The disk held before: ${describe(group.disk)}`;
    label =
      `${name}. ${pick > 0 ? "A write reached the disk" : "Nothing reached the disk, which holds"}: ${describe(pick > 0 ? shown : group.disk)} ` +
      `Press to ${next === 0 ? "put back what the disk held" : "let a write reach the disk"}: ${describe(after)}`;
  }
  b.dataset.tip = text;
  b.setAttribute("aria-label", label);
  b.tabIndex = !state.power && !group ? -1 : 0;
  b.setAttribute("aria-disabled", String(!state.power && !group));
  if (tipFor === b) tip.textContent = text;
}

function used(s) {
  return s.disk.k !== "-" || s.unsynced != null;
}

function same(container, children) {
  const now = container.children;
  return now.length === children.length && children.every((c, k) => now[k] === c);
}

/** How many columns the grid has, which the page's style says. */
function columns(container) {
  const n = Number.parseInt(getComputedStyle(container).getPropertyValue("--cols"), 10);
  return n > 0 ? n : 12;
}

/**
 * The sectors of the log, up to the last that holds anything or has a write waiting and the rest
 * of its row. `groups` and `picks` are the choices while the power is out.
 */
export function drawLog(container, state, groups, picks, onChoose) {
  const cols = columns(container);
  let last = 0;
  state.log.forEach((s, i) => {
    if (used(s)) last = i;
  });
  const count = Math.ceil((last + 1) / cols) * cols;
  const children = [];
  for (let i = 0; i < Math.min(count, state.log.length); i++) {
    const b = block("log", i, onChoose);
    const gi = groups.findIndex((g) => g.file === "log" && g.sector === i);
    paint(b, "log", i, state, groups[gi], picks[gi]);
    b.dataset.group = gi >= 0 ? String(gi) : "";
    children.push(b);
  }
  if (!same(container, children)) container.replaceChildren(...children);
}

/** The pages of the data file that hold anything or are in memory, each as a pair of sectors. */
export function drawData(container, state, groups, picks, onChoose) {
  const children = [];
  for (let p = 0; p < state.data.length / 2; p++) {
    const inMemory = state.power && state.memory.some((m) => m.page === p);
    const pair = [state.data[2 * p], state.data[2 * p + 1]];
    if (!inMemory && !pair.some(used)) continue;
    let wrap = caches.get(`pg-${p}`);
    if (!wrap) {
      wrap = document.createElement("div");
      wrap.className = "pg";
      wrap.append(document.createElement("h3"));
      wrap.firstChild.textContent = `Page ${p}`;
      caches.set(`pg-${p}`, wrap);
    }
    const blocks = [0, 1].map((half) => {
      const i = 2 * p + half;
      const b = block("data", i, onChoose);
      const gi = groups.findIndex((g) => g.file === "data" && g.sector === i);
      paint(b, "data", i, state, groups[gi], picks[gi]);
      b.dataset.group = gi >= 0 ? String(gi) : "";
      return b;
    });
    if (!same(wrap, [wrap.firstChild, ...blocks])) wrap.replaceChildren(wrap.firstChild, ...blocks);
    children.push(wrap);
  }
  if (!same(container, children)) container.replaceChildren(...children);
}

let lastPages = 0;

/** The pages in memory. With the power out they are dark and empty. */
export function drawMemory(container, state) {
  container.classList.toggle("dark", !state.power);
  if (state.power) lastPages = state.memory.length;
  const pages = state.power ? state.memory : Array.from({ length: lastPages }, () => null);
  container.replaceChildren(
    ...pages.map((p) => {
      const d = document.createElement("div");
      if (!p) {
        d.className = "page gone";
        d.setAttribute("aria-hidden", "true");
        return d;
      }
      d.className = `page ${p.kind}${p.dirty ? " dirty" : ""}`;
      const h = document.createElement("h3");
      withMore(h, `Page ${p.page}`, PAGE_KIND[p.kind]);
      const ul = document.createElement("ul");
      for (const line of p.lines) {
        const li = document.createElement("li");
        // the pages under the index stay on one line
        li.textContent = line.replace(/(\d) (?=\d)/g, "$1\u00a0");
        ul.append(li);
      }
      d.append(h, ul);
      if (p.dirty) {
        const s = document.createElement("p");
        s.className = "changed";
        withMore(s, "changed", ", not in the data file");
        d.append(s);
      }
      return d;
    }),
  );
  if (!state.power) {
    container.setAttribute("aria-label", "Memory is empty. The power is out.");
  } else {
    container.removeAttribute("aria-label");
  }
}

export { describe as describeBlock };
