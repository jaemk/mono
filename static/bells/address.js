// The choices of the visitor, kept in the address after the `#` (BELLS-9).

import { DEFAULT_ID, EXTENTS, find, sounding } from "./methods.js";
import { DEFAULT_PULL, MAX_PULL, MIN_PULL } from "./touch.js";

/** `method` is a method's id or `own`; `extent` is true for every order. */
export const DEFAULTS = Object.freeze({
  method: DEFAULT_ID,
  extent: false,
  pull: DEFAULT_PULL,
  bell: 2,
  bells: 6,
  notation: "",
});

/** The bells that sound for the choices: a cover is rung with an odd number of bells. */
export function bellsOf(state) {
  const method = state.method === "own" ? { bells: state.bells } : find(state.method);
  return sounding(method.bells);
}

/** The state that an address holds, or the defaults when it cannot be read. */
export function parse(hash) {
  const text = hash.startsWith("#") ? hash.slice(1) : hash;
  if (!text) return { ...DEFAULTS };
  let query;
  try {
    query = new URLSearchParams(text);
  } catch {
    return { ...DEFAULTS };
  }
  const state = { ...DEFAULTS };
  const number = (value) => (/^\d+(\.\d+)?$/.test(value) ? Number(value) : NaN);
  if (query.has("method")) {
    const id = query.get("method");
    if (id !== "own" && !find(id)) return { ...DEFAULTS };
    state.method = id;
  }
  if (state.method === "own") {
    if (query.has("bells")) {
      const bells = number(query.get("bells"));
      if (!Number.isInteger(bells) || bells < 3 || bells > 8) return { ...DEFAULTS };
      state.bells = bells;
    }
    state.notation = query.get("notation") ?? "";
  }
  if (query.has("length")) {
    const length = query.get("length");
    if (length !== "course" && length !== "extent") return { ...DEFAULTS };
    state.extent = length === "extent";
    if (state.extent && !EXTENTS[state.method]) return { ...DEFAULTS };
  }
  if (query.has("speed")) {
    const pull = number(query.get("speed"));
    if (!(pull >= MIN_PULL && pull <= MAX_PULL)) return { ...DEFAULTS };
    state.pull = pull;
  }
  const n = bellsOf(state);
  if (query.has("bell")) {
    const bell = number(query.get("bell"));
    if (!Number.isInteger(bell) || bell < 1 || bell > n) return { ...DEFAULTS };
    state.bell = bell;
  } else {
    state.bell = Math.min(DEFAULTS.bell, n);
  }
  return state;
}

/** The address for `state`, with the `#`. */
export function format(state) {
  const query = new URLSearchParams();
  query.set("method", state.method);
  if (state.method === "own") {
    query.set("bells", String(state.bells));
    query.set("notation", state.notation);
  }
  query.set("length", state.extent ? "extent" : "course");
  query.set("speed", String(Math.round(state.pull * 10) / 10));
  query.set("bell", String(state.bell));
  return `#${query.toString()}`;
}
