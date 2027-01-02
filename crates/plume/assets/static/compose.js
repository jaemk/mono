// Writing a letter, which is kept as a draft meanwhile (PLUME-27, PLUME-37).

import { post } from "./api.js";
import { check, choice, field, form, h, wordsFor } from "./dom.js";
import { count } from "./spans.js";
import { moment, number, t } from "./words.js";

const LEAST = 200;
const MOST = 10_000;
/** How long after the last key a draft is saved. */
const SAVE_AFTER_MS = 1_500;
const CLOCK_MS = 30_000;
const HOUR_MS = 3_600_000;

/** The letters of a language that an American keyboard doesn't have. */
const KEYS = { fr: [..."éèêëàâçùûôîïœ«»ÉÀÇ"] };

/** How many characters a letter has of those it may have. */
export function length(body) {
  const n = count(body.trim());
  if (n < LEAST) return { ok: false, words: t("compose.short", { n: LEAST - n, least: number(LEAST) }) };
  if (n > MOST) return { ok: false, words: t("compose.long", { n: n - MOST, most: number(MOST) }) };
  return { ok: true, words: t("compose.count", { n: number(n), most: number(MOST) }) };
}

/** When a letter that is sent now arrives. */
export function arrival(delayHours, now = Date.now()) {
  if (!delayHours) return t("compose.at_once");
  return t("compose.arrives", { date: moment(now + delayHours * HOUR_MS) });
}

/** A place to write in `thread`, with `sent` to call once the letter is. */
export function compose(thread, sent) {
  const at = `/threads/${thread.id}`;
  const draft = thread.draft;
  const text = field(t("compose.letter", { name: thread.partner.name }), {
    tag: "textarea",
    class: "paper",
    value: draft?.body ?? "",
    rows: 12,
    spellcheck: "true",
    lang: draft?.language ?? thread.language,
  });
  const language = choice(
    t("compose.language"),
    ["fr", "en"].map((l) => [l, t(`language.${l}`)]),
    { value: draft?.language ?? thread.language },
  );
  const welcome = check(t("compose.corrections"), { checked: draft?.corrections_welcome ?? true });
  const length_ = h("span", {});
  const arrives = h("p", { class: "hint" });
  const saved = h("span", { class: "hint", role: "status" });

  const written = () => ({
    body: text.control.value,
    language: language.control.value,
    corrections_welcome: welcome.control.checked,
  });
  let last = JSON.stringify(written());
  let timer = 0;
  // one save at a time, so that an older one doesn't come after a newer
  let saving = Promise.resolve();
  let over = false;

  async function save({ keepalive = false } = {}) {
    clearTimeout(timer);
    const now = written();
    if (over || JSON.stringify(now) === last) return;
    last = JSON.stringify(now);
    try {
      await post(`${at}/draft`, now, { keepalive });
      saved.textContent = now.body.trim() ? t("compose.saved") : "";
    } catch (error) {
      last = "";
      saved.textContent = `${t("compose.not_saved")} ${wordsFor(error)}`;
    }
  }
  const keep = () => (saving = saving.then(() => save()));

  function changed() {
    const { ok, words } = length(text.control.value);
    length_.textContent = words;
    length_.className = ok || !text.control.value ? "" : "off";
    text.control.lang = language.control.value;
    keys.hidden = !KEYS[language.control.value];
    clearTimeout(timer);
    timer = setTimeout(keep, SAVE_AFTER_MS);
  }

  const keys = h(
    "div",
    { class: "keys", role: "group", "aria-label": t("compose.keys") },
    KEYS.fr.map((c) => {
      const key = h("button", { type: "button", tabindex: "-1", lang: "fr" }, c);
      // the text keeps the cursor, and a phone its keyboard
      key.addEventListener("pointerdown", (event) => event.preventDefault());
      key.addEventListener("click", () => type(text.control, c));
      return key;
    }),
  );
  // the heading above says it to those who see it
  text.firstChild.className = "unseen";
  text.insertBefore(keys, text.control);
  text.append(h("p", { class: "hint under" }, length_, saved));

  const whole = form(
    [
      text,
      arrives,
      thread.round_ends && h("p", { class: "hint" }, t("round.ends", { date: moment(thread.round_ends) })),
      welcome,
      language,
    ],
    t("compose.send"),
    async () => {
      clearTimeout(timer);
      await saving;
      over = true;
      try {
        await post(`${at}/send`, written());
      } catch (error) {
        over = false;
        throw error;
      }
      await sent();
    },
  );
  whole.classList.add("compose");
  whole.addEventListener("input", changed);

  const tell = () => (arrives.textContent = arrival(thread.delay_hours));
  const clock = setInterval(tell, CLOCK_MS);
  const closing = () => {
    if (document.visibilityState === "hidden") save({ keepalive: true });
  };
  document.addEventListener("visibilitychange", closing);
  tell();
  changed();
  clearTimeout(timer);

  whole.leave = async () => {
    clearInterval(clock);
    document.removeEventListener("visibilitychange", closing);
    await keep();
    over = true;
  };
  return whole;
}

/** Type `c` where the cursor is, in a way that can be undone. */
function type(control, c) {
  control.focus();
  if (document.execCommand?.("insertText", false, c)) return;
  control.setRangeText(c, control.selectionStart, control.selectionEnd, "end");
  control.dispatchEvent(new Event("input", { bubbles: true }));
}
