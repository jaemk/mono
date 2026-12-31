// What the panel shows for one bottle: its state in sentences, the week ahead, buttons, and its log.
// And the short list that asks which one, where several bottles are under a press.

import { bottleIcon, el, glue } from "./dom.js";
import { logOf } from "./log.js";
import { count, freshSentence, leadSentence, nowSentence, shortDate, weekSentence } from "./words.js";

export const LOG_SHOWN = 10;
export const CROWD_SHOWN = 12;
export const COPIED_MS = 2000;

/** `https://HOST/drift/#b/1042`, whatever the page's own folder is. */
export const addressOf = (id, location = window.location) => `${location.origin}${location.pathname}#b/${id}`;

/** The state of a bottle in words, for a list that asks which one: `At sea`, `Washed ashore`, `Stuck`. */
export const stateWord = (b) => (b.state === "sea" ? "At sea" : b.state === "stuck" ? "Stuck" : "Washed ashore");

/** The title of a card: the bottle drawn in its glass, and its name. */
export const titleIcon = (b) => bottleIcon(b.glass, { ashore: b.state !== "sea" });

/**
 * The content of a card. `ctx`: `units`, `seas` (of land.js), `now()` in seconds, `mine` (whether the
 * visitor dropped it), `fresh` (just dropped: the first paragraphs are those of a new bottle), `playTrip` (a function or null), `onEntry(entry)`, and `copy(text)` that
 * answers whether the text was copied. Returns `{ node, week }`; `week` is the paragraph of the week ahead.
 */
export function cardContent(bottle, { units, seas, now, mine, fresh = false, playTrip, onEntry, copy }) {
  const week = el("p", { class: "week" });
  const sentence = bottle.state === "sea" ? weekSentence(bottle, units) : null;
  if (sentence) week.textContent = glue(sentence);
  else week.hidden = true;

  // a bottle that has just been dropped has its own first paragraphs, until its card is closed
  const parts = [];
  if (fresh) {
    parts.push(el("p", { class: "lead" }, freshSentence(bottle, units, now(), { locale: navigator.language })), week);
    parts.push(el("p", { class: "own" }, "This browser remembers it. To find it from another device, keep its address."));
    parts.push(actions(bottle, { playTrip: null, copy }));
  } else {
    parts.push(el("p", { class: "lead" }, leadSentence(bottle, units, now())));
    if (bottle.state === "sea") parts.push(el("p", {}, nowSentence(bottle, units)), week);
    if (mine) parts.push(el("p", { class: "own" }, "You dropped this bottle. Its address is the way back to it, here or on another device."));
    parts.push(actions(bottle, { playTrip, copy }));
  }

  const log = logOf(bottle, seas, units);
  parts.push(el("h3", {}, "Log"), logList(log, onEntry));
  parts.push(el("p", { class: "credit" }, el("a", { href: "https://open-meteo.com/", rel: "noopener" }, "Currents by Open-Meteo.com")));
  return { node: el("div", { class: "card" }, parts), week };
}

function actions(bottle, { playTrip, copy }) {
  const url = addressOf(bottle.id);
  const field = el("input", { type: "text", readonly: true, value: url, "aria-label": "Address of this bottle", hidden: true });
  let timer = 0;
  const copyButton = el(
    "button",
    {
      type: "button",
      onclick: async () => {
        if (await copy(url)) {
          copyButton.textContent = "Copied";
          clearTimeout(timer);
          timer = setTimeout(() => (copyButton.textContent = "Copy its address"), COPIED_MS);
        } else {
          field.hidden = false;
          field.focus();
          field.select();
        }
      },
    },
    "Copy its address",
  );
  const play = el("button", { type: "button", class: "play", hidden: !playTrip, onclick: () => playTrip?.(bottle.id) }, "Play its trip");
  return el("div", { class: "actions" }, el("div", { class: "pair" }, play, copyButton), field);
}

function logList(log, onEntry) {
  const list = el("ol", { class: "log" });
  const row = (e) =>
    el("li", {}, el("button", { type: "button", class: "entry", onclick: () => onEntry(e) }, el("span", { class: "when" }, shortDate(e.hour * 3600)), el("span", { class: "what" }, e.text)));
  for (const e of log.slice(0, LOG_SHOWN)) list.append(row(e));
  const box = el("div", { class: "log-box" }, list);
  if (log.length > LOG_SHOWN) {
    const more = el("button", { type: "button", class: "quiet more" }, `Show all ${log.length}`);
    more.addEventListener("click", () => {
      for (const e of log.slice(LOG_SHOWN)) list.append(row(e));
      more.remove();
    });
    box.append(more);
  }
  return box;
}

/**
 * The list that asks which bottle is meant. `hits` are [{ bottle }] nearest first; `describe(b)` gives
 * the line under a name; `pick(id)` opens one; `zoomIn()` zooms to the press.
 */
export function crowdContent(hits, { describe, pick, zoomIn }) {
  const shown = hits.slice(0, CROWD_SHOWN);
  const list = el(
    "ul",
    { class: "crowd" },
    shown.map(({ bottle: b }) =>
      el(
        "li",
        {},
        el("button", { type: "button", onclick: () => pick(b.id) }, bottleIcon(b.glass, { ashore: b.state !== "sea", scale: 0.8 }), el("span", { class: "words" }, el("strong", {}, b.name), el("span", {}, describe(b)))),
      ),
    ),
  );
  const parts = [el("p", {}, `${count(hits.length, "bottle")} here, close together.`), list];
  if (hits.length > CROWD_SHOWN) parts.push(el("button", { type: "button", class: "quiet", onclick: zoomIn }, "Zoom in to see them all"));
  return el("div", { class: "card" }, parts);
}
