// Boots the tick page against jsdom with a recording 2d context, controllable
// timers and animation frames, and fake microphone and audio classes, so tests
// drive the real page script.
import { JSDOM } from "jsdom";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const html = readFileSync(new URL("../assets/index.html", import.meta.url), "utf8");
const accountHtml = readFileSync(new URL("../assets/account.html", import.meta.url), "utf8");
export const tick = require("../assets/static/app.js");
export const D = require("../assets/static/detector.js");
export const A = require("../assets/static/account.js");
export const L = require("../assets/static/library.js");

/**
 * An in-memory tick api (spec/tick-accounts.md) behind a fake `fetch`.
 * `enabled: false` answers every call 404, as with accounts off. Set
 * `fail[<"METHOD /path">]` to `{ status, json }` to fail a call; `calls`
 * logs every request, and `db` holds the state.
 */
export function fakeApi({ enabled = true, me = null, recordings = false } = {}) {
  const db = {
    me: me ? { id: 1, username: me, recordings, settings: null } : null,
    watches: [],
    timings: [],
    recordings: [],
    devices: [
      { id: 1, agent: "Mozilla/5.0 (X11; Linux x86_64) Firefox/130.0", last_used: new Date().toISOString(), current: true },
      { id: 2, agent: "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0) Safari/604.1", last_used: new Date(Date.now() - 3 * 86400e3).toISOString(), current: false },
    ],
    recovery: true,
    nextId: 10,
  };
  const calls = [];
  const fail = {};
  const json = (status, body) => ({ status, body: JSON.stringify(body) });
  const ok = (body) => json(200, body);
  const id = () => db.nextId++;
  const watchView = (w) => {
    const ts = db.timings.filter((t) => t.watch === w.id).sort((a, b) => b.id - a.id);
    return { ...w, timings: ts.length, last: ts[0] || null };
  };

  function route(method, path, body, query, headers) {
    const key = `${method} ${path}`;
    if (fail[key]) return json(fail[key].status, fail[key].json);
    if (!enabled) return json(404, { code: "not_found", message: "not found" });
    const signedIn = () => db.me || null;
    if (key === "GET /tick/api/me") return ok(db.me || { username: null });
    if (key === "POST /tick/api/signup" || key === "POST /tick/api/account/recover") {
      db.me = { id: 1, username: body.username.trim().toLowerCase(), recordings, settings: null };
      return ok({ ...db.me, recovery_code: "abcde-fghjk-mnpqr-stvwx-yz012" });
    }
    if (key === "POST /tick/api/login") {
      db.me = { id: 1, username: body.username.trim().toLowerCase(), recordings, settings: db.settings || null };
      return ok(db.me);
    }
    if (key === "POST /tick/api/logout") {
      db.me = null;
      return ok({ ok: true });
    }
    if (!signedIn()) return json(401, { code: "unauthorized", message: "sign in first" });
    if (key === "GET /tick/api/account") {
      return ok({
        ...db.me,
        sessions: db.devices.length,
        devices: db.devices,
        recovery: db.recovery,
        watches: db.watches.length,
        timings: db.timings.length,
        uploads: db.recordings.length,
      });
    }
    if (key === "POST /tick/api/account/username") {
      db.me.username = body.username.trim().toLowerCase();
      return ok(db.me);
    }
    if (key === "POST /tick/api/account/password") return ok(db.me);
    if (key === "POST /tick/api/account/recovery") return ok({ recovery_code: "zzzzz-zzzzz-zzzzz-zzzzz-zzzzz" });
    if (key === "POST /tick/api/account/sign-out-device") {
      db.devices = db.devices.filter((d) => d.id !== body.id || d.current);
      return ok({ ok: true });
    }
    if (key === "POST /tick/api/account/sign-out-others") {
      const ended = db.devices.length - 1;
      db.devices = db.devices.filter((d) => d.current);
      return ok({ ended });
    }
    if (key === "POST /tick/api/account/delete") {
      db.me = null;
      return ok({ ok: true });
    }
    if (key === "POST /tick/api/settings") {
      db.me.settings = body.settings;
      db.settings = body.settings;
      return ok({ settings: body.settings });
    }
    if (key === "GET /tick/api/watches") {
      const watches = [...db.watches].sort((a, b) => a.name.toLowerCase().localeCompare(b.name.toLowerCase()));
      return ok({ watches: watches.map(watchView) });
    }
    if (key === "POST /tick/api/watches") {
      const name = body.name.trim();
      if (!name) return json(400, { code: "invalid", message: "a watch name is 1-40 characters" });
      if (db.watches.some((w) => w.name.toLowerCase() === name.toLowerCase())) {
        return json(409, { code: "taken", message: "you already have a watch with that name" });
      }
      const w = { id: id(), name, created: new Date().toISOString() };
      db.watches.push(w);
      return ok(w);
    }
    let m = path.match(/^\/tick\/api\/watches\/(\d+)(\/delete|\/timings)?$/);
    if (m) {
      const w = db.watches.find((x) => x.id === Number(m[1]));
      if (!w) return json(404, { code: "not_found", message: "no such watch" });
      if (method === "POST" && !m[2]) {
        w.name = body.name.trim();
        return ok(w);
      }
      if (m[2] === "/delete") {
        db.watches = db.watches.filter((x) => x !== w);
        db.timings = db.timings.filter((t) => t.watch !== w.id);
        for (const r of db.recordings) if (r.watch === w.id) r.watch = null;
        return ok({ ok: true });
      }
      if (method === "GET") {
        const ts = db.timings.filter((t) => t.watch === w.id).sort((a, b) => b.id - a.id);
        return ok({ timings: ts });
      }
      const t = { id: id(), watch: w.id, taken: new Date(2026, 9, 13, 9, 5).toISOString(), note: (body.note || "").trim(), positions: body.positions };
      db.timings.push(t);
      return ok(t);
    }
    m = path.match(/^\/tick\/api\/timings\/(\d+)\/delete$/);
    if (m) {
      db.timings = db.timings.filter((t) => t.id !== Number(m[1]));
      return ok({ ok: true });
    }
    if (key === "GET /tick/api/recordings") {
      return ok({ allowed: db.me.recordings, recordings: [...db.recordings].reverse() });
    }
    if (key === "POST /tick/api/recordings") {
      if (!db.me.recordings) return json(403, { code: "not_allowed", message: "recording uploads are not enabled for this account" });
      assert(headers["content-type"] === "audio/wav", "uploads say audio/wav");
      const r = {
        id: id(),
        name: query.get("name") || "recording.wav",
        bytes: body.size,
        secs: 30,
        sample_rate: 48000,
        watch: query.has("watch") ? Number(query.get("watch")) : null,
        created: new Date().toISOString(),
        blob: body,
      };
      db.recordings.push(r);
      const { blob, ...shown } = r;
      return ok(shown);
    }
    m = path.match(/^\/tick\/api\/recordings\/(\d+)(\/delete)?$/);
    if (m) {
      const r = db.recordings.find((x) => x.id === Number(m[1]));
      if (!r) return json(404, { code: "not_found", message: "no such recording" });
      if (m[2]) {
        db.recordings = db.recordings.filter((x) => x !== r);
        return ok({ ok: true });
      }
      return { status: 200, bytes: r.bytes_body || new ArrayBuffer(8) };
    }
    return json(404, { code: "not_found", message: `no route ${key}` });
  }

  async function fetch(url, opts = {}) {
    const method = opts.method || "GET";
    const u = new URL(url, "https://example.test");
    const headers = opts.headers || {};
    let body = opts.body;
    if (typeof body === "string") body = JSON.parse(body);
    calls.push({ method, path: u.pathname, query: u.search, body });
    const r = route(method, u.pathname, body, u.searchParams, headers);
    return {
      ok: r.status < 300,
      status: r.status,
      json: async () => JSON.parse(r.body),
      arrayBuffer: async () => r.bytes,
    };
  }

  // the database lives in this module's memory, so failed asserts surface
  function assert(cond, msg) {
    if (!cond) throw new Error(msg);
  }

  return { fetch, calls, fail, db };
}

