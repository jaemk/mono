// Post-deploy browser checks for the santa-run page: the live page is driven
// in a headless chrome or firefox (puppeteer-core, `npm ci` in acceptance/).
// The routing services the page calls in live mode (Overpass, Photon, OSRM)
// are always stubbed, so a run never loads them; only the basemap test lets
// a few real tiles through.
//
//   make acceptance
//   ACCEPTANCE_BASE=http://localhost:3000 node --test acceptance/santa-run.test.mjs
//
// See browser.mjs for ACCEPTANCE_BROWSER.

import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { launch } from "./browser.mjs";

const BASE = (process.env.ACCEPTANCE_BASE || "https://kominick.com").replace(/\/$/, "");
const PAGE = `${BASE}/santa-run/2026`;
const TIMEOUT_MS = 60000;
const RUNS = [1, 2, 3, 4, 5];
const CORS = { "access-control-allow-origin": "*" };
const TILES = /tile\.openstreetmap\.org|nationalmap\.gov/;
const SEARCH = "https://nominatim.openstreetmap.org/search";

let browser;
let close;

before(async () => {
  ({ browser, close } = await launch());
});

after(() => close?.());

// A deterministic stand-in for a geocoded point near Charlestown
function fakePoint(q) {
  let h = 0;
  for (const ch of q) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return [-71.72 + (((h >>> 10) % 1000) / 1000) * 0.12, 41.37 + ((h % 1000) / 1000) * 0.08];
}

/**
 * Answer the page's outside requests. Overpass is always busy, so live mode
 * places turns through Photon (`photon`: "found" geocodes every street, "empty"
 * finds none) and OSRM draws straight lines between them.
 */
function stub(req, { photon = "found", routes = true, tiles = false }) {
  const url = req.url();
  if (!routes && url.startsWith(`${PAGE}/routes.json`)) return req.respond({ status: 404, body: "" });
  if (url.includes("/api/interpreter")) return req.respond({ headers: CORS, status: 504, body: "busy" });
  if (url.includes("photon.komoot.io")) {
    const q = new URL(url).searchParams.get("q") || "";
    const features = photon === "found" ? [{ geometry: { coordinates: fakePoint(q) } }] : [];
    return req.respond({ headers: CORS, status: 200, contentType: "application/json", body: JSON.stringify({ features }) });
  }
  if (url.includes("/route/v1/driving/")) {
    const coords = new URL(url).pathname.split("/driving/")[1].split(";").map((p) => p.split(",").map(Number));
    const body = { code: "Ok", routes: [{ geometry: { coordinates: coords } }], waypoints: coords.map(() => ({ distance: 1 })) };
    return req.respond({ headers: CORS, status: 200, contentType: "application/json", body: JSON.stringify(body) });
  }
  if (url.startsWith(SEARCH)) {
    const body = [{ lat: "41.41", lon: "-71.66", display_name: "12, Coral Drive, Charlestown, Rhode Island" }];
    return req.respond({ headers: CORS, status: 200, contentType: "application/json", body: JSON.stringify(body) });
  }
  if (!tiles && TILES.test(url)) return req.respond({ status: 404, body: "" });
  return req.continue();
}

/**
 * Open the page in a fresh context (no route cache) and wait for its routes.
 * `tiles` has the answer to each map tile it asked for, from the start on.
 */
async function open(t, opts = {}) {
  const context = await browser.createBrowserContext();
  t.after(() => context.close());
  const page = await context.newPage();
  await page.setViewport(opts.viewport || { width: 1200, height: 900 });
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  const tiles = [];
  page.on("response", (r) => {
    if (TILES.test(r.url())) tiles.push({ status: r.status(), url: r.url() });
  });
  await page.setRequestInterception(true);
  page.on("request", (r) => stub(r, opts).catch(() => {}));
  await page.goto(`${PAGE}${opts.query || ""}`, { waitUntil: "load" });
  await settled(page);
  return { page, errors, tiles };
}

/** Wait until no run is still loading. */
function settled(page) {
  return page.waitForFunction(
    () => !state.isLoadingRoutes && RUN_SPECS.every((r) => state.runStatus[r.id] && state.runStatus[r.id].status !== "loading"),
    { timeout: TIMEOUT_MS },
  );
}

