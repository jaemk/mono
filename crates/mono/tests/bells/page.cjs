// Uses the page in a browser. See bin/bells-e2e.sh.

const assert = require("node:assert/strict");
const { readFile } = require("node:fs/promises");
const { createServer } = require("node:http");
const { extname, join } = require("node:path");
const { after, before, test } = require("node:test");
const { chromium } = require("playwright-core");

const WEB = join(__dirname, "../../../../static/bells");
const TYPES = {
  ".html": "text/html",
  ".js": "text/javascript",
  ".css": "text/css",
  ".woff2": "font/woff2",
};
const OUT = process.env.OUT || join(__dirname, "../../../../local/bells-e2e");
/** An ordinary day, to look at the page as it is when it is not New Year's Eve. */
const DAY = "now=2026-07-04T12:00:00";
const PHONE = { width: 390, height: 844 };
const DESKTOP = { width: 1440, height: 900 };

let server;
let browser;
let base;

before(async () => {
  server = createServer(async (request, response) => {
    const { pathname } = new URL(request.url, "http://x");
    const file = join(WEB, pathname.endsWith("/") ? `${pathname}index.html` : pathname);
    const body = await readFile(file).catch(() => null);
    response.writeHead(body ? 200 : 404, { "content-type": TYPES[extname(file)] ?? "text/plain" });
    response.end(body);
  });
  await new Promise((ready) => server.listen(0, "127.0.0.1", ready));
  base = `http://127.0.0.1:${server.address().port}/`;
  browser = await chromium.launch({
    executablePath: process.env.CHROME || undefined,
    args: ["--autoplay-policy=no-user-gesture-required"],
  });
});

after(async () => {
  await browser?.close();
  server?.close();
});

/**
 * Opens the page at `query` (and `hash`) and hands it to `use`. The test fails when the console
 * said anything bad.
 */
async function visit(query, use, { viewport = DESKTOP, reduced = false, touch = false, hash = "", first } = {}) {
  const context = await browser.newContext({
    viewport,
    reducedMotion: reduced ? "reduce" : "no-preference",
    hasTouch: touch,
    isMobile: touch,
  });
  const page = await context.newPage();
  const bad = [];
  page.on("console", (message) => {
    if (message.type() === "error" || message.type() === "warning") bad.push(message.text());
  });
  page.on("pageerror", (error) => bad.push(error.message));
  await first?.(page);
  await page.goto(`${base}?${query}${hash}`);
  await page.waitForFunction(() => window.bells);
  try {
    await use(page);
  } finally {
    await context.close();
  }
  assert.deepEqual(bad, [], "nothing in the console");
}

const shot = async (page, name) => {
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.screenshot({ path: join(OUT, `${name}.png`) });
};
/** Turns on ringing by hand and presses Ring. The bells wait until the rope is taken. */
async function standBy(page) {
  await page.locator("#hand").check();
  await page.locator("#ring").click();
  await page.locator("#pull").waitFor();
}
const followed = (page) => page.locator("#follow input:checked").inputValue();
const follow = (page, bell) => page.locator(`#follow input[value="${bell}"]`).check();
const text = (page, id) => page.locator(`#${id}`).innerText();
const waitText = (page, id, pattern, timeout = 20000) =>
  page.waitForFunction(
    ([id, source]) => new RegExp(source).test(document.getElementById(id).textContent),
    [id, pattern.source],
    { timeout },
  );

test("it stands with Plain Bob Minor, and shows the start of the method", async () => {
  await visit(DAY, async (page) => {
    assert.equal(await text(page, "board-method"), "Plain Bob Minor");
    assert.match(await text(page, "board-detail"), /^60 changes on six bells$/);
    assert.equal(await text(page, "ring"), "Ring");
    assert.equal(await followed(page), "2");
    assert.equal(await text(page, "speed-out"), "3.9 s for two rows");
    assert.equal(await page.locator("#own").isVisible(), false);
    assert.equal(await page.locator("#pull").isVisible(), false);
    await waitText(page, "place", /^2nds place/);
    await page.waitForTimeout(300);
    await shot(page, "desktop-standing");
  });
});

/** Keeps what moves by itself, and lets the page be painted before its script is there. */
async function watchMoves(page) {
  await page.addInitScript(() => {
    window.moves = [];
    new PerformanceObserver((list) => {
      for (const e of list.getEntries()) {
        if (!e.hadRecentInput) window.moves.push({ value: e.value, what: e.sources.map((s) => s.node?.id || s.node?.className || s.node?.nodeName) });
      }
    }).observe({ type: "layout-shift", buffered: true });
  });
  await page.route("**/app.js", async (route) => {
    await new Promise((done) => setTimeout(done, 500));
    await route.continue();
  });
}

test("nothing moves while the page loads (BELLS-27)", async () => {
  for (const viewport of [DESKTOP, { width: 1280, height: 800 }, { width: 800, height: 1000 }, PHONE]) {
    await visit(DAY, async (page) => {
      await page.waitForTimeout(300);
      const moves = await page.evaluate(() => window.moves);
      assert.ok(moves.reduce((sum, m) => sum + m.value, 0) < 0.02, `at ${viewport.width}: ${JSON.stringify(moves)}`);
    }, { viewport, first: watchMoves });
  }
});

