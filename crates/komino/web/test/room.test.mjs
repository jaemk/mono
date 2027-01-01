// Room chrome: socket messages, reconnects, host controls, the log, stats,
// peeks, and the end of a game.
import { test } from "node:test";
import assert from "node:assert/strict";
import { boot, fakeWakeLock, flush, makeGame, makeView, member, seat } from "../helpers.mjs";

test("socket rejections become readable toasts", async (t) => {
  const page = await boot();
  t.after(page.stop);
  const s = page.live();
  s.receive({ type: "result", ok: false, code: "too_late", message: "x" });
  assert.equal(page.toast(), "too late, someone matched first");
  s.receive({ type: "result", ok: false, code: "stale", message: "x" });
  assert.equal(page.toast(), "the turn moved on; check the table and choose again");
  s.receive({ type: "result", ok: false, code: "invalid", message: "you cannot peek at that card now" });
  assert.equal(page.toast(), "you cannot peek at that card now");
  s.receive({ type: "error", code: "error", message: "database error" });
  assert.equal(page.toast(), "database error");
  page.$("toast").hidden = true;
  s.receive({ type: "result", ok: true, ref: 1 });
  assert.equal(page.toast(), null);
});

test("a removed player is shown out and the socket stays closed", async (t) => {
  const page = await boot();
  t.after(page.stop);
  page.live().receive({ type: "removed", code: "removed" });
  assert.equal(page.$("room").hidden, true);
  assert.equal(page.$("gone").hidden, false);
  assert.equal(page.$("gone-title").textContent, "removed");
  assert.equal(page.socket.closed, true);
  assert.equal(page.sockets.length, 1);
});

test("a removed player can't load the room", async (t) => {
  const page = await boot({ routes: { "POST /komino/api/rooms/ABCDEF/join": [403, { code: "removed", message: "x" }] } });
  t.after(page.stop);
  assert.equal(page.$("gone-title").textContent, "removed");
  assert.equal(page.sockets.length, 0);
});

test("an unknown room says so", async (t) => {
  const page = await boot({ routes: { "POST /komino/api/rooms/ABCDEF/join": [404, { code: "not_found" }] } });
  t.after(page.stop);
  assert.equal(page.$("gone-title").textContent, "room not found");
  assert.equal(page.$("gone-text").textContent, "There is no room with code ABCDEF.");
  assert.equal(page.$("gone-retry").hidden, true);
});

test("a room that fails to load is not called missing, and can be tried again", async (t) => {
  const page = await boot({ routes: { "POST /komino/api/rooms/ABCDEF/join": [500, { code: "error", message: "database error" }] } });
  t.after(page.stop);
  assert.equal(page.$("gone-title").textContent, "the room didn't load");
  assert.equal(page.$("gone-text").textContent, "database error");
  assert.equal(page.$("gone-retry").hidden, false);
  assert.equal(page.sockets.length, 0);
});

test("a dropped socket reconnects with growing backoff", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const page = await boot();
  t.after(page.stop);
  page.live().drop();
  assert.equal(page.$("status").textContent, "reconnecting...");
  assert.ok(page.$("status").classList.contains("offline"));
  t.mock.timers.tick(499);
  assert.equal(page.sockets.length, 1);
  t.mock.timers.tick(1);
  assert.equal(page.sockets.length, 2);
  page.socket.drop();
  t.mock.timers.tick(999);
  assert.equal(page.sockets.length, 2);
  t.mock.timers.tick(1);
  assert.equal(page.sockets.length, 3);
  // a good connection resets the backoff
  page.socket.open();
  assert.equal(page.$("status").classList.contains("offline"), false);
  page.socket.drop();
  t.mock.timers.tick(500);
  assert.equal(page.sockets.length, 4);
  // it never waits more than 10s
  for (let i = 0; i < 8; i++) {
    page.socket.drop();
    t.mock.timers.tick(10_000);
  }
  assert.equal(page.sockets.length, 12);
});

