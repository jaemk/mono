// Post-deploy acceptance checks against the live site. Every mounted app gets
// at least one request that reaches its handlers, and the apps with storage
// get a write and a read back. Writes are kept short-lived: pastes expire in
// a minute and komino rooms are left at the end (idle ones are swept).
//
//   make acceptance                 # against production
//   ACCEPTANCE_BASE=http://localhost:3000 ACCEPTANCE_HOSTS=0 make acceptance
//
// ACCEPTANCE_VERSION, when set, must match the 7-char commit /status reports.
// ACCEPTANCE_HOSTS=0 skips the checks that route on a real hostname.
// ACCEPTANCE_PASTE_TOKEN (the deployed PASTE_WRITE_TOKEN) enables the paste
// write and read back.
//
// Needs node 22+ (global fetch, WebSocket with headers, and WebCrypto).

import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";

const BASE = (process.env.ACCEPTANCE_BASE || "https://kominick.com").replace(/\/$/, "");
const HOSTS = process.env.ACCEPTANCE_HOSTS !== "0";
const VERSION = process.env.ACCEPTANCE_VERSION || "";
const TIMEOUT_MS = 15000;

// ---------------------------------------------------------------------------
// http with a cookie jar per client
// ---------------------------------------------------------------------------

class Client {
  constructor(base = BASE) {
    this.base = base;
    this.cookies = new Map();
  }

  cookieHeader() {
    return [...this.cookies].map(([k, v]) => `${k}=${v}`).join("; ");
  }

