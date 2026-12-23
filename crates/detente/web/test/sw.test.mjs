import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

const source = readFileSync(new URL("../../assets/sw.js", import.meta.url), "utf8");

/** The worker run with a network that answers by `net(url)` and nothing kept yet. */
function worker(net) {
  const stores = new Map();
  const store = (name) => {
    if (!stores.has(name)) stores.set(name, new Map());
    const kept = stores.get(name);
    return {
      match: async (key) => kept.get(key),
      put: async (key, response) => { kept.set(key, response); },
      addAll: async (keys) => { for (const key of keys) kept.set(key, await net(key)); },
    };
  };
  const listeners = {};
  const timers = [];
  const self = {
    location: { origin: "https://detente.example" },
    caches: {
      open: async (name) => store(name),
      keys: async () => [...stores.keys()],
      delete: async (name) => stores.delete(name),
    },
    fetch: async (request) => net(typeof request === "string" ? request : new URL(request.url).pathname),
    setTimeout: (f) => timers.push(f),
    addEventListener: (name, f) => { listeners[name] = f; },
    skipWaiting: () => { self.skipped = true; },
    clients: { claim: () => { self.claimed = true; } },
  };
  vm.runInNewContext(source, { self, URL, Promise });
  /** What the worker answers `path` with, or undefined when it leaves it to the browser. */
  const asks = (path, { mode = "cors", method = "GET", origin = self.location.origin } = {}) => {
    let answered;
    listeners.fetch({ request: { url: `${origin}${path}`, mode, method }, respondWith: (a) => { answered = a; } });
    return answered;
  };
  const run = async (name) => {
    let done;
    listeners[name]({ waitUntil: (p) => { done = p; } });
    await done;
  };
  return { self, stores, timers, asks, run };
}

const response = (body, extra = {}) => ({ ok: true, redirected: false, body, clone() { return this; }, ...extra });

test("the shell is kept when the worker is installed, and old shells are dropped", async () => {
  const w = worker(async (path) => response(`net ${path}`));
  w.stores.set("detente-shell-0", new Map());
  w.stores.set("other", new Map());
  await w.run("install");
  assert.ok(w.self.skipped);
  // The app's document is kept from a page that is it whoever asks.
  const shell = w.stores.get("detente-shell-2");
  assert.deepEqual([...shell.keys()], ["/app.js", "/app.css", "/icon.svg", "/shell"]);
  assert.equal(shell.get("/shell").body, "net /search");
  await w.run("activate");
  assert.ok(w.self.claimed);
  assert.deepEqual([...w.stores.keys()].sort(), ["detente-shell-2", "other"]);
  const down = worker(async (path) => response("no", { ok: path !== "/search" }));
  await down.run("install");
  assert.equal(down.stores.get("detente-shell-2").has("/shell"), false);
});

test("the network is asked first, and what is kept answers when it fails or is slow", async () => {
  let net = async (path) => response(`net ${path}`);
  const w = worker((path) => net(path));
  // Nothing kept: the network's answer is given, and kept.
  assert.equal((await w.asks("/app.js")).body, "net /app.js");
  assert.equal(w.stores.get("detente-shell-2").get("/app.js").body, "net /app.js");
  // Every page is the one document.
  assert.equal((await w.asks("/pr/o/r/7", { mode: "navigate" })).body, "net /pr/o/r/7");
  assert.deepEqual([...w.stores.get("detente-shell-2").keys()], ["/app.js", "/shell"]);
  // The first page is given and not kept: signed out, it is not the app's document.
  assert.equal((await w.asks("/", { mode: "navigate" })).body, "net /");
  assert.equal(w.stores.get("detente-shell-2").get("/shell").body, "net /pr/o/r/7");
  // The network fails: what was kept answers.
  net = async () => { throw new TypeError("offline"); };
  assert.equal((await w.asks("/issue/o/r/8", { mode: "navigate" })).body, "net /pr/o/r/7");
  for (const path of ["/search", "/notifications", "/issues/o/r", "/commit/o/r/abc1234", "/compare/o/r/a...b", "/code/o/r?ref=x", "/commits/o/r", "/releases/o/r"]) {
    assert.equal((await w.asks(path, { mode: "navigate" })).body, "net /pr/o/r/7", path);
  }
  assert.equal((await w.asks("/app.js")).body, "net /app.js");
  // With nothing kept the failure is the browser's to show.
  await assert.rejects(w.asks("/app.css"), /offline/);
  // The network is slow: what was kept answers after the wait.
  net = () => new Promise(() => {});
  const slow = w.asks("/", { mode: "navigate" });
  await new Promise((r) => setImmediate(r));
  w.timers.at(-1)();
  assert.equal((await slow).body, "net /pr/o/r/7");
  // The site is down, as while it is deployed: what was kept answers.
  net = async () => response("bad gateway", { ok: false, status: 502 });
  assert.equal((await w.asks("/app.js")).body, "net /app.js");
  // A refusal or a redirect is given, and not kept.
  net = async () => response("no", { ok: false });
  assert.equal((await w.asks("/app.js")).body, "no");
  net = async () => response("moved", { redirected: true });
  assert.equal((await w.asks("/app.js")).body, "moved");
  assert.equal(w.stores.get("detente-shell-2").get("/app.js").body, "net /app.js");
});

test("what GitHub says, signing in, and writes are left to the network", async () => {
  const w = worker(async () => response("x"));
  for (const [path, options] of [
    ["/api/pulls", {}],
    ["/api/pull/o/r/7/raw?path=a&ref=b", {}],
    ["/login", { mode: "navigate" }],
    ["/callback?code=x", { mode: "navigate" }],
    ["/o/r/pull/7", { mode: "navigate" }],
    ["/", {}],
    ["/app.js", { method: "POST" }],
    ["/app.js", { origin: "https://other.example" }],
  ]) {
    assert.equal(w.asks(path, options), undefined, path);
  }
  assert.equal(w.stores.size, 0);
});
