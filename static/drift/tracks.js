// The trips of the fleet for playing them: reading api/tracks, where a bottle is on a day, how fast
// time goes, and which sentence is shown when. Pure: nothing here touches the page.

import { movedOn } from "./bottles.js";
import { latOfY, lonOfX, wrapLon, worldX, worldY } from "./projection.js";
import { count, distanceKm, longDate, shortDate, withoutIsland } from "./words.js";

export const DAY = 86_400;
/** The bottles of the fleet have the numbers 1 to 100; visitors' bottles come after them in api/tracks. */
export const FLEET = 100;
/** Days in a month, for the pace of one month a second. */
export const MONTH_DAYS = 30.4375;
/** No trip plays for less than this many seconds. */
export const MIN_SECONDS = 8;
/** A sentence stays at least this long (seconds). */
export const SENTENCE_SECONDS = 1.5;
/** How long the tail behind a bottle is, in days. */
export const TAIL_DAYS = 60;
/** The most points of a tail that `tailOf` writes. */
export const TAIL_POINTS = 512;

const grouped = (n) => n.toLocaleString("en-US");

/**
 * Reads the answer of api/tracks: { today, bottles: [{ id, first, lat, lon }] }, `first` the day since 1970 of the
 * first place and `lat` and `lon` the places in degrees, one a day, the longitudes going on past 180.
 */
export function parseTracks(buffer) {
  const bytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (bytes.length < 16 || String.fromCharCode(...bytes.subarray(0, 4)) !== "DTRK") throw new Error("not a tracks file");
  if (view.getUint32(4, true) !== 1) throw new Error("unknown version of the tracks file");
  const [today, total] = [view.getUint32(8, true), view.getUint32(12, true)];
  const bottles = [];
  let at = 16;
  for (let i = 0; i < total; i++) {
    if (at + 20 > bytes.length) throw new Error("the tracks file ends too soon");
    const [id, first, n] = [view.getUint32(at, true), view.getUint32(at + 4, true), view.getUint32(at + 8, true)];
    if (n < 1) throw new Error("a bottle of the tracks file has no place");
    const size = 20 + (n - 1) * 4;
    if (at + size > bytes.length) throw new Error("the tracks file ends too soon");
    const [lat, lon] = [new Float64Array(n), new Float64Array(n)];
    let [la, lo] = [view.getInt32(at + 12, true), view.getInt32(at + 16, true)];
    for (let k = 0; k < n; k++) {
      if (k > 0) {
        la += view.getInt16(at + 20 + (k - 1) * 4, true);
        lo += view.getInt16(at + 22 + (k - 1) * 4, true);
      }
      if (Math.abs(la) > 90_000) throw new Error("a place of the tracks file is off the earth");
      [lat[k], lon[k]] = [la / 1000, lo / 1000];
    }
    bottles.push({ id, first, lat, lon });
    at += size;
  }
  if (at !== bytes.length) throw new Error("the tracks file has more than it says");
  return { today, bottles };
}

/**
 * A track for asking places: `t` in seconds since 1970, increasing, and `lat` and `lon` in degrees with
 * longitudes that go on past 180. `wx` and `wy` are the places in world units (see projection.js).
 */
export function makeTrack(t, lat, lon, extra = {}) {
  const n = t.length;
  const [wx, wy] = [new Float64Array(n), new Float64Array(n)];
  for (let i = 0; i < n; i++) [wx[i], wy[i]] = [worldX(lon[i]), worldY(lat[i])];
  return { n, t, lat, lon, wx, wy, ...extra };
}

/**
 * The tracks of the fleet from api/tracks and the bottles of api/sea. A place is that of 00:00 UTC of its day. The
 * last place of a bottle that has ended is where it ended, at the time it ended; a bottle that is at sea goes on
 * in a straight line from its last place to where it is at `now` (seconds since 1970). Bottles of visitors are left out.
 */
