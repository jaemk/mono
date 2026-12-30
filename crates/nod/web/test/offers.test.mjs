// The last day of an offer on what is asked for (NOD-93).
import { test } from "node:test";
import assert from "node:assert/strict";
import { boot, fakeStorage, home, req, rules, theirs, at, H, D } from "../helpers.mjs";

const pick = (page, name, value) => {
  const i = page.q(`input[name=${name}][value="${value}"]`);
  i.checked = true;
  i.dispatchEvent(new page.w.Event("change", { bubbles: true }));
};
const NO_BUY = { id: 5, member_id: 1, first_on: "2026-12-14", last_on: "2026-12-23", starts_at: "2026-12-14T05:00:00Z",
  ends_at: "2026-12-24T05:00:00Z", days: 10, day: 3 };

test("an offer's last day is asked with, kept, and held against the wait", async (t) => {
  const page = await boot({ path: "/nod/ask", routes: { "POST /nod/api/requests": [200, req({ id: 5, state: "cooling" })], "GET /nod/api/requests/5": [200, req({ id: 5 })] } });
  t.after(page.stop);
  await page.type("[name=title]", "Tent");
  await page.type("[name=price]", "240");
  const wait = () => page.text("#wait");
  const plain = "You'll sleep on it for 3 days before Alex can say yes.";
  assert.equal(wait(), plain);
  const day = page.q("[name=offer_ends]");
  assert.deepEqual([day.value, day.min, day.max], ["", "2026-12-16", "2027-12-16"]);
  await page.type(day, "2026-12-18");
  assert.equal(wait(), `${plain} The offer ends before that, but Alex can skip the wait.`);
  await page.type(day, "2026-12-19");
  assert.equal(wait(), plain, "over within its last day");
  // a price without a wait has none to end before
  await page.type("[name=price]", "20");
  await page.type(day, "2026-12-16");
  assert.equal(wait(), "No wait. Alex can decide as soon as you ask.");
  assert.equal(JSON.parse(page.storage.items.get("nod.draft")).fields.offer_ends, "2026-12-16");

  pick(page, "category", "hobby");
  await page.type("[name=why]", "On sale.");
  pick(page, "use", "rarely");
  pick(page, "checked", "no");
  await page.submit("#ask-form");
  assert.equal(page.last("POST /nod/api/requests").body.offer_ends, "2026-12-16");
  // and a new one starts without
  await page.app.go("/nod/ask");
  assert.equal(page.q("[name=offer_ends]").value, "");
});

test("without an offer nothing is said of one, and in a no-buy it may end before that does", async (t) => {
  const page = await boot({ path: "/nod/ask", routes: { "GET /nod/api/rules": [200, rules({ no_buy: NO_BUY })], "POST /nod/api/requests": [200, req({ id: 5 })],
    "GET /nod/api/requests/5": [200, req({ id: 5 })] } });
  t.after(page.stop);
  await page.type("[name=title]", "Tent");
  await page.type("[name=price]", "240");
  assert.doesNotMatch(page.text("#wait"), /offer/);
  await page.type("[name=offer_ends]", "2026-12-20");
  assert.match(page.text("#wait"), /or skip the wait for something you need\. The offer ends before that\.$/);
  await page.type("[name=offer_ends]", "");
  pick(page, "category", "hobby");
  await page.type("[name=why]", "It's time.");
  pick(page, "use", "rarely");
  pick(page, "checked", "no");
  await page.submit("#ask-form");
  assert.ok(!("offer_ends" in page.last("POST /nod/api/requests").body));
});

test("a half-written ask forgets an offer that is over by now", async (t) => {
  for (const [kept, shown] of [["2026-12-15", ""], ["2026-12-16", "2026-12-16"]]) {
    const storage = fakeStorage();
    storage.setItem("nod.draft", JSON.stringify({ member: 1, fields: { title: "Tent", price: "240", offer_ends: kept } }));
    const page = await boot({ path: "/nod/ask", storage });
    t.after(page.stop);
    assert.equal(page.q("[name=title]").value, "Tent");
    assert.equal(page.q("[name=offer_ends]").value, shown);
  }
});

