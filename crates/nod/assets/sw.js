// nod service worker. A push carries nothing, so on each push this fetches
// what this device hasn't shown and shows it (NOD-28); a tap opens the page
// it is about. Nothing is cached.
(function (self) {
  "use strict";

  const ICON = "/nod/static/icon-192.png";
  const BADGE = "/nod/static/badge-96.png";

  async function showNew() {
    let notifications;
    try {
      const res = await self.fetch("/nod/api/notifications", { credentials: "same-origin", headers: { Accept: "application/json" } });
      if (!res.ok) throw new Error(String(res.status));
      ({ notifications } = await res.json());
    } catch (e) {
      // a push has to show something; say where to look
      await self.registration.showNotification("nod", { body: "Something changed. Open nod to see it.", tag: "nod",
        icon: ICON, badge: BADGE, data: { url: "/nod" } });
      return;
    }
    await Promise.all(notifications.map((n) => self.registration.showNotification(n.title, {
      body: n.body,
      tag: "nod-" + n.id,
      icon: ICON,
      badge: BADGE,
      data: { url: n.url },
    })));
  }

  /** Tell open pages something changed, so they show it without waiting. */
  async function tellPages() {
    const windows = await self.clients.matchAll({ type: "window" });
    for (const w of windows) w.postMessage({ type: "changed" });
  }

  async function open(url) {
    const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    for (const w of windows) {
      if (new URL(w.url).pathname.startsWith("/nod")) {
        try {
          await w.focus();
          await w.navigate(url);
          return;
        } catch (e) {
          // a window this worker doesn't control can't be navigated
        }
      }
    }
    await self.clients.openWindow(url);
  }

  self.addEventListener("install", () => self.skipWaiting());
  self.addEventListener("activate", (e) => e.waitUntil(self.clients.claim()));
  self.addEventListener("push", (e) => e.waitUntil(Promise.all([showNew(), tellPages()])));
  self.addEventListener("notificationclick", (e) => {
    e.notification.close();
    const url = (e.notification.data && e.notification.data.url) || "/nod";
    e.waitUntil(open(url));
  });
})(self);