export function fleetTracks(parsed, seaBottles, now, maxId = FLEET) {
  const byId = new Map(seaBottles.map((b) => [b.id, b]));
  const out = [];
  for (const raw of parsed.bottles) {
    if (raw.id < 1 || raw.id > maxId) continue;
    const b = byId.get(raw.id) ?? null;
    const n = raw.lat.length;
    const atSea = !b || b.state === "sea";
    const [t, lat, lon] = [new Float64Array(n + (b && atSea ? 1 : 0)), new Float64Array(n + (b && atSea ? 1 : 0)), new Float64Array(n + (b && atSea ? 1 : 0))];
    for (let i = 0; i < n; i++) [t[i], lat[i], lon[i]] = [(raw.first + i) * DAY, raw.lat[i], raw.lon[i]];
    if (b && !atSea && b.ended) t[n - 1] = Math.max(b.ended, n > 1 ? t[n - 2] : t[0]);
    if (b && atSea) {
      const [la, lo] = movedOn(b, now - b.hour * 3600);
      [t[n], lat[n], lon[n]] = [Math.max(now, t[n - 1]), la, lon[n - 1] + wrapLon(lo - lon[n - 1])];
    }
    out.push(makeTrack(t, lat, lon, { id: raw.id, bottle: b, state: atSea ? "sea" : b.state, ended: atSea ? null : t[n - 1] }));
  }
  return out;
}

/**
 * The track of one bottle from the answer of api/bottles/ID (`track` is [[hour, lat, lon], ...]), with the
 * distance traveled up to each place in `km`, so that it ends at the bottle's own `km`.
 */
export function tripTrack(bottle) {
  const list = bottle.track ?? [];
  const n = list.length;
  const [t, lat, lon, km] = [new Float64Array(n), new Float64Array(n), new Float64Array(n), new Float64Array(n)];
  for (let i = 0; i < n; i++) {
    const [hour, la, lo] = list[i];
    t[i] = hour * 3600;
    lat[i] = la;
    lon[i] = i === 0 ? lo : lon[i - 1] + wrapLon(lo - lon[i - 1]);
    if (i > 0) km[i] = km[i - 1] + distanceKm([lat[i - 1], lon[i - 1]], [la, lo]);
  }
  const scale = n > 1 && km[n - 1] > 0 && bottle.km > 0 ? bottle.km / km[n - 1] : 1;
  for (let i = 0; i < n; i++) km[i] *= scale;
  return makeTrack(t, lat, lon, { id: bottle.id, km, bottle, state: bottle.state });
}

/** The index i of the last place at or before `seconds`, at most n - 2 (0 for a track of one place). */
function before(t, seconds) {
  let [lo, hi] = [0, t.length - 1];
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (t[mid] <= seconds) lo = mid;
    else hi = mid;
  }
  return lo;
}

/** The share of the way from place i to place i + 1 at `seconds`. */
const share = (t, i, seconds) => (t[i + 1] > t[i] ? Math.min(Math.max((seconds - t[i]) / (t[i + 1] - t[i]), 0), 1) : 0);

/** [x, y] in world units where a bottle is at `seconds`: in a straight line between two days, and where it began or ended outside its trip. */
export function worldAt(track, seconds, out = [0, 0]) {
  const { t, wx, wy, n } = track;
  if (n === 1 || seconds <= t[0]) [out[0], out[1]] = [wx[0], wy[0]];
  else if (seconds >= t[n - 1]) [out[0], out[1]] = [wx[n - 1], wy[n - 1]];
  else {
    const i = before(t, seconds);
    const f = share(t, i, seconds);
    [out[0], out[1]] = [wx[i] + (wx[i + 1] - wx[i]) * f, wy[i] + (wy[i + 1] - wy[i]) * f];
  }
  return out;
}

/** [lat, lon] where a bottle is at `seconds`, the longitude in [-180, 180). */
export function placeAt(track, seconds) {
  const [x, y] = worldAt(track, seconds);
  return [latOfY(y), wrapLon(lonOfX(x))];
}

/** The distance in km that a trip (from `tripTrack`) has gone by `seconds`. */
export function kmAt(track, seconds) {
  const { t, km, n } = track;
  if (n === 0) return 0;
  if (n === 1 || seconds <= t[0]) return km[0];
  if (seconds >= t[n - 1]) return km[n - 1];
  const i = before(t, seconds);
  return km[i] + (km[i + 1] - km[i]) * share(t, i, seconds);
}

/**
 * Writes the tail of a bottle at `seconds` into `buf` ({ t, x, y }, arrays of TAIL_POINTS): the places of the last
 * `days`, the oldest first, from where it was then to where it is. A bottle that has ended has its tail shortened
 * from the old end as time goes on, down to its place alone. Answers how many points there are.
 */
