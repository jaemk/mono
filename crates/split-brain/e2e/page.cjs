// Uses the page in a browser. See bin/split-brain-e2e.sh.

const assert = require("node:assert/strict");
const { readFile } = require("node:fs/promises");
const { createServer } = require("node:http");
const { extname, join } = require("node:path");
const { after, before, test } = require("node:test");
const { chromium } = require("playwright-core");

const WEB = join(__dirname, "../../../static/split-brain");
const TYPES = {
  ".html": "text/html",
  ".js": "text/javascript",
  ".css": "text/css",
  ".wasm": "application/wasm",
  ".woff2": "font/woff2",
};

const DESKTOP = [1280, 800];
const PHONE = [390, 844];
const NARROW = [320, 640];
const SIZES = [
  ["desktop", DESKTOP],
  ["phone", PHONE],
  ["narrow", NARROW],
];

const OWN_FILES = /^\/(|index\.html|app\.js|engine\.js|words\.js|levels\.js|worker\.js|style\.css|split-brain\.wasm|sofia-sans(-condensed)?\.woff2|favicon\.ico)$/;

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

/**
 * Opens the page and hands it to `use`. `pace=0` makes the shown way instant, and `query` is more of the
 * address's query.
 */
async function visit(
  [width, height],
  use,
  { hash = "", query = "", first = () => {}, reducedMotion = "no-preference", pace = "?pace=0", ready = true, before = null } = {},
) {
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
    if (before) await before(page);
    await page.goto(`http://127.0.0.1:${server.address().port}/${pace}${query}${hash}`);
    if (ready) await page.waitForSelector("body.ready");
    await use(page, { phone: width < 600, context });
    if (ready) assert.deepEqual(errors, []);
    assert.deepEqual(
      requests.filter((r) => !OWN_FILES.test(r)),
      [],
    );
  } finally {
    await context.close();
  }
}

const shots = (name) => join(process.env.SHOTS, `${name}.png`);

/** A screenshot of the whole page, after the transitions are over. */
async function snap(page, name, { full = true } = {}) {
  await page.waitForTimeout(500);
  await page.evaluate(() => window.scrollTo(0, 0));
  // What is on the screen at first, with the bar where a visitor sees it.
  await page.screenshot({ path: shots(`${name}-screen`) });
  await page.screenshot({ path: shots(name), fullPage: full });
}

const level = (page, n) => page.evaluate((n) => window.splitBrain.catalog.levels[n - 1], n);
const game = (page) => page.evaluate(() => window.splitBrain.game);
const text = async (page, selector) => (await page.locator(selector).textContent()).trim();

/** Makes a move by pressing what the page shows for it. */
async function press(page, mv) {
  const selector = {
    deliver: `[data-deliver="${mv.arg}"]`,
    copy: `[data-copy="${mv.arg}"]`,
  }[mv.move] ?? `[data-act="${mv.move}"][data-server="${"ABCD"[mv.arg]}"]`;
  const target = page.locator(selector);
  assert.equal(await target.count(), 1, `nothing to press for ${mv.move}:${mv.arg}`);
  // A message that would change nothing is in a fold, which the player opens first.
  await target.evaluate((el) => {
    const fold = el.closest("details");
    if (fold) fold.open = true;
  });
  await target.click();
}

async function pressAll(page, moves) {
  for (const mv of moves) await press(page, mv);
}

/** The first `n` moves of the level's own way. */
async function wayOf(page, n, count) {
  const l = await level(page, n);
  return l.way.slice(0, count ?? l.way.length);
}

async function openLevel(page, n) {
  await page.locator(`button[data-level="${n}"]`).click();
  await page.waitForFunction((n) => window.splitBrain.level === n, n);
}

const title = (page) => text(page, "#result-title");
const failed = (page) => page.locator("#result-title", { hasText: /^Solved: / }).waitFor();

/** Every button that is shown is at least 40 px high and wide, and nothing sticks out sideways. */
async function assertFits(page) {
  const problems = await page.evaluate(() => {
    const out = [];
    const width = document.documentElement.clientWidth;
    if (document.documentElement.scrollWidth > width) {
      const wide = [...document.querySelectorAll("body *")]
        .filter((el) => el.getBoundingClientRect().right > width + 1 && !el.closest("#levels"))
        .slice(0, 5)
        .map((el) => `${el.tagName}.${el.className}`);
      out.push(`page is ${document.documentElement.scrollWidth} wide in ${width}: ${wide.join(", ")}`);
    }
    for (const el of document.querySelectorAll("button, .env, select, input")) {
      const r = el.getBoundingClientRect();
      if (r.width === 0 || r.height === 0) continue;
      if (el.closest("[hidden]")) continue;
      // The levels scroll sideways on a phone, with a number cut at the edge.
      const scrolls = el.closest("#levels") && getComputedStyle(el.closest("#levels")).overflowX === "auto";
      if (!scrolls && (r.right > width + 1 || r.left < -1)) out.push(`${el.textContent.trim() || el.className} sticks out: ${r.left}..${r.right}`);
      if (el.tagName === "BUTTON" && (r.height < 40 || r.width < 40)) out.push(`${el.textContent.trim()} is ${r.width}x${r.height}`);
    }
    return out;
  });
  assert.deepEqual(problems, []);
}