test("the page's own controls are those that the script makes (BELLS-27)", async () => {
  await visit(DAY, async (page) => {
    const controls = () =>
      page.evaluate(() => ({
        follow: document.getElementById("follow").innerHTML.replace(' checked=""', ""),
        texts: ["speed-out", "hand-text", "key-followed", "board-method", "board-detail"].map((id) => document.getElementById(id).textContent),
      }));
    const shown = await controls();
    // more bells and back, so that the script makes them anew
    const was = await page.locator("#method").inputValue();
    await page.locator("#method").selectOption("plain-bob-major");
    assert.equal(await page.locator("#follow input").count(), 8);
    await page.locator("#method").selectOption(was);
    assert.deepEqual(await controls(), shown);
  });
});

test("a page where no bell rings is drawn twice a second, and a change is shown at once", async () => {
  await visit(DAY, async (page) => {
    await page.evaluate(() => {
      const { chamber } = window.bells;
      const draw = chamber.draw;
      window.drawn = 0;
      chamber.draw = function (...args) {
        window.drawn++;
        return draw.apply(this, args);
      };
    });
    const drawn = (ms) =>
      page.evaluate(async (ms) => {
        const before = window.drawn;
        await new Promise((done) => setTimeout(done, ms));
        return window.drawn - before;
      }, ms);
    await page.waitForTimeout(6500);
    const idle = await drawn(3000);
    assert.ok(idle >= 2 && idle <= 7, `drawn ${idle} times in 3 s`);
    await page.locator("#extent").check();
    const changed = await drawn(2000);
    assert.ok(changed > 10, `drawn ${changed} times in 2 s after a change`);
    await page.locator("#ring").click();
    await page.waitForTimeout(7000);
    const ringing = await drawn(2000);
    assert.ok(ringing > 10, `drawn ${ringing} times in 2 s while the bells ring`);
  });
});

