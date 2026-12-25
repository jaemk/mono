// Post-deploy browser checks for the weather page: "Use my location", and a
// day's hours. The browser's own location is a stand-in; the forecasts are
// weather.gov's.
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
  http
    .get(new URL(req.url, LOCAL), { headers }, (answer) => {
      res.writeHead(answer.statusCode, answer.headers);
      answer.pipe(res);
    })
    .on("error", () => res.writeHead(502).end());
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

test("outside doesn't offer what the browser can't do", async (t) => {
  const page = await open(t, {});
  assert.equal(await shown(page), false);
  assert.ok(await page.$(".week"));
});
