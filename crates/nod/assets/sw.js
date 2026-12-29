// nod service worker. A push carries nothing, so on each push this fetches
// what this device hasn't shown and shows it (NOD-28); a tap opens the page
// it is about, and its buttons act without opening anything (NOD-43, NOD-47,
// NOD-52, NOD-57, NOD-61).
// Nothing is cached.
(function (self) {
  "use strict";

  // what every path starts with, from where this was served: "/nod", or
  // nothing on nod's own host (NOD-73)
  const BASE = self.location.pathname.replace(/\/sw\.js$/, "");
  const HOME = BASE || "/";
  const API = BASE + "/api";
  // how long an open page has to say that it goes where a tap leads
  const ANSWER_MS = 700;
  const LOOK = { icon: BASE + "/static/icon-192.png", badge: BASE + "/static/badge-96.png" };

  function show(title, options) {
    return self.registration.showNotification(title, { ...LOOK, ...options });
  }

  /** The buttons that decide on a request; yes says what it approves. */
  function buttons(ask) {
    return [{ action: "yes", title: `yes, ${ask.price}` }, { action: "later", title: "not now, 1 week" }];
  }

  async function showNew() {
    let notifications;
    try {
      const res = await self.fetch(API + "/notifications", { credentials: "same-origin", headers: { Accept: "application/json" } });
      if (!res.ok) throw new Error(String(res.status));
      ({ notifications } = await res.json());
    } catch (e) {
      // a push has to show something; say where to look
      await show("nod", { body: "Something changed. Open nod to see it.", tag: "nod", data: { url: HOME } });
      return;
    }
    await Promise.all(notifications.map((n) => {
      const [ask, actions] = offer(n);
      // someone in several households is told which one it's from, which its
      // page opens and its buttons act in (NOD-86)
      const url = n.with !== undefined && n.with !== null ? `${n.url}?in=${n.member}` : n.url;
      if (ask && n.member) ask.member = n.member;
      return show(n.title, { body: inBody(n), tag: "nod-" + n.id, data: { url, ask }, actions });
    }));
  }

  /** What notification `n` says, with whose household it's from unless it
   *  names them already. */
  function inBody(n) {
    return !n.with || n.title.includes(n.with) || n.body.includes(n.with) ? n.body : `${n.body} (with ${n.with})`.trim();
  }

  /** What a notification's buttons need to know, and the buttons. */
  function offer(n) {
    const about = n.decide || n.let_go;
    if (about) {
      const ask = { id: n.request_id, price_cents: about.price_cents, every: about.every, price: about.price, version: about.version };
      return [ask, n.decide ? buttons(ask) : [{ action: "let_go", title: "never mind, let it go" }]];
    }
    // more time to buy (NOD-52): asked for by one, given by the other
    if (n.ask_time) return [{ id: n.request_id }, [{ action: "ask_time", title: "ask for more time" }]];
    if (n.more_time) return [{ id: n.request_id, days: n.more_time }, [{ action: "give_time", title: `give ${n.more_time} more` }]];
    // a subscription looked at now and then (NOD-57)
    if (n.still) return [{ id: n.request_id }, [{ action: "keep", title: "yes, keep it" }]];
    // a purchase that can be returned for a few more days (NOD-61)
    if (n.keeping) return [{ id: n.request_id }, [{ action: "keeping", title: "yes, keep it" }]];
    return [null, []];
  }

  /** Tell open pages something changed, so they show it without waiting. */
  async function tellPages() {
    const windows = await self.clients.matchAll({ type: "window" });
    for (const w of windows) w.postMessage({ type: "changed" });
  }

  /** Post an action of `member` on a request: its json, or throws what to
   *  say. */
  async function send(path, body, member) {
    let res;
    let data = null;
    try {
      res = await self.fetch(API + path, { method: "POST", credentials: "same-origin",
        headers: { Accept: "application/json", "Content-Type": "application/json", ...(member ? { "X-Nod-Member": String(member) } : {}) },
        body: JSON.stringify(body) });
      data = await res.json();
    } catch (e) {
      if (!res) throw new Error("can't reach nod, check the connection");
    }
    if (!res.ok || !data) throw new Error((data && data.message) || `something went wrong (${res.status})`);
    return data;
  }

  /** Do what a notification's button says, and say how it went in its
   *  place. What was done can be undone from there. */
  async function press(action, { url, ask }) {
    const tag = "nod-did-" + ask.id;
    const post = (path, body) => send(path, body, ask.member);
    try {
      if (action === "undo") {
        const r = await post(`/requests/${ask.id}/reopen`, {});
        await show(`Taken back: ${r.title}`, { body: "It's waiting for you again.", tag, silent: true, data: { url, ask }, actions: buttons(ask) });
      } else if (action === "let_go") {
        // done cooling off, and not wanted after all (NOD-47)
        const r = await post(`/requests/${ask.id}/withdraw`, {});
        await show(`Let go: ${r.title}`, { body: `${ask.price} not spent.`, tag, silent: true, data: { url } });
      } else if (action === "ask_time") {
        const r = await post(`/requests/${ask.id}/ask-time`, {});
        await show(`Asked for more time: ${r.title}`, { body: "You'll hear if you get it.", tag, silent: true, data: { url } });
      } else if (action === "give_time") {
        const r = await post(`/requests/${ask.id}/give-time`, {});
        await show(`More time: ${r.title}`, { body: `${r.requester} has ${ask.days} to buy it.`, tag, silent: true, data: { url } });
      } else if (action === "keep") {
        const r = await post(`/requests/${ask.id}/keep`, {});
        await show(`Keeping ${r.title}`, { body: "You'll be asked again in a while.", tag, silent: true, data: { url } });
      } else if (action === "keeping") {
        const r = await post(`/requests/${ask.id}/return-by`, { return_by: null });
        await show(`Keeping ${r.title}`, { body: "You won't be asked again.", tag, silent: true, data: { url } });
      } else {
        const yes = action === "yes";
        const r = await post(`/requests/${ask.id}/decide`, yes ? { decision: "yes", price_cents: ask.price_cents, every: ask.every, version: ask.version } : { decision: "later", days: 7 });
        await show(yes ? `Approved: ${r.title}` : `Not now: ${r.title}`, {
          body: yes ? `${ask.price}. ${r.requester} can ${r.every ? "start" : "buy"} it.` : "It comes back in a week.",
          tag, silent: true, data: { url, ask }, actions: [{ action: "undo", title: "undo" }] });
      }
    } catch (e) {
      await show("That didn't go through", { body: `${e.message}. Tap to look.`, tag, data: { url } });
    }
    await tellPages();
  }

  /** Whether `path` is one of nod's. */
  function ours(path) {
    return path === HOME || path.startsWith(BASE + "/");
  }

  /** Have the page in `w` go to `url` itself, which asks first about what
   *  isn't saved on it: whether it answered. The public page doesn't, nor
   *  does one from before a deploy. */
  function tell(w, url) {
    return new Promise((resolve) => {
      const { port1, port2 } = new self.MessageChannel();
      const wait = self.setTimeout(() => resolve(false), ANSWER_MS);
      port1.onmessage = () => {
        self.clearTimeout(wait);
        resolve(true);
      };
      w.postMessage({ type: "open", url }, [port2]);
    });
  }

  async function open(url) {
    const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    for (const w of windows) {
      if (ours(new URL(w.url).pathname)) {
        try {
          await w.focus();
          if (!(await tell(w, url))) await w.navigate(url);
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
    const data = e.notification.data || {};
    e.waitUntil(e.action && data.ask ? press(e.action, data) : open(data.url || HOME));
  });
})(self);