const ui = (page) =>
  page.evaluate(() => {
    const text = (id) => document.getElementById(id).textContent.trim();
    const hidden = (id) => document.getElementById(id).classList.contains("hidden");
    return {
      search: location.search,
      status: text("cacheStatusText"),
      total: text("totalMileageBadge"),
      pill: hidden("loadingOverlay") ? null : `${text("loadingText")} | ${text("loadingRetryText")}`,
      liveLabel: text("btnRefreshLabel"),
      useSavedShown: !hidden("btnSavedRoutes"),
      runs: Object.fromEntries(RUN_SPECS.map((r) => [r.id, (state.runStatus[r.id] || {}).status])),
      badges: Object.fromEntries(
        RUN_SPECS.map((r) => [r.id, hidden(`runLoadingBadge_${r.id}`) ? "" : text(`runLoadingBadge_${r.id}`)]),
      ),
      drawn: RUN_SPECS.filter((r) => state.routeLayers[r.id] && state.map.hasLayer(state.routeLayers[r.id].group)).map(
        (r) => r.id,
      ),
      attribution: document.querySelector(".leaflet-control-attribution").textContent,
    };
  });

const everyRun = (value) => Object.fromEntries(RUNS.map((id) => [id, value]));

test("santa-run draws the reviewed routes by default and credits OpenStreetMap", async (t) => {
  const { page, errors } = await open(t);
  const reviewed = await (await fetch(`${PAGE}/routes.json`)).json();
  const got = await ui(page);
  assert.equal(got.search, "");
  assert.equal(got.status, "Reviewed routes");
  assert.deepEqual(got.runs, everyRun("ok"));
  assert.deepEqual(got.badges, everyRun(""));
  assert.deepEqual(got.drawn, RUNS);
  assert.equal(got.pill, null);
  assert.match(got.total, /^\d+\.\d mi total$/);
  // the page draws exactly the checked in routes
  const lengths = await page.evaluate(() => Object.fromEntries(RUN_SPECS.map((r) => [r.id, state.routeCoords[r.id].length])));
  for (const id of RUNS) assert.equal(lengths[id], reviewed.routes[id].coords.length, `run ${id} points`);
  assert.equal(got.liveLabel, "Reload map data");
  assert.equal(got.useSavedShown, false);
  // the route source controls sit below the run list, and say they do not track Santa
  const source = await page.evaluate(() => {
    const btn = document.getElementById("btnRefreshRoutes");
    const list = document.getElementById("runsContainer");
    return {
      belowList: !!(list.compareDocumentPosition(btn) & Node.DOCUMENT_POSITION_FOLLOWING),
      title: btn.title,
    };
  });
  assert.equal(source.belowList, true);
  assert.match(source.title, /does not show where Santa is/);
  // the header names the department without a run count
  const subtitle = await page.$eval("aside h1", (h) => h.closest(".min-w-0").querySelector("p").textContent.trim());
  assert.equal(subtitle, "Charlestown-Richmond Fire Dept.");
  // the event's date shows in the header, the collapsed-panel button, and share previews
  const when = await page.evaluate(() => ({
    header: document.getElementById("eventWhen").textContent.trim(),
    datetime: document.querySelector("#eventWhen time").getAttribute("datetime"),
    collapsed: document.getElementById("eventWhenCollapsed").textContent.trim(),
    title: document.title,
    og: document.querySelector('meta[property="og:description"]').content,
  }));
  assert.equal(when.header, "Held Saturday, December 19, 2026");
  assert.equal(when.datetime, "2026-12-19");
  assert.equal(when.collapsed, "Dec 19, 2026");
  assert.match(when.title, /Route Map 2026/);
  assert.match(when.og, /held Saturday, December 19, 2026\./);
  // the header has room for its lines, and the run controls sit on one row
  const fits = await page.evaluate(() => ({
    cut: [...document.querySelectorAll("#panelHeader .truncate")].filter((e) => e.scrollWidth > e.clientWidth).map((e) => e.textContent.trim()),
    sameRow: document.getElementById("btnShowAll").offsetTop === document.getElementById("btnShowNone").offsetTop,
  }));
  assert.deepEqual(fits, { cut: [], sameRow: true });
  // the moving truck marker carries Santa on the truck
  const truck = await page.evaluate(() => {
    openScrubberForRun(1);
    updateScrubberPosition(0.5, false);
    const pin = document.querySelector(".santa-truck-pin");
    return pin && [pin.querySelector(".truck")?.textContent, pin.querySelector(".santa")?.textContent];
  });
  assert.deepEqual(truck, ["\u{1F692}", "\u{1F385}"]);
  // SANTA-8: the map and the footer credit OpenStreetMap contributors
  assert.match(got.attribution, /OpenStreetMap contributors/);
  const footer = await page.$eval('aside a[href="https://www.openstreetmap.org/copyright"]', (a) => a.closest("span").textContent);
  assert.match(footer, /Map data .* OpenStreetMap contributors/);
  assert.deepEqual(errors, []);
});

