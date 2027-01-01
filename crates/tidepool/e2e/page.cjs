// Uses the page in a browser. See bin/tidepool-e2e.sh.

const assert = require("node:assert/strict");
const { readFile } = require("node:fs/promises");
const { createServer } = require("node:http");
const { extname, join } = require("node:path");
const { after, before, test } = require("node:test");
const { chromium } = require("playwright-core");

const WEB = join(__dirname, "../../../static/tidepool");
const TYPES = {
  ".html": "text/html",
  ".js": "text/javascript",
  ".css": "text/css",
  ".wasm": "application/wasm",
  ".woff2": "font/woff2",
};
const NOW = Date.parse("2026-12-27T14:00:20Z");
/** In the second chapter, which starts at `CHAPTER` in the pond. */
const LATER = Date.parse("2027-01-12T14:00:20Z");
const CHAPTER = Date.parse("2027-01-08T02:33Z") / 1000;
const HOUR = 3600;

const readings = (now) =>
  Array.from({ length: 40 }, (_, i) => {
    const from = Math.floor(now / 1000 / HOUR) * HOUR - (39 - i) * HOUR;
    const at = { weatherAt: from - 1620, waterAt: from - 720, seaAt: from - 720 };
    return { from, needs: 1, ...at, sky: "Clear", cloud: 0, air: -11, wind: 112, windFrom: 45, water: 89, surge: 50 };
  });

/** What is different about each place. The open coasts have waves too. */
const THERE = {
  quonnie: {},
  monterey: { needs: 2, air: 128, water: 151, waves: 210, wavesFrom: 296 },
  oahu: { needs: 3, air: 242, water: 239, waves: 210, wavesFrom: 68 },
  "bar-harbor": { needs: 4, air: -62, water: 51, sky: "Snow", cloud: 100, waves: 210, wavesFrom: 117 },
  // Its own buoy is silent.
  porthleven: { needs: 8, air: 93, water: 111, waves: 210, wavesFrom: 242, waterStation: "75", wavesStation: "75" },
};
const checkpoint = (from, how = "carried") => ({ from, simulation: 3, needs: 6, how });
/** An answer of api/pool from before any state was saved, with two changes of the simulation. */
const first = (place) => ({
  base: null,
  // The pool in Porthleven came later than those, and has had none.
  checkpoints: place === "porthleven" ? [] : [
    { ...checkpoint(Date.parse("2026-12-18T10:17Z") / 1000), simulation: 2, needs: 5 },
    checkpoint(Date.parse("2026-12-20T10:17Z") / 1000),
  ],
  rules: [],
  readings: readings(NOW).map((row) => ({ ...row, wavesAt: row.from - 1500, ...THERE[place] })),
});
/** What the server says about a place: an answer, or the number of an error. */
let answer = first;
/** The paths that the page asked for. */
let asked = [];
/** The pond at `CHAPTER`. */
const STATE = join(__dirname, "../../tidepool-sim/tests/state-format-1.bin");

let server;
let browser;

before(async () => {
  server = createServer(async (request, response) => {
    const { pathname: path, searchParams } = new URL(request.url, "http://x");
    asked.push(request.url);
    if (path === "/api/pool") {
      const said = answer(searchParams.get("place"));
      if (typeof said === "number") return response.writeHead(said).end();
      response.writeHead(200, { "content-type": "application/json" });
      return response.end(JSON.stringify(said));
    }
    if (path.startsWith("/api/checkpoints/quonnie/")) return response.end(await readFile(STATE));
    const file = join(WEB, path.endsWith("/") ? `${path}index.html` : path);
    const body = await readFile(file).catch(() => null);
    response.writeHead(body ? 200 : 404, { "content-type": TYPES[extname(file)] ?? "text/plain" });
    response.end(body);
  });
  await new Promise((ready) => server.listen(0, "127.0.0.1", ready));
  browser = await chromium.launch({
    executablePath: process.env.CHROME || undefined,
    args: [`--use-angle=${process.env.ANGLE || "swiftshader"}`, "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist"],
  });
});

after(async () => {
  await browser?.close();
  server?.close();
});

/**
 * Opens the page, by default at NOW, with the chapter so far skipped, and hands it to `use`. What
 * `first` does in the page comes before its own scripts.
 */
