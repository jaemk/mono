// Boots the nod client against jsdom with a fake fetch, clipboard, share
// sheet, and clock, so tests drive the real page script.
import { JSDOM } from "jsdom";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const html = readFileSync(new URL("../assets/index.html", import.meta.url), "utf8");
/** The shell as the server sends it on nod's own host (NOD-73). */
const ownHtml = html.replaceAll('="/nod"', '="/"').replaceAll('="/nod/', '="/')
  .replace('<html lang="en">', '<html lang="en" data-base="">').replace("<title>nod</title>", "<title>Need a Nod</title>");
export const nod = require("../assets/static/app.js");

export const MIN = 60000;
export const H = 60 * MIN;
export const D = 24 * H;
/** The page's now: 1 pm on Dec 16 2026 in New York. */
export const NOW = Date.parse("2026-12-16T18:00:00Z");
export const at = (ms) => new Date(NOW + ms).toISOString();

export const JAMES = {
  member: { id: 1, name: "James", username: "james" },
  partner: { id: 2, name: "Alex" },
  tz: "America/New_York",
};

export const RULES = {
  ask_over_cents: 1000,
  tiers: [
    { floor_cents: 5000, wait_hours: 24 },
    { floor_cents: 20000, wait_hours: 72 },
    { floor_cents: 100000, wait_hours: 168 },
  ],
  allowance_cents: null,
  buy_limit: null,
  slack_pct: 10,
  approval_days: 14,
};

/** A request of James's, as the api sends it. */
export function req(extra = {}) {
  return {
    id: 10,
    requester_id: 1,
    requester: "James",
    mine: true,
    title: "Mechanical keyboard",
    price_cents: 18000,
    category: "tech",
    link: "https://www.keychron.com/k2",
    why: "Spacebar sticks.",
    replaces: null,
    use: "daily",
    checked: "yes",
    state: "waiting",
    asked_at: at(-2 * H),
    decide_after: at(-1 * H),
    approved_cents: null,
    approval_ends: null,
    parked_until: null,
    bought_at: null,
    actual_cents: null,
    ended_at: null,
    worth_rating: null,
    worth_note: null,
    worth_dismissed: false,
    used: null,
    used_at: null,
    used_dismissed: false,
    use_cents: null,
    prior_id: null,
    next_id: null,
    gift: null,
    said: null,
    comments: 0,
    rated: null,
    uses: null,
    events: [],
    allowance: null,
    buys: null,
    to_decide: 0,
    ...extra,
  };
}

/** A request of Alex's, as James sees it. */
export function theirs(extra = {}) {
  return req({ id: 20, requester_id: 2, requester: "Alex", mine: false, title: "Stand mixer", price_cents: 43000,
    category: "home", link: null, gift: false, ...extra });
}

export function home(extra = {}) {
  return { ...JAMES, mine: [], worth_due: [], use_due: [], ended: [], subs: [], kept_year_cents: 0, allowance: null, decide: [], sleeping: [],
    partner_allowance: null, buys: null, partner_buys: null, decided: [], ...extra };
}

export function rules(extra = {}) {
  return { mine: RULES, mine_text: { tiers: "1 day from $50, 3 days from $200, 7 days from $1,000" }, changes: [],
    partner: RULES, allowance: null, buys: null, rated: {}, uses: {}, earlier: [], ...extra };
}

const BLOCKS = new Set(["P", "DIV", "LI", "DT", "DD", "H1", "H2", "H3", "SECTION", "NAV", "FORM", "BUTTON", "SMALL",
  "LABEL", "TD", "TH", "Q", "TR", "LEGEND", "INPUT", "SELECT", "TEXTAREA"]);

// spans laid out as cells of a grid or flex row
const CELLS = new Set(["title", "meta", "price", "amt", "k", "v", "state", "actions", "when", "said"]);

function readable(node) {
  if (node.nodeType === 3) return node.data;
  // nor a page's name that only a screen reader has
  if (node.nodeType !== 1 || node.hidden || node.matches("h1.unseen")) return "";
  const inner = [...node.childNodes].map(readable).join("");
  const cell = CELLS.has(node.className) || (node.parentNode && node.parentNode.className === "allow-row");
  return BLOCKS.has(node.tagName) || cell ? ` ${inner} ` : inner;
}

/**
 * A browser's service worker and Push API. `permission` is where the site's
 * notification permission stands and `answer` what the prompt gets; a
 * device already subscribed has an `endpoint`.
 */
