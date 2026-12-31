// Uses the page in a browser. See bin/drift-e2e.sh.

const assert = require("node:assert/strict");
const { after, before, test: run } = require("node:test");
const { SIZES, inView, start, state, stop, visit } = require("./harness.cjs");

// a test that hangs fails after 3 minutes
const test = (name, fn) => run(name, { timeout: 180_000 }, fn);

before(start);
after(stop);

const { desktop, phone, landscape, small } = SIZES;

/** Moves the chart to a place, at once. */
const go = (page, lat, lon, zoom) =>
  page.evaluate(
    async ([la, lo, z]) => {
      const { viewAt } = await import("/projection.js");
      window.drift.chart.setView(viewAt(la, lo, z));
    },
    [lat, lon, zoom],
  );

const settle = (page, ms = 1200) => page.waitForTimeout(ms);
const view = (page) => page.evaluate(() => ({ ...window.drift.chart.view }));

test("it opens on the North Atlantic and says how many bottles are at sea", async () => {
  for (const size of [desktop, phone]) {
    await visit(size, async (page) => {
      assert.equal(await page.locator("h1").innerText(), "Drift");
      assert.match(await page.locator("#sentence").innerText(), /26 are still at sea/);
      const middle = await page.evaluate(() => {
        const d = window.drift.chart;
        return d.fromScreen(d.width / 2, d.height / 2);
      });
      assert.ok(middle.lat > 30 && middle.lat < 46, JSON.stringify(middle));
      assert.ok(middle.lon > -60 && middle.lon < -20, JSON.stringify(middle));
      const layers = await page.locator("#chart canvas.layer").evaluateAll((all) => all.map((c) => c.className));
      for (const name of ["sea", "water", "land", "top", "scale"]) assert.ok(layers.some((c) => c.includes(name)), `a ${name} layer`);
      assert.equal(await page.locator("#problem").isVisible(), false);
      assert.ok((await page.evaluate(() => window.drift.bottles.items.length)) > 0);
      assert.equal(await page.evaluate(() => document.fonts.check('16px "Alegreya Sans"')), true);
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    });
  }
});

test("nothing is too wide at 320 pixels or sideways on a phone", async () => {
  for (const size of [small, landscape]) {
    await visit(size, async (page) => {
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
      assert.equal(await page.evaluate(() => document.documentElement.scrollHeight <= innerHeight), true);
      const box = await page.locator("#zoom-in").boundingBox();
      assert.ok(box.x >= 0 && box.x + box.width <= size[0] && box.y >= 0 && box.y + box.height <= size[1]);
    });
  }
});

test("a press on a bottle asks for its trip and draws it in magenta", async () => {
  await visit(desktop, async (page) => {
    await page.waitForFunction(() => window.drift.bottles.items.length > 0);
    const list = (await inView(page)).filter((b) => b.state === "sea");
    assert.ok(list.length > 0, "a bottle at sea in view");
    // the one that nothing else is near, so that the press is on it alone
    const everyone = await inView(page, -100);
    const alone = list.find((a) => everyone.every((b) => b.id === a.id || Math.hypot(a.x - b.x, a.y - b.y) > 60));
    assert.ok(alone, "a bottle with none near it");
    state.asked.length = 0;
    await page.mouse.click(alone.x, alone.y);
    await page.waitForFunction((id) => window.drift.bottles.selected === id, alone.id, { timeout: 5000 }).catch(async (error) => {
      const now = await page.evaluate(() => ({ panel: window.drift.panels.name, selected: window.drift.bottles.selected }));
      throw new Error(`${error.message} ${JSON.stringify([alone, now, state.asked])}`);
    });
    assert.ok(state.asked.includes(`/api/bottles/${alone.id}`), state.asked.join(" "));
    assert.equal(await page.evaluate(() => window.drift.plot.active), true);
    await settle(page, 2500);
    const magenta = await page.evaluate(() => {
      const top = document.querySelector("#chart canvas.trail");
      const ctx = top.getContext("2d");
      const { data } = ctx.getImageData(0, 0, top.width, top.height);
      let n = 0;
      for (let i = 0; i < data.length; i += 4) if (data[i + 3] > 200 && data[i] > 150 && data[i + 1] < 70 && data[i + 2] > 70 && data[i + 2] < 150) n++;
      return n;
    });
    assert.ok(magenta > 200, `${magenta} magenta pixels`);
  });
});

