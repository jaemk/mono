// On a host the site was on before, in place of the worker that opens the app it kept (DWEB-41):
// drops that, loads the open pages again, which leads them on, and is gone (DWEB-151).
(function (self) {
  "use strict";

  self.addEventListener("install", () => self.skipWaiting());
  self.addEventListener("activate", (event) => {
    event.waitUntil((async () => {
      for (const name of await self.caches.keys()) await self.caches.delete(name);
      await self.clients.claim();
      const pages = await self.clients.matchAll({ type: "window" });
      await self.registration.unregister();
      // One that was closed or left meanwhile can not be.
      await Promise.all(pages.map((page) => page.navigate(page.url).catch(() => {})));
    })());
  });
})(self);
