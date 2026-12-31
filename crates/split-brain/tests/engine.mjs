// The engine and checker, which are Rust built to wasm (crates/split-brain/src/wasm.rs).
import { readFileSync } from "node:fs";

/** In the order of the wasm call `game_move`. */
export const MOVES = ["deliver", "copy", "timeout", "restart", "book"];

const decoder = new TextDecoder();

export class Engine {
  constructor(wasm) {
    this.wasm = wasm;
  }

  static load(path) {
    const module = new WebAssembly.Module(readFileSync(path));
    return new Engine(new WebAssembly.Instance(module, {}).exports);
  }

  json(length) {
    if (length === 0) return null;
    const ptr = this.wasm.text();
    return JSON.parse(decoder.decode(new Uint8Array(this.wasm.memory.buffer, ptr, length)));
  }

  levels() {
    return this.json(this.wasm.levels_list());
  }

  /** A game on level n, counting from 1. */
  level(n) {
    return this.json(this.wasm.game_level(n));
  }

  /** A game on a setup: `{ servers, bookings, restarts, copies, rounds, rules }` with the rules as a number. */
  custom(setup) {
    const bytes = Uint8Array.from([
      setup.servers,
      setup.bookings,
      setup.restarts,
      setup.copies,
      setup.rounds,
      setup.rules & 255,
      setup.rules >> 8,
    ]);
    const ptr = this.wasm.input(bytes.length);
    new Uint8Array(this.wasm.memory.buffer, ptr, bytes.length).set(bytes);
    return this.json(this.wasm.game_new());
  }

  /** The new state, or null when the move can't be made. */
  move({ move, arg }) {
    return this.json(this.wasm.game_move(MOVES.indexOf(move), arg));
  }

  back(n) {
    return this.json(this.wasm.game_back(n));
  }

  state() {
    return this.json(this.wasm.game_state());
  }

  /** Starts a search from the state of the game, which stops at `limit` states. */
  search(limit) {
    return this.wasm.check_new(limit);
  }

  /** Tries this many more states, and says how far the search is. */
  run(states) {
    return this.json(this.wasm.check_run(states));
  }
}
