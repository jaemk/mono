// nod on its own host, where nothing comes before its paths (NOD-73).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { boot, fakePush, home, req, JAMES } from "../helpers.mjs";

const KEY = "AQIDBA";

test("pages, links, and calls are at the root", async (t) => {
  const waiting = req();
  const page = await boot({ own: true, routes: {
    "GET /api/home": [200, home({ mine: [waiting] })],
    "GET /api/requests/10": [200, waiting],
  } });
  t.after(page.stop);
  assert.equal(page.doc.title, "Need a Nod");
  assert.equal(page.$("tabs").hidden, false);
  await page.click(page.q('.tag-wrap[data-id="10"] a'));
  assert.equal(page.path(), "/r/10");
  assert.equal(page.doc.title, "Mechanical keyboard - Need a Nod");
  assert.equal(page.button("back").getAttribute("href"), "/");

  await page.click("more", "#tabs");
  assert.equal(page.path(), "/more");
  assert.equal(page.doc.title, "more - Need a Nod");
  await page.click("mine", "#tabs");
  assert.equal(page.path(), "/");
  assert.ok(page.calls.every((c) => / \/api\//.test(c.key)), page.calls.map((c) => c.key).join(", "));
  assert.ok(page.qa("a[data-nav]").every((a) => !a.getAttribute("href").startsWith("/nod")));
});

test("signing in opens the first page", async (t) => {
  const page = await boot({ own: true, path: "/agents", me: null, routes: {
    "POST /api/login": () => {
      page.route("GET /api/me", [200, JAMES]);
      return [200, { ok: true }];
    },
  } });
  t.after(page.stop);
  assert.equal(page.q(".guide .link-out").value, "https://needanod.com/mcp");
  assert.match(page.text(), /Check that the address ends in \/mcp\./);
  await page.click("sign in to nod");
  assert.equal(page.path(), "/sign-in");
  await page.submit("#signin-form");
  assert.equal(page.path(), "/");
  assert.equal(page.$("tabs").hidden, false);
});

test("someone new starts a household there, and reads its full name", async (t) => {
  const page = await boot({ own: true, me: null, routes: { "POST /api/household": () => {
    page.route("GET /api/me", [200, { ...JAMES, partner: null }]);
    return [200, { ok: true, recovery_code: "abcde-fghjk-mnpqr-stvwx-yz012" }];
  } } });
  t.after(page.stop);
  assert.match(page.text("#signin-form"), /^Need a Nod is for two people who check with each other/);
  assert.match(page.text(), /New to Need a Nod\? See how it works start a household$/);
  assert.equal(page.button("See how it works").getAttribute("href"), "/about");
  await page.click("start a household");
  assert.equal(page.path(), "/start");
  assert.equal(page.doc.title, "start a household - Need a Nod");
  assert.match(page.text("#household-form"), /^Need a Nod is for two people/);
  await page.submit("#household-form");
  await page.click("I saved it");
  assert.equal(page.path(), "/");
  assert.ok(page.$("invite-btn"));
});

test("the worker is for the whole host", async (t) => {
  const push = fakePush();
  const page = await boot({ own: true, path: "/settings", push, routes: {
    "GET /api/push/key": [200, { key: KEY }],
    "POST /api/push/subscribe": [200, { ok: true }],
  } });
  t.after(page.stop);
  assert.deepEqual(push.registered, [["/sw.js", "/"]]);
  await page.click(page.$("push-btn"));
  assert.equal(page.callsTo("POST /api/push/subscribe").length, 1);
});

test("the installed app is the same one, at the root", () => {
  const read = (name) => JSON.parse(readFileSync(new URL(`../../assets/static/${name}.webmanifest`, import.meta.url), "utf8"));
  const own = read("needanod");
  const atRoot = JSON.stringify(read("manifest")).replaceAll('"/nod"', '"/"').replaceAll('"/nod/', '"/');
  assert.deepEqual(own, { ...JSON.parse(atRoot), name: "Need a Nod", short_name: "Need a Nod", id: "/" });
});
