// A recovery code, which shows once (PLUME-7).

import { copyable, h } from "./dom.js";
import { t } from "./words.js";

/** Show `code` in place of what is on the page, with a button that goes on with `then`. */
export function showRecovery(code, then) {
  const main = document.getElementById("main");
  const on = h("button", { type: "button", class: "main" }, t("recovery.kept"));
  on.addEventListener("click", then, { once: true });
  const title = h("h1", { tabindex: "-1" }, t("recovery.title"));
  main.replaceChildren(
    title,
    h("p", {}, t("recovery.text")),
    copyable(t("recovery.code"), code),
    h("div", { class: "row" }, on),
  );
  title.focus();
  window.scrollTo(0, 0);
}
