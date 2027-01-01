// Uses the page in a browser. See bin/unplugged-e2e.sh.

const assert = require("node:assert/strict");
const { readFile } = require("node:fs/promises");
const { createServer } = require("node:http");
const { extname, join } = require("node:path");
const { after, before, test } = require("node:test");
const { chromium } = require("playwright-core");

const WEB = join(__dirname, "../../../static/unplugged");
const TYPES = {
  ".html": "text/html",
  ".js": "text/javascript",
  ".css": "text/css",
  ".wasm": "application/wasm",
  ".woff2": "font/woff2",
};

const DESKTOP = [1440, 900];
/** Where the machine is narrow and its columns are still beside each other. */
const BETWEEN = [[1180, 800], [1024, 768], [820, 1180]];
const PHONE = [390, 844];
const NARROW = [320, 700];

let server;
let browser;
let requests = [];

before(async () => {
  server = createServer(async (request, response) => {
    const { pathname: path } = new URL(request.url, "http://x");
    requests.push(path);
    const file = join(WEB, path.endsWith("/") ? `${path}index.html` : path);
    const body = await readFile(file).catch(() => null);
    response.writeHead(body ? 200 : 404, { "content-type": TYPES[extname(file)] ?? "text/plain" });
    response.end(body);
  });
  await new Promise((ready) => server.listen(0, "127.0.0.1", ready));
  browser = await chromium.launch({ executablePath: process.env.CHROME || undefined });
});

after(async () => {
  await browser?.close();
  server?.close();
});

/** Opens the page and hands it to `use`. `pace=0` makes played examples and Run instant. */
async function visit([width, height], use, hash = "", { first = () => {}, pace = 0, reducedMotion = "no-preference" } = {}) {
  const context = await browser.newContext({
    viewport: { width, height },
    hasTouch: width < 600,
    reducedMotion,
    timezoneId: "UTC",
  });
  const page = await context.newPage();
  page.setDefaultTimeout(30_000);
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
  await page.addInitScript(first);
  requests = [];
  try {
    await page.goto(`http://127.0.0.1:${server.address().port}/?pace=${pace}${hash}`);
    await page.waitForSelector("body.ready");
    await use(page, { phone: width < 600 });
    assert.deepEqual(errors, []);
    assert.deepEqual(
      requests.filter((r) => !/^\/(|index\.html|app\.js|engine\.js|machine\.js|words\.js|worker\.js|style\.css|unplugged\.wasm|spline-sans(-mono)?\.woff2|favicon\.ico)$/.test(r)),
      [],
    );
  } finally {
    await context.close();
  }
}

const shots = (name) => join(process.env.OUT, `${name}.png`);

/** A screenshot after the transitions are over: scrolled to the top, to the element `at`, or as it is. */
async function snap(page, name, at, block = "start") {
  if (at !== null) {
    await page.evaluate(([selector, block]) => {
      if (selector) document.querySelector(selector).scrollIntoView({ block });
      else window.scrollTo(0, 0);
    }, [at, block]);
  }
  await page.waitForTimeout(600);
  await page.screenshot({ path: shots(name) });
}

const button = (page, name) => page.getByRole("button", { name, exact: true });

async function noOverflow(page) {
  const [scroll, client] = await page.evaluate(() => [
    document.documentElement.scrollWidth,
    document.documentElement.clientWidth,
  ]);
  assert.ok(scroll <= client, `the page is ${scroll} wide in ${client}`);
}

/** No button, line or select holds more than it shows. Blocks cut names on purpose. */
async function noCut(page) {
  const bad = await page.evaluate(() => {
    const out = [];
    const canvas = document.createElement("canvas").getContext("2d");
    for (const e of document.querySelectorAll("body *")) {
      if (e.closest("svg, .blk, .visually-hidden") || e.id === "tip") continue;
      const cs = getComputedStyle(e);
      if (cs.display === "none" || cs.display === "inline" || e.getClientRects().length === 0) continue;
      const name = `${e.tagName.toLowerCase()}${e.id ? `#${e.id}` : ""}${e.className ? `.${String(e.className).split(" ").join(".")}` : ""}`;
      if (e.scrollWidth > e.clientWidth + 1) out.push(`${name} is ${e.scrollWidth} wide in ${e.clientWidth}`);
      if (cs.overflowY !== "visible" && e.scrollHeight > e.clientHeight + 1) {
        out.push(`${name} is ${e.scrollHeight} high in ${e.clientHeight}`);
      }
      if (e.tagName === "SELECT") {
        canvas.font = `${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily}`;
        const widest = Math.max(...[...e.options].map((o) => canvas.measureText(o.textContent).width));
        const room = e.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight) - 24;
        if (widest > room) out.push(`${name}: its longest option is ${Math.ceil(widest)} wide in ${Math.floor(room)}`);
      }
    }
    return out;
  });
  assert.deepEqual(bad, []);
}

const state = (page) => page.evaluate(() => window.unplugged.state);
const picks = (page) => page.evaluate(() => window.unplugged.picks);

/** Waits until the recovery or the payment that is under way is done. */
async function finish(page) {
  await page.waitForFunction(() => window.unplugged.state.task === "idle" && !window.unplugged.running);
}

const said = async (page) => [await page.locator("#say").textContent(), await page.locator("#now").textContent()];

async function stepTimes(page, n) {
  for (let i = 0; i < n; i++) await button(page, "Next step").click();
}

/** Pulls the plug after three steps of the first puzzle, whose log writes are not synced yet. */
async function cutEarly(page) {
  await stepTimes(page, 3);
  await button(page, "Pull the plug").click();
  await page.locator(".blk.choose").first().waitFor({ state: "visible" });
}

const fixIt = (page) => page.locator("#part-fix").click();

test("the page opens on the first puzzle and lists seven", async () => {
  await visit(DESKTOP, async (page) => {
    assert.equal(await page.title(), "Unplugged");
    assert.equal(await page.locator("#puzzles li").count(), 7);
    assert.equal(await page.locator("#task-title").textContent(), "Confirmed too early");
    assert.match(await page.locator("#task-text").textContent(), /^This version tells the customer .* find a moment to pull the plug/);
    assert.match(await page.locator(".intro").textContent(), /^\s*A small bank keeps its accounts in a database\./);
    assert.deepEqual(await said(page), ["Next: Ana pays Ben 10.", "Press Next step to see what the database does first."]);
    assert.equal(await page.locator("#memory .page").count(), 4);
    assert.equal(await page.locator("#total").textContent(), "200");
    assert.equal(await page.locator("#check-row").isHidden(), true);
    assert.equal(await page.locator("#more").isHidden(), true);
    await noOverflow(page);
  });
});

