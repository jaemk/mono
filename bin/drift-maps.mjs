// Makes the files of drift that come from Natural Earth and GeoNames, from downloads in a folder.
//
//   node bin/drift-maps.mjs DOWNLOADS          all of them
//   node bin/drift-maps.mjs DOWNLOADS names    the towns and islands only, on the land.bin that is there
//
// DOWNLOADS holds (nothing of it is committed):
//   ne_10m_land.geojson, ne_10m_minor_islands.geojson, ne_50m_land.geojson, ne_110m_land.geojson,
//   ne_10m_geography_marine_polys.geojson, ne_10m_geography_regions_polys.geojson
//     from https://github.com/nvkelso/natural-earth-vector (tag v5.1.2, geojson/), public domain
//   cities500.zip and countryInfo.txt from https://download.geonames.org/export/dump/, CC BY 4.0
//
// Writes crates/drift/data/{land,towns,islands}.bin and static/drift/map/. The output is committed.
// Each file says in its header what it was made from and when.

import { readFileSync, writeFileSync, mkdirSync, rmSync } from "node:fs";
import { gzipSync, brotliCompressSync, inflateRawSync } from "node:zlib";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  buildIndex,
  encodeLand,
  nearestLand,
  parseLand,
  sweep,
  u32bytes,
  writeVarint,
  zigzag,
} from "./drift-geo.mjs";
import { TILE_DEGREES, TILE_UNITS, isBorderEdge, tileOf } from "../static/drift/map.js";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const DATA = join(ROOT, "crates/drift/data");
const MAP = join(ROOT, "static/drift/map");
const LABEL_UNITS = 100;

const US_STATES = {
  AL: "Alabama", AK: "Alaska", AZ: "Arizona", AR: "Arkansas", CA: "California", CO: "Colorado",
  CT: "Connecticut", DE: "Delaware", DC: "District of Columbia", FL: "Florida", GA: "Georgia",
  HI: "Hawaii", ID: "Idaho", IL: "Illinois", IN: "Indiana", IA: "Iowa", KS: "Kansas",
  KY: "Kentucky", LA: "Louisiana", ME: "Maine", MD: "Maryland", MA: "Massachusetts",
  MI: "Michigan", MN: "Minnesota", MS: "Mississippi", MO: "Missouri", MT: "Montana",
  NE: "Nebraska", NV: "Nevada", NH: "New Hampshire", NJ: "New Jersey", NM: "New Mexico",
  NY: "New York", NC: "North Carolina", ND: "North Dakota", OH: "Ohio", OK: "Oklahoma",
  OR: "Oregon", PA: "Pennsylvania", RI: "Rhode Island", SC: "South Carolina", SD: "South Dakota",
  TN: "Tennessee", TX: "Texas", UT: "Utah", VT: "Vermont", VA: "Virginia", WA: "Washington",
  WV: "West Virginia", WI: "Wisconsin", WY: "Wyoming",
};

// ---- reading ----

const readJson = (dir, name) => JSON.parse(readFileSync(join(dir, name), "utf8"));

/** The rings of a geojson's polygons: arrays of [lon, lat] in degrees, not closed. */
function* ringsOf(json, filter = () => true) {
  for (const feature of json.features) {
    if (!filter(feature.properties)) continue;
    const g = feature.geometry;
    const polygons = g.type === "Polygon" ? [g.coordinates] : g.coordinates;
    for (const polygon of polygons) {
      for (const ring of polygon) {
        const open = ring.slice(0, -1);
        if (open.length >= 3) yield { ring: open, properties: feature.properties };
      }
    }
  }
}

/** Whole units, without a vertex repeated and without rings that are lines. */
function quantize(ring, units) {
  const out = [];
  for (const [lon, lat] of ring) {
    const p = [Math.round(lon * units), Math.round(lat * units)];
    const q = out[out.length - 1];
    if (!q || q[0] !== p[0] || q[1] !== p[1]) out.push(p);
  }
  const [a, b] = [out[0], out[out.length - 1]];
  if (out.length > 1 && a[0] === b[0] && a[1] === b[1]) out.pop();
  return out.length >= 3 ? out : null;
}