/** A 2d context that records every call and property write. */
export function fakeCtx() {
  const state = { calls: [] };
  return new Proxy(state, {
    get(t, k) {
      if (k in t) return t[k];
      return (...args) => {
        t.calls.push([k, ...args]);
      };
    },
    set(t, k, v) {
      t[k] = v;
      t.calls.push(["set", k, v]);
      return true;
    },
  });
}

/** The calls of the latest frame: each draw starts with setTransform. */
export function frameCalls(ctx) {
  let start = 0;
  ctx.calls.forEach((c, i) => {
    if (c[0] === "setTransform") start = i;
  });
  return ctx.calls.slice(start);
}

/** Texts drawn with fillText in the latest frame. */
export const texts = (ctx) => frameCalls(ctx).filter((c) => c[0] === "fillText").map((c) => c[1]);
export const callsOf = (ctx, name) => frameCalls(ctx).filter((c) => c[0] === name);
export const sets = (ctx, prop) => frameCalls(ctx).filter((c) => c[0] === "set" && c[1] === prop).map((c) => c[2]);

/**
 * Boot the page. `storage` seeds localStorage (a string, or "throw" for a
 * storage that throws), `canvas: false` makes getContext return null, and
 * `raf: false` removes requestAnimationFrame, `media` answers matchMedia
 * queries (a function of the query), and `session` seeds the saved positions.
 */
