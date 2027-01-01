import { test } from "node:test";
import assert from "node:assert/strict";
import { boot, fakePush, flush, home, req, rules, theirs, at, H, D } from "../helpers.mjs";

function fill(page, fields) {
  const f = page.$("ask-form");
  for (const [k, v] of Object.entries(fields)) {
    if (["category", "use", "checked"].includes(k)) f.querySelector(`input[name="${k}"][value="${v}"]`).checked = true;
    else f.elements[k].value = v;
  }
}

test("the ask form says how long a price waits as it is typed", async (t) => {
  const page = await boot({ path: "/nod/ask" });
  t.after(page.stop);
  const wait = () => page.text("#wait");
  assert.equal(wait(), "Type a price to see how long it waits.");
  await page.type("[name=price]", "30");
  assert.equal(wait(), "No wait. Alex can decide as soon as you ask.");
  await page.type("[name=price]", "180");
  assert.equal(wait(), "You'll sleep on it for 1 day before Alex can say yes.");
  assert.equal(page.$("wait").className, "wait");
  await page.type("[name=price]", "1,500");
  assert.equal(wait(), "You'll sleep on it for 7 days before Alex can say yes.");
  assert.equal(page.$("small-actions").hidden, true);
  assert.equal(page.$("full-form").hidden, false);
  await page.type("[name=price]", "8.50");
  assert.equal(wait(), "$10 or under doesn't need asking. Log it so it counts toward your spending.");
  assert.equal(page.$("small-actions").hidden, false);
  assert.equal(page.$("full-form").hidden, true);
});

test("a small buy is logged instead of asked", async (t) => {
  const page = await boot({ path: "/nod/ask", routes: { "POST /nod/api/small-buys": [200, { id: 3 }] } });
  t.after(page.stop);
  await page.type("[name=price]", "8.50");
  await page.click(page.$("log-small"));
  assert.equal(page.toast(), "Say what you want.");
  fill(page, { title: "Coffee beans" });
  await page.click(page.$("log-small"));
  assert.equal(page.toast(), "Pick a category.");
  fill(page, { category: "food and drink" });
  await page.click(page.$("log-small"));
  assert.deepEqual(page.last("POST /nod/api/small-buys").body, { title: "Coffee beans", price_cents: 850, category: "food and drink" });
  assert.equal(page.toast(), "Logged Coffee beans.");
  assert.equal(page.path(), "/nod");
});

test("a small buy logged often fills the form in", async (t) => {
  const often = [{ title: "Coffee", price_cents: 850, category: "food and drink" }, { title: "Book", price_cents: 1500, category: "books" }];
  const page = await boot({ path: "/nod/ask", routes: {
    "GET /nod/api/rules": [200, rules({ often })],
    "GET /nod/api/requests/10": [200, req()],
    "POST /nod/api/small-buys": [200, { id: 3 }],
  } });
  t.after(page.stop);
  assert.equal(page.text("#often"), "Log again Coffee, $8.50 Book, $15");
  await page.type("[name=title]", "tea");
  assert.equal(page.$("often").hidden, true);
  await page.type("[name=title]", "");
  await page.click("Coffee, $8.50");
  assert.equal(page.$("often").hidden, true);
  assert.equal(page.doc.activeElement, page.$("log-small"));
  // kept like anything typed
  await page.app.go("/nod");
  await page.app.go("/nod/ask");
  assert.equal(page.q("[name=title]").value, "Coffee");
  await page.click(page.$("log-small"));
  assert.deepEqual(page.last("POST /nod/api/small-buys").body, often[0]);
  // the rules changed since, and it needs asking now
  await page.app.go("/nod/ask");
  await page.click("Book, $15");
  assert.equal(page.$("full-form").hidden, false);
  assert.equal(page.doc.activeElement, page.q("[name=price]"));
  // an edit isn't something to log
  await page.app.go("/nod/r/10");
  await page.click("edit");
  assert.equal(page.$("often").hidden, true);
});

test("a small buy logged by mistake is undone from its message", async (t) => {
  const page = await boot({ path: "/nod/ask", routes: {
    "POST /nod/api/small-buys": [200, { id: 3 }],
    "POST /nod/api/small-buys/3/remove": [200, { ok: true }],
  } });
  t.after(page.stop);
  fill(page, { title: "Coffee beans", category: "food and drink" });
  await page.type("[name=price]", "8.50");
  await page.click(page.$("log-small"));
  await page.click("undo", "#toast");
  assert.equal(page.callsTo("POST /nod/api/small-buys/3/remove").length, 1);
  assert.equal(page.toast(), "Not logged after all.");
});

test("enter on a small price logs it, not the hidden questions", async (t) => {
  const page = await boot({ path: "/nod/ask", routes: { "POST /nod/api/small-buys": [200, { id: 3 }] } });
  t.after(page.stop);
  fill(page, { title: "Coffee beans", category: "food and drink" });
  await page.type("[name=price]", "8.50");
  await page.submit("#ask-form");
  assert.equal(page.callsTo("POST /nod/api/small-buys").length, 1);
  assert.equal(page.toast(), "Logged Coffee beans.");
});

test("the ask form and an open request show the month's allowance", async (t) => {
  const allowance = { cents: 20000, spent_cents: 8500, month: "December" };
  const page = await boot({ path: "/nod/ask", routes: {
    "GET /nod/api/rules": [200, rules({ allowance })],
    "GET /nod/api/requests/10": [200, req({ allowance })],
    "GET /nod/api/requests/11": [200, req({ id: 11, state: "refused", allowance })],
  } });
  t.after(page.stop);
  assert.equal(page.text("#ask-month"), "");
  await page.type("[name=price]", "180");
  assert.equal(page.text("#ask-month"), "December: $85 of $200. With this: $265 That's over, but you can still ask.");
  assert.ok(page.q("#ask-month .over"));
  await page.type("[name=price]", "20");
  assert.equal(page.q("#ask-month .over"), null);
  await page.app.go("/nod/r/10");
  assert.match(page.text(".card"), /December: \$85 of \$200. With this: \$265/);
  await page.app.go("/nod/r/11");
  assert.doesNotMatch(page.text(".card"), /December:/);
});

test("the purchase limit shows on home, when asking, on a request, and to the approver", async (t) => {
  const buys = { count: 3, period: "week", bought: 2 };
  const page = await boot({ routes: {
    "GET /nod/api/home": [200, home({ buys, decide: [theirs()], partner_buys: { count: 1, period: "month", bought: 1 } })],
    "GET /nod/api/rules": [200, rules({ buys })],
    "GET /nod/api/requests/10": [200, req({ buys: { ...buys, bought: 3 }, allowance: { cents: 20000, spent_cents: 0, month: "December" } })],
  } });
  t.after(page.stop);
  assert.match(page.text(".summary"), /This week 2 of 3 purchases/);
  assert.equal(page.q(".allow-bar .over"), null);
  await page.app.go("/nod/decide");
  assert.match(page.text(".card"), /Alex this month: 1 of 1 purchase. With this: 2/);
  assert.equal(page.q(".card .over").textContent, "2");
  await page.app.go("/nod/ask");
  await page.type("[name=price]", "20");
  assert.equal(page.text("#ask-month"), "This week: 2 of 3 purchases. With this: 3");
  assert.equal(page.q("#ask-month .over"), null);
  await page.app.go("/nod/r/10");
  assert.match(page.text(".card"), /December: \$0 of \$200. With this: \$180 This week: 3 of 3 purchases. With this: 4/);
  assert.equal(page.q(".card .over").textContent, "4");
});

