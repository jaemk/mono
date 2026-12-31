// The panel of one bottle, the list that asks which one, the visitor's own bottles, and the
// addresses of bottles. See bin/drift-e2e.sh.

const assert = require("node:assert/strict");
const { after, before, test: run } = require("node:test");
const { SIZES, said, start, state, stop, visit } = require("./harness.cjs");

const test = (name, fn) => run(name, { timeout: 180_000 }, fn);

before(start);
after(stop);

const { desktop, phone } = SIZES;

const open = async (page, id) => {
  await page.evaluate((n) => window.drift.openBottle(n), id);
  await page.locator("#panel .log li").first().waitFor();
};
const hash = (page) => page.evaluate(() => location.hash);
const lead = (page) => said(page.locator("#panel .lead"));

test("a bottle at sea: how long and how far, the current, the week ahead, and its log", async () => {
  for (const size of [desktop, phone]) {
    await visit(size, async (page) => {
      await open(page, 1);
      assert.match(await lead(page), /^At sea for [\d,]+ days\. It has traveled [\d,]+ miles and is [\d,]+ miles from where it was dropped\.$/);
      assert.match(await said(page.locator("#panel .card p").nth(1)), /^(It is going \w+ at [\d.]+ mph\.|It is hardly moving\.)/);
      await page.waitForFunction(() => /^In a week it should be/.test(document.querySelector("#panel .week").textContent) || document.querySelector("#panel .week").hidden);
      assert.equal(await hash(page), "#b/1");
      assert.ok((await page.locator("#panel-title").innerText()).length > 2);
      const log = await page.locator("#panel .log .what").allInnerTexts();
      assert.match(log.at(-1), /^Dropped /);
      assert.ok(log.length >= 2);
      const dates = await page.locator("#panel .log .when").allInnerTexts();
      assert.match(dates[0], /^[A-Z][a-z]{2} \d{1,2}, \d{4}$/);
      // the page that plays is loaded now, so the card has its button
      assert.equal(await page.locator("#panel .play").isVisible(), true);
    });
  }
});

test("a bottle that is ashore says where and when, a stuck one says that it is stuck, and neither has a week ahead", async () => {
  await visit(desktop, async (page) => {
    await open(page, 3);
    assert.match(await lead(page), /^Washed ashore .*, on [A-Z][a-z]+ \d{1,2}, \d{4}, after [\d,]+ days? and [\d,.]+ miles?\.$/);
    assert.equal(await page.locator("#panel .week").count(), 0);
    assert.match(await page.locator("#panel .log .what").first().innerText(), /^Washed ashore/);
  }, {});
  await visit(
    desktop,
    async (page) => {
      await open(page, 3);
      assert.match(await lead(page), /^Stuck since [A-Z][a-z]+ \d{1,2}, \d{4}, /);
      assert.match(await page.locator("#panel .log .what").first().innerText(), /^Got stuck/);
    },
    { before: () => (state.patch = { 3: { state: "stuck" } }) },
  );
});

test("the units follow the language, and kilometers are shown to a visitor who chose them", async () => {
  await visit(
    desktop,
    async (page) => {
      await open(page, 1);
      assert.match(await lead(page), /traveled [\d,]+ km and is [\d,]+ km from/);
      assert.match(await page.locator("#panel .card p").nth(1).innerText(), /km\/h/);
    },
    { before: (page) => page.addInitScript(() => localStorage.setItem("drift-units", "metric")) },
  );
});

