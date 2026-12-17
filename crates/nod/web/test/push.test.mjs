import { test } from "node:test";
import assert from "node:assert/strict";
import { boot, fakePush, nod } from "../helpers.mjs";

const KEY = "AQID_-8";
const ON = "https://fcm.googleapis.com/fcm/send/device-1";

test("keys are base64url decoded to bytes", () => {
  assert.deepEqual([...nod.keyBytes(KEY, atob)], [1, 2, 3, 255, 239]);
  assert.deepEqual([...nod.keyBytes("AQID", atob)], [1, 2, 3]);
});

test("a browser without push says so", async (t) => {
  const page = await boot({ path: "/nod/settings" });
  t.after(page.stop);
  assert.equal(page.text("#push"), "Notifications this browser can't get them");
  assert.equal(page.$("push-btn"), null);
});

test("notifications turn on for this device", async (t) => {
  const push = fakePush();
  const page = await boot({ path: "/nod/settings", push, routes: {
    "GET /nod/api/push/key": [200, { key: KEY }],
    "POST /nod/api/push/subscribe": [200, {}],
  } });
  t.after(page.stop);
  // the worker is registered on load, but nothing is asked yet
  assert.deepEqual(push.registered, [["/nod/sw.js", "/nod"]]);
  assert.equal(push.prompts, 0);
  assert.equal(page.callsTo("POST /nod/api/push/subscribe").length, 0);
  assert.equal(page.text("#push"), "Notifications new requests, decisions, and comments turn on");
  await page.click(page.$("push-btn"));
  assert.equal(push.prompts, 1);
  assert.equal(push.subscribed.length, 1);
  assert.equal(push.subscribed[0].userVisibleOnly, true);
  assert.deepEqual([...push.subscribed[0].applicationServerKey], [1, 2, 3, 255, 239]);
  assert.deepEqual(page.last("POST /nod/api/push/subscribe").body, { endpoint: ON });
  assert.equal(page.toast(), "Notifications are on for this device.");
  assert.equal(page.$("push-btn").textContent, "turn off");
});

test("a no from the browser leaves them blocked", async (t) => {
  const push = fakePush({ answer: "denied" });
  const page = await boot({ path: "/nod/settings", push });
  t.after(page.stop);
  await page.click(page.$("push-btn"));
  assert.equal(page.toast(), "The browser said no, so notifications stay off.");
  assert.equal(page.callsTo("GET /nod/api/push/key").length, 0);
  assert.equal(page.text("#push"), "Notifications blocked for this site in the browser's settings");
  assert.equal(page.$("push-btn"), null);
});

test("a subscription the server refuses is dropped", async (t) => {
  const push = fakePush();
  const page = await boot({ path: "/nod/settings", push, routes: {
    "GET /nod/api/push/key": [200, { key: KEY }],
    "POST /nod/api/push/subscribe": [404, { code: "push_off", message: "notifications aren't set up on this server" }],
  } });
  t.after(page.stop);
  await page.click(page.$("push-btn"));
  assert.equal(page.toast(), "notifications aren't set up on this server");
  assert.deepEqual(push.unsubscribed, [ON]);
  assert.equal(push.sub, null);
  assert.equal(page.$("push-btn").textContent, "turn on");
});

test("a push service failure is shown", async (t) => {
  const push = fakePush({ subscribeFails: true });
  const page = await boot({ path: "/nod/settings", push, routes: { "GET /nod/api/push/key": [200, { key: KEY }] } });
  t.after(page.stop);
  await page.click(page.$("push-btn"));
  assert.equal(page.toast(), "Registration failed - push service error");
  assert.equal(page.callsTo("POST /nod/api/push/subscribe").length, 0);
});

test("a subscription the page couldn't see is replaced", async (t) => {
  const push = fakePush({ permission: "granted", endpoint: "https://fcm.googleapis.com/fcm/send/old", lookupFails: true });
  const page = await boot({ path: "/nod/settings", push, routes: {
    "GET /nod/api/push/key": [200, { key: KEY }],
    "POST /nod/api/push/subscribe": [200, {}],
  } });
  t.after(page.stop);
  assert.equal(page.$("push-btn").textContent, "turn on");
  await page.click(page.$("push-btn"));
  assert.deepEqual(push.unsubscribed, ["https://fcm.googleapis.com/fcm/send/old"]);
  assert.deepEqual(page.last("POST /nod/api/push/subscribe").body, { endpoint: ON });
});

test("notifications turn off for this device", async (t) => {
  const push = fakePush({ permission: "granted", endpoint: ON });
  const page = await boot({ path: "/nod/settings", push, routes: {
    "POST /nod/api/push/subscribe": [200, {}],
    "POST /nod/api/push/unsubscribe": [200, {}],
  } });
  t.after(page.stop);
  assert.equal(page.$("push-btn").textContent, "turn off");
  await page.click(page.$("push-btn"));
  assert.deepEqual(page.last("POST /nod/api/push/unsubscribe").body, { endpoint: ON });
  assert.deepEqual(push.unsubscribed, [ON]);
  assert.equal(page.toast(), "Notifications are off for this device.");
  assert.equal(page.$("push-btn").textContent, "turn on");
});

test("turning off with nothing subscribed just says so", async (t) => {
  const push = fakePush({ permission: "granted", endpoint: ON });
  const page = await boot({ path: "/nod/settings", push, routes: { "POST /nod/api/push/subscribe": [200, {}] } });
  t.after(page.stop);
  push.sub = null;
  await page.click(page.$("push-btn"));
  assert.equal(page.callsTo("POST /nod/api/push/unsubscribe").length, 0);
  assert.equal(page.toast(), "Notifications are off for this device.");
});

test("a subscribed device tells the server again once per load", async (t) => {
  const push = fakePush({ permission: "granted", endpoint: ON });
  const page = await boot({ push, routes: { "POST /nod/api/push/subscribe": [200, {}] } });
  t.after(page.stop);
  assert.deepEqual(page.callsTo("POST /nod/api/push/subscribe").map((c) => c.body), [{ endpoint: ON }]);
  await page.click("settings", "header");
  assert.equal(page.callsTo("POST /nod/api/push/subscribe").length, 1);
});

test("a device without a subscription, or a worker, tells the server nothing", async (t) => {
  for (const options of [{ permission: "granted" }, { permission: "granted", endpoint: ON, registerFails: true }]) {
    const push = fakePush(options);
    const page = await boot({ push });
    t.after(page.stop);
    assert.equal(page.callsTo("POST /nod/api/push/subscribe").length, 0);
    assert.match(page.text(), /Nothing open/);
  }
});

test("a sync the server refuses is let go", async (t) => {
  const push = fakePush({ permission: "granted", endpoint: ON });
  const page = await boot({ push, routes: { "POST /nod/api/push/subscribe": "offline" } });
  t.after(page.stop);
  assert.equal(page.callsTo("POST /nod/api/push/subscribe").length, 1);
  assert.equal(page.toast(), null);
});
