// All the threads someone is in.

import { get } from "../api.js";
import { h } from "../dom.js";
import { moment, t } from "../words.js";

export default async function letters() {
  const { threads } = await get("/threads");
  const open = threads.filter((x) => x.open);
  const closed = threads.filter((x) => !x.open && !x.group.past);
  const past = threads.filter((x) => !x.open && x.group.past);
  return {
    title: t("letters"),
    parts: [
      h("h1", {}, t("letters")),
      open.length
        ? h("ul", { class: "list" }, open.map(row))
        : h("p", {}, t("letters.none"), " ", h("a", { href: "/plume/groups" }, t("letters.to_groups"))),
      closed.length > 0 && section("letters.closed", closed),
      past.length > 0 && section("letters.past", past),
    ].filter(Boolean),
  };
}

const section = (key, threads) =>
  h("section", {}, h("h2", {}, t(key)), h("ul", { class: "list" }, threads.map(row)));

function row(thread) {
  return h(
    "li",
    {},
    h(
      "a",
      { class: "card", href: `/plume/thread/${thread.id}` },
      h("strong", {}, thread.partner?.name ?? t("former_member")),
      thread.unread > 0 && h("span", { class: "badge" }, t("letters.unread", { n: thread.unread })),
      thread.corrected && h("span", { class: "badge" }, t("letters.corrected")),
      h("span", { class: "about" }, thread.group.name),
      news(thread).map((line) => h("span", { class: "about" }, line)),
    ),
  );
}

/** What is going on in a thread, a line each. */
function news(thread) {
  return [
    thread.arrives && t("letters.arrives", { date: moment(thread.arrives) }),
    thread.leaves && t("letters.leaves", { date: moment(thread.leaves) }),
    thread.draft && t("letters.draft"),
    thread.open && thread.round_ends && t("letters.until", { date: moment(thread.round_ends) }),
    !thread.open && t("letters.count", { n: thread.letters }),
  ].filter(Boolean);
}
