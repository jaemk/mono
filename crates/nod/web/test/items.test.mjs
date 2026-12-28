// a request for a few things (NOD-84), and changing one that has no answer yet
// (NOD-15)
import { test } from "node:test";
import assert from "node:assert/strict";
import { nod, boot, fakeStorage, home, req, theirs, rules, at, D, H } from "../helpers.mjs";

const TENT = { title: "Tent", price_cents: 25000, link: "https://www.rei.com/tent" };
const STOVE = { title: "Stove", price_cents: 5000, link: null };
const MAT = { title: "Mat", price_cents: null, link: "https://shop.example/mat" };
const trip = (extra) => req({ title: "Camping gear", price_cents: 32000, link: null, items: [TENT, STOVE], ...extra });
const RR = rules({ max_items: 4 });
const EDIT = "POST /nod/api/requests/10/edit";

const rowsOf = (page) => page.qa("#items .item").map((i) => [...i.querySelectorAll("input")].map((x) => x.value));
const box = (page, n, name) => page.qa("#items .item")[n].querySelector(`.item-${name}`);
const total = (page) => page.q('[name="price"]').value;
const pick = (page, name, value) => page.q(`[name="${name}"][value="${value}"]`).click();
const answer = async (page) => {
  pick(page, "category", "hobby");
  pick(page, "use", "rarely");
  pick(page, "checked", "yes");
  await page.type('[name="why"]', "A trip in May.");
};
const asking = (extra = {}) => boot({ path: "/nod/ask", routes: {
  "GET /nod/api/rules": [200, RR],
  "POST /nod/api/requests": [200, trip({ state: "cooling", decide_after: at(D) })],
  "GET /nod/api/requests/10": [200, trip({ state: "cooling", decide_after: at(D) })],
}, ...extra });
const editing = (r, extra = {}) => boot({ path: "/nod/r/10?edit=1", routes: {
  "GET /nod/api/rules": [200, RR],
  "GET /nod/api/requests/10": [200, r],
  [EDIT]: [200, r],
  ...extra,
} });

test("a few things are called by their names", () => {
  assert.equal(nod.itemsTitle(["Tent", "Stove"]), "Tent and Stove");
  assert.equal(nod.itemsTitle(["Tent", "Stove", "Mat"]), "Tent and 2 more");
  const long = nod.itemsTitle(["a".repeat(120), "Stove"]);
  assert.equal(long, "a".repeat(107) + " and 1 more");
  assert.ok(long.length <= 120);
});

test("a few things are asked for at once", async (t) => {
  const page = await asking();
  t.after(page.stop);
  await page.type('[name="title"]', "Tent");
  await page.type('[name="price"]', "250");
  await page.type('[name="link"]', "rei.com/tent");
  assert.equal(page.q("#items").children.length, 0);
  await page.click("add another item");
  // what was typed is the first of them, and the next is ready to type
  assert.deepEqual(rowsOf(page), [["Tent", "250", "rei.com/tent"], ["", "", ""]]);
  assert.equal(page.doc.activeElement, box(page, 1, "name"));
  assert.match(page.text("#ask-form"), /A name for all of it .*Total/);
  assert.equal(page.q('[name="link"]').closest("label, .field").hidden, true);
  await page.type(box(page, 1, "name"), "Stove");
  await page.type(box(page, 1, "cost"), "50");
  assert.equal(total(page), "300");
  assert.equal(page.q('[name="title"]').placeholder, "Tent and Stove");
  await answer(page);
  await page.submit("#ask-form");
  const sent = page.last("POST /nod/api/requests").body;
  assert.deepEqual([sent.title, sent.price_cents, sent.link], ["Tent and Stove", 30000, ""]);
  assert.deepEqual(sent.items, [{ title: "Tent", price_cents: 25000, link: "https://rei.com/tent" }, { title: "Stove", price_cents: 5000 }]);
  assert.equal(page.path(), "/nod/r/10");
});

test("the total follows the prices, and keeps what was added to them", async (t) => {
  const page = await asking();
  t.after(page.stop);
  await page.type('[name="price"]', "100");
  await page.click("add another item");
  await page.type(box(page, 1, "cost"), "50");
  assert.equal(total(page), "150");
  // shipping, say
  await page.type('[name="price"]', "160");
  await page.type(box(page, 1, "cost"), "60");
  assert.equal(total(page), "170");
  // while one has no price, the total is at least the rest
  await page.click("add another item");
  await page.type(box(page, 2, "name"), "Mat");
  await page.type('[name="price"]', "200");
  await page.type(box(page, 1, "cost"), "70");
  assert.equal(total(page), "200");
  await page.type(box(page, 1, "cost"), "150");
  assert.equal(total(page), "250");
  // up to as many as the server takes
  assert.equal(page.$("add-item").hidden, false);
  await page.click("add another item");
  assert.equal(page.$("add-item").hidden, true);
  await page.click("remove", page.qa("#items .item")[3]);
  assert.equal(page.$("add-item").hidden, false);
});