test("a press on water, away from bottles, does not open a plot", async () => {
  await visit(desktop, async (page) => {
    await page.evaluate(() => window.drift.plot.clear());
    const list = await inView(page, 0);
    const spot = [[640, 90], [1100, 700], [180, 700], [900, 400]].find(([x, y]) => list.every((b) => Math.hypot(b.x - x, b.y - y) > 60));
    assert.ok(spot);
    await page.evaluate(() => window.drift.chart.on("water", (p) => (window.pressed = p)));
    await page.mouse.click(...spot);
    await page.waitForFunction(() => window.pressed);
    const place = await page.evaluate(() => window.pressed);
    assert.ok(Math.abs(place.x - spot[0]) < 1 && Math.abs(place.y - spot[1]) < 1);
    assert.ok(Number.isFinite(place.lat) && Number.isFinite(place.lon));
    assert.equal(await page.evaluate(() => window.drift.plot.active), false);
  });
});

test("the wheel zooms toward the pointer and keeps the place under it", async () => {
  await visit(desktop, async (page) => {
    // below the first panel, which has the button to drop a bottle now
    const before = await page.evaluate(() => window.drift.chart.fromScreen(300, 450));
    const zoom = (await view(page)).zoom;
    await page.mouse.move(300, 450);
    await page.mouse.wheel(0, -300);
    await settle(page);
    const after = await page.evaluate(() => window.drift.chart.fromScreen(300, 450));
    assert.ok((await view(page)).zoom > zoom + 0.2);
    assert.ok(Math.abs(after.lat - before.lat) < 0.05 && Math.abs(after.lon - before.lon) < 0.05, `${JSON.stringify(before)} ${JSON.stringify(after)}`);
  });
});

test("dragging moves the chart with the pointer, and it goes on a little when the hand was moving", async () => {
  await visit(desktop, async (page) => {
    // The times of the events are given here: how fast the hand was must not depend on how busy the machine is.
    const cdp = await page.context().newCDPSession(page);
    /** Drags 160 px to the left in 240 ms and lets go `rest` ms later. Says where that left the chart. */
    const drag = async (rest) => {
      const place = await page.evaluate(() => window.drift.chart.fromScreen(600, 400));
      const where = () => page.evaluate(([la, lo]) => window.drift.chart.toScreen(la, lo), [place.lat, place.lon]);
      const start = Date.now() / 1000;
      const mouse = (type, x, ms, buttons) =>
        cdp.send("Input.dispatchMouseEvent", { type, x, y: 400, button: "left", buttons, clickCount: 1, timestamp: start + ms / 1000 });
      await mouse("mousePressed", 600, 0, 1);
      for (let i = 1; i <= 8; i++) await mouse("mouseMoved", 600 - i * 20, i * 30, 1);
      const held = await where();
      await mouse("mouseReleased", 440, 240 + rest, 0);
      await settle(page, 1500);
      return { held, after: await where() };
    };
    const still = await drag(200);
    assert.ok(Math.abs(still.held[0] - 440) < 3 && Math.abs(still.held[1] - 400) < 3, JSON.stringify(still));
    assert.ok(Math.abs(still.after[0] - 440) < 3, `it stays after a rest: ${still.after[0]}`);
    const moving = await drag(10);
    assert.ok(Math.abs(moving.held[0] - 440) < 3 && Math.abs(moving.held[1] - 400) < 3, JSON.stringify(moving));
    assert.ok(moving.after[0] < 430, `the chart went on: ${moving.after[0]}`);
  }, { reduced: false });
});

