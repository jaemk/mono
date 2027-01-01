// Playing a song from the lists (spec/spotie.md SPOT-25 and SPOT-26).
import { test } from "node:test";
import assert from "node:assert/strict";
import { boot, refusal, HARBOR, EBB } from "../helpers.mjs";

const saved = (song) => ({ spotify_id: song.id, name: song.name, artist_names: ["Ana Ferreira"], count: 2 });
const site = {
  "/spot/api/recent": { recent: [EBB, HARBOR].map((s) => ({ ...saved(s), played_at: "2026-12-24T17:00:00Z" })) },
  "/spot/api/songs": { songs: [HARBOR, EBB].map(saved) },
};
const button = (p, list, song) => p.$(list).querySelector(`[data-uri="${song.uri}"]`);
const press = async (p, list, song) => {
  button(p, list, song).click();
  await p.settle();
};
/** The songs that were started, and on which device. */
const started = (p) => p.calls.filter((c) => c.method === "PUT" && c.body).map((c) => [...c.body.uris, c.query.device_id]);
/** The names marked as playing. */
const marked = (p) => [...p.win.document.querySelectorAll("[aria-current]")].map((b) => b.textContent);

test("a press on a song plays it where Spotify is playing", async () => {
  const p = await boot({ site });
  assert.equal(button(p, "recent", EBB).getAttribute("aria-label"), "Play Ebb by Ana Ferreira");
  assert.deepEqual(marked(p), ["Harbor Lights", "Harbor Lights"], "in both lists");

  await press(p, "recent", EBB);
  assert.deepEqual(started(p), [[EBB.uri, "d1"]]);
  const [call] = p.calls.filter((c) => c.body);
  assert.equal(call.path, "/play");
  assert.equal(call.headers["Content-Type"], "application/json");
  // the row says so before the player does, which waits for Spotify
  assert.deepEqual(marked(p), ["Ebb", "Ebb"]);
  assert.equal(p.text("title"), "Harbor Lights");
  await p.advance(1100);
  assert.equal(p.text("title"), "Ebb");
  assert.deepEqual(marked(p), ["Ebb", "Ebb"]);

  await press(p, "songs", HARBOR);
  await p.advance(1100);
  assert.equal(p.text("title"), "Harbor Lights");

  // the one that plays starts over
  await p.advance(20000);
  await press(p, "songs", HARBOR);
  assert.equal(started(p).length, 3);
  await p.advance(1100);
  assert.equal(p.text("at"), "0:01");
});

test("the mark follows what Spotify plays", async () => {
  const p = await boot({ site });
  p.spotify.start(EBB);
  await p.advance(5000);
  assert.deepEqual(marked(p), ["Ebb", "Ebb"]);
  p.spotify.start({ ...HARBOR, id: "t3", uri: "spotify:track:t3" });
  await p.advance(5000);
  assert.deepEqual(marked(p), []);
});

test("with nothing playing, it plays on a device that has Spotify open", async () => {
  const phone = { id: "d2", name: "Phone", is_active: false, is_restricted: false };
  const tv = { id: "d3", name: "TV", is_active: false, is_restricted: true };
  const p = await boot({ player: null, site });
  p.spotify.idle = [tv, phone];
  await press(p, "songs", EBB);
  await p.advance(1100);
  assert.deepEqual(started(p), [[EBB.uri, "d2"]]);
  assert.equal(p.text("title"), "Ebb");
  assert.equal(p.text("device"), "Playing on Phone");

  // the active one goes first
  const q = await boot({ player: null, site });
  q.spotify.idle = [phone, { ...phone, id: "d4", is_active: true }];
  await press(q, "songs", EBB);
  assert.deepEqual(started(q), [[EBB.uri, "d4"]]);
});

test("without a device, it says to open Spotify", async () => {
  const p = await boot({ player: null, site });
  await press(p, "songs", EBB);
  assert.equal(p.text("notice"), "Spotify isn't open on any device. Open it, then pick the song again.");
  assert.deepEqual(p.shown, ["notice"]);
  assert.deepEqual([started(p), marked(p)], [[], []]);
  // which works after that
  p.spotify.idle = [{ id: "d2", name: "Phone" }];
  await press(p, "songs", EBB);
  assert.deepEqual(started(p), [[EBB.uri, "d2"]]);
  assert.equal(p.$("notice").hidden, true);
});

test("a song that can't be started says why", async () => {
  const p = await boot({ site });
  p.spotify.next = [refusal(403, "PREMIUM_REQUIRED")];
  await press(p, "recent", EBB);
  assert.equal(p.text("notice"), "Spotify only lets Premium accounts do that from here.");
  assert.deepEqual(p.shown, ["notice"]);
  assert.deepEqual(marked(p), ["Harbor Lights", "Harbor Lights"]);
});

test("the last of quick picks plays, and a second press on one sends it once", async () => {
  const p = await boot({ player: null, site });
  p.spotify.idle = [{ id: "d2", name: "Phone" }];
  p.spotify.delay = 300;
  // a poll asked for before the pick, and answered while it looks for a device
  await p.advance(4900);
  await press(p, "songs", HARBOR);
  await press(p, "songs", HARBOR);
  assert.equal(p.calls.filter((c) => c.path === "/devices").length, 1);
  await press(p, "songs", EBB);
  assert.deepEqual(marked(p), ["Ebb", "Ebb"]);
  await p.advance(3000);
  assert.deepEqual(started(p), [[EBB.uri, "d2"]]);
  assert.equal(p.text("title"), "Ebb");
});

test("a pick outlasts a poll that answers while it looks for a device", async () => {
  const p = await boot({ player: null, site });
  p.spotify.idle = [{ id: "d2", name: "Phone" }];
  p.spotify.delay = 300;
  await p.advance(4900);
  await press(p, "songs", EBB);
  p.spotify.delay = 150;
  await p.advance(280);
  assert.deepEqual(marked(p), ["Ebb", "Ebb"]);
  await p.advance(3000);
  assert.deepEqual(started(p), [[EBB.uri, "d2"]]);
});

test("picking a song ends the loop", async () => {
  const p = await boot({ site });
  await p.click("loop-toggle");
  await press(p, "songs", EBB);
  assert.equal(p.text("loop-toggle"), "Start looping");
  await p.advance(1100);
  assert.equal(p.$("notice").hidden, true);
  assert.equal(p.text("loop-span"), "Loop 0:01 to 0:11");
});

test("the keyboard stays on a song when the lists load again", async () => {
  const p = await boot({ site });
  // the list loads again once another song was played
  const played = async (at) => {
    p.answers["/spot/api/recent"] = { recent: [{ ...saved(EBB), played_at: at }] };
    await p.advance(65000);
  };
  button(p, "songs", EBB).focus();
  await played("2026-12-24T18:00:10Z");
  assert.ok(p.calls.filter((c) => c.path === "/spot/api/songs").length > 1);
  assert.equal(p.win.document.activeElement, button(p, "songs", EBB));
  // unless it is gone from there
  p.answers["/spot/api/songs"] = { songs: [saved(HARBOR)] };
  await played("2026-12-24T18:01:10Z");
  assert.equal(p.win.document.activeElement, p.win.document.body);
});

test("a press between the songs does nothing", async () => {
  const p = await boot({ site });
  await p.click("songs");
  assert.deepEqual(started(p), []);
});

test("Spotify is one press away", async () => {
  const p = await boot();
  const link = [...p.win.document.querySelectorAll("a")].find((a) => a.textContent === "Open Spotify");
  assert.equal(link.href, "https://open.spotify.com/");
  assert.equal(link.target, "_blank");
});