/** Adds up how far things move while the page loads, as the browser measures it (0 is nothing), with a slow engine. */
function watchMoves() {
  window.moves = [];
  new PerformanceObserver((list) => {
    for (const e of list.getEntries()) {
      if (!e.hadRecentInput) window.moves.push({ value: e.value, what: e.sources.map((s) => s.node?.id || s.node?.className || s.node?.nodeName) });
    }
  }).observe({ type: "layout-shift", buffered: true });
  const ask = window.fetch.bind(window);
  window.fetch = async (...args) => {
    await new Promise((done) => setTimeout(done, 400));
    return ask(...args);
  };
}

test("nothing moves while the page loads", async () => {
  for (const size of [DESKTOP, PHONE]) {
    await visit(
      size,
      async (page) => {
        await page.waitForTimeout(300);
        const moves = await page.evaluate(() => window.moves);
        assert.ok(moves.reduce((sum, m) => sum + m.value, 0) < 0.03, `at ${size}: ${JSON.stringify(moves)}`);
        assert.equal(await page.locator("footer").isVisible(), true);
      },
      "",
      { first: watchMoves },
    );
  }
});

/** The button that is filled in as the one to press next. */
const pressNext = (page) => page.locator("#controls .press:visible");

test("the first puzzle says what to press until it has been broken and repaired", async () => {
  for (const size of [DESKTOP, PHONE]) {
    await visit(size, async (page) => {
      const cards = () => page.locator("#design .flow li").evaluateAll((all) => all.map((li) => li.className));
      assert.deepEqual(await cards(), ["next", "later", "later", "later"]);
      assert.equal(await page.locator("#steps-title").textContent(), "Ana pays Ben 10, step by step");
      for (const now of [/^The striped blocks are written, but may not be/, /^This record marks the payment as complete/]) {
        assert.equal(await pressNext(page).textContent(), "Next step");
        await pressNext(page).click();
        assert.match((await said(page))[1], now);
      }
      await pressNext(page).click();
      assert.deepEqual(await said(page), [
        "Told the customer that the payment is done.",
        "The customer has been told, but the blocks with the payment are still striped. Pull the plug now.",
      ]);
      assert.deepEqual(await cards(), ["done", "done", "done", "next"]);
      assert.equal(await pressNext(page).textContent(), "Pull the plug");
      await pressNext(page).click();
      assert.deepEqual(await cards(), ["done", "done", "done", "never"]);
      assert.match((await said(page))[1], /leave them as they are and plug it back in\.$/);
      assert.equal(await pressNext(page).textContent(), "Plug it back in");
      await pressNext(page).click();
      await page.locator("#news.failed").waitFor();
      assert.equal(await pressNext(page).textContent(), "Now fix it");
      await pressNext(page).click();
      assert.equal(await page.locator("#part-fix").getAttribute("aria-pressed"), "true");
      assert.match(await page.locator("#task-text").textContent(), /^Change the steps so that no power failure/);
      // The mistake is in the steps of a payment, so the rest of the design is folded away.
      assert.equal(await page.locator("#more").evaluate((e) => e.open), false);
      await page.getByRole("button", { name: "Move later: Confirm the payment" }).click();
      await button(page, "Check it").click();
      await page.locator("#next").waitFor({ state: "visible" });
      await page.locator("#next").click();
      assert.equal(await page.locator("#task-title").textContent(), "Straight to the file");
      assert.equal(await page.locator("#part-break").getAttribute("aria-pressed"), "true");
    });
  }
});

test("the first puzzle says what to do differently after a power failure that did no harm", async () => {
  const cases = [
    [1, null, /^The customer had not been told that the payment is done\. Start again/],
    [4, null, /^The log was on the disk already\. Start again and pull the plug one step sooner\.$/],
    [3, "All of them", /^You let the whole payment reach the disk\. Start again/],
  ];
  await visit(DESKTOP, async (page) => {
    for (const [steps, choice, now] of cases) {
      await stepTimes(page, steps);
      await button(page, "Pull the plug").click();
      if (choice) await button(page, choice).click();
      await button(page, "Plug it back in").click();
      await page.locator("#news.fine").waitFor();
      const [say, then] = await said(page);
      assert.equal(say, "Nothing was lost.");
      assert.match(then, now);
      assert.equal(await pressNext(page).textContent(), "Start again");
      await pressNext(page).click();
      assert.equal((await state(page)).steps, 0);
    }
    // Going past the moment says so too.
    await stepTimes(page, 4);
    assert.match((await said(page))[1], /^This payment is safe now\. Go on to the next one/);
  });
});

test("the other puzzles say what can be lost, and not where the mistake is", async () => {
  await visit(DESKTOP, async (page) => {
    assert.deepEqual(await said(page), ["Next: Ana pays Finn 10.", "Press Next step to begin."]);
    await stepTimes(page, 1);
    assert.match((await said(page))[1], /^The \d+ striped blocks may not be on the disk yet\. A power failure now can lose any of them\.$/);
    await stepTimes(page, 1);
    assert.deepEqual(await said(page), [
      "Synced the data file. Everything written to it is on the disk now.",
      "Everything written so far is on the disk.",
    ]);
    await stepTimes(page, 1);
    assert.match((await said(page))[1], /^That was the last payment\./);
    assert.equal(await page.locator("#step").isDisabled(), true);
    assert.equal(await page.locator("#run").isDisabled(), true);
  }, "#2");
});

test("one button at most is filled in, and it can be pressed", async () => {
  await visit(DESKTOP, async (page) => {
    for (const hash of ["1", "2", "5", "7"]) {
      await page.evaluate((h) => (location.hash = h), hash);
      await page.waitForFunction((n) => window.unplugged.open === n, Number(hash) - 1);
      for (let n = 0; n < 12; n++) {
        const filled = await pressNext(page).all();
        assert.equal(filled.length, 1, `puzzle ${hash} after ${n} steps`);
        assert.equal(await filled[0].isEnabled(), true);
        if (await page.locator("#step").isDisabled()) break;
        await button(page, "Next step").click();
      }
    }
  });
});

test("the cards follow the emptying of the log and the recovery", async () => {
  await visit(DESKTOP, async (page) => {
    const title = () => page.locator("#steps-title").textContent();
    const whats = () => page.locator("#design .what").allTextContents();
    await button(page, "Finish the payment").click();
    await finish(page);
    await button(page, "Finish the payment").click();
    await finish(page);
    assert.equal(await title(), "Ema pays Finn 5, step by step");
    assert.equal(await page.locator("#design li.done").count(), 4);
    await button(page, "Next step").click();
    assert.equal(await title(), "Empty the log, step by step");
    assert.equal(await page.locator("#design li.done").count(), 1);
    await button(page, "Pull the plug").click();
    await button(page, "Plug it back in").click();
    assert.equal(await title(), "What the database does when the power is back");
    assert.equal((await whats())[0], "Read the log");
    await finish(page);
    assert.equal(await page.locator("#design li.done").count(), (await whats()).length);
  }, "#5");
});

