// One's account: signing in, email, whom one blocked, and leaving.

import { get, post } from "../api.js";
import { act, ask, check, field, form, h } from "../dom.js";
import { showRecovery } from "../recovery.js";
import { moment, t } from "../words.js";

const passwordField = () =>
  field(t("password"), { type: "password", autocomplete: "current-password", hint: t("account.password_hint") });

export default async function page({ go, again }) {
  const account = await get("/account");
  return {
    title: t("account"),
    parts: [
      h("h1", {}, t("account")),
      h(
        "div",
        { class: "row apart" },
        h("span", {}, t("account.as", { username: account.username })),
        act(t("account.sign_out"), async () => {
          await post("/logout");
          await go("/plume");
        }),
      ),
      account.email && email(account.email, again),
      password(go),
      username(account, again),
      recovery(go),
      devices(account.devices, again),
      account.blocks.length > 0 && blocks(account.blocks, again),
      h(
        "section",
        {},
        h("h2", {}, t("account.copy")),
        h("p", {}, t("account.copy_text")),
        h("a", { class: "button plain", href: "/plume/api/export.json", download: "plume.json" }, t("account.copy_button")),
      ),
      remove(go),
    ].filter(Boolean),
  };
}

const more = (title, ...parts) => h("details", { class: "more" }, h("summary", {}, title), parts);

// ---- Email (PLUME-28) ----

function email(mine, again) {
  return h(
    "section",
    {},
    h("h2", {}, t("email")),
    mine.address ? wants(mine, again) : h("p", {}, t("email.none")),
    mine.pending && confirm(mine.pending, again),
    more(t(mine.address ? "email.change" : "email.add"), address(again)),
  );
}

function wants(mine, again) {
  const kinds = ["letters", "corrections", "rounds", "invitations"];
  const boxes = kinds.map((k) => check(t(`email.${k}`), { checked: mine[k] }));
  const said = h("span", { role: "status", class: "hint" });
  const save = async () => {
    said.textContent = "";
    await post("/account/mail", Object.fromEntries(kinds.map((k, i) => [k, boxes[i].control.checked])));
    said.textContent = t("saved");
  };
  const off = act(
    t("email.remove"),
    async () => {
      const secret = passwordField();
      const done = await ask({
        title: t("email.remove"),
        text: t("email.remove_text", { address: mine.address }),
        parts: [secret],
        button: t("email.remove"),
        work: () => post("/account/email/remove", { password: secret.control.value }),
      });
      if (done) await again();
    },
    { kind: "link" },
  );
  return [
    h("p", {}, t("email.address", { address: mine.address }), " ", off),
    form([h("fieldset", {}, h("legend", {}, t("email.wants")), boxes)], t("save"), save, { more: said }),
  ];
}

function confirm(pending, again) {
  const code = field(t("email.code"), {
    autocomplete: "one-time-code",
    autocapitalize: "characters",
    spellcheck: "false",
    maxlength: 12,
  });
  return form([h("p", {}, t("email.sent", { address: pending })), code], t("email.confirm"), async () => {
    await post("/account/email/confirm", { code: code.control.value });
    await again();
  });
}

function address(again) {
  const to = field(t("email.to"), { type: "email", autocomplete: "email" });
  const secret = passwordField();
  return form([h("p", {}, t("email.add_text")), to, secret], t("email.send_code"), async () => {
    await post("/account/email", { address: to.control.value, password: secret.control.value });
    await again();
  });
}

// ---- Signing in ----

function password(go) {
  const current = field(t("account.current_password"), { type: "password", autocomplete: "current-password" });
  const next = field(t("new_password"), { type: "password", autocomplete: "new-password", hint: t("password_hint") });
  return h(
    "section",
    {},
    h("h2", {}, t("account.signing_in")),
    more(
      t("account.change_password"),
      form([h("p", {}, t("account.change_password_text")), current, next], t("account.change_password"), async () => {
        const body = { current: current.control.value, new: next.control.value };
        const signed = await post("/account/password", body);
        showRecovery(signed.recovery_code, () => go("/plume/account"));
      }),
    ),
  );
}

