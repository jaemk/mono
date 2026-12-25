// Days in which one or both of them mean to buy nothing (NOD-74).
import { test } from "node:test";
import assert from "node:assert/strict";
import { D, H, at, boot, fakePush, home, nod, req, rules, theirs } from "../helpers.mjs";

const { noBuySpans } = nod;

/** A no-buy of James's from Dec 14 to Dec 23, as the api sends it on Dec 16. */
function mine(extra = {}) {
  return { id: 5, member_id: 1, first_on: "2026-12-14", last_on: "2026-12-23", starts_at: "2026-12-14T05:00:00Z",
    ends_at: "2026-12-24T05:00:00Z", days: 10, day: 3, set_by_me: true, can: null, buys: 0, spent_cents: 0, ...extra };
}
/** One of Alex's that begins on Dec 19. */
function planned(extra = {}) {
  return mine({ id: 6, member_id: 2, first_on: "2026-12-19", last_on: "2026-12-20", starts_at: "2026-12-19T05:00:00Z",
    ends_at: "2026-12-21T05:00:00Z", days: 2, day: 0, can: "call_off", ...extra });
}
const none = { no_buy: null, partner_no_buy: null, past: [] };
const pick = async (p, name, value) => {
  const i = p.q(`input[name="${name}"][value="${value}"]`);
  i.checked = true;
  i.dispatchEvent(new p.w.Event("change", { bubbles: true }));
};

test("the days offered are the weekend, a week, 30 days, and a whole month", () => {
  assert.deepEqual(noBuySpans("2026-12-16"), [
    ["this weekend", "2026-12-19", "2026-12-20"],
    ["a week", "2026-12-16", "2026-12-22"],
    ["30 days", "2026-12-16", "2027-01-14"],
    ["all of January", "2027-01-01", "2027-01-31"],
  ]);
  // on a Saturday it is that one, and on a Sunday the next
  assert.deepEqual(noBuySpans("2026-12-19")[0], ["this weekend", "2026-12-19", "2026-12-20"]);
  assert.deepEqual(noBuySpans("2026-12-20")[0], ["next weekend", "2026-12-26", "2026-12-27"]);
  // a month from its first day is that month, and a leap February is whole
  assert.deepEqual(noBuySpans("2027-01-01")[3], ["all of January", "2027-01-01", "2027-01-31"]);
  assert.deepEqual(noBuySpans("2028-01-31")[3], ["all of February", "2028-02-01", "2028-02-29"]);
});

test("one is started from more, and undone right after", async (t) => {
  let d = none;
  const p = await boot({ routes: {
    "GET /nod/api/no-buy": () => [200, d],
    "POST /nod/api/no-buy": (body) => {
      d = { ...none, no_buy: mine({ ...body, days: 7, day: 1, can: "call_off" }) };
      return [200, { ...d, set: [5] }];
    },
    "POST /nod/api/no-buy/5/end": () => [200, (d = none)],
  } });
  t.after(p.stop);
  await p.click("more", "#tabs");
  await p.click(p.q('.panel [href="/nod/no-buy"]'));
  assert.equal(p.path(), "/nod/no-buy");
  assert.equal(p.doc.title, "no-buy - nod");
  assert.equal(p.q("#tabs [aria-current]").dataset.tab, "more");
  assert.equal(p.text(".wait"), "Dec 16 to Dec 22, 7 days. Only Alex can end it early.");
  assert.equal(p.q(".pair").hidden, true);

  await p.submit("#no-buy-form");
  assert.deepEqual(p.last("POST /nod/api/no-buy").body, { first_on: "2026-12-16", last_on: "2026-12-22", members: [1] });
  assert.equal(p.toast(), "Started. It runs until Dec 22.");
  assert.match(p.text(".no-buy-now"), /^Your no-buy day 1 of 7 Until Dec 22, nothing bought so far\. call it off$/);
  assert.match(p.text(), /One for Alex/, "the other one can still have one");
  assert.equal(p.qa('input[name="who"]').length, 0);

  await p.click("undo", "#toast");
  assert.equal(p.callsTo("POST /nod/api/no-buy/5/end").length, 1);
  assert.equal(p.toast(), "Called off.");
  assert.equal(p.qa(".no-buy-now").length, 0);
  assert.equal(p.confirms.length, 0);
});

