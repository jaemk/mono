// Plume's pages: which one shows, the bar above it, and the language they're in.

import { get, post } from "./api.js";
import { act, h, wordsFor } from "./dom.js";
import { BASE, match, safeNext } from "./routes.js";
import * as words from "./words.js";
import { LOCALES, LOCALE_NAMES, t } from "./words.js";

/** Each page, by its address under `/plume`, and the module that shows it. */
const ROUTES = {
  "/": "home",
  "/sign-in": "sign-in",
  "/recover": "recover",
  "/join/:token": "join",
  "/groups": "groups",
  "/group/:id": "group",
  "/letters": "letters",
  "/thread/:id": "thread",
  "/member/:id": "member",
  "/profile": "profile",
  "/account": "account",
  "/unsubscribe/:token": "unsubscribe",
};
/** Those that show without signing in. */
const OPEN = ["home", "sign-in", "recover", "join", "unsubscribe"];
/** How often the counts in the bar are asked for while the page is open. */
const COUNT_EVERY_MS = 60_000;

const main = document.getElementById("main");
const bar = document.getElementById("bar");
const foot = document.getElementById("foot");

/** Who is signed in, whether there is email, and what is new, as `/api/me` says it. */
let me = { member: null, email: false, new: null };
/** The page that shows: `leave` is called before another one does. */
let shown = { name: "", title: "", leave: null };
/** Counts the pages asked for, so that one that comes late doesn't show over the next. */
let turn = 0;

// ---- The language ----

const KEPT = "plume-locale";

function kept() {
  try {
    return localStorage.getItem(KEPT);
  } catch {
    return null;
  }
}

async function speak(locale) {
  const catalog = await fetch(`/plume/static/words/${locale}.json`);
  if (!catalog.ok) throw new Error(`no words: ${catalog.status}`);
  words.set(locale, await catalog.json());
  document.documentElement.lang = locale;
  document.getElementById("skip").textContent = t("skip");
  try {
    localStorage.setItem(KEPT, locale);
  } catch {
    // it's asked of the browser again next time
  }
}

/** Show the pages in another language, for good if somebody is signed in. */
async function change(locale) {
  if (me.member) await post("/account/locale", { locale });
  await speak(locale);
  await show({ focus: false });
}

// ---- The bar ----

function drawBar() {
  const signedIn = Boolean(me.member);
  const link = (page, name, n = 0) =>
    h(
      "a",
      { href: `${BASE}/${page}`, "aria-current": shown.name === page ? "page" : null },
      name,
      n > 0 && h("span", { class: "count" }, h("span", { "aria-hidden": "true" }, words.number(n)),
        h("span", { class: "unseen" }, ` ${t("new_count", { n })}`)),
    );
  bar.replaceChildren(
    h("a", { class: "mark", href: signedIn ? `${BASE}/letters` : BASE }, "Plume"),
    signedIn
      ? h(
          "nav",
          { "aria-label": t("nav") },
          link("letters", t("letters"), me.new?.letters),
          link("groups", t("groups"), me.new?.groups),
          link("profile", t("profile")),
          link("account", t("account")),
        )
      : shown.name !== "sign-in" && h("nav", { "aria-label": t("nav") }, link("sign-in", t("sign_in"))),
  );
  document.title = `${unread() ? `(${unread()}) ` : ""}${shown.title ? `${shown.title} - ` : ""}Plume`;
}

/** How many threads and groups have something new. */
const unread = () => (me.new?.letters ?? 0) + (me.new?.groups ?? 0);

function drawFoot() {
  const others = LOCALES.filter((l) => l !== words.locale());
  foot.replaceChildren(
    ...others.map((l) => {
      const button = act(LOCALE_NAMES[l], () => change(l), { kind: "link" });
      button.lang = l;
      return button;
    }),
  );
}

/** Ask what is new, and who is signed in. */
async function refresh() {
  me = await get("/me");
}

// ---- The page ----

/** Go to a page of plume, in place of this one if `replace`. */
export async function go(path, { replace = false } = {}) {
  const at = new URL(path, location.href);
  history.replaceState({ ...history.state, scroll: window.scrollY }, "");
  if (replace) history.replaceState({}, "", at);
  else history.pushState({}, "", at);
  await show();
}

