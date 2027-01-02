// A group: its round, its members, and what its owner and managers do.

import { get, post } from "../api.js";
import { act, ask, choice, copyable, field, form, h, paragraphs } from "../dom.js";
import { settingsForm } from "../settings.js";
import { day, moment, t } from "../words.js";

export default async function page({ params, go, again }) {
  const at = `/groups/${encodeURIComponent(params.id)}`;
  const group = await get(at);
  const owner = group.role === "owner";
  const manages = group.role !== "member";
  return {
    title: group.name,
    parts: [
      h("h1", {}, group.name),
      group.description && paragraphs(group.description),
      group.reported && h("p", { class: "notice" }, t("group.reported", { date: day(group.reported) })),
      round(group, at, again),
      members(group, at, again),
      manages && invitations(group, at, again),
      owner && settings(group, at, again),
      end(group, at, go),
    ].filter(Boolean),
  };
}

// ---- The round ----

function round(group, at, again) {
  return h(
    "section",
    {},
    h("h2", {}, group.round ? t("round.title", { round: group.round.number }) : t("round.none")),
    group.round ? partners(group.round) : null,
    h("p", { class: "hint" }, times(group)),
    sittingOut(group, at),
    group.role === "owner" && steer(group, at, again),
  );
}

function times(group) {
  const started = group.round && t("round.started", { date: day(group.round.started) });
  const next = group.next_round && moment(group.next_round);
  const words = [
    started,
    group.paused && t("round.paused"),
    next && t(group.round ? "round.ends" : "round.starts", { date: next }),
    !next && !group.paused && group.role !== "owner" && t("round.manual"),
  ];
  return words.filter(Boolean).join(" ");
}

function partners({ partners }) {
  if (!partners.length) return h("p", {}, t("round.not_in"));
  return h(
    "div",
    {},
    h("p", {}, t("round.partners", { n: partners.length })),
    h(
      "ul",
      { class: "list" },
      partners.map((p) =>
        h(
          "li",
          {},
          h(
            "a",
            { class: "card", href: `/plume/thread/${p.thread}` },
            h("strong", {}, p.name ?? t("former_member")),
            h("span", { class: "about" }, t(p.open ? "round.write" : "round.closed")),
          ),
        ),
      ),
    ),
  );
}

function sittingOut(group, at) {
  const options = ["no", "next", "always"].map((v) => [v, t(`sitting_out.${v}`)]);
  const chosen = choice(t("sitting_out"), options, { value: group.sitting_out });
  const said = h("span", { role: "status", class: "hint" });
  const save = async () => {
    said.textContent = "";
    await post(`${at}/sit-out`, { rounds: chosen.control.value });
    said.textContent = t("saved");
  };
  return form([chosen], t("save"), save, { more: said, kind: "plain" });
}

/** What the owner does with the rounds (PLUME-18, PLUME-22). */
function steer(group, at, again) {
  const work = () => post(`${at}/start`);
  const first = act(t("round.start"), async () => {
    await work();
    await again();
  });
  const following = act(t("round.start_next"), async () => {
    const [title, text] = [t("round.start_next"), t("round.start_text")];
    if (await ask({ title, text, button: title, work })) await again();
  });
  const start = group.round ? following : first;
  const pause = act(t("round.pause"), async () => {
    const [title, text] = [t("round.pause"), t("round.pause_text")];
    const work = () => post(`${at}/pause`, { paused: true });
    if (await ask({ title, text, button: title, work })) await again();
  });
  const resume = act(t("round.resume"), async () => {
    await post(`${at}/pause`, { paused: false });
    await again();
  });
  return h("div", { class: "row" }, group.paused ? resume : [start, pause]);
}

// ---- The members ----

function members(group, at, again) {
  return h(
    "section",
    {},
    h("h2", {}, t("group.members_count", { n: group.members.length })),
    h("ul", { class: "people" }, group.members.map((m) => person(m, group, at, again))),
  );
}

function person(m, group, at, again) {
  const about = [
    m.role !== "member" && t(`role.${m.role}`),
    m.level && t(`level.${m.level}`),
    m.sitting_out && m.sitting_out !== "no" && t(`sits_out.${m.sitting_out}`),
  ].filter(Boolean);
  const link = m.me ? "/plume/profile" : `/plume/member/${m.id}`;
  return h(
    "li",
    {},
    h("a", { href: link }, m.name),
    m.me && h("span", { class: "badge quiet" }, t("group.you")),
    h("span", { class: "about" }, about.join(", ")),
    h("span", { class: "doing" }, doing(m, group, at, again)),
  );
}