test("santa-run phone drawer toggles between peek and fully open", async (t) => {
  const { page, errors } = await open(t, { viewport: { width: 390, height: 844, isMobile: true, hasTouch: true } });
  const sheet = () =>
    page.evaluate(() => {
      const panel = document.getElementById("panel");
      return {
        state: state.sheetState,
        classes: ["sheet-peek", "sheet-half", "sheet-full"].filter((c) => panel.classList.contains(c)),
        expanded: document.getElementById("btnMobileToggle").getAttribute("aria-expanded"),
      };
    });
  const settle = () => new Promise((r) => setTimeout(r, 400));
  assert.deepEqual(await sheet(), { state: "peek", classes: ["sheet-peek"], expanded: "false" });
  for (const id of ["#sheetHandle", "#btnMobileToggle"]) {
    await page.click(id);
    await settle();
    assert.deepEqual(await sheet(), { state: "full", classes: ["sheet-full"], expanded: "true" }, `${id} opens`);
    const top = await page.$eval("#panel", (p) => p.getBoundingClientRect().top);
    const height = await page.$eval("#panel", (p) => p.getBoundingClientRect().height);
    assert.ok(top <= 844 - height + 1, `${id} opens the drawer fully (top ${top})`);
    await page.click(id);
    await settle();
    assert.deepEqual(await sheet(), { state: "peek", classes: ["sheet-peek"], expanded: "false" }, `${id} closes`);
  }
  assert.deepEqual(errors, []);
});

test("santa-run phone drawer opens and closes by dragging its handle or header", async (t) => {
  const { page, errors } = await open(t, { viewport: { width: 390, height: 844, isMobile: true, hasTouch: true } });
  const settle = () => new Promise((r) => setTimeout(r, 400));
  const center = (sel) =>
    page.$eval(sel, (el) => {
      const r = el.getBoundingClientRect();
      // the header's left edge, clear of its buttons
      return { x: el.id === "panelHeader" ? r.left + 20 : r.left + r.width / 2, y: r.top + r.height / 2 };
    });
  const drag = async (sel, dy) => {
    const { x, y } = await center(sel);
    await page.mouse.move(x, y);
    await page.mouse.down();
    for (let i = 1; i <= 8; i++) await page.mouse.move(x, y + (dy * i) / 8);
    await page.mouse.up();
    await settle();
    return page.evaluate(() => ({
      state: state.sheetState,
      inline: document.getElementById("panel").style.transform,
    }));
  };
  for (const sel of ["#sheetHandle", "#panelHeader"]) {
    assert.deepEqual(await drag(sel, -300), { state: "full", inline: "" }, `${sel} drags open`);
    assert.deepEqual(await drag(sel, 300), { state: "peek", inline: "" }, `${sel} drags closed`);
  }
  // a short drag snaps back to where it started
  assert.deepEqual(await drag("#sheetHandle", -20), { state: "peek", inline: "" });
  assert.deepEqual(errors, []);
});

