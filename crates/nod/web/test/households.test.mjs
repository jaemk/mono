// Being in several households, each apart from the others (NOD-86).
import { test } from "node:test";
import assert from "node:assert/strict";
import { boot, fakePush, fakeStorage, home, req, theirs, rules, at, H, D, JAMES } from "../helpers.mjs";

const HOUSEHOLD = [409, { code: "household", message: "you aren't in that household anymore" }];
const JIM = { member: { id: 7, name: "Jim", username: "james" }, partner: { id: 8, name: "Sam" }, former: null, tz: "UTC" };
const shown = (m, to_decide) => ({ member: { id: m.member.id, name: m.member.name }, partner: m.partner, former: m.former || null, tz: m.tz, to_decide });

/** A server where James has a household with Alex and one with Sam, or those
 *  `all` are, which shows the one the page names, else `at`. */
function server({ all = [JAMES, JIM], counts = [0, 2], on = 1 } = {}) {
  const s = { on, all, counts };
  const as = (headers) => {
    const id = Number(headers["X-Nod-Member"]) || s.on;
    return s.all.find((m) => m.member.id === id);
  };
  const list = (who) => s.all.map((m, i) => ({ ...shown(m, s.counts[i]), current: m === who }));
  const answer = (fn) => (body, headers) => {
    const who = as(headers);
    return who ? [200, fn(who, body)] : HOUSEHOLD;
  };
  s.routes = {
    "GET /nod/api/me": answer((m) => ({ ...m, to_decide: s.counts[s.all.indexOf(m)], households: list(m) })),
    "GET /nod/api/home": answer((m) => home({ ...m, mine: [req({ title: `Asked ${m.partner ? m.partner.name : "nobody"}`, requester_id: m.member.id })],
      decide: Array.from({ length: s.counts[s.all.indexOf(m)] }, (_, i) => theirs({ id: 50 + i })) })),
    "GET /nod/api/account": answer((m) => ({ ...m, former: m.former || null, recovery: true, resets: false, partner_resets: true, password: false,
      households: list(m), max_households: 5, agent_url: "https://x/nod/mcp",
      agents: [{ id: 1, name: "Claude", last_used: at(-H), here: true, with: "Alex" }, { id: 2, name: "Gemini", last_used: at(-H), here: false, with: null }],
      devices: [{ id: 1, agent: "x", created: at(-D), last_used: at(-H), current: true }] })),
    "POST /nod/api/household/switch": (body) => {
      s.on = body.member;
      return [200, { ok: true }];
    },
  };
  return s;
}

const summary = (page) => page.text("#homes summary");
const menuButtons = (page) => page.qa("#homes .menu button");

test("someone in one household sees nothing of there being more", async (t) => {
  const s = server({ all: [JAMES], counts: [0] });
  const page = await boot({ routes: s.routes });
  t.after(page.stop);
  assert.equal(page.$("homes"), null);
  await page.app.go("/nod/account");
  assert.deepEqual(page.w.history.state, { depth: 1 });
  // nor do they with a server a deploy hasn't reached yet
  const older = await boot();
  t.after(older.stop);
  assert.equal(older.$("homes"), null);
});

test("the household shown is named at the top, and the others are a press away", async (t) => {
  const s = server();
  const page = await boot({ routes: s.routes });
  t.after(page.stop);
  assert.equal(summary(page), "with Alex2");
  assert.equal(page.q("#homes summary").getAttribute("aria-label"), "household: with Alex, switch, 2 to decide in others");
  assert.deepEqual(menuButtons(page).map((b) => b.textContent), ["with Alexas James", "with Samas Jim2"]);
  assert.deepEqual(menuButtons(page).map((b) => b.getAttribute("aria-current")), ["true", null]);
  assert.match(page.text(), /Asked Alex/);

  await page.click(menuButtons(page)[1]);
  assert.deepEqual(page.last("POST /nod/api/household/switch").body, { member: 7 });
  assert.match(page.text(), /Asked Sam/);
  assert.equal(summary(page), "with Sam");
  assert.equal(page.$("decide-count").textContent, "2");
  assert.equal(page.last("GET /nod/api/home").headers["X-Nod-Member"], "7");
  assert.equal(page.session.getItem("nod.member"), "7");

  // the one shown is there already
  await page.click(menuButtons(page)[1]);
  assert.equal(page.callsTo("POST /nod/api/household/switch").length, 1);
  await page.click("add or leave one", "#homes");
  assert.equal(page.path(), "/nod/account");
  assert.equal(page.$("homes").open, false);
});