test("an edit changes the day or takes it off", async (t) => {
  let r = req({ state: "cooling", asked_at: at(-H), decide_after: at(3 * D), offer_ends: "2026-12-17" });
  const page = await boot({ path: "/nod/r/10?edit=1", routes: { "GET /nod/api/requests/10": () => [200, r], "POST /nod/api/requests/10/edit": () => [200, r] } });
  t.after(page.stop);
  const day = () => page.q("[name=offer_ends]");
  assert.deepEqual([day().value, day().min], ["2026-12-17", "2026-12-16"]);
  assert.equal(page.text("#wait"), "At the same price, the wait doesn't change. The offer ends before it's over, but Alex can skip it.");
  await page.type("[name=price]", "181");
  assert.match(page.text("#wait"), /before Alex can say yes\.$/);
  await page.type("[name=price]", "180");
  await page.type(day(), "2026-12-30");
  assert.equal(page.text("#wait"), "At the same price, the wait doesn't change.");
  await page.submit("#ask-form");
  assert.equal(page.last("POST /nod/api/requests/10/edit").body.offer_ends, "2026-12-30");

  // one that is over stays as it is unless it's changed, and blank is none
  r = req({ state: "parked", parked_until: at(9 * D), offer_ends: "2026-12-01" });
  await page.app.go("/nod/r/10?edit=1");
  assert.deepEqual([day().value, day().min], ["2026-12-01", "2026-12-01"]);
  assert.equal(page.text("#wait"), "It still comes back Dec 25.");
  await page.type(day(), "2026-12-20");
  assert.equal(page.text("#wait"), "It still comes back Dec 25, after the offer ends.");
  await page.type(day(), "");
  await page.submit("#ask-form");
  assert.equal(page.last("POST /nod/api/requests/10/edit").body.offer_ends, "");
});

test("asking again takes along an offer that isn't over", async (t) => {
  let r = req({ state: "refused", ended_at: at(-D), offer_ends: "2026-12-15" });
  const page = await boot({ path: "/nod/ask?again=10", routes: { "GET /nod/api/requests/10": () => [200, r] } });
  t.after(page.stop);
  assert.equal(page.q("[name=offer_ends]").value, "");
  r = { ...r, offer_ends: "2026-12-18" };
  await page.app.go("/nod/ask?again=10&cents=17000");
  assert.equal(page.q("[name=offer_ends]").value, "2026-12-18");
});

test("each list and card says when it ends, and that it did", async (t) => {
  const cooling = theirs({ id: 21, title: "Skis", state: "cooling", decide_after: at(3 * D), offer_ends: "2026-12-17" });
  const waiting = theirs({ offer_ends: "2026-12-16" });
  const page = await boot({ path: "/nod", routes: {
    "GET /nod/api/home": () => [200, home({
      mine: [req({ state: "approved", approved_cents: 18000, approval_ends: at(5 * D), offer_ends: "2026-12-20" }), req({ id: 11, title: "Kettle", offer_ends: "2026-12-15" })],
      ended: [req({ id: 12, title: "Lamp", state: "refused", ended_at: at(-D), offer_ends: "2026-12-18" })],
      decide: [waiting], sleeping: [cooling] })],
    "GET /nod/api/requests/21": () => [200, cooling],
    "GET /nod/api/requests/10": [200, req({ state: "bought", bought_at: at(-D), actual_cents: 18000, ended_at: at(-D), offer_ends: "2026-12-18",
      events: [{ kind: "edited", by_id: 1, by: "James", at: at(-D), data: { changes: [{ field: "offer_ends", from: null, to: "2026-12-18" }] } },
        { kind: "edited", by_id: 1, by: "James", at: at(-D), data: { changes: [{ field: "offer_ends", from: "2026-12-18", to: null }] } }] })],
  } });
  t.after(page.stop);
  assert.match(page.text('[data-id="10"]'), /5 days left to buy at keychron\.com, the offer ends Dec 20/);
  assert.match(page.text('[data-id="11"]'), /asked 2 hours ago, the offer ended Dec 15/);
  assert.doesNotMatch(page.text('[data-id="12"]'), /offer/);

  await page.app.go("/nod/decide");
  assert.equal(page.text(".card .offer"), "the offer ends today");
  assert.match(page.text('[data-id="21"]'), /until you can say yes, the offer ends tomorrow/);
  await page.app.go("/nod/r/21");
  assert.equal(page.text(".card .offer"), "the offer ends tomorrow, before the wait is over");
  assert.equal(page.text(".card .offer b"), "the offer ends tomorrow");

  // once it's bought only the history has it
  await page.app.go("/nod/r/10");
  assert.equal(page.q(".offer"), null);
  assert.match(page.text(), /You changed the last day of the offer from none to Dec 18/);
  assert.match(page.text(), /You changed the last day of the offer from Dec 18 to none/);
});

test("an offer that ends in time says nothing of the wait, and one in a no-buy names it", async (t) => {
  let r = theirs({ id: 21, state: "cooling", decide_after: at(D), offer_ends: "2026-12-20" });
  const page = await boot({ path: "/nod/r/21", routes: { "GET /nod/api/requests/21": () => [200, r] } });
  t.after(page.stop);
  assert.equal(page.text(".card .offer"), "the offer ends Dec 20");
  assert.equal(page.q(".card .offer b"), null, "days away");
  r = { ...r, decide_after: at(9 * D), waits_for_no_buy: true };
  await page.app.go("/nod/r/21");
  assert.equal(page.text(".card .offer"), "the offer ends Dec 20, before the no-buy is over");
  r = { ...r, offer_ends: "2026-12-12" };
  await page.app.go("/nod/r/21");
  assert.equal(page.text(".card .offer"), "the offer ended Dec 12");
});
