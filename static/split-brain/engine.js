// The servers and their checker, which are Rust built to wasm (crates/split-brain/src/wasm.rs).

/** In the order of the wasm call `game_move`. */
export const MOVES = ["deliver", "copy", "timeout", "restart", "book"];

const decoder = new TextDecoder();

export class Engine {
  constructor(wasm) {
    this.wasm = wasm;
  }

  static async load(url) {
    const response = await fetch(url);
    const bytes = await response.arrayBuffer();
    return Engine.fromBytes(bytes);
  }

  static fromBytes(bytes) {
    const module = new WebAssembly.Module(bytes);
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

  /** Takes back every move after the first `n`. */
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

/** The rules of a setup as the number that `custom` takes. */
export function rulesBits(rules) {
  return rules.reduce((bits, on, i) => bits | (on ? 1 << i : 0), 0);
}

/** A setup as `custom` takes it, from the one in a game's state. */
export function setupOf(setup) {
  return { ...setup, rules: rulesBits(setup.rules) };
}