async function visit([width, height], use, place = "", at = NOW, first = () => {}) {
  const context = await browser.newContext({
    viewport: { width, height },
    // The clock of the pond.
    timezoneId: "America/New_York",
    hasTouch: Math.min(width, height) < 600,
    reducedMotion: "reduce",
  });
  const page = await context.newPage();
  page.setDefaultTimeout(60_000);
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.addInitScript((ms) => {
    const real = Date.now.bind(Date);
    const shift = ms - real();
    Date.now = () => real() + shift;
    // Without a graphics card a frame takes most of a second, and nothing else would get a turn.
    const next = requestAnimationFrame.bind(window);
    window.requestAnimationFrame = (f) => setTimeout(() => next(f), 150);
    // On a busy machine an answer can take longer than the page waits for one, and it would ask again.
    AbortSignal.timeout = () => new AbortController().signal;
  }, at);
  await page.addInitScript(first);
  asked = [];
  try {
    await page.goto(`http://127.0.0.1:${server.address().port}/${place}`);
    await page.locator("#meet, #trouble").filter({ visible: true }).waitFor();
    await use(page);
    await page.screenshot({ path: join(process.env.OUT, `${place.replace("/", "-")}${width}x${height}.png`) });
    assert.deepEqual(errors, []);
  } finally {
    // A page that stays open goes on drawing, and slows down the tests after it.
    await context.close();
  }
}

/** The buttons that are shown, but cannot be pressed as they are off the screen or under a box. */
const buried = (page, within) =>
  page.evaluate(
    async (within) => {
      // The boxes make room for each other just before a frame is painted, so the second one has it.
      for (let i = 0; i < 2; i++) await new Promise((ready) => requestAnimationFrame(ready));
      return [...document.querySelectorAll(within)].flatMap((button) => {
        const box = button.getBoundingClientRect();
        if (!box.width || !box.height) return [];
        const hit = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2);
        return button.contains(hit)
          ? []
          : [`${button.id || button.textContent} under ${hit?.id || hit?.className || hit?.tagName}`];
      });
    },
    within,
  );

const BUTTONS = "header button, header a, #zoom button, footer button, #card .tour button";

for (const [place, sizes] of [
  ["", [[1280, 720], [1024, 768], [390, 844], [375, 600], [360, 640], [844, 390], [667, 375]]],
  ["monterey/", [[1280, 720], [390, 844], [360, 640], [667, 375]]],
  ["oahu/", [[1280, 720], [390, 844], [667, 375]]],
  // These have the longest names.
  ["bar-harbor/", [[1280, 720], [390, 844], [360, 640], [667, 375]]],
  ["porthleven/", [[1280, 720], [390, 844], [360, 640], [667, 375]]],
])
for (const size of sizes)
  test(`every button of /${place} can be pressed at ${size.join("x")}`, () =>
    visit(size, async (page) => {
      assert.deepEqual(await buried(page, BUTTONS), []);
      await page.locator("#meet").click();
      await page.locator("#card h2").waitFor();
      assert.deepEqual(await buried(page, BUTTONS), [], "with an animal chosen");
      await marked(page);
      await page.locator("#play").click();
      await page.locator("#pause").waitFor();
      assert.deepEqual(await buried(page, BUTTONS), [], "in a replay");
      const wide = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
      assert.ok(wide <= 0, `scrolls sideways by ${wide}`);
      const crowded = await page.evaluate(() => {
        const [title, next] = ["h1", "#open-log"].map((s) => document.querySelector(s));
        const words = document.createRange();
        words.selectNodeContents(title);
        const [a, b] = [words.getBoundingClientRect(), next.getBoundingClientRect()];
        return a.bottom > b.top && b.left - a.right < 5;
      });
      assert.ok(!crowded, "the title touches what is beside it");
      const indented = await page.evaluate(() => {
        const row = document.getElementById("elsewhere").getBoundingClientRect();
        const links = [...document.querySelectorAll("#elsewhere a")].map((a) => [a.textContent, a.getBoundingClientRect()]);
        // The first line starts with words that are no link.
        const starts = links.filter(([, box], i) => (i ? box.top > links[i - 1][1].top + 5 : box.top > row.top + 5));
        return starts.filter(([, box]) => Math.abs(box.left - row.left) > 1).map(([words]) => words);
      });
      assert.deepEqual(indented, [], "links that start a line further in than the others");
    }, place));