// the browser doesn't tell a refused socket from a lost connection, so the
// page asks for the room over http
test("a refused socket says why when trying again won't help", async (t) => {
  for (const [answer, title, again] of [
    [[404, { code: "not_found", message: "x" }], "room not found", false],
    [[403, { code: "removed", message: "x" }], "removed", false],
    [[403, { code: "forbidden", message: "join the room first" }], "you're not in this room", true],
  ]) {
    const page = await boot({ routes: { "GET /komino/api/rooms/ABCDEF": answer } });
    t.after(page.stop);
    page.socket.drop();
    await flush();
    assert.equal(page.$("gone").hidden, false, title);
    assert.equal(page.$("gone-title").textContent, title);
    assert.equal(page.$("gone-retry").hidden, !again);
  }
});

test("a socket that can't be had otherwise is tried again", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const page = await boot({ routes: { "GET /komino/api/rooms/ABCDEF": [500, { code: "error", message: "database error" }] } });
  t.after(page.stop);
  // one that was open has lost its connection: nothing to ask
  page.live().drop();
  await flush();
  assert.equal(page.calls.some((c) => c.key === "GET /komino/api/rooms/ABCDEF"), false);
  t.mock.timers.tick(500);
  page.socket.drop();
  await flush();
  assert.ok(page.calls.some((c) => c.key === "GET /komino/api/rooms/ABCDEF"));
  assert.equal(page.$("gone").hidden, true);
  assert.equal(page.$("status").textContent, "reconnecting...");
  t.mock.timers.tick(1000);
  assert.equal(page.sockets.length, 3);
});

test("the watch page asks for the watch view when its socket is refused", async (t) => {
  let answer = [200, makeView()];
  const page = await boot({ path: "/komino/r/ABCDEF/watch", routes: { "GET /komino/api/rooms/ABCDEF/watch": () => answer } });
  t.after(page.stop);
  answer = [404, { code: "not_found", message: "x" }];
  page.socket.drop();
  await flush();
  assert.equal(page.$("gone-title").textContent, "room not found");
});

test("the watch page says that a game is paused", async (t) => {
  const paused = makeView(makeGame({ me: null, paused: true }));
  const page = await boot({ path: "/komino/r/ABCDEF/watch", view: paused });
  t.after(page.stop);
  assert.equal(page.$("status").textContent, "paused until a player is back");
  // a player who is back sets it going again at once, so they see the turn
  const player = await boot({ view: makeView(makeGame({ paused: true })) });
  t.after(player.stop);
  assert.equal(player.$("status").textContent, "your turn");
});

test("a countdown does not cover up the reconnecting status", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval", "Date"], now: 3_000_000 });
  const page = await boot({ view: makeView(makeGame({ turn_deadline: 3_060_000 })) });
  t.after(page.stop);
  page.live();
  t.mock.timers.tick(1000);
  assert.equal(page.$("status").textContent, "your turn (59s left)");
  page.socket.drop();
  t.mock.timers.tick(3000);
  assert.equal(page.$("status").textContent, "reconnecting...");
  assert.equal(page.$("announce").textContent, "connection lost, reconnecting");
  page.socket.open();
  assert.equal(page.$("status").textContent, "your turn (56s left)");
  assert.equal(page.$("announce").textContent, "connected again");
});

test("coming back to the page or online reconnects at once", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const page = await boot();
  t.after(page.stop);
  // a live socket is left alone
  page.live();
  page.setHidden(true);
  page.setHidden(false);
  page.w.dispatchEvent(new page.w.Event("online"));
  assert.equal(page.sockets.length, 1);

  for (let i = 0; i < 6; i++) {
    page.socket.drop();
    t.mock.timers.tick(10_000);
  }
  const before = page.sockets.length;
  page.setHidden(true);
  page.socket.drop();
  // nobody is looking, so the backoff stands
  page.w.dispatchEvent(new page.w.Event("online"));
  assert.equal(page.sockets.length, before);
  page.setHidden(false);
  assert.equal(page.sockets.length, before + 1);
  // the retry that was pending is gone
  t.mock.timers.tick(10_000);
  assert.equal(page.sockets.length, before + 1);
  page.socket.open();
  assert.equal(page.$("status").textContent, "your turn");
});