  async req(method, path, { json, body, headers = {}, redirect = "manual" } = {}) {
    const h = { ...headers };
    if (this.cookies.size) h.cookie = this.cookieHeader();
    if (json !== undefined) {
      h["content-type"] = "application/json";
      body = JSON.stringify(json);
    }
    const resp = await fetch(this.base + path, {
      method,
      headers: h,
      body,
      redirect,
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    for (const c of resp.headers.getSetCookie()) {
      const [pair] = c.split(";");
      const at = pair.indexOf("=");
      this.cookies.set(pair.slice(0, at).trim(), pair.slice(at + 1).trim());
    }
    return resp;
  }

  get(path, opts) {
    return this.req("GET", path, opts);
  }

  post(path, opts) {
    return this.req("POST", path, opts);
  }

  async json(method, path, opts, status = 200) {
    const resp = await this.req(method, path, opts);
    const text = await resp.text();
    assert.equal(resp.status, status, `${method} ${path}: ${resp.status} ${text}`);
    return JSON.parse(text);
  }
}

async function expectStatus(resp, status, what) {
  const text = await resp.text();
  assert.equal(resp.status, status, `${what}: ${resp.status} ${text.slice(0, 300)}`);
  return text;
}

function expectRedirect(resp, location, what) {
  assert.ok([301, 302, 303, 307, 308].includes(resp.status), `${what}: got ${resp.status}`);
  const got = resp.headers.get("location");
  if (location instanceof RegExp) assert.match(got, location, what);
  else assert.equal(got, location, what);
}

// ---------------------------------------------------------------------------
// mono: status, homepage hosts, host-routed pages
// ---------------------------------------------------------------------------

test("mono status reports ok and the deployed commit", async () => {
  const body = await new Client().json("GET", "/status");
  assert.equal(body.ok, "ok");
  assert.match(body.version, /^[0-9a-f]{7}$/);
  if (VERSION) assert.equal(body.version, VERSION, "the live commit is not the expected one");
});

test("every site's database answers and takes writes", async () => {
  const { sites } = await new Client().json("GET", "/status/databases");
  for (const name of ["paste", "spot"]) assert.equal(sites[name], true, name);
  assert.deepEqual(Object.keys(sites).filter((name) => !sites[name]), []);
});

test("homepage, robots, favicon, and both 404s", async () => {
  const c = new Client();
  const home = await expectStatus(await c.get("/"), 200, "homepage");
  assert.match(home, /<html/i);
  await expectStatus(await c.get("/robots.txt"), 200, "robots.txt");
  const icon = await c.get("/favicon.ico");
  await expectStatus(icon, 200, "favicon");
  const missing = await c.get("/definitely/not/here");
  const text = await expectStatus(missing, 404, "unknown path");
  assert.deepEqual(JSON.parse(text), { code: 404, message: "NOT_FOUND" });
  const browser = { headers: { accept: "text/html,*/*;q=0.8" } };
  const page = await c.get("/definitely/not/here", browser);
  assert.match(await expectStatus(page, 404, "unknown path in a browser"), /Page not found/);
});

test("the homepage's files load, and a browser checks its copies", async () => {
  const c = new Client();
  const home = await expectStatus(await c.get("/"), 200, "homepage");
  const files = [...home.matchAll(/(?:href|src)="(\/static\/[^"]+)"/g)].map((m) => m[1]);
  assert.ok(files.some((f) => f.includes(".css")), "the homepage has a stylesheet");
  for (const file of files) {
    const first = await c.get(file);
    await expectStatus(first, 200, file);
    assert.equal(first.headers.get("cache-control"), "no-cache", file);
    const headers = { "if-modified-since": first.headers.get("last-modified") };
    await expectStatus(await c.get(file, { headers }), 304, `${file} again`);
  }
});

test("places are found for other services, from pages of any site too", async () => {
  const c = new Client();
  const headers = { origin: "https://example.com" };
  const answer = await c.get("/places?q=Provedence,+RI&limit=3", { headers });
  assert.equal(answer.headers.get("access-control-allow-origin"), "*");
  const { places, credit } = JSON.parse(await expectStatus(answer, 200, "places"));
  assert.ok(places.length >= 1 && places.length <= 3, `${places.length} places`);
  const [{ name, state, county, zip, lat, long }] = places;
  assert.deepEqual([name, state, county, zip], ["Providence", "RI", "Providence County", null]);
  assert.ok(Math.abs(lat - 41.82) < 0.05 && Math.abs(long + 71.41) < 0.05, `${lat},${long}`);
  assert.match(credit, /GeoNames/);
  const near = await c.json("GET", "/places?at=41.49,-71.31");
  assert.deepEqual(near.places.map((p) => `${p.name}, ${p.state}`), ["Newport, RI"], "the town of a spot");
  assert.ok(near.places[0].distance_miles < 2, `it is ${near.places[0].distance_miles} miles away`);
  const { error } = await c.json("GET", "/places", {}, 400);
  assert.match(error, /\?q=TEXT/);

  // the documentation, also for a browser at the address without a search
  const page = await c.get("/places", { headers: { accept: "text/html" }, redirect: "follow" });
  assert.match(await expectStatus(page, 200, "the documentation"), /<h1>Places API<\/h1>/);
  const dots = await c.get("/places/towns.bin");
  assert.equal(dots.status, 200, "the towns of its map");
  assert.ok((await dots.arrayBuffer()).byteLength > 10_000);
});

const hostTest = HOSTS ? test : test.skip;

/** The tide pools are on their own host, or at `/tidepool/` of a server that has none for them (SIDE-16). */
const POOLS = HOSTS ? "/" : "/tidepool/";
const atPools = () => new Client(HOSTS ? "https://tidepools.earth" : BASE);

const SITES = [
  "https://detente.sh",
  "https://needanod.com",
  "https://jaemk.github.io/mind/",
  "https://jaemk.github.io/sirene/",
  "https://spotie.app",
  "https://outside.kominick.com",
  "https://kominick.com/strata/",
  "https://tidepools.earth",
  "https://kominick.com/herring/",
  "https://kominick.com/fireflies/",
  "https://kominick.com/drift/",
  "https://kominick.com/bells/",
  "https://kominick.com/unplugged/",
  "https://kominick.com/split-brain/",
  "https://kominick.com/threeway/",
  "https://kominick.com/komino",
  "https://kominick.com/tick",
  "https://kominick.com/flip",
  "https://kominick.com/santa-run/2026",
  "https://kominick.com/places/",
  "https://ip.kominick.com",
];

test("the homepage links every site, and each one answers", async () => {
  const home = await expectStatus(await new Client().get("/"), 200, "homepage");
  const linked = [...home.matchAll(/<a href="([^"]+)" class="card">/g)].map((m) => m[1]);
  assert.deepEqual(linked, SITES);
  for (const url of SITES) {
    const u = new URL(url);
    if (u.host === "kominick.com") {
      // a path on this deploy, so it also runs against a local base
      // (strata leads to its own host when it has a sign in)
      const resp = await new Client().get(u.pathname, { redirect: "follow" });
      await expectStatus(resp, 200, url);
    } else if (HOSTS) {
      const resp = await new Client(u.origin).get(u.pathname, { redirect: "follow" });
      await expectStatus(resp, 200, url);
    }
  }
});

test("the homepage links every project", async () => {
  const home = await expectStatus(await new Client().get("/"), 200, "homepage");
  const linked = [...home.matchAll(/<a href="([^"]+)" target="_blank"[^>]* class="card(?:-main)?"/g)].map((m) => m[1]);
  assert.deepEqual(linked, [
    "https://github.com/jaemk/cached",
    "https://github.com/jaemk/self_update",
    "https://jaemk.github.io/mind/",
    "https://jaemk.github.io/detente/",
    "https://jaemk.github.io/sirene/",
    "https://github.com/jaemk/migrant",
    "https://needanod.com/about",
  ]);
});

hostTest("every homepage host serves the homepage", async () => {
  for (const host of ["kominick.com", "james.kominick.com", "kominick.org"]) {
    const text = await expectStatus(await new Client(`https://${host}`).get("/"), 200, host);
    assert.match(text, /<html/i, host);
  }
  // the dev host answers with the version
  const dev = await new Client("https://jaemk.me").json("GET", "/");
  assert.equal(dev.ok, "ok");
});

hostTest("ip, ugh, and outside are routed by host", async () => {
  const ip = await expectStatus(await new Client("https://ip.kominick.com").get("/"), 200, "ip");
  assert.match(ip.trim(), /^[0-9a-f.:]+$/i, "ip page should be just the caller's address");
  const ugh = await expectStatus(await new Client("https://ugh.kominick.com").get("/"), 200, "ugh");
  assert.match(ugh, /business days left in year: \d+/);
  const weather = new Client("https://outside.kominick.com");
  const text = await expectStatus(await weather.get("/"), 200, "outside text");
  assert.doesNotMatch(text, /<html/i, "curl gets plain text");
  // any alerts come first
  assert.match(text, /^\S[^\n]*: -?\d+ [FC], /m, "plain text has a line per period");
  assert.doesNotMatch(text, /Couldn't check/, "the alerts were checked");
  const page = await expectStatus(
    await weather.get("/", { headers: { accept: "text/html,application/xhtml+xml" } }),
    200,
    "outside page",
  );
  assert.match(page, /<html/i, "a browser gets the page");
  assert.match(page, /class="week"/, "the page lists the week");
  const hours = page.match(/<th scope="row">\d+ [AP]M<\/th>/g) ?? [];
  assert.ok(hours.length > 5 * 24, `the page lists the hours of the week, not ${hours.length}`);
});

hostTest("outside has the weather of another spot", async () => {
  const weather = new Client("https://outside.kominick.com");
  const denver = await expectStatus(await weather.get("/?at=39.74,-104.99"), 200, "outside in Denver");
  assert.match(denver, /^Denver, CO\n\n/, "it opens with the town");
  assert.match(denver, /^\S[^\n]*: -?\d+ [FC], /m, "plain text has a line per period");
  await expectStatus(await weather.get("/?at=51.51,-0.13"), 404, "outside in London");
  await expectStatus(await weather.get("/?at=here"), 400, "outside nowhere");
});

hostTest("outside searches for places and remembers one", async () => {
  const weather = new Client("https://outside.kominick.com");
  const found = await expectStatus(await weather.get("/?q=02813"), 200, "a search for a ZIP code");
  assert.match(found, /^Charlestown, RI 02813 \(Washington County\): outside\.kominick\.com\/\?at=41\.\d+,-71\.\d+$/m);
  const typo = await expectStatus(await weather.get("/?q=Provedence,+RI"), 200, "a misspelled search");
  assert.match(typo, /^Providence, RI \(Providence County\): .*\?at=41\.\d+,-71\.\d+$/m);
  // the list while a search is typed
  const script = await expectStatus(await weather.get("/static/outside/search.js"), 200, "the search's script");
  assert.match(script, /fetch\(`\/places\?q=/);
  const { places } = await weather.json("GET", "/places?q=Newport,+RI");
  assert.ok(places.length >= 1 && places.length <= 8);
  assert.deepEqual([places[0].name, places[0].state, places[0].county], ["Newport", "RI", "Newport County"]);
  const none = await expectStatus(await weather.get("/?q=qqqqqxz"), 200, "a search for nowhere");
  assert.match(none, /^No place found/);
  const html = { headers: { accept: "text/html" } };
  const page = await expectStatus(await weather.get("/?q=Denver+CO", html), 200, "the search page");
  assert.match(page, /name="go" value="39\.\d+,-10\d\.\d+ Denver, CO"/);

  const go = new URLSearchParams({ go: "39.74,-104.98 Denver, CO" });
  expectRedirect(await weather.post("/outside/places", { body: go }), "/?at=39.74,-104.98", "choosing a place");
  const opened = await expectStatus(await weather.get("/", html), 200, "outside with a place chosen");
  assert.match(opened, /<h1>Denver, CO<\/h1>/);
});

hostTest("outside has the radar and its forecast", async () => {
  const weather = new Client("https://outside.kominick.com");
  const { frames } = JSON.parse(await expectStatus(await weather.get("/outside/radar"), 200, "the radar's frames"));
  const seen = frames.filter((f) => !f.forecast);
  assert.ok(seen.length >= 1, "there is radar from the last hour");
  assert.ok(frames.length - seen.length > 40, `there are over 10 hours of forecast, not ${frames.length} frames`);
  for (const { tiles } of [seen.at(-1), frames.at(-1)]) {
    const tile = await weather.get(`${tiles}/6/19/23.png`);
    assert.equal(tile.status, 200, tiles);
    assert.equal(tile.headers.get("content-type"), "image/png");
    assert.match(tile.headers.get("cache-control"), /immutable/, "browsers keep it");
  }
  await expectStatus(await weather.get("/outside/radar/seen-202001010000/6/19/23.png"), 404, "old radar");
  const html = { headers: { accept: "text/html" } };
  const honolulu = await expectStatus(await weather.get("/?at=21.31,-157.86", html), 200, "outside in Honolulu");
  assert.doesNotMatch(honolulu, /id="radar"/, "there is only radar for the lower 48");
});

hostTest("git.jaemk.me redirects to github", async () => {
  const c = new Client("https://git.jaemk.me");
  expectRedirect(await c.get("/"), "https://github.com/jaemk/", "git root");
  expectRedirect(await c.get("/mono"), "https://github.com/jaemk/mono", "git repo");
});

// ---------------------------------------------------------------------------
// spot
// ---------------------------------------------------------------------------

hostTest("spotie.app lands on spot", async () => {
  expectRedirect(await new Client("https://spotie.app").get("/"), "/spot", "spotie root");
});

test("spot shows strangers what it is, and keeps the api for whoever signed in", async () => {
  const c = new Client();
  const status = await c.json("GET", "/spot/status");
  assert.equal(status.ok, "ok");
  const page = await c.get("/spot");
  assert.equal(page.headers.get("cache-control"), "no-cache");
  assert.match(await expectStatus(page, 200, "spot page"), /href="\/spot\/login\?redirect=\/spot"/);
  for (const path of ["/spot/static/app.js", "/spot/static/app.css", "/spot/favicon.ico"]) {
    await expectStatus(await c.get(path), 200, path);
  }
  for (const path of ["current", "top", "recent", "summary", "token", "settings", "songs"]) {
    expectRedirect(await c.get(`/spot/api/${path}`), /\/spot\/login\?redirect=\/spot/, path);
  }
});

test("spot can be installed", async () => {
  const c = new Client();
  const page = await expectStatus(await c.get("/spot"), 200, "spot page");
  assert.match(page, /<link rel="manifest" href="\/spot\/static\/manifest\.webmanifest">/);
  const manifest = JSON.parse(await expectStatus(await c.get("/spot/static/manifest.webmanifest"), 200, "spot manifest"));
  assert.equal(manifest.start_url, "/spot");
  for (const icon of manifest.icons) await expectStatus(await c.get(icon.src), 200, icon.src);
});

test("a spot sign in goes to spotify, and coming back without one says why", async () => {
  const c = new Client();
  // writes a one-time token to the db
  const login = await c.get("/spot/login?redirect=//example.com");
  expectRedirect(login, /^https:\/\/accounts\.spotify\.com\/authorize\?/, "spot login");
  const state = new URL(login.headers.get("location")).searchParams.get("state");
  const { redirect } = JSON.parse(Buffer.from(state, "base64url").toString());
  assert.equal(redirect, null, "a sign in only leads back here");
  // which cancel, on spotify's page, uses up
  const back = `/spot/auth?error=access_denied&state=${encodeURIComponent(state)}`;
  assert.match(await expectStatus(await c.get(back), 200, "canceled"), /Sign in was canceled/);
  assert.match(await expectStatus(await c.get(back), 400, "used twice"), /already used/);
  expectRedirect(await c.post("/spot/logout"), "/spot", "sign out");
});

// ---------------------------------------------------------------------------
// paste (db + s3)
// ---------------------------------------------------------------------------

hostTest("paste.kominick.com lands on paste", async () => {
  expectRedirect(await new Client("https://paste.kominick.com").get("/"), "/paste", "paste root");
});

test("paste creation needs the write token; reading does not", async () => {
  const c = new Client();
  const status = await c.json("GET", "/paste/status");
  assert.match(status.hash, /^[0-9a-f]{7}$/);
  if (VERSION) assert.equal(status.hash, VERSION);
  const editor = await expectStatus(await c.get("/paste"), 200, "paste editor");
  assert.match(editor, /<html/i);
  assert.match(editor, /id="token-dialog"/, "the editor asks for the write token");
  for (const id of ["save-form", "keep", "encryption-key", "message"]) assert.match(editor, new RegExp(`id="${id}"`), `paste editor #${id}`);
  for (const file of ["app.js", "app.css", "js/ace-editor/ace.js"]) {
    assert.ok(editor.includes(`/paste/static/${file}`), `the paste editor loads ${file}`);
    await expectStatus(await c.get(`/paste/static/${file}`), 200, file);
  }
  const missing = await expectStatus(await c.get("/paste/doesnotexist0"), 404, "page of a missing paste");
  assert.match(missing, /There is no paste here/);

  const bare = await c.json("POST", "/paste/new?type=text&ttl_seconds=60", { body: "x" }, 401);
  assert.equal(bare.error, "write_token_required");
  const wrong = { body: "x", headers: { "x-paste-token": `wrong ${crypto.randomUUID()}` } };
  await c.json("POST", "/paste/new?type=text&ttl_seconds=60", wrong, 401);
  await expectStatus(await c.get("/paste/token"), 401, "token check without a token");
});

// ACCEPTANCE_PASTE_TOKEN is the deployed PASTE_WRITE_TOKEN; without it the
// write and read back are skipped
const PASTE_TOKEN = process.env.ACCEPTANCE_PASTE_TOKEN || "";
const pasteWriteTest = PASTE_TOKEN ? test : test.skip;

pasteWriteTest("paste stores, serves, encrypts, and refuses expired pastes", async () => {
  const c = new Client();
  const auth = { "x-paste-token": PASTE_TOKEN };
  await expectStatus(await c.get("/paste/token", { headers: auth }), 204, "token check");

  const content = `acceptance ${new Date().toISOString()} ${crypto.randomUUID()}`;
  const made = await c.json("POST", "/paste/new?type=text&ttl_seconds=60", {
    body: content,
    headers: auth,
  });
  assert.equal(made.message, "success");
  const raw = await c.get(`/paste/raw/${made.key}`);
  assert.equal(raw.headers.get("x-content-type-options"), "nosniff");
  assert.equal(await expectStatus(raw, 200, "raw paste"), content);
  const viewed = await c.json("GET", `/paste/json/${made.key}`);
  assert.equal(viewed.paste.content, content);
  const page = await expectStatus(await c.get(`/paste/${made.key}`), 200, "paste page");
  assert.ok(page.includes(made.key));
  assert.match(page, /id="expires" datetime="20/, "the page says how long it lasts");

  const key = crypto.randomUUID();
  const secret = await c.json("POST", "/paste/new?type=text&ttl_seconds=60", {
    body: content,
    headers: { ...auth, "x-paste-encryption-key": key },
  });
  const locked = await c.get(`/paste/raw/${secret.key}`);
  const err = JSON.parse(await expectStatus(locked, 400, "encrypted paste without a key"));
  assert.equal(err.error, "decryption_key_required");
  assert.match(await expectStatus(await c.get(`/paste/${secret.key}`), 200, "locked paste page"), /id="unlock-form"/);
  // a key that can't be read is refused, not ignored (PASTE-5)
  const unread = { body: "x", headers: { ...auth, "x-paste-encryption-key": "caf\u00e9" } };
  assert.equal((await c.json("POST", "/paste/new?type=text&ttl_seconds=60", unread, 400)).error, "bad_encryption_key");
  const opened = await c.get(`/paste/raw/${secret.key}`, {
    headers: { "x-paste-encryption-key": key },
  });
  assert.equal(await expectStatus(opened, 200, "encrypted paste with its key"), content);

  // the sweeper runs every 10 minutes; a read refuses an expired paste without it
  const gone = await c.json("POST", "/paste/new?type=text&ttl_seconds=0", {
    body: content,
    headers: auth,
  });
  await expectStatus(await c.get(`/paste/raw/${gone.key}`), 404, "expired paste");

  await expectStatus(await c.get("/paste/json/doesnotexist0"), 404, "missing paste");
});

// ---------------------------------------------------------------------------
// flip
// ---------------------------------------------------------------------------

test("flip serves the page, flips, and keeps odds and coin per cookie", async () => {
  const c = new Client();
  for (const path of ["/flip", "/flip/odds"]) {
    assert.match(await expectStatus(await c.get(path), 200, path), /<html/i);
  }
  assert.deepEqual(await c.json("GET", "/flip/api/odds"), { heads_pct: 50, step: 10 });
  const fair = await c.json("POST", "/flip/api/flip");
  assert.ok(["heads", "tails"].includes(fair.result));

  await c.json("POST", "/flip/api/odds", { json: { heads_pct: 100 } });
  assert.equal(c.cookies.has("flip_odds"), true);
  for (let i = 0; i < 5; i++) {
    assert.equal((await c.json("POST", "/flip/api/flip")).result, "heads");
  }
  await c.json("POST", "/flip/api/odds", { json: { heads_pct: 55 } }, 400);

  const coin = await c.json("POST", "/flip/api/coin", {
    json: { heads_name: "yes", tails_name: "no", heads_color: "#FFFFFF", tails_color: "#000000" },
  });
  assert.equal(coin.heads.name, "yes");
  assert.equal(coin.heads.color, "#ffffff");
  assert.equal(coin.tails.ink, "#f4f2ef");
  const page = await expectStatus(await c.get("/flip"), 200, "customized flip");
  assert.ok(page.includes("yes"), "the coin cookie should render into the page");
  await c.json(
    "POST",
    "/flip/api/coin",
    { json: { heads_name: "", tails_name: "no", heads_color: "#ffffff", tails_color: "red" } },
    400,
  );
});

// ---------------------------------------------------------------------------
// tick (static: the page and its client scripts)
// ---------------------------------------------------------------------------

test("tick serves the page and its scripts", async () => {
  const c = new Client();
  const page = await expectStatus(await c.get("/tick"), 200, "tick page");
  assert.match(page, /<title>tick<\/title>/);
  // the sensitivity setting and the input meter
  for (const id of ["set-sensitivity", "meter-level", "meter-threshold", "meter-note", "record", "save", "open", "file", "rate-label", "info", "info-close", "run", "sim", "focus", "focus-view", "focus-run", "focus-settings", "set-target", "session-add", "session-body", "drop", "settings-box", "bph", "focus-bph", "focus-detail", "focus-note", "bph-dialog", "bph-choices", "bph-close"]) {
    assert.ok(page.includes(`id="${id}"`), `tick page has #${id}`);
  }
  expectRedirect(await c.get("/tick/"), "/tick", "tick trailing slash");
  for (const [path, marker] of [
    ["/tick/static/detector.js", "SENSITIVITY"],
    // the measuring state while the averaging window fills
    ["/tick/static/app.js", "ticks heard, finding the beat rate"],
    ["/tick/static/worklet.js", "registerProcessor"],
    ["/tick/static/app.css", "--phosphor"],
  ]) {
    const resp = await c.get(path);
    const body = await expectStatus(resp, 200, path);
    assert.ok(body.includes(marker), `${path} should contain ${marker}`);
  }
  // the worklet must load as javascript
  const worklet = await c.get("/tick/static/worklet.js");
  await worklet.text();
  assert.match(worklet.headers.get("content-type"), /javascript/);
});

// ---------------------------------------------------------------------------
// santa-run (static: one page per year)
// ---------------------------------------------------------------------------

test("santa-run serves the 2026 page", async () => {
  const c = new Client();
  const page = await expectStatus(await c.get("/santa-run/2026"), 200, "santa-run 2026 page");
  assert.match(page, /<title>CRFD Santa Run Interactive Route Map/);
  for (const id of ["map", "panel", "runsContainer", "routeScrubber", "loadingOverlay"]) {
    assert.ok(page.includes(`id="${id}"`), `santa-run page has #${id}`);
  }
  const css = await expectStatus(await c.get("/santa-run/2026/page.css"), 200, "santa-run 2026 css");
  assert.ok(css.includes(".hidden"), "santa-run css has the page's classes");
  const routes = JSON.parse(
    await expectStatus(await c.get("/santa-run/2026/routes.json"), 200, "santa-run 2026 routes"),
  );
  for (const run of ["1", "2", "3", "4", "5"]) {
    assert.ok(routes.routes[run].coords.length >= 2, `santa-run route ${run} has points`);
  }
  expectRedirect(await c.get("/santa-run/2026/"), "/santa-run/2026", "santa-run trailing slash");
  expectRedirect(await c.get("/santa-run"), "/santa-run/2026", "santa-run current year");
});

// ---------------------------------------------------------------------------
// threeway, tidepool, strata (its sign in only when STRATA_ENABLED=true)
// ---------------------------------------------------------------------------

test("threeway, bells, unplugged, and split brain serve their pages and files", async () => {
  const c = new Client();
  for (const [name, title, file, kind] of [
    ["threeway", "Threeway", "app.js", "text/javascript"],
    ["bells", "Bells", "app.js", "text/javascript"],
    ["fireflies", "Fireflies", "app.js", "text/javascript"],
    ["unplugged", "Unplugged", "unplugged.wasm", "application/wasm"],
    ["split-brain", "Split brain", "split-brain.wasm", "application/wasm"],
  ]) {
    expectRedirect(await c.get(`/${name}`), `/${name}/`, `/${name}`);
    const page = await expectStatus(await c.get(`/${name}/`), 200, name);
    assert.ok(page.includes(`<title>${title}</title>`), name);
    const resp = await c.get(`/${name}/${file}`);
    await expectStatus(resp, 200, file);
    assert.equal(resp.headers.get("content-type"), kind);
  }
});

test("tidepool serves the page of each pool and its files", async () => {
  const c = atPools();
  const first = await expectStatus(await c.get(POOLS), 200, "quonnie");
  assert.ok(first.includes("<title>Quonnie tide pool</title>"));
  const wasm = await c.get(`${POOLS}tidepool.wasm`);
  await expectStatus(wasm, 200, "tidepool.wasm");
  assert.equal(wasm.headers.get("content-type"), "application/wasm");
  for (const [place, name] of [
    ["monterey", "Monterey"],
    ["oahu", "Oahu"],
    ["bar-harbor", "Bar Harbor"],
    ["porthleven", "Porthleven"],
  ]) {
    const path = `${POOLS}${place}`;
    expectRedirect(await c.get(path), `${path}/`, path);
    const other = await expectStatus(await c.get(`${path}/`), 200, place);
    assert.ok(other.includes(`<title>${name} tide pool</title>`), place);
    assert.ok(other.includes("About this pool"), place);
    // Who measures there asks for it.
    const credit = /from the National Network of Regional Coastal\s+Monitoring Programmes/;
    assert.equal(credit.test(other), place === "porthleven", place);
  }
  // Each script that the page asks for.
  const app = await expectStatus(await c.get(`${POOLS}app.js`), 200, "app.js");
  const scripts = [...app.matchAll(/^import .* from "\.\/(.+)";$/gm)].map((m) => m[1]);
  assert.ok(scripts.includes("kinds.js"), scripts.join());
  for (const script of scripts) await expectStatus(await c.get(`${POOLS}${script}`), 200, script);
});

hostTest("tidepool's pages at kominick.com lead to its own host, and its api is still there", async () => {
  const own = "https://tidepools.earth";
  const c = new Client();
  for (const [path, page] of [
    ["/tidepool", "/"],
    ["/tidepool/", "/"],
    ["/tidepool/oahu/", "/oahu/"],
    ["/tidepool/porthleven/?a=1", "/porthleven/?a=1"],
  ]) {
    expectRedirect(await c.get(path), `${own}${page}`, path);
  }
  expectRedirect(await new Client("https://www.tidepools.earth").get("/oahu/"), `${own}/oahu/`, "www");
  const hour = Math.floor(Date.now() / 3_600_000) * 3600;
  const inputs = await c.json("GET", `/tidepool/api/inputs?from=${hour - 3600}&to=${hour + 3600}`);
  assert.ok(Array.isArray(inputs.readings), "what the fireflies ask for");
});

/** That `page` links the manifest at `at`, which starts at `start` and whose icons are there. */
async function installs(c, page, at, start) {
  const html = await expectStatus(await c.get(page, { headers: { accept: "text/html" } }), 200, page);
  const link = html.match(/<link rel="manifest" href="([^"]+)"/)?.[1];
  // the pools' pages name their files relative to the first one, and so does their manifest
  assert.equal(new URL(link, new URL(start, "https://site.test")).pathname, at, page);
  const answer = await c.get(at);
  const manifest = JSON.parse(await expectStatus(answer, 200, at));
  assert.equal(answer.headers.get("content-type"), "application/manifest+json");
  const whole = (url) => new URL(url, new URL(at, "https://site.test")).pathname;
  assert.equal(whole(manifest.start_url), start);
  for (const icon of manifest.icons) await expectStatus(await c.get(whole(icon.src)), 200, icon.src);
}

test("tick, komino, and tidepool can be installed", async () => {
  const c = new Client();
  await installs(c, "/tick", "/tick/static/manifest.webmanifest", "/tick");
  await installs(c, "/komino", "/komino/static/manifest.webmanifest", "/komino");
  for (const place of ["", "monterey/", "oahu/", "bar-harbor/", "porthleven/"]) {
    await installs(atPools(), `${POOLS}${place}`, `${POOLS}manifest.webmanifest`, POOLS);
  }
});

hostTest("outside can be installed", async () => {
  await installs(new Client("https://outside.kominick.com"), "/", "/static/outside/manifest.webmanifest", "/");
});

test("herring serves its page and its files", async () => {
  const c = new Client();
  expectRedirect(await c.get("/herring"), "/herring/", "/herring");
  const page = await expectStatus(await c.get("/herring/"), 200, "herring");
  assert.ok(page.includes("<title>Herring</title>"));
  const app = await expectStatus(await c.get("/herring/app.js"), 200, "app.js");
  const scripts = [...app.matchAll(/^import .* from "\.\/(.+)";$/gm)].map((m) => m[1]);
  assert.ok(scripts.includes("run.js"), scripts.join());
  for (const script of scripts) await expectStatus(await c.get(`/herring/${script}`), 200, script);
  const file = JSON.parse(await expectStatus(await c.get("/herring/days.json"), 200, "days.json"));
  assert.equal(file.from, "2018-01-01");
  assert.equal(file.temp.length, file.flow.length);
});

test("herring has a row for this hour, in order", async (t) => {
  const c = new Client();
  const hour = Math.floor(Date.now() / 3_600_000);
  const year = new Date().getUTCFullYear();
  const resp = await c.get(`/herring/api/hours/${year}`);
  if (resp.status === 404 && !HOSTS) {
    await resp.text();
    return t.skip("HERRING_ENABLED is not set");
  }
  assert.equal(resp.headers.get("cache-control"), "no-store");
  const { hours, latest } = JSON.parse(await expectStatus(resp, 200, "hours"));
  if (!hours.length) return t.skip("no hour has been kept yet");
  const starts = hours.map((row) => row[0]);
  assert.deepEqual(starts, [...starts].sort((a, b) => a - b), "rows are in order");
  assert.equal(new Set(starts).size, starts.length, "an hour once");
  assert.ok(starts.includes(hour), "a row for this hour");
  assert.ok(latest.temp <= Date.now() / 1000 && latest.flow <= Date.now() / 1000);
  await expectStatus(await c.get("/herring/api/hours/2025"), 400, "a year before the first");
});

test("drift serves its page", async () => {
  const c = new Client();
  expectRedirect(await c.get("/drift"), "/drift/", "/drift");
  const page = await expectStatus(await c.get("/drift/"), 200, "drift");
  assert.ok(page.includes("<title>Drift</title>"));
});

test("drift has its bottles at sea, and reads only", async (t) => {
  const c = new Client();
  const resp = await c.get("/drift/api/sea");
  if (resp.status === 404 && !HOSTS) {
    await resp.text();
    return t.skip("DRIFT_ENABLED is not set");
  }
  assert.equal(resp.headers.get("cache-control"), "no-store");
  const { now, bottles } = JSON.parse(await expectStatus(resp, 200, "sea"));
  assert.ok(Math.abs(now - Date.now() / 1000) < 3600, "the time of the server");
  assert.ok(bottles.length >= 100, `${bottles.length} bottles`);
  for (const b of bottles) {
    assert.ok(Math.abs(b.lat) <= 90 && Math.abs(b.lon) <= 180, `bottle ${b.id}`);
    // The tail is of the last 30 days, and many have been ashore for longer.
    if (b.state === "sea") assert.ok(b.tail.length >= 1, `bottle ${b.id} has no tail`);
  }
  const one = JSON.parse(await expectStatus(await c.get(`/drift/api/bottles/${bottles[0].id}`), 200, "bottle"));
  assert.equal(one.id, bottles[0].id);
  assert.ok(Array.isArray(one.track) && one.track.length > 0);
  const tracks = await c.get("/drift/api/tracks");
  assert.equal(tracks.status, 200);
  assert.equal(Buffer.from(await tracks.arrayBuffer()).subarray(0, 4).toString(), "DTRK");
  const words = JSON.parse(await expectStatus(await c.get("/drift/api/words"), 200, "words"));
  assert.ok(words.first.length > 0 && words.second.length > 0);
  await expectStatus(await c.get("/drift/api/bottles/0"), 404, "no bottle 0");
});

test("plume has its pages, and shows nobody's letters", async (t) => {
  const c = new Client();
  const resp = await c.get("/plume");
  if (resp.status === 404 && !HOSTS) {
    await resp.text();
    return t.skip("PLUME_ENABLED is not set");
  }
  assert.match(resp.headers.get("content-security-policy"), /default-src 'none'/);
  const page = await expectStatus(resp, 200, "plume");
  assert.ok(page.includes("<title>Plume</title>"));
  for (const path of ["/plume/letters", "/plume/static/app.js", "/plume/static/plume.css"]) {
    await expectStatus(await c.get(path), 200, path);
  }
  for (const locale of ["en", "fr"]) {
    const words = await c.json("GET", `/plume/static/words/${locale}.json`);
    assert.ok(words.sign_in, locale);
  }
  const me = await c.get("/plume/api/me");
  assert.equal(me.headers.get("cache-control"), "private, no-store");
  assert.equal(JSON.parse(await expectStatus(me, 200, "me")).member, null);
  for (const path of ["threads", "threads/1", "groups", "members/1", "account", "export.json"]) {
    const { code } = await c.json("GET", `/plume/api/${path}`, {}, 401);
    assert.equal(code, "signed_out", path);
  }
  const dead = await c.json("GET", `/plume/api/join/${"0".repeat(64)}`, {}, 404);
  assert.equal(dead.code, "dead_invitation");
});

test("tidepool has a reading for this hour, and rules for its animals", async (t) => {
  const c = atPools();
  const hour = Math.floor(Date.now() / 3_600_000) * 3600;
  const inputs = (from, to) => c.get(`${POOLS}api/inputs?from=${from}&to=${to}`);
  const latest = await inputs(hour - 6 * 3600, hour + 3 * 3600);
  if (latest.status === 404 && !HOSTS) {
    await latest.text();
    return t.skip("TIDEPOOL_ENABLED is not set");
  }
  assert.equal(latest.headers.get("cache-control"), "no-store");
  const { readings, rules } = JSON.parse(await expectStatus(latest, 200, "inputs"));
  // The first rules start two hours after the table is made, and the first reading on the next hour.
  assert.ok(rules.length > 0, "no rules");
  for (const set of rules) assert.ok(set.needs >= 1 && set.kinds.crab.room > 0, JSON.stringify(set));
  if (rules[0].from <= hour) assert.ok(readings.length > 0, "nothing was measured for six hours");
  for (const { from, waterStation } of readings) {
    assert.equal(from % 3600, 0);
    // Wickford Harbor, or none for the gauge at Montauk.
    assert.ok([undefined, "413413071270400"].includes(waterStation), waterStation);
  }
  await expectStatus(await inputs(0, hour), 400, "every reading at once");

  for (const [place, least] of [["monterey", 2], ["oahu", 3], ["bar-harbor", 4], ["porthleven", 8]]) {
    const span = `from=${hour - 6 * 3600}&to=${hour + 3 * 3600}`;
    const there = await c.json("GET", `${POOLS}api/inputs?place=${place}&${span}`);
    for (const { from, needs } of there.readings) assert.ok(from % 3600 === 0 && needs >= least, place);
  }
});

test("each pool of tidepool goes on from the last new moon", async (t) => {
  const c = atPools();
  const { load } = await import("../static/tidepool/sim.js");
  const wasm = await (await c.get(`${POOLS}tidepool.wasm`)).arrayBuffer();
  const now = Math.floor(Date.now() / 1000);
  for (const place of ["quonnie", "monterey", "oahu", "bar-harbor", "porthleven"]) {
    const sim = await load(wasm, place);
    const { number, start } = sim.open(now);
    const answer = await c.get(`${POOLS}api/pool?place=${place}&from=${start}&to=${now + 4 * 3600}`);
    if (answer.status === 404 && !HOSTS) {
      await answer.text();
      return t.skip("TIDEPOOL_ENABLED is not set");
    }
    const { base, checkpoints, rules, readings } = JSON.parse(await expectStatus(answer, 200, place));
    for (const row of [base, ...checkpoints, ...readings]) assert.ok(!row || sim.follows(row), JSON.stringify(row));
    for (const set of rules) assert.ok(sim.knows(set), `the rules of ${place} at ${set.from}`);
    // Since the fourth, animals get ready for the winter. It is ordered three hours ahead.
    const last = [base, ...checkpoints].filter(Boolean).at(-1);
    assert.ok(last?.simulation >= 4, `${place}: ${JSON.stringify(last)}`);
    // The state is worked out within the hour. The places before Porthleven have none for their first chapter.
    const saves = number > 1 || place === "porthleven";
    if (saves && now - start > 7200) assert.ok(base?.from >= start, `${place} has no state at ${start}`);
    if (!base || base.how === "fresh") continue;
    const saved = await c.get(`${POOLS}api/checkpoints/${place}/${base.from}`);
    assert.equal(saved.status, 200, place);
    assert.match(saved.headers.get("cache-control"), /immutable/);
    sim.open(start, { ...base, state: new Uint8Array(await saved.arrayBuffer()) });
    assert.ok(sim.animals(1, true).length > 50, place);
  }
});

test("threeway has a puzzle for today, and keeps the later ones to itself", async (t) => {
  const c = new Client();
  await expectStatus(await c.get("/threeway/puzzles.json"), 404, "every puzzle in one file");
  await expectStatus(await c.get("/static/threeway/puzzles.json"), 404, "every puzzle in one file");
  const stock = await c.get("/threeway/api/stock");
  if (stock.status === 404 && !HOSTS) {
    await stock.text();
    return t.skip("THREEWAY_ENABLED is not set");
  }
  const { last, left } = JSON.parse(await expectStatus(stock, 200, "stock"));
  const today = Math.floor((Date.now() - Date.UTC(2026, 11, 14)) / 86_400_000) + 1;
  assert.ok(last >= today, `the last puzzle is ${last}, and today is day ${today}`);
  assert.equal(left, last - today);

  const days = await c.json("GET", "/threeway/api/days");
  assert.ok(days.length === today || days.length === Math.min(last, today + 1), `${days.length} days`);
  const puzzle = await c.json("GET", `/threeway/api/puzzles/${today}`);
  assert.equal(puzzle.title, days[today - 1].title);
  // A day that has not started anywhere is like one without a puzzle.
  for (const later of [today + 2, last + 1000]) {
    await expectStatus(await c.get(`/threeway/api/puzzles/${later}`), 404, `puzzle ${later}`);
  }
  const none = { json: [], headers: { "x-threeway-token": "wrong" } };
  await expectStatus(await c.req("PUT", "/threeway/api/puzzles", none), 401, "a wrong token");

  const me = await c.json("GET", "/threeway/api/me");
  assert.equal(me.login, null);
  await expectStatus(await c.get("/threeway/api/plays"), 401, "plays without a session");
  if (me.offered) {
    const github = /^https:\/\/github\.com\/login\/oauth\/authorize\?/;
    expectRedirect(await c.get("/threeway/login"), github, "/threeway/login");
  }
});

test("strata draws its examples, and signs in on its own host when that is on", async () => {
  const c = new Client();
  const examples = await c.json("GET", "/strata/data/index.json");
  for (const example of examples) {
    const section = await c.json("GET", `/strata/data/${example}.json`);
    assert.equal(section.name, example);
  }
  const page = await c.get("/strata/");
  if (page.status === 200) {
    assert.match(await page.text(), /<title>strata/);
    return;
  }
  expectRedirect(page, "https://strata.kominick.com/", "/strata/");
  if (!HOSTS) return;
  const own = new Client("https://strata.kominick.com");
  assert.match(await expectStatus(await own.get("/"), 200, "strata's host"), /<title>strata/);
  assert.equal((await own.json("GET", "/api/me")).login, undefined);
  assert.equal((await own.json("GET", "/api/repos", {}, 401)).kind, "signed_out");
  expectRedirect(await own.get("/login"), /^https:\/\/github\.com\/login\/oauth\/authorize\?/, "/login");
});

// ---------------------------------------------------------------------------
// mapour (mounted only when MAPOUR_ENABLED=true)
// ---------------------------------------------------------------------------

test("mapour answers when enabled, and is not mounted otherwise", async () => {
  const c = new Client();
  const status = await c.get("/mapour/status");
  if (status.status === 404) {
    await status.text();
    // disabled: nothing under /mapour reaches a handler
    await expectStatus(await c.get("/mapour/api/me"), 404, "disabled mapour");
    return;
  }
  await expectStatus(status, 200, "mapour status");
  const me = await c.get("/mapour/api/me");
  assert.equal(me.status, 401, `anonymous mapour me: ${me.status}`);
  await me.text();
});

// ---------------------------------------------------------------------------
// nod (mounted only when NOD_ENABLED=true; read only, households are private)
// ---------------------------------------------------------------------------

const NOD = "https://needanod.com";

/** One of nod's pages under /nod: where nod has its own host, that leads to
 *  the same page there. */
async function nodPage(c, path, what) {
  const resp = await c.get(path);
  assert.equal(resp.headers.get("x-robots-tag"), "noindex");
  if (!HOSTS && resp.status === 200) return expectStatus(resp, 200, what);
  await expectStatus(resp, 308, what);
  const to = new URL(resp.headers.get("location"));
  assert.equal(to.pathname + to.search, path.slice("/nod".length) || "/", what);
  if (HOSTS) assert.equal(to.origin, NOD, what);
  return expectStatus(await new Client(to.origin).get(to.pathname + to.search), 200, what);
}

test("nod answers when enabled, and is not mounted otherwise", async () => {
  const c = new Client();
  const me = await c.get("/nod/api/me");
  if (me.status === 404) {
    await me.text();
    await expectStatus(await c.get("/nod"), 404, "disabled nod");
    return;
  }
  const err = JSON.parse(await expectStatus(me, 401, "anonymous nod me"));
  assert.equal(err.code, "unauthorized");
  await c.json("GET", "/nod/api/notifications", { headers: { "sec-fetch-site": "cross-site" } }, 403);
  // without a session the first page is the one that says what nod is
  for (const path of ["/nod", "/nod/about"]) assert.match(await nodPage(c, path, "nod public page"), /<h1>Spend less by asking each other first\.<\/h1>/);
  for (const file of ["about.css", "card.png", "phone.webp", "phone-dark.webp", "fonts/recursive-latin.woff2"]) await expectStatus(await c.get(`/nod/static/${file}`), 200, `nod ${file}`);
  const page = await nodPage(c, "/nod/sign-in", "nod page");
  assert.match(page, /<title>(nod|Need a Nod)<\/title>/);
  assert.match(page, /property="og:title"/, "an invite link says what nod is where it's sent");
  for (const id of ["view", "tabs", "toast"]) assert.ok(page.includes(`id="${id}"`), `nod page has #${id}`);
  expectRedirect(await c.get("/nod/"), "/nod", "nod trailing slash");
  const sw = await c.get("/nod/sw.js");
  assert.equal(sw.headers.get("service-worker-allowed"), "/nod");
  assert.match(sw.headers.get("content-type"), /javascript/);
  const worker = await expectStatus(sw, 200, "nod service worker");
  for (const word of ["showNotification", "let_go"]) assert.ok(worker.includes(word), `nod sw.js ${word}`);
  assert.match(page, /name="theme-color"[^>]*prefers-color-scheme: dark/);
  // a page names the version of its script and styles, which a browser that
  // brings the page back after a deploy doesn't have yet
  const files = [...page.matchAll(/="([^"]*\/static\/app\.(?:css|js))\?v=([0-9a-f]{12})"/g)];
  assert.equal(files.length, 2, "nod page names its styles and script");
  for (const [, file, version] of files) {
    // at the host the page moved to, the path has no /nod
    const path = file.startsWith("/nod/") ? file : `/nod${file}`;
    const resp = await c.get(`${path}?v=${version}`);
    assert.equal(resp.headers.get("cache-control"), "no-cache");
    const text = await expectStatus(resp, 200, `nod ${path}`);
    assert.ok(createHash("sha256").update(text).digest("hex").startsWith(version), `${path} is the version in the page`);
  }
  const styles = await expectStatus(await c.get("/nod/static/app.css"), 200, "nod app.css");
  assert.match(styles, /prefers-color-scheme: dark/);
  const manifest = JSON.parse(await expectStatus(await c.get("/nod/static/manifest.webmanifest"), 200, "nod manifest"));
  assert.equal(manifest.start_url, "/nod");
  for (const icon of manifest.icons) await expectStatus(await c.get(icon.src), 200, icon.src);
  const script = await expectStatus(await c.get("/nod/static/app.js"), 200, "nod app.js");
  for (const word of ["/push/subscribe", "createNod", "not-bought", "I returned it", "sameThing", "Things you want", "Getting started", "no-buy-form", "household-form", "recovery-code", "To do first", "email-reset-form", "add another item", "add category", "join-as-form", "another-form", "sign-up-code-form", "correct cost or day", "by-month", "Last day of the offer", "approve it right away", "say how often you use it"]) assert.ok(script.includes(word), `nod app.js ${word}`);
  await c.json("GET", "/nod/api/push/key", {}, 401);
  await nodPage(c, "/nod/wants", "nod wants page");
  await nodPage(c, "/nod/ask?title=a%20lamp", "nod ask page");
  await c.json("GET", "/nod/api/wants", {}, 401);
  await c.json("POST", "/nod/api/requests", { json: { title: "Acceptance", price_cents: 100, category: "other", why: "", use: "", checked: "", approval: "auto" } }, 401);
  // something for both, whose cost they split
  await nodPage(c, "/nod/ask?title=a%20couch&split=50", "nod ask page for both");
  await c.json("POST", "/nod/api/requests", { json: { title: "Acceptance", price_cents: 100, category: "other", why: "", use: "", checked: "", own_share: 50 } }, 401);
  await nodPage(c, "/nod/no-buy", "nod no-buy page");
  await c.json("GET", "/nod/api/no-buy", {}, 401);
  // what a number in the stats is made of, and putting right what was paid
  await nodPage(c, "/nod/spent?who=me&month=2026-12", "nod spent page");
  await c.json("GET", "/nod/api/spent?who=me&month=2026-12", {}, 401);
  await c.json("POST", "/nod/api/requests/1/correct", { json: { actual_cents: 100 } }, 401);
  await c.json("POST", "/nod/api/requests/1/use", { json: { used: "weekly" } }, 401);
  await c.json("POST", "/nod/api/goal/shared", { json: { title: "a couch", price_cents: 90000 } }, 401);
  await c.json("POST", "/nod/api/small-buys/1/edit", { json: { title: "Acceptance", price_cents: 100, category: "other" } }, 401);
  // what was bought without asking, or is a subscription already
  await nodPage(c, "/nod/bought?every=month", "nod bought page");
  await c.json("POST", "/nod/api/requests/record", { json: { title: "Acceptance", price_cents: 100, category: "other" } }, 401);
});

test("nod takes new households, and recovery codes", async () => {
  const c = new Client();
  // a username too short to be one, so nothing is created and no code is sent
  const bad = { username: "x", password: "acceptance-run", name: "Acceptance", tz: "UTC" };
  const resp = await c.post("/nod/api/household", { json: { ...bad, email: "nobody@example.com" } });
  if (resp.status === 404) {
    await resp.text();
    await expectStatus(await c.get("/nod"), 404, "disabled nod");
    return;
  }
  // closed (403) unless it's set open, as it is where people use it
  if (HOSTS || resp.status !== 403) {
    const err = JSON.parse(await expectStatus(resp, 400, "nod household with a bad username"));
    assert.match(err.message, /^username must be/);
    // an address is asked for only where codes can be emailed, and a username
    // only where they can't be
    const { email, username } = await c.json("GET", "/nod/api/recover");
    assert.equal(username, !email);
    const none = await c.json("POST", "/nod/api/household", { json: bad }, 400);
    assert.match(none.message, email ? /^signing up takes an email address/ : /^username must be/);
    const unnamed = { password: "short", name: "Acceptance", tz: "UTC", email: "nobody@example.com" };
    const short = await c.json("POST", "/nod/api/household", { json: unnamed }, 400);
    assert.match(short.message, email ? /^password must be/ : /^username must be/);
  } else {
    await resp.text();
  }
  for (const page of ["start", "recover"]) await nodPage(c, `/nod/${page}`, `nod ${page} page`);
  const unknown = await c.json("POST", "/nod/api/login", { json: { username: "nobody@example.com", password: "acceptance-run" } }, 401);
  assert.match(unknown.message, /^wrong email or password/);
  const wrong = await c.json("POST", "/nod/api/recover",
    { json: { username: "acceptance-nobody", code: "00000-00000-00000-00000-00000", password: "acceptance-run" } }, 401);
  assert.equal(wrong.code, "wrong_login");
  await c.json("POST", "/nod/api/account/recovery", { json: { password: "acceptance-run" } }, 401);
  // whether it is on or not, and nothing here has any sent
  assert.equal(typeof (await c.json("GET", "/nod/api/recover")).email, "boolean");
  const emailed = await c.json("POST", "/nod/api/recover",
    { json: { username: "acceptance-nobody", code: "0000-0000", password: "acceptance-run" } }, 401);
  assert.equal(emailed.code, "wrong_login");
  await c.json("POST", "/nod/api/account/email", { json: { address: "nobody@example.com", password: "acceptance-run" } }, 401);
  await c.json("POST", "/nod/api/account/email/confirm", { json: { code: "0000-0000" } }, 401);
  await c.json("POST", "/nod/api/account/email/remove", { json: { password: "acceptance-run" } }, 401);
  await c.json("POST", "/nod/api/account/leave", { json: { password: "acceptance-run" } }, 401);
  for (const file of ["json", "csv"]) await c.json("GET", `/nod/api/export.${file}`, {}, 401);
  await c.json("POST", "/nod/api/requests/1/todo", { json: { todo: 1, done: true } }, 401);
  await c.json("POST", "/nod/api/requests/1/not-done", { json: { todos: [1] } }, 401);
  await c.json("POST", "/nod/api/categories", { json: { who: "me", add: ["garden"] } }, 401);
  // what someone is notified of, and when
  await c.json("GET", "/nod/api/hearing", {}, 401);
  await c.json("POST", "/nod/api/hearing/quiet", { json: { from: "22:00", to: "07:00", tz: "UTC" } }, 401);
  await c.json("POST", "/nod/api/hearing/topic", { json: { topic: "recap", on: false } }, 401);
  await c.json("GET", "/nod/api/history?who=me&outcome=bought", {}, 401);
  // several households are for someone signed in
  await c.json("POST", "/nod/api/household/another", { json: { name: "Acceptance", tz: "UTC" } }, 401);
  await c.json("POST", "/nod/api/household/switch", { json: { member: 1 } }, 401);
  await c.json("POST", "/nod/api/join/as", { json: { token: "acceptance", name: "Acceptance" } }, 401);
  await c.json("POST", "/nod/api/account/partner-links", { json: { allow: true } }, 401);
});

test("nod tells agents how to connect, and lets none in without that", async () => {
  const c = new Client();
  const meta = await c.get("/.well-known/oauth-protected-resource/nod/mcp");
  if (meta.status === 404) {
    await meta.text();
    await expectStatus(await c.get("/nod"), 404, "disabled nod");
    return;
  }
  const resource = JSON.parse(await expectStatus(meta, 200, "nod resource metadata"));
  const [issuer] = resource.authorization_servers;
  if (HOSTS) assert.equal(issuer, BASE);
  assert.equal(resource.resource, `${issuer}/nod/mcp`);
  const server = await c.json("GET", "/.well-known/oauth-authorization-server");
  assert.equal(server.issuer, issuer);
  assert.equal(server.authorization_endpoint, `${issuer}/nod/connect`);
  assert.deepEqual(server.code_challenge_methods_supported, ["S256"]);

  const ask = { json: { jsonrpc: "2.0", id: 1, method: "tools/list" } };
  const mcp = await c.post("/nod/mcp", ask);
  assert.equal(mcp.headers.get("www-authenticate"),
    `Bearer resource_metadata="${issuer}/.well-known/oauth-protected-resource/nod/mcp", scope="nod"`);
  await expectStatus(mcp, 401, "nod mcp without a token");
  // a person who opens that address gets the guide instead
  const opened = await c.get("/nod/mcp", { headers: { "sec-fetch-dest": "document" } });
  assert.equal(opened.headers.get("location"), "/nod/agents");
  await expectStatus(opened, 303, "nod mcp in a browser");
  await expectStatus(await c.get("/nod/mcp", { headers: { accept: "text/html, */*" } }), 405, "nod mcp from an app");
  await nodPage(c, "/nod/agents", "nod agents page");
  // the tools need a token, but the guide says what they do
  const client = await expectStatus(await c.get("/nod/static/app.js"), 200, "nod app.js");
  assert.match(client, /Change your partner's rules, or what either of you sorts purchases into/);
  assert.match(client, /Set your quiet hours, and what you're notified of/);
  // an app that sends people somewhere else can't register, be it another
  // project at Google's address
  for (const uri of ["https://example.com/callback", "https://oauth-redirect.googleusercontent.com/r/some-project"]) {
    const refused = await c.json("POST", "/nod/oauth/register", { json: { redirect_uris: [uri] } }, 400);
    assert.equal(refused.error, "invalid_redirect_uri");
  }

  const page = await c.get("/nod/connect?client_id=x");
  assert.equal(page.headers.get("x-frame-options"), "DENY");
  assert.match(page.headers.get("content-security-policy"), /default-src 'none'.*frame-ancestors 'none'/);
  await expectStatus(page, 200, "nod connect page");
  await c.json("GET", "/nod/api/connect?client_id=x", {}, 401);
});

test("nod answers at the root of its own host", { skip: !HOSTS }, async () => {
  const own = NOD;
  const c = new Client(own);
  // the public page may be listed; the app's pages may not
  const publicResp = await c.get("/");
  assert.equal(publicResp.headers.get("x-robots-tag"), "all");
  assert.equal(publicResp.headers.get("x-frame-options"), "DENY");
  const about = await expectStatus(publicResp, 200, "own nod public page");
  assert.ok(about.includes(`<link rel="canonical" href="${own}">`));
  assert.ok(about.includes(`content="${own}/static/card.png"`));
  assert.doesNotMatch(about, /"\/nod|<script/);
  const pageResp = await c.get("/sign-in");
  assert.equal(pageResp.headers.get("x-robots-tag"), "noindex");
  assert.equal(pageResp.headers.get("x-frame-options"), "DENY");
  // nothing from other sites, the font included
  for (const from of [/script-src 'self';/, /style-src 'self';/, /font-src 'self';/]) assert.match(pageResp.headers.get("content-security-policy"), from);
  assert.match((await c.get("/static/fonts/recursive-latin.woff2")).headers.get("cache-control"), /immutable/);
  assert.equal(pageResp.headers.get("referrer-policy"), "same-origin");
  assert.equal(pageResp.headers.get("x-content-type-options"), "nosniff");
  assert.equal(pageResp.headers.get("strict-transport-security"), "max-age=31536000");
  const page = await expectStatus(pageResp, 200, "own nod page");
  assert.match(page, /<title>Need a Nod<\/title>/);
  assert.doesNotMatch(page, /"\/nod/);
  const err = await c.json("GET", "/api/me", {}, 401);
  assert.equal(err.code, "unauthorized");
  await expectStatus(await c.get("/ask"), 200, "own nod ask page");
  await expectStatus(await c.get("/static/app.js"), 200, "own nod app.js");
  const sw = await c.get("/sw.js");
  assert.equal(sw.headers.get("service-worker-allowed"), "/");
  await expectStatus(sw, 200, "own nod service worker");
  const manifest = await c.json("GET", "/static/needanod.webmanifest");
  assert.equal(manifest.start_url, "/");
  for (const icon of manifest.icons) await expectStatus(await c.get(icon.src), 200, icon.src);
  // none of the other sites are there
  await expectStatus(await c.get("/spot"), 404, "spot on nod's host");

  const resource = await c.json("GET", "/.well-known/oauth-protected-resource/mcp");
  assert.equal(resource.resource, `${own}/mcp`);
  assert.deepEqual(resource.authorization_servers, [own]);
  const server = await c.json("GET", "/.well-known/oauth-authorization-server");
  assert.equal(server.authorization_endpoint, `${own}/connect`);
  const mcp = await c.post("/mcp", { json: { jsonrpc: "2.0", id: 1, method: "tools/list" } });
  assert.equal(mcp.headers.get("www-authenticate"),
    `Bearer resource_metadata="${own}/.well-known/oauth-protected-resource/mcp", scope="nod"`);
  await expectStatus(mcp, 401, "own nod mcp without a token");

  const www = await new Client("https://www.needanod.com").get("/ask?title=lamp");
  assert.equal(www.headers.get("location"), `${own}/ask?title=lamp`);
  await expectStatus(www, 308, "nod with www");
});

// ---------------------------------------------------------------------------
// detente for phones (on its own host, only when DETENTE_ENABLED=true; reading
// needs a GitHub sign in, so this stops at the redirect to it)
// ---------------------------------------------------------------------------

test("detente answers on its host when enabled", { skip: !HOSTS }, async (t) => {
  const c = new Client("https://detente.sh");
  let me;
  try {
    me = await c.get("/api/me");
  } catch (e) {
    return t.skip(`no such host yet: ${e.cause?.code || e.message}`);
  }
  if (me.status === 404) {
    await me.text();
    return t.skip("disabled");
  }
  await expectStatus(me, 401, "anonymous detente me");
  // Signed out, the first page says what the site is and may be listed; the app's pages may not.
  const first = await c.get("/");
  assert.equal(first.headers.get("x-robots-tag"), "all");
  assert.match(await expectStatus(first, 200, "detente first page"), /Sign in with GitHub/);
  assert.match(await expectStatus(await c.get("/about"), 200, "detente about"), /What is stored/);
  await expectStatus(await c.get("/api/who"), 401, "anonymous detente who");
  const pageResp = await c.get("/search");
  assert.equal(pageResp.headers.get("x-robots-tag"), "noindex");
  assert.match(pageResp.headers.get("content-security-policy"), /script-src 'self'/);
  assert.match(await expectStatus(pageResp, 200, "detente page"), /id="view"/);
  assert.match(await expectStatus(await c.get("/app.js"), 200, "detente app.js"), /parsePatch/);
  await expectStatus(await c.get("/api/search?q=x"), 401, "anonymous detente search");
  assert.match(await expectStatus(await c.get("/run/jaemk/mono/1"), 200, "detente run page"), /id="view"/);
  await expectStatus(await c.get("/api/repo/jaemk/mono/run/1"), 401, "anonymous detente run");
  await expectStatus(await c.get("/api/pull/jaemk/mono/1/commits/checks"), 401, "anonymous detente commit checks");
  // GitHub's path of a pull request's commit opens that commit.
  const commit = await c.get("/jaemk/mono/pull/1/commits/abc1234");
  assert.deepEqual([commit.status, commit.headers.get("location")], [303, "/pr/jaemk/mono/1?commit=abc1234"]);
  // The home screen app: its manifest, each icon it names, and the worker keeping the shell.
  const manifestResp = await c.get("/manifest.webmanifest");
  assert.equal(manifestResp.headers.get("content-type"), "application/manifest+json");
  const manifest = JSON.parse(await expectStatus(manifestResp, 200, "detente manifest"));
  assert.equal(manifest.start_url, "/");
  for (const icon of manifest.icons) {
    const got = await c.get(icon.src);
    assert.equal(got.headers.get("content-type"), icon.type, icon.src);
    await expectStatus(got, 200, `detente ${icon.src}`);
  }
  assert.match(pageResp.headers.get("content-security-policy"), /worker-src 'self'/);
  assert.match(await expectStatus(await c.get("/sw.js"), 200, "detente worker"), /detente-shell-/);
  const login = await c.get("/login?next=/pr/a/b/1");
  assert.equal(login.status, 303);
  const to = new URL(login.headers.get("location"));
  assert.equal(to.origin + to.pathname, "https://github.com/login/oauth/authorize");
  assert.equal(to.searchParams.get("redirect_uri"), "https://detente.sh/callback");
  assert.match(await expectStatus(await c.get("/status"), 200, "detente status"), /"signed_in":/);

  // Its addresses of before lead here (DWEB-151): a browser by a page, which shows what it keeps there.
  const page = "/pr/jaemk/mono/1?commit=abc1234";
  for (const host of ["detente.kominick.com", "www.detente.sh"]) {
    const was = await new Client(`https://${host}`).get(page);
    assert.equal(was.headers.get("location"), `https://detente.sh${page}`, host);
    await expectStatus(was, 308, host);
  }
  const before = new Client("https://detente.kominick.com");
  const leading = await before.get(page, { headers: { accept: "text/html" } });
  assert.match(await expectStatus(leading, 200, "detente's old host"), /href="https:\/\/detente\.sh\/pr\/jaemk\/mono\/1\?commit=abc1234"/);
  assert.match(await expectStatus(await before.get("/sw.js"), 200, "its worker"), /unregister/);
  await expectStatus(await before.get("/api/me"), 410, "its api");
});

// ---------------------------------------------------------------------------
// komino: rooms, sealed reveals, observers
// ---------------------------------------------------------------------------

const b64d = (s) => Buffer.from(s, "base64url");
const b64e = (b) => Buffer.from(b).toString("base64url");
const subtle = globalThis.crypto.subtle;
const CURVE = { name: "ECDH", namedCurve: "P-521" };

/** A client key pair, as the browser makes one (SEAL-5). */
async function clientKey() {
  const pair = await subtle.generateKey(CURVE, false, ["deriveBits"]);
  const pub = b64e(await subtle.exportKey("raw", pair.publicKey));
  return { pair, pub };
}

async function openSealed(key, serverPublic, code, sealed) {
  const server = await subtle.importKey("raw", b64d(serverPublic), CURVE, false, []);
  const shared = await subtle.deriveBits({ name: "ECDH", public: server }, key.pair.privateKey, 528);
  const hkdf = await subtle.importKey("raw", shared, "HKDF", false, ["deriveKey"]);
  const aes = await subtle.deriveKey(
    { name: "HKDF", hash: "SHA-256", salt: b64d(sealed.salt), info: Buffer.from("komino reveal v2") },
    hkdf,
    { name: "AES-GCM", length: 256 },
    false,
    ["decrypt"],
  );
  const plain = await subtle.decrypt(
    { name: "AES-GCM", iv: b64d(sealed.iv), additionalData: Buffer.from(code) },
    aes,
    b64d(sealed.ct),
  );
  return JSON.parse(Buffer.from(plain).toString());
}

async function reveal(c, code, key, what, id, status = 200) {
  const resp = await c.post(`/komino/api/rooms/${code}/reveal`, {
    json: { client_key: key.pub, what, id },
  });
  const text = await resp.text();
  assert.equal(resp.status, status, `reveal ${what}: ${resp.status} ${text}`);
  if (status === 200) {
    assert.equal(resp.headers.get("cache-control"), "no-store");
    assert.ok(!text.includes('"v"'), `a reveal travelled unsealed: ${text}`);
  }
  return JSON.parse(text);
}

/** Wait for the first message on a socket matching `f`. */
function nextMessage(ws, f) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("no matching socket message")), TIMEOUT_MS);
    ws.addEventListener("message", function on(ev) {
      const msg = JSON.parse(ev.data);
      if (f(msg)) {
        clearTimeout(timer);
        ws.removeEventListener("message", on);
        resolve(msg);
      }
    });
    ws.addEventListener("error", () => reject(new Error("socket error")), { once: true });
  });
}

function socket(c, path) {
  const url = c.base.replace(/^http/, "ws") + path;
  return new WebSocket(url, { headers: { cookie: c.cookieHeader() } });
}

test("komino plays a sealed round with an observer watching", async (t) => {
  const host = new Client();
  const guest = new Client();
  const watcher = new Client();
  const page = await expectStatus(await host.get("/komino"), 200, "komino page");
  assert.match(page, /<html/i);
  // the deployed page carries the sound toggle and the effect layers
  for (const id of ["sound", "caption", "fx"]) assert.match(page, new RegExp(`id="${id}"`), `komino page #${id}`);
  assert.ok(host.cookies.has("komino_player"), "the page should issue a player cookie");
  await expectStatus(await guest.get("/komino"), 200, "komino page");
  const script = await expectStatus(await host.get("/komino/static/app.js"), 200, "komino app.js");
  // other hands turned toward their owners, slot numbers on every card
  assert.match(script, /grid-area/, "komino app.js turns other players' hands");
  assert.match(script, /slot-no/, "komino app.js numbers the cards");
  assert.match(script, /reaction_ms/, "komino app.js reports match reaction times");
  assert.match(script, /show_misses/, "komino app.js sends the missed match setting");
  assert.match(page, /id="set-misses"/, "komino page offers the missed match setting");
  // the sticky action bar and the rules guide (UI-33, UI-34)
  for (const id of ["actionbar", "prompt", "guide-btn", "guide"]) assert.match(page, new RegExp(`id="${id}"`), `komino page #${id}`);
  assert.match(script, /guideHtml/, "komino app.js builds the rules guide");
  // play aids, the summary, and match play (UI-35 - UI-43, SET-14 - SET-17)
  for (const id of ["fast", "alerts", "tip", "summary", "marks", "announce", "favicon", "set-target", "set-penalty", "set-exact", "set-marks"]) {
    assert.match(page, new RegExp(`id="${id}"`), `komino page #${id}`);
  }
  for (const word of ["memory_marks", "discard_recent", "miniFace", "match_over", "onKey"]) assert.match(script, new RegExp(word), `komino app.js ${word}`);
  // the lobby, and keeping a phone's hand in view and its screen on (UI-45 - UI-47)
  for (const id of ["lobby-hand", "create", "set-summary", "settings-form", "join-form"]) assert.match(page, new RegExp(`id="${id}"`), `komino page #${id}`);
  for (const word of ["showHand", "wakeLock"]) assert.match(script, new RegExp(word), `komino app.js ${word}`);

  const server = await host.json("GET", "/komino/api/key");
  assert.match(server.kid, /^[0-9a-f]{16}$/);
  assert.equal(b64d(server.public_key).length, 133);

  const hostMe = await host.json("POST", "/komino/api/me", { json: { name: "accept-host" } });
  await guest.json("POST", "/komino/api/me", { json: { name: "accept-guest" } });
  const room = await host.json("POST", "/komino/api/rooms");
  const code = room.room.code;
  assert.match(code, /^[A-Z0-9]{6}$/);
  // no body takes every default setting
  assert.deepEqual(room.room.settings, {
    hand_size: 4, away_grace_secs: 30, turn_limit_secs: null, reveal_secs: 15, show_misses: true,
    target_score: null, caller_penalty: 0, exact_reset: false, memory_marks: false,
  });
  assert.deepEqual(room.room.history, []);
  t.after(async () => {
    // leaving as host ends the game; the empty room is swept later
    await guest.post(`/komino/api/rooms/${code}/leave`).then((r) => r.text());
    await host.post(`/komino/api/rooms/${code}/leave`).then((r) => r.text());
  });
  await guest.json("POST", `/komino/api/rooms/${code}/join`);
  let view = await host.json("POST", `/komino/api/rooms/${code}/action`, { json: { type: "start" } });
  assert.equal(view.game.status, "peeking");
  assert.ok(!JSON.stringify(view.game).includes('"v"'), "a view carried a card value");
  assert.equal(typeof view.server_now, "number");
  // the starter is the only discard; every seat starts its first match at 0
  assert.equal(view.game.discard_recent.length, 1);
  assert.equal(view.game.match_over, false);
  for (const seat of view.game.seats) {
    assert.equal(seat.carry, 0);
    assert.deepEqual(seat.tally, { matches: 0, misses: 0, penalties: 0, specials: 0 });
  }

  // each player opens their own two cards, sealed to a fresh key
  const keys = {};
  const known = {};
  for (const [name, c] of [["host", host], ["guest", guest]]) {
    keys[name] = await clientKey();
    const sealed = await reveal(c, code, keys[name], "opening");
    assert.equal(sealed.kid, server.kid);
    const opened = await openSealed(keys[name], server.public_key, code, sealed);
    assert.equal(opened.cards.length, 2);
    for (const card of opened.cards) assert.equal(typeof card.v, "number");
    known[name] = opened.cards;
  }
  // a key belongs to one player, and nobody else's room is readable
  await reveal(guest, code, keys.host, "opening", undefined, 403);
  await reveal(host, code, keys.host, "peek", undefined, 400);
  await host.json("POST", `/komino/api/rooms/${code}/reveal`, {
    json: { client_key: "not a key", what: "opening" },
  }, 400);

  // an observer sees the table but no values, and cannot act or reveal
  const watched = await watcher.json("GET", `/komino/api/rooms/${code}/watch`);
  assert.equal(watched.observer, true);
  assert.equal(watched.me, null);
  assert.equal(watched.members.length, 2);
  assert.ok(watched.room.watch_url.endsWith(`/komino/r/${code}/watch`));
  assert.ok(!JSON.stringify(watched.game).includes('"v"'), "an observer saw a card value");
  await expectStatus(await watcher.get(`/komino/r/${code}/watch`), 200, "watch page");
  await watcher.json("GET", `/komino/api/rooms/${code}`, {}, 403);
  await watcher.json("POST", `/komino/api/rooms/${code}/action`, { json: { type: "ready" } }, 403);
  await reveal(watcher, code, await clientKey(), "opening", undefined, 403);

  const ws = socket(watcher, `/komino/r/${code}/watch/ws`);
  t.after(() => ws.close());
  // a beat follows the view, so a page can tell a dead socket (RT-22)
  const [first] = await Promise.all(["view", "beat"].map((type) => nextMessage(ws, (m) => m.type === type)));
  assert.equal(first.view.observer, true);
  ws.send(JSON.stringify({ type: "ready", ref: 1 }));
  const refused = await nextMessage(ws, (m) => m.type === "result");
  assert.equal(refused.ok, false);
  view = await host.json("GET", `/komino/api/rooms/${code}`);
  assert.equal(view.observers, 1, "the watch socket should hold an observer slot");

  // both ready up, and whoever's turn it is draws and reveals the card
  await host.json("POST", `/komino/api/rooms/${code}/action`, { json: { type: "ready" } });
  view = await guest.json("POST", `/komino/api/rooms/${code}/action`, { json: { type: "ready" } });
  assert.equal(view.game.status, "playing");
  const turnPlayer = view.game.seats[view.game.turn].player;
  const [mover, moverKey] = turnPlayer === hostMe.id ? [host, keys.host] : [guest, keys.guest];
  view = await mover.json("POST", `/komino/api/rooms/${code}/action`, {
    json: { type: "draw", turn_seq: view.game.turn_seq },
  });
  assert.equal(view.game.stage.card ?? null, null, "the drawn card travelled in the view");
  const drawn = await openSealed(
    moverKey,
    server.public_key,
    code,
    await reveal(mover, code, moverKey, "drawn"),
  );
  assert.equal(typeof drawn.card, "number");
  view = await mover.json("POST", `/komino/api/rooms/${code}/action`, {
    json: { type: "swap", slot: 0, turn_seq: view.game.turn_seq },
  });
  assert.notEqual(view.game.seats[view.game.turn].player, turnPlayer, "the turn should pass");
  // the draw and swap count toward the mover's lifetime stats too
  const lifetime = await mover.json("GET", "/komino/api/account/stats");
  assert.equal(lifetime.draws, 1, "a draw counts for life");
  assert.equal(lifetime.swaps, 1, "a swap counts for life");

  // the host matches its own slot 2 against the swapped-out discard; a miss
  // shows the card's value to everyone in a room that shows misses
  const hostSeat = view.game.seats.findIndex((s) => s.player === hostMe.id);
  const mine = known.host.find((c) => c.slot === 1).v;
  const top = view.game.discard_top;
  view = await host.json("POST", `/komino/api/rooms/${code}/action`, {
    json: { type: "match", seq: view.game.discard_seq, seat: hostSeat, slot: 1 },
  });
  const matched = view.events.find((e) => e.kind === "match");
  assert.equal(matched.payload.ok, mine === top);
  assert.equal(typeof matched.payload.reaction_ms, "number", "a match carries its reaction time");
  assert.equal(view.game.seats[hostSeat].tally[mine === top ? "matches" : "misses"], 1);
  if (mine !== top) {
    assert.equal(matched.payload.value, mine, "a shown miss names the card");
    const seen = await guest.json("GET", `/komino/api/rooms/${code}`);
    assert.equal(seen.events.find((e) => e.kind === "match").payload.value, mine);
  }

  // a match on another hand needs no card to give up front; a right one
  // leaves the slot owed until the matcher gives a card (RULE-19)
  const guestSeat = 1 - hostSeat;
  const handBefore = view.game.seats[hostSeat].slots.length;
  view = await host.json("POST", `/komino/api/rooms/${code}/action`, {
    json: { type: "match", seq: view.game.discard_seq, seat: guestSeat, slot: 3 },
  });
  const onGuest = view.events.find((e) => e.kind === "match" && e.payload.seat === guestSeat);
  assert.ok(onGuest, "the match on the guest's card should land");
  if (onGuest.payload.ok) {
    assert.equal(onGuest.payload.owes, true);
    assert.equal(view.game.seats[guestSeat].slots[3], null);
    assert.equal(view.game.owed.length, 1);
    assert.deepEqual({ ...view.game.owed[0], deadline: 0 }, { from: hostSeat, seat: guestSeat, slot: 3, deadline: 0 });
    // only the matcher gives
    await guest.json("POST", `/komino/api/rooms/${code}/action`, { json: { type: "give", slot: 0 } }, 400);
    view = await host.json("POST", `/komino/api/rooms/${code}/action`, { json: { type: "give", slot: 0 } });
    assert.equal(view.events[0].kind, "give");
    assert.deepEqual(view.game.owed, []);
    assert.equal(view.game.seats[hostSeat].slots[0], null);
    assert.notEqual(view.game.seats[guestSeat].slots[3], null);
  } else {
    assert.equal(view.game.seats[hostSeat].slots.length, handBefore + (onGuest.payload.penalty ? 1 : 0));
    assert.deepEqual(view.game.owed, []);
  }
});

test("komino rooms play by the settings they were created with", async (t) => {
  const host = new Client();
  const guest = new Client();
  await expectStatus(await host.get("/komino"), 200, "komino page");
  await expectStatus(await guest.get("/komino"), 200, "komino page");
  const server = await host.json("GET", "/komino/api/key");

  // out of range settings create nothing
  for (const bad of [{ hand_size: 11 }, { hand_size: 3 }, { turn_limit_secs: 5 }, { reveal_secs: 61 }, { show_misses: null },
    { target_score: 10 }, { caller_penalty: 51 }]) {
    const err = await host.json("POST", "/komino/api/rooms", { json: bad }, 400);
    assert.equal(err.code, "invalid", JSON.stringify(bad));
  }

  const settings = { hand_size: 6, away_grace_secs: 15, turn_limit_secs: 60, reveal_secs: null, show_misses: false,
    target_score: 100, caller_penalty: 10, exact_reset: true, memory_marks: true };
  const room = await host.json("POST", "/komino/api/rooms", { json: settings });
  const code = room.room.code;
  t.after(async () => {
    await guest.post(`/komino/api/rooms/${code}/leave`).then((r) => r.text());
    await host.post(`/komino/api/rooms/${code}/leave`).then((r) => r.text());
  });
  assert.deepEqual(room.room.settings, settings);
  const joined = await guest.json("POST", `/komino/api/rooms/${code}/join`);
  assert.deepEqual(joined.room.settings, settings, "a joiner sees the same settings");
  // only the host adds bots, which are present at once (BOT-1); remove it
  // again so the two people play alone
  await guest.json("POST", `/komino/api/rooms/${code}/bots`, {}, 403);
  await host.json("POST", `/komino/api/rooms/${code}/bots`, { json: { level: "expert" } }, 400);
  const withBot = await host.json("POST", `/komino/api/rooms/${code}/bots`, { json: { level: "easy" } });
  const bot = withBot.members.find((m) => m.bot);
  assert.equal(bot.name, "bot ava");
  assert.equal(bot.present, true);
  assert.equal(bot.bot_level, "easy");
  const without = await host.json("POST", `/komino/api/rooms/${code}/remove`, { json: { player: bot.id } });
  const gone = without.members.find((m) => m.id === bot.id);
  assert.deepEqual([gone.left, gone.removed], [true, false]);

  let view = await host.json("POST", `/komino/api/rooms/${code}/action`, { json: { type: "start" } });
  assert.equal(view.game.hand_size, 6);
  for (const seat of view.game.seats) assert.equal(seat.slots.length, 6);
  // 2 x 6 + 1 leaves 47 of one deck
  assert.equal(view.game.deck_count, 47);

  // the opening peek is the near row: slots 1-3
  const key = await clientKey();
  const opened = await openSealed(key, server.public_key, code, await reveal(host, code, key, "opening"));
  assert.deepEqual(opened.cards.map((c) => c.slot), [0, 1, 2]);

  await host.json("POST", `/komino/api/rooms/${code}/action`, { json: { type: "ready" } });
  view = await guest.json("POST", `/komino/api/rooms/${code}/action`, { json: { type: "ready" } });
  assert.equal(view.game.status, "playing");
  const left = view.game.turn_deadline - view.server_now;
  assert.ok(left > 50_000 && left <= 60_000, `the turn limit should be about 60s, got ${left}ms`);

  // hide is accepted from anyone seated and carries no turn token
  view = await guest.json("POST", `/komino/api/rooms/${code}/action`, { json: { type: "hide" } });
  assert.deepEqual(view.game.reveals, []);
});

test("komino holds a discarded special move for matches and takes komino mid turn", async (t) => {
  const host = new Client();
  const guest = new Client();
  await expectStatus(await host.get("/komino"), 200, "komino page");
  await expectStatus(await guest.get("/komino"), 200, "komino page");
  const server = await host.json("GET", "/komino/api/key");
  const hostMe = await host.json("POST", "/komino/api/me", { json: { name: "accept-host" } });
  const guestMe = await guest.json("POST", "/komino/api/me", { json: { name: "accept-guest" } });
  // a long away grace, since neither player holds a socket
  const room = await host.json("POST", "/komino/api/rooms", { json: { away_grace_secs: 600 } });
  const code = room.room.code;
  t.after(async () => {
    await guest.post(`/komino/api/rooms/${code}/leave`).then((r) => r.text());
    await host.post(`/komino/api/rooms/${code}/leave`).then((r) => r.text());
  });
  await guest.json("POST", `/komino/api/rooms/${code}/join`);
  const act = (c, body) => c.json("POST", `/komino/api/rooms/${code}/action`, { json: body });
  const seated = {
    [hostMe.id]: { c: host, key: await clientKey() },
    [guestMe.id]: { c: guest, key: await clientKey() },
  };
  const mover = (v) => seated[v.game.seats[v.game.turn].player];
  const other = (v) => seated[v.game.seats[1 - v.game.turn].player];

  await act(host, { type: "start" });
  await act(host, { type: "ready" });
  let view = await act(guest, { type: "ready" });

  // draw and discard until a special card comes up
  let card = null;
  for (let i = 0; i < 40 && !(card >= 7); i++) {
    const { c, key } = mover(view);
    view = await act(c, { type: "draw", turn_seq: view.game.turn_seq });
    ({ card } = await openSealed(key, server.public_key, code, await reveal(c, code, key, "drawn")));
    view = await act(c, { type: "discard", turn_seq: view.game.turn_seq });
  }
  assert.ok(card >= 7, "no special card in 40 draws");
  assert.equal(view.game.stage.kind, "earned");
  // the turn waits on its player, with the discard open to matches
  const seen = await other(view).c.json("GET", `/komino/api/rooms/${code}`);
  assert.equal(seen.game.turn, view.game.turn);
  assert.equal(seen.game.stage.kind, "earned");
  assert.equal(seen.game.matchable, true);

  // the other player matches over their socket with a reported reaction; the
  // result waits for the match window, then lands right or wrong (RT-16)
  const matcher = other(view);
  const ws = socket(matcher.c, `/komino/r/${code}/ws`);
  t.after(() => ws.close());
  const opened = await nextMessage(ws, (m) => m.type === "view");
  assert.equal(opened.view.game.discard_seq, seen.game.discard_seq);
  const sentAt = Date.now();
  ws.send(JSON.stringify({
    type: "match", ref: 1, seq: seen.game.discard_seq, seat: 1 - view.game.turn, slot: 1, reaction_ms: 300,
  }));
  const matched = await nextMessage(ws, (m) => m.type === "result" && m.ref === 1);
  assert.equal(matched.ok, true, JSON.stringify(matched));
  assert.ok(Date.now() - sentAt >= 200, "a match should settle after its window");
  view = await matcher.c.json("GET", `/komino/api/rooms/${code}`);
  assert.equal(view.events[0].kind, "match");
  assert.equal(view.game.stage.kind, "earned", "a match leaves the special move waiting");
  ws.close();

  const special = mover(view);
  view = await act(special.c, { type: "use_special", turn_seq: view.game.turn_seq });
  assert.equal(view.game.stage.kind, "special");
  view = await act(special.c, { type: "skip", turn_seq: view.game.turn_seq });
  assert.notEqual(mover(view), special, "the turn should pass");

  // everyone has played once this turn's player draws, so they may call
  const caller = mover(view);
  view = await act(caller.c, { type: "draw", turn_seq: view.game.turn_seq });
  assert.equal(view.game.can_call, true);
  view = await act(caller.c, { type: "komino", turn_seq: view.game.turn_seq });
  assert.equal(view.game.calling, true);
  assert.equal(view.game.status, "playing");
  const theirs = await special.c.json("GET", `/komino/api/rooms/${code}`);
  assert.equal(theirs.game.calling, false, "a pending call is the caller's alone");
  assert.equal(theirs.game.status, "playing");
  view = await act(caller.c, { type: "swap", slot: 0, turn_seq: view.game.turn_seq });
  assert.equal(view.game.status, "final");
  assert.equal(seated[view.game.seats[view.game.caller].player], caller);
  assert.ok(view.events.some((e) => e.kind === "komino"));
  // clients play effects for events newer than the last id they saw
  const ids = view.events.map((e) => e.id);
  assert.ok(ids.every((id) => Number.isInteger(id)), "every event carries an id");
  assert.ok(ids.every((id, i) => i === 0 || ids[i - 1] > id), "events come newest first by id");
});

test("komino bots ready and take their turns on the timer sweep", async (t) => {
  const host = new Client();
  await expectStatus(await host.get("/komino"), 200, "komino page");
  const hostMe = await host.json("POST", "/komino/api/me", { json: { name: "accept-host" } });
  // a long away grace, since the host holds no socket
  const room = await host.json("POST", "/komino/api/rooms", { json: { away_grace_secs: 600 } });
  const code = room.room.code;
  t.after(async () => {
    await host.post(`/komino/api/rooms/${code}/leave`).then((r) => r.text());
  });
  await host.json("POST", `/komino/api/rooms/${code}/bots`, { json: { level: "hard" } });
  const act = (body) => host.json("POST", `/komino/api/rooms/${code}/action`, { json: body });
  // nothing but the sweep moves a bot, so wait for it (RT-14, BOT-4)
  const until = async (f, what) => {
    for (let i = 0; i < 100; i++) {
      const view = await host.json("GET", `/komino/api/rooms/${code}`);
      if (f(view)) return view;
      await new Promise((r) => setTimeout(r, 200));
    }
    assert.fail(`timed out waiting for ${what}`);
  };
  const hostsTurn = (v) => v.game.seats[v.game.turn].player === hostMe.id;

  await act({ type: "start" });
  await act({ type: "ready" });
  let view = await until((v) => v.game.status === "playing", "the bot to ready");
  if (hostsTurn(view)) {
    view = await act({ type: "draw", turn_seq: view.game.turn_seq });
    view = await act({ type: "swap", slot: 0, turn_seq: view.game.turn_seq });
    assert.ok(!hostsTurn(view), "the turn should pass to the bot");
  }
  const seq = view.game.turn_seq;
  view = await until(
    (v) => v.game.status !== "playing" || (hostsTurn(v) && v.game.turn_seq > seq),
    "the bot to take its turn",
  );
  assert.ok(view.events.some((e) => e.player !== hostMe.id), "the bot should have acted");
});

test("komino hands an emptied room to the next joiner", async (t) => {
  const host = new Client();
  const guest = new Client();
  await expectStatus(await host.get("/komino"), 200, "komino page");
  await expectStatus(await guest.get("/komino"), 200, "komino page");
  const room = await host.json("POST", "/komino/api/rooms");
  const code = room.room.code;
  t.after(async () => {
    await guest.post(`/komino/api/rooms/${code}/leave`).then((r) => r.text());
  });
  await host.post(`/komino/api/rooms/${code}/leave`).then((r) => r.text());
  const joined = await guest.json("POST", `/komino/api/rooms/${code}/join`);
  const me = await guest.json("GET", "/komino/api/me");
  assert.equal(joined.room.host, me.id, "the joiner hosts a room its host left empty");
});

// sign up itself is left to the integration tests: accounts are never swept,
// so a live run checks everything around it without leaving one behind
test("komino offers accounts, room names, and a cookie notice", async (t) => {
  const host = new Client();
  const guest = new Client();
  const page = await expectStatus(await host.get("/komino"), 200, "komino page");
  for (const id of ["account-btn", "account-form", "account-username", "account-password", "account-switch", "name-label", "cookies", "cookies-ok"]) {
    assert.match(page, new RegExp(`id="${id}"`), `komino page #${id}`);
  }
  const script = await expectStatus(await host.get("/komino/static/app.js"), 200, "komino app.js");
  for (const word of ["/komino/api/signup", "/komino/api/login", "/komino/api/logout", "komino.cookies"]) {
    assert.ok(script.includes(word), `komino app.js ${word}`);
  }
  await expectStatus(await guest.get("/komino"), 200, "komino page");

  const anon = await host.json("GET", "/komino/api/me");
  assert.equal(anon.username, null, "a fresh player is anonymous");
  // wrong logins all read alike and set no session
  const user = `nobody-${crypto.randomUUID().slice(0, 8)}`;
  const wrong = await host.json("POST", "/komino/api/login", { json: { username: user, password: "not the password" } }, 401);
  assert.equal(wrong.message, "wrong username or password");
  assert.equal(host.cookies.has("komino_session"), false);
  // sign up checks its input before touching anything
  for (const bad of [{ username: "ab", password: "long enough pw" }, { username: user, password: "short" }]) {
    const err = await host.json("POST", "/komino/api/signup", { json: bad }, 400);
    assert.equal(err.code, "invalid");
  }
  assert.equal((await host.json("GET", "/komino/api/me")).id, anon.id, "a refused sign up keeps the player");
  // signing out with no session is harmless
  await host.json("POST", "/komino/api/logout");
  assert.equal((await host.json("GET", "/komino/api/me")).id, anon.id);

  // a room name shows in that room only, and a blank one shows the default
  await host.json("POST", "/komino/api/me", { json: { name: "accept-host" } });
  const room = await host.json("POST", "/komino/api/rooms");
  const code = room.room.code;
  t.after(async () => {
    await guest.post(`/komino/api/rooms/${code}/leave`).then((r) => r.text());
    await host.post(`/komino/api/rooms/${code}/leave`).then((r) => r.text());
  });
  await guest.json("POST", `/komino/api/rooms/${code}/join`);
  const nameIn = (v) => v.members.find((m) => m.id === anon.id).name;
  assert.equal(nameIn(await host.json("POST", `/komino/api/rooms/${code}/name`, { json: { name: "accept-room" } })), "accept-room");
  assert.equal(nameIn(await guest.json("GET", `/komino/api/rooms/${code}`)), "accept-room");
  assert.equal((await host.json("GET", "/komino/api/me")).name, "accept-host", "the default name is unchanged");
  assert.equal(nameIn(await host.json("POST", `/komino/api/rooms/${code}/name`, { json: { name: " " } })), "accept-host");
  const outsider = new Client();
  await expectStatus(await outsider.get("/komino"), 200, "komino page");
  await outsider.json("POST", `/komino/api/rooms/${code}/name`, { json: { name: "spy" } }, 403);
});

test("komino accounts sign up, recover, rename, and delete without a trace", async (t) => {
  const phone = new Client();
  const laptop = new Client();
  const tablet = new Client();
  const page = await expectStatus(await phone.get("/komino/account"), 200, "komino account page");
  const ids = [
    "account-page", "password-form", "pw-current", "pw-new", "delete-form", "delete-password", "stats-totals",
    "stats-partners", "acct-rooms", "username-form", "recovery-form", "sessions-submit", "account-forgot",
    "account-code", "recovery-code", "recovery-replaced", "acct-devices", "stats-partners-gone",
  ];
  for (const id of ids) {
    assert.match(page, new RegExp(`id="${id}"`), `komino account page #${id}`);
  }
  const script = await expectStatus(await phone.get("/komino/static/app.js"), 200, "komino app.js");
  const urls = [
    "/komino/api/account/password", "/komino/api/account/delete", "/komino/api/account/stats",
    "/komino/api/account/username", "/komino/api/account/recover", "/komino/api/account/recovery",
    "/komino/api/account/sign-out-others", "/komino/api/account/sign-out-device", "\"/komino/api/account\"",
  ];
  for (const word of urls) {
    assert.ok(script.includes(word), `komino app.js ${word}`);
  }
  await expectStatus(await laptop.get("/komino"), 200, "komino page");
  // only an account has a password to change or an account to delete
  const anon = await laptop.json("POST", "/komino/api/account/password", { json: { current: "x", new: "long enough pw" } }, 401);
  assert.equal(anon.message, "sign in first");
  await laptop.json("POST", "/komino/api/account/delete", { json: { password: "x" } }, 401);

  const username = `accept-${crypto.randomUUID().slice(0, 8)}`;
  let password = "acceptance pw 1";
  const anonId = (await phone.json("GET", "/komino/api/me")).id;
  const made = await phone.json("POST", "/komino/api/signup", { json: { username, password } });
  // the account goes even if a step below fails, from whichever browser is
  // still signed in to it
  t.after(async () => {
    for (const c of [phone, tablet]) {
      await c.post("/komino/api/account/delete", { json: { password } }).then((r) => r.text()).catch(() => {});
    }
  });
  assert.equal(made.id, anonId, "sign up keeps the player");
  assert.equal(made.username, username);
  assert.equal(made.name, username, "the username is the default name");
  assert.ok(phone.cookies.has("komino_session"), "sign up sets the session cookie");
  assert.match(made.recovery_code, /^[0-9a-z]{5}(-[0-9a-z]{5}){4}$/, "sign up hands out a recovery code");
  const info = await phone.json("GET", "/komino/api/account");
  assert.equal(info.sessions, 1);
  assert.equal(info.recovery, true);
  assert.deepEqual(info.rooms, []);
  // a new account has lifetime stats with nothing in them yet
  const stats = await phone.json("GET", "/komino/api/account/stats");
  for (const key of ["games_played", "wins", "draws", "swaps", "views", "matches", "others_matched", "bot_games"]) {
    assert.equal(stats[key], 0, `lifetime ${key}`);
  }
  assert.deepEqual(stats.match_time, { timed: 0, average_ms: null, median_ms: null });
  assert.deepEqual(stats.partners, []);
  assert.equal(stats.partners_gone, 0);

  const signedIn = await laptop.json("POST", "/komino/api/login", { json: { username, password } });
  assert.equal(signedIn.id, anonId, "the account signs in from another browser");
  const wrong = await phone.json("POST", "/komino/api/account/password", { json: { current: "not it", new: "acceptance pw 2" } }, 401);
  assert.equal(wrong.message, "wrong password");
  const changed = await phone.json("POST", "/komino/api/account/password", { json: { current: password, new: "acceptance pw 2" } });
  password = "acceptance pw 2";
  assert.notEqual(changed.recovery_code, made.recovery_code, "a new password comes with a new recovery code");
  assert.equal((await phone.json("GET", "/komino/api/me")).id, anonId, "the changing browser stays signed in");
  assert.notEqual((await laptop.json("GET", "/komino/api/me")).id, anonId, "other sessions end");
  await laptop.json("POST", "/komino/api/login", { json: { username, password: "acceptance pw 1" } }, 401);

  // signing out the other devices keeps this one
  await laptop.json("POST", "/komino/api/login", { json: { username, password } });
  assert.equal((await phone.json("GET", "/komino/api/account")).sessions, 2);
  assert.equal((await phone.json("POST", "/komino/api/account/sign-out-others")).ended, 1);
  assert.notEqual((await laptop.json("GET", "/komino/api/me")).id, anonId, "the other device is signed out");
  assert.equal((await phone.json("GET", "/komino/api/me")).id, anonId);

  // the device list signs out one device at a time, never this one
  await laptop.json("POST", "/komino/api/login", { json: { username, password } });
  const { devices } = await phone.json("GET", "/komino/api/account");
  assert.equal(devices.length, 2);
  assert.equal(devices[0].current, true, "this device is listed first");
  assert.equal(typeof devices[1].agent, "string");
  assert.ok(!Number.isNaN(Date.parse(devices[1].last_used)), "a device has its last use");
  await phone.json("POST", "/komino/api/account/sign-out-device", { json: { id: devices[0].id } }, 404);
  await phone.json("POST", "/komino/api/account/sign-out-device", { json: { id: devices[1].id } });
  assert.notEqual((await laptop.json("GET", "/komino/api/me")).id, anonId, "the chosen device is signed out");
  assert.equal((await phone.json("GET", "/komino/api/account")).sessions, 1);

  // a new username carries the default name with it
  const renamed = `${username}-2`;
  const after = await phone.json("POST", "/komino/api/account/username", { json: { username: renamed, password } });
  assert.equal(after.username, renamed);
  assert.equal(after.name, renamed);

  // the recovery code sets a new password once, and hands out the next one
  await expectStatus(await tablet.get("/komino"), 200, "komino page");
  const old = { username: renamed, code: made.recovery_code, password: "acceptance pw 3" };
  await tablet.json("POST", "/komino/api/account/recover", { json: old }, 401);
  const recovered = await tablet.json("POST", "/komino/api/account/recover", {
    json: { ...old, code: changed.recovery_code.toUpperCase() },
  });
  password = "acceptance pw 3";
  assert.equal(recovered.id, anonId, "recovery signs in to the account");
  assert.notEqual(recovered.recovery_code, changed.recovery_code, "a used code is replaced");
  assert.notEqual((await phone.json("GET", "/komino/api/me")).id, anonId, "recovery ends the other sessions");
  await phone.json("POST", "/komino/api/login", { json: { username: renamed, password } });

  await phone.json("POST", "/komino/api/account/delete", { json: { password: "not it" } }, 401);
  await phone.json("POST", "/komino/api/account/delete", { json: { password } });
  assert.notEqual((await phone.json("GET", "/komino/api/me")).id, anonId, "a deleted account is signed out");
  await laptop.json("POST", "/komino/api/login", { json: { username: renamed, password } }, 401);
});

test("komino rejects unknown rooms", async () => {
  const c = new Client();
  await c.json("GET", "/komino/api/rooms/ZZZZZZ/watch", {}, 404);
  await c.json("POST", "/komino/api/rooms/ZZZZZZ/join", {}, 404);
});
