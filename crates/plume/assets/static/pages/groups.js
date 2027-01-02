// The groups someone is in, and the invitations to others.

import { get, post } from "../api.js";
import { act, ask, h, paragraphs } from "../dom.js";
import { report } from "../report.js";
import { fresh, settingsForm } from "../settings.js";
import { day, t } from "../words.js";

export default async function groups({ go, again }) {
  const { groups, invitations } = await get("/groups");
  return {
    title: t("groups"),
    parts: [
      h("h1", {}, t("groups")),
      invitations.map((i) => invitation(i, go, again)),
      groups.length
        ? h("ul", { class: "list" }, groups.map(row))
        : h("p", {}, t("groups.none")),
      h(
        "details",
        { class: "more", open: !groups.length && !invitations.length },
        h("summary", {}, t("groups.start")),
        h("p", {}, t("groups.start_text")),
        settingsForm(fresh(), t("groups.start_button"), async (settings) => {
          const made = await post("/groups", settings);
          await go(`/plume/group/${made.id}`);
        }),
      ),
    ].flat(),
  };
}

function row(group) {
  const about = [
    t("group.members_count", { n: group.members }),
    group.role !== "member" && t(`role.${group.role}`),
    state(group),
  ].filter(Boolean);
  return h(
    "li",
    {},
    h(
      "a",
      { class: "card", href: `/plume/group/${group.id}` },
      h("strong", {}, group.name),
      group.new && h("span", { class: "badge" }, t("groups.new_round")),
      h("span", { class: "about" }, about.join(", ")),
    ),
  );
}

function state(group) {
  if (group.paused) return t("groups.paused");
  if (group.round) return t("groups.round", { round: group.round });
  return group.next_round ? t("groups.starts", { date: day(group.next_round) }) : t("groups.waiting");
}

function invitation(i, go, again) {
  const said = h("p", { role: "status" });
  const block = async () => {
    const done = await ask({
      title: t("member.block_title", { name: i.from }),
      text: t("groups.block_text", { name: i.from }),
      button: t("member.block"),
      danger: true,
      work: () => post(`/members/${i.from_id}/block`),
    });
    if (done) await again();
  };
  const tell = async () => {
    if (await report("invitation", i.id, t("report.invitation"))) said.textContent = t("report.done");
  };
  return h(
    "section",
    { class: "invitation" },
    h("h2", {}, t("join.title", { group: i.group })),
    i.from && h("p", {}, t("join.from", { name: i.from, group: i.group })),
    i.description && paragraphs(i.description),
    i.note && h("blockquote", { class: "note" }, paragraphs(i.note), h("footer", {}, i.from)),
    h("p", { class: "hint" }, t("join.expires", { date: day(i.expires) })),
    h(
      "div",
      { class: "row" },
      act(
        t("join.button"),
        async () => {
          const joined = await post(`/invitations/${i.id}`, { accept: true });
          await go(`/plume/group/${joined.group}`);
        },
        { kind: "main" },
      ),
      act(t("groups.decline"), async () => {
        await post(`/invitations/${i.id}`, { accept: false });
        await again();
      }),
    ),
    h(
      "div",
      { class: "row after" },
      act(t("member.block"), block, { kind: "link", label: t("member.block_title", { name: i.from }) }),
      act(t("member.report"), tell, { kind: "link", label: t("report.invitation") }),
    ),
    said,
  );
}
