// Returning a purchase in time (NOD-61), saving for something, alone (NOD-62)
// and together (NOD-98), and finding what was asked for (NOD-63).
import { test } from "node:test";
import assert from "node:assert/strict";
import { D, H, at, boot, fakePush, flush, home, req, theirs } from "../helpers.mjs";

/** A purchase of James's from the day before, as the api sends it. */
function bought(extra = {}) {
  return req({ state: "bought", approved_cents: 18000, actual_cents: 17500, bought_at: at(-30 * H), ended_at: at(-30 * H),
    return_by: null, return_due: false, ...extra });
}

test("what was bought is saved with the last day to return it", async (t) => {
  let r = req({ state: "approved", approved_cents: 18000, approval_ends: at(D) });
  const p = await boot({ path: "/nod/r/10", routes: {
    "GET /nod/api/requests/10": () => [200, r],
    "POST /nod/api/requests/10/bought": () => {
      r = bought({ actual_cents: 18000, bought_at: at(0), return_by: "2027-01-15" });
      return [200, r];
    },
  } });
  t.after(p.stop);
  await p.click("I bought it");
  const day = p.q('[data-drawer="bought"] input[type="date"]');
  assert.equal(day.min, "2026-12-17");
  await p.type(day, "2027-01-15");
  await p.click("save", p.q('[data-drawer="bought"]'));
  assert.deepEqual(p.last("POST /nod/api/requests/10/bought").body, { actual_cents: 18000, return_by: "2027-01-15" });
  assert.match(p.text(".card"), /can be returned until Jan 15/);
});

