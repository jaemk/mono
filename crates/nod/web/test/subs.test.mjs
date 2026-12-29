// Subscriptions (NOD-54 to NOD-58).
import { test } from "node:test";
import assert from "node:assert/strict";
import { D, H, at, boot, home, nod, req, rules, theirs } from "../helpers.mjs";

/** A monthly subscription of James's, started two months ago. */
function sub(extra = {}) {
  return req({ id: 30, title: "Netflix", price_cents: 1500, category: "media", link: null, state: "bought", every: "month",
    approved_cents: 1500, bought_at: at(-61 * D), ended_at: at(-61 * D), actual_cents: 1500, renew_cents: 1500, renews_on: "2027-01-14",
    paid_cents: 4500, renewed: { at: at(-2 * D), cents: 1500 }, cancelled_at: null, check_due: false, can_resume: false, instead_of: null, worth_rating: 4, ...extra });
}

const pick = async (p, name, value) => {
  const i = p.q(`input[name="${name}"][value="${value}"]`);
  i.checked = true;
  i.dispatchEvent(new p.w.Event("input", { bubbles: true }));
  i.dispatchEvent(new p.w.Event("change", { bubbles: true }));
};

test("prices say how often they're paid and what a year comes to", () => {
  assert.equal(nod.perText(1500, null), "$15");
  assert.equal(nod.perText(1500, "month"), "$15 a month");
  assert.equal(nod.costText(1500, "month"), "$15 a month, $180 a year");
  assert.equal(nod.costText(9900, "year"), "$99 a year");
  assert.equal(nod.yearCents(1500, "month"), 18000);
  assert.equal(nod.yearCents(1500, "year"), 1500);
});