test("each pool leads to the others, and has its own clock and sources", () =>
  visit([1280, 720], async (page) => {
    // By the clock there, three hours behind the pond.
    await page.waitForFunction(() => /^December 27, 6:0\d.AM.PST$/.test(document.getElementById("when").textContent));
    await page.locator("#weather").click();
    const said = await page.locator("#conditions dl").innerText();
    for (const words of ["7 feet from the northwest", "Monterey Canyon buoy", "Monterey airport", "59"])
      assert.ok(said.includes(words), `${words} in ${said}`);
    await page.locator("#conditions .close").click();
    // Two hours behind that, and still in the night.
    await page.locator("#elsewhere a", { hasText: "Oahu" }).click();
    await page.waitForFunction(() => document.title === "Oahu tide pool");
    await page.locator("#meet").waitFor();
    await page.waitForFunction(() => /^December 27, 4:0\d.AM.HST$/.test(document.getElementById("when").textContent));
    await page.locator("#elsewhere a", { hasText: "Bar Harbor" }).click();
    await page.waitForFunction(() => document.title === "Bar Harbor tide pool");
    await page.locator("#meet").waitFor();
    await page.locator("#weather", { hasText: "Snow, 21" }).waitFor();
    // Five hours ahead of the pond, with the buoy that stands in.
    await page.locator("#elsewhere a", { hasText: "Porthleven" }).click();
    await page.waitForFunction(() => document.title === "Porthleven tide pool");
    await page.locator("#meet").waitFor();
    await page.waitForFunction(() => /^December 27, 2:0\d.PM.GMT$/.test(document.getElementById("when").textContent));
    await page.locator("#weather", { hasText: "water 52" }).click();
    const there = await page.locator("#conditions dl").innerText();
    for (const words of ["7 feet from the southwest", "Penzance buoy", "Culdrose airfield", "Newlyn"])
      assert.ok(there.includes(words), `${words} in ${there}`);
    await page.locator("#conditions .close").click();
    await page.locator("#elsewhere a", { hasText: "Quonnie" }).click();
    await page.waitForFunction(() => document.title === "Quonnie tide pool");
    await page.locator("#meet").waitFor();
    // Where the clock is that of the visitor, it needs no zone.
    await page.waitForFunction(() => /^December 27, 9:0\d.AM$/.test(document.getElementById("when").textContent));
    const links = await page.locator("#elsewhere a").evaluateAll((all) => all.map((a) => a.getAttribute("href")));
    assert.deepEqual(links, ["monterey/", "oahu/", "bar-harbor/", "porthleven/"]);
  }, "monterey/"));

/** The words under the timeline that cannot be read, as they are off the screen or under a box. */
const covered = (page) =>
  page.evaluate(async () => {
    for (let i = 0; i < 2; i++) await new Promise((ready) => requestAnimationFrame(ready));
    const credit = document.getElementById("credit");
    const words = document.createRange();
    words.selectNodeContents(credit);
    return [...words.getClientRects()].flatMap((line) =>
      [line.left + 2, line.right - 2].flatMap((x) => {
        const hit = document.elementFromPoint(x, line.top + line.height / 2);
        return credit.contains(hit) ? [] : [`${Math.round(x)},${Math.round(line.top)} under ${hit?.id || hit?.tagName}`];
      }),
    );
  });

/** The boxes that lie on each other. */
const crossed = (page) =>
  page.evaluate(() => {
    const boxes = ["header", "#zoom", "#card", "footer"]
      .map((name) => [name, document.querySelector(name).getBoundingClientRect()])
      .filter(([, box]) => box.width);
    return boxes.flatMap(([name, a], i) =>
      boxes
        .slice(i + 1)
        .filter(([, b]) => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom)
        .map(([other]) => `${name} and ${other}`),
    );
  });

