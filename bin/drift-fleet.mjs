#!/usr/bin/env node
// The fleet of /drift/: 100 bottles sailed from January 1, 2022 on in Open-Meteo's archive of ocean
// currents (Meteo-France, 1/12 degree), with the steps of bin/drift-steps.mjs, which the server takes
// from the last hour on. See spec/drift.md (DRIFT-10).
//
//   node bin/drift-fleet.mjs run OM_DIR CACHE_DIR [--bottles N] [--days D] [--until HOUR] [--out DIR]
//   node bin/drift-fleet.mjs compare OM_DIR LAT LON YYYY-MM-DD
//
// OM_DIR is a folder with the reader installed, outside this repository, as it is GPL-2.0-only
// and none of it is part of this project:
//
//   mkdir OM_DIR && cd OM_DIR && npm install @openmeteo/file-reader
//
// The archive is read slowly: 8 reads at a time and 40 a second at the most, 5 minutes of rest after an
// answer of 429 or 503 and slower after that. Every block that is read is kept in CACHE_DIR, so that
// a run that stops goes on from there. `compare` makes one request to the marine API. Its hours
// differ a little: hour h of the API is the mean of the archive's h - 1 and h (DRIFT-10).

import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { buildIndex, isLand, parseLand } from "./drift-geo.mjs";
import { FORMULA, Need, STUCK_HOURS, hourly } from "./drift-steps.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const ARCHIVE = "https://openmeteo.s3.us-west-2.amazonaws.com/data/meteofrance_currents";
const CHUNK_HOURS = 360;
const BLOCK_COLUMNS = 8;
const half = (x) => Math.floor(x + 0.5);