test("it rings, makes the calls, and stops", async () => {
  await visit(DAY, async (page) => {
    await page.locator("#ring").click();
    assert.equal(await text(page, "ring"), "Stop");
    await waitText(page, "board-call", /^Look to$/);
    await waitText(page, "board-call", /^Treble's going$/);
    await waitText(page, "board-call", /^She's gone$/);
    await waitText(page, "board-change", /^Rounds$/);
    await waitText(page, "board-call", /^Go Plain Bob Minor$/);
    await waitText(page, "board-change", /^Change 1 of 60$/);
    assert.ok(
      await page.evaluate(() => window.bells.sounder.running),
      "the audio clock runs",
    );
    await page.waitForTimeout(1500);
    await shot(page, "desktop-ringing");
    await page.locator("#ring").click();
    assert.equal(await text(page, "ring"), "Ring");
    assert.equal(await text(page, "board-change"), "");
    assert.equal(await page.evaluate(() => window.bells.runs().length), 0);
  }, { hash: "#method=plain-bob-minor&length=course&speed=3&bell=2" });
});

test("a ringing leaves a record on the board", async () => {
  // three bells and a cover: seven whole pulls
  await visit(DAY, async (page) => {
    await page.locator("#ring").click();
    await waitText(page, "board-record", /rung in 21 seconds\./, 40000);
    assert.equal(
      await text(page, "board-record"),
      "On Saturday, July 4, 2026, 6 changes of Your own method were rung in 21 seconds.",
    );
    assert.equal(await text(page, "ring"), "Ring");
  }, { hash: "#method=own&bells=3&notation=3.1&length=course&speed=3&bell=2" });
});

test("the address holds the choices", async () => {
  await visit(DAY, async (page) => {
    assert.equal(await page.locator("#method").inputValue(), "grandsire-doubles");
    assert.equal(await page.locator("#speed").inputValue(), "5");
    assert.equal(await followed(page), "3");
    assert.equal(await page.locator("#follow input").count(), 6);
    assert.match(await text(page, "board-detail"), /^30 changes on five bells and a cover$/);
    await page.locator("#method").selectOption("plain-bob-doubles");
    await page.locator("#extent").check();
    assert.match(await text(page, "board-detail"), /^120 changes on five bells and a cover, every order$/);
    const hash = await page.evaluate(() => location.hash);
    assert.equal(hash, "#method=plain-bob-doubles&length=extent&speed=5&bell=3");
    await page.locator("#method").selectOption("grandsire-doubles");
    assert.equal(await page.locator("#extent").isDisabled(), true);
    assert.match(await page.evaluate(() => location.hash), /length=course/);
  }, { hash: "#method=grandsire-doubles&length=course&speed=5&bell=3" });
});

test("an address that cannot be read opens the defaults", async () => {
  for (const hash of ["#method=nonsense", "#speed=99", "#method=plain-hunt-six&bell=9", "#%%%"]) {
    await visit(DAY, async (page) => {
      assert.equal(await page.locator("#method").inputValue(), "plain-bob-minor");
      assert.equal(await followed(page), "2");
      assert.equal(await page.locator("#speed").inputValue(), "3.9");
    }, { hash });
  }
});

test("another method stops the bells", async () => {
  await visit(DAY, async (page) => {
    await page.locator("#ring").click();
    await waitText(page, "board-call", /^Look to$/);
    await page.locator("#method").selectOption("grandsire-doubles");
    assert.equal(await text(page, "ring"), "Ring");
    assert.equal(await page.evaluate(() => window.bells.runs().length), 0);
    assert.equal(await text(page, "board-method"), "Grandsire Doubles");
    await page.locator("#ring").click();
    await waitText(page, "board-call", /^Look to$/);
    await page.locator("#ring").click();
  });
});

test("your own method: notation errors and false methods are said", async () => {
  await visit(DAY, async (page) => {
    await page.locator("#method").selectOption("own");
    assert.equal(await page.locator("#own").isVisible(), true);
    await page.locator("#own-notation").fill("&-16-16-16,12");
    assert.equal(await text(page, "own-note"), "");
    assert.equal(await page.locator("#ring").isDisabled(), false);
    await page.locator("#own-notation").fill("&-1x");
    assert.match(await text(page, "own-note"), /character 4\)$/);
    assert.equal(await page.locator("#ring").isDisabled(), true);
    await page.locator("#own-bells").fill("5");
    await page.locator("#own-bells").dispatchEvent("change");
    await page.locator("#own-notation").fill("5.1.5");
    assert.equal(
      await text(page, "own-note"),
      "Row 24153 comes twice, as rows 2 and 4, so this is not a true method. You can still ring it.",
    );
    assert.equal(await page.locator("#ring").isDisabled(), false);
    assert.match(await page.evaluate(() => location.hash), /method=own&bells=5&notation=5\.1\.5/);
    await shot(page, "desktop-own");
  });
});

test("the ringing waits until the visitor takes hold of the rope", async () => {
  await visit(DAY, async (page) => {
    await standBy(page);
    assert.equal(await text(page, "ring"), "Stop");
    await waitText(page, "board-change", /^Take hold of rope 2 to start$/);
    assert.equal(await text(page, "pull-say"), "Press and hold");
    await waitText(page, "announce", /^Press and hold the space bar to take the rope of bell 2\.$/);
    await page.waitForTimeout(600);
    assert.equal(await page.evaluate(() => window.bells.runs().length), 0, "nothing rings yet");
    await shot(page, "desktop-hand-ready");
    await page.keyboard.down("Space");
    await waitText(page, "board-call", /^Look to$/);
    await waitText(page, "pull-say", /^Let go$/);
    assert.equal(await text(page, "pull-how"), "when the bar is full");
    await page.locator("#ring").click();
    assert.equal(await page.locator("#pull").isVisible(), false);
    await page.keyboard.up("Space");
    // Stop also ends the waiting
    await standBy(page);
    await page.locator("#ring").click();
    assert.equal(await text(page, "ring"), "Ring");
    assert.equal(await text(page, "board-change"), "");
  }, { hash: "#method=plain-bob-minor&length=course&speed=3&bell=2" });
});

test("the rope and the bell do what the hand does, and each blow is measured", async () => {
  await visit(DAY, async (page) => {
    await standBy(page);
    // holds, lets go, and presses 20 ms after each pull is due, by the page's own handlers
    const seen = await page.evaluate(async () => {
      const { bells } = window;
      const pull = document.getElementById("pull");
      const raf = () => new Promise((r) => requestAnimationFrame(r));
      const hand = (type) => pull.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, pointerId: 1 }));
      const until = async (t) => {
        while (bells.sounder.heard() < t) await raf();
        await raf();
      };
      const rope = () => bells.chamber.swings[1].y;
      hand("pointerdown");
      const run = bells.runs()[0];
      const out = [];
      for (let k = 0; k < 8; k++) {
        let blow;
        while (!(blow = (run.ringing.byBell.get(2) ?? [])[k])) await raf();
        const due = blow.t - 0.7 + 0.02;
        await until(due - 0.12);
        const still = rope();
        while (bells.sounder.heard() < due) await raf();
        const label = document.getElementById("pull-say").textContent;
        hand(k % 2 === 0 ? "pointerup" : "pointerdown");
        const at = bells.sounder.heard();
        await until(at + 0.12);
        const moved = rope();
        await until(at + 1.25);
        out.push({ k, label, still, moved, end: rope(), stroke: run.ringer.strokes[k].t - at, blow: run.ringer.strokes[k].t - blow.t });
      }
      hand("pointerup");
      return out;
    });
    for (const one of seen) {
      const said = JSON.stringify(one);
      const lettingGo = one.k % 2 === 0;
      assert.equal(one.label, lettingGo ? "Let go" : "Pull", said);
      assert.ok(one.moved < one.still - 0.02, `the rope moves within an eighth of a second: ${said}`);
      if (lettingGo) assert.ok(one.still < 0.01 && one.end > 1.8, `up when it is let go: ${said}`);
      else assert.ok(one.still > 1.8 && one.end < 0.01, `down when it is pressed: ${said}`);
      assert.ok(Math.abs(one.stroke - 0.7) < 0.06, `the blow comes 0.7 s after: ${said}`);
    }
    const { taken, strokes, missed } = await page.evaluate(() => {
      const { ringer } = window.bells.runs()[0];
      return { taken: ringer.taken.size, strokes: ringer.strokes.length, missed: ringer.missed };
    });
    assert.deepEqual({ taken, missed }, { taken: 8, missed: 0 });
    assert.ok(strokes >= 8);
    await waitText(page, "striking-line", /^Your blows are \d+ ms (late|early) on average and vary by \d+ ms\.$/, 3000);
    assert.equal(await text(page, "striking-missed"), "");
    await shot(page, "desktop-hand");
    await page.locator("#ring").click();
  }, { hash: "#method=plain-bob-minor&length=course&speed=3.9&bell=2" });
});

