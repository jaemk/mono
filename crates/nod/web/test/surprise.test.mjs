// A gift for the partner, who sees what it is only from a day on (NOD-94).
import { test } from "node:test";
import assert from "node:assert/strict";
import { boot, fakeStorage, home, req, theirs, at, H, D } from "../helpers.mjs";

const ASK = "POST /nod/api/requests";
const RECORD = "POST /nod/api/requests/record";
const pick = (page, name, value) => {
  const i = page.q(`input[name=${name}][value="${value}"]`);
  i.checked = true;
  i.dispatchEvent(new page.w.Event("change", { bubbles: true }));
};
const tick = (page) => page.click(page.q("#is-gift"));
/** What the form `id` asks for now. */
const asked = (page, id) => page.qa(`${id} label.field, ${id} fieldset`).filter((n) => !n.closest("[hidden]"))
  .map((n) => n.querySelector("span, legend").textContent);
/** My gift, as only I see it. */
const shears = (extra) => req({ id: 5, title: "Garden shears", price_cents: 4900, category: "home", link: "https://felco.example/2", why: "Hers are blunt.",
  use: null, checked: null, hidden_until: "2027-01-02", ...extra });
/** The same as Alex would see one of mine: here, one for me. */
const mystery = (extra) => theirs({ id: 20, title: "A gift for you", price_cents: 4900, category: "gift", link: null, why: null, use: null, checked: null,
  hidden_until: "2027-01-02", ...extra });