/** 100 starting places: lat, lon, and where. None in ice or within 3 km of land (see the test). */
export const PLACES = [
  [41.28, -71.62, "off Charlestown, Rhode Island"],
  [40.0, -69.0, "south of Nantucket"], [37.0, -72.0, "the Gulf Stream off Virginia"],
  [35.0, -74.5, "the Gulf Stream off Cape Hatteras"], [32.0, -76.0, "the Gulf Stream off Georgia"],
  [26.0, -79.5, "the Florida Straits"], [40.0, -60.0, "the Gulf Stream, east"],
  [42.0, -50.0, "the Grand Banks"], [45.0, -40.0, "the North Atlantic Current"],
  [48.0, -30.0, "the North Atlantic Current, east"], [50.0, -15.0, "west of Ireland"],
  [56.0, -10.0, "west of Scotland"], [60.0, -25.0, "south of Iceland"],
  [58.0, -45.0, "the Irminger Sea"], [66.0, -27.0, "the Denmark Strait"],
  [70.0, 0.0, "the Norwegian Sea"], [72.0, 10.0, "north of Norway"],
  [55.0, -52.0, "the Labrador Current"], [50.0, -48.0, "off Newfoundland"],
  [14.0, -75.0, "the Caribbean"], [15.0, -68.0, "the eastern Caribbean"],
  [12.0, -80.0, "off Nicaragua"], [25.0, -90.0, "the Gulf of Mexico"],
  [22.0, -85.0, "the Yucatan Channel"], [27.0, -88.0, "the Loop Current"],
  [35.0, -45.0, "the middle of the North Atlantic"], [30.0, -50.0, "the Sargasso Sea"],
  [25.0, -55.0, "the Sargasso Sea, south"], [20.0, -40.0, "the North Equatorial Current"],
  [15.0, -30.0, "off Cape Verde"], [10.0, -25.0, "the doldrums"],
  [5.0, -20.0, "the equatorial Atlantic"], [0.5, -25.0, "on the equator, Atlantic"],
  [-5.0, -30.0, "off Brazil"], [-15.0, -35.0, "the Brazil Current"],
  [-25.0, -40.0, "off Rio"], [-35.0, -50.0, "the Brazil-Malvinas confluence"],
  [-45.0, -45.0, "the South Atlantic"], [-35.0, -25.0, "the South Atlantic gyre"],
  [-30.0, -10.0, "off St Helena"], [-25.0, 0.0, "the South Atlantic, east"],
  [-30.0, 12.0, "the Benguela Current"], [-20.0, 5.0, "off Namibia"],
  [30.0, -20.0, "the Canary Current"], [25.0, -22.0, "off Western Sahara"],
  [20.0, -20.0, "off Mauritania"], [2.0, -3.0, "the Gulf of Guinea"],
  [35.0, 18.0, "the central Mediterranean"], [36.0, -3.5, "the Alboran Sea"],
  [33.0, 28.0, "the eastern Mediterranean"], [38.0, 12.0, "south of Sicily"],
  [-36.0, 28.0, "the Agulhas Current"], [-35.0, 40.0, "the Agulhas Retroflection"],
  [-25.0, 55.0, "east of Madagascar"], [-15.0, 55.0, "the South Equatorial Current"],
  [-5.0, 60.0, "the Seychelles"], [-10.0, 70.0, "the Indian Ocean"],
  [-20.0, 80.0, "the Indian Ocean, south"], [-30.0, 90.0, "the southern Indian Ocean"],
  [4.0, 52.0, "the Somali Current"], [10.0, 60.0, "the Arabian Sea"],
  [15.0, 65.0, "the Arabian Sea, east"], [8.0, 85.0, "south of Sri Lanka"],
  [15.0, 88.0, "the Bay of Bengal"], [-5.0, 95.0, "off Sumatra"],
  [-12.0, 100.0, "south of Java"], [-20.0, 110.0, "off Western Australia"],
  [32.0, 136.0, "the Kuroshio"], [35.0, 142.0, "the Kuroshio Extension"],
  [38.0, 146.0, "east of Japan"], [40.0, 150.0, "the Oyashio"],
  [35.0, 160.0, "the western Pacific"], [40.0, 170.0, "the North Pacific"],
  [45.0, -175.0, "the North Pacific Current"], [40.0, -160.0, "the North Pacific, east"],
  [35.0, -140.0, "the Pacific gyre"], [38.0, -125.0, "the California Current"],
  [33.0, -122.0, "off Southern California"], [28.0, -118.0, "off Baja California"],
  [20.0, -110.0, "off Mexico"], [10.0, -100.0, "the eastern tropical Pacific"],
  [5.0, -90.0, "near the Galapagos"], [-5.0, -110.0, "the South Equatorial Current, Pacific"],
  [-10.0, -82.0, "the Humboldt Current"], [-20.0, -75.0, "off northern Chile"],
  [-30.0, -73.0, "off central Chile"], [-45.0, -80.0, "off Patagonia"],
  [-55.0, -130.0, "the Southern Ocean, Pacific"], [-20.0, -150.0, "French Polynesia"],
  [-30.0, -175.0, "the South Pacific"], [-35.0, 160.0, "the Tasman Sea"],
  [-30.0, 155.0, "the East Australian Current"], [-10.0, 160.0, "the Solomon Sea"],
  [5.0, 170.0, "the Marshall Islands"], [15.0, 135.0, "the Philippine Sea"],
  [19.0, -160.0, "west of Hawaii"], [-40.0, 155.0, "the Tasman Sea, south"],
  [-55.0, 0.0, "the Southern Ocean, Atlantic"],
  [-52.0, 40.0, "the Southern Ocean, Indian"], [-55.0, 80.0, "the Kerguelen Plateau"],
];

const GLASS = ["green", "amber", "blue", "clear"];

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** A name and a glass for the bottle with this id, by a seed, from crates/drift/data/words.json. */
export function nameFor(id, words) {
  const random = mulberry32(id * 7919 + 17);
  const pick = (list) => list[Math.floor(random() * list.length)];
  return { name: `${pick(words.first)} ${pick(words.second)}`, glass: pick(GLASS) };
}

