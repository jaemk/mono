// What the pages are made of: elements, fields, forms, and questions.

import { t, has } from "./words.js";

/**
 * An element of `tag` with `props` and `children`. A prop that is a function is a listener (`onclick`),
 * `true` an attribute without a value, and `false`, `null`, and `undefined` none. Children that are
 * nothing are left out; text stays text.
 */
export function h(tag, props, ...children) {
  const element = document.createElement(tag);
  for (const [name, value] of Object.entries(props ?? {})) {
    if (value === undefined || value === null || value === false) continue;
    if (typeof value === "function") element.addEventListener(name.slice(2), value);
    else if (name === "value") element.value = value;
    else element.setAttribute(name, value === true ? "" : String(value));
  }
  element.append(...children.flat(Infinity).filter((c) => c !== null && c !== undefined && c !== false && c !== ""));
  return element;
}

let made = 0;
/** An id that nothing else on the page has. */
export const id = (name) => `${name}-${(made += 1)}`;

/** The words for an error, whatever it is. */
export function wordsFor(error) {
  const key = `error.${error.code}`;
  if (error.code && has(key)) return t(key);
  console.error(error);
  return t("error.failed");
}

/**
 * A labeled control: an `input`, or `tag` with `children`. `hint` says more about it. The control is
 * at `.control`.
 */
export function field(label, { hint, tag = "input", children = [], ...props }) {
  const at = props.id ?? id("field");
  const described = hint ? `${at}-hint` : undefined;
  const control = h(tag, { ...props, id: at, "aria-describedby": described }, children);
  const shown = h(
    "div",
    { class: "field" },
    h("label", { for: at }, label),
    control,
    hint && h("p", { class: "hint", id: described }, hint),
  );
  shown.control = control;
  return shown;
}

/** A `select` with `options` of `[value, words]`, the one of `value` chosen. */
export function choice(label, options, { value, ...props }) {
  const children = options.map(([v, words]) => h("option", { value: v }, words));
  const shown = field(label, { tag: "select", children, ...props });
  if (value !== undefined && value !== null) shown.control.value = String(value);
  return shown;
}

/** A labeled checkbox, or a radio button. */
export function check(label, { type = "checkbox", ...props }) {
  const at = id("check");
  const control = h("input", { type, id: at, ...props });
  const shown = h("div", { class: "check" }, control, h("label", { for: at }, label));
  shown.control = control;
  return shown;
}

/**
 * A form of `parts` that calls `submit` with the event when it's sent. While that runs its buttons are
 * off, and words for what it throws show above them. `more` goes beside the button, which is of `kind`.
 */
export function form(parts, button, submit, { more, kind = "main" } = {}) {
  const error = h("p", { class: "error", role: "alert" });
  const send = h("button", { class: kind }, button);
  const whole = h("form", { novalidate: true }, parts, error, h("div", { class: "row" }, send, more));
  whole.addEventListener("submit", (event) => {
    event.preventDefault();
    busy(whole, error, () => submit(event));
  });
  // what was wrong may not be any more
  whole.addEventListener("input", () => (error.textContent = ""));
  whole.send = send;
  return whole;
}

/** Run `work` with the buttons in `around` off, and say in `error` what went wrong. */
export async function busy(around, error, work) {
  const buttons = [...around.querySelectorAll("button")].filter((b) => !b.disabled);
  error.textContent = "";
  for (const button of buttons) button.disabled = true;
  try {
    return await work();
  } catch (e) {
    error.textContent = wordsFor(e);
    return undefined;
  } finally {
    for (const button of buttons) button.disabled = false;
  }
}

/** A button that does `work`, and says beside it what went wrong. */
export function act(words, work, { kind = "plain", label } = {}) {
  const error = h("span", { class: "error", role: "alert" });
  const button = h("button", { type: "button", class: kind, "aria-label": label }, words);
  const whole = h("span", { class: "act" }, button, error);
  button.addEventListener("click", () => busy(whole, error, work));
  return whole;
}

/**
 * Ask before something happens: `title` and `text`, and `parts` to fill in. `work` runs when they say
 * yes, and the question stays open with what it throws. True once it's done, false if they don't.
 */
export function ask({ title, text, parts = [], button, danger = false, work }) {
  return new Promise((resolve) => {
    let done = false;
    const named = id("ask");
    const close = h("button", { type: "button", class: "plain" }, t("cancel"));
    const body = form([text && h("p", {}, text), parts], button, async (event) => {
      await work(event);
      done = true;
      dialog.close();
    }, { more: close, kind: danger ? "danger" : "main" });
    const dialog = h("dialog", { "aria-labelledby": named }, h("h2", { id: named }, title), body);
    close.addEventListener("click", () => dialog.close());
    dialog.addEventListener("close", () => {
      dialog.remove();
      resolve(done);
    });
    document.body.append(dialog);
    dialog.showModal();
  });
}

/** Text to copy, with a button that does. */
export function copyable(label, text) {
  const said = h("span", { role: "status", class: "hint" });
  const shown = field(label, { value: text, readonly: true, class: "code", spellcheck: "false" });
  const button = h("button", { type: "button", class: "plain" }, t("copy"));
  shown.control.addEventListener("focus", () => shown.control.select());
  button.addEventListener("click", async () => {
    try {
      await navigator.clipboard.writeText(text);
      said.textContent = t("copied");
    } catch {
      shown.control.focus();
      said.textContent = t("copy_by_hand");
    }
  });
  shown.append(h("div", { class: "row" }, button, said));
  return shown;
}

/** Text of several paragraphs. */
export const paragraphs = (text) => h("p", { class: "written" }, text);
