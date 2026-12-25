import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

const source = readFileSync(new URL("../../assets/sw.js", import.meta.url), "utf8");
const ORIGIN = "https://detente.example";
const SHELL = "detente-shell-3";

/** The worker run with a network that answers by `net(path)` and nothing kept yet. */
function worker(net) {
  const stores = new Map();
  const store = (name) => {
    if (!stores.has(name)) stores.set(name, new Map());
    const kept = stores.get(name);
    return {
      match: async (key) => kept.get(key),
      put: async (key, response) => { kept.set(key, response); },
      delete: async (key) => kept.delete(typeof key === "string" ? key : key.url.slice(ORIGIN.length)),
      keys: async () => [...kept.keys()].map((key) => ({ url: ORIGIN + key })),
    };
  };
  const listeners = {};
  const timers = [];
  const self = {
    location: { origin: ORIGIN },
    caches: {
      open: async (name) => store(name),
      keys: async () => [...stores.keys()],
      delete: async (name) => stores.delete(name),
    },
    fetch: async (request) => net(typeof request === "string" ? request : request.url.slice(ORIGIN.length)),
    setTimeout: (f) => timers.push(f),
    addEventListener: (name, f) => { listeners[name] = f; },
    skipWaiting: () => { self.skipped = true; },
    clients: { claim: () => { self.claimed = true; } },
  };
  vm.runInNewContext(source, { self, URL, Promise });
  const waits = [];
  /** What the worker answers `path` with, or undefined when it leaves it to the browser. */
  const asks = (path, { mode = "cors", method = "GET", origin = ORIGIN } = {}) => {
    let answered;
    listeners.fetch({ request: { url: `${origin}${path}`, mode, method }, respondWith: (a) => { answered = a; }, waitUntil: (p) => waits.push(p) });
    return answered;
  };
  /** The body of the page at `path`, once what is done after it is done. */
  const opens = async (path) => {
    const answer = await asks(path, { mode: "navigate" });
    await Promise.all(waits);
    return answer.body;
  };
  const run = async (name, data) => {
    let done;
    listeners[name]({ data, waitUntil: (p) => { done = p; } });
    await done;
  };
  const kept = () => [...(stores.get(SHELL)?.keys() || [])].sort();
  return { self, stores, timers, waits, asks, opens, run, kept };
}

const response = (body, { headers = {}, ...extra } = {}) => ({
  ok: true, status: 200, redirected: false, body, headers: { get: (name) => headers[name] ?? null }, clone() { return this; }, ...extra,
});
/** A site with version `v` of the app, whose first page is the app to one signed in. */
const site = (v, { signedIn = true } = {}) => (path) => {
  if (path === "/" && !signedIn) return response("landing", { headers: { "x-detente-version": v } });
  if (/^\/(app\.js|app\.css|icon\.svg)/.test(path)) return response(`${path} of ${v}`, { headers: { "x-detente-version": v } });
  return response(`app ${v}`, { headers: { "x-detente-version": v, "x-detente-page": "app" } });
};
const files = (v) => [`/app.css?v=${v}`, `/app.js?v=${v}`];

test("the shell is kept when the worker is installed, and old shells are dropped", async () => {
  const w = worker(site("a"));
  w.stores.set("detente-shell-2", new Map());
  w.stores.set("other", new Map());
  await w.run("install");
  assert.ok(w.self.skipped);
  // From a page that is the app whoever asks; the first page is not known to be.
  assert.deepEqual(w.kept(), [...files("a"), "/icon.svg", "/shell"]);
  await w.run("activate");
  assert.ok(w.self.claimed);
  assert.deepEqual([...w.stores.keys()].sort(), [SHELL, "other"]);
  // Installed while the site is down it keeps nothing.
  const down = worker(async () => response("no", { ok: false, status: 502 }));
  await down.run("install");
  assert.deepEqual(down.kept(), []);
});

test("a page opens as it was kept, and the next one as the site has it now", async () => {
  let net = site("a");
  const w = worker((path) => net(path));
  // Nothing kept: the site's answer is given, and kept.
  assert.equal(await w.opens("/pr/o/r/7"), "app a");
  assert.deepEqual(w.kept(), [...files("a"), "/icon.svg", "/shell"]);
  net = site("b");
  for (const path of ["/issue/o/r/8", "/search"]) assert.equal(await w.opens(path), path === "/search" ? "app b" : "app a");
  // The files of the version before stay for the pages opening, and go with the next.
  assert.deepEqual(w.kept(), [...files("a"), ...files("b"), "/icon.svg", "/shell"].sort());
  assert.equal((await w.asks("/app.js?v=a")).body, "/app.js?v=a of a");
  assert.equal((await w.asks("/app.js?v=b")).body, "/app.js?v=b of b");
  net = site("c");
  await w.opens("/runs/o/r");
  assert.deepEqual(w.kept(), [...files("b"), ...files("c"), "/icon.svg", "/shell"].sort());
  // Files that are not kept are the site's.
  assert.equal((await w.asks("/app.css?v=z")).body, "/app.css?v=z of c");
  // Told by a page that there is a newer one, it is kept at once.
  net = site("d");
  await w.run("message", "other");
  assert.equal(w.stores.get(SHELL).get("/shell").body, "app c");
  await w.run("message", "renew");
  assert.equal(await w.opens("/code/o/r?ref=x"), "app d");
});

