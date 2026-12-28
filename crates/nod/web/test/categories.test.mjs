// what each one's purchases are sorted into, which either can change (NOD-85)
import { test } from "node:test";
import assert from "node:assert/strict";
import { boot, req, rules } from "../helpers.mjs";

const POST = "POST /nod/api/categories";
const LISTS = { mine: ["clothes", "tech", "other"], partner: ["climbing", "home"] };
const settings = (lists = LISTS, after = lists) => boot({ path: "/nod/settings", routes: {
  "GET /nod/api/rules": [200, rules({ categories: lists })],
  [POST]: [200, { categories: after }],
} });
const list = (page, who) => page.q(`#categories [data-who="${who}"]`);
const names = (page, who) => [...list(page, who).querySelectorAll(".row input")];
const choices = (page) => page.qa('[name="category"]').map((i) => i.value);

test("a request is sorted into one's own", async (t) => {
  const page = await boot({ path: "/nod/ask", routes: { "GET /nod/api/rules": [200, rules({ categories: LISTS })] } });
  t.after(page.stop);
  assert.deepEqual(choices(page), LISTS.mine);
});

test("a server without them has the usual ones", async (t) => {
  const page = await boot({ path: "/nod/ask" });
  t.after(page.stop);
  assert.ok(choices(page).includes("food and drink"));
  await page.app.go("/nod/settings");
  assert.equal(page.$("categories"), null);
});

test("one it was in that is off the list by now can stay", async (t) => {
  const page = await boot({ path: "/nod/r/10?edit=1", routes: {
    "GET /nod/api/rules": [200, rules({ categories: LISTS })],
    "GET /nod/api/requests/10": [200, req({ category: "garden" })],
  } });
  t.after(page.stop);
  assert.deepEqual(choices(page), [...LISTS.mine, "garden"]);
  assert.equal(page.q('[name="category"]:checked').value, "garden");
});

test("mine are added to, renamed, and removed", async (t) => {
  const page = await settings(LISTS, { ...LISTS, mine: ["clothing", "other", "garden"] });
  t.after(page.stop);
  const mine = () => list(page, "mine");
  assert.match(mine().querySelector("summary").textContent, /^Mineclothes, tech, other$/);
  await page.type(names(page, "mine")[0], " clothing ");
  await page.click("remove", mine().querySelectorAll(".row")[1]);
  await page.click("add category", mine());
  assert.equal(page.doc.activeElement, names(page, "mine").at(-1));
  await page.type(names(page, "mine").at(-1), "garden");
  // a blank new one is left out
  await page.click("add category", mine());
  await page.click("save", mine());
  assert.deepEqual(page.last(POST).body, { who: "me", add: ["garden"], remove: ["tech"], rename: [{ from: "clothes", to: "clothing" }] });
  assert.equal(page.toast(), "Saved.");
  assert.deepEqual(names(page, "mine").map((i) => i.value), ["clothing", "other", "garden"]);
  assert.equal(page.doc.activeElement, mine().querySelector("summary"));
});

test("and the partner's, who is told", async (t) => {
  const page = await settings();
  t.after(page.stop);
  assert.match(list(page, "partner").querySelector("summary").textContent, /^Alex'sclimbing, home$/);
  await page.click("remove", list(page, "partner").querySelector(".row"));
  await page.click("save", list(page, "partner"));
  assert.deepEqual(page.last(POST).body, { who: "partner", add: [], remove: ["climbing"], rename: [] });
  assert.equal(page.toast(), "Saved. Alex will be told.");
});

test("nothing changed, and one left without a name", async (t) => {
  const page = await settings();
  t.after(page.stop);
  await page.click("save", list(page, "partner"));
  assert.equal(page.toast(), "Nothing changed.");
  await page.type(names(page, "mine")[1], " ");
  await page.click("save", list(page, "mine"));
  assert.equal(page.toast(), "Name it, or remove it.");
  assert.equal(page.doc.activeElement, names(page, "mine")[1]);
  assert.equal(page.callsTo(POST).length, 1);
});

test("a full list has no more to add", async (t) => {
  const nearly = Array.from({ length: 19 }, (_, i) => `kind ${i}`);
  const page = await settings({ mine: nearly, partner: [...nearly, "last"] });
  t.after(page.stop);
  const add = (who) => page.button("add category", list(page, who));
  assert.equal(add("partner").hidden, true);
  await page.click(add("mine"));
  assert.equal(add("mine").hidden, true);
  await page.click("remove", list(page, "mine").querySelector(".row"));
  assert.equal(add("mine").hidden, false);
});

test("what the server says is wrong is said, and what was typed stays", async (t) => {
  const page = await settings();
  t.after(page.stop);
  page.route(POST, [400, { code: "bad_request", message: "there is a tech already" }]);
  await page.type(names(page, "mine")[0], "tech");
  await page.click("save", list(page, "mine"));
  assert.match(page.toast(), /there is a tech already/);
  assert.equal(names(page, "mine")[0].value, "tech");
});