test("it opens on level 1 with four servers that have mail for them", async () => {
  await visit(DESKTOP, async (page) => {
    assert.equal(await page.locator("#level-list button").count(), 11);
    assert.match(await text(page, "#task-title"), /^Level 1\./);
    assert.equal(await page.locator(".col").count(), 4);
    assert.equal(await page.locator(".col .card").count(), 4);
    assert.equal(await page.locator("#workbench-link").count(), 1);
    assert.match(await text(page, "#next"), /^Start with A: press "Time out"\.$/);
    assert.equal(await page.locator("#undo").isDisabled(), true);
    assert.equal(await page.locator("#again").isDisabled(), true);
    assert.match(await text(page, "#count"), /^0 moves$/);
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
  for (const [name, size] of SIZES) {
    for (const hash of ["", "#5"]) {
      await visit(
        size,
        async (page) => {
          await page.waitForTimeout(300);
          const moves = await page.evaluate(() => window.moves);
          assert.ok(moves.reduce((sum, m) => sum + m.value, 0) < 0.03, `${name} ${hash}: ${JSON.stringify(moves)}`);
          assert.equal(await page.locator("footer").isVisible(), true);
        },
        { hash, first: watchMoves },
      );
    }
  }
});

test("level 1 is solved by doing what the bar says, in the least moves", async () => {
  await visit(DESKTOP, async (page) => {
    const least = (await level(page, 1)).least;
    let made = 0;
    for (; made < 30; made++) {
      if ((await page.locator("#result-title").count()) && (await page.locator("#result").isVisible())) break;
      const next = await text(page, "#next");
      assert.doesNotMatch(next, /Undo/, `stuck after ${made} moves: ${next}`);
      const timeout =
        next.match(/Start with (\w): press "Time out"/) ??
        next.match(/Now do the same with (\w)(?: or \w)*: press "Time out"/) ??
        next.match(/Press "Time out" on (\w)/);
      if (timeout) {
        await page.locator(`[data-act="timeout"][data-server="${timeout[1]}"]`).click();
      } else if (/Press its request to (\w)/.test(next)) {
        const to = next.match(/Press its request to (\w)/)[1];
        const g = await game(page);
        const c = g.servers.filter((s) => s.role === "candidate").at(-1);
        const m = g.messages.find((m) => m.kind === "request" && m.from === c.id && m.to === to && !m.nothing);
        await page.locator(`[data-deliver="${m.id}"]`).click();
      } else if (/Press one of its requests/.test(next)) {
        const g = await game(page);
        const c = g.servers.filter((s) => s.role === "candidate").at(-1);
        const m = g.messages.find((m) => m.kind === "request" && m.from === c.id && !m.nothing);
        await page.locator(`[data-deliver="${m.id}"]`).click();
      } else if (/(has|have) voted\. Press/.test(next)) {
        const g = await game(page);
        const c = g.servers.filter((s) => s.role === "candidate").at(-1);
        const m = g.messages.find((m) => m.kind === "vote" && m.to === c.id);
        await page.locator(`[data-deliver="${m.id}"]`).click();
      } else {
        assert.fail(`the bar says something this test cannot follow: ${next}`);
      }
    }
    await failed(page);
    const g = await game(page);
    assert.equal(g.failure.kind, "two-leaders");
    assert.equal(g.moves, least);
    assert.match(await title(page), /two leaders in round \d/);
    assert.match(await text(page, "#result"), new RegExp(`${least} moves, the fewest possible\\.`));
    assert.equal(await page.getByRole("button", { name: "Next level" }).count(), 1);
    assert.equal(await page.getByRole("button", { name: "Show me the shortest way" }).count(), 1);
    assert.equal(await page.locator('button[data-level="1"]').getAttribute("aria-label"), `Level 1, ${(await level(page, 1)).name}, solved`);
  });
});

test("the failure, undo, start again, and going back in the diagram", async () => {
  await visit(DESKTOP, async (page) => {
    const way = await wayOf(page, 1);
    await pressAll(page, way);
    await failed(page);
    await page.locator("#undo-result").click();
    assert.equal((await game(page)).failure, null);
    assert.equal((await game(page)).moves, way.length - 1);
    assert.equal(await page.locator("#result").isVisible(), false);
    await press(page, way.at(-1));
    await failed(page);
    // back in the diagram
    await page.locator(".goback").nth(2).click();
    assert.equal((await game(page)).moves, 3);
    assert.equal((await game(page)).failure, null);
    assert.equal(await page.locator("#result").isVisible(), false);
    await page.locator("#again").click();
    assert.equal((await game(page)).moves, 0);
    assert.equal(await page.locator("#again").isDisabled(), true);
  });
});

test("on level 1 the bar says to undo when no second leader is possible", async () => {
  await visit(DESKTOP, async (page) => {
    await page.locator('[data-act="timeout"][data-server="A"]').click();
    // Deliver everything that is on the way until A leads and every other server has heard of it.
    for (let i = 0; i < 12; i++) {
      const m = (await game(page)).messages[0];
      if (!m) break;
      await press(page, { move: "deliver", arg: m.id });
    }
    const g = await game(page);
    assert.equal(g.servers.find((s) => s.id === "A").role, "leader");
    assert.equal(g.failure, null);
    assert.match(await text(page, "#next"), /^A leads round 1, and .* have all heard of it\. Press "Undo" to go back\.$/);
    const moves = g.moves;
    await page.locator("#undo").click();
    assert.equal((await game(page)).moves, moves - 1);
    assert.doesNotMatch(await text(page, "#next"), /^$/);
  });
});

test("levels with restarts, copies and bookings are broken by their own way", async () => {
  await visit(DESKTOP, async (page) => {
    for (const [n, kind] of [[2, "two-leaders"], [3, "two-leaders"], [4, "two-leaders"], [6, "lost"], [8, "lost"]]) {
      await openLevel(page, n);
      const l = await level(page, n);
      await pressAll(page, l.way);
      await failed(page);
      const g = await game(page);
      assert.equal(g.failure.kind, kind, `level ${n}`);
      assert.equal(g.moves, l.least, `level ${n}`);
      assert.match(await text(page, "#result"), /\d+ moves, the fewest possible\./);
      if (kind === "lost") assert.match(await title(page), /^Solved: \w+'s booking is lost$/);
      assert.ok((await page.locator("#result .names").count()) <= 1);
    }
  });
});

test("levels 3, 4 and 6 show their buttons: restart, a copy, a booking", async () => {
  await visit(DESKTOP, async (page) => {
    await openLevel(page, 3);
    assert.ok((await page.locator('[data-act="restart"]').count()) > 0);
    await openLevel(page, 4);
    await page.locator(`[data-act="timeout"][data-server="A"]`).click();
    await page.locator('[data-copy]').first().waitFor();
    await openLevel(page, 6);
    assert.equal(await page.locator("#customers").isVisible(), true);
    assert.ok((await page.locator("#customers li").count()) >= 1);
    assert.match(await text(page, "#left"), /booking/);
  });
});

test("following the hints breaks the servers", async () => {
  await visit(DESKTOP, async (page) => {
    await openLevel(page, 2);
    for (let i = 0; i < 30; i++) {
      if (await page.locator("#result").isVisible()) break;
      await page.locator("#hint-button").click();
      await page.locator(".hinted").waitFor();
      assert.match(await text(page, "#hint"), /^Hint: /);
      await page.locator(".hinted").click();
    }
    await failed(page);
    assert.equal((await game(page)).moves, (await level(page, 2)).least);
  });
});

test("a hint can be closed", async () => {
  await visit(DESKTOP, async (page) => {
    await openLevel(page, 2);
    await page.locator("#hint-button").click();
    await page.locator("#hint").getByText(/Hint:/).waitFor();
    await page.locator("#hint button.quiet").click();
    assert.equal(await page.locator("#hint").isHidden(), true);
    assert.equal(await page.locator(".hinted").count(), 0);
  });
});

test("when the checker's limit is reached after a wrong move, the hint offers the way back and starting again", async () => {
  await visit(
    DESKTOP,
    async (page) => {
      await openLevel(page, 10);
      const way = await wayOf(page, 10);
      await pressAll(page, way.slice(0, 3));
      const next = way[3];
      // A timeout the level's own way does not make at this point.
      const other = (await game(page)).servers
        .filter((s) => s.moves.includes("timeout"))
        .map((s) => "ABCD".indexOf(s.id))
        .find((i) => !(next.move === "timeout" && next.arg === i));
      assert.notEqual(other, undefined);
      await press(page, { move: "timeout", arg: other });
      await page.locator("#hint-button").click();
      await page.locator("#hint", { hasText: /^The checker tried|^From here/ }).waitFor();
      assert.equal(await page.locator("#hint-back").count(), 1);
      assert.equal(await page.locator("#hint-again").count(), 1);
      await page.locator("#hint-back").click();
      assert.equal((await game(page)).moves, 3);
      await page.locator("#hint-button").click();
      await page.locator("#hint", { hasText: /^The checker tried|^From here/ }).waitFor();
      await page.locator("#hint-again").click();
      assert.equal((await game(page)).moves, 0);
    },
    { query: "&limit=300" },
  );
});

test("on level 11 a small limit ends the hint with the checker's limit", async () => {
  await visit(
    DESKTOP,
    async (page) => {
      await openLevel(page, 11);
      await page.locator("#hint-button").click();
      await page.locator("#hint", { hasText: /^The checker tried/ }).waitFor();
      assert.match(await text(page, "#hint"), /found no way\. That is as far as it looks\./);
    },
    { query: "&limit=300" },
  );
});

test("level 11 gives up with a proof, and marks the level solved", async () => {
  await visit(DESKTOP, async (page) => {
    await openLevel(page, 11);
    await page.getByRole("button", { name: "I give up", exact: true }).click();
    await page.locator("#give-up-out").waitFor();
    await page.locator("#result-title", { hasText: "Nothing breaks them" }).waitFor({ timeout: 120_000 });
    assert.match(await text(page, "#result"), /1,295,641 situations/);
    assert.equal(await page.locator("#result-title .check").count(), 1);
    assert.equal(await page.locator('#result a[href*="verdi-raft"]').count(), 1);
    assert.match((await page.locator('button[data-level="11"]').getAttribute("aria-label")) ?? "", /solved/);
  }, {});
});

test("the workbench finds a way to break servers, and says when there is none", async () => {
  await visit(DESKTOP, async (page) => {
    await page.locator("#workbench-link").click();
    assert.equal(await page.locator("#bench").isVisible(), true);
    assert.equal(await page.locator("#task").isVisible(), false);
    assert.equal(await page.locator("#bench-rules input").count(), 10);
    for (let i = 0; i < 10; i++) await page.locator(`#bench-rules input[data-rule="${i}"]`).uncheck();
    await page.locator("#bench-check").click();
    await page.locator("#bench-show").waitFor({ state: "visible" });
    assert.match(await text(page, "#bench-status"), /^Found a way to break them in \d+ moves?\. There is no shorter one\.$/);
    await page.locator("#bench-show").click();
    await page.locator("#result-title", { hasText: /^They broke: / }).waitFor();
    assert.match(await title(page), /^They broke: /);
    assert.equal(await page.locator("#result .off-rules li").count(), 10);
  });
  await visit(DESKTOP, async (page) => {
    await page.locator("#workbench-link").click();
    for (let i = 0; i < 10; i++) await page.locator(`#bench-rules input[data-rule="${i}"]`).check();
    await page.locator("#bench-bookings").selectOption("0");
    await page.locator("#bench-restarts").selectOption("0");
    await page.locator("#bench-copies").selectOption("0");
    await page.locator("#bench-check").click();
    await page.locator("#bench-status", { hasText: /^Nothing found/ }).waitFor({ timeout: 120_000 });
    assert.equal(await page.locator("#bench-show").isHidden(), true);
  });
});

test("the workbench can be stopped", async () => {
  await visit(DESKTOP, async (page) => {
    await page.locator("#workbench-link").click();
    for (let i = 0; i < 10; i++) await page.locator(`#bench-rules input[data-rule="${i}"]`).check();
    await page.locator("#bench-bookings").selectOption("2");
    await page.locator("#bench-restarts").selectOption("2");
    await page.locator("#bench-check").click();
    await page.locator("#bench-stop").waitFor({ state: "visible" });
    await page.locator("#bench-stop").click();
    await page.locator("#bench-check").waitFor();
    assert.equal(await page.locator("#bench-check").isEnabled(), true);
  });
});

test("the hash opens a level or the workbench, and solved levels persist", async () => {
  await visit(DESKTOP, async (page) => {
    assert.equal((await page.evaluate(() => window.splitBrain.level)), 3);
    await page.evaluate(() => (location.hash = "#workbench"));
    await page.locator("#bench").waitFor({ state: "visible" });
    await page.evaluate(() => (location.hash = "#5"));
    await page.waitForFunction(() => window.splitBrain.level === 5);
  }, { hash: "#3" });
  await visit(DESKTOP, async (page) => {
    await pressAll(page, await wayOf(page, 1));
    await failed(page);
    await page.reload();
    await page.waitForSelector("body.ready");
    assert.match((await page.locator('button[data-level="1"]').getAttribute("aria-label")) ?? "", /solved/);
    assert.equal(await page.evaluate(() => window.splitBrain.best[1]), (await level(page, 1)).least);
    assert.doesNotMatch(await text(page, "#next"), /^Start with A/);
  });
});

test("the shortest way is shown by replay and does not change the best", async () => {
  await visit(DESKTOP, async (page) => {
    await openLevel(page, 2);
    const l = await level(page, 2);
    await pressAll(page, l.way);
    await failed(page);
    const best = await page.evaluate(() => window.splitBrain.best[2]);
    assert.equal(best, l.least);
    await page.locator("#again-result").click();
    assert.equal((await game(page)).moves, 0);
    await pressAll(page, l.way);
    await failed(page);
    await page.locator("#show-way").waitFor();
    await page.locator("#show-way").click();
    await page.locator("#result-title", { hasText: /^The shortest way: / }).waitFor();
    assert.equal(await page.evaluate(() => window.splitBrain.best[2]), best);
    assert.equal((await game(page)).moves, l.least);
  });
});

test("first-time notes are read once with Got it, and the page works when the browser keeps nothing", async () => {
  await visit(DESKTOP, async (page) => {
    await openLevel(page, 3);
    assert.equal(await page.locator("#notes .note[data-note~=restart]").count(), 1);
    await page.locator("#notes .note[data-note~=restart] button").click();
    assert.equal(await page.locator("#notes .note[data-note~=restart]").count(), 0);
    await page.reload();
    await page.waitForSelector("body.ready");
    await openLevel(page, 3);
    assert.equal(await page.locator("#notes .note[data-note~=restart]").count(), 0);
  });
  await visit(
    DESKTOP,
    async (page) => {
      await pressAll(page, await wayOf(page, 1));
      await failed(page);
    },
    {
      first: () => {
        Object.defineProperty(window, "localStorage", {
          get() {
            throw new Error("denied");
          },
        });
      },
    },
  );
});

test("the keyboard plays: Tab to a button and press Enter, and the focus stays in the column", async () => {
  await visit(DESKTOP, async (page) => {
    await page.locator('[data-act="timeout"][data-server="A"]').focus();
    await page.keyboard.press("Enter");
    const where = await page.evaluate(() => document.activeElement.closest(".col")?.getAttribute("aria-label"));
    assert.equal(where, "Server A");
    assert.equal((await game(page)).moves, 1);
  });
});

test("with reduced motion the page plays the same", async () => {
  await visit(DESKTOP, async (page) => {
    await pressAll(page, await wayOf(page, 1));
    await failed(page);
  }, { reducedMotion: "reduce" });
});

for (const [name, size] of [["phone", PHONE], ["narrow", NARROW]]) {
  test(`at ${name} width everything fits and can be pressed`, async () => {
    await visit(size, async (page) => {
      await assertFits(page);
      const onScreen = async (why) => {
        await page.evaluate(() => window.scrollTo(0, 0));
        await page.waitForTimeout(200);
        const bar = await page.locator("#bar").boundingBox();
        assert.ok(bar.y + bar.height <= size[1] + 1 && bar.y >= 0, `the bar is on the screen ${why}: ${JSON.stringify(bar)}`);
      };
      await onScreen("at the start");
      await pressAll(page, await wayOf(page, 1, 3));
      await assertFits(page);
      await onScreen("after three moves");
      await pressAll(page, (await wayOf(page, 1)).slice(3));
      await failed(page);
      await assertFits(page);
      await openLevel(page, 10);
      await pressAll(page, await wayOf(page, 10, 12));
      await assertFits(page);
      await openLevel(page, 6);
      await pressAll(page, await wayOf(page, 6));
      await failed(page);
      await assertFits(page);
      await page.locator("#workbench-link").click();
      await assertFits(page);
    });
  });
}

test("the page asks for nothing outside its own files", async () => {
  await visit(DESKTOP, async (page) => {
    await openLevel(page, 5);
  });
});

// The second round: the desk comes first

const box = (page, selector) => page.locator(selector).first().boundingBox();

test("desk first at 1280x800: level 1 shows the four Time out buttons and the mail on the first screen", async () => {
  await visit(DESKTOP, async (page) => {
    const top = (await box(page, "#desk")).y;
    assert.ok(top < 430, `the desk begins at ${top}`);
    const buttons = page.locator('[data-act="timeout"]');
    assert.equal(await buttons.count(), 4);
    for (let i = 0; i < 4; i++) {
      const b = await buttons.nth(i).boundingBox();
      assert.ok(b.y + b.height <= 800, `Time out ${i} ends at ${b.y + b.height}`);
    }
    const headings = page.locator(".mail h3");
    assert.equal(await headings.count(), 4);
    for (let i = 0; i < 4; i++) {
      const b = await headings.nth(i).boundingBox();
      assert.ok(b.y + b.height <= 800, `mail heading ${i} ends at ${b.y + b.height}`);
    }
  });
});

test("desk first at 1280x800: the other levels begin their desk above 330 px once the first-time note is read, and above 420 with it", async () => {
  await visit(DESKTOP, async (page) => {
    const tops = {};
    const withNote = {};
    for (let n = 2; n <= 10; n++) {
      await openLevel(page, n);
      await page.evaluate(() => window.scrollTo(0, 0));
      withNote[n] = (await box(page, "#desk")).y;
      // the first-time note is read once, and is not on the desk after that
      if (await page.locator("#notes .note button").count()) await page.locator("#notes .note button").click();
      await page.evaluate(() => window.scrollTo(0, 0));
      tops[n] = (await box(page, "#desk")).y;
    }
    const late = Object.entries(tops).filter(([, top]) => top >= 330);
    assert.deepEqual(late, [], `the desk begins at ${JSON.stringify(tops)}`);
    // and with a note to read it is below by that note, not by more
    const lateNote = Object.entries(withNote).filter(([, top]) => top >= 420);
    assert.deepEqual(lateNote, [], `with the note, the desk begins at ${JSON.stringify(withNote)}`);
  });
});

test("desk first at 390x844: the buttons are above the bar without scrolling, on every level", async () => {
  await visit(PHONE, async (page) => {
    const above = async (why) => {
      await page.evaluate(() => window.scrollTo(0, 0));
      const bar = await box(page, "#bar");
      const buttons = page.locator(".col:first-child .act");
      assert.ok((await buttons.count()) > 0, why);
      const last = await buttons.last().boundingBox();
      assert.ok(last.y + last.height <= bar.y, `${why}: the buttons end at ${last.y + last.height}, the bar begins at ${bar.y}`);
    };
    const timeouts = page.locator('[data-act="timeout"]');
    for (let i = 0; i < 4; i++) {
      const b = await timeouts.nth(i).boundingBox();
      const bar = await box(page, "#bar");
      assert.ok(b.y + b.height <= bar.y, `level 1: Time out ${i} ends at ${b.y + b.height}, the bar begins at ${bar.y}`);
    }
    for (let n = 2; n <= 10; n++) {
      await openLevel(page, n);
      await above(`level ${n}`);
    }
  });
});

test("the intro is whole until level 1 is solved, and How it works opens a panel of six lines", async () => {
  await visit(DESKTOP, async (page) => {
    assert.equal(await page.locator("#intro").isVisible(), true);
    assert.match(await text(page, "#intro"), /^A few servers sell the seats of a small theater\./);
    assert.match(await text(page, "#intro"), /Can you get them to make a mistake\?$/);
    const intro = await box(page, "#intro");
    const how = await box(page, "#how-button");
    assert.ok(how.y >= intro.y + intro.height - 1, "the button is under the intro");
    assert.equal(await page.locator("#how").isHidden(), true);
    assert.equal(await page.locator("#how-button").getAttribute("aria-expanded"), "false");
    await page.locator("#how-button").click();
    assert.equal(await page.locator("#how").isVisible(), true);
    assert.equal(await page.locator("#how-button").getAttribute("aria-expanded"), "true");
    assert.equal(await page.locator("#how-list li").count(), 6);
    assert.match(await text(page, "#how-list li:nth-child(1)"), /^Nothing arrives until you deliver it/);
    assert.match(await text(page, "#how-list li:nth-child(6)"), /^The hint knows the shortest way from where you are/);
    await page.locator("#how-button").click();
    assert.equal(await page.locator("#how").isHidden(), true);
    await pressAll(page, await wayOf(page, 1));
    await failed(page);
    assert.equal(await page.locator("#intro").isHidden(), true);
    const title = await box(page, "#title");
    const button = await box(page, "#how-button");
    assert.ok(Math.abs(button.y + button.height / 2 - (title.y + title.height / 2)) < title.height, "the button is beside the title");
    assert.ok(button.x > title.x + title.width - 1);
  });
  await visit(DESKTOP, async (page) => {
    await openLevel(page, 2);
    assert.equal(await page.locator("#intro").isHidden(), true);
  });
});

test("the intro of an unsolved level 1 comes back with level 1, and is kept short on other levels", async () => {
  await visit(DESKTOP, async (page) => {
    await openLevel(page, 4);
    assert.equal(await page.locator("#intro").isHidden(), true);
    await openLevel(page, 1);
    assert.equal(await page.locator("#intro").isVisible(), true);
  });
});

test("from 900 px the task card sets title, goal and mistake side by side, and the bar is one sticky row", async () => {
  await visit([1000, 800], async (page) => {
    await openLevel(page, 2);
    const goal = await box(page, "#goal");
    const mistake = await box(page, "#mistake");
    assert.ok(mistake.x > goal.x + goal.width / 2, "goal and mistake are beside each other");
    assert.ok(Math.abs(mistake.y - goal.y) < 8);
    const bar = await box(page, "#bar");
    const body = await box(page, "main");
    assert.ok(Math.abs(bar.width - body.width) < 2, "the bar is the width of the page");
    assert.ok(bar.height < 110, `the bar is ${bar.height} high`);
    assert.equal(await page.locator("#bar").evaluate((el) => getComputedStyle(el).position), "sticky");
    const say = await box(page, "#say");
    const controls = await box(page, "#controls");
    assert.ok(controls.x > say.x + say.width - 1 || controls.x > bar.x + bar.width / 2, "buttons are at the right");
  });
});

test("on a phone the levels are one row that scrolls sideways, with the open level in view", async () => {
  await visit(PHONE, async (page) => {
    const scroll = await page.locator("#levels").evaluate((el) => ({ scrolls: el.scrollWidth > el.clientWidth, overflow: getComputedStyle(el).overflowX, left: el.scrollLeft }));
    assert.equal(scroll.scrolls, true);
    assert.equal(scroll.overflow, "auto");
    assert.equal(scroll.left, 0);
    const first = await box(page, '[data-level="1"]');
    const last = await box(page, '[data-level="11"]');
    assert.ok(Math.abs(first.y - last.y) < 4, "one row");
    // a number is cut at the edge
    const cut = await page.locator("#level-list button").evaluateAll((els) => els.filter((el) => el.getBoundingClientRect().right > innerWidth && el.getBoundingClientRect().left < innerWidth).length);
    assert.equal(cut, 1);
    await openLevel(page, 9);
    await page.waitForTimeout(300);
    const nine = await box(page, '[data-level="9"]');
    assert.ok(nine.x >= 0 && nine.x + nine.width <= 390, `level 9 at ${nine.x}`);
    assert.ok((await page.locator("#levels").evaluate((el) => el.scrollLeft)) > 0);
    assert.equal(await page.locator("#levels button").last().textContent(), "Your own servers");
  });
});

test("from 900 px the result is in two columns and low", async () => {
  await visit(DESKTOP, async (page) => {
    await pressAll(page, await wayOf(page, 1));
    await failed(page);
    const main = await box(page, ".result-main");
    const side = await box(page, ".result-side");
    assert.ok(side.x >= main.x + main.width - 1, "the second column is at the right");
    const result = await box(page, "#result");
    assert.ok(result.height <= 280, `the result is ${result.height} high`);
    assert.match(await text(page, ".result-main"), /What happened/);
    assert.match(await text(page, ".result-main"), /Why they let it happen/);
    assert.match(await text(page, ".result-side"), /The rule that prevents it/);
    const tops = await page.locator("#result h3").evaluateAll((els) => els.map((el) => Math.round(el.getBoundingClientRect().top)));
    assert.equal(tops[0], tops[2], "the two columns begin at the same height");
    const buttons = await page.locator("#result .actions button").evaluateAll((els) => els.map((el) => Math.round(el.getBoundingClientRect().top)));
    assert.equal(buttons.length, 4);
    assert.equal(new Set(buttons).size, 1, "the buttons are in one row");
  });
});

test("from 900 px the history is a table with the lanes at the left, and the lane names are in a row", async () => {
  await visit(DESKTOP, async (page) => {
    await pressAll(page, await wayOf(page, 1, 3));
    const row = await box(page, ".rows .row");
    const strip = await box(page, ".rows .row .strip");
    const words = await box(page, ".rows .row .words");
    assert.ok(strip.width / row.width > 0.45 && strip.width / row.width < 0.62, `the lanes are ${strip.width} of ${row.width}`);
    assert.ok(words.x >= strip.x + strip.width - 1);
    assert.ok(row.height <= 50, `a row is ${row.height} high`);
    assert.equal(await page.locator("#lanes .badge").count(), 4);
    assert.equal(await page.locator("#lanes").evaluate((el) => getComputedStyle(el).position), "sticky");
    const back = await box(page, ".rows .row .goback");
    assert.equal(await page.locator(".rows .row .goback").first().innerText(), "Back to here");
    assert.ok(back.x > words.x + words.width / 2);
  });
});

test("on a phone each history step has a small Back button at the right of its text, and the lane names are shown", async () => {
  await visit(PHONE, async (page) => {
    await pressAll(page, await wayOf(page, 1, 2));
    assert.equal(await page.locator("#lanes .badge").count(), 4);
    const back = page.locator(".rows .row .goback").first();
    assert.equal(await back.getAttribute("aria-label"), "Back to here, after move 1");
    assert.equal((await back.textContent()).replace(/\s+/g, " ").trim().includes("Back"), true);
    const visible = await back.evaluate((el) => [...el.children].filter((c) => getComputedStyle(c).display !== "none").map((c) => c.textContent));
    assert.deepEqual(visible, ["Back"]);
    const b = await back.boundingBox();
    assert.ok(b.width >= 44 && b.height >= 40, `${b.width}x${b.height}`);
    const what = await back.locator("xpath=ancestor::li").locator(".what").boundingBox();
    assert.ok(b.x > what.x + what.width / 2 - 1 && b.y < what.y + what.height, "the button is beside the text, not under it");
    await back.click();
    assert.equal((await game(page)).moves, 1);
  });
});

// The second round: who leads

test("a card shows what its server is: a follower is white, a candidate tinted, a leader in full color", async () => {
  await visit(DESKTOP, async (page) => {
    const color = (selector) => page.locator(selector).first().evaluate((el) => getComputedStyle(el).backgroundColor);
    assert.equal(await color(".card"), "rgb(255, 255, 255)");
    assert.equal(await page.locator(".card .role").first().textContent(), "No leader yet");
    assert.equal(await page.locator(".card .voted").count(), 0);
    await page.locator('[data-act="timeout"][data-server="A"]').click();
    const candidate = await color(".card.role-candidate");
    assert.notEqual(candidate, "rgb(255, 255, 255)");
    assert.match(await text(page, ".card.role-candidate .role"), /^Asks for votes, round 1/);
    await pressAll(page, (await wayOf(page, 1)).slice(1));
    await failed(page);
    assert.equal(await page.locator(".card.role-leader").count(), 2);
    const leader = await color(".card.role-leader");
    assert.notEqual(leader, candidate);
    assert.notEqual(leader, "rgb(255, 255, 255)");
    assert.match((await page.locator(".card.role-leader .role").first().textContent()).trim(), /^Leads round 1$/);
    // the leader's line is the largest of its card
    const sizes = await page.locator(".card.role-leader").first().evaluate((el) => [...el.querySelectorAll("p")].map((p) => parseFloat(getComputedStyle(p).fontSize)));
    const role = await page.locator(".card.role-leader .role").first().evaluate((p) => parseFloat(getComputedStyle(p).fontSize));
    assert.equal(role, Math.max(...sizes));
    // the envelopes keep the color of who sent them
    const mail = await page.locator(".env").first().evaluate((el) => [el.className, getComputedStyle(el).backgroundColor]);
    assert.match(mail[0], /\bs[0-3]\b/);
  });
});

test("a leader that has not heard of a later round says so, in a light tint", async () => {
  await visit(DESKTOP, async (page) => {
    const g0 = await game(page);
    assert.equal(g0.moves, 0);
    await page.locator('[data-act="timeout"][data-server="A"]').click();
    for (const to of ["B"]) {
      const m = (await game(page)).messages.find((x) => x.kind === "request" && x.to === to);
      await press(page, { move: "deliver", arg: m.id });
    }
    const vote = (await game(page)).messages.find((x) => x.kind === "vote");
    await press(page, { move: "deliver", arg: vote.id });
    const leaderColor = await page.locator(".card.role-leader").evaluate((el) => getComputedStyle(el).backgroundColor);
    assert.equal(await page.locator(".card.stale").count(), 0);
    await page.locator('[data-act="timeout"][data-server="B"]').click();
    const stale = page.locator(".card.stale");
    assert.equal(await stale.count(), 1);
    assert.match(await text(page, ".card.stale .unheard"), /^Hasn't heard of round 2$/);
    assert.notEqual(await stale.evaluate((el) => getComputedStyle(el).backgroundColor), leaderColor);
    assert.equal(await page.locator(".card.stale .crown svg path").evaluate((p) => getComputedStyle(p).fill), "none");
  });
});

test("the card of the server that a move changed gets a ring for a moment, but not with reduced motion", async () => {
  await visit(DESKTOP, async (page) => {
    await page.locator('[data-act="timeout"][data-server="A"]').click();
    assert.equal(await page.locator('.card.ring[data-server="A"]').count(), 1);
    assert.equal(await page.locator('.card[data-server="A"]').evaluate((el) => getComputedStyle(el).animationName), "ring");
    assert.equal(await page.locator('.card[data-server="A"]').evaluate((el) => parseFloat(getComputedStyle(el).animationDuration)), 0.7);
  }, { pace: "?pace=1500" });
  await visit(DESKTOP, async (page) => {
    await page.locator('[data-act="timeout"][data-server="A"]').click();
    assert.equal(await page.locator(".card.ring").count(), 0);
  }, { pace: "?pace=1500", reducedMotion: "reduce" });
});

// The second round: mail

test("messages that change nothing are in one closed fold at the end of the column, and the fold stays as left", async () => {
  await visit(DESKTOP, async (page) => {
    await page.locator('[data-act="timeout"][data-server="A"]').click();
    await page.locator('[data-act="timeout"][data-server="B"]').click();
    const fold = page.locator('.col[aria-label="Server B"] details.fold');
    assert.equal(await fold.count(), 1);
    assert.equal(await fold.evaluate((el) => el.open), false);
    assert.match(await text(page, '.col[aria-label="Server B"] details.fold summary'), /^1 message that changes nothing$/);
    const live = await box(page, '.col[aria-label="Server B"] .mail-list > :first-child');
    const folded = await box(page, '.col[aria-label="Server B"] details.fold');
    assert.ok(folded.y >= live.y, "the fold is after the live mail");
    const mails = await page.locator('.col[aria-label="Server B"] .mail-list > *').evaluateAll((els) => els.map((e) => e.tagName));
    assert.equal(mails.at(-1), "DETAILS");
    await fold.locator("summary").click();
    assert.equal(await fold.evaluate((el) => el.open), true);
    await page.locator('[data-act="timeout"][data-server="C"]').click();
    assert.equal(await page.locator('.col[aria-label="Server B"] details.fold').evaluate((el) => el.open), true);
    await page.locator("#again").click();
    await page.locator('[data-act="timeout"][data-server="A"]').click();
    await page.locator('[data-act="timeout"][data-server="B"]').click();
    assert.equal(await page.locator('.col[aria-label="Server B"] details.fold').evaluate((el) => el.open), false);
  });
});

test("a hint that points into the fold opens it", async () => {
  // The checker's hints never deliver a message that changes nothing, so the hint is set by hand.
  await visit(DESKTOP, async (page) => {
    await page.locator('[data-act="timeout"][data-server="A"]').click();
    await page.locator('[data-act="timeout"][data-server="B"]').click();
    const folded = (await game(page)).messages.find((m) => m.nothing && m.to === "B");
    assert.ok(folded);
    assert.equal(await page.locator('.col[aria-label="Server B"] details.fold').evaluate((el) => el.open), false);
    await page.evaluate((id) => {
      window.splitBrain.hint = { state: "found", way: [{ move: "deliver", arg: id }], tried: 1 };
      window.splitBrain.render();
    }, folded.id);
    assert.equal(await page.locator('.col[aria-label="Server B"] details.fold').evaluate((el) => el.open), true);
    assert.equal(await page.locator(".hinted").isVisible(), true);
    assert.equal(await page.locator(".hinted").evaluate((el) => el.closest("details") !== null), true);
  });
});

test("on a phone a hint scrolls to what it marks, above the bar", async () => {
  await visit(PHONE, async (page) => {
    await openLevel(page, 10);
    const { way } = await level(page, 10);
    let scrolled = 0;
    for (let i = 0; i < way.length; i++) {
      await pressAll(page, way.slice(i, i + 1));
      if (await page.locator("#result").isVisible()) break;
      await page.evaluate(() => window.scrollTo(0, 0));
      await page.locator("#hint-button").click();
      await page.locator(".hinted").waitFor({ state: "attached" });
      await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
      const mark = await box(page, ".hinted");
      const bar = await box(page, "#bar");
      assert.ok(mark.y >= 0 && mark.y + mark.height <= bar.y, `after move ${i + 1} the mark is at ${mark.y} to ${mark.y + mark.height}, the bar at ${bar.y}`);
      if ((await page.evaluate(() => scrollY)) > 0) scrolled++;
    }
    assert.ok(scrolled > 0, "some of the marks were behind the bar");
  });
});

test("in a level with copies the button for a copy is a part of the envelope, at its right", async () => {
  await visit(DESKTOP, async (page) => {
    await openLevel(page, 4);
    await page.locator('[data-act="timeout"][data-server="A"]').click();
    const copy = page.locator("[data-copy]").first();
    assert.equal((await copy.textContent()).trim(), "Keep a copy");
    assert.match((await copy.getAttribute("aria-label")) ?? "", /^Deliver, keep a copy\./);
    const c = await copy.boundingBox();
    assert.ok(c.width >= 40 && c.height >= 40, `${c.width}x${c.height}`);
    const env = await box(page, `[data-deliver="${await copy.getAttribute("data-copy")}"]`);
    assert.ok(c.x >= env.x + env.width - 2, "the copy button is at the right of the envelope");
    assert.ok(c.y < env.y + env.height && c.y + c.height > env.y, "and at its height");
    const before = (await game(page)).messages.length;
    await copy.click();
    assert.equal((await game(page)).moves, 2);
    assert.ok((await game(page)).messages.length >= before);
  });
  await visit(PHONE, async (page) => {
    await openLevel(page, 4);
    await page.locator('[data-act="timeout"][data-server="A"]').click();
    await assertFits(page);
    const copy = page.locator("[data-copy]").first();
    const c = await copy.boundingBox();
    assert.ok(c.width >= 40 && c.height >= 40, `${c.width}x${c.height}`);
  });
});

// The second round: the player's success

test("the headline of a solved level is a check in ink with a green edge, and red is for what is broken", async () => {
  await visit(DESKTOP, async (page) => {
    await pressAll(page, await wayOf(page, 1));
    await failed(page);
    assert.match(await title(page), /^Solved: two leaders in round \d$/);
    assert.equal(await page.locator("#result-title .check").count(), 1);
    assert.equal(await page.locator("#result.solved").count(), 1);
    assert.equal(await page.locator("#result").evaluate((el) => getComputedStyle(el).borderLeftColor), "rgb(30, 107, 69)");
    assert.equal(await page.locator("#result-title").evaluate((el) => getComputedStyle(el).color), "rgb(42, 26, 58)");
    const moves = await text(page, "#result .moves");
    assert.equal(moves, `${(await level(page, 1)).least} moves, the fewest possible.`);
  });
});

test("a way that took more moves says what is possible, and the best only when it is another number", async () => {
  await visit(DESKTOP, async (page) => {
    await openLevel(page, 2);
    const l = await level(page, 2);
    await pressAll(page, l.way);
    await failed(page);
    await page.locator("#again-result").click();
    // a longer way: a time out first that the level's own way does not need, then the way
    const g = await game(page);
    const spare = g.servers.map((s, i) => [s, i]).find(([s, i]) => s.moves.includes("timeout") && !(l.way[0].move === "timeout" && l.way[0].arg === i));
    assert.ok(spare);
    await press(page, { move: "timeout", arg: spare[1] });
    for (let i = 0; i < 40; i++) {
      if (await page.locator("#result").isVisible()) break;
      await page.locator("#hint-button").click();
      await page.locator(".hinted").waitFor({ state: "attached" });
      await page.evaluate(() => document.querySelector(".hinted").closest("details")?.setAttribute("open", ""));
      await page.locator(".hinted").click();
    }
    await failed(page);
    const moves = (await game(page)).moves;
    const line = await text(page, "#result .moves");
    if (moves === l.least) assert.equal(line, `${moves} moves, the fewest possible.`);
    else assert.equal(line, `${moves} moves. It can be done in ${l.least}. Your best is ${l.least}.`);
  });
});

test("the shortest way is shown without a check, and the workbench says they broke", async () => {
  await visit(DESKTOP, async (page) => {
    await openLevel(page, 2);
    await pressAll(page, (await level(page, 2)).way);
    await failed(page);
    await page.locator("#show-way").click();
    await page.locator("#result-title", { hasText: /^The shortest way: / }).waitFor();
    assert.equal(await page.locator("#result-title .check").count(), 0);
    assert.equal(await page.locator("#result.solved").count(), 0);
  });
});

test("a shown way that the player ends by hand is the player's", async () => {
  await visit(DESKTOP, async (page) => {
    await openLevel(page, 2);
    const { way } = await level(page, 2);
    await pressAll(page, way);
    await failed(page);
    await page.locator("#show-way").click();
    await page.locator("#result-title", { hasText: /^The shortest way: / }).waitFor();
    await page.locator("#undo-result").click();
    await pressAll(page, way.slice(-1));
    await failed(page);
    assert.match(await title(page), /^Solved: /);
  });
});

test("once the servers have failed the mail can't be delivered, and the moves that led there are marked", async () => {
  await visit(DESKTOP, async (page) => {
    await openLevel(page, 4);
    assert.equal(await page.locator("#lanes").isVisible(), false, "no table before the first move");
    await pressAll(page, await wayOf(page, 4, 1));
    assert.equal(await page.locator("#lanes").isVisible(), true);
    assert.doesNotMatch(await text(page, "#history-about"), /red edge/);
    await pressAll(page, (await wayOf(page, 4)).slice(1));
    await failed(page);
    assert.ok((await page.locator(".env").count()) > 0);
    assert.equal(await page.locator(".env:enabled").count(), 0);
    assert.equal(await page.locator(".copy").count(), 0);
    assert.match(await text(page, "#history-about"), /The moves with a red edge led to the failure\.$/);
    assert.ok((await page.locator(".row.mark .sr-only").count()) > 0);
    const desk = await box(page, "#desk");
    const cols = await page.locator(".col").evaluateAll((els) => els.map((el) => el.getBoundingClientRect()).map((r) => [r.left, r.right]));
    assert.ok(cols[0][0] >= desk.x - 0.5 && cols.at(-1)[1] <= desk.x + desk.width + 0.5, "the torn desk stays in the page's width");
  });
});

test("the first-time notes are one box with one Got it, and are gone while a result is shown", async () => {
  await visit(DESKTOP, async (page) => {
    await openLevel(page, 8);
    assert.equal(await page.locator("#notes .note").count(), 1);
    assert.equal(await page.locator("#notes .note button").count(), 1);
    assert.equal(await page.locator("#notes .note").getAttribute("data-note"), "restart bookings");
    assert.equal(await page.locator("#notes .note .note-text p").count(), 2);
    assert.match(await text(page, "#notes .note"), /"Restart" clears what a server has in memory/);
    assert.match(await text(page, "#notes .note"), /Take a booking/);
    await page.locator("#notes .note button").click();
    assert.equal(await page.locator("#notes .note").count(), 0);
    await openLevel(page, 6);
    assert.equal(await page.locator("#notes .note").count(), 0, "the booking note was read with the restart note");
    await openLevel(page, 4);
    assert.equal(await page.locator("#notes .note").count(), 1);
    assert.match(await text(page, "#notes .note"), /"Keep a copy"/);
    await openLevel(page, 3);
    assert.equal(await page.locator("#notes .note").count(), 0);
    // a note that was not read is not shown with a result
    await openLevel(page, 4);
    await pressAll(page, await wayOf(page, 4));
    await failed(page);
    assert.equal(await page.locator("#notes .note").count(), 1);
    assert.equal(await page.locator("#notes").isVisible(), false);
    assert.equal(await page.locator("#bar-notes .note").count(), 0);
    await page.locator("#undo-result").click();
    assert.equal(await page.locator("#notes").isVisible(), true);
  });
});

test("the line of what is left to use", async () => {
  await visit(DESKTOP, async (page) => {
    await openLevel(page, 6);
    assert.match(await text(page, "#left"), /^Left to use: .*1 booking\.$/);
    await openLevel(page, 1);
    assert.equal(await text(page, "#left"), "");
  });
});

// The second round: the workbench

test("the workbench has its own rules, a list of the ones that were off, and All on", async () => {
  await visit(DESKTOP, async (page) => {
    await page.locator("#workbench-link").click();
    assert.equal(await page.locator("#bench legend").first().textContent(), "The rules of Raft");
    assert.equal(await page.locator("#bench .rules-help").textContent(), "Turn off a rule to give your servers that mistake.");
    assert.match(await text(page, "#bench-text"), /^Choose which rules your servers follow and what the network may do\./);
    assert.match(await text(page, "#bench-text"), /It looks up to round 4\.$/);
    assert.equal(await page.locator(".switch .rule-text").count(), 10);
    const all = page.locator("#rules-all");
    assert.equal(await all.textContent(), "All on");
    assert.equal(await all.isDisabled(), true);
    assert.equal(await page.locator(".switch .off:visible").count(), 0);
    await page.locator('#bench-rules input[data-rule="1"]').uncheck();
    await page.locator('#bench-rules input[data-rule="4"]').uncheck();
    assert.equal(await all.isDisabled(), false);
    assert.equal(await page.locator(".switch .off:visible").count(), 2);
    assert.equal(await page.locator(".switch .off:visible").first().textContent(), "off");
    await page.locator("#bench-check").click();
    await page.locator("#bench-show").waitFor({ state: "visible" });
    await page.locator("#bench-show").click();
    await page.locator("#result-title", { hasText: /^They broke: / }).waitFor();
    assert.equal(await page.locator("#result .off-rules li").count(), 2);
    assert.equal(await page.locator("#bench-show").count(), 1);
  });
  await visit(DESKTOP, async (page) => {
    await page.locator("#workbench-link").click();
    await page.locator('#bench-rules input[data-rule="1"]').uncheck();
    await page.locator("#rules-all").click();
    assert.equal(await page.locator('#bench-rules input:not(:checked)').count(), 0);
    assert.equal(await page.locator("#rules-all").isDisabled(), true);
  });
});

// The second round: tickets

test("a customer's ticket has a stub, and a lost booking is torn along the perforation", async () => {
  await visit(DESKTOP, async (page) => {
    await openLevel(page, 6);
    const ticket = page.locator("#customers .customer").first();
    assert.match(await ticket.locator(".tmain").textContent(), /^Ana\w+/);
    assert.match(await ticket.locator(".stub").textContent(), /^seat \d+$/);
    assert.equal(await page.locator("#customers .customer.lost").count(), 0);
    await pressAll(page, await wayOf(page, 6));
    await failed(page);
    const lost = page.locator("#customers .customer.lost");
    assert.equal(await lost.count(), 1);
    assert.match(await lost.locator(".cstate").textContent(), /^lost$/);
    assert.doesNotMatch(await text(page, "#customers"), /gone/);
    assert.notEqual(await lost.locator(".stub").evaluate((el) => getComputedStyle(el).transform), "none");
    assert.notEqual(await lost.locator(".stub").evaluate((el) => getComputedStyle(el).clipPath), "none");
    assert.notEqual(await lost.locator(".tmain").evaluate((el) => getComputedStyle(el).clipPath), "none");
  });
});

// The second round: the shortest way

test("the shortest way plays a move every 1500 ms, with its own bar, and Stop here and Skip to the end", async () => {
  await visit(
    DESKTOP,
    async (page) => {
      const l = await level(page, 2);
      await openLevel(page, 2);
      await pressAll(page, l.way);
      await failed(page);
      assert.equal(await page.evaluate(() => window.splitBrain.pace), 1500);
      await page.locator("#show-way").click();
      assert.equal(await page.locator("#playing").isVisible(), true);
      assert.equal(await page.locator("#controls").isVisible(), false);
      assert.match(await text(page, "#say"), new RegExp(`^Showing the shortest way, ${l.least} moves\\.$`));
      await page.waitForFunction(() => window.splitBrain.game.moves >= 1, null, { timeout: 4000 });
      assert.equal((await game(page)).moves, 1);
      assert.match(await text(page, "#say"), new RegExp(`^Showing the shortest way, move 1 of ${l.least}\\.$`));
      await page.waitForTimeout(1000);
      assert.equal((await game(page)).moves, 1, "the next move comes 1500 ms after the first");
      await page.waitForFunction(() => window.splitBrain.game.moves >= 2, null, { timeout: 3000 });
      assert.equal(await page.locator("#stop-way").textContent(), "Stop here");
      await page.locator("#stop-way").click();
      assert.equal(await page.locator("#playing").isHidden(), true);
      assert.equal(await page.locator("#controls").isVisible(), true);
      const stopped = (await game(page)).moves;
      await page.waitForTimeout(2000);
      assert.equal((await game(page)).moves, stopped);
      assert.equal(await page.evaluate(() => window.splitBrain.best[2]), l.least);
    },
    { pace: "?pace=1500" },
  );
});

test("Skip to the end finishes the shown way, and a click on the desk stops it", async () => {
  await visit(
    DESKTOP,
    async (page) => {
      const l = await level(page, 2);
      await openLevel(page, 2);
      await pressAll(page, l.way);
      await failed(page);
      await page.locator("#show-way").click();
      await page.locator("#skip-way").click();
      await page.locator("#result-title", { hasText: /^The shortest way: / }).waitFor({ timeout: 5000 });
      assert.equal((await game(page)).moves, l.least);
    },
    { pace: "?pace=1500" },
  );
  await visit(
    DESKTOP,
    async (page) => {
      const l = await level(page, 2);
      await openLevel(page, 2);
      await pressAll(page, l.way);
      await failed(page);
      await page.locator("#show-way").click();
      await page.waitForFunction(() => window.splitBrain.game.moves >= 1, null, { timeout: 4000 });
      await page.locator("#desk .card").first().click({ position: { x: 5, y: 5 } });
      assert.equal(await page.locator("#playing").isHidden(), true);
      const stopped = (await game(page)).moves;
      await page.waitForTimeout(2000);
      assert.equal((await game(page)).moves, stopped);
      assert.ok(stopped < l.least);
    },
    { pace: "?pace=1500" },
  );
});

test("the shown way keeps its pace with reduced motion", async () => {
  await visit(
    DESKTOP,
    async (page) => {
      assert.equal(await page.evaluate(() => window.splitBrain.pace), 1500);
    },
    { pace: "?pace=1500", reducedMotion: "reduce" },
  );
});

// The second round: the keyboard focus

test("the focus is not lost: Next level, the level buttons, Show me, and Got it", async () => {
  await visit(DESKTOP, async (page) => {
    const active = () => page.evaluate(() => document.activeElement?.id || document.activeElement?.tagName);
    await pressAll(page, await wayOf(page, 1));
    await failed(page);
    await page.locator("#next-level").click();
    assert.equal(await active(), "task-title");
    await page.locator('button[data-level="5"]').click();
    await page.waitForFunction(() => window.splitBrain.level === 5);
    assert.equal(await page.evaluate(() => document.activeElement?.dataset.level), "5");
    await openLevel(page, 4);
    await page.locator("#notes .note button").focus();
    await page.keyboard.press("Enter");
    assert.equal(await page.evaluate(() => document.activeElement?.closest("#bar") !== null), true);
  });
  await visit(DESKTOP, async (page) => {
    await page.locator("#workbench-link").click();
    for (let i = 0; i < 10; i++) await page.locator(`#bench-rules input[data-rule="${i}"]`).uncheck();
    await page.locator("#bench-check").click();
    await page.locator("#bench-show").waitFor({ state: "visible" });
    await page.locator("#bench-show").focus();
    await page.keyboard.press("Enter");
    await page.locator("#result-title", { hasText: /^They broke: / }).waitFor();
    assert.notEqual(await page.evaluate(() => document.activeElement?.tagName), "BODY");
  });
});

// The second round: when it does not load

test("when the engine cannot load the page says so, in place of the desk", async () => {
  await visit(
    DESKTOP,
    async (page) => {
      await page.locator("p.load-failed").waitFor();
      assert.equal(await text(page, "p.load-failed"),"The page could not load. Reload it to try again.");
      assert.equal(await page.locator("p.load-failed").getAttribute("role"), "alert");
      assert.equal(await page.locator("#task").isHidden(), true);
      assert.equal(await page.locator("#bar").isHidden(), true);
      assert.equal(await page.locator("#desk .col").count(), 0);
    },
    { ready: false, before: (page) => page.route("**/*.wasm", (route) => route.abort()) },
  );
});

test("the page has a sentence for those without JavaScript, and its result is not a live region", async () => {
  const html = await readFile(join(WEB, "index.html"), "utf8");
  assert.match(html, /<noscript>[^<]*<p class="noscript">This page needs JavaScript to play the servers\.<\/p>\s*<\/noscript>/);
  assert.match(html, /<section class="result" id="result" hidden><\/section>/);
  await visit(DESKTOP, async (page) => {
    await pressAll(page, await wayOf(page, 1));
    await failed(page);
    assert.equal(await page.locator("#result").getAttribute("aria-live"), null);
    assert.equal(await page.locator("#result [aria-live]").count(), 0);
    assert.equal(await page.evaluate(() => document.activeElement?.id), "result-title");
  });
});

test("the footer and the workbench tell what the page is", async () => {
  await visit(DESKTOP, async (page) => {
    assert.equal(
      (await text(page, "footer p")).replace(/\s+/g, " "),
      "The servers run the Raft consensus algorithm, written in Rust and built to WebAssembly. The hints come from a checker in your browser that tries every order of messages.",
    );
  });
});

test("the shots", async () => {
  for (const [name, size] of SIZES) {
    await visit(size, async (page) => {
      await snap(page, `${name}-1-start`);
      await pressAll(page, await wayOf(page, 1, 3));
      await snap(page, `${name}-2-three-moves`);
      await pressAll(page, (await wayOf(page, 1)).slice(3));
      await snap(page, `${name}-3-two-leaders`);

      await openLevel(page, 6);
      await pressAll(page, await wayOf(page, 6, 6));
      await snap(page, `${name}-4-bookings-before`);
      await pressAll(page, (await wayOf(page, 6)).slice(6));
      await snap(page, `${name}-5-booking-lost`);

      await openLevel(page, 4);
      await pressAll(page, await wayOf(page, 4, 3));
      await snap(page, `${name}-6-copies`);

      await openLevel(page, 10);
      await pressAll(page, await wayOf(page, 10, 12));
      await snap(page, `${name}-7-level-10`);

      await openLevel(page, 2);
      await page.getByRole("button", { name: "Hint", exact: true }).click();
      await page.locator(".hinted").waitFor();
      await snap(page, `${name}-8-hint`);

      await openLevel(page, 11);
      await page.getByRole("button", { name: "I give up", exact: true }).click();
      await page.locator("#result-title", { hasText: "Nothing breaks them" }).waitFor({ timeout: 120_000 });
      await snap(page, `${name}-9-gave-up`);

      await page.locator("#workbench-link").click();
      await snap(page, `${name}-10-workbench`);
    });
  }
});

test("the shots of more scenes", async () => {
  for (const [name, size] of SIZES) {
    await visit(size, async (page) => {
      // level 3 after a restart
      await openLevel(page, 3);
      const way = await wayOf(page, 3);
      const restart = way.findIndex((mv) => mv.move === "restart");
      assert.ok(restart >= 0);
      await pressAll(page, way.slice(0, restart + 1));
      await snap(page, `${name}-11-after-restart`);

      // level 4, four servers with copies
      await openLevel(page, 4);
      await pressAll(page, await wayOf(page, 4, 2));
      await snap(page, `${name}-12-copies-four`);

      // a fold, open
      await openLevel(page, 1);
      await page.locator('[data-act="timeout"][data-server="A"]').click();
      await page.locator('[data-act="timeout"][data-server="B"]').click();
      await page.locator('.col[aria-label="Server B"] details.fold summary').click();
      await snap(page, `${name}-13-fold-open`);

      // How it works, open
      await page.locator("#again").click();
      await page.locator("#how-button").click();
      await snap(page, `${name}-14-how-it-works`);
    });
    await visit(size, async (page) => {
      // the shortest way while it plays
      await openLevel(page, 2);
      const l = await level(page, 2);
      await pressAll(page, l.way);
      await failed(page);
      await page.locator("#show-way").click();
      await page.waitForFunction(() => window.splitBrain.game.moves >= 2, null, { timeout: 6000 });
      await snap(page, `${name}-15-shortest-way-playing`);
    }, { pace: "?pace=1500" });
    await visit(size, async (page) => {
      // the workbench with two rules off, and its result
      await page.locator("#workbench-link").click();
      await page.locator('#bench-rules input[data-rule="1"]').uncheck();
      await page.locator('#bench-rules input[data-rule="4"]').uncheck();
      await snap(page, `${name}-16-workbench-two-off`);
      await page.locator("#bench-check").click();
      await page.locator("#bench-show").waitFor({ state: "visible" });
      await page.locator("#bench-show").click();
      await page.locator("#result-title", { hasText: /^They broke: / }).waitFor();
      await snap(page, `${name}-17-workbench-result`);
    });
  }
});