for (const size of [[1280, 720], [390, 844], [390, 805], [390, 740], [360, 640], [667, 375]])
  test(`what the owners of the buoys ask for is in sight at ${size.join("x")}`, () =>
    visit(size, async (page) => {
      const words =
        "Real time data displayed on this page are from the National Network of Regional Coastal Monitoring Programmes, " +
        "made freely available under the terms of the Open Government Licence. " +
        "Please note that data are not quality-controlled in real-time.";
      assert.equal((await page.locator("#credit").innerText()).replace(/\s+/g, " ").trim(), words);
      const licence = "https://www.nationalarchives.gov.uk/doc/open-government-licence/version/3/";
      assert.equal(await page.locator("#credit a").getAttribute("href"), licence);
      assert.deepEqual(await covered(page), []);
      assert.deepEqual(await crossed(page), []);
      for (const [opener, panel] of [["weather", "conditions"], ["open-log", "log"], ["open-about", "about"]]) {
        await page.locator(`#${opener}`).click();
        await page.locator(`#${panel}`).waitFor();
        assert.deepEqual(await covered(page), [], `with the panel ${panel}`);
        await page.locator(`#${panel} .close`).click();
      }
      await page.locator("#meet").click();
      await page.locator("#card h2").waitFor();
      assert.deepEqual(await covered(page), [], "with an animal chosen");
      assert.deepEqual(await crossed(page), [], "with an animal chosen");
      await page.locator("#play").click();
      await page.locator("#pause").waitFor();
      assert.deepEqual(await covered(page), [], "in a replay");
      assert.deepEqual(await crossed(page), [], "in a replay");
    }, "porthleven/"));

for (const [place, title, ...sizes] of [
  ["", "Quonnie tide pool", [1280, 720], [375, 600]],
  ["porthleven/", "Porthleven tide pool", [1024, 768], [360, 640], [568, 320]],
])
for (const size of sizes)
  test(`the title and the timeline of /${place} can be collapsed at ${size.join("x")}`, () =>
    visit(size, async (page) => {
      const [top, bottom] = ["header", "footer"].map((box) => page.locator(`${box} .fold`));
      // The words that can be seen, a line for each box.
      const shown = (box) => page.locator(box).innerText().then((words) => words.replace(/\s+/g, " ").trim());
      const credit = place && " Real time data displayed on this page are from";
      const tall = (box) => page.locator(box).evaluate((node) => node.offsetHeight);
      const [whole, timeline] = [await tall("header"), await tall("footer")];

      await top.click();
      assert.equal(await shown("header"), title);
      assert.ok((await tall("header")) < whole);
      assert.ok(await page.locator("#play").isVisible(), "the timeline stays");
      await bottom.click();
      assert.match(await shown("footer"), new RegExp(`^(December|Dec) 27, \\d+:\\d\\d.[AP]M(.GMT)?${credit}`));
      if (!place) assert.match(await shown("footer"), /M$/);
      assert.ok((await tall("footer")) < timeline);
      assert.deepEqual(await buried(page, BUTTONS), []);
      if (place) assert.deepEqual(await covered(page), []);
      await page.screenshot({ path: join(process.env.OUT, `${place.replace("/", "-")}${size.join("x")}-collapsed.png`) });

      // The browser remembers it.
      await page.reload();
      await page.locator("header .fold[aria-expanded=false]").waitFor();
      assert.equal(await shown("header"), title);
      // All is there by then, though not in sight.
      await page.locator("#meet:not([hidden])").waitFor({ state: "attached" });
      // In a replay there is a way back.
      await bottom.click();
      await page.locator("#play").click();
      await page.locator("#pause").waitFor();
      await bottom.click();
      assert.deepEqual(await buried(page, BUTTONS), [], "in a replay");
      await page.locator("#now").click();
      await page.locator("#now").waitFor({ state: "hidden" });

      // The keyboard is not lost when a panel's own button is not there to go back to.
      await top.focus();
      await page.keyboard.press("Enter");
      assert.ok(await page.locator("#weather").isVisible());
      await page.locator("#open-log").click();
      // On a small screen the panel is over the button.
      await top.evaluate((button) => button.click());
      await page.locator("#log .close").focus();
      await page.keyboard.press("Enter");
      assert.ok(await top.evaluate((button) => button === document.activeElement));
      await page.keyboard.press("Enter");
      await bottom.click();
      for (const id of ["weather", "open-log", "meet", "play", "tide", "dates"])
        assert.ok(await page.locator(`#${id}`).isVisible(), id);
      assert.equal(await page.locator(".fold[aria-expanded=true]").count(), 2);
    }, place));