test("the space bar and the rope itself are ways to hold it", async () => {
  await visit(DAY, async (page) => {
    await standBy(page);
    // the space bar does not press the button that has the focus
    await page.locator("#ring").focus();
    await page.keyboard.down("Space");
    assert.equal(await page.evaluate(() => window.bells.runs()[0].ringer.held), true);
    await page.keyboard.down("Space");
    assert.equal(await text(page, "ring"), "Stop");
    await page.keyboard.up("Space");
    assert.equal(await text(page, "ring"), "Stop");
    assert.equal(await page.evaluate(() => window.bells.runs()[0].ringer.held), false);
    assert.equal(await page.evaluate(() => window.scrollY), 0);
    // the rope, also when the hand moves off it while it holds
    const box = await page.locator("#chamber").boundingBox();
    const rope = await page.evaluate(() => window.bells.chamber.ropes[1]);
    await page.mouse.move(box.x + rope + 8, box.y + box.height * 0.6);
    await page.mouse.down();
    assert.equal(await page.evaluate(() => window.bells.runs()[0].ringer.held), true);
    await page.mouse.move(box.x + 20, box.y + box.height * 0.8);
    assert.equal(await page.evaluate(() => window.bells.runs()[0].ringer.held), true);
    await page.mouse.up();
    assert.equal(await page.evaluate(() => window.bells.runs()[0].ringer.held), false);
    // beside the rope there is nothing to hold
    const other = await page.evaluate(() => window.bells.chamber.ropes[3]);
    await page.mouse.move(box.x + other, box.y + box.height * 0.6);
    await page.mouse.down();
    assert.equal(await page.evaluate(() => window.bells.runs()[0].ringer.held), false);
    await page.mouse.up();
    // the page loses the keyboard while the space bar is down
    await page.keyboard.down("Space");
    await page.evaluate(() => window.dispatchEvent(new Event("blur")));
    assert.equal(await page.evaluate(() => window.bells.runs()[0].ringer.held), false);
    await page.keyboard.up("Space");
    await page.locator("#ring").click();
  }, { hash: "#method=plain-bob-minor&length=course&speed=3&bell=2" });
});

test("a finger holds the rope or the button, and the page stays where it is", async () => {
  await visit(DAY, async (page) => {
    await standBy(page);
    // the switch is further down the page
    await page.evaluate(() => window.scrollTo(0, 0));
    const cdp = await page.context().newCDPSession(page);
    const finger = (type, x, y) =>
      cdp.send("Input.dispatchTouchEvent", { type, touchPoints: x === undefined ? [] : [{ x, y }] });
    const held = () => page.evaluate(() => window.bells.runs()[0].ringer.held);
    const chamber = await page.locator("#chamber").boundingBox();
    const rope = await page.evaluate(() => window.bells.chamber.ropes[1]);
    const pull = await page.locator("#pull").boundingBox();
    const places = [
      [chamber.x + rope, chamber.y + chamber.height * 0.7],
      [pull.x + pull.width / 2, pull.y + pull.height / 2],
    ];
    for (const [x, y] of places) {
      await finger("touchStart", x, y);
      // it slides as a finger does, up the page, and stays for longer than a long press
      for (let d = 10; d <= 60; d += 10) await finger("touchMove", x + d / 4, y - d);
      await page.waitForTimeout(800);
      assert.equal(await held(), true);
      assert.equal(await page.evaluate(() => window.scrollY), 0);
      await finger("touchEnd");
      await page.waitForFunction(() => !window.bells.runs()[0].ringer.held);
    }
    await page.locator("#ring").click();
  }, { viewport: PHONE, touch: true, hash: "#method=plain-bob-minor&length=course&speed=3&bell=2" });
});

test("a blow without a pull is missed, and the bell goes on standing", async () => {
  await visit(DAY, async (page) => {
    await standBy(page);
    await page.keyboard.down("Space");
    await page.waitForFunction(() => window.bells.runs()[0]?.ringer.missed >= 2, null, { timeout: 15000 });
    await waitText(page, "striking-missed", /^\d+ blows missed\.$/);
    assert.equal(await page.evaluate(() => window.bells.chamber.swings[1].y), 0);
    await page.locator("#ring").click();
    await page.keyboard.up("Space");
  }, { hash: "#method=plain-bob-minor&length=course&speed=3&bell=2" });
});

test("a touch rung by hand to its end is kept on the board", async () => {
  await visit(DAY, async (page) => {
    await standBy(page);
    await page.keyboard.down("Space");
    await waitText(page, "board-record", /rung in 21 seconds\. Bell 2 was rung by you\.$/, 40000);
    assert.equal(await page.locator("#pull").isVisible(), false);
    assert.equal(await text(page, "ring"), "Ring");
    await page.keyboard.up("Space");
  }, { hash: "#method=own&bells=3&notation=3.1&length=course&speed=3&bell=2" });
});