/** Zigzag varint of a whole number. */
export function varint(n, out) {
  let z = n >= 0 ? n * 2 : -n * 2 - 1;
  while (z >= 0x80) {
    out.push((z % 0x80) | 0x80);
    z = Math.floor(z / 0x80);
  }
  out.push(z);
}

/** The steps of a track, from 0, 0, as the server's `tracks.bin` has them. */
export function encodeTrack(points, out = []) {
  let [la, lo] = [0, 0];
  for (const [a, o] of points) {
    varint(a - la, out);
    varint(o - lo, out);
    [la, lo] = [a, o];
  }
  return out;
}

/**
 * Lets requests through: `concurrent` at a time and `perSecond` a second at the most. An answer of 429
 * or 503 stops all of them for `pauseMs`, and the pace is halved after it.
 */
export function limiter({
  concurrent = 8,
  perSecond = 40,
  pauseMs = 5 * 60_000,
  now = () => Date.now(),
  sleep = (ms) => new Promise((r) => setTimeout(r, ms)),
} = {}) {
  let active = 0;
  let nextAt = 0;
  let pausedUntil = 0;
  let interval = 1000 / perSecond;
  const waiting = [];
  const stats = { requests: 0, pauses: 0, peak: 0 };
  async function acquire() {
    for (;;) {
      const t = now();
      if (t < pausedUntil) await sleep(pausedUntil - t);
      else if (active >= concurrent) await new Promise((r) => waiting.push(r));
      else if (nextAt > t) await sleep(nextAt - t);
      else {
        active++;
        stats.peak = Math.max(stats.peak, active);
        nextAt = t + interval;
        return;
      }
    }
  }
  /** Runs `send`, which gives a response, until the answer is not 429 or 503. */
  async function run(send) {
    for (;;) {
      await acquire();
      let answer;
      try {
        stats.requests++;
        answer = await send();
      } finally {
        active--;
        waiting.shift()?.();
      }
      if (answer.status !== 429 && answer.status !== 503) return answer;
      pausedUntil = now() + pauseMs;
      interval *= 2;
      stats.pauses++;
    }
  }
  return { run, stats };
}

const RETRIES = 12;

/** A hand-made list of blocks for the archive, kept on disk. */
export class Archive {
  constructor({ reader, cache, log = () => {}, sleep = (ms) => new Promise((r) => setTimeout(r, ms)) }) {
    this.sleep = sleep;
    this.reader = reader;
    this.cache = cache;
    this.blocks = new Map();
    this.files = new Map();
    this.stats = { read: 0, kept: 0 };
    this.log = log;
  }

  async file(name, chunk) {
    const key = `${name}/${chunk}`;
    if (!this.files.has(key)) {
      const url = `${ARCHIVE}/${name}/chunk_${chunk}.om`;
      this.files.set(
        key,
        this.reader.OmFileReader.create(new this.reader.OmHttpBackend({ url })).catch((e) => {
          this.files.delete(key);
          throw new Error(`${url}: ${e.message}`);
        }),
      );
    }
    return this.files.get(key);
  }

  async block(name, chunk, row, cb) {
    const path = join(this.cache, name, String(chunk), `${row}_${cb}.f32`);
    if (existsSync(path)) {
      const b = readFileSync(path);
      this.stats.kept++;
      return new Float32Array(b.buffer, b.byteOffset, b.length / 4);
    }
    const c0 = cb * BLOCK_COLUMNS;
    let data;
    // a dropped connection is not the end of a run of hours: wait, open the file again, and retry
    for (let attempt = 0; ; attempt++) {
      try {
        const reader = await this.file(name, chunk);
        data = await reader.read({
          type: this.reader.OmDataType.FloatArray,
          ranges: [
            { start: row, end: row + 1 },
            { start: c0, end: c0 + BLOCK_COLUMNS },
            { start: 0, end: CHUNK_HOURS },
          ],
        });
        break;
      } catch (e) {
        if (attempt >= RETRIES) throw e;
        this.files.delete(`${name}/${chunk}`);
        const wait = Math.min(120_000, 2_000 * 2 ** attempt);
        this.log(`read of ${name}/${chunk} ${row} failed (${e.message}), retry in ${wait / 1000} s`);
        await this.sleep(wait);
      }
    }
    const floats = Float32Array.from(data);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(`${path}.tmp`, Buffer.from(floats.buffer));
    renameSync(`${path}.tmp`, path);
    this.stats.read++;
    return floats;
  }

