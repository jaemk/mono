// What two people wrote each other, and the next letter.

import { get, post } from "../api.js";
import { act, ask, h } from "../dom.js";
import { compose } from "../compose.js";
import { correcting } from "../correcting.js";
import { sheet } from "../letter.js";
import { report } from "../report.js";
import { moment, t } from "../words.js";

export default async function page({ params, again }) {
  const thread = await get(`/threads/${encodeURIComponent(params.id)}`);
  const name = thread.partner?.name ?? t("former_member");
  const title = t("thread.title", { name });
  // what has to end when another page shows
  const parts = [];
  const letters = thread.letters.map((l) => letter(l, thread, again, parts));
  const writable = thread.open && thread.partner && !thread.leaves;
  const writing = writable ? compose(thread, again) : null;
  if (writing) parts.push(writing);
  const fresh = thread.letters.findIndex((l) => l.new || l.corrections.some((c) => c.new));
  return {
    title,
    parts: [
      h(
        "header",
        { class: "thread-head" },
        h("h1", {}, title),
        h(
          "p",
          { class: "hint" },
          thread.group.name,
          thread.partner && [". ", h("a", { href: `/plume/member/${thread.partner.id}` }, t("thread.profile"))],
        ),
      ),
      letters.length === 0 && h("p", {}, t(writable ? "thread.empty" : "thread.nothing")),
      letters,
      thread.arrives && h("p", { class: "notice" }, t("thread.arrives", { name, date: moment(thread.arrives) })),
      writing && h("section", {}, h("h2", {}, t("thread.write")), writing),
      !writing && h("p", { class: "notice" }, why(thread)),
    ]
      .flat()
      .filter(Boolean),
    start: () => letters[fresh >= 0 ? fresh : letters.length > 1 ? letters.length - 1 : -1],
    leave: () => Promise.all(parts.map((p) => p.leave())),
  };
}

/** Why no letter can be written now. */
function why(thread) {
  if (!thread.partner) return t("thread.gone");
  if (!thread.open) return t("thread.closed");
  return t("thread.on_its_way", { date: moment(thread.leaves) });
}

function letter(l, thread, again, parts) {
  const name = thread.partner?.name ?? t("former_member");
  const head = l.mine ? mine(l) : t("letter.from", { name, date: moment(l.deliver_at) });
  let paper;
  if (!l.mine && l.corrections_welcome) {
    paper = correcting(l, again);
    parts.push(paper);
  } else {
    paper = sheet(l);
  }
  return h(
    "article",
    { class: l.mine ? "letter mine" : "letter theirs" },
    h(
      "p",
      { class: "letter-head" },
      head,
      l.new && h("span", { class: "badge" }, t("letter.new")),
      l.corrections.some((c) => c.new) && h("span", { class: "badge" }, t("letters.corrected")),
    ),
    paper,
    l.mine ? !l.delivered && recall(l, thread, again) : reporting(l),
  );
}

function mine(l) {
  const key = l.delivered ? "letter.mine" : "letter.leaves";
  return t(key, { date: moment(l.delivered ? l.sent : l.deliver_at) });
}

/** Take a letter back, which makes it a draft again, or deletes it once the round is over (PLUME-27). */
function recall(l, thread, again) {
  const work = () => post(`/letters/${l.id}/recall`);
  const button = act(t("letter.recall"), async () => {
    if (thread.open) await work();
    else {
      const [title, text] = [t("letter.recall_title"), t("letter.recall_closed")];
      const sure = await ask({ title, text, button: t("letter.recall"), danger: true, work });
      if (!sure) return;
    }
    await again();
  });
  return h("div", { class: "row" }, button);
}

function reporting(l) {
  const said = h("span", { role: "status", class: "hint" });
  const button = act(
    t("report.letter"),
    async () => {
      if (!(await report("letter", l.id, t("report.letter")))) return;
      button.remove();
      said.textContent = t("report.done");
    },
    { kind: "link" },
  );
  return h("div", { class: "row end" }, button, said);
}
