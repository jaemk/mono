// The frame of the page: its first panel, its buttons, and where everything stands at each size.
// See bin/drift-e2e.sh.

const assert = require("node:assert/strict");
const { after, before, test: run } = require("node:test");
const { SIZES, start, state, stop, visit } = require("./harness.cjs");

const test = (name, fn) => run(name, { timeout: 180_000 }, fn);

before(start);
after(stop);

const { desktop, phone } = SIZES;
const SIX = [[320, 600], [390, 844], [844, 390], [768, 1024], [1280, 800], [1920, 1080]];

const provide = (page) => page.evaluate(() => window.drift.provide({ openDrop: () => (window.dropped = (window.dropped ?? 0) + 1), playAll: () => (window.played = true), playTrip: (id) => (window.trip = id) }));

test("the first panel says what this is: the long sentence on a wide window, the short one on a narrow", async () => {
  await visit(desktop, async (page) => {
    assert.equal(await page.locator("#sentence .long").isVisible(), true);
    assert.equal(await page.locator("#sentence .short").isVisible(), false);
    const text = await page.locator("#sentence .long").innerText();
    assert.match(text, /^On January 1, 2022, 100 imaginary bottles were dropped into the oceans\. The real currents have carried them since, hour by hour, and 26 are still at sea\./);
    assert.match(text, / One that a visitor dropped is out there too\.$/);
  });
  await visit(phone, async (page) => {
    assert.equal(await page.locator("#sentence .long").isVisible(), false);
    assert.equal(await page.locator("#sentence .short").innerText(), "100 imaginary bottles, carried by the real ocean currents since 2022. 26 are still at sea.");
  });
});

test("Drop a bottle and Play all trips are there once the pages that drop and play are loaded, and their buttons call what is provided", async () => {
  await visit(desktop, async (page) => {
    assert.equal(await page.locator("#drop").isVisible(), true);
    assert.equal(await page.locator("#play-all").isVisible(), true);
    assert.equal(await page.locator("#open-list").isVisible(), true);
    assert.equal(await page.locator("#open-about").isVisible(), true);
    await provide(page);
    await page.locator("#drop").click();
    await page.locator("#play-all").click();
    assert.deepEqual(await page.evaluate(() => [window.dropped, window.played]), [1, true]);
  });
});

test("the number at sea follows the sea when it is read again", async () => {
  await visit(desktop, async (page) => {
    state.patch = { 1: { state: "ashore" } };
    await page.evaluate(() => window.drift.loadSea());
    await page.waitForFunction(() => /and 25 are still at sea\./.test(document.querySelector("#sentence .long").textContent));
  });
});

test("a hidden page does not ask for the sea again until it is looked at", async () => {
  const before = (page) =>
    page.addInitScript(() => {
      // the timer that reads the sea again is kept for the test to fire
      const later = window.setTimeout.bind(window);
      window.setTimeout = (f, ms, ...args) => (ms > 60_000 ? ((window.due = f), 0) : later(f, ms, ...args));
    });
  await visit(
    desktop,
    async (page) => {
      const asks = () => state.asked.filter((path) => path === "/api/sea").length;
      const look = (hidden) =>
        page.evaluate((hidden) => {
          Object.defineProperty(document, "hidden", { configurable: true, value: hidden });
          document.dispatchEvent(new Event("visibilitychange"));
        }, hidden);
      const again = async (doing) => {
        const asked = page.waitForResponse((r) => r.url().endsWith("/api/sea"));
        await doing();
        await asked;
      };
      assert.equal(asks(), 1);
      await again(() => page.evaluate(() => window.due()));
      assert.equal(asks(), 2, "a page that is looked at reads the sea again");
      await look(true);
      await page.evaluate(() => window.due());
      await page.waitForTimeout(300);
      assert.equal(asks(), 2, "a hidden page waits");
      await again(() => look(false));
      assert.equal(asks(), 3);
      // and goes on from there
      await again(() => page.evaluate(() => window.due()));
      await look(false);
      await page.waitForTimeout(300);
      assert.equal(asks(), 4, "looking at it is no reason to ask by itself");
    },
    { before },
  );
});

/** The boxes of what stands over the chart: [[name, { x, y, w, h }]], those that are shown. */
const boxes = (page) =>
  page.evaluate(() => {
    const names = ["#head h1", "#sentence", "#buttons", "#yours", "#zoom", "#km", "#credit", "#panel", "#play-bar"];
    const out = [];
    for (const name of names) {
      const node = document.querySelector(name);
      if (!node || node.hidden || node.closest("[hidden]")) continue;
      const r = node.getBoundingClientRect();
      if (r.width && r.height) out.push([name, { x: r.x, y: r.y, w: r.width, h: r.height }]);
    }
    return out;
  });

const overlap = (a, b) => a.x < b.x + b.w - 1 && b.x < a.x + a.w - 1 && a.y < b.y + b.h - 1 && b.y < a.y + a.h - 1;

