// The wasm build gives the same answers as the native one.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { Engine } from "./engine.mjs";

const root = fileURLToPath(new URL("../../../", import.meta.url));
const native = process.env.SPLIT_BRAIN_BIN ?? `${root}target/debug/split-brain`;
const wasmPath = `${root}static/split-brain/split-brain.wasm`;
const engine = Engine.load(wasmPath);
const levels = engine.levels();

function run(...args) {
  return JSON.parse(execFileSync(native, args, {
    encoding: "utf8",
    maxBuffer: 1 << 28,
    stdio: ["ignore", "pipe", "ignore"],
  }));
}

const words = (moves) => moves.map((m) => `${m.move}:${m.arg}`).join(",");

/** Runs the search that was started to its end, in slices. */
function finish(slice) {
  let r;
  do {
    r = engine.run(slice);
  } while (r.state === "running");
  return r;
}

/** What a search says, without the memory it holds, which is the allocator's business. */
function answer({ state, tried, depth, moves }) {
  return { state, tried, depth, moves };
}

/** The game on a level, after the first `n` moves of its way. */
function played(level, n) {
  const state = engine.level(level + 1);
  assert.ok(state);
  let last = state;
  for (const mv of levels.levels[level].way.slice(0, n)) {
    last = engine.move(mv);
    assert.ok(last, `${mv.move}:${mv.arg} is not legal`);
  }
  return last;
}

test("the levels are the same, and there are eleven", () => {
  assert.deepEqual(levels, run("levels"));
  assert.equal(levels.levels.length, 11);
  assert.equal(levels.rules.length, 10);
  assert.deepEqual(
    levels.levels.map((l) => l.least),
    [6, 6, 7, 8, 7, 7, 9, 10, 10, 18, null],
  );
  assert.equal(engine.wasm.version(), 1);
});

test("a game on a level starts the same, and there is no level 0 or 12", () => {
  for (let n = 1; n <= 11; n++) {
    assert.deepEqual(engine.level(n), run("play", `level:${n}`));
  }
  assert.equal(engine.level(0), null);
  assert.equal(engine.level(12), null);
});

test("the way of each level plays the same and ends as the level says", () => {
  for (let i = 0; i < 10; i++) {
    const level = levels.levels[i];
    const state = played(i, level.way.length);
    assert.deepEqual(state, run("play", `level:${i + 1}`, words(level.way)), level.name);
    assert.equal(state.failure.kind, level.fails, level.name);
    assert.equal(state.moves, level.least);
    assert.deepEqual(engine.state(), state);
    // A move after the failure is refused.
    assert.equal(engine.move({ move: "timeout", arg: 0 }), null);
  }
});

test("every move of a way gives the state that the native build gives", () => {
  for (const i of [0, 3, 5, 7]) {
    const way = levels.levels[i].way;
    engine.level(i + 1);
    for (let n = 1; n <= way.length; n++) {
      const state = engine.move(way[n - 1]);
      assert.deepEqual(state, run("play", `level:${i + 1}`, words(way.slice(0, n))), `level ${i + 1} move ${n}`);
    }
  }
});

test("going back to move n gives the state after the first n moves", () => {
  const way = levels.levels[7].way;
  const full = played(7, way.length);
  assert.equal(full.moves, 10);
  for (const n of [0, 3, 9, 10, 99]) {
    const state = engine.back(n);
    const kept = Math.min(n, way.length);
    assert.equal(state.moves, kept);
    assert.deepEqual(state, run("play", "level:8", words(way.slice(0, kept))), `back ${n}`);
    // Messages keep their numbers, so the way plays again from there.
    for (const mv of way.slice(kept)) assert.ok(engine.move(mv));
    assert.deepEqual(engine.state(), full);
  }
});

test("a move that can't be made gives nothing and changes nothing", () => {
  const before = played(5, 3);
  assert.equal(engine.move({ move: "deliver", arg: 999 }), null);
  assert.equal(engine.move({ move: "copy", arg: 0 }), null); // no copies on this level
  assert.equal(engine.move({ move: "timeout", arg: 9 }), null);
  assert.equal(engine.move({ move: "restart", arg: 0 }), null); // no restarts
  assert.equal(engine.move({ move: "book", arg: 1 }), null); // B is not a leader yet
  assert.equal(engine.wasm.game_move(9, 0), 0);
  assert.equal(engine.wasm.game_move(0, 70000), 0);
  assert.deepEqual(engine.state(), before);
  // The same message can't be delivered twice.
  const id = before.messages[0].id;
  assert.ok(engine.move({ move: "deliver", arg: id }));
  assert.equal(engine.move({ move: "deliver", arg: id }), null);
});

test("a game on any setup starts like the native one", () => {
  const cases = [
    { servers: 3, bookings: 2, restarts: 1, copies: 1, rounds: 3, rules: 1023 },
    { servers: 4, bookings: 4, restarts: 15, copies: 15, rounds: 7, rules: 0 },
    { servers: 4, bookings: 0, restarts: 0, copies: 0, rounds: 1, rules: 0b1010101010 },
  ];
  for (const c of cases) {
    const state = engine.custom(c);
    const spec = `setup:${c.servers},${c.bookings},${c.restarts},${c.copies},${c.rounds},${c.rules}`;
    assert.deepEqual(state, run("play", spec));
    assert.equal(state.servers.length, c.servers);
    assert.equal(state.setup.rules.filter(Boolean).length, c.rules.toString(2).replaceAll("0", "").length);
  }
});