test("the menu closes with a press elsewhere or Escape, and stays open over a refresh", async (t) => {
  const s = server();
  const page = await boot({ routes: s.routes });
  t.after(page.stop);
  const menu = () => page.$("homes");
  menu().open = true;
  await page.app.refresh();
  assert.equal(menu().open, true);
  s.counts = [0, 3];
  await page.app.refresh();
  assert.equal(menu().open, true, "and when what waits there changed");
  assert.equal(summary(page), "with Alex3");
  page.$("view").click();
  assert.equal(menu().open, false);
  menu().open = true;
  const key = (k) => menu().dispatchEvent(new page.w.KeyboardEvent("keydown", { key: k, bubbles: true }));
  key("a");
  assert.equal(menu().open, true);
  key("Escape");
  assert.equal(menu().open, false);
  assert.equal(page.doc.activeElement, page.q("#homes summary"));
});

test("a tab goes on in its household whatever another one went to, and after it's loaded again", async (t) => {
  const s = server();
  const page = await boot({ routes: s.routes });
  t.after(page.stop);
  s.on = 7;
  await page.app.go("/nod/account");
  await page.app.go("/nod");
  assert.match(page.text(), /Asked Alex/);

  const again = await boot({ routes: s.routes, session: page.session });
  t.after(again.stop);
  assert.match(again.text(), /Asked Alex/);
  // a new tab is in the one gone to last
  const other = await boot({ routes: s.routes });
  t.after(other.stop);
  assert.match(other.text(), /Asked Sam/);
});

test("going back goes to the household the page was of", async (t) => {
  const s = server();
  const page = await boot({ routes: s.routes });
  t.after(page.stop);
  await page.app.go("/nod/account");
  await page.click("switch", "#households");
  assert.match(page.text(), /Asked Sam/);
  page.w.history.back();
  await page.wentBack();
  assert.equal(page.path(), "/nod/account");
  assert.equal(summary(page), "with Alex2");
  assert.equal(page.last("GET /nod/api/account").headers["X-Nod-Member"], "1");
});

test("changes that aren't saved are asked about before switching", async (t) => {
  const s = server();
  const page = await boot({ path: "/nod/settings", confirmAnswer: false, routes: { ...s.routes, "GET /nod/api/rules": [200, rules()] } });
  t.after(page.stop);
  await page.type("#view form input", "77");
  await page.click(menuButtons(page)[1]);
  assert.equal(page.confirms.length, 1);
  assert.equal(page.callsTo("POST /nod/api/household/switch").length, 0);
  assert.equal(page.path(), "/nod/settings");
});

test("a household left from somewhere else gives way to one they are in", async (t) => {
  const s = server();
  const page = await boot({ routes: s.routes });
  t.after(page.stop);
  s.all = [JIM];
  s.counts = [0];
  s.on = 7;
  await page.app.go("/nod/stats");
  page.route("GET /nod/api/stats", HOUSEHOLD);
  await page.app.go("/nod/stats");
  assert.equal(page.toast(), "you aren't in that household anymore");
  assert.equal(page.path(), "/nod");
  assert.match(page.text(), /Asked Sam/);
  assert.equal(page.$("homes"), null);

  // and the same for what is done there
  const s2 = server();
  const acting = await boot({ path: "/nod/account", routes: { ...s2.routes, "POST /nod/api/account/name": () => {
    s2.all = [JIM];
    s2.counts = [0];
    s2.on = 7;
    return HOUSEHOLD;
  } } });
  t.after(acting.stop);
  await acting.submit("#name-form");
  assert.equal(acting.toast(), "you aren't in that household anymore");
  assert.match(acting.text(), /Asked Sam/);
});

test("a notification opens in the household it's from", async (t) => {
  const s = server();
  const page = await boot({ path: "/nod/r/20?in=7", routes: { ...s.routes, "GET /nod/api/requests/20": [200, theirs({ requester: "Sam", requester_id: 8 })] } });
  t.after(page.stop);
  assert.equal(page.path(), "/nod/r/20");
  assert.equal(page.last("GET /nod/api/requests/20").headers["X-Nod-Member"], "7");
  assert.equal(summary(page), "with Sam");
  // what else the address says stays, and nonsense is left out
  const other = await boot({ path: "/nod/history?in=x&who=partner", routes: { ...s.routes,
    "GET /nod/api/history?who=partner": [200, { requests: [], small_buys: [], bought_for: [], more: false }] } });
  t.after(other.stop);
  assert.equal(other.path(), "/nod/history?who=partner");
  assert.equal(summary(other), "with Alex2");
});

