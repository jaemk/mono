// Looping a passage (spec/spotie.md SPOT-15 to SPOT-19).
import { test } from "node:test";
import assert from "node:assert/strict";
import { boot, refusal, spot, EBB } from "../helpers.mjs";

const passage = (p) => `${p.$("start").value} to ${p.$("end").value}`;
/** When each jump back was asked for, in ms since the first. */
const jumps = (p) => {
  const seeks = p.calls.filter((c) => c.path === "/seek");
  return seeks.map((c) => c.at - seeks[0].at);
};

test("a song starts with a passage from where it is", async () => {
  const p = await boot();
  assert.equal(passage(p), "1:11 to 1:21");
  assert.equal(p.text("loop-span"), "Loop 1:11 to 1:21");
  assert.equal(p.text("count"), "Plays these 10 seconds 10 times");
  assert.equal(p.$("region").hidden, false);
  assert.ok(Math.abs(parseFloat(p.$("band").style.getPropertyValue("--start")) - (71 / 247) * 100) < 0.01);
  // it stays while the song goes on, and the next one gets its own
  await p.advance(20000);
  assert.equal(passage(p), "1:11 to 1:21");
  p.spotify.start(EBB);
  await p.advance(5000);
  assert.match(passage(p), /^0:0\d to 0:1\d$/);

  const none = await boot({ player: null });
  assert.equal(passage(none), " to ");
  assert.equal(none.$("handle-start").hidden, true);
  assert.equal(none.$("pips").hidden, true);
  assert.equal(none.text("count"), "");
});

test("plays the passage ten times, each as long as it is, and goes on", async () => {
  const p = await boot();
  // the way to Spotify and back isn't added to a pass
  p.spotify.delay = 400;
  await p.click("loop-toggle");
  assert.equal(p.text("loop-toggle"), "Stop looping");
  assert.equal(p.text("count"), "9 more after this one");
  assert.equal(p.$("pips").querySelectorAll(".left").length, 9);
  await p.advance(95000);
  assert.deepEqual(jumps(p), [0, 10000, 20000, 30000, 40000, 50000, 60000, 70000, 80000, 90000]);
  assert.ok(p.commands().every((c) => c === "seek 71000"));
  assert.equal(p.text("count"), "Last time around");

  await p.advance(10000);
  assert.equal(p.text("loop-toggle"), "Start looping");
  assert.equal(p.$("pips").querySelectorAll(".left").length, 10);
  assert.equal(p.commands().length, 10);
  assert.equal(p.spotify.playing, true);
  assert.equal(p.$("notice").hidden, true);
});

test("starts the song when it was paused", async () => {
  const p = await boot({ player: { playing: false } });
  await p.click("loop-toggle");
  assert.deepEqual(p.commands(), ["seek 71000", "play"]);
  assert.equal(p.text("toggle"), "Pause");
  await p.advance(10000);
  assert.deepEqual(p.commands(), ["seek 71000", "play", "seek 71000"]);
});

test("stops when asked to, or when the song is paused here", async () => {
  const p = await boot();
  await p.click("loop-toggle");
  await p.click("loop-toggle");
  assert.equal(p.text("loop-toggle"), "Start looping");
  await p.advance(30000);
  assert.deepEqual(p.commands(), ["seek 71000"]);

  await p.click("loop-toggle");
  await p.click("toggle");
  assert.equal(p.text("loop-toggle"), "Start looping");
  await p.advance(30000);
  assert.deepEqual(p.commands().slice(1), ["seek 71000", "pause"]);
  assert.equal(p.$("notice").hidden, true);
});

test("stops when the song isn't the one to loop anymore", async () => {
  for (const [change, why] of [
    [(s) => s.start(EBB), "Stopped looping: the song changed."],
    [(s) => (s.playing = false), "Stopped looping: it was paused in Spotify."],
    [(s) => (s.device = null), "Stopped looping: nothing is playing."],
  ]) {
    const p = await boot();
    await p.click("loop-toggle");
    await p.advance(2000);
    change(p.spotify);
    await p.advance(5000);
    assert.equal(p.text("notice"), why);
    assert.equal(p.$("notice").className, "notice");
    assert.equal(p.text("loop-toggle"), "Start looping");
    await p.advance(30000);
    assert.deepEqual(p.commands(), ["seek 71000"], "it left the new song alone");
  }
});

