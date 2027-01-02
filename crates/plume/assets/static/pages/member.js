// The profile of someone in the same group (PLUME-9), and blocking or reporting them.

import { get, post } from "../api.js";
import { act, ask, h, paragraphs } from "../dom.js";
import { place } from "../places.js";
import { report } from "../report.js";
import { t } from "../words.js";

export default async function page({ params, go }) {
  const member = await get(`/members/${encodeURIComponent(params.id)}`);
  const { name } = member;
  const where = place(member);
  const facts = [
    where && [t("profile.place"), where],
    member.languages.length > 0 && [
      t("profile.languages"),
      member.languages.map((l) => `${t(`language.${l.language}`)}: ${t(`level.${l.level}`)}`).join(", "),
    ],
    member.interests.length > 0 && [
      t("profile.interests"),
      member.interests.map((i) => t(`interest.${i}`)).join(", "),
    ],
  ].filter(Boolean);
  const said = h("p", { role: "status" });
  const block = act(t("member.block"), async () => {
    const done = await ask({
      title: t("member.block_title", { name }),
      text: t("member.block_text", { name }),
      button: t("member.block"),
      danger: true,
      work: () => post(`/members/${member.id}/block`),
    });
    if (done) await go("/plume/letters");
  });
  const tell = act(t("member.report"), async () => {
    if (await report("profile", member.id, t("member.report_title", { name }))) {
      said.textContent = t("report.done");
    }
  });
  return {
    title: name,
    parts: [
      h("h1", {}, name),
      facts.length > 0 && h("dl", { class: "facts" }, facts.map(([k, v]) => h("div", {}, h("dt", {}, k), h("dd", {}, v)))),
      member.bio ? paragraphs(member.bio) : h("p", { class: "hint" }, t("member.no_bio", { name })),
      h("section", { class: "row apart" }, block, tell),
      said,
    ].filter(Boolean),
  };
}