test("one can be for the partner, for both, and on picked days", async (t) => {
  const p = await boot({ path: "/nod/no-buy", routes: {
    "GET /nod/api/no-buy": [200, none],
    "POST /nod/api/no-buy": [200, { ...none, set: [5, 6] }],
  } });
  t.after(p.stop);
  const post = "POST /nod/api/no-buy";
  await pick(p, "who", "partner");
  assert.match(p.text(".wait"), /Only you can end it early, not Alex\.$/);
  await pick(p, "when", "this weekend");
  assert.match(p.text(".wait"), /^Dec 19 to Dec 20, 2 days\./);
  assert.ok(p.button("plan it"), "it begins later");
  await p.submit("#no-buy-form");
  assert.deepEqual(p.last(post).body, { first_on: "2026-12-19", last_on: "2026-12-20", members: [2] });
  assert.equal(p.toast(), "Planned. It begins Dec 19.");

  await pick(p, "who", "both");
  assert.match(p.text(".wait"), /Neither of you can end your own early, only the other's\.$/);
  await pick(p, "when", "pick days");
  assert.equal(p.q(".pair").hidden, false);
  const [first, last] = p.qa('.pair input[type="date"]');
  assert.deepEqual([first.min, first.max, last.min], ["2026-12-16", "2027-03-16", "2026-12-16"]);
  await p.type(first, "");
  await p.submit("#no-buy-form");
  assert.equal(p.toast(), "Pick the first day.");
  await p.type(first, "2026-12-26");
  await p.type(last, "2026-12-25");
  assert.equal(p.text(".wait"), "Pick the first day and the last one.");
  await p.submit("#no-buy-form");
  assert.equal(p.toast(), "Pick a last day that isn't before the first.");
  assert.equal(p.callsTo(post).length, 1);
  await p.type(last, "2026-12-26");
  assert.match(p.text(".wait"), /^Dec 26, 1 day\./);
  await p.submit("#no-buy-form");
  assert.deepEqual(p.last(post).body, { first_on: "2026-12-26", last_on: "2026-12-26", members: [1, 2] });
});

test("the page says who can end one, and how the past ones went", async (t) => {
  let d = {
    no_buy: mine({ buys: 2, spent_cents: 4500 }),
    partner_no_buy: mine({ id: 6, member_id: 2, can: "end", first_on: "2026-12-16", last_on: "2026-12-16", days: 1, day: 1 }),
    past: [
      mine({ id: 3, first_on: "2026-11-01", last_on: "2026-11-30", days: 30, kept_cents: 32000, early: false }),
      mine({ id: 2, member_id: 2, first_on: "2026-10-01", last_on: "2026-10-03", days: 3, buys: 1, spent_cents: 900, kept_cents: null, early: true }),
    ],
  };
  const push = fakePush({ endpoint: "https://fcm.googleapis.com/fcm/send/device-0" });
  push.notify("/nod/no-buy");
  push.notify("/nod/r/10");
  const p = await boot({ path: "/nod/no-buy", push, routes: {
    "GET /nod/api/no-buy": () => [200, d],
    "POST /nod/api/no-buy/6/end": () => [200, (d = { ...d, partner_no_buy: null })],
  } });
  t.after(p.stop);
  assert.deepEqual(push.notes.map((n) => n.data.url), ["/nod/r/10"], "its notifications are done with");
  const [own, other] = p.qa(".no-buy-now");
  assert.equal(own.querySelectorAll("button").length, 0);
  assert.match(p.text(), /Your no-buy day 3 of 10 Until Dec 23, 2 purchases for \$45 so far\. Only Alex can end it early\./);
  assert.match(p.text(), /Alex's no-buy day 1 of 1 Until tonight, nothing bought so far\. end it early/);
  assert.equal(own.querySelector(".this").getAttribute("style"), "width:30.0%");
  assert.equal(p.qa("#no-buy-form").length, 0, "both have one");
  assert.match(p.text(".smalls"), /^Nov 1 to Nov 30 30 days, nothing bought, \$320 asked for but not spent you Oct 1 to Oct 3 ended early after 3 days, 1 purchase for \$9 Alex$/);

  await p.click("end it early", other);
  assert.deepEqual(p.confirms, ["End Alex's no-buy early? What Alex asked for in it no longer waits for it to be over."]);
  assert.equal(p.toast(), "Ended.");
  assert.match(p.text(), /One for Alex/);
});

test("one that hasn't begun is called off, but not one the partner set", async (t) => {
  const p = await boot({ path: "/nod/no-buy", confirmAnswer: false, routes: {
    "GET /nod/api/no-buy": [200, { ...none, no_buy: planned({ id: 5, member_id: 1, set_by_me: false, can: null }), partner_no_buy: planned() }],
  } });
  t.after(p.stop);
  assert.match(p.text(), /Your no-buy Dec 19 to Dec 20 Only Alex can call it off\. Alex's no-buy Dec 19 to Dec 20 call it off/);
  assert.equal(p.qa(".no-buy .allow-bar").length, 0);
  await p.click("call it off");
  assert.deepEqual(p.confirms, ["Call off Alex's no-buy?"]);
  assert.equal(p.callsTo("POST /nod/api/no-buy/6/end").length, 0);
});

test("home shows it, and says to go buy nothing", async (t) => {
  const approved = req({ id: 11, title: "Lamp", state: "approved", approved_cents: 18000, approval_ends: at(14 * D) });
  const cooling = req({ id: 12, title: "Drill", state: "cooling", decide_after: at(7 * D + 11 * H), waits_for_no_buy: true });
  const p = await boot({ routes: { "GET /nod/api/home": [200, home({ no_buy: mine(), mine: [approved, cooling] })] } });
  assert.match(p.text(".summary"), /^Your no-buy day 3 of 10 Until Dec 23, nothing bought so far\.$/);
  assert.deepEqual(p.qa("h2").map((h) => h.textContent), ["Approvedgood until after your no-buy", "Sleeping on it"]);
  assert.equal(p.button("open the shop").classList.contains("yes"), false);
  assert.match(p.text('[data-id="12"]'), /until your no-buy is over/);
  await p.click("Your no-buy");
  assert.equal(p.path(), "/nod/no-buy");
  p.stop();

  // until it begins, everything is as ever
  const before = await boot({ routes: { "GET /nod/api/home": [200, home({ no_buy: planned({ member_id: 1 }), mine: [approved] })] } });
  t.after(before.stop);
  assert.equal(before.text(".summary"), "Your no-buy Dec 19 to Dec 20");
  assert.equal(before.q("h2").textContent, "Go buy itapproved");
  assert.equal(before.button("open the shop").classList.contains("yes"), true);
});

test("who decides sees that the partner is on one", async (t) => {
  const p = await boot({ path: "/nod/decide", routes: {
    "GET /nod/api/home": [200, home({ partner_no_buy: mine({ member_id: 2 }), decide: [theirs()],
      sleeping: [theirs({ id: 21, title: "Rug", state: "cooling", decide_after: at(7 * D), waits_for_no_buy: true }),
        theirs({ id: 22, title: "Boat", state: "cooling", decide_after: at(9 * D) })] })],
  } });
  t.after(p.stop);
  assert.match(p.text(), /^Alex's no-buy day 3 of 10 .*Stand mixer/);
  assert.match(p.text('[data-id="21"]'), /until Alex's no-buy is over/);
  assert.match(p.text('[data-id="22"]'), /until you can say yes/);
});

test("the ask form says when a no-buy is what a request waits for", async (t) => {
  const p = await boot({ path: "/nod/ask", routes: {
    "GET /nod/api/rules": [200, rules({ no_buy: mine() })],
    "POST /nod/api/requests": [200, req({ id: 31, state: "cooling", decide_after: at(7 * D), waits_for_no_buy: true })],
    "GET /nod/api/requests/31": [200, req({ id: 31, state: "cooling", decide_after: at(7 * D + 11 * H), waits_for_no_buy: true, no_buy: mine(),
      events: [{ kind: "asked", data: { price_cents: 3000, wait_hours: 0, no_buy_until: "2026-12-23" }, at: at(0), by_id: 1, by: "James" }] })],
  } });
  t.after(p.stop);
  // no wait of its own, and one that is over before the no-buy
  for (const price of ["30", "2000"]) {
    await p.type('[name="price"]', price);
    assert.equal(p.text(".wait"), "You're on a no-buy until Dec 23. Alex can decide after that, or skip the wait for something you need.");
  }
  await p.type('[name="price"]', "5");
  assert.equal(p.text(".wait"), "$10 or under doesn't need asking, but you're on a no-buy until Dec 23, and it counts as bought in it.");

  await p.type('[name="price"]', "30");
  await p.type('[name="title"]', "Cable");
  await p.type('[name="why"]', "Broke.");
  await pick(p, "category", "tech");
  await pick(p, "use", "daily");
  await pick(p, "checked", "no");
  await p.submit("#ask-form");
  assert.equal(p.toast(), "Asked. It waits until your no-buy is over.");
  assert.equal(p.text(".state"), "no-buy, 7 days 11 h left");
  assert.match(p.text(".card"), /You're on a no-buy until Dec 23\./);
  assert.match(p.text(".history"), /You asked for \$30, on a no-buy until Dec 23/);
});

test("an edit keeps the wait only of a no-buy it was asked in", async () => {
  const cases = [
    [{ asked_at: at(-2 * H) }, mine(), /on a no-buy until Dec 23/],
    [{ asked_at: at(-5 * D) }, mine(), /^No wait\./],
    // the longer of the two waits is what counts
    [{ asked_at: at(-2 * H) }, mine({ last_on: "2026-12-17", ends_at: "2026-12-18T05:00:00Z", days: 4 }), /no-buy/, "30"],
    [{ asked_at: at(-2 * H) }, mine({ last_on: "2026-12-17", ends_at: "2026-12-18T05:00:00Z", days: 4 }), /3 days/, "300"],
  ];
  for (const [extra, n, says, price = "30"] of cases) {
    const p = await boot({ path: "/nod/r/10", routes: {
      "GET /nod/api/requests/10": [200, req(extra)],
      "GET /nod/api/rules": [200, rules({ no_buy: n })],
    } });
    await p.click("edit");
    await p.type('[name="price"]', price);
    assert.match(p.text(".wait"), says);
    p.stop();
  }
});

test("a request says whose no-buy it is, while that matters", async () => {
  const cases = [
    [theirs({ no_buy: mine({ member_id: 2 }) }), "Alex is on a no-buy until Dec 23."],
    [req({ state: "approved", approved_cents: 18000, approval_ends: at(14 * D), no_buy: mine() }), "You're on a no-buy until Dec 23."],
    [req({ no_buy: planned({ member_id: 1 }) }), null],
    [req({ state: "refused", ended_at: at(-D), no_buy: mine() }), null],
  ];
  for (const [r, says] of cases) {
    const p = await boot({ path: `/nod/r/${r.id}`, routes: { [`GET /nod/api/requests/${r.id}`]: [200, r] } });
    if (says) assert.ok(p.text(".card").includes(says), says);
    else assert.doesNotMatch(p.text(".card"), /no-buy/);
    p.stop();
  }
});
