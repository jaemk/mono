// things to do before a yes counts (NOD-79): the approver writes them and may
// check them, and the one who asked ticks them off
import { test } from "node:test";
import assert from "node:assert/strict";
import { boot, req, theirs, home, rules, at, flush, fakePush, D, H, JAMES } from "../helpers.mjs";

const PAN = "get rid of a pan";
const STOVE = "clean the stove";
const list = (...done) => [PAN, STOVE].slice(0, done.length).map((what, i) => ({ id: i + 1, what, done: done[i] }));
const mine = (extra) => req({ title: "Pan", price_cents: 2000, state: "todo", todos: list(false, false), todo_check: true, ...extra });
const hers = (extra) => theirs({ title: "Pan", price_cents: 2000, state: "todo", todos: list(false, false), todo_check: true, ...extra });
const event = (kind, data, by = 2) => ({ kind, by: by === 1 ? "James" : "Alex", by_id: by, at: at(-H), data, agent: null });
const tick = async (page, box) => {
  box.click();
  await flush();
};
const boxes = (page) => page.qa(".todos input");

test("a yes can wait for things to be done, which the approver checks", async () => {
  const page = await boot({ path: "/nod/decide", routes: {
    "GET /nod/api/home": [200, home({ decide: [theirs({ id: 20 }), theirs({ id: 21, title: "Rug" })] })],
    "POST /nod/api/requests/20/decide": [200, hers({ id: 20 })],
    "POST /nod/api/requests/20/reopen": [200, {}],
  } });
  const card = page.q('[data-id="20"]');
  await page.click("yes, after...", card);
  const drawer = card.querySelector('[data-drawer="once"]');
  assert.equal(drawer.hidden, false);
  assert.match(page.text('[data-id="20"] [data-drawer="once"]'), /First, Alex has to:/);
  // nothing written yet
  await page.click("yes, once that's done", drawer);
  assert.equal(page.toast(), "Say what Alex has to do first.");
  assert.equal(page.callsTo("POST /nod/api/requests/20/decide").length, 0);

  const first = drawer.querySelector(".rows textarea");
  assert.equal(page.doc.activeElement, first);
  await page.type(first, ` ${PAN}\n or two `);
  await page.click("add another", drawer);
  // a blank one is left out
  await page.click("add another", drawer);
  await page.type(drawer.querySelectorAll(".rows textarea")[1], STOVE);
  await page.type(drawer.querySelector('[aria-label="Note"]'), "it's full in there");
  await page.click("yes, once that's done", drawer);
  assert.deepEqual(page.last("POST /nod/api/requests/20/decide").body, {
    decision: "todo", todos: [`${PAN} or two`, STOVE], check: true, note: "it's full in there", price_cents: 43000 });
  assert.equal(page.toast(), "Yes, once that's done. Alex sees what to do.");
  await page.click("undo", "#toast");
  assert.equal(page.callsTo("POST /nod/api/requests/20/reopen").length, 1);
  page.stop();
});

test("or it's approved by itself, without checking", async () => {
  const page = await boot({ path: "/nod/r/20", routes: {
    "GET /nod/api/requests/20": [200, theirs({ every: "month", price_cents: 300 })],
    "POST /nod/api/requests/20/decide": [200, hers()],
  } });
  await page.click("yes, after...");
  const drawer = page.q('[data-drawer="once"]');
  await page.type(drawer.querySelector(".rows textarea"), PAN);
  drawer.querySelector('input[value="go"]').click();
  await page.click("yes, once that's done");
  const { check, todos, every } = page.last("POST /nod/api/requests/20/decide").body;
  assert.deepEqual([check, todos, every], [false, [PAN], "month"]);
  page.stop();
});

