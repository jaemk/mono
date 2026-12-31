// The day something was bought (NOD-18), putting a purchase (NOD-89) or a
// small buy (NOD-20) right, and the payments behind the stats (NOD-90).
import { test } from "node:test";
import assert from "node:assert/strict";
import { boot, flush, home, req, rules, theirs, JAMES, at, H, D } from "../helpers.mjs";

const day = (page, name, scope = "#view") => page.q(`${scope} [name=${name}]`);

test("a purchase is marked as of the day it was bought", async (t) => {
  const r = req({ state: "approved", approved_cents: 18000, approval_ends: at(D), asked_at: at(-9 * D) });
  const page = await boot({ path: "/nod/r/10", routes: {
    "GET /nod/api/requests/10": [200, r],
    "POST /nod/api/requests/10/bought": [200, r],
  } });
  t.after(page.stop);
  await page.click("I bought it");
  const drawer = '[data-drawer="bought"]';
  const on = day(page, "bought_on", drawer);
  assert.deepEqual([on.value, on.min, on.max], ["2026-12-16", "2026-12-07", "2026-12-16"]);
  on.value = "2026-12-12";
  await page.click("save", drawer);
  assert.deepEqual(page.last("POST /nod/api/requests/10/bought").body, { actual_cents: 18000, bought_on: "2026-12-12" });

  // today says nothing, and nor does a day that was cleared
  for (const value of ["2026-12-16", ""]) {
    await page.app.go("/nod/r/10");
    await page.click("I bought it");
    day(page, "bought_on", drawer).value = value;
    await page.click("save", drawer);
    assert.deepEqual(page.last("POST /nod/api/requests/10/bought").body, { actual_cents: 18000 });
  }
});

test("there is no day to pick for what was asked for today, or a subscription", async (t) => {
  let r = req({ state: "approved", approved_cents: 18000, approval_ends: at(D), asked_at: at(-H) });
  const page = await boot({ path: "/nod/r/10", routes: { "GET /nod/api/requests/10": () => [200, r] } });
  t.after(page.stop);
  assert.equal(day(page, "bought_on"), null);
  assert.ok(day(page, "return_by"));
  r = { ...r, every: "month", asked_at: at(-9 * D) };
  await page.app.go("/nod/r/10");
  assert.equal(day(page, "bought_on"), null);
  assert.ok(day(page, "first_on"));
});

test("what is bought for the partner counts toward the days it was bought in", async (t) => {
  const r = theirs({ asked_at: at(-40 * D), my_allowance: { cents: 50000, spent_cents: 10000, month: "December" }, my_buys: { count: 3, period: "month", bought: 1, open: 0 } });
  const page = await boot({ path: "/nod/r/20", routes: {
    "GET /nod/api/requests/20": () => [200, r],
    "POST /nod/api/requests/20/buy-for": [200, r],
  } });
  t.after(page.stop);
  await page.click("buy it for Alex");
  const drawer = '[data-drawer="buy_for"]';
  const standing = () => page.text(`${drawer} .standing`);
  const on = day(page, "bought_on", drawer);
  assert.equal(standing(), "December: $100 of $500. With this: $530 This month: 1 of 3 purchases. With this: 2");
  await page.type(on, "2026-12-02");
  assert.match(standing(), /With this: \$530 .* With this: 2$/);
  await page.type(on, "2026-11-28");
  assert.equal(standing(), "");
  r.my_buys = { count: 9, period: "year", bought: 4, open: 0 };
  await page.app.go("/nod/r/20");
  await page.click("buy it for Alex");
  await page.type(day(page, "bought_on", drawer), "2026-11-28");
  assert.equal(standing(), "This year: 4 of 9 purchases. With this: 5");
  r.my_buys = { count: 2, period: "week", bought: 0, open: 0 };
  await page.app.go("/nod/r/20");
  await page.click("buy it for Alex");
  assert.match(standing(), /This week: 0 of 2 purchases/);
  await page.type(day(page, "bought_on", drawer), "2026-12-15");
  assert.doesNotMatch(standing(), /This week/);
  await page.click("save", drawer);
  assert.deepEqual(page.last("POST /nod/api/requests/20/buy-for").body, { actual_cents: 43000, bought_on: "2026-12-15" });
});

