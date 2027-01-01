// The listening history under the player (spec/spotie.md SPOT-20 to SPOT-23).
import { test } from "node:test";
import assert from "node:assert/strict";
import { boot } from "../helpers.mjs";

const rows = (p, id) => [...p.$(id).children].map((li) => [...li.children].map((s) => s.textContent));
const columns = (p) => [...p.$("days").querySelectorAll(".day")];
const point = (p, node, type) => node.dispatchEvent(new p.win.MouseEvent(type));

test("plays per day, for the days as they are here", async () => {
  const p = await boot({
    site: {
      "/spot/api/summary": {
        summary: [{ date: "2026-12-24", count: 1 }, { date: "2026-12-20", count: 8 }, { date: "2026-12-11", count: 4 }],
      },
    },
  });
  const [asked] = p.calls.filter((c) => c.path === "/spot/api/summary");
  assert.deepEqual(asked.query, { days: "14", tz: "America/New_York" });
  const bars = columns(p).map((c) => c.firstChild);
  assert.equal(bars.length, 14);
  assert.deepEqual([bars[0], bars[9], bars[13]].map((b) => b.style.height), ["50%", "100%", "12.5%"]);
  assert.equal(bars[1].className, "bar none");
  assert.equal(p.text("axis-from"), "Dec 11");
  assert.equal(p.text("day-note"), "13 plays in 14 days");
  assert.match(p.$("days").firstChild.getAttribute("aria-label"), /^Fri, Dec 11: 4 plays, Sat, Dec 12: 0 plays, /);

  // pointing at a day, or tapping it, names it
  point(p, columns(p)[13], "pointerenter");
  assert.equal(p.text("day-note"), "Thu, Dec 24: 1 play");
  point(p, columns(p)[9], "pointerdown");
  assert.equal(p.text("day-note"), "Sun, Dec 20: 8 plays");
  point(p, p.$("days").firstChild, "pointerleave");
  assert.equal(p.text("day-note"), "13 plays in 14 days");
});

test("recent songs and the most played artists", async () => {
  const song = (name, played_at) => ({ name, played_at, spotify_id: "t9", artist_names: ["Ana Ferreira", "Low Field"] });
  const p = await boot({
    site: {
      "/spot/api/recent": {
        recent: [
          song("Harbor Lights", "2026-12-24T17:42:10Z"),
          // yesterday evening here, today in Greenwich
          song("Ebb", "2026-12-24T03:05:00Z"),
          song("Neap", "2026-12-12T15:00:00Z"),
        ],
      },
      "/spot/api/songs": {
        songs: [
          { spotify_id: "t1", name: "Harbor Lights", artist_names: ["Ana Ferreira", "Low Field"], count: 40 },
          { spotify_id: "t2", name: "Ebb", artist_names: ["Ana Ferreira"], count: 1 },
        ],
      },
      "/spot/api/top": { top: [{ artist_names: ["Ana Ferreira"], count: 412 }, { artist_names: ["Ninigret"], count: 1 }] },
    },
  });
  const [asked] = p.calls.filter((c) => c.path === "/spot/api/recent");
  assert.deepEqual(asked.query, { days: "14", limit: "5" });
  const plain = (r) => r.map((cells) => cells.map((t) => t.replace(/\s/g, " ")));
  assert.deepEqual(plain(rows(p, "recent")), [
    ["Harbor Lights", "Ana Ferreira, Low Field", "12:42 PM"],
    ["Ebb", "Ana Ferreira, Low Field", "Wed 10:05 PM"],
    ["Neap", "Ana Ferreira, Low Field", "Dec 12"],
  ]);
  assert.deepEqual(rows(p, "songs"), [
    ["1", "Harbor Lights", "Ana Ferreira, Low Field", "40 plays"],
    ["2", "Ebb", "Ana Ferreira", "1 play"],
  ]);
  assert.deepEqual(rows(p, "top"), [["1", "Ana Ferreira", "412 plays"], ["2", "Ninigret", "1 play"]]);
  assert.equal(p.$("top").querySelector("button"), null, "an artist isn't a song to play");
});

test("nothing played yet", async () => {
  const p = await boot();
  assert.equal(p.text("days"), "No songs saved in the last 14 days.");
  assert.equal(p.text("day-note"), "");
  assert.equal(p.text("recent"), "No songs yet.");
  assert.equal(p.text("songs"), "No songs yet.");
  assert.equal(p.text("top"), "No artists yet.");
});

test("is loaded again each minute, and keeps what it has when that fails", async () => {
  const top = (count) => ({ top: [{ artist_names: ["Ana Ferreira"], count }] });
  const p = await boot({
    site: {
      "/spot/api/top": top(3),
      "/spot/api/recent": () => new Response("{}", { status: 500 }),
    },
  });
  assert.equal(p.text("recent"), "Couldn't load this. Trying again in a minute.");
  assert.equal(p.$("notice").hidden, true);

  p.answers["/spot/api/top"] = () => new Response("{}", { status: 500 });
  p.answers["/spot/api/recent"] = { recent: [] };
  await p.advance(65000);
  assert.deepEqual(rows(p, "top"), [["1", "Ana Ferreira", "3 plays"]]);
  assert.equal(p.text("recent"), "No songs yet.");

  p.answers["/spot/api/top"] = top(4);
  await p.advance(65000);
  assert.deepEqual(rows(p, "top"), [["1", "Ana Ferreira", "4 plays"]]);
  assert.equal(p.calls.filter((c) => c.path === "/spot/api/top").length, 3);
});

