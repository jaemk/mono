// What the browser tests of the page share: a server for static/drift that answers the api with
// the made up sea of crates/drift/tests/made-up-sea.mjs, and a way to open the page in a browser.

const { readFile } = require("node:fs/promises");
const { createServer } = require("node:http");
const { extname, join } = require("node:path");
const { pathToFileURL } = require("node:url");
const { chromium } = require("playwright-core");

const WEB = join(__dirname, "../../../static/drift");
const TYPES = {
  ".html": "text/html",
  ".js": "text/javascript",
  ".css": "text/css",
  ".json": "application/json",
  ".woff2": "font/woff2",
  ".txt": "text/plain",
  ".bin": "application/octet-stream",
};

const state = {
  server: null,
  browser: null,
  sea: null,
  flow: null,
  /** The number of an error that /api/sea answers with, or 0. */
  failing: 0,
  /** The paths that the page asked for since it was opened. */
  asked: [],
  /** Numbers of bottles whose page answers 500. */
  failingBottles: new Set(),
  /** Parts of an answer to change, for a bottle: { 7: { state: "stuck" } }, in /api/sea and /api/bottles/ID. */
  patch: {},
  /** Whether /api/bottles/ID answers without its forecast, how long the forecast takes (ms), and whether it fails. */
  noForecast: false,
  forecastDelay: 0,
  failForecast: false,
  /**
   * Answers to /api/preview and to the POST of a bottle, for a test to change: `async (request, count)` that gives
   * `{ status, body, delay }`, or `{ lose: true }` to close the connection without an answer (`keep: true` for a
   * POST that makes the bottle first), or nothing for the made up sea's own answer.
   */
  previewHook: null,
  dropHook: null,
  /** The words of /api/words in place of the made up sea's, and whether it fails. */
  words: null,
  failWords: false,
  /** The number of an error that /api/tracks answers with (or 0), how long it takes (ms), and bytes to answer with instead. */
  failTracks: 0,
  tracksDelay: 0,
  tracksBytes: null,
  /** The places that were asked for a preview, as [lat, lon], and the bodies of the POSTs. */
  previews: [],
  posts: [],
  /** The bottles that visitors dropped since the page was opened: { id, name, glass, lat, lon }. */
  dropped: [],
  /** The place that a dropped bottle is said to be near, in its detail. */
  droppedPlace: "8 km from Charlestown, Rhode Island",
};

