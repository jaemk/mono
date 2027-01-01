import { test } from "node:test";
import assert from "node:assert/strict";
import { boot, fakePush, nod, rules, req, theirs, JAMES, RULES, at, D } from "../helpers.mjs";

const { zoneName } = nod;

test("settings edit the partner's rules and show mine read only", async (t) => {
  const page = await boot({ path: "/nod/settings", routes: {
    "GET /nod/api/rules": [200, rules({
      mine: { ...RULES, allowance_cents: 20000 },
      changes: [{ what: "allowance $250 -> $200", at: "2026-12-01T17:00:00Z", by: "Alex" }],
    })],
    "POST /nod/api/rules": [200, { changes: ["ask over $10 -> $20"] }],
  } });
  t.after(page.stop);
  assert.match(page.text(), /Rules for Alex you set these/);
  assert.equal(page.text("#my-rules"), "Ask over $10 Cooling off 1 day from $50 3 days from $200 7 days from $1,000 Monthly allowance $200 Purchase limit none Can go over by 10% A yes lasts 14 days");
  assert.equal(page.text(".changes"), "Dec 1, Alex: allowance $250 -> $200");
  const f = page.$("rules-form");
  assert.equal(f.elements.ask_over.value, "10");
  assert.equal(f.elements.allowance.value, "");
  assert.deepEqual(page.qa("#rules-form .floor").map((i) => i.value), ["50", "200", "1,000"]);
  f.elements.ask_over.value = "20";
  f.elements.allowance.value = "150";
  f.elements.slack.value = "15";
  f.elements.approval.value = "30";
  page.qa("#rules-form select[aria-label=Wait]")[0].value = "12";
  await page.submit("#rules-form");
  assert.deepEqual(page.last("POST /nod/api/rules").body, {
    ask_over_cents: 2000,
    tiers: [{ floor_cents: 5000, wait_hours: 12 }, { floor_cents: 20000, wait_hours: 72 }, { floor_cents: 100000, wait_hours: 168 }],
    allowance_cents: 15000,
    buy_limit: null,
    slack_pct: 15,
    approval_days: 30,
  });
  assert.equal(page.toast(), "Saved. Alex will be told.");
});

test("amounts in the rules have commas until they're changed", async (t) => {
  const page = await boot({ path: "/nod/settings", routes: {
    "GET /nod/api/rules": [200, rules({ partner: { ...RULES, ask_over_cents: 123450, allowance_cents: 1000000 } })],
    "POST /nod/api/rules": [200, { changes: [] }],
  } });
  t.after(page.stop);
  const { ask_over: ask, allowance, slack } = page.$("rules-form").elements;
  assert.deepEqual([ask.value, allowance.value], ["1,234.50", "10,000"]);
  allowance.focus();
  assert.equal(allowance.value, "10000");
  // what isn't an amount is left for them to put right
  await page.type(allowance, "1200");
  ask.focus();
  assert.deepEqual([ask.value, allowance.value], ["1234.50", "1,200"]);
  await page.type(ask, "12,50");
  slack.focus();
  assert.equal(ask.value, "12,50");
  ask.focus();
  assert.equal(ask.value, "12,50");
  await page.type(ask, "2000");
  slack.focus();
  await page.submit("#rules-form");
  const sent = page.last("POST /nod/api/rules").body;
  assert.deepEqual([sent.ask_over_cents, sent.allowance_cents], [200000, 120000]);
});

