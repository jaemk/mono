// Asking for what needs no approval, approved right away or by the partner (NOD-96).
import { test } from "node:test";
import assert from "node:assert/strict";
import { boot, fakeStorage, home, req, rules, theirs, at, D } from "../helpers.mjs";

const ASK = "POST /nod/api/requests";
const pick = (page, name, value) => {
  const i = page.q(`input[name=${name}][value="${value}"]`);
  i.checked = true;
  i.dispatchEvent(new page.w.Event("change", { bubbles: true }));
};
const tick = (page) => page.click(page.q("#is-gift"));
/** What the form asks for now. */
const asked = (page) => page.qa("#ask-form label.field, #ask-form fieldset").filter((n) => !n.closest("[hidden]"))
  .map((n) => n.querySelector("span, legend").textContent);
/** What can be done with a small price, with the one picked in brackets. */
const ways = (page) => page.qa("input[name=approval]").filter((i) => !i.closest("[hidden]"))
  .map((i) => (i.checked ? `[${i.parentNode.textContent}]` : i.parentNode.textContent));
/** Something I had approved right away. */
const filter = (extra) => req({ id: 5, title: "Coffee filters", price_cents: 566, category: "home", link: null, why: "", use: null, checked: null, replaces: "",
  state: "approved", approved_cents: 566, approval_ends: at(14 * D), auto_approved: true, ...extra });

async function small(t, extra = {}) {
  const page = await boot({ path: "/nod/ask", ...extra, routes: { [ASK]: [200, filter()], "GET /nod/api/requests/5": [200, filter()], ...extra.routes } });
  t.after(page.stop);
  await page.type("[name=title]", "Coffee filters");
  await page.type("[name=price]", "5.66");
  pick(page, "category", "home");
  return page;
}

test("a small price is logged, approved right away, or asked for", async (t) => {
  const page = await small(t);
  assert.deepEqual(ways(page), ["[log it as bought]", "approve it right away", "ask Alex"]);
  assert.equal(page.$("small-actions").hidden, false);
  // which is the same as recording it
  const record = page.$("bought-it").parentNode;
  assert.equal(record.hidden, true);

  pick(page, "approval", "auto");
  assert.deepEqual([page.$("small-actions").hidden, page.$("full-form").hidden], [true, false]);
  assert.equal(page.text("#wait"), "$10 or under doesn't need asking. It's approved right away, and you have 14 days to buy it.");
  assert.deepEqual(asked(page), ["What do you want?", "Price", "How often is it paid?", "What do you want to do?", "Category", "Link", "Anything to add?", "Last day of the offer"]);
  assert.equal(page.text("#full-form .hint"), "optional, for a price that ends");
  assert.equal(page.$("ask-send").textContent, "approve it");

  pick(page, "approval", "partner");
  assert.equal(page.text("#wait"), "$10 or under doesn't need asking, but you can. No wait. Alex can decide as soon as you ask.");
  assert.deepEqual(asked(page).slice(5), ["Link", "Why now?", "Last day of the offer", "What does it replace?", "How often will you use it?", "Could it be used or borrowed?"]);
  assert.equal(page.text("#full-form .hint"), "optional, for a price that ends. Alex sees it too.");
  assert.equal(page.$("ask-send").textContent, "ask Alex");

  // a price that needs approval leaves nothing to pick
  await page.type("[name=price]", "10.01");
  assert.deepEqual(ways(page), []);
  assert.equal(record.hidden, false);
  assert.equal(page.text("#wait"), "No wait. Alex can decide as soon as you ask.");
  await page.type("[name=price]", "10");
  assert.deepEqual(ways(page), ["log it as bought", "approve it right away", "[ask Alex]"]);
});

test("what is approved right away says until when to buy it", async (t) => {
  const page = await small(t);
  pick(page, "approval", "auto");
  await page.submit("#ask-form");
  assert.deepEqual(page.last(ASK).body, { title: "Coffee filters", link: "", price_cents: 566, category: "home", why: "", replaces: "", use: "", checked: "", approval: "auto" });
  assert.equal(page.toast(), "Approved. You have until Dec 30 to buy it.");
  assert.equal(page.path(), "/nod/r/5");
  assert.match(page.text(".state"), /^approved, 14 days left to buy$/);
  // and nothing is kept of it
  await page.app.go("/nod/ask");
  assert.equal(page.q("[name=title]").value, "");

  page.route(ASK, [200, filter({ every: "year" })]);
  await page.type("[name=title]", "Newsletter");
  await page.type("[name=price]", "5");
  pick(page, "category", "home");
  pick(page, "pays", "yearly");
  pick(page, "approval", "auto");
  assert.equal(page.text("#wait"), "$10 a year or under doesn't need asking. It's approved right away, and you have 14 days to start it.");
  await page.submit("#ask-form");
  assert.equal(page.toast(), "Approved. You have until Dec 30 to start it.");
});

