// Correcting a letter that someone wrote: words chosen in it get a correction, and all of them are sent
// together (PLUME-26, PLUME-37).

import { post, Refused } from "./api.js";
import { act, ask, field, h } from "./dom.js";
import { sheet } from "./letter.js";
import { find, overlaps, selected, trim } from "./spans.js";
import { t } from "./words.js";

/** How long after a finger is up its click comes at the latest. */
const CLICK_MS = 500;

/** Corrections that aren't sent yet, kept while the tab is open. */
const store = {
  key: (id) => `plume-corrections-${id}`,
  get(id) {
    try {
      return JSON.parse(sessionStorage.getItem(this.key(id))) ?? [];
    } catch {
      return [];
    }
  },
  set(id, corrections) {
    try {
      if (corrections.length) sessionStorage.setItem(this.key(id), JSON.stringify(corrections));
      else sessionStorage.removeItem(this.key(id));
    } catch {
      // they're on the page until it's closed
    }
  },
};

/** The paper of `letter`, in which corrections can be made, with `sent` to call once they are sent. */
export function correcting(letter, sent) {
  let pending = store.get(letter.id).filter((c) => !overlaps(c.from, c.to, letter.corrections));
  let chosen = null;
  /** What was chosen when the button was pressed: a finger on it can end the selection before the click. */
  let pressed = null;
  let paper;
  const letters = Array.from(letter.body);
  const whole = h("div", { class: "correcting" });
  const below = h("div", { class: "below" });
  const offer = h("button", { type: "button", class: "offer main", hidden: true }, t("correct.suggest"));
  offer.addEventListener("pointerdown", (event) => {
    event.preventDefault();
    pressed = chosen;
    const over = () => setTimeout(() => (pressed = null), CLICK_MS);
    for (const end of ["pointerup", "pointercancel"]) document.addEventListener(end, over, { once: true });
  });
  offer.addEventListener("click", () => suggest(pressed ?? chosen));

  const taken = () => [...letter.corrections, ...pending];

  function keep(corrections) {
    pending = corrections;
    store.set(letter.id, pending);
    draw();
  }

  function draw() {
    const marked = pending.map((c) => ({ ...c, pending: true }));
    paper = sheet({ ...letter, corrections: [...letter.corrections, ...marked] });
    offer.hidden = true;
    whole.replaceChildren(paper, offer, below);
    below.replaceChildren(...(pending.length ? waiting() : [hint()]));
  }

  const hint = () =>
    h("p", { class: "hint" }, t("correct.hint"), " ", act(t("correct.type"), () => suggest(null), { kind: "link" }));

  function waiting() {
    return [
      h("h3", {}, t("correct.pending", { n: pending.length })),
      h("ul", { class: "people" }, pending.map(one)),
      h(
        "div",
        { class: "row" },
        act(t("correct.send"), send, { kind: "main" }),
        act(t("correct.type"), () => suggest(null), { kind: "link" }),
      ),
    ];
  }

  function one(correction) {
    const was = letters.slice(correction.from, correction.to).join("");
    const same = correction.replacement === was;
    return h(
      "li",
      {},
      same ? h("span", {}, was) : [h("del", {}, was), " ", h("ins", {}, correction.replacement)],
      correction.comment && h("span", { class: "about" }, correction.comment),
      h(
        "span",
        { class: "doing" },
        act(t("correct.remove"), () => keep(pending.filter((c) => c !== correction)), { kind: "link" }),
      ),
    );
  }

  async function send() {
    const corrections = pending.map(({ from, to, replacement, comment }) => ({ from, to, replacement, comment }));
    await post(`/letters/${letter.id}/correct`, { corrections });
    store.set(letter.id, []);
    await sent();
  }

  /** Ask what a part of the letter should be: the one of `span`, or else one that is typed in. */
  async function suggest(span) {
    const was = span && letters.slice(span.from, span.to).join("");
    const words = span
      ? h("blockquote", { class: "chosen", lang: letter.language }, was)
      : field(t("correct.words"), { lang: letter.language, hint: t("correct.words_hint") });
    const better = field(t("correct.better"), {
      tag: "textarea",
      rows: 2,
      maxlength: 500,
      lang: letter.language,
      value: was ?? "",
      hint: t("correct.better_hint"),
    });
    const comment = field(t("correct.comment"), { tag: "textarea", rows: 2, maxlength: 300 });
    await ask({
      title: t("correct.suggest"),
      parts: [words, better, comment],
      button: t("correct.add"),
      work: () => {
        const at = span ?? find(letter.body, words.control.value, taken());
        if (!at) throw new Refused("correction_find");
        const original = letters.slice(at.from, at.to).join("");
        const correction = { ...at, replacement: better.control.value, comment: comment.control.value.trim() };
        if (correction.replacement === original && !correction.comment) throw new Refused("correction_same");
        keep([...pending, correction].sort((a, b) => a.from - b.from));
      },
    });
  }

  function select() {
    if (pressed) return;
    const selection = document.getSelection();
    const span = selected(paper.text, selection);
    const trimmed = span && trim(letter.body, span.from, span.to);
    chosen = trimmed && !overlaps(trimmed.from, trimmed.to, taken()) ? trimmed : null;
    offer.hidden = !chosen;
    if (!chosen) return;
    const [around, words] = [whole.getBoundingClientRect(), selection.getRangeAt(0).getBoundingClientRect()];
    offer.style.top = `${words.bottom - around.top + 8}px`;
    const most = Math.max(0, around.width - offer.offsetWidth);
    offer.style.left = `${Math.min(Math.max(0, words.left - around.left), most)}px`;
  }

  document.addEventListener("selectionchange", select);
  whole.leave = () => document.removeEventListener("selectionchange", select);
  draw();
  return whole;
}
