// What is playing, and the buttons that control it (spec/spotie.md SPOT-11 to
// SPOT-14).
import { test } from "node:test";
import assert from "node:assert/strict";
import { boot, refusal, spot, HARBOR, EBB } from "../helpers.mjs";

test("shows the song, where it is, and what it plays on", async () => {
  const p = await boot();
  assert.equal(p.text("title"), "Harbor Lights");
  assert.equal(p.text("artists"), "Ana Ferreira, Low Field");
  assert.equal(p.text("device"), "Playing on Living room");
  assert.equal(p.win.document.title, "Harbor Lights - spotie");
  assert.equal(p.$("art").src, "https://i.example/300");
  assert.equal(p.$("art").alt, "Cover of Salt Pond");
  assert.equal(p.$("art").hidden, false);
  assert.equal(p.text("at"), "1:11");
  assert.equal(p.text("total"), "4:07");
  assert.equal(p.text("toggle"), "Pause");
  assert.equal(p.$("notice").hidden, true);
  // a mark each minute
  assert.equal(p.$("minutes").children.length, 4);
  const [poll] = p.polls();
  assert.equal(poll.headers.Authorization, "Bearer token-1");
  assert.equal(poll.query.additional_types, "track,episode");
  assert.equal(poll.signal.ms, 10000);
});

test("the playhead runs between answers and stands still while paused", async () => {
  const p = await boot();
  const now = () => parseFloat(p.$("band").style.getPropertyValue("--now"));
  assert.ok(Math.abs(now() - (71 / 247) * 100) < 0.01);
  await p.advance(3000);
  assert.equal(p.text("at"), "1:14");
  assert.ok(Math.abs(now() - (74 / 247) * 100) < 0.01);
  assert.equal(p.$("scrub").getAttribute("aria-valuenow"), "74");
  assert.equal(p.$("scrub").getAttribute("aria-valuemax"), "247");
  assert.equal(p.$("scrub").getAttribute("aria-valuetext"), "1:14 of 4:07");

  await p.click("toggle");
  assert.equal(p.text("device"), "Paused on Living room");
  assert.equal(p.text("toggle"), "Play");
  await p.advance(60000);
  assert.equal(p.text("at"), "1:14");
});

test("nothing playing says what to do, and a song shows up by itself", async () => {
  const p = await boot({ player: null });
  assert.equal(p.text("title"), "Nothing playing");
  assert.equal(p.text("artists"), "Start a song in Spotify on any device and it shows up here.");
  assert.equal(p.text("device"), "");
  assert.equal(p.$("art").hidden, true);
  assert.equal(p.$("art").getAttribute("src"), null);
  assert.equal(p.win.document.title, "spotie");
  for (const id of ["toggle", "back", "fwd", "loop-toggle", "start", "start-here", "end-more"]) {
    assert.equal(p.$(id).disabled, true, id);
  }
  // the band isn't there to press either
  await p.drag("scrub", 100);
  assert.equal(await p.key("scrub", "ArrowRight"), false);
  assert.equal(await p.key("handle-start", "ArrowRight"), false);
  assert.deepEqual(p.commands(), []);

  p.spotify.device = { id: "d2", name: "Phone" };
  await p.advance(5000);
  assert.equal(p.text("title"), "Harbor Lights");
  assert.equal(p.$("toggle").disabled, false);
  assert.equal(p.$("start").disabled, false);
});

test("the next song shows up soon after it starts", async () => {
  const p = await boot({ player: { at: 245500 } });
  await p.advance(1500);
  p.spotify.start(EBB);
  await p.advance(1000);
  assert.equal(p.text("title"), "Ebb");
  assert.equal(p.text("total"), "3:00");
  assert.equal(p.$("minutes").children.length, 2);
});