test("taking all but one away asks for that one", async (t) => {
  const page = await asking();
  t.after(page.stop);
  await page.type('[name="title"]', "Tent");
  await page.type('[name="price"]', "250");
  await page.click("add another item");
  await page.type(box(page, 1, "name"), "Stove");
  await page.type(box(page, 1, "cost"), "50");
  await page.type(box(page, 1, "link"), "shop.example/stove");
  await page.click("remove", page.qa("#items .item")[0]);
  assert.equal(page.q("#items").children.length, 0);
  assert.deepEqual(["title", "price", "link"].map((n) => page.q(`[name="${n}"]`).value), ["Stove", "50", "shop.example/stove"]);
  assert.match(page.text("#ask-form"), /What do you want\?/);
  assert.equal(page.doc.activeElement, page.q('[name="title"]'));
  await answer(page);
  await page.submit("#ask-form");
  const sent = page.last("POST /nod/api/requests").body;
  assert.equal(sent.items, undefined);
  assert.equal(sent.link, "https://shop.example/stove");
});

test("a blank one is left out, and the only one left is what it's for", async (t) => {
  const page = await asking();
  t.after(page.stop);
  await page.type('[name="title"]', "Tent");
  await page.type('[name="price"]', "250");
  await page.type('[name="link"]', "rei.com/tent");
  await page.click("add another item");
  await answer(page);
  await page.submit("#ask-form");
  const sent = page.last("POST /nod/api/requests").body;
  assert.deepEqual([sent.title, sent.link, sent.items], ["Tent", "https://rei.com/tent", undefined]);
});

test("what is missing in one is said, and where", async (t) => {
  const page = await asking();
  t.after(page.stop);
  const refused = async (text, where) => {
    await page.submit("#ask-form");
    assert.equal(page.toast(), text);
    assert.equal(page.doc.activeElement, where());
    assert.equal(page.callsTo("POST /nod/api/requests").length, 0);
  };
  await page.type('[name="price"]', "250");
  await page.click("add another item");
  await answer(page);
  await refused("Say what this is, or remove it.", () => box(page, 0, "name"));
  await page.type(box(page, 0, "name"), "Tent");
  await page.type(box(page, 1, "name"), "Stove");
  await page.type(box(page, 1, "cost"), "a lot");
  await refused("Type a price, like 32 or 31.99, or leave it blank.", () => box(page, 1, "cost"));
  await page.type(box(page, 1, "cost"), "");
  await page.type(box(page, 1, "link"), "the shop in town");
  await refused("Paste a web address, or leave the link blank.", () => box(page, 1, "link"));
});

test("half written, they're there again", async (t) => {
  const storage = fakeStorage();
  const first = await asking({ storage });
  await first.type('[name="title"]', "Tent");
  await first.type('[name="price"]', "250");
  await first.click("add another item");
  await first.type(box(first, 1, "name"), "Stove");
  first.stop();
  const page = await asking({ storage });
  t.after(page.stop);
  assert.match(page.text(), /Picked up where you left off\./);
  assert.deepEqual(rowsOf(page), [["Tent", "250", ""], ["Stove", "", ""]]);
  await page.click("start over");
  assert.equal(page.q("#items").children.length, 0);
  // one that can't be read is none
  page.stop();
  storage.setItem("nod.draft", JSON.stringify({ member: 1, fields: { title: "Tent", items: "[" } }));
  const odd = await asking({ storage });
  assert.equal(odd.q('[name="title"]').value, "Tent");
  assert.equal(odd.q("#items").children.length, 0);
  odd.stop();
});

test("a server without items isn't sent any", async (t) => {
  const page = await asking({ routes: { "GET /nod/api/rules": [200, rules()] } });
  t.after(page.stop);
  assert.equal(page.$("add-item"), null);
});

test("each thing shows with its price and its shop", async (t) => {
  const page = await boot({ path: "/nod/decide", routes: {
    "GET /nod/api/home": [200, home({ decide: [theirs({ title: "Camping gear", price_cents: 32000, items: [TENT, STOVE] })],
      sleeping: [theirs({ id: 21, title: "Paint", state: "cooling", decide_after: at(D), items: [TENT, STOVE, MAT] })] })],
  } });
  t.after(page.stop);
  assert.equal(page.text(".card .items"), "Tent $250 see it at rei.com Stove $50");
  assert.match(page.text(".card"), /The items come to \$300\./);
  const shop = page.q(".card .items a");
  assert.deepEqual([shop.href, shop.target, shop.rel], ["https://www.rei.com/tent", "_blank", "noopener noreferrer"]);
  assert.equal(shop.getAttribute("aria-label"), "see Tent at rei.com");
  assert.match(page.text('[data-id="21"] .meta'), /, 3 items$/);
});