async function start() {
  const { madeUpSea, previewAt, weekFrom, currentAt } = await import(pathToFileURL(join(__dirname, "../tests/made-up-sea.mjs")).href);
  state.sea = madeUpSea();
  state.flow = state.sea.flow();
  const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
  const hourNow = () => Math.floor(state.sea.now / 3600);
  const droppedSea = (b) => {
    const [u, v] = currentAt(b.lat, b.lon);
    return {
      id: b.id,
      name: b.name,
      glass: b.glass,
      state: "sea",
      from: [b.lat, b.lon],
      lat: b.lat,
      lon: b.lon,
      hour: hourNow(),
      current: [Math.round(u * 20) / 20, Math.round(v * 20) / 20],
      km: 0,
      dropped: state.sea.now,
      ended: null,
      place: null,
      tail: [],
    };
  };
  const droppedDetail = (id) => {
    const b = state.dropped.find((x) => x.id === id);
    if (!b) return null;
    const [u, v] = currentAt(b.lat, b.lon);
    return {
      id,
      name: b.name,
      glass: b.glass,
      state: "sea",
      dropped: state.sea.now,
      from: [b.lat, b.lon],
      from_place: state.droppedPlace,
      lat: b.lat,
      lon: b.lon,
      hour: hourNow(),
      km: 0,
      crest: null,
      ended: null,
      place: null,
      current: { u: Math.round(u * 20) / 20, v: Math.round(v * 20) / 20, wave: 1.2 },
      track: [[hourNow(), b.lat, b.lon]],
      passed: [],
      waves: [],
      forecast: { made: state.sea.now, hour: hourNow(), ashore: false, points: weekFrom(b.lat, b.lon) },
      land: null,
    };
  };
  state.server = createServer(async (request, response) => {
    const { pathname: path, searchParams } = new URL(request.url, "http://x");
    state.asked.push(path);
    const json = (status, body, headers = {}) => {
      response.writeHead(status, { "content-type": "application/json", ...headers });
      response.end(JSON.stringify(body));
    };
    if (path === "/api/sea") {
      if (state.failing) return json(state.failing, { error: "The sea is being read." });
      const answer = state.sea.sea();
      answer.bottles = [...answer.bottles, ...state.dropped.map(droppedSea)].map((b) => ({ ...b, ...state.patch[b.id] }));
      return json(200, answer);
    }
    if (path === "/api/preview") {
      const [lat, lon] = [Number(searchParams.get("lat")), Number(searchParams.get("lon"))];
      state.previews.push([lat, lon]);
      const answer = (await state.previewHook?.({ lat, lon }, state.previews.length)) ?? previewAt(lat, lon);
      if (answer.lose) return request.socket.destroy();
      if (answer.delay) await sleep(answer.delay);
      return json(answer.status, answer.body);
    }
    if (path === "/api/bottles" && request.method === "POST") {
      let text = "";
      for await (const chunk of request) text += chunk;
      const body = JSON.parse(text);
      state.posts.push(body);
      const answer = await state.dropHook?.(body, state.posts.length);
      const make = () => {
        const id = 1003 + state.dropped.length;
        state.dropped.push({ id, name: body.name, glass: body.glass, lat: body.lat, lon: body.lon });
        return id;
      };
      if (answer?.lose) {
        if (answer.keep) make();
        return request.socket.destroy();
      }
      if (answer?.delay) await sleep(answer.delay);
      if (answer?.status) return json(answer.status, answer.body);
      return json(200, { id: make() });
    }
    if (path === "/api/flow") {
      response.writeHead(200, { "content-type": "application/octet-stream", "x-flow-date": "2026-12-31" });
      return response.end(state.flow);
    }
    if (path === "/api/tracks") {
      if (state.tracksDelay) await sleep(state.tracksDelay);
      if (state.failTracks) return json(state.failTracks, { error: "No trips right now." });
      response.writeHead(200, { "content-type": "application/octet-stream" });
      return response.end(state.tracksBytes ?? state.sea.tracks());
    }
    const asked = /^\/api\/bottles\/(\d+)(\/forecast)?$/.exec(path);
    if (asked) {
      const id = Number(asked[1]);
      if (state.failingBottles.has(id)) return json(500, { error: "That bottle can't be read right now." });
      const detail = state.sea.detail(id) ?? droppedDetail(id);
      if (!detail) return json(404, { error: "There is no bottle with that number." });
      if (asked[2]) {
        if (state.forecastDelay) await new Promise((done) => setTimeout(done, state.forecastDelay));
        if (state.failForecast) return json(503, { error: "No forecast right now." });
        return json(200, { forecast: state.sea.forecast?.(id) ?? detail.forecast });
      }
      return json(200, { ...detail, ...state.patch[id], forecast: state.noForecast ? null : detail.forecast });
    }
    if (path === "/api/words") {
      if (state.failWords) return json(503, { error: "No words right now." });
      return json(200, state.words ?? state.sea.words());
    }
    const file = join(WEB, path === "/" ? "index.html" : path);
    const body = file.startsWith(WEB) ? await readFile(file).catch(() => null) : null;
    response.writeHead(body ? 200 : 404, { "content-type": TYPES[extname(file)] ?? "text/plain" });
    response.end(body);
  });
  await new Promise((ready) => state.server.listen(0, "127.0.0.1", ready));
  state.browser = await chromium.launch({
    executablePath: process.env.CHROME || undefined,
    // canvas 2D is much faster drawn by the CPU than by a software GL
    args: (process.env.CHROME_ARGS || "--disable-gpu").split(" "),
  });
}

