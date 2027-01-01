// Uses the page of the places API in a browser, with made up answers. See bin/places-e2e.sh.

const assert = require("node:assert/strict");
const { readFile } = require("node:fs/promises");
const { extname, join } = require("node:path");
const { after, before, test } = require("node:test");
const { chromium } = require("playwright-core");

const WEB = join(__dirname, "../../../../static/places");
const OUT = process.env.OUT || join(__dirname, "../../../../local/places-e2e");
const TYPES = {
  ".html": "text/html",
  ".js": "text/javascript",
  ".css": "text/css",
  ".woff2": "font/woff2",
  ".bin": "application/octet-stream",
};
const PHONE = { width: 390, height: 844 };
const DESKTOP = { width: 1280, height: 900 };

const place = (name, state, county, lat, long, population, distance_miles = null) => ({
  name,
  state,
  county,
  zip: null,
  lat,
  long,
  population,
  distance_miles,
});
const NEWPORTS = [
  place("Newport", "RI", "Newport County", 41.49, -71.313, 25163),
  place("Newport", "KY", "Campbell County", 39.091, -84.496, 15273),
  place("Newport Lagoon", "OR", null, 44.637, -124.053, null),
];
const DENVER = [place("Denver", "CO", "Denver County", 39.739, -104.985, 715522, 65.3)];

/** What the stand-in answers: a list, or a status and a body, or "offline". */
const usual = (query) => {
  if (query.has("at")) return DENVER;
  return query.get("q").startsWith("Newport") ? NEWPORTS : [];
};

let browser;
before(async () => {
  browser = await chromium.launch({ executablePath: process.env.CHROME || undefined });
});
after(() => browser?.close());

/** Opens the page. `asked` has the queries that it sent. */
async function visit(use, { answer = usual, viewport = DESKTOP, dark = false, scripts = true } = {}) {
  const context = await browser.newContext({
    viewport,
    colorScheme: dark ? "dark" : "light",
    javaScriptEnabled: scripts,
    permissions: ["clipboard-read", "clipboard-write"],
  });
  const page = await context.newPage();
  const errors = [];
  const asked = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.route("**/*", async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === "/places") {
      asked.push(url.search);
      const made = await answer(url.searchParams);
      if (made === "offline") return route.abort();
      if (Array.isArray(made)) return route.fulfill({ json: { places: made, credit: "GeoNames" } });
      return route.fulfill(made);
    }
    if (!url.pathname.startsWith("/places/")) return route.fulfill({ status: 404 });
    const file = url.pathname.slice("/places/".length) || "index.html";
    return route.fulfill({ body: await readFile(join(WEB, file)), contentType: TYPES[extname(file)] });
  });
  await page.goto("https://places.test/places/");
  try {
    await use(page, asked);
    assert.deepEqual(errors, []);
  } finally {
    await context.close();
  }
}

const said = (page, text) => page.locator("#said").filter({ hasText: text }).waitFor();
const sign = (page) => page.locator("#sign").innerText();
/** The colors that are on the map, and how many pixels each has. */
const inks = (page) =>
  page.locator("#map").evaluate((canvas) => {
    const { data } = canvas.getContext("2d").getImageData(0, 0, canvas.width, canvas.height);
    const counts = {};
    for (let i = 0; i < data.length; i += 4) {
      if (data[i + 3] !== 255) continue;
      const ink = [data[i], data[i + 1], data[i + 2]].join();
      counts[ink] = (counts[ink] ?? 0) + 1;
    }
    return counts;
  });
const ink = async (page, name) =>
  page.locator("#map").evaluate((canvas, variable) => {
    const [r, g, b] = getComputedStyle(canvas).getPropertyValue(variable).trim().slice(1).match(/../g).map((h) => parseInt(h, 16));
    return [r, g, b].join();
  }, name);