test("New Year's Eve: before, during, and over", async () => {
  await visit("now=2026-12-31T23:35:30", async (page) => {
    assert.equal(await text(page, "eve-status"), "The ringing starts at 11:35 pm.");
    assert.equal(await text(page, "eve-wait"), "Wait for the ringing");
    await page.locator("#eve-wait").click();
    assert.equal(await page.locator("#eve-wait").getAttribute("aria-pressed"), "true");
    assert.match(await text(page, "eve-status"), /waiting/);
    // the ringing starts by itself, at 11:35:43
    await waitText(page, "board-method", /^The old year out$/, 25000);
    assert.equal(await text(page, "ring"), "Stop");
    await page.locator("#eve-wait").waitFor({ state: "hidden" });
    await waitText(page, "board-call", /^Look to$/, 25000);
    await shot(page, "desktop-eve-out");
  });
  await visit("now=2026-12-31T23:59:40", async (page) => {
    assert.equal(await text(page, "eve-status"), "The old year is being rung out.");
    assert.equal(await text(page, "eve-wait"), "Join the ringing");
    await page.locator("#eve-wait").click();
    await waitText(page, "board-method", /^The old year out$/);
    assert.match(await text(page, "board-detail"), /half-muffled/);
    await waitText(page, "board-change", /^Change 7\d\d of 720$/);
    await shot(page, "desktop-eve-end");
  });
  await visit("now=2027-01-01T00:00:03", async (page) => {
    assert.equal(await text(page, "eve-status"), "The tenor is striking midnight.");
    await page.locator("#eve-wait").click();
    await waitText(page, "board-method", /^Midnight$/);
    await waitText(page, "board-change", /^Stroke \d+ of 12$/);
    assert.equal(await page.evaluate(() => window.bells.runs()[0].touch.n), 6);
    await waitText(page, "year", /^2027$/);
    assert.equal(await page.locator("#year").isVisible(), true);
    await page.waitForTimeout(1700);
    await shot(page, "desktop-eve-midnight");
    await page.locator("#ring").click();
    await page.locator("#year").waitFor({ state: "hidden" });
  });
  await visit("now=2027-01-01T00:02:00", async (page) => {
    assert.equal(await text(page, "eve-status"), "The new year is being rung in.");
    await page.locator("#eve-wait").click();
    await waitText(page, "board-method", /^The new year in$/);
    assert.match(await text(page, "board-detail"), /^Cambridge Surprise Minor, then Plain Bob Minor$/);
    await shot(page, "desktop-eve-in");
  });
  await visit("now=2027-01-01T00:30:00", async (page) => {
    assert.equal(await text(page, "eve-status"), "");
    assert.equal(await page.locator("#eve-wait").isVisible(), false);
  });
  await visit("now=2026-12-31T08:00:00", async (page) => {
    assert.equal(await text(page, "eve-status"), "The ringing starts at 11:35 pm.");
  });
});

test("Hear how the year ends plays from 45 seconds before midnight on any day", async () => {
  await visit(DAY, async (page) => {
    assert.equal(await page.locator("#eve-wait").isVisible(), false);
    await page.locator("#eve-hear").click();
    await waitText(page, "board-method", /^The old year out$/);
    const info = await page.evaluate(() => {
      const run = window.bells.runs()[0];
      const midnight = window.bells.sounder.now();
      return { pulls: run.touch.pulls, from: run.from, first: run.first - midnight };
    });
    assert.equal(info.pulls - info.from, 9);
    await page.locator("#ring").click();
    assert.equal(await text(page, "ring"), "Ring");
  });
});

test("the lines have a key, and the notes an example that is true", async () => {
  await visit(DAY, async (page) => {
    assert.equal(await text(page, "key-treble"), "Bell 1, the treble");
    assert.equal(await text(page, "key-followed"), "Bell 2, followed");
    await follow(page, 5);
    await waitText(page, "key-followed", /^Bell 5, followed$/);
    assert.equal(await text(page, "hand-text"), "Ring bell 5 yourself");
    // the arrow keys go from bell to bell
    await page.keyboard.press("ArrowRight");
    await waitText(page, "key-followed", /^Bell 6, followed$/);
    assert.match(await page.evaluate(() => location.hash), /bell=6$/);
    await follow(page, 1);
    await page.locator("#key-followed").waitFor({ state: "hidden" });
    await shot(page, "desktop-treble");
    const { shown, rung, onLine } = await page.evaluate(async () => {
      const { find, prepare, rows } = await import("./methods.js");
      const digits = [...document.querySelectorAll("#example-rows text")];
      const lines = new Map();
      for (const d of digits) {
        const y = d.getAttribute("y");
        lines.set(y, `${lines.get(y) ?? ""}${d.textContent}`);
      }
      const path = document.querySelector(".example path");
      return {
        shown: [...lines.values()],
        rung: rows(prepare(find("plain-bob-minor"))).rows.slice(0, 6).map((row) => row.join("")),
        onLine: digits
          .filter((d) => d.textContent === "2")
          .map((d) => path.isPointInStroke(new DOMPoint(Number(d.getAttribute("x")), Number(d.getAttribute("y"))))),
      };
    });
    assert.deepEqual(shown, rung);
    assert.deepEqual(onLine, Array(6).fill(true));
    await page.locator(".example").scrollIntoViewIfNeeded();
    await page.screenshot({ path: join(OUT, "desktop-notes.png"), fullPage: true });
  });
  await visit(DAY, async (page) => {
    await page.screenshot({ path: join(OUT, "phone-notes.png"), fullPage: true });
  }, { viewport: PHONE });
});