test("a jump back that fails stops the loop", async () => {
  const p = await boot();
  await p.click("loop-toggle");
  await p.advance(9000);
  p.spotify.next.push(refusal(404, "NO_ACTIVE_DEVICE"));
  // the poll at 10 s comes after the jump back
  await p.advance(1000);
  assert.equal(p.text("notice"), "Nothing is playing. Start a song in Spotify first.");
  assert.equal(p.text("loop-toggle"), "Start looping");
});

test("follows the song when something else moved it", async () => {
  const p = await boot();
  await p.click("loop-toggle");
  await p.advance(2000);
  // moved back 30 seconds in Spotify
  p.spotify.jump(41000);
  await p.advance(3000);
  assert.equal(p.text("at"), "0:44");
  await p.advance(35500);
  assert.deepEqual(p.commands(), ["seek 71000"]);
  await p.advance(1500);
  assert.deepEqual(p.commands(), ["seek 71000", "seek 71000"]);
});

test("moving an end while it loops counts right away", async () => {
  const p = await boot();
  await p.click("loop-toggle");
  await p.advance(5000);
  // 1:21 becomes 1:18
  for (let i = 0; i < 3; i++) await p.click("end-less");
  await p.advance(2000);
  assert.equal(p.commands().length, 2);
  assert.deepEqual(jumps(p), [0, 7000]);
  // behind where the song is: back to the start at once
  await p.advance(5000);
  await p.type("end", "1:14");
  await p.advance(0);
  assert.deepEqual(jumps(p), [0, 7000, 12000]);
});

test("a passage at the end jumps back before the next song starts", async () => {
  const p = await boot();
  await p.type("end", "9:99");
  await p.type("start", "4:00");
  assert.equal(passage(p), "4:00 to 4:07");
  await p.click("loop-toggle");
  await p.advance(13000);
  assert.deepEqual(jumps(p), [0, 6000, 12000]);
});

test("keeps going in a hidden tab, and watches the song there", async () => {
  const p = await boot();
  await p.click("loop-toggle");
  await p.hide(true);
  await p.advance(21000);
  assert.deepEqual(jumps(p), [0, 10000, 20000]);
  p.spotify.start(EBB);
  await p.advance(60000);
  assert.equal(p.commands().length, 3);
  await p.hide(false);
  assert.equal(p.text("notice"), "Stopped looping: the song changed.");
});

test("keeps the screen on while it loops", async () => {
  const locks = [];
  const wakeLock = {
    async request() {
      const lock = {
        released: false,
        gone: () => {},
        release() {
          this.released = true;
          this.gone();
        },
        addEventListener(_, fn) {
          this.gone = fn;
        },
      };
      locks.push(lock);
      return lock;
    },
  };
  const p = await boot({ wakeLock });
  await p.click("loop-toggle");
  assert.equal(locks.length, 1);
  assert.equal(locks[0].released, false);
  // the browser lets go of it with the tab
  await p.hide(true);
  locks[0].release();
  await p.hide(false);
  assert.equal(locks.length, 2);
  await p.hide(false);
  assert.equal(locks.length, 2, "one at a time");
  await p.click("loop-toggle");
  assert.equal(locks[1].released, true);

  // stopped before the browser answered
  p.$("loop-toggle").click();
  p.$("loop-toggle").click();
  await p.settle();
  assert.equal(locks[2].released, true);

  const denied = await boot({ wakeLock: { request: () => Promise.reject(new Error("low battery")) } });
  await denied.click("loop-toggle");
  assert.equal(denied.$("notice").hidden, true);
});