test("it opens with a search done, on the sign, in the list, and on the map", async () => {
  for (const dark of [false, true]) {
    await visit(
      async (page, asked) => {
        await said(page, "3 places found");
        assert.deepEqual(asked, ["?q=Newport"]);
        assert.equal(await sign(page), "Newport, RI\nNewport County\nPopulation 25,163");
        assert.deepEqual(await page.locator("#list button").allInnerTexts(), [
          "Newport, RI Newport County",
          "Newport, KY Campbell County",
          "Newport Lagoon, OR",
        ]);
        assert.equal(await page.locator("#request").innerText(), "GET https://kominick.com/places?q=Newport");
        const shown = JSON.parse(await page.locator("#answer").innerText());
        assert.deepEqual(shown, { places: NEWPORTS, credit: "GeoNames" });
        await page.waitForFunction(() => document.fonts.status === "loaded");
        const seen = await inks(page);
        assert.ok(seen[await ink(page, "--dot")] > 1000, "the towns");
        assert.ok(seen[await ink(page, "--sign")] > 100, "the one on the sign");
        assert.ok(seen[await ink(page, "--mark")] > 50, "the others");
        await page.screenshot({ path: join(OUT, dark ? "wide-dark.png" : "wide.png"), fullPage: true });
      },
      { dark },
    );
  }
});

test("the map is drawn once it has room, and nothing fails before", async () => {
  await visit(async (page) => {
    await said(page, "3 places found");
    await page.waitForFunction(() => document.fonts.status === "loaded");
    const room = (display) => page.locator("main").evaluate((main, display) => (main.style.display = display), display);
    await room("none");
    await page.emulateMedia({ colorScheme: "dark" });
    // the page hears of both with the next frame
    await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
    await room("");
    const dot = await ink(page, "--dot");
    const drawn = async () => (await inks(page))[dot] > 1000;
    for (let i = 0; i < 100 && !(await drawn()); i += 1) await page.waitForTimeout(100);
    assert.ok(await drawn(), "the towns, in the colors that it has now");
  });
});

test("typing searches once the keys stop, and an example searches at once", async () => {
  await visit(async (page, asked) => {
    await said(page, "3 places found");
    // the page's clock stands still while the keys are pressed, however long that takes
    await page.clock.install({ time: 0 });
    await page.clock.pauseAt(1000);
    await page.locator("#q").fill("");
    await page.locator("#q").pressSequentially("Newport, R");
    await page.clock.runFor(149);
    assert.deepEqual(asked, ["?q=Newport"]);
    await page.clock.runFor(1);
    await page.waitForFunction(() => document.querySelector("#request").textContent.endsWith("Newport,+R"));
    await page.getByRole("button", { name: "Provedence" }).click();
    await said(page, "No place found.");
    assert.equal(await page.locator("#q").inputValue(), "Provedence");
    assert.equal(await page.locator("#sign").isVisible(), false);
    assert.equal(await page.locator("#list li").count(), 0);
    assert.deepEqual(asked, ["?q=Newport", "?q=Newport,+R", "?q=Provedence"]);
  });
});

test("a place in the list goes on the sign, by a click or the keys", async () => {
  await visit(async (page) => {
    await said(page, "3 places found");
    const rows = page.locator("#list button");
    await rows.nth(1).click();
    assert.equal(await sign(page), "Newport, KY\nCampbell County\nPopulation 15,273");
    await rows.nth(2).focus();
    await page.keyboard.press("Enter");
    assert.equal(await sign(page), "Newport Lagoon, OR");
    assert.deepEqual(await rows.evaluateAll((all) => all.map((b) => b.getAttribute("aria-pressed"))), ["false", "false", "true"]);
  });
});

test("a click on the map asks for the town of the spot", async () => {
  await visit(async (page, asked) => {
    await said(page, "3 places found");
    const box = await page.locator("#map").boundingBox();
    await page.mouse.click(box.x + box.width * 0.36, box.y + box.width * 0.27);
    await said(page, "1 place found");
    const [, lat, long] = /^\?at=(-?[\d.]+),(-?[\d.]+)$/.exec(asked.at(-1));
    assert.ok(lat > 35 && lat < 44 && long > -109 && long < -101, `${lat},${long} is about Colorado`);
    assert.equal(await page.locator("#q").inputValue(), `${lat}, ${long}`);
    assert.equal(await sign(page), "Denver, CO\nDenver County\nPopulation 715,522\n65.3 miles from these coordinates");
    assert.equal(await page.locator("#list li").count(), 0, "it is all on the sign");
    await page.screenshot({ path: join(OUT, "clicked.png") });
  });
});