export function tailOf(track, seconds, days, buf) {
  const { t, wx, wy, n } = track;
  const end = Math.min(seconds, t[n - 1]);
  const from = Math.min(Math.max(seconds - days * DAY, t[0]), end);
  let m = 0;
  const put = (time, x, y) => {
    if (m < TAIL_POINTS) [buf.t[m], buf.x[m], buf.y[m]] = [time, x, y];
    m++;
  };
  const at = [0, 0];
  worldAt(track, from, at);
  put(from, at[0], at[1]);
  if (end > from) {
    for (let i = before(t, from) + 1; i < n && t[i] < end; i++) put(t[i], wx[i], wy[i]);
    worldAt(track, end, at);
    put(end, at[0], at[1]);
  }
  return Math.min(m, TAIL_POINTS);
}

/**
 * How time goes: `seconds` that a trip of `days` days takes to play (a month a second, and never less than 8
 * seconds), and `perSecond`, the days that pass in each second.
 */
export function paceOf(days) {
  const seconds = Math.max(days / MONTH_DAYS, MIN_SECONDS);
  return { seconds, perSecond: days / seconds };
}

/**
 * The sentences of `events` ([{ at, text }] by time, `at` in days) that are shown, when `perSecond` days go by in a second:
 * each stays at least `gap` seconds, those that come within that time of the one before are left out, and the last one is always shown.
 */
export function thinEvents(events, perSecond, gap = SENTENCE_SECONDS) {
  const least = gap * perSecond;
  const kept = [];
  for (const e of events) if (!kept.length || e.at - kept[kept.length - 1].at >= least) kept.push(e);
  const last = events[events.length - 1];
  if (last && kept[kept.length - 1] !== last) {
    while (kept.length && last.at - kept[kept.length - 1].at < least) kept.pop();
    kept.push(last);
  }
  return kept;
}

/** The last event at or before day `at`, or null before the first. */
export function eventAt(events, at) {
  let found = null;
  for (const e of events) {
    if (e.at > at) break;
    found = e;
  }
  return found;
}

/**
 * The events of one trip, from its log (oldest first): [{ at, when, text }] in days since `start`, each with its date. The
 * distances are left out, as the distance is shown all the time, and the names of islands, as the chart shows them. A bottle can end some
 * hours after the last place of its track, at day `days`: its end is told then. One that is at sea has `last`, the sentence for today.
 */
export function tripEvents(entries, start, days, last = null) {
  const events = entries
    .filter((e) => e.kind !== "distance")
    .map((e) => ({ at: Math.min(Math.max((e.hour * 3600 - start) / DAY, 0), days), when: shortDate(e.hour * 3600), text: withoutIsland(e.text) }));
  if (last) events.push({ at: days, text: last });
  return events;
}

/** How a bottle that has ended is told beside the date: `Swift Heron washed ashore 3 miles from Tulum, Mexico.` */
export function endSentence(bottle, units) {
  const place = bottle.place ? ` ${withoutIsland(units.place(bottle.place))}` : "";
  if (bottle.state === "stuck") return `${bottle.name} got stuck${place && `${place},`} in ice or a harbor.`;
  return `${bottle.name} washed ashore${place}.`;
}

/** The events of all trips: [{ at, text, id }] in days since `start`, for each bottle that has ended. */
export function endings(tracks, start, units) {
  return tracks
    .filter((tr) => tr.bottle && tr.state !== "sea")
    .map((tr) => ({ at: (tr.ended - start) / DAY, text: endSentence(tr.bottle, units), id: tr.id }))
    .sort((a, b) => a.at - b.at || a.id - b.id);
}

/** How many bottles are still at sea at `seconds`: those that have not ended by then. */
export const stillAt = (tracks, seconds) => tracks.reduce((n, tr) => n + (tr.ended === null || tr.ended > seconds ? 1 : 0), 0);

export const countText = (still, total) => `${grouped(still)} of ${grouped(total)} still at sea`;

/** The sentence before any bottle has ended. */
export const beginSentence = (total, start) => `${count(total, "bottle")} ${total === 1 ? "was" : "were"} dropped on ${longDate(start)}.`;

/** The sentence at the end of all trips. The count beside the date says how many are at sea. */
export const finalSentence = (still, total) => `${still < total ? "The pale ones are ashore. " : ""}Press any bottle to see its trip.`;