test("the ends move by a second, by typing, and to where the song is", async () => {
  const p = await boot();
  await p.click("start-more");
  await p.click("end-more");
  await p.click("end-more");
  assert.equal(passage(p), "1:12 to 1:23");
  await p.click("start-less");
  await p.click("end-less");
  assert.equal(passage(p), "1:11 to 1:22");

  await p.type("start", "65");
  await p.type("end", " 1:30 ");
  assert.equal(passage(p), "1:05 to 1:30");
  await p.type("end", "later");
  assert.equal(passage(p), "1:05 to 1:30");

  // the song is at 1:11
  await p.click("start-here");
  assert.equal(passage(p), "1:11 to 1:30");
  await p.advance(4500);
  await p.click("end-here");
  assert.equal(passage(p), "1:11 to 1:16");
});

test("putting an end past the other takes it along", async () => {
  const p = await boot();
  await p.drag("scrub", 120);
  await p.click("start-here");
  assert.equal(passage(p), "2:00 to 2:10");
  await p.drag("scrub", 60);
  await p.click("end-here");
  assert.equal(passage(p), "0:50 to 1:00");
});

test("the handles drag from where they are held, up to each other", async () => {
  const p = await boot();
  // held 9 px left of the start
  await p.drag("handle-start", 62, 52);
  assert.equal(passage(p), "1:01 to 1:21");
  await p.drag("handle-end", 90, 109);
  assert.equal(passage(p), "1:01 to 1:40");
  await p.drag("handle-start", 60, 200);
  assert.equal(passage(p), "1:38 to 1:40");
  await p.drag("handle-end", 100, 0);
  assert.equal(passage(p), "1:38 to 1:40");
  // off the end of the song
  await p.drag("handle-end", 100, 500);
  assert.equal(passage(p), "1:38 to 4:07");
  // let go of, or the page was scrolled instead
  await p.pointer("handle-end", "down", 247);
  await p.pointer("handle-end", "cancel", 247);
  await p.pointer("handle-end", "move", 150);
  assert.equal(passage(p), "1:38 to 4:07");
  assert.deepEqual(p.commands(), []);
});

test("the handles say where they are and answer to the keyboard", async () => {
  const p = await boot();
  const says = (id) => ["min", "now", "max", "text"].map((k) => p.$(id).getAttribute(`aria-value${k}`));
  assert.deepEqual(says("handle-start"), ["0", "71", "79", "1:11"]);
  assert.deepEqual(says("handle-end"), ["73", "81", "247", "1:21"]);
  assert.equal(await p.key("handle-start", "ArrowLeft"), true);
  assert.equal(await p.key("handle-end", "PageUp"), true);
  assert.equal(passage(p), "1:10 to 1:26");
  assert.equal(await p.key("handle-end", "Enter"), false);
});

test("clock times", () => {
  for (const [secs, text] of [[0, "0:00"], [71.9, "1:11"], [600, "10:00"], [-3, "0:00"], [5400, "90:00"]]) {
    assert.equal(spot.clock(secs), text);
  }
  for (const [text, secs] of [["1:11", 71], ["71", 71], [" 0:05 ", 5], ["90:00", 5400]]) {
    assert.equal(spot.parseClock(text), secs, text);
  }
  for (const text of ["", "soon", "1:", ":10", "1:2:3", "-5", "1.5"]) {
    assert.equal(spot.parseClock(text), null, text);
  }
});

test("a passage fits its song", () => {
  assert.deepEqual(spot.fit(10, 20, 100), { start: 10, end: 20 });
  assert.deepEqual(spot.fit(-5, 20, 100), { start: 0, end: 20 });
  assert.deepEqual(spot.fit(95, 105, 100), { start: 95, end: 100 });
  assert.deepEqual(spot.fit(100, 110, 100), { start: 98, end: 100 });
  assert.deepEqual(spot.fit(10, 10, 100), { start: 10, end: 12 });
  assert.deepEqual(spot.fit(0, 10, 1), { start: 0, end: 1 });
});
