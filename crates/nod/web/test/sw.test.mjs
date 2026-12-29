import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

const source = readFileSync(new URL("../../assets/sw.js", import.meta.url), "utf8");

/** Run the worker, served at `at`, against a fake `self`; `fetch` answers the
 *  one request. */
function worker({ fetch = async () => ({ ok: true, json: async () => ({ notifications: [] }) }), windows = [], at = "/nod/sw.js" } = {}) {
  const handlers = {};
  const shown = [];
  const opened = [];
  const posts = [];
  const calls = [];
  const self = {
    location: { pathname: at },
    addEventListener: (name, fn) => {
      handlers[name] = fn;
    },
    skipWaiting: () => calls.push("skipWaiting"),
    // a page that doesn't answer is given up on right away
    setTimeout: (fn) => setTimeout(fn, 1),
    clearTimeout,
    MessageChannel: class {
      port1 = {};
      port2 = { postMessage: (data) => this.port1.onmessage({ data }) };
    },
    fetch: async (url, init) => {
      calls.push(`fetch ${url} ${init.credentials}`);
      const member = init.headers["X-Nod-Member"];
      if (init.method === "POST") posts.push({ url, type: init.headers["Content-Type"], body: JSON.parse(init.body), ...(member ? { member } : {}) });
      return fetch(url);
    },
    // copied out of the worker's realm, so deepEqual compares plain objects
    registration: { showNotification: async (title, options) => shown.push(JSON.parse(JSON.stringify({ title, ...options }))) },
    clients: {
      claim: async () => calls.push("claim"),
      matchAll: async (options) => {
        calls.push(`matchAll ${options.type} ${options.includeUncontrolled}`);
        return windows;
      },
      openWindow: async (url) => opened.push(url),
    },
  };
  vm.runInNewContext(source, { self, URL, Promise });
  /** Fire an event and wait for what it waits on. */
  async function fire(name, extra = {}) {
    let wait = Promise.resolve();
    handlers[name]({ waitUntil: (p) => (wait = p), ...extra });
    await wait;
  }
  return { fire, shown, opened, posts, calls };
}

function win(url, { navigateFails = false, answers = false } = {}) {
  const w = { url, focused: false, went: null, told: [] };
  w.postMessage = (message, ports = []) => {
    w.told.push({ ...message });
    if (answers) ports[0].postMessage("going");
  };
  w.focus = async () => {
    w.focused = true;
  };
  w.navigate = async (to) => {
    if (navigateFails) throw new TypeError("not controlled");
    w.went = to;
  };
  return w;
}

function note(id, url = `/nod/r/${id}`) {
  return { title: "Alex said yes", body: "up to $30", tag: "nod-" + id, icon: "/nod/static/icon-192.png",
    badge: "/nod/static/badge-96.png", data: { url, ask: null }, actions: [] };
}

test("installing takes over right away", async () => {
  const sw = worker();
  await sw.fire("install");
  await sw.fire("activate");
  assert.deepEqual(sw.calls, ["skipWaiting", "claim"]);
});

test("a push shows each notification the device hasn't shown", async () => {
  const told = [];
  const open = { postMessage: (m) => told.push(m) };
  const sw = worker({ fetch: async () => ({ ok: true, json: async () => ({ notifications: [
    { id: 4, title: "Alex said yes", body: "up to $30", url: "/nod/r/4" },
    { id: 5, title: "Alex said yes", body: "up to $30", url: "/nod/r/5" },
  ] }) }), windows: [open] });
  await sw.fire("push");
  assert.ok(sw.calls.includes("fetch /nod/api/notifications same-origin"));
  // and the page that is open hears about it
  assert.equal(told.length, 1);
  assert.equal(told[0].type, "changed");
  assert.deepEqual(sw.shown, [{ title: "Alex said yes", ...note(4) }, { title: "Alex said yes", ...note(5) }]);
});

const ASK = { id: 4, price_cents: 4500, price: "$45", version: 71 };

/** Press `action` on a notification about request 4; `reply` is the
 *  server's answer. */
async function press(action, reply, data = { url: "/nod/r/4", ask: ASK }) {
  const told = [];
  const sw = worker({ fetch: reply, windows: [{ postMessage: (m) => told.push(m) }] });
  let closed = 0;
  await sw.fire("notificationclick", { action, notification: { data, close: () => (closed += 1) } });
  assert.equal(closed, 1);
  return { ...sw, told };
}

