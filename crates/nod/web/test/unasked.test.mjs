// What was bought without asking (NOD-91), and the subscriptions they already
// had (NOD-92).
import { test } from "node:test";
import assert from "node:assert/strict";
import { boot, home, req, rules, theirs, at, H, D } from "../helpers.mjs";

const RECORD = "POST /nod/api/requests/record";
const pick = (page, name, value) => {
  const i = page.q(`input[name=${name}][value="${value}"]`);
  i.checked = true;
  i.dispatchEvent(new page.w.Event("change", { bubbles: true }));
};
const shown = (page) => page.qa("#bought-form > label").filter((l) => !l.hidden).map((l) => l.querySelector("span").textContent);
/** What I bought for $189 without asking. */
const lamp = (extra) => req({ id: 30, title: "Desk lamp", price_cents: 18900, category: "home", link: null, why: "", use: null, checked: null,
  state: "bought", unasked: true, asked_at: at(0), decide_after: at(0), bought_at: at(-3 * D), actual_cents: 18900, ended_at: at(0),
  events: [{ kind: "recorded", by_id: 1, by: "James", at: at(0), data: { price_cents: 18900, every: null, on: "2026-12-13", next_on: null } }], ...extra });
/** A subscription I already had. */
const music = (extra) => lamp({ id: 31, title: "Music", price_cents: 1500, category: "media", every: "month", renew_cents: 1500, renews_on: "2027-01-08",
  bought_at: at(0), actual_cents: 0, paid_cents: 0, events: [{ kind: "recorded", by_id: 1, by: "James", at: at(0),
    data: { price_cents: 1500, every: "month", on: null, next_on: "2027-01-08" } }], ...extra });