test("santa-run lists runs nearest first once a location is set, and marks the closest", async (t) => {
  const { page, errors } = await open(t);
  const list = () =>
    page.evaluate(() => {
      const cards = [...document.querySelectorAll("#runsContainer [data-run-card]")];
      const shown = (id) => !document.getElementById(id).classList.contains("hidden");
      return {
        order: cards.map((c) => Number(c.dataset.runCard)),
        closest: RUN_SPECS.filter((r) => shown(`runClosestBadge_${r.id}`)).map((r) => r.id),
        distances: RUN_SPECS.filter((r) => shown(`runDistance_${r.id}`)).length,
        card: shown("addressResultCard") ? document.getElementById("resultRunBadge").textContent.trim() : null,
      };
    });
  assert.deepEqual(await list(), { order: RUNS, closest: [], distances: 0, card: null });
  // a point on run 3's route
  await page.evaluate(() => {
    const coords = state.routeCoords[3];
    const [lat, lon] = coords[Math.floor(coords.length / 2)];
    placeUserPin(lat, lon, "On run 3");
  });
  const got = await list();
  assert.equal(got.order[0], 3);
  assert.deepEqual([...got.order].sort(), RUNS);
  assert.deepEqual(got.closest, [3]);
  assert.equal(got.distances, RUNS.length);
  assert.equal(got.card, "Run 3");
  const labels = await page.evaluate(() => ({
    heading: document.querySelector("#addressResultCard .uppercase").textContent.trim(),
    button: document.getElementById("btnFocusClosest").textContent.trim(),
    distance: document.getElementById("runDistance_3").textContent.trim(),
  }));
  assert.deepEqual(labels, { heading: "Your closest Santa Run", button: "Show route", distance: "Right on this route!" });
  // clearing the location restores the run-number order
  await page.click("#btnClearPin");
  assert.deepEqual(await list(), { order: RUNS, closest: [], distances: 0, card: null });
  assert.deepEqual(errors, []);
});

test("santa-run looks up an address in southern Rhode Island, and its markers have names", async (t) => {
  const { page, errors } = await open(t);
  const asked = [];
  page.on("request", (r) => {
    if (r.url().startsWith(SEARCH)) asked.push(new URL(r.url()).searchParams);
  });
  for (const [typed, sent] of [
    ["12 Coral Drive", "12 Coral Drive, Charlestown, RI"],
    ["12 Coral Dr, Charlestown", "12 Coral Dr, Charlestown"],
    ["12 Coral Dr RI", "12 Coral Dr RI"],
  ]) {
    await page.evaluate((text) => searchAddressOrStreet(text), typed);
    assert.equal(asked.at(-1)?.get("q"), sent);
    assert.equal(asked.at(-1).get("bounded"), "1");
    assert.equal(asked.at(-1).get("viewbox"), "-71.9,41.6,-71.35,41.3");
  }
  assert.equal(await page.$eval("#resultAddressLabel", (l) => l.textContent), "12, Coral Drive");
  const markers = await page.$$eval(".leaflet-marker-icon[role='button']", (all) => all.map((m) => m.title));
  assert.equal(markers.length, 3, `${markers}`);
  assert.ok(markers.every(Boolean) && markers.includes("Your location"), `${markers}`);
  assert.deepEqual(errors, []);
});

test("santa-run route player uses plain wording", async (t) => {
  const { page, errors } = await open(t);
  await page.click('button[data-run-focus="2"]');
  const got = await page.evaluate(() => ({
    title: document.getElementById("scrubberTitle").textContent.trim(),
    hint: document.getElementById("routePlayerHint").textContent.trim(),
    close: document.getElementById("btnCloseScrubber").textContent.trim(),
    slider: document.getElementById("scrubberRange").getAttribute("aria-label"),
    panel: document.getElementById("panel").innerText,
  }));
  assert.equal(got.title, "Run 2 route");
  assert.equal(got.hint, "Press Play, or drag the slider, to move Santa along the route.");
  assert.equal(got.close, "Show all runs");
  assert.equal(got.slider, "Move Santa along the route");
  assert.doesNotMatch(got.panel, /scrub|focus/i);
  assert.deepEqual(errors, []);
});