test("a request to decide on has buttons that say what they approve", async () => {
  const sw = worker({ fetch: async () => ({ ok: true, json: async () => ({ notifications: [
    { id: 9, request_id: 4, title: "Alex asked for a lamp", body: "$40", url: "/nod/r/4", decide: { price_cents: 4500, price: "$45", version: 71 } },
  ] }) }) });
  await sw.fire("push");
  assert.deepEqual(sw.shown[0].actions, [{ action: "yes", title: "yes, $45" }, { action: "later", title: "not now, 1 week" }]);
  assert.deepEqual(sw.shown[0].data, { url: "/nod/r/4", ask: ASK });
});

test("the buttons decide without opening nod, and can be undone", async () => {
  const lamp = async () => ({ ok: true, json: async () => ({ title: "Lamp", requester: "Alex" }) });
  let sw = await press("yes", lamp);
  assert.deepEqual(sw.posts, [{ url: "/nod/api/requests/4/decide", type: "application/json", body: { decision: "yes", price_cents: 4500, version: 71 } }]);
  assert.equal(sw.shown[0].title, "Approved: Lamp");
  assert.equal(sw.shown[0].body, "$45. Alex can buy it.");
  assert.deepEqual(sw.shown[0].actions, [{ action: "undo", title: "undo" }]);
  assert.deepEqual(sw.opened, []);
  assert.equal(sw.told.length, 1, "open pages hear of it");

  const did = sw.shown[0];
  sw = await press("undo", lamp, did.data);
  assert.deepEqual(sw.posts, [{ url: "/nod/api/requests/4/reopen", type: "application/json", body: {} }]);
  assert.equal(sw.shown[0].title, "Taken back: Lamp");
  assert.equal(sw.shown[0].tag, did.tag, "each takes the last one's place");
  assert.equal(sw.shown[0].actions.length, 2);

  sw = await press("later", lamp);
  assert.deepEqual(sw.posts[0].body, { decision: "later", days: 7 });
  assert.equal(sw.shown[0].title, "Not now: Lamp");
  assert.equal(sw.shown[0].body, "It comes back in a week.");
});

test("something slept on can be let go from its notification", async () => {
  const ready = worker({ fetch: async () => ({ ok: true, json: async () => ({ notifications: [
    { id: 9, request_id: 4, title: "Still want a lamp?", body: "$45. You slept on it, and Alex can decide now.", url: "/nod/r/4", let_go: { price_cents: 4500, price: "$45" } },
  ] }) }) });
  await ready.fire("push");
  assert.deepEqual(ready.shown[0].actions, [{ action: "let_go", title: "never mind, let it go" }]);
  const sw = await press("let_go", async () => ({ ok: true, json: async () => ({ title: "Lamp" }) }), ready.shown[0].data);
  assert.deepEqual(sw.posts, [{ url: "/nod/api/requests/4/withdraw", type: "application/json", body: {} }]);
  assert.equal(sw.shown[0].title, "Let go: Lamp");
  assert.equal(sw.shown[0].body, "$45 not spent.");
  assert.equal(sw.shown[0].actions, undefined, "withdrawing can't be undone");
});

test("more time to buy is asked for and given from notifications", async () => {
  const cases = [
    [{ ask_time: true }, { action: "ask_time", title: "ask for more time" }, { id: 4 },
      "/nod/api/requests/4/ask-time", "Asked for more time: Lamp", "You'll hear if you get it."],
    [{ more_time: "14 days" }, { action: "give_time", title: "give 14 days more" }, { id: 4, days: "14 days" },
      "/nod/api/requests/4/give-time", "More time: Lamp", "Alex has 14 days to buy it."],
  ];
  for (const [fields, button, ask, url, title, body] of cases) {
    const got = worker({ fetch: async () => ({ ok: true, json: async () => ({ notifications: [
      { id: 9, request_id: 4, title: "About the lamp", body: "$45", url: "/nod/r/4", ...fields },
    ] }) }) });
    await got.fire("push");
    assert.deepEqual(got.shown[0].actions, [button]);
    assert.deepEqual(got.shown[0].data, { url: "/nod/r/4", ask });
    const sw = await press(button.action, async () => ({ ok: true, json: async () => ({ title: "Lamp", requester: "Alex" }) }), got.shown[0].data);
    assert.deepEqual(sw.posts, [{ url, type: "application/json", body: {} }]);
    assert.equal(sw.shown[0].title, title);
    assert.equal(sw.shown[0].body, body);
    assert.equal(sw.shown[0].silent, true);
    assert.equal(sw.told.length, 1);
  }
});