test("a socket that goes quiet is replaced", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval", "Date"], now: 3_000_000 });
  const page = await boot();
  t.after(page.stop);
  const first = page.live();
  // only a server that beats is expected to keep beating
  t.mock.timers.tick(60_000);
  assert.equal(page.sockets.length, 1);
  first.receive({ type: "beat" });
  t.mock.timers.tick(20_000);
  page.push(makeView(makeGame()));
  t.mock.timers.tick(25_000);
  assert.equal(page.sockets.length, 1);
  t.mock.timers.tick(1_000);
  assert.equal(page.sockets.length, 2);
  assert.equal(first.closed, true);
  assert.equal(page.$("status").textContent, "reconnecting...");
  page.socket.open();
  assert.equal(page.$("status").textContent, "your turn");
});

test("the host starts games; others don't see the button", async (t) => {
  const page = await boot({ view: makeView(null) });
  t.after(page.stop);
  assert.equal(page.$("table").textContent, "No game yet. The host starts one once at least two players are here.");
  assert.equal(page.$("start").hidden, false);
  assert.equal(page.$("start").textContent, "start game");
  page.live();
  page.$("start").click();
  assert.deepEqual(page.socket.sent, [{ ref: 1, type: "start" }]);
  page.push(makeView(makeGame()));
  assert.equal(page.$("start").hidden, true);
  page.push(makeView(makeGame({ status: "scored" })));
  assert.equal(page.$("start").hidden, false);
  assert.equal(page.$("start").textContent, "next game");
  page.push(makeView(null, { room: { ...makeView().room, host: "p1" } }));
  assert.equal(page.$("start").hidden, true);
});

test("leaving asks first, then forfeits and goes to the lobby", async (t) => {
  const page = await boot({ confirmAnswer: false, routes: { "POST /komino/api/rooms/ABCDEF/leave": [200, { ok: true }] } });
  t.after(page.stop);
  page.live();
  page.$("leave").click();
  await flush();
  assert.equal(page.confirms[0], "leave this room? if you are in a game you forfeit it.");
  assert.equal(page.calls.some((c) => c.key.endsWith("/leave")), false);

  const yes = await boot({ routes: { "POST /komino/api/rooms/ABCDEF/leave": [200, { ok: true }] } });
  t.after(yes.stop);
  yes.live();
  yes.$("leave").click();
  await flush();
  assert.ok(yes.calls.some((c) => c.key === "POST /komino/api/rooms/ABCDEF/leave"));
  assert.equal(yes.socket.closed, true);
  assert.equal(yes.location.href, "/komino");
  // a closed socket doesn't reconnect
  yes.socket.drop();
  assert.equal(yes.sockets.length, 1);
});

test("a leave that fails says why and stays in the room", async (t) => {
  let answer = [500, { code: "error", message: "database error" }];
  const page = await boot({ routes: { "POST /komino/api/rooms/ABCDEF/leave": () => answer } });
  t.after(page.stop);
  page.live();
  page.$("leave").click();
  await flush();
  assert.equal(page.toast(), "database error");
  assert.equal(page.socket.closed, false);
  assert.equal(page.location.pathname, "/komino/r/ABCDEF");
  assert.notEqual(page.location.href, "/komino");
  // someone who already left in another tab is let out
  answer = [403, { code: "forbidden", message: "join the room first" }];
  page.$("leave").click();
  await flush();
  assert.equal(page.location.href, "/komino");
});

test("copy link and copy watch link use the clipboard, or show the link", async (t) => {
  const page = await boot();
  t.after(page.stop);
  page.$("copy").click();
  await flush();
  page.$("copy-watch").click();
  await flush();
  assert.deepEqual(page.clipboard, ["https://kominick.com/komino/r/ABCDEF", "https://kominick.com/komino/r/ABCDEF/watch"]);
  assert.equal(page.toast(), "link copied");

  const blocked = await boot({ clipboardFails: true });
  t.after(blocked.stop);
  blocked.$("copy-watch").click();
  await flush();
  assert.equal(blocked.toast(), "https://kominick.com/komino/r/ABCDEF/watch");
});

