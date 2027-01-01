// Something for both, whose cost the two split (NOD-99).
import { test } from "node:test";
import assert from "node:assert/strict";
import { boot, fakeStorage, home, req, rules, theirs, at, H, D } from "../helpers.mjs";

const ASK = "POST /nod/api/requests";
const pick = (page, name, value) => {
  const i = page.q(`input[name=${name}][value="${value}"]`);
  i.checked = true;
  i.dispatchEvent(new page.w.Event("change", { bubbles: true }));
};
/** What the ask form asks for now. */
const asked = (page) => page.qa("#ask-form label.field, #ask-form fieldset").filter((n) => !n.closest("[hidden]"))
  .map((n) => n.querySelector("span, legend").textContent);
const splits = (extra) => ({ "GET /nod/api/rules": [200, rules({ can_split: true, ...extra })] });
/** A couch I asked for, of which I pay 30%. */
const couch = (extra) => req({ id: 5, title: "Couch", price_cents: 90000, category: "home", link: null, own_share: 30, sharer_id: 2, sharer: "Alex", ...extra });
/** One that Alex asked for and pays 30% of. */
const rug = (extra) => theirs({ id: 20, title: "Rug", price_cents: 90000, own_share: 30, sharer_id: 1, sharer: "James", ...extra });
const allowance = (extra) => ({ month: "December", cents: 50000, spent_cents: 10000, open_cents: 0, due_cents: 0, ...extra });