async function nothingOverlaps(page, size, what) {
  const list = await boxes(page);
  for (const [name, r] of list) {
    assert.ok(r.x >= -1 && r.y >= -1 && r.x + r.w <= size[0] + 1 && r.y + r.h <= size[1] + 1, `${name} is inside the window at ${size} ${what}: ${JSON.stringify(r)}`);
  }
  for (let i = 0; i < list.length; i++) {
    for (let j = i + 1; j < list.length; j++) {
      assert.ok(!overlap(list[i][1], list[j][1]), `${list[i][0]} and ${list[j][0]} overlap at ${size} ${what}`);
    }
  }
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth && document.documentElement.scrollHeight <= innerHeight), true, `no scrolling at ${size} ${what}`);
}

test("at six sizes, the panel, buttons, zoom, scale, and credit stand apart and inside the window", async () => {
  for (const size of SIX) {
    await visit(size, async (page) => {
      await provide(page);
      await page.waitForTimeout(300);
      await nothingOverlaps(page, size, "at the opening");
      await page.evaluate(() => window.drift.openBottle(1));
      await page.locator("#panel .log li").first().waitFor();
      await page.waitForTimeout(400);
      await nothingOverlaps(page, size, "with a card");
      await page.evaluate(() => window.drift.openAbout());
      await page.waitForTimeout(300);
      await nothingOverlaps(page, size, "with the notes");
    });
  }
});

const readyToPlay = (page) => page.waitForFunction(() => ["paused", "playing", "ended"].includes(window.drift.play.state?.phase));

test("at six sizes, the bar of playing all trips and of one trip stands apart from the rest, at the first day and at the end", async () => {
  for (const size of SIX) {
    await visit(size, async (page) => {
      await page.locator("#play-all").click();
      await readyToPlay(page);
      await page.waitForTimeout(400);
      await nothingOverlaps(page, size, "playing all trips, at the first day");
      await page.locator("#play-slider").focus();
      await page.keyboard.press("End");
      await page.waitForFunction(() => window.drift.play.state.phase === "ended");
      await page.waitForTimeout(400);
      await nothingOverlaps(page, size, "playing all trips, at the end");
      await page.locator("#play-close").click();
      await page.locator("#play-bar").waitFor({ state: "hidden" });
      await page.evaluate(() => window.drift.openBottle(1));
      await page.locator("#panel .log li").first().waitFor();
      await page.locator("#panel .play").click();
      await readyToPlay(page);
      await page.waitForTimeout(400);
      await nothingOverlaps(page, size, "playing one trip, at its start");
      await page.locator("#play-slider").focus();
      await page.keyboard.press("End");
      await page.waitForFunction(() => window.drift.play.state.phase === "ended");
      await page.waitForTimeout(400);
      await nothingOverlaps(page, size, "playing one trip, at its end");
    });
  }
});

test("at six sizes, the prompt to drop a bottle, its form, and the form after a refusal stand apart from the rest", async () => {
  for (const size of SIX) {
    await visit(
      size,
      async (page) => {
        await page.locator("#drop").click();
        await page.locator("#panel-title", { hasText: "Drop a bottle" }).waitFor();
        await page.waitForTimeout(400);
        await nothingOverlaps(page, size, "with the prompt");
        await page.locator("#drop-list").selectOption({ label: "The Sargasso Sea" });
        await page.locator("#panel .go").waitFor();
        await page.waitForFunction(() => !/^Looking/.test(document.querySelector("#panel .water .what").textContent));
        await page.waitForTimeout(1200);
        await nothingOverlaps(page, size, "with the form");
        await page.locator("#panel .go").click();
        await page.locator("#panel [role=alert]").waitFor();
        await page.waitForTimeout(400);
        await nothingOverlaps(page, size, "with the form after a refusal");
        const button = await page.evaluate(() => {
          const r = document.querySelector("#panel .go").getBoundingClientRect();
          const top = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
          return { ok: r.top >= 0 && r.bottom <= innerHeight && top?.closest(".go") !== null, rect: [r.x, r.y, r.width, r.height] };
        });
        assert.ok(button.ok, `the button is in the window at ${size}: ${JSON.stringify(button)}`);
      },
      { expect: ["429"], before: () => (state.dropHook = () => ({ status: 429, body: { error: "You have dropped 3 bottles today. Try again tomorrow." } })) },
    );
  }
});

test("a panel leaves the bottle that it shows in the free part of the window", async () => {
  for (const size of [phone, desktop]) {
    await visit(size, async (page) => {
      await page.evaluate(() => window.drift.openBottle(1));
      await page.locator("#panel .log li").first().waitFor();
      await page.waitForTimeout(1800);
      const where = await page.evaluate(() => {
        const i = window.drift.bottles.items.find((x) => x.bottle.id === 1);
        const r = document.querySelector("#panel").getBoundingClientRect();
        return { x: i.x, y: i.y, panel: { x: r.x, y: r.y }, width: innerWidth, height: innerHeight };
      });
      if (size === phone) assert.ok(where.y < where.panel.y, `the bottle is above the sheet: ${JSON.stringify(where)}`);
      else assert.ok(where.x < where.panel.x, `the bottle is left of the panel: ${JSON.stringify(where)}`);
    });
  }
});