/** Douglas-Peucker on a closed ring, with `tolerance` in the units of the coordinates. */
function simplify(ring, tolerance) {
  if (ring.length < 4) return ring;
  const keep = new Uint8Array(ring.length);
  keep[0] = 1;
  keep[ring.length - 1] = 1;
  const stack = [];
  const last = ring.length - 1;
  const dist = (p, a, b) => {
    const [dx, dy] = [b[0] - a[0], b[1] - a[1]];
    const length = dx * dx + dy * dy;
    let t = length === 0 ? 0 : ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / length;
    t = Math.min(Math.max(t, 0), 1);
    return Math.hypot(p[0] - (a[0] + t * dx), p[1] - (a[1] + t * dy));
  };
  // Split at the vertex that is furthest from the first, so that neither half is a line back to it.
  let far = 0;
  let best = -1;
  for (let i = 1; i < last; i++) {
    const d = Math.hypot(ring[i][0] - ring[0][0], ring[i][1] - ring[0][1]);
    if (d > best) [best, far] = [d, i];
  }
  keep[far] = 1;
  stack.push([0, far], [far, last]);
  while (stack.length) {
    const [i, j] = stack.pop();
    let [worst, at] = [-1, -1];
    for (let k = i + 1; k < j; k++) {
      const d = dist(ring[k], ring[i], ring[j]);
      if (d > worst) [worst, at] = [d, k];
    }
    if (worst > tolerance) {
      keep[at] = 1;
      stack.push([i, at], [at, j]);
    }
  }
  const out = ring.filter((_, i) => keep[i]);
  return out.length >= 3 ? out : null;
}

// ---- writing ----

const textBytes = (s) => [...Buffer.from(s)];

/** A map file (static/drift/map.js) from labels [{ name, kind, lat, lon }] and rings [{ label, ring }]. */
function encodeMap(header, scale, labels, rings) {
  const out = [...Buffer.from("DMAP"), ...u32bytes(1), ...u32bytes(scale)];
  const text = textBytes(header);
  out.push(...u32bytes(text.length), ...text);
  writeVarint(out, labels.length);
  for (const l of labels) {
    const name = textBytes(l.name);
    writeVarint(out, name.length);
    out.push(...name);
    writeVarint(out, l.kind);
    writeVarint(out, zigzag(Math.round(l.lat * LABEL_UNITS)));
    writeVarint(out, zigzag(Math.round(l.lon * LABEL_UNITS)));
  }
  writeVarint(out, rings.length);
  for (const { label, ring } of rings) {
    writeVarint(out, label);
    writeVarint(out, ring.length);
    let [px, py] = [0, 0];
    for (const [x, y] of ring) {
      writeVarint(out, zigzag(x - px));
      writeVarint(out, zigzag(y - py));
      [px, py] = [x, y];
    }
  }
  return Buffer.from(out);
}

const sizes = [];

function save(path, bytes) {
  mkdirSync(join(path, ".."), { recursive: true });
  writeFileSync(path, bytes);
  sizes.push([path.replace(ROOT, ""), bytes.length, gzipSync(bytes).length, brotliCompressSync(bytes).length]);
}

// ---- the land of the server ----

function makeLand(dir, stamp) {
  const rings = [];
  for (const name of ["ne_10m_land.geojson", "ne_10m_minor_islands.geojson"]) {
    for (const { ring } of ringsOf(readJson(dir, name))) {
      const q = quantize(ring, 1e5);
      if (q) rings.push(q);
    }
  }
  const land = parse(rings);
  const index = buildIndex(land);
  const state = sweep(index);
  const header = `Natural Earth 5.1.2 ne_10m_land and ne_10m_minor_islands (public domain), made ${stamp}`;
  save(join(DATA, "land.bin"), encodeLand(header, rings, state));
  return { ...index, state };
}

/** The arrays of an index from rings that are not closed. */
function parse(rings) {
  const total = rings.reduce((n, r) => n + r.length + 1, 0);
  const xs = new Int32Array(total);
  const ys = new Int32Array(total);
  const ends = new Uint32Array(rings.length);
  let at = 0;
  rings.forEach((ring, i) => {
    for (const [x, y] of [...ring, ring[0]]) {
      xs[at] = x;
      ys[at] = y;
      at++;
    }
    ends[i] = at;
  });
  return { xs, ys, ends, rings: rings.length, state: new Uint8Array(360 * 180) };
}

// ---- the maps of the page ----

function makeCoarse(dir, name, file, scale, tolerance, stamp) {
  const rings = [];
  for (const { ring } of ringsOf(readJson(dir, name))) {
    const q = quantize(ring, scale);
    const s = q && simplify(q, tolerance);
    if (s) rings.push({ label: 0, ring: s });
  }
  const header = `Natural Earth 5.1.2 ${name.replace(".geojson", "")} (public domain), made ${stamp}`;
  save(join(MAP, file), encodeMap(header, scale, [], rings));
}