test("a return day is set, changed, and done with on the request's page", async (t) => {
  let r = bought();
  const p = await boot({ path: "/nod/r/10", routes: {
    "GET /nod/api/requests/10": () => [200, r],
    "POST /nod/api/requests/10/return-by": (body) => [200, (r = bought(body))],
  } });
  t.after(p.stop);
  const post = "POST /nod/api/requests/10/return-by";
  await p.click("set a return day");
  const drawer = () => p.q('[data-drawer="return_by"]');
  assert.equal(drawer().hidden, false);
  assert.doesNotMatch(p.text(".card"), /I'm keeping it/);
  await p.click("save", drawer());
  assert.equal(p.toast(), "Pick the last day to return it.");
  assert.equal(p.callsTo(post).length, 0);
  await p.type('[data-drawer="return_by"] input', "2027-01-04");
  await p.click("save", drawer());
  assert.deepEqual(p.last(post).body, { return_by: "2027-01-04" });
  assert.equal(p.toast(), "Saved. The last day to return it is Jan 4.");
  await p.click("change the return day");
  assert.equal(p.q('[data-drawer="return_by"] input').value, "2027-01-04");
  await p.click("I'm keeping it");
  assert.deepEqual(p.last(post).body, { return_by: null });
  assert.equal(p.toast(), "Keeping Mechanical keyboard.");
  assert.doesNotMatch(p.text(".card"), /can be returned/);
});

test("a request asks whether it's kept while it can be returned", async (t) => {
  let r = bought({ return_by: "2026-12-16", return_due: true });
  const p = await boot({ path: "/nod/r/10", routes: {
    "GET /nod/api/requests/10": () => [200, r],
    "POST /nod/api/requests/10/return-by": () => [200, (r = bought())],
  } });
  t.after(p.stop);
  assert.match(p.text(".card"), /Today is the last day to return it\. Keeping it\?/);
  await p.click("yes, keep it");
  assert.doesNotMatch(p.text(".card"), /Keeping it\?/);

  // over, before the sweep noticed
  r = bought({ return_by: "2026-12-15", return_due: true });
  await p.app.refresh();
  assert.doesNotMatch(p.text(".card"), /Keeping it\?|can be returned/);
  assert.ok(p.button("set a return day"));
});

test("only whoever paid can set the return day", async (t) => {
  const mine = theirs({ ...bought({ return_by: "2027-01-04" }), id: 20, mine: false, requester_id: 2, requester: "Alex", buyer_id: 1, buyer: "James" });
  for (const [r, can] of [[mine, true], [{ ...mine, buyer_id: null, buyer: null }, false]]) {
    const p = await boot({ path: "/nod/r/20", routes: { "GET /nod/api/requests/20": [200, r] } });
    assert.match(p.text(".card"), /can be returned until Jan 4/);
    assert.equal(p.qa('[data-drawer="return_by"]').length, can ? 1 : 0);
    p.stop();
  }
});

test("a server a deploy hasn't reached yet has no return days or goals", async (t) => {
  const r = bought();
  delete r.return_by;
  delete r.return_due;
  const p = await boot({ path: "/nod/r/10", routes: { "GET /nod/api/requests/10": [200, r] } });
  assert.doesNotMatch(p.text(".card"), /return day/);
  p.stop();
  const h = await boot();
  t.after(h.stop);
  assert.doesNotMatch(h.text(), /Saving for/);
  const g = await boot({ path: "/nod/goal", routes: { "GET /nod/api/goal": [200, { goal: null }] } });
  t.after(g.stop);
  assert.equal(g.qa("#view form").length, 1, "no shared one to set");
  assert.match(g.text(), /^back Saving for something Just you Alex doesn't see it .*nod only adds it up/);
  assert.doesNotMatch(g.text(), /both/);
});

test("keeping it? is answered from home, the soonest first", async (t) => {
  let due = [bought({ return_by: "2026-12-19", return_due: true }), bought({ id: 11, title: "Boots", return_by: "2026-12-18", return_due: true, actual_cents: 9000 })];
  const push = fakePush({ endpoint: "https://fcm.googleapis.com/fcm/send/device-0" });
  const p = await boot({ push, routes: {
    "GET /nod/api/home": () => [200, home({ returns_due: due, worth_due: [bought({ id: 12, title: "Lamp" })] })],
    "POST /nod/api/requests/11/return-by": () => [200, due.pop()],
    "POST /nod/api/requests/10/returned": () => [200, due.pop()],
  } });
  t.after(p.stop);
  push.notify("/nod/r/11");
  const first = () => p.q(".worth");
  assert.match(p.text(".worth"), /^Boots, bought Dec 15 for \$90\. The last day to return it is Dec 18\. Keeping it\? .*1 more to look at after this\.$/);
  await p.click("yes, keep it", first());
  assert.deepEqual(p.last("POST /nod/api/requests/11/return-by").body, { return_by: null });
  assert.equal(p.toast(), "Keeping Boots.");
  assert.equal(push.notes.length, 0, "its notification is done with");
  assert.match(p.text(".worth"), /^Mechanical keyboard/);
  await p.click("I returned it", first());
  assert.deepEqual(p.confirms, ["Mark Mechanical keyboard returned? The $175 stops counting as spent."]);
  assert.equal(p.toast(), "Returned. $175 back.");
  assert.match(p.text(".worth"), /Lamp/, "then whether things were worth it");
});

test("return days read in the history", async (t) => {
  const event = (kind, data, by = "James", by_id = 1) => ({ kind, data, at: at(-D), by_id, by });
  const r = bought({ events: [event("bought", { actual_cents: 17500, return_by: "2027-01-01" }), event("return_by", { day: "2027-01-04" }), event("keeping", {}), event("keeping", {}, "Alex", 2)] });
  const p = await boot({ path: "/nod/r/10", routes: { "GET /nod/api/requests/10": [200, r] } });
  t.after(p.stop);
  assert.match(p.text(".history"), /^You bought it for \$175, to return by Jan 1 .*You can return it until Jan 4 .*You're keeping it .*Alex is keeping it/);
});

const TRIP = { title: "A weekend away", price_cents: 90000, started: at(-9 * D), kept_cents: 22500 };

test("a goal is set, shown on home, and removed", async (t) => {
  let goal = null;
  const p = await boot({ routes: {
    "GET /nod/api/home": () => [200, home({ goal })],
    "GET /nod/api/goal": () => [200, { goal }],
    "POST /nod/api/goal": () => [200, { goal: (goal = TRIP) }],
    "POST /nod/api/goal/remove": () => [200, { goal: (goal = null) }],
  } });
  t.after(p.stop);
  assert.equal(p.qa(".summary").length, 0);
  await p.click("more", "#tabs");
  await p.click(p.q('.panel [href="/nod/goal"]'));
  assert.equal(p.path(), "/nod/goal");
  assert.equal(p.doc.title, "saving for - nod");
  await p.submit("#view form");
  assert.equal(p.toast(), "Say what you're saving for.");
  await p.type('[name="title"]', "A weekend away");
  await p.submit("#view form");
  assert.equal(p.toast(), "Type its price, like 300 or 299.99.");
  await p.type('[name="price"]', "900");
  await p.submit("#view form");
  assert.deepEqual(p.last("POST /nod/api/goal").body, { title: "A weekend away", price_cents: 90000 });
  assert.equal(p.toast(), "Saving for A weekend away.");
  assert.match(p.text(), /counts toward it, since Dec 7\. Saving for A weekend away \$225 of \$900/);
  assert.equal(p.q('[name="price"]').value, "900");
  // the form is folded away until it's to be changed
  assert.equal(p.q("#view form").hidden, true);
  assert.equal(p.doc.activeElement, p.button("change it"));
  await p.click("change it");
  assert.equal(p.q("#view form").hidden, false);
  assert.equal(p.doc.activeElement, p.q('[name="title"]'));
  assert.equal(p.button("change it").getAttribute("aria-expanded"), "true");
  await p.click("change it");
  assert.equal(p.q("#view form").hidden, true);

  await p.click("back");
  await p.wentBack();
  assert.equal(p.path(), "/nod/more");
  await p.click("mine", "#tabs");
  assert.equal(p.confirms.length, 0, "it was saved");
  assert.match(p.text(".summary"), /Saving for A weekend away \$225 of \$900/);
  assert.equal(p.q(".goal .more").style.width, "25%");

  await p.click("A weekend away");
  await p.click("stop saving for it");
  assert.equal(p.confirms.length, 1);
  assert.equal(p.toast(), "Not saving for A weekend away anymore.");
  assert.equal(p.qa(".goal").length, 0);
});

test("a goal that isn't saved isn't lost without asking, nor removed", async (t) => {
  const p = await boot({ path: "/nod/goal", confirmAnswer: false, routes: { "GET /nod/api/goal": [200, { goal: TRIP }] } });
  t.after(p.stop);
  await p.click("stop saving for it");
  assert.equal(p.callsTo("POST /nod/api/goal/remove").length, 0);
  await p.type('[name="price"]', "800");
  await p.click("back");
  assert.equal(p.confirms.at(-1), "Leave without saving your changes?");
  assert.equal(p.path(), "/nod/goal");
});

const COUCH = { title: "A new couch", price_cents: 140000, started: at(-2 * D), kept_cents: 61000 };

test("a goal of both is set next to one's own, changed, and removed", async (t) => {
  const d = { goal: TRIP, shared_goal: null };
  const p = await boot({ path: "/nod/goal", routes: {
    "GET /nod/api/home": () => [200, home(d)],
    "GET /nod/api/goal": () => [200, d],
    "POST /nod/api/goal/shared": (body) => {
      d.shared_goal = { ...COUCH, ...body };
      return [200, d];
    },
    "POST /nod/api/goal/shared/remove": () => {
      d.shared_goal = null;
      return [200, d];
    },
  } });
  t.after(p.stop);
  const together = () => p.q("#view .group:last-of-type");
  const form = () => p.q('form[aria-label="Together"]');
  assert.match(p.text("#view"), /Together Alex sees and can change it What either of you asks for and doesn't buy counts toward it, from the day you set it\./);
  assert.match(p.text("#view"), /What you don't spend counts toward both\. nod only adds it up\. It doesn't set any money aside\.$/);
  await p.submit('form[aria-label="Together"]');
  assert.equal(p.toast(), "Say what you're both saving for.");
  // what is typed in the other form is still there once this one is saved
  await p.click("change it");
  await p.type('form[aria-label="Just you"] [name="price"]', "950");
  await p.type(form().querySelector('[name="title"]'), "A new couch");
  await p.type(form().querySelector('[name="price"]'), "1400");
  await p.submit('form[aria-label="Together"]');
  assert.deepEqual(p.last("POST /nod/api/goal/shared").body, { title: "A new couch", price_cents: 140000 });
  assert.equal(p.callsTo("POST /nod/api/goal").length, 0);
  assert.equal(p.toast(), "Saving together for A new couch.");
  assert.match(together().textContent, /since Dec 14\.Saving for A new couch\$610 of \$1,400/);
  assert.equal(p.q('form[aria-label="Just you"] [name="price"]').value, "950");

  await p.click("stop saving for it", together());
  assert.equal(p.confirms.at(-1), "Stop saving for A new couch? It goes for Alex too, and what counted toward it isn't kept for the next one.");
  assert.equal(p.toast(), "Not saving together for A new couch anymore.");
  assert.equal(form().hidden, false);
  assert.equal(p.callsTo("POST /nod/api/goal/remove").length, 0);
});

test("home has both goals, and what can be decided says what it puts toward the shared one", async (t) => {
  const r = theirs();
  const p = await boot({ routes: {
    "GET /nod/api/home": [200, home({ goal: TRIP, shared_goal: COUCH, decide: [r] })],
    [`GET /nod/api/requests/${r.id}`]: [200, { ...r, shared_goal: COUCH }],
  } });
  t.after(p.stop);
  assert.match(p.text(".summary"), /Saving for A weekend away \$225 of \$900 Saving together for A new couch \$610 of \$1,400/);
  await p.click(p.q('#tabs [href="/nod/decide"]'));
  assert.match(p.text(".toward"), /^Not buying it puts \$[\d.,]+ toward A new couch\.$/, "and nothing of one's own");
  await p.click(p.q(".card .name a"));
  assert.match(p.text(".toward"), /toward A new couch\.$/);
});

test("a goal of both alone is on home too", async (t) => {
  const p = await boot({ routes: { "GET /nod/api/home": [200, home({ shared_goal: COUCH })] } });
  t.after(p.stop);
  assert.equal(p.text(".summary"), "Saving together for A new couch $610 of $1,400");
});

test("a goal that's reached is asked for", async (t) => {
  const p = await boot({ routes: { "GET /nod/api/home": [200, home({ goal: { ...TRIP, kept_cents: 95000 } })] } });
  t.after(p.stop);
  assert.equal(p.q(".goal .more").style.width, "100%");
  assert.match(p.text(".goal"), /That's enough for it\. ask for it/);
  await p.click("ask for it");
  assert.equal(p.q('[name="title"]').value, "A weekend away");
});

test("an open request says what not buying it puts toward the goal", async (t) => {
  const r = req({ goal: TRIP });
  const p = await boot({ path: "/nod/r/10", routes: {
    "GET /nod/api/requests/10": [200, r],
    "POST /nod/api/requests/10/withdraw": [200, { ...r, state: "withdrawn" }],
  } });
  assert.match(p.text(".card"), /Not buying it puts \$180 toward A weekend away\./);
  await p.click("withdraw");
  assert.equal(p.toast(), "Withdrawn. $180 toward A weekend away.");
  p.stop();
  // by the year, and not for the goal itself or the partner's
  const cases = [[req({ goal: TRIP, price_cents: 1500, every: "month" }), true], [req({ goal: TRIP, title: "Weekend away" }), false], [theirs(), false],
    [req({ goal: TRIP, shared_goal: COUCH }), true]];
  for (const [other, says] of cases) {
    const q = await boot({ path: `/nod/r/${other.id}`, routes: { [`GET /nod/api/requests/${other.id}`]: [200, other] } });
    assert.equal(q.qa(".toward").length, says ? 1 : 0);
    if (says) assert.match(q.text(".toward"), other.shared_goal ? /\$180 toward A weekend away and A new couch\.$/ : /\$180 toward/);
    q.stop();
  }
});

const none = { requests: [], bought_for: [], small_buys: [], more: { requests: false, bought_for: false, small_buys: false } };
const ended = (id, title) => req({ id, title, state: "refused", ended_at: at(-id * D) });
/** Long enough for typing to be over. */
const paused = async () => {
  await new Promise((r) => globalThis.setTimeout(r, 300));
  await flush();
};

test("history is searched as it's typed, and going back finds the same", async (t) => {
  const lamp = ended(3, "Desk lamp");
  const p = await boot({ path: "/nod/history", routes: {
    "GET /nod/api/history?who=me": [200, { ...none, requests: [ended(2, "Keyboard"), lamp] }],
    "GET /nod/api/history?who=me&q=lamp": [200, { ...none, requests: [lamp] }],
    "GET /nod/api/history?who=partner&q=lamp": [200, none],
    "GET /nod/api/requests/3": [200, lamp],
  } });
  t.after(p.stop);
  const box = p.q('input[type="search"]');
  await p.type(box, "la");
  await p.type(box, "lamp ");
  assert.match(p.text(), /Keyboard/);
  await paused();
  assert.equal(p.calls.filter((c) => c.key.includes("q=")).length, 1, "once, when the typing stops");
  assert.doesNotMatch(p.text(), /Keyboard/);
  assert.equal(p.q('input[type="search"]'), box, "the box stays, so the keyboard does");
  assert.equal(p.path(), "/nod/history?q=lamp");

  await p.click(p.q(".tag"));
  assert.equal(p.path(), "/nod/r/3");
  await p.click("back");
  await p.wentBack();
  assert.equal(p.path(), "/nod/history?q=lamp");
  assert.equal(p.q('input[type="search"]').value, "lamp");
  assert.doesNotMatch(p.text(), /Keyboard/);

  await p.click("Alex's");
  assert.equal(p.path(), "/nod/history?who=partner&q=lamp");
  assert.match(p.text(), /Nothing called "lamp"\./);
  await p.click("mine");
  // sent from the keyboard at once, and cleared
  await p.type('input[type="search"]', "");
  await p.submit("form.find");
  assert.equal(p.path(), "/nod/history");
  assert.match(p.text(), /Keyboard/);
});

test("a search still being typed gives way to the page opened next", async (t) => {
  const p = await boot({ path: "/nod/history", routes: {
    "GET /nod/api/history?who=me": [200, { ...none, requests: [ended(3, "Desk lamp")] }],
    "GET /nod/api/requests/3": [200, ended(3, "Desk lamp")],
  } });
  t.after(p.stop);
  await p.type('input[type="search"]', "desk");
  await p.click(p.q(".tag"));
  await paused();
  assert.equal(p.path(), "/nod/r/3");
  assert.equal(p.calls.filter((c) => c.key.includes("q=")).length, 0);
});

test("the last of two searches is what shows, and a failed one can be tried again", async (t) => {
  let release;
  const slow = new Promise((r) => (release = r));
  const p = await boot({ path: "/nod/history", routes: {
    "GET /nod/api/history?who=me": [200, { ...none, requests: [ended(2, "Keyboard")] }],
    "GET /nod/api/history?who=me&q=de": async () => {
      await slow;
      return [200, { ...none, requests: [ended(4, "Deck chair")] }];
    },
    "GET /nod/api/history?who=me&q=desk": [200, { ...none, requests: [ended(3, "Desk lamp")] }],
    "GET /nod/api/history?who=me&q=boots": "offline",
  } });
  t.after(p.stop);
  for (const words of ["de", "desk"]) {
    await p.type('input[type="search"]', words);
    await p.submit("form.find");
  }
  release();
  await flush();
  assert.match(p.text(), /Desk lamp/);
  assert.doesNotMatch(p.text(), /Deck chair/);
  assert.equal(p.path(), "/nod/history?q=desk");

  await p.type('input[type="search"]', "boots");
  await p.submit("form.find");
  assert.match(p.toast(), /can't reach nod/);
  p.route("GET /nod/api/history?who=me&q=boots", [200, { ...none, requests: [ended(5, "Boots")] }]);
  await p.submit("form.find");
  assert.match(p.text(), /Boots/);
});

test("history is narrowed to how it ended, along with what's typed", async (t) => {
  const lamp = ended(3, "Desk lamp");
  const p = await boot({ path: "/nod/history?outcome=nonsense", routes: {
    "GET /nod/api/history?who=me": [200, { ...none, requests: [bought(), lamp] }],
    "GET /nod/api/history?who=me&outcome=refused": [200, { ...none, requests: [lamp] }],
    "GET /nod/api/history?who=me&q=boots&outcome=refused": [200, none],
    "GET /nod/api/history?who=partner&outcome=refused": [200, none],
    "GET /nod/api/history?who=me&outcome=returned": "offline",
  } });
  t.after(p.stop);
  const pick = async (value) => {
    const s = p.q("form.find select");
    s.value = value;
    s.dispatchEvent(new p.w.Event("change", { bubbles: true }));
    await flush();
  };
  assert.equal(p.q("form.find select").value, "", "one that isn't known is everything");
  assert.match(p.text(), /Mechanical keyboard/);
  await pick("refused");
  assert.equal(p.path(), "/nod/history?outcome=refused");
  assert.doesNotMatch(p.text(), /Mechanical keyboard/);
  assert.match(p.text(), /Desk lamp/);
  // one that fails leaves the choice as what is shown
  await pick("returned");
  assert.match(p.toast(), /can't reach nod/);
  assert.equal(p.q("form.find select").value, "refused");

  await p.type('input[type="search"]', "boots");
  await p.submit("form.find");
  assert.equal(p.path(), "/nod/history?q=boots&outcome=refused");
  assert.match(p.text(), /Nothing under "turned down" is called "boots"\./);
  await p.type('input[type="search"]', "");
  await p.submit("form.find");
  await p.click("Alex's");
  assert.equal(p.path(), "/nod/history?who=partner&outcome=refused");
  assert.equal(p.q("form.find select").value, "refused", "it can still be changed with nothing found");
  assert.match(p.text(), /Nothing turned down\./);
});

test("older history is a tap away", async (t) => {
  const more = { requests: true, bought_for: true, small_buys: true };
  const small = [{ id: 5, title: "Gum", price_cents: 300, category: "other", at: at(-D) }];
  const p = await boot({ path: "/nod/history", routes: {
    "GET /nod/api/history?who=me": [200, { requests: [ended(2, "Keyboard")], bought_for: [theirs({ state: "bought", bought_at: at(-D), ended_at: at(-D) })], small_buys: small, more }],
    "GET /nod/api/history?who=me&rows=200": [200, { ...none, requests: [ended(2, "Keyboard"), ended(9, "Old chair")] }],
  } });
  t.after(p.stop);
  assert.equal(p.qa(".older").length, 3);
  await p.click("show older");
  assert.equal(p.path(), "/nod/history?rows=200");
  assert.match(p.text(), /Old chair/);
  assert.equal(p.qa(".older").length, 0);
});
