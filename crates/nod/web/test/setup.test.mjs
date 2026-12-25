// Getting started, installing, and iPhones (NOD-29, NOD-71).
import { test } from "node:test";
import assert from "node:assert/strict";
import { boot, fakePush, fakeStorage, flush, home, rules, JAMES } from "../helpers.mjs";

const START = { ask_over_cents: 1000, partner_ask_over_cents: 2500, rules_set: false };
const ALONE = { ...JAMES, partner: null };
const PUSH = {
  "GET /nod/api/push/key": [200, { key: "AQID_-8" }],
  "POST /nod/api/push/subscribe": [200, {}],
};
const IPHONE = { userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 Version/18.1 Mobile/15E148 Safari/604.1" };
const IPAD = { userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Version/18.1 Safari/605.1.15", maxTouchPoints: 5 };
const MAC = { ...IPAD, maxTouchPoints: 0 };

/** The browser offering to install nod; `used` counts the prompts. */
async function offer(page) {
  const e = new page.w.Event("beforeinstallprompt", { cancelable: true });
  e.used = 0;
  e.prompt = async () => {
    e.used += 1;
  };
  page.w.dispatchEvent(e);
  await flush();
  return e;
}

test("someone new is told what to do first", async (t) => {
  const page = await boot({ push: fakePush(), routes: { "GET /nod/api/home": [200, home({ start: START })], ...PUSH } });
  t.after(page.stop);
  assert.equal(page.text("#setup"), "Getting started hide Hear when Alex asks or answers notifications on this device turn on "
    + "When Alex asks you over $25, until you change it look Ask for something over $10 that you'd buy for yourself ask");
  await page.click("turn on", "#setup");
  assert.equal(page.toast(), "Notifications are on for this device.");
  assert.doesNotMatch(page.text("#setup"), /Hear when/);
  await page.click("look", "#setup");
  assert.equal(page.path(), "/nod/settings");
  // seen once, they are where settings are
  await page.app.go("/nod");
  await flush();
  assert.equal(page.text("#setup"), "Getting started hide Ask for something over $10 that you'd buy for yourself ask");
  await page.click("ask", "#setup");
  assert.equal(page.path(), "/nod/ask");
});

test("rules that were changed are not brought up", async (t) => {
  const page = await boot({ routes: { "GET /nod/api/home": [200, home({ start: { ...START, rules_set: true } })] } });
  t.after(page.stop);
  assert.doesNotMatch(page.text("#setup"), /When Alex asks you/);
});

test("getting started stays hidden on this device for whoever hid it", async (t) => {
  const storage = fakeStorage();
  const routes = { "GET /nod/api/home": [200, home({ start: START })] };
  const page = await boot({ storage, routes });
  t.after(page.stop);
  await page.click("hide", "#setup");
  assert.equal(page.$("setup"), null);
  assert.match(page.text(), /Nothing open/);
  const again = await boot({ storage, routes });
  t.after(again.stop);
  assert.equal(again.$("setup"), null);
  const alex = { member: { id: 2, name: "Alex", username: "alex" }, partner: { id: 1, name: "James" }, tz: JAMES.tz };
  const other = await boot({ storage, me: alex, routes: { "GET /nod/api/home": [200, home({ ...alex, start: START })] } });
  t.after(other.stop);
  assert.ok(other.$("setup"));
});

test("a device that keeps nothing still shows and hides it", async (t) => {
  const broken = () => {
    throw new Error("storage is off");
  };
  const page = await boot({ storage: { getItem: broken, setItem: broken, removeItem: broken }, routes: { "GET /nod/api/home": [200, home({ start: START })] } });
  t.after(page.stop);
  await page.click("hide", "#setup");
  assert.equal(page.$("setup"), null);
});

test("a device without notifications on offers them, new to nod or not", async (t) => {
  const push = fakePush();
  const page = await boot({ push, routes: PUSH });
  t.after(page.stop);
  assert.equal(page.text("#setup"), "On this device hide Hear when Alex asks or answers notifications on this device turn on");
  await page.click("turn on", "#setup");
  assert.equal(push.subscribed.length, 1);
  assert.equal(page.$("setup"), null);
});

test("a no to notifications puts the row away, and one that has them or can't shows none", async (t) => {
  const page = await boot({ push: fakePush({ answer: "denied" }) });
  t.after(page.stop);
  await page.click("turn on", "#setup");
  assert.equal(page.toast(), "The browser said no, so notifications stay off.");
  assert.equal(page.$("setup"), null);
  for (const push of [null, fakePush({ permission: "granted", endpoint: "https://fcm.googleapis.com/fcm/send/device-1" })]) {
    const other = await boot({ push, routes: PUSH });
    t.after(other.stop);
    assert.equal(other.$("setup"), null);
  }
});

test("the invite page offers to say when they join, and keeps its link", async (t) => {
  const page = await boot({ me: ALONE, push: fakePush(), routes: { ...PUSH, "POST /nod/api/invite": [200, { url: "https://x/nod/join/t", days: 7 }] } });
  t.after(page.stop);
  await page.click(page.$("invite-btn"));
  assert.match(page.text("#setup"), /Hear when they join/);
  await page.click("turn on", "#setup");
  assert.equal(page.$("setup"), null);
  assert.equal(page.q(".link-out").value, "https://x/nod/join/t");
});

test("a page left while its setup is looked up is not drawn", async (t) => {
  for (const [me, first] of [[JAMES, "home"], [ALONE, "invite"]]) {
    const push = fakePush();
    const page = await boot({ me, push, path: "/nod/account", routes: { "GET /nod/api/account": [200, { ...me, devices: [] }] } });
    t.after(page.stop);
    let found;
    push.serviceWorker.getRegistration = () => new Promise((ok) => {
      found = ok;
    });
    page.app.go("/nod");
    await flush();
    assert.equal(page.callsTo(`GET /nod/api/${first}`).length, 1);
    page.app.go("/nod/account");
    await flush();
    found(undefined);
    await flush();
    assert.match(page.text(), /signed in as james/);
  }
});

test("nod is installed from getting started or settings while the browser offers it", async (t) => {
  const page = await boot({ routes: { "GET /nod/api/home": [200, home({ start: START })] } });
  t.after(page.stop);
  const row = () => page.q("[data-install]");
  assert.equal(row().hidden, true);
  const first = await offer(page);
  assert.equal(first.defaultPrevented, true);
  assert.equal(row().hidden, false);
  assert.match(page.text("#setup"), /Install nod it opens like an app, and you can share a page from a shop to it install/);
  await page.click("install", "#setup");
  assert.equal(first.used, 1);
  assert.equal(row().hidden, true);
  // said no, and the browser offers it again
  const second = await offer(page);
  page.route("GET /nod/api/rules", [200, rules()]);
  await page.app.go("/nod/settings");
  await flush();
  assert.equal(row().hidden, false);
  await page.click("install");
  assert.deepEqual([first.used, second.used], [1, 1]);
});

test("an iPhone is told to put nod on its Home Screen", async (t) => {
  const HOW = "on an iPhone or iPad, press Share, then Add to Home Screen, and open nod from there";
  for (const navigator of [IPHONE, IPAD]) {
    const page = await boot({ navigator });
    t.after(page.stop);
    assert.equal(page.text("#setup"), `On this device hide Hear when Alex asks or answers ${HOW}`);
    await page.app.go("/nod/settings");
    await flush();
    assert.equal(page.text("#push"), `Notifications ${HOW}`);
  }
  // opened from there, or a Mac
  for (const navigator of [{ ...IPHONE, standalone: true }, MAC]) {
    const page = await boot({ path: "/nod/settings", navigator });
    t.after(page.stop);
    assert.equal(page.text("#push"), "Notifications this browser can't get them");
  }
});

test("signing out clears this device's notifications", async (t) => {
  const push = fakePush();
  const page = await boot({ path: "/nod/account", push, routes: {
    "GET /nod/api/account": [200, { ...JAMES, devices: [] }],
    "POST /nod/api/logout": [200, {}],
  } });
  t.after(page.stop);
  push.notify("/nod/r/10");
  push.notify("/nod/settings");
  await page.click(page.$("sign-out"));
  assert.deepEqual(push.notes, []);
});
