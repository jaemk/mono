// The listening history under the player (spec/spotie.md SPOT-20 to SPOT-22).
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
  const song = (name, played_at) => ({ name, played_at, artist_names: ["Ana Ferreira", "Low Field"] });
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
  assert.deepEqual(rows(p, "top"), [["1", "Ana Ferreira", "412 plays"], ["2", "Ninigret", "1 play"]]);
});

test("nothing played yet", async () => {
  const p = await boot();
  assert.equal(p.text("days"), "No songs saved in the last 14 days.");
  assert.equal(p.text("day-note"), "");
  assert.equal(p.text("recent"), "No songs yet.");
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

test("says so when the sign in ran out", async () => {
  const p = await boot({ site: { "/spot/api/top": "signed out" } });
  assert.match(p.text("notice"), /^Your Spotify sign in ran out\./);
});
