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
      requests.filter((r) => !/^\/(|index\.html|app\.js|engine\.js|machine\.js|worker\.js|style\.css|unplugged\.wasm|spline-sans(-mono)?\.woff2|favicon\.ico)$/.test(r)),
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

/** Runs the recovery or the payment that is under way to its end. */
async function finish(page) {
  await page.waitForFunction(() => window.unplugged.state.task === "idle");
}

async function stepTimes(page, n) {
  for (let i = 0; i < n; i++) await button(page, "Step").click();
}

/** Pulls the plug after three steps of the second puzzle, whose log writes are not synced yet. */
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
    assert.equal(await page.locator("#task-title").textContent(), "Straight to the file");
    assert.match(await page.locator("#task-text").textContent(), /^This database has one mistake\./);
    assert.match(await page.locator(".intro").textContent(), /^\s*Once a database has confirmed a payment, it has to keep it/);
    assert.match(await page.locator("#say").textContent(), /^The database is running\. Next: .+ pays .+ \d+\.$/);
    assert.equal(await page.locator("#memory .page").count(), 4);
    assert.equal(await page.locator("#total").textContent(), "200");
    await noOverflow(page);
  });
});

test("the log shows its used sectors and the data file its pages as pairs", async () => {
  await visit(DESKTOP, async (page) => {
    const log = await page.locator("#log .blk").count();
    assert.ok(log >= 12 && log % 12 === 0 && log < 40, `${log} sectors of the log are shown`);
    assert.match(await page.locator("#log-used").textContent(), /^\d+ of 40 sectors in use$/);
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
    assert.match(await tip.textContent(), /^Data file sector 2\. On the disk: .*Ana 30/);
    await page.keyboard.press("Escape");
    await tip.waitFor({ state: "hidden" });
  });
});

test("the text of the status line follows the payment", async () => {
  await visit(DESKTOP, async (page) => {
    await stepTimes(page, 1);
    assert.match(await page.locator("#say").textContent(), /^.+ pays .+ \d+\. Wrote/);
    const items = await page.locator("#payments li").allTextContents();
    assert.match(items[0], /under way/);
    assert.match(items[1], /waiting/);
  }, "#2");
});

test("break it by hand: a confirmed payment is lost", async () => {
  await visit(DESKTOP, async (page) => {
    await cutEarly(page);
    // Memory is dark and empty.
    assert.equal(await page.locator("#memory.dark").count(), 1);
    assert.equal(await page.locator("#step").isHidden(), true);
    assert.equal(await page.locator('input[type="radio"]').count(), 0);
    assert.equal(
      await page.locator("#say").textContent(),
      "The power is out. The blocks with an orange edge had writes that were not synced. Press them to choose which writes reached the disk.",
    );
    await button(page, "None").click();
    await button(page, "Plug it back in").click();
    await button(page, "Run").click();
    await finish(page);
    const result = page.locator("#result");
    await result.waitFor({ state: "visible" });
    assert.equal(await page.locator("#result-text").textContent(), "Ana's payment of 10 to Ben was confirmed, and it is gone.");
    assert.match(await page.locator("#task-text").textContent(), /^Now repair it\./);
    assert.equal(await page.locator("#result-fix").isVisible(), true);
    assert.equal(await page.locator("#result-fix").textContent(), "Fix it");
    assert.match((await page.locator("#payments li").allTextContents())[0], /lost/);
  }, "#2");
});

test("with nothing waiting, the power out says so", async () => {
  await visit(DESKTOP, async (page) => {
    await button(page, "Pull the plug").click();
    assert.equal(
      await page.locator("#say").textContent(),
      "The power is out. No write was waiting, so the disk holds what it held at the last sync.",
    );
    assert.equal(await page.locator(".blk.choose").count(), 0);
    assert.equal(await page.locator("#shuffle").isHidden(), true);
    await button(page, "Plug it back in").click();
  }, "#1");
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
    assert.match(await first.getAttribute("aria-label"), /^Log sector \d+\. Nothing reached the disk: .*Press to let a write reach the disk/);
    assert.deepEqual((await picks(page)).slice(0, 2), [0, 0]);
    await first.click();
    assert.equal((await picks(page))[0], 1);
    assert.equal(await first.getAttribute("class").then((c) => c.includes("reached")), true);
    assert.match(await first.getAttribute("aria-label"), /A write reached the disk/);
    assert.match(await first.locator(".badge").textContent(), /written/);
    await first.click();
    assert.equal((await picks(page))[0], 0);
    assert.equal(await first.getAttribute("class").then((c) => c.includes("kept")), true);
    await button(page, "All").click();
    assert.ok((await picks(page)).every((p) => p === 1));
    await button(page, "None").click();
    assert.ok((await picks(page)).every((p) => p === 0));
    await button(page, "Plug it back in").click();
  }, "#2");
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
  }, "#2");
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
  }, "#2");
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
  }, "#2");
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
      for (const id of ["plug-in", "shuffle", "all", "none"]) {
        const box = await page.locator(`#${id}`).boundingBox();
        assert.ok(box.y >= bar.y && box.y + box.height <= size[1], id);
      }
    }, "#2");
  }
});

