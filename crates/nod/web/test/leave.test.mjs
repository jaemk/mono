// Leaving nod, and what it is like for whoever stays (NOD-76).
import { test } from "node:test";
import assert from "node:assert/strict";
import { boot, fakePush, home, req, theirs, at, H, D, JAMES } from "../helpers.mjs";

const LEFT = { ...JAMES, partner: null, former: "Alex" };
const SIGNED_OUT = [401, { code: "unauthorized", message: "sign in first" }];
const ALEX = { mine: false, name: "Alex" };

function account(extra = {}) {
  return { ...JAMES, former: null, recovery: true, devices: [
    { id: 1, agent: "Mozilla/5.0 (Linux; Android 14) Chrome/131.0 Mobile Safari/537.36", created: at(-D), last_used: at(-H), current: true },
  ], ...extra };
}

test("an account is deleted with its password, and nothing stays on the device", async (t) => {
  const push = fakePush({ permission: "granted" });
  const page = await boot({ push, path: "/nod/account", routes: {
    "GET /nod/api/account": [200, account()],
    "POST /nod/api/account/leave": [401, { code: "wrong_password", message: "that isn't your current password" }],
  } });
  t.after(page.stop);
  push.notify("/nod/r/1");
  const text = page.text("#leave");
  assert.match(text, /^Delete your account This deletes your account and everything you asked for, logged, or want./);
  assert.match(text, /Alex is told, keeps what they asked for with what you said on it, and can invite someone else. It can't be undone, so download what you want to keep first./);
  assert.equal(page.button("What nod keeps").getAttribute("href"), "/nod/about#keeps");
  assert.equal(page.$("leave-form").hidden, true);
  await page.click("delete my account");
  assert.equal(page.$("leave-form").hidden, false);
  assert.equal(page.callsTo("POST /nod/api/account/leave").length, 0);
  page.$("leave-form").elements.password.value = "nope";
  await page.submit("#leave-form");
  assert.equal(page.toast(), "that isn't your current password");
  assert.equal(page.path(), "/nod/account");

  page.route("POST /nod/api/account/leave", () => {
    page.route("GET /nod/api/me", SIGNED_OUT);
    return [200, { ok: true }];
  });
  page.$("leave-form").elements.password.value = "correct horse";
  await page.submit("#leave-form");
  assert.deepEqual(page.last("POST /nod/api/account/leave").body, { password: "correct horse" });
  assert.equal(page.toast(), "Your account is deleted.");
  assert.equal(page.path(), "/nod");
  assert.ok(page.$("signin-form"));
  assert.equal(page.$("tabs").hidden, true);
  assert.deepEqual(push.notes, []);
});

test("a copy of what nod has can be downloaded, above where the account is deleted (NOD-78)", async (t) => {
  for (const own of [false, true]) {
    const api = own ? "/api" : "/nod/api";
    const page = await boot({ own, path: own ? "/account" : "/nod/account", routes: { [`GET ${api}/account`]: [200, account()] } });
    t.after(page.stop);
    assert.match(page.text("#data"), /^Your data What you paid each purchase, for a spreadsheet \(csv\) download Everything what you asked for/);
    const files = page.qa("#data a");
    assert.deepEqual(files.map((a) => a.getAttribute("href")), [`${api}/export.csv`, `${api}/export.json`]);
    assert.deepEqual(files.map((a) => a.getAttribute("aria-label")), ["download what you paid", "download everything"]);
    // the browser saves them, and the page stays
    for (const a of files) {
      assert.ok(a.hasAttribute("download"));
      assert.ok(!a.hasAttribute("data-nav"));
    }
    assert.equal(page.$("data").nextElementSibling, page.$("leave"));
  }
});

test("the last one is told that the household goes with them", async (t) => {
  const page = await boot({ path: "/nod/account", me: LEFT, routes: { "GET /nod/api/account": [200, account({ partner: null, former: "Alex" })] } });
  t.after(page.stop);
  assert.match(page.text("#leave"), /You're the only one here, so this deletes your household and everything in it./);
});

test("a server that can't delete an account yet doesn't offer it", async (t) => {
  const { former, ...older } = account();
  assert.equal(former, null);
  const page = await boot({ path: "/nod/account", routes: { "GET /nod/api/account": [200, older] } });
  t.after(page.stop);
  assert.equal(page.$("leave"), null);
});

test("after a partner left the first page is the one to invite someone, with what is still open", async (t) => {
  const mine = [
    req({ id: 1, title: "Merino socks", price_cents: 3200, state: "approved", approved_cents: 3200, approval_ends: at(6 * D) }),
    req({ id: 3, title: "Kindle Scribe", price_cents: 39900, nudge_after: at(-H) }),
  ];
  const page = await boot({ me: LEFT, routes: { "GET /nod/api/home": [200, home({ ...LEFT, mine })] } });
  t.after(page.stop);
  const text = page.text();
  assert.match(text, /^Alex left nod. What you asked for and bought is still here. To ask for more, invite someone to be your second opinion. Whoever joins sees what you asked for./);
  assert.match(text, /Merino socks 6 days left to buy/);
  assert.match(text, /Kindle Scribe nobody to decide on it/);
  assert.doesNotMatch(text, /deletes your household/);
  assert.ok(page.button("make an invite link"));
  assert.deepEqual(page.qa(".links a").map((a) => a.getAttribute("href")),
    ["/nod/history", "/nod/stats", "/nod/wants", "/nod/goal", "/nod/settings", "/nod/account"]);

  // their own pages open, and the ones between two people lead here
  for (const path of ["/nod/decide", "/nod/ask", "/nod/gifts", "/nod/no-buy", "/nod/more"]) {
    await page.app.go(path);
    assert.match(page.text(), /^Alex left nod./, path);
  }
  page.route("GET /nod/api/requests/3", [200, mine[1]]);
  await page.app.go("/nod/r/3");
  assert.match(page.text(), /Kindle Scribe/);
  // nobody to nudge
  assert.throws(() => page.button("nudge whoever joins"));
  assert.doesNotMatch(page.text(), /nudge/);
});

test("a partner who leaves while a page is open changes it at the next refresh", async (t) => {
  const page = await boot({ routes: { "GET /nod/api/home": [200, home({ decide: [theirs()] })] } });
  t.after(page.stop);
  assert.equal(page.$("tabs").hidden, false);
  page.route("GET /nod/api/me", [200, LEFT]);
  page.route("GET /nod/api/home", [200, home(LEFT)]);
  await page.app.refresh();
  assert.match(page.text(), /^Alex left nod./);
  assert.equal(page.$("tabs").hidden, true);
  await page.app.go("/nod/decide");
  assert.match(page.text(), /^Alex left nod./);
});

test("history of one's own has no other side to switch to", async (t) => {
  const page = await boot({ me: LEFT, path: "/nod/history", routes: {
    "GET /nod/api/history?who=me": [200, { requests: [req({ id: 4, title: "Keyboard", state: "refused", ended_at: at(-D), decided_by: ALEX })],
      small_buys: [], bought_for: [], more: false }],
  } });
  t.after(page.stop);
  assert.equal(page.text(), "back Asked Keyboard no, Dec 15 $180");
});

test("an invite from someone else says to delete your own account first", async (t) => {
  const page = await boot({ path: "/nod/join/tok", me: { ...JAMES, partner: null, former: null },
    routes: { "GET /nod/api/invite/tok": [200, { from: "Sam", own: false }] } });
  t.after(page.stop);
  assert.match(page.text(), /Sam invited you, and you have a household of your own here. To join theirs instead, delete your account, then open this link again./);
  assert.equal(page.$("join-form"), null);
});

test("what an earlier partner decided keeps their name", async (t) => {
  const SAM = { ...JAMES, partner: { id: 3, name: "Sam" }, former: null };
  const refused = req({ id: 4, title: "Keyboard", state: "refused", ended_at: at(-D), decided_by: ALEX });
  const page = await boot({ me: SAM, routes: { "GET /nod/api/home": [200, home({ ...SAM, ended: [refused],
    bought_for: [req({ id: 5, title: "Mug", state: "bought", buyer_id: 2, buyer: "Alex", bought_at: at(-D), actual_cents: 2400 })] })] } });
  t.after(page.stop);
  assert.match(page.text(), /Alex bought for you/);
  assert.match(page.text(), /Alex said no/);
  assert.doesNotMatch(page.text(), /Sam said no|Sam bought/);

  // and to whoever joined, that it wasn't them
  const samsView = { ...theirs({ id: 4, title: "Keyboard", state: "refused", ended_at: at(-D), decided_by: ALEX }) };
  const asked = theirs({ id: 6, title: "Keyboard", prior_id: 4, prior: { state: "refused", ended_at: at(-D), decided_by: ALEX } });
  const other = await boot({ path: "/nod/decide", routes: { "GET /nod/api/home": [200, home({ decide: [asked], decided: [samsView] })] } });
  t.after(other.stop);
  assert.match(other.text(), /asked for before, and Alex said no/);
  assert.match(other.text(), /Decided open one to change your mind/);
  assert.doesNotMatch(other.text(), /[Yy]ou decided|you said no/);
});