/** Waits until the chosen animal is in the open, not under a box. */
const marked = (page) =>
  page.waitForFunction(() => {
    const mark = document.getElementById("mark");
    const box = mark.getBoundingClientRect();
    if (mark.hidden || !box.width) return false;
    const x = box.x + box.width / 2;
    if (x < 24 || x > innerWidth - 24) return false;
    return document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2)?.id === "pool";
  });

const when = (page) => page.locator("#when").innerText();

test("a replay can be paused, and moved by the hour with the keyboard", () =>
  visit([800, 560], async (page) => {
    await page.locator("#play").click();
    await page.locator("#pause").click();
    assert.equal(await page.locator("#pause").innerText(), "Resume");
    await page.waitForFunction(() => /^December 26, 9:/.test(document.getElementById("when").textContent));
    // Longer than a frame, so that it shows the time it was paused at.
    await page.waitForTimeout(1500);
    const paused = await when(page);
    await page.waitForTimeout(1500);
    assert.equal(await when(page), paused);

    const minutes = () => page.locator("#time").inputValue().then(Number);
    await page.locator("#time").focus();
    const from = await minutes();
    await page.keyboard.press("ArrowLeft");
    await page.waitForFunction((from) => Number(document.getElementById("time").value) === from - 60, from);
    await page.keyboard.press("PageDown");
    await page.waitForFunction((from) => Number(document.getElementById("time").value) === from - 1500, from);

    // The slider keeps up while it has the focus.
    await page.keyboard.press(" ");
    assert.equal(await page.locator("#pause").innerText(), "Pause");
    await page.waitForFunction((from) => Number(document.getElementById("time").value) > from - 1490, from);
    await page.keyboard.press("End");
    await page.locator("#play").waitFor();
    await page.waitForFunction(() => /^December 27, 9:0/.test(document.getElementById("when").textContent));
  }));

test("the focus goes into a panel and back", () =>
  visit([800, 560], async (page) => {
    const focused = () => page.evaluate(() => document.activeElement.id || document.activeElement.ariaLabel);
    for (const [opener, close] of [
      ["open-log", "Close the log"],
      ["weather", "Close the conditions"],
      ["open-about", "Close the explanation"],
    ]) {
      await page.locator(`#${opener}`).focus();
      await page.keyboard.press("Enter");
      assert.equal(await focused(), close);
      await page.keyboard.press("Escape");
      assert.equal(await focused(), opener);
    }
  }));

test("on a phone the card and the panels make room for each other", () =>
  visit([390, 844], async (page) => {
    const open = () =>
      page.locator("#log, #conditions, #about, #card").evaluateAll((all) =>
        all.filter((box) => !box.hidden).map((box) => box.id),
      );
    await page.locator("#meet").click();
    assert.deepEqual(await open(), ["card"]);
    await page.locator("#weather").click();
    assert.deepEqual(await open(), ["conditions"]);
    await page.locator("#conditions .close").click();
    await page.locator("#open-about").click();
    assert.deepEqual(await open(), ["about"]);
    await page.locator("#about .close").click();
    await page.locator("#open-log").click();
    await page.locator("#log li button").first().click();
    assert.deepEqual(await open(), ["card"]);
    // This one is about no animal.
    await page.locator("#card .close").click();
    await page.locator("#open-log").click();
    await page.locator("#log li button", { hasText: "A new pool started" }).click();
    assert.deepEqual(await open(), []);
  }));

/** How bright the pool is in a corner that the lamp in the middle does not reach, from 0 to 255. */
async function brightness(page) {
  const picture = await page.screenshot({ clip: { x: 570, y: 20, width: 150, height: 120 } });
  return page.evaluate(async (data) => {
    const image = await createImageBitmap(await (await fetch(`data:image/png;base64,${data}`)).blob());
    const brush = new OffscreenCanvas(image.width, image.height).getContext("2d");
    brush.drawImage(image, 0, 0);
    const { data: bytes } = brush.getImageData(0, 0, image.width, image.height);
    return bytes.reduce((sum, value, i) => (i % 4 < 3 ? sum + value : sum), 0) / ((bytes.length * 3) / 4);
  }, picture.toString("base64"));
}