test("the log shows its used sectors and the data file its pages as pairs", async () => {
  await visit(DESKTOP, async (page) => {
    const log = await page.locator("#log .blk").count();
    assert.ok(log >= 12 && log % 12 === 0 && log < 40, `${log} sectors of the log are shown`);
    assert.equal(await page.locator("#log-used").textContent(), "1 of 40 blocks is in use.");
    await stepTimes(page, 1);
    assert.equal(await page.locator("#log-used").textContent(), "4 of 40 blocks are in use.");
    await button(page, "Start again").click();
    const pages = await page.locator("#data .pg").count();
    assert.ok(pages >= 1 && pages < 32);
    assert.equal(await page.locator("#data .pg .blk").count(), 2 * pages);
    assert.match(await page.locator("#data .pg h3").first().textContent(), /^Page \d+$/);
    const texts = await page.locator("#data .blk .txt").allTextContents();
    assert.ok(texts.some((t) => /Ana \d+/.test(t)), texts.join(" | "));
    assert.ok(!texts.some((t) => /\b(i1|1b|H|C)\b/.test(t)));
    // Twelve blocks to a row, or six on a phone.
    const row = await page.evaluate(() => {
      const tops = [...document.querySelectorAll("#log .blk")].map((b) => b.getBoundingClientRect().top);
      return tops.filter((t) => t === tops[0]).length;
    });
    assert.equal(row, 12);
    const box = await page.locator("#log .blk").first().boundingBox();
    assert.ok(box.width >= 50 && box.height >= 54, `${box.width}x${box.height}`);
  });
  await visit(PHONE, async (page) => {
    const row = await page.evaluate(() => {
      const tops = [...document.querySelectorAll("#log .blk")].map((b) => b.getBoundingClientRect().top);
      return tops.filter((t) => t === tops[0]).length;
    });
    assert.equal(row, 6);
    const perRow = await page.evaluate(() => {
      const tops = [...document.querySelectorAll("#data .pg")].map((b) => b.getBoundingClientRect().top);
      return tops.filter((t) => t === tops[0]).length;
    });
    assert.ok(perRow <= 3);
  });
});

test("the rows of the log are full after the window gets narrower", async () => {
  await visit(DESKTOP, async (page) => {
    const blocks = () => page.locator("#log .blk").count();
    assert.equal(await blocks(), 12);
    await page.setViewportSize({ width: 1024, height: 768 });
    await page.waitForFunction(() => document.querySelectorAll("#log .blk").length === 8);
    await page.setViewportSize({ width: 390, height: 844 });
    await page.waitForFunction(() => document.querySelectorAll("#log .blk").length === 6);
  });
});

test("a puzzle can be opened from the address, and the address follows the puzzle", async () => {
  await visit(DESKTOP, async (page) => {
    assert.equal(await page.locator("#task-title").textContent(), "Ahead of the log");
    await page.locator("#puzzles li button").nth(5).click();
    assert.equal(await page.locator("#task-title").textContent(), "Old records");
    assert.equal(new URL(page.url()).hash, "#6");
    await button(page, "Workbench").click();
    assert.equal(new URL(page.url()).hash, "#workbench");
    await page.goBack().catch(() => {});
  }, "#3");
});

test("a block shows what it holds on focus", async () => {
  await visit(DESKTOP, async (page) => {
    const block = page.locator('#data .blk[data-sector="2"]');
    await block.focus();
    const tip = page.locator("#tip");
    await tip.waitFor({ state: "visible" });
    assert.match(await tip.textContent(), /^Data file, block 3\. On the disk: .*Ana 30/);
    await page.keyboard.press("Escape");
    await tip.waitFor({ state: "hidden" });
  });
});

test("the payments follow what is under way", async () => {
  await visit(DESKTOP, async (page) => {
    await stepTimes(page, 1);
    assert.match(await page.locator("#say").textContent(), /^Wrote page \d with the new balances to the log\.$/);
    const items = await page.locator("#payments li").allTextContents();
    assert.match(items[0], /under way/);
    assert.match(items[1], /waiting/);
  }, "#1");
});

test("break it by hand: a confirmed payment is lost", async () => {
  await visit(DESKTOP, async (page) => {
    await cutEarly(page);
    // Memory is dark and empty.
    assert.equal(await page.locator("#memory.dark").count(), 1);
    assert.equal(await page.locator("#step").isHidden(), true);
    assert.equal(await page.locator("#say").textContent(), "The power is out, and everything in memory is gone.");
    await button(page, "None of them").click();
    await button(page, "Plug it back in").click();
    await page.locator("#news.failed").waitFor();
    assert.equal(await page.locator("#say").textContent(), "Ana's payment of 10 to Ben was confirmed, and it is gone.");
    assert.equal(await page.locator("#step").isHidden(), true);
    assert.equal(await page.locator("#result-fix").isVisible(), true);
    assert.match((await page.locator("#payments li").allTextContents())[0], /lost/);
  }, "#1");
});

test("a wrong total says what it should be", async () => {
  await visit(DESKTOP, async (page) => {
    // The first of the two pages reaches the disk and the second doesn't.
    await stepTimes(page, 1);
    await button(page, "Pull the plug").click();
    assert.match((await said(page))[1], /^The \d+ blocks with an orange edge may or may not have reached the disk\. Press the ones that did/);
    await page.locator("#data .blk.choose").first().click();
    assert.match((await said(page))[1], /^1 of the \d+ writes reached the disk\./);
    await button(page, "Plug it back in").click();
    await page.locator("#news.failed").waitFor();
    assert.match(await page.locator("#say").textContent(), /^There are \d+ coins now\. There should be 200\.$/);
    assert.match(await page.locator("#total.wrong").textContent(), /^\d+, should be 200$/);
  }, "#2");
});

test("the verdict goes with the next step", async () => {
  await visit(DESKTOP, async (page) => {
    await stepTimes(page, 1);
    await button(page, "Pull the plug").click();
    await button(page, "Plug it back in").click();
    await page.locator("#news.fine").waitFor();
    await button(page, "Next step").click();
    assert.equal(await page.locator("#news.fine").count(), 0);
    await button(page, "Finish the payment").click();
    await finish(page);
    assert.equal(await page.locator("#news.fine").count(), 0);
  }, "#1");
});

