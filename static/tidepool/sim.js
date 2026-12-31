// The simulation, which is Rust built to wasm (src/wasm.rs).

export const COLUMNS = 120;
export const ROWS = 80;
/** Millimeters. */
export const WIDTH = 1200;
export const HEIGHT = 800;

/** In the order of `Kind` in src/animal.rs. */
export const KINDS = [
  "weed",
  "barnacle",
  "mussel",
  "anemone",
  "periwinkle",
  "urchin",
  "whelk",
  "star",
  "crab",
  "hermit",
  "shrimp",
  "fish",
  "slug",
  "shell",
  "husk",
  "limpet",
  "lumpfish",
  "shorecrab",
  "sandpiper",
  "horseshoe",
  "grass",
  "green",
  "cluster",
  "turban",
  "ochre",
  "striped",
  "sculpin",
  "opal",
  "rose",
  "chiton",
  "octopus",
  "oystercatcher",
  "limu",
  "coral",
  "nerite",
  "opihi",
  "borer",
  "helmet",
  "cowrie",
  "drupe",
  "aama",
  "blenny",
  "tang",
  "brittle",
  "cucumber",
  "moray",
  "turnstone",
  "moss",
  "kelp",
  "crumb",
  "dahlia",
  "smooth",
  "dogwhelk",
  "greenurchin",
  "bloodstar",
  "lobster",
  "gunnel",
  "coralweed",
  "fork",
  "beadlet",
  "snakelocks",
  "topshell",
  "cushion",
  "shanny",
  "goby",
  "sucker",
];

/** In the order of `PLACES` in src/place.rs. */
export const PLACES = ["quonnie", "monterey", "oahu", "bar-harbor", "porthleven"];

/** In the order of `Doing` in src/animal.rs. */
export const DOING = [
  "rest",
  "wander",
  "graze",
  "seek",
  "eat",
  "hide",
  "shut",
  "open",
  "inspect",
  "leave",
  "spawn",
  "winter",
];

/** The numbers of an animal, in the order that src/pose.rs writes them. */
const FIELDS = [
  "id",
  "kind",
  "x",
  "y",
  "heading",
  "size",
  "doing",
  "stride",
  "shell",
  "grewIt",
  "claw",
  "ground",
  "food",
  "held",
  "moving",
  "age",
];

/** How a checkpoint can start, in the order that src/wasm.rs goes by. */
const HOW = ["carried", "given", "fresh"];

/** `VERSION` in src/simulation.rs. */
export const VERSION = 8;

/** What a reading has none of. */
const NONE = -(2 ** 31);