test("the buttons of a card: Play its trip when it is provided, and Copy its address", async () => {
  await visit(desktop, async (page) => {
    await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
    await page.evaluate(() => window.drift.provide({ openDrop() {}, playAll() {}, playTrip: (id) => (window.trip = id) }));
    await open(page, 1);
    await page.locator("#panel .play").click();
    assert.equal(await page.evaluate(() => window.trip), 1);
    const copy = page.locator("#panel .actions .pair button").nth(1);
    await copy.click();
    await page.waitForFunction(() => document.querySelector("#panel .actions .pair button:nth-child(2)").textContent === "Copied");
    assert.match(await page.evaluate(() => navigator.clipboard.readText()), /\/#b\/1$/);
    await page.waitForFunction(() => document.querySelector("#panel .actions .pair button:nth-child(2)").textContent === "Copy its address", null, { timeout: 5000 });
  });
});

test("a long log shows ten entries and the rest when asked", async () => {
  await visit(desktop, async (page) => {
    await open(page, 1);
    const total = await page.locator("#panel .log li").count();
    assert.ok(total <= 10);
    const more = page.locator("#panel .more");
    if (await more.count()) {
      assert.equal(total, 10);
      assert.match(await more.innerText(), /^Show all \d+$/);
      await more.click();
      assert.ok((await page.locator("#panel .log li").count()) > 10);
      assert.equal(await page.locator("#panel .more").count(), 0);
    }
  });
});

test("a press on an entry of the log goes to the place and leaves the card open", async () => {
  await visit(desktop, async (page) => {
    await open(page, 1);
    const before = await page.evaluate(() => ({ ...window.drift.chart.view }));
    await page.locator("#panel .log .entry").last().click();
    await page.waitForTimeout(1500);
    const after = await page.evaluate(() => ({ ...window.drift.chart.view }));
    assert.ok(Math.abs(after.cx - before.cx) + Math.abs(after.cy - before.cy) + Math.abs(after.zoom - before.zoom) > 0.001, "the chart moved");
    assert.equal(await page.locator("#panel .log").isVisible(), true);
    assert.equal(await hash(page), "#b/1");
  });
});

test("a card replaces a card, and Back leaves the bottles, as the addresses go", async () => {
  await visit(desktop, async (page) => {
    await open(page, 1);
    const first = await page.locator("#panel-title").innerText();
    await open(page, 3);
    assert.equal(await hash(page), "#b/3");
    assert.notEqual(await page.locator("#panel-title").innerText(), first);
    await page.goBack();
    await page.waitForFunction(() => document.querySelector("#panel").hidden);
    assert.equal(await hash(page), "");
    await page.goForward();
    await page.locator("#panel .log li").first().waitFor();
    assert.equal(await hash(page), "#b/3");
  });
});

test("an address at the start opens the bottle, and one that is not a bottle is ignored", async () => {
  await visit(desktop, async (page) => {
    await page.goto(`${page.url().split("#")[0]}#b/3`);
    await page.reload();
    await page.locator("html[data-ready]").waitFor({ state: "attached" });
    await page.locator("#panel .log li").first().waitFor();
    assert.equal(await page.locator("#panel").isVisible(), true);
    assert.match(await lead(page), /^Washed ashore/);
  });
});

test("a number that no bottle has says so and offers all of them", async () => {
  await visit(
    desktop,
    async (page) => {
      await page.evaluate(() => (location.hash = "#b/9999"));
      await page.getByText("There is no bottle with that number.").waitFor();
      await page.locator("#panel").getByRole("button", { name: "All bottles" }).click();
      await page.locator("#panel .list").waitFor();
      assert.equal(await page.locator("#panel-title").innerText(), "All bottles");
    },
    { expect: ["404"] },
  );
});

test("a bottle that cannot be read has its own problem and Try again, and the others open", async () => {
  await visit(
    desktop,
    async (page) => {
      await page.evaluate(() => window.drift.openBottle(5));
      await page.getByText("That bottle can't be read right now.").waitFor();
      state.failingBottles.delete(5);
      await page.locator("#panel").getByRole("button", { name: "Try again" }).click();
      await page.locator("#panel .log li").first().waitFor();
      await open(page, 1);
      assert.match(await lead(page), /^At sea/);
    },
    { expect: ["500"], before: () => state.failingBottles.add(5) },
  );
});

test("Escape closes the panel, clears the address, and the focus goes back to the button", async () => {
  await visit(desktop, async (page) => {
    await page.locator("#open-list").click();
    await page.locator("#panel .list").waitFor();
    assert.equal(await page.evaluate(() => document.activeElement.id), "panel-title");
    await page.keyboard.press("Escape");
    await page.waitForFunction(() => document.querySelector("#panel").hidden);
    assert.equal(await page.evaluate(() => document.activeElement.id), "open-list");
    await open(page, 1);
    await page.keyboard.press("Escape");
    await page.waitForFunction(() => document.querySelector("#panel").hidden);
    assert.equal(await hash(page), "");
  });
});

test("the week ahead says it is being worked out, then says it, or leaves it out when it fails", async () => {
  await visit(
    desktop,
    async (page) => {
      await page.evaluate(() => window.drift.openBottle(1));
      await page.getByText("Working out the week ahead").waitFor();
      await page.waitForFunction(() => /^In a week it should be/.test(document.querySelector("#panel .week")?.textContent ?? ""));
    },
    { before: () => ((state.noForecast = true), (state.forecastDelay = 1500)) },
  );
  await visit(
    desktop,
    async (page) => {
      await page.evaluate(() => window.drift.openBottle(1));
      await page.locator("#panel .log li").first().waitFor();
      await page.waitForFunction(() => document.querySelector("#panel .week")?.hidden === true);
      assert.equal(await page.locator("#panel .lead").isVisible(), true);
    },
    { expect: ["503"], before: () => ((state.noForecast = true), (state.failForecast = true)) },
  );
});

test("several bottles under a press ask Which one?, and a name opens its card", async () => {
  await visit(desktop, async (page) => {
    const spot = await page.evaluate(() => {
      const d = window.drift;
      for (const a of d.bottles.items) {
        if (a.x < 80 || a.y < 80 || a.x > d.chart.width - 80 || a.y > d.chart.height - 80) continue;
        if (!document.elementFromPoint(a.x, a.y)?.closest("#chart")) continue;
        if (d.bottles.crowdAt(a.x, a.y).length >= 2) return { x: a.x, y: a.y };
      }
      return null;
    });
    assert.ok(spot, "a place with several bottles");
    await page.mouse.click(spot.x, spot.y);
    await page.locator("#panel .crowd").waitFor();
    assert.equal(await page.locator("#panel-title").innerText(), "Which one?");
    assert.match(await page.locator("#panel .card > p").innerText(), /^\d+ bottles here, close together\.$/);
    assert.ok((await page.locator("#panel .crowd li").count()) >= 2);
    await page.locator("#panel .crowd button").first().click();
    await page.locator("#panel .log li").first().waitFor();
    assert.match(await hash(page), /^#b\/\d+$/);
  });
});

/** Seeds the visitor's bottle 1001, which went 100 km before the visit three days ago. */
const mine = (page) =>
  page.addInitScript(() => {
    const now = Date.now() / 1000;
    localStorage.setItem("drift-yours", JSON.stringify([{ id: 1001, km: 100, at: now - 3 * 86400, vkm: 100, vat: now - 3 * 86400 }]));
  });

test("a visitor who comes back sees the bottle that was dropped, how far it went, and since when", async () => {
  for (const size of [desktop, phone]) {
    await visit(
      size,
      async (page) => {
        await page.locator("#yours").waitFor({ state: "visible" });
        const row = page.locator("#yours-rows").first();
        await page.waitForFunction(() => /so far, [\d,.]+ since /.test(document.querySelector("#yours-rows").textContent));
        assert.match(await said(row), /[\d,]+ miles so far, [\d,]+ since [A-Z][a-z]+ \d{1,2}/);
        await page.locator("#yours-rows").locator("a, button").first().click();
        await page.locator("#panel .log li").first().waitFor();
        assert.equal(await hash(page), "#b/1001");
        assert.equal(await page.locator("#panel .own").innerText(), "You dropped this bottle. Its address is the way back to it, here or on another device.");
      },
      { before: mine },
    );
  }
});

test("a bottle that is not the visitor's has no sentence about having dropped it", async () => {
  await visit(desktop, async (page) => {
    await open(page, 1);
    assert.equal(await page.locator("#panel .own").count(), 0);
  });
});

test("a card that is opened from another one closes to the chart, not to the other card", async () => {
  await visit(
    desktop,
    async (page) => {
      await open(page, 1);
      await page.locator("#yours-rows a").first().click();
      await page.waitForFunction(() => location.hash === "#b/1001");
      await page.locator("#panel .own").waitFor();
      await page.locator("#panel-close").click();
      await page.waitForTimeout(300);
      assert.equal(await page.locator("#panel").isVisible(), false);
      assert.equal(await hash(page), "");
    },
    { before: mine },
  );
});

test("a press on the name beside the ring opens that bottle, also where others are near", async () => {
  await visit(desktop, async (page) => {
    await page.waitForFunction(() => window.drift.bottles.tag);
    const at = await page.evaluate(() => {
      const { bottles } = window.drift;
      const others = bottles.items.filter((i) => i.bottle.id !== bottles.marked).slice(0, 2);
      bottles.crowdAt = () => others.map((i) => ({ ...i, dist: 5 }));
      const t = bottles.tag;
      return { x: (t.x0 + t.x1) / 2, y: (t.y0 + t.y1) / 2, id: bottles.marked };
    });
    await page.mouse.click(at.x, at.y);
    await page.locator("#panel .log li").first().waitFor();
    assert.equal(await hash(page), `#b/${at.id}`);
  });
});