function username(account, again) {
  const name = field(t("username"), {
    value: account.username,
    autocomplete: "username",
    autocapitalize: "none",
    spellcheck: "false",
    maxlength: 24,
    hint: t("username_hint"),
  });
  const secret = passwordField();
  return more(
    t("account.change_username"),
    form([name, secret], t("account.change_username"), async () => {
      await post("/account/username", { username: name.control.value, password: secret.control.value });
      await again();
    }),
  );
}

function recovery(go) {
  const secret = passwordField();
  return more(
    t("account.new_recovery"),
    form([h("p", {}, t("account.new_recovery_text")), secret], t("account.new_recovery"), async () => {
      const made = await post("/account/recovery", { password: secret.control.value });
      showRecovery(made.recovery_code, () => go("/plume/account"));
    }),
  );
}

/** What a user agent says about a browser and where it runs, as few words as tell two apart. */
export function device(agent) {
  const first = (names) => names.find(([pattern]) => pattern.test(agent))?.[1];
  const browser = first([
    [/Edg/, "Edge"],
    [/OPR|Opera/, "Opera"],
    [/Firefox|FxiOS/, "Firefox"],
    [/Chrome|CriOS/, "Chrome"],
    [/Safari/, "Safari"],
  ]);
  const system = first([
    [/iPhone/, "iPhone"],
    [/iPad/, "iPad"],
    [/Android/, "Android"],
    [/Windows/, "Windows"],
    [/Mac OS X|Macintosh/, "Mac"],
    [/CrOS/, "Chromebook"],
    [/Linux/, "Linux"],
  ]);
  return [browser, system].filter(Boolean).join(", ");
}

function devices(all, again) {
  const row = (d) =>
    h(
      "li",
      {},
      h("span", {}, device(d.agent) || t("account.unknown_device")),
      d.current
        ? h("span", { class: "badge quiet" }, t("account.this_device"))
        : h("span", { class: "about" }, t("account.last_used", { date: moment(d.last_used) })),
      !d.current &&
        h(
          "span",
          { class: "doing" },
          act(
            t("account.sign_out"),
            async () => {
              await post("/account/sign-out-device", { id: d.id });
              await again();
            },
            { kind: "link" },
          ),
        ),
    );
  return h(
    "section",
    {},
    h("h2", {}, t("account.devices")),
    h("ul", { class: "people" }, all.map(row)),
    all.length > 1 &&
      act(t("account.sign_out_others"), async () => {
        await post("/account/sign-out-others");
        await again();
      }),
  );
}

// ---- Blocks, and the end ----

function blocks(all, again) {
  const row = (b) =>
    h(
      "li",
      {},
      h("span", {}, b.name),
      h(
        "span",
        { class: "doing" },
        act(
          t("account.unblock"),
          async () => {
            await post(`/members/${b.id}/unblock`);
            await again();
          },
          { kind: "link" },
        ),
      ),
    );
  return h(
    "section",
    {},
    h("h2", {}, t("account.blocks")),
    h("p", { class: "hint" }, t("account.blocks_text")),
    h("ul", { class: "people" }, all.map(row)),
  );
}

function remove(go) {
  const button = act(t("account.delete"), async () => {
    const secret = passwordField();
    const done = await ask({
      title: t("account.delete_title"),
      text: t("account.delete_text"),
      parts: [secret],
      button: t("account.delete"),
      danger: true,
      work: () => post("/account/delete", { password: secret.control.value }),
    });
    if (done) await go("/plume");
  });
  return h(
    "section",
    {},
    h("h2", {}, t("account.leave")),
    h("p", {}, t("account.delete_text")),
    button,
  );
}