test("with nothing waiting, the power out says so", async () => {
  await visit(DESKTOP, async (page) => {
    await button(page, "Pull the plug").click();
    assert.equal((await said(page))[1], "Everything written was on the disk already. Plug it back in.");
    assert.equal(await page.locator(".blk.choose").count(), 0);
    assert.equal(await page.locator("#shuffle").isHidden(), true);
    await button(page, "Plug it back in").click();
  }, "#2");
});

test("choosing on a block with the mouse", async () => {
  await visit(DESKTOP, async (page) => {
    await cutEarly(page);
    const blocks = page.locator(".blk.choose");
    assert.ok((await blocks.count()) >= 2);
    assert.ok((await page.locator(".blk.dim").count()) > 0);
    const dim = page.locator(".blk.dim").first();
    assert.equal(await dim.getAttribute("tabindex"), "-1");
    assert.equal(await dim.getAttribute("aria-disabled"), "true");
    const first = blocks.first();
    assert.match(await first.getAttribute("aria-label"), /^Log, block \d+\. Nothing reached the disk, which holds: Empty\. Press to let a write reach the disk: Start of a record/);
    assert.deepEqual((await picks(page)).slice(0, 2), [0, 0]);
    await first.click();
    assert.equal((await picks(page))[0], 1);
    assert.equal(await first.getAttribute("class").then((c) => c.includes("reached")), true);
    assert.match(await first.getAttribute("aria-label"), /A write reached the disk/);
    assert.match(await first.locator(".badge").textContent(), /^on disk$/);
    await first.click();
    assert.equal((await picks(page))[0], 0);
    assert.equal(await first.getAttribute("class").then((c) => c.includes("kept")), true);
    assert.match(await first.locator(".badge").textContent(), /^lost$/);
    await button(page, "All of them").click();
    assert.ok((await picks(page)).every((p) => p === 1));
    await button(page, "None of them").click();
    assert.ok((await picks(page)).every((p) => p === 0));
    await button(page, "Plug it back in").click();
  }, "#1");
});

test("with the power out each block says what was written, whether it is lost or not", async () => {
  await visit(DESKTOP, async (page) => {
    await stepTimes(page, 2);
    const written = await page.locator(".blk.pend .txt").allTextContents();
    assert.ok(written.includes("Commit"), written.join(" | "));
    await button(page, "Pull the plug").click();
    const texts = () => page.locator(".blk.choose .txt").allTextContents();
    assert.deepEqual(await texts(), written);
    assert.deepEqual(new Set(await page.locator(".blk.choose .badge").allTextContents()), new Set(["lost"]));
    assert.equal(await page.locator("#log-used").textContent(), "");
    await button(page, "All of them").click();
    assert.deepEqual(await texts(), written);
    assert.deepEqual(new Set(await page.locator(".blk.choose .badge").allTextContents()), new Set(["on disk"]));
  }, "#4");
});

test("records from before the log was emptied are pale, also when the database can't tell them apart", async () => {
  for (const hash of ["#6", "#7"]) {
    await visit(DESKTOP, async (page) => {
      const old = () => page.locator("#log .blk.old").count();
      for (const name of ["Finish the payment", "Finish the payment"]) {
        await button(page, name).click();
        await finish(page);
      }
      assert.equal(await old(), 0);
      assert.equal(await page.locator("#key-old").isHidden(), true);
      const { used } = await state(page);
      await button(page, "Finish").click();
      await finish(page);
      assert.equal(await old(), used - 1);
      assert.equal(await page.locator("#key-old").isVisible(), true);
      await stepTimes(page, 1);
      assert.equal(await old(), used - (await state(page)).used);
    }, hash);
  }
});

test("a page in memory says whether it is in the data file", async () => {
  const changed = (page) => page.locator("#memory .page.dirty").count();
  await visit(DESKTOP, async (page) => {
    assert.equal(await changed(page), 0);
    // This version writes payments to the data file.
    await stepTimes(page, 1);
    assert.equal(await changed(page), 0);
  }, "#2");
  await visit(DESKTOP, async (page) => {
    await stepTimes(page, 4);
    assert.equal(await changed(page), 1);
  }, "#1");
});

test("the payments and the accounts stay in view beside the machine", async () => {
  for (const size of [DESKTOP, BETWEEN[1]]) {
    await visit(size, async (page) => {
      await cutEarly(page);
      await page.waitForTimeout(700);
      assert.ok(await page.evaluate(() => window.scrollY > 0));
      for (const id of ["payments", "accounts"]) {
        const box = await page.locator(`#${id}`).boundingBox();
        assert.ok(box.y >= 0 && box.y + box.height <= size[1], `${id} at ${box.y}, ${size}`);
      }
    }, "#1");
  }
});

test("the page is as short after the workbench as it was before", async () => {
  for (const size of [DESKTOP, PHONE]) {
    await visit(size, async (page) => {
      const height = () => page.evaluate(() => document.documentElement.scrollHeight);
      const go = async (hash) => {
        await page.evaluate((h) => (location.hash = h), hash);
        await page.waitForFunction((h) => window.unplugged.open === (h === "workbench" ? "bench" : Number(h) - 1), hash);
      };
      const before = await height();
      await go("workbench");
      assert.ok((await height()) > before);
      await go("1");
      assert.equal(await height(), before);
    }, "#1");
  }
});

test("the title of the task is clear of its text", async () => {
  for (const size of [DESKTOP, ...BETWEEN, PHONE]) {
    for (const hash of ["#1", "#workbench"]) {
      await visit(size, async (page) => {
        const title = await page.locator("#task-title").boundingBox();
        const text = await page.locator("#task-text").boundingBox();
        assert.ok(text.y >= title.y + title.height, `${hash} ${size}`);
        assert.ok(text.width > 0.5 * (await page.locator(".task").boundingBox()).width, `${hash} ${size}`);
      }, hash);
    }
  }
});

test("the last puzzle leads to the workbench, and says when all are solved", async () => {
  const solve = async (page) => {
    await fixIt(page);
    await button(page, "Show me a repair").click();
    await button(page, "Check it").click();
    await page.locator("#check-out.passed").waitFor();
  };
  await visit(DESKTOP, async (page) => {
    await solve(page);
    assert.equal(await page.locator("#why .all").count(), 0);
    await button(page, "Open the workbench").click();
    assert.equal(await page.locator("#task-title").textContent(), "Workbench");
  }, "#7");
  await visit(
    DESKTOP,
    async (page) => {
      await solve(page);
      assert.match(await page.locator("#why .all").textContent(), /^You have solved all seven\./);
    },
    "#3",
    { first: () => localStorage.setItem("unplugged.solved", "[0,1,3,4,5,6]") },
  );
});