test("with a yes, each is bought at its shop", async (t) => {
  const yes = trip({ state: "approved", approved_cents: 32000, approval_ends: at(6 * D), items: [TENT, STOVE, MAT] });
  const page = await boot({ routes: { "GET /nod/api/home": [200, home({ mine: [yes] })], "GET /nod/api/requests/10": [200, yes] } });
  t.after(page.stop);
  assert.match(page.text(".tag"), /6 days left to buy, 3 items/);
  await page.click("see the shops");
  assert.equal(page.path(), "/nod/r/10");
  assert.deepEqual(page.qa(".items a").map((a) => a.textContent), ["buy it at rei.com", "buy it at shop.example"]);
  // one has no price, so there is nothing to add up
  assert.doesNotMatch(page.text(), /The items come to/);
});

test("the history says what they were", async (t) => {
  const edited = (from) => ({ kind: "edited", by: "James", by_id: 1, at: at(-H), data: { changes: [{ field: "items", from }] } });
  const page = await boot({ path: "/nod/r/10", routes: {
    "GET /nod/api/requests/10": [200, trip({ events: [edited([TENT, MAT]), edited([])] })],
  } });
  t.after(page.stop);
  assert.deepEqual(page.qa(".history q").map((q) => q.textContent), ["the items were: Tent, $250; Mat"]);
  assert.equal(page.qa(".history li").length, 2);
});

test("editing changes them, or leaves one thing", async (t) => {
  const page = await editing(trip());
  t.after(page.stop);
  // the form is where "edit" on the home page leads, once
  assert.equal(page.path(), "/nod/r/10");
  assert.deepEqual(rowsOf(page), [["Tent", "250", "https://www.rei.com/tent"], ["Stove", "50", ""]]);
  assert.equal(page.q('[name="title"]').value, "Camping gear");
  await page.type(box(page, 1, "cost"), "70");
  assert.equal(total(page), "340");
  await page.submit("#ask-form");
  const sent = page.last(EDIT).body;
  assert.deepEqual([sent.title, sent.price_cents, sent.items.length, sent.items[1].price_cents], ["Camping gear", 34000, 2, 7000]);
  assert.equal(page.toast(), "Saved.");

  await page.click("edit");
  await page.click("remove", page.qa("#items .item")[1]);
  await page.submit("#ask-form");
  assert.deepEqual([page.last(EDIT).body.title, page.last(EDIT).body.items], ["Tent", []]);
});

test("a name made of theirs goes along as they change", async (t) => {
  const page = await editing(trip({ title: "Tent and Stove" }));
  t.after(page.stop);
  assert.equal(page.q('[name="title"]').value, "");
  await page.click("add another item");
  await page.type(box(page, 2, "name"), "Mat");
  await page.submit("#ask-form");
  assert.equal(page.last(EDIT).body.title, "Tent and 2 more");
});

test("asking again starts from the same things", async (t) => {
  const page = await boot({ path: "/nod/ask?again=10", routes: {
    "GET /nod/api/rules": [200, RR],
    "GET /nod/api/requests/10": [200, trip({ state: "refused", ended_at: at(-D) })],
    "POST /nod/api/requests/10/again": [200, trip({ id: 11 })],
    "GET /nod/api/requests/11": [200, trip({ id: 11 })],
  } });
  t.after(page.stop);
  await page.submit("#ask-form");
  assert.deepEqual(page.last("POST /nod/api/requests/10/again").body.draft.items.map((i) => i.title), ["Tent", "Stove"]);
});

test("one that comes back later can be edited", async (t) => {
  const parked = trip({ state: "parked", parked_until: "2027-02-01T05:00:00Z" });
  const page = await boot({ path: "/nod", routes: {
    "GET /nod/api/home": [200, home({ mine: [parked] })],
    "GET /nod/api/rules": [200, RR],
    "GET /nod/api/requests/10": [200, parked],
    [EDIT]: [200, parked],
  } });
  t.after(page.stop);
  const edit = page.button("edit", ".tag");
  assert.equal(edit.getAttribute("aria-label"), "edit Camping gear");
  await page.click(edit);
  assert.equal(page.text("#wait"), "It still comes back Feb 1, 2027.");
  await page.submit("#ask-form");
  assert.equal(page.toast(), "Saved.");
  assert.ok(page.button("ask again"));
});

test("one that was decided by now has no form", async (t) => {
  for (const r of [trip({ state: "approved", approved_cents: 32000, approval_ends: at(D) }), theirs({ id: 10 })]) {
    const page = await editing(r);
    t.after(page.stop);
    assert.equal(page.$("ask-form"), null);
    assert.equal(page.path(), "/nod/r/10");
  }
});

test("a few small things are logged as one", async (t) => {
  const page = await asking({ routes: { "GET /nod/api/rules": [200, RR], "POST /nod/api/small-buys": [200, { id: 5 }] } });
  t.after(page.stop);
  await page.type('[name="title"]', "Pens");
  await page.type('[name="price"]', "3");
  await page.click("add another item");
  await page.type(box(page, 1, "name"), "Paper");
  await page.type(box(page, 1, "cost"), "4");
  pick(page, "category", "home");
  await page.click("log as a small buy");
  assert.deepEqual(page.last("POST /nod/api/small-buys").body, { title: "Pens and Paper", price_cents: 700, category: "home" });
  assert.equal(page.toast(), "Logged Pens and Paper.");
});
