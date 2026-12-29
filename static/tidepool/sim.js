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
];

/** In the order of `PLACES` in src/place.rs. */
export const PLACES = ["quonnie", "monterey", "oahu", "bar-harbor"];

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

/** What a reading has none of. */
const NONE = -(2 ** 31);

export async function load(bytes, place = "quonnie") {
  const at = PLACES.indexOf(place);
  const { instance } = await WebAssembly.instantiate(bytes, {});
  const wasm = instance.exports;
  // One from before there were places takes only a time, and would open the pond's pool for any. A page can
  // get it while a deploy is under way.
  if (wasm.fields() !== FIELDS.length || wasm.open.length !== 2)
    throw new Error("tidepool.wasm is of another version");
  const json = (length) =>
    JSON.parse(new TextDecoder().decode(new Uint8Array(wasm.memory.buffer, wasm.text(), length)));
  wasm.open(0, at);
  /** What this build knows of the place, in the order of its numbers. */
  const built = json(wasm.rules());
  /** Each set of numbers with the one of this build, and the number that `wasm.set` has for it. */
  const sets = (rules) => [
    ...Object.keys(built.kinds).map((kind) => [rules.kinds?.[kind], built.kinds[kind], KINDS.indexOf(kind)]),
    [rules.general, built.general, KINDS.length],
  ];
  const follows = ({ needs = 1 }) => needs <= wasm.version();
  const sameNames = (a, b) => Object.keys(a ?? {}).sort().join() === Object.keys(b).sort().join();

  return {
    /** Opens the pool of a time, in its first minute. All times are unix seconds. */
    open(time) {
      wasm.open(time, at);
      return { number: wasm.number(), start: wasm.start(), end: wasm.end() };
    },
    /** Takes in what was measured, a row of `api/inputs`. True when `go` has to follow. */
    read: ({ from, water = NONE, wind = NONE, cloud = NONE, surge = NONE, waves = NONE }) =>
      Boolean(wasm.read(from, water, wind, cloud, surge, waves)),
    /** What this build can do, which rules can ask for. */
    version: wasm.version(),
    rules: built,
    /** Whether this build is new enough for a row of `api/inputs`, a reading or rules. */
    follows,
    /** Whether this build has all that rules are about: each kind, number, and habit. */
    knows: (rules) =>
      follows(rules) &&
      sameNames(rules.kinds, built.kinds) &&
      sets(rules).every(([theirs, ours]) => sameNames(theirs, ours)),
    /** Takes in rules from a time on, a row of `api/inputs`. True when `go` has to follow. */
    rule(rules) {
      sets(rules).forEach(([theirs, ours, kind]) =>
        Object.keys(ours).forEach((name, number) => wasm.set(kind, number, theirs[name])),
      );
      return Boolean(wasm.rule(rules.from, rules.needs));
    },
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
    gull: wasm.gull,
    fingerprint: () => BigInt.asUintN(64, wasm.fingerprint()).toString(16).padStart(16, "0"),
    events: wasm.events,
    /** Each with who it is about, `whoIs` and `otherIs`: their name, kind in words, and place in `KINDS`. */
    log: (from = 0) => json(wasm.log(from)),
    /** The same of one that is there now, and more. */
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