test("choosing on a block with the keyboard", async () => {
  await visit(DESKTOP, async (page) => {
    await cutEarly(page);
    const first = page.locator(".blk.choose").first();
    await first.focus();
    await page.keyboard.press("Enter");
    assert.equal((await picks(page))[0], 1);
    assert.equal(await page.evaluate(() => document.activeElement.classList.contains("choose")), true);
    await page.keyboard.press("Space");
    assert.equal((await picks(page))[0], 0);
    await page.keyboard.press("Tab");
    await page.keyboard.press("Enter");
    assert.equal((await picks(page))[1], 1);
    // Blocks that cannot be chosen are skipped by Tab.
    const reachable = await page.evaluate(() => [...document.querySelectorAll(".blk")].filter((b) => b.tabIndex >= 0).length);
    assert.equal(reachable, await page.locator(".blk.choose").count());
  }, "#1");
});

test("choosing on a block by touch", async () => {
  await visit(PHONE, async (page) => {
    await cutEarly(page);
    const blocks = page.locator(".blk.choose");
    await blocks.first().tap();
    assert.equal((await picks(page))[0], 1);
    await blocks.nth(1).tap();
    assert.equal((await picks(page))[1], 1);
    await blocks.first().tap();
    assert.equal((await picks(page))[0], 0);
  }, "#1");
});

test("with the power out the controls and the sectors are in view without scrolling", async () => {
  await visit(DESKTOP, async (page) => {
    await cutEarly(page);
    await page.waitForTimeout(700);
    const seen = await page.evaluate(() => {
      const r = (s) => document.querySelector(s).getBoundingClientRect();
      const inView = (s) => r(s).top >= 0 && r(s).bottom <= window.innerHeight;
      return {
        scroll: window.scrollY,
        bar: inView("#bar"),
        log: inView("#log .blk"),
        data: inView("#data .blk"),
        choose: inView(".blk.choose"),
        barBottom: r("#bar").bottom,
        logTop: r("#log .blk").top,
        dataBottom: r("#data .blk").bottom,
      };
    });
    assert.deepEqual([seen.bar, seen.log, seen.data, seen.choose], [true, true, true, true], JSON.stringify(seen));
    assert.ok(seen.logTop >= seen.barBottom, "the sectors are below the bar");
  }, "#1");
  for (const size of [PHONE, NARROW]) {
    await visit(size, async (page) => {
      await cutEarly(page);
      await page.waitForFunction(() => {
        const b = document.querySelector(".blk.choose").getBoundingClientRect();
        const bar = document.getElementById("bar").getBoundingClientRect();
        return b.top >= 0 && b.bottom <= bar.top;
      });
      const bar = await page.locator("#bar").boundingBox();
      assert.ok(Math.abs(bar.y + bar.height - size[1]) < 2, "the controls are at the bottom of the screen");
      for (const id of ["plug-in", "shuffle", "all", "none", "again", "now"]) {
        const box = await page.locator(`#${id}`).boundingBox();
        assert.ok(box.y >= bar.y && box.y + box.height <= size[1], id);
      }
    }, "#1");
  }
});

test("fix it: moving the confirmation passes and marks the puzzle solved", async () => {
  await visit(DESKTOP, async (page) => {
    await fixIt(page);
    await button(page, "Check it").click();
    await page.locator("#show").waitFor({ state: "visible" });
    assert.match(await page.locator("#check-text").textContent(), /^Found a way to lose a payment, after [\d,]+ tries\.$/);
    // The confirmation goes after the sync of the log.
    await page.getByRole("button", { name: "Move later: Confirm the payment" }).first().click();
    await button(page, "Check it").click();
    await page.waitForFunction(() => /Every confirmed payment survived/.test(document.getElementById("check-text").textContent));
    const text = await page.locator("#check-text").textContent();
    assert.match(text, /^Tried [\d,]+ ways to lose power\. Every confirmed payment survived\. Each payment takes 1 sync\.$/);
    assert.match(await page.locator("#why").textContent(), /The log was still waiting to be written when the payment was confirmed\./);
    assert.match(await page.locator("#puzzles li").nth(0).textContent(), /solved/);
    assert.equal(await page.evaluate(() => localStorage.getItem("unplugged.solved")), "[0]");
    const next = page.locator("#next");
    assert.equal(await next.isVisible(), true);
    await next.click();
    assert.equal(await page.locator("#task-title").textContent(), "Straight to the file");
  }, "#1");
});

test("a repaired design passing shows why, in view", async () => {
  await visit(PHONE, async (page) => {
    await fixIt(page);
    await page.getByRole("button", { name: "Move later: Confirm the payment" }).first().click();
    await button(page, "Check it").click();
    await page.waitForFunction(() => /Every confirmed payment survived/.test(document.getElementById("check-text").textContent));
    await page.waitForFunction(() => {
      const r = document.getElementById("why").getBoundingClientRect();
      return r.top >= 0 && r.top < window.innerHeight;
    });
  }, "#1");
});

test("a design that never confirms is refused", async () => {
  await visit(DESKTOP, async (page) => {
    await fixIt(page);
    await page.getByRole("button", { name: "Remove: Confirm the payment" }).first().click();
    await button(page, "Check it").click();
    await page.locator("#show").waitFor({ state: "visible" });
    assert.match(await page.locator("#check-text").textContent(), /^Found a payment that is never confirmed, after [\d,]+ tries?\.$/);
    await button(page, "Show me").click();
    await page.locator("#news.failed").waitFor();
    assert.deepEqual(await said(page), ["The payment was never confirmed.", "Change the steps and check them again."]);
    assert.equal((await state(page)).power, true);
  }, "#1");
});

test("show me a repair puts in steps that pass, for every puzzle", async () => {
  await visit(DESKTOP, async (page) => {
    for (let n = 1; n <= 7; n++) {
      await page.evaluate((h) => (location.hash = h), String(n));
      await page.waitForFunction((i) => window.unplugged.open === i, n - 1);
      await fixIt(page);
      assert.equal(await button(page, "Undo my changes").isDisabled(), true);
      await button(page, "Show me a repair").click();
      assert.match(await page.locator("#check-text").textContent(), /\. Press Check it to see whether it works\.$/);
      await button(page, "Check it").click();
      await page.locator("#check-out.passed").waitFor();
      assert.equal(await page.locator("#why").isVisible(), true);
      // What is not in the steps of a payment is in view when that is where the mistake is.
      assert.equal(await page.locator("#more").evaluate((e) => e.open), n > 3, `puzzle ${n}`);
      await button(page, "Undo my changes").click();
      assert.equal(await page.locator("#check-out").isHidden(), true);
    }
  });
});