  /**
   * Loads what `look` needs for the cell at `hour`: that hour and the next, which a step between
   * them reads, and which may be in the next chunk.
   */
  async ensure(row, col, hour) {
    await this.ensureChunk(row, col, hour);
    if (Math.floor((hour + 1) / CHUNK_HOURS) !== Math.floor(hour / CHUNK_HOURS)) {
      await this.ensureChunk(row, col, hour + 1);
    }
  }

  async ensureChunk(row, col, hour) {
    const [chunk, cb] = [Math.floor(hour / CHUNK_HOURS), Math.floor(col / BLOCK_COLUMNS)];
    const key = `${chunk}/${row}/${cb}`;
    if (this.blocks.has(key)) return;
    const [u, v] = await Promise.all([
      this.block("ocean_u_current", chunk, row, cb),
      this.block("ocean_v_current", chunk, row, cb),
    ]);
    if (this.blocks.size > 4000) this.blocks.delete(this.blocks.keys().next().value);
    this.blocks.set(key, { u, v });
  }

  /** The field of bin/drift-steps.mjs: undefined for what is not loaded. */
  look(row, col, hour) {
    const chunk = Math.floor(hour / CHUNK_HOURS);
    const b = this.blocks.get(`${chunk}/${row}/${Math.floor(col / BLOCK_COLUMNS)}`);
    if (!b) return undefined;
    const i = (col % BLOCK_COLUMNS) * CHUNK_HOURS + (hour - chunk * CHUNK_HOURS);
    const [u, v] = [b.u[i], b.v[i]];
    if (!Number.isFinite(u) || !Number.isFinite(v)) return null;
    return { u: half(u * 1000), v: half(v * 1000), wave: null };
  }
}

/**
 * One bottle's trip from `start` (hour, multiple of 24) to `end`, or until it is ashore or stuck.
 * Entries are every 6 hours until `hourlyFrom`, and every hour after.
 */
export async function sail({ field, load, land, latU, lonU, start, end, hourlyFrom }) {
  const entries = [[latU, lonU]];
  const out = { meters: 0, calm: 0, state: "sea", ended_at: null, hour: start, lat: latU, lon: lonU };
  const keep = (h) => h >= hourlyFrom || h % 6 === 0;
  for (let h = start; h < end; h++) {
    let r;
    let asked = "";
    for (;;) {
      try {
        r = hourly(field, land, out.lat, out.lon, h);
        break;
      } catch (e) {
        if (!(e instanceof Need)) throw e;
        // what was loaded must be what is looked for next, or this would go on for ever
        if (e.message === asked) throw new Error(`${e.message}: it is loaded and not known`);
        asked = e.message;
        await load(e.row, e.col, e.hour);
      }
    }
    out.meters += r.meters;
    if (r.ended) {
      out.state = "ashore";
      out.ended_at = r.ended.at;
      [out.lat, out.lon] = [r.ended.latU, r.ended.lonU];
      return { ...out, entries, meters: Math.round(out.meters) };
    }
    [out.lat, out.lon] = [r.latU, r.lonU];
    out.calm = r.calm ? out.calm + 1 : 0;
    if (keep(h + 1)) {
      entries.push([r.latU, r.lonU]);
      out.hour = h + 1;
    }
    if (out.calm >= STUCK_HOURS) {
      out.state = "stuck";
      out.ended_at = (h + 1) * 3600;
      return { ...out, entries, meters: Math.round(out.meters) };
    }
  }
  return { ...out, entries, meters: Math.round(out.meters) };
}

