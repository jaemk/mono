// Signing in.

import { post } from "../api.js";
import { field, form, h } from "../dom.js";
import { t } from "../words.js";

export default function signIn({ go, next }) {
  const username = field(t("username"), { autocomplete: "username", autocapitalize: "none", spellcheck: "false", autofocus: true });
  const password = field(t("password"), { type: "password", autocomplete: "current-password" });
  const send = async () => {
    await post("/login", { username: username.control.value, password: password.control.value });
    await go(next("/plume/letters"), { replace: true });
  };
  return {
    title: t("sign_in"),
    parts: [
      h("h1", {}, t("sign_in")),
      form([username, password], t("sign_in"), send, {
        more: h("a", { href: "/plume/recover" }, t("sign_in.forgot")),
      }),
      h("p", { class: "hint" }, t("home.join")),
    ],
  };
}