test("a gift is asked for with the day the partner sees what it is", async (t) => {
  const page = await boot({ path: "/nod/ask", routes: { [ASK]: [200, shears()], "GET /nod/api/requests/5": [200, shears()] } });
  t.after(page.stop);
  await page.type("[name=title]", "Garden shears");
  await page.type("[name=price]", "49");
  const plain = ["What do you want?", "Price", "How often is it paid?", "Category", "Link", "Why now?", "Last day of the offer", "What does it replace?",
    "How often will you use it?", "Could it be used or borrowed?"];
  assert.deepEqual(asked(page, "#ask-form"), plain);
  assert.equal(page.text(".gift-fields"), "it's a gift for Alex");
  await tick(page);
  assert.deepEqual(asked(page, "#ask-form"), ["What do you want?", "Price", "Alex sees what it is on", "Category", "Link", "Anything to add?",
    "Last day of the offer"]);
  assert.match(page.text(".gift-fields"), /Pick a day after you've given it\. Until then, Alex sees the price and your comments, but not what it is\./);
  assert.equal(page.q("[name=why]").getAttribute("placeholder"), "optional, Alex sees it with the rest");
  // the list of wants is one that Alex sees
  assert.equal(page.q("#want-it").closest("[hidden]") !== null, true);
  // and it can be taken back
  await tick(page);
  assert.deepEqual(asked(page, "#ask-form"), plain);
  assert.equal(page.q("#want-it").closest("[hidden]"), null);
  await tick(page);

  pick(page, "category", "home");
  await page.submit("#ask-form");
  assert.equal(page.toast(), "Pick the day Alex sees what it is.");
  assert.equal(page.callsTo(ASK).length, 0);
  const day = page.q("[name=hidden_until]");
  assert.deepEqual([day.value, day.min, day.max], ["", "2026-12-17", "2027-12-16"]);
  await page.type(day, "2027-01-02");
  await page.type("[name=link]", "felco.example/2");
  await page.submit("#ask-form");
  // under a name that a server which would show it refuses
  assert.deepEqual(page.last(ASK).body, { hidden_title: "Garden shears", hidden_until: "2027-01-02", link: "https://felco.example/2", price_cents: 4900,
    category: "home", why: "", replaces: "", use: "", checked: "" });
  assert.equal(page.path(), "/nod/r/5");
});

test("a half-written gift is one when it's picked up again, here or as one already bought", async (t) => {
  const storage = fakeStorage();
  const page = await boot({ path: "/nod/ask", storage });
  t.after(page.stop);
  await page.type("[name=title]", "Garden shears");
  pick(page, "pays", "monthly");
  await tick(page);
  await page.type("[name=hidden_until]", "2027-01-02");
  await page.app.go("/nod");
  await page.app.go("/nod/ask");
  assert.equal(page.q("#is-gift").checked, true);
  assert.equal(page.q("[name=hidden_until]").value, "2027-01-02");
  assert.ok(asked(page, "#ask-form").includes("Alex sees what it is on"));
  await page.click("record it");
  assert.equal(page.q("#is-gift").checked, true);
  assert.equal(page.q("[name=hidden_until]").value, "2027-01-02");
  assert.equal(page.q("input[name=pays]:checked").value, "once", "a gift isn't a subscription");

  // a day that has come by now is picked anew
  storage.setItem("nod.draft", JSON.stringify({ member: 1, fields: { title: "Rake", gift: "yes", hidden_until: "2026-12-16" } }));
  await page.app.go("/nod/ask");
  assert.deepEqual([page.q("#is-gift").checked, page.q("[name=hidden_until]").value], [true, ""]);
  // nor is what isn't one kept as one
  await tick(page);
  assert.ok(!("gift" in JSON.parse(storage.items.get("nod.draft")).fields));
});

test("what Alex sees anyway can't be a gift, or be logged as one", async (t) => {
  const page = await boot({ path: "/nod/ask", routes: { "GET /nod/api/wants": [200, { wants: [{ id: 4, title: "Tent", price_cents: 24000, link: null,
    note: null, every: null, by: "me" }], partner: [] }] } });
  t.after(page.stop);
  await page.type("[name=title]", "Seeds");
  await page.type("[name=price]", "8");
  pick(page, "category", "home");
  assert.equal(page.q("#log-small").hidden, false);
  await tick(page);
  assert.equal(page.text("#wait"), "$10 or under doesn't need asking, and Alex sees small buys. Log it once you've given it.");
  assert.equal(page.q("#log-small").hidden, true);
  assert.equal(page.q("[name=hidden_until]").closest("label").hidden, true);
  assert.equal(page.text("#ask-month"), "");
  await page.submit("#ask-form");
  assert.equal(page.toast(), "Alex sees small buys. Log it once you've given it.");
  assert.equal(page.callsTo("POST /nod/api/small-buys").length, 0);

  await page.app.go("/nod/bought?draft=1");
  assert.equal(page.text("#bought-tell"), "$10 or under doesn't need asking, and Alex sees small buys. Log it once you've given it.");
  assert.equal(page.q("#bought-form [type=submit]").hidden, true);
  await page.submit("#bought-form");
  assert.equal(page.toast(), "Alex sees small buys. Log it once you've given it.");
  assert.equal(page.callsTo("POST /nod/api/small-buys").length, 0);

  // something on the list of wants
  await page.app.go("/nod/ask?want=4");
  assert.equal(page.q("#is-gift"), null);
  await page.click("record it");
  assert.equal(page.q("#is-gift"), null);
});

test("a gift bought without asking is recorded as one", async (t) => {
  const page = await boot({ path: "/nod/bought", routes: { [RECORD]: [200, shears({ state: "bought", unasked: true, bought_at: at(0), actual_cents: 4900, ended_at: at(0) })],
    "GET /nod/api/requests/5": [200, shears({ state: "bought", unasked: true, bought_at: at(0), actual_cents: 4900, ended_at: at(0) })] } });
  t.after(page.stop);
  await page.type("[name=title]", "Garden shears");
  await page.type("[name=price]", "49");
  pick(page, "category", "home");
  // a subscription can't be one
  pick(page, "pays", "monthly");
  assert.equal(page.q(".gift-fields").hidden, true);
  pick(page, "pays", "once");
  await tick(page);
  assert.deepEqual(asked(page, "#bought-form"), ["What did you buy?", "What it cost", "Bought on", "Alex sees what it is on", "Category", "Link",
    "Anything to add?"]);
  assert.equal(page.text("#bought-tell"), "Alex is told that you bought a gift without asking. It counts toward your spending.");
  await page.submit("#bought-form");
  assert.equal(page.toast(), "Pick the day Alex sees what it is.");
  await page.type("[name=hidden_until]", "2027-01-02");
  await page.type("[name=why]", "Hers are blunt.");
  await page.submit("#bought-form");
  assert.deepEqual(page.last(RECORD).body, { hidden_title: "Garden shears", hidden_until: "2027-01-02", price_cents: 4900, category: "home", why: "Hers are blunt." });
  assert.equal(page.toast(), "Saved. Alex will be told.");
});

test("an edit of a gift leaves its day, and asking again may move it", async (t) => {
  let r = shears({ state: "cooling", decide_after: at(D) });
  const page = await boot({ path: "/nod/r/5?edit=1", routes: { "GET /nod/api/requests/5": () => [200, r], "POST /nod/api/requests/5/edit": () => [200, r],
    "POST /nod/api/requests/5/again": () => [200, shears({ id: 6 })], "GET /nod/api/requests/6": [200, shears({ id: 6 })] } });
  t.after(page.stop);
  assert.match(page.text("#ask-form"), /^Alex sees what it is on Jan 2\./);
  assert.equal(page.q("#ask-form .gift-fields"), null);
  assert.deepEqual(asked(page, "#ask-form"), ["What do you want?", "Price", "Category", "Link", "Anything to add?", "Last day of the offer"]);
  await page.type("[name=price]", "9");
  assert.equal(page.text("#wait"), "$10 or under doesn't need asking, and Alex sees small buys. Withdraw this, and log it once you've given it.");
  await page.type("[name=price]", "55");
  await page.type("[name=why]", "");
  await page.submit("#ask-form");
  assert.deepEqual(page.last("POST /nod/api/requests/5/edit").body, { hidden_title: "Garden shears", link: "https://felco.example/2", price_cents: 5500,
    category: "home", why: "", replaces: "", use: "", checked: "", offer_ends: "" });

  r = shears({ state: "refused", ended_at: at(-D) });
  await page.app.go("/nod/ask?again=5");
  assert.equal(page.q("#is-gift"), null, "it stays one");
  assert.equal(page.q("[name=hidden_until]").value, "2027-01-02");
  await page.type("[name=hidden_until]", "2027-02-14");
  await page.submit("#ask-form");
  const { draft } = page.last("POST /nod/api/requests/5/again").body;
  assert.deepEqual([draft.hidden_title, draft.hidden_until, "title" in draft], ["Garden shears", "2027-02-14", false]);

  // one that Alex has seen is like any other, with what it wasn't asked
  // still blank
  r = shears({ state: "refused", ended_at: at(-D), hidden_until: null });
  await page.app.go("/nod/ask?again=5");
  assert.equal(page.q(".gift-fields"), null);
  assert.ok(!asked(page, "#ask-form").includes("How often will you use it?"));
  assert.equal(page.q("[name=why]").getAttribute("placeholder"), "optional");
  await page.submit("#ask-form");
  const { draft: seen } = page.last("POST /nod/api/requests/5/again").body;
  assert.deepEqual([seen.title, seen.use, "hidden_until" in seen], ["Garden shears", "", false]);
});

test("whoever asked sees until when it's hidden, and can move the day or show it", async (t) => {
  let r = shears({ events: [{ kind: "asked", by_id: 1, by: "James", at: at(-2 * D), data: { price_cents: 4900, wait_hours: 0, hidden_until: "2026-12-28" } },
    { kind: "gift_day", by_id: 1, by: "James", at: at(-D), data: { from: "2026-12-28", until: "2027-01-02" } },
    { kind: "edited", by_id: 1, by: "James", at: at(-H), data: { changes: [{ field: "price_cents", from: 4500, to: 4900 }, { field: "gift" }] } }] });
  const routes = { "GET /nod/api/home": () => [200, home({ mine: [r] })],
    "GET /nod/api/requests/5": () => [200, r],
    "POST /nod/api/requests/5/hidden": (body) => {
      r = { ...r, hidden_until: body.until || null, events: [...r.events, { kind: "shown", by_id: 1, by: "James", at: at(0), data: {} }] };
      return [200, r];
    } };
  let page = await boot({ path: "/nod", confirmAnswer: false, routes });
  t.after(() => page.stop());
  assert.match(page.text('[data-id="5"]'), /Garden shears asked 2 hours ago, hidden until Jan 2/);
  await page.app.go("/nod/r/5");
  assert.equal(page.text("h1"), "Garden shears");
  assert.equal(page.text("[data-gift]"), "Alex sees what it is on Jan 2.");
  assert.equal(page.text(".answers"), "Hers are blunt.");
  assert.match(page.text(".history"), /You asked for \$49, no wait, hidden until Dec 28/);
  assert.match(page.text(".history"), /You moved the day Alex sees what it is from Dec 28 to Jan 2/);
  assert.match(page.text(".history"), /You changed the price from \$45 to \$49, what it is/);
  assert.equal(page.q("#comment").getAttribute("placeholder"), "add a comment, which Alex sees now");

  const drawer = () => page.q('[data-drawer="hidden"]');
  assert.equal(drawer().hidden, true);
  await page.click("change when Alex sees it");
  assert.equal(drawer().hidden, false);
  const day = drawer().querySelector("input");
  assert.deepEqual([day.value, day.min], ["2027-01-02", "2026-12-17"]);
  await page.type(day, "");
  await page.click("save");
  assert.equal(page.toast(), "Pick the day Alex sees what it is.");
  await page.type(day, "2027-01-09");
  await page.click("save");
  assert.deepEqual(page.last("POST /nod/api/requests/5/hidden").body, { until: "2027-01-09" });
  assert.equal(page.toast(), "Saved. Alex sees what it is on Jan 9.");

  // showing it is for good, so it asks
  await page.click("change when Alex sees it");
  await page.click("let Alex see it now");
  assert.deepEqual(page.confirms.at(-1), "Let Alex see what it is now? It can't be hidden again.");
  assert.equal(page.callsTo("POST /nod/api/requests/5/hidden").length, 1);
  page.stop();
  page = await boot({ path: "/nod/r/5", routes });
  await page.click("change when Alex sees it");
  await page.click("let Alex see it now");
  assert.deepEqual(page.last("POST /nod/api/requests/5/hidden").body, { until: "" });
  assert.equal(page.toast(), "Alex can see what it is now.");
  assert.equal(page.q("[data-gift]"), null);
  assert.equal(drawer(), null);
  assert.match(page.text(".history"), /You let Alex see what it is/);
  assert.equal(page.q("#comment").getAttribute("placeholder"), "add a comment");
});

test("a gift that was bought isn't rated while it's hidden, and one drawer is open at a time", async (t) => {
  const r = shears({ state: "bought", asked_at: at(-41 * D), bought_at: at(-40 * D), actual_cents: 4900, ended_at: at(-40 * D), return_by: null });
  const page = await boot({ path: "/nod/r/5", routes: { "GET /nod/api/requests/5": () => [200, r] } });
  t.after(page.stop);
  assert.doesNotMatch(page.text(), /Worth it/);
  const open = () => page.qa(".card [data-drawer]").filter((d) => !d.hidden).map((d) => d.dataset.drawer);
  await page.click("change when Alex sees it");
  assert.deepEqual(open(), ["hidden"]);
  await page.click("correct cost or day");
  assert.deepEqual(open(), ["correct"]);
  await page.click("set a return day");
  assert.deepEqual(open(), ["return_by"]);
  await page.click("change when Alex sees it");
  assert.deepEqual(open(), ["hidden"]);
  await page.click("change when Alex sees it");
  assert.deepEqual(open(), []);
});

test("whom it's for decides by the price, and sees when they will know", async (t) => {
  let r = mystery();
  const page = await boot({ path: "/nod/decide", routes: { "GET /nod/api/home": () => [200, home({ decide: [r], sleeping: [mystery({ id: 21, state: "cooling", decide_after: at(D) })] })],
    "GET /nod/api/requests/20": () => [200, r], "POST /nod/api/requests/20/decide": () => [200, r] } });
  t.after(page.stop);
  const card = page.q('.card-wrap[data-id="20"]');
  assert.equal(page.text(".card h2"), "A gift for you");
  assert.equal(page.text(".card [data-gift]"), "You'll see what it is on Jan 2.");
  assert.doesNotMatch(page.text(".card"), /null|undefined|Would be used|Replaces/);
  assert.equal(page.q(".card .answers"), null);
  // they wouldn't buy their own
  assert.equal(page.q('[data-act="buy_for"]'), null);
  await page.click(card.querySelector('[data-act="no"]'));
  await page.click(card.querySelector('[data-act="no-send"]'));
  assert.equal(page.toast(), "Said no to a gift for you.");

  // nor is it an idea for a gift to whoever asked
  r = mystery({ state: "refused", ended_at: at(0), events: [
    { kind: "recorded", by_id: 2, by: "Alex", at: at(-3 * D), data: { price_cents: 4900, hidden_until: "2027-01-02" } },
    { kind: "gift_day", by_id: 2, by: "Alex", at: at(-2 * D), data: { from: "2027-01-02", until: "2027-01-05" } },
    { kind: "shown", by_id: 2, by: "Alex", at: at(-D), data: {} }, { kind: "shown", by_id: null, by: null, at: at(-D), data: {} }] });
  await page.app.go("/nod/r/20");
  assert.doesNotMatch(page.text(".card"), /mark as a gift|change when/);
  assert.match(page.text(".history"), /Alex bought it for \$49, without asking, hidden until Jan 2/);
  assert.match(page.text(".history"), /Alex moved the day you see what it is from Jan 2 to Jan 5/);
  assert.match(page.text(".history"), /Alex let you see what it is/);
  assert.match(page.text(".history"), /You can see what it is/);
  assert.equal(page.q("#comment").getAttribute("placeholder"), "add a comment");
  // from that day on it's like any other
  r = theirs({ id: 20, title: "Garden shears", use: null, checked: null, hidden_until: null });
  await page.app.go("/nod/r/20");
  assert.equal(page.q("[data-gift]"), null);
  assert.equal(page.text(".answers"), r.why);
});

test("once its day came, a gift is like any other purchase", async (t) => {
  const page = await boot({ path: "/nod/r/5", routes: { "GET /nod/api/requests/5": [200, shears({ state: "bought", bought_at: at(-D), actual_cents: 4900, ended_at: at(-D),
    hidden_until: null, events: [{ kind: "shown", by_id: null, by: null, at: at(-D), data: {} }] })] } });
  t.after(page.stop);
  assert.match(page.text(".history"), /Alex can see what it is/);
  assert.doesNotMatch(page.text(".card"), /change when|sees what/);
});

test("an edit of what is no gift says nothing of one", async (t) => {
  // as from a server a deploy hasn't reached yet, which gives no such day
  const page = await boot({ path: "/nod/r/10?edit=1", routes: { "GET /nod/api/requests/10": [200, req()], "POST /nod/api/requests/10/edit": [200, req()] } });
  t.after(page.stop);
  assert.equal(page.q(".gift-fields"), null);
  await page.submit("#ask-form");
  const { body } = page.last("POST /nod/api/requests/10/edit");
  assert.equal(body.title, "Mechanical keyboard");
  assert.ok(!("hidden_title" in body) && !("hidden_until" in body));
});
