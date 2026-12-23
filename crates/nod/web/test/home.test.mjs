import { test } from "node:test";
import assert from "node:assert/strict";
import { boot, fakePush, flush, home, req, theirs, at, H, D } from "../helpers.mjs";

const MINE = [
  req({ id: 1, title: "Merino socks", price_cents: 3200, state: "approved", approved_cents: 3200, approval_ends: at(6 * D) }),
  req({ id: 2, title: "Rain shell", price_cents: 20000, state: "approved", approved_cents: 15000, approval_ends: at(2 * H) }),
  req({ id: 3, title: "Kindle Scribe", price_cents: 39900, state: "waiting", asked_at: at(-2 * H) }),
  req({ id: 4, title: "Keyboard", price_cents: 18000, state: "cooling", asked_at: at(-D), decide_after: at(D) }),
  req({ id: 5, title: "Lens", price_cents: 65000, state: "parked", parked_until: "2027-02-01T05:00:00Z" }),
];

test("mine groups open requests by what happens next", async (t) => {
  const page = await boot({ routes: { "GET /nod/api/home": [200, home({ mine: MINE, decide: [theirs()] })] } });
  t.after(page.stop);
  const groups = page.qa(".group h2").map((h) => h.textContent);
  assert.deepEqual(groups, ["Go buy itapproved", "Waiting on Alex", "Sleeping on it", "Laternot now"]);
  const tag = (id) => page.text(`.tag-wrap[data-id="${id}"]`);
  assert.equal(tag(1), "Merino socks 6 days left to buy $32");
  assert.equal(tag(2), "Rain shell 2 h left to buy, up to $150 $150");
  assert.equal(tag(3), "Kindle Scribe asked 2 hours ago $399");
  assert.equal(tag(4), "Keyboard 1 day until Alex can say yes $180");
  assert.equal(tag(5), "Lens back Feb 1, 2027 $650");
  // a cooling tag fills toward the end of its wait
  assert.equal(page.q('.tag-wrap[data-id="4"] .bar span').getAttribute("style"), "width:50.0%");
  assert.equal(page.q('.tag-wrap[data-id="1"] a').getAttribute("href"), "/nod/r/1");
  assert.equal(page.$("decide-count").textContent, "1");
  // nothing to sum up yet
  assert.equal(page.q(".summary"), null);
  assert.equal(page.q(".allow"), null);
  assert.equal(page.button("gift ideas for Alex").getAttribute("href"), "/nod/gifts");
});

test("money not spent and the allowance show on top", async (t) => {
  const page = await boot({ routes: { "GET /nod/api/home": [200, home({ kept_year_cents: 124000,
    allowance: { cents: 20000, spent_cents: 8500, month: "December" } })] } });
  t.after(page.stop);
  assert.equal(page.text(".unspent"), "$1,240 asked for but not spent this year.");
  assert.equal(page.text(".allow"), "December $85 of $200");
  assert.equal(page.q(".allow-bar span").getAttribute("style"), "width:42.5%");
  assert.equal(page.q(".allow-bar span").className, "");
  assert.match(page.text(), /Nothing open/);
});

test("going over the allowance turns the bar and caps it", async (t) => {
  const page = await boot({ routes: { "GET /nod/api/home": [200, home({ allowance: { cents: 10000, spent_cents: 25000, month: "December" } })] } });
  t.after(page.stop);
  assert.equal(page.q(".allow-bar span").className, "over");
  assert.equal(page.q(".allow-bar span").getAttribute("style"), "width:100.0%");
});

test("worth it? is answered with a tap, or skipped", async (t) => {
  const due = req({ id: 7, title: "Rain shell", state: "bought", actual_cents: 18900, bought_at: "2026-11-14T17:00:00Z" });
  const page = await boot({ routes: {
    "GET /nod/api/home": [200, home({ worth_due: [due] })],
    "POST /nod/api/requests/7/worth": [200, due],
  } });
  t.after(page.stop);
  assert.match(page.text(".worth"), /Rain shell, bought Nov 14 for \$189. Worth it\?/);
  await page.click("4", ".worth");
  assert.deepEqual(page.last("POST /nod/api/requests/7/worth").body, { rating: 4 });
  assert.equal(page.toast(), "Saved: Rain shell, 4 of 5.");
  await page.click("skip", ".worth");
  assert.deepEqual(page.last("POST /nod/api/requests/7/worth").body, { dismiss: true });
  assert.equal(page.toast(), "Skipped.");
});

