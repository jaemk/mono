// nod client. The server holds every request, rule, and account; this page
// renders the api's json and posts actions back. Pages are paths under
// /nod, or at the root of nod's own host (NOD-73), all served the same shell,
// and links between them change the path without a reload.
//
// `createNod(win)` takes the window (document, location, history, fetch,
// timers, navigator) so tests drive it under jsdom; a browser starts it at
// the bottom of this file.
(function (root) {
  "use strict";

  // the ones everyone starts with (NOD-85), for a server a deploy hasn't
  // reached yet
  const CATEGORIES = ["clothes", "tech", "hobby", "home", "books", "media", "food and drink", "health", "other"];
  const MAX_CATEGORIES = 20;
  // NOD-13
  const USES = ["daily", "weekly", "monthly", "rarely"];
  const CHECKED = ["yes", "no", "didn't check"];
  // "not now" choices in days (NOD-17)
  const PARK = [
    [7, "1 week"],
    [30, "1 month"],
    [90, "3 months"],
  ];
  // the waits offered for a cooling-off tier, in hours (NOD-11)
  const WAITS = [12, 24, 48, 72, 120, 168, 336, 720];
  const APPROVAL_DAYS = [3, 7, 14, 30];
  // the spans a purchase limit counts over (NOD-39)
  const PERIODS = ["week", "month", "year"];
  // how often something is paid, as the form asks and as the api says it
  // (NOD-54)
  const PAYS = { once: null, monthly: "month", yearly: "year" };
  // how long after a renewal it may turn out not to have been charged
  // (NOD-56)
  const UNCHARGED_MS = 31 * 24 * 3600000;
  const MAX_CENTS = 10000000;
  const PASSWORD_HINT = "at least 8 characters";
  const CODE_HINT = "two groups of four letters and digits";
  // how an iPhone gets notifications (NOD-29)
  const HOME_SCREEN = "on an iPhone or iPad, press Share, then Add to Home Screen, and open nod from there";
  const REFRESH_MS = 60000;
  const TOAST_MS = 2600;
  const UNDO_MS = 7000;
  // days after buying that "worth it?" is asked (NOD-24)
  const WORTH_DAYS = 30;
  // and how often it's used (NOD-97)
  const USE_DAYS = 90;
  // how long after it's marked "bought" can be taken back (NOD-46)
  const UNBUY_MS = 24 * 3600000;
  // how many days back a small buy (NOD-20) or something bought without
  // asking (NOD-91) can be of
  const LOG_DAYS = 31;
  // how much can be asked for before a yes counts (NOD-79)
  const MAX_TODOS = 10;
  // how long typing in the history's search pauses before it's looked for,
  // and how many more rows "show older" adds (NOD-63)
  const FIND_MS = 250;
  const HISTORY_ROWS = 100;
  // what history can be narrowed to, and what it says with none of it
  const OUTCOMES = [
    ["bought", "bought", "Nothing bought."],
    ["unasked", "without asking", "Nothing bought without asking."],
    ["refused", "turned down", "Nothing turned down."],
    ["withdrawn", "withdrawn", "Nothing withdrawn."],
    ["expired", "approval ended", "No approval ended before it was bought."],
    ["returned", "returned", "Nothing returned."],
    ["small_buys", "small buys", "No small buys."],
  ];
  // what notifications can be about, as the api calls it (NOD-88): its name
  // here, what it covers, and how it's said when it's off
  const TOPICS = [
    ["requests", "Requests", "asked for, changed, or still waiting for you", "requests"],
    ["answers", "Answers", "what's decided on what you ask for", "answers"],
    ["comments", "Comments", "on requests of either of you", "comments"],
    ["purchases", "Purchases", "bought or not, corrections, returns, and subscriptions", "purchases"],
    ["reminders", "Reminders", "about what you asked for, bought, or subscribed to", "reminders"],
    ["recap", "Monthly recap", "how last month went", "the monthly recap"],
    ["rules", "Rules", "changes to your rules and categories, no-buys, and your shared goal", "rules"],
  ];
  // offered to someone who has no quiet hours yet (NOD-51)
  const QUIET = { from: "22:00", to: "07:00" };
  // where a half-written ask is kept on this device (NOD-42)
  const DRAFT_KEY = "nod.draft";
  // whose getting started list is hidden here, and who has seen the rules
  // they set (NOD-71)
  const SETUP_KEY = "nod.setup-hidden";
  const RULES_KEY = "nod.rules-seen";
  // who this tab shows, for someone in several households (NOD-86)
  const MEMBER_KEY = "nod.member";
  // the form of this tab that waits for an emailed code
  const WAITING_KEY = "nod.waiting";
  // the card animations, as in app.css
  const NOD_MS = 900;
  const LEAVE_MS = 350;
  const SHAKE_MS = 500;
  const MIN = 60000;
  const HOUR = 60 * MIN;
  const DAY = 24 * HOUR;
  // a request's fields as the edit history names them (requests.rs diff)
  const FIELDS = { title: "the title", every: "how often it's paid", category: "the category", link: "the link", why: "why now",
    replaces: "what it replaces", use: "how often you'd use it", checked: "the used or borrowed answer", items: "the items",
    offer_ends: "the last day of the offer", gift: "what it is", own_share: "the split" };
  // the ones too long to say from what to what in a line
  const LONG_FIELDS = ["link", "why", "replaces", "items"];
  // what is asked for can change until there is a yes or a no (NOD-15)
  const EDITABLE = ["cooling", "waiting", "todo", "parked"];
  const GIFTABLE = ["refused", "withdrawn", "expired", "parked"];
  // "could it be used or borrowed?" as the approver reads it (NOD-13)
  const CHECKED_TEXT = { yes: "could be", no: "no", "didn't check": "didn't check" };
  // the window's title on each page; the rest have just the app's name
  const TITLES = { decide: "to decide", ask: "ask", request: "request", settings: "settings", account: "account",
    history: "history", stats: "stats", spent: "spent", gifts: "gift ideas", goal: "saving for", no_buy: "no-buy", wants: "things you want", more: "more",
    bought: "already bought", connect: "connect an app", agents: "connect an agent", signin: "sign in", start: "create your account", recover: "set a new password" };
  // the ways in, for someone who isn't in yet
  const WAYS_IN = ["signin", "start", "recover"];
  // the pages `more` leads to (NOD-64)
  const UNDER_MORE = ["wants", "bought", "stats", "spent", "gifts", "goal", "no_buy", "settings", "account", "agents"];
  // the pages for someone without a partner, and those with what is theirs once
  // one left (NOD-76); the rest are between two people
  const ALONE = ["account", "settings", "connect", "agents"];
  const LEFT = ["request", "history", "stats", "spent", "wants", "goal"];
  // how far out a no-buy may begin, in days (NOD-74)
  const NO_BUY_AHEAD = 90;

  /** Cents as dollars: "$32", "$1,234.50" (as money.rs). */
  function dollars(cents) {
    const sign = cents < 0 ? "-" : "";
    const c = Math.abs(Math.round(cents));
    const whole = String(Math.floor(c / 100)).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
    const frac = c % 100;
    return sign + "$" + whole + (frac ? "." + String(frac).padStart(2, "0") : "");
  }

  /** A price as it's paid: "$15", "$15 a month" (as subs.rs). */
  function perText(cents, every) {
    return dollars(cents) + (every ? " a " + every : "");
  }

  /** What `cents` paid `every` so often costs a year, or once. */
  function yearCents(cents, every) {
    return every === "month" ? cents * 12 : cents;
  }

  /** A price as it's decided on, with what a monthly one comes to:
   *  "$15 a month, $180 a year". */
  function costText(cents, every) {
    return perText(cents, every) + (every === "month" ? ", " + perText(yearCents(cents, every), "year") : "");
  }

  /** What of `cents` for request `r` is the part of who asked for it, or with
   *  `asker` false of who splits it with them (NOD-99, as split.rs). Without a
   *  split it's all theirs. */
  function partOf(r, cents, asker = true) {
    const own = r.own_share ? Math.floor((cents * r.own_share + 50) / 100) : cents;
    return asker ? own : cents - own;
  }

  /** A typed price ("12", "12.5", "$1,200.00") in cents, or null; zero only
   *  where `min` allows it. A comma is only for thousands: "12,50" could be
   *  either $12.50 or a slip, and isn't $1,250. */
  function parseDollars(text, min = 1) {
    const typed = String(text).trim().replace(/^\$\s*/, "");
    const t = /^\d{1,3}(,\d{3})+(\.|$)/.test(typed) ? typed.replace(/,/g, "") : typed;
    if (!/^(\d+(\.\d{0,2})?|\.\d{1,2})$/.test(t)) return null;
    const [whole, frac = ""] = t.split(".");
    const cents = Number(whole || "0") * 100 + Number((frac + "00").slice(0, 2));
    return cents >= min && cents <= MAX_CENTS ? cents : null;
  }

  /** Days as money.rs days_text: "1 day", "14 days". */
  function daysText(days) {
    return days === 1 ? "1 day" : days + " days";
  }

  /** Cents as a price field's text: "32", "1234.50". */
  function priceInput(cents) {
    return cents % 100 ? (cents / 100).toFixed(2) : String(cents / 100);
  }

  /** A time zone as its city: "New York" for "America/New_York". */
  function zoneName(tz) {
    return tz.slice(tz.lastIndexOf("/") + 1).replace(/_/g, " ");
  }

  /** Words as a list: "a", "a and b", "a, b, and c". */
  function listText(words) {
    if (words.length < 3) return words.join(" and ");
    return `${words.slice(0, -1).join(", ")}, and ${words[words.length - 1]}`;
  }

  /** A time like "22:00" for people: "10 pm", "7:30 am" (as hearing.rs). */
  function clockText(time) {
    const [h, m] = time.split(":").map(Number);
    return `${h % 12 || 12}${m ? ":" + String(m).padStart(2, "0") : ""} ${h < 12 ? "am" : "pm"}`;
  }

  /** A wait in hours (as money.rs wait_text). */
  function waitText(hours) {
    if (hours === 0) return "no wait";
    if (hours === 24) return "1 day";
    if (hours % 24 === 0) return hours / 24 + " days";
    return hours + " h";
  }

  /** The wait a price gets under `rules`: the highest tier reached. */
  function waitHours(rules, cents) {
    let wait = 0;
    for (const t of rules.tiers) if (cents >= t.floor_cents) wait = t.wait_hours;
    return wait;
  }

  /** Time left: "6 days", "1 day 4 h", "3 h", "20 min". From three days on
   *  the hours say nothing. */
  function left(ms) {
    if (ms <= MIN) return "a minute";
    if (ms <= 59 * MIN) return Math.ceil(ms / MIN) + " min";
    const hours = Math.ceil(ms / HOUR);
    if (hours >= 72) return Math.round(hours / 24) + " days";
    const days = Math.floor(hours / 24);
    const rest = hours % 24;
    if (!days) return hours + " h";
    return (days === 1 ? "1 day" : days + " days") + (rest ? " " + rest + " h" : "");
  }

  /** Time since: "just now", "5 min ago", "2 hours ago", "yesterday". */
  function ago(ms) {
    const mins = Math.floor(ms / MIN);
    if (mins < 1) return "just now";
    if (mins < 60) return mins + " min ago";
    const hours = Math.floor(mins / 60);
    if (hours < 24) return hours === 1 ? "an hour ago" : hours + " hours ago";
    const days = Math.floor(hours / 24);
    return days === 1 ? "yesterday" : days + " days ago";
  }

  /** A browser's user agent as a device: "Chrome on Android". */
  function deviceName(agent) {
    const a = agent || "";
    const os = /Android/.test(a) ? "Android" : /iPad/.test(a) ? "iPad" : /iPhone/.test(a) ? "iPhone" : /Windows/.test(a) ? "Windows"
      : /CrOS/.test(a) ? "Chromebook" : /Mac OS/.test(a) ? "Mac" : /Linux/.test(a) ? "Linux" : null;
    // most say they are Chrome or Safari too, and on an iPhone each has a
    // name of its own
    const browser = /Edg(A|iOS)?\//.test(a) ? "Edge" : /OPR\/|OPT\//.test(a) ? "Opera" : /SamsungBrowser\//.test(a) ? "Samsung Internet"
      : /(Firefox|FxiOS)\//.test(a) ? "Firefox" : /(Chrome|CriOS)\//.test(a) ? "Chrome" : /Safari\//.test(a) ? "Safari" : null;
    if (browser && os) return browser + " on " + os;
    return browser || os || "a browser";
  }

  /** The host of a link, for showing it: "keychron.com". */
  function linkHost(url) {
    try {
      return new URL(url).host.replace(/^www\./, "");
    } catch (e) {
      return url;
    }
  }

  /** A base64url key as bytes, for `pushManager.subscribe`. */
  function keyBytes(b64, atob) {
    const text = atob(b64.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (b64.length % 4)) % 4));
    return Uint8Array.from(text, (c) => c.charCodeAt(0));
  }

  /** Whether a subscription was made with `bytes`. A browser that doesn't
   *  say which key it used counts as a match. */
  function sameKey(sub, bytes) {
    const used = sub.options && sub.options.applicationServerKey;
    if (!used) return true;
    const have = new Uint8Array(used);
    return have.length === bytes.length && have.every((b, i) => b === bytes[i]);
  }

  /** A link found in a sentence, without the punctuation after it. */
  function bareLink(link) {
    return link.replace(/[.,;:!?'"]+$/, "");
  }

  /** The link typed or pasted in the form (NOD-13): the one in it if there
   *  are other words, or with the https:// left out of it. Blank is "", and
   *  null is no web address. */
  function cleanLink(text) {
    const t = text.trim();
    if (!t || /^https?:\/\/\S+$/i.test(t)) return t;
    const found = /https?:\/\/\S+/i.exec(t);
    if (found) return bareLink(found[0]);
    return /^([\w-]+\.)+[a-z]{2,}(:\d+)?([/?#]\S*)?$/i.test(t) ? "https://" + t : null;
  }

  /** What another app shared (NOD-41), as the start of an ask. Android puts
   *  the link in `text`, often after the page's name; null when nothing
   *  useful came. */
  function sharedAsk(params) {
    const text = params.get("text") || "";
    const found = /https?:\/\/\S+/i.exec(params.get("url") || "") || /https?:\/\/\S+/i.exec(text);
    const link = found ? bareLink(found[0]) : "";
    const words = (s) => s.replace(/https?:\/\/\S+/gi, "").replace(/\s+/g, " ").trim();
    const title = (words(params.get("title") || "") || words(text)).slice(0, 120);
    return link || title ? { title, link } : null;
  }

  /** The words of a title that say what it is: lower case, without short
   *  ones or a plural's "s". */
  function titleWords(title) {
    return new Set(title.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((w) => w.length > 2).map((w) => (w.length > 3 ? w.replace(/s$/, "") : w)));
  }

  /** The first of `requests` that looks like `title`: all the words of one
   *  are in the other (NOD-48). */
  function sameThing(requests, title) {
    const typed = titleWords(title);
    if (!typed.size) return null;
    return requests.find((r) => {
      const had = titleWords(r.title);
      const [few, many] = had.size < typed.size ? [had, typed] : [typed, had];
      return few.size > 0 && [...few].every((w) => many.has(w));
    }) || null;
  }

  /** What a request for a few things is called unless it's given a name
   *  (NOD-84): "Tent and Stove", "Tent and 2 more". */
  function itemsTitle(names) {
    const rest = names.length === 2 ? names[1] : names.length - 1 + " more";
    const all = `${names[0]} and ${rest}`;
    // as many characters as the server counts
    return [...all].length <= 120 ? all : [...names[0]].slice(0, 107).join("").trim() + ` and ${names.length - 1} more`;
  }

  /** The day `days` after `day`, both as "2027-01-14". */
  function addDays(day, days) {
    const d = new Date(day + "T12:00:00Z");
    d.setUTCDate(d.getUTCDate() + days);
    return d.toISOString().slice(0, 10);
  }

  /** How many days there are from `first` to `last`, both counted. */
  function countDays(first, last) {
    return Math.round((Date.parse(last) - Date.parse(first)) / DAY) + 1;
  }

  /** The no-buys offered on `today`, each as its name, first, and last day
   *  (NOD-74). */
  function noBuySpans(today) {
    const [year, month, date] = today.split("-").map(Number);
    const weekday = new Date(today + "T12:00:00Z").getUTCDay();
    // a weekend with only its Sunday left isn't one
    const saturday = weekday === 6 ? today : addDays(today, 6 - weekday);
    // this month on its first day, and the next one after that
    const first = new Date(Date.UTC(year, date === 1 ? month - 1 : month, 1, 12));
    const name = new Intl.DateTimeFormat("en-US", { month: "long", timeZone: "UTC" }).format(first);
    const from = first.toISOString().slice(0, 10);
    return [
      [weekday ? "this weekend" : "next weekend", saturday, addDays(saturday, 1)],
      ["a week", today, addDays(today, 6)],
      ["30 days", today, addDays(today, 29)],
      ["all of " + name, from, new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0, 12)).toISOString().slice(0, 10)],
    ];
  }

  /** Which page a path under `base` is, and its parameter. */
  function parseRoute(pathname, search, base = "/nod") {
    const rest = pathname.slice(base.length).replace(/\/+$/, "") || "/";
    const params = new URLSearchParams(search || "");
    const pages = { "/": "mine", "/decide": "decide", "/ask": "ask", "/settings": "settings", "/account": "account",
      "/history": "history", "/stats": "stats", "/spent": "spent", "/gifts": "gifts", "/goal": "goal", "/no-buy": "no_buy", "/wants": "wants", "/bought": "bought", "/more": "more",
      "/connect": "connect", "/agents": "agents", "/sign-in": "signin", "/start": "start", "/recover": "recover" };
    if (pages[rest]) return { name: pages[rest], params };
    let m = /^\/r\/(\d+)$/.exec(rest);
    if (m) return { name: "request", id: Number(m[1]), params };
    m = /^\/(join|reset)\/([^/]+)$/.exec(rest);
    if (m) return { name: m[1], token: m[2], params };
    return { name: "mine", params };
  }

  function createNod(win) {
    const doc = win.document;
    const $ = (id) => doc.getElementById(id);
    const now = () => (win.now ? win.now() : Date.now());
    // to another site, with no way back to a page that is done with
    const leaveFor = (url) => (win.leaveFor ? win.leaveFor(url) : win.location.replace(url));
    // what every path starts with, as the shell says: nothing on nod's own
    // host, where the first page is "/" (NOD-73)
    const BASE = doc.documentElement.dataset.base ?? "/nod";
    const HOME = BASE || "/";
    const API = BASE + "/api";
    // what the shell calls the app
    const NAME = doc.title;
    // for whoever comes to it new
    const ABOUT = `${NAME} is for two people who check with each other before buying something for themselves.`;
    const routeNow = () => parseRoute(win.location.pathname, win.location.search, BASE);

    let me = null;
    // the households I'm in (NOD-86), and the member I am in the one this tab
    // shows, whatever another tab or device went to
    let homes = [];
    let shownAs = shownBefore();
    // bumped on every render, so a slow load for a page already left is dropped
    let seq = 0;
    // the render that is a background refresh, if the latest one is
    let quietSeq = 0;
    // actions being sent or played out, which a refresh waits for
    let acting = 0;
    // comments being written, by request, until they're sent
    const typed = new Map();
    // whether this device's push subscription was sent since the page loaded
    let pushSynced = false;
    // the path last drawn, so only a new one scrolls
    let shownAt = null;
    // whether any page was drawn yet
    let drawn = false;
    // which of this tab's nod pages is open, counted from the first, and how
    // far down each was left, so going back returns to the same place
    let depth = 0;
    const places = new Map();
    let place = 0;
    // the browser's offer to install nod, until it's used (NOD-29)
    let installer = null;
    let ticker = null;
    let toastTimer = null;
    const listeners = [];

    function on(target, type, fn) {
      target.addEventListener(type, fn);
      listeners.push([target, type, fn]);
    }

    // -----------------------------------------------------------------------
    // DOM
    // -----------------------------------------------------------------------

    /** Build an element; text is always set as text, never parsed. */
    function el(tag, attrs, ...kids) {
      const n = doc.createElement(tag);
      for (const [k, v] of Object.entries(attrs || {})) {
        if (v === null || v === undefined || v === false) continue;
        if (k === "class") n.className = v;
        else if (k === "text") n.textContent = v;
        else if (k.startsWith("on")) n.addEventListener(k.slice(2), v);
        else if (k === "value") n.value = v;
        // as an attribute the page's policy would drop it (NOD-80)
        else if (k === "style") n.style.cssText = v;
        else n.setAttribute(k, v === true ? "" : v);
      }
      for (const kid of kids.flat(Infinity)) {
        if (kid === null || kid === undefined || kid === false) continue;
        n.append(typeof kid === "string" ? doc.createTextNode(kid) : kid);
      }
      return n;
    }

    function nav(href, text, attrs) {
      return el("a", { href, "data-nav": true, ...attrs }, text);
    }

    /** A price as the tags show it: a small "$", the dollars, small cents,
     *  and how often it's paid. */
    function price(cents, cls, every) {
      const text = dollars(cents).slice(1);
      const [whole, frac] = text.split(".");
      // read as one, or "$32.50" comes out as 3250
      return el("span", { class: cls, role: "img", "aria-label": perText(cents, every) }, el("span", { class: "d" }, "$"), whole,
        frac ? el("span", { class: "c" }, frac) : null, every ? el("span", { class: "u" }, " a " + every) : null);
    }

    /** Draw a page. A page drawn again where it was (a refresh, or after an
     *  action on it) keeps its scroll; a new one starts at the top, and one
     *  gone back to where it was left. A refresh gives way to someone who
     *  started on the page while it loaded.
     *
     *  A new one gets the focus, and is named by its heading: a screen reader
     *  says where it is, and the tab key goes on from its top. */
    function show(...kids) {
      const main = $("view");
      if (quietSeq === seq && !untouched()) return;
      main.replaceChildren(...kids.flat(Infinity).filter((k) => k !== null && k !== undefined && k !== false));
      const at = win.location.pathname + win.location.search;
      const heading = main.querySelector("h1");
      main.setAttribute("aria-label", heading ? heading.textContent : NAME);
      // the first page of all is read from its top anyway
      if (drawn && at !== shownAt) main.focus({ preventScroll: true });
      drawn = true;
      if (at !== shownAt && win.scrollTo) win.scrollTo(0, place);
      shownAt = at;
      place = 0;
    }

    /** The name of a page that shows what it is without one, for a screen
     *  reader. */
    function pageName(text) {
      return el("h1", { class: "unseen" }, text);
    }

    /** Show a message for a moment, with an `undo` button if it's given what
     *  to do. */
    function say(msg, undo) {
      const t = $("toast");
      const hide = () => t.classList.remove("show");
      const b = undo ? el("button", { type: "button" }, "undo") : null;
      if (b) b.addEventListener("click", () => {
        hide();
        undo();
      });
      t.replaceChildren(...[doc.createTextNode(msg), b].filter(Boolean));
      t.classList.add("show");
      win.clearTimeout(toastTimer);
      // long enough to read, and to notice a mistake
      toastTimer = win.setTimeout(hide, Math.max(undo ? UNDO_MS : TOAST_MS, msg.length * 60));
    }

    /** Say what is missing or wrong in a form, and go to the field (or the
     *  row of radios) it's about, marked until it's changed. */
    function wrong(msg, node) {
      say(msg);
      node.setAttribute("aria-invalid", "true");
      node.addEventListener("input", () => node.removeAttribute("aria-invalid"), { once: true });
      (node.tagName === "FIELDSET" ? node.querySelector("input") : node).focus({ preventScroll: true });
      if (node.scrollIntoView) node.scrollIntoView({ block: "center" });
    }

    function field(label, input, hint) {
      return el("label", { class: "field" }, el("span", {}, label), input, hint ? el("small", { class: "hint" }, hint) : null);
    }

    function input(attrs) {
      return el("input", { autocomplete: "off", ...attrs });
    }

    /** A field for an amount in the rules: with commas to read it by, and
     *  without them while it's changed, where one left in the wrong place
     *  would make it no amount. `cents` may be null. */
    function amountInput(attrs, cents) {
      const commas = (c) => dollars(c).slice(1);
      const box = input({ inputmode: "decimal", ...attrs, value: cents === null ? "" : commas(cents) });
      const write = (as) => () => {
        const typed = parseDollars(box.value, 0);
        if (typed !== null) box.value = as(typed);
      };
      box.addEventListener("focus", write(priceInput));
      box.addEventListener("blur", write(commas));
      return box;
    }

    /** A box for a note or a comment: one line that grows as it's typed in
     *  (app.css), so all of it can be read before it's sent. */
    function lines(attrs) {
      return el("textarea", { autocomplete: "off", rows: "1", ...attrs });
    }

    /** A row of pill radios; `name` must be unique on the page. An option is
     *  its value, or a value and what to call it. */
    function seg(legend, name, options, checked) {
      return el("fieldset", { class: "field", role: "radiogroup" }, el("legend", {}, legend),
        el("div", { class: "seg" }, options.map((o) => (Array.isArray(o) ? o : [o, o])).map(([value, text]) =>
          el("label", {}, el("input", { type: "radio", name, value, checked: value === checked }), el("span", {}, text)))));
    }

    function picked(form, name) {
      const c = form.querySelector(`input[name="${name}"]:checked`);
      return c ? c.value : "";
    }

    function dateText(iso, withYear) {
      const d = new Date(iso);
      const opts = { month: "short", day: "numeric", timeZone: me && me.tz };
      if (withYear || otherYear(d)) opts.year = "numeric";
      return fmt(d, opts);
    }

    /** A day the api gives without a time ("2027-01-14"), with its year only
     *  when it's far enough off to be mistaken. */
    function dayText(day) {
      const d = new Date(day + "T12:00:00Z");
      const opts = { month: "short", day: "numeric", timeZone: "UTC" };
      if (Math.abs(d - now()) > 330 * DAY) opts.year = "numeric";
      return fmt(d, opts);
    }

    /** Whether `d` is not in this year, where the household is. */
    function otherYear(d) {
      const year = (x) => fmt(x, { year: "numeric", timeZone: me && me.tz });
      return year(d) !== year(new Date(now()));
    }

    /** The day of a moment where the household is, as a date field's
     *  value. */
    function dayAt(ms) {
      const part = (opts) => fmt(new Date(ms), { ...opts, timeZone: me && me.tz });
      return `${part({ year: "numeric" })}-${part({ month: "2-digit" })}-${part({ day: "2-digit" })}`;
    }

    /** Today plus `days`, the same way. */
    function dayValue(days) {
      return dayAt(now() + days * DAY);
    }

    /** How long ago something was, or its day once that says more: "2 hours
     *  ago", "Nov 3". */
    function sinceText(iso) {
      const ms = now() - Date.parse(iso);
      return ms < 30 * DAY ? ago(ms) : dateText(iso);
    }

    function whenText(iso) {
      const d = new Date(iso);
      const opts = { month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZone: me && me.tz };
      if (otherYear(d)) opts.year = "numeric";
      // newer ICU puts a narrow no-break space before AM and PM
      return fmt(d, opts)
        .replace(/[\s ]*([AP])M$/, (_, x) => ` ${x.toLowerCase()}m`);
    }

    function fmt(d, opts) {
      try {
        return new Intl.DateTimeFormat("en-US", opts).format(d);
      } catch (e) {
        delete opts.timeZone;
        return new Intl.DateTimeFormat("en-US", opts).format(d);
      }
    }

    /** Who this tab showed before it was loaded again. */
    function shownBefore() {
      try {
        return Number(win.sessionStorage.getItem(MEMBER_KEY)) || null;
      } catch (e) {
        return null;
      }
    }

    function showAs(id) {
      shownAs = id;
      try {
        if (id) win.sessionStorage.setItem(MEMBER_KEY, String(id));
        else win.sessionStorage.removeItem(MEMBER_KEY);
      } catch (e) {
        // then a page loaded again shows the household gone to last
      }
    }

    /** `m` is what the api says of who is signed in, or null. */
    function meet(m) {
      me = m;
      // absent from a server a deploy hasn't reached yet
      homes = (m && m.households) || [];
      if (!m) return;
      showAs(m.member.id);
      dropWaiting();
    }

    /** What sets household `h` apart from my others: on its own, or after
     *  "the one". */
    function homeName(h) {
      return h.partner ? `with ${h.partner.name}` : h.former ? `${h.former} left` : "just you";
    }

    function withWhom(h) {
      return h.partner ? homeName(h) : h.former ? `that ${h.former} left` : "without a partner yet";
    }

    function partnerName() {
      return me && me.partner ? me.partner.name : me && me.former ? "whoever joins" : "your partner";
    }

    /** Who last said yes or no to request `r`: "you", or a name, which may
     *  be of a partner who left since (NOD-76). Null from a server a deploy
     *  hasn't reached yet. */
    function decidedBy(r) {
      return r.decided_by ? (r.decided_by.mine ? "you" : r.decided_by.name) : null;
    }

    // -----------------------------------------------------------------------
    // Api
    // -----------------------------------------------------------------------

    /** Call the api; a failure throws an error with `status` and `code`. */
    async function api(method, path, body) {
      const init = { method, headers: { Accept: "application/json" }, credentials: "same-origin" };
      if (shownAs) init.headers["X-Nod-Member"] = String(shownAs);
      if (method !== "GET") {
        // every post is json, even with nothing to say (handlers.rs Empty)
        init.headers["Content-Type"] = "application/json";
        init.body = JSON.stringify(body || {});
      }
      let res;
      try {
        res = await win.fetch(API + path, init);
      } catch (e) {
        throw failure(0, "offline", "can't reach nod, check the connection");
      }
      let data = null;
      try {
        data = await res.json();
      } catch (e) {
        data = null;
      }
      if (!res.ok) {
        // left from somewhere else, so the page goes to one I'm in
        if (data && data.code === "household") {
          showAs(null);
          me = null;
        }
        throw failure(res.status, data && data.code, (data && data.message) || `something went wrong (${res.status})`);
      }
      return data;
    }

    function failure(status, code, message) {
      const e = new Error(message);
      e.status = status;
      e.code = code;
      return e;
    }

    /** Load a page's data; null if the page changed while it loaded. */
    async function load(path) {
      const mine = seq;
      const data = await api("GET", path);
      return mine === seq ? data : null;
    }

    /** Whether a failure means the session is gone. A wrong password is a 401
     *  too, with its own code. */
    function signedOut(e) {
      return e.status === 401 && e.code !== "wrong_login" && e.code !== "wrong_password";
    }

    /** Run an action, showing a failure as a toast. A lost session signs out,
     *  and one the server refused because things moved on draws the page
     *  again as they are now. */
    async function act(fn, button) {
      acting++;
      if (button) button.disabled = true;
      try {
        return await fn();
      } catch (e) {
        if (signedOut(e)) {
          me = null;
          pushSynced = false;
          render();
          return undefined;
        }
        say(e.message);
        if (e.code === "household") return void await go(HOME, true);
        if (["conflict", "changed", "password"].includes(e.code)) {
          me = null;
          await render();
        }
        return undefined;
      } finally {
        acting--;
        if (button) button.disabled = false;
      }
    }

    // -----------------------------------------------------------------------
    // Routing
    // -----------------------------------------------------------------------

    /** What the browser keeps of the page shown: how deep it is, and whose it
     *  is for someone in several households, to go back to it as them. */
    function entry() {
      return homes.length > 1 ? { depth, as: shownAs } : { depth };
    }

    /** Open `path`. `replace` leaves no way back to a page that is done with
     *  (a used link, a sent form); nor does opening the page already open. */
    function go(path, replace) {
      const same = path === win.location.pathname + win.location.search;
      const stay = replace || same;
      if (!stay) {
        places.set(depth, win.scrollY || 0);
        depth++;
      }
      win.history[stay ? "replaceState" : "pushState"](entry(), "", path);
      shownAt = null;
      place = 0;
      return render();
    }

    /** Mark `form` as having changes that leaving it would lose. */
    function unsaved(form) {
      form.setAttribute("data-unsaved", "");
    }

    /** Whether the page can be left: nothing in it is unsaved, or they say to
     *  leave it anyway (NOD-60). */
    function leaving() {
      const kept = $("view").querySelector("[data-unsaved]");
      if (!kept) return true;
      if (win.confirm && !win.confirm(`Leave without saving your ${kept.dataset.unsaved || "changes"}?`)) return false;
      kept.removeAttribute("data-unsaved");
      return true;
    }

    /** The browser went back or forward. */
    function onPop(e) {
      if (!leaving()) {
        // back to where they still are
        win.history.pushState(entry(), "", shownAt);
        return undefined;
      }
      places.set(depth, win.scrollY || 0);
      depth = (e.state && e.state.depth) || 0;
      // a page is of the household it was open in
      const as = e.state && e.state.as;
      if (as && as !== shownAs) {
        showAs(as);
        me = null;
      }
      place = places.get(depth) || 0;
      shownAt = null;
      return render();
    }

    function onClick(e) {
      const menu = $("homes");
      if (menu && menu.open && !menu.contains(e.target)) menu.open = false;
      const a = e.target.closest && e.target.closest("a[data-nav]");
      if (!a || e.defaultPrevented || e.button || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      e.preventDefault();
      if (!leaving()) return;
      // back to the page they came from; the link's own is for a page opened
      // straight from a notification
      if (a.classList.contains("back") && depth > 0) win.history.back();
      else go(a.getAttribute("href"));
    }

    /** Show the bar, once there are two of them. */
    function chrome(signedIn) {
      $("tabs").hidden = !signedIn || !me.partner;
      brand(signedIn);
      homesMenu(signedIn);
    }

    /** Which household this is, next to the app's name, and the way to the
     *  others with what waits for me there (NOD-86). For one there is
     *  nothing to say. */
    function homesMenu(signedIn) {
      const before = $("homes");
      const here = signedIn && homes.length > 1 && homes.find((h) => h.member.id === me.member.id);
      if (!here) return before && before.remove();
      const as = JSON.stringify([here.member.id, homes]);
      // one that is the same stays, as it may be open
      if (before && before.dataset.as === as) return undefined;
      const count = (n) => (n ? el("span", { class: "count" }, String(n)) : null);
      const names = new Set(homes.map((h) => h.member.name)).size > 1;
      const rows = homes.map((h) => {
        const b = el("button", { type: "button", "aria-current": h === here ? "true" : null },
          el("span", { class: "k" }, homeName(h), names ? el("small", {}, `as ${h.member.name}`) : null), count(h.to_decide));
        b.addEventListener("click", () => {
          menu.open = false;
          if (h !== here) switchTo(h.member.id, b);
        });
        return b;
      });
      const waiting = homes.reduce((t, h) => t + (h === here ? 0 : h.to_decide), 0);
      const manage = nav(BASE + "/account", "add or leave one");
      manage.addEventListener("click", () => {
        menu.open = false;
      });
      const menu = el("details", { id: "homes", "data-as": as, open: before && before.open },
        el("summary", { "aria-label": `household: ${homeName(here)}, switch${waiting ? `, ${waiting} to decide in others` : ""}` },
          el("span", {}, homeName(here)), count(waiting)),
        el("div", { class: "menu" }, rows, manage));
      menu.addEventListener("keydown", (e) => {
        if (e.key !== "Escape" || !menu.open) return;
        menu.open = false;
        menu.querySelector("summary").focus();
      });
      if (before) before.replaceWith(menu);
      else doc.querySelector(".top").append(menu);
      return undefined;
    }

    /** Go to my household where I'm `member`, on this device from now on. */
    function switchTo(member, button) {
      if (!leaving()) return undefined;
      return act(async () => {
        await api("POST", "/household/switch", { member });
        showAs(member);
        me = null;
        await go(HOME);
      }, button);
    }

    /** The app's name leads to the first page here, or, for someone signed
     *  out, to the public page, which the server has. */
    function brand(signedIn) {
      doc.querySelector(".brand").toggleAttribute("data-nav", signedIn);
    }

    /** A link to the public page (NOD-77), or to a `part` of it. */
    function aboutLink(text, part) {
      return el("a", { href: `${BASE}/about${part || ""}` }, text);
    }

    /** Mark the page in the bar, or `more` for one that is under it. */
    function setTab(name) {
      for (const t of $("tabs").querySelectorAll("[data-tab]")) {
        if (t.dataset.tab === name) t.setAttribute("aria-current", "page");
        else if (t.dataset.tab === "more" && UNDER_MORE.includes(name)) t.setAttribute("aria-current", "true");
        else t.removeAttribute("aria-current");
      }
    }

    /** The top of a page under `more`: the way back, to where `more` is once
     *  there are two of them, and which page it is. */
    function pageTop(title) {
      return [nav(me.partner ? BASE + "/more" : HOME, "back", { class: "back" }), el("h1", { class: "lede" }, title)];
    }

    function setCount(n) {
      $("decide-count").textContent = n ? String(n) : "";
    }

    /** Draw the page for the address. A `quiet` one keeps what is shown when
     *  the server can't be reached. */
    async function render(quiet) {
      seq++;
      const mine = seq;
      quietSeq = quiet ? seq : 0;
      // the page dims if what replaces it is slow (app.css)
      if (!quiet) $("view").setAttribute("aria-busy", "true");
      try {
        return await draw(quiet, mine);
      } finally {
        if (mine === seq) $("view").removeAttribute("aria-busy");
      }
    }

    async function draw(quiet, mine) {
      let route = routeNow();
      // a notification says which household it's from
      if (route.params.has("in")) {
        showAs(Number(route.params.get("in")) || null);
        me = null;
        route.params.delete("in");
        const rest = route.params.toString();
        win.history.replaceState(entry(), "", win.location.pathname + (rest ? "?" + rest : ""));
        route = routeNow();
      }
      // a refresh is of the page already named
      if (!quiet) doc.title = TITLES[route.name] ? `${TITLES[route.name]} - ${NAME}` : NAME;
      try {
        if (route.name === "join") return await joinPage(route.token);
        if (route.name === "reset") return await resetPage(route.token);
        if (!me) {
          const m = await api("GET", "/me").catch((e) => {
            // the guide is for anyone (NOD-70)
            if (route.name === "agents" && e.code !== "household") return null;
            throw e;
          });
          if (mine !== seq) return undefined;
          meet(m);
          // absent from a server a deploy hasn't reached yet
          if (m && m.to_decide !== undefined) setCount(m.to_decide);
        }
        if (homes.length > 1 && (win.history.state || {}).as !== shownAs) win.history.replaceState(entry(), "");
        chrome(!!me);
        if (!me) return guidePage();
        // the ways in are behind someone who is in
        if (WAYS_IN.includes(route.name)) return await go(HOME, true);
        setTab(route.name);
        if (!pushSynced) {
          pushSynced = true;
          syncPush();
        }
        if (!me.partner && !ALONE.includes(route.name) && !(me.former && LEFT.includes(route.name))) return await invitePage();
        return await PAGES[route.name](route);
      } catch (e) {
        // a page left while it loaded has nothing more to say
        if (mine !== seq) return undefined;
        if (signedOut(e)) {
          me = null;
          pushSynced = false;
          quietSeq = 0;
          return wayIn(route.name);
        }
        if (e.code === "household") {
          say(e.message);
          return go(HOME, true);
        }
        if (quiet) return undefined;
        return show(el("p", { class: "empty" }, e.message), el("p", { class: "center" },
          el("button", { class: "btn quiet", onclick: () => render() }, "try again")));
      }
    }

    // -----------------------------------------------------------------------
    // Signing in, households, invites, new passwords (NOD-6, NOD-7, NOD-8,
    // NOD-38, NOD-75)
    // -----------------------------------------------------------------------

    function deviceTz() {
      try {
        return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
      } catch (e) {
        return "UTC";
      }
    }

    // A phone may drop the page while someone looks for the email with their
    // code, and load it again when they come back. So what the form sent is
    // kept in the tab until they are signed in, but for the password.

    /** Keep what was `given` to `path`, which emailed a code that works for
     *  `minutes`. */
    function keepWaiting(path, given, minutes) {
      const kept = { ...given };
      delete kept.password;
      try {
        win.sessionStorage.setItem(WAITING_KEY, JSON.stringify({ path, given: kept, minutes, until: now() + minutes * MIN }));
      } catch (e) {
        // then a page loaded again starts over
      }
    }

    /** What was kept for `path`, and whether its code may still be `live`, or
     *  null. */
    function keptWaiting(path) {
      try {
        const kept = JSON.parse(win.sessionStorage.getItem(WAITING_KEY));
        return kept && kept.path === path ? { ...kept, live: kept.until > now() } : null;
      } catch (e) {
        return null;
      }
    }

    function dropWaiting() {
      try {
        win.sessionStorage.removeItem(WAITING_KEY);
      } catch (e) {
        // nothing was kept
      }
    }

    /** The fields for a new account, with what was `typed` before. It is signed
     *  in to with an address where the server doesn't take a `username`, as
     *  {@link signUpWays} says. */
    function newAccountFields({ email, username }, typed) {
      return [
        field("Your name", input({ name: "name", value: typed.name, maxlength: "40", autocomplete: "nickname", required: true }), "what your partner sees"),
        // what a password manager keeps the password under
        email ? field("Email", input({ name: "email", type: "email", value: typed.email, maxlength: "254", autocomplete: username ? "email" : "username", required: true }),
          `${username ? "" : "You sign in with it. "}nod sends a code there to check it. Your partner doesn't see it.`) : null,
        username ? field("Username", input({ name: "username", value: typed.username, minlength: "3", maxlength: "24", autocomplete: "username", autocapitalize: "none", required: true }),
          "to sign in with, no spaces") : null,
        newPasswordField("Password"),
      ];
    }

    function newPasswordField(label) {
      return field(label, input({ name: "password", type: "password", minlength: "8", autocomplete: "new-password", required: true }), PASSWORD_HINT);
    }

    /** The field for whose account it is, called `name` (NOD-95). */
    function whoField(name, value) {
      return field("Email or username", input({ name, value, maxlength: "254", inputmode: "email", autocomplete: "username",
        autocapitalize: "none", spellcheck: "false", required: true }));
    }

    function values(form, names) {
      const out = {};
      for (const n of names) out[n] = form.elements[n].value;
      return out;
    }

    /** A new session: its page replaces the link that led to it. */
    function signedInAgain() {
      showAs(null);
      me = null;
      pushSynced = false;
      return go(HOME, true);
    }

    async function endSession() {
      await api("POST", "/logout");
      // what they say isn't for whoever is next on this device
      clearNotes();
      showAs(null);
      me = null;
      pushSynced = false;
    }

    /** The way in: a hang tag on its string, with a form on it. */
    function door(title, ...kids) {
      return el("div", { class: "card-wrap door" }, el("div", { class: "card" }, el("h1", { class: "lede" }, title), kids));
    }

    /** Send `form`, which is on the tag `wrap`. It nods when that lets them
     *  in, before `after`, and shakes its head when it doesn't. */
    function knock(wrap, form, send, after) {
      form.addEventListener("submit", (e) => {
        e.preventDefault();
        act(async () => {
          try {
            await send();
          } catch (err) {
            animate(wrap, "shaking").then(() => wrap.classList.remove("shaking"));
            throw err;
          }
          await animate(wrap, "nodding");
          await after();
        }, form.querySelector("[type=submit]"));
      });
    }

    /** Whether the server emails codes, to set a password (NOD-82) and to sign
     *  up (NOD-87), as `email`, and whether signing up takes a `username`
     *  (NOD-95). */
    async function signUpWays() {
      // an error, or no word on usernames, from a server a deploy hasn't
      // reached yet
      const ways = await api("GET", "/recover").catch(() => ({}));
      return { email: Boolean(ways.email), username: ways.username !== false };
    }

    /** Sign up with `form`, on the tag `wrap`, which `back` shows: send it to
     *  `path` with what `more` says, by way of the code emailed for it where
     *  there is one, then `after` with the answer. It goes on from what was
     *  `kept`. */
    function signUp({ wrap, form, path, more, after, back, kept }) {
      let given, made;
      knock(wrap, form, async () => {
        given = { ...more, ...values(form, ["name", "email", "username", "password"].filter((n) => form.elements[n])) };
        made = await api("POST", path, given);
        if (made.code_sent) keepWaiting(path, given, made.minutes);
      }, () => (made.code_sent ? signUpCodePage(path, given, made.minutes, after, back) : after(made)));
      return kept && kept.live ? signUpCodePage(path, kept.given, kept.minutes, after, back) : back();
    }

    /** The code that was just sent to who is signing up. What they have
     *  `given` is without the password once the page was loaded again. */
    function signUpCodePage(path, given, minutes, after, back) {
      const code = input({ name: "code", maxlength: "20", autocapitalize: "none", spellcheck: "false", autocomplete: "one-time-code", required: true });
      const form = el("form", { class: "form", id: "sign-up-code-form" },
        el("p", {}, "nod sent a code to ", el("b", {}, given.email), `. It works once, for ${minutes} minutes. If it doesn't come, look in spam.`),
        field("Code", code, CODE_HINT),
        given.password ? null : [el("p", {}, "Your password wasn't kept, so type it again."), newPasswordField("Password")],
        submitButton(path === "/join" ? "join" : "create your account"));
      const { password } = form.elements;
      const all = () => (password ? { ...given, password: password.value } : given);
      const wrap = door("Check your email.", form);
      let made;
      knock(wrap, form, async () => {
        made = await api("POST", path, { ...all(), code: code.value });
      }, () => after(made));
      const again = el("button", { class: "btn", type: "button" }, "send another code");
      again.addEventListener("click", () => {
        if (password && !password.reportValidity()) return;
        act(async () => {
          const sent = await api("POST", path, all());
          keepWaiting(path, given, sent.minutes);
          code.value = "";
          code.focus();
          say("Code sent. The one before it doesn't work anymore.");
        }, again);
      });
      const change = el("button", { class: "btn", type: "button" }, "go back");
      change.addEventListener("click", () => {
        dropWaiting();
        back();
      });
      ownPage();
      show(wrap, el("div", { class: "other-way" }, el("p", {}, "No code, or the wrong address?"), again, " ", change));
      code.focus();
    }

    /** What is shown next is a page of its own, at the address of the form
     *  before it. */
    function ownPage() {
      shownAt = null;
      place = 0;
    }

    /** What someone who isn't signed in gets at the page `name`. */
    function wayIn(name) {
      chrome(false);
      // the next one to sign in may be someone else
      typed.clear();
      showAs(null);
      if (name === "start") return startPage();
      if (name === "recover") return recoverPage();
      // sent here by an app, which is asked about next
      return name === "connect" ? signInPage("Sign in to connect an app.") : signInPage();
    }

    function submitButton(text) {
      return el("div", { class: "form-actions" }, el("button", { class: "btn yes", type: "submit" }, text));
    }

    /** The form to sign in with. With a `title` it is on the way to the page at
     *  this address, with `other` ways to go on. */
    function signInPage(title, ...other) {
      const form = el("form", { class: "form", id: "signin-form" },
        title ? null : el("p", {}, ABOUT),
        whoField("username"),
        field("Password", input({ name: "password", type: "password", minlength: "8", autocomplete: "current-password", required: true })),
        submitButton("sign in"),
        el("details", { class: "forgot" }, el("summary", {}, "forgot your password?"),
          el("p", {}, "Your partner can make you a link that sets a new one. In their nod, it's under more, then account. If you saved a recovery code or your account has an email address, you can set one yourself."),
          el("p", {}, nav(BASE + "/recover", "set a new password", { class: "btn small" }))));
      const wrap = door(title || "Ask before you buy.", form);
      knock(wrap, form, () => api("POST", "/login", values(form, ["username", "password"])), () => {
        me = null;
        pushSynced = false;
        return render();
      });
      show(wrap, title ? other : el("div", { class: "other-way" }, el("p", {}, `New to ${NAME}? `, aboutLink("See how it works")), nav(BASE + "/start", "create your account", { class: "btn" })));
    }

    async function startPage() {
      const turn = seq;
      const ways = await signUpWays();
      if (turn !== seq) return undefined;
      const kept = keptWaiting("/household");
      const form = el("form", { class: "form", id: "household-form" },
        el("p", {}, ABOUT + " You get a link to send your partner, and can start asking once they've joined."),
        newAccountFields(ways, kept ? kept.given : {}), submitButton("create your account"));
      const wrap = door("Create your account.", form);
      const back = () => show(wrap, el("div", { class: "other-way" }, el("p", {}, "If your partner sent you a link, open that instead. Have an account already?"), nav(BASE + "/sign-in", "sign in", { class: "btn" })));
      return signUp({ wrap, form, path: "/household", more: { tz: deviceTz() }, after: (made) => codePage(made.recovery_code, signedInAgain), back, kept });
    }

    /** Set a new password with a recovery code, or one that is emailed where
     *  the server can (NOD-75, NOD-82). */
    async function recoverPage() {
      const turn = seq;
      const { email } = await signUpWays();
      if (turn !== seq) return undefined;
      if (!email) return useCodePage();
      const kept = keptWaiting("/recover");
      if (kept && kept.live) return useCodePage({ ...kept.given, minutes: kept.minutes });
      return emailCodePage(kept ? kept.given.who : null);
    }

    /** Ask for a code to be emailed to `named`, who is typed in otherwise. */
    function emailCodePage(named) {
      const form = el("form", { class: "form", id: "email-reset-form" },
        el("p", {}, "If your account has an email address, nod can send a code there that sets a new password."),
        whoField("who", named), submitButton("email me a code"));
      const { who } = form.elements;
      const wrap = door("Forgot your password?", form);
      let sent;
      knock(wrap, form, async () => {
        sent = await api("POST", "/recover/email", { who: who.value });
        keepWaiting("/recover", { who: who.value.trim() }, sent.minutes);
      }, () => useCodePage({ who: who.value.trim(), minutes: sent.minutes }));
      const own = el("button", { class: "btn", type: "button" }, "use your recovery code");
      own.addEventListener("click", () => useCodePage());
      return show(wrap, el("div", { class: "other-way" }, el("p", {}, "Saved a recovery code? That works too."), own),
        el("div", { class: "other-way" }, el("p", {}, "Or your partner can make you a link that sets a new password."), nav(BASE + "/sign-in", "sign in", { class: "btn" })));
    }

    /** The form for a code, which was just `sent` to them or is their own. */
    function useCodePage(sent) {
      const code = input({ name: "code", maxlength: "60", autocapitalize: "none", spellcheck: "false", autocomplete: sent ? "one-time-code" : null, required: true });
      const form = el("form", { class: "form", id: "recover-form" },
        el("p", {}, sent ? `If the account has an email address, a code is on its way there. It works once, for ${sent.minutes} minutes. If it doesn't come, look in spam. ` : null,
          "It sets a new password, signs out every other device, and disconnects any agents."),
        whoField("username", sent ? sent.who : null),
        field(sent ? "Code" : "Recovery code", code, sent ? CODE_HINT : "five groups of five letters and digits"),
        newPasswordField("New password"),
        submitButton("set password"));
      const wrap = door(sent ? "Check your email." : "Use your recovery code.", form);
      let made;
      knock(wrap, form, async () => {
        made = await api("POST", "/recover", values(form, ["username", "code", "password"]));
      }, () => passwordSet(made, signedInAgain));
      if (sent) ownPage();
      const again = el("button", { class: "btn", type: "button" }, "ask for another code");
      again.addEventListener("click", () => {
        dropWaiting();
        emailCodePage(sent.who);
      });
      show(wrap, sent ? el("div", { class: "other-way" }, el("p", {}, "No code, or the wrong address?"), again) : null,
        el("div", { class: "other-way" }, el("p", {}, `${sent ? "Or your" : "No code? Your"} partner can make you a link that sets a new password.`), nav(BASE + "/sign-in", "sign in", { class: "btn" })));
      if (sent) code.focus();
    }

    /** Go on with `then` after a password was set, once the recovery code that
     *  came with it, if one did, is saved. */
    async function passwordSet(answer, then) {
      if (answer.recovery_code) await codePage(answer.recovery_code, then, true);
      else await then();
      say("Password set.");
    }

    /** A new recovery code, which is shown this once (NOD-75), with a button
     *  that goes on with `then`. `replaced` says that the one they had is
     *  done with. */
    function codePage(code, then, replaced) {
      // absent from a server a deploy hasn't reached yet
      if (!code) return then();
      // they are in by now, and leaving asks about the code
      brand(true);
      const out = el("p", { class: "recovery-code", id: "recovery-code", "data-unsaved": "code" }, code);
      const copy = el("button", { class: "btn", type: "button" }, "copy");
      copy.addEventListener("click", () => copyText(code, () => {
        doc.getSelection().selectAllChildren(out);
        say("Copy the code by hand.");
      }));
      const done = el("button", { class: "btn yes", type: "button", id: "code-saved" }, "I saved it");
      done.addEventListener("click", () => act(then, done));
      ownPage();
      return show(door("Save your recovery code.",
        el("p", {}, "If you forget your password, this sets a new one. Keep it where you keep passwords, as nod can't show it again."),
        replaced ? el("p", {}, "The one you had doesn't work anymore.") : null,
        out, el("div", { class: "form-actions" }, copy, done)));
    }

    /** Who is signed in here, or null, for a page that is for anyone. */
    async function whoIsHere() {
      if (me) return me;
      const turn = seq;
      const m = await api("GET", "/me").catch((e) => (e.code === "household" ? api("GET", "/me") : null));
      if (turn === seq) meet(m);
      return m;
    }

    /** An invite or reset link that has ended: used, expired, or replaced.
     *  Someone who joined with it goes on to nod, as the link is what they
     *  have of it. Another failure can be tried again (draw). */
    async function endedLink(e, ...about) {
      if (e.status !== 404) throw e;
      const turn = seq;
      const here = await whoIsHere();
      if (turn !== seq) return undefined;
      if (here) {
        await go(HOME, true);
        return say(`That link has ended. You're signed in as ${here.member.name}.`);
      }
      return show(el("h1", { class: "lede" }, "This link has ended."), about.map((text) => el("p", {}, text)),
        el("p", {}, nav(BASE + "/sign-in", "open nod", { class: "btn yes" })));
    }

    /** A link opened by someone it isn't for, who is signed in here. */
    function notForYou(here, about) {
      return show(el("h1", { class: "lede" }, `You're signed in as ${here.member.name}.`), el("p", {}, about),
        el("nav", { class: "links" }, nav(HOME, "back to nod"), nav(BASE + "/account", "account")));
    }

    async function joinPage(token) {
      chrome(false);
      const turn = seq;
      let info;
      try {
        info = await load("/invite/" + encodeURIComponent(token));
      } catch (e) {
        return endedLink(e, "An invite works once, for 7 days.", "If you joined with it, open nod and sign in. If you didn't, ask for a new one.");
      }
      if (!info) return undefined;
      // the one who made the link is likely to try it
      const here = await whoIsHere();
      if (turn !== seq) return undefined;
      if (here && info.account) return joinAsPage(token, info, here);
      if (here) {
        return notForYou(here, "This invite is for your partner. Send them the link, or sign out in account to use it here.");
      }
      const ways = await signUpWays();
      if (turn !== seq) return undefined;
      const waiting = keptWaiting("/join");
      const kept = waiting && waiting.given.token === token ? waiting : null;
      const form = el("form", { class: "form", id: "join-form" }, newAccountFields(ways, kept ? kept.given : {}), submitButton("join"));
      const wrap = invited(info, form);
      const have = el("button", { class: "btn", type: "button" }, "sign in");
      const back = () => show(wrap, el("div", { class: "other-way" }, el("p", {}, "Have an account already? Sign in to join with it."), have));
      have.addEventListener("click", () => {
        const change = el("button", { class: "btn", type: "button" }, "go back");
        change.addEventListener("click", back);
        ownPage();
        signInPage(`Sign in to join ${info.from}.`, el("div", { class: "other-way" }, el("p", {}, "No account yet?"), change));
      });
      return signUp({ wrap, form, path: "/join", more: { token }, after: signedInAgain, back, kept });
    }

    /** The tag of an invite, with `rest` of it. */
    function invited(info, ...rest) {
      return door(`${info.from} would like your nod.`,
        el("p", {}, `Before buying something for themselves, ${info.from} wants to check with you first. They'll ask here, and you say yes, not now, or no.`),
        el("p", {}, `It goes both ways: ${info.from} can be your second opinion too, and each of you sets when the other asks. `,
          aboutLink("See how it works and what it keeps")),
        rest);
    }

    /** What being in several households means, in one of which is
     *  `partner`. */
    function apartText(partner) {
      return `Each household is separate, with its own requests, rules, and spending. ${partner} can't see that you're in another. You switch between them at the top of the page.`;
    }

    /** The name I go by in one more household, and my password where that
     *  takes it. */
    function anotherFields(password) {
      return [field("Your name there", input({ name: "name", maxlength: "40", autocomplete: "nickname", value: me.member.name, required: true }), "what your partner there sees"),
        password ? field("Your password", input({ name: "password", type: "password", autocomplete: "current-password", required: true })) : null];
    }

    /** What `form` of {@link anotherFields} says. */
    function anotherValues(form) {
      return values(form, ["name", "password"].filter((n) => form.elements[n]));
    }

    /** Go to a household I was just `added` to, once a recovery code that
     *  came with it is saved: a partner's link can't set my password anymore,
     *  as it would let them into the others. */
    function enter(added) {
      return codePage(added.recovery_code, () => {
        showAs(added.member);
        me = null;
        return go(HOME, true);
      });
    }

    /** An invite opened by `here`, who has an account to join with (NOD-86). */
    async function joinAsPage(token, info, here) {
      const turn = seq;
      const { password } = await api("GET", "/invite");
      if (turn !== seq) return undefined;
      const form = el("form", { class: "form", id: "join-as-form" }, anotherFields(password), submitButton("join"));
      const wrap = invited(info, el("p", {}, `You're signed in as ${here.member.name}, and join with that account. ${apartText(info.from)}`), form);
      let added;
      knock(wrap, form, async () => {
        added = await api("POST", "/join/as", { token, ...anotherValues(form) });
      }, () => enter(added));
      const out = el("button", { class: "link-btn", type: "button" }, `not ${here.member.name}? sign out`);
      out.addEventListener("click", () => act(async () => {
        await endSession();
        await render();
      }, out));
      return show(wrap, el("p", { class: "center" }, out));
    }

    async function resetPage(token) {
      chrome(false);
      const turn = seq;
      let info;
      try {
        info = await load("/reset/" + encodeURIComponent(token));
      } catch (e) {
        return endedLink(e, "A link to set a new password works once, for 24 hours.", "If you set one with it, open nod and sign in. If you didn't, ask your partner for a new link.");
      }
      if (!info) return undefined;
      // using it would sign them out, and in as the other
      const here = await whoIsHere();
      if (turn !== seq) return undefined;
      if (here && here.member.username !== info.username) {
        return notForYou(here, `This link sets a new password for ${info.name}. Send it to them, or sign out in account to use it here.`);
      }
      const form = el("form", { class: "form", id: "reset-form" },
        newPasswordField("New password"),
        el("div", { class: "form-actions" }, el("button", { class: "btn yes", type: "submit" }, "set password")));
      const wrap = door(`New password for ${info.name}`,
        el("p", {}, `${info.from} made this link for ${info.username}. It signs out every other device and disconnects any agents.`), form);
      let made;
      knock(wrap, form, async () => {
        made = await api("POST", "/reset/use", { token, password: form.elements.password.value });
      }, () => passwordSet(made, signedInAgain));
      return show(wrap);
    }

    /** An app asking to act for me, and my answer, which it's sent back with
     *  (NOD-68). It names itself, so its name is set apart from nod's words,
     *  and where it's sent back to is shown too. Allowing it takes my
     *  password, unless I just signed in with it. */
    async function connectPage(route) {
      chrome(false);
      let app;
      try {
        app = await load("/connect?" + route.params);
      } catch (e) {
        // the app has to ask again, so there is nothing to try here
        if (e.code !== "invalid") throw e;
        return show(el("p", { class: "empty" }, e.message), el("p", { class: "center" }, nav(HOME, "back to nod", { class: "btn quiet" })),
          el("nav", { class: "links center" }, nav(BASE + "/agents", "how to connect an agent")));
      }
      if (!app) return undefined;
      const name = me.member.name;
      const p = partnerName();
      const password = app.password ? input({ name: "password", type: "password", autocomplete: "current-password", required: true }) : null;
      let to = null;
      const answer = async (allow) => {
        to = (await api("POST", "/connect", { ...Object.fromEntries(route.params), allow,
          password: allow && password ? password.value : undefined })).to;
      };
      const no = el("button", { class: "btn quiet", type: "button" }, "don't allow");
      no.addEventListener("click", () => act(async () => {
        await answer(false);
        leaveFor(to);
      }, no));
      const pick = homes.length > 1 ? seg("In your household", "home", homes.map((h) => [String(h.member.id), homeName(h)]), String(me.member.id)) : null;
      if (pick) pick.addEventListener("change", () => act(async () => {
        showAs(Number(picked(pick, "home")));
        me = null;
        await render();
      }));
      const form = el("form", { class: "form", id: "connect-form" }, pick, password ? field("Your nod password", password) : null,
        el("div", { class: "form-actions" }, no, el("button", { class: "btn yes", type: "submit" }, "allow")));
      // a long host breaks between its parts
      const host = String(app.host).split(/(?<=\.)/).flatMap((part, i) => (i ? [el("wbr"), part] : [part]));
      const wrap = door(["Let ", el("span", { class: "app-name" }, app.name), " use nod?"],
        el("p", {}, `Acting as ${name}, it can:`),
        el("ul", {}, el("li", {}, `see what you and ${p} ask for, buy, and want`),
          el("li", {}, `ask for things, and decide on what ${p} asks for`),
          el("li", {}, `change ${p}'s rules, and set no-buys`),
          el("li", {}, "do the rest that you can in nod, and see what you marked as a gift")),
        el("p", {}, "It can't approve what needs your partner's yes, change your own rules, or touch your account."),
        el("p", {}, "Only allow this if you just added nod to it yourself. ",
          app.here ? "You go back to an app on this computer." : ["You go back to ", el("b", {}, host), "."]),
        form);
      knock(wrap, form, () => answer(true), () => leaveFor(to));
      // whoever is asked may not be who is signed in here
      const out = el("button", { class: "link-btn", type: "button" }, `not ${name}? sign out`);
      out.addEventListener("click", () => act(async () => {
        await endSession();
        await render();
      }, out));
      return show(wrap, el("p", { class: "center" }, out));
    }

    /** Copy `text`, or go on with `byHand` where the browser won't. */
    async function copyText(text, byHand) {
      try {
        await win.navigator.clipboard.writeText(text);
        say("Copied.");
      } catch (e) {
        byHand();
      }
    }

    /** Show a link to pass on, with a share or copy button. `text` goes with
     *  it when shared, for the sender to edit; `copy` is for one to paste
     *  rather than send. */
    function linkBox(url, note, { text, copy } = {}) {
      const box = el("input", { class: "link-out", readonly: true, value: url, "aria-label": "link" });
      const sharing = win.navigator.share && !copy;
      const share = el("button", { class: "btn", type: "button" }, sharing ? "share" : "copy");
      share.addEventListener("click", () => act(async () => {
        if (sharing) {
          try {
            await win.navigator.share(text ? { text, url } : { url });
          } catch (e) {
            // a closed share sheet is not a failure
          }
          return;
        }
        await copyText(url, () => {
          box.select();
          say("Copy the link from the box.");
        });
      }));
      return el("div", { class: "link-box" }, el("div", { class: "row" }, box, share), el("p", { class: "hint" }, note));
    }

    /** For someone without a partner: to invite one. After one left it has
     *  what is still open too, from `home` if that was loaded (NOD-76). */
    async function invitePage(home) {
      const turn = seq;
      const left = me.former;
      const d = left ? home || await loadHome() : null;
      if (left && !d) return undefined;
      const invite = await load("/invite");
      if (!invite) return undefined;
      const setup = await setupList(null, "Hear when they join");
      if (turn !== seq) return undefined;
      const out = el("div", { id: "invite-out" }, invite.expires ? el("p", { class: "hint" },
        `The link you made works until ${dateText(invite.expires)}. It can't be shown again, and a new one replaces it.`) : null);
      const make = el("button", { class: "btn yes", id: "invite-btn", type: "submit" }, invite.expires ? "make a new link" : "make an invite link");
      // whoever has the link gets in, so it takes the password unless they
      // just signed in
      const password = invite.password ? input({ name: "password", type: "password", autocomplete: "current-password", required: true }) : null;
      const form = el("form", { class: "form", id: "invite-form" }, password ? field("Your password", password) : null, el("p", {}, make));
      form.addEventListener("submit", (e) => {
        e.preventDefault();
        act(async () => {
          const r = await api("POST", "/invite", password ? { password: password.value } : {});
          if (password) password.value = "";
          out.replaceChildren(linkBox(r.url, `It works once, for ${daysText(r.days)}. A new link replaces this one.`,
            { text: "I'd like to check with you before I buy things. Would you be my second opinion?" }));
          make.textContent = "make a new link";
        }, make);
      });
      const to = (path, text) => nav(BASE + path, text);
      if (left) {
        const open = d.mine.map((r) => tag(r, r.state === "approved" ? `${untilText(r.approval_ends)} left to ${r.every ? "start" : "buy"}`
          : r.state === "todo" && !r.todo_check ? `approved ${onceText(r)}` : "nobody to decide on it"));
        return show(el("h1", { class: "lede" }, `${left} left nod.`),
          el("p", {}, "What you asked for and bought is still here. To ask for more, invite someone to be your second opinion. Whoever joins sees what you asked for."),
          form, out, setup, group("Still open", null, open), subsGroup("Subscriptions", d.subs),
          el("nav", { class: "links" }, to("/history", "history"), to("/stats", "stats"), to("/wants", "things you want"),
            to("/goal", "saving for something"), to("/settings", "settings"), to("/account", "account")));
      }
      return show(el("h1", { class: "lede" }, "Invite your partner."),
        el("p", {}, "Ask them to be your second opinion. Once they join, you check with them before buying something for yourself, they check with you, and each of you sets when the other asks."),
        form, out, setup,
        el("nav", { class: "links" }, to("/settings", "settings"), to("/account", "account")),
        el("p", { class: "hint" }, "If nobody joins, nod deletes your household after 30 days without you."));
    }

    // -----------------------------------------------------------------------
    // getting started (NOD-71)
    // -----------------------------------------------------------------------

    /** Whether `key` was kept on this device by whoever is signed in. */
    function kept(key) {
      try {
        return (win.localStorage.getItem(key) || "").split(" ").includes(String(me.member.id));
      } catch (e) {
        return false;
      }
    }

    function keep(key) {
      try {
        const others = homes.map((h) => String(h.member.id)).filter((id) => id !== String(me.member.id));
        const had = (win.localStorage.getItem(key) || "").split(" ").filter((id) => others.includes(id));
        win.localStorage.setItem(key, [...had, me.member.id].join(" "));
      } catch (e) {
        // then it is asked again next time
      }
    }

    function setting(name, about, action, attrs) {
      return el("div", { class: "setting", ...attrs }, el("span", { class: "k" }, name, el("small", {}, about)), action);
    }

    /** What is left to set up: notifications on this device, and for someone
     *  new (`start`) what to do first. `hear` says what notifications are
     *  good for here. Null with nothing left, or once it's hidden on this
     *  device. */
    async function setupList(start, hear) {
      if (kept(SETUP_KEY)) return null;
      const status = await pushStatus();
      const p = partnerName();
      const to = (path, text) => nav(BASE + path, text, { class: "btn small" });
      const turnOn = el("button", { class: "btn small yes", type: "button" }, "turn on");
      const rows = [
        start ? installRow() : null,
        status === "off" ? setting(hear, "notifications on this device", turnOn) : null,
        status === "home-screen" ? setting(hear, HOME_SCREEN) : null,
        start && !start.rules_set && !kept(RULES_KEY)
          ? setting(`When ${p} asks you`, `over ${dollars(start.partner_ask_over_cents)}, until you change it`, to("/settings", "look")) : null,
        start ? setting("Ask for something", `over ${dollars(start.ask_over_cents)} that you'd buy for yourself`, to("/ask", "ask")) : null,
        // absent from a server a deploy hasn't reached yet
        start && start.subs_added === false ? setting("Subscriptions you already have", "no asking needed, and what they cost counts from then on", to("/bought?every=month", "add")) : null,
      ].filter(Boolean);
      if (!rows.length) return null;
      const hide = el("button", { class: "link-btn", type: "button" }, "hide");
      const list = el("section", { class: "group setup", id: "setup" }, el("h2", {}, start ? "Getting started" : "On this device", hide),
        el("div", { class: "panel" }, rows));
      hide.addEventListener("click", () => {
        keep(SETUP_KEY);
        list.remove();
      });
      // on its own, so an invite link beside it stays
      turnOn.addEventListener("click", () => act(() => turnOnPush(async () => {
        const rest = await setupList(start, hear);
        if (rest) list.replaceWith(rest);
        else list.remove();
      }), turnOn));
      return list;
    }

    /** The offer to install nod, shown while the browser has one. */
    function installRow() {
      const b = el("button", { class: "btn small", type: "button" }, "install");
      b.addEventListener("click", () => act(async () => {
        const offer = installer;
        // it can be used once; the browser makes another after a no
        offered(null);
        await offer.prompt();
      }, b));
      return setting("Install nod", "it opens like an app, and you can share a page from a shop to it", b, { "data-install": true, hidden: !installer });
    }

    function offered(offer) {
      installer = offer;
      for (const row of doc.querySelectorAll("[data-install]")) row.hidden = !offer;
    }

    // -----------------------------------------------------------------------
    // mine (NOD-31)
    // -----------------------------------------------------------------------

    /** Whether `r` is a subscription still going (NOD-55). */
    function going(r) {
      return Boolean(r.every) && r.state === "bought" && !r.cancelled_at;
    }

    /** The price that counts now: what was approved, or what it cost. */
    function currentCents(r) {
      if (r.every && r.state === "bought") return r.renew_cents;
      return r.state === "approved" ? r.approved_cents : r.state === "bought" || r.state === "returned" ? r.actual_cents : r.price_cents;
    }

    /** What the partner said about my request, a comment or the note with
     *  their decision, until I answer: read without opening it (NOD-45). */
    function saidLine(r) {
      return r.said && !r.said.mine ? el("span", { class: "said" }, el("b", {}, r.said.by + ":"), " " + r.said.text) : null;
    }

    /** The state a request is colored by: a cancelled subscription is over. */
    function look(r) {
      return r.state === "bought" && r.cancelled_at ? "withdrawn" : r.state;
    }

    /** How many things `r` is for, after the rest of a line on it; nothing
     *  for one (NOD-84). */
    function howMany(r) {
      return r.items ? `, ${r.items.length} items` : "";
    }

    /** When the offer on `r` ends, or that it did, for as long as it may be
     *  bought (NOD-93); empty without one. */
    function offerText(r) {
      // absent from a server a deploy hasn't reached yet
      if (!r.offer_ends || !(EDITABLE.includes(r.state) || r.state === "approved")) return "";
      const today = dayValue(0);
      if (r.offer_ends < today) return `the offer ended ${dayText(r.offer_ends)}`;
      return `the offer ends ${r.offer_ends === today ? "today" : r.offer_ends === addDays(today, 1) ? "tomorrow" : dayText(r.offer_ends)}`;
    }

    /** The same after the rest of a line on it. */
    function offerMeta(r) {
      const text = offerText(r);
      return text && `, ${text}`;
    }

    /** The same on its card, with whether the wait is any longer. */
    function offerLine(r) {
      const text = offerText(r);
      if (!text) return null;
      const late = r.state === "cooling" && r.offer_ends >= dayValue(0) && dayAt(Date.parse(r.decide_after)) > r.offer_ends;
      const soon = r.offer_ends >= dayValue(0) && r.offer_ends <= addDays(dayValue(0), 1);
      return el("p", { class: "sub offer" }, soon ? el("b", {}, text) : text, late ? `, before the ${r.waits_for_no_buy ? "no-buy" : "wait"} is over` : "");
    }

    /** On a gift whose partner doesn't know yet what it is: from when they do
     *  (NOD-94). */
    function giftUntil(r) {
      // absent from a server a deploy hasn't reached yet
      if (!r.hidden_until) return null;
      return el("p", { class: "sub", "data-gift": true }, r.mine ? `${partnerName()} sees what it is on ${dayText(r.hidden_until)}.`
        : `You'll see what it is on ${dayText(r.hidden_until)}.`);
    }

    /** What `r` is called within a sentence. */
    function called(r) {
      return r.hidden_until && !r.mine ? "a gift for you" : r.title;
    }

    /** Whether `r` has a link to where it, or some of it, is sold. */
    function hasShop(r) {
      return Boolean(r.link) || (r.items || []).some((i) => i.link);
    }

    /** Whether `r` is split between me and my partner (NOD-99), rather than
     *  between someone and a partner who left. Absent from a server a deploy
     *  hasn't reached yet. */
    function forBoth(r) {
      return Boolean(r.own_share && me.partner) && [me.member.id, me.partner.id].includes(r.sharer_id);
    }

    /** That `r` is split, after the rest of a line on it; nothing when it
     *  isn't. */
    function splitMeta(r) {
      return forBoth(r) ? ", for both of you" : r.own_share ? `, split with ${r.sharer}` : "";
    }

    /** What each pays of `r` at the price that counts now, with mine first;
     *  null when it isn't split. */
    function splitLine(r) {
      if (!r.own_share) return null;
      const cents = currentCents(r);
      const parts = [[r.mine ? "you" : r.requester, partOf(r, cents)], [r.sharer_id === me.member.id ? "you" : r.sharer, partOf(r, cents, false)]];
      if (parts[1][0] === "you") parts.reverse();
      return el("p", { class: "sub split" }, "Split: ", parts.map(([who, part], i) => [i ? ", " : "", el("b", {}, perText(part, r.every)), ` for ${who}`]), ".");
    }

    /** What's under a field for what `r` cost, when it's split. */
    function wholeHint(r) {
      return r.own_share ? "all of it, not only your part" : null;
    }

    /** A request in a list. The whole tag opens it; with something to press
     *  on the tag, its `actions` or a `list` to tick, its title is the link
     *  and covers the rest (app.css). */
    function tag(r, meta, extra, actions, list) {
      const cls = "tag " + look(r);
      const href = `${BASE}/r/${r.id}`;
      const pressed = Boolean(actions || list);
      const inner = [el("span", { class: "title" }, pressed ? nav(href, r.title, { class: "cover" }) : r.title), el("span", { class: "meta" }, meta, howMany(r), splitMeta(r), offerMeta(r),
          r.mine && r.hidden_until ? `, hidden until ${dayText(r.hidden_until)}` : null),
        price(currentCents(r), "price", r.every), r.mine ? saidLine(r) : null, extra, list, actions ? el("span", { class: "actions" }, actions) : null];
      return el("div", { class: "tag-wrap", "data-id": String(r.id) },
        pressed ? el("div", { class: cls }, inner) : el("a", { class: cls, href, "data-nav": true }, inner));
    }

    /** Whether all that a yes to `r` waited for is marked done, and its
     *  approver is to check it (NOD-79). */
    function checking(r) {
      return r.state === "waiting" && Boolean(r.todo_check && r.todos) && r.todos.every((t) => t.done);
    }

    /** What a "yes, after..." waits for: "once it's done, 1 of 2 so far". */
    function onceText(r) {
      const n = r.todos.length;
      return `once it's done${n > 1 ? `, ${r.todos.filter((t) => t.done).length} of ${n} so far` : ""}`;
    }

    /** Mark one of my to-dos as its `box` was just ticked. The one that gets
     *  me the yes asks first, as it can't be unticked after. */
    async function markTodo(r, todo, box, after) {
      const done = box.checked;
      const last = done && r.todos.every((t) => t.done || t === todo);
      if (last && !r.todo_check && win.confirm && !win.confirm(`Is all of it done? This approves ${r.title}.`)) {
        box.checked = false;
        return undefined;
      }
      let sent = false;
      await act(async () => {
        const v = await api("POST", `/requests/${r.id}/todo`, { todo: todo.id, done });
        sent = true;
        clearNotes(`${BASE}/r/${r.id}`);
        say(v.state === "approved" ? `Approved. You have until ${dateText(v.approval_ends)} to ${r.every ? "start" : "buy"} it.`
          : v.state === "waiting" ? `Done, and waiting for ${partnerName()} to check.`
            : done ? `Done. ${v.todos.filter((t) => !t.done).length} to go.` : "Not done yet, then.");
        await after();
      }, box);
      if (!sent) box.checked = !done;
      return undefined;
    }

    /** What has to be done before a yes to `r` counts, or was: to tick while
     *  it's mine to do, and to read otherwise (NOD-79). */
    function todoList(r, after) {
      const mine = r.mine && (r.state === "todo" || checking(r));
      return el("ul", { class: "todos" }, r.todos.map((t) => {
        if (!mine) return el("li", { class: t.done ? "done" : null }, t.what, el("span", { class: "unseen" }, t.done ? ", done" : ", not done yet"));
        const box = el("input", { type: "checkbox", checked: t.done });
        box.addEventListener("change", () => markTodo(r, t, box, after));
        return el("li", {}, el("label", { class: "check" }, box, el("span", {}, t.what)));
      }));
    }

    /** The to-dos of `r` on its card, with what comes of them; null without
     *  any, or once it's over, when its history has them. */
    function todosPart(r, after) {
      // absent from a server a deploy hasn't reached yet
      if (!r.todos || !["todo", "waiting", "approved"].includes(r.state)) return null;
      const who = r.mine ? "you" : r.requester;
      return el("div", { class: "to-do" },
        el("p", {}, r.state === "todo" ? `First, ${who} ${r.mine ? "have" : "has"} to:` : `${r.mine ? "You" : who} did what was asked:`),
        todoList(r, after),
        r.state === "todo" ? el("p", { class: "sub" }, !r.todo_check ? "It's approved once that's done."
          : `${r.mine ? `${partnerName()} checks` : "You check"} once that's done.`) : null);
    }

    function coolingBar(r) {
      const start = Date.parse(r.asked_at);
      const end = Date.parse(r.decide_after);
      const pct = end > start ? Math.min(100, Math.max(0, ((now() - start) / (end - start)) * 100)) : 100;
      return el("span", { class: "bar" }, el("span", { style: `width:${pct.toFixed(1)}%` }));
    }

    function untilText(iso) {
      return left(Date.parse(iso) - now());
    }

    function group(title, small, kids) {
      if (!kids.length) return null;
      return el("section", { class: "group" }, el("h2", {}, title, small ? el("small", {}, small) : null),
        el("div", { class: "tags" }, kids));
    }

    /** A bar of `used` out of `most`, plum once over, then what is approved
     *  and not bought yet (`more`) in green, and what subscriptions will
     *  still take (`due`). */
    function usage(label, used, most, more, due, text) {
      const share = (n) => (n / most) * 100;
      const pct = Math.min(100, share(used));
      const next = Math.min(100 - pct, share(more));
      const last = Math.min(100 - pct - next, share(due));
      const part = (cls, width) => (width > 0 ? el("span", { class: cls, style: `width:${width.toFixed(1)}%` }) : null);
      return el("div", { class: "allow" },
        el("div", { class: "allow-row" }, el("span", {}, label),
          el("span", {}, el("b", {}, text(used)), ` of ${text(most, true)}${more ? `, ${text(more)} approved` : ""}${due ? `, ${text(due)} to renew` : ""}`)),
        el("div", { class: "allow-bar" }, el("span", { class: used > most ? "over" : null, style: `width:${pct.toFixed(1)}%` }),
          part("more", next), part("due", last)));
    }

    /** This month against the allowance (NOD-22). */
    function allowanceLine(a) {
      return a ? usage(a.month, a.spent_cents, a.cents, a.open_cents || 0, a.due_cents || 0, dollars) : null;
    }

    function purchases(n) {
      return n === 1 ? "1 purchase" : n + " purchases";
    }

    /** This period against the purchase limit (NOD-39). */
    function buysLine(b) {
      return b ? usage("This " + b.period, b.bought, b.count, b.open || 0, 0, (n, all) => (all ? purchases(n) : String(n))) : null;
    }

    /** Stars for "worth it?" (NOD-24), starting from an answer to change if
     *  there is one; `done` runs after saving. */
    function worthPicker(r, withNote, done) {
      const note = withNote ? lines({ class: "note", maxlength: "500", placeholder: "a note (optional)", "aria-label": "Note" }) : null;
      let rating = r.worth_rating || 0;
      if (note) note.value = r.worth_note || "";
      const save = async (body, button) => act(async () => {
        await api("POST", `/requests/${r.id}/worth`, body);
        await done(body);
      }, button);
      const stars = [1, 2, 3, 4, 5].map((n) => el("button", { type: "button", "aria-pressed": String(n <= rating), "aria-label": `${n} of 5` }, String(n)));
      const send = withNote ? el("button", { class: "btn small", type: "button", disabled: !rating }, "save") : null;
      stars.forEach((b, i) => b.addEventListener("click", () => {
        rating = i + 1;
        stars.forEach((o, j) => o.setAttribute("aria-pressed", String(j <= i)));
        if (withNote) send.disabled = false;
        else save({ rating }, b);
      }));
      if (send) send.addEventListener("click", () => save({ rating, note: note.value }, send));
      const skip = r.worth_rating || r.worth_dismissed ? null : el("button", { type: "button", class: "link-btn" }, "skip");
      if (skip) skip.addEventListener("click", () => save({ dismiss: true }, skip));
      return el("div", { class: "worth-pick" }, el("div", { class: "stars", role: "group", "aria-label": "Rating" }, stars, skip),
        note ? el("div", { class: "reply" }, note, send) : null);
    }

    /** How often I use `r` by now (NOD-97), with the answer there is, if any,
     *  to change; `done` runs after saving. */
    function usePicker(r, done) {
      const save = (body, button) => act(async () => {
        await api("POST", `/requests/${r.id}/use`, body);
        await done(body);
      }, button);
      const button = (text, attrs, body) => {
        const b = el("button", { type: "button", ...attrs }, text);
        b.addEventListener("click", () => save(body, b));
        return b;
      };
      return el("div", { class: "pick use-pick", role: "group", "aria-label": "How often you use it" },
        [...USES, "never"].map((used) => button(used, { class: "btn small", "aria-pressed": String(used === r.used) }, { used })),
        r.used || r.used_dismissed ? null : button("skip", { class: "link-btn" }, { dismiss: true }));
    }

    /** How often it's used, as `who` ("You", or a name) would say it. */
    function usedText(who, used) {
      const uses = who === "You" ? "use" : "uses";
      return used === "never" ? `${who} never ${uses} it` : `${who} ${uses} it ${used}`;
    }

    /** What was expected of something `used` so often, to end a sentence. */
    function expectedText(used, expected) {
      return used === expected ? ", as expected" : used === "never" ? "" : `, not ${expected}`;
    }

    /** How many of the purchases `where` are used less often than expected
     *  (NOD-97), given how many it was said of; null without any. */
    function usesText(name, uses, where = "") {
      if (!uses) return null;
      const use = `${name || "You"} ${name ? "uses" : "use"}`;
      if (!uses.less) return `${use} ${uses.n === 1 ? "a buy" : `${uses.n} buys`}${where} at least as often as expected.`;
      return `${use} ${uses.n === 1 ? "a buy" : `${uses.less} of ${uses.n} buys`}${where} less often than expected.`;
    }

    /** Asks how often I use `due`, one at a time (NOD-97). */
    function howOften(due) {
      return due.slice(0, 1).map((r) => el("section", { class: "worth", "aria-label": "How often you use it" },
        el("p", {}, el("b", {}, nav(`${BASE}/r/${r.id}`, r.title)), `, bought ${dateText(r.bought_at)} for ${dollars(r.actual_cents)}. You said you'd use it ${r.use}. How often do you?`),
        usePicker(r, (body) => {
          clearNotes(`${BASE}/r/${r.id}`);
          say(body.dismiss ? "Skipped." : "Saved.", () => act(async () => {
            await api("POST", `/requests/${r.id}/use`, { undo: true });
            say(`Back to how often you use ${r.title}.`);
            await render();
          }));
          return render();
        }),
        due.length > 1 ? el("p", { class: "hint" }, `${due.length - 1} more to say after this.`) : null));
    }

    /** Asks whether I still use `subs`, one at a time (NOD-57). */
    function stillUsing(subs) {
      const due = subs.filter((r) => r.check_due);
      return due.slice(0, 1).map((r) => {
        const keep = el("button", { class: "btn small yes", type: "button" }, "yes, keep it");
        keep.addEventListener("click", () => act(async () => {
          await api("POST", `/requests/${r.id}/keep`);
          clearNotes(`${BASE}/r/${r.id}`);
          say(`Keeping ${r.title}.`);
          await render();
        }, keep));
        const gone = el("button", { class: "btn small", type: "button" }, "I cancelled it");
        gone.addEventListener("click", () => cancelSub(r, {}, gone));
        return el("section", { class: "worth", "aria-label": "Still using it" },
          el("p", {}, el("b", {}, nav(`${BASE}/r/${r.id}`, r.title)), `, ${costText(r.renew_cents, r.every)}, next paid ${dayText(r.renews_on)}. Still using it?`),
          el("div", { class: "pick" }, keep, gone),
          due.length > 1 ? el("p", { class: "hint" }, `${due.length - 1} more to look at after this.`) : null);
      });
    }

    /** The last day to return a purchase, or null once it's over (NOD-61). */
    function returnDay(r) {
      return r.state === "bought" && r.return_by && r.return_by >= dayValue(0) ? r.return_by : null;
    }

    function lastDayText(r) {
      return r.return_by === dayValue(0) ? "Today is the last day to return it." : `The last day to return it is ${dayText(r.return_by)}.`;
    }

    /** Keep a purchase that could be returned (NOD-61). */
    function keepIt(r, button) {
      return act(async () => {
        await api("POST", `/requests/${r.id}/return-by`, { return_by: null });
        clearNotes(`${BASE}/r/${r.id}`);
        say(`Keeping ${r.title}.`);
        await render();
      }, button);
    }

    /** Mark a purchase returned, once they're sure (NOD-46). */
    function returnIt(r, button) {
      if (win.confirm && !win.confirm(`Mark ${r.title} returned? The ${dollars(r.actual_cents)} stops counting as spent.`)) return undefined;
      return act(async () => {
        await api("POST", `/requests/${r.id}/returned`);
        clearNotes(`${BASE}/r/${r.id}`);
        say(`Returned. ${dollars(r.actual_cents)} back.`);
        await render();
      }, button);
    }

    /** Asks whether I'm keeping what I can't return for much longer, one at a
     *  time, the soonest first (NOD-61). */
    function keepingIt(due) {
      return due.slice().sort((a, b) => (a.return_by < b.return_by ? -1 : 1)).slice(0, 1).map((r) => {
        const keep = el("button", { class: "btn small yes", type: "button" }, "yes, keep it");
        keep.addEventListener("click", () => keepIt(r, keep));
        const back = el("button", { class: "btn small", type: "button" }, "I returned it");
        back.addEventListener("click", () => returnIt(r, back));
        return el("section", { class: "worth", "aria-label": "Keeping it" },
          el("p", {}, el("b", {}, nav(`${BASE}/r/${r.id}`, r.title)), `, bought ${dateText(r.bought_at)} for ${dollars(r.actual_cents)}. ${lastDayText(r)} Keeping it?`),
          el("div", { class: "pick" }, keep, back),
          due.length > 1 ? el("p", { class: "hint" }, `${due.length - 1} more to look at after this.`) : null);
      });
    }

    /** What I'm saving for, and how far what I didn't spend goes toward it
     *  (NOD-62), or with `shared`, both of us (NOD-98). `here` is on their
     *  own page. */
    function goalLine(g, { here, shared } = {}) {
      if (!g) return null;
      const pct = Math.min(100, (g.kept_cents / g.price_cents) * 100);
      return el("div", { class: "allow goal" },
        el("div", { class: "allow-row" }, el("span", {}, shared && !here ? "Saving together for " : "Saving for ", here ? g.title : nav(BASE + "/goal", g.title)),
          el("span", {}, el("b", {}, dollars(g.kept_cents)), ` of ${dollars(g.price_cents)}`)),
        el("div", { class: "allow-bar" }, el("span", { class: "more", style: `width:${pct.toFixed(1)}%` })),
        pct === 100 ? el("p", { class: "hint" }, "That's enough for it. ", nav(`${BASE}/ask?title=${encodeURIComponent(g.title)}${shared ? "&split=50" : ""}`, "ask for it")) : null);
    }

    /** Whether no-buy `n` runs today; absent from a server a deploy hasn't
     *  reached yet. */
    function onNoBuy(n) {
      return Boolean(n) && n.day > 0;
    }

    /** Whose no-buy it is: "Your no-buy", or with a `name`, theirs. */
    function whoseNoBuy(name) {
      return name ? `${name}'s no-buy` : "Your no-buy";
    }

    /** What was bought in a no-buy: "nothing bought", "2 purchases for $45". */
    function boughtText(n) {
      return n.buys ? `${purchases(n.buys)} for ${dollars(n.spent_cents)}` : "nothing bought";
    }

    /** The days of a no-buy: "Dec 25", "Dec 25 to Jan 31". */
    function spanText(first, last) {
      return first === last ? dayText(first) : `${dayText(first)} to ${dayText(last)}`;
    }

    /** A no-buy, mine or that of `name`, with how far along it is and what
     *  was bought in it (NOD-74). */
    function noBuyLine(n, name, here) {
      if (!n) return null;
      const whose = here ? whoseNoBuy(name) : nav(BASE + "/no-buy", whoseNoBuy(name));
      if (!onNoBuy(n)) {
        return el("div", { class: "allow no-buy" }, el("div", { class: "allow-row" }, el("span", {}, whose), el("span", {}, spanText(n.first_on, n.last_on))));
      }
      return el("div", { class: "allow no-buy" },
        el("div", { class: "allow-row" }, el("span", {}, whose), el("span", {}, el("b", {}, `day ${n.day}`), ` of ${n.days}`)),
        el("div", { class: "allow-bar" }, el("span", { class: "this", style: `width:${((n.day / n.days) * 100).toFixed(1)}%` })),
        el("p", { class: "hint" }, `Until ${n.day === n.days ? "tonight" : dayText(n.last_on)}, ${boughtText(n)} so far.`));
    }

    /** What not buying a request puts toward what I'm saving for, if I'd pay
     *  for it, and all of it toward what both of us are, as "$180 toward A
     *  trip"; null without a goal, or when it is the goal. */
    function toward(r) {
      const cents = yearCents(r.price_cents, r.every);
      const puts = [[r.goal, partOf(r, cents, r.mine)], [r.shared_goal, cents]].filter(([g, part]) => g && part && !sameThing([g], r.title));
      if (puts.length === 2 && puts[0][1] === cents) return `${dollars(cents)} toward ${puts.map(([g]) => g.title).join(" and ")}`;
      return puts.map(([g, part]) => `${dollars(part)} toward ${g.title}`).join(" and ") || null;
    }

    /** That, as a line on its card. */
    function towardLine(r) {
      const text = toward(r);
      return text ? el("p", { class: "sub toward" }, `Not buying it puts ${text}.`) : null;
    }

    /** Mark a subscription cancelled, with a way back (NOD-56). */
    function cancelSub(r, body, button) {
      return act(async () => {
        await api("POST", `/requests/${r.id}/cancel`, body);
        clearNotes(`${BASE}/r/${r.id}`);
        say(`${r.title} is off your list.`, () => act(async () => {
          await api("POST", `/requests/${r.id}/resume`);
          say(`${r.title} is back.`);
          await render();
        }));
        await render();
      }, button);
    }

    /** When a subscription is paid next, which one that costs nothing until
     *  then is free until. */
    function nextPaid(r) {
      return `${r.paid_cents || r.unasked ? "next paid" : "free until"} ${dayText(r.renews_on)}`;
    }

    /** Subscriptions as a group, mine or with `theirs` my partner's, with what
     *  they cost that one of us together (NOD-58): their part of one that is
     *  split. */
    function subsGroup(title, subs, theirs = false) {
      const part = (r) => partOf(r, r.renew_cents, Boolean(r.mine) !== theirs);
      const year = subs.reduce((t, r) => t + yearCents(part(r), r.every), 0);
      // whose part it says is enough to tell that it's split
      return group(title, subs.length ? perText(year, "year") : null, subs.map((r) => tag({ ...r, own_share: null }, nextPaid(r)
        + (r.own_share ? `, ${dollars(part(r))} of it ${theirs ? `${partnerName()}'s` : "yours"}` : ""))));
    }

    /** Whether my request has waited long enough to nudge (NOD-44). */
    function canNudge(r) {
      return Boolean(r.nudge_after && me.partner) && Date.parse(r.nudge_after) <= now();
    }

    /** What the home tabs show, with who is in the household by now; null if
     *  the page changed while it loaded. */
    async function loadHome() {
      const d = await load("/home");
      if (!d) return null;
      me = { member: d.member, partner: d.partner, former: d.former, tz: d.tz };
      homes = homes.map((h) => (h.member.id === me.member.id ? { ...h, ...me, to_decide: d.decide.length } : h));
      chrome(true);
      setCount(d.decide.length);
      return d;
    }

    async function minePage() {
      const turn = seq;
      const d = await loadHome();
      if (!d) return undefined;
      if (!d.partner) return invitePage(d);
      const p = partnerName();
      const setup = await setupList(d.start, `Hear when ${p} asks or answers`);
      if (turn !== seq) return undefined;
      // one at a time, so a busy month doesn't push everything else down
      const more = d.worth_due.length - 1;
      const worth = d.worth_due.slice(0, 1).map((r) => el("section", { class: "worth", "aria-label": "Worth it" },
        el("p", {}, el("b", {}, r.title), r.every ? `, ${r.unasked ? "added" : "started"} ${dateText(r.bought_at)}, ${perText(r.renew_cents, r.every)}. Worth it?`
          : `, bought ${dateText(r.bought_at)} for ${dollars(r.actual_cents)}. Worth it?`),
        worthPicker(r, false, (body) => {
          say(body.dismiss ? "Skipped." : `Saved: ${r.title}, ${body.rating} of 5.`, () => act(async () => {
            await api("POST", `/requests/${r.id}/worth`, { undo: true });
            say(`Back to rating ${r.title}.`);
            await render();
          }));
          return render();
        }), more ? el("p", { class: "hint" }, `${more} more to rate after this.`) : null));
      // in each group, what happens soonest comes first
      const by = (s, when) => d.mine.filter((r) => r.state === s).sort((a, b) => Date.parse(a[when]) - Date.parse(b[when]));
      // on a no-buy, nothing says to go buy
      const holding = onNoBuy(d.no_buy);
      const approved = by("approved", "approval_ends").map((r) => {
        // where it's sold is beside the time left, so both buttons fit a line
        return tag(r, [el("span", { class: "go" }, untilText(r.approval_ends) + " left"), r.every ? " to start" : " to buy",
          r.link ? ` at ${linkHost(r.link)}` : "",
          r.approved_cents !== r.price_cents ? `, up to ${dollars(r.approved_cents)}` : "", r.time_asked ? ", more time asked for" : ""], null, [
          r.link ? el("a", { class: `btn small${holding ? "" : " yes"}`, href: r.link, target: "_blank", rel: "noopener noreferrer" }, "open the shop")
            : hasShop(r) ? nav(`${BASE}/r/${r.id}`, "see the shops", { class: `btn small${holding ? "" : " yes"}` }) : null,
          nav(`${BASE}/r/${r.id}?bought=1`, boughtLabel(r), { class: "btn small" })]);
      });
      // to the form, before there is an answer (NOD-15)
      const edit = (r) => nav(`${BASE}/r/${r.id}?edit=1`, "edit", { class: "btn small quiet", "aria-label": `edit ${r.title}` });
      const waiting = by("waiting", "asked_at").map((r) => {
        const nudge = canNudge(r) ? el("button", { class: "btn small", type: "button" }, `nudge ${p}`) : null;
        if (nudge) nudge.addEventListener("click", () => act(async () => {
          await api("POST", `/requests/${r.id}/nudge`);
          say(`Nudged ${p}.`);
          await render();
        }, nudge));
        return tag(r, checking(r) ? "done, to be checked" : "asked " + sinceText(r.asked_at), null, [nudge, edit(r)]);
      });
      const toDo = by("todo", "asked_at").map((r) => tag(r, [el("span", { class: "go" }, "yes"), `, once this is done${r.todo_check ? ` and ${p} checked it` : ""}`],
        null, null, todoList(r, () => render())));
      const cooling = by("cooling", "decide_after").map((r) => tag(r, [el("span", { class: "sleep" }, untilText(r.decide_after)),
        r.waits_for_no_buy ? " until your no-buy is over" : ` until ${p} can say yes`], coolingBar(r), edit(r)));
      const parked = by("parked", "parked_until").map((r) => tag(r, "back " + dateText(r.parked_until), null, edit(r)));
      // absent from a server a deploy hasn't reached yet
      const ended = (d.ended || []).map((r) => tag(r, r.state === "refused" ? stateText(r)
        : endedMeta(r) + (r.time_asked ? ", more time asked for" : "")));
      const boughtFor = (d.bought_for || []).map((r) => tag(r, dateText(r.bought_at)));
      const open = approved.length + toDo.length + waiting.length + cooling.length + parked.length;
      const subs = d.subs || [];
      const subscribed = subsGroup("Subscriptions", subs);
      if (subscribed) subscribed.append(el("p", { class: "had" }, nav(BASE + "/bought?every=month", "add one you already have", { class: "link-btn" })));
      return show(
        pageName("Mine"),
        setup,
        // the one with a deadline first
        keepingIt(d.returns_due || []),
        // one my partner asked for is theirs to look after (NOD-99)
        stillUsing(subs.filter((r) => r.mine)),
        worth,
        // absent from a server a deploy hasn't reached yet
        worth.length ? null : howOften(d.use_due || []),
        d.no_buy || d.kept_year_cents || d.goal || d.shared_goal || d.allowance || d.buys ? el("section", { class: "group summary" },
          noBuyLine(d.no_buy),
          d.kept_year_cents ? el("p", { class: "unspent" }, el("b", {}, dollars(d.kept_year_cents)), " asked for but not spent this year.") : null,
          goalLine(d.goal), goalLine(d.shared_goal, { shared: true }), allowanceLine(d.allowance), buysLine(d.buys)) : null,
        holding ? group("Approved", "good until after your no-buy", approved) : group("Go buy it", "approved", approved),
        group("To do first", null, toDo),
        group(`Waiting on ${p}`, null, waiting),
        group("Sleeping on it", null, cooling),
        group("Later", "not now", parked),
        open ? null : el("p", { class: "empty" }, "Nothing open. Ask before you buy something."),
        subscribed,
        group(`${boughtFor.length ? d.bought_for[0].buyer : p} bought for you`, "the last week", boughtFor),
        group("Not this time", "the last week", ended));
    }

    // -----------------------------------------------------------------------
    // more (NOD-64)
    // -----------------------------------------------------------------------

    /** Every page that isn't in the bar. */
    function morePage() {
      const p = partnerName();
      const row = (path, name, about) => nav(BASE + path, el("span", { class: "k" }, name, el("small", {}, about)), { class: "setting" });
      return show(
        pageName("More"),
        el("nav", { class: "panel", "aria-label": "Looking back and ahead" },
          row("/wants", "Things you want", "a list to keep, without asking"),
          row("/bought", "Already bought something?", "record it, or add a subscription you have"),
          row("/stats", "Stats", "spending by month and by category"),
          row("/gifts", `Gift ideas for ${p}`, `what ${p} wants, or asked for and didn't buy`),
          row("/goal", "Saving for something", "a goal for you, or for both of you"),
          row("/no-buy", "No-buy", "days without buying, alone or together")),
        el("nav", { class: "panel", "aria-label": "Settings and account" },
          row("/settings", "Settings", "rules, notifications, and time zone"),
          row("/account", "Account", `${me.member.name}'s password, devices, and agents`)));
    }

    // -----------------------------------------------------------------------
    // to decide (NOD-17, NOD-32)
    // -----------------------------------------------------------------------

    /** The answers (NOD-13): why now as it was written, then the rest as
     *  short sentences with what was answered standing out. */
    function answers(r) {
      // nothing was answered of what was never asked for (NOD-91), of a gift
      // (NOD-94), or of what was approved right away (NOD-96)
      if (r.unasked || !r.use) return r.why ? el("div", { class: "answers" }, el("p", { class: "why" }, r.why)) : null;
      const fact = (before, answer, after) => [before, el("b", {}, answer), after];
      return el("div", { class: "answers" }, el("p", { class: "why" }, r.why),
        el("p", { class: "facts" }, fact("Would be used ", r.use, ". "),
          r.replaces ? fact("Replaces ", r.replaces.replace(/\.+$/, ""), ". ") : fact("Replaces ", "nothing", ". "),
          r.checked === "yes" ? fact("", "Could be", " found used or borrowed.")
            : r.checked === "no" ? fact("", "Can't be", " found used or borrowed.")
              : fact("", "Didn't check", " for a used or borrowed one.")));
    }

    /** What buying something at `cents` makes of the month's allowance
     *  (NOD-22) and the purchase limit (NOD-39), with what is approved but
     *  not bought yet and what subscriptions will still take, and how what was bought in its category was rated
     *  and is used (NOD-49); null with none of them. `asking` says that going over stops
     *  nobody. Each has a bar like the home page's, with this one's part at
     *  its end, plum when it goes over. */
    function withThis(name, a, b, cents, { category, rated, uses, asking } = {}) {
      const line = (text, more, over, after, due) => el("p", { class: "line" }, text + (more ? `, ${more} more approved` : "")
        + (due ? `, ${due} to renew` : "") + ". With this: ",
        el("span", { class: over ? "over" : null }, after));
      const bar = (most, used, more, due, adds) => {
        const total = used + more + due + adds;
        const all = Math.max(most, total);
        const part = (n, cls) => (n > 0 ? el("span", { class: cls, style: `width:${((n / all) * 100).toFixed(1)}%` }) : null);
        return el("div", { class: "allow-bar" }, part(used, null), part(more, "more"), part(due, "due"), part(adds, total > most ? "over" : "this"));
      };
      // absent from a server a deploy hasn't reached yet
      const spent = a ? a.spent_cents + (a.open_cents || 0) + (a.due_cents || 0) + cents : 0;
      const count = b ? b.bought + (b.open || 0) + 1 : 0;
      const over = Boolean((a && spent > a.cents) || (b && count > b.count));
      const lines = [
        a && line(`${name ? name + " in " : ""}${a.month}: ${dollars(a.spent_cents)} of ${dollars(a.cents)}`, a.open_cents ? dollars(a.open_cents) : null,
          spent > a.cents, dollars(spent), a.due_cents ? dollars(a.due_cents) : null),
        a && bar(a.cents, a.spent_cents, a.open_cents || 0, a.due_cents || 0, cents),
        b && line(`${name ? name + " this " : "This "}${b.period}: ${b.bought} of ${purchases(b.count)}`, b.open, count > b.count, String(count)),
        b && bar(b.count, b.bought, b.open || 0, 0, 1),
        asking && over ? el("p", { class: "line" }, "That's over, but you can still ask.") : null,
        rated ? el("p", { class: "line" }, rated.n === 1 ? `${name || "You"} rated a buy in ${category} ${rated.avg} of 5.`
          : `${name || "You"} rated ${rated.n} buys in ${category} ${rated.avg} of 5 on average.`) : null,
        uses ? el("p", { class: "line" }, usesText(name, uses, ` in ${category}`)) : null,
      ].filter(Boolean);
      return lines.length ? el("div", { class: "money" }, lines) : null;
    }

    /** The last thing said on a card to decide on, so an answer is read where
     *  the decision is made (NOD-45). */
    function lastWord(r) {
      if (!r.said) return null;
      return el("div", { class: "last-word" }, el("p", {}, el("b", {}, (r.said.mine ? "You" : r.said.by) + ":"), " " + r.said.text),
        r.comments > 1 ? nav(`${BASE}/r/${r.id}`, `all ${r.comments} comments`) : null);
    }

    /** A card's price, smaller when it's long enough to run off the card,
     *  with what a monthly one comes to in a year (NOD-54). */
    function bigPrice(cents, every) {
      return [el("p", { class: dollars(cents).length > (every ? 4 : 6) ? "big long" : "big" }, price(cents, null, every)),
        every === "month" ? el("p", { class: "year" }, perText(yearCents(cents, every), "year")) : null];
    }

    /** The subscription that ends if this request is bought (NOD-55). */
    function insteadOf(r) {
      const { cents, every, own_share: own } = r.instead_of || {};
      return r.instead_of ? el("p", { class: "sub" }, `instead of ${perText(cents, every)}${own ? ` split ${shareText(own)}` : ""} now, which ends when this starts`) : null;
    }

    /** A split as the parts of who asked and of the other one: "30/70". */
    function shareText(own) {
      return `${own}/${100 - own}`;
    }

    /** [`withThis`] for request `r` at `cents`: where whoever asked stands, and
     *  for one that I pay a part of, where I do, from `mine`, my own
     *  `allowance` and `buys`. */
    function standings(r, allowance, buys, mine) {
      return [withThis(r.mine ? "" : r.requester, allowance, buys, partOf(r, r.price_cents), r),
        !r.mine && r.own_share ? withThis("", mine.allowance, mine.buys, partOf(r, r.price_cents, false)) : null];
    }

    function sub(r, who) {
      return el("p", { class: "sub" }, `${r.category}, ${who ? who + " " : ""}${r.unasked ? "added" : "asked"} ${sinceText(r.asked_at)}`);
    }

    /** A button to the shop, for a request with a link (NOD-13): green once
     *  it's mine to buy. */
    function shopLink(r) {
      if (!r.link) return null;
      const buy = r.mine && r.state === "approved";
      return el("a", { class: `btn shop${buy ? " yes" : ""}`, href: r.link, target: "_blank", rel: "noopener noreferrer" },
        `${buy ? (r.every ? "start it" : "buy it") : "see it"} at ${linkHost(r.link)}`);
    }

    /** The things `r` is for, each with its price and its shop, and what they
     *  come to when that isn't the price asked for; null for one thing
     *  (NOD-84). */
    function itemsPart(r) {
      if (!r.items) return null;
      const buy = r.mine && r.state === "approved";
      const sum = r.items.every((i) => i.price_cents) ? r.items.reduce((t, i) => t + i.price_cents, 0) : r.price_cents;
      return [el("ul", { class: "items" }, r.items.map((i) => el("li", {}, el("span", { class: "what" }, i.title),
        i.price_cents ? el("span", { class: "amt" }, dollars(i.price_cents)) : null,
        i.link ? el("a", { class: `btn small shop${buy ? " yes" : ""}`, href: i.link, target: "_blank", rel: "noopener noreferrer",
          "aria-label": `${buy ? "buy" : "see"} ${i.title} at ${linkHost(i.link)}` }, `${buy ? "buy it" : "see it"} at ${linkHost(i.link)}`) : null))),
      sum === r.price_cents ? null : el("p", { class: "sub" }, `The items come to ${dollars(sum)}.`)];
    }

    /** What says that an approved request of mine is done. */
    function boughtLabel(r) {
      return r.every ? "I started it" : "I bought it";
    }

    /** To the earlier ask, with how it ended (NOD-32). */
    function priorLink(r) {
      if (!r.prior_id) return null;
      // absent from a server a deploy hasn't reached yet
      const { state, ended_at: ended } = r.prior || {};
      return el("p", { class: "sub" }, nav(`${BASE}/r/${r.prior_id}`, state === "refused" ? `asked for before, and ${decidedBy(r.prior) || "you"} said no ${dateText(ended)}`
        : state === "expired" ? `asked for before, and not bought by ${dateText(ended)}` : "asked for before"));
    }

    /** On a partner's open request that I marked as a gift: said before I
     *  approve something they already have coming (NOD-25). */
    function giftLine(r, after) {
      if (r.mine || !r.gift) return null;
      const b = el("button", { class: "link-btn", type: "button" }, "unmark");
      b.addEventListener("click", () => act(async () => {
        await api("POST", `/requests/${r.id}/gift`, { gift: false });
        say("Unmarked.");
        await after();
      }, b));
      return el("p", { class: "gift-line" }, el("span", {}, `You got this for ${r.requester} as a gift.`), b);
    }

    /** Whether it was me who paid for a bought request (NOD-59). */
    function boughtByMe(r) {
      return r.buyer_id ? r.buyer_id === me.member.id : r.mine;
    }

    /** A field for the day `r` was bought: one from when it was asked for
     *  until today, which it starts at unless it has one, or as far back as
     *  it could be recorded from. Null when that leaves nothing to pick
     *  (NOD-18). */
    function boughtDay(r) {
      const asked = dayAt(Date.parse(r.asked_at));
      const first = r.unasked ? addDays(asked, -LOG_DAYS) : asked;
      const today = dayValue(0);
      return first === today ? null : input({ type: "date", name: "bought_on", min: first, max: today, value: r.bought_at ? dayAt(Date.parse(r.bought_at)) : today });
    }

    /** The day picked in `box`, to send when it isn't today. */
    function earlier(box) {
      return box && box.value && box.value !== dayValue(0) ? box.value : undefined;
    }

    /** What of an allowance `a` and a purchase limit `b` something bought on
     *  `day` counts toward: not one of days that are over. */
    function countsOn(day, a, b) {
      const today = dayValue(0);
      const same = (n) => !day || day.slice(0, n) === today.slice(0, n);
      return [same(7) ? a : null, b && same({ month: 7, year: 4 }[b.period] || 10) ? b : null];
    }

    /** Wait for a card's animation, or not at all when motion is reduced. */
    function animate(node, cls) {
      const reduced = !win.matchMedia || win.matchMedia("(prefers-reduced-motion: reduce)").matches;
      if (reduced) return Promise.resolve();
      node.classList.add(cls);
      return new Promise((resolve) => win.setTimeout(resolve, cls === "nodding" ? NOD_MS : cls === "shaking" ? SHAKE_MS : LEAVE_MS));
    }

    /** Press `button` on enter in `input`, as a phone's keyboard sends it.
     *  Shift and enter is a new line where there can be one. */
    function onEnter(input, button) {
      input.setAttribute("enterkeyhint", "send");
      input.addEventListener("keydown", (e) => {
        if (e.key !== "Enter" || e.isComposing || (e.shiftKey && input.tagName === "TEXTAREA")) return;
        e.preventDefault();
        if (!button.disabled) button.click();
      });
    }

    /** Take back a decision on request `id` (NOD-40). */
    function reopen(id, button) {
      return act(async () => {
        await api("POST", `/requests/${id}/reopen`);
        say("Taken back.");
        await render();
      }, button);
    }

    /** Clear this device's notifications that lead to `path`: it's been
     *  seen. */
    async function clearNotes(path) {
      try {
        const reg = pushSupported() ? await win.navigator.serviceWorker.getRegistration(HOME) : null;
        if (!reg || !reg.getNotifications) return;
        for (const n of await reg.getNotifications()) if (!path || (n.data && n.data.url.split("?")[0] === path)) n.close();
      } catch (e) {
        // they can still be swiped away
      }
    }

    /** Saying no: a drawer with a note, so one stray tap refuses nothing. */
    function noDrawer(r, decide) {
      const note = lines({ class: "note", maxlength: "500", placeholder: `note for ${r.requester} (optional)`, "aria-label": "Note" });
      const send = el("button", { class: "btn no", "data-act": "no-send" }, "say no");
      send.addEventListener("click", () => decide({ decision: "no", note: note.value }, send, "leaving",
        () => (note.value.trim() ? `Said no. ${r.requester} will see your note.` : `Said no to ${called(r)}.`)));
      onEnter(note, send);
      return el("div", { class: "drawer", hidden: true, "data-drawer": "no" }, note, el("div", { class: "row" }, send));
    }

    /** Sends a decision on `r`, plays it on `wrap`, then runs `after`. */
    function decider(r, wrap, after) {
      return (body, button, cls, msg) => act(async () => {
        const v = await api("POST", `/requests/${r.id}/decide`, body);
        // decided: the other buttons are done with
        wrap.setAttribute("inert", "");
        clearNotes(`${BASE}/r/${r.id}`);
        await animate(wrap, cls);
        say(msg(v), () => reopen(r.id));
        await after();
      }, button);
    }

    /** The price of `r` as it's shown, and which version of it, sent with a
     *  yes: the server refuses one to a request edited since. */
    function shown(r) {
      return { price_cents: r.price_cents, every: r.every || undefined, version: r.version };
    }

    /** What to say once `r` is approved, by the api's `v`. */
    function approvedText(r, v, upTo = "") {
      return `Approved${upTo}. ${r.requester} has until ${dateText(v.approval_ends)} to ${r.every ? "start" : "buy"} it.`;
    }

    /** What the requester has to do before my yes counts, to write, or to
     *  change once it's set (NOD-79). `send` gets the decision. */
    function onceDrawer(r, send) {
      const p = r.requester;
      const changing = r.state === "todo";
      const having = (done) => (changing ? r.todos.filter((t) => t.done === done).map((t) => t.what) : []);
      const done = having(true);
      const rows = el("div", { class: "rows" });
      const more = el("button", { class: "link-btn", type: "button" }, "add another");
      const addRow = (value) => {
        const box = lines({ class: "note", maxlength: "120", value, enterkeyhint: "next", "aria-label": `What ${p} has to do first`,
          placeholder: rows.children.length ? null : "e.g. get rid of a pan" });
        // enter goes on to the next one
        box.addEventListener("keydown", (e) => {
          if (e.key !== "Enter" || e.isComposing) return;
          e.preventDefault();
          if (box.nextElementSibling) box.nextElementSibling.focus();
          else if (box.value.trim() && !more.hidden) more.click();
        });
        rows.append(box);
        more.hidden = done.length + rows.children.length >= MAX_TODOS;
        return box;
      };
      const left = having(false);
      (left.length ? left : [""]).forEach(addRow);
      more.addEventListener("click", () => addRow("").focus());
      const name = `check-${r.id}`;
      const then = seg("Once that's done", name, [["check", "I check it"], ["go", "it's approved"]], changing && !r.todo_check ? "go" : "check");
      const note = lines({ class: "note", maxlength: "500", placeholder: `note for ${p} (optional)`, "aria-label": "Note" });
      const save = el("button", { class: "btn yes", type: "button", "data-act": "once-send" }, changing ? "save" : "yes, once that's done");
      save.addEventListener("click", () => {
        const list = [...rows.children].map((b) => b.value.replace(/\s+/g, " ").trim()).filter(Boolean);
        if (!list.length) return wrong(changing ? "Leave something to do, or say yes anyway." : `Say what ${p} has to do first.`, rows.firstChild);
        return send({ decision: "todo", todos: [...done, ...list], check: picked(then, name) === "check", note: note.value, ...shown(r) }, save);
      });
      onEnter(note, save);
      return el("div", { class: "drawer", hidden: true, "data-drawer": "once" },
        el("p", { class: "tell" }, `First, ${p} has to:`), rows, more,
        changing ? el("p", { class: "tell" }, "Clear one to take it off the list.") : null, then, note, el("div", { class: "row" }, save));
    }

    /** Sends some of what was marked done back to be done (NOD-79). */
    function notDoneDrawer(r, wrap, after) {
      const p = r.requester;
      const only = r.todos.length === 1;
      const boxes = r.todos.map((t) => el("input", { type: "checkbox", value: String(t.id), checked: only }));
      const note = lines({ class: "note", maxlength: "500", placeholder: `note for ${p} (optional)`, "aria-label": "Note" });
      const send = el("button", { class: "btn", type: "button", "data-act": "not_done-send" }, `tell ${p}`);
      send.addEventListener("click", () => {
        const todos = boxes.filter((b) => b.checked).map((b) => Number(b.value));
        if (!todos.length) return wrong("Tick what isn't done yet.", boxes[0]);
        return act(async () => {
          await api("POST", `/requests/${r.id}/not-done`, { todos, note: note.value });
          wrap.setAttribute("inert", "");
          clearNotes(`${BASE}/r/${r.id}`);
          await animate(wrap, "leaving");
          say(`Told ${p} it isn't done yet. It comes back once it is.`);
          await after();
        }, send);
      });
      onEnter(note, send);
      return el("div", { class: "drawer", hidden: true, "data-drawer": "not_done" },
        el("p", { class: "tell" }, only ? `It goes back to ${p}, and to you once it's done.` : "Which isn't done yet?"),
        only ? null : boxes.map((b, i) => el("label", { class: "check" }, b, el("span", {}, r.todos[i].what))),
        note, el("div", { class: "row" }, send));
    }

    /** `buy it for X` on a partner's request and its drawer, null for a
     *  subscription (NOD-59), for a gift to me (NOD-94), and for what the two
     *  of us split (NOD-99). I pay, so the
     *  drawer says what it makes of `mine`, my own `allowance` and
     *  `buys`. */
    function buyForControls(r, wrap, after, mine, small) {
      if (r.every || r.hidden_until || r.own_share) return null;
      const p = r.requester;
      const amount = input({ inputmode: "decimal", value: priceInput(r.price_cents) });
      const day = boughtDay(r);
      const standing = el("div", { class: "standing" });
      const count = () => {
        const cents = parseDollars(amount.value);
        const line = cents === null ? null : withThis("", ...countsOn(day && day.value, mine.allowance, mine.buys), cents);
        standing.replaceChildren(...(line ? [line] : []));
      };
      amount.addEventListener("input", count);
      if (day) day.addEventListener("input", count);
      count();
      const save = el("button", { class: "btn yes", type: "button", "data-act": "buy_for-send" }, "save");
      save.addEventListener("click", () => {
        const cents = parseDollars(amount.value);
        if (cents === null) return wrong("Type what it cost, like 32 or 31.99.", amount);
        return act(async () => {
          await api("POST", `/requests/${r.id}/buy-for`, { actual_cents: cents, bought_on: earlier(day) });
          wrap.setAttribute("inert", "");
          clearNotes(`${BASE}/r/${r.id}`);
          await animate(wrap, "nodding");
          say(`Bought for ${p}, and counted as yours.`, () => act(async () => {
            await api("POST", `/requests/${r.id}/not-bought`, {});
            say("Not bought after all.");
            await render();
          }));
          await after();
        }, save);
      });
      onEnter(amount, save);
      const drawer = el("div", { class: "drawer", hidden: true, "data-drawer": "buy_for" },
        el("p", { class: "tell" }, `Once you've bought it, say what it cost. It counts as yours, not ${p}'s.`),
        field("What it cost", el("span", { class: "price-in" }, amount)), day ? field("Bought on", day) : null, standing, save);
      // on a card it's the least of the choices, so it's a link under them
      const open = el("button", { class: small ? "btn small" : "link-btn wide", type: "button", "data-act": "buy_for" }, `buy it for ${p}`);
      return { open, drawer };
    }

    /** The decision buttons and their drawers (NOD-17). */
    function decisionControls(r, wrap, after, mine) {
      const p = r.requester;
      const drawers = {};
      const choices = el("div", { class: "choices" });
      const toggle = (name) => {
        for (const [k, d] of Object.entries(drawers)) d.hidden = k !== name || !d.hidden;
        // only where typing is the point, so the keyboard covers no buttons
        if (["up_to", "once", "ask"].includes(name) && !drawers[name].hidden) drawers[name].querySelector("input, textarea").focus();
      };
      const decide = decider(r, wrap, after);
      const note = (placeholder) => lines({ class: "note", maxlength: "500", placeholder, "aria-label": "Note" });

      const yes = el("button", { class: "btn yes wide", "data-act": "yes" }, "yes");
      yes.addEventListener("click", () => decide({ decision: "yes", ...shown(r) }, yes, "nodding", (v) => approvedText(r, v)));
      const upTo = el("button", { class: "btn", "data-act": "up_to" }, "yes, up to...");
      upTo.addEventListener("click", () => toggle("up_to"));
      const later = el("button", { class: "btn quiet", "data-act": "later" }, "not now");
      later.addEventListener("click", () => toggle("later"));
      const no = el("button", { class: "btn no", "data-act": "no" }, "no");
      no.addEventListener("click", () => toggle("no"));
      const ask = el("button", { class: "btn quiet", "data-act": "ask" }, "question");
      ask.addEventListener("click", () => toggle("ask"));

      const amount = input({ inputmode: "decimal", value: priceInput(r.price_cents), "aria-label": "Approve up to" });
      const upToNote = note(`note for ${p} (optional)`);
      const approve = el("button", { class: "btn yes", "data-act": "up_to-send" }, "approve");
      approve.addEventListener("click", () => {
        const cents = parseDollars(amount.value);
        if (cents === null) return wrong("Type an amount, like 150 or 149.99.", amount);
        // up to the price asked for is a yes, here with a note
        const plain = cents === r.price_cents;
        return decide({ ...(plain ? { decision: "yes" } : { decision: "up_to", amount_cents: cents }), note: upToNote.value, ...shown(r) }, approve, "nodding",
          (v) => approvedText(r, v, plain ? "" : ` up to ${perText(cents, r.every)}`));
      });
      onEnter(amount, approve);
      onEnter(upToNote, approve);
      drawers.up_to = el("div", { class: "drawer", hidden: true, "data-drawer": "up_to" },
        el("div", { class: "row" }, el("span", { class: "price-in grow" }, amount), approve), upToNote);

      // once what was asked is marked done, what's left is whether it is
      // (NOD-79)
      const back = checking(r);
      const once = el("button", { class: "btn", "data-act": back ? "not_done" : "once" }, back ? "not done yet" : "yes, after...");
      once.addEventListener("click", () => toggle(back ? "not_done" : "once"));
      if (back) drawers.not_done = notDoneDrawer(r, wrap, after);
      else drawers.once = onceDrawer(r, (body, b) => decide(body, b, "nodding", () => `Yes, once that's done. ${p} sees what to do.`));

      const laterNote = note(`note for ${p} (optional)`);
      const parks = PARK.map(([days, label]) => {
        const b = el("button", { class: "btn small dusk", "data-days": String(days) }, label);
        b.addEventListener("click", () => decide({ decision: "later", days, note: laterNote.value }, b, "leaving",
          (v) => `Not now. It comes back ${dateText(v.parked_until)}.`));
        return b;
      });
      const date = input({ type: "date", min: dayValue(1), max: dayValue(365), "aria-label": "Back on" });
      const pick = el("button", { class: "btn small quiet", "data-act": "park-date" }, "on this date");
      pick.addEventListener("click", () => {
        if (!date.value) return wrong("Pick a date first.", date);
        return decide({ decision: "later", until: date.value, note: laterNote.value }, pick, "leaving",
          (v) => `Not now. It comes back ${dateText(v.parked_until)}.`);
      });
      drawers.later = el("div", { class: "drawer", hidden: true, "data-drawer": "later" },
        el("div", { class: "row" }, parks), el("div", { class: "row" }, date, pick), laterNote);

      drawers.no = noDrawer(r, decide);

      const question = lines({ class: "note", maxlength: "1000", placeholder: `question for ${p}`, "aria-label": "Question" });
      const sendQ = el("button", { class: "btn", "data-act": "ask-send" }, "send question");
      sendQ.addEventListener("click", () => act(async () => {
        if (!question.value.trim()) return wrong("Type a question first.", question);
        await api("POST", `/requests/${r.id}/comment`, { text: question.value });
        // until the card is drawn again, which would close what they open
        wrap.setAttribute("inert", "");
        say("Question sent. It stays here until you decide.");
        return after();
      }, sendQ));
      onEnter(question, sendQ);
      drawers.ask = el("div", { class: "drawer", hidden: true, "data-drawer": "ask" }, question, el("div", { class: "row" }, sendQ));

      choices.append(yes, upTo, once, drawers.up_to, drawers.once || drawers.not_done, el("div", { class: "three" }, later, no, ask), drawers.later, drawers.no, drawers.ask);
      const buy = buyForControls(r, wrap, after, mine);
      if (buy) {
        drawers.buy_for = buy.drawer;
        buy.open.addEventListener("click", () => toggle("buy_for"));
        choices.append(buy.open, buy.drawer);
      }
      return choices;
    }

    /** `no`, with its drawer, `skip the wait`, and `buy it for X` on a
     *  partner's cooling request. */
    function coolingControls(r, wrap, after, mine) {
      const no = el("button", { class: "btn small no", "data-act": "no" }, "no");
      const drawer = noDrawer(r, decider(r, wrap, after));
      const buy = buyForControls(r, wrap, after, mine, true);
      no.addEventListener("click", () => {
        drawer.hidden = !drawer.hidden;
        if (buy) buy.drawer.hidden = true;
      });
      if (buy) buy.open.addEventListener("click", () => {
        buy.drawer.hidden = !buy.drawer.hidden;
        drawer.hidden = true;
      });
      const skip = el("button", { class: "btn small dusk", "data-act": "skip" }, "skip the wait");
      skip.addEventListener("click", () => act(async () => {
        await api("POST", `/requests/${r.id}/skip-wait`);
        wrap.setAttribute("inert", "");
        say(`${r.title} is ready to decide.`);
        await after();
      }, skip));
      return [el("div", { class: "actions" }, no, skip, buy && buy.open), drawer, buy && buy.drawer].filter(Boolean);
    }

    function decideCard(r, allowance, buys, mine) {
      const wrap = el("div", { class: "card-wrap", "data-id": String(r.id) });
      wrap.append(el("article", { class: "card" },
        bigPrice(r.price_cents, r.every),
        el("h2", { class: "name" }, nav(`${BASE}/r/${r.id}`, r.title)),
        sub(r), splitLine(r), giftUntil(r), offerLine(r), insteadOf(r), priorLink(r), giftLine(r, () => render()),
        shopLink(r), itemsPart(r), todosPart(r), answers(r), lastWord(r), standings(r, allowance, buys, mine),
        towardLine({ ...r, goal: r.own_share ? mine.goal : null, shared_goal: mine.shared_goal }), decisionControls(r, wrap, () => render(), mine)));
      return wrap;
    }

    async function decidePage() {
      const d = await loadHome();
      if (!d) return undefined;
      if (!d.partner) return invitePage(d);
      const p = partnerName();
      const sleeping = d.sleeping.map((r) => {
        const wrap = el("div", { class: "tag-wrap", "data-id": String(r.id) });
        wrap.append(el("div", { class: "tag cooling" }, el("span", { class: "title" }, nav(`${BASE}/r/${r.id}`, r.title, { class: "cover" })),
          el("span", { class: "meta" }, el("span", { class: "sleep" }, untilText(r.decide_after)), r.waits_for_no_buy ? ` until ${p}'s no-buy is over` : " until you can say yes", howMany(r), splitMeta(r), offerMeta(r)),
          price(r.price_cents, "price", r.every), giftLine(r, () => render()) || "", coolingBar(r), coolingControls(r, wrap, () => render(), d)));
        return wrap;
      });
      // absent from a server a deploy hasn't reached yet
      const unasked = (d.partner_unasked || []).map((r) => tag(r, dateText(r.bought_at)));
      const decided = (d.decided || []).map((r) => {
        const give = r.time_asked && r.can_give_time ? el("button", { class: "btn small yes", type: "button" }, "give more time") : null;
        if (give) give.addEventListener("click", () => act(async () => {
          const v = await api("POST", `/requests/${r.id}/give-time`);
          clearNotes(`${BASE}/r/${r.id}`);
          say(`${p} has until ${dateText(v.approval_ends)} to buy it.`);
          await render();
        }, give));
        return tag(r, [r.state === "approved" ? [el("span", { class: "go" }, "yes"), `, ${untilText(r.approval_ends)} left to ${r.every ? "start" : "buy"}`]
          : r.state === "todo" ? [el("span", { class: "go" }, "yes"), `, ${onceText(r)}`]
            : r.state === "parked" ? `not now, back ${dateText(r.parked_until)}` : endedMeta(r),
          r.time_asked ? [", ", el("span", { class: "sleep" }, "wants more time")] : null], null, give);
      });
      return show(
        pageName("To decide"),
        d.partner_no_buy ? el("section", { class: "group summary" }, noBuyLine(d.partner_no_buy, p)) : null,
        d.decide.length ? el("div", { class: "decide" }, d.decide.map((r) => decideCard(r, d.partner_allowance, d.partner_buys, d)))
          : el("p", { class: "empty" }, "Nothing to decide."),
        group(`${p} bought without asking`, "the last week", unasked),
        group(`${p} is sleeping on`, null, sleeping),
        // some by whoever was here before (NOD-76)
        group((d.decided || []).some((r) => r.decided_by && !r.decided_by.mine) ? "Decided" : "You decided", "open one to change your mind", decided),
        subsGroup(`${p}'s subscriptions`, d.partner_subs || [], true));
    }

    // -----------------------------------------------------------------------
    // asking and editing (NOD-13, NOD-15, NOD-20, NOD-33)
    // -----------------------------------------------------------------------

    /** This device's half-written ask (NOD-42), if it's this member's. */
    function readDraft() {
      try {
        const d = JSON.parse(win.localStorage.getItem(DRAFT_KEY));
        return d && d.member === me.member.id ? d.fields : null;
      } catch (e) {
        return null;
      }
    }

    /** Keep `fields` as the half-written ask, or forget it without any. */
    function keepDraft(fields) {
      try {
        if (fields && Object.values(fields).some((v) => v && v.trim())) {
          win.localStorage.setItem(DRAFT_KEY, JSON.stringify({ member: me.member.id, fields }));
        } else {
          win.localStorage.removeItem(DRAFT_KEY);
        }
      } catch (e) {
        // without storage it lasts as long as the page
      }
    }

    /** What became of an earlier request of mine, on the form for a new one
     *  like it (NOD-48). */
    function beforeText(r) {
      const p = decidedBy(r) || partnerName();
      const giver = r.buyer || partnerName();
      switch (r.state) {
        case "cooling":
          return `You're already sleeping on ${r.title}.`;
        case "waiting":
          return `${r.title} is already waiting on ${partnerName()}.`;
        case "parked":
          return `${r.title} is already coming back ${dateText(r.parked_until)}.`;
        case "approved":
          return r.auto_approved ? `${r.title} is already approved.` : `${p} already said yes to ${r.title}.`;
        case "todo":
          return `${p} already said yes to ${r.title}, once you've done what was asked.`;
        case "bought":
          if (r.every) return r.cancelled_at ? `You had ${r.title} until ${dateText(r.cancelled_at)}.` : `You already have ${r.title}, ${perText(r.renew_cents, r.every)}.`;
          return [r.buyer_id ? `${giver} bought you ${r.title} ${dateText(r.bought_at)}${r.worth_rating ? `, and you rated it ${r.worth_rating} of 5` : ""}.`
            : `You bought ${r.title} ${dateText(r.bought_at)} for ${dollars(r.actual_cents)}${r.worth_rating ? `, and rated it ${r.worth_rating} of 5` : ""}.`,
          r.used ? `${usedText("You", r.used)}.` : ""].filter(Boolean).join(" ");
        case "returned":
          return `${r.buyer_id ? `${giver} bought you` : "You bought"} ${r.title} and returned it ${dateText(r.ended_at)}.`;
        case "refused":
          return `You asked for ${r.title}, and ${p} said no ${dateText(r.ended_at)}.`;
        case "withdrawn":
          return `You asked for ${r.title}, and let it go ${dateText(r.ended_at)}.`;
        default:
          return r.auto_approved ? `You had ${r.title} approved, and didn't buy it.` : `${p} said yes to ${r.title}, and you didn't buy it.`;
      }
    }

    /** The items to start a form from, as a request has them or as they were
     *  typed and kept (NOD-42): each its title, price, and link as text. */
    function readItems(items) {
      if (Array.isArray(items)) return items.map((i) => ({ title: i.title, price: i.price_cents ? priceInput(i.price_cents) : "", link: i.link || "" }));
      try {
        return JSON.parse(items || "[]");
      } catch (e) {
        return [];
      }
    }

    /** The things in the form when it's for more than one (NOD-84): their
     *  rows (`box`), the button for another (`add`), and what they come to.
     *  The first `add` makes what is typed in `title`, `total`, and `link` the
     *  first of them, and taking all but one away puts it back there.
     *  `changed` runs after each. */
    function itemRows(title, total, link, start, most, changed) {
      const box = el("div", { class: "item-rows", id: "items", role: "group", "aria-label": "Items" });
      const add = el("button", { class: "btn small quiet", type: "button", id: "add-item" }, "add another item");
      let rows = [];
      const many = () => rows.length > 0;
      const text = (i) => i.name.value.trim();
      const cents = (i) => parseDollars(i.cost.value);
      const filled = () => rows.filter((i) => [i.name, i.cost, i.link].some((box) => box.value.trim()));
      const sum = () => rows.reduce((t, i) => t + (cents(i) || 0), 0);
      // what the total has over the prices (tax, shipping, or less for a
      // deal), which stays as they change; null while some have no price
      let over = 0;
      const compare = () => {
        const all = parseDollars(total.value);
        over = all === null ? 0 : filled().every((i) => cents(i) !== null) ? all - sum() : null;
      };
      const follow = () => {
        const come = sum();
        if (!come) return;
        const all = over === null ? Math.max(parseDollars(total.value) || 0, come) : come + over;
        total.value = priceInput(all > 0 ? all : come);
      };
      const row = (i) => {
        const name = input({ class: "item-name", maxlength: "120", placeholder: "what it is", "aria-label": "Item", value: i.title });
        const cost = input({ class: "item-cost", inputmode: "decimal", placeholder: "price", "aria-label": "Its price", value: i.price });
        const url = input({ class: "item-link", inputmode: "url", maxlength: "2000", placeholder: "link, optional", "aria-label": "Its link", value: i.link });
        const rm = el("button", { class: "link-btn", type: "button", "aria-label": "Remove this item" }, "remove");
        const it = { name, cost, link: url, node: el("div", { class: "item field" }, name, rm, el("span", { class: "price-in" }, cost), url) };
        name.addEventListener("input", changed);
        cost.addEventListener("input", () => {
          follow();
          changed();
        });
        rm.addEventListener("click", () => {
          rows = rows.filter((o) => o !== it);
          it.node.remove();
          follow();
          if (rows.length === 1) one(rows[0]);
          add.hidden = rows.length >= most;
          changed();
          (many() ? rows[rows.length - 1].name : title).focus();
        });
        rows.push(it);
        box.append(it.node);
      };
      // back to what one is asked for in
      const one = (i) => {
        title.value = i.name.value || title.value;
        link.value = i.link.value || link.value;
        rows = [];
        box.replaceChildren();
      };
      add.addEventListener("click", () => {
        if (!many()) {
          row({ title: title.value, price: total.value, link: link.value });
          title.value = "";
          link.value = "";
        }
        compare();
        row({});
        add.hidden = rows.length >= most;
        changed();
        rows[rows.length - 1].name.focus();
      });
      total.addEventListener("input", compare);
      start.forEach(row);
      compare();
      // a few, or the only one with something in it
      const asked = () => (filled().length > 1 ? filled() : []);
      // what all of it is called unless they say, once each has a name
      const name = () => {
        const names = asked().map(text);
        return names.length && names.every(Boolean) ? itemsTitle(names) : "";
      };
      return {
        box,
        add,
        many,
        name,
        names: () => rows.map(text).filter(Boolean),
        /** The title and link it's asked for with. */
        whole: () => {
          const only = many() && !asked().length ? filled()[0] || rows[0] : null;
          return only ? { title: only.name.value, link: cleanLink(only.link.value || link.value) }
            : { title: title.value.trim() ? title.value : name(), link: cleanLink(link.value) };
        },
        list: () => asked().map((i) => ({ title: text(i), price_cents: cents(i) || undefined, link: cleanLink(i.link.value) || undefined })),
        /** What is wrong in the rows, and where; null if nothing is. */
        missing: () => {
          for (const i of many() && !filled().length ? rows.slice(0, 1) : filled()) {
            if (!text(i)) return ["Say what this is, or remove it.", i.name];
            if (i.cost.value.trim() && cents(i) === null) return ["Type a price, like 32 or 31.99, or leave it blank.", i.cost];
            if (cleanLink(i.link.value) === null) return ["Paste a web address, or leave the link blank.", i.link];
          }
          return null;
        },
        kept: () => (filled().length ? JSON.stringify(rows.map((i) => ({ title: i.name.value, price: i.cost.value, link: i.link.value }))) : ""),
      };
    }

    /** What makes it a gift for my partner, who sees what it is only from a day
     *  on (NOD-94): the box to tick, starting from what was typed in `start`,
     *  or for `r`, which is one, the day alone, and on an edit neither. */
    function giftFields(start, r, editing) {
      const p = partnerName();
      const box = el("input", { type: "checkbox", id: "is-gift", checked: Boolean(start.gift) });
      const from = start.hidden_until;
      const day = input({ type: "date", name: "hidden_until", min: dayValue(1), max: dayValue(365), value: from > dayValue(0) ? from : "" });
      const dayField = field(`${p} sees what it is on`, day, `Pick a day after you've given it. Until then, ${p} sees the price and your comments, but not what it is.`);
      const node = el("div", { class: "gift-fields" }, r ? null : el("label", { class: "check" }, box, `it's a gift for ${p}`), dayField);
      const on = () => (r ? Boolean(r.hidden_until) : box.checked);
      return {
        box,
        node,
        on,
        arrange: () => {
          dayField.hidden = !on() || editing;
        },
        kept: () => ({ gift: on() ? "yes" : "", hidden_until: day.value }),
        missing: () => (on() && !editing && !day.value ? [`Pick the day ${p} sees what it is.`, day] : null),
        /** `d` as it's sent: under a name for the title that a server which
         *  doesn't know of gifts refuses, rather than showing it. */
        sent: ({ title, ...rest }) => (on() ? { hidden_title: title, hidden_until: editing ? undefined : day.value, ...rest } : { title, ...rest }),
      };
    }

    /** Who pays for it, me or both of us, and then what my part is (NOD-99),
     *  starting from what was picked in `start`, or for `r` how it is split.
     *  `cents` says what it costs now, or null. */
    function splitFields(start, r, cents) {
      const p = partnerName();
      const was = r ? (forBoth(r) ? r.own_share : null) : start.payer === "both" ? start.own || "50" : null;
      const payer = seg("Who pays for it?", "payer", [["me", "just me"], ["both", "both of us"]], was === null ? "me" : "both");
      const own = input({ name: "own", inputmode: "numeric", maxlength: "3", value: String(was === null ? 50 : was) });
      const ownField = field("Your part", el("span", { class: "pct-in" }, own), " ");
      const node = el("div", { class: "split-fields" }, payer, ownField);
      const on = () => picked(node, "payer") === "both";
      // a whole percent that leaves some of it for the other one
      const pct = () => (/^0*[1-9]\d?$/.test(own.value.trim()) ? Number(own.value) : null);
      return {
        node,
        on,
        /** My part of the price, or all of it. */
        mine: (all) => (on() && pct() ? partOf({ own_share: pct() }, all) : all),
        arrange: () => {
          ownField.hidden = !on();
          const [all, part] = [cents(), pct()];
          ownField.querySelector("small").textContent = `${all && part ? `${dollars(partOf({ own_share: part }, all))} for you and ${dollars(partOf({ own_share: part }, all, false))} for ${p}` : `${p} pays the rest`}. Each part counts as that person's own spending.`;
        },
        /** Back to paying for it alone. */
        off: () => {
          for (const c of payer.querySelectorAll("input")) c.checked = c.value === "me";
        },
        kept: () => (on() ? { payer: "both", own: own.value } : {}),
        missing: () => (on() && !pct() ? ["Type your part as a whole percent, from 1 to 99.", own] : null),
        /** What to send: nothing on a new ask of my own. */
        sent: () => (on() ? { own_share: pct() } : r ? { own_share: 100 } : {}),
      };
    }

    /** The form for a new ask, starting from `start`'s fields if any; for
     *  editing request `r`; or, with `again`, for asking again from it
     *  (NOD-16), at `cents` if that's known. `rr` is the answer of `/rules`: my rules, and where I stand
     *  against them. */
    function askForm(rr, { r = null, again = false, start = null, cents: atCents = null } = {}) {
      const rules = rr.mine;
      const p = partnerName();
      const editing = Boolean(r) && !again;
      const from = r ? { ...r, price: priceInput(atCents || currentCents(r) || r.price_cents), pays: Object.keys(PAYS).find((k) => PAYS[k] === (r.every || null)) } : start || {};
      const f = el("form", { class: "form", id: "ask-form", novalidate: true });
      // the most things in one, none from a server a deploy hasn't reached yet
      const most = rr.max_items || 0;
      const things = most ? readItems(from.items) : [];
      const title = input({ name: "title", maxlength: "120",
        // not a name of its own, so it goes along as they change
        value: r && things.length && r.title === itemsTitle(things.map((i) => i.title)) ? "" : from.title });
      const priceBox = input({ name: "price", inputmode: "decimal", placeholder: "0", value: from.price });
      const link = input({ name: "link", inputmode: "url", maxlength: "2000", placeholder: "optional", value: from.link });
      const linkField = field("Link", link);
      // the one of the things I want it's for, if any (NOD-65)
      const want = r ? "" : from.want || "";
      const gift = giftFields(from, r, editing);
      // not from a server a deploy hasn't reached yet, nor without a partner
      const split = rr.can_split ? splitFields(from, r, () => parseDollars(priceBox.value)) : null;
      const shared = () => Boolean(split) && !gift.on() && split.on();
      // what becomes of something that needs no approval (NOD-96), as it was
      // picked; a gift isn't logged, as the partner sees small buys
      let way = from.approval || (!again ? "log" : r.auto_approved ? "auto" : "partner");
      const wayNow = () => (gift.on() && way === "log" ? "auto" : way);
      const yearly = () => yearCents(parseDollars(priceBox.value), every());
      // what the partner pays a part of is theirs to approve
      const isSmall = () => !editing && !shared() && parseDollars(priceBox.value) !== null && yearly() <= rules.ask_over_cents;
      const atOnce = () => isSmall() && wayNow() === "auto";
      // what makes one think it over isn't asked of a gift, of what was one,
      // or of what is approved right away
      const brief = () => gift.on() || atOnce() || Boolean(r && !r.use && !r.unasked && !r.auto_approved);
      const items = itemRows(title, priceBox, link, things, most, () => {
        arrange();
        update();
        if (r) unsaved(f);
        else keep();
      });
      const titleField = field("What do you want?", title);
      const priceField = field("Price", el("span", { class: "price-in" }, priceBox));
      // one thing, or a few with what the rest is about under them (NOD-84)
      const arrange = () => {
        const many = items.many();
        titleField.querySelector("span").textContent = many ? "A name for all of it" : "What do you want?";
        title.setAttribute("placeholder", many ? items.name() || "optional" : "e.g. mechanical keyboard");
        priceField.querySelector("span").textContent = many ? "Total" : "Price";
        // one typed for all of it stays where it can be seen
        linkField.hidden = many && !link.value.trim();
        // on that list it would be seen
        if (list) list.parentNode.hidden = many || gift.on();
        const above = many ? items.box : priceField;
        if (most && above.nextSibling !== items.add) above.after(items.add);
        offer();
        look();
      };
      const cancel = () => {
        const a = nav(r ? `${BASE}/r/${r.id}` : want ? BASE + "/wants" : HOME, "cancel", { class: "btn quiet" });
        // said to be given up, so it isn't asked about
        a.addEventListener("click", () => (r ? f.removeAttribute("data-unsaved") : keepDraft(null)));
        return a;
      };
      const wait = el("div", { class: "wait none", id: "wait", "aria-live": "polite" });
      // the last day of an offer (NOD-93): one that is over stays on an edit,
      // and isn't asked for again
      const today = dayValue(0);
      const ends = from.offer_ends && (editing || from.offer_ends >= today) ? from.offer_ends : "";
      const lastDay = input({ type: "date", name: "offer_ends", value: ends, min: ends && ends < today ? ends : today, max: dayValue(365) });
      const tooLate = (ms) => lastDay.value >= today && dayAt(ms) > lastDay.value;
      const why = el("textarea", { name: "why", maxlength: "500" });
      const whyField = field("Why now?", why);
      const offerField = field("Last day of the offer", lastDay, " ");
      const thought = [field("What does it replace?", input({ name: "replaces", maxlength: "200", placeholder: "optional", value: from.replaces })),
        seg("How often will you use it?", "use", USES, from.use),
        seg("Could it be used or borrowed?", "checked", CHECKED, from.checked)];
      const full = el("div", { class: "form", id: "full-form" },
        linkField,
        whyField,
        offerField,
        thought,
        el("div", { class: "form-actions" }, cancel(),
          el("button", { class: "btn yes", type: "submit", id: "ask-send" })));
      why.value = from.why || "";
      const logSmall = el("button", { class: "btn", type: "button", id: "log-small" }, "log as a small buy");
      const smallDay = input({ type: "date", name: "on", value: dayValue(0), min: dayValue(-LOG_DAYS), max: dayValue(0) });
      const smallField = field("Bought on", smallDay);
      const small = el("div", { class: "form", id: "small-actions", hidden: true }, smallField,
        el("div", { class: "form-actions" }, cancel(), logSmall));
      const month = el("div", { id: "ask-month" });
      const pays = seg("How often is it paid?", "pays", Object.keys(PAYS), from.pays || "once");
      // a gift isn't paid for again and again
      const every = () => (gift.on() ? null : PAYS[picked(f, "pays")] || null);
      // a no-buy holds what is asked for in it, and an edit of that (NOD-74)
      const noBuy = onNoBuy(rr.no_buy) && (!editing || Date.parse(r.asked_at) >= Date.parse(rr.no_buy.starts_at)) ? rr.no_buy : null;
      const holds = (hours) => Boolean(noBuy) && Date.parse(noBuy.ends_at) > (editing ? Date.parse(r.asked_at) : now()) + hours * HOUR;
      const ways = editing ? null : seg("What do you want to do?", "approval", [["log", "log it as bought"],
        // after a no or a not now it's theirs to approve
        again && ["refused", "parked"].includes(r.state) ? null : ["auto", "approve it right away"], ["partner", `ask ${p}`]].filter(Boolean), way);
      const update = () => {
        const cents = parseDollars(priceBox.value);
        const secret = gift.on();
        const logs = isSmall() && wayNow() === "log";
        full.hidden = logs;
        small.hidden = !logs;
        gift.arrange();
        gift.node.hidden = shared();
        if (split) {
          split.arrange();
          split.node.hidden = secret;
        }
        pays.hidden = secret;
        // for a small one, logging it is among the ways
        if (had) had.parentNode.hidden = items.many() || shared() || (isSmall() && !secret);
        if (ways) {
          ways.hidden = !isSmall();
          for (const c of ways.querySelectorAll("input")) {
            c.checked = c.value === wayNow();
            if (c.value === "log") c.parentNode.hidden = secret;
          }
        }
        offerField.querySelector("small").textContent = `optional, for a price that ends${atOnce() ? "" : `. ${p} sees it too.`}`;
        full.querySelector("#ask-send").textContent = editing ? "save" : atOnce() ? "approve it" : again ? "ask again" : `ask ${p}`;
        for (const n of thought) n.hidden = brief();
        whyField.querySelector("span").textContent = brief() ? "Anything to add?" : "Why now?";
        why.setAttribute("placeholder", secret ? `optional, ${p} sees it with the rest` : brief() ? "optional" : "what changed, or why it can't wait");
        const category = picked(f, "category");
        // both are absent from a server a deploy hasn't reached yet
        const before = (all) => (logs || secret ? null : (all || {})[category]);
        month.replaceChildren(...[cents === null ? null : withThis("", ...countsOn(logs && smallDay.value, rr.allowance, rr.buys), shared() ? split.mine(cents) : cents,
          { category, rated: before(rr.rated), uses: before(rr.uses), asking: !logs && !atOnce() })].filter(Boolean));
        const under = [el("b", {}, `${dollars(rules.ask_over_cents)}${every() ? " a year" : ""} or under`)];
        if (editing && cents === r.price_cents && every() === (r.every || null)) {
          wait.className = "wait none";
          wait.textContent = r.state === "parked" ? `It still comes back ${dateText(r.parked_until)}${tooLate(Date.parse(r.parked_until)) ? ", after the offer ends" : ""}.`
            : `At the same price, the wait doesn't change.${r.state === "cooling" && tooLate(Date.parse(r.decide_after)) ? ` The offer ends before it's over, but ${p} can skip it.` : ""}`;
        } else if (cents === null) {
          wait.className = "wait none";
          wait.textContent = "Type a price to see how long it waits.";
        } else if (logs || atOnce()) {
          const until = noBuy ? dayText(noBuy.last_on) : "";
          wait.className = "wait small";
          wait.replaceChildren(...under, atOnce() ? ` doesn't need asking. It's approved right away, and you have ${daysText(rules.approval_days)} to ${every() ? "start" : "buy"} it.${noBuy ? ` You're on a no-buy until ${until}, and it counts as bought in it if you ${every() ? "start" : "buy"} it by then.` : ""}`
            : noBuy ? ` doesn't need asking, but you're on a no-buy until ${until}, and it counts as bought in it.`
              : " doesn't need asking. Log it so it counts toward your spending.");
        } else {
          const hours = waitHours(rules, yearly());
          const comes = shared() && yearly() <= rules.ask_over_cents ? [`${p} pays a part of it, so ${p} decides. `] : yearly() <= rules.ask_over_cents ? [...under, ` doesn't need asking, but ${editing ? `you asked, so ${p} decides` : "you can"}. `]
            : every() === "month" ? [el("b", {}, perText(yearly(), "year")), ". "] : [];
          const over = holds(hours) ? Date.parse(noBuy.ends_at) : (editing ? Date.parse(r.asked_at) : now()) + hours * HOUR;
          const late = tooLate(over);
          if (holds(hours)) {
            wait.className = "wait";
            wait.replaceChildren(...comes, "You're on a no-buy ", el("b", {}, `until ${dayText(noBuy.last_on)}`), `. ${p} can decide after that, or skip the wait for something you need.${late ? " The offer ends before that." : ""}`);
          } else if (hours === 0) {
            wait.className = "wait none";
            wait.replaceChildren(...comes, el("b", {}, "No wait."), ` ${p} can decide as soon as you ask.`);
          } else {
            wait.className = "wait";
            wait.replaceChildren(...comes, editing ? "It waits " : "You'll sleep on it for ", el("b", {}, waitText(hours)),
              editing ? ` from when you asked, before ${p} can say yes.` : ` before ${p} can say yes.`,
              late ? ` The offer ends before that, but ${p} can skip the wait.` : "");
          }
        }
      };
      // the same thing asked for before, or bought already (NOD-48)
      const before = el("div", { id: "before", "aria-live": "polite" });
      const look = () => {
        const had = r ? null : [title.value, ...items.names()].map((t) => sameThing(rr.earlier || [], t)).find(Boolean);
        before.replaceChildren(...(had ? [el("p", { class: "before" }, beforeText(had), " ", nav(`${BASE}/r/${had.id}`, "look at it"))] : []));
      };
      // absent from a server a deploy hasn't reached yet
      const mine = rr.categories ? rr.categories.mine : CATEGORIES;
      // the one it was in may be off the list by now (NOD-85)
      const categories = seg("Category", "category", r && !mine.includes(r.category) ? [...mine, r.category] : mine, from.category);
      const keep = () => keepDraft({ ...values(f, ["title", "price", "link", "why", "replaces", "offer_ends"]), items: items.kept(),
        category: picked(f, "category"), use: picked(f, "use"), checked: picked(f, "checked"),
        // once is where it starts, so nothing to keep
        pays: every() ? picked(f, "pays") : "", want, ...(gift.on() ? gift.kept() : {}), ...(shared() ? split.kept() : {}),
        // nor is logging it, and it says nothing of what costs more
        approval: isSmall() && way !== "log" ? way : "" });
      // small buys logged often fill the form in, until something is typed
      // (NOD-53); absent from a server a deploy hasn't reached yet
      const usual = r ? [] : rr.often || [];
      const often = el("div", { class: "often", id: "often", role: "group", "aria-label": "Log again" }, el("span", { class: "hint" }, "Log again"),
        usual.map((s) => {
          const b = el("button", { class: "btn small quiet", type: "button" }, `${s.title}, ${dollars(s.price_cents)}`);
          b.addEventListener("click", () => {
            title.value = s.title;
            priceBox.value = priceInput(s.price_cents);
            for (const c of categories.querySelectorAll("input")) c.checked = c.value === s.category;
            for (const c of pays.querySelectorAll("input")) c.checked = c.value === "once";
            way = "log";
            if (split) split.off();
            look();
            offer();
            update();
            keep();
            (small.hidden ? priceBox : logSmall).focus();
          });
          return b;
        }));
      const offer = () => {
        often.hidden = !usual.length || items.many() || Boolean(title.value.trim());
      };
      title.addEventListener("input", look);
      title.addEventListener("input", offer);
      // wanted, and not to be asked for yet (NOD-65); how it's typed so far
      // goes along
      const list = r || want ? null : el("button", { class: "link-btn", type: "button", id: "want-it" }, "add it to things you want");
      if (list) list.addEventListener("click", () => {
        const body = wantBody(title, priceBox, link, f.elements.why, every());
        if (!body) return undefined;
        return act(async () => {
          await api("POST", "/wants", body);
          keepDraft(null);
          say(`Added ${title.value.trim()}. Nothing is asked for.`);
          await go(BASE + "/wants", true);
        }, list);
      });
      // bought by now, which has a form of its own that begins with what is
      // typed here (NOD-91)
      const had = r ? null : nav(BASE + "/bought?draft=1", "record it", { class: "link-btn", id: "bought-it" });
      if (had) had.addEventListener("click", keep);
      f.append(editing && r.state === "todo" ? el("p", { class: "wait none", id: "edit-tell" }, `${p} said yes to it as it is, so a change asks ${p} to decide again.`) : "",
        editing && giftUntil(r) ? giftUntil(r) : "",
        often, items.box, titleField, before, priceField, pays, split ? split.node : "", wait, ways || "", month,
        list ? el("p", { class: "not-yet" }, "Not asking yet?", list) : "",
        had ? el("p", { class: "not-yet" }, "Already bought it?", had) : "",
        // not of something the partner has seen, or sees on my list
        (r ? gift.on() && !editing : !want) && me.partner ? gift.node : "", categories, full, small);
      priceBox.addEventListener("input", update);
      smallDay.addEventListener("input", update);
      lastDay.addEventListener("input", update);
      categories.addEventListener("change", update);
      pays.addEventListener("change", update);
      if (split) for (const on of ["input", "change"]) split.node.addEventListener(on, update);
      if (ways) ways.addEventListener("change", () => {
        way = picked(f, "approval");
        update();
      });
      gift.box.addEventListener("change", () => {
        arrange();
        update();
      });
      arrange();
      update();
      f.addEventListener("input", r ? () => unsaved(f) : keep);
      const draft = () => ({
        ...items.whole(),
        // an empty list says it's for one thing now, where an edit without any
        // would leave them as they were
        ...((r && most) || items.list().length ? { items: items.list() } : {}),
        price_cents: parseDollars(priceBox.value),
        every: every() || undefined,
        category: picked(f, "category"),
        why: why.value,
        replaces: brief() ? "" : f.elements.replaces.value,
        use: brief() ? "" : picked(f, "use"),
        checked: brief() ? "" : picked(f, "checked"),
        // a blank one takes off the day it had
        offer_ends: lastDay.value || (r ? "" : undefined),
        want: Number(want) || undefined,
        approval: isSmall() ? wayNow() : undefined,
        ...(split && !gift.on() ? split.sent() : {}),
      });
      const group = (name) => f.elements[name][0].closest("fieldset");
      // the first answer missing: what to say, and where it goes
      const missing = (d) => {
        const problem = items.missing();
        if (problem) return problem;
        if (!d.title.trim()) return ["Say what you want.", title];
        if (d.price_cents === null) return ["Type a price, like 32 or 31.99.", priceBox];
        if (!d.category) return ["Pick a category.", categories];
        return null;
      };
      f.addEventListener("submit", (e) => {
        e.preventDefault();
        // enter on a small price, with the questions hidden
        if (full.hidden) return logIt();
        const d = draft();
        const problem = missing(d) || gift.missing() || (shared() ? split.missing() : null) || (d.link === null ? ["Paste a web address, or leave the link blank.", link] : brief() ? null
          : !d.why.trim() ? ["Say why now.", why] : !d.use ? ["Say how often you'll use it.", group("use")]
            : !d.checked ? ["Say whether it could be used or borrowed.", group("checked")] : null);
        if (problem) return wrong(...problem);
        const send = f.querySelector("#ask-send");
        return act(async () => {
          const v = again ? await api("POST", `/requests/${r.id}/again`, { draft: gift.sent(d) })
            : await api("POST", editing ? `/requests/${r.id}/edit` : "/requests", gift.sent(d));
          if (!r) keepDraft(null);
          say(editing ? (r.state === "todo" && v.state !== "todo" ? `Saved. ${p} decides again.` : "Saved.")
            : v.state === "approved" ? `Approved. You have until ${dateText(v.approval_ends)} to ${v.every ? "start" : "buy"} it.` : v.state === "waiting" ? `Asked. ${p} can decide now.`
            : v.waits_for_no_buy ? "Asked. It waits until your no-buy is over." : "Asked. You'll sleep on it first.");
          await go(`${BASE}/r/${v.id}`, true);
        }, send);
      });
      const logIt = () => {
        const d = draft();
        const problem = missing(d);
        if (problem) return wrong(...problem);
        return act(async () => {
          await logSmallBuy({ title: d.title, price_cents: d.price_cents, category: d.category, on: earlier(smallDay), want: d.want });
          if (!r) keepDraft(null);
          await go(HOME, true);
        }, logSmall);
      };
      logSmall.addEventListener("click", logIt);
      return f;
    }

    /** Log a small buy, with a way back (NOD-20). */
    async function logSmallBuy(s) {
      const { id } = await api("POST", "/small-buys", s);
      say(`Logged ${s.title.trim()}.`, () => act(async () => {
        await api("POST", `/small-buys/${id}/remove`);
        if (s.want) await api("POST", `/wants/${s.want}/restore`);
        say("Not logged after all.");
        await render();
      }));
    }

    /** The form to record what I bought without asking (NOD-91), or a
     *  subscription I already have (NOD-92), which `title`, the page's, says.
     *  It starts from the fields in `start`, as the ask form keeps them. */
    function boughtForm(rr, start, heading, back) {
      const p = partnerName();
      const f = el("form", { class: "form", id: "bought-form", novalidate: true });
      const title = input({ name: "title", maxlength: "120", value: start.title });
      const priceBox = input({ name: "price", inputmode: "decimal", placeholder: "0", value: start.price });
      const pays = seg("How often is it paid?", "pays", Object.keys(PAYS), start.pays || "once");
      const on = input({ type: "date", name: "bought_on", value: dayValue(0), min: dayValue(-LOG_DAYS), max: dayValue(0) });
      const next = input({ type: "date", name: "next_on", min: dayValue(1), max: dayValue(365) });
      const link = input({ name: "link", inputmode: "url", maxlength: "2000", placeholder: "optional", value: start.link });
      const why = el("textarea", { name: "why", maxlength: "500", placeholder: "optional, like why it couldn't wait" });
      why.value = start.why || "";
      const titleField = field("What did you buy?", title);
      const priceField = field("What it cost", el("span", { class: "price-in" }, priceBox));
      const onField = field("Bought on", on);
      const nextField = field("Next payment", next, "what you paid before isn't counted");
      const linkField = field("Link", link);
      const whyField = field(`Anything to tell ${p}?`, why);
      const gift = giftFields(start);
      const tell = el("div", { class: "wait", id: "bought-tell", "aria-live": "polite" });
      const month = el("div", { id: "ask-month" });
      const save = el("button", { class: "btn yes", type: "submit" }, "save");
      const every = () => (gift.on() ? null : PAYS[picked(f, "pays")] || null);
      const isSmall = () => {
        const cents = parseDollars(priceBox.value);
        return cents !== null && !every() && cents <= rr.mine.ask_over_cents;
      };
      const categories = seg("Category", "category", rr.categories ? rr.categories.mine : CATEGORIES, start.category);
      // a no-buy counts what was bought in it (NOD-74)
      const inNoBuy = () => onNoBuy(rr.no_buy) && (on.value || dayValue(0)) >= rr.no_buy.first_on;
      const update = () => {
        const [cents, sub, small, secret] = [parseDollars(priceBox.value), every(), isSmall(), gift.on()];
        const counts = `It counts toward your spending${inNoBuy() ? ", and as bought in your no-buy" : ""}.`;
        heading.textContent = sub ? "A subscription you already have" : "Already bought";
        titleField.querySelector("span").textContent = sub ? "What is it?" : "What did you buy?";
        title.setAttribute("placeholder", sub ? "e.g. music streaming" : "e.g. mechanical keyboard");
        priceField.querySelector("span").textContent = sub ? `What it costs a ${sub}` : "What it cost";
        pays.hidden = secret;
        gift.arrange(small);
        gift.node.hidden = Boolean(sub);
        onField.hidden = Boolean(sub);
        nextField.hidden = !sub;
        // a small buy is logged without them
        linkField.hidden = small;
        whyField.hidden = small;
        whyField.querySelector("span").textContent = secret ? "Anything to add?" : `Anything to tell ${p}?`;
        why.setAttribute("placeholder", secret ? `optional, ${p} sees it with the rest` : "optional, like why it couldn't wait");
        save.hidden = small && secret;
        tell.className = small ? "wait small" : sub ? "wait none" : "wait";
        tell.replaceChildren(...(small ? [el("b", {}, `${dollars(rr.mine.ask_over_cents)} or under`), secret ? ` doesn't need asking, and ${p} sees small buys. Log it once you've given it.` : ` doesn't need asking. ${counts}`]
          : sub ? [el("b", {}, "No asking needed"), ` for one you already have. ${p} is told, and it counts from the next payment on.`]
            : [el("b", {}, `${p} is told`), ` that you bought ${secret ? "a gift" : "it"} without asking. ${counts}`]));
        save.textContent = small ? "log as a small buy" : sub ? "add it" : "save";
        month.replaceChildren(...[cents === null || sub || (small && secret) ? null : withThis("", ...countsOn(on.value, rr.allowance, rr.buys), cents)].filter(Boolean));
      };
      f.append(titleField, priceField, pays, onField, nextField, tell, month, start.want || !me.partner ? "" : gift.node, categories, linkField, whyField,
        el("div", { class: "form-actions" }, nav(back, "cancel", { class: "btn quiet" }), save));
      f.addEventListener("input", update);
      f.addEventListener("change", update);
      update();
      f.addEventListener("submit", (e) => {
        e.preventDefault();
        const [cents, sub, small] = [parseDollars(priceBox.value), every(), isSmall()];
        const url = cleanLink(link.value);
        const problem = !title.value.trim() ? [sub ? "Say what it is." : "Say what you bought.", title]
          : cents === null ? [sub ? "Type what it costs, like 15 or 15.99." : "Type what it cost, like 32 or 31.99.", priceBox]
            : sub && !next.value ? ["Pick the day of its next payment.", next]
              : small && gift.on() ? [`${p} sees small buys. Log it once you've given it.`, priceBox]
                : gift.missing() || (!picked(f, "category") ? ["Pick a category.", categories]
                  : url === null && !small ? ["Paste a web address, or leave the link blank.", link] : null);
        if (problem) return wrong(...problem);
        const want = Number(start.want) || undefined;
        const bought = { title: title.value, price_cents: cents, category: picked(f, "category"), want };
        return act(async () => {
          let to = HOME;
          if (small) {
            await logSmallBuy({ ...bought, on: earlier(on) });
          } else {
            const v = await api("POST", "/requests/record", gift.sent({ ...bought, link: url || undefined, why: why.value,
              ...(sub ? { every: sub, next_on: next.value } : { bought_on: earlier(on) }) }));
            say(sub ? `Added ${v.title}.` : `Saved. ${p} will be told.`, () => act(async () => {
              await api("POST", `/requests/${v.id}/not-bought`);
              if (want) await api("POST", `/wants/${want}/restore`);
              say("Removed.");
              await go(HOME, true);
            }));
            if (!sub) to = `${BASE}/r/${v.id}`;
          }
          if (start.kept) keepDraft(null);
          await go(to, true);
        }, save);
      });
      return f;
    }

    /** Something I bought without asking, or with `?every=month` a
     *  subscription I already have; with `?draft=1` it's what was typed in the
     *  ask form. */
    async function boughtPage(route) {
      const rr = await load("/rules");
      if (!rr) return undefined;
      const draft = route.params.get("draft") ? readDraft() : null;
      const every = route.params.get("every");
      const start = draft ? { ...draft, kept: true } : { pays: Object.keys(PAYS).find((k) => PAYS[k] && PAYS[k] === every) };
      const back = draft ? `${BASE}/ask${draft.want ? `?want=${encodeURIComponent(draft.want)}` : ""}` : every ? HOME : BASE + "/more";
      const heading = el("h1", { class: "lede" });
      const f = boughtForm(rr, start, heading, back);
      return show(nav(back, "back", { class: "back" }), heading, f);
    }

    /** A new ask: empty, for something I want, from what another app shared,
     *  from where a half-written one was left, or again from an earlier
     *  request. */
    async function askPage(route) {
      const rr = await load("/rules");
      if (!rr) return undefined;
      const id = route.params.get("again");
      if (id) {
        const r = await load(`/requests/${encodeURIComponent(id)}`);
        if (!r) return undefined;
        // not one to ask again, by now
        if (!r.mine || r.next_id) return go(`${BASE}/r/${r.id}`, true);
        const cents = Number(route.params.get("cents")) || null;
        return show(nav(`${BASE}/r/${r.id}`, "back", { class: "back" }),
          el("h1", { class: "lede" }, "Ask again"),
          going(r) ? el("p", { class: "resumed" }, `You keep ${r.title} at ${perText(r.renew_cents, r.every)} until this is approved and you start it.`) : null,
          askForm(rr, { r, again: true, cents }));
      }
      const want = route.params.get("want");
      if (want) {
        const d = await load("/wants");
        if (!d) return undefined;
        const w = d.wants.find((x) => String(x.id) === want);
        // asked for, or removed, by now
        if (!w) return go(BASE + "/wants", true);
        return show(nav(BASE + "/wants", "back", { class: "back" }), pageName("Ask"),
          askForm(rr, { start: { ...wantFields(w), why: w.note || "", want } }));
      }
      const shared = sharedAsk(route.params);
      // what both of us saved for begins as for both (NOD-98)
      const own = route.params.get("split");
      if (shared && own) Object.assign(shared, { payer: "both", own });
      const draft = shared ? null : readDraft();
      const over = el("button", { class: "link-btn", type: "button" }, "start over");
      over.addEventListener("click", () => {
        keepDraft(null);
        render();
      });
      return show(nav(HOME, "back", { class: "back" }), pageName("Ask"),
        draft ? el("p", { class: "resumed" }, "Picked up where you left off.", over) : null,
        askForm(rr, { start: shared || draft }));
    }

    // -----------------------------------------------------------------------
    // a request (NOD-14 to NOD-21, NOD-24, NOD-25, NOD-34)
    // -----------------------------------------------------------------------

    function stateText(r) {
      const p = r.mine ? partnerName() : "you";
      switch (r.state) {
        case "cooling":
          return `${r.waits_for_no_buy ? "no-buy" : "sleeping on it"}, ${untilText(r.decide_after)} left`;
        case "waiting":
          return `waiting on ${p}${checking(r) ? " to check" : ""}`;
        case "todo":
          return `yes, ${onceText(r)}`;
        case "parked":
          return `not now, back ${dateText(r.parked_until)}`;
        case "approved":
          return (r.approved_cents !== r.price_cents ? `approved up to ${perText(r.approved_cents, r.every)}` : "approved")
            + `, ${untilText(r.approval_ends)} left to ${r.every ? "start" : "buy"}`;
        case "bought":
          if (r.every) return r.cancelled_at ? endedMeta(r) : nextPaid(r);
          if (r.buyer_id) return `${boughtByMe(r) ? `you bought it for ${r.requester}` : `${r.buyer} bought it for ${r.mine ? "you" : r.requester}`}, ${dateText(r.bought_at)}`;
          return `bought ${r.unasked ? "without asking " : ""}for ${dollars(r.actual_cents)}, ${dateText(r.bought_at)}`;
        case "returned":
          return `returned ${dateText(r.ended_at)}, ${dollars(r.actual_cents)} back`;
        case "refused":
          return `${decidedBy(r) || p} said no, ${dateText(r.ended_at)}`;
        default:
          return endedMeta(r);
      }
    }

    /** A field's value as the history of edits says it. */
    function fieldText(field, value) {
      if (field === "price_cents") return dollars(value);
      if (field === "every") return Object.keys(PAYS).find((k) => PAYS[k] === (value || null));
      if (field === "title") return `"${value}"`;
      if (field === "offer_ends") return value ? dayText(value) : "none";
      if (field === "own_share") return value ? shareText(value) : "none";
      return field === "checked" ? CHECKED_TEXT[value] || value : value;
    }

    /** One line of `r`'s history: its text, and a quoted part if any. */
    function eventText(e, r) {
      const who = e.by_id === me.member.id ? "You" : e.by;
      const d = e.data || {};
      const withNote = (text) => [text, d.note || null];
      const toDos = ({ items, note }) => [items.join("\n"), note].filter(Boolean).join("\n\n");
      const hidden = d.hidden_until ? `, hidden until ${dayText(d.hidden_until)}` : "";
      switch (e.kind) {
        case "asked":
          return [`${who} asked${d.again_from ? " again" : ""} for ${perText(d.price_cents, d.every)}, ${d.own_share ? `split ${shareText(d.own_share)}, ` : ""}${d.no_buy_until ? `on a no-buy until ${dayText(d.no_buy_until)}` : d.wait_hours ? waitText(d.wait_hours) + " wait" : "no wait"}${hidden}`];
        case "edited": {
          const changes = d.changes || [];
          const parts = changes.map((c) => {
            const name = c.field === "price_cents" ? "the price" : FIELDS[c.field];
            if (!name || c.field === "gift" || LONG_FIELDS.includes(c.field)) return name || c.field;
            return `${name} from ${fieldText(c.field, c.from)} to ${fieldText(c.field, c.to)}`;
          });
          // the card has what a long one says now; here is what it said
          const was = changes.filter((c) => LONG_FIELDS.includes(c.field) && c.from && c.from.length).map((c) => (c.field === "items"
            ? `the items were: ${c.from.map((i) => i.title + (i.price_cents ? `, ${dollars(i.price_cents)}` : "")).join("; ")}`
            : `${FIELDS[c.field]} was: ${c.from}`));
          return [`${who} changed ${parts.join(", ") || "it"}`, was.join("\n") || null];
        }
        case "auto_approved":
          return [`Approved right away, as ${dollars(d.ask_over_cents)}${r.every ? " a year" : ""} or under needs no approval`];
        case "approved":
          // the yes of whoever wrote the list, which came by itself (NOD-79)
          if (d.todos_done) return [`${who === "You" ? "Your" : `${who}'s`} yes counts, now that it's done`];
          return withNote(`${who} said yes${d.up_to ? `, up to ${perText(d.amount_cents, r.every)}` : ""}${d.anyway ? ", done or not" : ""}`);
        case "todo":
          return [`${who} ${d.changed ? "changed what to do first" : "said yes, once this is done"}${d.check ? "" : ", without checking"}`, toDos(d)];
        case "done":
          return [`${who} marked this done`, d.what];
        case "undone":
          return [`${who} marked this not done after all`, d.what];
        case "not_done":
          return [`${who} said this isn't done yet`, toDos(d)];
        case "parked":
          return withNote(`${who} said not now, until ${dateText(d.until)}`);
        case "refused":
          return withNote(`${who} said no`);
        case "reopened":
          return [d.from === "approved" || d.from === "todo" ? `${who} took back the yes` : d.from === "refused" ? `${who} took back the no` : `${who} brought it back early`];
        case "nudged":
          return [`${who} sent a nudge`];
        case "skipped":
          return [`${who} skipped the wait`];
        case "ready":
          return ["Done sleeping on it"];
        case "back":
          return ["Back from later"];
        case "expired":
          return ["The approval ended"];
        case "ask_time":
          return [`${who} asked for more time`];
        case "give_time":
          return [`${who} gave it another ${daysText(d.days)}`];
        case "renewed":
          return [`Paid ${dollars(d.cents)} for ${dayText(d.on)}`];
        case "changed": {
          const parts = [d.price_cents !== d.from_cents ? `the price from ${dollars(d.from_cents)} to ${dollars(d.price_cents)}` : null,
            d.renews_on ? `the next payment to ${dayText(d.renews_on)}` : null];
          return [`${who} changed ${parts.filter(Boolean).join(", and ")}`];
        }
        case "kept":
          return [who === "You" ? "You're still using it" : `${who} is still using it`];
        case "cancelled":
          return [`${who} cancelled it${d.voided_cents ? `, and the last ${dollars(d.voided_cents)} wasn't charged` : ""}`];
        case "resumed":
          return [`${who} hadn't cancelled it after all`];
        case "replaced":
          return ["Ended, as the new one started"];
        case "bought":
          if (d.every) return [`${who} started it at ${perText(d.actual_cents, d.every)}${d.first_on ? `, first paid ${dayText(d.first_on)}` : ""}`];
          return [`${who} bought it for ${dollars(d.actual_cents)}${d.on ? ` on ${dayText(d.on)}` : ""}${d.return_by ? `, to return by ${dayText(d.return_by)}` : ""}`];
        case "recorded":
          if (d.every) return [`${who} added it, a subscription ${who === "You" ? "you" : "they"} already had, at ${perText(d.price_cents, d.every)}, next paid ${dayText(d.next_on)}`];
          return [`${who} bought it for ${dollars(d.price_cents)}${d.on ? ` on ${dayText(d.on)}` : ""}, without asking${hidden}`];
        case "gift_day":
          return [`${who} moved the day ${r.mine ? `${partnerName()} sees` : "you see"} what it is from ${dayText(d.from)} to ${dayText(d.until)}`];
        case "shown":
          return [e.by_id ? `${who} let ${r.mine ? partnerName() : "you"} see what it is` : `${r.mine ? partnerName() : "You"} can see what it is`];
        case "corrected":
          return [`${who} corrected ${[d.actual_cents ? `what it cost, from ${dollars(d.from_cents)} to ${dollars(d.actual_cents)}` : null,
            d.day ? `the day it was bought, from ${dayText(d.from_day)} to ${dayText(d.day)}` : null].filter(Boolean).join(", and ")}`];
        case "return_by":
          return [`${who} can return it until ${dayText(d.day)}`];
        case "keeping":
          return [who === "You" ? "You're keeping it" : `${who} is keeping it`];
        case "bought_for":
          return [`${who} bought it for ${r.mine ? "you" : r.requester}${d.on ? ` on ${dayText(d.on)}` : ""}, ${dollars(d.actual_cents)}`];
        case "not_bought":
          return [`${who} hadn't bought it after all`];
        case "returned":
          return [`${who} returned it, ${dollars(d.actual_cents)} back`];
        case "sent_back":
          return [`${who} sent it back at ${dollars(d.price_cents)}`];
        case "withdrawn":
          return [d.asked_again ? `${who} asked again` : `${who} withdrew it`];
        case "comment":
          return [who, d.text];
        case "worth":
          return [`${who} rated it ${d.rating} of 5`, d.note || null];
        case "unrated":
          return [`${who} took the rating back`];
        case "used":
          return [usedText(who, d.used) + expectedText(d.used, d.expected)];
        case "unsplit":
          return [`Not split anymore, as ${d.with} left`];
        case "unsaid":
          return [`${who} took back how often ${who === "You" ? "you" : "they"} use it`];
        default:
          return [e.kind.replace(/_/g, " ")];
      }
    }

    /** What happened to a request, with the app it was done through if an
     *  agent did it (NOD-67). */
    function historyList(r) {
      return el("ol", { class: "history" }, r.events.map((e) => {
        const [text, quote] = eventText(e, r);
        return el("li", { class: e.kind === "comment" ? "comment" : null }, text, quote ? el("q", {}, quote) : null,
          el("span", { class: "when" }, whenText(e.at) + (e.agent ? `, through ${e.agent}` : "")));
      }));
    }

    /** Put the form to change my request `r` where its card is (NOD-15). */
    async function editForm(r, wrap) {
      const rr = await load("/rules");
      if (!rr) return;
      // a form, not a card: without the card's shadow
      wrap.className = "";
      wrap.replaceChildren(askForm(rr, { r }));
      if (win.scrollTo) win.scrollTo(0, 0);
    }

    function requestActions(r, wrap, reload) {
      const out = el("div", { class: "choices" });
      const extras = el("div", { class: "actions" });
      const post = (path, body, button, msg) => act(async () => {
        const v = await api("POST", `/requests/${r.id}/${path}`, body);
        say(typeof msg === "function" ? msg(v) : msg);
        return reload();
      }, button);
      const button = (text, cls, fn) => {
        const b = el("button", { class: "btn " + (cls || ""), type: "button" }, text);
        b.addEventListener("click", () => fn(b));
        return b;
      };
      const withdraw = button("withdraw", "no", (b) => {
        if (win.confirm && !win.confirm("Withdraw this request? It can't be undone, but you can ask again.")) return undefined;
        return post("withdraw", {}, b, toward(r) ? `Withdrawn. ${toward(r)}.` : "Withdrawn.");
      });
      const again = nav(`${BASE}/ask?again=${r.id}`, "ask again", { class: "btn" });
      const notBought = (b) => {
        if (!r.unasked) return post("not-bought", {}, b, r.every ? "Not started after all." : "Not bought after all.");
        // it was never asked for, so nothing is left of it
        if (win.confirm && !win.confirm(`Remove ${r.title}? It goes as if you never added it.`)) return undefined;
        return act(async () => {
          await api("POST", `/requests/${r.id}/not-bought`);
          say(`Removed ${r.title}.`);
          await go(HOME, true);
        }, b);
      };
      // on a partner's request, where I stand if I buy it for them (NOD-59)
      const mine = { allowance: r.my_allowance, buys: r.my_buys };
      let buy = null;
      // whoever paid for it can take it back (NOD-46, NOD-59)
      let returning = null;
      let fixing = null;
      let showing = null;
      // open one of these, or close it, with the others closed
      const swap = (drawer) => {
        for (const d of [returning, fixing, showing]) if (d) d.hidden = d !== drawer || !d.hidden;
      };
      const boughtActions = () => {
        const by = returnDay(r);
        if (r.return_due && by) {
          out.append(el("p", { class: "ask-still" }, `${lastDayText(r)} Keeping it?`), button("yes, keep it", "yes wide", (b) => keepIt(r, b)));
        }
        extras.append(button("I returned it", "small", (b) => returnIt(r, b)));
        // absent from a server a deploy hasn't reached yet
        if (r.return_by !== undefined) {
          const day = input({ type: "date", min: dayValue(1), max: dayValue(365), value: by, "aria-label": "Last day to return it" });
          const save = button("save", "yes grow", (b) => {
            if (!day.value) return wrong("Pick the last day to return it.", day);
            return post("return-by", { return_by: day.value }, b, `Saved. The last day to return it is ${dayText(day.value)}.`);
          });
          returning = el("div", { class: "drawer", hidden: true, "data-drawer": "return_by" },
            el("p", { class: "tell" }, "The last day to return it. nod asks 3 days before whether you're keeping it."),
            el("div", { class: "row" }, day, save), by && !r.return_due ? button("I'm keeping it", "quiet", (b) => keepIt(r, b)) : null);
          extras.append(button(by ? "change the return day" : "set a return day", "small", () => swap(returning)));
        }
        // what it cost and when, put right by the one who paid (NOD-89)
        const cost = input({ inputmode: "decimal", value: priceInput(r.actual_cents) });
        const on = boughtDay(r);
        const fix = button("save", "yes", (b) => {
          const cents = parseDollars(cost.value);
          if (cents === null) return wrong("Type what it cost, like 32 or 31.99.", cost);
          const same = cents === r.actual_cents && (!on || !on.value || on.value === dayAt(Date.parse(r.bought_at)));
          return post("correct", { actual_cents: cents, bought_on: (on && on.value) || undefined }, b,
            same ? "Nothing changed." : me.partner ? `Saved. ${partnerName()} will be told.` : "Saved.");
        });
        onEnter(cost, fix);
        fixing = el("div", { class: "drawer", hidden: true, "data-drawer": "correct" },
          field("What it cost", el("span", { class: "price-in" }, cost), wholeHint(r)), on ? field("Bought on", on) : null, fix);
        extras.append(button(on ? "correct cost or day" : "correct the cost", "small", () => swap(fixing)));
        if (now() - Date.parse(r.ended_at) < UNBUY_MS) extras.append(button("not bought after all", "small quiet", notBought));
      };
      if (r.mine) {
        if (EDITABLE.includes(r.state)) {
          out.append(button("edit", "", (b) => act(() => editForm(r, wrap), b)), withdraw);
          if (canNudge(r)) extras.append(button(`nudge ${partnerName()}`, "small", (b) => post("nudge", {}, b, `Nudged ${partnerName()}.`)));
          // it comes back by itself, so this is for asking sooner
          if (r.state === "parked") extras.append(nav(`${BASE}/ask?again=${r.id}`, "ask again", { class: "btn small" }));
        } else if (r.state === "approved") {
          const amount = input({ inputmode: "decimal", value: priceInput(r.approved_cents) });
          const problem = el("p", { class: "hint", hidden: true, id: "slack-problem" });
          const costHint = "Type what it cost, like 32 or 31.99.";
          // without a yes of theirs to go back to, it's asked for instead (NOD-96)
          const sendBack = r.auto_approved ? nav("", `ask ${partnerName()} at the new price`, { class: "btn dusk" }) : button("send it back", "dusk", (b) => {
            const cents = parseDollars(amount.value);
            if (cents === null) return wrong(costHint, amount);
            return post("send-back", { price_cents: cents }, b, `Sent back at ${dollars(cents)}.`);
          });
          sendBack.hidden = true;
          // the refusal was about the amount as it was
          amount.addEventListener("input", () => {
            problem.hidden = true;
            sendBack.hidden = true;
          });
          const save = button("save", "yes", (b) => {
            const cents = parseDollars(amount.value);
            if (cents === null) return wrong(costHint, amount);
            return act(async () => {
              try {
                await api("POST", `/requests/${r.id}/bought`, { actual_cents: cents, ...(first && first.value ? { first_on: first.value } : {}),
                  bought_on: earlier(on), ...(back && back.value ? { return_by: back.value } : {}) });
              } catch (e) {
                if (e.code !== "over_slack") throw e;
                problem.textContent = e.message;
                problem.hidden = false;
                sendBack.hidden = false;
                if (r.auto_approved) sendBack.setAttribute("href", `${BASE}/ask?again=${r.id}&cents=${cents}`);
                return undefined;
              }
              say(r.every ? "Started." : "Bought.", () => notBought());
              return reload();
            }, b);
          });
          onEnter(amount, save);
          // a free trial is paid for later (NOD-55)
          const first = r.every ? input({ type: "date", name: "first_on", min: dayValue(1), max: dayValue(365) }) : null;
          // a purchase may be of days ago, and returnable for a while (NOD-61)
          const on = r.every ? null : boughtDay(r);
          const back = r.every ? null : input({ type: "date", name: "return_by", min: dayValue(1), max: dayValue(365) });
          const drawer = el("div", { class: "drawer", hidden: true, "data-drawer": "bought" },
            field(r.every ? `What it costs a ${r.every}` : "What it cost", el("span", { class: "price-in" }, amount), wholeHint(r)),
            first ? field("First payment, if it isn't today", first, "say, when a free trial ends") : null,
            on ? field("Bought on", on) : null,
            back ? field("Last day to return it", back, "optional; nod asks 3 days before whether you're keeping it") : null,
            problem, sendBack, save);
          // the way to the shop comes first, and is the green one
          const bought = button(boughtLabel(r), hasShop(r) ? "" : "yes", () => {
            drawer.hidden = !drawer.hidden;
            if (!drawer.hidden) amount.focus();
          });
          out.append(bought, withdraw, drawer);
        } else if (r.state === "bought" && r.every) {
          subActions(r, out, extras, button, post);
          if (now() - Date.parse(r.ended_at) < UNBUY_MS) extras.append(button(r.unasked ? "I don't have it after all" : "not started after all", "small quiet", notBought));
        } else if (r.state === "bought") {
          if (boughtByMe(r)) boughtActions();
        } else if (["refused", "withdrawn", "expired"].includes(r.state) && !r.next_id) {
          out.append(again);
        }
        if (r.hidden_until) {
          const p = partnerName();
          const day = input({ type: "date", min: dayValue(1), max: dayValue(365), value: r.hidden_until, "aria-label": `Day ${p} sees what it is` });
          const save = button("save", "yes grow", (b) => {
            if (!day.value) return wrong(`Pick the day ${p} sees what it is.`, day);
            return post("hidden", { until: day.value }, b, `Saved. ${p} sees what it is on ${dayText(day.value)}.`);
          });
          const reveal = button(`let ${p} see it now`, "quiet", (b) => {
            if (win.confirm && !win.confirm(`Let ${p} see what it is now? It can't be hidden again.`)) return undefined;
            return post("hidden", { until: "" }, b, `${p} can see what it is now.`);
          });
          showing = el("div", { class: "drawer", hidden: true, "data-drawer": "hidden" },
            el("p", { class: "tell" }, `The day ${p} sees what it is. Pick one after you've given it.`), el("div", { class: "row" }, day, save), reveal);
          extras.append(button(`change when ${p} sees it`, "small", () => swap(showing)));
        }
        // more time to buy (NOD-52)
        if (r.can_ask_time && me.partner) extras.append(button("ask for more time", "small", (b) => post("ask-time", {}, b, `Asked ${partnerName()} for more time.`)));
      } else if (r.state === "waiting") {
        return decisionControls(r, wrap, reload, mine);
      } else if (r.state === "cooling") {
        out.append(...coolingControls(r, wrap, reload, mine));
      } else if (r.state === "bought" && boughtByMe(r)) {
        boughtActions();
      } else if (["approved", "todo", "parked", "refused"].includes(r.state) && !r.next_id) {
        if (r.state === "todo") {
          const change = onceDrawer(r, (body, b) => post("decide", body, b, "Saved."));
          const anyway = button("yes anyway", "yes", (b) => decider(r, wrap, reload)({ decision: "yes", anyway: true, ...shown(r) }, b, "nodding", (v) => approvedText(r, v)));
          out.append(anyway, button("edit the list", "", () => {
            change.hidden = !change.hidden;
          }), change);
        }
        if (r.state !== "refused") buy = buyForControls(r, wrap, reload, mine, true);
        const label = { approved: "take back your yes", todo: "take back your yes", parked: "decide now", refused: "take back your no" }[r.state];
        // what taking it back does to the one who asked
        const told = { approved: "is told to hold off on buying it", todo: "is told there's nothing to do for it for now" }[r.state];
        // what needed no approval has no yes to take back (NOD-96)
        if (!r.auto_approved) extras.append(button(label, "small", (b) => {
          if (told && win.confirm && !win.confirm(`Take back your yes? ${r.requester} ${told}.`)) return undefined;
          return reopen(r.id, b);
        }));
      }
      if (r.can_give_time) {
        extras.prepend(button("give more time", r.time_asked ? "small yes" : "small", (b) => post("give-time", {}, b,
          (v) => `${r.requester} has until ${dateText(v.approval_ends)} to buy it.`)));
      }
      if (!r.mine && GIFTABLE.includes(r.state) && !r.next_id && !r.hidden_until) {
        extras.append(giftButton(r, reload));
      }
      if (buy) {
        extras.prepend(buy.open);
        buy.open.addEventListener("click", () => {
          buy.drawer.hidden = !buy.drawer.hidden;
        });
      }
      if (extras.childNodes.length) out.append(extras);
      if (buy) out.append(buy.drawer);
      if (returning) out.append(returning);
      if (fixing) out.append(fixing);
      if (showing) out.append(showing);
      return out.childNodes.length ? out : null;
    }

    /** What I can do with a subscription of mine (NOD-55 to NOD-57). */
    function subActions(r, out, extras, button, post) {
      if (!going(r)) {
        if (r.can_resume) extras.append(button("not cancelled after all", "small", (b) => post("resume", {}, b, `${r.title} is back.`)));
        return;
      }
      const drawers = [];
      const toggle = (drawer) => () => {
        for (const d of drawers) d.hidden = d !== drawer || !d.hidden;
      };
      if (r.check_due) out.append(el("p", { class: "ask-still" }, "Still using it?"), button("yes, keep it", "yes wide", (b) => post("keep", {}, b, `Keeping ${r.title}.`)));

      const amount = input({ inputmode: "decimal", value: priceInput(r.renew_cents) });
      const day = input({ type: "date", min: dayValue(1), max: dayValue(365), value: r.renews_on });
      const problem = el("p", { class: "hint", hidden: true, id: "slack-problem" });
      const askNew = nav("", "ask at the new price", { class: "btn dusk", hidden: true });
      amount.addEventListener("input", () => {
        problem.hidden = true;
        askNew.hidden = true;
      });
      const save = button("save", "yes", (b) => {
        const cents = parseDollars(amount.value);
        if (cents === null) return wrong("Type what it costs, like 15 or 15.99.", amount);
        return act(async () => {
          try {
            await api("POST", `/requests/${r.id}/change`, { price_cents: cents, renews_on: day.value || null });
          } catch (e) {
            if (e.code !== "over_slack") throw e;
            problem.textContent = e.message;
            problem.hidden = false;
            askNew.hidden = Boolean(r.next_id);
            askNew.setAttribute("href", `${BASE}/ask?again=${r.id}&cents=${cents}`);
            return undefined;
          }
          say("Saved.");
          return render();
        }, b);
      });
      onEnter(amount, save);
      const change = el("div", { class: "drawer", hidden: true, "data-drawer": "change" },
        field(`What it costs a ${r.every}`, el("span", { class: "price-in" }, amount), wholeHint(r)), field("Next payment", day), problem, askNew, save);

      // nod counts a renewal when it's due, charged or not
      const last = r.renewed && now() - Date.parse(r.renewed.at) < UNCHARGED_MS ? r.renewed : null;
      const uncharged = last ? el("input", { type: "checkbox", id: "not-charged" }) : null;
      const send = button("take it off my list", "no", (b) => cancelSub(r, last ? { not_charged: uncharged.checked } : {}, b));
      const cancel = el("div", { class: "drawer", hidden: true, "data-drawer": "cancel" },
        el("p", { class: "tell" }, "Cancel it where you pay for it first. This only stops nod counting it."),
        last ? el("label", { class: "check" }, uncharged, `the ${dollars(last.cents)} for ${dateText(last.at)} wasn't charged`) : null, send);
      drawers.push(change, cancel);
      out.append(button("change", "quiet", toggle(change)), button("I cancelled it", "no", toggle(cancel)), change, cancel);
      if (!r.next_id) extras.append(nav(`${BASE}/ask?again=${r.id}`, "ask for another plan", { class: "btn small" }));
    }

    /** Marks a partner's request as a gift, or something they want, which is
     *  at `path` (NOD-25). */
    function giftButton(r, after, path = `/requests/${r.id}`) {
      const b = el("button", { class: "btn small gift", type: "button", "aria-pressed": String(Boolean(r.gift)) },
        r.gift ? "got it as a gift" : "mark as a gift");
      b.addEventListener("click", () => act(async () => {
        await api("POST", `${path}/gift`, { gift: !r.gift });
        say(r.gift ? "Unmarked." : `Marked. ${partnerName()} won't see this.`);
        await after();
      }, b));
      return b;
    }

    async function requestPage(route) {
      const r = await load(`/requests/${route.id}`);
      if (!r) return undefined;
      doc.title = `${r.title} - ${NAME}`;
      clearNotes(`${BASE}/r/${r.id}`);
      setCount(r.to_decide);
      const reload = () => render();
      const open = ["cooling", "waiting", "todo"].includes(r.state);
      const wrap = el("div", { class: "card-wrap" });
      const chain = [
        r.prior_id ? nav(`${BASE}/r/${r.prior_id}`, "the earlier ask") : null,
        r.next_id ? nav(`${BASE}/r/${r.next_id}`, "asked again") : null,
      ].filter(Boolean);
      const rate = () => el("div", { class: "money" }, el("p", {}, "Worth it?"), worthPicker(r, true, (body) => {
        say(body.dismiss ? "Skipped." : "Saved.");
        return reload();
      }));
      // an answer can change: things break, or grow on people
      const rateAgain = (label) => {
        if (!r.mine || r.state !== "bought") return null;
        const b = el("button", { class: "link-btn", type: "button" }, label);
        b.addEventListener("click", () => b.closest(".worth-line").replaceWith(rate()));
        return b;
      };
      // a gift isn't rated by whoever gave it (NOD-94)
      const worth = r.hidden_until ? null : r.worth_rating ? el("div", { class: "worth-line" },
        el("p", { class: "sub" }, `Worth it: ${r.worth_rating} of 5`, r.worth_note ? `. ${r.worth_note}` : ""), rateAgain("rate it again"))
        : r.mine && r.state === "bought" && r.worth_dismissed ? el("div", { class: "worth-line" }, rateAgain("rate it after all"))
          : r.mine && r.state === "bought" && now() - Date.parse(r.bought_at) >= WORTH_DAYS * DAY ? rate() : null;
      // how often it's used, once it's been a while (NOD-97)
      const sayUse = () => el("div", { class: "money" }, el("p", {}, `You said you'd use it ${r.use}. How often do you?`), usePicker(r, (body) => {
        say(body.dismiss ? "Skipped." : "Saved.");
        return reload();
      }));
      const canSay = r.mine && r.state === "bought" && !r.every && r.use && !r.hidden_until;
      const sayAgain = (label) => {
        if (!canSay) return null;
        const b = el("button", { class: "link-btn", type: "button" }, label);
        b.addEventListener("click", () => b.closest(".worth-line").replaceWith(sayUse()));
        return b;
      };
      const used = r.used && r.state === "bought" ? el("div", { class: "worth-line" },
        el("p", { class: "sub" }, `${r.used === "never" ? "Never used" : `Used ${r.used}`}${expectedText(r.used, r.use)}.`,
          r.use_cents === null ? "" : ` About ${dollars(r.use_cents)} a use.`), sayAgain("change it"))
        : canSay && r.used_dismissed ? el("div", { class: "worth-line" }, sayAgain("say how often you use it"))
          // absent from a server a deploy hasn't reached yet
          : canSay && r.used !== undefined && now() - Date.parse(r.bought_at) >= USE_DAYS * DAY ? sayUse() : null;
      wrap.append(el("article", { class: "card " + look(r) },
        el("span", { class: "state " + look(r) }, stateText(r)),
        bigPrice(currentCents(r), r.every),
        el("h1", { class: "name" }, r.title),
        sub(r, r.mine ? null : r.requester),
        splitLine(r),
        giftUntil(r),
        offerLine(r),
        currentCents(r) === r.price_cents ? null : el("p", { class: "sub" }, `asked for ${perText(r.price_cents, r.every)}`),
        r.every && r.state === "bought" ? el("p", { class: "sub" }, `${r.unasked ? `${r.mine ? "you" : "they"} already had it, ` : ""}${r.paid_cents ? dollars(r.paid_cents) : "nothing"} paid since ${dateText(r.bought_at)}`) : null,
        open || r.state === "approved" ? insteadOf(r) : null,
        // said where it's decided on, or bought (NOD-74)
        (open || r.state === "approved") && onNoBuy(r.no_buy)
          ? el("p", { class: "sub" }, `${r.mine ? "You're" : `${r.requester} is`} on a `, nav(BASE + "/no-buy", "no-buy"), ` until ${dayText(r.no_buy.last_on)}.`) : null,
        returnDay(r) ? el("p", { class: "sub" }, `can be returned until ${dayText(r.return_by)}`) : null,
        r.time_asked && (r.state === "approved" || r.state === "expired")
          ? el("p", { class: "sub" }, `${r.mine ? "You" : r.requester} asked for more time to buy it.`) : null,
        open || r.state === "approved" ? giftLine(r, reload) : null,
        shopLink(r),
        itemsPart(r),
        todosPart(r, reload),
        answers(r),
        chain.length ? el("p", { class: "sub chain" }, chain.flatMap((a, i) => (i ? [", ", a] : [a]))) : null,
        open ? standings(r, r.allowance, r.buys, { allowance: r.my_allowance, buys: r.my_buys }) : null,
        open ? towardLine(r) : null,
        worth,
        used,
        requestActions(r, wrap, reload)));
      const text = lines({ id: "comment", maxlength: "1000", placeholder: r.mine && r.hidden_until ? `add a comment, which ${partnerName()} sees now` : "add a comment", "aria-label": "Comment" });
      const send = el("button", { class: "btn small", type: "submit" }, "send");
      onEnter(text, send);
      // still there after deciding, or looking at another page
      text.value = typed.get(r.id) || "";
      text.addEventListener("input", () => typed.set(r.id, text.value));
      const reply = el("form", { class: "reply" }, text, send);
      reply.addEventListener("submit", (e) => {
        e.preventDefault();
        if (!text.value.trim()) return undefined;
        return act(async () => {
          await api("POST", `/requests/${r.id}/comment`, { text: text.value });
          typed.delete(r.id);
          await reload();
        }, send);
      });
      const back = !r.mine && (open || ["approved", "parked", "refused", "expired"].includes(r.state) || r.buyer_id) ? BASE + "/decide" : HOME;
      // from the home page's "I bought it", straight to what it cost; once
      // only, so a page drawn again stays as it is
      let cost = null;
      if (route.params.has("bought")) {
        win.history.replaceState(entry(), "", `${BASE}/r/${r.id}`);
        const drawer = wrap.querySelector('[data-drawer="bought"]');
        if (drawer) {
          drawer.hidden = false;
          cost = drawer.querySelector("input");
        }
      }
      show(nav(back, "back", { class: "back" }), wrap,
        el("section", { class: "group" }, el("h2", {}, "History"), historyList(r), reply));
      if (cost) cost.focus();
      // and from its "edit", to the form
      if (route.params.has("edit")) {
        win.history.replaceState(entry(), "", `${BASE}/r/${r.id}`);
        shownAt = win.location.pathname;
        if (r.mine && EDITABLE.includes(r.state)) await act(() => editForm(r, wrap));
      }
      return undefined;
    }

    // -----------------------------------------------------------------------
    // settings (NOD-10, NOD-11, NOD-12, NOD-35)
    // -----------------------------------------------------------------------

    function waitSelect(hours) {
      const opts = WAITS.includes(hours) ? WAITS : [...WAITS, hours].sort((a, b) => a - b);
      return el("select", { "aria-label": "Wait" }, opts.map((h) => el("option", { value: String(h), selected: h === hours }, waitText(h))));
    }

    function rulesForm(rules) {
      const p = partnerName();
      const askOver = amountInput({ name: "ask_over", "aria-label": "Ask over" }, rules.ask_over_cents);
      const body = el("tbody", {});
      const addTier = (t) => {
        const floor = amountInput({ class: "floor", "aria-label": "From" }, t.floor_cents);
        const rm = el("button", { class: "link-btn", type: "button", "aria-label": "Remove this wait" }, "remove");
        const row = el("tr", {}, el("td", {}, "$ ", floor), el("td", {}, waitSelect(t.wait_hours)), el("td", {}, rm));
        rm.addEventListener("click", () => {
          row.remove();
          unsaved(f);
        });
        body.append(row);
      };
      rules.tiers.forEach(addTier);
      const add = el("button", { class: "btn small quiet", type: "button" }, "add a wait");
      add.addEventListener("click", () => {
        const floors = [...body.querySelectorAll(".floor")].map((i) => parseDollars(i.value) || 0);
        addTier({ floor_cents: floors.length ? Math.max(...floors) * 2 : 5000, wait_hours: 24 });
        unsaved(f);
      });
      const allowance = amountInput({ name: "allowance", placeholder: "off", "aria-label": "Monthly allowance" }, rules.allowance_cents);
      const limit = rules.buy_limit;
      const buys = input({ name: "buys", inputmode: "numeric", placeholder: "off", "aria-label": "Purchase limit", value: limit ? String(limit.count) : "" });
      const period = el("select", { name: "period", "aria-label": "Purchase limit period" },
        PERIODS.map((x) => el("option", { value: x, selected: x === (limit ? limit.period : "month") }, "a " + x)));
      const slack = input({ name: "slack", inputmode: "numeric", value: String(rules.slack_pct), "aria-label": "Can go over by" });
      const days = APPROVAL_DAYS.includes(rules.approval_days) ? APPROVAL_DAYS : [...APPROVAL_DAYS, rules.approval_days].sort((a, b) => a - b);
      const approval = el("select", { name: "approval", "aria-label": "A yes lasts" },
        days.map((d) => el("option", { value: String(d), selected: d === rules.approval_days }, daysText(d))));
      const save = el("button", { class: "btn yes", type: "submit" }, "save");
      const f = el("form", { id: "rules-form" }, el("div", { class: "panel" },
        el("div", { class: "setting" }, el("span", { class: "k" }, "Ask over", el("small", {}, "what costs this or less needs no asking")),
          el("span", { class: "price-in" }, askOver)),
        el("div", { class: "setting block" }, el("span", { class: "k" }, "Cooling off", el("small", {}, "how long a request waits before you can say yes; what costs less than the first amount doesn't wait")),
          el("table", { class: "tiers" }, el("thead", {}, el("tr", {}, el("th", { scope: "col" }, "from"), el("th", { scope: "col" }, "waits"), el("td", {}))), body), add),
        el("div", { class: "setting" }, el("span", { class: "k" }, "Monthly allowance", el("small", {}, "blank for none")),
          el("span", { class: "price-in" }, allowance)),
        el("div", { class: "setting" }, el("span", { class: "k" }, "Purchase limit", el("small", {}, "blank for none; small buys count")),
          el("span", { class: "limit" }, buys, period)),
        el("div", { class: "setting" }, el("span", { class: "k" }, "Can go over by", el("small", {}, "for when it costs more than you said yes to")), el("span", { class: "pct-in" }, slack)),
        el("div", { class: "setting" }, el("span", { class: "k" }, "A yes lasts", el("small", {}, "how long there is to buy it")), approval)),
        el("div", { class: "form-actions" }, save));
      f.addEventListener("input", () => unsaved(f));
      f.addEventListener("submit", (e) => {
        e.preventDefault();
        // zero asks for everything
        const ask = parseDollars(askOver.value, 0);
        if (ask === null) return wrong("Type an ask-over amount, like 10.", askOver);
        const tiers = [];
        for (const row of body.querySelectorAll("tr")) {
          const from = row.querySelector(".floor");
          const floor = parseDollars(from.value);
          if (floor === null) return wrong("Each wait needs an amount, like 50.", from);
          tiers.push({ floor_cents: floor, wait_hours: Number(row.querySelector("select").value) });
        }
        let allow = null;
        if (allowance.value.trim()) {
          allow = parseDollars(allowance.value);
          if (allow === null) return wrong("Type an allowance, like 200, or leave it blank.", allowance);
        }
        const most = buys.value.trim();
        if (most && !/^0*[1-9]\d*$/.test(most)) return wrong("Type a purchase limit, like 3, or leave it blank.", buys);
        if (!/^\d+$/.test(slack.value.trim())) return wrong("Type how far it can go over as a whole percent, like 10.", slack);
        return act(async () => {
          const v = await api("POST", "/rules", { ask_over_cents: ask, tiers, allowance_cents: allow,
            buy_limit: most ? { count: Number(most), period: period.value } : null, slack_pct: Number(slack.value), approval_days: Number(approval.value) });
          say(v.changes.length ? `Saved. ${p} will be told.` : "Nothing changed.");
          await render();
        }, save);
      });
      return f;
    }

    function readonlyRules(rules) {
      const row = (k, v) => el("div", { class: "setting" }, el("span", { class: "k" }, k), el("span", { class: "v" }, v));
      return el("div", { class: "panel readonly", id: "my-rules" },
        row("Ask over", dollars(rules.ask_over_cents)),
        row("Cooling off", rules.tiers.length ? rules.tiers.map((t) => el("div", {}, `${waitText(t.wait_hours)} from ${dollars(t.floor_cents)}`)) : "no wait"),
        row("Monthly allowance", rules.allowance_cents === null ? "none" : dollars(rules.allowance_cents)),
        row("Purchase limit", rules.buy_limit ? `${rules.buy_limit.count} a ${rules.buy_limit.period}` : "none"),
        row("Can go over by", rules.slack_pct + "%"),
        row("A yes lasts", daysText(rules.approval_days)));
    }

    /** Whose purchases are sorted into what, for either of us to change
     *  (NOD-85). `lists` is mine and the partner's. */
    function categoriesGroup(lists) {
      const p = partnerName();
      const one = (who, names) => {
        const rows = el("div", { class: "rows" });
        let kept = [];
        const row = (was) => {
          const name = input({ maxlength: "30", value: was, "aria-label": "Category" });
          const rm = el("button", { class: "link-btn", type: "button", "aria-label": was ? `Remove ${was}` : "Remove" }, "remove");
          const it = { was, name, node: el("div", { class: "row" }, name, rm) };
          rm.addEventListener("click", () => {
            kept = kept.filter((o) => o !== it);
            it.node.remove();
            add.hidden = false;
            unsaved(f);
            add.focus();
          });
          kept.push(it);
          rows.append(it.node);
          return name;
        };
        const add = el("button", { class: "btn small quiet", type: "button", hidden: names.length >= MAX_CATEGORIES }, "add category");
        add.addEventListener("click", () => {
          const name = row(null);
          add.hidden = kept.length >= MAX_CATEGORIES;
          unsaved(f);
          name.focus();
        });
        names.forEach((was) => row(was));
        const save = el("button", { class: "btn yes", type: "submit" }, "save");
        const f = el("form", { novalidate: true }, rows, add,
          el("p", { class: "hint" }, "A new name goes on what was bought before too. What was in a removed one stays in it."),
          el("div", { class: "form-actions" }, save));
        const box = el("details", { class: "setting block", "data-who": who },
          el("summary", {}, el("span", { class: "k" }, who === "mine" ? "Mine" : `${p}'s`, el("small", {}, names.join(", ")))), f);
        f.addEventListener("input", () => unsaved(f));
        f.addEventListener("submit", (e) => {
          e.preventDefault();
          const blank = kept.find((i) => i.was && !i.name.value.trim());
          if (blank) return wrong("Name it, or remove it.", blank.name);
          const change = { who: who === "mine" ? "me" : "partner",
            add: kept.filter((i) => !i.was && i.name.value.trim()).map((i) => i.name.value.trim()),
            remove: names.filter((n) => !kept.some((i) => i.was === n)),
            rename: kept.filter((i) => i.was && i.name.value.trim() !== i.was).map((i) => ({ from: i.was, to: i.name.value.trim() })) };
          return act(async () => {
            const v = await api("POST", "/categories", change);
            const changed = change.add.length + change.remove.length + change.rename.length > 0;
            say(!changed ? "Nothing changed." : who === "mine" ? "Saved." : `Saved. ${p} will be told.`);
            // only this list, as rules above it may be half changed
            const fresh = one(who, v.categories[who]);
            box.replaceWith(fresh);
            fresh.querySelector("summary").focus();
          }, save);
        });
        return box;
      };
      return el("section", { class: "group folds", id: "categories" }, el("h2", {}, "Categories", el("small", {}, "either of you can change these")),
        el("div", { class: "panel" }, one("mine", lists.mine), one("partner", lists.partner)));
    }

    // -----------------------------------------------------------------------
    // notifications on this device (NOD-26)
    // -----------------------------------------------------------------------

    function pushSupported() {
      return Boolean(win.navigator.serviceWorker && win.PushManager && win.Notification);
    }

    /** The service worker's registration, once it is active. */
    async function registration() {
      await win.navigator.serviceWorker.register(BASE + "/sw.js", { scope: HOME });
      return win.navigator.serviceWorker.ready;
    }

    async function currentSubscription() {
      const reg = await win.navigator.serviceWorker.getRegistration(HOME);
      return reg ? reg.pushManager.getSubscription() : null;
    }

    /** Subscribe with the server's key and tell the server, replacing any
     *  subscription made with an older key. */
    async function subscribeWith(reg, key) {
      const old = await reg.pushManager.getSubscription();
      if (old) await old.unsubscribe();
      const sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(key, win.atob) });
      try {
        await api("POST", "/push/subscribe", { endpoint: sub.endpoint });
      } catch (e) {
        await sub.unsubscribe();
        throw e;
      }
    }

    /** Register the worker, and tell the server this device's subscription
     *  again: a new session (a password change, say) drops the old one. A
     *  subscription made with a key the server no longer has can't be pushed
     *  to, so it is made again with the current one. */
    async function syncPush() {
      if (!pushSupported()) return;
      try {
        const reg = await registration();
        if (win.Notification.permission !== "granted") return;
        const sub = await reg.pushManager.getSubscription();
        if (!sub) return;
        const { key } = await api("GET", "/push/key");
        if (sameKey(sub, keyBytes(key, win.atob))) await api("POST", "/push/subscribe", { endpoint: sub.endpoint });
        else await subscribeWith(reg, key);
      } catch (e) {
        // the settings page shows where notifications stand
      }
    }

    /** Whether this is an iPhone or iPad showing nod in its browser, where
     *  only a page opened from the Home Screen gets notifications. */
    function needsHomeScreen() {
      const { userAgent, maxTouchPoints, standalone } = win.navigator;
      const a = userAgent || "";
      // an iPad says it's a Mac
      return !standalone && (/iPhone|iPad|iPod/.test(a) || (/Mac OS/.test(a) && maxTouchPoints > 1));
    }

    /** Where notifications stand on this device. */
    async function pushStatus() {
      if (!pushSupported()) return needsHomeScreen() ? "home-screen" : "unsupported";
      if (win.Notification.permission === "denied") return "blocked";
      try {
        return (await currentSubscription()) ? "on" : "off";
      } catch (e) {
        return "off";
      }
    }

    /** Ask the browser for notifications, then draw where they stand. */
    async function turnOnPush(redraw) {
      const permission = await win.Notification.requestPermission();
      if (permission !== "granted") {
        say("The browser said no, so notifications stay off.");
        return redraw();
      }
      const { key } = await api("GET", "/push/key");
      await subscribeWith(await registration(), key);
      say("Notifications are on for this device.");
      return redraw();
    }

    /** Draw the row again on its own, so rules being edited above it stay. */
    async function redrawPush() {
      const status = await pushStatus();
      const row = $("push");
      if (row) row.replaceWith(pushRow(status));
    }

    async function turnOffPush() {
      const sub = await currentSubscription();
      if (sub) {
        await api("POST", "/push/unsubscribe", { endpoint: sub.endpoint });
        await sub.unsubscribe();
      }
      say("Notifications are off for this device.");
      return redrawPush();
    }

    function pushRow(status) {
      const notes = {
        unsupported: "this browser can't get them",
        "home-screen": HOME_SCREEN,
        blocked: "blocked for this site in the browser's settings",
        on: "on for this device",
        off: "hear of requests, answers, comments, and purchases here",
      };
      const b = status === "on" || status === "off"
        ? el("button", { class: "btn small", type: "button", id: "push-btn" }, status === "on" ? "turn off" : "turn on") : null;
      if (b) b.addEventListener("click", () => act(status === "on" ? turnOffPush : () => turnOnPush(redrawPush), b));
      return setting("Notifications", notes[status], b, { id: "push" });
    }

    /** What I'm notified of and the hours it waits in, on every device and
     *  in every household I'm in (NOD-51, NOD-88). */
    function hearingGroup(hearing) {
      const fold = (id, title, about, body) => el("details", { class: "setting block", id },
        el("summary", {}, el("span", { class: "k" }, title, el("small", {}, about))), body);
      const topicsAbout = (muted) => {
        const off = TOPICS.filter(([key]) => muted.includes(key)).map((t) => t[3]);
        return !off.length ? "everything" : off.length === TOPICS.length ? "only what's about your account" : "all but " + listText(off);
      };
      const topics = fold("topics", "What you get", topicsAbout(hearing.muted), el("div", {},
        TOPICS.map(([key, name, about]) => {
          const box = el("input", { type: "checkbox", checked: !hearing.muted.includes(key), "data-topic": key });
          box.addEventListener("change", async () => {
            const on = box.checked;
            const v = await act(() => api("POST", "/hearing/topic", { topic: key, on }), box);
            if (v) topics.querySelector("summary small").textContent = topicsAbout(v.muted);
            else box.checked = !on;
            box.focus();
          });
          return el("label", { class: "check" }, box, el("span", { class: "k" }, name, el("small", {}, about)));
        }),
        el("p", { class: "hint" }, "You always hear about your account, who joins or leaves, and what an agent does for you.")));
      const quietFold = (quiet) => {
        const from = input({ type: "time", name: "from", value: (quiet || QUIET).from });
        const to = input({ type: "time", name: "to", value: (quiet || QUIET).to });
        const save = el("button", { class: "btn yes", type: "submit" }, quiet ? "save" : "turn on");
        const off = quiet ? el("button", { class: "btn", type: "button" }, "turn off") : null;
        const here = deviceTz();
        const f = el("form", { novalidate: true }, el("div", { class: "pair" }, field("From", from), field("Until", to)),
          el("p", { class: "hint" }, "What comes up in these hours is sent when they end, what your partner does included."),
          quiet && quiet.tz !== here
            ? el("p", { class: "hint", id: "quiet-tz" }, `These are times in ${zoneName(quiet.tz)}. Save to have them in ${zoneName(here)}, where this device is.`) : null,
          el("div", { class: "form-actions" }, off, save));
        const box = fold("quiet", "Quiet hours", quiet ? `${clockText(quiet.from)} to ${clockText(quiet.to)}` : "off", f);
        const set = (times, button) => act(async () => {
          const v = await api("POST", "/hearing/quiet", times);
          say(v.quiet ? `Quiet from ${clockText(v.quiet.from)} to ${clockText(v.quiet.to)}.` : "Quiet hours are off.");
          // only this, as rules above it may be half changed
          const fresh = quietFold(v.quiet);
          box.replaceWith(fresh);
          fresh.querySelector("summary").focus();
        }, button);
        if (off) off.addEventListener("click", () => set({}, off));
        f.addEventListener("input", () => unsaved(f));
        f.addEventListener("submit", (e) => {
          e.preventDefault();
          const blank = [from, to].find((i) => !i.value);
          if (blank) return wrong("Pick a time.", blank);
          if (from.value === to.value) return wrong("Pick an end that isn't the start.", to);
          return set({ from: from.value, to: to.value, tz: here }, save);
        });
        return box;
      };
      return el("section", { class: "group folds", id: "hearing" }, el("h2", {}, "Notifications", el("small", {}, "on all your devices")),
        el("div", { class: "panel" }, topics, quietFold(hearing.quiet)));
    }

    async function settingsPage() {
      const turn = seq;
      // the rules wait for the partner; the rest of the page doesn't
      const rr = me.partner ? await load("/rules") : null;
      if (me.partner && !rr) return undefined;
      let hearing = null;
      try {
        hearing = await load("/hearing");
      } catch (e) {
        // absent from a server a deploy hasn't reached yet
        if (e.status !== 404) throw e;
      }
      const push = await pushStatus();
      if (turn !== seq) return undefined;
      if (rr) keep(RULES_KEY);
      const p = me.partner ? partnerName() : null;
      const here = deviceTz();
      const useHere = el("button", { class: "btn small", type: "button", id: "tz-btn" }, `use ${zoneName(here)}`);
      useHere.addEventListener("click", () => act(async () => {
        // drawing the page again would lose rules being edited
        if (!leaving()) return;
        await api("POST", "/household/tz", { tz: here });
        me = null;
        say(`Time zone set to ${zoneName(here)}.`);
        await render();
      }, useHere));
      return show(pageTop("Settings"),
        rr ? [
          el("section", { class: "group first" }, el("h2", {}, `Rules for ${p}`, el("small", {}, "you set these")), rulesForm(rr.partner)),
          el("section", { class: "group" }, el("h2", {}, "My rules", el("small", {}, `${p} sets these`)),
            readonlyRules(rr.mine),
            rr.changes.length ? el("ul", { class: "changes" }, rr.changes.map((c) => el("li", {}, `${dateText(c.at)}, ${c.by}: ${c.what}`))) : null),
          // absent from a server a deploy hasn't reached yet
          rr.categories ? categoriesGroup(rr.categories) : null,
        ] : el("section", { class: "group first" }, el("h2", {}, "Rules"),
          el("p", {}, "Once your partner joins, you set each other's rules here. ", nav(HOME, "Invite your partner"))),
        hearing ? hearingGroup(hearing) : null,
        el("section", { class: "group" }, el("h2", {}, "This device"), el("div", { class: "panel" }, installRow(), pushRow(push))),
        el("section", { class: "group" }, el("h2", {}, "Household"), el("div", { class: "panel" },
          el("div", { class: "setting" }, el("span", { class: "k" }, "Time zone", el("small", {}, "sets months and dates for both of you")),
            el("span", { id: "tz" }, zoneName(me.tz))),
          here !== me.tz ? el("div", { class: "setting" }, el("span", { class: "k" }, "This device is in", el("small", {}, zoneName(here))), useHere) : null)),
        el("nav", { class: "links" }, nav(BASE + "/account", "account and devices")));
    }

    // -----------------------------------------------------------------------
    // account (NOD-9, NOD-38, NOD-68)
    // -----------------------------------------------------------------------

    /** The apps that act for me, and the address that connects one. */
    function agentsGroup(agents, url) {
      const rows = agents.map((g) => {
        const end = el("button", { class: "btn small quiet", type: "button" }, "disconnect");
        end.addEventListener("click", () => act(async () => {
          await api("POST", "/account/disconnect-agent", { id: g.id });
          say(`Disconnected ${g.name}.`);
          await render();
        }, end));
        // each acts in one household
        const where = homes.length > 1 && g.here !== undefined ? (g.with ? `with ${g.with}, ` : "without a partner, ") : "";
        return el("div", { class: "setting" }, el("span", { class: "k" }, g.name, el("small", {}, where + "used " + sinceText(g.last_used))), end);
      });
      return el("section", { class: "group", id: "agents" }, el("h2", {}, "Agents", el("small", {}, "apps that use nod for you")),
        rows.length ? el("div", { class: "panel" }, rows) : null,
        linkBox(url, "The address of nod's MCP server. Add it to Claude, ChatGPT, or Gemini, and it can ask, decide, and mark things bought for you.",
          { copy: true }),
        el("nav", { class: "links" }, nav(BASE + "/agents", "how to connect one")));
    }

    /** How to connect an agent and what it can do, for anyone, signed in or
     *  not (NOD-70). The steps are the ones Claude, OpenAI, and Google give:
     *  claude.com/docs/connectors/custom/remote-mcp,
     *  help.openai.com/en/articles/12584461, and
     *  support.google.com/gemini/answer/17209137. */
    function guidePage() {
      const url = win.location.origin + BASE + "/mcp";
      const b = (text) => el("b", {}, text);
      const code = (text) => el("code", {}, text);
      const out = (href, text) => el("a", { href, target: "_blank", rel: "noopener noreferrer" }, text);
      const list = (tag, items) => el(tag, {}, items.map((i) => el("li", {}, i)));
      const part = (title, ...kids) => el("section", { class: "group" }, el("h2", {}, title), kids);
      return show(me ? nav(BASE + "/account", "back", { class: "back" }) : null, el("div", { class: "guide" },
        el("h1", { class: "lede" }, "Connect an agent"),
        el("p", {}, "An agent is an app, like Claude or Gemini, that uses nod for you. It can find something and ask for it, say what's waiting, or note what you bought. You and your partner each connect your own."),
        part("The address of nod", linkBox(url, "The app asks for it, as below.", { copy: true })),
        part("Claude", list("ol", [
          ["In a browser, open ", out("https://claude.ai/customize/connectors", "Claude's connectors"), ". Press ", b("+ Add"), ", then ", b("Add custom connector"), "."],
          ["Paste the address, press ", b("Continue"), ", then ", b("Add"), "."],
          ["Press ", b("Connect"), " if nod doesn't open by itself. Check that it says you go back to ", b("claude.ai"), ", and allow it."],
          ["Ask it something in a new chat. If it doesn't use nod, turn nod on under ", b("+"), ", then ", b("Connectors"), "."],
        ]), el("p", { class: "hint" }, "A free Claude account can have one custom connector.")),
        part("ChatGPT", list("ol", [
          ["In a browser, open ", out("https://chatgpt.com/plugins", "ChatGPT's plugins"), ". Press ", b("+"), ", then ", b("Add custom MCP server"), "."],
          ["Name it nod, and paste the address under ", b("Connection"), ". It signs in with OAuth, if it asks how."],
          ["Tick ", b("I understand and want to continue"), " and press ", b("Create as a plugin"), "."],
          ["Check that nod says you go back to ", b("chatgpt.com"), ", and allow it."],
          ["In a chat on the web, type ", b("@"), " and pick nod."],
        ]), el("p", { class: "hint" }, "OpenAI has this for Business, Enterprise, and Edu workspaces. In a Business one, an admin or the owner adds it.")),
        part("Gemini", list("ol", [
          ["In a browser, not the phone app, open ", out("https://gemini.google.com", "Gemini"), ". Go to ", b("Settings"), ", then ", b("Connected Apps"), ", which may be under ", b("Personal Intelligence"), "."],
          ["Under ", b("Custom apps"), ", press ", b("Add a custom app"), ". Paste the address and press ", b("Next"), "."],
          ["nod calls it ", b("Google"), ". Check that it says you go back to ", b("oauth-redirect.googleusercontent.com"), ", and allow it."],
          ["In a chat, on your phone too, type ", b("@"), " and pick nod."],
        ]), el("p", { class: "hint" }, "No custom apps there? Google has them for adults in the US, in English, with a personal account and History turned on.")),
        part("Claude Code", list("ol", [
          ["Run this in a terminal:", code(`claude mcp add --transport http nod ${url}`)],
          ["Then this, and allow it in the browser:", code("claude mcp login nod")],
        ])),
        part("Another app", el("p", {}, "One on your own computer, like Codex, can connect if it works with remote MCP servers that you sign in to. Give it the address above. Of the ones on the web, nod only knows Claude, ChatGPT, and Gemini, so others can't connect yet.")),
        part("What to say to it", el("ul", { class: "says" }, [
          "What's waiting in nod?",
          "Find a desk lamp under $60 and ask for it in nod. The old one flickers.",
          "Say yes to the headphones, once the old ones are sold.",
          "I bought the lamp, for $52.",
        ].map((t) => el("li", {}, el("q", {}, t))))),
        part("What it can do", list("ul", [
          "See what you and your partner ask for, buy, and want, with your rules and spending.",
          "Ask for things, change or withdraw what you asked for, and comment.",
          "Have something that costs too little to need approval approved right away, or ask your partner all the same.",
          "Ask for something for both of you, and split what it costs.",
          "Ask for a gift for your partner, who sees only the price until a day you pick.",
          "Decide on what your partner asks for, with things to do first if you like, or skip its wait.",
          "Mark what you had to do first as done.",
          "Mark things bought, not bought, or returned, correct what they cost or when you bought them, say whether they were worth it and how often you use them, and look after your subscriptions.",
          "Note what you bought without asking, or a subscription you already have.",
          "Log and change small buys, and keep your list of things you want and what you're saving for, alone or together.",
          "Change your partner's rules, or what either of you sorts purchases into, and set a no-buy or end your partner's.",
          "Look through your history, your stats, and each payment behind them, and find and mark gift ideas.",
          "Set your quiet hours, and what you're notified of.",
        ]), el("p", {}, "It can't approve what needs your partner's yes, change your own rules, or touch your account. It doesn't buy anything: it only tells nod what you did."),
        el("p", {}, "It's told to keep gifts and what you alone are saving for from your partner. Check what it writes before it comments for you."),
        el("p", {}, "If you're in more than one household, it acts in the one you pick when you allow it, and sees nothing of the others.")),
        part("Keeping an eye on it", list("ul", [
          "What it does is done as you. Your partner hears of it as usual, and the request's history names the app.",
          "You always get a notification when an app is connected, and when one acts on what your partner asked for, changes their rules or categories, sets or ends a no-buy, sets, changes, or removes your shared goal, or changes what you're notified of.",
          ["Let it check with you before it changes anything, as Gemini always does. In Claude, pick ", b("Allow always"), " only for what looks things up, and turn nod off for Research, which doesn't check with you."],
          "What it reads in nod, your partner's requests included, goes to the company behind the app.",
          "Only allow an app if you just added nod to it yourself.",
          ["Disconnect one on ", me ? nav(BASE + "/account", "your account page") : "your account page", ". A new password disconnects them all, and one you don't use for 90 days is disconnected by itself."],
        ])),
        part("If it doesn't work", list("ul", [
          [b("The app can't find nod."), ` Check that the address ends in ${BASE}/mcp.`],
          [b("nod doesn't know the app."), " Remove nod from the app and add it again."],
          [b("It worked before."), " It was disconnected. Connect nod again in the app."],
        ])),
        me ? null : el("nav", { class: "links" }, nav(BASE + "/sign-in", "sign in to nod"), aboutLink("what nod is"))));
    }

    /** The button `opener`, whose id begins with `name`, and `form`, which
     *  takes its place once it's pressed. */
    function folded(name, opener, form) {
      const open = el("button", { class: "btn small", type: "button", id: name + "-btn" }, opener);
      const button = el("p", {}, open);
      form.hidden = true;
      open.addEventListener("click", () => {
        button.hidden = true;
        form.hidden = false;
        form.querySelector("input").focus();
      });
      return [button, form];
    }

    /** The button `opener`, which asks for the password, under the words
     *  `about` if there are any, and then does `send` with it from the button
     *  `sender`. Their ids begin with `name`. */
    function withPassword(name, opener, sender, send, about) {
      const password = input({ name: "password", type: "password", autocomplete: "current-password", required: true });
      const form = el("form", { class: "form", id: name + "-form" }, about ? el("p", {}, about) : null, field("Your password", password),
        el("div", { class: "form-actions" }, sender));
      form.addEventListener("submit", (e) => {
        e.preventDefault();
        act(() => send(password.value), sender);
      });
      return folded(name, opener, form);
    }

    /** Make a recovery code, given the password; `has` says there is one it
     *  would replace (NOD-75). */
    function recoveryGroup(has) {
      return el("section", { class: "group", id: "recovery" }, el("h2", {}, "Recovery code"),
        el("p", {}, has ? "You have one. It sets a new password if you forget yours. Making another replaces it."
          : `It sets a new password if you forget yours${me.partner ? `, without needing ${partnerName()}` : ""}.`),
        withPassword("recovery", has ? "make a new one" : "make a recovery code", el("button", { class: "btn", type: "submit" }, "make a code"), async (password) => {
          const v = await api("POST", "/account/recovery", { password });
          codePage(v.recovery_code, () => render(), has);
        }));
    }

    /** The email address that signs me in and that codes to set a password go
     *  to: `address`, and one that is `pending` until the code sent there is
     *  typed in. `on` is whether the server sends email (NOD-81, NOD-95). */
    function emailGroup({ address, pending, on }) {
      const form = (id, ...kids) => el("form", { class: "form", id }, kids);
      const send = (f, fn) => f.addEventListener("submit", (e) => {
        e.preventDefault();
        act(fn, f.querySelector("[type=submit]"));
      });
      const button = (text) => el("div", { class: "form-actions" }, el("button", { class: "btn", type: "submit" }, text));
      const parts = [];
      if (pending && on) {
        const code = input({ name: "code", maxlength: "20", autocapitalize: "none", spellcheck: "false", autocomplete: "one-time-code", required: true });
        const confirm = form("email-confirm-form", el("p", {}, `nod sent a code to ${pending}. If it doesn't come, look in spam.`),
          field("Code", code, CODE_HINT), button("confirm address"));
        send(confirm, async () => {
          await api("POST", "/account/email/confirm", { code: code.value });
          await render();
          say("Address confirmed.");
        });
        parts.push(confirm);
      }
      if (on) {
        const to = input({ name: "address", type: "email", maxlength: "254", autocomplete: "email", required: true });
        const password = input({ name: "password", type: "password", autocomplete: "current-password", required: true });
        const add = form("email-form", field("Email address", to), field("Your password", password), button("send a code"));
        send(add, async () => {
          await api("POST", "/account/email", { address: to.value, password: password.value });
          await render();
          say("Code sent.");
        });
        parts.push(folded("email", address || pending ? "use another address" : "add an address", add));
      }
      if (address) {
        parts.push(withPassword("email-remove", "remove it", el("button", { class: "btn no", type: "submit" }, "remove the address"), async (password) => {
          await api("POST", "/account/email/remove", { password });
          await render();
          say("Address removed.");
        }, `After this, you sign in with your username, ${me.member.username}.`));
      }
      return el("section", { class: "group", id: "email" }, el("h2", {}, "Email"),
        el("p", {}, address ? `You can sign in with ${address}, and nod can send a code there if you forget your password.`
          : "Optional. You can sign in with it, and nod can send a code there if you forget your password."),
        el("p", { class: "hint" }, "It's used for that and to tell you when your password or address changes. Your partner doesn't see it."),
        parts);
    }

    /** What nod has about them, as files to keep (NOD-78). */
    function dataGroup() {
      const file = (ext, name, about) => el("div", { class: "setting" }, el("span", { class: "k" }, name, el("small", {}, about)),
        el("a", { class: "btn small", href: `${API}/export.${ext}${homes.length > 1 ? `?member=${me.member.id}` : ""}`, download: true, "aria-label": `download ${name.toLowerCase()}` }, "download"));
      return el("section", { class: "group", id: "data" }, el("h2", {}, "Your data", homes.length > 1 ? el("small", {}, "in this household") : null), el("div", { class: "panel" },
        file("csv", "What you paid", "each purchase, for a spreadsheet (csv)"),
        file("json", "Everything", "what you asked for and all that was said about it, small buys, wants, and rules (json)")));
    }

    /** The households I'm in, to switch to or add to (NOD-86). `password` is
     *  whether that takes it, and `most` how many there can be. */
    function homesGroup(password, most) {
      const rows = homes.map((h) => {
        const here = h.member.id === me.member.id;
        const go = here ? el("span", { class: "hint" }, "this one") : el("button", { class: "btn small", type: "button", "aria-label": `switch to the one ${withWhom(h)}` }, "switch");
        if (!here) go.addEventListener("click", () => switchTo(h.member.id, go));
        const text = homeName(h);
        return el("div", { class: "setting" }, el("span", { class: "k" }, text[0].toUpperCase() + text.slice(1), el("small", {}, `as ${h.member.name}`)), go);
      });
      const form = el("form", { class: "form", id: "another-form" }, anotherFields(password), submitButton("start it"));
      form.addEventListener("submit", (e) => {
        e.preventDefault();
        act(async () => enter(await api("POST", "/household/another", { ...anotherValues(form), tz: deviceTz() })), form.querySelector("[type=submit]"));
      });
      return el("section", { class: "group", id: "households" }, el("h2", {}, "Households"), el("div", { class: "panel" }, rows),
        el("p", {}, rows.length > 1 ? "Each is separate, and the people in one can't see that you're in another."
          : "You can share nod with someone else too, in a household of its own. Start one and invite them, or open their invite here. Each is separate, and the people in one can't see that you're in another."),
        rows.length < most ? folded("another", "start another household", form) : el("p", { class: "hint" }, `You can be in ${most} at most.`));
    }

    /** Whether my partner can make a link that sets my password (NOD-38), in
     *  one household; in several nobody can. */
    function ownResetGroup(allowed, password) {
      const p = me.partner && me.partner.name;
      if (homes.length < 2 && !p) return null;
      const send = async (allow, given) => {
        await api("POST", "/account/partner-links", { allow, password: given });
        await render();
        say(allow ? `${p} can make you a link again.` : `${p} can't make you a link anymore.`);
      };
      let button = null;
      if (homes.length < 2 && allowed) {
        const b = el("button", { class: "btn small", type: "button", id: "links-btn" }, "turn these links off");
        b.addEventListener("click", () => act(() => send(false), b));
        button = el("p", {}, b);
      } else if (homes.length < 2 && password) {
        button = withPassword("links", "turn these links on", el("button", { class: "btn", type: "submit" }, "turn them on"), (given) => send(true, given));
      } else if (homes.length < 2) {
        const b = el("button", { class: "btn small", type: "button", id: "links-btn" }, "turn these links on");
        b.addEventListener("click", () => act(() => send(true), b));
        button = el("p", {}, b);
      }
      return el("section", { class: "group", id: "own-reset" }, el("h2", {}, "If you forget yours"),
        el("p", {}, homes.length > 1 ? "You're in several households, so nobody else can make a link that sets your password: it would open all of them. Keep a recovery code."
          : allowed ? `${p} can make a link that sets a new password for you, and you're told when they do.`
            : `${p} can't make a link that sets a new password for you. Keep a recovery code.`), button);
    }

    /** Leave one of my households, given the password. The account stays
     *  (NOD-86). */
    function leaveThisGroup() {
      const p = me.partner ? me.partner.name : null;
      const here = withWhom(me);
      return el("section", { class: "group", id: "leave" }, el("h2", {}, "Leave this household"),
        el("p", {}, `This is the one ${here}. Leaving deletes everything you asked for, logged, or want in it. `,
          p ? `${p} is told, keeps what they asked for with what you said on it, and can invite someone else. ` : "",
          "Your account and what is in your other households stay. To delete your account, leave each of them."),
        el("p", {}, "It can't be undone, so download what you want to keep first. ", aboutLink("What nod keeps", "#keeps")),
        withPassword("leave", "leave this household", el("button", { class: "btn no", type: "submit" }, "leave it for good"), async (password) => {
          await api("POST", "/account/leave", { password });
          keepDraft(null);
          showAs(null);
          me = null;
          await go(HOME, true);
          say(`You left the household ${here}.`);
        }));
    }

    /** Leave nod, given the password: what goes with the account, and what
     *  the partner keeps (NOD-76). */
    function leaveGroup() {
      const p = me.partner ? me.partner.name : null;
      return el("section", { class: "group", id: "leave" }, el("h2", {}, "Delete your account"),
        el("p", {}, p ? `This deletes your account and everything you asked for, logged, or want. ${p} is told, keeps what they asked for with what you said on it, and can invite someone else.`
          : "You're the only one here, so this deletes your household and everything in it."),
        el("p", {}, "It can't be undone, so download what you want to keep first. ", aboutLink("What nod keeps", "#keeps")),
        withPassword("leave", "delete my account", el("button", { class: "btn no", type: "submit" }, "delete it for good"), async (password) => {
          await api("POST", "/account/leave", { password });
          // nothing of theirs stays on the device either
          clearNotes();
          keepDraft(null);
          typed.clear();
          showAs(null);
          me = null;
          pushSynced = false;
          setCount(0);
          await go(HOME, true);
          say("Your account is deleted.");
        }));
    }

    async function accountPage() {
      const a = await load("/account");
      if (!a) return undefined;
      if (a.households) {
        homes = a.households;
        homesMenu(true);
      }
      // absent from a server a deploy hasn't reached yet
      const agents = a.agents || [];
      const name = input({ name: "name", maxlength: "40", value: a.member.name, "aria-label": "Name" });
      const nameForm = el("form", { class: "field name-form", id: "name-form" }, name, el("button", { class: "btn", type: "submit" }, "save"));
      nameForm.addEventListener("submit", (e) => {
        e.preventDefault();
        act(async () => {
          const v = await api("POST", "/account/name", { name: name.value });
          me = null;
          say(`You're ${v.name}.`);
          await render();
        }, nameForm.querySelector("button"));
      });
      const pw = el("form", { class: "form", id: "password-form" },
        field("Current password", input({ name: "current", type: "password", autocomplete: "current-password", required: true })),
        field("New password", input({ name: "new", type: "password", minlength: "8", autocomplete: "new-password", required: true }), PASSWORD_HINT),
        el("div", { class: "form-actions" }, el("button", { class: "btn", type: "submit" }, "save new password")));
      pw.addEventListener("submit", (e) => {
        e.preventDefault();
        act(async () => {
          const v = await api("POST", "/account/password", values(pw, ["current", "new"]));
          // the new session has no push subscription until it's sent again
          pushSynced = false;
          if (v.recovery_code) codePage(v.recovery_code, () => render(), true);
          else await render();
          say(`Password changed. Other devices are signed out${agents.length ? ", and agents disconnected" : ""}.`);
        }, pw.querySelector("[type=submit]"));
      });
      const devices = el("div", { class: "panel", id: "devices" }, a.devices.map((d) => {
        const end = d.current ? el("span", { class: "hint" }, "this device") : el("button", { class: "btn small quiet", type: "button" }, "sign out");
        if (!d.current) end.addEventListener("click", () => act(async () => {
          await api("POST", "/account/sign-out-device", { id: d.id });
          say("Signed out.");
          await render();
        }, end));
        return el("div", { class: "setting" }, el("span", { class: "k" }, deviceName(d.agent), el("small", {}, "used " + sinceText(d.last_used))), end);
      }));
      const others = el("button", { class: "btn small quiet", type: "button", hidden: a.devices.length < 2 }, "sign out everywhere else");
      others.addEventListener("click", () => act(async () => {
        const v = await api("POST", "/account/sign-out-others");
        say(v.ended === 1 ? "Signed out 1 device." : `Signed out ${v.ended} devices.`);
        await render();
      }, others));
      const signOut = el("button", { class: "btn small no", type: "button", id: "sign-out" }, "sign out");
      signOut.addEventListener("click", () => act(async () => {
        await endSession();
        setCount(0);
        await go(HOME, true);
      }, signOut));
      const resetOut = el("div", {});
      const makeReset = async (password) => {
        const v = await api("POST", "/reset", { password });
        resetOut.replaceChildren(linkBox(v.url, `It sets a new password for ${a.partner.name} and works once, for ${v.hours} hours. ${a.partner.name} is told that you made it.`));
      };
      const resetText = a.partner ? `make a reset link for ${a.partner.name}` : null;
      let reset = null;
      if (a.partner && a.partner_resets === false) {
        reset = el("p", {}, `${a.partner.name} turned off links from you. Their recovery code sets a new password, or a code by email if they added an address.`);
      } else if (a.partner && a.password) {
        reset = withPassword("reset", resetText, el("button", { class: "btn", type: "submit" }, "make the link"), makeReset);
      } else if (a.partner) {
        const button = el("button", { class: "btn small", type: "button", id: "reset-btn" }, resetText);
        button.addEventListener("click", () => act(() => makeReset(), button));
        reset = el("p", {}, button);
      }
      return show(pageTop("Account"),
        el("div", { class: "panel" }, el("div", { class: "setting" }, el("span", { class: "k" }, `Signed in as ${a.member.username}`), signOut)),
        el("section", { class: "group" }, el("h2", {}, "Name", homes.length > 1 ? el("small", {}, "in this household") : null), nameForm),
        // absent from a server a deploy hasn't reached yet
        a.households ? homesGroup(a.password, a.max_households) : null,
        el("section", { class: "group" }, el("h2", {}, "Password"), folded("password", "change password", pw)),
        // absent from a server a deploy hasn't reached yet
        a.recovery === undefined ? null : recoveryGroup(a.recovery),
        // null too where email is off
        a.email ? emailGroup(a.email) : null,
        a.resets === undefined ? null : ownResetGroup(a.resets, a.password),
        reset ? el("section", { class: "group" }, el("h2", {}, `${a.partner.name} forgot their password?`), reset, resetOut) : null,
        el("section", { class: "group" }, el("h2", {}, "Devices"), devices, el("p", {}, others)),
        a.agent_url ? agentsGroup(agents, a.agent_url) : null,
        dataGroup(),
        // absent from a server a deploy hasn't reached yet
        a.former === undefined ? null : homes.length > 1 ? leaveThisGroup() : leaveGroup());
    }

    // -----------------------------------------------------------------------
    // history, stats, gift ideas (NOD-23, NOD-25, NOD-36)
    // -----------------------------------------------------------------------

    function endedMeta(r) {
      const day = dateText(r.state === "bought" ? r.bought_at : r.ended_at);
      switch (r.state) {
        case "bought":
          if (r.every) return r.cancelled_at ? `cancelled ${dateText(r.cancelled_at)}` : `${r.unasked ? "added" : "started"} ${day}`;
          return `bought ${r.buyer_id ? `by ${boughtByMe(r) ? "you" : r.buyer} ` : ""}${day}${r.unasked ? ", without asking" : r.auto_approved ? ", needed no approval" : ""}`;
        case "returned":
          return `returned ${day}`;
        case "refused":
          return `no, ${day}`;
        case "withdrawn":
          return `withdrawn ${day}`;
        default:
          return `approval ended ${day}`;
      }
    }

    /** What ended, found by its title or how it ended, with older ones a tap
     *  away. What's looked for and how far back are in the address, so coming
     *  back to it finds the same (NOD-63). */
    async function historyPage(route) {
      const who = route.params.get("who") === "partner" ? "partner" : "me";
      const outcome = route.params.get("outcome");
      let want = { q: (route.params.get("q") || "").trim(), rows: parseInt(route.params.get("rows"), 10) || HISTORY_ROWS,
        outcome: OUTCOMES.some(([key]) => key === outcome) ? outcome : "" };
      const query = (of) => new URLSearchParams(Object.entries({ who: of, q: want.q, outcome: want.outcome,
        rows: want.rows > HISTORY_ROWS ? String(want.rows) : "" }).filter(([, v]) => v)).toString();
      const path = (of) => {
        const s = query(of === "partner" ? of : "");
        return BASE + "/history" + (s ? "?" + s : "");
      };
      const d = await load(`/history?${query(who)}`);
      if (!d) return undefined;
      const p = partnerName();
      const tabs = ["me", "partner"].map((of) => nav(path(of), of === "me" ? "mine" : `${p}'s`, { class: "tab", "aria-current": who === of ? "page" : null }));
      const switcher = el("nav", { class: "tabs sub-tabs", "aria-label": "Whose history" }, tabs);
      const found = el("div", {});
      // only the results are drawn again, so the keyboard stays open
      const page = seq;
      let looking = 0;
      const lookFor = (change, button) => act(async () => {
        // left while it was being typed
        if (page !== seq) return;
        looking++;
        const mine = looking;
        const was = want;
        want = { ...want, ...change };
        let more;
        try {
          more = await load(`/history?${query(who)}`);
        } catch (e) {
          // so it can be tried again
          if (mine === looking) {
            want = was;
            kind.value = was.outcome;
          }
          throw e;
        }
        if (!more || mine !== looking) return;
        win.history.replaceState(entry(), "", path(who));
        shownAt = win.location.pathname + win.location.search;
        tabs[0].setAttribute("href", path("me"));
        tabs[1].setAttribute("href", path("partner"));
        found.replaceChildren(...results(more));
      }, button);
      const older = () => {
        const b = el("button", { class: "btn small quiet", type: "button" }, "show older");
        b.addEventListener("click", () => lookFor({ rows: want.rows + HISTORY_ROWS }, b));
        return el("p", { class: "center older" }, b);
      };
      const results = (h) => historyLists(h, who, want, older);
      found.append(...results(d));

      const kind = el("select", { "aria-label": "How it ended" },
        [["", "everything"], ...OUTCOMES].map(([key, name]) => el("option", { value: key, selected: key === want.outcome }, name)));
      kind.addEventListener("change", () => lookFor({ outcome: kind.value, rows: HISTORY_ROWS }));
      const box = input({ type: "search", value: want.q, maxlength: "120", placeholder: "find by name", "aria-label": "Find by name", enterkeyhint: "search" });
      const find = () => {
        const words = box.value.trim();
        return words === want.q ? undefined : lookFor({ q: words, rows: HISTORY_ROWS });
      };
      let timer = null;
      box.addEventListener("input", () => {
        win.clearTimeout(timer);
        timer = win.setTimeout(find, FIND_MS);
      });
      const form = el("form", { class: "field find", role: "search" }, box, kind);
      form.addEventListener("submit", (e) => {
        e.preventDefault();
        win.clearTimeout(timer);
        // out of the way of what was found
        box.blur();
        return find();
      });
      const any = d.requests.length || d.small_buys.length || (d.bought_for || []).length;
      // it is in the bar, which there isn't one of without a partner
      const top = me.partner ? [el("h1", { class: "lede" }, "History"), switcher] : pageTop("History");
      return show(top, any || want.q || want.outcome ? form : null, found);
    }

    function historyLists(d, who, { q, outcome }, older) {
      const [, only, none] = OUTCOMES.find(([key]) => key === outcome) || [];
      const p = partnerName();
      // absent from a server a deploy hasn't reached yet
      const more = d.more || {};
      const boughtFor = (d.bought_for || []).map((r) => tag(r, endedMeta(r)));
      const small = d.small_buys.map((s) => smallRow(s, who === "me"));
      return [
        group(outcome === "unasked" ? "Bought without asking" : "Asked", null, d.requests.map((r) => tag(r, endedMeta(r)))),
        more.requests ? older() : null,
        group(`Bought for ${who === "me" ? p : "you"}`, `counted as ${who === "me" ? "yours" : `${p}'s`}`, boughtFor),
        more.bought_for ? older() : null,
        small.length ? el("section", { class: "group" }, el("h2", {}, "Small buys", el("small", {}, "no asking needed")),
          el("ul", { class: "smalls" }, small)) : null,
        more.small_buys ? older() : null,
        d.requests.length || boughtFor.length || small.length ? null
          : el("p", { class: "empty", role: "status" }, q ? `Nothing${only ? ` under "${only}" is` : ""} called "${q}".` : none || "Nothing here yet."),
      ].filter(Boolean);
    }

    /** A small buy in a list, which one of mine is changed in (NOD-20). */
    function smallRow(s, mine, about) {
      const edit = mine ? el("button", { class: "link-btn", type: "button", "aria-label": `edit ${s.title}` }, "edit") : null;
      const row = el("li", {}, el("span", { class: "title" }, s.title), el("span", { class: "meta" }, about || `${s.category}, ${dateText(s.at)}`),
        el("span", { class: "amt" }, dollars(s.price_cents)), edit);
      if (edit) edit.addEventListener("click", () => act(async () => {
        const rr = await load("/rules");
        if (!rr) return;
        const form = el("li", { class: "open" }, smallForm(s, rr, () => {
          form.replaceWith(row);
          edit.focus();
        }));
        row.replaceWith(form);
        form.querySelector("input").focus();
      }, edit));
      return row;
    }

    /** The form to change small buy `s` or remove it; `close` puts its row
     *  back. */
    function smallForm(s, rr, close) {
      const title = input({ name: "title", maxlength: "120", value: s.title });
      const priceBox = input({ name: "price", inputmode: "decimal", value: priceInput(s.price_cents) });
      // it may be of longer ago than one can be logged for
      const [was, first] = [dayAt(Date.parse(s.at)), dayValue(-LOG_DAYS)];
      const day = input({ type: "date", name: "on", value: was, min: was < first ? was : first, max: dayValue(0) });
      // absent from a server a deploy hasn't reached yet
      const names = rr.categories ? rr.categories.mine : CATEGORIES;
      // the one it's in may be off the list by now (NOD-85)
      const category = el("select", { name: "category" }, (names.includes(s.category) ? names : [...names, s.category])
        .map((c) => el("option", { value: c, selected: c === s.category }, c)));
      const remove = el("button", { class: "btn no", type: "button" }, "remove");
      remove.addEventListener("click", () => {
        if (win.confirm && !win.confirm(`Remove ${s.title}, ${dollars(s.price_cents)}? It stops counting as spent.`)) return undefined;
        return act(async () => {
          await api("POST", `/small-buys/${s.id}/remove`);
          say(`Removed ${s.title}.`);
          await render();
        }, remove);
      });
      const cancel = el("button", { class: "btn quiet", type: "button" }, "cancel");
      cancel.addEventListener("click", close);
      const save = el("button", { class: "btn yes", type: "submit" }, "save");
      const f = el("form", { class: "form", novalidate: true }, field("What was it?", title),
        el("div", { class: "pair" }, field("Price", el("span", { class: "price-in" }, priceBox)), field("Bought on", day)),
        field("Category", category), el("div", { class: "form-actions" }, remove, cancel, save));
      f.addEventListener("input", () => unsaved(f));
      f.addEventListener("submit", (e) => {
        e.preventDefault();
        if (!title.value.trim()) return wrong("Say what it was.", title);
        const cents = parseDollars(priceBox.value);
        if (cents === null) return wrong("Type what it cost, like 8 or 7.99.", priceBox);
        return act(async () => {
          await api("POST", `/small-buys/${s.id}/edit`, { title: title.value, price_cents: cents, category: category.value, on: day.value || undefined });
          say("Saved.");
          await render();
        }, save);
      });
      return f;
    }

    /** What I'm saving for (NOD-62), and below it what both of us are
     *  (NOD-98): what isn't bought counts toward each from the day it's
     *  set. */
    async function goalPage() {
      const d = await load("/goal");
      if (!d) return undefined;
      clearNotes(BASE + "/goal");
      const p = partnerName();
      /** One of the two: what it's for, with the form to set or change it,
       *  folded away once it's set. */
      const part = (g, shared) => {
        const title = input({ name: "title", maxlength: "120", placeholder: shared ? "e.g. a new couch" : "e.g. a weekend away", value: g ? g.title : "" });
        const priceBox = input({ name: "price", inputmode: "decimal", placeholder: "0", value: g ? priceInput(g.price_cents) : "" });
        const save = el("button", { class: "btn yes", type: "submit" }, "save");
        const f = el("form", { class: "form", hidden: Boolean(g), "aria-label": shared ? "Together" : "Just you" },
          field(shared ? "What are you both saving for?" : "What are you saving for?", title),
          field("Price", el("span", { class: "price-in" }, priceBox)), el("div", { class: "form-actions" }, save));
        const path = shared ? "/goal/shared" : "/goal";
        // only this part is drawn again, so what is typed in the other stays
        const redraw = (v) => {
          const next = part(shared ? v.shared_goal : v.goal, shared);
          section.replaceWith(next);
          next.querySelector("button").focus();
        };
        f.addEventListener("input", () => unsaved(f));
        f.addEventListener("submit", (e) => {
          e.preventDefault();
          if (!title.value.trim()) return wrong(shared ? "Say what you're both saving for." : "Say what you're saving for.", title);
          const cents = parseDollars(priceBox.value);
          if (cents === null) return wrong("Type its price, like 300 or 299.99.", priceBox);
          return act(async () => {
            const v = await api("POST", path, { title: title.value, price_cents: cents });
            say(`Saving ${shared ? "together " : ""}for ${title.value.trim()}.`);
            redraw(v);
          }, save);
        });
        const change = g ? el("button", { class: "btn small quiet", type: "button", "aria-expanded": "false" }, "change it") : null;
        if (change) change.addEventListener("click", () => {
          f.hidden = !f.hidden;
          change.setAttribute("aria-expanded", String(!f.hidden));
          if (!f.hidden) title.focus();
        });
        const remove = g ? el("button", { class: "btn small quiet", type: "button" }, "stop saving for it") : null;
        if (remove) remove.addEventListener("click", () => {
          if (win.confirm && !win.confirm(`Stop saving for ${g.title}? ${shared ? `It goes for ${p} too, and what` : "What"} counted toward it isn't kept for the next one.`)) return undefined;
          return act(async () => {
            const v = await api("POST", `${path}/remove`);
            say(`Not saving ${shared ? "together " : ""}for ${g.title} anymore.`);
            redraw(v);
          }, remove);
        });
        const counts = `${shared ? "What either of you asks for and doesn't buy" : "What you ask for and don't buy"} counts toward it, `;
        const section = el("section", { class: "group" },
          el("h2", {}, shared ? "Together" : "Just you", el("small", {}, shared ? `${p} sees and can change it` : `${p} doesn't see it`)),
          el("p", {}, counts + (g ? `since ${dateText(g.started)}.` : "from the day you set it.")),
          goalLine(g, { here: true, shared }), g ? el("div", { class: "actions" }, change, remove) : null, f);
        return section;
      };
      // absent from a server a deploy hasn't reached yet
      const both = Boolean(me.partner) && d.shared_goal !== undefined;
      return show(pageTop("Saving for something"), part(d.goal, false), both ? part(d.shared_goal, true) : null,
        el("p", { class: "hint" }, `${both ? "What you don't spend counts toward both. " : ""}nod only adds it up. It doesn't set any money aside.`));
    }

    /** The form that starts a no-buy, for whichever of us has none, with the
     *  days it would have as they're picked. */
    function noBuyForm(free) {
      const p = partnerName();
      const today = dayValue(0);
      const spans = noBuySpans(today);
      const f = el("form", { class: "form", id: "no-buy-form" });
      const who = free.length > 1 ? seg("Who is it for?", "who", [["me", "me"], ["partner", p], ["both", "both of us"]], "me") : null;
      const when = seg("When?", "when", [...spans.map(([name]) => name), "pick days"], "a week");
      const first = input({ type: "date", value: today, min: today, max: addDays(today, NO_BUY_AHEAD) });
      const last = input({ type: "date", value: addDays(today, 13), min: today, max: addDays(today, NO_BUY_AHEAD + 365) });
      const days = el("div", { class: "pair", hidden: true }, field("First day", first), field("Last day", last));
      const text = el("div", { class: "wait", "aria-live": "polite" });
      const send = el("button", { class: "btn yes", type: "submit" }, "start it");
      const members = () => (!who || picked(f, "who") === "both" ? free : [picked(f, "who")]);
      const span = () => {
        const found = spans.find(([name]) => name === picked(f, "when"));
        return found ? found.slice(1) : [first.value, last.value];
      };
      const update = () => {
        const [from, to] = span();
        const whom = members();
        days.hidden = picked(f, "when") !== "pick days";
        send.textContent = from > today ? "plan it" : "start it";
        const ends = whom.length > 1 ? "Neither of you can end your own early, only the other's."
          : whom[0] === "me" ? `Only ${p} can end it early.` : `Only you can end it early, not ${p}.`;
        const n = from && to && to >= from ? countDays(from, to) : 0;
        text.replaceChildren(...(n ? [el("b", {}, spanText(from, to)), `, ${daysText(n)}. ${ends}`] : ["Pick the first day and the last one."]));
      };
      f.append(who || "", when, days, text, el("div", { class: "form-actions" }, send));
      f.addEventListener("input", update);
      f.addEventListener("change", update);
      update();
      f.addEventListener("submit", (e) => {
        e.preventDefault();
        const [from, to] = span();
        if (!from) return wrong("Pick the first day.", first);
        if (!to || to < from) return wrong("Pick a last day that isn't before the first.", last);
        const whom = members();
        return act(async () => {
          const v = await api("POST", "/no-buy", { first_on: from, last_on: to,
            members: whom.map((m) => (m === "me" ? me.member.id : me.partner.id)) });
          say(from > today ? `Planned. It begins ${dayText(from)}.` : `Started. It runs until ${dayText(to)}.`, () => act(async () => {
            for (const id of v.set) await api("POST", `/no-buy/${id}/end`);
            say("Called off.");
            await render();
          }));
          await render();
        }, send);
      });
      return f;
    }

    /** No-buys: days in which one or both of us mean to buy nothing
     *  (NOD-74). */
    async function noBuyPage() {
      const d = await load("/no-buy");
      if (!d) return undefined;
      clearNotes(BASE + "/no-buy");
      const p = partnerName();
      const status = (n, name) => {
        if (!n) return null;
        const early = n.can === "end";
        const b = n.can ? el("button", { class: "btn small", type: "button" }, early ? "end it early" : "call it off") : null;
        if (b) b.addEventListener("click", () => {
          if (win.confirm && !win.confirm(early ? `End ${name}'s no-buy early? What ${name} asked for in it no longer waits for it to be over.`
            : `Call off ${name ? `${name}'s` : "your"} no-buy?`)) return undefined;
          return act(async () => {
            await api("POST", `/no-buy/${n.id}/end`);
            say(early ? "Ended." : "Called off.");
            await render();
          }, b);
        });
        return el("div", { class: "no-buy-now" }, noBuyLine(n, name, true),
          b || el("p", { class: "hint" }, onNoBuy(n) ? `Only ${p} can end it early.` : `Only ${p} can call it off.`));
      };
      const free = [d.no_buy ? null : "me", d.partner_no_buy ? null : "partner"].filter(Boolean);
      const past = d.past.map((n) => {
        const notSpent = n.kept_cents ? `, ${dollars(n.kept_cents)} asked for but not spent` : "";
        return el("li", {}, el("span", { class: "title" }, spanText(n.first_on, n.last_on)),
          el("span", { class: "meta" }, `${n.early ? "ended early after " : ""}${daysText(n.days)}, ${boughtText(n)}${notSpent}`),
          el("span", { class: "amt" }, n.member_id === me.member.id ? "you" : p));
      });
      const set = [status(d.no_buy), status(d.partner_no_buy, p)].filter(Boolean);
      return show(pageTop("No-buy"),
        el("p", {}, "Days in which one or both of you mean to buy nothing. What is asked for waits until they're over, and the other one can skip that wait for something needed."),
        el("p", { class: "hint" }, "Subscriptions renew as usual, and approvals last until at least a week after."),
        set.length ? el("section", { class: "group" }, set) : null,
        free.length ? el("section", { class: "group" }, el("h2", {}, free.length > 1 ? "Start one" : free[0] === "me" ? "One for you" : `One for ${p}`), noBuyForm(free)) : null,
        past.length ? el("section", { class: "group" }, el("h2", {}, "Past"), el("ul", { class: "smalls" }, past)) : null);
    }

    /** Where the payments of a `month` or a `category` are listed. */
    function spentPath(who, of) {
      return `${BASE}/spent?${new URLSearchParams({ ...(who === "partner" ? { who } : {}), ...of })}`;
    }

    /** What was spent each month as columns, oldest first, with the picked
     *  month's figure above them and the way to what it's made of under them;
     *  the newest to start with (NOD-36). Null until there are two months to
     *  compare. */
    function spentChart(name, all, label, who) {
      const total = (m) => m.bought_cents + m.small_cents;
      if (all.filter((m) => total(m) > 0).length < 2) return null;
      // from the first month with anything in it, and half a year at least
      const months = all.slice(Math.max(0, Math.min(all.findIndex((m) => total(m) > 0), all.length - 6)));
      const most = Math.max(...months.map(total));
      const figure = el("p", { class: "chart-figure", "aria-live": "polite" });
      const open = nav("", "", { class: "chart-open" });
      const columns = months.map((m) => {
        const cents = total(m);
        const b = el("button", { type: "button", "aria-pressed": "false", "aria-label": `${label(m.month)}: ${dollars(cents)}` },
          el("span", { class: "col" }, cents ? el("span", { style: `height:${Math.max(2, (cents / most) * 100).toFixed(1)}%` }) : null),
          el("span", { class: "col-name", "aria-hidden": "true" }, label(m.month).slice(0, 1)));
        b.addEventListener("click", () => pick(m, b));
        return b;
      });
      const pick = (m, b) => {
        for (const c of columns) c.setAttribute("aria-pressed", String(c === b));
        // whole dollars, as in the table under it
        const whole = (cents) => dollars(Math.round(cents / 100) * 100);
        figure.replaceChildren(el("span", {}, el("b", {}, whole(total(m))), ` spent in ${label(m.month)}`),
          ...(m.bought_cents && m.small_cents ? [" ", el("span", { class: "part" }, `${whole(m.small_cents)} in small buys`)] : []));
        open.setAttribute("href", spentPath(who, { month: m.month }));
        open.textContent = `see what was bought in ${label(m.month)}`;
        open.hidden = !total(m);
      };
      pick(months[months.length - 1], columns[columns.length - 1]);
      return el("div", { class: "chart" }, figure,
        el("div", { class: "columns", role: "group", "aria-label": `${name === "You" ? "Your" : name + "'s"} spending by month` }, columns), open);
    }

    function statsFor(name, s, who) {
      const months = s.months.slice().reverse();
      // the newest month is this one, so only last year's need a year
      const thisYear = months[0].month.slice(0, 4);
      const label = (m) => {
        const [y, mo] = m.split("-").map(Number);
        const opts = { month: "short", timeZone: "UTC" };
        if (String(y) !== thisYear) opts.year = "numeric";
        return fmt(new Date(Date.UTC(y, mo - 1, 15)), opts);
      };
      // whole dollars: a year at a glance, on a phone
      const whole = (cents) => (cents ? dollars(Math.round(cents / 100) * 100) : "-");
      const quiet = months.every((m) => !m.bought_cents && !m.small_cents && !m.kept_cents);
      const decided = s.months.reduce((t, m) => {
        t.approved += m.approved;
        t.refused += m.refused;
        t.withdrawn += m.withdrawn;
        // absent from a server a deploy hasn't reached yet
        t.unasked += m.unasked || 0;
        return t;
      }, { approved: 0, refused: 0, withdrawn: 0, unasked: 0 });
      const total = decided.approved + decided.refused + decided.withdrawn;
      const chart = spentChart(name, s.months, label, who);
      const table = quiet ? null : el("table", { class: "stats" },
        el("thead", {}, el("tr", {}, el("th", { scope: "col" }, "month"), el("th", { scope: "col" }, "bought"),
          el("th", { scope: "col" }, "small buys"), el("th", { scope: "col" }, "not spent"))),
        el("tbody", {}, months.map((m) => el("tr", {},
          el("th", { scope: "row" }, m.bought_cents || m.small_cents || m.kept_cents ? nav(spentPath(who, { month: m.month }), label(m.month)) : label(m.month)),
          el("td", {}, whole(m.bought_cents)), el("td", {}, whole(m.small_cents)), el("td", {}, whole(m.kept_cents))))));
      return el("section", { class: "group" }, el("h2", {}, name),
        el("p", { class: "sub" }, (total ? `In the last year: ${decided.approved} approved, ${decided.refused} turned down, ${decided.withdrawn} withdrawn`
          : "Nothing decided in the last year") + (decided.unasked ? `, ${decided.unasked} bought without asking.` : ".")),
        // the chart says most of what the table does
        chart, chart && table ? el("details", { class: "by-month" }, el("summary", {}, "month by month"), table) : table,
        s.categories.length ? el("table", { class: "stats" },
          el("thead", {}, el("tr", {}, el("th", { scope: "col" }, "category"), el("th", { scope: "col" }, "spent"), el("th", { scope: "col" }, "worth it"))),
          el("tbody", {}, s.categories.map((c) => el("tr", {}, el("th", { scope: "row" }, c.spent_cents ? nav(spentPath(who, { category: c.category }), c.category) : c.category),
            el("td", {}, whole(c.spent_cents)),
            el("td", {}, c.worth_n ? `${c.worth_avg} of 5` : "-"))))) : null,
        s.uses ? el("p", { class: "sub" }, usesText(name === "You" ? "" : name, s.uses)) : null);
    }

    async function statsPage() {
      const s = await load("/stats");
      if (!s) return undefined;
      return show(pageTop("Stats"), statsFor("You", s.mine, "me"), s.partner ? statsFor(partnerName(), s.partner, "partner") : null);
    }

    /** What a month or a category in the stats is made of (NOD-90): each
     *  payment, and for a month what was asked for in it but not spent. */
    async function spentPage(route) {
      const who = route.params.get("who") === "partner" ? "partner" : "me";
      const rows = parseInt(route.params.get("rows"), 10) || HISTORY_ROWS;
      const of = Object.fromEntries(["month", "category"].map((k) => [k, route.params.get(k)]).filter(([, v]) => v));
      const d = await load(`/spent?${new URLSearchParams({ who, ...of, ...(rows > HISTORY_ROWS ? { rows } : {}) })}`);
      if (!d) return undefined;
      const mine = who === "me";
      const what = [d.category ? `on ${d.category}` : "", d.month ? `in ${monthText(d.month)}` : ""].filter(Boolean).join(" ");
      const title = mine ? `Spent ${what}` : `What ${partnerName()} spent ${what}`;
      // the part of it that is theirs, of something split (NOD-99)
      const whole = (p) => (p.of_cents ? `${mine ? "your" : "their"} part of ${dollars(p.of_cents)}` : null);
      const payment = (p) => {
        const about = [d.category ? null : p.category, dateText(p.at), p.kind === "small" ? "small buy" : p.kind === "renewal" ? "renewed" : p.sub ? "started" : p.unasked ? "without asking" : null,
          p.for ? `for ${mine ? p.for : "you"}` : null, whole(p)].filter(Boolean).join(", ");
        return p.kind === "small" ? smallRow({ ...p, price_cents: p.cents }, mine, about) : requestRow(p, about);
      };
      const older = el("button", { class: "btn small quiet", type: "button" }, "show older");
      older.addEventListener("click", () => act(async () => {
        win.history.replaceState(entry(), "", spentPath(who, { ...of, rows: rows + HISTORY_ROWS }));
        // the same page, so it stays where it is
        shownAt = win.location.pathname + win.location.search;
        await render();
      }, older));
      const kept = d.kept || [];
      return show(nav(BASE + "/stats", "back", { class: "back" }), el("h1", { class: "lede" }, title),
        d.count ? [el("p", { class: "unspent" }, el("b", {}, dollars(d.cents)), ` in ${d.count === 1 ? "1 payment" : d.count + " payments"}${d.month ? "" : ", in the last year"}.`),
          el("ul", { class: "smalls" }, d.payments.map(payment))] : el("p", { class: "empty" }, "Nothing spent."),
        kept.length ? el("section", { class: "group" }, el("h2", {}, "Asked for but not spent", el("small", {}, dollars(d.kept_cents))),
          el("ul", { class: "smalls" }, kept.map((k) => requestRow(k, [endedMeta({ state: k.state, ended_at: k.at }), k.every === "month" ? "counted for a year" : null, whole(k)].filter(Boolean).join(", "))))) : null,
        d.more ? el("p", { class: "center older" }, older) : null);
    }

    /** A payment for a request, or one that never came, which leads to it. */
    function requestRow(p, about) {
      return el("li", {}, el("span", { class: "title" }, nav(`${BASE}/r/${p.id}`, p.title, { class: "cover" })), el("span", { class: "meta" }, about),
        el("span", { class: "amt" }, dollars(p.cents)));
    }

    /** A month like "2027-01" in words, with its year when it isn't this
     *  one's. */
    function monthText(month) {
      const [y, m] = month.split("-").map(Number);
      const opts = { month: "long", timeZone: "UTC" };
      if (month.slice(0, 4) !== dayValue(0).slice(0, 4)) opts.year = "numeric";
      return fmt(new Date(Date.UTC(y, m - 1, 15)), opts);
    }

    async function giftsPage() {
      const g = await load("/gifts");
      if (!g) return undefined;
      const p = partnerName();
      const rows = g.requests.map((r) => tag(r, r.state === "parked" ? "not now" : endedMeta(r), null, giftButton(r, () => render())));
      // absent from a server a deploy hasn't reached yet
      const wants = (g.wants || []).map((w) => wantTag(w, [wantShop(w), giftButton(w, () => render(), "/wants/" + w.id)]));
      return show(pageTop(`Gift ideas for ${p}`),
        el("p", { class: "hint" }, `${p} never sees what you mark.`),
        group(`${p} wants`, "not asked for", wants),
        group("Asked for", "and didn't buy", rows),
        rows.length || wants.length ? null : el("p", { class: "empty" }, "Nothing yet."));
    }

    // -----------------------------------------------------------------------
    // things I want (NOD-65)
    // -----------------------------------------------------------------------

    /** Something wanted, in a list. It has no page of its own, so all of it
     *  is here. */
    function wantTag(w, actions) {
      return el("div", { class: "tag-wrap", "data-want": String(w.id) }, el("div", { class: "tag" },
        el("span", { class: "title" }, w.title),
        el("span", { class: "meta" }, `added ${dateText(w.added)}${w.link ? `, at ${linkHost(w.link)}` : ""}`),
        w.price_cents ? price(w.price_cents, "price", w.every) : null,
        w.note ? el("span", { class: "want-note" }, w.note) : null,
        el("span", { class: "actions" }, actions)));
    }

    function wantShop(w) {
      return w.link ? el("a", { class: "btn small quiet", href: w.link, target: "_blank", rel: "noopener noreferrer" }, "open the shop") : null;
    }

    /** A want's price and how often it's paid, as the forms have them. */
    function wantFields(w) {
      return { title: w.title, price: w.price_cents ? priceInput(w.price_cents) : "", link: w.link || "",
        pays: w.every ? Object.keys(PAYS).find((k) => PAYS[k] === w.every) : "once" };
    }

    /** The form for something wanted, new or `w`. `done` runs with what was
     *  saved, `close` when it's given up. */
    function wantForm(w, done, close) {
      const from = w ? wantFields(w) : {};
      const f = el("form", { class: "form want-form", novalidate: true });
      const title = input({ name: "title", maxlength: "120", placeholder: "e.g. a wool hat", value: from.title });
      const priceBox = input({ name: "price", inputmode: "decimal", placeholder: "optional", value: from.price });
      const link = input({ name: "link", inputmode: "url", maxlength: "2000", placeholder: "optional", value: from.link });
      const note = el("textarea", { name: "note", maxlength: "500", placeholder: "optional, like a size or a color" });
      note.value = (w && w.note) || "";
      // how often says nothing without how much
      const pays = seg("How often is it paid?", "pays", Object.keys(PAYS), from.pays || "once");
      const priced = () => {
        pays.hidden = !priceBox.value.trim();
      };
      priceBox.addEventListener("input", priced);
      priced();
      const save = el("button", { class: "btn yes", type: "submit" }, w ? "save" : "add it");
      const cancel = close ? el("button", { class: "btn quiet", type: "button" }, "cancel") : null;
      if (cancel) cancel.addEventListener("click", () => {
        f.removeAttribute("data-unsaved");
        close();
      });
      f.append(field("What do you want?", title), field("Price", el("span", { class: "price-in" }, priceBox)), pays,
        field("Link", link), field("Note", note), el("div", { class: "form-actions" }, cancel || "", save));
      f.addEventListener("input", () => unsaved(f));
      f.addEventListener("submit", (e) => {
        e.preventDefault();
        const body = wantBody(title, priceBox, link, note, PAYS[picked(f, "pays")]);
        if (!body) return undefined;
        return act(async () => {
          const v = await api("POST", w ? `/wants/${w.id}/edit` : "/wants", body);
          f.removeAttribute("data-unsaved");
          await done(v);
        }, save);
      });
      return f;
    }

    /** What to send for a want, from its fields; nothing once what's wrong
     *  with one is said. */
    function wantBody(title, priceBox, link, note, every) {
      if (!title.value.trim()) return wrong("Say what you want.", title);
      const cents = priceBox.value.trim() ? parseDollars(priceBox.value) : undefined;
      if (cents === null) return wrong("Type a price, like 32 or 31.99, or leave it blank.", priceBox);
      const url = cleanLink(link.value);
      if (url === null) return wrong("Paste a web address, or leave the link blank.", link);
      return { title: title.value, price_cents: cents, every: (cents && every) || undefined, link: url, note: note.value };
    }

    function removeWant(w, button) {
      return act(async () => {
        await api("POST", `/wants/${w.id}/remove`);
        say(`Removed ${w.title}.`, () => act(async () => {
          await api("POST", `/wants/${w.id}/restore`);
          say(`${w.title} is back.`);
          await render();
        }));
        await render();
      }, button);
    }

    /** What I want and haven't asked for, to ask for, change, or drop. */
    async function wantsPage() {
      const d = await load("/wants");
      if (!d) return undefined;
      const rows = d.wants.map((w) => {
        const edit = el("button", { class: "link-btn", type: "button" }, "edit");
        const remove = el("button", { class: "link-btn", type: "button" }, "remove");
        remove.addEventListener("click", () => removeWant(w, remove));
        const node = wantTag(w, [nav(`${BASE}/ask?want=${w.id}`, "ask for it", { class: "btn small" }), wantShop(w), el("span", { class: "minor" }, edit, remove)]);
        edit.addEventListener("click", () => {
          const f = wantForm(w, () => {
            say("Saved.");
            return render();
          }, () => {
            f.replaceWith(node);
            edit.focus();
          });
          node.replaceWith(f);
          f.elements.title.focus();
        });
        return node;
      });
      const slot = el("div", { class: "want-add" });
      const added = () => {
        say("Added.");
        return render();
      };
      const open = el("button", { class: "btn", type: "button", id: "add-want" }, "add something");
      open.addEventListener("click", () => {
        const f = wantForm(null, added, () => {
          slot.replaceChildren(open);
          open.focus();
        });
        slot.replaceChildren(f);
        f.elements.title.focus();
      });
      slot.append(rows.length ? open : wantForm(null, added));
      return show(pageTop("Things you want"),
        el("p", {}, `Nothing here is asked for until you ask. ${partnerName()} sees it with their gift ideas.`),
        slot, rows.length ? el("div", { class: "tags wants" }, rows) : null);
    }

    const PAGES = {
      mine: minePage,
      decide: decidePage,
      ask: askPage,
      bought: boughtPage,
      request: requestPage,
      settings: settingsPage,
      account: accountPage,
      history: historyPage,
      stats: statsPage,
      spent: spentPage,
      gifts: giftsPage,
      goal: goalPage,
      no_buy: noBuyPage,
      wants: wantsPage,
      more: morePage,
      connect: connectPage,
      agents: guidePage,
    };

    // -----------------------------------------------------------------------
    // Life cycle
    // -----------------------------------------------------------------------

    /** Refresh the home tabs and a request's page while visible and
     *  untouched, keeping what is shown if the server can't be reached. */
    async function refresh() {
      if (!me || doc.visibilityState === "hidden") return undefined;
      const route = routeNow();
      if (!["mine", "decide", "request"].includes(route.name)) return undefined;
      if (!me.partner) return joined();
      if (homes.length > 1) await countOthers();
      return untouched() ? render(true) : undefined;
    }

    /** The worker says that a push came in, or where a tap on a notification
     *  leads, which it waits to hear is taken care of. */
    function heard({ data, ports }) {
      if (!data || data.type !== "open") return refresh();
      ports[0].postMessage("going");
      return leaving() ? go(data.url) : undefined;
    }

    /** What waits for me in my other households, as it is now. */
    async function countOthers() {
      const m = await load("/me").catch(() => null);
      if (!m || !me || m.member.id !== me.member.id) return;
      meet(m);
      homesMenu(true);
    }

    /** Whether nobody is in the middle of something on the page. */
    function untouched() {
      if (acting) return false;
      const view = $("view");
      const active = doc.activeElement;
      if (active && active !== view && view.contains(active)) return false;
      if (view.querySelector(".drawer:not([hidden]), #ask-form")) return false;
      const comment = $("comment");
      return !(comment && comment.value);
    }

    /** On the invite page: leave it once the partner has joined. A redraw
     *  before that would lose the link, which can't be shown again. */
    async function joined() {
      try {
        const m = await load("/me");
        if (!m || !m.partner) return undefined;
        meet(m);
        say(`${m.partner.name} joined.`);
        return render();
      } catch (e) {
        return undefined;
      }
    }

    async function start() {
      on(doc, "click", onClick);
      // where a page was left is kept here, as it's drawn after it loads
      if ("scrollRestoration" in win.history) win.history.scrollRestoration = "manual";
      depth = (win.history.state && win.history.state.depth) || 0;
      on(win, "popstate", onPop);
      on(doc, "visibilitychange", refresh);
      on(win, "beforeinstallprompt", (e) => {
        // nod has a button for it, in settings and in getting started
        e.preventDefault();
        offered(e);
      });
      const sw = win.navigator.serviceWorker;
      if (sw && sw.addEventListener) on(sw, "message", heard);
      ticker = win.setInterval(refresh, REFRESH_MS);
      await render();
    }

    function stop() {
      win.clearInterval(ticker);
      win.clearTimeout(toastTimer);
      for (const [t, type, fn] of listeners) t.removeEventListener(type, fn);
    }

    return { start, stop, render, go, refresh };
  }

  if (typeof module === "object" && module.exports) {
    module.exports = { createNod, dollars, perText, yearCents, costText, parseDollars, daysText, priceInput, zoneName, waitText, waitHours, left, ago, deviceName, linkHost, cleanLink, sharedAsk, sameThing, itemsTitle, noBuySpans, parseRoute, keyBytes, sameKey };
  } else {
    createNod(root).start();
  }
})(typeof window === "undefined" ? globalThis : window);