test("fix it: moving the confirmation passes and marks the puzzle solved", async () => {
  await visit(DESKTOP, async (page) => {
    await fixIt(page);
    await button(page, "Check it").click();
    await page.locator("#show").waitFor({ state: "visible" });
    assert.match(await page.locator("#check-text").textContent(), /^Found a way to lose a payment, after [\d,]+ tries\.$/);
    // The confirmation goes after the sync of the log.
    await page.getByRole("button", { name: "Move down: Confirm the payment" }).first().click();
    await button(page, "Check it").click();
    await page.waitForFunction(() => /Every confirmed payment survived/.test(document.getElementById("check-text").textContent));
    const text = await page.locator("#check-text").textContent();
    assert.match(text, /^Tried [\d,]+ ways to lose power\. Every confirmed payment survived\. Each payment takes 1 sync\.$/);
    assert.match(await page.locator("#why").textContent(), /The log was still waiting to be written when the payment was confirmed\./);
    assert.match(await page.locator("#puzzles li").nth(1).textContent(), /solved/);
    assert.equal(await page.evaluate(() => localStorage.getItem("unplugged.solved")), "[1]");
    const next = page.locator("#next");
    assert.equal(await next.isVisible(), true);
    await next.click();
    assert.equal(await page.locator("#task-title").textContent(), "Ahead of the log");
  }, "#2");
});

test("a repaired design passing shows why, in view", async () => {
  await visit(PHONE, async (page) => {
    await fixIt(page);
    await page.getByRole("button", { name: "Move down: Confirm the payment" }).first().click();
    await button(page, "Check it").click();
    await page.waitForFunction(() => /Every confirmed payment survived/.test(document.getElementById("check-text").textContent));
    await page.waitForFunction(() => {
      const r = document.getElementById("why").getBoundingClientRect();
      return r.top >= 0 && r.top < window.innerHeight;
    });
  }, "#2");
});

test("a design that never confirms is refused", async () => {
  await visit(DESKTOP, async (page) => {
    await fixIt(page);
    await page.getByRole("button", { name: "Remove: Confirm the payment" }).first().click();
    await button(page, "Check it").click();
    await page.locator("#show").waitFor({ state: "visible" });
    assert.match(await page.locator("#check-text").textContent(), /^Found a payment that is never confirmed, after [\d,]+ tries?\.$/);
    await button(page, "Show me").click();
    await page.locator("#result.failed").waitFor();
    assert.equal(await page.locator("#result-text").textContent(), "The payment was never confirmed.");
    assert.equal((await state(page)).power, true);
  }, "#2");
});

test("a repair that fits only its own payments is refused, and show me plays the other payments", async () => {
  await visit(DESKTOP, async (page) => {
    const found = await page.evaluate(() => {
      const S = window.unplugged;
      for (const [i, p] of S.puzzles.entries()) {
        const checker = S.engine.checker(p.design, S.puzzles[0].list);
        let r;
        do r = checker.run(2000);
        while (r.state === "running");
        if (r.state === "failed" && !r.failure.own) return i;
      }
      return -1;
    });
    assert.ok(found >= 0, "a design of the puzzles passes puzzle 1's payments and fails others");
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
    await page.locator("#result.failed").waitFor();
    const played = await page.evaluate(() => window.unplugged.state.payments.map((p) => p.text));
    const asked = text.match(/^With other payments: (.+)\. Found/)[1].split(", ");
    assert.deepEqual(played, asked);
    // Adding to the visitor's own list starts again with it.
  }, "#1");
});

test("the checker's example plays on the machine", async () => {
  await visit(DESKTOP, async (page) => {
    await fixIt(page);
    await button(page, "Check it").click();
    await button(page, "Show me").waitFor({ state: "visible" });
    await button(page, "Show me").click();
    await page.locator("#result.failed").waitFor();
    assert.match(await page.locator("#result").textContent(), /confirmed, and it is gone|There are \d+ coins now|can't be read|never confirmed/);
  }, "#4");
});

test("show me how plays an example while breaking it", async () => {
  await visit(DESKTOP, async (page) => {
    assert.equal(await page.locator("#how").evaluate((e) => e.closest(".actions") !== null), true);
    assert.equal(await page.locator("#how").evaluate((e) => e.closest("#steps") === null), true);
    await button(page, "Show me how").click();
    await page.locator("#result.failed").waitFor();
    assert.match(await page.locator("#how-text").textContent(), /^Found a way to/);
    assert.match(await page.locator("#task-text").textContent(), /^Now repair it\./);
  }, "#7");
});

test("the power can be cut during the recovery", async () => {
  await visit(DESKTOP, async (page) => {
    await stepTimes(page, 3);
    await button(page, "Pull the plug").click();
    await button(page, "Shuffle").click();
    await button(page, "All").click();
    await button(page, "Plug it back in").click();
    assert.equal((await state(page)).task, "recovery");
    await button(page, "Step").click();
    await button(page, "Pull the plug").click();
    assert.equal((await state(page)).power, false);
    await button(page, "Plug it back in").click();
    await button(page, "Run").click();
    await finish(page);
    const result = page.locator("#result");
    await result.waitFor({ state: "visible" });
    const s = await state(page);
    assert.equal(s.verdict.text, await page.locator("#result-text").textContent());
  }, "#3");
});

test("pulling the plug during Run stops it", async () => {
  await visit(DESKTOP, async (page) => {
    await button(page, "Run").click();
    assert.equal(await button(page, "Stop").count(), 1);
    await button(page, "Pull the plug").click();
    const s = await state(page);
    assert.equal(s.power, false);
    assert.ok(s.steps < 4, "it stopped in the middle of the payment");
    await page.waitForTimeout(1200);
    assert.equal((await state(page)).steps, s.steps);
  }, "#1", { pace: 700 });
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
    for (let i = 0; i < 3; i++) {
      await button(page, "Run").click();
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
    await button(page, "Run").click();
    await finish(page);
    assert.match(await page.locator("#say").textContent(), /refused/);
    assert.match((await page.locator("#payments li").allTextContents())[0], /refused/);
  }, "#workbench");
});