test("rules aren't left unsaved without asking", async (t) => {
  const page = await boot({ path: "/nod/settings", confirmAnswer: false, me: { ...JAMES, tz: "Pacific/Chatham" }, routes: {
    "GET /nod/api/rules": [200, rules({ mine: { ...RULES, tiers: [] } })],
    "POST /nod/api/rules": [200, { changes: ["allowance $200 (was off)"] }],
  } });
  t.after(page.stop);
  assert.match(page.text("#my-rules"), /Cooling off no wait/);
  const mine = page.q('#tabs [data-tab="mine"]');
  for (const change of [
    () => page.type("[name=allowance]", "200"),
    () => page.click("add a wait"),
    () => page.click(page.q("#rules-form [aria-label='Remove this wait']")),
  ]) {
    page.confirms.length = 0;
    await change();
    await page.click(mine);
    assert.deepEqual(page.confirms, ["Leave without saving your changes?"]);
    assert.equal(page.path(), "/nod/settings");
    // the time zone draws the page again, so it asks as well
    await page.click(page.$("tz-btn"));
    assert.equal(page.confirms.length, 2);
    assert.equal(page.callsTo("POST /nod/api/household/tz").length, 0);
    await page.submit("#rules-form");
    assert.equal(page.q("form[data-unsaved]"), null);
  }
  page.confirms.length = 0;
  await page.click(mine);
  assert.equal(page.path(), "/nod");
  assert.deepEqual(page.confirms, []);
});

test("ask over can be nothing, so everything is asked for", async (t) => {
  const page = await boot({ path: "/nod/settings", routes: { "POST /nod/api/rules": [200, { changes: ["ask over $10 -> $0"] }] } });
  t.after(page.stop);
  page.$("rules-form").elements.ask_over.value = "0";
  await page.submit("#rules-form");
  assert.equal(page.last("POST /nod/api/rules").body.ask_over_cents, 0);
});

test("a purchase limit is set for a week, a month, or a year", async (t) => {
  const page = await boot({ path: "/nod/settings", routes: {
    "GET /nod/api/rules": [200, rules({ mine: { ...RULES, buy_limit: { count: 12, period: "year" } }, partner: { ...RULES, buy_limit: { count: 3, period: "week" } } })],
    "POST /nod/api/rules": [200, { changes: ["purchase limit 3 a week -> 5 a month"] }],
  } });
  t.after(page.stop);
  assert.match(page.text("#my-rules"), /Purchase limit 12 a year/);
  const f = () => page.$("rules-form").elements;
  assert.deepEqual([f().buys.value, f().period.value], ["3", "week"]);
  for (const bad of ["0", "2.5", "many"]) {
    f().buys.value = bad;
    await page.submit("#rules-form");
    assert.equal(page.toast(), "Type a purchase limit, like 3, or leave it blank.");
  }
  assert.equal(page.callsTo("POST /nod/api/rules").length, 0);
  f().buys.value = "5";
  f().period.value = "month";
  await page.submit("#rules-form");
  assert.deepEqual(page.last("POST /nod/api/rules").body.buy_limit, { count: 5, period: "month" });
  f().buys.value = "";
  await page.submit("#rules-form");
  assert.equal(page.last("POST /nod/api/rules").body.buy_limit, null);
});

test("tiers are added and removed", async (t) => {
  const page = await boot({ path: "/nod/settings", routes: { "POST /nod/api/rules": [200, { changes: [] }] } });
  t.after(page.stop);
  await page.click("add a wait");
  assert.deepEqual(page.qa("#rules-form .floor").map((i) => i.value), ["50", "200", "1,000", "2,000"]);
  for (const b of page.qa("#rules-form [aria-label='Remove this wait']")) b.click();
  await page.click("add a wait");
  assert.deepEqual(page.qa("#rules-form .floor").map((i) => i.value), ["50"]);
  await page.submit("#rules-form");
  assert.deepEqual(page.last("POST /nod/api/rules").body.tiers, [{ floor_cents: 5000, wait_hours: 24 }]);
  assert.equal(page.toast(), "Nothing changed.");
});

