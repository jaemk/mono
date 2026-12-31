// Runs the checker off the page's thread, a slice of states at a time. It has its own copy of the
// engine, plays the moves that the page has made, and searches from there.
import { Engine, setupOf } from "./engine.js";

let engine;
let current = 0;

const SLICE = 20000;

self.onmessage = async (event) => {
  const { id, level, setup, moves, limit } = event.data;
  current = id;
  if (!limit) return;
  engine ??= await Engine.load(new URL("split-brain.wasm", import.meta.url));
  if (current !== id) return;
  const started = performance.now();
  const game = level ? engine.level(level) : engine.custom(setupOf(setup));
  if (!game) {
    self.postMessage({ id, state: "error" });
    return;
  }
  for (const mv of moves) {
    if (!engine.move(mv)) {
      self.postMessage({ id, state: "error" });
      return;
    }
  }
  engine.search(limit);
  for (;;) {
    const result = engine.run(SLICE);
    self.postMessage({ id, ms: performance.now() - started, ...result });
    if (result.state !== "running") return;
    // Lets a newer message in.
    await new Promise((resolve) => setTimeout(resolve));
    if (current !== id) return;
  }
};