test("santa-run plays every selected run back to back from the header button", async (t) => {
  const { page, errors } = await open(t);
  const player = () =>
    page.evaluate(() => ({
      run: state.scrubber.runId,
      playing: state.scrubber.playing,
      button: document.getElementById("playAllLabel").textContent.trim(),
      pressed: document.getElementById("btnPlayAll").getAttribute("aria-pressed"),
    }));
  // jump to the end of the current run so the next one starts
  const finishRun = async (next) => {
    await page.evaluate(() => {
      state.scrubber.progress = 0.9999;
    });
    await page.waitForFunction((id) => state.scrubber.runId === id, { timeout: TIMEOUT_MS }, next);
  };
  // the button sits just left of Share
  const nextToShare = await page.$eval("#btnPlayAll", (b) => b.nextElementSibling.id);
  assert.equal(nextToShare, "btnCopyShare");
  assert.deepEqual(await player(), { run: null, playing: false, button: "Play", pressed: "false" });
  // only checked runs play, in list order
  await page.click("#runCheck_2");
  await page.click("#runCheck_4");
  await page.click("#btnPlayAll");
  assert.deepEqual(await player(), { run: 1, playing: true, button: "Pause", pressed: "true" });
  // pause and resume keep the place in the tour
  await page.click("#btnPlayAll");
  assert.deepEqual(await player(), { run: 1, playing: false, button: "Play", pressed: "false" });
  await page.click("#btnPlayAll");
  assert.deepEqual(await player(), { run: 1, playing: true, button: "Pause", pressed: "true" });
  await finishRun(3);
  assert.deepEqual(await player(), { run: 3, playing: true, button: "Pause", pressed: "true" });
  await finishRun(5);
  // after the last run the map goes back to showing all runs
  await finishRun(null);
  assert.deepEqual(await player(), { run: null, playing: false, button: "Play", pressed: "false" });
  // picking another run by hand ends the tour
  await page.click("#btnPlayAll");
  await page.click('button[data-run-focus="5"]');
  assert.deepEqual(await player(), { run: 5, playing: false, button: "Play", pressed: "false" });
  assert.equal(await page.evaluate(() => state.tour.queue.length), 0);
  assert.deepEqual(errors, []);
});

test("santa-run collapses an expanded run from its header, None, and its checkbox", async (t) => {
  const { page } = await open(t);
  const expanded = () =>
    page.evaluate(() => ({ steps: !document.getElementById("runSteps_2").classList.contains("hidden"), focused: state.focusedRunId }));
  const header = 'button[data-run-focus="2"]';
  await page.click(header);
  assert.deepEqual(await expanded(), { steps: true, focused: 2 });
  await page.click(header);
  assert.deepEqual(await expanded(), { steps: false, focused: null });
  await page.click(header);
  await page.click("#btnShowNone");
  assert.deepEqual(await expanded(), { steps: false, focused: null });
  await page.click("#btnShowAll");
  await page.click(header);
  await page.click("#runCheck_2");
  assert.deepEqual(await expanded(), { steps: false, focused: null });
});

test("santa-run keeps checked runs in full color while one is expanded, and dims unchecked runs", async (t) => {
  const { page } = await open(t);
  const styles = () =>
    page.evaluate(() =>
      Object.fromEntries(
        RUN_SPECS.map((r) => {
          const layer = state.routeLayers[r.id];
          return [r.id, { opacity: layer.line.options.opacity, weight: layer.line.options.weight, drawn: state.map.hasLayer(layer.group) }];
        }),
      ),
    );
  const full = { opacity: 0.95, weight: 5, drawn: true };
  const focused = { opacity: 0.95, weight: 5.8, drawn: true };
  const dimmed = { opacity: 0.3, weight: 5, drawn: true };

  await page.click('button[data-run-focus="2"]');
  assert.deepEqual(await styles(), { 1: full, 2: focused, 3: full, 4: full, 5: full });
  await page.click("#runCheck_1");
  await page.click("#runCheck_3");
  assert.deepEqual(await styles(), { 1: dimmed, 2: focused, 3: dimmed, 4: full, 5: full });
  // the expanded run is drawn on top of the others
  const top = await page.evaluate(() => {
    // routes draw on one canvas, in the order of its draw list
    const order = [];
    for (let o = state.canvasRenderer._drawFirst; o; o = o.next) order.push(o.layer);
    const at = (id) => order.indexOf(state.routeLayers[id].line);
    return Object.fromEntries(RUN_SPECS.map((r) => [r.id, at(r.id)]));
  });
  assert.ok(RUNS.every((id) => id === 2 || top[id] < top[2]), `the expanded run should be drawn over the others: ${JSON.stringify(top)}`);
  await page.click("#btnShowNone");
  assert.deepEqual(await styles(), everyRun(dimmed));
});

