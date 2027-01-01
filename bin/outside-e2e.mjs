// Run by bin/outside-e2e.sh, for its databases: starts the server with stand-ins for weather.gov and
// the radar's source, and runs a command against it (by default the weather page's browser
// checks, acceptance/outside.test.mjs). The command is told where the server is in
// ACCEPTANCE_BASE, and which browser to use in ACCEPTANCE_BROWSER (from CHROME).
//
//   node bin/outside-e2e.mjs [command...]
//
// The stand-ins know every spot in the lower 48 states: Colorado's are Denver and the others are
// in Rhode Island. Their forecast, hours, and radar are made up, so the checks must not depend on
// the numbers in them.

import { spawn } from "node:child_process";
import http from "node:http";
import net from "node:net";
import zlib from "node:zlib";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const HOUR = 60 * 60 * 1000;
const iso = (ms) => new Date(ms).toISOString().replace(".000Z", "Z");

const crcTable = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
const crc = (buffer) => {
  let c = 0xffffffff;
  for (const byte of buffer) c = crcTable[(c ^ byte) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
};
const chunk = (type, data) => {
  const body = Buffer.concat([Buffer.from(type), data]);
  const out = Buffer.alloc(body.length + 8);
  out.writeUInt32BE(data.length, 0);
  body.copy(out, 4);
  out.writeUInt32BE(crc(body), body.length + 4);
  return out;
};

/** A 256 pixel tile of one color: the same light rain all over. */
function tile() {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(256, 0);
  header.writeUInt32BE(256, 4);
  header.set([8, 6, 0, 0, 0], 8);
  const pixel = Buffer.from([0x0b, 0x84, 0x0e, 0xff]);
  // each row begins with its filter, none
  const line = Buffer.concat([Buffer.from([0]), ...Array(256).fill(pixel)]);
  const rows = Buffer.concat(Array(256).fill(line));
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", header),
    chunk("IDAT", zlib.deflateSync(rows)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

/** What the stand-in for api.weather.gov and for the radar's source does, at `base`. */
function standIns(base) {
  const png = tile();
  const day = Math.floor((Date.now() - HOUR) / HOUR) * HOUR;
  const seen = Math.floor(Date.now() / (5 * 60 * 1000)) * 5 * 60 * 1000;
  const periods = Array.from({ length: 14 }, (_, i) => {
    const start = day + i * 12 * HOUR;
    return {
      name: i % 2 ? "Tonight" : "Today",
      startTime: iso(start),
      endTime: iso(start + 12 * HOUR),
      isDaytime: i % 2 === 0,
      temperature: 40 + (i % 5),
      temperatureUnit: "F",
      windSpeed: "5 mph",
      windDirection: "W",
      shortForecast: "Sunny",
      detailedForecast: `Period ${i}.`,
      probabilityOfPrecipitation: { value: null },
    };
  });
  const layer = (value) => ({ values: [{ validTime: `${iso(day)}/P4D`, value }] });
  const json = (res, body, status = 200) => {
    res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(body));
  };
  return (req, res) => {
    const { pathname } = new URL(req.url, base);
    const point = /^\/points\/(-?[\d.]+),(-?[\d.]+)$/.exec(pathname);
    if (point) {
      const [lat, long] = [Number(point[1]), Number(point[2])];
      if (lat < 24 || lat > 50 || long < -125 || long > -66) return json(res, {}, 404);
      const west = long < -100;
      return json(res, {
        properties: {
          forecast: `${base}/forecast`,
          forecastGridData: `${base}/grid`,
          timeZone: west ? "America/Denver" : "America/New_York",
        },
      });
    }
    if (pathname === "/forecast") return json(res, { properties: { updateTime: iso(day), periods } });
    if (pathname === "/grid") {
      const values = { temperature: 5, windSpeed: 20.372, windDirection: 290, probabilityOfPrecipitation: 15, relativeHumidity: 82, skyCover: 64 };
      return json(res, { properties: Object.fromEntries(Object.entries(values).map(([k, v]) => [k, layer(v)])) });
    }
    if (pathname === "/alerts/active") return json(res, { features: [] });
    if (pathname.endsWith("/USCOMP/n0q_0.json")) return json(res, { meta: { valid: iso(seen) } });
    if (pathname.endsWith("/hrrr/refd_1080.json")) return json(res, { model_init_utc: iso(seen - HOUR) });
    if (pathname.startsWith("/cache/tile.py/")) return res.writeHead(200, { "content-type": "image/png" }).end(png);
    return json(res, {}, 404);
  };
}

const listen = (server) =>
  new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve(`http://127.0.0.1:${server.address().port}`)));

const stand = http.createServer();
const base = await listen(stand);
stand.on("request", standIns(base));

const probe = net.createServer();
await new Promise((resolve) => probe.listen(0, "127.0.0.1", resolve));
const port = probe.address().port;
await new Promise((resolve) => probe.close(resolve));
const LOCAL = `http://127.0.0.1:${port}`;

const target = process.env.CARGO_TARGET_DIR || path.join(ROOT, "target");
const server = spawn(path.join(target, "debug", "mono"), {
  cwd: ROOT,
  env: {
    ...process.env,
    SKIP_DOT_ENV: "true",
    HOST: "127.0.0.1",
    PORT: String(port),
    LOG_LEVEL: "warn",
    WEATHER_API_URL: base,
    RADAR_API_URL: base,
    KOMINO_ENABLED: "true",
    KOMINO_SIGNING_KEY: "k".repeat(32),
    KOMINO_ECDH_KEY: `00${"11".repeat(65)}`,
    AWS_REGION: "auto",
    TIDEPOOL_ENABLED: "true",
    TIDEPOOL_WEATHER_URL: "http://127.0.0.1:1",
    TIDEPOOL_GAUGE_URL: "http://127.0.0.1:1",
    TIDEPOOL_BUOY_URL: "http://127.0.0.1:1",
    TIDEPOOL_NERACOOS_URL: "http://127.0.0.1:1",
  },
  stdio: "inherit",
});
let exited = false;
server.on("exit", () => (exited = true));

let failed = 1;
try {
  for (let i = 0; ; i += 1) {
    if (await fetch(`${LOCAL}/robots.txt`).then((r) => r.ok, () => false)) break;
    if (exited || i > 150) throw new Error("the server did not start");
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  // it ends with the last check, whatever is still open: once in CI it didn't until it was canceled
  const checks = ["node", "--test", "--test-force-exit", "acceptance/outside.test.mjs", "acceptance/flip.test.mjs"];
  const [command, ...args] = process.argv.length > 2 ? process.argv.slice(2) : checks;
  const env = { ...process.env, ACCEPTANCE_BASE: LOCAL };
  if (process.env.CHROME && !process.env.ACCEPTANCE_BROWSER) env.ACCEPTANCE_BROWSER = process.env.CHROME;
  failed = await new Promise((resolve) => spawn(command, args, { cwd: ROOT, stdio: "inherit", env }).on("exit", (code) => resolve(code ?? 1)));
} catch (e) {
  console.error(e);
} finally {
  server.kill();
  stand.close();
  stand.closeAllConnections();
}
process.exit(failed);