test("links change the page without a reload, and back returns", async (t) => {
  const page = await boot({ routes: { "GET /nod/api/home": [200, home({ mine: MINE })], "GET /nod/api/requests/3": [200, req({ id: 3 })] } });
  t.after(page.stop);
  await page.click(page.q('.tag-wrap[data-id="3"] a'));
  assert.equal(page.path(), "/nod/r/3");
  assert.equal(page.q(".tab[aria-current]"), null);
  page.w.history.back();
  await new Promise((r) => setTimeout(r, 20));
  await flush();
  assert.equal(page.path(), "/nod");
  assert.ok(page.q('.tag-wrap[data-id="3"]'));
});

test("a click with a modifier is left to the browser", async (t) => {
  const page = await boot({ routes: { "GET /nod/api/home": [200, home({ mine: MINE })] } });
  t.after(page.stop);
  const a = page.q('.tag-wrap[data-id="3"] a');
  const e = new page.w.MouseEvent("click", { bubbles: true, cancelable: true, ctrlKey: true });
  a.addEventListener("click", (ev) => ev.preventDefault());
  a.dispatchEvent(e);
  await flush();
  assert.equal(page.path(), "/nod");
});

test("the decide tab lists the partner's waiting requests as cards", async (t) => {
  const page = await boot({ path: "/nod/decide", routes: { "GET /nod/api/home": [200, home({
    decide: [theirs({ why: "Bread every week.\nThe old one died.", replaces: "the old mixer", use: "weekly", checked: "no",
      link: "https://www.kitchenaid.com/mixer", asked_at: at(-3 * D) })],
    partner_allowance: { cents: 15000, spent_cents: 6000, month: "December" },
  })] } });
  t.after(page.stop);
  assert.equal(page.q(".tab[aria-current]").dataset.tab, "decide");
  const card = page.text(".card");
  assert.match(card, /^\$430 Stand mixer home, asked 3 days ago, kitchenaid.com/);
  assert.match(card, /why now Bread every week. The old one died. replaces the old mixer use weekly used or borrowed no/);
  assert.match(card, /Alex in December: \$60 of \$150. With this: \$490/);
  assert.equal(page.q(".money .over").textContent, "$490");
  const link = page.q(".card .sub a");
  assert.equal(link.getAttribute("target"), "_blank");
  assert.equal(link.getAttribute("rel"), "noopener noreferrer");
});

test("nothing to decide says so", async (t) => {
  const page = await boot({ path: "/nod/decide" });
  t.after(page.stop);
  assert.equal(page.text(), "Nothing to decide.");
  assert.equal(page.$("decide-count").textContent, "");
});

test("yes approves and says until when", async (t) => {
  const r = theirs();
  const page = await boot({ path: "/nod/decide", routes: {
    "GET /nod/api/home": [200, home({ decide: [r] })],
    "POST /nod/api/requests/20/decide": [200, { ...r, state: "approved", approval_ends: "2026-12-30T18:00:00Z" }],
  } });
  t.after(page.stop);
  await page.click("yes", ".card");
  assert.deepEqual(page.last("POST /nod/api/requests/20/decide").body, { decision: "yes", price_cents: 43000 });
  assert.equal(page.toast(), "Approved. Alex has until Dec 30 to buy it.");
  assert.equal(page.callsTo("GET /nod/api/home").length, 2);
});