test("something bought without asking is recorded for the day it was bought", async (t) => {
  let r = lamp();
  const page = await boot({ path: "/nod/more", routes: {
    "GET /nod/api/rules": [200, rules({ allowance: { cents: 50000, spent_cents: 10000, month: "December" }, buys: { count: 3, period: "month", bought: 1, open: 0 } })],
    [RECORD]: () => [200, r],
    "GET /nod/api/requests/30": () => [200, r],
    "POST /nod/api/requests/30/not-bought": [200, { removed: true }],
  } });
  t.after(page.stop);
  await page.click(page.q('#view a[href="/nod/bought"]'));
  assert.equal(page.path(), "/nod/bought");
  assert.equal(page.text("h1"), "Already bought");
  assert.equal(page.q('#tabs [aria-current="true"]').dataset.tab, "more");
  assert.deepEqual(shown(page), ["What did you buy?", "What it cost", "Bought on", "Link", "Anything to tell Alex?"]);
  assert.equal(page.text("#bought-tell"), "Alex is told that you bought it without asking. It counts toward your spending.");

  await page.submit("#bought-form");
  assert.equal(page.toast(), "Say what you bought.");
  await page.type("[name=title]", "Desk lamp");
  await page.submit("#bought-form");
  assert.equal(page.toast(), "Type what it cost, like 32 or 31.99.");
  await page.type("[name=price]", "189");
  assert.equal(page.text("#ask-month"), "December: $100 of $500. With this: $289 This month: 1 of 3 purchases. With this: 2");
  await page.submit("#bought-form");
  assert.equal(page.toast(), "Pick a category.");
  pick(page, "category", "home");
  await page.type("[name=link]", "not a link");
  await page.submit("#bought-form");
  assert.equal(page.toast(), "Paste a web address, or leave the link blank.");
  assert.equal(page.callsTo(RECORD).length, 0);

  await page.type("[name=link]", "example.com/lamp");
  await page.type("[name=why]", "The old one sparked.");
  const on = page.q("[name=bought_on]");
  assert.deepEqual([on.value, on.min, on.max], ["2026-12-16", "2026-11-15", "2026-12-16"]);
  // last month's doesn't count toward this one
  await page.type(on, "2026-11-20");
  assert.equal(page.text("#ask-month"), "");
  await page.type(on, "2026-12-13");
  await page.submit("#bought-form");
  assert.deepEqual(page.last(RECORD).body, { title: "Desk lamp", price_cents: 18900, category: "home", link: "https://example.com/lamp",
    why: "The old one sparked.", bought_on: "2026-12-13" });
  assert.equal(page.toast(), "Saved. Alex will be told.");
  assert.equal(page.path(), "/nod/r/30");
  assert.equal(page.text(".state"), "bought without asking for $189, Dec 13");
  assert.match(page.text(".card"), /home, added just now/);
  assert.doesNotMatch(page.text(), /Would be used|Replaces|Didn't check/);
  assert.match(page.text(), /You bought it for \$189 on Dec 13, without asking/);

  // and a way back, as it was never asked for
  await page.click(page.q("#toast button"));
  assert.equal(page.callsTo("POST /nod/api/requests/30/not-bought").length, 1);
  assert.equal(page.toast(), "Removed.");
  assert.equal(page.path(), "/nod");

  // why it was bought, as it was told
  r = lamp({ why: "The old one sparked." });
  await page.app.go("/nod/r/30");
  assert.equal(page.text(".answers"), "The old one sparked.");
});

test("what is typed in the ask form goes along, and the want comes back with an undo", async (t) => {
  const page = await boot({ path: "/nod/ask?want=4", routes: {
    "GET /nod/api/wants": [200, { wants: [{ id: 4, title: "Tent", price_cents: 24000, link: null, note: "for June", every: null, by: "me" }], partner: [] }],
    [RECORD]: [200, lamp({ title: "Tent" })],
    "GET /nod/api/requests/30": [200, lamp({ title: "Tent" })],
    "POST /nod/api/requests/30/not-bought": [200, { removed: true }],
    "POST /nod/api/wants/4/restore": [200, {}],
  } });
  t.after(page.stop);
  assert.match(page.text(), /Already bought it\?\s*record it/);
  pick(page, "category", "hobby");
  await page.click("record it");
  assert.equal(page.path(), "/nod/bought?draft=1");
  assert.deepEqual([page.q("[name=title]").value, page.q("[name=price]").value, page.q("[name=why]").value], ["Tent", "240", "for June"]);
  assert.equal(page.q("input[name=category]:checked").value, "hobby");
  assert.equal(page.q(".back").getAttribute("href"), "/nod/ask?want=4");
  assert.equal(page.button("cancel").getAttribute("href"), "/nod/ask?want=4");
  await page.submit("#bought-form");
  assert.deepEqual(page.last(RECORD).body, { title: "Tent", price_cents: 24000, category: "hobby", want: 4, why: "for June" });
  assert.equal(page.storage.items.size, 0, "the draft is done with");
  await page.click(page.q("#toast button"));
  assert.equal(page.callsTo("POST /nod/api/wants/4/restore").length, 1);
});

test("a half-written ask is where a record of it goes back to", async (t) => {
  const page = await boot({ path: "/nod/ask" });
  t.after(page.stop);
  await page.type("[name=title]", "Kettle");
  await page.click("record it");
  assert.equal(page.q(".back").getAttribute("href"), "/nod/ask");
  assert.equal(page.q("[name=title]").value, "Kettle");
  await page.click("back");
  assert.equal(page.q("[name=title]").value, "Kettle");
  assert.match(page.text(), /Picked up where you left off/);
  // nothing kept is nothing to go back to
  await page.click("start over");
  await page.app.go("/nod/bought?draft=1");
  assert.equal(page.q(".back").getAttribute("href"), "/nod/more");
  assert.equal(page.q("[name=title]").value, "");
});

test("one small enough not to ask for is logged as a small buy", async (t) => {
  const page = await boot({ path: "/nod/bought", routes: {
    "POST /nod/api/small-buys": [200, { id: 3 }],
    "POST /nod/api/small-buys/3/remove": [200, { ok: true }],
  } });
  t.after(page.stop);
  await page.type("[name=title]", "Batteries");
  await page.type("[name=price]", "9.50");
  assert.equal(page.text("#bought-tell"), "$10 or under doesn't need asking. It counts toward your spending.");
  assert.deepEqual(shown(page), ["What did you buy?", "What it cost", "Bought on"]);
  pick(page, "category", "home");
  await page.type("[name=bought_on]", "2026-12-14");
  await page.click("log as a small buy");
  assert.deepEqual(page.last("POST /nod/api/small-buys").body, { title: "Batteries", price_cents: 950, category: "home", on: "2026-12-14" });
  assert.equal(page.callsTo(RECORD).length, 0);
  assert.equal(page.toast(), "Logged Batteries.");
  assert.equal(page.path(), "/nod");
  await page.click(page.q("#toast button"));
  assert.equal(page.callsTo("POST /nod/api/small-buys/3/remove").length, 1);
});

test("in a no-buy it says that it counts as bought in it", async (t) => {
  const page = await boot({ path: "/nod/bought", routes: {
    "GET /nod/api/rules": [200, rules({ no_buy: { id: 5, member_id: 1, first_on: "2026-12-14", last_on: "2026-12-23", starts_at: "2026-12-14T05:00:00Z",
      ends_at: "2026-12-24T05:00:00Z", days: 10, day: 3 } })],
  } });
  t.after(page.stop);
  assert.match(page.text("#bought-tell"), /It counts toward your spending, and as bought in your no-buy\.$/);
  // before it began
  await page.type("[name=bought_on]", "2026-12-13");
  assert.match(page.text("#bought-tell"), /It counts toward your spending\.$/);
});

test("a subscription they already have is added without asking", async (t) => {
  let subs = [];
  const page = await boot({ path: "/nod", routes: {
    "GET /nod/api/home": () => [200, home({ subs, start: { rules_seen: true, asked: false, subs_added: false, ask_over_cents: 1000 } })],
    [RECORD]: () => [200, (subs = [music()])[0]],
    "GET /nod/api/requests/31": () => [200, music()],
    "POST /nod/api/requests/31/not-bought": () => [200, (subs = []) && { removed: true }],
  } });
  t.after(page.stop);
  assert.match(page.text(), /Subscriptions you already have no asking needed, and what they cost counts from then on add/);
  await page.click(page.q('#view a[href="/nod/bought?every=month"]'));
  assert.equal(page.text("h1"), "A subscription you already have");
  assert.equal(page.q("input[name=pays]:checked").value, "monthly");
  assert.deepEqual(shown(page), ["What is it?", "What it costs a month", "Next payment", "Link", "Anything to tell Alex?"]);
  assert.equal(page.text("#bought-tell"), "No asking needed for one you already have. Alex is told, and it counts from the next payment on.");
  await page.submit("#bought-form");
  assert.equal(page.toast(), "Say what it is.");
  await page.type("[name=title]", "Music");
  await page.submit("#bought-form");
  assert.equal(page.toast(), "Type what it costs, like 15 or 15.99.");
  // however little it is
  await page.type("[name=price]", "9");
  assert.equal(page.text("#ask-month"), "");
  await page.submit("#bought-form");
  assert.equal(page.toast(), "Pick the day of its next payment.");
  const next = page.q("[name=next_on]");
  assert.deepEqual([next.value, next.min, next.max], ["", "2026-12-17", "2027-12-16"]);
  await page.type(next, "2027-01-08");
  pick(page, "pays", "yearly");
  assert.match(page.text("#bought-form"), /What it costs a year/);
  pick(page, "pays", "monthly");
  pick(page, "category", "media");
  await page.click("add it");
  assert.deepEqual(page.last(RECORD).body, { title: "Music", price_cents: 900, category: "media", why: "", every: "month", next_on: "2027-01-08" });
  assert.equal(page.toast(), "Added Music.");
  assert.equal(page.path(), "/nod");
  assert.match(page.text(), /Subscriptions .*Music next paid Jan 8 .*add one you already have/);

  await page.app.go("/nod/r/31");
  assert.match(page.text(".card"), /you already had it, nothing paid since Dec 16/);
  assert.match(page.text(), /You added it, a subscription you already had, at \$15 a month, next paid Jan 8/);
  await page.click("I don't have it after all");
  assert.deepEqual(page.confirms, ["Remove Music? It goes as if you never added it."]);
  assert.equal(page.callsTo("POST /nod/api/requests/31/not-bought").length, 1);
  assert.equal(page.toast(), "Removed Music.");
  assert.equal(page.path(), "/nod");
  assert.doesNotMatch(page.text(), /next paid/);
});

test("removing one asks first, and a server without them says nothing of them", async (t) => {
  const page = await boot({ path: "/nod/r/30", confirmAnswer: false, routes: {
    "GET /nod/api/requests/30": [200, lamp()],
    "GET /nod/api/home": [200, home({ start: { rules_seen: true, asked: false, ask_over_cents: 1000 } })],
  } });
  t.after(page.stop);
  await page.click("not bought after all");
  assert.deepEqual(page.confirms, ["Remove Desk lamp? It goes as if you never added it."]);
  assert.equal(page.callsTo("POST /nod/api/requests/30/not-bought").length, 0);
  await page.app.go("/nod");
  assert.doesNotMatch(page.text(), /Subscriptions you already have/);
});

test("a day it was bought is corrected as far back as it could be recorded from", async (t) => {
  const page = await boot({ path: "/nod/r/30", routes: { "GET /nod/api/requests/30": [200, lamp({ asked_at: at(-H) })] } });
  t.after(page.stop);
  await page.click("correct cost or day");
  const on = page.q('[data-drawer="correct"] [name=bought_on]');
  assert.deepEqual([on.value, on.min, on.max], ["2026-12-13", "2026-11-15", "2026-12-16"]);
});

test("the partner sees it where they decide, and on its page", async (t) => {
  const r = theirs({ id: 30, title: "Desk lamp", state: "bought", unasked: true, why: "", use: null, checked: null, bought_at: at(-3 * D), actual_cents: 18900, ended_at: at(0),
    asked_at: at(0), events: [{ kind: "recorded", by_id: 2, by: "Alex", at: at(0), data: { price_cents: 18900, on: null } }] });
  const sub = theirs({ ...r, id: 31, title: "Music", every: "month", price_cents: 1500, renew_cents: 1500, renews_on: "2027-01-08", bought_at: at(-40 * D), paid_cents: 1500, actual_cents: 0,
    events: [{ kind: "recorded", by_id: 2, by: "Alex", at: at(0), data: { price_cents: 1500, every: "month", next_on: "2027-01-08" } }] });
  const page = await boot({ path: "/nod/decide", routes: {
    "GET /nod/api/home": [200, home({ partner_unasked: [r] })],
    "GET /nod/api/requests/30": [200, r],
    "GET /nod/api/requests/31": [200, sub],
  } });
  t.after(page.stop);
  assert.match(page.text(), /Alex bought without asking the last week Desk lamp Dec 13 \$189/);
  await page.click(page.q('#view a[href="/nod/r/30"]'));
  assert.equal(page.text(".state"), "bought without asking for $189, Dec 13");
  assert.match(page.text(".card"), /home, Alex added just now/);
  assert.match(page.text(), /Alex bought it for \$189, without asking/);
  await page.app.go("/nod/r/31");
  assert.match(page.text(".card"), /they already had it, \$15 paid since Nov 6/);
  assert.match(page.text(), /Alex added it, a subscription they already had, at \$15 a month, next paid Jan 8/);
});

test("the history and the stats say what wasn't asked for", async (t) => {
  const month = (extra) => ({ month: "2026-12", spent_cents: 18900, small_cents: 0, subs_cents: 0, kept_cents: 0, approved: 0, refused: 0, withdrawn: 0, expired: 0, ...extra });
  const stats = (extra) => ({ mine: { months: [month(extra)], categories: [] }, partner: { months: [month()], categories: [] } });
  const page = await boot({ path: "/nod/history?outcome=unasked", routes: {
    "GET /nod/api/history?who=me&outcome=unasked": [200, { requests: [lamp()], small_buys: [] }],
    "GET /nod/api/history?who=me": [200, { requests: [lamp(), music(), music({ cancelled_at: at(-D) })], small_buys: [] }],
    "GET /nod/api/history?who=partner&outcome=unasked": [200, { requests: [], small_buys: [] }],
    "GET /nod/api/stats": () => [200, stats({ unasked: 1 })],
    "GET /nod/api/spent?who=me&month=2026-12": [200, { cents: 18900, count: 1, more: false, month: "2026-12", category: null, kept: [], kept_cents: 0,
      payments: [{ kind: "bought", id: 30, title: "Desk lamp", category: "home", cents: 18900, at: at(-3 * D), sub: false, unasked: true, for: null }] }],
  } });
  t.after(page.stop);
  assert.equal(page.text(".group h2"), "Bought without asking");
  assert.match(page.text(), /Desk lamp bought Dec 13, without asking \$189/);
  await page.app.go("/nod/history");
  assert.match(page.text(), /Music added Dec 16/);
  assert.match(page.text(), /Music cancelled Dec 15/);
  await page.app.go("/nod/history?who=partner&outcome=unasked");
  assert.match(page.text(), /Nothing bought without asking\./);

  await page.app.go("/nod/stats");
  assert.match(page.text(), /Nothing decided in the last year, 1 bought without asking\./);
  page.route("GET /nod/api/stats", [200, stats({ unasked: 2, approved: 3 })]);
  await page.app.go("/nod/stats");
  assert.match(page.text(), /In the last year: 3 approved, 0 turned down, 0 withdrawn, 2 bought without asking\./);
  await page.app.go("/nod/spent?month=2026-12");
  assert.equal(page.text(".smalls"), "Desk lamp home, Dec 13, without asking $189");
});