test("a subscription is approved as it was shown, and kept, from notifications", async () => {
  const push = async (fields) => {
    const got = worker({ fetch: async () => ({ ok: true, json: async () => ({ notifications: [
      { id: 9, request_id: 4, title: "About Netflix", body: "$15 a month, $180 a year", url: "/nod/r/4", ...fields },
    ] }) }) });
    await got.fire("push");
    return got.shown[0];
  };
  const netflix = async () => ({ ok: true, json: async () => ({ title: "Netflix", requester: "Alex", every: "month" }) });
  let n = await push({ decide: { price_cents: 1500, every: "month", price: "$15 a month" } });
  assert.equal(n.actions[0].title, "yes, $15 a month");
  let sw = await press("yes", netflix, n.data);
  assert.deepEqual(sw.posts[0].body, { decision: "yes", price_cents: 1500, every: "month" });
  assert.equal(sw.shown[0].body, "$15 a month. Alex can start it.");

  n = await push({ still: true });
  assert.deepEqual(n.actions, [{ action: "keep", title: "yes, keep it" }]);
  sw = await press("keep", netflix, n.data);
  assert.deepEqual(sw.posts, [{ url: "/nod/api/requests/4/keep", type: "application/json", body: {} }]);
  assert.equal(sw.shown[0].title, "Keeping Netflix");
});

test("a purchase that can be returned is kept from its notification", async () => {
  const got = worker({ fetch: async () => ({ ok: true, json: async () => ({ notifications: [
    { id: 9, request_id: 4, title: "Keeping Lamp?", body: "$45. The last day to return it is Jan 4.", url: "/nod/r/4", keeping: true },
  ] }) }) });
  await got.fire("push");
  assert.deepEqual(got.shown[0].actions, [{ action: "keeping", title: "yes, keep it" }]);
  const sw = await press("keeping", async () => ({ ok: true, json: async () => ({ title: "Lamp" }) }), got.shown[0].data);
  assert.deepEqual(sw.posts, [{ url: "/nod/api/requests/4/return-by", type: "application/json", body: { return_by: null } }]);
  assert.equal(sw.shown[0].title, "Keeping Lamp");
  assert.equal(sw.shown[0].body, "You won't be asked again.");
});

test("a button that fails says why, and a tap goes to the request", async () => {
  const cases = [
    [async () => ({ ok: false, status: 409, json: async () => ({ code: "changed", message: "the price is $49 now, look again" }) }), "the price is $49 now, look again. Tap to look."],
    [async () => ({ ok: false, status: 502, json: async () => { throw new SyntaxError("no json"); } }), "something went wrong (502). Tap to look."],
    [async () => { throw new TypeError("offline"); }, "can't reach nod, check the connection. Tap to look."],
  ];
  for (const [reply, body] of cases) {
    const sw = await press("yes", reply);
    assert.equal(sw.shown[0].title, "That didn't go through");
    assert.equal(sw.shown[0].body, body);
    assert.equal(sw.shown[0].actions, undefined);
    assert.deepEqual(sw.shown[0].data, { url: "/nod/r/4" });
  }
});

test("someone in several households is told which one it's from, and answers in it (NOD-86)", async () => {
  const decide = { price_cents: 4500, price: "$45", version: 71 };
  const got = worker({ fetch: async () => ({ ok: true, json: async () => ({ notifications: [
    { id: 9, request_id: 4, title: "Alex asked for a lamp", body: "$45", url: "/nod/r/4", decide, member: 1, with: "Alex" },
    { id: 10, title: "No-buy starts", body: "Until Jan 4.", url: "/nod/no-buy", member: 7, with: "Sam" },
    { id: 11, title: "Time to decide", body: "", url: "/nod/r/5", member: 7, with: "Sam" },
    // nobody to name in one that a partner left
    { id: 12, title: "Alex left nod", body: "", url: "/nod", member: 1, with: "" },
    // and nothing to say for someone in one household
    { id: 13, title: "Your month", body: "$45", url: "/nod/stats", member: 1, with: null },
  ] }) }) });
  await got.fire("push");
  assert.deepEqual(got.shown.map((n) => [n.body, n.data.url]), [["$45", "/nod/r/4?in=1"], ["Until Jan 4. (with Sam)", "/nod/no-buy?in=7"],
    ["(with Sam)", "/nod/r/5?in=7"], ["", "/nod?in=1"], ["$45", "/nod/stats"]]);

  const lamp = async () => ({ ok: true, json: async () => ({ title: "Lamp", requester: "Alex" }) });
  let sw = await press("yes", lamp, got.shown[0].data);
  assert.deepEqual(sw.posts, [{ url: "/nod/api/requests/4/decide", type: "application/json", member: "1", body: { decision: "yes", price_cents: 4500, version: 71 } }]);
  assert.equal(sw.shown[0].data.url, "/nod/r/4?in=1");
  sw = await press("undo", lamp, sw.shown[0].data);
  assert.equal(sw.posts[0].member, "1");
});