test("the nod plays before the card leaves when motion is allowed", async (t) => {
  const r = theirs();
  const page = await boot({ path: "/nod/decide", reducedMotion: false, routes: {
    "GET /nod/api/home": [200, home({ decide: [r] })],
    "POST /nod/api/requests/20/decide": [200, { ...r, state: "approved", approval_ends: at(14 * D) }],
  } });
  t.after(page.stop);
  page.button("yes", ".card").click();
  await flush();
  assert.ok(page.q(".card-wrap").classList.contains("nodding"));
  assert.ok(page.q(".card-wrap").hasAttribute("inert"), "a decided card takes no more taps");
  assert.equal(page.callsTo("GET /nod/api/home").length, 1);
  await new Promise((res) => setTimeout(res, 950));
  await flush();
  assert.equal(page.callsTo("GET /nod/api/home").length, 2);
});

test("yes, up to takes an amount and a note", async (t) => {
  const r = theirs();
  const page = await boot({ path: "/nod/decide", routes: {
    "GET /nod/api/home": [200, home({ decide: [r] })],
    "POST /nod/api/requests/20/decide": [200, { ...r, approval_ends: "2026-12-30T18:00:00Z" }],
  } });
  t.after(page.stop);
  await page.click("yes, up to...", ".card");
  const drawer = page.q('[data-drawer="up_to"]');
  assert.equal(drawer.hidden, false);
  assert.equal(page.doc.activeElement, drawer.querySelector("input"));
  assert.equal(drawer.querySelector("input").value, "430");
  // opening another drawer closes this one, and the same button closes it
  await page.click("no", ".card .three");
  assert.equal(drawer.hidden, true);
  await page.click("no", ".card .three");
  assert.equal(page.q('[data-drawer="no"]').hidden, true);
  await page.click("yes, up to...", ".card");
  drawer.querySelector("input").value = "lots";
  await page.click("approve", drawer);
  assert.equal(page.toast(), "Type an amount, like 150 or 149.99.");
  assert.equal(page.callsTo("POST /nod/api/requests/20/decide").length, 0);
  drawer.querySelector("input").value = "350";
  drawer.querySelector(".note").value = "the smaller bowl";
  await page.click("approve", drawer);
  assert.deepEqual(page.last("POST /nod/api/requests/20/decide").body, { decision: "up_to", amount_cents: 35000, note: "the smaller bowl", price_cents: 43000 });
  assert.equal(page.toast(), "Approved up to $350. Alex has until Dec 30 to buy it.");
});

test("not now parks for a set time or until a date", async (t) => {
  const r = theirs();
  const page = await boot({ path: "/nod/decide", routes: {
    "GET /nod/api/home": [200, home({ decide: [r] })],
    "POST /nod/api/requests/20/decide": [200, { ...r, state: "parked", parked_until: "2027-01-15T05:00:00Z" }],
  } });
  t.after(page.stop);
  await page.click("not now", ".card");
  const drawer = page.q('[data-drawer="later"]');
  await page.click("1 month", drawer);
  assert.deepEqual(page.last("POST /nod/api/requests/20/decide").body, { decision: "later", days: 30, note: "" });
  assert.equal(page.toast(), "Not now. It comes back Jan 15, 2027.");
  await page.click("not now", ".card");
  await page.click("on this date", page.q('[data-drawer="later"]'));
  assert.equal(page.toast(), "Pick a date first.");
  // from tomorrow to a year out, as the server allows
  assert.equal(page.q('[data-drawer="later"] input[type=date]').min, "2026-12-17");
  assert.equal(page.q('[data-drawer="later"] input[type=date]').max, "2027-12-16");
  page.q('[data-drawer="later"] input[type=date]').value = "2027-03-01";
  await page.click("on this date", page.q('[data-drawer="later"]'));
  assert.deepEqual(page.last("POST /nod/api/requests/20/decide").body, { decision: "later", until: "2027-03-01", note: "" });
});

test("no sends a note", async (t) => {
  const r = theirs();
  const page = await boot({ path: "/nod/decide", routes: {
    "GET /nod/api/home": [200, home({ decide: [r] })],
    "POST /nod/api/requests/20/decide": [200, { ...r, state: "refused" }],
  } });
  t.after(page.stop);
  await page.click("no", ".card .three");
  page.q('[data-drawer="no"] .note').value = "after the holidays";
  await page.click("say no");
  assert.deepEqual(page.last("POST /nod/api/requests/20/decide").body, { decision: "no", note: "after the holidays" });
  assert.equal(page.toast(), "Said no. Alex will see your note.");
});