export function boot({ storage, canvas = true, raf = true, dpr, media, session, api } = {}) {
  const dom = new JSDOM(html, { url: "https://example.test/tick" });
  const win = dom.window;
  if (api) win.fetch = api.fetch;
  const nav = navigation(win);
  if (media) win.matchMedia = (q) => ({ matches: media(q) });
  if (session !== undefined) win.localStorage.setItem("tick.session", session);
  const ctxs = new Map();
  win.HTMLCanvasElement.prototype.getContext = function () {
    if (!canvas) return null;
    if (!ctxs.has(this.id)) ctxs.set(this.id, fakeCtx());
    return ctxs.get(this.id);
  };
  if (dpr) win.devicePixelRatio = dpr;

  if (storage === "throw") {
    Object.defineProperty(win, "localStorage", {
      configurable: true,
      get() {
        throw new Error("blocked");
      },
    });
  } else if (storage !== undefined) {
    win.localStorage.setItem("tick.settings", storage);
  }

  // animation frames and timers run only when a test flushes them
  const frames = [];
  if (raf) win.requestAnimationFrame = (fn) => frames.push(fn);
  else win.requestAnimationFrame = undefined;
  const timeouts = [];
  win.setTimeout = (fn) => timeouts.push(fn);
  const intervals = new Map();
  let nextId = 1;
  win.setInterval = (fn, ms) => {
    intervals.set(nextId, { fn, ms });
    return nextId++;
  };
  win.clearInterval = (id) => intervals.delete(id);
  let clock = 0;
  Object.defineProperty(win, "performance", { configurable: true, value: { now: () => clock } });

  const app = tick.createTick(win);
  app.start();
  const $ = (id) => win.document.getElementById(id);
  // with an api, the page's account and library as a browser starts them
  let account = null;
  let library = null;
  let ready = Promise.resolve(null);
  if (api) {
    account = A.createAccount(win, { go: nav.go });
    library = L.createLibrary(win, app, account);
    account.start();
    ready = account.load().then(async (me) => {
      await library.start(me);
      return me;
    });
  }

  return {
    win,
    app,
    account,
    library,
    ready,
    nav,
    $,
    ctxs,
    ctx: (id) => ctxs.get(id),
    intervals,
    /** Run pending animation frames (and timeout-scheduled renders). */
    flush() {
      while (frames.length) frames.shift()();
      while (timeouts.length) timeouts.shift()();
    },
    /** Advance the fake clock, firing every interval each `step` ms. */
    advance(ms, step = 50) {
      for (let t = 0; t < ms; t += step) {
        clock += step;
        for (const { fn } of [...intervals.values()]) fn();
      }
    },
    change(id, value) {
      const node = $(id);
      node.value = value;
      node.dispatchEvent(new win.Event("change"));
    },
    click(id) {
      $(id).dispatchEvent(new win.MouseEvent("click"));
    },
  };
}

