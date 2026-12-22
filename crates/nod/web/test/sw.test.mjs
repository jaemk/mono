import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

const source = readFileSync(new URL("../../assets/sw.js", import.meta.url), "utf8");

/** Run the worker against a fake `self`; `fetch` answers the one request. */
function worker({ fetch = async () => ({ ok: true, json: async () => ({ notifications: [] }) }), windows = [] } = {}) {
  const handlers = {};
  const shown = [];
  const opened = [];
  const calls = [];
  const self = {
    addEventListener: (name, fn) => {
      handlers[name] = fn;
    },
    skipWaiting: () => calls.push("skipWaiting"),
    fetch: async (url, init) => {
      calls.push(`fetch ${url} ${init.credentials}`);
      return fetch();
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
  return { fire, shown, opened, calls };
}

function win(url, { navigateFails = false } = {}) {
  const w = { url, focused: false, went: null };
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
    badge: "/nod/static/badge-96.png", data: { url } };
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
  const stuck = win("https://kominick.com/nod/settings", { navigateFails: true });
  const open = win("https://kominick.com/nod");
  let closed = 0;
  const notification = { data: { url: "/nod/r/4" }, close: () => (closed += 1) };
  let sw = worker({ windows: [other, stuck, open] });
  await sw.fire("notificationclick", { notification });
  assert.equal(closed, 1);
  assert.equal(other.focused, false);
  assert.equal(stuck.focused, true);
  assert.equal(open.went, "/nod/r/4");
  assert.deepEqual(sw.opened, []);
  assert.deepEqual(sw.calls, ["matchAll window true"]);

  sw = worker({ windows: [other] });
  await sw.fire("notificationclick", { notification: { close: () => {} } });
  assert.deepEqual(sw.opened, ["/nod"]);
});