test("rules that aren't amounts are caught before saving", async (t) => {
  const page = await boot({ path: "/nod/settings" });
  t.after(page.stop);
  const f = page.$("rules-form");
  const tries = [
    [() => (f.elements.ask_over.value = "ten"), "Type an ask-over amount, like 10."],
    [() => {
      f.elements.ask_over.value = "10";
      page.q("#rules-form .floor").value = "";
    }, "Each wait needs an amount, like 50."],
    [() => {
      page.q("#rules-form .floor").value = "50";
      f.elements.allowance.value = "lots";
    }, "Type an allowance, like 200, or leave it blank."],
    [() => {
      f.elements.allowance.value = "";
      f.elements.slack.value = "5.5";
    }, "Type how far it can go over as a whole percent, like 10."],
  ];
  for (const [change, message] of tries) {
    change();
    await page.submit("#rules-form");
    assert.equal(page.toast(), message);
  }
  assert.equal(page.doc.activeElement, f.elements.slack);
  assert.equal(f.elements.slack.getAttribute("aria-invalid"), "true");
  await page.type("[name=slack]", "5");
  assert.equal(f.elements.slack.getAttribute("aria-invalid"), null);
  assert.equal(page.callsTo("POST /nod/api/rules").length, 0);
});

test("unusual rule values still show in the pickers", async (t) => {
  const odd = { ...RULES, tiers: [{ floor_cents: 5050, wait_hours: 30 }], approval_days: 10, allowance_cents: 12345 };
  const page = await boot({ path: "/nod/settings", routes: { "GET /nod/api/rules": [200, rules({ partner: odd })] } });
  t.after(page.stop);
  const f = page.$("rules-form");
  assert.equal(page.q("#rules-form .floor").value, "50.50");
  assert.equal(page.q("#rules-form select[aria-label=Wait]").value, "30");
  assert.equal(f.elements.approval.value, "10");
  assert.equal(f.elements.allowance.value, "123.45");
});

test("the household time zone can follow this device", async (t) => {
  const page = await boot({ path: "/nod/settings", me: { ...JAMES, tz: "Pacific/Chatham" }, routes: {
    "POST /nod/api/household/tz": (body) => {
      page.route("GET /nod/api/me", [200, { ...JAMES, tz: body.tz }]);
      return [200, { tz: body.tz }];
    },
  } });
  t.after(page.stop);
  assert.equal(page.text("#tz"), "Chatham");
  const here = zoneName(Intl.DateTimeFormat().resolvedOptions().timeZone);
  assert.equal(page.text("#tz-btn"), `use ${here}`);
  await page.click(page.$("tz-btn"));
  const tz = page.last("POST /nod/api/household/tz").body.tz;
  assert.notEqual(tz, "Pacific/Chatham");
  assert.equal(page.toast(), `Time zone set to ${here}.`);
  assert.equal(page.text("#tz"), here);
  assert.equal(page.$("tz-btn"), null);
});

