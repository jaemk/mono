import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { boot, fakePush, flush, home, req, theirs, at, H, D, JAMES } from "../helpers.mjs";

const MINE = [
  req({ id: 1, title: "Merino socks", price_cents: 3200, state: "approved", approved_cents: 3200, approval_ends: at(6 * D) }),
  req({ id: 2, title: "Rain shell", price_cents: 20000, state: "approved", approved_cents: 15000, approval_ends: at(2 * H), link: null }),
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
  assert.equal(page.q(".said"), null);
  assert.equal(tag(1), "Merino socks 6 days left to buy at keychron.com $32 open the shopI bought it");
  assert.equal(tag(2), "Rain shell 2 h left to buy, up to $150 $150 I bought it");
  assert.equal(tag(3), "Kindle Scribe asked 2 hours ago $399 edit");
  assert.equal(tag(4), "Keyboard 1 day until Alex can say yes $180 edit");
  assert.equal(tag(5), "Lens back Feb 1, 2027 $650 edit");
  // a cooling tag fills toward the end of its wait
  assert.equal(page.q('.tag-wrap[data-id="4"] .bar span').style.width, "50%");
  assert.equal(page.q('.tag-wrap[data-id="1"] a').getAttribute("href"), "/nod/r/1");
  assert.equal(page.$("decide-count").textContent, "1");
  // nothing to sum up yet
  assert.equal(page.q(".summary"), null);
  assert.equal(page.q(".allow"), null);
});

test("the bar goes everywhere and marks where they are", async (t) => {
  const page = await boot({ routes: {
    "GET /nod/api/home": [200, home({ decide: [theirs()] })],
    "GET /nod/api/requests/20": [200, theirs()],
    "GET /nod/api/gifts": [200, { requests: [] }],
    "GET /nod/api/history?who=me": [200, { requests: [], small_buys: [] }],
    "GET /nod/api/history?who=partner": [200, { requests: [], small_buys: [] }],
  } });
  t.after(page.stop);
  const marked = () => page.qa("#tabs [aria-current]").map((a) => [a.dataset.tab, a.getAttribute("aria-current")]);
  assert.deepEqual(page.qa("#tabs a").map((a) => a.textContent), ["mine", "decide1", "ask", "history", "more"]);
  assert.deepEqual(marked(), [["mine", "page"]]);
  for (const [tab, path] of [["decide", "/nod/decide"], ["ask", "/nod/ask"], ["history", "/nod/history"], ["more", "/nod/more"]]) {
    await page.click(page.q(`#tabs [data-tab="${tab}"]`));
    assert.equal(page.path(), path);
    assert.deepEqual(marked(), [[tab, "page"]]);
    // nothing in the bar is under another page
    if (tab === "history") {
      assert.equal(page.text("h1"), "History");
      assert.equal(page.q(".back"), null);
      await page.click("Alex's", ".sub-tabs");
      assert.deepEqual(marked(), [["history", "page"]]);
    }
  }
  assert.equal(page.doc.title, "more - nod");
  assert.deepEqual(page.qa("#view a").map((a) => a.getAttribute("href")),
    ["/nod/wants", "/nod/bought", "/nod/stats", "/nod/gifts", "/nod/goal", "/nod/no-buy", "/nod/settings", "/nod/account"]);
  assert.match(page.text(), /Gift ideas for Alex what Alex wants, or asked for and didn't buy .*Account James's password, devices, and agents$/);
  // a page under more is marked as there, and a request's page nowhere
  await page.click(page.q('#view [href="/nod/gifts"]'));
  assert.deepEqual(marked(), [["more", "true"]]);
  assert.equal(page.q(".back").getAttribute("href"), "/nod/more");
  await page.app.go("/nod/r/20");
  assert.deepEqual(marked(), []);
});