test("what is approved and not bought yet counts toward what asking would make", async (t) => {
  const allowance = { cents: 20000, spent_cents: 6000, open_cents: 7500, month: "December" };
  const buys = { count: 3, period: "week", bought: 1, open: 1 };
  const page = await boot({ path: "/nod/ask", routes: { "GET /nod/api/rules": [200, rules({ allowance, buys })] } });
  t.after(page.stop);
  await page.type("[name=price]", "50");
  assert.equal(page.text("#ask-month"),
    "December: $60 of $200, $75 more approved. With this: $185 This week: 1 of 3 purchases, 1 more approved. With this: 3");
  assert.equal(page.q("#ask-month .over"), null);
  await page.type("[name=price]", "80");
  assert.deepEqual(page.qa("#ask-month .line .over").map((x) => x.textContent), ["$215"]);
});

test("over a limit the ask form says it can still be asked for", async (t) => {
  const buys = { count: 1, period: "week", bought: 1, open: 0 };
  const page = await boot({ path: "/nod/ask", routes: {
    "GET /nod/api/rules": [200, rules({ buys })],
    "GET /nod/api/requests/20": [200, theirs({ buys })],
  } });
  t.after(page.stop);
  await page.type("[name=price]", "180");
  assert.match(page.text("#ask-month"), /With this: 2 That's over, but you can still ask\.$/);
  // a small buy isn't asked for, nor does the approver ask
  await page.type("[name=price]", "8");
  assert.match(page.text("#ask-month"), /With this: 2$/);
  await page.app.go("/nod/r/20");
  assert.match(page.text(".card"), /With this: 2/);
  assert.doesNotMatch(page.text(".card"), /still ask/);
});

test("the ask form says when the same thing was asked for or bought before", async (t) => {
  const was = (state, extra) => rules({ earlier: [{ id: 5, title: "Mechanical keyboards", state, ended_at: at(-3 * D), ...extra }] });
  const cases = [
    ["cooling", {}, "You're already sleeping on Mechanical keyboards."],
    ["waiting", {}, "Mechanical keyboards is already waiting on Alex."],
    ["parked", { parked_until: "2027-02-01T05:00:00Z" }, "Mechanical keyboards is already coming back Feb 1, 2027."],
    ["approved", {}, "Alex already said yes to Mechanical keyboards."],
    ["bought", { bought_at: at(-3 * D), actual_cents: 17500 }, "You bought Mechanical keyboards Dec 13 for $175."],
    ["bought", { bought_at: at(-3 * D), actual_cents: 17500, worth_rating: 2 }, "You bought Mechanical keyboards Dec 13 for $175, and rated it 2 of 5."],
    ["bought", { bought_at: at(-95 * D), actual_cents: 17500, used: "never" }, "You bought Mechanical keyboards Sep 12 for $175. You never use it."],
    ["bought", { bought_at: at(-95 * D), buyer_id: 2, buyer: "Alex", worth_rating: 2, used: "monthly" }, "Alex bought you Mechanical keyboards Sep 12, and you rated it 2 of 5. You use it monthly."],
    ["returned", {}, "You bought Mechanical keyboards and returned it Dec 13."],
    ["refused", {}, "You asked for Mechanical keyboards, and Alex said no Dec 13."],
    ["withdrawn", {}, "You asked for Mechanical keyboards, and let it go Dec 13."],
    ["expired", {}, "Alex said yes to Mechanical keyboards, and you didn't buy it."],
  ];
  const page = await boot({ path: "/nod/ask" });
  t.after(page.stop);
  for (const [state, extra, words] of cases) {
    page.route("GET /nod/api/rules", [200, was(state, extra)]);
    await page.app.go("/nod/ask");
    assert.equal(page.text("#before"), "");
    await page.type("[name=title]", "keyboard");
    assert.equal(page.text("#before"), words + " look at it");
    await page.type("[name=title]", "key");
    assert.equal(page.text("#before"), "");
  }
  assert.equal(page.callsTo("GET /nod/api/rules").length, cases.length + 1);
  // a half-written one is checked as the form opens; an edit isn't an ask
  await page.type("[name=title]", "Keyboard");
  page.route("GET /nod/api/requests/5", [200, req({ id: 5, state: "waiting" })]);
  await page.app.go("/nod/ask");
  await page.click("look at it");
  assert.equal(page.path(), "/nod/r/5");
  await page.click("edit");
  assert.equal(page.text("#before"), "");
  // a server a deploy hasn't reached yet doesn't say
  page.route("GET /nod/api/rules", [200, { ...rules(), earlier: undefined, rated: undefined, uses: undefined }]);
  await page.app.go("/nod/ask");
  await page.type("[name=price]", "180");
  assert.match(page.text("#wait"), /1 day/);
});

test("what was bought in a category says how it was rated", async (t) => {
  const page = await boot({ path: "/nod/ask", routes: {
    "GET /nod/api/rules": [200, rules({ rated: { tech: { n: 3, avg: 2.3 }, books: { n: 1, avg: 5 } } })],
    "GET /nod/api/requests/20": [200, theirs({ rated: { n: 2, avg: 4 } })],
    "GET /nod/api/home": [200, home({ decide: [theirs({ rated: { n: 1, avg: 2 }, prior_id: 4 })] })],
  } });
  t.after(page.stop);
  const pick = async (category) => {
    const i = page.q(`input[name=category][value="${category}"]`);
    i.checked = true;
    i.dispatchEvent(new page.w.Event("change", { bubbles: true }));
  };
  await page.type("[name=price]", "180");
  assert.equal(page.text("#ask-month"), "");
  await pick("tech");
  assert.equal(page.text("#ask-month"), "You rated 3 buys in tech 2.3 of 5 on average.");
  await pick("books");
  assert.equal(page.text("#ask-month"), "You rated a buy in books 5 of 5.");
  await pick("hobby");
  assert.equal(page.text("#ask-month"), "");
  await page.app.go("/nod/r/20");
  assert.match(page.text(".card"), /Alex rated 2 buys in home 4 of 5 on average\./);
  await page.app.go("/nod/decide");
  assert.match(page.text(".card"), /Alex rated a buy in home 2 of 5\./);
  assert.equal(page.button("asked for before").getAttribute("href"), "/nod/r/4");
});

test("what was bought in a category says how often it's used", async (t) => {
  const page = await boot({ path: "/nod/ask?title=Hat", routes: {
    "GET /nod/api/rules": [200, rules({ uses: { tech: { n: 5, less: 3 }, books: { n: 1, less: 0 }, home: { n: 2, less: 0 } } })],
    "GET /nod/api/requests/20": [200, theirs({ rated: { n: 1, avg: 2 }, uses: { n: 1, less: 1 } })],
    "GET /nod/api/home": [200, home({ decide: [theirs({ uses: { n: 4, less: 4 } })] })],
  } });
  t.after(page.stop);
  const pick = async (category) => {
    const i = page.q(`input[name=category][value="${category}"]`);
    i.checked = true;
    i.dispatchEvent(new page.w.Event("change", { bubbles: true }));
  };
  await page.type("[name=price]", "180");
  for (const [category, words] of [["tech", "You use 3 of 5 buys in tech less often than expected."],
    ["books", "You use a buy in books at least as often as expected."],
    ["home", "You use 2 buys in home at least as often as expected."], ["hobby", ""]]) {
    await pick(category);
    assert.equal(page.text("#ask-month"), words);
  }
  await page.app.go("/nod/r/20");
  assert.match(page.text(".card"), /Alex rated a buy in home 2 of 5\. Alex uses a buy in home less often than expected\./);
  await page.app.go("/nod/decide");
  assert.match(page.text(".card"), /Alex uses 4 of 4 buys in home less often than expected\./);
});

test("asking checks each answer, posts the draft, and opens the request", async (t) => {
  const page = await boot({ path: "/nod/ask", routes: {
    "POST /nod/api/requests": [200, req({ id: 31, state: "cooling", decide_after: at(D) })],
    "GET /nod/api/requests/31": [200, req({ id: 31, state: "cooling", decide_after: at(D) })],
  } });
  t.after(page.stop);
  assert.equal(page.$("ask-send").textContent, "ask Alex");
  const tries = [
    [{}, "Say what you want."],
    [{ title: "Keyboard" }, "Type a price, like 32 or 31.99."],
    [{ price: "180" }, "Pick a category."],
    [{ category: "tech" }, "Say why now."],
    [{ why: "Spacebar sticks." }, "Say how often you'll use it."],
    [{ use: "daily" }, "Say whether it could be used or borrowed."],
  ];
  for (const [fields, message] of tries) {
    fill(page, fields);
    await page.submit("#ask-form");
    assert.equal(page.toast(), message);
  }
  assert.equal(page.callsTo("POST /nod/api/requests").length, 0);
  // the last one is where the answer goes, until it's given
  const checked = page.q("[name=checked]");
  const group = checked.closest("fieldset");
  assert.equal(page.doc.activeElement, checked);
  assert.equal(group.getAttribute("aria-invalid"), "true");
  await page.click(checked);
  assert.equal(group.getAttribute("aria-invalid"), null);
  fill(page, { checked: "didn't check", link: "https://keychron.com", replaces: "old one" });
  await page.submit("#ask-form");
  assert.deepEqual(page.last("POST /nod/api/requests").body, {
    title: "Keyboard", price_cents: 18000, category: "tech", link: "https://keychron.com", why: "Spacebar sticks.",
    replaces: "old one", use: "daily", checked: "didn't check",
  });
  assert.equal(page.toast(), "Asked. You'll sleep on it first.");
  assert.equal(page.path(), "/nod/r/31");
});

test("a request with no wait says the partner can decide now", async (t) => {
  const page = await boot({ path: "/nod/ask", routes: {
    "POST /nod/api/requests": [200, req({ id: 32, state: "waiting" })],
    "GET /nod/api/requests/32": [200, req({ id: 32 })],
  } });
  t.after(page.stop);
  fill(page, { title: "Socks", price: "32", category: "clothes", why: "holes", use: "daily", checked: "no" });
  await page.submit("#ask-form");
  assert.equal(page.toast(), "Asked. Alex can decide now.");
});

test("the server's refusal shows", async (t) => {
  const page = await boot({ path: "/nod/ask", routes: { "POST /nod/api/requests": [400, { code: "invalid", message: "title is too long" }] } });
  t.after(page.stop);
  fill(page, { title: "Socks", price: "32", category: "clothes", why: "holes", use: "daily", checked: "no" });
  await page.submit("#ask-form");
  assert.equal(page.toast(), "title is too long");
  assert.equal(page.$("ask-send").disabled, false);
});

test("a link typed without its https is sent with it, and no link is caught", async (t) => {
  const page = await boot({ path: "/nod/ask", routes: { "POST /nod/api/requests": [200, req()], "GET /nod/api/requests/10": [200, req()] } });
  t.after(page.stop);
  fill(page, { title: "Socks", price: "32", category: "clothes", why: "holes", use: "daily", checked: "no", link: "the shop in town" });
  await page.submit("#ask-form");
  assert.equal(page.toast(), "Paste a web address, or leave the link blank.");
  assert.equal(page.doc.activeElement, page.$("ask-form").elements.link);
  assert.equal(page.callsTo("POST /nod/api/requests").length, 0);
  fill(page, { link: "darntough.com/socks" });
  await page.submit("#ask-form");
  assert.equal(page.last("POST /nod/api/requests").body.link, "https://darntough.com/socks");
});

test("an edit isn't left unsaved without asking, unless cancelled", async (t) => {
  const page = await boot({ routes: {
    "GET /nod/api/home": [200, home({ mine: [req()] })],
    "GET /nod/api/requests/10": [200, req()],
    "POST /nod/api/requests/10/edit": [200, req()],
  } });
  t.after(page.stop);
  await page.click(page.q('.tag-wrap[data-id="10"] a'));
  let stay = true;
  page.env.confirm = (msg) => {
    page.confirms.push(msg);
    return !stay;
  };
  await page.click("edit");
  const editing = page.path();
  // nothing changed yet, so nothing to ask
  await page.click("cancel", "#full-form");
  await page.click("edit");
  await page.type("[name=title]", "Keyboard");
  await page.click(page.q('#tabs [data-tab="decide"]'));
  assert.deepEqual(page.confirms, ["Leave without saving your changes?"]);
  assert.equal(page.path(), editing);
  // the browser's back asks too, and staying keeps what was typed
  page.w.history.back();
  await page.wentBack();
  assert.equal(page.confirms.length, 2);
  assert.equal(page.path(), editing);
  assert.equal(page.q("[name=title]").value, "Keyboard");
  stay = false;
  page.w.history.back();
  await page.wentBack();
  assert.equal(page.path(), "/nod");
  assert.equal(page.confirms.length, 3);
  // cancel says it already, and saving leaves nothing to lose
  await page.click(page.q('.tag-wrap[data-id="10"] a'));
  await page.click("edit");
  await page.type("[name=title]", "Keyboard");
  await page.click("cancel", "#full-form");
  assert.equal(page.path(), "/nod/r/10");
  await page.click("edit");
  await page.type("[name=title]", "Keyboard");
  await page.submit("#ask-form");
  await page.click(page.q('#tabs [data-tab="decide"]'));
  assert.equal(page.path(), "/nod/decide");
  assert.equal(page.confirms.length, 3);
});

function event(kind, data, by = "James", by_id = 1, at_ = "2026-12-14T02:12:00Z") {
  return { id: Math.random(), kind, by, by_id, data, at: at_ };
}

test("a request shows its card and its history in words", async (t) => {
  const r = req({
    state: "cooling",
    asked_at: at(-12 * H),
    decide_after: at(12 * H),
    prior_id: 4,
    replaces: "the old keyboard",
    events: [
      event("asked", { price_cents: 21000, wait_hours: 24, again_from: 4 }),
      event("edited", { changes: [{ field: "price_cents", from: 21000, to: 18000 }, { field: "replaces", from: null, to: "the old keyboard" }, { field: "use", from: "weekly", to: "daily" }, { field: "future", from: 1, to: 2 }] }),
      event("comment", { text: "Could you fix the spacebar?" }, "Alex", 2),
      event("comment", { text: "It's soldered." }),
      event("edited", {}),
      event("edited", { changes: [{ field: "title", from: "Keyboard", to: "Mechanical keyboard" }, { field: "why", from: "I want it.", to: "Spacebar sticks." },
        { field: "every", from: null, to: "month" }, { field: "checked", from: "yes", to: "didn't check" }] }),
      event("mystery_kind", {}),
    ],
  });
  const page = await boot({ path: "/nod/r/10", routes: { "GET /nod/api/requests/10": [200, r] } });
  t.after(page.stop);
  assert.equal(page.text(".state"), "sleeping on it, 12 h left");
  assert.equal(page.q(".state").className, "state cooling");
  assert.match(page.text(".card"), /\$180 Mechanical keyboard tech, asked 12 hours ago see it at keychron.com/);
  assert.match(page.text(".card"), /Replaces the old keyboard\./);
  assert.equal(page.button("the earlier ask").getAttribute("href"), "/nod/r/4");
  const lines = page.qa(".history li").map((li) => page.text(`.history li:nth-child(${page.qa(".history li").indexOf(li) + 1})`));
  assert.deepEqual(lines, [
    "You asked again for $210, 1 day wait Dec 13, 9:12 pm",
    "You changed the price from $210 to $180, what it replaces, how often you'd use it from weekly to daily, future Dec 13, 9:12 pm",
    "Alex Could you fix the spacebar? Dec 13, 9:12 pm",
    "You It's soldered. Dec 13, 9:12 pm",
    "You changed it Dec 13, 9:12 pm",
    'You changed the title from "Keyboard" to "Mechanical keyboard", why now, how often it\'s paid from once to monthly, '
      + "the used or borrowed answer from could be to didn't check why now was: I want it. Dec 13, 9:12 pm",
    "mystery kind Dec 13, 9:12 pm",
  ]);
  assert.equal(page.qa(".history li.comment").length, 2);
  assert.equal(page.q(".back").getAttribute("href"), "/nod");
});

test("decisions and endings read in the history", async (t) => {
  const r = req({
    state: "bought",
    actual_cents: 17500,
    bought_at: at(-D),
    ended_at: at(-D),
    worth_rating: 4,
    worth_note: "dry",
    events: [
      event("asked", { price_cents: 18000, wait_hours: 0 }),
      event("skipped", {}, "Alex", 2),
      event("reopened", { from: "approved" }, "Alex", 2),
      event("reopened", { from: "refused" }, "Alex", 2),
      event("reopened", { from: "parked" }, "Alex", 2),
      event("ready", {}, null, null),
      event("parked", { until: "2027-01-15T05:00:00Z", note: "after the holidays" }, "Alex", 2),
      event("back", {}, null, null),
      event("approved", { amount_cents: 18000, up_to: false, days: 14, note: null }, "Alex", 2),
      event("sent_back", { from_cents: 18000, approved_cents: 18000, price_cents: 19900 }),
      event("approved", { amount_cents: 20000, up_to: true, days: 14, note: "fine" }, "Alex", 2),
      event("bought", { actual_cents: 17500 }),
      event("bought", { actual_cents: 17500, on: "2026-12-11", return_by: "2027-01-01" }),
      event("corrected", { from_cents: 17500, actual_cents: 17650 }),
      event("corrected", { from_day: "2026-12-11", day: "2026-12-12" }, "Alex", 2),
      event("corrected", { from_cents: 17650, actual_cents: 17500, from_day: "2026-12-12", day: "2026-12-15" }),
      event("worth", { rating: 4, note: "dry" }),
    ],
  });
  const page = await boot({ path: "/nod/r/10", routes: { "GET /nod/api/requests/10": [200, r] } });
  t.after(page.stop);
  const text = page.text(".history").replace(/ Dec 13, 9:12 pm/g, " |");
  assert.equal(text, [
    "You asked for $180, no wait |",
    "Alex skipped the wait |",
    "Alex took back the yes |",
    "Alex took back the no |",
    "Alex brought it back early |",
    "Done sleeping on it |",
    "Alex said not now, until Jan 15, 2027 after the holidays |",
    "Back from later |",
    "Alex said yes |",
    "You sent it back at $199 |",
    "Alex said yes, up to $200 fine |",
    "You bought it for $175 |",
    "You bought it for $175 on Dec 11, to return by Jan 1 |",
    "You corrected what it cost, from $175 to $176.50 |",
    "Alex corrected the day it was bought, from Dec 11 to Dec 12 |",
    "You corrected what it cost, from $176.50 to $175, and the day it was bought, from Dec 12 to Dec 15 |",
    "You rated it 4 of 5 dry |",
  ].join(" "));
  assert.equal(page.text(".state"), "bought for $175, Dec 15");
  assert.match(page.text(".card"), /Worth it: 4 of 5. dry/);
  assert.equal(page.text(".card .choices"), "I returned it correct the cost");
});

test("refusals, withdrawals, and expiries read in the history", async (t) => {
  const r = req({
    state: "expired",
    ended_at: at(-D),
    approved_cents: 18000,
    events: [
      event("refused", { note: null }, "Alex", 2),
      event("withdrawn", {}),
      event("withdrawn", { asked_again: true }),
      event("expired", {}, null, null),
    ],
  });
  const page = await boot({ path: "/nod/r/10", routes: { "GET /nod/api/requests/10": [200, r] } });
  t.after(page.stop);
  const text = page.text(".history").replace(/ Dec 13, 9:12 pm/g, " |");
  assert.equal(text, "Alex said no | You withdrew it | You asked again | The approval ended |");
  assert.equal(page.text(".state"), "approval ended Dec 15");
});

test("each state has its words", async (t) => {
  const cases = [
    [req({ state: "waiting" }), "waiting on Alex"],
    [theirs({ state: "waiting" }), "waiting on you"],
    [req({ state: "parked", parked_until: "2027-02-01T05:00:00Z" }), "not now, back Feb 1, 2027"],
    [req({ state: "approved", approved_cents: 18000, approval_ends: at(3 * D) }), "approved, 3 days left to buy"],
    [req({ state: "approved", approved_cents: 15000, approval_ends: at(5 * H) }), "approved up to $150, 5 h left to buy"],
    [req({ state: "refused", ended_at: at(-2 * D) }), "Alex said no, Dec 14"],
    [theirs({ state: "refused", ended_at: at(-2 * D) }), "you said no, Dec 14"],
    [req({ state: "withdrawn", ended_at: at(-2 * D) }), "withdrawn Dec 14"],
  ];
  for (const [r, words] of cases) {
    const page = await boot({ path: `/nod/r/${r.id}`, routes: { [`GET /nod/api/requests/${r.id}`]: [200, r] } });
    assert.equal(page.text(".state"), words);
    page.stop();
  }
});

test("an open request of mine is edited in place", async (t) => {
  const r = req({ state: "cooling", decide_after: at(D), why: "Spacebar\nsticks.", use: "weekly", checked: "no" });
  const page = await boot({ path: "/nod/r/10", routes: {
    "GET /nod/api/requests/10": [200, r],
    "POST /nod/api/requests/10/edit": [200, r],
  } });
  t.after(page.stop);
  await page.click("edit");
  const f = page.$("ask-form");
  assert.equal(f.elements.title.value, "Mechanical keyboard");
  assert.equal(f.elements.price.value, "180");
  assert.equal(f.elements.why.value, "Spacebar\nsticks.");
  assert.equal(f.querySelector("input[name=use]:checked").value, "weekly");
  assert.equal(page.$("ask-send").textContent, "save");
  assert.equal(page.text("#wait"), "At the same price, the wait doesn't change.");
  await page.type("[name=price]", "170");
  assert.equal(page.text("#wait"), "It waits 1 day from when you asked, before Alex can say yes.");
  await page.type("[name=price]", "5");
  assert.equal(page.text("#wait"), "$10 or under doesn't need asking, but you asked, so Alex decides. No wait. Alex can decide as soon as you ask.");
  assert.equal(page.$("small-actions").hidden, true);
  assert.equal(page.q("input[name=approval]"), null);
  assert.equal(page.button("cancel", "#full-form").getAttribute("href"), "/nod/r/10");
  await page.type("[name=price]", "170");
  await page.submit("#ask-form");
  assert.equal(page.last("POST /nod/api/requests/10/edit").body.price_cents, 17000);
  assert.equal(page.toast(), "Saved.");
});

test("a request left while its form loads is not drawn over the next page", async (t) => {
  let release;
  const page = await boot({ path: "/nod/r/10", routes: { "GET /nod/api/requests/10": [200, req()] } });
  t.after(page.stop);
  page.route("GET /nod/api/rules", () => new Promise((r) => (release = r)));
  await page.click("edit");
  await page.app.go("/nod/decide");
  release([200, rules()]);
  await flush();
  assert.equal(page.path(), "/nod/decide");
  assert.equal(page.$("ask-form"), null);
  assert.equal(page.toast(), null);
});

test("withdrawing asks first", async (t) => {
  const r = req({ state: "waiting" });
  const page = await boot({ path: "/nod/r/10", confirmAnswer: false, routes: {
    "GET /nod/api/requests/10": [200, r],
    "POST /nod/api/requests/10/withdraw": [200, { ...r, state: "withdrawn" }],
  } });
  t.after(page.stop);
  await page.click("withdraw");
  assert.equal(page.confirms.length, 1);
  assert.equal(page.callsTo("POST /nod/api/requests/10/withdraw").length, 0);
});

test("withdrawing withdraws once confirmed", async (t) => {
  const r = req({ state: "waiting" });
  const page = await boot({ path: "/nod/r/10", routes: {
    "GET /nod/api/requests/10": [200, r],
    "POST /nod/api/requests/10/withdraw": [200, { ...r, state: "withdrawn" }],
  } });
  t.after(page.stop);
  await page.click("withdraw");
  assert.equal(page.callsTo("POST /nod/api/requests/10/withdraw").length, 1);
  assert.equal(page.toast(), "Withdrawn.");
});

test("an approved request is marked bought at what it cost", async (t) => {
  const r = req({ state: "approved", approved_cents: 18000, approval_ends: at(D) });
  const page = await boot({ path: "/nod/r/10", routes: {
    "GET /nod/api/requests/10": [200, r],
    "POST /nod/api/requests/10/bought": [200, r],
  } });
  t.after(page.stop);
  await page.click("I bought it");
  const drawer = page.q('[data-drawer="bought"]');
  assert.equal(drawer.hidden, false);
  assert.equal(drawer.querySelector("input").closest("label").textContent, "What it cost");
  assert.equal(drawer.lastElementChild.textContent, "save", "under all there is to fill in");
  assert.equal(drawer.querySelector("input").value, "180");
  drawer.querySelector("input").value = "nope";
  await page.click("save", drawer);
  assert.equal(page.toast(), "Type what it cost, like 32 or 31.99.");
  drawer.querySelector("input").value = "175.50";
  await page.click("save", drawer);
  assert.deepEqual(page.last("POST /nod/api/requests/10/bought").body, { actual_cents: 17550 });
  assert.equal(page.toast(), "Bought.");
});

test("bought by mistake can be undone, from its message or its page for a day", async (t) => {
  const approved = req({ state: "approved", approved_cents: 18000, approval_ends: at(D) });
  const bought = req({ state: "bought", approved_cents: 18000, actual_cents: 17500, bought_at: at(-H), ended_at: at(-H) });
  let r = approved;
  const page = await boot({ path: "/nod/r/10", routes: {
    "GET /nod/api/requests/10": () => [200, r],
    "POST /nod/api/requests/10/bought": () => [200, (r = bought)],
    "POST /nod/api/requests/10/not-bought": () => [200, (r = approved)],
  } });
  t.after(page.stop);
  for (const undo of [() => page.click("undo", "#toast"), () => page.click("not bought after all")]) {
    await page.click("I bought it");
    await page.click("save", page.q('[data-drawer="bought"]'));
    assert.equal(page.text(".state"), "bought for $175, Dec 16");
    await undo();
    assert.equal(page.toast(), "Not bought after all.");
    assert.ok(page.button("I bought it"));
  }
  assert.equal(page.callsTo("POST /nod/api/requests/10/not-bought").length, 2);
  // for a day after it was marked, whenever it was bought
  r = { ...bought, bought_at: at(-9 * D) };
  await page.app.refresh();
  assert.ok(page.button("not bought after all"));
  r = { ...bought, ended_at: at(-25 * H) };
  await page.app.refresh();
  assert.ok(page.button("I returned it"));
  assert.doesNotMatch(page.text(), /not bought after all/);
});

test("a purchase is marked returned once confirmed", async (t) => {
  const bought = req({ state: "bought", actual_cents: 17500, bought_at: at(-3 * D), ended_at: at(-3 * D) });
  const events = [event("not_bought", {}), event("returned", { actual_cents: 17500 })];
  const routes = (page) => ({
    "GET /nod/api/requests/10": [200, bought],
    "POST /nod/api/requests/10/returned": () => {
      const r = { ...bought, state: "returned", ended_at: at(0), events };
      page().route("GET /nod/api/requests/10", [200, r]);
      return [200, r];
    },
  });
  const kept = await boot({ path: "/nod/r/10", confirmAnswer: false, routes: routes(() => kept) });
  await kept.click("I returned it");
  assert.deepEqual(kept.confirms, ["Mark Mechanical keyboard returned? The $175 stops counting as spent."]);
  assert.equal(kept.callsTo("POST /nod/api/requests/10/returned").length, 0);
  kept.stop();
  const page = await boot({ path: "/nod/r/10", routes: routes(() => page) });
  t.after(page.stop);
  await page.click("I returned it");
  assert.equal(page.toast(), "Returned. $175 back.");
  assert.equal(page.text(".state"), "returned Dec 16, $175 back");
  assert.match(page.text(".card"), /^returned Dec 16, \$175 back \$175 /);
  assert.match(page.text(".history"), /You hadn't bought it after all .* You returned it, \$175 back/);
  assert.doesNotMatch(page.text(".card"), /ask again|I returned it/);
});

test("over the price slack offers to send it back", async (t) => {
  const r = req({ state: "approved", approved_cents: 18000, approval_ends: at(D) });
  const message = "$250 is more than 10% over the approved $180; send it back with the new price";
  const page = await boot({ path: "/nod/r/10", routes: {
    "GET /nod/api/requests/10": [200, r],
    "POST /nod/api/requests/10/bought": [409, { code: "over_slack", message }],
    "POST /nod/api/requests/10/send-back": [200, { ...r, state: "waiting" }],
  } });
  t.after(page.stop);
  await page.click("I bought it");
  const drawer = page.q('[data-drawer="bought"]');
  drawer.querySelector("input").value = "250";
  await page.click("save", drawer);
  assert.equal(page.text("#slack-problem"), message);
  // it was about that amount, so another one starts over
  const back = page.button("send it back", drawer);
  const cost = drawer.querySelector("input");
  await page.type(cost, "190");
  assert.equal(page.$("slack-problem").hidden, true);
  assert.equal(back.hidden, true);
  cost.value = "250";
  await page.click("save", drawer);
  assert.equal(back.hidden, false);
  cost.value = "";
  await page.click(back);
  assert.equal(page.toast(), "Type what it cost, like 32 or 31.99.");
  assert.equal(page.callsTo("POST /nod/api/requests/10/send-back").length, 0);
  cost.value = "250";
  await page.click("send it back", drawer);
  assert.deepEqual(page.last("POST /nod/api/requests/10/send-back").body, { price_cents: 25000 });
  assert.equal(page.toast(), "Sent back at $250.");
});

test("other failures marking bought show as a toast", async (t) => {
  const r = req({ state: "approved", approved_cents: 18000, approval_ends: at(D) });
  const page = await boot({ path: "/nod/r/10", routes: {
    "GET /nod/api/requests/10": [200, r],
    "POST /nod/api/requests/10/bought": [409, { code: "conflict", message: "this approval has ended" }],
  } });
  t.after(page.stop);
  await page.click("I bought it");
  await page.click("I bought it");
  assert.equal(page.q('[data-drawer="bought"]').hidden, true);
  await page.click("I bought it");
  await page.click("save", page.q('[data-drawer="bought"]'));
  assert.equal(page.toast(), "this approval has ended");
});

test("an ended or parked request is asked again", async (t) => {
  for (const state of ["refused", "parked"]) {
    const r = req({ state, parked_until: at(30 * D) });
    const page = await boot({ path: "/nod/r/10", routes: {
      "GET /nod/api/requests/10": [200, r],
      "POST /nod/api/requests/10/again": [200, req({ id: 11, state: "cooling", decide_after: at(D) })],
      "GET /nod/api/requests/11": [200, req({ id: 11, state: "cooling", decide_after: at(D), prior_id: 10 })],
    } });
    // the form opens with the earlier answers, to change or not
    await page.click("ask again");
    assert.equal(page.path(), "/nod/ask?again=10", state);
    const f = page.$("ask-form");
    assert.equal(f.elements.title.value, "Mechanical keyboard");
    assert.equal(f.elements.why.value, "Spacebar sticks.");
    assert.equal(page.$("ask-send").textContent, "ask again");
    assert.equal(page.text("#wait"), "You'll sleep on it for 1 day before Alex can say yes.");
    assert.equal(page.button("cancel", "#full-form").getAttribute("href"), "/nod/r/10");
    await page.type("[name=price]", "150");
    await page.submit("#ask-form");
    const { draft } = page.last("POST /nod/api/requests/10/again").body;
    assert.equal(draft.price_cents, 15000);
    assert.equal(draft.title, "Mechanical keyboard");
    assert.equal(page.path(), "/nod/r/11");
    assert.equal(page.toast(), "Asked. You'll sleep on it first.");
    // it's not the half-written new ask
    assert.equal(page.storage.items.size, 0);
    page.stop();
  }
});

test("asking again from one that can't be goes to it instead", async (t) => {
  for (const r of [req({ state: "refused", next_id: 11 }), theirs({ id: 10, state: "refused" })]) {
    const page = await boot({ path: "/nod/ask?again=10", routes: { "GET /nod/api/requests/10": [200, r] } });
    assert.equal(page.path(), "/nod/r/10");
    assert.equal(page.$("ask-form"), null);
    page.stop();
  }
});

test("a half-written ask is there after the app closes, until sent or cancelled", async (t) => {
  const first = await boot({ path: "/nod/ask" });
  const { storage } = first;
  fill(first, { title: "Keyboard", why: "sticks", category: "tech" });
  await first.type("[name=price]", "180");
  first.stop();
  const routes = {
    "POST /nod/api/requests": [200, req({ id: 31 })],
    "GET /nod/api/requests/31": [200, req({ id: 31 })],
  };
  const page = await boot({ path: "/nod/ask", storage, routes });
  t.after(page.stop);
  assert.match(page.text(), /Picked up where you left off. start over/);
  const f = () => page.$("ask-form");
  assert.deepEqual([f().elements.title.value, f().elements.price.value, f().elements.why.value], ["Keyboard", "180", "sticks"]);
  assert.equal(f().querySelector("input[name=category]:checked").value, "tech");
  assert.match(page.text("#wait"), /1 day/);
  fill(page, { use: "daily", checked: "no" });
  await page.submit("#ask-form");
  assert.equal(page.callsTo("POST /nod/api/requests").length, 1);
  assert.equal(storage.items.size, 0);

  // cancelling, starting over, and emptying the form forget it too
  for (const forget of [
    () => page.click("cancel", "#full-form"),
    () => page.click("start over"),
    () => page.type("[name=title]", ""),
  ]) {
    storage.setItem("nod.draft", JSON.stringify({ member: 1, fields: { title: "Lamp" } }));
    await page.app.go("/nod/ask");
    assert.equal(f().elements.title.value, "Lamp");
    await forget();
    assert.equal(storage.items.size, 0);
  }
  // someone else's stays theirs, and junk is nothing
  for (const junk of [JSON.stringify({ member: 2, fields: { title: "Lamp" } }), "{"]) {
    storage.setItem("nod.draft", junk);
    await page.app.go("/nod/ask");
    assert.equal(f().elements.title.value, "");
    assert.doesNotMatch(page.text(), /Picked up/);
  }
});

test("a device without storage still asks", async (t) => {
  const page = await boot({ path: "/nod/ask", storage: null });
  t.after(page.stop);
  await page.type("[name=price]", "180");
  assert.match(page.text("#wait"), /1 day/);
});

test("what another app shares starts an ask", async (t) => {
  const page = await boot({ path: "/nod/ask?title=&text=Desk%20lamp%20https%3A%2F%2Fshop.example%2Flamp%3Fa%3D1" });
  t.after(page.stop);
  const f = page.$("ask-form");
  assert.equal(f.elements.title.value, "Desk lamp");
  assert.equal(f.elements.link.value, "https://shop.example/lamp?a=1");
  assert.doesNotMatch(page.text(), /Picked up/);
});

test("the approver can take a decision back from its page", async (t) => {
  const cases = [
    ["approved", { approved_cents: 43000, approval_ends: at(3 * D) }, "take back your yes", 1],
    ["parked", { parked_until: at(30 * D) }, "decide now", 0],
    ["refused", {}, "take back your no", 0],
  ];
  for (const [state, extra, label, asks] of cases) {
    const r = theirs({ state, ...extra });
    const page = await boot({ path: "/nod/r/20", routes: {
      "GET /nod/api/requests/20": [200, r],
      "POST /nod/api/requests/20/reopen": () => {
        page.route("GET /nod/api/requests/20", [200, theirs()]);
        return [200, theirs()];
      },
    } });
    assert.equal(page.q(".back").getAttribute("href"), "/nod/decide");
    await page.click(label);
    assert.equal(page.confirms.length, asks, state);
    assert.equal(page.toast(), "Taken back.");
    assert.ok(page.button("yes", ".card"));
    page.stop();
  }
  // unless they think better of it
  const page = await boot({ path: "/nod/r/20", confirmAnswer: false, routes: {
    "GET /nod/api/requests/20": [200, theirs({ state: "approved", approved_cents: 43000, approval_ends: at(3 * D) })],
  } });
  t.after(page.stop);
  await page.click("take back your yes");
  assert.equal(page.callsTo("POST /nod/api/requests/20/reopen").length, 0);
});

test("a request that has waited a while can be nudged", async (t) => {
  let r = req({ nudge_after: at(-H), events: [event("nudged", {})] });
  const page = await boot({ routes: {
    "GET /nod/api/home": [200, home({ mine: [r, req({ id: 11, title: "Socks", nudge_after: at(H) })] })],
    "GET /nod/api/requests/10": () => [200, r],
    "POST /nod/api/requests/10/nudge": () => {
      r = req({ nudge_after: at(48 * H) });
      return [200, r];
    },
  } });
  t.after(page.stop);
  assert.equal(page.text('.tag-wrap[data-id="10"]'), "Mechanical keyboard asked 2 hours ago $180 nudge Alex edit");
  assert.equal(page.text('.tag-wrap[data-id="11"]'), "Socks asked 2 hours ago $180 edit");
  await page.click("nudge Alex", '.tag-wrap[data-id="10"]');
  assert.equal(page.callsTo("POST /nod/api/requests/10/nudge").length, 1);
  assert.equal(page.toast(), "Nudged Alex.");
  assert.equal(page.path(), "/nod");
  // and from its page
  r = req({ nudge_after: at(-H), events: [event("nudged", {})] });
  await page.click(page.q('.tag-wrap[data-id="10"] a'));
  assert.match(page.text(".history"), /You sent a nudge/);
  await page.click("nudge Alex");
  assert.equal(page.callsTo("POST /nod/api/requests/10/nudge").length, 2);
  assert.equal(page.toast(), "Nudged Alex.");
  assert.doesNotMatch(page.text(".card"), /nudge/, "not again for a while");
});

test("more time to buy is asked for", async (t) => {
  const r = req({ state: "approved", approved_cents: 18000, approval_ends: at(D), can_ask_time: true });
  const asked = { ...r, can_ask_time: false, time_asked: true, events: [{ kind: "ask_time", by_id: 1, by: "James", at: at(0), data: {} }] };
  const page = await boot({ path: "/nod/r/10", routes: {
    "GET /nod/api/requests/10": [200, r],
    "GET /nod/api/home": [200, home({ mine: [asked], ended: [req({ id: 11, title: "Lamp", state: "expired", ended_at: at(-D), time_asked: true })] })],
    "POST /nod/api/requests/10/ask-time": () => {
      page.route("GET /nod/api/requests/10", [200, asked]);
      return [200, asked];
    },
  } });
  t.after(page.stop);
  assert.equal(page.doc.title, "Mechanical keyboard - nod");
  await page.click("ask for more time");
  assert.equal(page.toast(), "Asked Alex for more time.");
  assert.throws(() => page.button("ask for more time"));
  assert.match(page.text(".card"), /You asked for more time to buy it\./);
  assert.match(page.text(".history"), /^You asked for more time/);
  await page.app.go("/nod");
  assert.match(page.text(), /1 day left to buy at keychron\.com, more time asked for/);
  assert.match(page.text(), /Lamp approval ended Dec 15, more time asked for/);
});

test("the approver gives more time, even once the approval ended", async (t) => {
  const r = theirs({ state: "expired", ended_at: at(-D), approved_cents: 43000, time_asked: true, can_give_time: true });
  const given = theirs({ state: "approved", approved_cents: 43000, approval_ends: at(14 * D), can_give_time: true,
    events: [{ kind: "give_time", by_id: 1, by: "James", at: at(0), data: { days: 14 } }] });
  const page = await boot({ path: "/nod/r/20", routes: {
    "GET /nod/api/requests/20": [200, r],
    "POST /nod/api/requests/20/give-time": () => {
      page.route("GET /nod/api/requests/20", [200, given]);
      return [200, given];
    },
  } });
  t.after(page.stop);
  assert.match(page.text(".card"), /Alex asked for more time to buy it\./);
  assert.equal(page.q(".back").getAttribute("href"), "/nod/decide");
  assert.match(page.button("give more time").className, /yes/);
  await page.click("give more time");
  assert.equal(page.toast(), "Alex has until Dec 30 to buy it.");
  assert.match(page.text(".history"), /^You gave it another 14 days/);
  // it can be given without being asked for, but isn't pressed for
  assert.doesNotMatch(page.button("give more time").className, /yes/);
});

test("opening a request clears its notifications from the device", async (t) => {
  const push = fakePush();
  push.notify("/nod/r/10");
  push.notify("/nod/r/11");
  push.notify("/nod/r/10");
  const page = await boot({ path: "/nod/r/10", push, routes: { "GET /nod/api/requests/10": [200, req()] } });
  t.after(page.stop);
  assert.deepEqual(push.notes.map((n) => n.data.url), ["/nod/r/11"]);
});

test("worth it? waits a month after buying", async (t) => {
  const page = await boot({ path: "/nod/r/10", routes: { "GET /nod/api/requests/10": [200, req({ state: "bought", actual_cents: 18000, bought_at: at(-29 * D) })] } });
  t.after(page.stop);
  assert.doesNotMatch(page.text(), /Worth it/);
});

test("a request already asked again links forward and offers nothing", async (t) => {
  const page = await boot({ path: "/nod/r/10", routes: { "GET /nod/api/requests/10": [200, req({ state: "refused", next_id: 11 })] } });
  t.after(page.stop);
  assert.equal(page.button("asked again").getAttribute("href"), "/nod/r/11");
  assert.equal(page.q(".card .choices"), null);
});

test("the partner decides from the request page and comes back to it", async (t) => {
  const r = theirs({ state: "waiting" });
  const page = await boot({ path: "/nod/r/20", routes: {
    "GET /nod/api/requests/20": [200, r],
    "POST /nod/api/requests/20/decide": [200, { ...r, state: "refused" }],
  } });
  t.after(page.stop);
  assert.match(page.text(".card"), /Alex asked/);
  assert.equal(page.q(".back").getAttribute("href"), "/nod/decide");
  await page.click("no", ".card .three");
  await page.click("say no");
  assert.equal(page.callsTo("GET /nod/api/requests/20").length, 2);
});

test("the partner's cooling request offers no and skip the wait", async (t) => {
  const r = theirs({ state: "cooling", decide_after: at(D) });
  const page = await boot({ path: "/nod/r/20", routes: { "GET /nod/api/requests/20": [200, r] } });
  t.after(page.stop);
  assert.ok(page.button("skip the wait"));
  assert.ok(page.button("no"));
});

test("the partner marks an ended request as a gift, and unmarks it", async (t) => {
  let r = theirs({ state: "refused", gift: false });
  const page = await boot({ path: "/nod/r/20", routes: {
    "GET /nod/api/requests/20": () => [200, r],
    "POST /nod/api/requests/20/gift": (body) => {
      r = { ...r, gift: body.gift };
      return [200, r];
    },
  } });
  t.after(page.stop);
  const b = page.q(".gift");
  assert.equal(b.getAttribute("aria-pressed"), "false");
  assert.equal(b.textContent, "mark as a gift");
  await page.click(b);
  assert.deepEqual(page.last("POST /nod/api/requests/20/gift").body, { gift: true });
  assert.equal(page.toast(), "Marked. Alex won't see this.");
  assert.equal(page.q(".gift").textContent, "got it as a gift");
  await page.click(page.q(".gift"));
  assert.deepEqual(page.last("POST /nod/api/requests/20/gift").body, { gift: false });
  assert.equal(page.toast(), "Unmarked.");
});

test("worth it? on a bought request takes a note", async (t) => {
  const r = req({ state: "bought", actual_cents: 18000, bought_at: at(-31 * D) });
  const page = await boot({ path: "/nod/r/10", routes: {
    "GET /nod/api/requests/10": [200, r],
    "POST /nod/api/requests/10/worth": [200, r],
  } });
  t.after(page.stop);
  const save = page.button("save", ".worth-pick");
  assert.equal(save.disabled, true);
  await page.click("3", ".worth-pick");
  assert.equal(save.disabled, false);
  assert.deepEqual(page.qa(".stars [aria-pressed]").map((b) => b.getAttribute("aria-pressed")), ["true", "true", "true", "false", "false"]);
  page.q(".worth-pick .note").value = "too loud";
  await page.click(save);
  assert.deepEqual(page.last("POST /nod/api/requests/10/worth").body, { rating: 3, note: "too loud" });
  assert.equal(page.toast(), "Saved.");
  await page.click("skip", ".worth-pick");
  assert.equal(page.toast(), "Skipped.");
});

test("a rating is changed, and a skipped one given after all", async (t) => {
  let r = req({ state: "bought", actual_cents: 18000, bought_at: at(-40 * D), worth_rating: 4, worth_note: "dry",
    events: [event("unrated", {})] });
  const page = await boot({ path: "/nod/r/10", routes: {
    "GET /nod/api/requests/10": () => [200, r],
    "POST /nod/api/requests/10/worth": () => [200, r],
  } });
  t.after(page.stop);
  assert.match(page.text(".history"), /You took the rating back/);
  assert.equal(page.text(".worth-line"), "Worth it: 4 of 5. dry rate it again");
  await page.click("rate it again");
  assert.equal(page.qa(".stars [aria-pressed=true]").length, 4);
  assert.equal(page.q(".worth-pick .note").value, "dry");
  assert.throws(() => page.button("skip", ".worth-pick"));
  await page.click("1", ".worth-pick");
  await page.click("save", ".worth-pick");
  assert.deepEqual(page.last("POST /nod/api/requests/10/worth").body, { rating: 1, note: "dry" });
  r = req({ state: "bought", actual_cents: 18000, bought_at: at(-40 * D), worth_dismissed: true });
  await page.app.go("/nod/r/10");
  await page.click("rate it after all");
  assert.equal(page.button("save", ".worth-pick").disabled, true);
  // the partner only reads it
  r = theirs({ id: 10, state: "bought", actual_cents: 18000, bought_at: at(-40 * D), worth_rating: 4 });
  await page.app.go("/nod/r/10");
  assert.equal(page.text(".worth-line"), "Worth it: 4 of 5");
});

test("how often it's used is said on its page, and changed there", async (t) => {
  const had = (extra) => req({ state: "bought", actual_cents: 18000, bought_at: at(-95 * D), worth_rating: 4, ...extra });
  let r = had({ bought_at: at(-89 * D) });
  const page = await boot({ path: "/nod/r/10", routes: {
    "GET /nod/api/requests/10": () => [200, r],
    "POST /nod/api/requests/10/use": () => [200, r],
  } });
  t.after(page.stop);
  const shows = async (next) => {
    r = next;
    await page.app.go("/nod/r/10");
  };
  assert.equal(page.q(".use-pick"), null);
  await shows(had());
  assert.match(page.text(".card"), /You said you'd use it daily\. How often do you\?/);
  await page.click("skip", ".use-pick");
  assert.deepEqual(page.last("POST /nod/api/requests/10/use").body, { dismiss: true });
  assert.equal(page.toast(), "Skipped.");
  await shows(had({ used_dismissed: true }));
  assert.equal(page.q(".use-pick"), null);
  await page.click("say how often you use it");
  await page.click("weekly", ".use-pick");
  assert.deepEqual(page.last("POST /nod/api/requests/10/use").body, { used: "weekly" });
  assert.equal(page.toast(), "Saved.");

  const line = () => page.qa(".worth-line").map((l) => l.textContent).at(-1);
  await shows(had({ used: "weekly", use_cents: 1385, events: [event("used", { used: "never", expected: "daily" }), event("unsaid", {}),
    event("used", { used: "monthly", expected: "daily" }), { ...event("used", { used: "daily", expected: "daily" }), by: "Alex", by_id: 2 }, { ...event("unsaid", {}), by: "Alex", by_id: 2 }] }));
  assert.equal(line(), "Used weekly, not daily. About $13.85 a use.change it");
  assert.match(page.text(".history"), /You never use it(?!,)/);
  assert.match(page.text(".history"), /You use it monthly, not daily/);
  assert.match(page.text(".history"), /You took back how often you use it/);
  assert.match(page.text(".history"), /Alex uses it daily, as expected/);
  assert.match(page.text(".history"), /Alex took back how often they use it/);
  await page.click("change it");
  assert.deepEqual(page.qa(".use-pick [aria-pressed=true]").map((b) => b.textContent), ["weekly"]);
  assert.throws(() => page.button("skip", ".use-pick"));
  await shows(had({ used: "daily", use_cents: 189 }));
  assert.equal(line(), "Used daily, as expected. About $1.89 a use.change it");

  // the partner only reads it
  await shows(theirs({ id: 10, state: "bought", actual_cents: 18000, bought_at: at(-95 * D), used: "never" }));
  assert.equal(line(), "Never used.");
  // nothing is asked of what can't be said to be used, or by an older server
  for (const other of [had({ use: null }), had({ every: "month", renews_on: "2027-01-10", renew_cents: 1500 }), had({ state: "returned" }),
    had({ used: undefined }), theirs({ id: 10, state: "bought", actual_cents: 18000, bought_at: at(-95 * D) })]) {
    await shows(other);
    assert.equal(page.q(".use-pick"), null);
  }
});

test("a comment being written is still there after deciding or leaving", async (t) => {
  const page = await boot({ path: "/nod/r/20", routes: {
    "GET /nod/api/requests/20": [200, theirs()],
    "GET /nod/api/requests/10": [200, req()],
    "POST /nod/api/requests/20/decide": [200, theirs({ state: "parked", parked_until: at(7 * D) })],
    "POST /nod/api/requests/20/comment": [200, theirs()],
  } });
  t.after(page.stop);
  const box = () => page.q("#comment");
  await page.type("#comment", "maybe for your birthday");
  await page.click("not now", ".card");
  await page.click("1 week", ".card");
  assert.equal(box().value, "maybe for your birthday");
  await page.app.go("/nod/r/10");
  assert.equal(box().value, "");
  await page.app.go("/nod/r/20");
  assert.equal(box().value, "maybe for your birthday");
  await page.submit(".reply");
  assert.deepEqual(page.last("POST /nod/api/requests/20/comment").body, { text: "maybe for your birthday" });
  assert.equal(box().value, "");
});

test("comments are sent from the request page", async (t) => {
  const page = await boot({ path: "/nod/r/10", routes: {
    "GET /nod/api/requests/10": [200, req()],
    "POST /nod/api/requests/10/comment": [200, req()],
  } });
  t.after(page.stop);
  await page.submit(".reply");
  assert.equal(page.callsTo("POST /nod/api/requests/10/comment").length, 0);
  page.q(".reply textarea").value = "found it cheaper";
  await page.submit(".reply");
  assert.deepEqual(page.last("POST /nod/api/requests/10/comment").body, { text: "found it cheaper" });
  assert.equal(page.callsTo("GET /nod/api/requests/10").length, 2);
  // enter sends it, and with shift is a new line
  const box = page.q(".reply textarea");
  box.value = "and in blue";
  const enter = async (shiftKey) => {
    const e = new page.w.KeyboardEvent("keydown", { key: "Enter", shiftKey, bubbles: true, cancelable: true });
    box.dispatchEvent(e);
    await flush();
    return e.defaultPrevented;
  };
  assert.equal(await enter(true), false);
  assert.equal(page.callsTo("POST /nod/api/requests/10/comment").length, 1);
  assert.equal(await enter(false), true);
  assert.deepEqual(page.last("POST /nod/api/requests/10/comment").body, { text: "and in blue" });
});

test("a missing request says so", async (t) => {
  const page = await boot({ path: "/nod/r/99", routes: { "GET /nod/api/requests/99": [404, { code: "not_found", message: "no such request" }] } });
  t.after(page.stop);
  assert.match(page.text(), /no such request/);
});