test("the pool can be seen in daylight at night, also the next time", () =>
  visit([800, 560], async (page) => {
    const dark = await brightness(page);
    await page.locator("#hint", { hasText: "Press the sun button for daylight." }).waitFor();
    await page.locator("#daylight").click();
    await page.locator('#daylight[aria-pressed="true"]').waitFor();
    // It takes a frame.
    await page.waitForTimeout(3000);
    const light = await brightness(page);
    assert.ok(light > dark * 2, `${dark} by night, ${light} by day`);
    assert.ok(!(await page.locator("#hint").innerText()).includes("dark"));
    await page.reload();
    await page.locator("#meet").waitFor();
    assert.equal(await page.locator("#daylight").getAttribute("aria-pressed"), "true");
    await page.locator("#daylight").click();
    await page.locator('#daylight[aria-pressed="false"]').waitFor();
  }, "oahu/"));

test("the card says who it is about, also before they came and after they left", () =>
  visit([1280, 720], async (page) => {
    await page.locator("#open-log").click();
    const arrivals = page.locator("#log li button", { hasText: /came in with the tide\.$/ });
    const count = await arrivals.count();
    assert.ok(count > 5);
    for (const at of [count - 1, count - 3, 1]) {
      const said = await arrivals.nth(at).locator("span").innerText();
      await arrivals.nth(at).click();
      // Five minutes before they came.
      await page.waitForFunction(() => document.getElementById("card-now").textContent === "Not here yet");
      const name = await page.locator("#card h2").innerText();
      assert.ok(said.toLowerCase().includes(`${name.toLowerCase()} came in`), `${name}: ${said}`);
      assert.ok((await page.locator("#card-kind").innerText()).length > 30, name);
    }
  }));

test("the news and the dots on the timeline lead to what happened", () =>
  visit([800, 560], async (page) => {
    await page.locator("#news").click();
    await page.locator("#card h2").waitFor();
    assert.equal(await page.locator("#replay").isVisible(), true);
    // It is about one that comes in.
    await page.waitForFunction(() => document.getElementById("card-now").textContent === "Not here yet");

    const dot = await page.locator("#marks i").nth(3).boundingBox();
    await page.mouse.move(dot.x + dot.width / 2, dot.y + 30);
    const said = await page.locator("#peek").innerText();
    const [, day, hour, minute, half] = said.match(/^(\w+ \d+), (\d+):(\d+)\s(AM|PM)\. \w/) ?? assert.fail(said);
    await page.mouse.down();
    await page.mouse.up();
    // From five minutes before it, at a minute a second. Both are by the clock of the page.
    await page.waitForFunction((at) => {
      const shown = document.getElementById("when").textContent;
      const left = Date.parse(at) - Date.parse(shown.replace(",", ", 2026").replace(/\s/g, " "));
      return left >= 0 && left <= 5 * 60_000;
    }, `${day}, 2026 ${hour}:${minute} ${half}`);
    await marked(page);
    await page.mouse.move(600, 200);
    assert.equal(await page.locator("#peek").isVisible(), false);
  }));

/** Has the server say something else about the pools during a test. */
const saying = (what, use) => async () => {
  answer = what;
  try {
    await use();
  } finally {
    answer = first;
  }
};

/** What the log of the pond has to say and on which day, the oldest first, by the simulation alone. */
async function eventsOf({ base, checkpoints, readings }, at) {
  const { load } = await import(join(WEB, "sim.js"));
  const sim = await load(await readFile(join(WEB, "tidepool.wasm")));
  const state = new Uint8Array(await readFile(STATE));
  const { start } = sim.open(at / 1000, base ? { ...base, state } : "first");
  for (const checkpoint of checkpoints)
    sim.plan(checkpoint.how === "given" ? { ...checkpoint, state } : checkpoint);
  for (const row of readings) sim.read(row);
  const minute = Math.floor((at / 1000 - start) / 60);
  sim.go(minute);
  const log = sim.log().filter((event) => event.weight > 0 && event.minute < minute);
  const day = new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", month: "long", day: "numeric" });
  return log.map((event) => ({ text: event.text, day: day.format((start + event.minute * 60) * 1000) }));
}
const logOf = async (...pool) => (await eventsOf(...pool)).map((event) => event.text);