test("a push with nothing new shows nothing", async () => {
  const sw = worker();
  await sw.fire("push");
  assert.deepEqual(sw.shown, []);
});

test("a push that can't fetch says to open nod", async () => {
  for (const fetch of [async () => ({ ok: false, status: 401 }), async () => {
    throw new TypeError("offline");
  }]) {
    const sw = worker({ fetch });
    await sw.fire("push");
    assert.equal(sw.shown.length, 1);
    assert.equal(sw.shown[0].title, "nod");
    assert.equal(sw.shown[0].tag, "nod");
    assert.deepEqual(sw.shown[0].data, { url: "/nod" });
  }
});

test("a tap opens the request in a nod window, or a new one", async () => {
  const other = win("https://kominick.com/tick");
  const near = win("https://kominick.com/nodding");
  const stuck = win("https://kominick.com/nod/settings", { navigateFails: true });
  const open = win("https://kominick.com/nod");
  let closed = 0;
  const notification = { data: { url: "/nod/r/4" }, close: () => (closed += 1) };
  let sw = worker({ windows: [other, near, stuck, open] });
  await sw.fire("notificationclick", { notification });
  assert.equal(closed, 1);
  assert.deepEqual([other.focused, near.focused], [false, false]);
  assert.equal(stuck.focused, true);
  assert.equal(open.went, "/nod/r/4");
  assert.deepEqual(sw.opened, []);
  assert.deepEqual(sw.calls, ["matchAll window true"]);

  sw = worker({ windows: [other] });
  await sw.fire("notificationclick", { notification: { close: () => {} } });
  assert.deepEqual(sw.opened, ["/nod"]);
});

test("an open page goes where a tap leads by itself", async () => {
  // so it can ask about what isn't saved on it, and needn't load again
  const open = win("https://kominick.com/nod/settings", { answers: true });
  const sw = worker({ windows: [open] });
  await sw.fire("notificationclick", { notification: { data: { url: "/nod/r/4" }, close: () => {} } });
  assert.deepEqual([open.focused, open.told, open.went], [true, [{ type: "open", url: "/nod/r/4" }], null]);
  assert.deepEqual(sw.opened, []);
});

test("on nod's own host nothing comes before the paths", async () => {
  const at = "/sw.js";
  let sw = worker({ at, fetch: async () => ({ ok: true, json: async () => ({ notifications: [
    { id: 9, request_id: 4, title: "Alex asked for a lamp", body: "$45", url: "/r/4", decide: { price_cents: 4500, price: "$45" } },
  ] }) }) });
  await sw.fire("push");
  assert.ok(sw.calls.includes("fetch /api/notifications same-origin"));
  assert.equal(sw.shown[0].icon, "/static/icon-192.png");
  assert.equal(sw.shown[0].badge, "/static/badge-96.png");
  assert.equal(sw.shown[0].data.url, "/r/4");

  const { data } = sw.shown[0];
  sw = worker({ at, fetch: async () => ({ ok: true, json: async () => ({ title: "Lamp", requester: "Alex" }) }) });
  await sw.fire("notificationclick", { action: "yes", notification: { data, close: () => {} } });
  assert.equal(sw.posts[0].url, "/api/requests/4/decide");

  sw = worker({ at, fetch: async () => ({ ok: false, status: 401 }) });
  await sw.fire("push");
  assert.deepEqual(sw.shown[0].data, { url: "/" });

  // every page there is nod's
  const open = win("https://needanod.com/settings");
  sw = worker({ at, windows: [open] });
  await sw.fire("notificationclick", { notification: { data: { url: "/r/4" }, close: () => {} } });
  assert.equal(open.went, "/r/4");
  sw = worker({ at });
  await sw.fire("notificationclick", { notification: { close: () => {} } });
  assert.deepEqual(sw.opened, ["/"]);
});
