// Boots the player page against jsdom with its own clock, and with a Spotify
// that plays songs by that clock and does what it is told, so tests drive the
// real page script.
import { JSDOM } from "jsdom";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";

process.env.TZ = "America/New_York";

const require = createRequire(import.meta.url);
const html = readFileSync(new URL("../assets/index.html", import.meta.url), "utf8");
export const spot = require("../assets/static/app.js");

/** Thursday, December 24, 1 in the afternoon. */
const NOW = Date.UTC(2026, 11, 24, 18, 0, 0);

export const HARBOR = {
  id: "t1",
  uri: "spotify:track:t1",
  name: "Harbor Lights",
  duration_ms: 247000,
  artists: [{ name: "Ana Ferreira" }, { name: "Low Field" }],
  album: {
    name: "Salt Pond",
    images: [
      { url: "https://i.example/640", width: 640 },
      { url: "https://i.example/300", width: 300 },
      { url: "https://i.example/64", width: 64 },
    ],
  },
};
export const EBB = { ...HARBOR, id: "t2", uri: "spotify:track:t2", name: "Ebb", duration_ms: 180000 };

/** Wait for queued promise callbacks to run, reading answers included. */
const settle = async () => {
  for (let i = 0; i < 3; i++) await new Promise((r) => setImmediate(r));
};

const json = (body, status = 200, headers = {}) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });
export const refusal = (status, reason, message = "Player command failed", headers) =>
  json({ error: { status, message, reason } }, status, headers);
/** What a fetch that doesn't follow redirects gets when signed out. */
const redirected = { type: "opaqueredirect", ok: false, status: 0 };

/**
 * Boot the page. `player` overrides what Spotify is playing (null for
 * nothing), `site` the answers of this site by path, `dark` and `pixels` what
 * the page sees of the theme and the album cover.
 */