/** Checks the page's log against that. Some time has passed since, and what repeats is left out. */
async function hasLog(page, wanted) {
  const said = await page.locator("#log li button span").allTextContents();
  const [has, should] = [said.reverse(), wanted].map((all) => [...new Set(all)]);
  assert.ok(should.length > 10, `${should.length}`);
  assert.deepEqual(has.slice(0, should.length), should);
}

test("the log is that of the simulations it went by", () =>
  visit([800, 560], async (page) => {
    await hasLog(page, await logOf(first("quonnie"), NOW));
    await assert.rejects(hasLog(page, await logOf({ ...first("quonnie"), checkpoints: [] }, NOW)));
  }));

/** The second chapter, from the state at its start, and with the same one again two days later. */
const second = {
  base: checkpoint(CHAPTER),
  checkpoints: [checkpoint(CHAPTER + 2 * 86_400 + 1020, "given")],
  rules: [],
  readings: readings(LATER),
};

test(
  "a pool goes on over the new moon",
  saying(
    () => second,
    () =>
      visit(
        [1280, 720],
        async (page) => {
          const [pool, ...others] = asked.filter((url) => url.startsWith("/api/"));
          assert.ok(pool.startsWith(`/api/pool?place=quonnie&from=${CHAPTER}&to=`), pool);
          // It asks for the pool again a minute and a half after the hour, but for each state only once.
          assert.deepEqual(others.filter((url) => !url.startsWith("/api/pool?")).sort(), [
            `/api/checkpoints/quonnie/${CHAPTER}`,
            `/api/checkpoints/quonnie/${second.checkpoints[0].from}`,
          ]);
          assert.equal(await page.locator("#behind").isVisible(), false);
          await hasLog(page, await logOf(second, LATER));
          // The chapter began in the evening of the 7th.
          await page.locator("#open-log").click();
          const days = await page.locator("#log h3").allTextContents();
          const latest = (await eventsOf(second, LATER)).at(-1).day;
          assert.deepEqual([days[0], days.at(-1)], [latest, "January 7"]);
          await page.locator("#log .close").click();
          await page.locator("#time").focus();
          await page.keyboard.press("Home");
          await page.waitForFunction(() => /^January 7, 9:3/.test(document.getElementById("when").textContent));
          await page.keyboard.press("End");
          // Until it is back, those that came later are not here yet and have no facts.
          await page.waitForFunction(() => /^January 12, 9:0/.test(document.getElementById("when").textContent));

          // They have been there since before this year, and before the chapter.
          const facts = new Set();
          await page.locator("#meet").click();
          const [, count] = (await page.locator("#tour-place").innerText()).match(/^1 of (\d+)$/);
          for (let i = 0; i < Number(count); i++) {
            facts.add((await page.locator("#card-facts").innerText()).match(/Here since (.*?)\./)[1]);
            await page.locator('#card [data-step="1"]').click();
          }
          const all = [...facts].join("; ");
          assert.match(all, /the pool began/);
          assert.match(all, /Dec \d+, 2026/);
          assert.match(all, /Jan \d+(;|$)/);
        },
        "",
        LATER,
      ),
  ),
);

test("a page that did not hear of the pool shows another one until it does", async () => {
  let heard = false;
  await saying(
    () => (heard ? second : 503),
    () =>
      visit(
        [800, 560],
        async (page) => {
          await page.locator("#behind", { hasText: "The pool that everyone else sees didn't load" }).waitFor();
          await page.locator("#log li button", { hasText: "A new pool started" }).waitFor({ state: "attached" });
          await page.locator("#meet").click();
          await page.locator("#card").waitFor();
          heard = true;
          // As when the page comes back to the front.
          await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
          await page.locator("#behind").waitFor({ state: "hidden" });
          // Another one has that number now.
          assert.equal(await page.locator("#card").isVisible(), false);
          await page.waitForFunction(() => !document.querySelector("#log ol").textContent.includes("A new pool"));
          await page.locator("#log li button").nth(10).waitFor({ state: "attached" });
          await hasLog(page, await logOf(second, LATER));
        },
        "",
        LATER,
      ),
  )();
});

