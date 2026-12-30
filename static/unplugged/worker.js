// Runs the checker off the page's thread, a slice of ways at a time.
import { Engine } from "./engine.js";

let engine;
let current = 0;

const SLICE = 4000;

self.onmessage = async (event) => {
  const { id, design, list } = event.data;
  current = id;
  if (!design) return;
  engine ??= await Engine.load(new URL("unplugged.wasm", import.meta.url));
  if (current !== id) return;
  const started = performance.now();
  const checker = engine.checker(design, list);
  for (;;) {
    const result = checker.run(SLICE);
    self.postMessage({ id, ms: performance.now() - started, ...result });
    if (result.state !== "running") return;
    // Lets a newer message in.
    await new Promise((resolve) => setTimeout(resolve));
    if (current !== id) return;
  }
};