/** Wait for queued promise callbacks to run. */
export const settle = () => new Promise((r) => setImmediate(r));

/**
 * Record `location.assign` instead of navigating (jsdom can't), and answer
 * `confirm` and `prompt` from queues the test fills.
 */
function navigation(win) {
  const nav = { went: [], confirms: [], prompts: [] };
  // jsdom's location can't be swapped, so the account is handed this
  nav.go = (url) => nav.went.push(url);
  win.confirm = () => (nav.confirms.length ? nav.confirms.shift() : true);
  win.prompt = () => (nav.prompts.length ? nav.prompts.shift() : null);
  return nav;
}

/** Boot the account page (account.html) against `api`. */
export function bootAccountPage({ api }) {
  const dom = new JSDOM(accountHtml, { url: "https://example.test/tick/account" });
  const win = dom.window;
  win.fetch = api.fetch;
  const nav = navigation(win);
  const account = A.createAccount(win, { go: nav.go });
  const page = A.createAccountPage(win, account);
  account.start();
  const ready = account.load().then((me) => page.start(me));
  const $ = (id) => win.document.getElementById(id);
  return {
    win,
    account,
    page,
    ready,
    nav,
    $,
    click(id) {
      $(id).dispatchEvent(new win.MouseEvent("click"));
    },
    submit(id) {
      $(id).dispatchEvent(new win.Event("submit", { cancelable: true }));
    },
  };
}

/**
 * Fake microphone and audio graph. `worklet: false` leaves out
 * AudioWorklet so the page falls back to a ScriptProcessor. Returns hooks to
 * push audio and to observe cleanup.
 */
export function fakeAudio(win, { worklet = true, deny, addModule, gum } = {}) {
  const log = { tracksStopped: 0, closed: 0, connected: [], modules: [], constraints: null };
  const track = { stop: () => log.tracksStopped++ };
  const stream = { getTracks: () => [track] };
  Object.defineProperty(win.navigator, "mediaDevices", {
    configurable: true,
    value: {
      getUserMedia: (c) => {
        log.constraints = c;
        if (gum) return gum();
        if (deny) return Promise.reject(deny);
        return Promise.resolve(stream);
      },
    },
  });
  let node = null;
  const connectable = (name) => ({ name, connect: (to) => log.connected.push([name, to && to.name]) });
  class FakeContext {
    constructor() {
      this.sampleRate = 48000;
      this.destination = { name: "destination" };
      if (worklet) {
        this.audioWorklet = {
          addModule: (url) => {
            log.modules.push(url);
            return addModule ? addModule() : Promise.resolve();
          },
        };
      }
    }
    createMediaStreamSource() {
      return connectable("input");
    }
    createGain() {
      return { ...connectable("mute"), gain: { value: 1 } };
    }
    createScriptProcessor(size) {
      log.blockSize = size;
      node = connectable("processor");
      return node;
    }
    resume() {
      return Promise.resolve();
    }
    close() {
      log.closed++;
    }
  }
  win.AudioContext = FakeContext;
  if (worklet) {
    win.AudioWorkletNode = class {
      constructor(ctx, name) {
        log.processor = name;
        this.name = "worklet";
        this.port = {};
        this.connect = (to) => log.connected.push(["worklet", to && to.name]);
        node = this;
      }
    };
  } else {
    delete win.AudioWorkletNode;
  }
  return {
    log,
    /** Send `secs` of a synthesized watch through the current audio node. */
    play(watch, secs) {
      const gen = D.synth({ sampleRate: 48000, ...watch });
      for (let i = 0; i < secs * 48000; i += 2048) {
        const block = gen.next(2048);
        if (worklet) node.port.onmessage({ data: block });
        else node.onaudioprocess({ inputBuffer: { getChannelData: () => block } });
      }
    },
  };
}
