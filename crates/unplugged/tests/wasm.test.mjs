// The wasm build gives the same answers as the native one.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { Engine, PAY_STEPS, EMPTY_STEPS, asked } from "../../../static/unplugged/engine.js";

const root = fileURLToPath(new URL("../../../", import.meta.url));
const native = process.env.UNPLUGGED_BIN ?? `${root}target/debug/unplugged`;

function run(...args) {
  return JSON.parse(execFileSync(native, args, { encoding: "utf8", maxBuffer: 1 << 26 }));
}

const wasm = readFileSync(`${root}static/unplugged/unplugged.wasm`);
const { instance } = await WebAssembly.instantiate(wasm, {});
const engine = new Engine(instance.exports);
const puzzles = engine.puzzles();

test("the puzzles are the same", () => {
  assert.deepEqual(puzzles, run("puzzles"));
  assert.equal(puzzles.puzzles.length, 7);
  assert.deepEqual(puzzles.sound.pay.filter((id) => !PAY_STEPS.includes(id)), []);
  for (const p of puzzles.puzzles) {
    assert.deepEqual(p.design.empty.filter((id) => !EMPTY_STEPS.includes(id)), []);
  }
});

const designs = [["sound", () => puzzles.sound], ...puzzles.puzzles.map((p, i) => [`puzzle:${i + 1}`, () => p.design])];

for (const [name, design] of designs) {
  for (const [i, puzzle] of puzzles.puzzles.entries()) {
    test(`check ${name} against the list of puzzle ${i + 1}`, () => {
      const checker = engine.checker(design(), puzzle.list);
      let last;
      do {
        last = checker.run(500);
      } while (last.state === "running");
      const expected = run("check", name, `puzzle:${i + 1}`);
      assert.equal(last.state, expected.state);
      assert.equal(last.tried, expected.tried);
      assert.deepEqual(last.failure, expected.failure);
    });
  }
}

test("a repaired design passes", () => {
  const design = { ...puzzles.puzzles[3].design, checksums: true };
  const checker = engine.checker(design, puzzles.puzzles[3].list);
  assert.equal(checker.run(1e9).state, "passed");
});

test("play with cuts is the same", () => {
  for (const [p, steps] of [[1, 3], [2, 2], [3, 1], [5, 6], [7, 4]]) {
    const puzzle = puzzles.puzzles[p - 1];
    const machine = engine.machine(puzzle.design, puzzle.list);
    for (let i = 0; i < steps; i++) machine.step();
    const cut = machine.cut();
    assert.equal(cut.power, false);
    const picks = cut.groups.map((g, i) => (i % 2 === 0 ? g.values.length : 0));
    machine.settle(picks);
    let state = machine.plugIn();
    for (let i = 0; i < 200 && state.task !== "idle"; i++) state = machine.step();
    const expected = run("play", `puzzle:${p}`, `puzzle:${p}`, String(steps), picks.length ? picks.join(",") : "-");
    assert.deepEqual(state, expected);
  }
});

test("the checker's example, played the way the page plays it, ends the way it says", () => {
  for (const [i, puzzle] of puzzles.puzzles.entries()) {
    const checker = engine.checker(puzzle.design, puzzle.list);
    const result = checker.run(1e9);
    assert.equal(result.state, "failed", `puzzle ${i + 1}`);
    const f = result.failure;
    assert.equal(f.own, true, `puzzle ${i + 1}: its own list fails first`);
    const machine = engine.machine(puzzle.design, f.own ? puzzle.list : f.with);
    let state = machine.state();
    const cutAndSettle = (picks) => {
      state = machine.cut();
      state = machine.settle(picks.slice(0, state.groups.length));
      state = machine.plugIn();
    };
    for (let n = 0; n < f.steps; n++) state = machine.step();
    if (f.way !== "full" && f.way !== "silent") {
      cutAndSettle(f.first);
      if (f.second) {
        for (let n = 0; n < f.second.steps; n++) state = machine.step();
        cutAndSettle(f.second.picks);
      }
    }
    for (let n = 0; n < 200 && state.task !== "idle"; n++) state = machine.step();
    assert.equal(state.verdict.fine, false, `puzzle ${i + 1}`);
    assert.equal(state.verdict.way, f.way, `puzzle ${i + 1}`);
    assert.equal(state.verdict.text, f.text, `puzzle ${i + 1}`);
  }
});