test("a small price is asked for with the same questions as any other", async (t) => {
  const page = await small(t, { routes: { [ASK]: [200, filter({ state: "waiting", auto_approved: null })] } });
  pick(page, "approval", "partner");
  await page.submit("#ask-form");
  assert.equal(page.toast(), "Say why now.");
  await page.type("[name=why]", "We're out.");
  pick(page, "use", "daily");
  pick(page, "checked", "no");
  await page.submit("#ask-form");
  const { approval, why, use, checked } = page.last(ASK).body;
  assert.deepEqual([approval, why, use, checked], ["partner", "We're out.", "daily", "no"]);
  assert.equal(page.toast(), "Asked. Alex can decide now.");

  // what costs more says nothing of it
  await page.app.go("/nod/ask");
  await page.type("[name=title]", "Grinder");
  await page.type("[name=price]", "8");
  pick(page, "approval", "partner");
  await page.type("[name=price]", "80");
  await page.type("[name=why]", "It broke.");
  pick(page, "category", "home");
  pick(page, "use", "daily");
  pick(page, "checked", "no");
  await page.submit("#ask-form");
  assert.equal(page.last(ASK).body.price_cents, 8000);
  assert.ok(!("approval" in page.last(ASK).body));
});

test("a half-written small ask keeps what was picked, and logging again starts over", async (t) => {
  const often = [{ title: "Coffee", price_cents: 850, category: "food and drink" }];
  const storage = fakeStorage();
  const page = await small(t, { storage, routes: { "GET /nod/api/rules": [200, rules({ often })] } });
  pick(page, "approval", "partner");
  await page.type("[name=why]", "We're out.");
  await page.app.go("/nod");
  await page.app.go("/nod/ask");
  assert.deepEqual(ways(page), ["log it as bought", "approve it right away", "[ask Alex]"]);
  await page.type("[name=title]", "");
  await page.click("Coffee, $8.50");
  assert.deepEqual(ways(page), ["[log it as bought]", "approve it right away", "ask Alex"]);
  assert.equal(page.doc.activeElement, page.$("log-small"));
  // where it starts isn't kept
  assert.equal(JSON.parse(storage.items.get("nod.draft")).fields.approval, "");
});

test("on a no-buy it says what a small one counts as", async (t) => {
  const no_buy = { id: 5, member_id: 1, first_on: "2026-12-14", last_on: "2026-12-21", starts_at: "2026-12-14T05:00:00Z", ends_at: "2026-12-22T05:00:00Z",
    days: 8, day: 3, set_by_me: true, can: null, buys: 0, spent_cents: 0 };
  const page = await small(t, { routes: { "GET /nod/api/rules": [200, rules({ no_buy })] } });
  pick(page, "approval", "auto");
  assert.equal(page.text("#wait"), "$10 or under doesn't need asking. It's approved right away, and you have 14 days to buy it. You're on a no-buy until Dec 21, and it counts as bought in it if you buy it by then.");
  pick(page, "approval", "partner");
  assert.match(page.text("#wait"), /^\$10 or under doesn't need asking, but you can\. You're on a no-buy until Dec 21\. Alex can decide after that/);
});

test("a small gift is approved right away or asked for, as Alex sees what is logged", async (t) => {
  const page = await small(t);
  await tick(page);
  assert.deepEqual(ways(page), ["[approve it right away]", "ask Alex"]);
  assert.ok(asked(page).includes("Alex sees what it is on"));
  await page.submit("#ask-form");
  assert.equal(page.toast(), "Pick the day Alex sees what it is.");
  await page.type("[name=hidden_until]", "2027-01-02");
  await page.submit("#ask-form");
  const { hidden_title, hidden_until, approval } = page.last(ASK).body;
  assert.deepEqual([hidden_title, hidden_until, approval], ["Coffee filters", "2027-01-02", "auto"]);

  // one that isn't a gift after all goes back to what it was
  await page.app.go("/nod/ask");
  await page.type("[name=price]", "5");
  await tick(page);
  await tick(page);
  assert.deepEqual(ways(page), ["[log it as bought]", "approve it right away", "ask Alex"]);
});