test("ask sends a question as a comment and keeps the card", async (t) => {
  const r = theirs();
  const page = await boot({ path: "/nod/decide", routes: {
    "GET /nod/api/home": [200, home({ decide: [r] })],
    "POST /nod/api/requests/20/comment": [200, r],
  } });
  t.after(page.stop);
  await page.click("ask", ".card .three");
  await page.click("send question");
  assert.equal(page.toast(), "Type a question first.");
  page.q('[data-drawer="ask"] .note').value = "Does it fit under the cabinet?";
  await page.click("send question");
  assert.deepEqual(page.last("POST /nod/api/requests/20/comment").body, { text: "Does it fit under the cabinet?" });
  assert.equal(page.toast(), "Question sent. It stays here until you decide.");
});

test("a failed decision says why and keeps the card", async (t) => {
  const r = theirs();
  const page = await boot({ path: "/nod/decide", routes: {
    "GET /nod/api/home": [200, home({ decide: [r] })],
    "POST /nod/api/requests/20/decide": [409, { code: "conflict", message: "this request was withdrawn" }],
  } });
  t.after(page.stop);
  await page.click("yes", ".card");
  assert.equal(page.toast(), "this request was withdrawn");
  assert.equal(page.button("yes", ".card").disabled, false);
});

test("a price edited under the approver is shown before they can say yes", async (t) => {
  const r = theirs();
  const page = await boot({ path: "/nod/decide", routes: {
    "GET /nod/api/home": [200, home({ decide: [r] })],
    "POST /nod/api/requests/20/decide": () => {
      page.route("GET /nod/api/home", [200, home({ decide: [{ ...r, price_cents: 49000 }] })]);
      return [409, { code: "changed", message: "the price is $490 now, look again" }];
    },
  } });
  t.after(page.stop);
  await page.click("yes", ".card");
  assert.equal(page.toast(), "the price is $490 now, look again");
  assert.match(page.text(".card"), /^\$490 Stand mixer/);
});

test("a decision can be undone from its message", async (t) => {
  const r = theirs();
  const push = fakePush();
  push.notify("/nod/r/20");
  const page = await boot({ path: "/nod/decide", push, routes: {
    "GET /nod/api/home": [200, home({ decide: [r] })],
    "POST /nod/api/requests/20/decide": () => {
      page.route("GET /nod/api/home", [200, home({ decided: [theirs({ state: "approved", approved_cents: 43000, approval_ends: at(14 * D) })] })]);
      return [200, { ...r, state: "approved", approval_ends: at(14 * D) }];
    },
    "POST /nod/api/requests/20/reopen": () => {
      page.route("GET /nod/api/home", [200, home({ decide: [r] })]);
      return [200, r];
    },
  } });
  t.after(page.stop);
  await page.click("yes", ".card");
  assert.deepEqual(push.notes, [], "its notification is done with");
  assert.match(page.text(), /You decided open one to change your mind Stand mixer yes, 14 days left to buy \$430/);
  await page.click("undo", "#toast");
  assert.equal(page.callsTo("POST /nod/api/requests/20/reopen").length, 1);
  assert.equal(page.toast(), "Taken back.");
  assert.equal(page.q("#toast button"), null);
  assert.ok(page.button("yes", ".card"));
});

test("what was decided lately says how", async (t) => {
  const page = await boot({ path: "/nod/decide", routes: { "GET /nod/api/home": [200, home({ decided: [
    theirs({ id: 21, title: "Lens", state: "parked", parked_until: "2027-02-01T05:00:00Z" }),
    theirs({ id: 22, title: "Drone", state: "refused", ended_at: "2026-12-14T17:00:00Z" }),
  ] })] } });
  t.after(page.stop);
  assert.match(page.text(), /Lens not now, back Feb 1, 2027 \$430 Drone no, Dec 14 \$430/);
  // a server a deploy hasn't reached yet doesn't say
  page.route("GET /nod/api/home", [200, { ...home(), decided: undefined }]);
  await page.app.refresh();
  assert.equal(page.text(), "Nothing to decide.");
});