export function fakePush({ permission = "default", answer = "granted", endpoint = null, key = null, registerFails = false,
  lookupFails = false, subscribeFails = false } = {}) {
  const state = { permission, registered: [], subscribed: [], unsubscribed: [], sub: null, prompts: 0, notes: [] };
  /** Put a notification that leads to `url` on the device. */
  state.notify = (url) => {
    const n = { data: { url }, close: () => state.notes.splice(state.notes.indexOf(n), 1) };
    state.notes.push(n);
  };
  // as a browser reports it: the key the subscription was made with, or null
  // where the browser doesn't say
  const makeSub = (ep, used) => ({
    endpoint: ep,
    options: { userVisibleOnly: true, applicationServerKey: used ? Uint8Array.from(used).buffer : null },
    unsubscribe: async () => {
      state.unsubscribed.push(ep);
      if (state.sub && state.sub.endpoint === ep) state.sub = null;
      return true;
    },
  });
  if (endpoint) state.sub = makeSub(endpoint, key);
  const reg = {
    getNotifications: async () => [...state.notes],
    pushManager: {
      getSubscription: async () => state.sub,
      subscribe: async (options) => {
        if (subscribeFails) throw new Error("Registration failed - push service error");
        state.subscribed.push(options);
        state.sub = makeSub(`https://fcm.googleapis.com/fcm/send/device-${state.subscribed.length}`, options.applicationServerKey);
        return state.sub;
      },
    },
  };
  const heard = [];
  /** The worker telling its pages that a push came in, or `data`; gives what
   *  they answer. */
  state.message = async (data = { type: "changed" }) => {
    const answers = [];
    await Promise.all(heard.map((fn) => fn({ data, ports: [{ postMessage: (m) => answers.push(m) }] })));
    return answers;
  };
  state.serviceWorker = {
    addEventListener: (type, fn) => heard.push(fn),
    removeEventListener: (type, fn) => heard.splice(heard.indexOf(fn), 1),
    register: async (url, options) => {
      if (registerFails) throw new Error("no service worker here");
      state.registered.push([url, options.scope]);
    },
    ready: Promise.resolve(reg),
    getRegistration: async () => {
      if (lookupFails) throw new Error("lookup failed");
      return state.registered.length || state.sub ? reg : undefined;
    },
  };
  state.Notification = {
    get permission() {
      return state.permission;
    },
    requestPermission: async () => {
      state.prompts += 1;
      state.permission = answer;
      return answer;
    },
  };
  return state;
}

/** A device's local storage, to hand from one `boot` to the next. */
export function fakeStorage() {
  const items = new Map();
  return {
    items,
    getItem: (k) => (items.has(k) ? items.get(k) : null),
    setItem: (k, v) => items.set(k, String(v)),
    removeItem: (k) => items.delete(k),
  };
}

/** Let pending promise callbacks run. */
export async function flush() {
  for (let i = 0; i < 10; i++) await new Promise((r) => setImmediate(r));
}

/**
 * Start the page at `path`. `routes` maps `"METHOD /url"` to `[status, body]`
 * or a function of the json body returning one; `"offline"` makes the fetch
 * fail. Unrouted requests get a 404. `navigator` adds to the fake one, for a
 * device that says what it is. `own` is nod on its own host, with nothing
 * before its paths.
 */