test("ads, local files, and podcast episodes", async () => {
  const p = await boot({ player: { item: null } });
  assert.equal(p.text("title"), "An ad");
  assert.equal(p.text("device"), "Playing on Living room");
  assert.equal(p.$("toggle").disabled, true);

  // no id, no cover
  p.spotify.start({ ...HARBOR, id: null, uri: "spotify:local:x", album: { name: "", images: [] } });
  await p.advance(5000);
  assert.equal(p.text("title"), "Harbor Lights");
  assert.equal(p.$("art").hidden, true);
  assert.equal(p.$("toggle").disabled, false);

  p.spotify.start({
    uri: "spotify:episode:e1",
    name: "Tides, part 2",
    duration_ms: 2 * 3600 * 1000,
    show: { name: "Coast" },
    images: [{ url: "https://i.example/show", width: 640 }],
  });
  await p.advance(5000);
  assert.equal(p.text("title"), "Tides, part 2");
  assert.equal(p.text("artists"), "Coast");
  assert.equal(p.$("art").src, "https://i.example/show");
  assert.equal(p.$("art").alt, "");
  // a mark each quarter of an hour
  assert.equal(p.$("minutes").children.length, 7);
});

test("the buttons control the device, and show it right away", async () => {
  const p = await boot();
  p.spotify.delay = 300;
  await p.click("fwd");
  assert.equal(p.text("at"), "1:16");
  await p.advance(300);
  await p.click("back");
  assert.equal(p.text("at"), "1:11");
  await p.advance(300);
  await p.click("toggle");
  assert.equal(p.text("toggle"), "Play");
  await p.advance(300);
  await p.click("toggle");
  assert.equal(p.text("toggle"), "Pause");
  await p.advance(300);
  assert.deepEqual(p.commands(), ["seek 76000", "seek 71300", "pause", "play"]);
  assert.ok(p.calls.filter((c) => c.method === "PUT").every((c) => c.query.device_id === "d1"));
  assert.equal(p.$("notice").hidden, true);
});

test("a device without an id is still controlled", async () => {
  const p = await boot({ player: { device: { id: null, name: "Car" } } });
  await p.click("toggle");
  const [pause] = p.calls.filter((c) => c.method === "PUT");
  assert.deepEqual(pause.query, {});
});

test("an answer from before a command changes nothing", async () => {
  const p = await boot();
  // asked just before the press, answered after it
  p.spotify.delay = 200;
  await p.advance(5050);
  const playing = { device: p.spotify.device, item: HARBOR, is_playing: true, progress_ms: 76000 };
  p.spotify.next.push(new Response(JSON.stringify(playing)));
  await p.click("toggle");
  assert.equal(p.text("toggle"), "Play");
  await p.advance(200);
  assert.equal(p.text("toggle"), "Play");
  // and once things settled, Spotify is right again
  p.spotify.playing = true;
  await p.advance(6000);
  assert.equal(p.text("toggle"), "Pause");
});

test("a refused command says why, until something works", async () => {
  const p = await boot();
  p.spotify.next.push(refusal(403, "PREMIUM_REQUIRED"));
  await p.click("toggle");
  assert.equal(p.text("notice"), "Spotify only lets Premium accounts do that from here.");
  assert.equal(p.$("notice").className, "notice error");
  // it was asked again right away, and it is still playing
  assert.equal(p.text("toggle"), "Pause");
  await p.advance(10000);
  assert.equal(p.$("notice").hidden, false);
  await p.click("toggle");
  assert.equal(p.$("notice").hidden, true);
  assert.equal(p.text("toggle"), "Play");
});

test("refusals without a known reason", async () => {
  const p = await boot();
  p.spotify.next.push(refusal(403, "UNKNOWN", "Restriction violated"));
  await p.click("fwd");
  assert.equal(p.text("notice"), "Restriction violated");
  p.spotify.next.push(new Response("<html>", { status: 502 }));
  await p.click("fwd");
  assert.equal(p.text("notice"), "Spotify answered 502.");
});

test("a lost connection is noticed and forgotten", async () => {
  const p = await boot();
  p.spotify.next.push(new TypeError("NetworkError when attempting to fetch resource."));
  await p.advance(5000);
  assert.equal(p.text("notice"), "Can't reach Spotify. Trying again in a moment.");
  await p.advance(5000);
  assert.equal(p.$("notice").hidden, true);
});