test("enter goes to the next thing to do, up to ten", async () => {
  const page = await boot({ path: "/nod/r/20", routes: { "GET /nod/api/requests/20": [200, theirs()] } });
  await page.click("yes, after...");
  const rows = () => page.qa(".rows textarea");
  const enter = (box, extra = {}) => {
    const e = new page.w.KeyboardEvent("keydown", { key: "Enter", cancelable: true, bubbles: true, ...extra });
    box.dispatchEvent(e);
    return e.defaultPrevented;
  };
  // after a blank one there is nothing to add
  assert.equal(enter(rows()[0]), true);
  assert.equal(rows().length, 1);
  assert.equal(enter(rows()[0], { key: "a" }), false);
  for (let n = 0; n < 12; n++) {
    await page.type(rows().at(-1), `thing ${n}`);
    enter(rows().at(-1));
  }
  assert.equal(rows().length, 10);
  assert.equal(page.button("add another").hidden, true);
  enter(rows()[3]);
  assert.equal(page.doc.activeElement, rows()[4]);
  page.stop();
});

test("the one who asked ticks them off at home", async () => {
  const push = fakePush({ permission: "granted", endpoint: "https://push.example/1" });
  let now = mine();
  const page = await boot({ push, routes: {
    "GET /nod/api/home": () => [200, home({ mine: [now] })],
    "POST /nod/api/requests/10/todo": ({ todo, done }) => {
      const todos = now.todos.map((t) => (t.id === todo ? { ...t, done } : t));
      now = mine({ todos, state: todos.every((t) => t.done) ? "waiting" : "todo" });
      return [200, now];
    },
  } });
  assert.match(page.text(), /To do first Pan yes, once this is done and Alex checked it \$20 get rid of a pan clean the stove/);
  assert.equal(page.q(".tag.todo .cover").getAttribute("href"), "/nod/r/10");
  push.notify("/nod/r/10");
  await tick(page, boxes(page)[0]);
  assert.deepEqual(page.last("POST /nod/api/requests/10/todo").body, { todo: 1, done: true });
  assert.equal(page.toast(), "Done. 1 to go.");
  assert.equal(push.notes.length, 0);
  assert.deepEqual(boxes(page).map((b) => b.checked), [true, false]);
  await tick(page, boxes(page)[0]);
  assert.equal(page.toast(), "Not done yet, then.");
  await tick(page, boxes(page)[0]);
  await tick(page, boxes(page)[1]);
  // someone checks it, so there is nothing to ask first
  assert.deepEqual(page.confirms, []);
  assert.equal(page.toast(), "Done, and waiting for Alex to check.");
  assert.match(page.text(), /Waiting on Alex Pan done, to be checked/);
  page.stop();
});