/** Show the page at this address. */
async function show({ focus = true, scroll = 0 } = {}) {
  turn += 1;
  const mine = turn;
  await leave();
  const found = match(ROUTES, location.pathname);
  main.setAttribute("aria-busy", "true");
  let page;
  try {
    await refresh();
    const signedIn = Boolean(me.member);
    // the catalog follows the account, on a device that was in another language
    if (signedIn && me.member.locale !== words.locale()) await speak(me.member.locale);
    if (found?.name === "home" && signedIn) return await go(`${BASE}/letters`, { replace: true });
    if (found && !signedIn && !OPEN.includes(found.name)) return await signIn();
    page = found ? await draw(found) : missing();
  } catch (error) {
    if (error.code === "signed_out") return await signIn();
    page = error.status === 404 ? missing() : failed(error);
  }
  if (mine !== turn) {
    page.leave?.();
    return undefined;
  }
  shown = { name: found?.name ?? "", title: page.title, leave: page.leave };
  main.replaceChildren(...page.parts);
  main.className = found?.name ?? "";
  main.removeAttribute("aria-busy");
  drawBar();
  drawFoot();
  const start = scroll ? null : page.start?.();
  if (start) start.scrollIntoView();
  else window.scrollTo(0, scroll);
  if (focus) (main.querySelector("[autofocus]") ?? main).focus({ preventScroll: true });
  // what was new is seen by showing it
  if (unread()) recount();
  return undefined;
}

async function leave() {
  const last = shown.leave;
  shown.leave = null;
  await last?.();
}

/**
 * The page of a module, which gives its `title` and its `parts`. `start` may give the one to scroll
 * to, and `leave` runs before another page shows.
 */
async function draw({ name, params }) {
  const module = await import(`./pages/${name}.js`);
  return module.default({
    params,
    me,
    go,
    query: new URLSearchParams(location.search),
    /** Show this page again as it is now. */
    again: () => show({ focus: false, scroll: window.scrollY }),
    /** Where to go once signed in. */
    next: (otherwise) => safeNext(new URLSearchParams(location.search).get("next"), otherwise),
  });
}

/** Sign in first, then come back. */
function signIn() {
  const here = location.pathname + location.search;
  return go(`${BASE}/sign-in?next=${encodeURIComponent(here)}`, { replace: true });
}

const missing = () => ({
  title: t("missing.title"),
  parts: [h("h1", {}, t("missing.title")), h("p", {}, t("missing.text"))],
});

const failed = (error) => ({
  title: t("failed.title"),
  parts: [
    h("h1", {}, t("failed.title")),
    h("p", { role: "alert" }, wordsFor(error)),
    act(t("failed.again"), () => show(), { kind: "main" }),
  ],
});

// ---- Getting around ----

document.addEventListener("click", (event) => {
  const link = event.target.closest?.("a[href]");
  const plain = !(event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button);
  if (!link || !plain || event.defaultPrevented || link.target || link.hasAttribute("download")) return;
  const to = new URL(link.href);
  if (to.origin !== location.origin || !match(ROUTES, to.pathname)) return;
  // to a place on this page
  if (to.hash && to.pathname === location.pathname) return;
  event.preventDefault();
  go(to.pathname + to.search);
});

window.addEventListener("popstate", (event) => show({ scroll: event.state?.scroll ?? 0 }));

/** Ask for the counts again while someone looks at the page. */
async function recount() {
  if (document.visibilityState !== "visible" || !me.member) return;
  try {
    await refresh();
    drawBar();
  } catch {
    // the next one may work
  }
}
setInterval(recount, COUNT_EVERY_MS);
document.addEventListener("visibilitychange", recount);

history.scrollRestoration = "manual";
try {
  await speak(LOCALES.includes(kept()) ? kept() : words.pick(navigator.languages));
  await show({ focus: false });
} catch (error) {
  console.error(error);
  main.append(h("p", { role: "alert" }, "Plume couldn't load. / Plume n'a pas pu se charger."));
}