test("enter sends a drawer's answer", async (t) => {
  const r = theirs();
  const page = await boot({ path: "/nod/decide", routes: {
    "GET /nod/api/home": [200, home({ decide: [r] })],
    "POST /nod/api/requests/20/comment": [200, r],
    "POST /nod/api/requests/20/decide": [200, { ...r, state: "refused" }],
  } });
  t.after(page.stop);
  const key = async (sel, k) => {
    page.q(sel).dispatchEvent(new page.w.KeyboardEvent("keydown", { key: k, bubbles: true, cancelable: true }));
    await flush();
  };
  await page.click("ask", ".card .three");
  page.q('[data-drawer="ask"] .note').value = "Which color?";
  await key('[data-drawer="ask"] .note', "a");
  assert.equal(page.callsTo("POST /nod/api/requests/20/comment").length, 0);
  await key('[data-drawer="ask"] .note', "Enter");
  assert.deepEqual(page.last("POST /nod/api/requests/20/comment").body, { text: "Which color?" });
  await page.click("no", ".card .three");
  await key('[data-drawer="no"] .note', "Enter");
  assert.equal(page.last("POST /nod/api/requests/20/decide").body.decision, "no");
});

test("the partner's cooling requests can be refused or let through", async (t) => {
  const r = theirs({ state: "cooling", asked_at: at(-D), decide_after: at(2 * D) });
  const page = await boot({ path: "/nod/decide", routes: {
    "GET /nod/api/home": [200, home({ sleeping: [r] })],
    "POST /nod/api/requests/20/decide": [200, r],
    "POST /nod/api/requests/20/skip-wait": [200, r],
  } });
  t.after(page.stop);
  assert.match(page.text(), /Alex is sleeping on Stand mixer 2 days until you can say yes \$430/);
  await page.click("skip the wait");
  assert.equal(page.callsTo("POST /nod/api/requests/20/skip-wait").length, 1);
  assert.equal(page.toast(), "Stand mixer is ready to decide.");
  // one tap opens the drawer, and refuses nothing
  await page.click("no", ".tag .actions");
  assert.equal(page.callsTo("POST /nod/api/requests/20/decide").length, 0);
  await page.click("say no");
  assert.deepEqual(page.last("POST /nod/api/requests/20/decide").body, { decision: "no", note: "" });
  assert.equal(page.toast(), "Said no to Stand mixer.");
});

test("a failed load offers to try again", async (t) => {
  let fail = true;
  const page = await boot({ routes: { "GET /nod/api/home": () => (fail ? [500, { message: "database error" }] : [200, home()]) } });
  t.after(page.stop);
  assert.match(page.text(), /^database error try again$/);
  fail = false;
  await page.click("try again");
  assert.match(page.text(), /Nothing open/);
});