test("a notification that says which household it's from goes once its request is open", async (t) => {
  const push = fakePush({ permission: "granted", endpoint: "https://push/x" });
  const s = server();
  push.notify("/nod/r/20?in=1");
  push.notify("/nod/r/21?in=1");
  const page = await boot({ push, path: "/nod/r/20", routes: { ...s.routes, "GET /nod/api/requests/20": [200, theirs()] } });
  t.after(page.stop);
  assert.deepEqual(push.notes.map((n) => n.data.url), ["/nod/r/21?in=1"]);
});

test("a household without a partner can be switched to and from", async (t) => {
  for (const [former, name] of [[null, "just you"], ["Sam", "Sam left"]]) {
    const s = server({ all: [JAMES, { ...JIM, partner: null, former }], counts: [1, 0], on: 7 });
    const page = await boot({ routes: s.routes });
    t.after(page.stop);
    assert.equal(summary(page), `${name}1`);
    assert.equal(page.$("tabs").hidden, true);
    await page.click(menuButtons(page)[0]);
    assert.equal(summary(page), "with Alex");
    assert.equal(page.$("tabs").hidden, false);
  }
});

const INVITE = { "GET /nod/api/invite/tok": [200, { from: "Sam", own: false, account: true }] };

test("an invite is joined with the account they have, and then shown", async (t) => {
  const s = server({ all: [JAMES], counts: [0] });
  const page = await boot({ path: "/nod/join/tok", routes: { ...s.routes, ...INVITE, "POST /nod/api/join/as": () => {
    s.all = [JAMES, JIM];
    s.counts = [0, 0];
    s.on = 7;
    return [200, { member: 7, recovery_code: "AAAA-BBBB" }];
  } } });
  t.after(page.stop);
  const text = page.text();
  assert.match(text, /^Sam would like your nod\./);
  assert.match(text, /You're signed in as James, and join with that account\. Each household is separate, with its own requests, rules, and spending\. Sam can't see that you're in another\./);
  const f = page.$("join-as-form");
  assert.equal(f.elements.name.value, "James");
  assert.equal(f.elements.password, undefined);
  f.elements.name.value = "Jim";
  await page.submit("#join-as-form");
  assert.deepEqual(page.last("POST /nod/api/join/as").body, { token: "tok", name: "Jim" });
  // the code that takes the place of a partner's link comes first
  assert.match(page.text(), /AAAA-BBBB/);
  assert.doesNotMatch(page.text(), /Asked/);
  await page.click("I saved it");
  assert.match(page.text(), /Asked Sam/);
  assert.equal(page.path(), "/nod");
  assert.equal(summary(page), "with Sam");
});

test("joining takes the password when they signed in a while ago", async (t) => {
  const s = server({ all: [JAMES], counts: [0] });
  const page = await boot({ path: "/nod/join/tok", routes: { ...s.routes, ...INVITE, "GET /nod/api/invite": [200, { expires: null, password: true }],
    "POST /nod/api/join/as": [401, { code: "wrong_password", message: "that isn't your current password" }] } });
  t.after(page.stop);
  page.$("join-as-form").elements.password.value = "a guess";
  await page.submit("#join-as-form");
  assert.deepEqual(page.last("POST /nod/api/join/as").body, { token: "tok", name: "James", password: "a guess" });
  assert.equal(page.toast(), "that isn't your current password");
  assert.ok(page.$("join-as-form"));
});

test("an invite opened where someone else is signed in can be joined as new", async (t) => {
  const s = server({ all: [JAMES], counts: [0] });
  const page = await boot({ path: "/nod/join/tok", routes: { ...s.routes, ...INVITE, "POST /nod/api/logout": () => {
    page.route("GET /nod/api/me", [401, { code: "unauthorized", message: "sign in first" }]);
    return [200, { ok: true }];
  } } });
  t.after(page.stop);
  await page.click("not James? sign out");
  assert.ok(page.$("join-form"));
  assert.equal(page.session.getItem("nod.member"), null);
  assert.match(page.text(), /Have an account already\? Sign in to join with it\./);
});

test("someone with an account signs in from an invite, and goes on to join", async (t) => {
  const s = server({ all: [JAMES], counts: [0] });
  const page = await boot({ path: "/nod/join/tok", routes: { ...s.routes, ...INVITE,
    "GET /nod/api/me": [401, { code: "unauthorized", message: "sign in first" }],
    "POST /nod/api/login": [401, { code: "wrong_login", message: "wrong password" }] } });
  t.after(page.stop);
  await page.click("sign in");
  assert.match(page.text(), /^Sign in to join Sam\. Email or username/);
  await page.click("go back");
  assert.ok(page.$("join-form"));
  await page.click("sign in");
  const f = page.$("signin-form");
  f.elements.username.value = "james";
  f.elements.password.value = "a guess";
  await page.submit("#signin-form");
  assert.equal(page.toast(), "wrong password");
  await page.app.refresh();
  assert.ok(page.$("signin-form"));
  page.route("POST /nod/api/login", () => {
    page.route("GET /nod/api/me", s.routes["GET /nod/api/me"]);
    return [200, { ok: true }];
  });
  await page.submit("#signin-form");
  assert.equal(page.path(), "/nod/join/tok");
  assert.match(page.text(), /You're signed in as James, and join with that account\./);
  assert.ok(page.$("join-as-form"));
});

test("an invite of one's own is still for the partner", async (t) => {
  const s = server({ all: [JAMES], counts: [0] });
  const page = await boot({ path: "/nod/join/tok", routes: { ...s.routes, "GET /nod/api/invite/tok": [200, { from: "Jim", own: true, account: false }] } });
  t.after(page.stop);
  assert.match(page.text(), /This invite is for your partner\./);
});

test("another household is started from the account page", async (t) => {
  const s = server({ all: [JAMES], counts: [0] });
  const page = await boot({ path: "/nod/account", routes: { ...s.routes, "POST /nod/api/household/another": () => {
    s.all = [JAMES, { ...JIM, partner: null }];
    s.counts = [0, 0];
    s.on = 7;
    return [200, { member: 7 }];
  } } });
  t.after(page.stop);
  assert.match(page.text("#households"), /^Households With Alex as James this one You can share nod with someone else too, in a household of its own\./);
  assert.equal(page.$("another-form").hidden, true);
  await page.click("start another household");
  assert.equal(page.$("another-form").hidden, false);
  page.$("another-form").elements.name.value = "Jim";
  await page.submit("#another-form");
  const { body } = page.last("POST /nod/api/household/another");
  assert.equal(body.name, "Jim");
  assert.ok(body.tz);
  assert.ok(page.button("make an invite link"));
  assert.equal(summary(page), "just you");
});

test("there is an end to how many households", async (t) => {
  const s = server();
  const page = await boot({ path: "/nod/account", routes: { ...s.routes, "GET /nod/api/account": async (body, headers) => {
    const [status, a] = s.routes["GET /nod/api/account"](body, headers);
    return [status, { ...a, max_households: 2 }];
  } } });
  t.after(page.stop);
  assert.match(page.text("#households"), /You can be in 2 at most\./);
  assert.equal(page.$("another-btn"), null);
});

test("the account page of one of several is of that one where it matters", async (t) => {
  const s = server();
  const page = await boot({ path: "/nod/account", routes: { ...s.routes, "POST /nod/api/account/leave": () => {
    s.all = [JIM];
    s.counts = [0];
    s.on = 7;
    return [200, { ok: true }];
  } } });
  t.after(page.stop);
  assert.match(page.text(), /Signed in as james sign out Name in this household/);
  assert.match(page.text("#households"), /With Alex as James this one With Sam as Jim switch Each is separate/);
  assert.match(page.text("#agents"), /Claude with Alex, used an hour ago.* Gemini without a partner, used/);
  assert.deepEqual(page.qa("#data a").map((a) => a.getAttribute("href")), ["/nod/api/export.csv?member=1", "/nod/api/export.json?member=1"]);
  assert.match(page.text("#own-reset"), /nobody else can make a link that sets your password: it would open all of them/);
  assert.equal(page.q("#own-reset button"), null);

  assert.match(page.text("#leave"), /^Leave this household This is the one with Alex\. .*Alex is told.*Your account and what is in your other households stay\./);
  await page.click("leave this household");
  page.$("leave-form").elements.password.value = "correct horse";
  await page.submit("#leave-form");
  assert.deepEqual(page.last("POST /nod/api/account/leave").body, { password: "correct horse" });
  assert.equal(page.toast(), "You left the household with Alex.");
  assert.match(page.text(), /Asked Sam/);
  assert.equal(page.$("homes"), null);
});

test("someone says whether their partner can make them a link", async (t) => {
  const s = server({ all: [JAMES], counts: [0] });
  const account = (extra) => (body, headers) => {
    const [status, a] = s.routes["GET /nod/api/account"](body, headers);
    return [status, { ...a, ...extra }];
  };
  const key = "GET /nod/api/account";
  const page = await boot({ path: "/nod/account", routes: { ...s.routes, [key]: account({ resets: true }), "POST /nod/api/account/partner-links": (body) => {
    page.route(key, account({ resets: body.allow }));
    return [200, { ok: true }];
  } } });
  t.after(page.stop);
  assert.match(page.text("#own-reset"), /Alex can make a link that sets a new password for you, and you're told when they do\./);
  await page.click("turn these links off");
  assert.deepEqual(page.last("POST /nod/api/account/partner-links").body, { allow: false });
  assert.equal(page.toast(), "Alex can't make you a link anymore.");
  await page.click("turn these links on");
  assert.deepEqual(page.last("POST /nod/api/account/partner-links").body, { allow: true });
  assert.equal(page.toast(), "Alex can make you a link again.");

  // which takes the password a while after signing in
  page.route(key, account({ resets: false, password: true }));
  await page.app.go("/nod/account");
  await page.click("turn these links on");
  page.$("links-form").elements.password.value = "correct horse";
  await page.submit("#links-form");
  assert.deepEqual(page.last("POST /nod/api/account/partner-links").body, { allow: true, password: "correct horse" });

  // and a partner who can't make one is told so
  page.route(key, account({ partner_resets: false }));
  await page.app.go("/nod/account");
  assert.match(page.text(), /Alex turned off links from you\./);
  assert.equal(page.$("reset-btn"), null);
  // with nobody there it isn't said
  s.all = [{ ...JAMES, partner: null }];
  page.route(key, account({ resets: true }));
  await page.app.go("/nod");
  const alone = await boot({ path: "/nod/account", routes: { ...s.routes, [key]: account({ resets: true }) } });
  t.after(alone.stop);
  assert.equal(alone.$("own-reset"), null);
});

test("an app is let into the household picked", async (t) => {
  const s = server();
  const info = "GET /nod/api/connect?client_id=x";
  const page = await boot({ path: "/nod/connect?client_id=x", routes: { ...s.routes, [info]: [200, { name: "Claude", host: "claude.ai", here: false, password: false }],
    "POST /nod/api/connect": [200, { to: "https://claude.ai/back" }] } });
  t.after(page.stop);
  assert.match(page.text(), /see what you and Alex ask for/);
  assert.match(page.text("#connect-form"), /In your household with Alex with Sam/);
  const radio = page.q("#connect-form input[value='7']");
  radio.checked = true;
  radio.dispatchEvent(new page.w.Event("change", { bubbles: true }));
  await page.wentBack();
  assert.match(page.text(), /Acting as Jim, it can: see what you and Sam ask for/);
  assert.equal(page.q("#connect-form input[value='7']").checked, true);
  await page.submit("#connect-form");
  const last = page.last("POST /nod/api/connect");
  assert.deepEqual(last.body, { client_id: "x", allow: true });
  assert.equal(last.headers["X-Nod-Member"], "7");
});

test("what was put away in one household stays so when it is in another", async (t) => {
  const s = server();
  const storage = fakeStorage();
  storage.setItem("nod.rules-seen", "1 99");
  const page = await boot({ path: "/nod/settings", storage, routes: s.routes });
  t.after(page.stop);
  assert.equal(storage.getItem("nod.rules-seen"), "1", "someone else's on this device is left out");
  await page.click(menuButtons(page)[1]);
  await page.app.go("/nod/settings");
  assert.equal(storage.getItem("nod.rules-seen"), "1 7");
});

test("the next one to sign in on a tab isn't taken for the last", async (t) => {
  const s = server();
  const page = await boot({ routes: s.routes });
  t.after(page.stop);
  const me = s.routes["GET /nod/api/me"];
  page.route("GET /nod/api/home", [401, { code: "unauthorized", message: "sign in first" }]);
  await page.app.go("/nod");
  assert.ok(page.$("signin-form"));
  assert.equal(page.$("homes"), null);
  assert.equal(page.session.getItem("nod.member"), null);
  page.route("GET /nod/api/home", s.routes["GET /nod/api/home"]);
  page.route("GET /nod/api/me", me);
  page.route("POST /nod/api/login", [200, { ok: true }]);
  await page.submit("#signin-form");
  assert.equal(page.last("GET /nod/api/me").headers["X-Nod-Member"], undefined);
});

test("a tab without storage of its own still switches", async (t) => {
  const s = server();
  const broken = { getItem: () => { throw new Error("no"); }, setItem: () => { throw new Error("no"); }, removeItem: () => { throw new Error("no"); } };
  const page = await boot({ session: broken, routes: s.routes });
  t.after(page.stop);
  await page.click(menuButtons(page)[1]);
  assert.match(page.text(), /Asked Sam/);
});