test("payments can be added to a machine", () => {
  const machine = engine.machine(puzzles.sound, []);
  assert.ok(machine.push({ kind: "pay", from: "Ana", to: "Ben", coins: 5 }));
  assert.ok(machine.push({ kind: "open", from: "Ivo", to: "Zed", coins: 3 }));
  assert.ok(machine.push({ kind: "empty" }));
  let state = machine.state();
  assert.deepEqual(
    state.payments.map((p) => [p.text, p.state]),
    [
      ["Ana pays Ben 5", "waiting"],
      ["Ivo opens an account for Zed with 3", "waiting"],
      ["Empty the log", "waiting"],
    ],
  );
  assert.equal(asked({ kind: "pay", from: "Ana", to: "Ben", coins: 5 }), state.payments[0].text);
  for (let i = 0; i < 40; i++) state = machine.step();
  assert.equal(state.total, 200);
  assert.deepEqual(
    state.payments.map((p) => p.state),
    ["confirmed", "confirmed", "done"],
  );
  assert.equal(state.accounts.length, 10);
});

/** Runs a checker to the end. */
function finish(checker) {
  let r;
  do {
    r = checker.run(2000);
  } while (r.state === "running");
  return r;
}

test("a design that never confirms fails without a cut", () => {
  const design = { ...puzzles.sound, pay: puzzles.sound.pay.filter((id) => id !== "confirm") };
  const r = finish(engine.checker(design, puzzles.puzzles[0].list));
  assert.equal(r.state, "failed");
  assert.equal(r.failure.way, "silent");
  assert.equal(r.failure.text, "The payment was never confirmed.");
  const machine = engine.machine(design, puzzles.puzzles[0].list);
  let state = machine.state();
  for (let n = 0; n < r.failure.steps + 1; n++) state = machine.step();
  assert.equal(state.verdict.way, "silent");
  assert.equal(state.verdict.text, "The payment was never confirmed.");
});

test("the checker works with no payments, and tries the six standard lists", () => {
  assert.equal(finish(engine.checker(puzzles.sound, [])).state, "passed");
  const own = finish(engine.checker(puzzles.sound, puzzles.puzzles[0].list));
  const none = finish(engine.checker(puzzles.sound, []));
  assert.ok(own.tried > none.tried);
});

test("a design that passes its own list but not the others is refused with the other list", () => {
  let found = 0;
  for (const puzzle of puzzles.puzzles) {
    const r = finish(engine.checker(puzzle.design, puzzles.puzzles[0].list));
    if (r.state !== "failed" || r.failure.own) continue;
    found++;
    assert.ok(r.failure.with.length > 0);
    const machine = engine.machine(puzzle.design, r.failure.with);
    let state = machine.state();
    for (let n = 0; n < r.failure.steps; n++) state = machine.step();
    assert.equal(state.power, true);
  }
  assert.ok(found > 0);
});

test("an account opened with no coins and a payment of none are refused", () => {
  const machine = engine.machine(puzzles.sound, []);
  machine.push({ kind: "open", from: "Ana", to: "Zed", coins: 0 });
  machine.push({ kind: "pay", from: "Ana", to: "Ben", coins: 0 });
  let state = machine.state();
  for (let n = 0; n < 60; n++) state = machine.step();
  assert.deepEqual(
    state.payments.map((p) => p.state),
    ["refused", "refused"],
  );
  assert.deepEqual(
    state.payments.map((p) => p.why),
    ["A new account has to start with at least 1 coin.", "A payment has to be of at least 1 coin."],
  );
});
