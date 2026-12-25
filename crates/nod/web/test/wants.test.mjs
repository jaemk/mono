// Things a member wants and hasn't asked for (NOD-65).
import { test } from "node:test";
import assert from "node:assert/strict";
import { D, at, boot, req, rules } from "../helpers.mjs";

function want(extra = {}) {
  return { id: 7, title: "Lens", price_cents: 65000, every: null, link: "https://www.keh.com/lens", note: "the black one", added: at(-2 * D), ...extra };
}

/** Pick the radio of `form` named `name` with `value`. */
function pick(p, name, value) {
  const input = p.qa(`[name="${name}"]`).find((i) => i.value === value);
  input.checked = true;
  input.dispatchEvent(new p.doc.defaultView.Event("change", { bubbles: true }));
}

test("a want is added, changed, and dropped with a way back", async (t) => {
  let list = [];
  const p = await boot({ path: "/nod/more", routes: {
    "GET /nod/api/wants": () => [200, { wants: list }],
    "POST /nod/api/wants": () => {
      list = [want({ price_cents: null, link: null, note: null })];
      return [200, { id: 7 }];
    },
    "POST /nod/api/wants/7/edit": () => [200, { wants: (list = [want({ price_cents: 1500, every: "month" })]) }],
    "POST /nod/api/wants/7/remove": () => [200, { wants: (list = []) }],
    "POST /nod/api/wants/7/restore": () => [200, { wants: (list = [want()]) }],
  } });
  t.after(p.stop);
  await p.click(p.q('.panel [href="/nod/wants"]'));
  assert.equal(p.path(), "/nod/wants");
  assert.equal(p.doc.title, "things you want - nod");
  assert.match(p.text(), /Nothing here is asked for until you ask\. Alex sees it with their gift ideas\./);
  // with nothing on it yet, the form is there to start with
  await p.submit(".want-form");
  assert.equal(p.toast(), "Say what you want.");
  await p.type('[name="title"]', "Lens");
  await p.type('[name="price"]', "lots");
  await p.submit(".want-form");
  assert.equal(p.toast(), "Type a price, like 32 or 31.99, or leave it blank.");
  await p.type('[name="price"]', "");
  await p.type('[name="link"]', "not a link");
  await p.submit(".want-form");
  assert.equal(p.toast(), "Paste a web address, or leave the link blank.");
  await p.type('[name="link"]', "");
  await p.submit(".want-form");
  assert.deepEqual(p.last("POST /nod/api/wants").body, { title: "Lens", link: "", note: "" });
  assert.equal(p.toast(), "Added.");
  assert.equal(p.text(".tag"), "Lens added Dec 14 ask for it edit remove");
  assert.equal(p.q(".want-form"), null);

  await p.click("edit");
  assert.equal(p.doc.activeElement, p.q('.want-form [name="title"]'));
  // how often it's paid is asked once there's a price
  const pays = p.q('[name="pays"]').closest("fieldset");
  assert.equal(pays.hidden, true);
  await p.type('[name="price"]', "15");
  assert.equal(pays.hidden, false);
  pick(p, "pays", "monthly");
  await p.type('[name="link"]', "keh.com/lens");
  await p.type('[name="note"]', "the black one");
  await p.submit(".want-form");
  assert.deepEqual(p.last("POST /nod/api/wants/7/edit").body,
    { title: "Lens", price_cents: 1500, every: "month", link: "https://keh.com/lens", note: "the black one" });
  assert.equal(p.toast(), "Saved.");
  assert.match(p.text(".tag"), /^Lens added Dec 14, at keh\.com \$15 a month the black one ask for it ?open the shop edit remove$/);
  assert.equal(p.button("open the shop").getAttribute("rel"), "noopener noreferrer");

  await p.click("remove");
  assert.equal(p.toast(), "Removed Lens.");
  assert.equal(p.qa(".tag").length, 0);
  await p.click("undo", "#toast");
  assert.equal(p.toast(), "Lens is back.");
  assert.equal(p.qa(".tag").length, 1);
});

test("a want being written is given up, or asked about before leaving", async (t) => {
  const p = await boot({ path: "/nod/wants", confirmAnswer: false, routes: { "GET /nod/api/wants": [200, { wants: [want({ price_cents: 1500, every: "year" })] }] } });
  t.after(p.stop);
  await p.click("add something");
  assert.equal(p.doc.activeElement, p.q('.want-form [name="title"]'));
  await p.type('[name="title"]', "Hat");
  await p.click("back");
  assert.equal(p.confirms.length, 1);
  assert.equal(p.path(), "/nod/wants");
  await p.click("cancel");
  assert.equal(p.q(".want-form"), null);
  assert.equal(p.doc.activeElement, p.$("add-want"));

  await p.click("edit");
  assert.deepEqual(["title", "price", "link", "note"].map((n) => p.q(`[name="${n}"]`).value), ["Lens", "15", "https://www.keh.com/lens", "the black one"]);
  assert.equal(p.q('[name="pays"]:checked').value, "yearly");
  await p.type('[name="title"]', "Hat");
  await p.click("cancel");
  assert.match(p.text(".tag"), /^Lens/);
  await p.click("back");
  assert.equal(p.confirms.length, 1, "nothing left to lose");
  assert.equal(p.path(), "/nod/more");
});