/** Whether a bottle, with the ring around it, is in the part of the window that nothing covers. */
const inTheOpen = (page, id) =>
  page.evaluate((n) => {
    const i = window.drift.bottles.items.filter((x) => x.bottle.id === n).sort((a, b) => Math.abs(a.x - innerWidth / 2) - Math.abs(b.x - innerWidth / 2))[0];
    if (!i || i.x < 20 || i.y < 20 || i.x > innerWidth - 20 || i.y > innerHeight - 20) return { ok: false, ...i, bottle: n };
    const under = [];
    for (const name of ["#panel", "#zoom", "#km", "#credit", "#head", "#actions"]) {
      const r = document.querySelector(name).getBoundingClientRect();
      if (r.width && r.height && i.x > r.left - 14 && i.x < r.right + 14 && i.y > r.top - 14 && i.y < r.bottom + 14) under.push(name);
    }
    return { ok: under.length === 0, x: i.x, y: i.y, bottle: n, under };
  }, id);

test("the bottle of a card is in the open, wherever on the earth it is", async () => {
  for (const size of [phone, SIZES.small, SIZES.landscape, desktop]) {
    await visit(size, async (page) => {
      const ids = await page.evaluate(() => {
        const list = window.drift.bottles.list;
        const by = (f) => [...list].sort((a, b) => f(a) - f(b))[0].id;
        const furthest = (f) => by((b) => (b.state === "sea" ? f(b) : 999));
        // the ends of the world, and those that came to the lower corners of their trips
        return [...new Set([by((b) => b.lat), by((b) => -b.lat), furthest((b) => b.lat), by((b) => b.lat - b.from[0] + b.lon - b.from[1]), by((b) => b.lat - b.from[0] - b.lon + b.from[1])])];
      });
      for (const id of ids) {
        await page.evaluate((n) => window.drift.openBottle(n), id);
        await page.locator("#panel .log li").first().waitFor();
        await page.waitForTimeout(400);
        const where = await inTheOpen(page, id);
        assert.ok(where.ok, `at ${size}: ${JSON.stringify(where)}`);
      }
      // once the panel is gone, the chart is not past its southern end
      await page.locator("#panel-close").click();
      await page.waitForTimeout(600);
      const south = await page.evaluate(() => window.drift.chart.fromScreen(innerWidth / 2, innerHeight).lat);
      assert.ok(south >= -72.01, `the lower edge is at ${south}`);
    });
  }
});

test("on a phone a sheet that is pulled up leaves out the zoom buttons, and nothing overlaps", async () => {
  await visit(phone, async (page) => {
    await page.evaluate(() => window.drift.openAbout());
    assert.equal(await page.locator("#zoom").isVisible(), true);
    await page.locator("#panel-handle").click();
    await page.locator("#zoom").waitFor({ state: "hidden" });
    await nothingOverlaps(page, phone, "with a tall sheet");
    assert.equal(await page.locator("#credit").isVisible(), true);
    await page.locator("#panel-handle").click();
    await page.locator("#zoom").waitFor();
  });
});

test("on a phone a ring that comes when the list is open already is in the open too", async () => {
  await visit(phone, async (page) => {
    await page.locator("#open-list").click();
    await page.mouse.move(200, 100);
    await page.waitForFunction(() => window.drift.bottles.marked !== null);
    await page.waitForTimeout(500);
    const where = await inTheOpen(page, await page.evaluate(() => window.drift.bottles.marked));
    assert.ok(where.ok, JSON.stringify(where));
  });
});

test("on a phone the bottle with the ring comes out from under the list and the notes", async () => {
  await visit(phone, async (page) => {
    await page.waitForFunction(() => window.drift.bottles.marked !== null);
    const id = await page.evaluate(() => window.drift.bottles.marked);
    for (const button of ["#open-list", "#open-about"]) {
      await page.locator(button).click();
      await page.mouse.move(200, 100);
      await page.waitForTimeout(500);
      const where = await inTheOpen(page, id);
      assert.ok(where.ok, `${button}: ${JSON.stringify(where)}`);
      await page.locator("#panel-close").click();
      await page.waitForTimeout(200);
      assert.equal(await page.evaluate(() => window.drift.bottles.marked), id, "the ring is still there");
    }
  });
});

test("the page asks for the sea once at the start and answers without a visitor's bottle list", async () => {
  await visit(desktop, async (page) => {
    assert.equal(state.asked.filter((p) => p === "/api/sea").length, 1);
    assert.equal(await page.locator("#yours").isVisible(), false);
  });
});