test("santa-run basemaps load OpenStreetMap and USGS tiles with their credits", async (t) => {
  const { page, tiles } = await open(t, { tiles: true });
  const buttons = await page.$$eval("button[data-basemap]", (bs) => bs.map((b) => b.dataset.basemap));
  assert.deepEqual(buttons, ["streets", "satellite"]);
  for (const [key, host, credit] of [
    ["satellite", "basemap.nationalmap.gov", /USGS The National Map/],
    ["streets", "tile.openstreetmap.org", /OpenStreetMap contributors/],
  ]) {
    await page.click(`button[data-basemap="${key}"]`);
    await page.waitForFunction(
      (h) => [...document.querySelectorAll(".leaflet-tile-loaded")].some((img) => img.src.includes(h)),
      { timeout: TIMEOUT_MS },
      host,
    );
    // the page opens with the street map, so the browser has those tiles by now
    // and may only ask whether they are still good (304)
    const got = tiles.filter((s) => s.url.includes(host));
    assert.ok(got.some((s) => s.status === 200), `${key}: no tiles from ${host}`);
    assert.deepEqual(got.filter((s) => ![200, 304].includes(s.status)), [], `${key}: tiles that failed`);
    assert.match((await ui(page)).attribution, credit, `${key} credit`);
  }
  // the imagery is scaled up past its native zoom 16 instead of going blank
  const zoom = await page.evaluate(() => {
    document.querySelector('button[data-basemap="satellite"]').click();
    state.map.setView([41.4515, -71.6703], 18, { animate: false });
    return state.map.getZoom();
  });
  assert.equal(zoom, 18);
  await page.waitForFunction(
    () => [...document.querySelectorAll(".leaflet-tile-loaded")].some((img) => /\/tile\/16\//.test(img.src)),
    { timeout: TIMEOUT_MS },
  );
});

test("santa-run loads live routes on request and goes back to the saved ones", async (t) => {
  const { page } = await open(t);
  await page.click("#btnRefreshRoutes");
  await page.waitForFunction(() => location.search === "?source=live", { timeout: TIMEOUT_MS });
  await settled(page);
  // turns are placed by street name with straight legs, so every run is approximate
  let got = await ui(page);
  assert.equal(got.search, "?source=live");
  assert.equal(got.liveLabel, "Reload map data");
  assert.equal(got.useSavedShown, true);
  assert.deepEqual(got.runs, everyRun("approx"));
  assert.deepEqual(got.badges, everyRun("Approximate"));
  assert.deepEqual(got.drawn, RUNS);
  assert.equal(got.status, "Run 1, Run 2, Run 3, Run 4, Run 5 approximate · tap Retry");
  assert.equal(got.pill, "5 of 5 runs loaded | Run 1, Run 2, Run 3, Run 4, Run 5 approximate.");
  const reason = await page.$eval("#runLoadingBadge_1", (b) => b.title);
  assert.match(reason, /road data unavailable, turns placed by street name/);
  // only clean loads are cached
  assert.equal(await page.evaluate(() => localStorage.getItem(CACHE_KEY)), null);

  await page.click("#btnSavedRoutes");
  await page.waitForFunction(() => document.getElementById("cacheStatusText").textContent === "Reviewed routes", {
    timeout: TIMEOUT_MS,
  });
  got = await ui(page);
  assert.equal(got.search, "");
  assert.equal(got.liveLabel, "Reload map data");
  assert.equal(got.useSavedShown, false);
  assert.deepEqual(got.runs, everyRun("ok"));
  assert.deepEqual(got.badges, everyRun(""));
});

// with no geocodes, runs 1-4 place no turns; run 5 still draws from its
// fixed waypoints
test("santa-run routes live when the saved routes are missing, and names the runs that failed", async (t) => {
  const { page } = await open(t, { routes: false, photon: "empty" });
  const got = await ui(page);
  assert.equal(got.search, "");
  assert.deepEqual(got.runs, { ...everyRun("failed"), 5: "approx" });
  assert.deepEqual(got.badges, { ...everyRun("Failed"), 5: "Approximate" });
  assert.deepEqual(got.drawn, [5]);
  assert.equal(got.status, "Saved routes unavailable · Run 1, Run 2, Run 3, Run 4 failed; Run 5 approximate · tap Retry");
  assert.equal(got.pill, "1 of 5 runs loaded | Run 1, Run 2, Run 3, Run 4 failed; Run 5 approximate.");
  const meta = await page.$eval("#runMeta_1", (m) => m.textContent);
  assert.equal(meta, "Could not load: no turns could be placed on the map");
});