test(
  "without a server there is a pool that began with the chapter",
  saying(
    () => 404,
    () =>
      visit(
        [800, 560],
        async (page) => {
          assert.equal(await page.locator("#behind").isVisible(), false);
          assert.equal(await page.locator("#weather").isVisible(), false);
          await page.locator("#open-log").click();
          const oldest = page.locator("#log li button").last();
          assert.match(await oldest.innerText(), /^9:33\sPM\s*A new pool started\.$/);
        },
        "",
        LATER,
      ),
  ),
);

/** A page from before some later simulation. */
const newer = (from) => ({ ...second, checkpoints: [{ from, simulation: 99, needs: 99, how: "carried" }] });
const loads = () => asked.filter((url) => url === "/").length;

test(
  "a page that is too old for the pool reloads once and stops",
  saying(
    () => newer(LATER / 1000 - 5 * HOUR - 20),
    () =>
      visit(
        [800, 560],
        async (page) => {
          await page.locator("#trouble", { hasText: "this page is out of date" }).waitFor();
          assert.equal(loads(), 2);
        },
        "",
        LATER,
      ),
  ),
);

test(
  "a page that is too old does not reload where that can't be remembered",
  saying(
    () => newer(LATER / 1000 - 5 * HOUR - 20),
    () =>
      visit(
        [800, 560],
        async (page) => {
          await page.locator("#trouble", { hasText: "this page is out of date" }).waitFor();
          assert.equal(loads(), 1);
        },
        "",
        LATER,
        () =>
          Object.defineProperty(window, "sessionStorage", {
            get() {
              throw new DOMException("The storage is blocked", "SecurityError");
            },
          }),
      ),
  ),
);

test(
  "a page that will be too old goes on until then",
  saying(
    () => newer(LATER / 1000 + HOUR - 20),
    () =>
      visit(
        [800, 560],
        async (page) => {
          await page.locator("#meet").waitFor();
          assert.equal(loads(), 2);
          await hasLog(page, await logOf({ ...second, checkpoints: [] }, LATER));
        },
        "",
        LATER,
      ),
  ),
);

test("no program has an input and a uniform of the same name", () =>
  visit(
    [390, 844],
    async (page) => {
      const programs = await page.evaluate(() => window.programs);
      assert.equal(programs.length, 2);
      for (const { inputs, uniforms } of programs) {
        assert.ok(inputs.length && uniforms.length);
        assert.deepEqual(inputs.filter((name) => uniforms.includes(name)), []);
      }
    },
    "porthleven/",
    NOW,
    () => {
      window.programs = [];
      const { linkProgram } = WebGL2RenderingContext.prototype;
      WebGL2RenderingContext.prototype.linkProgram = function (program) {
        linkProgram.call(this, program);
        const names = (count, one) =>
          Array.from({ length: this.getProgramParameter(program, count) }, (_, i) => one.call(this, program, i).name);
        window.programs.push({
          inputs: names(this.ACTIVE_ATTRIBUTES, this.getActiveAttrib),
          uniforms: names(this.ACTIVE_UNIFORMS, this.getActiveUniform),
        });
      };
    },
  ));

for (const [what, nth] of [
  ["water", 0],
  ["rock", 1],
])
  test(`a page says so when the driver doesn't take the program for the ${what}`, async () => {
    const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
    try {
      const page = await context.newPage();
      await page.addInitScript((nth) => {
        const { linkProgram } = WebGL2RenderingContext.prototype;
        let count = 0;
        WebGL2RenderingContext.prototype.linkProgram = function (program) {
          // Nothing links without its second shader.
          if (count++ === nth) this.detachShader(program, this.getAttachedShaders(program)[1]);
          linkProgram.call(this, program);
        };
      }, nth);
      await page.goto(`http://127.0.0.1:${server.address().port}/porthleven/`);
      await page.locator("#trouble", { hasText: "This device can't draw the pool." }).waitFor();
      assert.equal(await page.locator("#story").isVisible(), false);
    } finally {
      await context.close();
    }
  });
