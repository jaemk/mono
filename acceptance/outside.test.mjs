// Post-deploy browser checks for the weather page: "Use my location", a day's
// hours, and the radar. The browser's own location is a stand-in; the forecasts
// are weather.gov's, and the radar is the Iowa Environmental Mesonet's.
//
//   make acceptance
//   ACCEPTANCE_BASE=http://localhost:3000 node --test acceptance/outside.test.mjs
//
// See browser.mjs for ACCEPTANCE_BROWSER.

import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { launch } from "./browser.mjs";

const HOST = "outside.kominick.com";
const LOCAL = process.env.ACCEPTANCE_BASE;
const PHONE = { width: 390, height: 844, isMobile: true, hasTouch: true };

let browser;
let close;
let server;
let base = `https://${HOST}`;

/** The page is picked by hostname, so a local server is asked for it by name. */
function byName(req, res) {
  const headers = { ...req.headers, host: HOST };
  const asked = http
    .get(new URL(req.url, LOCAL), { headers }, (answer) => {
      res.writeHead(answer.statusCode, answer.headers);
      answer.pipe(res);
    })
    .on("error", () => res.writeHead(502).end());
  // an answer that nobody reads would keep the tests from ending
  res.on("close", () => asked.destroy());
}

before(async () => {
  if (LOCAL) {
    server = http.createServer(byName);
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    base = `http://127.0.0.1:${server.address().port}`;
  }
  ({ browser, close } = await launch());
});

after(async () => {
  await close?.();
  server?.close();
  server?.closeAllConnections();
});

/**
 * Open the page in a browser that says it is at `position`, that fails to with
 * an error `code`, or that can't say at all.
 */
async function open(t, { position, code }) {
  const context = await browser.createBrowserContext();
  t.after(() => context.close());
  const page = await context.newPage();
  await page.setViewport(PHONE);
  await page.evaluateOnNewDocument(
    (position, code) => {
      const geolocation = {
        getCurrentPosition: (found, failed) =>
          setTimeout(() => (position ? found({ coords: position }) : failed({ code })), 10),
      };
      Object.defineProperty(navigator, "geolocation", { value: position || code ? geolocation : undefined });
    },
    position,
    code,
  );
  await page.goto(`${base}/`, { waitUntil: "load" });
  return page;
}

const place = (page) => page.$eval("h1", (h) => h.textContent);
const shown = (page) => page.$eval("#locate", (b) => b.getClientRects().length > 0);
const said = (page) => page.$eval("#located", (p) => p.textContent);

test("outside shows the weather where the visitor is, and goes back to Charlestown", async (t) => {
  const page = await open(t, { position: { latitude: 39.739235, longitude: -104.99025 } });
  assert.match(await place(page), /, RI$/);
  assert.ok(await shown(page));

  await Promise.all([page.waitForNavigation(), page.click("#locate")]);
  const there = new URL(page.url());
  assert.equal(there.pathname + there.search, "/?at=39.74,-104.99", "only the rounded spot is sent");
  assert.match(await place(page), /, CO$/);
  assert.ok(await page.$(".week"), "the week is listed");

  await Promise.all([page.waitForNavigation(), page.click(".elsewhere a")]);
  assert.equal(new URL(page.url()).search, "");
  assert.match(await place(page), /, RI$/);
});

test("outside is ready to be asked again after coming back to it", async (t) => {
  const page = await open(t, { position: { latitude: 39.739235, longitude: -104.99025 } });
  // a page brought back from memory doesn't load, so page.goBack() would wait
  // for nothing
  const at = (search) =>
    page.waitForFunction((s) => location.search === s && document.readyState === "complete", {}, search);
  await page.click("#locate");
  await at("?at=39.74,-104.99");
  await page.evaluate(() => setTimeout(() => history.back()));
  await at("");
  assert.equal(await said(page), "");
  await page.click("#locate");
  await at("?at=39.74,-104.99");
  assert.match(await place(page), /, CO$/);
});