/** The pole of inaccessibility of a ring, roughly: the point in it furthest from its edge. */
function labelPoint(ring) {
  const xs = ring.map((p) => p[0]);
  const ys = ring.map((p) => p[1]);
  const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
  const inside = (x, y) => {
    let c = false;
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const [ax, ay] = ring[i];
      const [bx, by] = ring[j];
      if (ay > y !== by > y && x < ((bx - ax) * (y - ay)) / (by - ay) + ax) c = !c;
    }
    return c;
  };
  const edge = (x, y) => {
    let d = Infinity;
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const [ax, ay] = ring[j];
      const [bx, by] = ring[i];
      const [dx, dy] = [bx - ax, by - ay];
      const length = dx * dx + dy * dy;
      const t = length === 0 ? 0 : Math.min(Math.max(((x - ax) * dx + (y - ay) * dy) / length, 0), 1);
      d = Math.min(d, Math.hypot(x - ax - t * dx, y - ay - t * dy));
    }
    return d;
  };
  let best = { d: -1, x: (x0 + x1) / 2, y: (y0 + y1) / 2 };
  for (let i = 1; i < 24; i++) {
    for (let j = 1; j < 24; j++) {
      const [x, y] = [x0 + ((x1 - x0) * i) / 24, y0 + ((y1 - y0) * j) / 24];
      if (!inside(x, y)) continue;
      const d = edge(x, y);
      if (d > best.d) best = { d, x, y };
    }
  }
  return [best.x, best.y];
}

const area = (ring) => {
  let s = 0;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    s += ring[j][0] * ring[i][1] - ring[i][0] * ring[j][1];
  }
  return Math.abs(s / 2);
};

const titleCase = (s) =>
  s === s.toUpperCase() ? s.toLowerCase().replace(/(^|[\s-])(\p{L})/gu, (_, a, b) => a + b.toUpperCase()) : s;

function makeSeas(dir, stamp) {
  const json = readJson(dir, "ne_10m_geography_marine_polys.geojson");
  const labels = [];
  const rings = [];
  const features = json.features
    .map((f) => ({ f, size: Math.max(...[...ringsOf({ features: [f] })].map((r) => area(r.ring))) }))
    .sort((a, b) => b.size - a.size);
  for (const { f } of features) {
    const name = f.properties.name;
    if (!name) continue;
    const mine = [];
    for (const { ring } of ringsOf({ features: [f] })) {
      const q = quantize(ring, 100);
      const s = q && simplify(q, 9);
      if (s) mine.push(s);
    }
    if (!mine.length) continue;
    mine.sort((a, b) => area(b) - area(a));
    const [x, y] = labelPoint(mine[0]);
    labels.push({ name: titleCase(name), kind: f.properties.scalerank ?? 0, lat: y / 100, lon: x / 100 });
    for (const ring of mine) rings.push({ label: labels.length, ring });
  }
  const header = `Natural Earth 5.1.2 ne_10m_geography_marine_polys (public domain), simplified to about 10 km, largest areas first, made ${stamp}`;
  save(join(MAP, "seas.bin"), encodeMap(header, 100, labels, rings));
}

// ---- tiles of the finest coasts ----

/** `ring` cut to the box (Sutherland-Hodgman), vertices on its edge exactly on it. */
function clip(ring, x0, y0, x1, y1) {
  const sides = [
    [(p) => p[0] >= x0, (a, b) => [x0, a[1] + ((b[1] - a[1]) * (x0 - a[0])) / (b[0] - a[0])]],
    [(p) => p[0] <= x1, (a, b) => [x1, a[1] + ((b[1] - a[1]) * (x1 - a[0])) / (b[0] - a[0])]],
    [(p) => p[1] >= y0, (a, b) => [a[0] + ((b[0] - a[0]) * (y0 - a[1])) / (b[1] - a[1]), y0]],
    [(p) => p[1] <= y1, (a, b) => [a[0] + ((b[0] - a[0]) * (y1 - a[1])) / (b[1] - a[1]), y1]],
  ];
  let points = ring;
  for (const [inside, meet] of sides) {
    const out = [];
    for (let i = 0; i < points.length; i++) {
      const [a, b] = [points[(i + points.length - 1) % points.length], points[i]];
      if (inside(b)) {
        if (!inside(a)) out.push(meet(a, b));
        out.push(b);
      } else if (inside(a)) out.push(meet(a, b));
    }
    points = out;
    if (!points.length) return [];
  }
  return points;
}