test("the buttons and the keys zoom and move the chart", async () => {
  await visit(desktop, async (page) => {
    const start = await view(page);
    await page.locator("#zoom-in").click();
    await settle(page);
    const closer = await view(page);
    assert.ok(closer.zoom > start.zoom + 0.5);
    await page.locator("#zoom-out").click();
    await settle(page);
    assert.ok(Math.abs((await view(page)).zoom - start.zoom) < 0.05);
    await page.locator("#chart").focus();
    await page.keyboard.press("+");
    await settle(page, 700);
    assert.ok((await view(page)).zoom > start.zoom + 0.3);
    const x = (await view(page)).cx;
    await page.keyboard.press("ArrowRight");
    await settle(page, 700);
    assert.ok((await view(page)).cx > x);
    await page.keyboard.press("-");
    await settle(page, 700);
  });
});

test("at the farthest zoom out the button is off, and the chart shows a whole world", async () => {
  await visit(phone, async (page) => {
    for (let i = 0; i < 6; i++) await page.locator("#zoom-out").click({ force: true }).catch(() => {});
    await settle(page, 1500);
    const v = await view(page);
    const min = await page.evaluate(() => window.drift.chart.minZoom());
    assert.ok(Math.abs(v.zoom - min) < 0.02, `${v.zoom} ${min}`);
    assert.equal(await page.locator("#zoom-out").isDisabled(), true);
    assert.equal(await page.locator("#zoom-in").isDisabled(), false);
  });
});

test("the chart goes round the date line", async () => {
  await visit(desktop, async (page) => {
    await go(page, 20, 179, 5);
    await settle(page);
    const a = await page.evaluate(() => window.drift.chart.toScreen(20, 179.5));
    const b = await page.evaluate(() => window.drift.chart.toScreen(20, -179.5));
    assert.ok(Math.abs(b[0] - a[0] - (1 / 360) * 256 * 2 ** 5) < 1, `${a} ${b}`);
    // 100 pixels is 4.4 degrees at this zoom: from 179 east to past the date line
    await page.evaluate(() => window.drift.chart.panBy(100, 0));
    await settle(page);
    const { lon } = await page.evaluate(() => window.drift.chart.fromScreen(640, 400));
    assert.ok(lon < -170 && lon > -180, `${lon}`);
    assert.ok((await view(page)).cx >= 0 && (await view(page)).cx < 1);
  });
});

test("coasts of the finest map load when zoomed in on them, and only there", async () => {
  await visit(desktop, async (page) => {
    state.asked.length = 0;
    await go(page, 41.4, -71.4, 9);
    await settle(page, 2500);
    const tiles = state.asked.filter((p) => p.includes("/map/l10/"));
    // the tile of Narragansett first, then at most the one beside it that the window reaches
    assert.equal(tiles[0], "/map/l10/n40w080.bin", tiles.join(" "));
    assert.deepEqual(tiles.filter((p) => !/n40w0[78]0\.bin$/.test(p)), [], tiles.join(" "));
  });
});

test("the streaks move with normal motion and stand still with reduced motion", async () => {
  const picture = (page) => page.evaluate(() => document.querySelector("#chart canvas.water").toDataURL());
  await visit(desktop, async (page) => {
    const a = await picture(page);
    await settle(page, 800);
    assert.notEqual(await picture(page), a);
    assert.ok(await page.evaluate(() => window.drift.water.ready && window.drift.water.count > 90));
  }, { reduced: false });
  await visit(desktop, async (page) => {
    // the lines are placed once more when the view has settled
    await page.waitForFunction(() => !window.drift.chart.moving);
    await settle(page, 200);
    const a = await picture(page);
    await settle(page, 800);
    assert.equal(await picture(page), a);
    assert.ok(a.length > 5000, "the lines are there");
  }, { reduced: true });
});

test("the streaks can be turned off", async () => {
  await visit(phone, async (page) => {
    const lines = () =>
      page.evaluate(() => {
        const c = document.querySelector("#chart canvas.water");
        return c.getContext("2d").getImageData(0, 0, c.width, c.height).data.some((x) => x);
      });
    await page.waitForFunction(() => window.drift.water.ready);
    await page.waitForTimeout(500);
    assert.equal(await lines(), true, "lines before");
    await page.evaluate(() => window.drift.water.setEnabled(false));
    await page.waitForTimeout(800);
    assert.equal(await lines(), false, "no lines after");
  }, { reduced: false });
});

