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
const HOUR = 3600;

const readings = Array.from({ length: 40 }, (_, i) => {
  const from = Math.floor(NOW / 1000 / HOUR) * HOUR - (39 - i) * HOUR;
  const at = { weatherAt: from - 1620, waterAt: from - 720, seaAt: from - 720 };
  return { from, needs: 1, ...at, sky: "Clear", cloud: 0, air: -11, wind: 112, windFrom: 45, water: 89, surge: 50 };
});

/** The open coasts have waves too. */
const theirs = (more) => readings.map((row) => ({ ...row, waves: 210, wavesAt: row.from - 1500, ...more }));
const READINGS = {
  quonnie: readings,
  monterey: theirs({ needs: 2, air: 128, water: 151, wavesFrom: 296 }),
  oahu: theirs({ needs: 3, air: 242, water: 239, wavesFrom: 68 }),
  "bar-harbor": theirs({ needs: 4, air: -62, water: 51, sky: "Snow", cloud: 100, wavesFrom: 117 }),
};

let server;
let browser;

before(async () => {
  server = createServer(async (request, response) => {
    const path = new URL(request.url, "http://x").pathname;
    if (path === "/api/inputs") {
      const place = new URL(request.url, "http://x").searchParams.get("place");
      response.writeHead(200, { "content-type": "application/json" });
      return response.end(JSON.stringify({ rules: [], readings: READINGS[place ?? "quonnie"] }));
    }
    const file = join(WEB, path.endsWith("/") ? `${path}index.html` : path);
    const body = await readFile(file).catch(() => null);
    response.writeHead(body ? 200 : 404, { "content-type": TYPES[extname(file)] ?? "text/plain" });
    response.end(body);
  });
  await new Promise((ready) => server.listen(0, "127.0.0.1", ready));
  browser = await chromium.launch({
    executablePath: process.env.CHROME || undefined,
    args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist"],
  });
});

after(async () => {
  await browser?.close();
  server?.close();
});

/** Opens the page at NOW, with the pool's life so far skipped, and hands it to `use`. */
async function visit([width, height], use, place = "") {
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
  }, NOW);
  await page.goto(`http://127.0.0.1:${server.address().port}/${place}`);
  await page.locator("#meet").waitFor();
  await use(page);
  await page.screenshot({ path: join(process.env.OUT, `${place.replace("/", "-")}${width}x${height}.png`) });
  assert.deepEqual(errors, []);
  await context.close();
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

const BUTTONS = "header button, header a, #zoom button, #clock button, #card .tour button";

for (const [place, sizes] of [
  ["", [[1280, 720], [1024, 768], [390, 844], [375, 600], [360, 640], [844, 390], [667, 375]]],
  ["monterey/", [[1280, 720], [390, 844], [360, 640], [667, 375]]],
  ["oahu/", [[1280, 720], [390, 844], [667, 375]]],
  // It has the longest name.
  ["bar-harbor/", [[1280, 720], [390, 844], [360, 640], [667, 375]]],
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
    await page.locator("#elsewhere a", { hasText: "Quonnie" }).click();
    await page.waitForFunction(() => document.title === "Quonnie tide pool");
    await page.locator("#meet").waitFor();
    // Where the clock is that of the visitor, it needs no zone.
    await page.waitForFunction(() => /^December 27, 9:0\d.AM$/.test(document.getElementById("when").textContent));
    const links = await page.locator("#elsewhere a").evaluateAll((all) => all.map((a) => a.getAttribute("href")));
    assert.deepEqual(links, ["monterey/", "oahu/", "bar-harbor/"]);
  }, "monterey/"));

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
    await page.locator("#log li button", { hasText: "washed everything out" }).click();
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
    // From five minutes before it, at a minute a second.
    const at = Date.parse(`${day}, 2026 ${hour}:${minute} ${half}`);
    await page.waitForFunction((at) => {
      const shown = document.getElementById("when").textContent;
      const left = at - Date.parse(shown.replace(",", ", 2026").replace(/\s/g, " "));
      return left >= 0 && left <= 5 * 60_000;
    }, at);
    await marked(page);
    await page.mouse.move(600, 200);
    assert.equal(await page.locator("#peek").isVisible(), false);
  }));
