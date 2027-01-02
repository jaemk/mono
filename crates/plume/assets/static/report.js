// Reporting a letter, an invitation, or somebody (PLUME-33).

import { post } from "./api.js";
import { ask, check, field, h } from "./dom.js";
import { t } from "./words.js";

export const REASONS = ["harassment", "sexual", "spam", "under_18", "other"];
/** What the operators see of each kind but a profile. */
const SHOWN = { letter: "report.text_letter", invitation: "report.text_invitation" };

/** Ask why, and report what `kind` and `id` say. True once it's reported. */
export function report(kind, id, title) {
  const reasons = REASONS.map((r) => check(t(`reason.${r}`), { type: "radio", name: "reason", value: r }));
  const note = field(t("report.note"), { tag: "textarea", rows: 3, maxlength: 1000 });
  return ask({
    title,
    text: t(SHOWN[kind] ?? "report.text"),
    parts: [h("fieldset", {}, h("legend", {}, t("report.reason")), reasons), note],
    button: t("report.send"),
    danger: true,
    work: () => {
      const reason = reasons.find((r) => r.control.checked)?.control.value ?? "";
      return post("/reports", { kind, id, reason, note: note.control.value });
    },
  });
}