test("the bar has a column for each page, and no second row", async (t) => {
  const page = await boot({ routes: { "GET /nod/api/home": [200, home()] } });
  t.after(page.stop);
  const css = readFileSync(new URL("../../assets/static/app.css", import.meta.url), "utf8");
  const [, bar] = css.match(/^\.bar-nav \{([^}]*)\}/m);
  const [, columns] = bar.match(/grid-template-columns: ([^;]*);/);
  assert.equal(columns.match(/minmax\(/g).length, page.qa("#tabs a").length);
  assert.match(bar, /grid-auto-flow: column;/);
});

test("a tag with buttons opens from its title, and its buttons do their own thing", async (t) => {
  const no = req({ id: 6, title: "Drone", state: "refused", ended_at: at(-D) });
  const page = await boot({ routes: { "GET /nod/api/home": [200, home({ mine: MINE, ended: [no] })], "GET /nod/api/requests/1": [200, MINE[0]] } });
  t.after(page.stop);
  const tag = page.q('.tag-wrap[data-id="1"] .tag');
  // no button is inside a link
  assert.equal(tag.tagName, "DIV");
  assert.equal(page.qa("a a, a button").length, 0);
  const shop = page.button("open the shop", tag);
  assert.match(shop.getAttribute("href"), /^https:\/\/(www\.)?keychron\.com/);
  assert.equal(shop.getAttribute("target"), "_blank");
  assert.equal(shop.getAttribute("rel"), "noopener noreferrer");
  assert.ok(!shop.hasAttribute("data-nav"));
  // one without a link to buy it at has no shop button
  assert.throws(() => page.button("open the shop", '.tag-wrap[data-id="2"]'));
  // and one without buttons is a link itself
  assert.equal(page.q('.tag-wrap[data-id="6"] .tag').tagName, "A");
  await page.click(tag.querySelector(".title a"));
  assert.equal(page.path(), "/nod/r/1");
  assert.equal(page.q('[data-drawer="bought"]').hidden, true);
});

test("money not spent and the allowance show on top", async (t) => {
  const page = await boot({ routes: { "GET /nod/api/home": [200, home({ kept_year_cents: 124000,
    allowance: { cents: 20000, spent_cents: 8500, month: "December" } })] } });
  t.after(page.stop);
  assert.equal(page.text(".unspent"), "$1,240 asked for but not spent this year.");
  assert.equal(page.text(".allow"), "December $85 of $200");
  assert.equal(page.q(".allow-bar span").style.width, "42.5%");
  assert.equal(page.q(".allow-bar span").className, "");
  assert.match(page.text(), /Nothing open/);
});

test("going over the allowance turns the bar and caps it", async (t) => {
  const page = await boot({ routes: { "GET /nod/api/home": [200, home({ allowance: { cents: 10000, spent_cents: 25000, month: "December" } })] } });
  t.after(page.stop);
  assert.equal(page.q(".allow-bar span").className, "over");
  assert.equal(page.q(".allow-bar span").style.width, "100%");
});

test("what is approved and not bought yet shows on the bars", async (t) => {
  const page = await boot({ routes: { "GET /nod/api/home": [200, home({
    allowance: { cents: 20000, spent_cents: 8000, open_cents: 5000, month: "December" },
    buys: { count: 4, period: "week", bought: 3, open: 2 },
  })] } });
  t.after(page.stop);
  assert.equal(page.text(".summary"), "December $80 of $200, $50 approved This week 3 of 4 purchases, 2 approved");
  const bars = page.qa(".allow-bar span").map((s) => [s.className, s.style.width]);
  // never past the end
  assert.deepEqual(bars, [["", "40%"], ["more", "25%"], ["", "75%"], ["more", "25%"]]);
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
  await page.click("undo", "#toast");
  assert.deepEqual(page.last("POST /nod/api/requests/7/worth").body, { undo: true });
  assert.equal(page.toast(), "Back to rating Rain shell.");
});

