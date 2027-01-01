// Uses the page in a browser. See bin/herring-e2e.sh.

const assert = require("node:assert/strict");
const { readFile } = require("node:fs/promises");
const { createServer } = require("node:http");
const { extname, join } = require("node:path");
const { after, before, test } = require("node:test");
const { chromium } = require("playwright-core");

const WEB = join(__dirname, "../../../static/herring");
const TYPES = {
  ".html": "text/html",
  ".js": "text/javascript",
  ".css": "text/css",
  ".json": "application/json",
  ".woff2": "font/woff2",
  ".txt": "text/plain",
};
/** December 30, 2026, 9:12 am in Rhode Island. */
const NOW = Date.parse("2026-12-30T14:12:20Z");
const HOUR = 3_600_000;
const ZONE = process.env.TZ || "America/New_York";
/** The start of December 30, 2026 in Rhode Island: the first hour after the days of days.json. */
const AFTER_FILE = Date.parse("2026-12-30T05:00:00Z");
const WEATHER = { sky: "Mostly Cloudy", cloud: 75, precip: null, wind: 8 };

/** A row of /herring/api/hours: the hour (since 1970), the temperature, the flow of the gauge, and the weather. */
const row = (hour, temp, flow, weather = WEATHER) => [hour, temp, flow, weather?.sky ?? null, weather?.cloud ?? null, weather?.precip ?? null, weather?.wind ?? null];

/**
 * What /herring/api/hours says, for all the years at once (the server of the test gives each year
 * its own rows): a row for each hour from December 30, 2026 to the hour of `now`, all alike unless
 * `temp`, `flow`, or `weather` is a function of the hour. Or the `rows` that are given.
 */
function water(now, { temp = 6.9, flow = 155, weather = WEATHER, rows, latest } = {}) {
  const of = (value, hour) => (typeof value === "function" ? value(hour) : value);
  const list = rows ?? [];
  if (!rows) {
    for (let hour = AFTER_FILE / HOUR; hour <= Math.floor(now / HOUR); hour++) list.push(row(hour, of(temp, hour), of(flow, hour), of(weather, hour)));
  }
  const at = Math.floor(now / 1000) - 30;
  return { hours: list, latest: latest ?? { temp: at, flow: at, weather: weather ? at : null } };
}

let server;
let browser;
/** What api/hours answers: an object, or the number of an error. */
let answer = water(NOW);
let asked = [];
/** How many times the page asked for the hours of a year. */
const asks = (year = "") => asked.filter((path) => path.startsWith(`/api/hours/${year}`)).length;