test("no connection says so", async (t) => {
  const page = await boot({ routes: { "GET /nod/api/home": "offline" } });
  t.after(page.stop);
  assert.match(page.text(), /can't reach nod/);
});

test("a response without json still fails plainly", async (t) => {
  const page = await boot({ routes: { "GET /nod/api/home": [502, undefined] } });
  t.after(page.stop);
  assert.match(page.text(), /something went wrong \(502\)/);
});

test("the home tabs refresh while untouched", async (t) => {
  const page = await boot();
  t.after(page.stop);
  page.app.refresh();
  await flush();
  assert.equal(page.callsTo("GET /nod/api/home").length, 2);
  // not while typing
  const i = page.doc.createElement("input");
  page.$("view").append(i);
  i.focus();
  page.app.refresh();
  await flush();
  assert.equal(page.callsTo("GET /nod/api/home").length, 2);
  // not on other pages
  await page.app.go("/nod/settings");
  const before = page.callsTo("GET /nod/api/home").length;
  page.app.refresh();
  await flush();
  assert.equal(page.callsTo("GET /nod/api/home").length, before);
  // not while hidden
  await page.app.go("/nod");
  Object.defineProperty(page.doc, "visibilityState", { value: "hidden", configurable: true });
  page.app.refresh();
  await flush();
  assert.equal(page.callsTo("GET /nod/api/home").length, before + 1);
});

test("a refresh keeps the page when the server can't be reached", async (t) => {
  const page = await boot({ routes: { "GET /nod/api/home": [200, home({ mine: MINE })] } });
  t.after(page.stop);
  const before = page.text();
  page.route("GET /nod/api/home", "offline");
  await page.app.refresh();
  assert.equal(page.text(), before);
  // but a lost session still signs out
  page.route("GET /nod/api/home", [401, { code: "unauthorized", message: "sign in first" }]);
  await page.app.refresh();
  assert.ok(page.$("signin-form"));
});

test("only a new page starts at the top", async (t) => {
  const page = await boot();
  t.after(page.stop);
  const start = page.scrolls.length;
  await page.app.refresh();
  assert.equal(page.scrolls.length, start);
  await page.app.go("/nod/decide");
  assert.equal(page.scrolls.length, start + 1);
  assert.equal(page.doc.title, "to decide - nod");
  await page.app.go("/nod");
  assert.equal(page.doc.title, "nod");
  // opening the page already open adds nothing to go back through
  const depth = page.w.history.length;
  await page.app.go("/nod");
  assert.equal(page.w.history.length, depth);
  assert.equal(page.scrolls.length, start + 3);
});

test("a request's page refreshes too, but not over a comment being written", async (t) => {
  const page = await boot({ path: "/nod/r/20", routes: { "GET /nod/api/requests/20": [200, theirs({ to_decide: 2 })] } });
  t.after(page.stop);
  assert.equal(page.$("decide-count").textContent, "2");
  await page.app.refresh();
  assert.equal(page.callsTo("GET /nod/api/requests/20").length, 2);
  page.$("comment").value = "half a tho";
  await page.app.refresh();
  assert.equal(page.callsTo("GET /nod/api/requests/20").length, 2);
});

test("a refresh gives way to a drawer opened while it loaded", async (t) => {
  const answer = [200, home({ decide: [theirs()] })];
  const page = await boot({ path: "/nod/decide", routes: { "GET /nod/api/home": answer } });
  t.after(page.stop);
  let release;
  page.route("GET /nod/api/home", () => new Promise((r) => (release = r)));
  const refreshed = page.app.refresh();
  await flush();
  await page.click("no", ".card .three");
  page.q('[data-drawer="no"] .note').value = "half a tho";
  release(answer);
  await refreshed;
  assert.equal(page.q('[data-drawer="no"]').hidden, false);
  assert.equal(page.q('[data-drawer="no"] .note').value, "half a tho");
  // what they do next still redraws the page
  page.route("GET /nod/api/home", [200, home()]);
  page.route("POST /nod/api/requests/20/decide", [200, theirs({ state: "refused" })]);
  await page.click("say no");
  assert.match(page.text(), /Nothing to decide/);
});

test("an open drawer holds off the refresh", async (t) => {
  const page = await boot({ path: "/nod/decide", routes: { "GET /nod/api/home": [200, home({ decide: [theirs()] })] } });
  t.after(page.stop);
  await page.click("not now", ".card");
  page.doc.activeElement.blur();
  page.app.refresh();
  await flush();
  assert.equal(page.callsTo("GET /nod/api/home").length, 1);
});

test("a slow page that was left is not drawn", async (t) => {
  let release;
  const page = await boot({ routes: { "GET /nod/api/requests/9": () => new Promise((r) => (release = r)), "GET /nod/api/requests/8": [200, req({ id: 8, title: "Second" })] } });
  t.after(page.stop);
  page.app.go("/nod/r/9");
  await flush();
  await page.app.go("/nod/r/8");
  release([200, req({ id: 9, title: "First" })]);
  await flush();
  assert.match(page.text(), /Second/);
  assert.doesNotMatch(page.text(), /First/);
});
