// The site's shell (its one document, script, and styles), kept so the app opens when the
// network is slow or away (DWEB-41). What GitHub says is never kept: only the shell is.
(function (self) {
  "use strict";

  const CACHE = "detente-shell-2";
  /** What the app's document is kept as: the first page is another to one signed out. */
  const PAGE = "/shell";
  const SHELL = ["/app.js", "/app.css", "/icon.svg"];
  /** How long the network is waited for before what is kept is used. */
  const WAIT = 3000;

  /** Whether `url` is a page of the app: all of them are the one document. */
  const isPage = (url) => url.pathname === "/" || url.pathname === "/search" || url.pathname === "/notifications" || /^\/(pr|issues?|commits?|compare|code|branches|releases|runs?)\//.test(url.pathname);

  /** What `request` is kept as, or null for one that is not kept. */
  function kept(request) {
    const url = new URL(request.url);
    if (request.method !== "GET" || url.origin !== self.location.origin) return null;
    if (request.mode === "navigate") return isPage(url) ? PAGE : null;
    return SHELL.includes(url.pathname) ? url.pathname : null;
  }

  /**
   * The network's answer, which is kept; or what was kept under `key` when the network or the
   * site fails (as while it is deployed) or takes longer than `WAIT`.
   */
  async function answer(request, key) {
    const cache = await self.caches.open(CACHE);
    const stored = await cache.match(key);
    // The first page is not kept: signed out, it is not the app's document.
    const keeps = key !== PAGE || new URL(request.url).pathname !== "/";
    const fresh = self.fetch(request).then((response) => {
      if (keeps && response.ok && !response.redirected) cache.put(key, response.clone()).catch(() => {});
      return response;
    });
    if (!stored) return fresh;
    const late = new Promise((resolve) => { self.setTimeout(() => resolve(stored), WAIT); });
    return Promise.race([fresh.then((response) => (response.status >= 500 ? stored : response), () => stored), late]);
  }

  self.addEventListener("install", (event) => {
    // The search page is the app's document whoever asks.
    const shell = async (cache) => {
      await cache.addAll(SHELL);
      const page = await self.fetch("/search");
      if (page.ok) await cache.put(PAGE, page);
    };
    event.waitUntil(self.caches.open(CACHE).then(shell).then(() => self.skipWaiting()));
  });

  self.addEventListener("activate", (event) => {
    event.waitUntil(self.caches.keys()
      .then((names) => Promise.all(names.filter((n) => n.startsWith("detente-") && n !== CACHE).map((n) => self.caches.delete(n))))
      .then(() => self.clients.claim()));
  });

  self.addEventListener("fetch", (event) => {
    const key = kept(event.request);
    if (key) event.respondWith(answer(event.request, key));
  });
})(self);
