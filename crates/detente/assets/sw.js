// The site's shell (its one document, script, and styles), kept so the app opens when the
// network is slow or away (DWEB-41). What GitHub says is never kept: only the shell is.
(function (self) {
  "use strict";

  const CACHE = "detente-shell-1";
  const SHELL = ["/", "/app.js", "/app.css", "/icon.svg"];
  /** How long the network is waited for before what is kept is used. */
  const WAIT = 3000;

  /** Whether `url` is a page of the app: all of them are the one document. */
  const isPage = (url) => url.pathname === "/" || url.pathname === "/search" || url.pathname.startsWith("/pr/") || url.pathname.startsWith("/issue/");

  /** What `request` is kept as, or null for one that is not kept. */
  function kept(request) {
    const url = new URL(request.url);
    if (request.method !== "GET" || url.origin !== self.location.origin) return null;
    if (request.mode === "navigate") return isPage(url) ? "/" : null;
    return url.pathname !== "/" && SHELL.includes(url.pathname) ? url.pathname : null;
  }

  /**
   * The network's answer, which is kept; or what was kept under `key` when the network fails
   * or takes longer than `WAIT`.
   */
  async function answer(request, key) {
    const cache = await self.caches.open(CACHE);
    const stored = await cache.match(key);
    const fresh = self.fetch(request).then((response) => {
      if (response.ok && !response.redirected) cache.put(key, response.clone()).catch(() => {});
      return response;
    });
    if (!stored) return fresh;
    const late = new Promise((resolve) => { self.setTimeout(() => resolve(stored), WAIT); });
    return Promise.race([fresh.catch(() => stored), late]);
  }

  self.addEventListener("install", (event) => {
    event.waitUntil(self.caches.open(CACHE).then((cache) => cache.addAll(SHELL)).then(() => self.skipWaiting()));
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