test("holds off for as long as Spotify asks", async () => {
  const p = await boot();
  p.spotify.next.push(refusal(429, undefined, "API rate limit exceeded", { "retry-after": "20" }));
  await p.advance(5000);
  assert.equal(p.text("notice"), "Spotify is busy. Trying again in a moment.");
  const asked = p.polls().length;
  await p.advance(19000);
  assert.equal(p.polls().length, asked);
  await p.advance(6000);
  assert.ok(p.polls().length > asked);
  assert.equal(p.$("notice").hidden, true);

  // half a minute when it doesn't say
  p.spotify.next.push(refusal(429));
  await p.advance(5000);
  const again = p.polls().length;
  await p.advance(29000);
  assert.equal(p.polls().length, again);
});

test("a token that ran out is replaced once", async () => {
  const p = await boot();
  let tokens = 1;
  p.answers["/spot/api/token"] = () => new Response(JSON.stringify({ token: `token-${(tokens += 1)}` }));
  p.spotify.next.push(refusal(401));
  await p.click("toggle");
  assert.equal(p.$("notice").hidden, true);
  const sent = p.calls.filter((c) => c.method === "PUT").map((c) => c.headers.Authorization);
  assert.deepEqual(sent, ["Bearer token-1", "Bearer token-2"]);

  p.spotify.next.push(refusal(401), refusal(401, undefined, "Bad token"));
  await p.click("toggle");
  assert.equal(p.text("notice"), "Bad token");
});

test("signed out, it says so and stops asking", async () => {
  const p = await boot({ site: { "/spot/api/token": "signed out" } });
  assert.equal(p.text("notice"), "Your Spotify sign in ran out. Sign in again");
  assert.equal(p.$("notice").querySelector("a").getAttribute("href"), "/spot/login?redirect=/spot");
  const calls = p.calls.length;
  await p.advance(60000);
  assert.equal(p.calls.length, calls);

  // signed in again in another tab
  p.answers["/spot/api/token"] = { token: "token-2" };
  await p.hide(true);
  await p.hide(false);
  assert.equal(p.$("notice").hidden, true);
  assert.equal(p.text("title"), "Harbor Lights");
});

test("a problem on this site isn't taken for being signed out", async () => {
  const p = await boot({ site: { "/spot/api/token": () => new Response("{}", { status: 500 }) } });
  assert.equal(p.text("notice"), "Something went wrong here. Trying again in a moment.");
  p.answers["/spot/api/token"] = { token: "token-2" };
  await p.advance(5000);
  assert.equal(p.text("title"), "Harbor Lights");
});

test("rests while the tab is hidden", async () => {
  const p = await boot();
  await p.hide(true);
  const calls = p.calls.length;
  await p.advance(60000);
  assert.equal(p.calls.length, calls);
  p.spotify.start(EBB);
  await p.hide(false);
  assert.equal(p.text("title"), "Ebb");
});

test("dragging along the band seeks where it is let go", async () => {
  const p = await boot();
  await p.pointer("scrub", "down", 100);
  assert.equal(p.text("at"), "1:40");
  await p.pointer("scrub", "move", 150);
  await p.advance(1000);
  assert.equal(p.text("at"), "2:30", "it stays under the finger while the song goes on");
  assert.deepEqual(p.commands(), []);
  await p.pointer("scrub", "up", 150);
  assert.deepEqual(p.commands(), ["seek 150000"]);
  assert.equal(p.text("at"), "2:30");

  // past the ends
  await p.drag("scrub", 200, 400);
  await p.drag("scrub", 200, -50);
  assert.deepEqual(p.commands().slice(1), ["seek 247000", "seek 0"]);
});

