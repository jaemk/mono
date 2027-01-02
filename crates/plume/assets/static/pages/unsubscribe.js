// The link at the end of an email, which turns all of them off (PLUME-28).

import { unsubscribe } from "../api.js";
import { act, h } from "../dom.js";
import { t } from "../words.js";

export default function page({ params }) {
  const said = h("p", { role: "status" });
  const button = act(
    t("unsubscribe.button"),
    async () => {
      await unsubscribe(params.token);
      button.remove();
      said.textContent = t("unsubscribe.done");
    },
    { kind: "main" },
  );
  return {
    title: t("unsubscribe.title"),
    parts: [h("h1", {}, t("unsubscribe.title")), h("p", {}, t("unsubscribe.text")), button, said],
  };
}