test("a document is not kept with the files of another version", async () => {
  let net = site("a");
  const w = worker((path) => net(path));
  await w.run("install");
  // While the site is deployed, one machine has the new version and another the old.
  net = (path) => (path.startsWith("/app.") ? site("a")(path) : site("b")(path));
  assert.equal(await w.opens("/search"), "app a");
  assert.equal(await w.opens("/search"), "app a");
  assert.deepEqual(w.kept(), [...files("a"), "/icon.svg", "/shell"]);
  net = (path) => (path.startsWith("/app.js") ? response("no", { ok: false, status: 502 }) : site("b")(path));
  await w.opens("/search");
  assert.equal(await w.opens("/search"), "app a");
  net = site("b");
  await w.opens("/search");
  assert.equal(await w.opens("/search"), "app b");
});

test("the first page is kept while it is the app", async () => {
  let net = site("a", { signedIn: false });
  const w = worker((path) => net(path));
  await w.run("install");
  assert.equal(await w.opens("/"), "landing");
  assert.ok(!w.kept().includes("/"));
  // Signed in, it is the app, from then on at once.
  net = site("a");
  assert.equal(await w.opens("/"), "app a");
  assert.ok(w.kept().includes("/"));
  net = async () => { throw new TypeError("offline"); };
  assert.equal(await w.opens("/"), "app a");
  // It is of the version of the others.
  net = site("b");
  await w.opens("/search");
  assert.equal(await w.opens("/"), "app b");
  // Signing out drops it, and so does an answer that is not the app.
  assert.equal(w.asks("/logout", { method: "POST" }), undefined);
  await Promise.all(w.waits);
  assert.ok(!w.kept().includes("/"));
  await w.opens("/");
  net = site("b", { signedIn: false });
  assert.equal(await w.opens("/"), "app b");
  assert.equal(await w.opens("/"), "landing");
});

test("with no network what is kept opens, the first page after a wait when it is slow", async () => {
  let net = site("a");
  const w = worker((path) => net(path));
  net = async () => { throw new TypeError("offline"); };
  // With nothing kept the failure is the browser's to show.
  await assert.rejects(w.asks("/pr/o/r/7", { mode: "navigate" }), /offline/);
  await assert.rejects(w.asks("/app.css?v=a"), /offline/);
  net = site("a");
  await w.run("install");
  net = async () => { throw new TypeError("offline"); };
  for (const path of ["/", "/search", "/notifications", "/issues/o/r", "/commit/o/r/abc1234", "/compare/o/r/a...b", "/code/o/r?ref=x", "/commits/o/r", "/releases/o/r"]) {
    assert.equal(await w.opens(path), "app a", path);
  }
  assert.equal((await w.asks("/icon.svg")).body, "/icon.svg of a");
  net = async () => response("bad gateway", { ok: false, status: 502 });
  assert.equal(await w.opens("/"), "app a");
  net = () => new Promise(() => {});
  const slow = w.asks("/", { mode: "navigate" });
  await new Promise((r) => setImmediate(r));
  w.timers.at(-1)();
  assert.equal((await slow).body, "app a");
});

test("what GitHub says, signing in, and writes are left to the network", async () => {
  const w = worker(async () => response("x"));
  for (const [path, options] of [
    ["/api/pulls", {}],
    ["/api/pull/o/r/7/raw?path=a&ref=b", {}],
    ["/login", { mode: "navigate" }],
    ["/callback?code=x", { mode: "navigate" }],
    ["/about", { mode: "navigate" }],
    ["/o/r/pull/7", { mode: "navigate" }],
    ["/", {}],
    // One from before the document named its version.
    ["/app.js", {}],
    ["/app.js?v=a", { method: "POST" }],
    ["/app.js?v=a", { origin: "https://other.example" }],
  ]) {
    assert.equal(w.asks(path, options), undefined, path);
  }
  assert.equal(w.stores.size, 0);
});