test("members show presence and tags; the host can remove and unban", async (t) => {
  const members = [
    member("p0", "ada"),
    member("p1", "bob", { present: false }),
    member("p2", "cy", { removed: true, left: true, present: false }),
    member("p3", "dee", { left: true }),
  ];
  const removedView = makeView(makeGame(), { members: [...members.slice(0, 1), member("p1", "bob", { removed: true })] });
  const page = await boot({
    view: makeView(makeGame(), { members }),
    routes: {
      "POST /komino/api/rooms/ABCDEF/remove": [200, removedView],
      "POST /komino/api/rooms/ABCDEF/unban": [403, { code: "forbidden", message: "only the host can unban players" }],
    },
  });
  t.after(page.stop);
  const rows = [...page.$("members").querySelectorAll("li")];
  assert.equal(rows.length, 3, "a player who left is hidden unless removed");
  assert.equal(rows[0].querySelector(".tag").textContent, "host, you");
  assert.ok(rows[0].querySelector(".dot.on"));
  assert.equal(rows[1].querySelector(".dot.on"), null);
  assert.equal(rows[2].querySelector(".tag").textContent, "removed");
  assert.equal(rows[0].querySelector("button"), null);

  rows[1].querySelector("button").click();
  await flush();
  assert.equal(page.confirms[0], "remove bob from the room?");
  assert.deepEqual(page.calls.at(-1), { key: "POST /komino/api/rooms/ABCDEF/remove", body: { player: "p1" } });
  // the returned view is applied
  const after = [...page.$("members").querySelectorAll("li")];
  assert.equal(after[1].querySelector("button").textContent, "unban");
  after[1].querySelector("button").click();
  await flush();
  assert.deepEqual(page.calls.at(-1), { key: "POST /komino/api/rooms/ABCDEF/unban", body: { player: "p1" } });
  assert.equal(page.toast(), "only the host can unban players");
});

test("a declined remove sends nothing, and a failed one says why", async (t) => {
  const page = await boot({ confirmAnswer: false });
  t.after(page.stop);
  page.$("members").querySelectorAll("li")[1].querySelector("button").click();
  await flush();
  assert.equal(page.calls.some((c) => c.key.endsWith("/remove")), false);

  const failing = await boot({ routes: { "POST /komino/api/rooms/ABCDEF/remove": [400, { message: "that player is not in this room" }] } });
  t.after(failing.stop);
  failing.$("members").querySelectorAll("li")[1].querySelector("button").click();
  await flush();
  assert.equal(failing.toast(), "that player is not in this room");
});

test("non-hosts get no member buttons", async (t) => {
  const page = await boot({ me: { id: "p1", name: "bob" }, view: makeView(makeGame({ me: 1 }), { me: "p1" }) });
  t.after(page.stop);
  assert.equal(page.$("members").querySelectorAll("button").length, 0);
});