test("how often something is used is answered with a tap, or skipped", async (t) => {
  const due = [7, 8].map((id) => req({ id, title: "Thing " + id, state: "bought", actual_cents: 18900, bought_at: "2026-09-10T17:00:00Z", use: "weekly" }));
  const page = await boot({ routes: {
    "GET /nod/api/home": [200, home({ use_due: due })],
    "POST /nod/api/requests/7/use": [200, due[0]],
  } });
  t.after(page.stop);
  assert.equal(page.qa(".worth").length, 1);
  assert.match(page.text(".worth"), /^Thing 7, bought Sep 10 for \$189\. You said you'd use it weekly\. How often do you\? .* 1 more to say after this\.$/);
  assert.deepEqual(page.qa(".use-pick button").map((b) => b.textContent), ["daily", "weekly", "monthly", "rarely", "never", "skip"]);
  await page.click("monthly", ".worth");
  assert.deepEqual(page.last("POST /nod/api/requests/7/use").body, { used: "monthly" });
  assert.equal(page.toast(), "Saved.");
  await page.click("undo", "#toast");
  assert.deepEqual(page.last("POST /nod/api/requests/7/use").body, { undo: true });
  assert.equal(page.toast(), "Back to how often you use Thing 7.");
  await page.click("skip", ".worth");
  assert.deepEqual(page.last("POST /nod/api/requests/7/use").body, { dismiss: true });
  assert.equal(page.toast(), "Skipped.");
  // whether it was worth it comes first
  page.route("GET /nod/api/home", [200, home({ use_due: due.slice(1), worth_due: due.slice(1) })]);
  await page.app.go("/nod");
  assert.equal(page.qa(".worth").length, 1);
  assert.match(page.text(".worth"), /Worth it\?/);
  // a server a deploy hasn't reached yet doesn't say
  page.route("GET /nod/api/home", [200, home({ use_due: undefined })]);
  await page.app.go("/nod");
  assert.equal(page.qa(".worth").length, 0);
});

test("more time is given from the list of what was decided", async (t) => {
  const asked = theirs({ state: "expired", ended_at: at(-D), approved_cents: 43000, time_asked: true, can_give_time: true });
  const page = await boot({ path: "/nod/decide", routes: {
    "GET /nod/api/home": [200, home({ decided: [asked, theirs({ id: 21, state: "approved", approval_ends: at(D), can_give_time: true })] })],
    "POST /nod/api/requests/20/give-time": [200, theirs({ state: "approved", approval_ends: at(14 * D) })],
  } });
  t.after(page.stop);
  // only where it was asked for
  assert.equal(page.qa(".tag .actions").length, 1);
  await page.click("give more time", '.tag-wrap[data-id="20"]');
  assert.equal(page.callsTo("POST /nod/api/requests/20/give-time").length, 1);
  assert.equal(page.toast(), "Alex has until Dec 30 to buy it.");
});

test("worth it? is asked about one purchase at a time", async (t) => {
  const due = [7, 8, 9].map((id) => req({ id, title: "Thing " + id, state: "bought", actual_cents: 18900, bought_at: "2026-11-14T17:00:00Z" }));
  const page = await boot({ routes: {
    "GET /nod/api/home": [200, home({ worth_due: due })],
    "POST /nod/api/requests/7/worth": () => {
      page.route("GET /nod/api/home", [200, home({ worth_due: due.slice(2) })]);
      return [200, due[0]];
    },
  } });
  t.after(page.stop);
  assert.equal(page.qa(".worth").length, 1);
  assert.match(page.text(".worth"), /^Thing 7.* 2 more to rate after this\.$/);
  await page.click("4", ".worth");
  assert.match(page.text(".worth"), /^Thing 9.* skip$/);
});

test("links change the page without a reload, and back returns", async (t) => {
  const page = await boot({ routes: { "GET /nod/api/home": [200, home({ mine: MINE })], "GET /nod/api/requests/3": [200, req({ id: 3 })] } });
  t.after(page.stop);
  await page.click(page.q('.tag-wrap[data-id="3"] a'));
  assert.equal(page.path(), "/nod/r/3");
  assert.equal(page.q("#tabs [aria-current]"), null);
  page.w.history.back();
  await page.wentBack();
  assert.equal(page.path(), "/nod");
  assert.ok(page.q('.tag-wrap[data-id="3"]'));
});

test("going back returns to where a page was left", async (t) => {
  const page = await boot({ routes: {
    "GET /nod/api/home": [200, home({ mine: MINE })],
    "GET /nod/api/history?who=me": [200, { requests: [req({ id: 3, state: "refused", ended_at: at(-D) })], small_buys: [] }],
    "GET /nod/api/requests/3": [200, req({ id: 3, state: "refused" })],
  } });
  t.after(page.stop);
  page.env.scrollY = 900;
  await page.app.go("/nod/history");
  assert.equal(page.env.scrollY, 0);
  page.env.scrollY = 400;
  await page.click(page.q('.tag-wrap[data-id="3"] a'));
  assert.equal(page.env.scrollY, 0);
  // the page's own back goes where they came from, not always home
  await page.click("back");
  await page.wentBack();
  assert.equal(page.path(), "/nod/history");
  assert.equal(page.env.scrollY, 400);
  // one in the bar has no back of its own, but the phone does
  page.w.history.back();
  await page.wentBack();
  assert.equal(page.path(), "/nod");
  assert.equal(page.env.scrollY, 900);
  // going somewhere again starts at the top
  await page.app.go("/nod/history");
  assert.equal(page.env.scrollY, 0);
});

test("back on a page opened straight from a notification goes to its tab", async (t) => {
  const page = await boot({ path: "/nod/r/20", routes: { "GET /nod/api/requests/20": [200, theirs()] } });
  t.after(page.stop);
  await page.click("back");
  assert.equal(page.path(), "/nod/decide");
});

test("the page dims while the next one loads, but not for a refresh", async (t) => {
  const page = await boot();
  t.after(page.stop);
  const busy = () => page.$("view").getAttribute("aria-busy");
  assert.equal(busy(), null);
  let release;
  const slow = () => new Promise((r) => (release = r));
  page.route("GET /nod/api/home", slow);
  const refreshed = page.app.refresh();
  await flush();
  assert.equal(busy(), null);
  release([200, home()]);
  await refreshed;
  const gone = page.app.go("/nod/decide");
  await flush();
  assert.equal(busy(), "true");
  release([200, home()]);
  await gone;
  assert.equal(busy(), null);
});

test("a new page is named and gets the focus, and a refresh leaves it alone (NOD-30)", async (t) => {
  const page = await boot({ routes: {
    "GET /nod/api/home": [200, home({ mine: MINE, decide: [theirs()] })],
    "GET /nod/api/requests/3": [200, MINE[2]],
    "GET /nod/api/requests/404": [404, { code: "not_found", message: "not found" }],
  } });
  t.after(page.stop);
  const view = page.$("view");
  const heading = () => [view.getAttribute("aria-label"), page.qa("#view h1").map((h) => h.textContent)];
  const focused = () => page.doc.activeElement === view;
  // the first is read from its top without it
  assert.equal(focused(), false);
  assert.deepEqual(heading(), ["Mine", ["Mine"]]);
  for (const [path, name] of [["/nod/decide", "To decide"], ["/nod/ask", "Ask"], ["/nod/more", "More"], ["/nod/settings", "Settings"], ["/nod/r/3", "Kindle Scribe"]]) {
    page.doc.activeElement.blur();
    await page.app.go(path);
    assert.deepEqual(heading(), [name, [name]], path);
    assert.ok(focused(), path);
  }
  // one without a heading is still nod's
  await page.app.go("/nod/r/404");
  assert.equal(view.getAttribute("aria-label"), "nod");

  // having it isn't being in the middle of something
  await page.app.go("/nod/decide");
  const asked = page.callsTo("GET /nod/api/home").length;
  page.route("GET /nod/api/home", [200, home({ decide: [theirs({ title: "Bread machine" })] })]);
  await page.app.refresh();
  assert.equal(page.callsTo("GET /nod/api/home").length, asked + 1);
  assert.match(page.text(), /Bread machine/);
  // and what they moved to since stays where they are
  page.q('#tabs [data-tab="ask"]').focus();
  await page.app.refresh();
  assert.equal(page.doc.activeElement, page.q('#tabs [data-tab="ask"]'));
});

test("a request that waited for months says the day it was asked", async (t) => {
  const page = await boot({ routes: { "GET /nod/api/home": [200, home({ mine: [
    req({ id: 3, title: "Kindle Scribe", asked_at: at(-29 * D) }), req({ id: 4, title: "Keyboard", asked_at: at(-43 * D) })] })] } });
  t.after(page.stop);
  assert.match(page.text('.tag-wrap[data-id="3"]'), /asked 29 days ago/);
  assert.match(page.text('.tag-wrap[data-id="4"]'), /asked Nov 3/);
});

test("a price is read as one number", async (t) => {
  const page = await boot({ routes: { "GET /nod/api/home": [200, home({ mine: [req({ id: 3, price_cents: 3250 })] })] } });
  t.after(page.stop);
  const price = page.q('.tag-wrap[data-id="3"] .price');
  assert.deepEqual([price.getAttribute("role"), price.getAttribute("aria-label")], ["img", "$32.50"]);
});

test("what happens soonest comes first in each group", async (t) => {
  const page = await boot({ routes: { "GET /nod/api/home": [200, home({ mine: [...MINE,
    req({ id: 6, title: "Drill", state: "cooling", decide_after: at(H) }),
    req({ id: 7, title: "Boots", state: "waiting", asked_at: at(-3 * D) }),
  ] })] } });
  t.after(page.stop);
  assert.deepEqual(page.qa(".tag-wrap").map((w) => w.dataset.id), ["2", "1", "7", "3", "6", "4", "5"]);
});

test("what the partner said shows on my requests until I answer", async (t) => {
  const page = await boot({ routes: { "GET /nod/api/home": [200, home({ mine: [
    req({ id: 1, title: "Socks", state: "approved", approved_cents: 18000, approval_ends: at(D), said: { mine: false, by: "Alex", text: "get the grey ones" }, comments: 0 }),
    req({ id: 2, title: "Lamp", said: { mine: true, by: "James", text: "It broke." }, comments: 2 }),
  ] })] } });
  t.after(page.stop);
  assert.equal(page.text('.tag-wrap[data-id="1"]'), "Socks 1 day left to buy at keychron.com $180 Alex: get the grey ones open the shopI bought it");
  assert.equal(page.text('.tag-wrap[data-id="2"]'), "Lamp asked 2 hours ago $180 edit");
});

test("what was bought is said from home, straight to what it cost", async (t) => {
  const page = await boot({ routes: {
    "GET /nod/api/home": [200, home({ mine: MINE })],
    "GET /nod/api/requests/1": [200, MINE[0]],
  } });
  t.after(page.stop);
  await page.click("I bought it", '.tag-wrap[data-id="1"]');
  const drawer = () => page.q('[data-drawer="bought"]');
  assert.equal(drawer().hidden, false);
  assert.equal(page.doc.activeElement, drawer().querySelector("input"));
  // drawn again, it's the request's page like any other
  assert.equal(page.path(), "/nod/r/1");
  await page.app.go("/nod/r/1");
  assert.equal(drawer().hidden, true);
});

test("asking for what was bought already just shows it", async (t) => {
  const page = await boot({ path: "/nod/r/1?bought=1", routes: { "GET /nod/api/requests/1": [200, req({ id: 1, state: "bought", actual_cents: 3200, bought_at: at(-H) })] } });
  t.after(page.stop);
  assert.equal(page.path(), "/nod/r/1");
  assert.match(page.text(".state"), /^bought for \$32/);
});

test("the partner's request marked as a gift says so before it's approved", async (t) => {
  let gift = true;
  const page = await boot({ path: "/nod/decide", routes: {
    "GET /nod/api/home": () => [200, home({ decide: [theirs({ gift })], sleeping: [theirs({ id: 21, gift, state: "cooling", decide_after: at(D) })] })],
    "GET /nod/api/requests/20": () => [200, theirs({ gift })],
    "POST /nod/api/requests/20/gift": (body) => {
      gift = body.gift;
      return [200, theirs({ gift })];
    },
  } });
  t.after(page.stop);
  assert.equal(page.text(".card .gift-line"), "You got this for Alex as a gift. unmark");
  assert.equal(page.text(".tag.cooling .gift-line"), "You got this for Alex as a gift. unmark");
  await page.app.go("/nod/r/20");
  assert.equal(page.qa(".gift-line").length, 1);
  await page.click("unmark");
  assert.deepEqual(page.last("POST /nod/api/requests/20/gift").body, { gift: false });
  assert.equal(page.toast(), "Unmarked.");
  assert.equal(page.q(".gift-line"), null);
});

test("a card says how the earlier ask ended", async (t) => {
  const cases = [
    [{ state: "refused", ended_at: "2026-12-10T17:00:00Z" }, "asked for before, and you said no Dec 10"],
    [{ state: "expired", ended_at: "2026-12-10T17:00:00Z" }, "asked for before, and not bought by Dec 10"],
    [{ state: "withdrawn", ended_at: "2026-12-10T17:00:00Z" }, "asked for before"],
  ];
  const page = await boot({ path: "/nod/decide" });
  t.after(page.stop);
  for (const [prior, words] of cases) {
    page.route("GET /nod/api/home", [200, home({ decide: [theirs({ prior_id: 4, prior })] })]);
    await page.app.go("/nod/decide");
    assert.equal(page.button(words).getAttribute("href"), "/nod/r/4");
  }
});

test("the count to decide is on every page", async (t) => {
  const page = await boot({ path: "/nod/ask", me: { ...JAMES, to_decide: 2 } });
  t.after(page.stop);
  assert.equal(page.$("decide-count").textContent, "2");
});

test("a refresh waits for what is being sent", async (t) => {
  let release;
  const page = await boot({ path: "/nod/decide", routes: {
    "GET /nod/api/home": [200, home({ decide: [theirs()] })],
    "POST /nod/api/requests/20/decide": () => new Promise((r) => (release = r)),
  } });
  t.after(page.stop);
  await page.click("yes", ".card");
  page.doc.activeElement.blur();
  await page.app.refresh();
  assert.equal(page.callsTo("GET /nod/api/home").length, 1);
  release([200, theirs({ state: "approved", approval_ends: at(14 * D) })]);
  await flush();
  assert.equal(page.callsTo("GET /nod/api/home").length, 2);
  await page.app.refresh();
  assert.equal(page.callsTo("GET /nod/api/home").length, 3);
});

test("a no and an approval that ran out stay on mine for a week", async (t) => {
  const page = await boot({ routes: { "GET /nod/api/home": [200, home({ ended: [
    req({ id: 1, title: "Drone", state: "refused", ended_at: "2026-12-14T17:00:00Z", said: { mine: false, by: "Alex", text: "after the holidays?" } }),
    req({ id: 2, title: "Hat", state: "expired", ended_at: "2026-12-13T17:00:00Z" }),
  ] })] } });
  t.after(page.stop);
  assert.match(page.text(), /Nothing open.* Not this time the last week Drone Alex said no, Dec 14 \$180 Alex: after the holidays\? Hat approval ended Dec 13 \$180/);
  // a server a deploy hasn't reached yet doesn't say
  page.route("GET /nod/api/home", [200, { ...home(), ended: undefined }]);
  await page.app.refresh();
  assert.doesNotMatch(page.text(), /Not this time/);
});

test("a card to decide on shows the last thing said", async (t) => {
  const page = await boot({ path: "/nod/decide", routes: { "GET /nod/api/home": [200, home({ decide: [
    theirs({ said: { mine: false, by: "Alex", text: "Yes, it fits." }, comments: 2 }),
    theirs({ id: 21, said: { mine: true, by: "James", text: "Which color?" }, comments: 1 }),
    theirs({ id: 22 }),
  ] })] } });
  t.after(page.stop);
  const words = page.qa(".last-word").map((w) => w.textContent);
  assert.deepEqual(words, ["Alex: Yes, it fits.all 2 comments", "You: Which color?"]);
  assert.equal(page.button("all 2 comments").getAttribute("href"), "/nod/r/20");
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
  assert.equal(page.q("#tabs [aria-current]").dataset.tab, "decide");
  const card = page.text(".card");
  assert.match(card, /^\$430 Stand mixer home, asked 3 days ago see it at kitchenaid.com Bread every week\. The old one died\. Would be used weekly\. Replaces the old mixer\. Can't be found used or borrowed\./);
  assert.match(card, /Alex in December: \$60 of \$150. With this: \$490/);
  assert.equal(page.q(".money .over").textContent, "$490");
  const link = page.button("see it at kitchenaid.com");
  assert.equal(link.getAttribute("href"), "https://www.kitchenaid.com/mixer");
  assert.equal(link.getAttribute("target"), "_blank");
  assert.equal(link.getAttribute("rel"), "noopener noreferrer");
});

test("the answers read as sentences", async (t) => {
  const cases = [
    [{ replaces: null, checked: "yes" }, "Would be used daily. Replaces nothing. Could be found used or borrowed.", ["daily", "nothing", "Could be"]],
    [{ replaces: "the old one.", checked: "no" }, "Would be used daily. Replaces the old one. Can't be found used or borrowed.", ["daily", "the old one", "Can't be"]],
    [{ replaces: null, checked: "didn't check" }, "Would be used daily. Replaces nothing. Didn't check for a used or borrowed one.", ["daily", "nothing", "Didn't check"]],
  ];
  const page = await boot({ path: "/nod/decide" });
  t.after(page.stop);
  for (const [answers, words, bold] of cases) {
    page.route("GET /nod/api/home", [200, home({ decide: [theirs({ use: "daily", ...answers })] })]);
    await page.app.go("/nod/decide");
    assert.equal(page.text(".facts"), words);
    assert.deepEqual(page.qa(".facts b").map((b) => b.textContent), bold);
  }
});

test("a card's bars show this request's part of the limits", async (t) => {
  const page = await boot({ path: "/nod/decide" });
  t.after(page.stop);
  const bars = async (extra) => {
    page.route("GET /nod/api/home", [200, home({ decide: [theirs({ price_cents: 5000 })], ...extra })]);
    await page.app.go("/nod/decide");
    return page.qa(".card .allow-bar").map((b) => [...b.children].map((s) => `${s.className} ${s.style.width}`.trim()));
  };
  assert.deepEqual(await bars({ partner_allowance: { cents: 20000, spent_cents: 6000, open_cents: 4000, due_cents: 2000, month: "December" },
    partner_buys: { count: 4, period: "week", bought: 1, open: 1 } }), [
    ["30%", "more 20%", "due 10%", "this 25%"],
    ["25%", "more 25%", "this 25%"],
  ]);
  // over it, the bar is all of what it would come to, and nothing spent has no part
  assert.deepEqual(await bars({ partner_allowance: { cents: 4000, spent_cents: 0, month: "December" }, partner_buys: { count: 1, period: "week", bought: 1 } }), [
    ["over 100%"],
    ["50%", "over 50%"],
  ]);
  assert.deepEqual(await bars({}), []);
});

test("nothing to decide says so", async (t) => {
  const page = await boot({ path: "/nod/decide" });
  t.after(page.stop);
  assert.equal(page.text(), "Nothing to decide.");
  assert.equal(page.$("decide-count").textContent, "");
});

test("yes approves and says until when", async (t) => {
  const r = theirs({ version: 71 });
  const page = await boot({ path: "/nod/decide", routes: {
    "GET /nod/api/home": [200, home({ decide: [r] })],
    "POST /nod/api/requests/20/decide": [200, { ...r, state: "approved", approval_ends: "2026-12-30T18:00:00Z" }],
  } });
  t.after(page.stop);
  await page.click("yes", ".card");
  assert.deepEqual(page.last("POST /nod/api/requests/20/decide").body, { decision: "yes", price_cents: 43000, version: 71 });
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
  // up to what was asked for is a yes
  await page.click("yes, up to...", ".card");
  await page.click("approve", ".card");
  assert.deepEqual(page.last("POST /nod/api/requests/20/decide").body, { decision: "yes", note: "", price_cents: 43000 });
  assert.equal(page.toast(), "Approved. Alex has until Dec 30 to buy it.");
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
  await page.click("question", ".card .three");
  await page.click("send question");
  assert.equal(page.toast(), "Type a question first.");
  page.q('[data-drawer="ask"] .note').value = "Does it fit under the cabinet?";
  await page.click("send question");
  assert.deepEqual(page.last("POST /nod/api/requests/20/comment").body, { text: "Does it fit under the cabinet?" });
  assert.equal(page.toast(), "Question sent. It stays here until you decide.");
});

test("a card can't be used while it's drawn again, which would close what was opened", async (t) => {
  const waiting = theirs();
  const cooling = theirs({ id: 21, title: "Rug", state: "cooling", decide_after: at(5 * H) });
  const shown = [200, home({ decide: [waiting], sleeping: [cooling] })];
  const page = await boot({ path: "/nod/decide", routes: {
    "GET /nod/api/home": shown,
    "POST /nod/api/requests/20/comment": [200, waiting],
    "POST /nod/api/requests/21/skip-wait": [200, cooling],
  } });
  t.after(page.stop);
  let answer;
  const slowly = () => page.route("GET /nod/api/home", () => new Promise((res) => { answer = res; }));

  slowly();
  await page.click("question", ".card .three");
  page.q('[data-drawer="ask"] .note').value = "Which color?";
  await page.click("send question");
  assert.ok(page.q(".card").closest("[inert]"));
  answer(shown);
  await flush();
  assert.equal(page.q("#view [inert]"), null);

  slowly();
  await page.click("skip the wait");
  assert.ok(page.button("skip the wait").closest("[inert]"));
  answer(shown);
  await flush();
  assert.equal(page.q("#view [inert]"), null);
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
    theirs({ id: 23, title: "Boots", state: "expired", ended_at: "2026-12-13T17:00:00Z", time_asked: true }),
    theirs({ id: 24, title: "Hat", state: "approved", approved_cents: 43000, approval_ends: at(D), time_asked: true }),
  ] })] } });
  t.after(page.stop);
  assert.match(page.text(), /Lens not now, back Feb 1, 2027 \$430 Drone no, Dec 14 \$430/);
  assert.match(page.text(), /Boots approval ended Dec 13, wants more time \$430 Hat yes, 1 day left to buy, wants more time \$430/);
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
  await page.click("question", ".card .three");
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
  const page = await boot({ routes: { "GET /nod/api/home": () => (fail ? [500, { message: "something went wrong in nod" }] : [200, home()]) } });
  t.after(page.stop);
  assert.match(page.text(), /^something went wrong in nod try again$/);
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