test("a swipe that scrolls the page, or another button, doesn't seek", async () => {
  const p = await boot();
  await p.pointer("scrub", "down", 200);
  await p.pointer("scrub", "cancel", 200);
  assert.equal(p.text("at"), "1:11");
  await p.pointer("scrub", "up", 200);
  await p.pointer("scrub", "move", 210);
  await p.pointer("scrub", "down", 200, 2);
  await p.pointer("scrub", "up", 200, 2);
  await p.pointer("scrub", "cancel", 200);
  assert.equal(p.text("at"), "1:11");
  assert.deepEqual(p.commands(), []);
});

test("the band answers to the keyboard", async () => {
  const p = await boot();
  for (const key of ["ArrowRight", "ArrowUp", "ArrowLeft", "PageUp", "PageDown"]) {
    assert.equal(await p.key("scrub", key), true, key);
  }
  assert.deepEqual(p.commands(), ["seek 76000", "seek 81000", "seek 76000", "seek 106000", "seek 76000"]);
  assert.equal(await p.key("scrub", "Tab"), false);
});

test("the loop color comes from the cover", async () => {
  const loop = (p) => p.win.document.documentElement.style.getPropertyValue("--loop");
  const orange = [230, 110, 40, 255, 240, 240, 240, 255, 5, 5, 6, 255];
  const p = await boot({ pixels: orange });
  assert.equal(loop(p), "");
  p.$("art").dispatchEvent(new p.win.Event("load"));
  const light = loop(p);
  assert.match(light, /^hsl\(22 79% \d+%\)$/);
  assert.match(p.win.document.documentElement.style.getPropertyValue("--loop-wash"), /^hsl\(22 79% \d+% \/ 0.26\)$/);
  await p.darken();
  assert.notEqual(loop(p), light);
  p.$("art").dispatchEvent(new p.win.Event("error"));
  // a song without a cover goes back to the page's own
  p.spotify.start({ ...EBB, album: { name: "", images: [] } });
  await p.advance(5000);
  assert.equal(loop(p), "");

  // one that can't be read, and one without color
  const tainted = await boot();
  tainted.$("art").dispatchEvent(new tainted.win.Event("load"));
  assert.equal(loop(tainted), "");
  const gray = await boot({ pixels: [128, 128, 128, 255, 90, 92, 91, 255] });
  gray.$("art").dispatchEvent(new gray.win.Event("load"));
  assert.equal(loop(gray), "");
});

test("button text reads on every color", () => {
  const lum = (r, g, b) => {
    const lin = (c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
    return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
  };
  const rgb = (h, s, l) => {
    const a = s * Math.min(l, 1 - l);
    const f = (n) => l - a * Math.max(-1, Math.min(((n + h / 30) % 12) - 3, 9 - ((n + h / 30) % 12), 1));
    return [f(0), f(8), f(4)];
  };
  for (const [dark, on] of [[false, lum(1, 1, 1)], [true, lum(0x16 / 255, 0x13 / 255, 0x2a / 255)]]) {
    for (let hue = 0; hue < 360; hue += 5) {
      const pixel = rgb(hue, 0.9, 0.5).map((c) => c * 255);
      const { h, s, l } = spot.accentOf([...pixel, 255], dark);
      assert.ok(Math.abs(h - hue) <= 1 || Math.abs(h - hue) >= 359, `${hue} became ${h}`);
      const lums = [lum(...rgb(h, s / 100, l / 100)), on].sort((a, b) => b - a);
      const ratio = (lums[0] + 0.05) / (lums[1] + 0.05);
      assert.ok(ratio >= 4.49, `hue ${hue}, dark ${dark}: ${ratio.toFixed(2)}`);
    }
  }
});

test("covers and credits", () => {
  assert.equal(spot.coverOf(HARBOR), "https://i.example/300");
  assert.equal(spot.coverOf({ album: { images: [{ url: "only", width: 64 }] } }), "only");
  assert.equal(spot.coverOf({}), "");
  assert.equal(spot.creditOf(HARBOR), "Ana Ferreira, Low Field");
  assert.equal(spot.creditOf({}), "");
});