export async function boot({ player = {}, site = {}, dark = false, pixels, wakeLock } = {}) {
  const dom = new JSDOM(html, { url: "https://example.test/spot" });
  const win = dom.window;
  const doc = win.document;

  // ---- the clock
  let clock = NOW;
  win.Date = class extends Date {
    constructor(...args) {
      super(...(args.length ? args : [clock]));
    }
    static now() {
      return clock;
    }
  };
  const timers = new Map();
  let lastTimer = 0;
  win.setTimeout = (fn, ms) => {
    timers.set((lastTimer += 1), { at: clock + ms, fn });
    return lastTimer;
  };
  win.clearTimeout = (id) => timers.delete(id);
  /** Let time pass, running what comes due on the way. */
  const advance = async (ms) => {
    const until = clock + ms;
    for (;;) {
      const [id, next] = [...timers].sort((a, b) => a[1].at - b[1].at || a[0] - b[0])[0] || [];
      if (!next || next.at > until) break;
      clock = next.at;
      timers.delete(id);
      next.fn();
      await settle();
    }
    clock = until;
  };

  // ---- what jsdom leaves out
  let themeChanged = null;
  const theme = {
    matches: dark,
    addEventListener: (_, fn) => {
      themeChanged = fn;
    },
  };
  win.matchMedia = () => theme;
  win.Element.prototype.setPointerCapture = () => {};
  const shown = [];
  win.Element.prototype.scrollIntoView = function () {
    shown.push(this.id);
  };
  win.AbortSignal.timeout = (ms) => ({ ms });
  win.HTMLCanvasElement.prototype.getContext = () => ({
    drawImage: () => {},
    getImageData: () => {
      if (!pixels) throw new Error("the canvas has been tainted");
      return { data: pixels };
    },
  });
  if (wakeLock) Object.defineProperty(win.navigator, "wakeLock", { value: wakeLock });
  let hidden = false;
  Object.defineProperty(doc, "hidden", { get: () => hidden });

  // ---- spotify
  const spotify = {
    item: HARBOR,
    device: { id: "d1", name: "Living room" },
    /** The devices that have Spotify open while nothing plays. */
    idle: [],
    /** The songs that can be started, by uri. */
    catalog: { [HARBOR.uri]: HARBOR, [EBB.uri]: EBB },
    playing: true,
    at: 71000,
    since: clock,
    /** How long an answer takes. */
    delay: 0,
    /** Answers to give instead of the real ones: a Response, or a function. */
    next: [],
    ...player,
    position() {
      return this.at + (this.playing ? clock - this.since : 0);
    },
    jump(at) {
      this.at = at;
      this.since = clock;
    },
    start(item) {
      this.item = item;
      this.jump(0);
      this.playing = true;
    },
  };
  if (player === null) spotify.device = null;
  const calls = [];

  const answer = (method, url, body) => {
    const query = Object.fromEntries(url.searchParams);
    if (url.pathname.endsWith("/devices")) return json({ devices: spotify.idle });
    if (method === "GET") {
      if (!spotify.device) return new Response(null, { status: 204 });
      return json({
        device: spotify.device,
        is_playing: spotify.playing,
        progress_ms: spotify.position(),
        currently_playing_type: spotify.item ? "track" : "ad",
        item: spotify.item,
      });
    }
    if (body) {
      const { uris } = JSON.parse(body);
      spotify.device = spotify.device || spotify.idle.find((d) => d.id === query.device_id);
      spotify.start(spotify.catalog[uris[0]]);
      return new Response(null, { status: 204 });
    }
    const at = spotify.position();
    if (url.pathname.endsWith("/seek")) spotify.jump(Number(query.position_ms));
    else spotify.jump(at);
    if (url.pathname.endsWith("/play")) spotify.playing = true;
    if (url.pathname.endsWith("/pause")) spotify.playing = false;
    // commands are answered with an id that isn't json
    return new Response("QAcOwXUpTG", { status: 200 });
  };

  // ---- this site
  const answers = {
    "/spot/api/token": () => json({ token: "token-1" }),
    "/spot/api/summary": () => json({ summary: [] }),
    "/spot/api/recent": () => json({ recent: [] }),
    "/spot/api/songs": () => json({ songs: [] }),
    "/spot/api/top": () => json({ top: [] }),
    // answers with what it is sent, as the server does
    "/spot/api/settings": (sent) => json(sent || { save_plays: false }),
  };
  for (const [path, body] of Object.entries(site)) answers[path] = body;

  win.fetch = async (to, { method = "GET", headers = {}, signal, body } = {}) => {
    const url = new URL(to, win.location.href);
    const call = {
      method,
      path: url.pathname.replace("/v1/me/player", "") || "/",
      query: Object.fromEntries(url.searchParams),
      at: clock,
      headers,
      signal,
      body: body && JSON.parse(body),
    };
    calls.push(call);
    if (url.host !== "api.spotify.com") {
      const reply = answers[url.pathname];
      const got = typeof reply === "function" ? await reply(call.body) : reply === "signed out" ? redirected : json(reply);
      if (got instanceof Error) throw got;
      return got;
    }
    if (spotify.delay) await new Promise((r) => win.setTimeout(r, spotify.delay));
    const instead = spotify.next.shift();
    if (instead instanceof Error) throw instead;
    return instead || answer(method, url, body);
  };

  const app = spot.createSpot(win);
  const $ = (id) => doc.getElementById(id);
  // one pixel of the band is a second of HARBOR
  $("band").getBoundingClientRect = () => ({ left: 0, width: 247 });
  app.start();
  await settle();

  const pointer = async (id, type, x, button = 0) => {
    $(id).dispatchEvent(new win.MouseEvent(`pointer${type}`, { clientX: x, button, bubbles: true }));
    await settle();
  };
  return {
    win,
    $,
    text: (id) => $(id).textContent,
    advance,
    spotify,
    answers,
    calls,
    /** The ids of what was scrolled into view. */
    shown,
    /** The commands sent so far, as `seek 71000`, `play`, or `pause`. */
    commands: () => calls.filter((c) => c.method === "PUT").map((c) => `${c.path.slice(1)} ${c.query.position_ms || ""}`.trim()),
    polls: () => calls.filter((c) => c.method === "GET" && c.path === "/"),
    async click(id) {
      $(id).click();
      await settle();
    },
    async key(id, key) {
      const e = new win.KeyboardEvent("keydown", { key, cancelable: true });
      $(id).dispatchEvent(e);
      await settle();
      return e.defaultPrevented;
    },
    async type(id, value) {
      $(id).value = value;
      $(id).dispatchEvent(new win.Event("change"));
      await settle();
    },
    pointer,
    /** Press at the first place, go through the others, and let go. */
    async drag(id, ...xs) {
      await pointer(id, "down", xs[0]);
      for (const x of xs.slice(1)) await pointer(id, "move", x);
      await pointer(id, "up", xs.at(-1));
    },
    async hide(on) {
      hidden = on;
      doc.dispatchEvent(new win.Event("visibilitychange"));
      await settle();
    },
    async darken() {
      theme.matches = true;
      themeChanged();
    },
    settle,
  };
}