test("the log describes every event kind", async (t) => {
  const kinds = [
    [{ kind: "start", player: "p0" }, "you started a game"],
    [{ kind: "ready", player: "p1" }, "bob is ready"],
    [{ kind: "ready", player: "p0" }, "you are ready"],
    [{ kind: "play" }, "play begins"],
    [{ kind: "draw", player: "p1" }, "bob drew a card"],
    [{ kind: "take", player: "p1", payload: { value: 5 } }, "bob took the 5"],
    [{ kind: "swap", player: "p1", payload: { slot: 0, discarded: 9 } }, "bob swapped into card 1, discarding 9"],
    [{ kind: "discard", player: "p0", payload: { value: 12 } }, "you discarded 12"],
    [{ kind: "peek", player: "p1", payload: { seat: 0, slot: 3 } }, "bob peeked at your card 4"],
    [{ kind: "blind_swap", player: "p0", payload: { target_seat: 1, target_slot: 1 } }, "you blind swapped with bob's card 2"],
    [{ kind: "look_swap", player: "p1", payload: { target_seat: 9, target_slot: 0 } }, "bob swapped with a card 1"],
    [{ kind: "skip", player: "p1" }, "bob skipped the move"],
    [{ kind: "match", player: "p1", payload: { ok: true, seat: 1, value: 4 } }, "bob matched bob's 4"],
    [{ kind: "match", player: "p1", payload: { ok: false, seat: 0, slot: 2 } }, "bob missed a match on your card 3 and took a penalty"],
    [{ kind: "give", player: "p1", payload: { seat: 1, slot: 2, target_seat: 0, target_slot: 0 } }, "bob gave card 3 to your card 1"],
    [{ kind: "komino", player: "p1" }, "bob called KOMINO"],
    [{ kind: "forfeit", player: "p9" }, "someone left the game"],
    [{ kind: "away_skip", player: "p1" }, "bob was away; turn skipped"],
    [{ kind: "away_skip", player: "p0" }, "you were away; turn skipped"],
    [{ kind: "timeout_skip", player: "p1" }, "bob ran out of time; turn skipped"],
    [{ kind: "scored", payload: { winners: ["p0", "p1"] } }, "game over: you, bob"],
    [{ kind: "scored", payload: {} }, "game over: no winner"],
    [{ kind: "mystery" }, "mystery"],
  ];
  const events = kinds.map(([e]) => ({ player: null, payload: {}, ...e }));
  const page = await boot({ view: makeView(makeGame(), { events }) });
  t.after(page.stop);
  const lines = [...page.$("log").querySelectorAll("li")].map((li) => li.textContent);
  assert.deepEqual(lines, kinds.map(([, text]) => text));
});

test("names are rendered as text", async (t) => {
  const page = await boot({ view: makeView(makeGame(), { members: [member("p0", "ada"), member("p1", "<b>x</b>")] }) });
  t.after(page.stop);
  assert.equal(page.doc.querySelector("b"), null);
  assert.ok(page.$("members").textContent.includes("<b>x</b>"));
});

test("stats list every player, marking those who left", async (t) => {
  const empty = await boot();
  t.after(empty.stop);
  assert.equal(empty.$("stats").textContent, "no games yet");

  const row = (player, name, wins) => ({
    player, name, games_played: 2, wins, komino_calls: 1, komino_wins: 0, matches: 3,
    failed_matches: 1, special_moves: 2, cards_interacted: 9, forfeits: 0,
  });
  const page = await boot({
    view: makeView(makeGame(), {
      members: [member("p0", "ada"), member("p1", "bob", { left: true })],
      stats: [row("p0", "ada", 2), row("p1", "bob", 0)],
    }),
  });
  t.after(page.stop);
  const cells = [...page.$("stats").querySelectorAll("tr")].map((tr) => [...tr.children].map((c) => c.textContent));
  assert.deepEqual(cells[0], ["player", "games", "wins", "calls", "call wins", "matches", "missed", "specials", "cards", "forfeits"]);
  assert.deepEqual(cells[1], ["ada", "2", "2", "1", "0", "3", "1", "2", "9", "0"]);
  assert.equal(cells[2][0], "bob (gone)");
});

test("the observer count shows only when someone is watching", async (t) => {
  const page = await boot();
  t.after(page.stop);
  assert.equal(page.$("observers").hidden, true);
  page.push(makeView(makeGame(), { observers: 3 }));
  assert.equal(page.$("observers").hidden, false);
  assert.equal(page.$("observers").textContent, "3 watching");
  assert.equal(page.doc.body.classList.contains("watching"), false);
});

