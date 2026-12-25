// The site's shell (its one document, script, and styles), kept so that a page opens at once,
// and opens when the network is away (DWEB-41). What GitHub says is never kept: only the shell is.
(function (self) {
  "use strict";

  const CACHE = "detente-shell-3";
  /** What the app's document is kept as: every page is the one document. */
  const PAGE = "/shell";
  /** It is kept as the first page too while that is the app: to one signed out it is another. */
  const HOME = "/";
  /** What the document needs, each asked for as the document's version of it. */
  const FILES = ["/app.js", "/app.css"];
  const ICON = "/icon.svg";
  /** The header with the version of the shell the site has now. */
  const VERSION = "x-detente-version";
  /** How long the network is waited for before what is kept is used for the first page. */
  const WAIT = 3000;

  const opened = () => self.caches.open(CACHE);

  /** Whether `url` is a page of the app. */
  const isPage = (url) => url.pathname === "/" || url.pathname === "/search" || url.pathname === "/notifications" || /^\/(pr|issues?|commits?|compare|code|branches|releases|runs?|user)\//.test(url.pathname);

  /**
   * Keeps the document `answer`, once its files are here, for the pages after this one: a kept
   * document and its files are always of one version. The files of the version before stay for
   * the pages that are opening.
   */
  async function keep(answer, home) {
    if (!answer.ok || answer.redirected) return;
    const cache = await opened();
    if (answer.headers.get("x-detente-page") !== "app") {
      if (home) await cache.delete(HOME);
      return;
    }
    const version = answer.headers.get(VERSION);
    const before = (await cache.match(PAGE))?.headers.get(VERSION);
    if (version !== before) {
      const files = FILES.map((name) => `${name}?v=${version}`);
      const got = await Promise.all([...files, ICON].map((name) => self.fetch(name)));
      // While the site is deployed another version may answer: a later page finds them.
      if (got.some((file) => !file.ok) || files.some((_, i) => got[i].headers.get(VERSION) !== version)) return;
      await Promise.all([...files, ICON].map((name, i) => cache.put(name, got[i])));
      for (const held of await cache.keys()) {
        const of = new URL(held.url).searchParams.get("v");
        if (of && of !== version && of !== before) await cache.delete(held);
      }
    }
    if (home || await cache.match(HOME)) await cache.put(HOME, answer.clone());
    await cache.put(PAGE, answer);
  }

  /** Asks for the document, to keep the one the site has now. The search page is it for anyone. */
  const renew = () => self.fetch("/search").then((answer) => keep(answer, false));

  /**
   * The kept document, at once, while the site is asked for the next page's. Without one, the
   * site's answer; for the first page, the document of the others when the site fails or takes
   * longer than `WAIT`.
   */
  async function page(event, home) {
    const cache = await opened();
    const asked = self.fetch(event.request);
    event.waitUntil(asked.then((answer) => keep(answer.clone(), home)).catch(() => {}));
    const stored = await cache.match(home ? HOME : PAGE);
    if (stored) return stored;
    const spare = home && await cache.match(PAGE);
    if (!spare) return asked;
    const late = new Promise((resolve) => { self.setTimeout(() => resolve(spare), WAIT); });
    return Promise.race([asked.then((answer) => (answer.status >= 500 ? spare : answer), () => spare), late]);
  }

  self.addEventListener("install", (event) => {
    event.waitUntil(renew().then(() => self.skipWaiting()));
  });

  self.addEventListener("activate", (event) => {
    event.waitUntil(self.caches.keys()
      .then((names) => Promise.all(names.filter((n) => n.startsWith("detente-") && n !== CACHE).map((n) => self.caches.delete(n))))
      .then(() => self.clients.claim()));
  });

  // A page that was told of a newer version than its own says so.
  self.addEventListener("message", (event) => {
    if (event.data === "renew") event.waitUntil(renew().catch(() => {}));
  });

  self.addEventListener("fetch", (event) => {
    const { request } = event;
    const url = new URL(request.url);
    if (url.origin !== self.location.origin) return;
    // Signed out, the first page is no longer the app.
    if (request.method === "POST" && url.pathname === "/logout") {
      event.waitUntil(opened().then((cache) => cache.delete(HOME)));
    }
    if (request.method !== "GET") return;
    if (request.mode === "navigate") {
      if (isPage(url)) event.respondWith(page(event, url.pathname === HOME));
    } else if (url.pathname === ICON || (FILES.includes(url.pathname) && url.searchParams.has("v"))) {
      const name = url.pathname + url.search;
      event.respondWith(opened().then((cache) => cache.match(name)).then((kept) => kept || self.fetch(request)));
    }
  });
})(self);