test("something for both is asked for with what each pays", async (t) => {
  const page = await boot({ path: "/nod/ask", routes: { ...splits({ allowance: allowance() }), [ASK]: [200, couch()], "GET /nod/api/requests/5": [200, couch()] } });
  t.after(page.stop);
  assert.deepEqual(asked(page).slice(0, 5), ["What do you want?", "Price", "How often is it paid?", "Who pays for it?", "Category"]);
  const part = () => page.text(".split-fields label.field");
  await page.type("[name=title]", "Couch");
  pick(page, "payer", "both");
  assert.deepEqual(asked(page).slice(3, 6), ["Who pays for it?", "Your part", "Category"]);
  assert.match(part(), /Alex pays the rest\. Each part counts as that person's own spending\./);
  await page.type("[name=price]", "900");
  assert.match(part(), /\$450 for you and \$450 for Alex\. Each part counts as that person's own spending\./);
  // what it makes of my allowance is my part, and the wait is that of all of it
  assert.equal(page.text("#ask-month"), "December: $100 of $500. With this: $550 That's over, but you can still ask.");
  await page.type("[name=own]", "30");
  assert.match(part(), /\$270 for you and \$630 for Alex\./);
  assert.equal(page.text("#ask-month"), "December: $100 of $500. With this: $370");
  assert.match(page.text("#wait"), /^You'll sleep on it for 3 days before Alex can say yes\.$/);

  // what Alex pays for too can't be a surprise, and a surprise can't be split
  assert.equal(page.q(".gift-fields").hidden, true);
  assert.notEqual(page.q("#bought-it").closest("[hidden]"), null);
  pick(page, "payer", "me");
  assert.equal(page.q(".gift-fields").hidden, false);
  assert.equal(page.text("#ask-month"), "December: $100 of $500. With this: $1,000 That's over, but you can still ask.");
  await page.click(page.q("#is-gift"));
  assert.equal(page.q(".split-fields").hidden, true);
  await page.click(page.q("#is-gift"));
  pick(page, "payer", "both");

  pick(page, "category", "home");
  await page.type("[name=why]", "The old one sags.");
  pick(page, "use", "daily");
  pick(page, "checked", "no");
  for (const bad of ["", "0", "100", "33.3", "half"]) {
    await page.type("[name=own]", bad);
    assert.match(part(), /Alex pays the rest/);
    await page.submit("#ask-form");
    assert.equal(page.toast(), "Type your part as a whole percent, from 1 to 99.");
  }
  assert.equal(page.callsTo(ASK).length, 0);
  await page.type("[name=own]", "30");
  await page.submit("#ask-form");
  assert.deepEqual(page.last(ASK).body, { title: "Couch", link: "", price_cents: 90000, category: "home", why: "The old one sags.", replaces: "",
    use: "daily", checked: "no", own_share: 30 });
  assert.match(page.text(".card"), /Split: \$270 for you, \$630 for Alex\./);
});

test("the partner decides on what they pay a part of, however small", async (t) => {
  const page = await boot({ path: "/nod/ask", routes: splits() });
  t.after(page.stop);
  await page.type("[name=price]", "8");
  assert.equal(page.$("small-actions").hidden, false);
  pick(page, "payer", "both");
  assert.equal(page.$("small-actions").hidden, true);
  assert.ok(!asked(page).includes("What do you want to do?"));
  assert.equal(page.text("#wait"), "Alex pays a part of it, so Alex decides. No wait. Alex can decide as soon as you ask.");
  assert.equal(page.text("#ask-send"), "ask Alex");
  // one of my own says nothing of a split
  pick(page, "payer", "me");
  await page.type("[name=title]", "Gum");
  pick(page, "category", "home");
  pick(page, "approval", "auto");
  await page.submit("#ask-form");
  assert.ok(!("own_share" in page.last(ASK).body));
});

test("a half-written split is picked up again, and one begins from what both saved for", async (t) => {
  const storage = fakeStorage();
  const often = [{ title: "Coffee", price_cents: 450, category: "food" }];
  const goal = { title: "A couch", price_cents: 90000, kept_cents: 95000, started: at(-30 * D) };
  const page = await boot({ path: "/nod/ask", storage, routes: { ...splits({ often }), "GET /nod/api/home": [200, home({ shared_goal: goal })],
    "GET /nod/api/goal": [200, { goal: null, shared_goal: goal }] } });
  t.after(page.stop);
  const now = () => [page.q("input[name=payer]:checked").value, page.q("[name=own]").value];
  assert.deepEqual(now(), ["me", "50"]);
  pick(page, "payer", "both");
  await page.type("[name=own]", "40");
  await page.app.go("/nod");
  await page.app.go("/nod/ask");
  assert.deepEqual(now(), ["both", "40"]);
  // what is logged often is mine alone
  await page.click("Coffee, $4.50");
  assert.equal(now()[0], "me");
  assert.ok(!("payer" in JSON.parse(storage.items.get("nod.draft")).fields));

  await page.app.go("/nod");
  await page.click("ask for it");
  assert.equal(page.q("[name=title]").value, "A couch");
  assert.deepEqual(now(), ["both", "50"]);
  await page.app.go("/nod/goal");
  assert.equal(page.qa("a").find((a) => a.textContent === "ask for it").getAttribute("href"), "/nod/ask?title=A%20couch&split=50");
});

test("a split can be changed or taken off in an edit, and is there when asking again", async (t) => {
  let r = couch({ state: "cooling", decide_after: at(D) });
  const sent = (path) => ({ [`POST /nod/api/requests/5/${path}`]: () => [200, r] });
  const page = await boot({ path: "/nod/r/5?edit=1", routes: { ...splits(), "GET /nod/api/requests/5": () => [200, r], ...sent("edit"), ...sent("again") } });
  t.after(page.stop);
  const now = () => [page.q("input[name=payer]:checked").value, page.q("[name=own]").value];
  assert.deepEqual(now(), ["both", "30"]);
  await page.type("[name=own]", "60");
  await page.submit("#ask-form");
  assert.equal(page.last("POST /nod/api/requests/5/edit").body.own_share, 60);
  await page.app.go("/nod/r/5?edit=1");
  pick(page, "payer", "me");
  await page.submit("#ask-form");
  assert.equal(page.last("POST /nod/api/requests/5/edit").body.own_share, 100);

  r = couch({ state: "refused", ended_at: at(-H) });
  await page.app.go("/nod/ask?again=5");
  assert.deepEqual(now(), ["both", "30"]);
  await page.submit("#ask-form");
  assert.equal(page.last("POST /nod/api/requests/5/again").body.draft.own_share, 30);
  // one split with someone who left isn't one with who is here now
  r = couch({ state: "refused", ended_at: at(-H), sharer_id: 9, sharer: "Robin" });
  await page.app.go("/nod/ask?again=5");
  assert.deepEqual(now(), ["me", "50"]);
});

test("without a partner, or from an older server, nothing is asked of a split", async (t) => {
  const r = req({ id: 5, state: "cooling", decide_after: at(D) });
  const page = await boot({ path: "/nod/r/5?edit=1", routes: { "GET /nod/api/requests/5": [200, r], "POST /nod/api/requests/5/edit": [200, r] } });
  t.after(page.stop);
  assert.equal(page.q(".split-fields"), null);
  await page.submit("#ask-form");
  assert.ok(!("own_share" in page.last("POST /nod/api/requests/5/edit").body));
});

test("who decides sees both parts, and where each of them stands", async (t) => {
  const goal = { title: "A trip", price_cents: 120000, kept_cents: 0, started: at(0) };
  const shared = { title: "A house", price_cents: 9000000, kept_cents: 0, started: at(0) };
  const standing = { partner_allowance: allowance(), allowance: allowance({ cents: 60000, spent_cents: 0 }) };
  const page = await boot({ path: "/nod/decide", routes: {
    "GET /nod/api/home": [200, home({ decide: [rug()], ...standing, goal, shared_goal: shared,
      sleeping: [rug({ id: 21, title: "Lamp", state: "cooling", decide_after: at(D) })] })],
    "GET /nod/api/requests/20": [200, rug({ allowance: allowance(), my_allowance: allowance({ cents: 60000, spent_cents: 0 }), goal, shared_goal: shared })] } });
  t.after(page.stop);
  const card = () => page.text(".card");
  const says = [/Split: \$630 for you, \$270 for Alex\./, /Alex in December: \$100 of \$500\. With this: \$370/, /December: \$0 of \$600\. With this: \$630/,
    /Not buying it puts \$630 toward A trip and \$900 toward A house\./];
  for (const s of says) assert.match(card(), s);
  // neither buys it for the other
  assert.equal(page.q("[data-act=buy_for]"), null);
  assert.match(page.text('[data-id="21"]'), /1 day until you can say yes, for both of you/);
  await page.app.go("/nod/r/20");
  for (const s of says) assert.match(card(), s);
  assert.equal(page.q("[data-act=buy_for]"), null);
});

test("a goal of mine alone gets my part, and one of both all of it", async (t) => {
  const goal = (title) => ({ title, price_cents: 120000, kept_cents: 0, started: at(0) });
  let r = couch({ goal: goal("A trip"), shared_goal: goal("A house") });
  const page = await boot({ path: "/nod/r/5", routes: { "GET /nod/api/requests/5": () => [200, r] } });
  t.after(page.stop);
  assert.equal(page.text(".toward"), "Not buying it puts $270 toward A trip and $900 toward A house.");
  r = { ...r, goal: null };
  await page.app.go("/nod/r/5");
  assert.equal(page.text(".toward"), "Not buying it puts $900 toward A house.");
  r = { ...r, goal: goal("A trip"), own_share: null };
  await page.app.go("/nod/r/5");
  assert.equal(page.text(".toward"), "Not buying it puts $900 toward A trip and A house.");
});

test("a subscription of both is in each one's list, at their part of it", async (t) => {
  const sub = (r, extra) => ({ ...r, title: "Netflix", state: "bought", every: "month", renew_cents: 1501, price_cents: 1501, paid_cents: 1501,
    bought_at: at(-40 * D), ended_at: at(-40 * D), renews_on: "2027-01-05", own_share: 50, check_due: true, ...extra });
  const own = sub(couch(), { id: 6, title: "Gym", own_share: null, sharer_id: null, sharer: null, renew_cents: 1000, check_due: false });
  const ofAlex = sub(rug());
  const page = await boot({ path: "/nod", routes: { "GET /nod/api/home": [200, home({ subs: [ofAlex, own], partner_subs: [ofAlex] })],
    "GET /nod/api/requests/20": [200, ofAlex], "GET /nod/api/requests/5": [200, sub(couch(), { check_due: false })] } });
  t.after(page.stop);
  // $7.50 and $10 a month
  assert.match(page.text(), /Subscriptions\s*\$210 a year/);
  assert.match(page.text('[data-id="20"]'), /next paid Jan 5, \$7\.50 of it yours \$1501 a month/);
  assert.doesNotMatch(page.text(), /Still using it/, "that's for who asked for it to say");
  await page.click(page.q('#tabs [href="/nod/decide"]'));
  assert.match(page.text(), /Alex's subscriptions\s*\$90\.12 a year/);
  assert.match(page.text('[data-id="20"]'), /next paid Jan 5, \$7\.51 of it Alex's/);

  await page.app.go("/nod/r/20");
  assert.match(page.text(".card"), /Split: \$7\.50 a month for you, \$7\.51 a month for Alex\./);
  await page.app.go("/nod/r/5");
  assert.match(page.q("[data-drawer=change]").textContent, /What it costs a month/);
  assert.match(page.q("[data-drawer=change]").textContent, /all of it, not only your part/);
});

test("what a split one cost is said whole", async (t) => {
  let r = couch({ state: "approved", approved_cents: 90000, approval_ends: at(5 * D) });
  const page = await boot({ path: "/nod/r/5", routes: { "GET /nod/api/requests/5": () => [200, r] } });
  t.after(page.stop);
  assert.match(page.q("[data-drawer=bought]").textContent, /What it costall of it, not only your part/);
  r = couch({ state: "bought", approved_cents: 90000, actual_cents: 80000, bought_at: at(-H), ended_at: at(-H), return_by: null });
  await page.app.go("/nod/r/5");
  assert.match(page.text(".card"), /Split: \$240 for you, \$560 for Alex\./);
  assert.match(page.q("[data-drawer=correct]").textContent, /all of it, not only your part/);
  // and with someone who left since, to who is here now
  r = rug({ state: "bought", actual_cents: 80000, bought_at: at(-H), ended_at: at(-H), sharer_id: 9, sharer: "Robin" });
  await page.app.go("/nod/r/5");
  assert.match(page.text(".card"), /Split: \$240 for Alex, \$560 for Robin\./);
});

test("history says how it was split, and that it isn't anymore", async (t) => {
  const e = (kind, data, by_id = 1) => ({ id: 1, kind, by: by_id === 1 ? "James" : by_id && "Alex", by_id, data, at: at(-H) });
  const events = [e("asked", { price_cents: 90000, wait_hours: 72, own_share: 30 }),
    e("edited", { changes: [{ field: "own_share", from: 30, to: 50 }] }), e("edited", { changes: [{ field: "own_share", from: 50, to: null }] }),
    e("unsplit", { with: "Alex" }, null)];
  const page = await boot({ path: "/nod/r/5", routes: { "GET /nod/api/requests/5": [200, couch({ own_share: null, sharer_id: null, sharer: null, events,
    instead_of: { cents: 80000, every: "month", own_share: 40 } })],
  "GET /nod/api/history?who=me": [200, { requests: [couch({ state: "bought", actual_cents: 90000, bought_at: at(-H), ended_at: at(-H), sharer_id: 9, sharer: "Robin" })],
    small_buys: [], bought_for: [] }] } });
  t.after(page.stop);
  const lines = page.qa(".history li").map((li) => li.firstChild.data);
  assert.deepEqual(lines, ["You asked for $900, split 30/70, 3 days wait", "You changed the split from 30/70 to 50/50", "You changed the split from 50/50 to none",
    "Not split anymore, as Alex left"]);
  assert.match(page.text(".card"), /instead of \$800 a month split 40\/60 now, which ends when this starts/);
  assert.equal(page.q(".split"), null);
  await page.app.go("/nod/history");
  assert.match(page.text('[data-id="5"]'), /split with Robin/);
});

test("what was spent is each one's part, with all of it beside it", async (t) => {
  const paid = { kind: "bought", id: 5, title: "Couch", category: "home", cents: 27000, of_cents: 90000, at: at(-H), sub: false, for: null };
  const kept = { id: 6, title: "Cloud", category: "tech", state: "withdrawn", every: "month", cents: 6000, of_cents: 12000, at: at(-H) };
  const page = await boot({ path: "/nod/spent", routes: { "GET /nod/api/spent?who=me": [200, { month: "2026-12", category: null, cents: 27000, count: 1,
    payments: [paid], kept: [kept], kept_cents: 6000, more: false }],
  "GET /nod/api/spent?who=partner": [200, { month: "2026-12", category: null, cents: 63000, count: 1, payments: [{ ...paid, cents: 63000 }], kept: [], more: false }] } });
  t.after(page.stop);
  const rows = () => page.qa(".smalls li").map((li) => [...li.children].map((n) => n.textContent).join("; "));
  assert.deepEqual(rows(), ["Couch; home, Dec 16, your part of $900; $270", "Cloud; withdrawn Dec 16, counted for a year, your part of $120; $60"]);
  await page.app.go("/nod/spent?who=partner");
  assert.deepEqual(rows(), ["Couch; home, Dec 16, their part of $900; $630"]);
});