/** All of the fleet is dropped on January 1, 2022 at 00:00 UTC (spec/drift.md, DRIFT-10), in hours. */
export const FLEET_START = Date.UTC(2022, 0, 1) / 3_600_000;

function args(list) {
  const flags = {};
  const rest = [];
  for (let i = 0; i < list.length; i++) {
    if (list[i].startsWith("--")) flags[list[i].slice(2)] = list[++i];
    else rest.push(list[i]);
  }
  return { flags, rest };
}

async function loadReader(dir) {
  const pkg = join(dir, "node_modules/@openmeteo/file-reader");
  if (!existsSync(pkg)) {
    throw new Error(`the reader is not in ${dir}. Install it there: cd ${dir} && npm install @openmeteo/file-reader`);
  }
  return import(pathToFileURL(join(pkg, "dist/esm/index.js")).href);
}

function limitedFetch(limit) {
  const real = globalThis.fetch;
  globalThis.fetch = (url, init) => limit.run(() => real(url, init));
  return real;
}

async function run(list) {
  const { flags, rest } = args(list);
  const [omDir, cache] = rest;
  if (!omDir || !cache) throw new Error("usage: run OM_DIR CACHE_DIR [--bottles N] [--days D]");
  const n = Number(flags.bottles ?? PLACES.length);
  const out = flags.out ?? join(ROOT, "crates/drift/fleet");
  // 4 days before today: the newest days of the archive may not be there yet. Give --until (an hour,
  // a multiple of 24) to keep it the same on a run that goes on the next day.
  const end = Number(flags.until ?? Math.floor(Date.now() / 86_400_000) * 24 - 96);
  // --days is for a trial: the last days only
  const start = flags.days ? end - Number(flags.days) * 24 : FLEET_START;
  const reader = await loadReader(omDir);
  const limit = limiter();
  limitedFetch(limit);
  const archive = new Archive({ reader, cache, log: console.log });
  const words = JSON.parse(readFileSync(join(ROOT, "crates/drift/data/words.json"), "utf8"));
  const land = parseLand(readFileSync(join(ROOT, "crates/drift/data/land.bin")));
  const index = buildIndex(land);
  const onLand = (lat, lon) => isLand(index, lat, lon);
  const drops = Array(n).fill(start);
  const results = new Array(n);
  let done = 0;
  const started = Date.now();
  const timer = setInterval(() => {
    console.log(
      `${Math.round((Date.now() - started) / 1000)} s: ${done}/${n} bottles, ${archive.stats.read} blocks read, ` +
        `${archive.stats.kept} from disk, ${limit.stats.requests} requests, ${limit.stats.pauses} pauses`,
    );
  }, 30_000);
  let next = 0;
  const worker = async () => {
    while (next < n) {
      const i = next++;
      const [lat, lon] = PLACES[i];
      const cached = join(cache, "bottles", `${i + 1}_${drops[i]}_${end}.json`);
      if (existsSync(cached)) {
        results[i] = JSON.parse(readFileSync(cached, "utf8"));
      } else {
        results[i] = await sail({
          field: archive,
          load: (r, c, h) => archive.ensure(r, c, h),
          land: onLand,
          latU: Math.round(lat * 1e6),
          lonU: Math.round(lon * 1e6),
          start: drops[i],
          end,
          hourlyFrom: end - 24,
        });
        mkdirSync(dirname(cached), { recursive: true });
        writeFileSync(cached, JSON.stringify(results[i]));
      }
      done++;
    }
  };
  await Promise.all(Array.from({ length: 8 }, worker));
  clearInterval(timer);
  const bottles = [];
  const tracks = [];
  results.forEach((r, i) => {
    const id = i + 1;
    bottles.push({
      id,
      ...nameFor(id, words),
      dropped_at: drops[i] * 3600,
      state: r.state,
      ended_at: r.ended_at,
      hour: r.hour,
      lat: r.lat,
      lon: r.lon,
      meters: r.meters,
      crest: null,
      calm: r.calm,
      first_hour: drops[i],
      hourly_from: end - 24,
      count: r.entries.length,
    });
    encodeTrack(r.entries, tracks);
  });
  mkdirSync(out, { recursive: true });
  writeFileSync(join(out, "fleet.json"), JSON.stringify({ formula: FORMULA, bottles }));
  writeFileSync(join(out, "tracks.bin"), Buffer.from(tracks));
  console.log(`done: ${n} bottles to ${out}, tracks.bin ${tracks.length} bytes`);
  console.log(`from ${new Date(start * 3600_000).toISOString()} to ${new Date(end * 3600_000).toISOString()}`);
}