test("the chart and the lists are loaded again when there is something new", async () => {
  const play = (played_at) => ({ name: "Ebb", played_at, spotify_id: "t2", artist_names: ["Ana Ferreira"] });
  const p = await boot({ site: { "/spot/api/recent": { recent: [play("2026-12-24T17:42:10Z")] } } });
  const asked = () => {
    const paths = p.calls.splice(0).map((c) => c.path);
    return paths.filter((path) => path.startsWith("/spot/api/") && !path.endsWith("/token")).sort();
  };
  const few = ["/spot/api/recent", "/spot/api/settings"];
  const all = ["/spot/api/recent", "/spot/api/settings", "/spot/api/songs", "/spot/api/summary", "/spot/api/top"];
  assert.deepEqual(asked(), all);
  await p.advance(65000);
  assert.deepEqual(asked(), few);

  p.answers["/spot/api/recent"] = { recent: [play("2026-12-24T18:01:30Z"), play("2026-12-24T17:42:10Z")] };
  await p.advance(60000);
  assert.deepEqual(asked(), all);
  await p.advance(60000);
  assert.deepEqual(asked(), few);

  // one that failed is missing until it works
  p.answers["/spot/api/recent"] = { recent: [play("2026-12-24T18:04:00Z")] };
  p.answers["/spot/api/summary"] = broken;
  await p.advance(60000);
  assert.deepEqual(asked(), all);
  p.answers["/spot/api/summary"] = { summary: [] };
  await p.advance(60000);
  assert.deepEqual(asked(), all);
  await p.advance(60000);
  assert.deepEqual(asked(), few);

  // the days move on at midnight
  await p.hide(true);
  await p.advance(11 * 3600000);
  assert.deepEqual(asked(), []);
  await p.hide(false);
  assert.deepEqual(asked(), all);
});

const SETTINGS = "/spot/api/settings";
const sent = (p) => p.calls.filter((c) => c.path === SETTINGS && c.method === "POST").map((c) => c.body.save_plays);
const broken = () => new Response("{}", { status: 500 });
const OFF = "New songs aren't saved. The ones saved before are kept.";
const ON = "Songs you play on any device are saved, even when this page is closed.";

test("saving songs is turned on and off", async () => {
  const p = await boot();
  const box = p.$("save-plays");
  assert.deepEqual([box.checked, box.disabled, p.text("save-note")], [false, false, OFF]);
  await p.click("save-plays");
  assert.deepEqual([box.checked, p.text("save-note")], [true, ON]);
  const [call] = p.calls.filter((c) => c.method === "POST");
  assert.equal(call.headers["Content-Type"], "application/json");
  await p.click("save-plays");
  assert.deepEqual([box.checked, p.text("save-note")], [false, OFF]);
  assert.deepEqual(sent(p), [true, false]);

  // turned on somewhere else
  p.answers[SETTINGS] = { save_plays: true };
  await p.advance(65000);
  assert.deepEqual([box.checked, p.text("save-note")], [true, ON]);
});

test("the box can't be used until it is known what it says", async () => {
  const p = await boot({ site: { [SETTINGS]: broken } });
  const box = p.$("save-plays");
  assert.equal(box.disabled, true);
  assert.equal(p.text("save-note"), "Couldn't load this. Trying again in a minute.");
  p.answers[SETTINGS] = { save_plays: true };
  await p.advance(65000);
  assert.deepEqual([box.checked, box.disabled, p.text("save-note")], [true, false, ON]);

  // one that fails later leaves it as it was
  p.answers[SETTINGS] = broken;
  await p.advance(65000);
  assert.deepEqual([box.checked, box.disabled, p.text("save-note")], [true, false, ON]);
});

test("a change that fails is taken back", async () => {
  const p = await boot();
  p.answers[SETTINGS] = broken;
  await p.click("save-plays");
  assert.equal(p.$("save-plays").checked, false);
  assert.equal(p.text("save-note"), "Couldn't change this. Try again.");

  p.answers[SETTINGS] = "signed out";
  await p.click("save-plays");
  assert.equal(p.$("save-plays").checked, false);
  assert.match(p.text("notice"), /^Your Spotify sign in ran out\./);
});

test("the last of quick changes counts, and an older answer doesn't undo it", async () => {
  const p = await boot();
  const held = [];
  p.answers[SETTINGS] = (body) =>
    new Promise((r) => held.push(() => r(new Response(JSON.stringify(body || { save_plays: false })))));
  const release = async () => {
    held.shift()();
    await p.settle();
  };
  // asked before the change, answered after it
  await p.advance(65000);
  assert.equal(held.length, 1);
  await p.click("save-plays");
  await release();
  assert.equal(p.$("save-plays").checked, true);

  await p.click("save-plays");
  assert.deepEqual(sent(p), [true], "one at a time");
  // nor is it asked for while a change is on its way
  await p.advance(65000);
  assert.equal(held.length, 1);
  await release();
  await release();
  assert.deepEqual(sent(p), [true, false]);
  assert.deepEqual([p.$("save-plays").checked, p.text("save-note")], [false, OFF]);
});

test("the setting says so when the sign in ran out", async () => {
  const p = await boot({ site: { [SETTINGS]: "signed out" } });
  assert.match(p.text("notice"), /^Your Spotify sign in ran out\./);
});

test("says so when the sign in ran out", async () => {
  const p = await boot({ site: { "/spot/api/top": "signed out" } });
  assert.match(p.text("notice"), /^Your Spotify sign in ran out\./);
});