test("what a purchase cost and its day are corrected", async (t) => {
  let r = req({ state: "bought", approved_cents: 18000, actual_cents: 17500, asked_at: at(-9 * D), bought_at: at(-5 * D), ended_at: at(-4 * D), return_by: null });
  const page = await boot({ path: "/nod/r/10", routes: {
    "GET /nod/api/requests/10": () => [200, r],
    "POST /nod/api/requests/10/correct": (body) => [200, (r = { ...r, actual_cents: body.actual_cents })],
  } });
  t.after(page.stop);
  const drawer = '[data-drawer="correct"]';
  assert.equal(page.q(drawer).hidden, true);
  await page.click("correct cost or day");
  assert.equal(page.q(drawer).hidden, false);
  const cost = () => page.q(`${drawer} .price-in input`);
  assert.deepEqual([cost().value, day(page, "bought_on", drawer).value], ["175", "2026-12-11"]);
  // one drawer at a time
  await page.click("set a return day");
  assert.equal(page.q(drawer).hidden, true);
  await page.click("correct cost or day");
  assert.equal(page.q('[data-drawer="return_by"]').hidden, true);

  cost().value = "about 20";
  await page.click("save", drawer);
  assert.equal(page.toast(), "Type what it cost, like 32 or 31.99.");
  assert.equal(page.callsTo("POST /nod/api/requests/10/correct").length, 0);
  cost().value = "176.50";
  await page.click("save", drawer);
  assert.deepEqual(page.last("POST /nod/api/requests/10/correct").body, { actual_cents: 17650, bought_on: "2026-12-11" });
  assert.equal(page.toast(), "Saved. Alex will be told.");
  assert.equal(page.text(".state"), "bought for $176.50, Dec 11");

  await page.click("correct cost or day");
  await page.click("save", drawer);
  assert.equal(page.toast(), "Nothing changed.");
  await page.click("correct cost or day");
  // it was today after all
  day(page, "bought_on", drawer).value = "2026-12-16";
  await page.click("save", drawer);
  assert.equal(page.last("POST /nod/api/requests/10/correct").body.bought_on, "2026-12-16");
  assert.equal(page.toast(), "Saved. Alex will be told.");
});

test("only the one who paid corrects a purchase, with or without a partner", async (t) => {
  const bought = { state: "bought", actual_cents: 17500, asked_at: at(-H), bought_at: at(-H), ended_at: at(-H) };
  let r = req({ ...bought, buyer_id: 2, buyer: "Alex" });
  let me = JAMES;
  const page = await boot({ path: "/nod/r/10", routes: {
    "GET /nod/api/me": () => [200, me],
    "GET /nod/api/requests/10": () => [200, r],
    "POST /nod/api/requests/10/correct": () => [200, r],
  } });
  t.after(page.stop);
  assert.doesNotMatch(page.text(".card"), /correct/);
  r = theirs({ ...bought, id: 10, buyer_id: 1, buyer: "James" });
  await page.app.go("/nod/r/10");
  // asked for today, so only the cost can be wrong
  await page.click("correct the cost");
  assert.equal(day(page, "bought_on"), null);
  r = req({ ...bought, every: "month", renew_cents: 17500, renews_on: "2027-01-16" });
  await page.app.go("/nod/r/10");
  assert.doesNotMatch(page.text(".card"), /correct/);

  // the partner left
  me = { ...JAMES, partner: null, former: "Alex" };
  r = req(bought);
  const alone = await boot({ path: "/nod/r/10", me, routes: { "GET /nod/api/requests/10": [200, r], "POST /nod/api/requests/10/correct": [200, r] } });
  t.after(alone.stop);
  await alone.click("correct the cost");
  alone.q('[data-drawer="correct"] input').value = "170";
  await alone.click("save", '[data-drawer="correct"]');
  assert.equal(alone.toast(), "Saved.");
});

test("a small buy is logged for the day it was bought", async (t) => {
  const page = await boot({ path: "/nod/ask", routes: {
    "GET /nod/api/rules": [200, rules({ allowance: { cents: 50000, spent_cents: 10000, month: "December" } })],
    "POST /nod/api/small-buys": [200, { id: 3 }],
  } });
  t.after(page.stop);
  await page.type("[name=title]", "Coffee beans");
  await page.type("[name=price]", "8.50");
  page.q('input[name=category][value="food and drink"]').checked = true;
  const on = day(page, "on");
  assert.deepEqual([on.value, on.min, on.max], ["2026-12-16", "2026-11-15", "2026-12-16"]);
  assert.match(page.text("#ask-month"), /With this: \$108\.50/);
  // not of this month, so it takes nothing of its allowance
  await page.type(on, "2026-11-30");
  assert.equal(page.text("#ask-month"), "");
  await page.click(page.$("log-small"));
  assert.deepEqual(page.last("POST /nod/api/small-buys").body, { title: "Coffee beans", price_cents: 850, category: "food and drink", on: "2026-11-30" });
});