function makeTiles(dir, stamp) {
  const perTile = new Map();
  const rings = [];
  for (const name of ["ne_10m_land.geojson", "ne_10m_minor_islands.geojson"]) {
    for (const { ring } of ringsOf(readJson(dir, name))) {
      const q = quantize(ring, 1e5);
      if (q) rings.push(q);
    }
  }
  const step = TILE_DEGREES * 1e5;
  for (const ring of rings) {
    let [minX, maxX, minY, maxY] = [Infinity, -Infinity, Infinity, -Infinity];
    for (const [x, y] of ring) {
      [minX, maxX] = [Math.min(minX, x), Math.max(maxX, x)];
      [minY, maxY] = [Math.min(minY, y), Math.max(maxY, y)];
    }
    const tx0 = Math.floor(minX / step);
    const tx1 = Math.min(Math.floor(maxX / step), 17);
    const ty0 = Math.max(Math.floor(minY / step), -9);
    const ty1 = Math.min(Math.floor(maxY / step), 8);
    for (let ty = ty0; ty <= ty1; ty++) {
      for (let tx = tx0; tx <= tx1; tx++) {
        const [x0, y0] = [tx * step, ty * step];
        const clipped = tx0 === tx1 && ty0 === ty1 ? ring : clip(ring, x0, y0, x0 + step, y0 + step);
        if (clipped.length < 3) continue;
        const scaled = [];
        for (const [x, y] of clipped) {
          const p = [Math.round(x / 10), Math.round(y / 10)];
          const q = scaled[scaled.length - 1];
          if (!q || q[0] !== p[0] || q[1] !== p[1]) scaled.push(p);
        }
        if (scaled.length < 3) continue;
        const [a, b] = [scaled[0], scaled[scaled.length - 1]];
        if (a[0] === b[0] && a[1] === b[1]) scaled.pop();
        // a piece with no coast in it is the tile's land, which the coarser maps draw
        const name = tileOf(ty * TILE_DEGREES, tx * TILE_DEGREES);
        let coast = false;
        for (let i = 0; i < scaled.length; i++) {
          const [p, q] = [scaled[i], scaled[(i + 1) % scaled.length]];
          if (!isBorderEdge(name, p[0], p[1], q[0], q[1])) coast = true;
        }
        if (!coast) continue;
        if (!perTile.has(name)) perTile.set(name, []);
        perTile.get(name).push({ label: 0, ring: scaled });
      }
    }
  }
  rmSync(join(MAP, "l10"), { recursive: true, force: true });
  const header = `Natural Earth 5.1.2 ne_10m_land and ne_10m_minor_islands (public domain), cut into tiles, made ${stamp}`;
  const names = [...perTile.keys()].sort();
  for (const name of names) {
    save(join(MAP, "l10", `${name}.bin`), encodeMap(header, TILE_UNITS, [], perTile.get(name)));
  }
  writeFileSync(join(MAP, "tiles.json"), `${JSON.stringify({ units: TILE_UNITS, tiles: names })}\n`);
}

// ---- GeoNames ----

/** The first file of a zip that has one deflated file. */
function unzip(path) {
  const zip = readFileSync(path);
  const end = zip.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  const entry = zip.readUInt32LE(end + 16);
  const method = zip.readUInt16LE(entry + 10);
  const size = zip.readUInt32LE(entry + 20);
  const local = zip.readUInt32LE(entry + 42);
  const at = local + 30 + zip.readUInt16LE(local + 26) + zip.readUInt16LE(local + 28);
  if (method !== 8) throw new Error("the zip is not a deflated file");
  return inflateRawSync(zip.subarray(at, at + size)).toString("utf8");
}

/** Names of GeoNames for countries, in the form that a sentence needs. */
const COUNTRIES = {
  "Aland Islands": "Åland",
  "Bonaire, Saint Eustatius and Saba": "Caribbean Netherlands",
  Curacao: "Curaçao",
  Reunion: "Réunion",
  "Saint Barthelemy": "Saint Barthélemy",
  "Sao Tome and Principe": "São Tomé and Príncipe",
  "The Netherlands": "Netherlands",
  "Timor Leste": "Timor-Leste",
};

function countries(dir) {
  const names = new Map();
  for (const line of readFileSync(join(dir, "countryInfo.txt"), "utf8").split("\n")) {
    if (line.startsWith("#") || !line) continue;
    const cols = line.split("\t");
    const name = cols[4].trim();
    names.set(cols[0], COUNTRIES[name] ?? name);
  }
  return names;
}