test("a browser that does not start the sound leaves the page usable", async () => {
  await visit(DAY, async (page) => {
    await page.evaluate(() => {
      AudioContext.prototype.resume = () => new Promise(() => {});
      Object.defineProperty(AudioContext.prototype, "state", { get: () => "suspended" });
    });
    await page.locator("#ring").click();
    await page.waitForFunction(() => window.bells.runs().length === 1, null, { timeout: 15000 });
    await page.locator("#ring").click();
    assert.equal(await text(page, "ring"), "Ring");
  });
});

test("sound can be turned off while the bells ring", async () => {
  await visit(DAY, async (page) => {
    assert.equal(await page.locator("#sound").getAttribute("aria-pressed"), "true");
    await page.locator("#ring").click();
    await page.locator("#sound").click();
    assert.equal(await page.locator("#sound").getAttribute("aria-pressed"), "false");
    assert.equal(await page.locator("#sound").getAttribute("title"), "Turn the sound on");
    assert.equal(await text(page, "ring"), "Stop");
    await waitText(page, "board-call", /^Look to$/);
    await page.locator("#sound").click();
    assert.equal(await page.locator("#sound").getAttribute("title"), "Turn the sound off");
    await page.locator("#ring").click();
  });
});

for (const [name, viewport] of [["phone", PHONE], ["narrow", { width: 320, height: 640 }]]) {
  test(`at the width of a ${name}, nothing runs off the page`, async () => {
    await visit(DAY, async (page) => {
      const wide = await page.evaluate(() => document.documentElement.scrollWidth);
      assert.ok(wide <= viewport.width, `scrollWidth ${wide}`);
      const box = await page.locator("#ring").boundingBox();
      assert.ok(box.y + box.height <= viewport.height, "Ring is on the first screen");
      await page.locator("#ring").click();
      await waitText(page, "board-call", /^Look to$/);
      await shot(page, `${name}-ringing`);
      await page.locator("#hand").check();
      assert.equal(await text(page, "ring"), "Ring", "choosing to ring by hand stops the bells");
      await page.locator("#ring").click();
      await page.locator("#pull").waitFor();
      assert.equal(await text(page, "pull-how"), "here or on the rope");
      const pull = await page.locator("#pull").boundingBox();
      assert.ok(pull.y + pull.height <= viewport.height && pull.height >= 56, "Pull is at the bottom");
      await shot(page, `${name}-hand-ready`);
      await page.keyboard.down("Space");
      await waitText(page, "board-call", /^Look to$/);
      await shot(page, `${name}-hand`);
      await page.locator("#ring").click();
      await page.keyboard.up("Space");
      assert.ok((await page.evaluate(() => document.documentElement.scrollWidth)) <= viewport.width);
    }, { viewport });
  });
}

test("eight bells fit at every width, and the board is clear of the ropes", async () => {
  for (const [width, height] of [[600, 900], [820, 1180], [1000, 700], [1280, 720], [1920, 1080]]) {
    await visit(DAY, async (page) => {
      await page.waitForTimeout(300);
      const seen = await page.evaluate(() => {
        const box = (id) => document.getElementById(id).getBoundingClientRect();
        return {
          wide: document.documentElement.scrollWidth,
          ring: box("ring").bottom,
          board: box("board").right,
          boardEnd: box("board").bottom,
          controls: box("controls").bottom,
          tower: box("chamber").bottom,
          ropes: window.bells.chamber.ropes,
        };
      });
      const size = `${width}x${height}`;
      assert.ok(seen.wide <= width, `${size}: scrollWidth ${seen.wide}`);
      assert.ok(seen.ring <= height, `${size}: Ring is on the first screen`);
      assert.equal(seen.ropes.length, 8);
      assert.ok(seen.ropes[7] < width);
      if (width >= 1000) {
        assert.ok(seen.board < seen.ropes[0] - 8, `${size}: the board is clear of the first rope`);
        assert.ok(seen.boardEnd < seen.tower, `${size}: the board hangs in the tower`);
        assert.ok(seen.controls <= height, `${size}: all controls are on the first screen`);
      }
      await shot(page, `eight-${size}`);
    }, { viewport: { width, height }, hash: "#method=plain-bob-major&length=course&speed=3.9&bell=5" });
  }
});

test("a phone standing", async () => {
  await visit(DAY, async (page) => {
    await page.waitForTimeout(300);
    await shot(page, "phone-standing");
  }, { viewport: PHONE });
});