test("it says why there is no answer", async () => {
  let made = [];
  const answer = () => made;
  await visit(
    async (page) => {
      await said(page, "No place found.");
      const again = async (next) => {
        made = next;
        await page.locator("#q").press("Enter");
      };
      await again({ status: 429, json: { error: "Too many searches. Try again in a few seconds." } });
      await said(page, "Too many searches. Try again in a few seconds.");
      assert.match(await page.locator("#answer").innerText(), /"error"/);
      await again("offline");
      await said(page, "No answer came. Check your connection and try again.");
      await again(NEWPORTS);
      await said(page, "3 places found");
      made = [];
      await page.locator("#q").fill("51.51, -0.13");
      await said(page, "No town within 50 miles.");
    },
    { answer },
  );
});

test("a late answer does not take the place of a newer one", async () => {
  let release;
  const held = new Promise((resolve) => (release = resolve));
  const answer = async (query) => {
    if (query.get("q") === "slow") await held;
    return query.get("q") === "Newport" ? NEWPORTS : [];
  };
  await visit(
    async (page, asked) => {
      await said(page, "3 places found");
      await page.locator("#q").fill("slow");
      await page.locator("#q").press("Enter");
      await page.locator("#q").fill("Newport");
      await page.locator("#q").press("Enter");
      await page.waitForFunction(() => document.querySelector("#request").textContent.endsWith("Newport"));
      release();
      await page.waitForTimeout(300);
      assert.ok(asked.includes("?q=slow"));
      assert.equal(await page.locator("#said").innerText(), "3 places found");
      assert.match(await sign(page), /^Newport, RI/);
    },
    { answer },
  );
});

test("the address can be copied", async () => {
  await visit(async (page) => {
    await said(page, "3 places found");
    await page.locator("#copy").click();
    await page.locator("#copy", { hasText: "Copied" }).waitFor();
    assert.equal(await page.evaluate(() => navigator.clipboard.readText()), "https://kominick.com/places?q=Newport");
    await page.locator("#copy", { hasText: "Copy address" }).waitFor();
  });
});

test("nothing is cut off on a phone, and what can be pressed is large enough", async () => {
  await visit(
    async (page) => {
      await said(page, "3 places found");
      await page.waitForFunction(() => document.fonts.status === "loaded");
      for (const width of [390, 320]) {
        await page.setViewportSize({ ...PHONE, width });
        await page.waitForTimeout(200);
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth), 0, `${width}`);
        const map = await page.locator("#map").evaluate((c) => [c.clientWidth, c.width / devicePixelRatio, c.clientHeight, c.height / devicePixelRatio]);
        assert.ok(Math.abs(map[0] - map[1]) <= 1 && Math.abs(map[2] - map[3]) <= 1, `the map is drawn for its size: ${map}`);
      }
      const cut = await page.locator("pre.wrap").evaluateAll((all) => all.map((p) => p.scrollWidth - p.clientWidth));
      assert.deepEqual(cut, [0, 0, 0], "the addresses are whole");
      const unreachable = await page.locator("pre").evaluateAll((all) => all.filter((p) => p.scrollWidth > p.clientWidth && p.tabIndex < 0).map((p) => p.textContent));
      assert.deepEqual(unreachable, [], "the keys reach what has to be scrolled");
      const heights = await page.locator(".examples button, #list button, #copy").evaluateAll((all) => all.map((b) => b.getBoundingClientRect().height));
      assert.ok(heights.every((h) => h >= 40), `${heights}`);
      await page.setViewportSize(PHONE);
      await page.waitForTimeout(200);
      await page.screenshot({ path: join(OUT, "phone.png"), fullPage: true });
    },
    { viewport: PHONE },
  );
});

test("without scripts the documentation is there, and the form still searches", async () => {
  await visit(
    async (page, asked) => {
      assert.equal(await page.locator("h2").count(), 6);
      assert.equal(await page.locator("pre", { hasText: "curl" }).innerText(), "curl 'https://kominick.com/places?q=Newport,+RI&limit=1'");
      await page.locator("#q").fill("02813");
      await page.locator("#q").press("Enter");
      await page.waitForURL("**/places?q=02813");
      assert.deepEqual(asked, ["?q=02813"]);
    },
    { scripts: false },
  );
});
