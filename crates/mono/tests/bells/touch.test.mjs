import assert from "node:assert/strict";
import { test } from "node:test";
import { find, prepare } from "../../../../static/bells/methods.js";
import { rounds } from "../../../../static/bells/notation.js";
import { MAX_PULL, MIN_PULL, Pacer, allBlows, blowTime, build, isMuffled, pullBlows, space, standard } from "../../../../static/bells/touch.js";

const minor = (extent = false) => prepare(find("plain-bob-minor"), extent);
const close = (a, b, message) => assert.ok(Math.abs(a - b) < 1e-9, `${message}: ${a} vs ${b}`);

test("a whole pull on n bells takes 2n + 1 spaces, with one pause before each handstroke", () => {
  for (const n of [6, 8]) {
    const pull = 3.9;
    const gap = space(n, pull);
    close(gap * (2 * n + 1), pull, "a whole pull");
    // the handstroke row is n spaces long, the backstroke row follows without a pause
    close(blowTime(0, 0, n, pull), 0, "first blow");
    close(blowTime(0, n - 1, n, pull), (n - 1) * gap, "last of the handstroke row");
    close(blowTime(1, 0, n, pull), n * gap, "first of the backstroke row");
    close(blowTime(1, n - 1, n, pull), (2 * n - 1) * gap, "last of the backstroke row");
    // then the pause of one space before the next handstroke row
    close(blowTime(2, 0, n, pull), (2 * n + 1) * gap, "next handstroke");
    close(blowTime(2, 0, n, pull) - blowTime(1, n - 1, n, pull), 2 * gap, "pause between rows");
    close(blowTime(7, 3, n, pull), 3 * pull + n * gap + 3 * gap, "a later blow");
  }
  // the numbers of the brief
  close(blowTime(1, 0, 6, 3.9), 6 * (3.9 / 13), "row 1");
});

test("the blows of a whole pull are evenly spaced, except for the pause", () => {
  const touch = standard(minor());
  const blows = allBlows(touch, 3.9);
  const gap = space(6, 3.9);
  let pauses = 0;
  for (let i = 1; i < blows.length; i++) {
    const d = blows[i].t - blows[i - 1].t;
    if (blows[i].hand && blows[i].p === 0) {
      close(d, 2 * gap, "the pause before a handstroke row");
      pauses++;
    } else {
      close(d, gap, `blow ${i}`);
    }
  }
  assert.equal(pauses, touch.pulls - 1);
  assert.equal(blows.length, touch.rows.length * 6);
  for (const blow of blows) assert.equal(blow.bell, touch.rows[blow.r][blow.p]);
});

test("a touch is two whole pulls of rounds, the changes from a handstroke, and two of rounds", () => {
  const touch = standard(minor());
  assert.equal(touch.rows.length, 4 + 60 + 4);
  assert.equal(touch.pulls, 34);
  for (const r of [0, 1, 2, 3, 64, 65, 66, 67]) assert.deepEqual(touch.rows[r], rounds(6), `row ${r}`);
  assert.notDeepEqual(touch.rows[4], rounds(6));
  assert.equal(touch.marks[4].change, 1);
  assert.equal(touch.marks[4].change % 2, 1);
  assert.equal(4 % 2, 0, "the first change is a handstroke row");
  assert.deepEqual(touch.rows[3 + 60], rounds(6), "the changes come back to rounds");
  assert.deepEqual(touch.calls, [
    { pull: 1, text: "Go Plain Bob Minor" },
    { pull: 31, text: "That's all" },
    { pull: 33, text: "Stand" },
  ]);
});

test("a touch with an odd number of changes is made up to a whole pull", () => {
  const own = prepare({ id: "own", name: "Your own", bells: 4, notation: "-.14.-.12.-", changes: 0, head: null });
  assert.equal(own.lead, 5);
  const touch = standard(own);
  assert.equal(touch.rows.length % 2, 0);
  assert.equal(touch.calls.at(-1).pull, touch.pulls - 1);
});

test("bobs and singles are called in the whole pull before the change they alter", () => {
  const touch = standard(minor(true));
  assert.equal(touch.rows.length, 4 + 720 + 4);
  const calling = "bpppbbppppbpppbbppppbpppbbpppsbpppbbppppbpppbbppppbpppbbppps";
  const called = touch.calls.filter((c) => c.text === "Bob" || c.text === "Single");
  assert.equal(called.length, [...calling].filter((c) => c !== "p").length);
  let k = 0;
  for (let lead = 0; lead < 60; lead++) {
    const call = calling[lead];
    if (call === "p") continue;
    // the lead end is change (lead + 1) * 12, which is row 3 + (lead + 1) * 12
    const row = 3 + (lead + 1) * 12;
    assert.equal(touch.marks[row].leadEnd, true);
    const text = call === "b" ? "Bob" : "Single";
    assert.deepEqual(called[k], { pull: Math.floor(row / 2) - 1, text });
    k++;
  }
  assert.equal(touch.calls[0].pull, 1);
  const first = called[0];
  assert.equal(first.pull, 6, "the first call, for the end of the first lead");
  assert.equal(touch.calls.at(-2).text, "That's all");
});

