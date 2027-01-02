// A letter on its ruled paper, with the corrections in it.

import { h } from "./dom.js";
import { count, pieces, unbroken } from "./spans.js";
import { t } from "./words.js";

/** A correction as it's shown: what was written struck out, and what it should be. */
function mark(text, correction, n) {
  const { replacement, comment } = correction;
  // one that only says something leaves the words as they are
  const same = replacement === text;
  return h(
    "span",
    { class: correction.pending ? "corrected unsent" : "corrected" },
    same ? h("span", { class: "noted" }, unbroken(text)) : h("del", {}, unbroken(text)),
    !same && replacement && h("ins", {}, unbroken(replacement)),
    comment && h("sup", {}, h("span", { class: "unseen" }, `${t("letter.note")} `), String(n)),
  );
}

/**
 * The paper of a letter: its `body`, in `language`, with `corrections`, and their comments below in the
 * order of their numbers. The text is at `.text`, in the pieces that `spans.js` reads selections from.
 */
export function sheet({ body, language, corrections = [] }) {
  const text = h("div", { class: "text", lang: language });
  const notes = [];
  let at = 0;
  for (const piece of pieces(body, corrections)) {
    if (piece.correction) {
      const { comment } = piece.correction;
      if (comment) notes.push(h("li", {}, unbroken(comment)));
      text.append(mark(piece.text, piece.correction, notes.length));
    } else {
      text.append(h("span", { "data-from": at }, unbroken(piece.text)));
    }
    at += count(piece.text);
  }
  const shown = h(
    "div",
    { class: "sheet" },
    text,
    notes.length > 0 && h("ol", { class: "notes", "aria-label": t("letter.notes") }, notes),
  );
  shown.text = text;
  return shown;
}