test("the focus goes with a step that is moved, and stays in the controls", async () => {
  await visit(DESKTOP, async (page) => {
    const focused = () => page.evaluate(() => document.activeElement.getAttribute("aria-label") ?? document.activeElement.textContent);
    await stepTimes(page, 3);
    await page.locator("#pull").focus();
    await page.keyboard.press("Enter");
    assert.equal(await focused(), "Plug it back in");
    await page.keyboard.press("Enter");
    await page.locator("#news.failed").waitFor();
    assert.equal(await focused(), "Now fix it");
    await page.keyboard.press("Enter");
    await page.getByRole("button", { name: "Move earlier: Sync the log" }).focus();
    await page.keyboard.press("Enter");
    assert.equal(await focused(), "Move earlier: Sync the log");
    await page.keyboard.press("Enter");
    await page.keyboard.press("Enter");
    // At the front it can only go the other way.
    assert.equal(await focused(), "Move later: Sync the log");
  }, "#1");
});

test("a repair that fits only its own payments is refused, and show me plays the other payments", async () => {
  await visit(DESKTOP, async (page) => {
    const found = await page.evaluate(() => {
      const S = window.unplugged;
      for (const [i, p] of S.puzzles.entries()) {
        const checker = S.engine.checker(p.design, S.list);
        let r;
        do r = checker.run(2000);
        while (r.state === "running");
        if (r.state === "failed" && !r.failure.own) return i;
      }
      return -1;
    });
    assert.ok(found >= 0, "a design of the puzzles passes this one's payments and fails others");
    await fixIt(page);
    await page.evaluate((i) => {
      const S = window.unplugged;
      S.design = { ...S.puzzles[i].design, pay: [...S.puzzles[i].design.pay], empty: [...S.puzzles[i].design.empty] };
    }, found);
    await button(page, "Check it").click();
    await page.locator("#show").waitFor({ state: "visible" });
    const text = await page.locator("#check-text").textContent();
    assert.match(text, /^With other payments: .+ (pays|opens an account for) .+\. Found a way to /);
    await button(page, "Show me").click();
    await page.locator("#news.failed").waitFor();
    const played = await page.evaluate(() => window.unplugged.state.payments.map((p) => p.text));
    const asked = text.match(/^With other payments: (.+)\. Found/)[1].split(", ");
    assert.deepEqual(played, asked);
  }, "#2");
});

