// The log of a bottle, written from its positions (DRIFT-14): when and where it was dropped, the
// seas it came into, fast currents, high waves, towns it came near, crossings of the equator and the
// date line, distances, and how it ended. One entry a day at most, the newest on top.

import { inSea } from "./land.js";
import { worldX, worldY } from "./projection.js";
import { count, distanceKm, withThe } from "./words.js";

const DAY_HOURS = 24;
/** A sea is told again only when the bottle was last in it longer ago than this, in hours. */
const SEA_MEMORY = 60 * DAY_HOURS;
/** A bottle must stay this many days in a sea for it to be told, so that a bay that is passed is not. */
const DWELL = 3;
/** A sea that it left only for a while is told when the bottle has been back in it for this long, in hours. */
const BACK = 30 * DAY_HOURS;
/** A line is crossed when the bottle stays on its other side for this long, in hours, or is there now. */
const STAY = 30 * DAY_HOURS;
/** Fast currents that are less than this many days apart are told as one. */
const MERGE_DAYS = 5;
/** One that lasts for fewer days is not told. */
const FAST_DAYS = 3;
const FAST_MS = 1;
const HIGH_WAVE = 6;
const MILEPOSTS = [1000, 5000, 10000];
const KM_PER_MILE = 1.609344;
/** What is told first when two things happen on a day. */
const ORDER = ["end", "start", "sea", "cross", "distance", "wave", "town", "fast"];
/** Kinds of which no three come in a row. Crossings are not among them: each goes the other way than the one before. */
const SPARE = new Set(["sea", "wave", "town", "fast"]);

/** One place for each day of a track [[hour, lat, lon], ...], and its last. */
export function daily(track) {
  const out = [];
  for (const p of track) {
    if (!out.length || p[0] - out[out.length - 1][0] >= DAY_HOURS - 0.5) out.push(p);
  }
  const last = track[track.length - 1];
  if (last && out[out.length - 1] !== last) {
    if (out.length > 1 && last[0] - out[out.length - 1][0] < DAY_HOURS / 2) out[out.length - 1] = last;
    else out.push(last);
  }
  return out;
}

const orderedSeas = new WeakMap();

/** The seas of `store.seas`, the smallest first. */
function smallestFirst(seas) {
  let list = orderedSeas.get(seas);
  if (!list) {
    const area = (s) => (s.box[1] - s.box[0]) * (s.box[3] - s.box[2]);
    list = [...seas].sort((a, b) => area(a) - area(b));
    orderedSeas.set(seas, list);
  }
  return list;
}

/** The smallest sea that holds a place, or null. */
export function seaAt(seas, lat, lon) {
  const [x, y] = [worldX(lon), worldY(lat)];
  return smallestFirst(seas).find((sea) => inSea(sea, x, y)) ?? null;
}

/** Whether one sea lies around another: leaving a small sea for the one that holds it is not news. */
const encloses = (big, { box: s }) => big.parts.some(({ box: b }) => b[0] <= s[0] && b[1] >= s[1] && b[2] <= s[2] && b[3] >= s[3]);

/** The towns of `passed` ([[hour, km, name]]) that are told: the closest of those within 60 days of each other. */
export function townsTold(passed) {
  const byTown = new Map();
  for (const p of passed) {
    if (!byTown.has(p[2])) byTown.set(p[2], []);
    byTown.get(p[2]).push(p);
  }
  const out = [];
  for (const list of byTown.values()) {
    list.sort((a, b) => a[0] - b[0]);
    let best = null;
    let last = -Infinity;
    for (const p of list) {
      if (best && p[0] - last > SEA_MEMORY) {
        out.push(best);
        best = null;
      }
      if (!best || p[1] < best[1]) best = p;
      last = p[0];
    }
    if (best) out.push(best);
  }
  return out;
}

/** Where a track is at an hour: the place of its nearest point. */
function placeAt(track, hour) {
  let best = track[0];
  for (const p of track) if (Math.abs(p[0] - hour) < Math.abs(best[0] - hour)) best = p;
  return best ? [best[1], best[2]] : [0, 0];
}

/**
 * The samples with which a track comes to the other side of a line for good: [{ at, up }], where `side` of each sample is a whole
 * number, or null on the line, and `up` says that it grew. Going back and forth over the line is one crossing, or none.
 */
function crossings(samples, side) {
  const turns = [];
  let [was, told] = [null, null];
  samples.forEach((at, i) => {
    const now = side[i];
    if (now === null) return;
    if (was !== null && now !== was) turns.push({ at, now });
    told ??= now;
    was = now;
  });
  const out = [];
  turns.forEach(({ at, now }, k) => {
    if (now === told || (k + 1 < turns.length && turns[k + 1].at[0] - at[0] < STAY)) return;
    out.push({ at, up: now > told });
    told = now;
  });
  return out;
}

/**
 * The log of a bottle (the answer of /api/bottles/ID), newest first: [{ hour, lat, lon, kind, text }].
 * `seas` is `store.seas` of land.js (null when the names have not loaded), `units` is from units.js.
 */