test("a peeked card stays up until its deadline or hidden; others see the slot lit", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: 1_000_000 });
  const reveal = { id: "r1", seat: 1, slot: 2, until: 1_005_000 };
  const g = makeGame({ turn: 1, matchable: false, reveals: [reveal], peeked: [reveal, { seat: 0, slot: 0, until: 1_004_000 }] });
  const page = await boot({
    view: makeView(g),
    secrets: {
      "peek:r1": { cards: [{ seat: 1, slot: 2, v: 9 }] },
      "peek:r2": { cards: [{ seat: 1, slot: 1, v: 2 }] },
    },
  });
  t.after(page.stop);
  const peeked = (s, i) => page.slot(s, i).classList.contains("peeked");
  // the view only names the peek; the value comes sealed
  await page.settle(() => page.label(1, 2) === "bob's card 3: 9, peek other");
  assert.deepEqual(page.reveals().map((r) => [r.what, r.id]), [["peek", "r1"]]);
  assert.ok(peeked(1, 2));
  assert.ok(peeked(0, 0), "someone else's peek lights the slot");
  assert.ok(page.control("hide card"));

  page.live();
  page.control("hide card").click();
  assert.equal(page.label(1, 2), "bob's card 3, face down");
  assert.equal(peeked(1, 2), false);
  // the server ends the peek for everyone
  assert.equal(page.socket.sent.at(-1).type, "hide");
  // hidden means forgotten: no second fetch for the same peek
  page.push(makeView(g));
  assert.equal(page.label(1, 2), "bob's card 3, face down");
  assert.equal(page.reveals().length, 1);
  page.push(makeView(makeGame({ turn: 1, matchable: false })));
  assert.equal(page.control("hide card"), undefined);

  // a fresh peek flips back on its own at the server deadline
  const again = { id: "r2", seat: 1, slot: 1, until: 1_006_000 };
  const g2 = makeGame({ turn: 1, matchable: false, reveals: [again], peeked: [again] });
  page.push(makeView(g2));
  await page.settle(() => page.label(1, 1) === "bob's card 2: 2");
  t.mock.timers.tick(5999);
  page.push(makeView(g2));
  assert.equal(page.label(1, 1), "bob's card 2: 2", "up until the server deadline");
  t.mock.timers.tick(1);
  page.push(makeView(g2));
  assert.equal(page.label(1, 1), "bob's card 2, face down");
  assert.equal(peeked(1, 1), false);
  assert.equal(page.control("hide card"), undefined);
});

test("a peek the server already handed out is not an error", async (t) => {
  const reveal = { id: "r9", seat: 1, slot: 0, until: Date.now() + 60_000 };
  const page = await boot({
    view: makeView(makeGame({ turn: 1, reveals: [reveal] })),
    secrets: { "peek:r9": [409, { code: "already_revealed", message: "that peek was already revealed" }] },
  });
  t.after(page.stop);
  await page.settle(() => page.reveals().length === 1);
  await page.idle();
  assert.equal(page.toast(), null);
  assert.equal(page.label(1, 0), "bob's card 1, face down");
  // and it is not asked for again
  page.push(makeView(makeGame({ turn: 1, reveals: [reveal], deck_count: 3 })));
  assert.equal(page.reveals().length, 1);
});

test("a peek the server could not answer is asked for again", async (t) => {
  const reveal = { id: "r9", seat: 1, slot: 0, until: Date.now() + 60_000 };
  let reply = [500, { code: "error", message: "database error" }];
  const page = await boot({
    view: makeView(makeGame({ turn: 1, reveals: [reveal] })),
    secrets: { "peek:r9": () => reply },
  });
  t.after(page.stop);
  await page.settle(() => page.toast() === "database error");
  reply = { cards: [{ seat: 1, slot: 0, v: 5 }] };
  page.push(makeView(makeGame({ turn: 1, reveals: [reveal], deck_count: 3 })));
  await page.settle(() => page.label(1, 0) === "bob's card 1: 5");
  assert.equal(page.reveals().length, 2);
});