async function stop() {
  await state.browser?.close();
  state.server?.close();
}

/**
 * Opens the page and hands it to `use` once it has drawn. The clock stands at the time of the made
 * up sea. Pass `shot` for a screenshot of the page after `use`. The page's errors fail the test,
 * and so does a request to anything but the test's own server.
 */
async function visit([width, height], use, { reduced = true, shot = "", failing = 0, expect = [], scale = 1, slow = true, before = null } = {}) {
  const context = await state.browser.newContext({
    viewport: { width, height },
    deviceScaleFactor: scale,
    hasTouch: Math.min(width, height) < 600,
    reducedMotion: reduced ? "reduce" : "no-preference",
  });
  const page = await context.newPage();
  page.setDefaultTimeout(60_000);
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (m) => {
    if (m.type() === "error" && !expect.some((part) => m.text().includes(part))) errors.push(m.text());
  });
  page.on("request", (r) => {
    if (!r.url().startsWith(`http://127.0.0.1:${state.server.address().port}/`) && !r.url().startsWith("data:")) errors.push(`asked ${r.url()}`);
  });
  await page.addInitScript(
    ({ ms, slow }) => {
      // the clock is at the time of the made up sea and goes on from there
      const clock = Date.now.bind(Date);
      const shift = ms - clock();
      Date.now = () => clock() + shift;
      if (!slow) return;
      // Without a graphics card a frame takes a while, and nothing else would get a turn.
      const next = requestAnimationFrame.bind(window);
      window.requestAnimationFrame = (f) => setTimeout(() => next(f), 40);
    },
    { ms: state.sea.now * 1000, slow },
  );
  state.failing = failing;
  state.failingBottles = new Set();
  state.patch = {};
  state.noForecast = false;
  state.forecastDelay = 0;
  state.failForecast = false;
  state.previewHook = state.dropHook = state.words = null;
  state.failWords = false;
  state.failTracks = 0;
  state.tracksDelay = 0;
  state.tracksBytes = null;
  state.previews = [];
  state.posts = [];
  state.dropped = [];
  state.droppedPlace = "8 km from Charlestown, Rhode Island";
  state.asked = [];
  await before?.(page);
  try {
    await page.goto(`http://127.0.0.1:${state.server.address().port}/`);
    await page.locator("html[data-ready]").waitFor({ state: "attached" }).catch((error) => {
      throw new Error(`the page did not get ready; it asked for ${state.asked.join(" ")}; ${errors.join("; ")}`, { cause: error });
    });
    await page.evaluate(() => document.fonts.ready);
    await use(page);
    if (shot) await page.screenshot({ path: join(process.env.OUT, `${shot}-${width}x${height}.png`) });
    if (errors.length) throw new Error(`the page reported: ${errors.join("; ")}`);
  } finally {
    state.failing = 0;
    await context.close();
  }
}

/** The bottles that are in view, not near the edge and not under a panel or button, from the page: [{ id, x, y }]. */
const inView = (page, margin = 60) =>
  page.evaluate((m) => {
    const d = window.drift;
    const open = (i) => document.elementFromPoint(i.x, i.y)?.closest("#chart");
    return d.bottles.items
      .filter((i) => i.x > m && i.y > m && i.x < d.chart.width - m && i.y < d.chart.height - m && open(i))
      .map((i) => ({ id: i.bottle.id, x: i.x, y: i.y, state: i.bottle.state }));
  }, margin);

/** The text of an element, with common spaces: the page keeps a number and its unit together with other ones. */
const said = async (locator) => (await locator.innerText()).replaceAll("\u00a0", " ");

const SIZES = { desktop: [1280, 800], phone: [390, 844], landscape: [844, 390], small: [320, 600] };

module.exports = { SIZES, WEB, inView, said, start, state, stop, visit };
