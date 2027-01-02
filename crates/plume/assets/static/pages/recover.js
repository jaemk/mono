// Setting a new password without the old one.

import { post } from "../api.js";
import { act, field, form, h } from "../dom.js";
import { showRecovery } from "../recovery.js";
import { t } from "../words.js";

export default function recover({ go, me }) {
  const username = field(t("username"), { autocomplete: "username", autocapitalize: "none", spellcheck: "false", autofocus: true });
  const code = field(t("recover.code"), {
    hint: t(me.email ? "recover.code_hint_email" : "recover.code_hint"),
    autocomplete: "one-time-code",
    autocapitalize: "characters",
    spellcheck: "false",
  });
  const password = field(t("new_password"), {
    type: "password",
    autocomplete: "new-password",
    hint: t("password_hint"),
  });
  const said = h("p", { role: "status" });
  const email = act(t("recover.email"), async () => {
    said.textContent = "";
    await post("/recover/email", { username: username.control.value });
    said.textContent = t("recover.emailed");
  });
  const send = async () => {
    const signed = await post("/recover", {
      username: username.control.value,
      code: code.control.value,
      password: password.control.value,
    });
    showRecovery(signed.recovery_code, () => go("/plume/letters", { replace: true }));
  };
  return {
    title: t("recover.title"),
    parts: [
      h("h1", {}, t("recover.title")),
      h("p", {}, t("recover.text")),
      form([username, me.email && [email, said], code, password], t("recover.button"), send),
      !me.email && h("p", { class: "hint" }, t("recover.no_email")),
    ].filter(Boolean),
  };
}