test("the changes of a lead are ruled off at its end", () => {
  const touch = standard(minor());
  const ends = touch.marks.map((m, r) => (m.leadEnd ? r : null)).filter((r) => r !== null);
  assert.deepEqual(ends, [15, 27, 39, 51, 63]);
});

test("a touch of the extent of Plain Bob Doubles is on the cover's six bells", () => {
  const touch = standard(prepare(find("plain-bob-doubles"), true));
  assert.equal(touch.n, 6);
  assert.equal(touch.rows.length, 4 + 120 + 4);
  assert.deepEqual(touch.calls.filter((c) => c.text === "Bob").length, 3);
});

test("touches can be chained with rounds between them, and end when they say", () => {
  const cambridge = prepare(find("cambridge-surprise-minor"));
  const touch = build([{ rounds: 8 }, { method: cambridge }, { rounds: 4 }, { method: minor() }, { rounds: 8 }]);
  assert.equal(touch.pulls, 8 + 60 + 4 + 30 + 8);
  assert.deepEqual(
    touch.calls.map((c) => c.text),
    ["Go Cambridge Surprise Minor", "That's all", "Go Plain Bob Minor", "That's all", "Stand"],
  );
  assert.equal(touch.calls[0].pull, 7);
  assert.equal(touch.calls[2].pull, 8 + 60 + 4 - 1);
  assert.throws(() => build([{ rounds: 1 }]));
});

test("half-muffled ringing muffles the backstrokes", () => {
  const half = build([{ rounds: 2 }, { method: minor() }], { muffled: "half" });
  assert.equal(isMuffled(half, 0), false);
  assert.equal(isMuffled(half, 1), true);
  assert.equal(isMuffled(half, 2), false);
  assert.equal(isMuffled(standard(minor()), 1), false);
});

test("the pacer hands out whole pulls ahead of time, and a new speed starts with the next", () => {
  const touch = standard(minor());
  const pacer = new Pacer(touch, { start: 10, pull: 3.9 });
  let out = pacer.take(10);
  assert.equal(out.length, 0, "nothing starts before the horizon");
  out = pacer.take(10.001);
  assert.equal(out.length, 1);
  assert.equal(out[0].w, 0);
  assert.equal(out[0].blows.length, 12);
  // the pull handed over keeps its length
  pacer.speed(5);
  out = pacer.take(10 + 3.9 + 0.5);
  assert.equal(out.length, 1);
  assert.equal(out[0].w, 1);
  close(out[0].start, 13.9, "the next pull starts where the last ended");
  assert.equal(out[0].pull, 5);
  out = pacer.take(13.9 + 5 + 0.1);
  close(out[0].start, 18.9, "and the one after");
  // a speed is kept between 3 and 8 s
  pacer.speed(1);
  assert.equal(pacer.pull, MIN_PULL);
  pacer.speed(100);
  assert.equal(pacer.pull, MAX_PULL);
  // handing out a lot at once, as for a page that is hidden
  const rest = pacer.take(1e9);
  assert.equal(rest.length, touch.pulls - 3);
  assert.ok(pacer.done);
});

test("a pacer takes back what was handed over and not yet struck", () => {
  const touch = standard(minor());
  const pacer = new Pacer(touch, { start: 0, pull: 4 });
  pacer.take(20);
  assert.equal(pacer.next, 5);
  pacer.takeBack(9);
  assert.equal(pacer.next, 3, "the pulls that start after 9, at 12 and 16, are back");
  const again = pacer.take(13);
  assert.deepEqual(again.map((p) => p.w), [3]);
  close(again[0].start, 12, "the same place");
});

test("joining at a whole pull other than the first starts there", () => {
  const touch = standard(minor());
  const pacer = new Pacer(touch, { start: 100, pull: 3.9, from: 10 });
  const [first] = pacer.take(101);
  assert.equal(first.w, 10);
  assert.equal(first.start, 100);
  assert.equal(first.blows[0].r, 20);
  const direct = pullBlows(touch, 10, 100, 3.9);
  assert.deepEqual(first.blows, direct);
});

test("the window of a press is half a row", () => {
  const touch = standard(minor());
  const [blow] = pullBlows(touch, 0, 0, 3.9);
  close(blow.half, 6 * space(6, 3.9) / 2, "half a row");
});
