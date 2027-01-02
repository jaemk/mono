// An invitation link: make an account with it, or join its group with the one you have (PLUME-14).

import { get, post } from "../api.js";
import { act, check, field, form, h, paragraphs } from "../dom.js";
import { showRecovery } from "../recovery.js";
import { day, locale, t } from "../words.js";

export default async function join({ params, me, go }) {
  const link = `/join/${encodeURIComponent(params.token)}`;
  let invitation;
  try {
    invitation = await get(link);
  } catch (error) {
    if (error.code !== "dead_invitation") throw error;
    return {
      title: t("join.dead"),
      parts: [h("h1", {}, t("join.dead")), h("p", {}, t("error.dead_invitation"))],
    };
  }
  const { group, from } = invitation;
  const title = group ? t("join.title", { group }) : t("join.title_account");
  const about = [
    h("h1", {}, title),
    from && h("p", { class: "lead" }, t("join.from", { name: from, group })),
    !group && h("p", { class: "lead" }, t("join.operator")),
    invitation.description && paragraphs(invitation.description),
    invitation.note &&
      h("blockquote", { class: "note" }, paragraphs(invitation.note), h("footer", {}, from)),
    h("p", { class: "hint" }, t("join.expires", { date: day(invitation.expires) })),
  ].filter(Boolean);
  const parts = me.member ? asMember(link, group, me, go) : asNew(link, go);
  return { title, parts: [...about, ...parts] };
}

function asMember(link, group, me, go) {
  if (!group) return [h("p", {}, t("error.has_account"))];
  return [
    h("p", {}, t("join.as", { name: me.member.name })),
    act(
      t("join.button"),
      async () => {
        const joined = await post(`${link}/accept`);
        await go(`/plume/group/${joined.group}`, { replace: true });
      },
      { kind: "main" },
    ),
  ];
}

function asNew(link, go) {
  const name = field(t("name"), { autocomplete: "name", maxlength: 40, hint: t("name_hint") });
  const username = field(t("username"), {
    autocomplete: "username",
    autocapitalize: "none",
    spellcheck: "false",
    maxlength: 24,
    hint: t("username_hint"),
  });
  const password = field(t("password"), {
    type: "password",
    autocomplete: "new-password",
    hint: t("password_hint"),
  });
  const adult = check(t("join.adult"), {});
  const send = async () => {
    const signed = await post(`${link}/sign-up`, {
      name: name.control.value,
      username: username.control.value,
      password: password.control.value,
      adult: adult.control.checked,
      locale: locale(),
    });
    showRecovery(signed.recovery_code, () => go("/plume/profile?first=1", { replace: true }));
  };
  const next = encodeURIComponent(location.pathname);
  return [
    form([name, username, password, adult], t("join.sign_up"), send),
    h("p", {}, t("join.have_account"), " ", h("a", { href: `/plume/sign-in?next=${next}` }, t("sign_in"))),
  ];
}