test("a small buy is changed where it's listed", async (t) => {
  const gum = { id: 5, title: "Gum", price_cents: 300, category: "sweets", at: at(-40 * D) };
  const page = await boot({ path: "/nod/history", routes: {
    "GET /nod/api/history?who=me": () => [200, { requests: [], small_buys: [gum] }],
    "GET /nod/api/rules": [200, rules({ categories: { mine: ["food", "other"], partner: [] } })],
    "POST /nod/api/small-buys/5/edit": (body) => [200, Object.assign(gum, body) && { ok: true }],
  } });
  t.after(page.stop);
  const f = () => page.q(".smalls form");
  await page.click("edit", ".smalls");
  assert.equal(page.doc.activeElement, f().elements.title);
  const { title, price, on, category } = f().elements;
  // it is from longer ago than one can be logged for, in a category that's gone
  assert.deepEqual([title.value, price.value, on.value, on.min, category.value], ["Gum", "3", "2026-11-06", "2026-11-06", "sweets"]);
  assert.deepEqual([...category.options].map((o) => o.value), ["food", "other", "sweets"]);
  await page.click("cancel", ".smalls");
  assert.equal(page.text(".smalls"), "Gum sweets, Nov 6 $3 edit");
  assert.equal(page.doc.activeElement.textContent, "edit");

  await page.click("edit", ".smalls");
  await page.type(f().elements.title, " ");
  await page.submit(".smalls form");
  assert.equal(page.toast(), "Say what it was.");
  await page.type(f().elements.title, "Gum and mints");
  await page.type(f().elements.price, "free");
  await page.submit(".smalls form");
  assert.equal(page.toast(), "Type what it cost, like 8 or 7.99.");
  assert.equal(page.callsTo("POST /nod/api/small-buys/5/edit").length, 0);
  await page.type(f().elements.price, "4.25");
  f().elements.category.value = "food";
  await page.submit(".smalls form");
  assert.deepEqual(page.last("POST /nod/api/small-buys/5/edit").body, { title: "Gum and mints", price_cents: 425, category: "food", on: "2026-11-06" });
  assert.equal(page.toast(), "Saved.");
  assert.equal(page.text(".smalls"), "Gum and mints food, Nov 6 $4.25 edit");
});

test("a changed small buy isn't left unsaved without asking", async (t) => {
  let release;
  const page = await boot({ path: "/nod/history", confirmAnswer: false, routes: {
    "GET /nod/api/history?who=me": [200, { requests: [], small_buys: [{ id: 5, title: "Gum", price_cents: 300, category: "other", at: at(-D) }] }],
  } });
  t.after(page.stop);
  await page.click("edit", ".smalls");
  await page.type(".smalls [name=title]", "Mints");
  await page.click("mine", "#tabs");
  assert.equal(page.path(), "/nod/history");
  assert.deepEqual(page.confirms, ["Leave without saving your changes?"]);
  await page.click("cancel", ".smalls");
  // a page left while the form loads is done with
  page.route("GET /nod/api/rules", () => new Promise((r) => (release = r)));
  page.button("edit", ".smalls").click();
  await page.app.go("/nod/more");
  release([200, rules()]);
  await flush();
  assert.equal(page.q("form"), null);
});

const pay = (kind, id, title, cents, extra) => ({ kind, id, title, category: "tech", cents, at: at(-D), sub: false, for: null, ...extra });
const spent = (extra) => ({ cents: 0, count: 0, payments: [], more: false, month: "2026-12", category: null, kept: [], kept_cents: 0, ...extra });