test("the ask form goes by what a subscription costs a year", async (t) => {
  const p = await boot({ path: "/nod/ask", routes: { "POST /nod/api/requests": [200, req({ id: 31, every: "month" })],
    "GET /nod/api/requests/31": [200, req({ id: 31, every: "month" })] } });
  t.after(p.stop);
  await p.type('[name="title"]', "Spotify");
  await p.type('[name="price"]', "5");
  assert.match(p.text("#wait"), /^\$10 or under doesn't need asking/);
  await pick(p, "pays", "monthly");
  assert.equal(p.text("#wait"), "$60 a year. You'll sleep on it for 1 day before Alex can say yes.");
  assert.equal(p.$("full-form").hidden, false);
  await pick(p, "pays", "yearly");
  assert.match(p.text("#wait"), /^\$10 a year or under doesn't need asking/);
  await pick(p, "pays", "monthly");
  await pick(p, "category", "media");
  await p.type('[name="why"]', "The family plan is full.");
  await pick(p, "use", "daily");
  await pick(p, "checked", "no");
  // kept until it's sent, how often included
  assert.equal(JSON.parse(p.storage.getItem("nod.draft")).fields.pays, "monthly");
  await p.submit("#ask-form");
  const body = p.last("POST /nod/api/requests").body;
  assert.equal(body.every, "month");
  assert.equal(body.price_cents, 500);
  assert.equal(p.path(), "/nod/r/31");
});

test("something bought once is asked for as before", async (t) => {
  const p = await boot({ path: "/nod/ask" });
  t.after(p.stop);
  assert.equal(p.q('input[name="pays"]:checked').value, "once");
  await p.type('[name="title"]', "Lamp");
  await p.type('[name="title"]', "");
  assert.equal(p.storage.getItem("nod.draft"), null, "nothing typed is nothing to keep");
});

test("the approver sees the yearly cost, and says yes to it as shown", async (t) => {
  const r = theirs({ title: "Gym", price_cents: 4000, every: "month", instead_of: { cents: 3000, every: "month" }, prior_id: 19 });
  const p = await boot({ path: "/nod/decide", routes: {
    "GET /nod/api/home": [200, home({ decide: [r], partner_subs: [sub({ id: 19, mine: false, title: "Gym", renew_cents: 3000 }), sub({ id: 18, mine: false, title: "News", every: "year", renew_cents: 9900 })] })],
    "POST /nod/api/requests/20/decide": [200, { ...r, state: "approved", approval_ends: at(14 * D) }],
  } });
  t.after(p.stop);
  const card = p.text(".card");
  assert.match(card, /\$40 a month \$480 a year/);
  assert.match(card, /instead of \$30 a month now, which ends when this starts/);
  assert.match(p.text(), /Alex's subscriptions ?\$459 a year/);
  await p.click("yes", ".card");
  assert.deepEqual(p.last("POST /nod/api/requests/20/decide").body, { decision: "yes", price_cents: 4000, every: "month" });
  assert.equal(p.toast(), "Approved. Alex has until Dec 30 to start it.");
});

test("mine lists subscriptions and what they cost a year", async (t) => {
  const p = await boot({ routes: { "GET /nod/api/home": [200, home({ subs: [sub(), sub({ id: 31, title: "A course", every: "year", renew_cents: 4000,
    renews_on: "2026-12-30", paid_cents: 0 })], allowance: { cents: 20000, spent_cents: 5000, open_cents: 3000, due_cents: 4000, month: "December" } })] } });
  t.after(p.stop);
  const text = p.text();
  assert.match(text, /Subscriptions ?\$220 a year/);
  assert.match(text, /Netflix next paid Jan 14 \$15 a month/);
  assert.match(text, /A course free until Dec 30 \$40 a year/);
  assert.match(text, /\$50 of \$200, \$30 approved, \$40 to renew/);
  assert.equal(p.q(".allow-bar .due").style.width, "20%");
  assert.equal(p.qa(".worth").length, 0);
});

test("still using it? is answered from home, one at a time", async (t) => {
  let subs = [sub({ check_due: true }), sub({ id: 31, title: "News", check_due: true })];
  const p = await boot({ routes: {
    "GET /nod/api/home": () => [200, home({ subs })],
    "POST /nod/api/requests/30/keep": () => {
      subs = [sub(), subs[1]];
      return [200, sub()];
    },
    "POST /nod/api/requests/31/cancel": () => {
      subs = [sub()];
      return [200, sub({ id: 31 })];
    },
    "POST /nod/api/requests/31/resume": [200, sub({ id: 31 })],
  } });
  t.after(p.stop);
  assert.equal(p.qa(".worth").length, 1);
  assert.match(p.text(".worth"), /Netflix, \$15 a month, \$180 a year, next paid Jan 14\. Still using it\?/);
  assert.match(p.text(".worth"), /1 more to look at after this/);
  await p.click("yes, keep it");
  assert.equal(p.toast(), "Keeping Netflix.");
  assert.match(p.text(".worth"), /News/);
  await p.click("I cancelled it");
  assert.deepEqual(p.last("POST /nod/api/requests/31/cancel").body, {});
  assert.equal(p.toast(), "News is off your list.");
  assert.equal(p.qa(".worth").length, 0);
  await p.click("undo", p.$("toast"));
  assert.equal(p.callsTo("POST /nod/api/requests/31/resume").length, 1);
});

test("an approved subscription is started, paid now or when a trial ends", async (t) => {
  const r = req({ title: "A course", every: "year", price_cents: 4000, state: "approved", approved_cents: 4000, approval_ends: at(5 * D) });
  const p = await boot({ path: "/nod/r/10", routes: { "GET /nod/api/requests/10": [200, r], "POST /nod/api/requests/10/bought": [200, r] } });
  t.after(p.stop);
  assert.match(p.text(".state"), /left to start$/);
  await p.click("I started it");
  assert.match(p.text('[data-drawer="bought"]'), /^What it costs a year save/);
  await p.click("save");
  assert.deepEqual(p.last("POST /nod/api/requests/10/bought").body, { actual_cents: 4000 });
  assert.equal(p.toast(), "Started.");
  await p.click("I started it");
  const day = p.q('[data-drawer="bought"] input[type="date"]');
  assert.equal(day.min, "2026-12-17");
  await p.type(day, "2026-12-30");
  await p.click("save");
  assert.deepEqual(p.last("POST /nod/api/requests/10/bought").body, { actual_cents: 4000, first_on: "2026-12-30" });
});

test("a subscription's price and day change, and over the slack it's asked for", async (t) => {
  let reply = [200, sub()];
  const p = await boot({ path: "/nod/r/30", routes: { "GET /nod/api/requests/30": [200, sub()], "POST /nod/api/requests/30/change": () => reply } });
  t.after(p.stop);
  assert.equal(p.text(".state"), "next paid Jan 14");
  assert.match(p.text(".card"), /\$45 paid since Oct 16/);
  assert.throws(() => p.button("I returned it"));
  await p.click("change");
  const amount = p.q('[data-drawer="change"] [inputmode="decimal"]');
  await p.type(amount, "nope");
  await p.click("save");
  assert.equal(amount.getAttribute("aria-invalid"), "true");
  await p.type(amount, "16");
  await p.type('[data-drawer="change"] input[type="date"]', "2027-01-20");
  await p.click("save");
  assert.deepEqual(p.last("POST /nod/api/requests/30/change").body, { price_cents: 1600, renews_on: "2027-01-20" });

  reply = [409, { code: "over_slack", message: "$23 a month is more than 10% over the approved $15; ask for it at the new price" }];
  await p.click("change");
  await p.type('[data-drawer="change"] [inputmode="decimal"]', "23");
  await p.click("save");
  assert.match(p.text("#slack-problem"), /more than 10% over/);
  await p.click("ask at the new price");
  assert.equal(p.path(), "/nod/ask?again=30&cents=2300");
  assert.match(p.text(), /You keep Netflix at \$15 a month until this is approved and you start it/);
  assert.equal(p.q('[name="price"]').value, "23");
  assert.equal(p.q('input[name="pays"]:checked').value, "monthly");
});

test("cancelling says whether the last payment was charged", async (t) => {
  let r = sub();
  const p = await boot({ path: "/nod/r/30", routes: { "GET /nod/api/requests/30": () => [200, r],
    "POST /nod/api/requests/30/cancel": () => {
      r = sub({ cancelled_at: at(-H), can_resume: true, paid_cents: 3000 });
      return [200, r];
    },
    "POST /nod/api/requests/30/resume": () => {
      r = sub();
      return [200, r];
    } } });
  t.after(p.stop);
  await p.click("I cancelled it");
  assert.match(p.text('[data-drawer="cancel"]'), /the \$15 for Dec 14 wasn't charged/);
  p.$("not-charged").checked = true;
  await p.click("take it off my list");
  assert.deepEqual(p.last("POST /nod/api/requests/30/cancel").body, { not_charged: true });
  assert.equal(p.text(".state"), "cancelled Dec 16");
  assert.ok(p.q(".card.withdrawn"));
  await p.click("not cancelled after all");
  assert.equal(p.toast(), "Netflix is back.");
  assert.equal(p.text(".state"), "next paid Jan 14");
});

test("a renewal long ago was charged, so it isn't asked about", async (t) => {
  const p = await boot({ path: "/nod/r/30", routes: { "GET /nod/api/requests/30": [200, sub({ every: "year", renewed: { at: at(-200 * D), cents: 9900 }, check_due: true })],
    "POST /nod/api/requests/30/keep": [200, sub()] } });
  t.after(p.stop);
  assert.equal(p.$("not-charged"), null);
  await p.click("yes, keep it");
  assert.equal(p.callsTo("POST /nod/api/requests/30/keep").length, 1);
});

test("the partner reads a subscription and changes nothing", async (t) => {
  const p = await boot({ path: "/nod/r/30", routes: { "GET /nod/api/requests/30": [200, sub({ mine: false, requester_id: 2, requester: "Alex", check_due: true })] } });
  t.after(p.stop);
  for (const label of ["change", "I cancelled it", "yes, keep it"]) assert.throws(() => p.button(label));
});

test("a subscription's life reads in the history", async (t) => {
  const by = { by: "James", by_id: 1, at: at(-D) };
  const events = [
    ["asked", { price_cents: 1500, every: "month", wait_hours: 24 }, "You asked for $15 a month, 1 day wait"],
    ["edited", { changes: [{ field: "every", from: "year", to: "month" }] }, "You changed how often it's paid from yearly to monthly"],
    ["bought", { actual_cents: 1500, every: "month", first_on: null }, "You started it at $15 a month"],
    ["bought", { actual_cents: 1500, every: "month", first_on: "2026-12-30" }, "You started it at $15 a month, first paid Dec 30"],
    ["renewed", { cents: 1500, on: "2026-12-14" }, "Paid $15 for Dec 14"],
    ["changed", { from_cents: 1500, price_cents: 1600, renews_on: "2027-01-20" }, "You changed the price from $15 to $16, and the next payment to Jan 20"],
    ["changed", { from_cents: 1600, price_cents: 1600, renews_on: "2026-12-20" }, "You changed the next payment to Dec 20"],
    ["kept", {}, "You're still using it"],
    ["cancelled", { voided_cents: null }, "You cancelled it"],
    ["cancelled", { voided_cents: 1500 }, "You cancelled it, and the last $15 wasn't charged"],
    ["resumed", {}, "You hadn't cancelled it after all"],
    ["replaced", { by: 31 }, "Ended, as the new one started"],
  ];
  const p = await boot({ path: "/nod/r/30", routes: { "GET /nod/api/requests/30": [200,
    sub({ events: events.map(([kind, data], id) => ({ id, kind, data, ...by })) })] } });
  t.after(p.stop);
  const lines = p.qa(".history li").map((li) => li.firstChild.textContent);
  assert.deepEqual(lines, events.map((e) => e[2]));
});

test("the ask form knows a subscription you have or had", async (t) => {
  const had = (extra) => ({ id: 30, title: "Netflix", state: "bought", every: "month", renew_cents: 1500, bought_at: at(-61 * D), cancelled_at: null, ...extra });
  for (const [r, text] of [
    [had(), "You already have Netflix, $15 a month."],
    [had({ cancelled_at: "2026-12-03T17:00:00Z" }), "You had Netflix until Dec 3."],
  ]) {
    const p = await boot({ path: "/nod/ask", routes: { "GET /nod/api/rules": [200, rules({ earlier: [r] })] } });
    t.after(p.stop);
    await p.type('[name="title"]', "netflix");
    assert.ok(p.text("#before").startsWith(text), p.text("#before"));
  }
});

test("a server a deploy hasn't reached yet has no subscriptions", async (t) => {
  const p = await boot({ routes: { "GET /nod/api/home": [200, home()] } });
  t.after(p.stop);
  assert.doesNotMatch(p.text(), /Subscriptions/);
});
