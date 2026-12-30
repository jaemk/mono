// The way to the shop (NOD-13), and buying something for the partner (NOD-59).
import { test } from "node:test";
import assert from "node:assert/strict";
import { boot, home, req, rules, theirs, at, H, D } from "../helpers.mjs";

const LINK = "https://www.keychron.com/k2";

test("the link is a button, green once it's mine to buy", async (t) => {
  const approved = { state: "approved", approved_cents: 18000, approval_ends: at(D) };
  let r = req();
  const page = await boot({ path: "/nod/r/10", routes: { "GET /nod/api/requests/10": () => [200, r] } });
  t.after(page.stop);
  const shop = () => page.q(".card .shop");
  const look = () => [shop().textContent, shop().classList.contains("yes")];
  assert.deepEqual(look(), ["see it at keychron.com", false]);
  assert.equal(shop().getAttribute("href"), LINK);
  assert.equal(shop().getAttribute("target"), "_blank");
  assert.equal(shop().getAttribute("rel"), "noopener noreferrer");

  r = req(approved);
  await page.app.refresh();
  assert.deepEqual(look(), ["buy it at keychron.com", true]);
  // one green button at a time
  assert.equal(page.button("I bought it", ".choices").classList.contains("yes"), false);
  r = req({ ...approved, every: "month" });
  await page.app.refresh();
  assert.deepEqual(look(), ["start it at keychron.com", true]);
  // not mine to buy
  r = theirs({ ...approved, id: 10, link: LINK });
  await page.app.refresh();
  assert.deepEqual(look(), ["see it at keychron.com", false]);
  r = req({ ...approved, link: null });
  await page.app.refresh();
  assert.equal(shop(), null);
  assert.equal(page.button("I bought it", ".choices").classList.contains("yes"), true);
});