test("settings work before the partner joins, without the rules", async (t) => {
  const push = fakePush();
  const page = await boot({ me: { ...JAMES, partner: null }, push, routes: {
    "GET /nod/api/push/key": [200, { key: "AQID_-8" }],
    "POST /nod/api/push/subscribe": [200, {}],
  } });
  t.after(page.stop);
  await page.click("settings", ".links");
  assert.equal(page.path(), "/nod/settings");
  assert.match(page.text(), /Once your partner joins, you set each other's rules here/);
  assert.equal(page.$("rules-form"), null);
  assert.equal(page.callsTo("GET /nod/api/rules").length, 0);
  assert.equal(page.text("#tz"), "New York");
  await page.click(page.$("push-btn"));
  assert.equal(page.callsTo("POST /nod/api/push/subscribe").length, 1);
  assert.equal(page.$("push-btn").textContent, "turn off");
  await page.click("Invite your partner");
  assert.equal(page.path(), "/nod");
  assert.ok(page.$("invite-btn"));
});

test("an unknown time zone falls back to the browser's", async (t) => {
  const page = await boot({ path: "/nod/r/10", me: { ...JAMES, tz: "Not/AZone" }, routes: { "GET /nod/api/requests/10": [200, req({ state: "parked", parked_until: at(30 * D) })] } });
  t.after(page.stop);
  assert.match(page.text(".state"), /^not now, back \w{3} \d+/);
});

test("history lists my ended requests and small buys", async (t) => {
  const page = await boot({ path: "/nod/history", routes: {
    "GET /nod/api/history?who=me": [200, {
      requests: [
        // marked a day after it was bought
        req({ id: 1, state: "bought", actual_cents: 17500, bought_at: "2026-12-10T17:00:00Z", ended_at: "2026-12-11T17:00:00Z" }),
        req({ id: 2, title: "Lens", state: "refused", ended_at: "2026-12-09T17:00:00Z" }),
        req({ id: 3, title: "Hat", state: "withdrawn", ended_at: "2026-12-08T17:00:00Z" }),
        req({ id: 4, title: "Boots", state: "expired", ended_at: "2026-12-07T17:00:00Z", approved_cents: 9000 }),
        req({ id: 6, title: "Lamp", state: "returned", actual_cents: 4000, ended_at: "2026-12-06T17:00:00Z" }),
      ],
      small_buys: [{ id: 5, title: "Coffee beans", price_cents: 850, category: "food and drink", at: "2026-12-11T17:00:00Z" }],
    }],
    "POST /nod/api/small-buys/5/remove": [200, { ok: true }],
  } });
  t.after(page.stop);
  assert.equal(page.q(".sub-tabs [aria-current=page]").textContent, "mine");
  const tags = page.qa(".tag-wrap").map((w) => page.text(`.tag-wrap[data-id="${w.dataset.id}"]`));
  assert.deepEqual(tags, [
    "Mechanical keyboard bought Dec 10 $175",
    "Lens no, Dec 9 $180",
    "Hat withdrawn Dec 8 $180",
    "Boots approval ended Dec 7 $180",
    "Lamp returned Dec 6 $40",
  ]);
  assert.equal(page.text(".smalls"), "Coffee beans food and drink, Dec 11 $8.50 edit");
  await page.click("edit", ".smalls");
  await page.click("remove", ".smalls");
  assert.equal(page.callsTo("POST /nod/api/small-buys/5/remove").length, 1);
  assert.equal(page.toast(), "Removed Coffee beans.");
  assert.deepEqual(page.confirms, ["Remove Coffee beans, $8.50? It stops counting as spent."]);
});

test("a small buy stays unless its removal is confirmed", async (t) => {
  const page = await boot({ path: "/nod/history", confirmAnswer: false, routes: {
    "GET /nod/api/history?who=me": [200, { requests: [], small_buys: [{ id: 5, title: "Gum", price_cents: 300, category: "other", at: at(-D) }] }],
  } });
  t.after(page.stop);
  await page.click("edit", ".smalls");
  await page.click("remove", ".smalls");
  assert.equal(page.confirms.length, 1);
  assert.equal(page.callsTo("POST /nod/api/small-buys/5/remove").length, 0);
});

test("the partner's history can be read but not changed", async (t) => {
  const page = await boot({ path: "/nod/history?who=partner", routes: {
    "GET /nod/api/history?who=partner": [200, {
      requests: [],
      small_buys: [{ id: 6, title: "Gum", price_cents: 300, category: "food and drink", at: "2026-12-11T17:00:00Z" }],
    }],
  } });
  t.after(page.stop);
  assert.equal(page.q(".sub-tabs [aria-current=page]").textContent, "Alex's");
  assert.equal(page.qa(".smalls button").length, 0);
});

test("empty history says so", async (t) => {
  const page = await boot({ path: "/nod/history", routes: { "GET /nod/api/history?who=me": [200, { requests: [], small_buys: [] }] } });
  t.after(page.stop);
  assert.match(page.text(), /Nothing here yet/);
});

function months(fill) {
  const out = [];
  for (let m = 1; m <= 12; m++) {
    out.push({ month: `2026-${String(m).padStart(2, "0")}`, bought_cents: 0, small_cents: 0, kept_cents: 0,
      approved: 0, refused: 0, withdrawn: 0, expired: 0, ...(fill[m] || {}) });
  }
  return out;
}

test("stats show each month and category for both of us", async (t) => {
  const page = await boot({ path: "/nod/stats", routes: { "GET /nod/api/stats": [200, {
    mine: {
      months: months({ 12: { bought_cents: 17500, small_cents: 850, kept_cents: 40000, approved: 1, refused: 2, withdrawn: 1 } }),
      categories: [{ category: "tech", spent_cents: 17500, worth_avg: 4.5, worth_n: 2 }, { category: "food and drink", spent_cents: 850, worth_avg: null, worth_n: 0 }],
      uses: { n: 5, less: 2 },
    },
    partner: { months: months({}), categories: [], uses: { n: 1, less: 1 } },
  }] } });
  t.after(page.stop);
  const [mine, partner] = page.qa(".group");
  assert.equal(mine.querySelector("h2").textContent, "You");
  assert.match(mine.textContent, /In the last year: 1 approved, 2 turned down, 1 withdrawn./);
  const first = mine.querySelector("tbody tr");
  assert.deepEqual([...first.children].map((c) => c.textContent), ["Dec", "$175", "$9", "$400"]);
  assert.equal(mine.querySelectorAll("table")[0].querySelectorAll("tbody tr").length, 12);
  // where there is something, it leads to what it's made of
  const links = (n) => [...mine.querySelectorAll("table")[n].querySelectorAll("a")].map((a) => a.getAttribute("href"));
  assert.deepEqual(links(0), ["/nod/spent?month=2026-12"]);
  assert.deepEqual(links(1), ["/nod/spent?category=tech", "/nod/spent?category=food+and+drink"]);
  // no chart says it for one month, so it isn't folded away
  assert.equal(mine.querySelector("details"), null);
  assert.deepEqual([...mine.querySelectorAll("table")[1].querySelectorAll("tbody tr")].map((r) => r.textContent),
    ["tech$1754.5 of 5", "food and drink$9-"]);
  assert.equal(partner.querySelector("h2").textContent, "Alex");
  assert.match(partner.textContent, /Nothing decided in the last year/);
  assert.match(mine.textContent, /You use 2 of 5 buys less often than expected\.$/);
  assert.match(partner.textContent, /Alex uses a buy less often than expected\.$/);
  // twelve months of nothing aren't listed
  assert.equal(partner.querySelectorAll("table").length, 0);
});

test("stats chart what was spent each month", async (t) => {
  const spent = (fill) => ({ months: months(fill), categories: [] });
  const page = await boot({ path: "/nod/stats", routes: { "GET /nod/api/stats": [200, {
    mine: spent({ 3: { bought_cents: 5000 }, 11: { small_cents: 1000 }, 12: { bought_cents: 17500, small_cents: 2500 } }),
    // one month is nothing to compare
    partner: spent({ 12: { bought_cents: 5000 } }),
  }], "GET /nod/api/spent?who=me&month=2026-11": [200, { cents: 1000, count: 1, more: false, month: "2026-11", category: null,
    payments: [{ kind: "small", id: 4, title: "Gum", category: "other", cents: 1000, at: "2026-11-11T17:00:00Z", sub: false, for: null }], kept: [], kept_cents: 0 }] } });
  t.after(page.stop);
  const [mine, partner] = page.qa(".group");
  assert.equal(partner.querySelector(".chart"), null);
  const columns = [...mine.querySelectorAll(".columns button")];
  // from the first month with something in it
  assert.deepEqual(columns.map((c) => c.textContent).join(""), "MAMJJASOND");
  assert.equal(columns[0].getAttribute("aria-label"), "Mar: $50");
  assert.deepEqual(columns.map((c) => c.querySelector(".col span")).filter(Boolean).map((b) => b.style.height),
    ["25%", "5%", "100%"]);
  const figure = () => page.text(".chart-figure");
  const picked = () => columns.filter((c) => c.getAttribute("aria-pressed") === "true").map((c) => c.getAttribute("aria-label"));
  assert.equal(figure(), "$200 spent in Dec $25 in small buys");
  assert.deepEqual(picked(), ["Dec: $200"]);
  const open = page.q(".chart-open");
  assert.equal(open.textContent, "see what was bought in Dec");
  await page.click(columns[1]);
  assert.equal(figure(), "$0 spent in Apr");
  assert.equal(open.hidden, true);
  await page.click(columns[8]);
  assert.equal(figure(), "$10 spent in Nov");
  assert.deepEqual(picked(), ["Nov: $10"]);
  // the chart says most of what the table does
  assert.equal(mine.querySelector("details summary").textContent, "month by month");
  assert.equal(mine.querySelector("details").open, false);
  assert.equal(partner.querySelector("details"), null);
  assert.equal(partner.querySelector("tbody a").getAttribute("href"), "/nod/spent?who=partner&month=2026-12");
  await page.click("see what was bought in Nov");
  assert.equal(page.path(), "/nod/spent?month=2026-11");
  assert.match(page.text(), /Spent in November \$10 in 1 payment\. Gum/);
});

test("a new household's chart covers half a year", async (t) => {
  const page = await boot({ path: "/nod/stats", routes: { "GET /nod/api/stats": [200, {
    mine: { months: months({ 11: { bought_cents: 5000 }, 12: { bought_cents: 100 } }), categories: [] }, partner: null,
  }] } });
  t.after(page.stop);
  assert.equal(page.qa(".columns button").length, 6);
});

test("stats give last year's months their year", async (t) => {
  const across = months({ 2: { kept_cents: 100 } }).map((m, i) => ({ ...m, month: i < 11 ? `2026-${String(i + 2).padStart(2, "0")}` : "2027-01" }));
  const page = await boot({ path: "/nod/stats", routes: { "GET /nod/api/stats": [200, { mine: { months: across, categories: [] }, partner: null }] } });
  t.after(page.stop);
  assert.deepEqual(page.qa(".stats tbody th").slice(0, 2).map((n) => n.textContent), ["Jan", "Dec 2026"]);
});

test("gift ideas list the partner's unbought asks with their marks", async (t) => {
  let list = [
    theirs({ id: 21, title: "Pasta roller", state: "refused", ended_at: "2026-12-01T17:00:00Z", gift: false }),
    theirs({ id: 22, title: "Lens", state: "parked", parked_until: at(30 * D), gift: true }),
  ];
  const page = await boot({ path: "/nod/gifts", routes: {
    "GET /nod/api/gifts": () => [200, { requests: list }],
    "POST /nod/api/requests/21/gift": (body) => {
      list = list.map((r) => (r.id === 21 ? { ...r, gift: body.gift } : r));
      return [200, list[0]];
    },
  } });
  t.after(page.stop);
  assert.match(page.text(), /Gift ideas for Alex/);
  assert.match(page.text(), /Alex never sees what you mark/);
  assert.deepEqual(page.qa(".tag-wrap").map((i) => i.querySelector(".meta").textContent), ["no, Dec 1", "not now"]);
  assert.deepEqual(page.qa(".gift").map((b) => b.getAttribute("aria-pressed")), ["false", "true"]);
  await page.click(page.q(".gift"));
  assert.deepEqual(page.qa(".gift").map((b) => b.getAttribute("aria-pressed")), ["true", "true"]);
});

test("no gift ideas says so", async (t) => {
  const page = await boot({ path: "/nod/gifts", routes: { "GET /nod/api/gifts": [200, { requests: [] }] } });
  t.after(page.stop);
  assert.match(page.text(), /Nothing yet/);
});