test("the checker's example plays on the machine", async () => {
  await visit(DESKTOP, async (page) => {
    await fixIt(page);
    await button(page, "Check it").click();
    await button(page, "Show me").waitFor({ state: "visible" });
    await button(page, "Show me").click();
    await page.locator("#news.failed").waitFor();
    assert.match(await page.locator("#say").textContent(), /confirmed, and it is gone|There are \d+ coins now|can't be read|never confirmed/);
  }, "#4");
});

test("show me how plays an example while breaking it", async () => {
  await visit(DESKTOP, async (page) => {
    for (let n = 1; n <= 7; n++) {
      await page.evaluate((h) => (location.hash = h), String(n));
      await page.waitForFunction((i) => window.unplugged.open === i, n - 1);
      await button(page, "Show me how to break it").click();
      await page.locator("#news.failed").waitFor();
      assert.match(await page.locator("#how-text").textContent(), /^Found a way to/);
      assert.equal(await page.locator("#result-fix").isVisible(), true);
    }
  });
});

test("an example says what it does, and stops when the visitor uses a control", async () => {
  await visit(DESKTOP, async (page) => {
    await button(page, "Show me how to break it").click();
    await page.waitForFunction(() => window.unplugged.playing === "settled");
    assert.match((await said(page))[1], /^(None|\d+) of the \d+ writes reached the disk\.$/);
    assert.equal(await page.locator("#all").isHidden(), true);
    assert.equal(await pressNext(page).count(), 0);
    await button(page, "Start again").click();
    await page.waitForTimeout(1500);
    const s = await state(page);
    assert.deepEqual([s.power, s.steps], [true, 0]);
    assert.equal(await pressNext(page).textContent(), "Next step");
  }, "#1", { pace: 300 });
});

test("the power can be cut during the recovery", async () => {
  await visit(DESKTOP, async (page) => {
    await stepTimes(page, 3);
    await button(page, "Pull the plug").click();
    await button(page, "At random").click();
    await button(page, "All of them").click();
    await button(page, "Plug it back in").click();
    assert.equal((await state(page)).task, "recovery");
    await button(page, "Stop").click();
    await button(page, "Next step").click();
    assert.equal((await state(page)).task, "recovery");
    await button(page, "Pull the plug").click();
    assert.equal((await state(page)).power, false);
    await button(page, "Plug it back in").click();
    await finish(page);
    const s = await state(page);
    assert.equal(s.verdict.text, await page.locator("#say").textContent());
  }, "#3", { pace: 700 });
});

test("pulling the plug while the steps go on stops them", async () => {
  await visit(DESKTOP, async (page) => {
    await button(page, "Finish the payment").click();
    assert.equal(await button(page, "Stop").count(), 1);
    await button(page, "Pull the plug").click();
    const s = await state(page);
    assert.equal(s.power, false);
    assert.ok(s.steps < 4, "it stopped in the middle of the payment");
    await page.waitForTimeout(1200);
    assert.equal((await state(page)).steps, s.steps);
  }, "#2", { pace: 700 });
});

test("the workbench takes payments, empties the log, and checks the design", async () => {
  await visit(DESKTOP, async (page) => {
    assert.equal(await page.locator("#bench").isVisible(), true);
    await page.locator("#pay-from").fill("Ana");
    await page.locator("#pay-to").fill("Ben");
    await page.locator("#pay-coins").fill("5");
    await button(page, "Add the payment").click();
    await page.locator("#open-name").fill("Zed");
    await page.locator("#open-coins").fill("7");
    await page.locator("#open-from").fill("Gus");
    await button(page, "Add the account").click();
    await button(page, "Empty the log").click();
    assert.deepEqual(
      await page.locator("#payments li .what").allTextContents(),
      ["Ana pays Ben 5", "Gus opens an account for Zed with 7", "Empty the log"],
    );
    await button(page, "Check it").click();
    await page.waitForFunction(() => /Every confirmed payment survived/.test(document.getElementById("check-text").textContent));
    for (const name of ["Finish the payment", "Finish the payment", "Finish"]) {
      await button(page, name).click();
      await finish(page);
    }
    assert.equal(await page.locator("#payments li.st-confirmed").count(), 2);
    assert.equal(await page.locator("#total").textContent(), "200");
    assert.equal(await page.locator("#accounts tbody tr").count(), 10);
  }, "#workbench");
});

test("the workbench checks a design with no payments", async () => {
  await visit(DESKTOP, async (page) => {
    await button(page, "Check it").click();
    await page.waitForFunction(() => /Every confirmed payment survived/.test(document.getElementById("check-text").textContent));
    assert.equal(await page.locator("#check-text").textContent().then((t) => /Add a payment first/.test(t)), false);
  }, "#workbench");
});

test("the workbench refuses a payment of nothing, an account of nothing and a bad name", async () => {
  await visit(DESKTOP, async (page) => {
    await page.locator("#pay-from").fill("An4");
    await button(page, "Add the payment").click();
    assert.equal(await page.locator("#form-error").textContent(), "A name is 1 to 12 letters.");
    await page.locator("#pay-from").fill("Ana");
    await page.locator("#pay-coins").fill("0");
    await button(page, "Add the payment").click();
    assert.equal(await page.locator("#form-error").textContent(), "A payment has to be of at least 1 coin.");
    await page.locator("#open-coins").fill("0");
    await button(page, "Add the account").click();
    assert.equal(await page.locator("#open-error").textContent(), "A new account has to start with at least 1 coin.");
    assert.equal(await page.locator("#payments li.none").count(), 1);
    await page.locator("#pay-coins").fill("999");
    await button(page, "Add the payment").click();
    await button(page, "Finish the payment").click();
    await finish(page);
    assert.match(await page.locator("#say").textContent(), /refused/);
    assert.equal(await page.locator("#payments li .state").first().textContent(), "refused");
    assert.equal(await page.locator("#payments li .why").first().textContent(), "Ana has only 30 coins.");
  }, "#workbench");
});

test("storage that throws loses only the marks", async () => {
  await visit(
    DESKTOP,
    async (page) => {
      await fixIt(page);
      await page.getByRole("button", { name: "Move later: Confirm the payment" }).first().click();
      await button(page, "Check it").click();
      await page.waitForFunction(() => /Every confirmed payment survived/.test(document.getElementById("check-text").textContent));
      assert.match(await page.locator("#puzzles li").nth(0).textContent(), /solved/);
    },
    "#1",
    {
      first: () => {
        const fail = () => {
          throw new Error("storage is off");
        };
        Object.defineProperty(window, "localStorage", { get: fail });
      },
    },
  );
});

test("a design is changed by moving, adding and removing steps", async () => {
  await visit(DESKTOP, async (page) => {
    await fixIt(page);
    const count = () => page.locator("#design ol").first().locator("li").count();
    assert.equal(await count(), 3);
    await page.locator("#add-pay").selectOption("sync-log");
    await page.getByRole("button", { name: "Add this step" }).first().click();
    assert.equal(await count(), 4);
    await page.getByRole("button", { name: "Remove: Sync the log" }).first().click();
    assert.equal(await count(), 3);
    await page.locator("#more summary").click();
    await page.locator("#checksums").uncheck();
    assert.equal((await state(page)).total, 200);
  }, "#2");
});

for (const [name, size] of [["phone", PHONE], ["narrow", NARROW]]) {
  test(`${name}: one column, the controls in a bar, a step's buttons beside it, nothing cut off`, async () => {
    await visit(size, async (page) => {
      await noOverflow(page);
      assert.equal(await page.locator("#pick").isVisible(), true);
      assert.equal(await page.locator("#puzzles").isVisible(), false);
      const bar = await page.locator("#bar").boundingBox();
      assert.ok(Math.abs(bar.y + bar.height - size[1]) < 2, "the controls are at the bottom of the screen");
      await page.locator("#pick").selectOption("1");
      assert.equal(await page.locator("#task-title").textContent(), "Straight to the file");
      await noCut(page);
      // At the end of the page the bar covers nothing but the space left for it.
      await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
      const [footer, top] = await page.evaluate(() => [
        document.querySelector("footer ul").getBoundingClientRect().bottom,
        document.getElementById("bar").getBoundingClientRect().top,
      ]);
      assert.ok(footer <= top, `the footer ends at ${footer} and the bar starts at ${top}`);
      await fixIt(page);
      await page.locator("#more summary").click();
      await noCut(page);
      const lines = await page.evaluate(() =>
        [...document.querySelectorAll("#steps .flow li")].map((line) => {
          const l = line.getBoundingClientRect();
          const buttons = [...line.querySelectorAll(".edit button")].map((b) => b.getBoundingClientRect());
          const text = line.querySelector(".what").getBoundingClientRect();
          return {
            count: buttons.length,
            small: buttons.some((b) => b.width < 34 || b.height < 34),
            tops: new Set(buttons.map((b) => Math.round(b.top))).size,
            inside: buttons.every((b) => b.top >= l.top - 1 && b.bottom <= l.bottom + 1),
            beside: buttons.every((b) => b.left >= text.right - 1),
          };
        }),
      );
      assert.ok(lines.length > 3);
      for (const l of lines) assert.deepEqual(l, { count: 3, small: false, tops: 1, inside: true, beside: true });
      await page.evaluate(() => (location.hash = "#workbench"));
      await page.locator("#bench").waitFor({ state: "visible" });
      await noCut(page);
      await noOverflow(page);
    });
  });
}

test("the plug is clear of the panels and stays on screen", async () => {
  for (const size of [DESKTOP, PHONE, NARROW]) {
    await visit(size, async (page) => {
      for (const out of [false, true]) {
        if (out) {
          await button(page, "Pull the plug").click();
          await page.evaluate(() => window.scrollTo(0, 0));
          await page.waitForTimeout(700);
        }
        const r = await page.evaluate(() => {
          const rect = (e) => {
            const b = e.getBoundingClientRect();
            return { left: b.left, right: b.right, top: b.top, bottom: b.bottom };
          };
          const plug = rect(document.getElementById("plug"));
          const cs = document.querySelector(".app > *:nth-child(n)");
          const panels = [...document.querySelectorAll(".side > section, .machine > section, .task")].map(rect);
          const hit = panels.some((p) => plug.left < p.right && plug.right > p.left && plug.top < p.bottom && plug.bottom > p.top);
          return { plug, hit, width: document.documentElement.clientWidth, height: window.innerHeight, cs: Boolean(cs) };
        });
        assert.equal(r.hit, false, `the plug overlaps a panel (out: ${out}, ${size})`);
        assert.ok(r.plug.left >= 0 && r.plug.right <= r.width && r.plug.top >= 0 && r.plug.bottom <= r.height, JSON.stringify(r.plug));
      }
    }, "#1");
  }
});

test("on a phone the cord is clear of the text", async () => {
  for (const size of [PHONE, NARROW]) {
    await visit(size, async (page) => {
      await page.waitForTimeout(600);
      const over = await page.evaluate(() => {
        const text = document.createRange();
        const lines = [...document.querySelectorAll("h1, .intro, .picker label, .task p, .flow .what")].flatMap((e) => {
          text.selectNodeContents(e);
          return [...text.getClientRects()];
        });
        const path = document.getElementById("cord-line");
        const half = parseFloat(getComputedStyle(path).strokeWidth) / 2;
        const out = [];
        for (let at = 0; at < path.getTotalLength(); at += 4) {
          const p = path.getPointAtLength(at);
          const y = p.y - window.scrollY;
          if (lines.some((r) => p.x > r.left - half && p.x < r.right + half && y > r.top - half && y < r.bottom + half)) out.push([p.x, y]);
        }
        return out;
      });
      assert.deepEqual(over, [], `${size}`);
    });
  }
});

test("a block has room for a name and its coins", async () => {
  for (const size of [DESKTOP, ...BETWEEN, PHONE]) {
    await visit(size, async (page) => {
      await page.evaluate(() => document.fonts.ready);
      await stepTimes(page, 3);
      const cut = await page.evaluate(() =>
        [...document.querySelectorAll(".blk .txt > span")].filter((e) => e.scrollWidth > e.clientWidth).map((e) => e.textContent),
      );
      assert.deepEqual(cut, [], `${size}`);
    });
  }
});

test("the lights go out with the power, and all text can still be read", async () => {
  await visit(DESKTOP, async (page) => {
    const faint = () =>
      page.evaluate(() => {
        const parse = (c) => c.match(/[\d.]+/g).map(Number);
        const light = ([r, g, b]) =>
          [r, g, b]
            .map((v) => v / 255)
            .map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4))
            .reduce((sum, v, i) => sum + v * [0.2126, 0.7152, 0.0722][i], 0);
        const out = [];
        const walk = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
        while (walk.nextNode()) {
          const e = walk.currentNode.parentElement;
          if (!walk.currentNode.textContent.trim() || !e.getClientRects().length) continue;
          if (e.closest(".visually-hidden, .blk.pend, .blk.dim, option, button:disabled, #tip")) continue;
          let at = e;
          while (at && (parse(getComputedStyle(at).backgroundColor)[3] ?? 1) < 1) at = at.parentElement;
          const back = light(parse(getComputedStyle(at ?? document.documentElement).backgroundColor));
          const front = light(parse(getComputedStyle(e).color));
          const ratio = (Math.max(back, front) + 0.05) / (Math.min(back, front) + 0.05);
          if (ratio < 4.5) out.push(`${walk.currentNode.textContent.trim().slice(0, 30)}: ${ratio.toFixed(2)}`);
        }
        return { out, page: light(parse(getComputedStyle(document.body).backgroundColor)) };
      });
    const on = await faint();
    assert.deepEqual(on.out, []);
    assert.ok(on.page > 0.6);
    await cutEarly(page);
    await page.waitForTimeout(700);
    const off = await faint();
    assert.deepEqual(off.out, []);
    assert.ok(off.page < 0.03, "the page is dark");
    await button(page, "Plug it back in").click();
    await page.waitForTimeout(700);
    assert.ok((await faint()).page > 0.6, "the page is light again");
  }, "#1");
});