test("the slot light for someone else's peek fades after 5s", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: 2_000_000 });
  const page = await boot({ view: makeView(makeGame({ turn: 1, peeked: [{ seat: 1, slot: 0, until: 2_005_000 }] })) });
  t.after(page.stop);
  assert.ok(page.slot(1, 0).classList.contains("peeked"));
  assert.equal(page.control("hide card"), undefined);
  t.mock.timers.tick(5000);
  page.push(makeView(makeGame({ turn: 1, peeked: [{ seat: 1, slot: 0, until: 2_005_000 }] })));
  assert.equal(page.slot(1, 0).classList.contains("peeked"), false);
});

test("peek deadlines are read against the server clock, not when the view arrived", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: 5_000_000 });
  // this browser's clock is 4s behind the server, and the peek has 1s left
  const reveal = { id: "r3", seat: 1, slot: 0, until: 5_005_000 };
  const g = makeGame({ turn: 1, matchable: false, reveals: [reveal], peeked: [reveal, { seat: 0, slot: 3, until: 5_005_000 }] });
  const page = await boot({
    view: makeView(g, { server_now: 5_004_000 }),
    secrets: { "peek:r3": { cards: [{ seat: 1, slot: 0, v: 11 }] } },
  });
  t.after(page.stop);
  await page.settle(() => page.label(1, 0) === "bob's card 1: 11, blind swap");
  assert.ok(page.slot(0, 3).classList.contains("peeked"));
  t.mock.timers.tick(1000);
  page.push(makeView(g, { server_now: 5_005_000 }));
  assert.equal(page.slot(1, 0).getAttribute("aria-label"), "bob's card 1, face down");
  assert.equal(page.slot(0, 3).classList.contains("peeked"), false);
});

test("countdowns use the server clock", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: 7_000_000 });
  // this browser runs 10s fast; the server says 20s remain
  const page = await boot({
    view: makeView(makeGame({ turn: 1, away_deadline: 6_990_000 + 20_000 }), { server_now: 6_990_000 }),
  });
  t.after(page.stop);
  assert.equal(page.$("status").textContent, "bob's turn (away, skipping in 20s)");
  page.push(makeView(makeGame({ status: "scoring", score_at: 6_990_000 + 2_000 }), { server_now: 6_990_000 }));
  assert.equal(page.$("status").textContent, "scoring in 2s, last chance to match");
});

test("an away player's countdown shows", async (t) => {
  const page = await boot({ view: makeView(makeGame({ turn: 1, away_deadline: Date.now() + 29_900 })) });
  t.after(page.stop);
  assert.equal(page.$("status").textContent, "bob's turn (away, skipping in 30s)");
});

test("scoring flips every hand and names the winners", async (t) => {
  const g = makeGame({
    status: "scored",
    seats: [seat("p0", [1, 2, 3, 4], { score: 10, won: false }), seat("p1", [0, 0, 1, -1], { score: 0, won: true })],
  });
  const page = await boot({ view: makeView(g) });
  t.after(page.stop);
  assert.equal(page.doc.querySelectorAll(".table .card svg text.corner").length, 2 * 9, "every hand and the discard face up");
  assert.equal(page.$("status").textContent, "game over. winner: bob");
  const scores = [...page.doc.querySelectorAll(".score")].map((s) => s.textContent);
  assert.deepEqual(scores, ["0 won", "10"]);
  assert.ok(page.doc.querySelector(".score.won"));
  assert.equal(page.controls().includes("KOMINO"), true);

  g.seats[0].won = true;
  page.push(makeView(g));
  assert.equal(page.$("status").textContent, "game over. winner: you, bob");
  g.seats.forEach((s) => (s.won = false));
  page.push(makeView(g));
  assert.equal(page.$("status").textContent, "game over");
});

test("countdowns tick down while a game runs", async (t) => {
  t.mock.timers.enable({ apis: ["setInterval", "Date"], now: 3_000_000 });
  const page = await boot({ view: makeView(makeGame({ status: "peeking", ready_deadline: 3_030_000 })) });
  t.after(page.stop);
  assert.match(page.$("status").textContent, /play starts in 30s/);
  t.mock.timers.tick(1000);
  assert.match(page.$("status").textContent, /play starts in 29s/);
  t.mock.timers.tick(40_000);
  assert.match(page.$("status").textContent, /play starts in 0s/);
});