const RANK = { member: 0, manager: 1, owner: 2 };

/** What someone may do with another member (PLUME-11). */
function doing(m, group, at, again) {
  const [mine, theirs] = [RANK[group.role], RANK[m.role]];
  if (m.me || mine < 1 || theirs >= mine) return [];
  const sure = (key, path, body) =>
    act(
      t(`group.${key}`),
      async () => {
        const done = await ask({
          title: t(`group.${key}_title`, { name: m.name }),
          text: t(`group.${key}_text`, { name: m.name }),
          button: t(`group.${key}`),
          danger: key === "remove",
          work: () => post(`${at}/${path}`, body),
        });
        if (done) await again();
      },
      { kind: "link", label: t(`group.${key}_title`, { name: m.name }) },
    );
  const manager = m.role === "manager";
  const owner = group.role === "owner";
  return [
    owner &&
      act(
        t(manager ? "group.demote" : "group.promote"),
        async () => {
          await post(`${at}/manager`, { id: m.id, manager: !manager });
          await again();
        },
        { kind: "link", label: t(manager ? "group.demote_title" : "group.promote_title", { name: m.name }) },
      ),
    owner && sure("transfer", "transfer", { id: m.id }),
    sure("remove", "remove", { id: m.id }),
  ];
}

// ---- Invitations ----

function invitations(group, at, again) {
  const link = h("div", { role: "status" });
  const note = () =>
    field(t("invite.note"), { tag: "textarea", rows: 2, hint: t("invite.note_hint") });
  const [linkNote, nameNote] = [note(), note()];
  const username = field(t("username"), { autocapitalize: "none", autocomplete: "off", spellcheck: "false" });
  return h(
    "section",
    {},
    h("h2", {}, t("invite.title")),
    h("p", {}, t("invite.text")),
    h(
      "details",
      { class: "more" },
      h("summary", {}, t("invite.by_link")),
      form([linkNote], t("invite.make_link"), async () => {
        const made = await post(`${at}/link`, { note: linkNote.control.value });
        linkNote.control.value = "";
        link.replaceChildren(copyable(t("invite.link"), made.url), h("p", {}, t("invite.link_text")));
        await listed();
      }),
      link,
    ),
    h(
      "details",
      { class: "more" },
      h("summary", {}, t("invite.by_username")),
      form([username, nameNote], t("invite.button"), async () => {
        await post(`${at}/invite`, { username: username.control.value, note: nameNote.control.value });
        for (const part of [username, nameNote]) part.control.value = "";
        await listed();
      }),
    ),
    list(group.invitations),
  );

  function list(all) {
    const shown = h("div", { class: "pending" }, all.length > 0 && [
      h("h3", {}, t("invite.pending")),
      h("ul", { class: "people" }, all.map((i) => pending(i, at, again))),
    ]);
    listed.shown = shown;
    return shown;
  }

  /** The list again, which leaves the link that was just made on the page. */
  async function listed() {
    const old = listed.shown;
    old.replaceWith(list((await get(at)).invitations));
  }
}

function pending(i, at, again) {
  const until = t("join.expires_short", { date: day(i.expires) });
  return h(
    "li",
    {},
    h("span", {}, i.username ?? t("invite.a_link")),
    h("span", { class: "about" }, [i.from && t("invite.from", { name: i.from }), until].filter(Boolean).join(", ")),
    i.note && h("span", { class: "about" }, i.note),
    h(
      "span",
      { class: "doing" },
      act(
        t("invite.revoke"),
        async () => {
          await post(`${at}/revoke`, { id: i.id });
          await again();
        },
        { kind: "link" },
      ),
    ),
  );
}

// ---- Settings, and the end ----

function settings(group, at, again) {
  return h(
    "section",
    {},
    h(
      "details",
      { class: "more" },
      h("summary", {}, t("group.settings")),
      settingsForm(group, t("save"), async (changed) => {
        await post(at, changed);
        await again();
      }),
    ),
  );
}

function end(group, at, go) {
  const owner = group.role === "owner";
  const key = owner ? "delete" : "leave";
  const button = act(
    t(`group.${key}`),
    async () => {
      const done = await ask({
        title: t(`group.${key}_title`, { name: group.name }),
        text: t(`group.${key}_text`),
        button: t(`group.${key}`),
        danger: true,
        work: () => post(`${at}/${key}`),
      });
      if (done) await go("/plume/groups");
    },
    { kind: "link" },
  );
  return h("section", {}, owner && h("p", { class: "hint" }, t("group.owner_leaves")), button);
}