export function logOf(bottle, seas, units) {
  const track = bottle.track ?? [];
  const found = [];
  const add = (hour, lat, lon, kind, text) => found.push({ hour, lat, lon, kind, text });
  const samples = daily(track);
  const placeSeas = samples.map((s) => (seas?.length ? seaAt(seas, s[1], s[2]) : null));

  // where it started
  const [start] = samples;
  const from = bottle.from ?? (start ? [start[1], start[2]] : [0, 0]);
  const hour0 = start ? start[0] : Math.floor(bottle.dropped / 3600);
  if (bottle.from_place) add(hour0, from[0], from[1], "start", `Dropped ${units.place(bottle.from_place)}.`);
  else if (placeSeas[0]) add(hour0, from[0], from[1], "start", `Dropped in ${withThe(placeSeas[0].name)}.`);
  else add(hour0, from[0], from[1], "start", "Dropped in open water.");

  // the seas
  let current = placeSeas[0];
  const lastIn = new Map(current ? [[current.name, samples[0][0]]] : []);
  let candidate = null;
  let named = current;
  let back = null;
  const told = new Set(current ? [current.name] : []);
  const cameInto = ({ sea, at }) => {
    add(at[0], at[1], at[2], "sea", `Came ${told.has(sea.name) ? "back " : ""}into ${withThe(sea.name)}.`);
    told.add(sea.name);
    named = sea;
  };
  for (let i = 1; i < samples.length; i++) {
    const sea = placeSeas[i];
    if (!sea || sea === current) candidate = null;
    else if (candidate?.sea === sea) candidate.n++;
    else candidate = { sea, at: samples[i], n: 1, before: lastIn.get(sea.name) ?? -Infinity };
    if (candidate && candidate.n >= DWELL) {
      const news = !(current && encloses(candidate.sea, current));
      const isNew = candidate.at[0] - candidate.before > SEA_MEMORY;
      if (news && isNew) cameInto(candidate);
      back = news && !isNew && candidate.sea !== named ? candidate : null;
      current = candidate.sea;
      candidate = null;
    }
    if (back && samples[i][0] - back.at[0] >= BACK) {
      cameInto(back);
      back = null;
    }
    if (sea) lastIn.set(sea.name, samples[i][0]);
  }

  // fast currents, crossings, and distances
  const fast = [];
  let path = 0;
  const legs = [0];
  for (let i = 1; i < samples.length; i++) {
    const [a, b] = [samples[i - 1], samples[i]];
    const km = distanceKm([a[1], a[2]], [b[1], b[2]]);
    path += km;
    legs.push(path);
    const ms = (km * 1000) / ((b[0] - a[0]) * 3600);
    if (ms >= FAST_MS) fast.push({ from: a, to: b, ms });
  }
  for (let i = 0; i < fast.length; ) {
    let j = i;
    let top = fast[i].ms;
    while (j + 1 < fast.length && (fast[j + 1].from[0] - fast[j].to[0]) / DAY_HOURS < MERGE_DAYS) {
      j++;
      top = Math.max(top, fast[j].ms);
    }
    const [a, b] = [fast[i].from, fast[j].to];
    const days = Math.max(1, Math.round((b[0] - a[0]) / DAY_HOURS));
    if (days >= FAST_DAYS) add(a[0], a[1], a[2], "fast", `In a fast current for ${count(days, "day")}, up to ${units.speed(top)}.`);
    i = j + 1;
  }

  for (const { at, up } of crossings(samples, samples.map((s) => Math.sign(s[1]) || null))) {
    add(...at, "cross", `Crossed the equator, going ${up ? "north" : "south"}.`);
  }
  // how many times it has gone around over the date line, to the east
  let around = 0;
  const rounds = samples.map((s, i) => (around += i && Math.abs(s[2] - samples[i - 1][2]) > 180 ? Math.sign(samples[i - 1][2] - s[2]) : 0));
  for (const { at, up } of crossings(samples, rounds)) add(...at, "cross", `Crossed the date line, going ${up ? "east" : "west"}.`);

  const unit = units.imperial ? KM_PER_MILE : 1;
  const scale = path > 0 && bottle.km > 0 ? bottle.km / path : 1;
  let next = 0;
  const posts = (n) => (n < MILEPOSTS.length ? MILEPOSTS[n] : (n - MILEPOSTS.length + 2) * 10000) * unit;
  for (let i = 1; i < samples.length; i++) {
    while (legs[i] * scale >= posts(next)) {
      add(samples[i][0], samples[i][1], samples[i][2], "distance", `Has traveled ${units.distance(posts(next))}.`);
      next++;
    }
  }

  // waves and towns
  for (const [hour, m] of bottle.waves ?? []) {
    if (m >= HIGH_WAVE) add(hour, ...placeAt(track, hour), "wave", `Waves of ${units.height(m)}.`);
  }
  for (const [hour, km, town] of townsTold(bottle.passed ?? [])) {
    add(hour, ...placeAt(track, hour), "town", `Passed ${units.distance(km)} from ${town}.`);
  }

  // the end
  if (bottle.state !== "sea" && bottle.ended) {
    const place = bottle.place ? ` ${units.place(bottle.place)}` : "";
    const text = bottle.state === "stuck" ? `Got stuck${place}.` : `Washed ashore${place}.`;
    add(Math.floor(bottle.ended / 3600), bottle.lat, bottle.lon, "end", text);
  }

  return thin(oneADay(found));
}

/** The most notable entry of each day, the newest first. */
function oneADay(found) {
  const days = new Map();
  for (const e of found) {
    const day = Math.floor(e.hour / DAY_HOURS);
    const old = days.get(day);
    if (!old || ORDER.indexOf(e.kind) < ORDER.indexOf(old.kind)) days.set(day, e);
  }
  return [...days.values()].sort((a, b) => b.hour - a.hour);
}

/** Leaves out the entries in the middle of three or more of one kind in a row. */
function thin(list) {
  const out = [];
  for (let i = 0; i < list.length; i++) {
    const kind = list[i].kind;
    if (SPARE.has(kind) && i > 0 && i < list.length - 1 && list[i - 1].kind === kind && list[i + 1].kind === kind) continue;
    out.push(list[i]);
  }
  return out;
}