export async function load(bytes, place = "quonnie") {
  const at = PLACES.indexOf(place);
  const { instance } = await WebAssembly.instantiate(bytes, {});
  const wasm = instance.exports;
  // A page can get another one while a deploy is under way.
  if (wasm.version?.() !== VERSION || wasm.fields() !== FIELDS.length)
    throw new Error("tidepool.wasm is of another version");
  const json = (length) =>
    JSON.parse(new TextDecoder().decode(new Uint8Array(wasm.memory.buffer, wasm.text(), length)));
  wasm.open(0, at, 0);
  /** What this build knows of the place, in the order of its numbers. */
  const built = json(wasm.rules());
  /** Each set of numbers with the one of this build, and the number that `wasm.set` has for it. */
  const sets = (rules) => [
    ...Object.keys(built.kinds).map((kind) => [rules.kinds?.[kind], built.kinds[kind], KINDS.indexOf(kind)]),
    [rules.general, built.general, KINDS.length],
  ];
  const follows = ({ needs = 1, simulation = 1 }) => needs <= VERSION && simulation <= wasm.simulations();
  const handOver = ({ from, simulation, how, state }) => {
    if (state) {
      const where = wasm.state(state.length);
      new Uint8Array(wasm.memory.buffer, where, state.length).set(state);
    }
    if (!wasm.checkpoint(from, simulation, HOW.indexOf(how)))
      throw new Error(`the ${how} checkpoint at ${from} can't be read`);
  };
  const sameNames = (a, b) => Object.keys(a ?? {}).sort().join() === Object.keys(b).sort().join();

  return {
    /**
     * Opens the pool in the chapter of a time. It begins with the "chapter", or with the "first" one
     * of all, or goes on from a checkpoint: one of `api/pool`, with the bytes of its `state` if it
     * has one. All times are unix seconds, and minutes count from the start of the chapter.
     */
    open(time, from = "chapter") {
      const known = ["chapter", "first"].indexOf(from);
      if (known < 0) handOver(from);
      if (!wasm.open(time, at, known < 0 ? 2 : known)) throw new Error("the pool can't start at this checkpoint");
      return { number: wasm.number(), start: wasm.start(), end: wasm.end() };
    },
    /** Takes in a later checkpoint. True when `go` has to follow. */
    plan(checkpoint) {
      handOver(checkpoint);
      return Boolean(wasm.plan());
    },
    /** Takes in what was measured, a row of `api/pool`. True when `go` has to follow. */
    read: ({ from, water = NONE, wind = NONE, cloud = NONE, surge = NONE, waves = NONE }) =>
      Boolean(wasm.read(from, water, wind, cloud, surge, waves)),
    rules: built,
    /** Whether this build is new enough for a row of `api/pool`: a checkpoint, a reading, or rules. */
    follows,
    /** Whether this build has all that rules are about: each kind, number, and habit. */
    knows: (rules) =>
      follows(rules) &&
      sameNames(rules.kinds, built.kinds) &&
      sets(rules).every(([theirs, ours]) => sameNames(theirs, ours)),
    /** Takes in rules from a time on, a row of `api/pool`. True when `go` has to follow. */
    rule(rules) {
      sets(rules).forEach(([theirs, ours, kind]) =>
        Object.keys(ours).forEach((name, number) => wasm.set(kind, number, theirs[name])),
      );
      return Boolean(wasm.rule(rules.from, rules.needs));
    },
    /** Returns the minute it got to, less than 0 on the way from an earlier checkpoint. */
    go: (minute, steps = 0xffffffff) => wasm.go(minute, steps),
    sea: wasm.sea,
    nextTide: (time, high) => wasm.next_tide(time, high),
    swell: wasm.swell,
    /** How much of the sky is covered, from 0 to 1. */
    cloud: wasm.cloud,
    sun: wasm.sun,
    moon: wasm.moon,
    /** Which way they are, in degrees: 90 is east, 180 south, 270 west. */
    sunAzimuth: wasm.sun_azimuth,
    moonAzimuth: wasm.moon_azimuth,
    moonLit: wasm.moon_lit,
    /** The minute of the last gull, less than 0 when there was none in this chapter. */
    gull: wasm.gull,
    fingerprint: () => BigInt.asUintN(64, wasm.fingerprint()).toString(16).padStart(16, "0"),
    events: wasm.events,
    /** Each with who it is about, `whoIs` and `otherIs`: their name, kind in words, and place in `KINDS`. */
    log: (from = 0) => json(wasm.log(from)),
    /** The same of one that is there now, and more. `came` is a time, 0 for one the pool was made with. */
    about(id) {
      const length = wasm.about(id);
      return length ? json(length) : null;
    },
    /** Copies: the memory behind these moves when it grows. */
    film: () => new Uint8Array(wasm.memory.buffer, wasm.film(), COLUMNS * ROWS).slice(),
    rock: () => new Float32Array(wasm.memory.buffer, wasm.rock(), COLUMNS * ROWS).slice(),
    /** The animals at a fraction of the minute that `go` went to. */
    animals(fraction, live) {
      const count = wasm.frame(fraction, live);
      const all = new Float32Array(wasm.memory.buffer, wasm.poses(), count * FIELDS.length);
      return Array.from({ length: count }, (_, i) => {
        const animal = {};
        FIELDS.forEach((field, j) => (animal[field] = all[i * FIELDS.length + j]));
        animal.kind = KINDS[animal.kind];
        animal.doing = DOING[animal.doing];
        animal.grewIt = KINDS[animal.grewIt];
        return animal;
      });
    },
  };
}