/** Lay the page out with the hand ending `under` px below the action bar's top. */
const layout = (under) => (doc) => {
  const box = (bottom, top) => () => ({ left: 0, right: 0, width: 0, height: 0, top, bottom });
  doc.getElementById("actionbar").getBoundingClientRect = box(844, 700);
  const query = doc.querySelector.bind(doc);
  doc.querySelector = (css) => {
    const el = query(css);
    if (el && css.startsWith("#table .hand")) el.getBoundingClientRect = box(700 + under, 500);
    return el;
  };
};

test("a new game scrolls your hand clear of the action bar, once (UI-45)", async (t) => {
  const peeking = { status: "peeking", ready_deadline: Date.now() + 9_000 };
  const page = await boot({ view: makeView(null), before: layout(150) });
  t.after(page.stop);
  page.live();
  assert.deepEqual(page.scrolls, []);
  page.push(makeView(makeGame(peeking)));
  assert.deepEqual(page.scrolls, [{ top: 162, behavior: "smooth" }]);
  // the player may have scrolled away since
  page.push(makeView(makeGame({ turn_seq: 6 })));
  page.push(makeView(makeGame({ status: "scored" })));
  assert.equal(page.scrolls.length, 1);
  page.push(makeView(makeGame({ id: 2, ...peeking })));
  assert.equal(page.scrolls.length, 2);
});

test("coming back to a game finds your hand too, without motion if that is asked for (UI-45)", async (t) => {
  const page = await boot({ before: layout(40), reducedMotion: true });
  t.after(page.stop);
  assert.deepEqual(page.scrolls, [{ top: 52, behavior: "auto" }]);
  const fits = await boot({ before: layout(-10) });
  t.after(fits.stop);
  assert.deepEqual(fits.scrolls, []);
  const observer = await boot({ path: "/komino/r/ABCDEF/watch", view: makeView(makeGame({ me: null })), before: layout(150) });
  t.after(observer.stop);
  assert.deepEqual(observer.scrolls, []);
});

test("the screen stays on while you are in a game (UI-46)", async (t) => {
  const wakeLock = fakeWakeLock();
  const page = await boot({ view: makeView(null), wakeLock });
  t.after(page.stop);
  page.live();
  assert.equal(wakeLock.asked, 0);
  page.push(makeView(makeGame()));
  page.push(makeView(makeGame({ turn_seq: 6 })));
  await flush();
  assert.deepEqual([wakeLock.asked, wakeLock.held], [1, 1]);
  // the browser drops the lock of a hidden page, which asks again once shown
  page.setHidden(true);
  wakeLock.drop();
  page.push(makeView(makeGame({ turn_seq: 7 })));
  assert.equal(wakeLock.asked, 1);
  page.setHidden(false);
  page.push(makeView(makeGame({ turn_seq: 8 })));
  await flush();
  assert.deepEqual([wakeLock.asked, wakeLock.held], [2, 1]);
  page.push(makeView(makeGame({ status: "scored" })));
  await flush();
  assert.equal(wakeLock.held, 0);
  // and it goes when the page is done with the room
  page.push(makeView(makeGame({ id: 2 })));
  await flush();
  assert.equal(wakeLock.held, 1);
  page.socket.receive({ type: "removed" });
  await flush();
  assert.equal(wakeLock.held, 0);
});

test("a refused screen lock is left at that (UI-46)", async (t) => {
  const wakeLock = fakeWakeLock({ refuse: true });
  const page = await boot({ wakeLock });
  t.after(page.stop);
  page.live();
  await flush();
  page.push(makeView(makeGame({ turn_seq: 6 })));
  assert.equal(wakeLock.asked, 1);
  page.push(makeView(makeGame({ status: "scored" })));
  await flush();
  assert.equal(wakeLock.held, 0);
});
