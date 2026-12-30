// The database and its checker, which are Rust built to wasm (crates/unplugged/src/wasm.rs).

/** In the order of `PayStep::ALL` in src/design.rs. */
export const PAY_STEPS = ["log-pages", "log-commit", "sync-log", "confirm", "data-pages", "sync-data"];
/** In the order of `EmptyStep::ALL` in src/design.rs. */
export const EMPTY_STEPS = ["copy-pages", "sync-data", "start-over", "sync-log"];

export const PAY_TEXT = {
  "log-pages": "Write the changed pages to the log",
  "log-commit": "Write the commit record",
  "sync-log": "Sync the log",
  confirm: "Confirm the payment",
  "data-pages": "Write the changed pages to the data file",
  "sync-data": "Sync the data file",
};

export const EMPTY_TEXT = {
  "copy-pages": "Write the pages to the data file",
  "sync-data": "Sync the data file",
  "start-over": "Start the log over",
  "sync-log": "Sync the log",
};

/** What each step does, in a few words. */
export const PAY_NOTE = {
  "log-pages": "Adds the new balances to the log.",
  "log-commit": "Marks the payment in the log as complete.",
  "sync-log": "Waits until the log is on the disk.",
  confirm: "Tells the customer that it is done.",
  "data-pages": "Puts the new balances in the data file.",
  "sync-data": "Waits until the data file is on the disk.",
};

export const EMPTY_NOTE = {
  "copy-pages": "Puts all the balances that changed in the data file.",
  "sync-data": "Waits until the data file is on the disk.",
  "start-over": "Writes a new header. New records go over the old ones.",
  "sync-log": "Waits until the log is on the disk.",
};

const encoder = new TextEncoder();
const decoder = new TextDecoder();

export function designBytes(design) {
  return Uint8Array.from([
    design.checksums ? 1 : 0,
    design.newRound ? 1 : 0,
    design.pay.length,
    ...design.pay.map((id) => PAY_STEPS.indexOf(id)),
    design.empty.length,
    ...design.empty.map((id) => EMPTY_STEPS.indexOf(id)),
  ]);
}

export function txnBytes(txn) {
  if (txn.kind === "empty") return Uint8Array.from([2]);
  const one = (name) => [name.length, ...encoder.encode(name)];
  const coins = Number(txn.coins);
  return Uint8Array.from([
    txn.kind === "pay" ? 0 : 1,
    ...one(txn.from),
    ...one(txn.to),
    coins & 255,
    (coins >> 8) & 255,
  ]);
}

function listBytes(list) {
  const parts = list.map(txnBytes);
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

/** The text of a transaction as the machine says it. */
export function asked(txn) {
  if (txn.kind === "empty") return "Empty the log";
  if (txn.kind === "pay") return `${txn.from} pays ${txn.to} ${txn.coins}`;
  return `${txn.from} opens an account for ${txn.to} with ${txn.coins}`;
}

export function validName(name) {
  return /^[A-Za-z]{1,12}$/.test(name);
}

export class Engine {
  constructor(wasm) {
    this.wasm = wasm;
  }

  static async load(url) {
    const response = await fetch(url);
    const bytes = await response.arrayBuffer();
    const { instance } = await WebAssembly.instantiate(bytes, {});
    return new Engine(instance.exports);
  }

  put(bytes) {
    const ptr = this.wasm.input(bytes.length);
    new Uint8Array(this.wasm.memory.buffer, ptr, bytes.length).set(bytes);
  }

  json(length) {
    const ptr = this.wasm.text();
    return JSON.parse(decoder.decode(new Uint8Array(this.wasm.memory.buffer, ptr, length)));
  }

  puzzles() {
    return this.json(this.wasm.puzzles_list());
  }

  concat(design, list) {
    const d = designBytes(design);
    const rest = listBytes(list);
    const all = new Uint8Array(d.length + rest.length);
    all.set(d);
    all.set(rest, d.length);
    return [all, d.length];
  }

  /** A machine running the design, with a list of transactions to go through. */
  machine(design, list) {
    const [all, n] = this.concat(design, list);
    this.put(all);
    if (!this.wasm.machine_new(n)) throw new Error("not a design");
    return new Machine(this);
  }

  /** A checker of the design against the list. */
  checker(design, list) {
    const [all, n] = this.concat(design, list);
    this.put(all);
    if (!this.wasm.check_new(n)) throw new Error("not a design");
    return new Checker(this);
  }
}

// There is one machine and one checker in the wasm at a time. The page makes a new machine
// whenever it needs one, and keeps using the latest.
export class Machine {
  constructor(engine) {
    this.engine = engine;
  }

  state() {
    return this.engine.json(this.engine.wasm.machine_state());
  }

  push(txn) {
    this.engine.put(txnBytes(txn));
    return this.engine.wasm.machine_push();
  }

  step() {
    return this.engine.json(this.engine.wasm.machine_step());
  }

  cut() {
    return this.engine.json(this.engine.wasm.machine_cut());
  }

  /** `picks` has one number for each of the state's `groups`: 0 for none, k for the k-th write. */
  settle(picks) {
    this.engine.put(Uint8Array.from(picks));
    return this.engine.json(this.engine.wasm.machine_settle());
  }

  plugIn() {
    return this.engine.json(this.engine.wasm.machine_plug_in());
  }
}

export class Checker {
  constructor(engine) {
    this.engine = engine;
  }

  /** Tries at least this many more ways. */
  run(ways) {
    return this.engine.json(this.engine.wasm.check_run(ways));
  }
}