test("outside says why it can't use a location", async (t) => {
  const reasons = [
    [1, /didn't allow it/],
    [2, /couldn't be found/],
    [3, /couldn't be found/],
  ];
  for (const [code, reason] of reasons) {
    const page = await open(t, { code });
    await page.click("#locate");
    await page.waitForFunction(() => !/^(Finding.*)?$/.test(document.getElementById("located").textContent));
    assert.match(await said(page), reason);
    assert.equal(new URL(page.url()).search, "");
    assert.match(await place(page), /, RI$/);
    const wide = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
    assert.ok(wide <= 0, `${wide}px wider than the screen`);
  }
});

test("outside lists a day hour by hour when it is opened", async (t) => {
  const page = await open(t, {});
  await page.setViewport({ ...PHONE, width: 320 });
  const second = ".week > li:nth-child(2)";
  const tables = () => page.$$eval(`${second} .hours`, (all) => all.filter((t) => t.checkVisibility()).length);
  assert.equal(await tables(), 0, "it starts closed");
  await page.click(`${second} summary`);
  assert.equal(await tables(), 2, "the day's and the night's");

  const text = (selector) => page.$$eval(`${second} ${selector}`, (all) => all.map((c) => c.textContent));
  const heads = ["Hour", "Temp", "Wind mph", "Precip", "Humidity", "Clouds"];
  assert.deepEqual(await text(".hours thead th"), [...heads, ...heads]);
  const rows = await page.$$eval(`${second} .hours tbody tr`, (all) =>
    all.map((r) => [...r.cells].map((c) => c.textContent).join("|")),
  );
  // an hour more or less when the clocks change
  assert.ok(Math.abs(rows.length - 24) <= 1, `${rows.length} hours`);
  for (const row of rows) {
    assert.match(row, /^\d+ [AP]M\|-?\d+°\|(Calm|[NESW]{1,3} \d+)\|\d+%\|\d+%\|\d+%$/);
  }
  const wide = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
  assert.ok(wide <= 0, `${wide}px wider than the screen`);
});

/** The radar's title, with plain spaces, once its picture is the one shown. */
const radar = (page, like) =>
  page
    .waitForFunction(
      (like) => {
        const title = document.querySelector("#radar h2").textContent.replace(/\s/g, " ");
        return !document.querySelector("#radar .busy") && new RegExp(like).test(title) && title;
      },
      {},
      like,
    )
    .then((title) => title.jsonValue());
const toRadar = (page) => page.$eval("#radar", (r) => r.scrollIntoView());
const slideTo = (page, to) =>
  page.$eval(
    "#radar input",
    (slider, to) => {
      slider.value = to;
      slider.dispatchEvent(new Event("input"));
    },
    to,
  );

test("outside plays the radar from the last hour into the forecast", async (t) => {
  const page = await open(t, {});
  await page.setViewport({ ...PHONE, width: 320 });
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  const asked = [];
  page.on("request", (r) => asked.push(r.url()));
  await toRadar(page);
  const time = "\\w{3} \\d+:\\d\\d [AP]M$";
  const now = await radar(page, `^Radar at ${time}`);
  const colors = await page.$eval("#radar canvas", (c) => {
    const { data } = c.getContext("2d").getImageData(0, 0, c.width, c.height);
    return new Set(new Uint32Array(data.buffer)).size;
  });
  assert.ok(colors > 2, "the map is drawn");

  await page.click("#radar .play");
  assert.equal(await page.$eval("#radar .play", (b) => b.textContent), "Pause");
  const ahead = await radar(page, `^Forecast for ${time}`);
  await page.click("#radar .play");
  assert.equal(await page.$eval("#radar .play", (b) => b.textContent), "Play");

  await slideTo(page, 0);
  const first = await radar(page, "^Radar at");
  assert.equal(new Set([now, ahead, first]).size, 3, `${now}, ${ahead}, ${first}`);

  await page.click("#radar .zoom button");
  await radar(page, "^Radar at");
  const tiles = asked.filter((url) => url.endsWith(".png"));
  assert.ok(tiles.every((url) => url.startsWith(`${base}/outside/radar/`)), "the tiles are this site's");
  const zooms = new Set(tiles.map((url) => url.split("/").at(-3)));
  assert.deepEqual([...zooms], ["6", "7"]);
  assert.equal(await page.$eval("#radar .trouble", (p) => p.textContent), "");
  const wide = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
  assert.ok(wide <= 0, `${wide}px wider than the screen`);
  assert.deepEqual(errors, []);
});

test("outside says when there is no radar", async (t) => {
  const page = await open(t, {});
  const answer = (frames) =>
    page.evaluateOnNewDocument((frames) => {
      const { fetch } = window;
      window.fetch = (url) =>
        url === "/outside/radar" ? Promise.resolve(Response.json({ frames }, { status: frames.length ? 200 : 502 })) : fetch(url);
    }, frames);
  const controls = () => page.$eval("#radar .times", (c) => c.checkVisibility());

  await answer([]);
  await page.reload({ waitUntil: "load" });
  await toRadar(page);
  await radar(page, "^No radar right now$");
  assert.equal(await controls(), false);

  // a list whose pictures aren't there
  const at = (minutes) => new Date(Date.now() + minutes * 60 * 1000).toISOString();
  const tiles = "/outside/radar/seen-202001010000";
  await answer([
    { time: at(-15), forecast: false, tiles },
    { time: at(0), forecast: false, tiles: `${tiles}x` },
  ]);
  await page.reload({ waitUntil: "load" });
  await toRadar(page);
  await radar(page, "^Radar at");
  assert.match(await page.$eval("#radar .trouble", (p) => p.textContent), /couldn't be loaded/);
  assert.equal(await controls(), true);
});

test("outside loads again when it is installed and come back to after an hour", async (t) => {
  /** Whether coming back `minutes` later loads the page again. */
  const loadsAgain = async (minutes, installed) => {
    const page = await open(t, {});
    await page.evaluate(
      (minutes, installed) => {
        const { matchMedia } = window;
        window.matchMedia = (query) => (query.includes("display-mode") ? { matches: installed } : matchMedia(query));
        const later = Date.now() + minutes * 60 * 1000;
        Date.now = () => later;
        window.before = true;
        setTimeout(() => document.dispatchEvent(new Event("visibilitychange")));
      },
      minutes,
      installed,
    );
    return page.waitForFunction(() => !window.before && document.readyState === "complete", { timeout: 5000 }).then(
      () => true,
      (e) => {
        if (e.name !== "TimeoutError") throw e;
        return false;
      },
    );
  };
  assert.equal(await loadsAgain(61, true), true);
  assert.equal(await loadsAgain(59, true), false, "it is not an hour old");
  assert.equal(await loadsAgain(61, false), false, "a browser has its own button");
});

test("outside doesn't offer what the browser can't do", async (t) => {
  const page = await open(t, {});
  assert.equal(await shown(page), false);
  assert.ok(await page.$(".week"));
});