test("what cost more than needs no approval is asked for at that price", async (t) => {
  const message = "$12 is over $10, so your partner has to approve it; ask for it at that price";
  const page = await boot({ path: "/nod/r/5", routes: { "GET /nod/api/requests/5": [200, filter()], "POST /nod/api/requests/5/bought": [409, { code: "over_slack", message }],
    "POST /nod/api/requests/5/again": [200, filter({ id: 6, state: "waiting", auto_approved: null })], "GET /nod/api/requests/6": [200, filter({ id: 6, state: "waiting" })] } });
  t.after(page.stop);
  await page.click("I bought it");
  const drawer = '[data-drawer="bought"]';
  page.q(`${drawer} input`).value = "12";
  await page.click("save", drawer);
  assert.equal(page.text("#slack-problem"), message);
  await page.click("ask Alex at the new price", drawer);
  assert.equal(page.path(), "/nod/ask?again=5&cents=1200");
  assert.equal(page.q("[name=price]").value, "12");
  // Alex gets the answers that it was approved without
  assert.ok(asked(page).includes("How often will you use it?"));
  await page.type("[name=why]", "The shop had no others.");
  pick(page, "use", "daily");
  pick(page, "checked", "no");
  await page.submit("#ask-form");
  const { draft } = page.last("POST /nod/api/requests/5/again").body;
  assert.deepEqual([draft.price_cents, draft.use, "approval" in draft], [1200, "daily", false]);
});

test("asking again can't get past a no, and starts from how it was approved", async (t) => {
  let r = filter({ state: "refused", auto_approved: null, ended_at: at(-D), use: "daily", checked: "no", why: "We're out." });
  const page = await boot({ path: "/nod/ask?again=5", routes: { "GET /nod/api/requests/5": () => [200, r] } });
  t.after(page.stop);
  assert.deepEqual(ways(page), ["log it as bought", "[ask Alex]"]);
  assert.equal(page.$("ask-send").textContent, "ask again");
  r = filter({ state: "expired", ended_at: at(-D) });
  await page.app.go("/nod/ask?again=5");
  assert.deepEqual(ways(page), ["log it as bought", "[approve it right away]", "ask Alex"]);
  assert.equal(page.$("ask-send").textContent, "approve it");
});

test("what was approved right away says so, and has no yes to take back", async (t) => {
  const events = [{ id: 1, kind: "asked", by: "Alex", by_id: 2, at: at(0), data: { price_cents: 566, wait_hours: 0 } },
    { id: 2, kind: "auto_approved", by: "Alex", by_id: 2, at: at(0), data: { amount_cents: 566, days: 14, ask_over_cents: 1000 } }];
  const theirsNow = theirs({ id: 20, title: "Tea", state: "approved", approved_cents: 566, price_cents: 566, approval_ends: at(14 * D), auto_approved: true, events });
  const page = await boot({ path: "/nod/r/20", routes: { "GET /nod/api/requests/20": [200, theirsNow],
    "GET /nod/api/requests/5": [200, filter({ every: "year", events })],
    "GET /nod/api/history?who=me": [200, { requests: [filter({ state: "bought", bought_at: at(-D), ended_at: at(-D), actual_cents: 566 })], small_buys: [] }] } });
  t.after(page.stop);
  assert.match(page.text(".history"), /Approved right away, as \$10 or under needs no approval/);
  assert.throws(() => page.button("take back your yes"));
  assert.ok(page.button("buy it for Alex"));
  await page.app.go("/nod/r/5");
  assert.match(page.text(".history"), /as \$10 a year or under needs no approval/);
  await page.app.go("/nod/history");
  assert.match(page.text("main"), /bought Dec 15, needed no approval/);
});

test("the same thing approved right away before is told apart from a yes", async (t) => {
  const before = (state) => rules({ earlier: [{ id: 5, title: "Coffee filters", state, auto_approved: true, ended_at: at(-D) }] });
  const page = await small(t, { routes: { "GET /nod/api/home": [200, home()], "GET /nod/api/rules": [200, before("approved")] } });
  assert.equal(page.text("#before"), "Coffee filters is already approved. look at it");
  page.route("GET /nod/api/rules", [200, before("expired")]);
  await page.app.go("/nod");
  await page.app.go("/nod/ask");
  assert.equal(page.text("#before"), "You had Coffee filters approved, and didn't buy it. look at it");
});