export async function boot({
  own = false,
  path = own ? "/" : "/nod",
  me = JAMES,
  routes = {},
  confirmAnswer = true,
  share = null,
  clipboardFails = false,
  reducedMotion = true,
  push = null,
  storage = fakeStorage(),
  session = fakeStorage(),
  navigator = {},
} = {}) {
  const dom = new JSDOM(own ? ownHtml : html, { url: (own ? "https://needanod.com" : "https://kominick.com") + path });
  const w = dom.window;
  const calls = [];
  const api = own ? "/api" : "/nod/api";
  const table = {
    [`GET ${api}/me`]: me ? [200, me] : [401, { code: "unauthorized", message: "sign in first" }],
    [`GET ${api}/home`]: [200, home()],
    [`GET ${api}/rules`]: [200, rules()],
    [`GET ${api}/invite`]: [200, { expires: null }],
    ...routes,
  };
  const fetch = async (url, init) => {
    const key = `${init.method} ${url}`;
    const body = init.body ? JSON.parse(init.body) : undefined;
    calls.push({ key, body, headers: init.headers });
    const route = table[key];
    const out = typeof route === "function" ? await route(body, init.headers) : route || [404, { code: "not_found", message: "not found" }];
    if (out === "offline") throw new TypeError("failed to fetch");
    const [status, data] = out;
    return {
      ok: status < 400,
      status,
      json: async () => {
        if (data === undefined) throw new SyntaxError("no json");
        return data;
      },
    };
  };
  const clipboard = [];
  const shared = [];
  const confirms = [];
  const scrolls = [];
  const left = [];
  const env = {
    document: w.document,
    location: w.location,
    history: w.history,
    fetch,
    now: () => NOW,
    leaveFor: (url) => left.push(url),
    setTimeout: (fn, ms) => {
      const t = globalThis.setTimeout(fn, ms);
      if (t.unref) t.unref();
      return t;
    },
    clearTimeout: (t) => globalThis.clearTimeout(t),
    setInterval: (fn, ms) => {
      const t = globalThis.setInterval(fn, ms);
      if (t.unref) t.unref();
      return t;
    },
    clearInterval: (t) => globalThis.clearInterval(t),
    addEventListener: w.addEventListener.bind(w),
    removeEventListener: w.removeEventListener.bind(w),
    scrollY: 0,
    scrollTo: (x, y) => {
      env.scrollY = y;
      scrolls.push([x, y]);
    },
    matchMedia: reducedMotion ? undefined : () => ({ matches: false }),
    confirm: (msg) => {
      confirms.push(msg);
      return confirmAnswer;
    },
    localStorage: storage,
    sessionStorage: session,
    PushManager: push ? function PushManager() {} : undefined,
    Notification: push ? push.Notification : undefined,
    atob: (s) => globalThis.atob(s),
    navigator: {
      ...navigator,
      serviceWorker: push ? push.serviceWorker : undefined,
      clipboard: {
        writeText: async (text) => {
          if (clipboardFails) throw new Error("denied");
          clipboard.push(text);
        },
      },
      share: share ? async (data) => {
        shared.push(data);
        if (share === "cancel") throw new Error("AbortError");
      } : undefined,
    },
  };
  const app = nod.createNod(env);
  await app.start();
  await flush();
  const $ = (id) => w.document.getElementById(id);
  const q = (sel) => w.document.querySelector(sel);
  const page = {
    app,
    env,
    w,
    doc: w.document,
    $,
    q,
    qa: (sel) => [...w.document.querySelectorAll(sel)],
    calls,
    clipboard,
    shared,
    confirms,
    scrolls,
    /** The other sites the page went to. */
    left,
    storage,
    /** The tab's own storage. */
    session,
    table,
    push,
    /** Change what the fake server answers. */
    route(key, value) {
      table[key] = value;
    },
    callsTo(key) {
      return calls.filter((c) => c.key === key);
    },
    last(key) {
      return page.callsTo(key).at(-1);
    },
    toast() {
      return $("toast").classList.contains("show") ? $("toast").firstChild.textContent : null;
    },
    /** The text under `sel`, with a space between blocks, as it reads. */
    text(sel = "#view") {
      return readable(q(sel)).replace(/\s+/g, " ").trim();
    },
    /** The button (or link) in `scope` whose text is `label`. */
    button(label, scope = "#view") {
      const root = typeof scope === "string" ? q(scope) : scope;
      const b = [...root.querySelectorAll("button, a")].find((x) => x.textContent.trim() === label);
      if (!b) throw new Error(`no "${label}" in ${typeof scope === "string" ? scope : scope.className}`);
      return b;
    },
    async click(label, scope) {
      const b = typeof label === "string" ? page.button(label, scope) : label;
      b.click();
      await flush();
    },
    async type(target, value) {
      const i = typeof target === "string" ? q(target) : target;
      i.value = value;
      i.dispatchEvent(new w.Event("input", { bubbles: true }));
      await flush();
    },
    async submit(sel) {
      q(sel).dispatchEvent(new w.Event("submit", { cancelable: true, bubbles: true }));
      await flush();
    },
    /** Wait for the browser to go back, and the page there to draw. */
    async wentBack() {
      await new Promise((r) => globalThis.setTimeout(r, 20));
      await flush();
    },
    path() {
      return w.location.pathname + w.location.search;
    },
    stop() {
      app.stop();
      w.close();
    },
  };
  return page;
}