test("a want is asked for with what's known of it filled in", async (t) => {
  let list = [want()];
  const p = await boot({ path: "/nod/wants", routes: {
    "GET /nod/api/wants": () => [200, { wants: list }],
    "POST /nod/api/requests": () => {
      list = [];
      return [200, req()];
    },
    "GET /nod/api/requests/10": [200, req()],
  } });
  t.after(p.stop);
  await p.click("ask for it");
  assert.equal(p.path(), "/nod/ask?want=7");
  assert.deepEqual(["title", "price", "link", "why"].map((n) => p.q(`[name="${n}"]`).value), ["Lens", "650", "https://www.keh.com/lens", "the black one"]);
  assert.equal(p.$("want-it"), null, "it's on the list already");
  assert.equal(p.button("cancel", "#full-form").getAttribute("href"), "/nod/wants");
  await p.type('[name="why"]', "a trip in March");
  // left half-written, it's still for the same want
  await p.app.go("/nod");
  await p.app.go("/nod/ask");
  assert.match(p.text(), /Picked up where you left off/);
  pick(p, "category", "hobby");
  pick(p, "use", "monthly");
  pick(p, "checked", "no");
  await p.submit("#ask-form");
  assert.deepEqual(p.last("POST /nod/api/requests").body, { title: "Lens", price_cents: 65000, category: "hobby",
    link: "https://www.keh.com/lens", why: "a trip in March", replaces: "", use: "monthly", checked: "no", want: 7 });
  assert.equal(p.path(), "/nod/r/10");
  // a page of one that's gone leads back to the list
  await p.app.go("/nod/ask?want=7");
  assert.equal(p.path(), "/nod/wants");
});

test("a small want is logged, and undoing that puts it back", async (t) => {
  const p = await boot({ path: "/nod/ask?want=7", routes: {
    "GET /nod/api/wants": [200, { wants: [want({ title: "Pen", price_cents: 400 })] }],
    "POST /nod/api/small-buys": [200, { id: 3 }],
    "POST /nod/api/small-buys/3/remove": [200, { ok: true }],
    "POST /nod/api/wants/7/restore": [200, { wants: [] }],
  } });
  t.after(p.stop);
  pick(p, "category", "home");
  await p.click(p.$("log-small"));
  assert.deepEqual(p.last("POST /nod/api/small-buys").body, { title: "Pen", price_cents: 400, category: "home", want: 7 });
  await p.click("undo", "#toast");
  assert.equal(p.callsTo("POST /nod/api/wants/7/restore").length, 1);
});

test("what's typed or shared to ask for can be kept as a want instead", async (t) => {
  const p = await boot({ path: "/nod/ask?text=Desk%20lamp%20https%3A%2F%2Fshop.example%2Flamp", routes: {
    "GET /nod/api/rules": [200, rules()],
    "GET /nod/api/requests/10": [200, req()],
    "POST /nod/api/wants": [200, { id: 8 }],
    "GET /nod/api/wants": [200, { wants: [want({ id: 8, title: "Desk lamp" })] }],
  } });
  t.after(p.stop);
  await p.type('[name="title"]', "");
  await p.click(p.$("want-it"));
  assert.equal(p.toast(), "Say what you want.");
  await p.type('[name="title"]', "Desk lamp");
  await p.type('[name="price"]', "8.50");
  await p.type('[name="why"]', "in green");
  await p.click(p.$("want-it"));
  assert.deepEqual(p.last("POST /nod/api/wants").body, { title: "Desk lamp", price_cents: 850, link: "https://shop.example/lamp", note: "in green" });
  assert.equal(p.toast(), "Added Desk lamp. Nothing is asked for.");
  assert.equal(p.path(), "/nod/wants");
  // nothing half-written is left behind
  await p.app.go("/nod/ask");
  assert.equal(p.q('[name="title"]').value, "");
  // an edit is of something asked for already
  await p.app.go("/nod/r/10");
  await p.click("edit");
  assert.equal(p.$("want-it"), null);
});

test("what the partner wants is a gift idea to mark", async (t) => {
  let wants = [want({ gift: false }), want({ id: 8, title: "Hat", price_cents: null, link: null, note: null, gift: true })];
  const p = await boot({ path: "/nod/gifts", routes: {
    "GET /nod/api/gifts": () => [200, { requests: [], wants }],
    "POST /nod/api/wants/7/gift": (body) => {
      wants = wants.map((w) => (w.id === 7 ? { ...w, ...body } : w));
      return [200, { ok: true }];
    },
  } });
  t.after(p.stop);
  assert.deepEqual(p.qa(".group h2").map((h) => h.textContent), ["Alex wantsnot asked for"]);
  assert.match(p.text('[data-want="7"]'), /^Lens added Dec 14, at keh\.com \$650 the black one open the shop mark as a gift$/);
  assert.equal(p.text('[data-want="8"]'), "Hat added Dec 14 got it as a gift");
  await p.click("mark as a gift");
  assert.deepEqual(p.last("POST /nod/api/wants/7/gift").body, { gift: true });
  assert.equal(p.toast(), "Marked. Alex won't see this.");
  assert.deepEqual(p.qa(".gift").map((b) => b.getAttribute("aria-pressed")), ["true", "true"]);
});
