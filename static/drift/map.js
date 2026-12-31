// Reads the files of static/drift/map/, which bin/drift-maps.mjs writes from Natural Earth.
//
// A file: "DMAP", u32 version, u32 units per degree, u32 length of the header text and the text
// (what it was made from and when), then a varint count of labels, each a varint length and the
// name, a varint kind, and the position of the label as zigzag varints in hundredths of a degree.
// Then a varint count of rings, each a varint label (0 for none, else the label's number plus 1), a
// varint vertex count, and the vertices as zigzag varint differences from the vertex before (the
// first from 0, 0), in units. A ring is closed without repeating its first vertex.
//
// The files of the finest coasts are tiles of 10 degrees named by their south-west corner (n40w080).
// Their rings are cut at the edge of the tile, and the edges that lie along it are not coast.

export const TILE_DEGREES = 10;
export const TILE_UNITS = 10000;

function varints(bytes) {
  let at = 0;
  return {
    get at() {
      return at;
    },
    varint() {
      let result = 0;
      let scale = 1;
      for (;;) {
        if (at >= bytes.length) throw new Error("the map file ends too soon");
        const b = bytes[at++];
        result += (b & 0x7f) * scale;
        if (b < 0x80) return result;
        scale *= 128;
      }
    },
    signed() {
      const n = this.varint();
      return n % 2 === 0 ? n / 2 : -(n + 1) / 2;
    },
    u32() {
      if (at + 4 > bytes.length) throw new Error("the map file ends too soon");
      const v = bytes[at] | (bytes[at + 1] << 8) | (bytes[at + 2] << 16) | (bytes[at + 3] << 24);
      at += 4;
      return v >>> 0;
    },
    take(n) {
      if (at + n > bytes.length) throw new Error("the map file ends too soon");
      const slice = bytes.subarray(at, at + n);
      at += n;
      return slice;
    },
  };
}

/** { header, scale, labels: [{ name, kind, lat, lon }], rings: [{ label, xs, ys }] } */
export function parseMap(buffer) {
  const bytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
  const r = varints(bytes);
  const magic = String.fromCharCode(...r.take(4));
  if (magic !== "DMAP") throw new Error("not a map file");
  if (r.u32() !== 1) throw new Error("unknown version of the map file");
  const scale = r.u32();
  const text = new TextDecoder();
  const header = text.decode(r.take(r.u32()));
  const labels = [];
  for (let n = r.varint(); n > 0; n--) {
    const name = text.decode(r.take(r.varint()));
    const kind = r.varint();
    const lat = r.signed() / 100;
    const lon = r.signed() / 100;
    labels.push({ name, kind, lat, lon });
  }
  const rings = [];
  for (let n = r.varint(); n > 0; n--) {
    const label = r.varint();
    const count = r.varint();
    const xs = new Int32Array(count);
    const ys = new Int32Array(count);
    let [x, y] = [0, 0];
    for (let i = 0; i < count; i++) {
      x += r.signed();
      y += r.signed();
      xs[i] = x;
      ys[i] = y;
    }
    rings.push({ label, xs, ys });
  }
  return { header, scale, labels, rings };
}

const pad = (n, width) => String(n).padStart(width, "0");

/** The name of the tile whose south-west corner is at (south, west), whole multiples of 10. */
export function tileOf(south, west) {
  const ns = south < 0 ? "s" : "n";
  const ew = west < 0 ? "w" : "e";
  return `${ns}${pad(Math.abs(south), 2)}${ew}${pad(Math.abs(west), 3)}`;
}

/** The corner of a tile from its name: { south, west }. */
export function cornerOf(name) {
  const m = /^([ns])(\d{2})([ew])(\d{3})$/.exec(name);
  if (!m) throw new Error(`not a tile: ${name}`);
  return { south: (m[1] === "s" ? -1 : 1) * Number(m[2]), west: (m[3] === "w" ? -1 : 1) * Number(m[4]) };
}

/** The names of the tiles that the box covers, going around at 180 degrees when west > east. */
export function tilesIn(south, west, north, east) {
  const first = (x) => Math.floor(x / TILE_DEGREES) * TILE_DEGREES;
  const lat0 = Math.max(first(south), -90);
  const lat1 = Math.min(first(Math.min(north, 89.999999)), 80);
  const lons = [];
  let w = first(Math.max(Math.min(west, 179.999999), -180));
  const last = first(Math.max(Math.min(east, 179.999999), -180));
  for (let guard = 0; guard < 40; guard++) {
    lons.push(w);
    if (w === last) break;
    w = w + TILE_DEGREES >= 180 ? -180 : w + TILE_DEGREES;
  }
  const names = [];
  for (let lat = lat0; lat <= lat1; lat += TILE_DEGREES) {
    for (const lon of lons) names.push(tileOf(lat, lon));
  }
  return names;
}

/** Whether the edge from vertex a to b of a tile's ring lies along the edge of the tile. */
export function isBorderEdge(tile, xa, ya, xb, yb, scale = TILE_UNITS) {
  const { south, west } = cornerOf(tile);
  const [x0, y0] = [west * scale, south * scale];
  const [x1, y1] = [x0 + TILE_DEGREES * scale, y0 + TILE_DEGREES * scale];
  return (
    (xa === xb && (xa === x0 || xa === x1)) || (ya === yb && (ya === y0 || ya === y1))
  );
}