test("the first visit plots the bottle that went furthest, thin, after a moment", async () => {
  await visit(phone, async (page) => {
    await page.waitForFunction(() => window.drift.plot.active, null, { timeout: 15_000 });
    assert.equal(await page.evaluate(() => window.drift.bottles.selected), null);
  });
});

test("a press on the name beside the first bottle opens it, and the others become faint", async () => {
  await visit(desktop, async (page) => {
    const id = await page.waitForFunction(() => window.drift.bottles.marked, null, { timeout: 15_000 }).then((h) => h.jsonValue());
    await settle(page, 600);
    const tag = await page.evaluate(() => window.drift.bottles.tag);
    assert.ok(tag.x0 >= 0 && tag.x1 <= 1280 && tag.y0 >= 0 && tag.y1 <= 800, JSON.stringify(tag));
    await page.mouse.click((tag.x0 + tag.x1) / 2, (tag.y0 + tag.y1) / 2);
    await page.waitForFunction((n) => window.drift.bottles.selected === n, id);
    assert.equal(await page.evaluate(() => window.drift.bottles.marked), null);
    assert.equal(await page.locator("#chart canvas.names.quiet").count(), 1);
  });
});

test("two presses on the water zoom in and are not taken for one on a place", async () => {
  await visit(desktop, async (page) => {
    await page.evaluate(() => {
      window.presses = 0;
      window.drift.chart.on("water", () => window.presses++);
    });
    const list = await inView(page, 0);
    const spot = [[640, 90], [1100, 700], [900, 400], [700, 300]].find(([x, y]) => list.every((b) => Math.hypot(b.x - x, b.y - y) > 130));
    assert.ok(spot);
    const { zoom } = await view(page);
    await page.mouse.dblclick(...spot);
    await settle(page, 900);
    assert.ok((await view(page)).zoom > zoom + 0.5);
    assert.equal(await page.evaluate(() => window.presses), 0);
  });
});

test("the names of seas are whole and beside the panels, wherever the chart is", async () => {
  for (const size of [desktop, phone]) {
    await visit(size, async (page) => {
      for (const [lat, lon, zoom] of [[40, -40, 4], [37, 17, 4.6], [18, 178, 3.6], [40.9, -70.8, 8.2]]) {
        await go(page, lat, lon, zoom);
        await settle(page);
        const { names, panels } = await page.evaluate(() => ({ names: window.drift.chart.names, panels: window.drift.chart.covered }));
        assert.ok(names.length > 0, `a name at ${lat}, ${lon}`);
        for (const n of names) {
          const box = { x0: n.x - n.w / 2, x1: n.x + n.w / 2, y0: n.y - 8, y1: n.y + 8 };
          assert.ok(box.x0 >= 0 && box.x1 <= size[0] && box.y0 >= 0 && box.y1 <= size[1], `${n.text} is cut: ${JSON.stringify(box)}`);
          for (const p of panels) assert.ok(box.x1 <= p.x0 || box.x0 >= p.x1 || box.y1 <= p.y0 || box.y0 >= p.y1, `${n.text} is under a panel`);
        }
      }
    });
  }
});

test("when the sea can't be read the page says so and Try again asks once more", async () => {
  await visit(phone, async (page) => {
    assert.equal(await page.locator("#problem").isVisible(), true);
    assert.match(await page.locator("#problem").innerText(), /Try again/);
    state.failing = 0;
    state.asked.length = 0;
    await page.locator("#retry").click();
    await page.locator("#problem").waitFor({ state: "hidden" });
    assert.ok(state.asked.includes("/api/sea"));
    assert.match(await page.locator("#sentence").innerText(), /26 are still at sea/);
  }, { failing: 503, expect: ["503"] });
});

test("the page asks nothing of other servers", async () => {
  await visit(desktop, async (page) => {
    await settle(page, 1500);
    const credit = await page.locator("#credit a").getAttribute("href");
    assert.equal(credit, "https://open-meteo.com/");
  });
});