/** One request to the API for one day, against the archive's hours of the same cell. */
async function compare(list) {
  const [omDir, latText, lonText, day] = list;
  const [lat, lon] = [Number(latText), Number(lonText)];
  const reader = await loadReader(omDir);
  const row = Math.round((lat + 80) * 12);
  const col = Math.round((lon + 180) * 12);
  const [centerLat, centerLon] = [-80 + row / 12, -180 + col / 12];
  const hour0 = Date.parse(`${day}T00:00:00Z`) / 3600_000;
  limitedFetch(limiter());
  const archive = new Archive({ reader, cache: join(ROOT, "local/om-cache"), log: console.log });
  await archive.ensure(row, col, hour0);
  const url =
    `https://marine-api.open-meteo.com/v1/marine?latitude=${centerLat.toFixed(4)}&longitude=${centerLon.toFixed(4)}` +
    `&hourly=ocean_current_velocity,ocean_current_direction,wave_height&start_date=${day}&end_date=${day}` +
    `&timezone=GMT&timeformat=unixtime&cell_selection=nearest`;
  console.log("one request to the API:", url);
  const answer = await fetch(url, { headers: { "user-agent": "web-client/1.0" } });
  const body = await answer.json();
  console.log("status", answer.status, "keys", Object.keys(body).join(","));
  console.log("units", JSON.stringify(body.hourly_units), "place", body.latitude, body.longitude);
  let same = 0;
  for (let h = 0; h < 24; h++) {
    const a = archive.look(row, col, hour0 + h);
    const speed = a ? Math.hypot(a.u, a.v) / 1000 : null;
    const dir = a ? ((Math.atan2(a.u, a.v) * 180) / Math.PI + 360) % 360 : null;
    const [bs, bd] = [body.hourly?.ocean_current_velocity?.[h], body.hourly?.ocean_current_direction?.[h]];
    const apiSpeed = bs / (body.hourly_units?.ocean_current_velocity === "km/h" ? 3.6 : 1);
    const close = a && bs != null && Math.abs(apiSpeed - speed) < 0.03 && Math.abs(((bd - dir + 540) % 360) - 180) < 10;
    if (close) same++;
    console.log(
      String(h).padStart(2), "archive", speed?.toFixed(3), "m/s", dir?.toFixed(0), "deg",
      "api", apiSpeed.toFixed(3), "m/s", bd, "deg", close ? "same" : "differs",
    );
  }
  console.log(`same in ${same} of 24 hours`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [command, ...rest] = process.argv.slice(2);
  const task = { run, compare }[command];
  if (!task) {
    console.error("usage: drift-fleet.mjs run|compare ... (see the top of the file)");
    process.exit(2);
  }
  task(rest).catch((e) => {
    console.error(e.message);
    process.exit(1);
  });
}