before(async () => {
  server = createServer(async (request, response) => {
    const { pathname: path, search, searchParams } = new URL(request.url, "http://x");
    asked.push(path + search);
    const year = /^\/api\/hours\/(\d+)$/.exec(path)?.[1];
    if (year) {
      if (typeof answer === "number") return response.writeHead(answer).end();
      const after = Number(searchParams.get("after") ?? 0);
      const hours = answer.hours.filter((r) => new Date(r[0] * HOUR).getUTCFullYear() === Number(year) && r[0] > after);
      response.writeHead(200, { "content-type": "application/json" });
      return response.end(JSON.stringify({ ...answer, hours }));
    }
    const file = join(WEB, path === "/" ? "index.html" : path);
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
 * Opens the page at the clock `at` (by default NOW), with `hash`, and hands it to `use`. The
 * clock can be moved with `window.advance(ms)`, and with `still` moves only then. Pass `shot` for a
 * screenshot of the page after `use`.
 */
async function visit([width, height], use, { at = NOW, hash = "", shot = "", reduced = true, still = false, zone = ZONE, water: given } = {}) {
  const context = await browser.newContext({
    viewport: { width, height },
    timezoneId: zone,
    hasTouch: Math.min(width, height) < 600,
    reducedMotion: reduced ? "reduce" : "no-preference",
  });
  const page = await context.newPage();
  page.setDefaultTimeout(60_000);
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  // The browser reports an answer that is an error, which a test may give on purpose.
  page.on("console", (m) => {
    if (m.type() !== "error") return;
    if (typeof answer === "number" && m.text().includes(`status of ${answer}`)) return;
    errors.push(m.text());
  });
  await page.addInitScript(({ ms, still }) => {
    const clock = Date.now.bind(Date);
    const opened = clock();
    const real = still ? () => opened : clock;
    let shift = ms - opened;
    Date.now = () => real() + shift;
    window.advance = (by) => (shift += by);
    // Without a graphics card a frame takes a while, and nothing else would get a turn.
    const next = requestAnimationFrame.bind(window);
    window.requestAnimationFrame = (f) => setTimeout(() => next(f), 120);
  }, { ms: at, still });
  answer = given ?? water(at);
  asked = [];
  try {
    await page.goto(`http://127.0.0.1:${server.address().port}/${hash}`);
    await page.locator("html[data-ready]").waitFor({ state: "attached" }).catch((error) => {
      throw new Error(`the page did not get ready; it asked for ${asked.join(" ")}; ${errors.join("; ")}`, { cause: error });
    });
    await page.evaluate(() => document.fonts.ready);
    await use(page);
    if (shot) await page.screenshot({ path: join(process.env.OUT, `${shot}-${width}x${height}.png`) });
    assert.deepEqual(errors, []);
  } finally {
    await context.close();
  }
}

const DESKTOP = [1440, 900];
const PHONE = [390, 844];

const line = (page) => page.locator("#line").innerText();

test("the present, in winter", async () => {
  for (const size of [DESKTOP, PHONE]) {
    await visit(
      size,
      async (page) => {
        assert.match(await page.locator("#when").innerText(), /^December 30, 2026, 9:12 am/);
        const text = await line(page);
        assert.match(text, /^The water is 44 F and the stream runs very high\. There are no herring now\. The first ones are expected between March \d+ and (March|April) \d+\.$/);
        // The line of facts has only what the sentence does not say.
        assert.match(await page.locator("#facts").innerText(), /^The weather at Quonset: mostly cloudy\./);
        assert.equal(await page.locator("#who").count(), 0);
        const body = await page.locator("body").innerText();
        assert.doesNotMatch(body, /ft\^3/);
        // Out of season, the main button watches the last spring; Now is not shown at the present.
        assert.equal(await page.locator("#play").innerText(), "Watch last spring");
        assert.equal(await page.locator("#go-now").isVisible(), false);
        assert.equal(await page.locator("#things span").innerText(), "What is this?");
      },
      { shot: "now" },
    );
  }
});

test("the first screen holds the scene, the sentence, and the controls", async () => {
  for (const size of [DESKTOP, PHONE]) {
    await visit(
      size,
      async (page) => {
        const [width, height] = size;
        const box = async (selector) => page.locator(selector).boundingBox();
        const scene = await box("#stage");
        const sentence = await box("#line");
        const play = await box("#play");
        const count = await box("#count");
        const chart = await box("#year-chart-wrap");
        assert.ok(Math.abs(scene.height - (width > 600 ? Math.min(Math.max(height * 0.54, 340), 620) : height * 0.46)) < 2, `scene ${scene.height}`);
        assert.ok(sentence.y + sentence.height <= height, `the sentence ends at ${sentence.y + sentence.height}`);
        assert.ok(play.y + play.height <= height, `Play the spring ends at ${play.y + play.height}`);
        assert.ok(play.height >= 44, "the main button is large");
        if (width > 1000) {
          // two columns: the sentence at the left, the controls at the right, and the chart peeks in
          assert.ok(play.x > sentence.x + sentence.width - 1, "controls beside the sentence");
          assert.ok(count.x > play.x, "the second button beside the main one");
          assert.ok(chart.y < height, `the chart starts at ${chart.y}`);
          assert.ok(sentence.width <= 520, `the sentence is ${sentence.width} wide`);
        } else {
          assert.ok(play.y > sentence.y, "buttons under the sentence");
        }
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth), 0);
      },
      { shot: "first-screen" },
    );
  }
});

test("the main button is ochre and the second is outlined", async () => {
  await visit(DESKTOP, async (page) => {
    const style = (selector) =>
      page.locator(selector).evaluate((el) => {
        const s = getComputedStyle(el);
        return { background: s.backgroundColor, border: s.borderColor };
      });
    const main = await style("#play");
    const second = await style("#count");
    assert.equal(main.background, "rgb(227, 166, 79)");
    assert.equal(second.background, "rgba(0, 0, 0, 0)");
    assert.notEqual(second.border, "rgb(143, 47, 39)");
  });
});

test("the notes, the count chart, and the sources are dark teal on foam, with enough contrast", async () => {
  await visit(DESKTOP, async (page) => {
    const colors = await page.evaluate(() => {
      const channel = (c) => {
        const v = c / 255;
        return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
      };
      const luminance = (css) => {
        const [r, g, b] = css.match(/\d+(\.\d+)?/g).map(Number);
        return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
      };
      const ratio = (a, b) => {
        const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
        return (hi + 0.05) / (lo + 0.05);
      };
      const out = {};
      for (const id of ["#columns", "footer"]) {
        const el = document.querySelector(id);
        const s = getComputedStyle(el);
        out[id] = { background: s.backgroundColor, ratio: ratio(s.color, s.backgroundColor) };
      }
      const bg = getComputedStyle(document.querySelector("#columns")).backgroundColor;
      const fills = [];
      for (const node of document.querySelectorAll("#count-chart svg text, #count-chart svg rect")) {
        const isText = node.tagName === "text";
        const paint = isText ? node.getAttribute("fill") : node.getAttribute("fill") !== "none" && !node.getAttribute("fill").startsWith("rgba") ? node.getAttribute("fill") : node.getAttribute("stroke");
        const probe = document.createElement("span");
        probe.style.color = paint;
        document.body.append(probe);
        const rgb = getComputedStyle(probe).color;
        probe.remove();
        fills.push({ isText, ratio: ratio(rgb, bg) });
      }
      return { out, fills };
    });
    for (const [id, c] of Object.entries(colors.out)) {
      assert.equal(c.background, "rgb(238, 242, 234)", id);
      assert.ok(c.ratio >= 4.5, `${id} text ${c.ratio}`);
    }
    assert.ok(colors.fills.length > 30);
    for (const f of colors.fills) assert.ok(f.ratio >= (f.isText ? 4.5 : 3), `${f.isText ? "text" : "bar"} ${f.ratio}`);
  });
});

test("the head, and the heading of the numbers", async () => {
  await visit(DESKTOP, async (page) => {
    assert.equal(await page.locator('meta[property="og:title"]').getAttribute("content"), await page.title());
    assert.equal(await page.locator('meta[property="og:description"]').getAttribute("content"), await page.locator('meta[name="description"]').getAttribute("content"));
    const headings = await page.locator("h2").allInnerTexts();
    assert.ok(headings.includes("Where the numbers come from"), headings.join("|"));
    assert.ok(!headings.some((h) => /what is measured/i.test(h)));
    assert.match(await page.locator("#about").innerText(), /Up to December 29, 2026, the page has the mean temperature and flow of each day/);
  });
});

const local = (y, m, d, h, mi = 0) => {
  // The moment in Rhode Island, for the clock of the page.
  const guess = Date.UTC(y, m - 1, d, h + 5, mi);
  const parts = new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", hour12: false, hour: "numeric" }).format(guess);
  return guess - ((Number(parts) % 24) - h) * 3_600_000;
};

/** The page at a time in the past, which it reads from the address. */
async function at(hash, shot, check, sizes = [DESKTOP, PHONE], options = {}) {
  for (const size of sizes) {
    await visit(size, (page) => check(page, size), { hash, shot, ...options });
  }
}

test("April 24, 2020 at 4 pm, with thousands of fish", async () => {
  await at("#2020-04-24T16", "april-24-2020-4pm", async (page) => {
    assert.match(await page.locator("#when").innerText(), /^April 24, 2020, 4 pm/);
    const text = await line(page);
    assert.match(text, /^The water was \d+ F and the stream ran high\./);
    assert.match(text, /About 3,000 herring were waiting at the foot of the ladder, and about [\d,]+ had gone up that day\.$/);
    assert.equal(await page.locator("#year").inputValue(), "2020");
    assert.equal(await page.locator("#hour").inputValue(), "16");
  });
});

test("a spring night, with the lights of the house on", async () => {
  await at("#2020-04-24T23", "spring-night", async (page) => {
    assert.match(await page.locator("#when").innerText(), /^April 24, 2020, 11 pm/);
    assert.match(await line(page), /^The water was \d+ F/);
    assert.doesNotMatch(await page.locator("#facts").innerText(), /heron/i);
    // the sky, the sun, and the trees are for screen readers, in the canvas's description
    assert.match(await page.locator("#scene").getAttribute("aria-label"), /^The stream on April 24, 2020, 11 pm Eastern, drawn from the side\. .*It is night\. The trees are/);
    assert.equal(await page.locator("#play").innerText(), "Play the spring");
    assert.equal(await page.locator("#go-now").isVisible(), true);
  });
});

test("October, with colored trees", async () => {
  await at("#2025-10-24T14", "october", async (page) => {
    assert.match(await page.locator("#when").innerText(), /^October 24, 2025, 2 pm/);
    assert.match(await line(page), /young ones leave the pond from July to November|gone back to sea/);
  });
});

test("high water", async () => {
  const flood = water(NOW, { temp: 6.2, flow: 480 });
  await at(
    "",
    "high-water",
    async (page) => {
      assert.match(await line(page), /^The water is 43 F and the stream runs very high\./);
    },
    [DESKTOP, PHONE],
    { water: flood },
  );
});

test("high water looks high: the same scene at 1 and at 100 cubic feet a second", async () => {
  // The page reduces the gauge's flow to this stream's: 0.4815 of it.
  const seen = {};
  for (const [name, stream, word] of [
    ["low", 1, "very low"],
    ["high", 100, "very high"],
  ]) {
    const gauge = stream / 0.4815;
    await visit(
      DESKTOP,
      async (page) => {
        assert.match(await line(page), new RegExp(`the stream runs ${word}\\.`));
        // the color of the picture at a point left of the ladder, 20 units above where the pool stands when low
        seen[name] = await page.evaluate(() => {
          const canvas = document.querySelector("#scene");
          const rect = canvas.getBoundingClientRect();
          const scale = rect.height / 800;
          const tx = Math.max(0, (rect.width / scale - 1600) / 2);
          const ratio = canvas.width / rect.width;
          const at = (x, y) => Array.from(canvas.getContext("2d").getImageData(Math.round((x + tx) * scale * ratio), Math.round(y * scale * ratio), 1, 1).data.slice(0, 3));
          return { above: at(120, 520), surface: at(700, 500) };
        });
      },
      { water: water(NOW, { temp: 6.2, flow: gauge }), shot: `flow-${name}` },
    );
  }
  const distance = (a, b) => a.reduce((sum, v, i) => sum + Math.abs(v - b[i]), 0);
  assert.ok(distance(seen.low.above, seen.high.above) > 60, `the pool at 520: ${seen.low.above} and ${seen.high.above}`);
  assert.ok(distance(seen.low.surface, seen.high.surface) > 60, `the foam at 500: ${seen.low.surface} and ${seen.high.surface}`);
});

test("a day can be chosen with the year, the hour, the chart, and the keys", async () => {
  await visit(DESKTOP, async (page) => {
    await page.locator("#year").selectOption("2019");
    assert.match(await page.locator("#when").innerText(), /^April \d+, 2019, 4 pm/);
    const hash = await page.evaluate(() => location.hash);
    assert.match(hash, /^#2019-04-\d\dT16$/);
    await page.locator("#hour").fill("9");
    assert.match(await page.locator("#when").innerText(), /, 9 am/);
    assert.match(await page.evaluate(() => location.hash), /T09$/);

    const slider = page.locator("#year-chart [role=slider]");
    const before = await slider.getAttribute("aria-valuenow");
    await slider.focus();
    await page.keyboard.press("ArrowRight");
    assert.equal(Number(await slider.getAttribute("aria-valuenow")), Number(before) + 1);
    await page.keyboard.press("PageUp");
    assert.ok(Number(await slider.getAttribute("aria-valuenow")) > Number(before) + 1);
    await page.keyboard.press("Home");
    assert.equal(await slider.getAttribute("aria-valuenow"), "0");
    assert.match(await slider.getAttribute("aria-valuetext"), /^January 1: water \d+ F, flow [\d.]+ cubic feet a second/);
    await page.locator("#go-now").click();
    assert.match(await page.locator("#when").innerText(), /^December 30, 2026, 9:12 am/);
  }, { shot: "year-chart" });
});

test("the charts, and the count of each year with its kind", async () => {
  for (const size of [DESKTOP, PHONE]) {
    await visit(size, async (page) => {
      await page.locator("#count-chart").scrollIntoViewIfNeeded();
      const rows = await page.locator("#count-chart table tr").allInnerTexts();
      assert.ok(rows.some((r) => /2020/.test(r) && /125,196/.test(r)), rows.join("|"));
      assert.ok(rows.some((r) => /2021/.test(r) && /36,000/.test(r) && /assumed/.test(r)), rows.join("|"));
      assert.ok(rows.some((r) => /2022/.test(r) && /4,500/.test(r)), rows.join("|"));
      await page.screenshot({ path: join(process.env.OUT, `count-chart-${size.join("x")}.png`) });
    }, { hash: "#2020-04-24T16", shot: "" });
  }
});

/** Presses the main button and gives the first day that it shows, however far it is by now. */
async function firstPlayed(page) {
  await page.evaluate(() => {
    window.played = [];
    const when = document.querySelector("#when");
    new MutationObserver(() => window.played.push(when.textContent)).observe(when, { childList: true, characterData: true, subtree: true });
  });
  await page.locator("#play").click();
  await page.waitForFunction(() => window.played.length > 0);
  return page.evaluate(() => window.played[0]);
}

test("a spring can be played, a day at a time", async () => {
  await visit(DESKTOP, async (page) => {
    await page.locator("#year").selectOption("2020");
    assert.equal(await page.locator("#play").innerText(), "Play the spring");
    const options = await page.locator("#year option").allInnerTexts();
    assert.ok(options.includes("2026 (no count)") && options.includes("2022 (under 5,000)") && options.includes("2020"), options.join("|"));
    // no option's text is cropped by the select
    const room = await page.locator("#year").evaluate((select) => {
      const probe = document.createElement("span");
      probe.style.cssText = `position:absolute;visibility:hidden;white-space:nowrap;font:${getComputedStyle(select).font}`;
      document.body.append(probe);
      const widest = Math.max(
        ...Array.from(select.options, (o) => {
          probe.textContent = o.textContent;
          return probe.getBoundingClientRect().width;
        }),
      );
      probe.remove();
      return select.getBoundingClientRect().width - widest;
    });
    assert.ok(room >= 20, `the select has ${room} px to spare`);
    assert.match(await firstPlayed(page), /^March 1, 2020, 4 pm/);
    assert.equal(await page.locator("#play").getAttribute("aria-pressed"), "true");
    // Slow machines may be a few days on by the time the page is looked at again.
    await page.waitForFunction(() => /^(March ([2-9]|[1-3]\d)|April|May), 2020/.test(document.querySelector("#when").textContent));
    await page.locator("#play").click();
    assert.equal(await page.locator("#play").getAttribute("aria-pressed"), "false");
    assert.equal(await page.locator("#play").innerText(), "Play the spring");
  }, { reduced: false });
});

test("nothing moves while a spring is played", async () => {
  for (const size of [DESKTOP, PHONE, [320, 640]]) {
    await visit(size, async (page) => {
      await page.locator("#year-chart [role=slider]").focus();
      const places = () => page.evaluate(() => ["play", "year-chart"].map((id) => Math.round(document.getElementById(id).getBoundingClientRect().y + scrollY)));
      const before = await places();
      for (let i = 0; i < 95; i++) {
        await page.keyboard.press("ArrowRight");
        assert.deepEqual(await places(), before, `${await line(page)} ${await page.locator("#facts").innerText()}`);
      }
      assert.match(await page.locator("#when").innerText(), /^June 4, 2020/);
    }, { hash: "#2020-03-01T16" });
  }
});

test("the herring of a minute can be counted", async () => {
  for (const size of [DESKTOP, PHONE]) {
    await visit(size, async (page) => {
      await page.locator("#count").click();
      assert.equal(await page.locator("#board").isVisible(), true);
      assert.match(await page.locator("#board-text").innerText(), /busiest hour of April \d+, 2020/);
      await page.locator("#press").click();
      // The picture with most in it is the one with a fish on the board.
      let best = Buffer.alloc(0);
      for (let i = 0; i < 28; i++) {
        await page.evaluate(() => window.advance(1500));
        await page.waitForTimeout(220);
        const shot = await page.locator("#board-canvas").screenshot();
        if (shot.length > best.length) best = shot;
        if (i % 9 === 0) await page.locator("#press").click();
      }
      await require("node:fs/promises").writeFile(join(process.env.OUT, `counting-${size.join("x")}.png`), best);
      await page.evaluate(() => window.advance(70_000));
      await page.waitForFunction(() => document.querySelector("#board-text").textContent.startsWith("You counted"));
      const text = await page.locator("#board-text").innerText();
      assert.match(text, /^You counted \d+\. There were \d+ in that minute\. \d+ in a minute comes to [\d,]+ for the hour; the calculated number for that hour is [\d,]+\.$/);
      await page.locator("#board-close").click();
      assert.equal(await page.locator("#board").isVisible(), false);
    }, { hash: "#2020-04-24T16", still: true });
  }
});

test("a day with few fish offers the busiest day of the year", async () => {
  // With the longest text that the board has.
  for (const size of [DESKTOP, [1000, 640], PHONE, [320, 640]]) {
    await visit(size, async (page) => {
      await page.locator("#count").click();
      assert.match(await page.locator("#board-text").innerText(), /fewer than 30 fish in its busiest hour, so this is the busiest day of 2020/);
      const places = await page.evaluate(() => {
        const box = (id) => document.getElementById(id).getBoundingClientRect();
        const cropped = ["press", "board-close", "board-panel"].filter((id) => {
          const el = document.getElementById(id);
          return el.scrollHeight > el.clientHeight + 1;
        });
        return { cropped, stage: box("stage"), board: box("board"), canvas: box("board-canvas"), close: box("board-close"), tell: box("tell") };
      });
      assert.deepEqual(places.cropped, [], `at ${size}`);
      assert.ok(places.canvas.height > 100 && places.canvas.bottom <= places.board.bottom + 1, `the board at ${size}`);
      assert.ok(places.close.bottom <= places.board.bottom && places.board.bottom <= places.tell.top + 1, `it covers nothing under the scene at ${size}`);
      assert.ok(places.board.top <= places.stage.top && places.board.bottom >= places.stage.bottom - 1, `it covers the scene at ${size}`);
    }, { hash: "#2020-02-10T12" });
  }
});

test("out of season the main button watches last spring, and Now brings the page back", async () => {
  await visit(
    DESKTOP,
    async (page) => {
      assert.equal(await page.locator("#play").innerText(), "Watch last spring");
      await page.locator("#play").click();
      assert.equal(await page.locator("#play").getAttribute("aria-pressed"), "true");
      assert.equal(await page.locator("#play").innerText(), "Stop");
      assert.match(await page.locator("#when").innerText(), /^March \d+, 2026, 4 pm/);
      await page.locator("#play").click();
      assert.equal(await page.locator("#play").innerText(), "Play the spring");
      assert.equal(await page.locator("#go-now").isVisible(), true);
      await page.locator("#go-now").click();
      assert.equal(await page.locator("#play").innerText(), "Watch last spring");
      assert.equal(await page.locator("#go-now").isVisible(), false);
    },
    { reduced: false },
  );
});

test("in January, before this year's spring, the button and the board use the last one", async () => {
  const now = Date.parse("2027-01-05T15:00:00Z");
  // The hours since the file's days, in two years of the server.
  const january = water(now, { temp: 4, flow: 60 });
  await visit(
    DESKTOP,
    async (page) => {
      assert.match(await line(page), /There are no herring now\. The first ones are expected between March \d+ and March \d+\.$/);
      assert.equal(await page.locator("#year").inputValue(), "2027");
      assert.ok((await page.locator("#count-chart table tr").allInnerTexts()).some((r) => /2027/.test(r)));
      await page.locator("#count").click();
      assert.match(await page.locator("#board-text").innerText(), /busiest hour of April \d+, 2026.* the busiest day of 2026/);
      await page.locator("#board-close").click();
      // This year has no day to show but the present.
      await page.locator("#year").selectOption("2020");
      await page.locator("#year").selectOption("2027");
      assert.match(await page.locator("#when").innerText(), /^January 5, 2027/);
      assert.equal(await page.locator("#go-now").isVisible(), false);
      // A day of this January has the last spring too.
      await page.locator("#hour").fill("7");
      assert.equal(await page.locator("#play").innerText(), "Watch last spring");
      assert.match(await firstPlayed(page), /^March 1, 2026, 4 pm/);
      await page.locator("#play").click();
    },
    { at: now, water: january },
  );
});

test("a spring that is under way", async () => {
  const now = Date.parse("2027-04-25T20:30:00Z");
  // Warm enough since February for half of the fish.
  await visit(
    DESKTOP,
    async (page) => {
      assert.match(await line(page), /^The water is \d+ F and the stream runs at its usual level\. (About )?[\d,]+ herring waits? at the foot of the ladder, and (about )?[\d,]+ (has|have) gone up today\.$/);
      assert.equal(await page.locator("#play").innerText(), "Play the spring");
      await page.locator("#count").click();
      assert.match(await page.locator("#board-text").innerText(), /busiest hour of April \d+, 2027/);
    },
    { at: now, water: water(now, { temp: (hour) => (hour === Math.floor(now / HOUR) ? 12 : 6.3), flow: 20 }), shot: "under-way" },
  );
});

test("the latest reading counts although it is more than an hour old", async () => {
  const hour = Math.floor(NOW / HOUR);
  await visit(
    DESKTOP,
    async (page) => {
      // 10 C and 2 cubic feet a second, where the rows of the day have 6.9 C and 155.
      assert.match(await line(page), /^The water is 50 F and the stream runs very low\./);
    },
    { water: water(NOW, { rows: [row(hour - 2, 10, 4)] }) },
  );
});

const look = (page) => page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
const advance = (page, ms) => page.evaluate((by) => window.advance(by), ms);

test("a page that stays open asks again, and keeps what it has when there is no answer", async () => {
  await visit(DESKTOP, async (page) => {
    assert.match(await line(page), /^The water is 44 F/);
    // The rows of the next hour, for the last minute of this one.
    const next = NOW + 48 * 60_000;
    answer = water(next, { temp: (hour) => (hour === Math.floor(next / HOUR) ? 12 : 6.9), flow: 300 });
    await look(page);
    assert.equal(asks(), 1, "not yet");
    await advance(page, 48 * 60_000);
    await look(page);
    await page.waitForFunction(() => /^The water is 54 F/.test(document.querySelector("#line").textContent));
    assert.equal(asks(), 2);
    answer = 503;
    await advance(page, 61 * 60_000);
    const refused = page.waitForResponse((response) => response.status() === 503);
    await look(page);
    await refused;
    await page.waitForTimeout(300);
    assert.match(await line(page), /^The water is 54 F/);
    assert.match(await page.locator("#freshness").innerText(), /^The latest measurement is from December 30, 9:59 am, 6[12] minutes ago\./);
  });
});

test("the row of the next hour is asked for in the last minute of this one, and the next year's in the last minutes of a year", async () => {
  await visit(DESKTOP, async (page) => {
    // 9:12 am: the rows end with the hour of 9 am (14:00 UTC) and its minute is at 9:59.
    assert.equal(asks(), 1);
    await advance(page, 46 * 60_000);
    await look(page);
    await page.waitForTimeout(300);
    assert.equal(asks(), 1, "at 9:58:20 there is a minute and a half left");
    const next = NOW + 46 * 60_000 + 50_000;
    answer = water(next);
    // The row of the hour that begins in 50 seconds is there already.
    answer.hours.push(row(Math.floor(next / HOUR) + 1, 12, 155));
    await advance(page, 50_000);
    await look(page);
    await page.waitForFunction(() => /^The water is 44 F/.test(document.querySelector("#line").textContent));
    await page.waitForFunction(() => document.querySelector("#freshness").textContent.includes("9:58 am"));
    assert.equal(asks(), 2, "at 9:59:10 the next hour is asked for");
    // Only what the page does not have: its last row is the one of 9 am.
    assert.deepEqual(asked.filter((path) => path.startsWith("/api/hours/")), ["/api/hours/2026", `/api/hours/2026?after=${Math.floor(NOW / HOUR)}`]);
    // The hour begins, and its row is the present.
    await advance(page, 60_000);
    await page.waitForFunction(() => /^The water is 54 F/.test(document.querySelector("#line").textContent));
  });
  const eve = Date.parse("2026-12-31T23:30:00Z");
  await visit(
    DESKTOP,
    async (page) => {
      assert.deepEqual(asked.filter((path) => path.startsWith("/api/hours/")), ["/api/hours/2026"]);
      await advance(page, 29 * 60_000 + 10_000);
      await look(page);
      await page.waitForTimeout(500);
      assert.deepEqual(asked.filter((path) => path.startsWith("/api/hours/")).slice(1).sort(), [`/api/hours/2026?after=${Math.floor(eve / HOUR)}`, "/api/hours/2027"]);
    },
    { at: eve, water: water(eve) },
  );
});

test("a year that begins while the page is open is in the list and in the chart of the counts", async () => {
  // 11:30 pm in Rhode Island on the last day of 2026, which is 2027 already in UTC.
  const eve = Date.parse("2027-01-01T04:30:00Z");
  await visit(
    DESKTOP,
    async (page) => {
      const first = () => page.locator("#year option").first().innerText();
      assert.match(await first(), /^2026/);
      assert.equal(await page.locator("#count-chart rect[data-year='2027']").count(), 0);
      answer = water(eve + HOUR);
      await advance(page, HOUR);
      await look(page);
      await page.waitForFunction(() => document.querySelector("#year").value === "2027");
      assert.match(await first(), /^2027/);
      assert.equal(await page.locator("#year option").count(), 10);
      assert.equal(await page.locator("#count-chart rect[data-year='2027']").count(), 1);
      assert.match(await page.locator("#count-chart tbody tr").last().textContent(), /^2027/);
    },
    { at: eve, water: water(eve) },
  );
});

test("after a failure the page waits 5 minutes before it asks again", async () => {
  await visit(DESKTOP, async (page) => {
    await advance(page, 47 * 60_000);
    answer = 503;
    const refused = page.waitForResponse((response) => response.status() === 503);
    await look(page);
    await refused;
    assert.equal(asks(), 2);
    await advance(page, 4 * 60_000);
    await look(page);
    await page.waitForTimeout(300);
    assert.equal(asks(), 2, "4 minutes on");
    // The answer is back, with the row of the next hour.
    const next = NOW + 47 * 60_000 + 4 * 60_000 + 90_000;
    answer = water(next, { temp: 12 });
    await advance(page, 90_000);
    await look(page);
    await page.waitForFunction(() => /^The water is 54 F/.test(document.querySelector("#line").textContent));
    assert.equal(asks(), 3, "5 minutes and a half on");
  });
});

test("a day after the file's has its own weather, and its own rain", async () => {
  const now = Date.parse("2027-01-05T15:00:00Z");
  const rain = { sky: "Light Rain", cloud: 100, precip: "rain", wind: 20 };
  // January 2, 2027 in Rhode Island is January 2 from 05:00 UTC.
  const first = Date.parse("2027-01-02T05:00:00Z") / HOUR;
  const wet = (hour) => (hour >= first && hour < first + 24 ? rain : { sky: "Clear", cloud: 0, precip: null, wind: 3 });
  const rows = water(now, { weather: wet, temp: (hour) => (hour >= first && hour < first + 24 ? 2 : 4) });
  await visit(
    DESKTOP,
    async (page) => {
      assert.match(await page.locator("#facts").innerText(), /^The weather at Quonset: clear\./);
      await page.evaluate(() => {
        location.hash = "#2027-01-02T12";
      });
      await page.waitForFunction(() => /^January 2, 2027, 12 pm/.test(document.querySelector("#when").textContent));
      assert.match(await page.locator("#facts").innerText(), /^The weather at Quonset: light rain\./);
      assert.match(await line(page), /^The water was 36 F/);
      assert.match(await page.locator("#scene").getAttribute("aria-label"), /The weather at Quonset: light rain\./);
      await page.evaluate(() => {
        location.hash = "#2027-01-03T12";
      });
      await page.waitForFunction(() => /^January 3, 2027, 12 pm/.test(document.querySelector("#when").textContent));
      assert.match(await page.locator("#facts").innerText(), /^The weather at Quonset: clear\./);
    },
    { at: now, water: rows },
  );
});

test("the animals that are there can be asked about, in the scene and with a button", async () => {
  await visit(
    DESKTOP,
    async (page) => {
      assert.equal(await page.getByRole("button", { name: "The ducks" }).count(), 0);
      await page.getByRole("button", { name: "The osprey" }).click();
      assert.match(await page.locator("#note").innerText(), /^An osprey\./);
      const box = await page.locator("#scene").boundingBox();
      const scale = box.height / 800;
      const left = Math.max(0, (box.width / scale - 1600) / 2);
      // The heron's body, over the pool left of the ladder's foot.
      await page.mouse.click(box.x + (312 + left) * scale, box.y + 420 * scale);
      assert.match(await page.locator("#note").innerText(), /^A great blue heron\./);
    },
    { hash: "#2020-04-24T16" },
  );
  await visit(DESKTOP, async (page) => {
    await page.getByRole("button", { name: "The ducks" }).click();
    assert.match(await page.locator("#note").innerText(), /^Hooded mergansers/);
    assert.equal(await page.getByRole("button", { name: "The heron" }).count(), 0);
  });
});

test("what is in the scene can be asked about, in a strip that does not move the page", async () => {
  for (const size of [DESKTOP, PHONE]) {
    await visit(size, async (page) => {
      assert.match(await page.locator("#note").innerText(), /^Tap one of these/);
      const top = async () => (await page.locator("#now").boundingBox()).y;
      const before = await top();
      const strip = await page.locator("#tell").boundingBox();
      const stage = await page.locator("#stage").boundingBox();
      assert.ok(Math.abs(strip.y - (stage.y + stage.height)) < 1, "the strip is directly under the scene");
      for (const thing of ["A herring", "The ladder", "The ramp", "The board", "The house"]) {
        await page.getByRole("button", { name: thing }).click();
        const note = await page.locator("#note").innerText();
        assert.ok(note.length > 40 && !/^Tap/.test(note), `${thing}: ${note}`);
        assert.equal(await top(), before, `${thing} moved the page`);
      }
    });
  }
});

test("it works at 320 px without a sideways page", async () => {
  await visit([320, 640], async (page) => {
    const wide = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    assert.ok(wide <= 0, `${wide} px too wide`);
    await page.locator("#year-chart").scrollIntoViewIfNeeded();
  }, { hash: "#2020-04-24T16", shot: "narrow" });
});

test("the page says so when the measurements cannot be fetched, and still shows the days it has", async () => {
  await visit(DESKTOP, async (page) => {
    assert.match(await page.locator("#freshness").innerText(), /could not be fetched.*December 29, 2026/);
    assert.match(await line(page), /^The water is \d+ F/);
  }, { water: 503, shot: "no-water" });
});

test("the age of the latest measurement is told", async () => {
  await visit(DESKTOP, async (page) => {
    assert.match(await page.locator("#freshness").innerText(), /^The latest measurement is from December 30, 9:1\d am, (a minute|\d+ minutes) ago\./);
  });
});

test("it works with the machine on UTC", async () => {
  await visit(DESKTOP, async (page) => {
    assert.match(await page.locator("#when").innerText(), /^December 30, 2026, 9:12 am Eastern/);
  }, { zone: "UTC" });
});