/** The kinds of places of GeoNames that are no towns: parts of a town, farms, and what is abandoned or gone. */
const NO_TOWNS = new Set(["PPLX", "PPLF", "PPLQ", "PPLH", "PPLCH", "PPLW"]);
/** Housing estates that are listed as towns. */
const ESTATE = /^(urbanizaci|fraccionamiento|unidad habitacional|residencial|conjunto habitacional)|\[fraccionamiento\]|https?:/i;

/** The name of a town as a sentence needs it, without what stands in brackets after it, or null for what is no town. */
function townName(name, kind) {
  if (NO_TOWNS.has(kind) || ESTATE.test(name)) return null;
  return name.replace(/(\s*(\([^()]*\)|\[[^[\]]*\]))+$/, "").trim() || null;
}

function makeTowns(dir, index, stamp) {
  const countryName = countries(dir);
  const labels = [];
  const labelOf = new Map();
  const labelNumber = (text) => {
    if (!labelOf.has(text)) {
      labelOf.set(text, labels.length);
      labels.push(text);
    }
    return labelOf.get(text);
  };
  const towns = [];
  const cellHasEdges = (lat, lon) => {
    const cx = Math.min(Math.max(Math.floor(lon + 180), 0), 359);
    const cy = Math.min(Math.max(Math.floor(lat + 90), 0), 179);
    for (let y = Math.max(cy - 1, 0); y <= Math.min(cy + 1, 179); y++) {
      for (let x = cx - 1; x <= cx + 1; x++) {
        const cell = y * 360 + ((x + 360) % 360);
        if (index.start[cell + 1] > index.start[cell]) return true;
      }
    }
    return false;
  };
  for (const line of unzip(join(dir, "cities500.zip")).split("\n")) {
    if (!line) continue;
    const c = line.split("\t");
    const [lat, lon, population] = [Number(c[4]), Number(c[5]), Number(c[14])];
    const name = c[6] === "P" && population > 0 ? townName(c[1], c[7]) : null;
    if (!name) continue;
    if (!cellHasEdges(lat, lon) || !nearestLand(index, lat, lon, 30)) continue;
    const region = c[8] === "US" && US_STATES[c[10]] ? US_STATES[c[10]] : countryName.get(c[8]) ?? c[8];
    towns.push({ lat: Math.round(lat * 1e4), lon: Math.round(lon * 1e4), label: labelNumber(region), population, name });
  }
  towns.sort((a, b) => a.lat - b.lat || a.lon - b.lon);
  const header = `GeoNames cities500 (CC BY 4.0, https://www.geonames.org), the places within 30 km of the coast of Natural Earth 5.1.2, made ${stamp}`;
  const out = [...Buffer.from("DTWN"), ...u32bytes(1)];
  const text = textBytes(header);
  out.push(...u32bytes(text.length), ...text);
  writeVarint(out, labels.length);
  for (const label of labels) {
    const bytes = textBytes(label);
    writeVarint(out, bytes.length);
    out.push(...bytes);
  }
  writeVarint(out, towns.length);
  let [py, px] = [0, 0];
  for (const t of towns) {
    writeVarint(out, zigzag(t.lat - py));
    writeVarint(out, zigzag(t.lon - px));
    [py, px] = [t.lat, t.lon];
    writeVarint(out, t.label);
    writeVarint(out, t.population);
    const name = textBytes(t.name);
    writeVarint(out, name.length);
    out.push(...name);
  }
  save(join(DATA, "towns.bin"), Buffer.from(out));
  return towns.length;
}