test("a setup that is not valid gives nothing and leaves the game alone", () => {
  const before = played(2, 2);
  const good = { servers: 3, bookings: 1, restarts: 0, copies: 0, rounds: 3, rules: 1023 };
  for (const bad of [
    { ...good, servers: 2 },
    { ...good, servers: 5 },
    { ...good, bookings: 5 },
    { ...good, rounds: 0 },
    { ...good, rounds: 8 },
    { ...good, restarts: 16 },
    { ...good, copies: 16 },
  ]) {
    assert.equal(engine.custom(bad), null, JSON.stringify(bad));
  }
  // Too few bytes.
  const ptr = engine.wasm.input(3);
  new Uint8Array(engine.wasm.memory.buffer, ptr, 3).set([3, 1, 0]);
  assert.equal(engine.wasm.game_new(), 0);
  assert.deepEqual(engine.state(), before);
});

test("with no game there is nothing to move, show, or search", () => {
  const fresh = Engine.load(wasmPath);
  assert.equal(fresh.state(), null);
  assert.equal(fresh.move({ move: "timeout", arg: 0 }), null);
  assert.equal(fresh.back(0), null);
  assert.equal(fresh.search(1000), 0);
  assert.equal(fresh.run(10), null);
});

test("the search of each level gives the native answer, in slices", () => {
  for (let i = 0; i < 10; i++) {
    engine.level(i + 1);
    assert.equal(engine.search(1e9), 1);
    const r = finish(500);
    const expected = run("check", `level:${i + 1}`, "1000000000");
    assert.deepEqual(answer(r), answer(expected), levels.levels[i].name);
    assert.equal(r.state, "found");
    assert.equal(r.moves.length, levels.levels[i].least);
    assert.equal(r.depth, levels.levels[i].least);
    assert.ok(r.memory > 0);
  }
});

test("the way that a search gives plays to a failure", () => {
  for (const i of [0, 4, 6, 9]) {
    engine.level(i + 1);
    engine.search(1e9);
    const r = finish(100000);
    let state = engine.level(i + 1);
    for (const mv of r.moves) {
      assert.equal(state.failure, null);
      state = engine.move(mv);
      assert.ok(state);
    }
    assert.equal(state.failure.kind, levels.levels[i].fails);
  }
});

test("slices of every size give the same answer", () => {
  engine.level(7);
  engine.search(1e9);
  const whole = engine.run(1e9);
  assert.equal(whole.state, "found");
  for (const slice of [1, 7, 250]) {
    engine.search(1e9);
    assert.deepEqual(answer(finish(slice)), answer(whole), `slice ${slice}`);
  }
});

test("a search runs while it has states to try and counts them", () => {
  engine.level(10);
  engine.search(1e9);
  const a = engine.run(100);
  assert.equal(a.state, "running");
  const b = engine.run(100);
  assert.equal(b.state, "running");
  assert.ok(b.tried > a.tried && a.tried > 1);
  assert.ok(b.depth >= a.depth);
});

test("a search from the middle of a game finds the rest of the way", () => {
  const way = levels.levels[9].way;
  for (const k of [4, 10, 17]) {
    played(9, k);
    engine.search(1e9);
    const r = finish(100000);
    assert.equal(r.state, "found");
    assert.equal(r.moves.length, way.length - k);
    assert.deepEqual(answer(r), answer(run("check", "level:10", "1000000000", words(way.slice(0, k)))));
  }
});

test("a search from a failed game finds it at once", () => {
  played(0, 6);
  engine.search(10);
  const r = engine.run(1);
  assert.equal(r.state, "found");
  assert.deepEqual(r.moves, []);
});

test("the state limit ends a search as limit", () => {
  engine.level(10);
  engine.search(3000);
  const r = finish(1000);
  assert.equal(r.state, "limit");
  assert.ok(r.tried >= 3000);
  assert.equal(r.moves, undefined);
});

test("a move or a new game drops the search", () => {
  engine.level(10);
  engine.search(1e9);
  assert.ok(engine.run(10));
  assert.ok(engine.move({ move: "timeout", arg: 0 }));
  assert.equal(engine.run(10), null);
  engine.search(1e9);
  assert.ok(engine.run(10));
  engine.back(0);
  assert.equal(engine.run(10), null);
  engine.search(1e9);
  engine.level(1);
  assert.equal(engine.run(10), null);
});

test("a search stays within the time and memory of a tab", () => {
  // Level 11 is the largest search that the page offers: every state within its limits.
  const level = levels.levels[10];
  assert.deepEqual(
    [level.setup.servers, level.setup.bookings, level.setup.restarts, level.setup.copies, level.setup.rounds],
    [3, 2, 2, 1, 3],
  );
  engine.level(11);
  engine.search(1e9);
  const t = Date.now();
  const r = finish(100000);
  const ms = Date.now() - t;
  const mb = engine.wasm.memory.buffer.byteLength / (1 << 20);
  console.log(`level 11: ${r.tried} states, depth ${r.depth}, ${ms} ms, ${mb.toFixed(0)} MB`);
  assert.equal(r.state, "none");
  assert.equal(r.tried, 1295641); // the same count that the Rust tests pin
  assert.equal(r.moves, undefined);
  assert.ok(ms < 30000, `${ms} ms`);
  assert.ok(mb < 300, `${mb} MB`);
});