test("the last one asks first when it gets the yes", async () => {
  const one = mine({ todos: list(true, false), todo_check: false });
  const routes = {
    "GET /nod/api/requests/10": [200, one],
    "POST /nod/api/requests/10/todo": [200, { ...one, state: "approved", approved_cents: 2000, approval_ends: at(14 * D) }],
  };
  const no = await boot({ path: "/nod/r/10", routes, confirmAnswer: false });
  assert.match(no.text(), /yes, once it's done, 1 of 2 so far/);
  assert.match(no.text(), /First, you have to: get rid of a pan clean the stove It's approved once that's done\./);
  await tick(no, boxes(no)[1]);
  assert.deepEqual(no.confirms, ["Is all of it done? This approves Pan."]);
  assert.equal(boxes(no)[1].checked, false);
  assert.equal(no.callsTo("POST /nod/api/requests/10/todo").length, 0);
  no.stop();

  const yes = await boot({ path: "/nod/r/10", routes });
  // the first can be taken back without a word
  await tick(yes, boxes(yes)[0]);
  assert.deepEqual(yes.confirms, []);
  await tick(yes, boxes(yes)[1]);
  assert.equal(yes.toast(), "Approved. You have until Dec 30 to buy it.");
  // a mark that didn't get there isn't one
  yes.route("POST /nod/api/requests/10/todo", "offline");
  await tick(yes, boxes(yes)[1]);
  assert.equal(boxes(yes)[1].checked, false);
  assert.match(yes.toast(), /can't reach nod/);
  yes.stop();
});

test("a request with something to do first can be edited, which takes the yes back", async () => {
  const page = await boot({ path: "/nod/r/10", routes: {
    "GET /nod/api/requests/10": [200, mine({ todos: list(false) })],
    "POST /nod/api/requests/10/edit": [200, mine({ state: "waiting", todos: [] })],
  } });
  await page.click("edit");
  assert.equal(page.text("#edit-tell"), "Alex said yes to it as it is, so a change asks Alex to decide again.");
  await page.type('[name="price"]', "25");
  await page.submit("#ask-form");
  assert.equal(page.last("POST /nod/api/requests/10/edit").body.price_cents, 2500);
  assert.equal(page.toast(), "Saved. Alex decides again.");
  assert.equal(page.path(), "/nod/r/10");
  // nothing changed, so the yes stands
  page.route("POST /nod/api/requests/10/edit", [200, mine({ todos: list(false) })]);
  await page.click("edit");
  await page.submit("#ask-form");
  assert.equal(page.toast(), "Saved.");
  page.stop();
});

test("a request with something to do first can be let go", async () => {
  const page = await boot({ path: "/nod/r/10", routes: {
    "GET /nod/api/requests/10": [200, mine({ every: "month", todos: list(false) })],
    "POST /nod/api/requests/10/withdraw": [200, {}],
  } });
  assert.match(page.text(), /yes, once it's done \$20/);
  assert.match(page.text(), /Alex checks once that's done\./);
  await page.click("withdraw");
  assert.equal(page.toast(), "Withdrawn.");
  page.stop();
});

test("the approver checks what was done, and yes or not yet", async () => {
  const done = hers({ state: "waiting", todos: list(true, true) });
  const page = await boot({ path: "/nod/decide", routes: {
    "GET /nod/api/home": [200, home({ decide: [done] })],
    "POST /nod/api/requests/20/not-done": [200, hers()],
  } });
  assert.match(page.text(".card"), /Alex did what was asked: get rid of a pan, done clean the stove, done/);
  assert.equal(page.qa(".todos input").length, 0);
  assert.throws(() => page.button("yes, after..."));
  await page.click("not done yet");
  const drawer = page.q('[data-drawer="not_done"]');
  await page.click("tell Alex");
  assert.equal(page.toast(), "Tick what isn't done yet.");
  drawer.querySelectorAll('input[type="checkbox"]')[1].click();
  await page.type(drawer.querySelector("textarea"), "still greasy");
  await page.click("tell Alex");
  assert.deepEqual(page.last("POST /nod/api/requests/20/not-done").body, { todos: [2], note: "still greasy" });
  assert.equal(page.toast(), "Told Alex it isn't done yet. It comes back once it is.");
  page.stop();
});

test("with one thing to check there is none to pick", async () => {
  const page = await boot({ path: "/nod/r/20", routes: {
    "GET /nod/api/requests/20": [200, hers({ state: "waiting", todos: list(true) })],
    "POST /nod/api/requests/20/not-done": [200, hers({ todos: list(false) })],
  } });
  assert.match(page.text(), /waiting on you to check/);
  await page.click("not done yet");
  assert.match(page.text('[data-drawer="not_done"]'), /^It goes back to Alex, and to you once it's done\./);
  await page.click("tell Alex");
  assert.deepEqual(page.last("POST /nod/api/requests/20/not-done").body, { todos: [1], note: "" });
  page.stop();
});

test("the approver can change the list, say yes anyway, or take it back", async () => {
  const page = await boot({ path: "/nod/r/20", routes: {
    "GET /nod/api/requests/20": [200, hers({ todos: list(true, false), todo_check: false })],
    "POST /nod/api/requests/20/decide": [200, hers({ approval_ends: at(14 * D) })],
    "POST /nod/api/requests/20/reopen": [200, {}],
  } });
  assert.match(page.text(), /First, Alex has to: get rid of a pan, done clean the stove, not done yet It's approved once that's done\./);
  assert.equal(page.q(".back").getAttribute("href"), "/nod/decide");
  await page.click("edit the list");
  const drawer = page.q('[data-drawer="once"]');
  const left = drawer.querySelector(".rows textarea");
  // what is done isn't up for a change, and stays on it
  assert.deepEqual([drawer.querySelectorAll(".rows textarea").length, left.value], [1, STOVE]);
  assert.equal(drawer.querySelector('input[value="go"]').checked, true);
  await page.type(left, "");
  await page.click("save", drawer);
  assert.equal(page.toast(), "Leave something to do, or say yes anyway.");
  await page.type(left, "clean the oven");
  drawer.querySelector('input[value="check"]').click();
  await page.click("save", drawer);
  const sent = page.last("POST /nod/api/requests/20/decide").body;
  assert.deepEqual([sent.todos, sent.check], [[PAN, "clean the oven"], true]);
  assert.equal(page.toast(), "Saved.");

  await page.click("yes anyway");
  assert.deepEqual(page.last("POST /nod/api/requests/20/decide").body, { decision: "yes", anyway: true, price_cents: 2000 });
  assert.equal(page.toast(), "Approved. Alex has until Dec 30 to buy it.");
  await page.click("take back your yes");
  assert.deepEqual(page.confirms, ["Take back your yes? Alex is told there's nothing to do for it for now."]);
  assert.equal(page.toast(), "Taken back.");
  page.stop();
});

test("what waits for something is among what was decided", async () => {
  const page = await boot({ path: "/nod/decide", routes: {
    "GET /nod/api/home": [200, home({ decided: [hers({ todos: list(true, false) }), hers({ id: 21, title: "Mug", todos: list(false) })] })],
  } });
  assert.match(page.text(), /Pan yes, once it's done, 1 of 2 so far/);
  assert.match(page.text(), /Mug yes, once it's done \$20/);
  page.stop();
});

test("each step is in the history", async () => {
  const events = [
    event("todo", { items: [PAN, STOVE], check: false, amount_cents: 2000, changed: false, note: "please" }),
    event("done", { what: PAN }, 1),
    event("undone", { what: PAN }, 1),
    event("todo", { items: [PAN], check: true, amount_cents: 2000, changed: true, note: null }),
    event("not_done", { items: [PAN], note: "it's still there" }),
    event("approved", { amount_cents: 2000, todos_done: true }),
    event("reopened", { from: "todo" }),
    event("approved", { amount_cents: 2000, anyway: true, note: null }),
  ];
  const page = await boot({ path: "/nod/r/10", routes: {
    "GET /nod/api/requests/10": [200, mine({ state: "bought", bought_at: at(-H), actual_cents: 2000, todos: list(true), events })],
  } });
  const lines = page.qa(".history li").map((li) => [...li.childNodes].slice(0, -1).map((n) => n.textContent));
  assert.deepEqual(lines, [
    ["Alex said yes, once this is done, without checking", `${PAN}\n${STOVE}\n\nplease`],
    ["You marked this done", PAN],
    ["You marked this not done after all", PAN],
    ["Alex changed what to do first", PAN],
    ["Alex said this isn't done yet", `${PAN}\n\nit's still there`],
    ["Alex's yes counts, now that it's done"],
    ["Alex took back the yes"],
    ["Alex said yes, done or not"],
  ]);
  // once it's bought, that is where it is
  assert.equal(page.q(".to-do"), null);
  page.stop();
});

test("an approver reads that their own yes counts", async () => {
  const page = await boot({ path: "/nod/r/20", routes: {
    "GET /nod/api/requests/20": [200, hers({ state: "approved", approved_cents: 2000, approval_ends: at(D), todos: list(true),
      events: [event("approved", { amount_cents: 2000, todos_done: true }, 1)] })],
  } });
  assert.match(page.text(), /Alex did what was asked: get rid of a pan, done/);
  assert.match(page.text(".history"), /Your yes counts, now that it's done/);
  page.stop();
});

test("a new ask like one with something to do first says so", async () => {
  const page = await boot({ path: "/nod/ask", routes: {
    "GET /nod/api/rules": [200, rules({ earlier: [mine({ decided_by: { name: "Alex", mine: false } })] })],
  } });
  await page.type('[name="title"]', "pan");
  assert.match(page.text(), /Alex already said yes to Pan, once you've done what was asked\./);
  page.stop();
});

test("once the partner left, one that needs no check can still be approved", async () => {
  const me = { ...JAMES, partner: null, former: "Alex" };
  const page = await boot({ me, routes: {
    "GET /nod/api/home": [200, home({ ...me, mine: [mine({ todo_check: false }), mine({ id: 11, title: "Mug" })] })],
  } });
  assert.match(page.text(), /Pan approved once it's done, 0 of 2 so far/);
  assert.match(page.text(), /Mug nobody to decide on it/);
  page.stop();
});