test("storage that throws loses only the marks", async () => {
  await visit(
    DESKTOP,
    async (page) => {
      await fixIt(page);
      await page.getByRole("button", { name: "Move down: Confirm the payment" }).first().click();
      await button(page, "Check it").click();
      await page.waitForFunction(() => /Every confirmed payment survived/.test(document.getElementById("check-text").textContent));
      assert.match(await page.locator("#puzzles li").nth(1).textContent(), /solved/);
    },
    "#2",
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
    await page.getByRole("button", { name: "Add the step" }).first().click();
    assert.equal(await count(), 4);
    await page.getByRole("button", { name: "Remove: Sync the log" }).first().click();
    assert.equal(await count(), 3);
    await page.locator("#checksums").uncheck();
    assert.equal((await state(page)).total, 200);
  }, "#1");
});

for (const [name, size] of [["phone", PHONE], ["narrow", NARROW]]) {
  test(`${name}: one column, the controls in a bar, steps on one line, nothing cut off`, async () => {
    await visit(size, async (page) => {
      await noOverflow(page);
      assert.equal(await page.locator("#pick").isVisible(), true);
      assert.equal(await page.locator("#puzzles").isVisible(), false);
      const bar = await page.locator("#bar").boundingBox();
      assert.ok(Math.abs(bar.y + bar.height - size[1]) < 2, "the controls are at the bottom of the screen");
      await page.locator("#pick").selectOption("1");
      assert.equal(await page.locator("#task-title").textContent(), "Confirmed too early");
      await noCut(page);
      await fixIt(page);
      await noCut(page);
      const lines = await page.evaluate(() =>
        [...document.querySelectorAll("#design .line")].map((line) => {
          const l = line.getBoundingClientRect();
          const buttons = [...line.querySelectorAll(".edit button")].map((b) => b.getBoundingClientRect());
          const text = line.firstElementChild.getBoundingClientRect();
          return {
            count: buttons.length,
            small: buttons.some((b) => b.width < 32 || b.height < 32),
            tops: new Set(buttons.map((b) => Math.round(b.top))).size,
            inside: buttons.every((b) => b.top >= l.top - 1 && b.bottom <= l.bottom + 1),
            beside: buttons.every((b) => b.left >= text.right - 1),
          };
        }),
      );
      assert.ok(lines.length > 3);
      for (const l of lines) assert.deepEqual(l, { count: 3, small: false, tops: 1, inside: true, beside: true });
      await page.locator("#add-pay").scrollIntoViewIfNeeded();
      await noCut(page);
      await page.evaluate(() => (location.hash = "#workbench"));
      await page.locator("#bench").waitFor({ state: "visible" });
      await noCut(page);
      await noOverflow(page);
      // At the end of the page the bar still covers the footer.
      await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
      const covered = await page.evaluate(
        ([x, y]) => document.elementFromPoint(x, y)?.closest("#bar") !== null,
        [size[0] / 2, size[1] - 4],
      );
      assert.equal(covered, true);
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
    }, "#2");
  }
});

test("on a phone the cord is clear of the text", async () => {
  for (const size of [PHONE, NARROW]) {
    await visit(size, async (page) => {
      await page.waitForTimeout(600);
      const over = await page.evaluate(() => {
        const text = document.createRange();
        const lines = [...document.querySelectorAll("h1, .intro, .picker label")].flatMap((e) => {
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
  for (const size of [DESKTOP, PHONE]) {
    await visit(size, async (page) => {
      await page.evaluate(() => document.fonts.ready);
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
  }, "#2");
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
        await button(page, "None").click();
        await button(page, "Plug it back in").click();
        await button(page, "Run").click();
        await finish(page);
        await page.locator("#result.failed").waitFor();
        await snap(page, `${name}-3-after-failure`, phone ? ".task" : "");
        await tap(page.locator("#result-fix"));
        await page.getByRole("button", { name: "Move down: Confirm the payment" }).first().click();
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
      "#2",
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