test("reduced motion still works", async () => {
  await visit(
    DESKTOP,
    async (page) => {
      await button(page, "Pull the plug").click();
      assert.equal(await page.locator("#plug-in").isVisible(), true);
      await button(page, "Plug it back in").click();
      assert.equal((await state(page)).power, true);
    },
    "",
    { reducedMotion: "reduce" },
  );
});

// The six scenes, at each size: what the page looks like at the start, mid payment, with the
// power out and two choices made, after a failure, with the repair passed, and the workbench.
for (const [name, size] of [["desktop", DESKTOP], ["phone", PHONE], ["narrow", NARROW]]) {
  test(`${name}: the six scenes`, async () => {
    await visit(
      size,
      async (page, { phone }) => {
        const tap = (locator) => (phone ? locator.tap() : locator.click());
        await snap(page, `${name}-0-start`);
        await stepTimes(page, 2);
        await snap(page, `${name}-1-mid-payment`, phone ? ".task" : "");
        await stepTimes(page, 1);
        await button(page, "Pull the plug").click();
        await page.locator(".blk.choose").first().waitFor({ state: "visible" });
        await page.waitForTimeout(700);
        await tap(page.locator(".blk.choose").first());
        await tap(page.locator(".blk.choose").nth(1));
        assert.deepEqual((await picks(page)).slice(0, 2), [1, 1]);
        await snap(page, `${name}-2-power-out`, null);
        await button(page, "None of them").click();
        await button(page, "Plug it back in").click();
        await page.locator("#news.failed").waitFor();
        await snap(page, `${name}-3-after-failure`, phone ? ".task" : "");
        await tap(page.locator("#result-fix"));
        await page.getByRole("button", { name: "Move later: Confirm the payment" }).first().click();
        await button(page, "Check it").click();
        await page.waitForFunction(() => /Every confirmed payment survived/.test(document.getElementById("check-text").textContent));
        await snap(page, `${name}-4-repair-passed`, phone ? "#steps" : "");
        await page.evaluate(() => (location.hash = "#workbench"));
        await page.locator("#bench").waitFor({ state: "visible" });
        await page.locator("#pay-from").fill("Ana");
        await button(page, "Add the payment").click();
        await button(page, "Add the account").click();
        await snap(page, `${name}-5-workbench`, phone ? "#bench" : "");
        await noOverflow(page);
      },
      "#1",
    );
  });
}

test("the checker takes under five seconds for the sound design", async () => {
  await visit(DESKTOP, async (page) => {
    const timing = await page.evaluate(async () => {
      const S = window.unplugged;
      const out = [];
      for (const p of S.puzzles) {
        const started = performance.now();
        const worker = new Worker("worker.js", { type: "module" });
        const result = await new Promise((resolve) => {
          worker.onmessage = (e) => e.data.state !== "running" && resolve(e.data);
          worker.postMessage({ id: 1, design: S.sound, list: p.list });
        });
        worker.terminate();
        out.push({ state: result.state, tried: result.tried, ms: performance.now() - started });
      }
      return out;
    });
    console.log(JSON.stringify(timing));
    for (const t of timing) {
      assert.equal(t.state, "passed");
      assert.ok(t.ms < 5000, `${t.ms} ms`);
    }
  });
});