/** Areas that Natural Earth has among its islands, but nobody is "on" them: parts of a mainland and groups. */
const NO_ISLANDS = new Set(["Darien Gap", "LABRADOR", "Lofoten", "Nova Scotia", "Pelopónnisos", "Pribilof Islands", "Vesterålen"]);
/** The English names of islands that the file has in another language, abbreviated, or misspelled. */
const ISLANDS = {
  "Aldabra Island": "Aldabra",
  "Bol’shevik Island": "Bolshevik Island",
  "Bol’shoy Begichev Island": "Bolshoy Begichev Island",
  Ceram: "Seram",
  "Cheju Island": "Jeju",
  Corse: "Corsica",
  "Gardner Pinnacles": "the Gardner Pinnacles",
  "Greem Bell Island": "Graham Bell Island",
  Hierro: "El Hierro",
  "HOKKAIDÖ": "Hokkaido",
  "HONSHÜ": "Honshu",
  "I. Clarión": "Clarión Island",
  "I. Guadalupe": "Guadalupe Island",
  "I. Sala y Gómez": "Sala y Gómez",
  "I. San Félix": "San Félix Island",
  "ISLAND OF NEWFOUNDLAND": "Newfoundland",
  "Ilha de Marajó": "Marajó",
  "Isla Wellington": "Wellington Island",
  "Isla de Chiloé": "Chiloé Island",
  "KYÜSHÜ": "Kyushu",
  "Kotel’nyy Island": "Kotelny Island",
  "Läna‘i": "Lāna‘i",
  "Mahé Island": "Mahé",
  "N. Andaman": "North Andaman",
  "NORTH ISLAND": "the North Island",
  "Natuna Basar": "Natuna Besar",
  "Novaya Sibir’ Island": "New Siberia Island",
  "Phuket Island": "Phuket",
  Reunion: "Réunion",
  "Rowley Shoals": "the Rowley Shoals",
  "S. Andaman": "South Andaman",
  "SOUTH ISLAND": "the South Island",
  Sardegna: "Sardinia",
  Sicilia: "Sicily",
  "TIERRA DEL FUEGO": "Tierra del Fuego",
  "Tubuaï": "Tubuai",
  "Zemlya Georga Island": "Zemlya Georga",
  "Île Futuna": "Futuna",
  "Île de Pins": "the Isle of Pines",
  "î. d’Anticosti": "Anticosti Island",
};

/** The name of an island as a sentence needs it, or null for what is no island. The file has the large ones in capitals. */
function islandName(given) {
  const name = given.replace(/\s+/g, " ").replace(/\bI\.$/, "Island").replace(/\bIs\.$/, "Islands");
  if (NO_ISLANDS.has(name)) return null;
  if (ISLANDS[name]) return ISLANDS[name];
  return name === name.toUpperCase() ? name.toLowerCase().replace(/(^|[ -])\p{L}/gu, (c) => c.toUpperCase()) : name;
}

function makeIslands(dir, stamp) {
  const json = readJson(dir, "ne_10m_geography_regions_polys.geojson");
  const labels = [];
  const rings = [];
  for (const feature of json.features) {
    const p = feature.properties;
    const given = p.name ?? p.NAME;
    const name = (p.featurecla ?? p.FEATURECLA) === "Island" && given ? islandName(given) : null;
    if (!name) continue;
    const mine = [];
    for (const { ring } of ringsOf({ features: [feature] })) {
      const q = quantize(ring, TILE_UNITS);
      if (q) mine.push(q);
    }
    if (!mine.length) continue;
    labels.push({ name, kind: 0, lat: 0, lon: 0 });
    for (const ring of mine) rings.push({ label: labels.length, ring });
  }
  const header = `Natural Earth 5.1.2 ne_10m_geography_regions_polys, the islands with a name (public domain), made ${stamp}`;
  save(join(DATA, "islands.bin"), encodeMap(header, TILE_UNITS, labels, rings));
}

// ---- main ----

const [dir, only] = process.argv.slice(2);
if (!dir || (only && only !== "names")) {
  console.error("usage: node bin/drift-maps.mjs DOWNLOADS [names]");
  process.exit(2);
}
const stamp = new Date().toISOString().slice(0, 10);
let index;
if (only) index = buildIndex(parseLand(new Uint8Array(readFileSync(join(DATA, "land.bin")))));
else {
  index = makeLand(dir, stamp);
  makeCoarse(dir, "ne_110m_land.geojson", "land110.bin", 100, 0, stamp);
  makeCoarse(dir, "ne_50m_land.geojson", "land50.bin", 100, 1, stamp);
  makeSeas(dir, stamp);
  makeTiles(dir, stamp);
}
const towns = makeTowns(dir, index, stamp);
makeIslands(dir, stamp);
console.log(`${towns} towns`);
console.log("file, bytes, gzip, brotli");
const tiles = sizes.filter((row) => row[0].includes("/l10/"));
for (const row of sizes) if (!row[0].includes("/l10/")) console.log(row.join(", "));
const sum = (i) => tiles.reduce((n, row) => n + row[i], 0);
console.log(`${tiles.length} tiles in static/drift/map/l10/, ${sum(1)}, ${sum(2)}, ${sum(3)}`);
console.log(`the largest tile: ${Math.max(...tiles.map((row) => row[2]))} gzip`);