test("a request to decide on can be bought for the partner, and that undone", async (t) => {
  const r = theirs();
  const page = await boot({ path: "/nod/decide", routes: {
    "GET /nod/api/home": [200, home({ decide: [r], partner_allowance: { cents: 15000, spent_cents: 6000, month: "December" },
      allowance: { cents: 50000, spent_cents: 10000, month: "December" }, buys: { count: 3, period: "month", bought: 1, open: 0 } })],
    "POST /nod/api/requests/20/buy-for": [200, r],
    "POST /nod/api/requests/20/not-bought": [200, r],
  } });
  t.after(page.stop);
  const drawer = page.q('[data-drawer="buy_for"]');
  assert.equal(drawer.hidden, true);
  await page.click("buy it for Alex");
  assert.equal(drawer.hidden, false);
  const text = () => page.text('[data-drawer="buy_for"]');
  assert.match(text(), /It counts as yours, not Alex's\./);
  // where I stand, not where they do
  assert.match(text(), /December: \$100 of \$500\. With this: \$530 This month: 1 of 3 purchases\. With this: 2 save$/);
  const amount = drawer.querySelector("input");
  assert.equal(amount.value, "430");
  await page.type(amount, "399.99");
  assert.match(text(), /With this: \$499\.99/);
  await page.type(amount, "lots");
  assert.doesNotMatch(text(), /With this/);
  await page.click("save", drawer);
  assert.equal(page.toast(), "Type what it cost, like 32 or 31.99.");
  assert.equal(page.callsTo("POST /nod/api/requests/20/buy-for").length, 0);
  // another drawer closes this one
  await page.click("no", ".card .three");
  assert.equal(drawer.hidden, true);
  await page.click("buy it for Alex");
  await page.type(amount, "399.99");
  await page.click("save", drawer);
  assert.deepEqual(page.last("POST /nod/api/requests/20/buy-for").body, { actual_cents: 39999 });
  assert.equal(page.toast(), "Bought for Alex, and counted as yours.");
  await page.click("undo", "#toast");
  assert.equal(page.callsTo("POST /nod/api/requests/20/not-bought").length, 1);
  assert.equal(page.toast(), "Not bought after all.");
});

test("one still cooling, approved, or parked can be bought for them, and no subscription", async (t) => {
  let r = theirs({ state: "cooling", decide_after: at(D) });
  const page = await boot({ path: "/nod/decide", routes: {
    "GET /nod/api/home": () => [200, home({ sleeping: [r] })],
    "GET /nod/api/requests/20": () => [200, r],
  } });
  t.after(page.stop);
  await page.click("buy it for Alex", ".tag");
  assert.equal(page.q('.tag [data-drawer="buy_for"]').hidden, false);
  await page.click("no", ".tag");
  assert.equal(page.q('.tag [data-drawer="buy_for"]').hidden, true);
  assert.equal(page.q('.tag [data-drawer="no"]').hidden, false);

  await page.app.go("/nod/r/20");
  const offered = () => /buy it for Alex/.test(page.text(".card"));
  assert.ok(offered());
  for (const [extra, want] of [
    [{ state: "waiting" }, true],
    [{ state: "approved", approved_cents: 43000, approval_ends: at(D), my_allowance: { cents: 50000, spent_cents: 0, month: "December" } }, true],
    [{ state: "parked", parked_until: at(9 * D) }, true],
    [{ state: "refused", ended_at: at(-D) }, false],
    [{ state: "waiting", every: "month" }, false],
    [{ state: "approved", approved_cents: 43000, approval_ends: at(D), every: "year" }, false],
  ]) {
    r = theirs(extra);
    // a refresh would leave a page with an open drawer alone
    await page.app.go("/nod/r/20");
    assert.equal(offered(), want, JSON.stringify(extra));
    if (extra.my_allowance) {
      await page.click("buy it for Alex");
      assert.match(page.text('[data-drawer="buy_for"]'), /December: \$0 of \$500\. With this: \$430 save$/);
    }
  }
});

test("something bought for me says so and is the buyer's to take back", async (t) => {
  const bought = { state: "bought", bought_at: at(-H), ended_at: at(-H), actual_cents: 17500, buyer_id: 2, buyer: "Alex",
    events: [{ id: 1, kind: "bought_for", by: "Alex", by_id: 2, data: { actual_cents: 17500 }, at: at(-H) }] };
  const page = await boot({ routes: {
    "GET /nod/api/home": [200, home({ bought_for: [req(bought)] })],
    "GET /nod/api/requests/10": [200, req(bought)],
  } });
  t.after(page.stop);
  assert.match(page.text(), /Alex bought for you the last week Mechanical keyboard Dec 16 \$175/);
  await page.app.go("/nod/r/10");
  assert.equal(page.text(".state"), "Alex bought it for you, Dec 16");
  assert.match(page.text(".history"), /^Alex bought it for you, \$175/);
  assert.doesNotMatch(page.text(".card"), /returned|not bought after all/);
});

test("something I bought for them is mine to take back or return", async (t) => {
  const bought = theirs({ state: "bought", bought_at: at(-H), ended_at: at(-H), actual_cents: 40000, buyer_id: 1, buyer: "James",
    events: [{ id: 1, kind: "bought_for", by: "James", by_id: 1, data: { actual_cents: 40000 }, at: at(-H) }] });
  const page = await boot({ path: "/nod/r/20", routes: {
    "GET /nod/api/requests/20": [200, bought],
    "POST /nod/api/requests/20/returned": [200, bought],
    "GET /nod/api/home": [200, home({ decided: [bought] })],
    "GET /nod/api/history?who=me": [200, { requests: [], bought_for: [bought], small_buys: [] }],
    "GET /nod/api/history?who=partner": [200, { requests: [bought], bought_for: [], small_buys: [] }],
  } });
  t.after(page.stop);
  assert.equal(page.text(".state"), "you bought it for Alex, Dec 16");
  assert.match(page.text(".history"), /^You bought it for Alex, \$400/);
  assert.ok(page.button("not bought after all"));
  await page.click("I returned it");
  assert.equal(page.callsTo("POST /nod/api/requests/20/returned").length, 1);
  await page.app.go("/nod/decide");
  assert.match(page.text(), /You decided .*Stand mixer bought by you Dec 16 \$400/);
  await page.app.go("/nod/history");
  assert.match(page.text(), /Bought for Alex counted as yours Stand mixer bought by you Dec 16 \$400/);
  assert.doesNotMatch(page.text(), /Nothing here yet/);
  await page.app.go("/nod/history?who=partner");
  assert.match(page.text(), /Asked Stand mixer bought by you Dec 16 \$400/);
});

test("asking for something the partner bought before says who bought it", async (t) => {
  const was = { id: 4, title: "Desk lamp", state: "bought", bought_at: at(-9 * D), ended_at: at(-9 * D), actual_cents: 4500, buyer_id: 2, worth_rating: 4 };
  let earlier = [was];
  const page = await boot({ path: "/nod/ask", routes: { "GET /nod/api/rules": () => [200, rules({ earlier })] } });
  t.after(page.stop);
  await page.type("[name=title]", "desk lamps");
  assert.match(page.text("#before"), /^Alex bought you Desk lamp Dec 7, and you rated it 4 of 5\./);
  earlier = [{ ...was, state: "returned", ended_at: at(-D) }];
  await page.app.go("/nod");
  await page.app.go("/nod/ask");
  await page.type("[name=title]", "desk lamps");
  assert.match(page.text("#before"), /^Alex bought you Desk lamp and returned it Dec 15\./);
});