test("a month shows what it's made of, and what wasn't spent", async (t) => {
  const page = await boot({ path: "/nod/spent?month=2026-12", routes: {
    "GET /nod/api/spent?who=me&month=2026-12": [200, spent({ cents: 65150, count: 5, payments: [
      pay("bought", 1, "Lamp", 4500), pay("bought", 2, "Mixer", 40000, { for: "Alex", category: "home" }),
      pay("renewal", 3, "Netflix", 1500, { sub: true }), pay("bought", 4, "Music", 1200, { sub: true }), pay("small", 1, "Gum", 950, { category: "other" })],
    kept_cents: 60000, kept: [{ id: 7, title: "Lens", category: "tech", state: "refused", every: null, cents: 42000, at: at(-2 * D) },
      { id: 8, title: "Gym", category: "health", state: "withdrawn", every: "month", cents: 18000, at: at(-3 * D) }] })],
  } });
  t.after(page.stop);
  assert.equal(page.text("h1"), "Spent in December");
  assert.equal(page.text(".unspent"), "$651.50 in 5 payments.");
  assert.deepEqual(page.qa(".smalls li").map((li) => li.textContent), [
    "Lamptech, Dec 15$45", "Mixerhome, Dec 15, for Alex$400", "Netflixtech, Dec 15, renewed$15", "Musictech, Dec 15, started$12",
    "Gumother, Dec 15, small buy$9.50edit", "Lensno, Dec 14$420", "Gymwithdrawn Dec 13, counted for a year$180"]);
  assert.deepEqual(page.qa(".smalls a").map((a) => a.getAttribute("href")),
    ["/nod/r/1", "/nod/r/2", "/nod/r/3", "/nod/r/4", "/nod/r/7", "/nod/r/8"]);
  assert.equal(page.text(".group h2"), "Asked for but not spent $600");
  assert.equal(page.q(".back").getAttribute("href"), "/nod/stats");
  assert.equal(page.q('#tabs [aria-current="true"]').dataset.tab, "more");
});

test("a category shows a year of it, the partner's to read only", async (t) => {
  const page = await boot({ path: "/nod/spent?who=partner&category=food+and+drink", routes: {
    "GET /nod/api/spent?who=partner&category=food+and+drink": [200, { ...spent({ cents: 1700, count: 2, more: true, month: null, category: "food and drink",
      payments: [pay("small", 1, "Tea", 800), pay("bought", 9, "Kettle", 900, { for: "James" })] }), kept: undefined, kept_cents: undefined }],
    "GET /nod/api/spent?who=partner&category=food+and+drink&rows=200": [200, spent({ cents: 1700, count: 2, month: null, category: "food and drink", payments: [pay("small", 1, "Tea", 800)] })],
  } });
  t.after(page.stop);
  assert.equal(page.text("h1"), "What Alex spent on food and drink");
  assert.equal(page.text(".unspent"), "$17 in 2 payments, in the last year.");
  assert.equal(page.text(".smalls"), "Tea Dec 15, small buy $8 Kettle Dec 15, for you $9");
  page.env.scrollTo(0, 700);
  page.scrolls.length = 0;
  await page.click("show older");
  assert.equal(page.path(), "/nod/spent?who=partner&category=food+and+drink&rows=200");
  assert.deepEqual(page.scrolls, [], "it stays where it is");
  assert.doesNotMatch(page.text(), /show older/);
});

test("a month of an earlier year, one with nothing, and one that can't be read", async (t) => {
  const page = await boot({ path: "/nod/spent?month=2025-11&category=tech", routes: {
    "GET /nod/api/spent?who=me&month=2025-11&category=tech": [200, spent({ month: "2025-11", category: "tech" })],
    "GET /nod/api/spent?who=me&month=never": [400, { code: "invalid", message: "month must be like 2027-01" }],
  } });
  t.after(page.stop);
  assert.equal(page.text("h1"), "Spent on tech in November 2025");
  assert.match(page.text(), /Nothing spent\./);
  assert.equal(page.q(".smalls"), null);
  await page.app.go("/nod/spent?month=never");
  assert.match(page.text(), /month must be like 2027-01/);
});

test("a small buy is changed among the payments too", async (t) => {
  let payments = [pay("small", 5, "Gum", 950)];
  const page = await boot({ path: "/nod/spent?month=2026-12", routes: {
    "GET /nod/api/spent?who=me&month=2026-12": () => [200, spent({ cents: 950, count: 1, payments })],
    "POST /nod/api/small-buys/5/edit": (body) => [200, (payments = [pay("small", 5, body.title, body.price_cents)]) && { ok: true }],
    "GET /nod/api/home": [200, home()],
  } });
  t.after(page.stop);
  await page.click("edit", ".smalls");
  await page.type(".smalls [name=price]", "0.95");
  await page.submit(".smalls form");
  assert.equal(page.path(), "/nod/spent?month=2026-12");
  assert.equal(page.text(".smalls"), "Gum tech, Dec 15, small buy $0.95 edit");
});