test("a phone on New Year's Eve", async () => {
  await visit("now=2026-12-31T23:59:40", async (page) => {
    await page.locator("#eve-wait").click();
    await waitText(page, "board-method", /^The old year out$/);
    await page.waitForTimeout(500);
    await shot(page, "phone-eve");
    await page.locator("#ring").click();
  }, { viewport: PHONE });
  await visit("now=2027-01-01T00:00:03", async (page) => {
    await page.locator("#eve-wait").click();
    await waitText(page, "year", /^2027$/);
    await page.waitForTimeout(1700);
    await shot(page, "phone-midnight");
    const year = await page.locator("#year").boundingBox();
    const rows = await page.locator(".rows").boundingBox();
    assert.deepEqual(year, rows, "the year takes the place of the rows");
    await page.locator("#ring").click();
  }, { viewport: PHONE });
});

test("with reduced motion the ropes hold still and the rows step", async () => {
  await visit(DAY, async (page) => {
    await page.locator("#ring").click();
    await waitText(page, "board-change", /^Change \d+ of 60$/, 30000);
    // the part of the room where the sallies hang is the same from one moment to the next
    const sample = () =>
      page.evaluate(() => {
        const canvas = document.getElementById("chamber");
        const crop = document.createElement("canvas");
        crop.width = canvas.width;
        crop.height = Math.round(canvas.height * 0.4);
        crop.getContext("2d").drawImage(canvas, 0, Math.round(canvas.height * 0.3), canvas.width, crop.height, 0, 0, crop.width, crop.height);
        return crop.toDataURL();
      });
    const first = await sample();
    await page.waitForTimeout(900);
    assert.equal(await sample(), first);
    await page.locator("#ring").click();
  }, { reduced: true, hash: "#method=plain-bob-minor&length=course&speed=3&bell=2" });
});

test("without reduced motion the ropes move", async () => {
  await visit(DAY, async (page) => {
    await page.locator("#ring").click();
    await waitText(page, "board-change", /^Change \d+ of 60$/, 30000);
    const sample = () =>
      page.evaluate(() => {
        const canvas = document.getElementById("chamber");
        const crop = document.createElement("canvas");
        crop.width = canvas.width;
        crop.height = Math.round(canvas.height * 0.4);
        crop.getContext("2d").drawImage(canvas, 0, Math.round(canvas.height * 0.3), canvas.width, crop.height, 0, 0, crop.width, crop.height);
        return crop.toDataURL();
      });
    const seen = new Set();
    for (let i = 0; i < 6; i++) {
      seen.add(await sample());
      await page.waitForTimeout(150);
    }
    assert.ok(seen.size > 1);
    await page.locator("#ring").click();
  }, { hash: "#method=plain-bob-minor&length=course&speed=3&bell=2" });
});

test("the text for a screen reader is in the page", async () => {
  await visit(DAY, async (page) => {
    assert.equal(await page.locator("#announce").getAttribute("role"), "status");
    await page.locator("#ring").click();
    await waitText(page, "announce", /^(Ringing Plain Bob Minor\.|Look to)$/);
    await waitText(page, "announce", /^Treble's going$/);
    assert.equal(await page.locator("#lines").getAttribute("aria-hidden"), "true");
    await page.locator("#ring").click();
  });
});

test("Pull is in view with the ropes, the board, and Stop, at every size", async () => {
  for (const viewport of [DESKTOP, { width: 1024, height: 600 }, PHONE, { width: 320, height: 640 }]) {
    await visit(DAY, async (page) => {
      const size = `${viewport.width}x${viewport.height}`;
      await page.locator("#hand").check();
      await page.locator("#ring").click();
      await page.locator("#pull").waitFor();
      await page.evaluate(() => window.scrollTo(0, 0));
      if (viewport.width >= 1000) assert.match(await text(page, "pull"), /Press and hold\s+here, on the rope, or with the space bar/);
      const pull = await page.locator("#pull").boundingBox();
      assert.ok(pull.y + pull.height <= viewport.height, `${size}: in view`);
      const ring = await page.locator("#ring").boundingBox();
      if (viewport.width < 1000) assert.ok(ring.y + ring.height <= viewport.height, `${size}: Stop is in view`);
      for (const id of ["ring", "board"]) {
        const other = await page.locator(`#${id}`).boundingBox();
        const apart = pull.x + pull.width <= other.x || other.x + other.width <= pull.x || pull.y + pull.height <= other.y || other.y + other.height <= pull.y;
        assert.ok(apart, `${size}: Pull is clear of ${id}`);
      }
      const first = await page.evaluate(() => window.bells.chamber.ropes[0]);
      if (viewport.width >= 1000) assert.ok(pull.x + pull.width < first, `${size}: Pull is beside the ropes`);
      await page.locator("#ring").click();
    }, { viewport, hash: "#method=plain-bob-minor&length=course&speed=3&bell=2" });
  }
});

test("the results of ringing by hand are in view, in the rows panel and above the controls", async () => {
  for (const [viewport, inside] of [[DESKTOP, true], [PHONE, false]]) {
    await visit(DAY, async (page) => {
      await standBy(page);
      await page.keyboard.down("Space");
      await page.waitForFunction(() => window.bells.runs()[0]?.ringer.missed >= 1, null, { timeout: 20000 });
      await page.locator("#striking").waitFor();
      await page.evaluate(() => window.scrollTo(0, 0));
      const box = await page.locator("#striking").boundingBox();
      assert.ok(box.y + box.height <= viewport.height, "in view without scrolling");
      const controls = await page.locator("#controls").boundingBox();
      const rows = await page.locator(".rows").boundingBox();
      assert.ok(box.y + box.height <= controls.y + 1, "above the controls");
      if (inside) assert.ok(box.x >= rows.x && box.y >= rows.y && box.y + box.height <= rows.y + rows.height + 1, "in the rows panel");
      else assert.ok(box.y >= rows.y, "under the rows");
      await page.locator("#ring").click();
    }, { viewport, hash: "#method=plain-bob-minor&length=course&speed=3&bell=2" });
  }
});

test("on the phone the rows have height for nine rows", async () => {
  await visit(DAY, async (page) => {
    const box = await page.locator("#lines").boundingBox();
    assert.ok(box.height >= 9 * 22, `rows are ${box.height} px high`);
  }, { viewport: PHONE });
});

test("the line about the start of the ringing is on the first screen on December 31", async () => {
  for (const viewport of [PHONE, DESKTOP]) {
    await visit("now=2026-12-31T08:00:00", async (page) => {
      const status = await page.locator("#eve-status").boundingBox();
      const button = await page.locator("#eve-wait").boundingBox();
      const ring = await page.locator("#ring").boundingBox();
      assert.ok(status.y + status.height <= viewport.height && button.y + button.height <= viewport.height);
      assert.ok(status.y < ring.y && button.y < ring.y, "above the controls");
    }, { viewport });
  }
  await visit(DAY, async (page) => {
    assert.equal(await page.locator("#eve-top").isVisible(), false);
  });
});

test("a page that is hidden starts the ringing up to 130 seconds ahead, a shown one 12", async () => {
  await visit("now=2026-12-31T23:34:00", async (page) => {
    await page.locator("#eve-wait").click();
    await page.waitForTimeout(2500);
    assert.equal(await page.evaluate(() => window.bells.runs().length), 0, "a shown page waits");
  });
  await visit("now=2026-12-31T23:34:00", async (page) => {
    await page.evaluate(() => Object.defineProperty(document, "hidden", { get: () => true }));
    await page.locator("#eve-wait").click();
    await page.waitForFunction(() => window.bells.runs().length > 0);
    await page.locator("#eve-wait").waitFor({ state: "hidden" });
    assert.match(await text(page, "eve-status"), /^The ringing starts at 11:35 pm\. The page is waiting for it\.$/);
  });
});

test("when the audio clock and the clock of the day come apart the ringing joins again", async () => {
  await visit("now=2026-12-31T23:59:30", async (page) => {
    await page.locator("#eve-wait").click();
    await page.locator("#eve-wait").waitFor({ state: "hidden" });
    await page.waitForFunction(() => window.bells.runs().length > 0);
    await page.evaluate(() => {
      window.bells.first = window.bells.runs()[0];
      const sounder = window.bells.sounder;
      const now = sounder.now.bind(sounder);
      sounder.now = () => now() - 5;
    });
    await page.waitForFunction(() => window.bells.runs().length > 0 && window.bells.runs()[0] !== window.bells.first, null, { timeout: 10000 });
  });
});

test("the board keeps a record when the ringing of a New Year's Eve is over", async () => {
  await visit("now=2027-01-01T00:07:45", async (page) => {
    await page.locator("#eve-wait").click();
    await waitText(page, "board-record", /^On Thursday, December 31, 2026, the old year was rung out with 720 changes of Plain Bob Minor\. The new year was rung in at midnight\.$/, 60000);
    await shot(page, "desktop-eve-record");
  });
  await visit(DAY, async (page) => {
    await page.locator("#eve-hear").click();
    await page.waitForTimeout(500);
    assert.equal(await page.locator("#board-record").isVisible(), false);
    await page.locator("#ring").click();
  });
});

test("the place shown is the one that the bell strikes in next", async () => {
  await visit(DAY, async (page) => {
    await page.locator("#ring").click();
    await waitText(page, "board-change", /^Change 3 of 60$/, 30000);
    const result = await page.evaluate(async () => {
      const raf = () => new Promise((r) => requestAnimationFrame(r));
      const run = window.bells.runs()[0];
      const names = ["Lead", "2nds place", "3rds place", "4ths place", "5ths place", "6ths place"];
      const seen = [];
      for (let k = 0; k < 6; k++) {
        const blows = run.ringing.byBell.get(2);
        const blow = blows[blows.length - 1 - 2 + k] ?? blows[blows.length - 1];
        while (window.bells.sounder.heard() < blow.t + 0.04) await raf();
        await raf();
        const late = window.bells.sounder.heard() - blow.t;
        const text = document.getElementById("place").firstChild.textContent;
        seen.push({ late, text, want: names[run.touch.rows[blow.r + 1].indexOf(2)], r: blow.r });
      }
      return seen;
    });
    for (const one of result) if (one.late < 0.2) assert.equal(one.text, one.want, JSON.stringify(one));
    assert.ok(result.length > 0);
    await page.locator("#ring").click();
  }, { hash: "#method=plain-bob-minor&length=course&speed=3&bell=2" });
});
