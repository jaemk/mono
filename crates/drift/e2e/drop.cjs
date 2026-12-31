// Dropping a bottle: the panel, the place, the preview, the form, the refusals, and the card that follows.
// See bin/drift-e2e.sh.

const assert = require("node:assert/strict");
const { after, before, test: run } = require("node:test");
const { SIZES, said, start, state, stop, visit } = require("./harness.cjs");

const test = (name, fn) => run(name, { timeout: 180_000 }, fn);

before(start);
after(stop);

const { desktop, phone } = SIZES;
const SIX = [[320, 600], [390, 844], [844, 390], [768, 1024], [1280, 800], [1920, 1080]];
const COLORS = { ink: [35, 48, 59], green: [62, 125, 90], amber: [181, 112, 42], blue: [47, 109, 163], magenta: [176, 31, 110] };
/** Whether the made up server closes the connection of a POST without an answer. */
let losing = false;
const ON_LAND = "That place is on land. The nearest place that works is marked.";

const openDrop = async (page) => {
  await page.locator("#drop").click();
  await page.locator("#panel-title", { hasText: "Drop a bottle" }).waitFor();
};

/** The middle of the part of the window that no panel covers, where a press is on the sea. */
const middle = (page) =>
  page.evaluate(() => {
    const { chart, freeInsets } = window.drift;
    const f = freeInsets();
    return { x: f.left + (chart.width - f.left - f.right) / 2, y: f.top + (chart.height - f.top - f.bottom) / 2 };
  });

const pressSea = async (page, dx = 0, dy = 0) => {
  const m = await middle(page);
  await page.mouse.click(m.x + dx, m.y + dy);
  await page.locator("#panel .go").waitFor();
};

const water = (page) => said(page.locator("#panel .water .what"));
const answered = (page) => page.waitForFunction(() => !/^Looking at the water/.test(document.querySelector("#panel .water .what")?.textContent ?? "Looking"));

/** Where the last place that was asked for is in the window. */
const there = (page) =>
  page.evaluate((p) => {
    const [x, y] = window.drift.chart.toScreen(...p);
    return { x, y };
  }, state.previews.at(-1));

/** How many pixels of the bottles' layer within `r` px of a point are of a color. */
const near = (page, at, color, r = 14) =>
  page.evaluate(
    ([x, y, rgb, r]) => {
      const canvas = document.querySelector("#chart canvas.top");
      const dpr = canvas.width / parseFloat(canvas.style.width);
      const data = canvas.getContext("2d").getImageData(Math.max(Math.round((x - r) * dpr), 0), Math.max(Math.round((y - r) * dpr), 0), Math.round(2 * r * dpr), Math.round(2 * r * dpr)).data;
      let n = 0;
      for (let i = 0; i < data.length; i += 4) if (data[i + 3] > 200 && Math.abs(data[i] - rgb[0]) < 40 && Math.abs(data[i + 1] - rgb[1]) < 40 && Math.abs(data[i + 2] - rgb[2]) < 40) n++;
      return n;
    },
    [at.x, at.y, COLORS[color], r],
  );

const flow = (u, v) => () => ({ status: 200, body: { current: { u, v } } });
const refuses = (status, error) => () => ({ status, body: { error } });

test("Drop a bottle asks for a place, with a list and coordinates, and the first moment goes", async () => {
  for (const size of [desktop, phone]) {
    await visit(size, async (page) => {
      await page.waitForFunction(() => window.drift.plot.active);
      await openDrop(page);
      const panel = page.locator("#panel");
      assert.equal(await said(panel.locator(".ask")), "Press the sea where you want to drop it.");
      assert.equal(await said(panel.locator(".near")), "Near a coast a bottle often washes ashore within weeks. Far out it can travel for years.");
      assert.equal(await page.evaluate(() => window.drift.plot.active), false);
      assert.equal(await page.evaluate(() => window.drift.bottles.marked), null);
      assert.equal(await page.evaluate(() => getComputedStyle(document.querySelector("#chart")).cursor), "crosshair");
      assert.equal(await page.evaluate(() => document.activeElement.id), "panel-title");
      const groups = await panel.locator("#drop-list optgroup").evaluateAll((all) => all.map((g) => [g.label, g.children.length]));
      assert.deepEqual(groups.map((g) => g[0]), ["North Atlantic", "South Atlantic", "Indian Ocean", "Pacific", "Mediterranean and Caribbean"]);
      assert.ok(groups.every((g) => g[1] >= 4 && g[1] <= 6));
      assert.equal(await panel.locator("#drop-list option").first().innerText(), "Choose one");
      assert.equal(await panel.locator("#drop-list optgroup").first().locator("option").first().innerText(), "Off Rhode Island");
      assert.equal(await panel.locator("label[for=drop-list]").innerText(), "Or choose a place");
      assert.equal(await panel.locator("details.coords").evaluate((d) => d.open), false);
      assert.equal(await panel.locator("summary").innerText(), "Enter coordinates");
      assert.deepEqual(state.asked.filter((p) => p === "/api/words"), ["/api/words"]);
    });
  }
});

test("on a phone the sheet before a place leaves most of the sea free", async () => {
  for (const size of [phone, SIZES.small]) {
    await visit(size, async (page) => {
      await openDrop(page);
      await page.waitForTimeout(300);
      const box = await page.locator("#panel").boundingBox();
      assert.ok(box.height <= size[1] * 0.45 + 1, `the sheet is ${box.height} of ${size[1]}`);
      assert.ok(box.y + box.height <= size[1] + 1);
      const text = await page.locator("#panel .ask").boundingBox();
      assert.ok(text.y >= box.y && text.y + text.height <= box.y + box.height);
    });
  }
});

test("a press on the sea puts the bottle there, asks for the water, and shows the whole form", async () => {
  for (const size of [desktop, phone]) {
    await visit(
      size,
      async (page) => {
        await openDrop(page);
        await pressSea(page);
        await answered(page);
        assert.equal(state.previews.length, 1);
        assert.equal(await water(page), "The water here is going east at 3.6 mph.");
        assert.equal(await said(page.locator("#panel .water .again")), "Press another place to try that one.");
        assert.equal(await page.locator("#panel-title").innerText(), "Drop a bottle");
        assert.equal(await page.locator("#panel .go").innerText(), "Drop it here");
        // upright, in the first glass, with the ring, and the arrow of the current, from the bottle to the east
        await page.waitForTimeout(400);
        const spot = await there(page);
        assert.ok((await near(page, spot, "green")) > 20, "a green bottle");
        assert.ok((await near(page, { x: spot.x + 62, y: spot.y }, "magenta", 6)) > 10, "the arrow to the east");
        assert.equal(await near(page, { x: spot.x - 62, y: spot.y }, "magenta", 6), 0, "none to the west");
        assert.equal(await page.evaluate(() => window.drift.panels.name), "drop");
      },
      { before: () => (state.previewHook = flow(1.6, 0)) },
    );
  }
});

test("the arrow follows the current, and there is none where the water is hardly moving", async () => {
  await visit(
    desktop,
    async (page) => {
      await openDrop(page);
      await pressSea(page);
      await answered(page);
      assert.equal(await water(page), "The water here is hardly moving now.");
      await page.waitForTimeout(400);
      const spot = await there(page);
      for (const [dx, dy] of [[45, 0], [-45, 0], [0, 45], [0, -45]]) assert.equal(await near(page, { x: spot.x + dx, y: spot.y + dy }, "magenta", 8), 0);
      assert.ok((await near(page, spot, "green")) > 20);
    },
    { before: () => (state.previewHook = flow(0.02, 0.02)) },
  );
  await visit(
    desktop,
    async (page) => {
      await openDrop(page);
      await pressSea(page);
      await answered(page);
      assert.equal(await water(page), "The water here is going south at 1.1 mph.");
      await page.waitForTimeout(400);
      const spot = await there(page);
      assert.ok((await near(page, { x: spot.x, y: spot.y + 48 }, "magenta", 6)) > 10, "the arrow to the south");
      assert.equal(await near(page, { x: spot.x, y: spot.y - 48 }, "magenta", 6), 0);
    },
    { before: () => (state.previewHook = flow(0, -0.5)) },
  );
});

test("while the answer is on its way the page says so, and the button can be pressed already", async () => {
  await visit(
    desktop,
    async (page) => {
      await openDrop(page);
      await pressSea(page);
      assert.equal(await water(page), "Looking at the water there.");
      assert.equal(await page.locator("#panel .go").isEnabled(), true);
      await answered(page);
      assert.equal(await water(page), "The water here is going north at 0.5 mph.");
    },
    { before: () => (state.previewHook = () => ({ status: 200, body: { current: { u: 0, v: 0.22 } }, delay: 800 })) },
  );
});

test("a place without a current says so and can still be used", async () => {
  await visit(
    desktop,
    async (page) => {
      await openDrop(page);
      await pressSea(page);
      await answered(page);
      assert.equal(await water(page), "The current there can't be shown right now. You can still drop a bottle here.");
      assert.equal(await page.locator("#panel .go").isEnabled(), true);
      await page.waitForTimeout(400);
      const spot = await there(page);
      assert.ok((await near(page, spot, "green")) > 20, "the bottle is there");
      await page.locator("#panel .go").click();
      await page.waitForFunction(() => location.hash === "#b/1003");
    },
    { before: () => (state.previewHook = () => ({ status: 200, body: { current: null } })) },
  );
});

test("a failure of the preview says the same, and a drop is still possible", async () => {
  await visit(
    desktop,
    async (page) => {
      await openDrop(page);
      await pressSea(page);
      await answered(page);
      assert.equal(await water(page), "The current there can't be shown right now. You can still drop a bottle here.");
      assert.equal(await page.locator("#panel .go").isEnabled(), true);
    },
    { expect: ["500"], before: () => (state.previewHook = refuses(500, "Something went wrong. Try again in a moment.")) },
  );
});

test("the glass is a radio group of four, each 44 px high, and it changes the bottle at once", async () => {
  for (const size of [desktop, phone]) {
    await visit(
      size,
      async (page) => {
        await openDrop(page);
        await pressSea(page);
        await answered(page);
        const group = page.locator("#panel fieldset.glass");
        assert.equal(await group.locator("legend").innerText(), "Glass");
        const radios = group.locator("input[type=radio]");
        assert.equal(await radios.count(), 4);
        assert.deepEqual(await group.locator(".tile-body").allInnerTexts(), ["Green", "Amber", "Blue", "Clear"]);
        assert.equal(await radios.first().isChecked(), true);
        for (const box of await group.locator(".tile-body").all()) assert.ok((await box.boundingBox()).height >= 44);
        assert.equal(await group.locator("svg").count(), 4);
        await page.waitForTimeout(300);
        const spot = await there(page);
        const green = await near(page, spot, "green");
        assert.ok(green > 20);
        await radios.nth(2).click();
        await page.waitForTimeout(300);
        assert.ok((await near(page, spot, "blue")) > 20, "a blue bottle");
        assert.ok((await near(page, spot, "green")) < green / 2, "the green one is gone");
        // arrow keys move through the group, as in any radio group
        await radios.nth(2).focus();
        await page.keyboard.press("ArrowRight");
        assert.equal(await radios.nth(3).isChecked(), true);
      },
      { before: () => (state.previewHook = flow(0, 0)) },
    );
  }
});

test("the name is two words that no bottle has, another one is a different one, and the button is at the bottom", async () => {
  await visit(
    desktop,
    async (page) => {
      await openDrop(page);
      await pressSea(page);
      await answered(page);
      assert.equal(await page.locator("#panel .name .label").innerText(), "Name");
      assert.equal(await page.locator("#panel .chosen").innerText(), "Brand Old");
      await page.getByRole("button", { name: "Another name" }).click();
      assert.equal(await page.locator("#panel .chosen").innerText(), "Brand Old");
    },
    {
      before: () => {
        state.words = { first: ["Brand"], second: ["New", "Old"] };
        state.patch = Object.fromEntries(state.sea.ids.map((id) => [id, { name: "Brand New" }]));
      },
    },
  );
  await visit(desktop, async (page) => {
    await openDrop(page);
    await pressSea(page);
    const names = new Set([await page.locator("#panel .chosen").innerText()]);
    const taken = await page.evaluate(() => new Set(window.drift.bottles.list.map((b) => b.name)).has(document.querySelector("#panel .chosen").textContent));
    assert.equal(taken, false);
    for (let i = 0; i < 6; i++) {
      const before = await page.locator("#panel .chosen").innerText();
      await page.getByRole("button", { name: "Another name" }).click();
      const after = await page.locator("#panel .chosen").innerText();
      assert.notEqual(after, before);
      assert.match(after, /^[A-Z][a-z]+ [A-Z][a-z]+$/);
      names.add(after);
    }
    assert.ok(names.size >= 3);
  });
});

test("when the words cannot be loaded the panel says so and Try again loads them", async () => {
  await visit(
    desktop,
    async (page) => {
      await page.locator("#drop").click();
      await page.getByText("Bottles can't be dropped right now. Try again in a few minutes.").waitFor();
      assert.equal(await page.locator("#panel .ask").evaluate((n) => n.getAttribute("role")), "alert");
      assert.equal(await page.locator("#panel-list, #panel #drop-list").count(), 0);
      // a press on the sea is not a place now
      const m = await middle(page);
      await page.mouse.click(m.x, m.y);
      await page.waitForTimeout(500);
      assert.equal(state.previews.length, 0);
      state.failWords = false;
      await page.getByRole("button", { name: "Try again" }).click();
      await page.locator("#panel .ask", { hasText: "Press the sea" }).waitFor();
      await pressSea(page);
      await answered(page);
      assert.match(await page.locator("#panel .chosen").innerText(), /^\w+ \w+$/);
    },
    { expect: ["503"], before: () => (state.failWords = true) },
  );
});

test("a place from the list moves the chart there and is the same as a press", async () => {
  for (const size of [desktop, phone]) {
    await visit(size, async (page) => {
      await openDrop(page);
      await page.locator("#drop-list").selectOption({ label: "West of Ireland" });
      await page.locator("#panel .go").waitFor();
      await answered(page);
      assert.deepEqual(state.previews, [[50, -15]]);
      assert.equal(await page.evaluate(() => document.activeElement.className.includes("go")), true);
      await page.waitForTimeout(500);
      const where = await page.evaluate(() => {
        const { chart, freeInsets } = window.drift;
        const [x, y] = chart.toScreen(50, -15);
        const f = freeInsets();
        return { x, y, f, w: chart.width, h: chart.height, zoom: chart.view.zoom };
      });
      assert.ok(where.x > where.f.left && where.x < where.w - where.f.right, JSON.stringify(where));
      assert.ok(where.y > where.f.top && where.y < where.h - where.f.bottom, JSON.stringify(where));
      assert.ok(where.zoom >= 4);
      assert.equal(await page.locator("#chart canvas.names.quiet").count(), 1, "the names of the seas are pale under the bottle and its arrow");
      await page.waitForTimeout(300);
      assert.ok((await near(page, { x: where.x, y: where.y }, "green")) > 20, "the bottle is at the place");
    });
  }
});

test("coordinates: wrong ones say what is taken beside the field, and right ones are a place", async () => {
  for (const size of [desktop, phone]) {
    await visit(size, async (page) => {
      await openDrop(page);
      await page.locator("#panel summary").click();
      const lat = page.getByLabel("Latitude");
      const lon = page.getByLabel("Longitude");
      await lat.fill("abc");
      await lon.fill("200");
      await page.getByRole("button", { name: "Show this place" }).click();
      assert.equal(await said(page.locator("#drop-lat-error")), "Latitude goes from 90 S to 90 N.");
      assert.equal(await said(page.locator("#drop-lon-error")), "Longitude goes from 180 W to 180 E.");
      assert.equal(await lat.getAttribute("aria-invalid"), "true");
      assert.equal(await lat.getAttribute("aria-describedby"), "drop-lat-error");
      assert.equal(await lon.getAttribute("aria-describedby"), "drop-lon-error");
      assert.equal(await page.evaluate(() => document.activeElement.id), "drop-lat");
      assert.equal(state.previews.length, 0);
      assert.equal(await page.locator("#panel .ask").count(), 1);
      // only the wrong one is marked
      await lat.fill("41,3 N");
      await page.getByRole("button", { name: "Show this place" }).click();
      assert.equal(await page.locator("#drop-lat-error").isVisible(), false);
      assert.equal(await lat.getAttribute("aria-invalid"), null);
      assert.equal(await lat.getAttribute("aria-describedby"), null);
      assert.equal(await page.locator("#drop-lon-error").isVisible(), true);
      assert.equal(state.previews.length, 0);
      await lon.fill("71.6 W");
      await lon.press("Enter");
      await page.locator("#panel .go").waitFor();
      await answered(page);
      assert.deepEqual(state.previews, [[41.3, -71.6]]);
    });
  }
});

test("a place on land says so, marks the nearest one that works, and Use that place takes it", async () => {
  for (const size of [desktop, phone]) {
    await visit(
      size,
      async (page) => {
        await openDrop(page);
        await page.locator("#drop-list").selectOption({ label: "Off Rhode Island" });
        await page.locator("#panel .go").waitFor();
        await answered(page);
        assert.equal(await water(page), `${ON_LAND} It is 3.6 miles to the east.`);
        assert.equal(await page.locator("#panel .go").innerText(), "Use that place");
        assert.equal(await page.locator("#panel .go").isEnabled(), true);
        await page.waitForTimeout(500);
        const at = await page.evaluate(() => {
          const [x, y] = window.drift.chart.toScreen(41.28, -71.62);
          const [x2, y2] = window.drift.chart.toScreen(41.28, -71.55);
          return { x, y, apart: Math.hypot(x2 - x, y2 - y), clear: window.drift.isClear(41.28, -71.62) && window.drift.isClear(41.28, -71.55) };
        });
        // the chart has come closer, so that the cross is not under the ring of the place that works
        assert.ok(at.apart > 40 && at.clear, JSON.stringify(at));
        assert.ok((await near(page, at, "ink", 8)) > 5, "a small cross on the place that does not work");
        await page.locator("#panel .go").click();
        await page.waitForFunction(() => document.querySelector("#panel .go")?.textContent === "Drop it here");
        assert.deepEqual(state.previews.at(-1), [41.28, -71.55]);
        await answered(page);
        assert.equal(await water(page), "The water here is going northeast at 0.9 mph.");
      },
      {
        expect: ["422"],
        before: () =>
          (state.previewHook = ({ lat, lon }, n) =>
            n === 1 ? { status: 422, body: { error: ON_LAND, suggest: { lat, lon: lon + 0.07 } } } : { status: 200, body: { current: { u: 0.3, v: 0.3 }, lat, lon } }),
      },
    );
  }
});

test("a press on the ring of the place that works is Use that place", async () => {
  await visit(
    desktop,
    async (page) => {
      await openDrop(page);
      await pressSea(page);
      await page.waitForFunction(() => document.querySelector("#panel .go")?.textContent === "Use that place");
      await page.waitForTimeout(500);
      const ring = await page.evaluate((p) => {
        const [x, y] = window.drift.chart.toScreen(p.lat, p.lon);
        return { x, y };
      }, state.suggested);
      // the ring is dashed magenta
      assert.ok((await near(page, ring, "magenta", 20)) > 20, "the ring");
      await page.mouse.click(ring.x + 3, ring.y - 3);
      await page.waitForFunction(() => document.querySelector("#panel .go")?.textContent === "Drop it here");
      const last = state.previews.at(-1);
      assert.ok(Math.abs(last[0] - state.suggested.lat) < 1e-4 && Math.abs(last[1] - state.suggested.lon) < 1e-4, JSON.stringify(last));
    },
    {
      expect: ["422"],
      before: () =>
        (state.previewHook = ({ lat, lon }, n) => {
          if (n > 1) return { status: 200, body: { current: { u: 0.3, v: 0 } } };
          state.suggested = { lat: lat - 0.2, lon: lon + 0.3 };
          return { status: 422, body: { error: ON_LAND, suggest: state.suggested } };
        }),
    },
  );
});

test("a place with nothing near it that works has no button to press, and a press elsewhere goes on", async () => {
  await visit(
    desktop,
    async (page) => {
      await openDrop(page);
      await pressSea(page);
      await answered(page);
      assert.equal(await water(page), "That place is on land. There is no place that works nearby.");
      assert.equal(await page.locator("#panel .go").isDisabled(), true);
      await pressSea(page, 60, 40);
      await page.waitForFunction(() => document.querySelector("#panel .go")?.disabled === false);
    },
    {
      expect: ["422"],
      before: () => (state.previewHook = (_, n) => (n === 1 ? { status: 422, body: { error: "That place is on land. There is no place that works nearby." } } : { status: 200, body: { current: { u: 0.1, v: 0 } } })),
    },
  );
});

test("the real land of the made up sea refuses a place on land and suggests a place that works", async () => {
  await visit(
    desktop,
    async (page) => {
      await openDrop(page);
      await page.locator("#panel summary").click();
      await page.getByLabel("Latitude").fill("41.8");
      await page.getByLabel("Longitude").fill("-71.4");
      await page.getByRole("button", { name: "Show this place" }).click();
      await page.locator("#panel .go").waitFor();
      await answered(page);
      assert.match(await water(page), /^That place is on land\. The nearest place that works is marked\. It is [\d.]+ miles to the \w+\.$/);
      assert.equal(await page.locator("#panel .go").innerText(), "Use that place");
    },
    { expect: ["422"] },
  );
});

test("two presses, the first answered last: only the second is ever shown", async () => {
  await visit(
    desktop,
    async (page) => {
      await openDrop(page);
      await pressSea(page);
      await page.waitForTimeout(400);
      await pressSea(page, 120, 60);
      await answered(page);
      assert.equal(await water(page), "The water here is going south at 1.1 mph.");
      assert.equal(state.previews.length, 2);
      await page.waitForTimeout(1800);
      assert.equal(await water(page), "The water here is going south at 1.1 mph.");
      const spot = await there(page);
      assert.ok((await near(page, { x: spot.x, y: spot.y + 48 }, "magenta", 6)) > 10, "the arrow of the second");
    },
    {
      expect: ["ERR_"],
      before: () => (state.previewHook = (_, n) => (n === 1 ? { status: 200, body: { current: { u: 0.5, v: 0 } }, delay: 1500 } : { status: 200, body: { current: { u: 0, v: -0.5 } } })),
    },
  );
});

test("a press on a bottle is a place too, and a double press only zooms", async () => {
  await visit(
    desktop,
    async (page) => {
      await openDrop(page);
      const bottle = await page.evaluate(() => {
        const d = window.drift;
        const f = d.freeInsets();
        const i = d.bottles.items.find((x) => x.bottle.state === "sea" && x.x > f.left + 60 && x.x < d.chart.width - f.right - 60 && x.y > f.top + 60 && x.y < d.chart.height - f.bottom - 60);
        return { x: i.x, y: i.y, lat: i.lat, lon: i.lon };
      });
      await page.mouse.click(bottle.x, bottle.y);
      await page.locator("#panel .go").waitFor();
      assert.equal(await page.evaluate(() => location.hash), "");
      assert.equal(await page.evaluate(() => window.drift.panels.name), "drop");
      assert.ok(Math.abs(state.previews[0][0] - bottle.lat) < 0.5);
      const zoom = await page.evaluate(() => window.drift.chart.view.zoom);
      const count = state.previews.length;
      await page.mouse.dblclick(bottle.x + 40, bottle.y + 40);
      await page.waitForTimeout(900);
      assert.ok((await page.evaluate(() => window.drift.chart.view.zoom)) > zoom + 0.5, "zoomed");
      assert.equal(state.previews.length, count, "no place");
    },
    { before: () => (state.previewHook = flow(0.2, 0)) },
  );
});

test("dragging the chart moves it and is no place", async () => {
  await visit(desktop, async (page) => {
    await openDrop(page);
    const m = await middle(page);
    const before = await page.evaluate(() => ({ ...window.drift.chart.view }));
    await page.mouse.move(m.x, m.y);
    await page.mouse.down();
    await page.mouse.move(m.x + 80, m.y + 20, { steps: 6 });
    await page.mouse.up();
    await page.waitForTimeout(600);
    const after = await page.evaluate(() => ({ ...window.drift.chart.view }));
    assert.notEqual(before.cx, after.cx);
    assert.equal(state.previews.length, 0);
  });
});

test("Escape closes the panel, takes the bottle and the crosshair away, gives the focus back, and bottles open cards again", async () => {
  await visit(desktop, async (page) => {
    await openDrop(page);
    assert.equal(await page.evaluate(() => document.activeElement.id), "panel-title");
    await pressSea(page);
    await answered(page);
    await page.waitForTimeout(300);
    const spot = await there(page);
    assert.ok((await near(page, spot, "green")) > 20);
    await page.keyboard.press("Escape");
    await page.waitForFunction(() => document.querySelector("#panel").hidden);
    assert.equal(await page.evaluate(() => document.activeElement.id), "drop");
    assert.equal(await page.evaluate(() => getComputedStyle(document.querySelector("#chart")).cursor), "grab");
    await page.waitForTimeout(300);
    assert.equal(await near(page, spot, "green"), 0, "the bottle is gone");
    const open = await page.evaluate(() => {
      const d = window.drift;
      const i = d.bottles.items.find((x) => x.bottle.state === "sea" && x.x > 400 && x.x < d.chart.width - 100 && x.y > 100 && x.y < d.chart.height - 100 && document.elementFromPoint(x.x, x.y)?.closest("#chart"));
      return { x: i.x, y: i.y };
    });
    await page.mouse.click(open.x, open.y);
    await page.locator("#panel .log li").first().waitFor();
    assert.match(await page.evaluate(() => location.hash), /^#b\/\d+$/);
  });
});

test("the x closes it too, and the glass that was chosen is there the next time", async () => {
  await visit(
    desktop,
    async (page) => {
      await openDrop(page);
      await pressSea(page);
      await answered(page);
      await page.locator("#panel input[value=amber]").click();
      await page.locator("#panel-close").click();
      assert.equal(await page.locator("#panel").isHidden(), true);
      await openDrop(page);
      await pressSea(page);
      assert.equal(await page.locator("#panel input[value=amber]").isChecked(), true);
      await page.waitForTimeout(300);
      assert.ok((await near(page, await there(page), "amber")) > 20);
    },
    { before: () => (state.previewHook = flow(0, 0)) },
  );
});

test("opening a card or the list while it is open puts it away, and a second press on the button keeps it", async () => {
  await visit(desktop, async (page) => {
    await openDrop(page);
    await pressSea(page);
    await page.locator("#drop").click();
    assert.equal(await page.evaluate(() => document.activeElement.id), "panel-title");
    assert.equal(await page.locator("#panel .go").count(), 1);
    await page.locator("#open-list").click();
    await page.locator("#panel .list").waitFor();
    assert.equal(await page.evaluate(() => getComputedStyle(document.querySelector("#chart")).cursor), "grab");
    const spot = await there(page);
    await page.waitForTimeout(300);
    assert.equal(await near(page, spot, "green"), 0);
  });
});

test("Drop it here sends the place, the glass, and the name; the bottle's card opens with its own first text", async () => {
  for (const size of [desktop, phone]) {
    await visit(
      size,
      async (page) => {
        await openDrop(page);
        await pressSea(page);
        await answered(page);
        await page.locator("#panel input[value=amber]").click();
        await page.getByRole("button", { name: "Another name" }).click();
        const name = await page.locator("#panel .chosen").innerText();
        await page.evaluate(() => {
          window.__said = [];
          const status = document.querySelector("#status");
          new MutationObserver(() => window.__said.push([status.textContent, performance.now()])).observe(status, { childList: true });
        });
        await page.locator("#panel .go").click();
        await page.locator("#panel .log li").first().waitFor();
        assert.equal(state.posts.length, 1);
        assert.deepEqual(state.posts[0], { lat: state.previews[0][0], lon: state.previews[0][1], glass: "amber", name });
        assert.equal(await page.locator("#panel-title").innerText(), name);
        assert.equal(await page.evaluate(() => location.hash), "#b/1003");
        const at = state.sea.now;
        const next = new Date((Math.floor(at / 3600) + 1) * 3600e3).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" }).replace(/\s/g, " ");
        const lead = await said(page.locator("#panel .lead"));
        assert.equal(lead, `It is at sea, 5 miles from Charlestown, Rhode Island. The currents move it once an hour, for the first time at about ${next.replace(/\u202f/g, " ")}. Come back tomorrow and see how far it got.`.replace(/\u202f/g, " "));
        await page.waitForFunction(() => /^In a week it should be about [\d,.]+ (miles|mile) to the \w+\.$/.test(document.querySelector("#panel .week")?.textContent.replace(/\u00a0/g, " ") ?? ""));
        assert.equal(await said(page.locator("#panel .own")), "This browser remembers it. To find it from another device, keep its address.");
        // the lead, the week, the sentence about the address, and then only the credit of the data
        const paragraphs = await page.locator("#panel .card > p").allInnerTexts();
        assert.equal(paragraphs.length, 4, paragraphs.join(" | "));
        assert.match(paragraphs[3], /^Currents by Open-Meteo/);
        assert.equal(await page.getByRole("button", { name: "Copy its address" }).count(), 1);
        assert.equal(await page.locator("#panel .play").isVisible(), false);
        assert.equal(await page.locator("#panel .log li").count(), 1);
        assert.match(await page.locator("#panel .log .what").first().innerText(), /^Dropped /);
        // the browser remembers it
        assert.deepEqual(await page.evaluate(() => JSON.parse(localStorage.getItem("drift-yours")).map((e) => e.id)), [1003]);
        await page.waitForTimeout(1200);
        const told = await page.evaluate(() => window.__said);
        const i = told.findIndex(([text]) => text === `${name} is at sea.`);
        assert.ok(i >= 0, JSON.stringify(told));
        assert.ok(i === told.length - 1 || told[i + 1][1] - told[i][1] > 700, `it stands long enough to be read out: ${JSON.stringify(told)}`);
        // the sea was asked for again, so that the bottle is on the chart
        await page.waitForFunction(() => window.drift.bottles.get(1003) !== null);
        await page.locator("#yours-rows a, #yours-rows button").first().waitFor({ state: "attached" });
        assert.equal(await page.locator("#yours-rows").textContent(), `${name}Has hardly moved yet`);
      },
      {},
    );
  }
});

test("the chart holds the new bottle and its week, no closer than zoom 8, in the free part", async () => {
  for (const size of SIX) {
    await visit(size, async (page) => {
      await openDrop(page);
      await page.locator("#drop-list").selectOption({ label: "The Gulf Stream off Virginia" });
      await page.locator("#panel .go").waitFor();
      await answered(page);
      await page.locator("#panel .go").click();
      await page.locator("#panel .log li").first().waitFor();
      await page.waitForFunction(() => window.drift.bottles.get(1003) !== null);
      await page.waitForFunction(() => /^In a week/.test(document.querySelector("#panel .week")?.textContent ?? ""));
      await page.waitForTimeout(1500);
      const where = await page.evaluate(() => {
        const { chart, freeInsets, plot, bottles } = window.drift;
        const f = freeInsets();
        const b = bottles.get(1003);
        const end = plot.box();
        const points = [[b.lat, b.lon], [end.south, end.west], [end.north, end.east]].map(([la, lo]) => chart.toScreen(la, lo));
        return { zoom: chart.view.zoom, f, w: chart.width, h: chart.height, points };
      });
      assert.ok(where.zoom <= 8.01, `zoom ${where.zoom}`);
      for (const [x, y] of where.points) {
        assert.ok(x > where.f.left && x < where.w - where.f.right && y > where.f.top && y < where.h - where.f.bottom, `${size}: ${JSON.stringify(where)}`);
      }
    }, {});
  }
});

test("a bottle that is dropped without its week yet says it is working it out, and then draws it", async () => {
  await visit(
    desktop,
    async (page) => {
      await openDrop(page);
      await pressSea(page);
      await answered(page);
      await page.locator("#panel .go").click();
      await page.getByText("Working out the week ahead").waitFor();
      await page.waitForFunction(() => /^In a week it should be/.test(document.querySelector("#panel .week")?.textContent ?? ""));
      assert.equal(await page.evaluate(() => window.drift.plot.box() !== null), true);
    },
    { before: () => ((state.noForecast = true), (state.forecastDelay = 1200)) },
  );
});

test("a drop with no place in the answer says only that it is at sea", async () => {
  await visit(
    desktop,
    async (page) => {
      await openDrop(page);
      await pressSea(page);
      await answered(page);
      await page.locator("#panel .go").click();
      await page.locator("#panel .lead").waitFor();
      assert.match(await said(page.locator("#panel .lead")), /^It is at sea\. The currents move it once an hour, for the first time at about \d{1,2}:00 [AP]M\. Come back tomorrow and see how far it got\.$/);
    },
    { before: () => (state.droppedPlace = null) },
  );
});

test("kilometers are used for a visitor who chose them", async () => {
  await visit(
    desktop,
    async (page) => {
      await openDrop(page);
      await pressSea(page);
      await answered(page);
      assert.equal(await water(page), "The water here is going east at 5.8 km/h.");
      await page.locator("#panel .go").click();
      await page.locator("#panel .lead").waitFor();
      assert.match(await said(page.locator("#panel .lead")), /^It is at sea, 8 km from Charlestown, Rhode Island\. /);
      await page.waitForFunction(() => /about [\d,]+ km to the/.test(document.querySelector("#panel .week")?.textContent.replace(/\u00a0/g, " ") ?? ""));
    },
    { before: async (page) => ((state.previewHook = flow(1.6, 0)), page.addInitScript(() => localStorage.setItem("drift-units", "metric"))) },
  );
});

test("when the card of the new bottle is closed, it is a card like any other, and so is a later visit", async () => {
  await visit(desktop, async (page) => {
    await openDrop(page);
    await pressSea(page);
    await answered(page);
    await page.locator("#panel .go").click();
    await page.locator("#panel .log li").first().waitFor();
    await page.locator("#panel-close").click();
    assert.equal(await page.locator("#panel").isHidden(), true);
    assert.equal(await page.evaluate(() => location.hash), "");
    await page.locator("#yours-rows a").first().click();
    await page.locator("#panel .log li").first().waitFor();
    assert.equal(await said(page.locator("#panel .lead")), "It was dropped less than an hour ago and has not moved yet.");
    assert.equal(await said(page.locator("#panel .own")), "You dropped this bottle. Its address is the way back to it, here or on another device.");
    assert.match(await said(page.locator("#panel .card > p").nth(1)), /^It is going \w+ at [\d.]+ mph\./);
  });
});

test("each refusal puts the server's sentence over the button, and what was chosen stays", async () => {
  const refusals = [
    [429, "You can drop 3 bottles a day. Come back tomorrow for more."],
    [503, "The sea is full of bottles for now. Try again later."],
    [422, "That place is less than 3 km from land. There is no place that works nearby.", "That place is less than 1.9 miles from land. There is no place that works nearby."],
    [400, "Choose a glass and a name from the lists."],
  ];
  for (const [status, text, shown = text] of refusals) {
    await visit(
      desktop,
      async (page) => {
        await openDrop(page);
        await pressSea(page);
        await answered(page);
        await page.locator("#panel input[value=blue]").click();
        const name = await page.locator("#panel .chosen").innerText();
        await page.locator("#panel .go").click();
        const alert = page.locator("#panel [role=alert]");
        await alert.waitFor();
        assert.equal(await alert.innerText(), shown);
        assert.equal(await page.locator("#panel .go").innerText(), "Drop it here");
        assert.equal(await page.locator("#panel .go").isEnabled(), true);
        assert.equal(await page.locator("#panel input[value=blue]").isChecked(), true);
        assert.equal(await page.locator("#panel .chosen").innerText(), name);
        assert.equal(await page.evaluate(() => window.drift.panels.name), "drop");
        assert.equal(await page.evaluate(() => location.hash), "");
        // the alert goes with the next try, which works now
        state.dropHook = null;
        await page.locator("#panel .go").click();
        await page.locator("#panel .log li").first().waitFor();
        assert.deepEqual(state.posts.map((p) => [p.glass, p.name]), [["blue", name], ["blue", name]]);
      },
      { expect: [String(status)], before: () => (state.dropHook = () => ({ status, body: { error: text } })) },
    );
  }
});

test("while a drop is sent the button says Dropping it and is not pressed twice", async () => {
  await visit(
    desktop,
    async (page) => {
      await openDrop(page);
      await pressSea(page);
      await answered(page);
      await page.locator("#panel .go").click();
      assert.equal(await page.locator("#panel .go").innerText(), "Dropping it");
      assert.equal(await page.locator("#panel .go").isDisabled(), true);
      await page.locator("#panel .go").click({ force: true, timeout: 500 }).catch(() => {});
      await page.locator("#panel .log li").first().waitFor();
      assert.equal(state.posts.length, 1);
      assert.equal(state.dropped.length, 1);
    },
    { before: () => (state.dropHook = () => ({ delay: 900 })) },
  );
});

test("no answer at all says so, and the next try finds the bottle that was dropped instead of dropping another", async () => {
  await visit(
    desktop,
    async (page) => {
      await openDrop(page);
      await pressSea(page);
      await answered(page);
      const name = await page.locator("#panel .chosen").innerText();
      await page.locator("#panel .go").click();
      await page.getByText("That didn't work. Try again in a moment.").waitFor();
      assert.equal(await page.locator("#panel [role=alert]").innerText(), "That didn't work. Try again in a moment.");
      assert.equal(await page.locator("#panel .go").innerText(), "Drop it here");
      assert.equal(await page.locator("#panel .chosen").innerText(), name);
      state.asked.length = 0;
      losing = false;
      await page.locator("#panel .go").click();
      await page.locator("#panel .log li").first().waitFor();
      assert.equal(state.dropped.length, 1, "no second bottle");
      assert.ok(state.asked.includes("/api/sea"), "the sea was asked");
      assert.equal(await page.evaluate(() => location.hash), "#b/1003");
      assert.equal(await page.locator("#panel-title").innerText(), name);
    },
    { expect: ["ERR_"], before: () => ((losing = true), (state.dropHook = (_, n) => (losing ? { lose: true, keep: n === 1 } : undefined))) },
  );
  await visit(
    desktop,
    async (page) => {
      await openDrop(page);
      await pressSea(page);
      await answered(page);
      await page.locator("#panel .go").click();
      await page.getByText("That didn't work. Try again in a moment.").waitFor();
      losing = false;
      await page.locator("#panel .go").click();
      await page.locator("#panel .log li").first().waitFor();
      assert.ok(state.posts.length >= 2, "the bottle was not there, so it is dropped now");
      assert.equal(state.dropped.length, 1);
    },
    { expect: ["ERR_"], before: () => ((losing = true), (state.dropHook = () => (losing ? { lose: true } : undefined))) },
  );
});

test("with the motion that the visitor likes, the bottle falls in and the real one takes its place", async () => {
  await visit(
    desktop,
    async (page) => {
      await openDrop(page);
      await pressSea(page);
      await answered(page);
      await page.locator("#panel label", { hasText: "Blue" }).click();
      /** How much blue glass is well above the place, where nothing but a falling bottle comes. */
      const above = async () => {
        const at = await there(page);
        return near(page, { x: at.x, y: at.y - 34 }, "blue", 12);
      };
      assert.equal(await above(), 0);
      // the page's clock goes at a twentieth of its speed, so that no machine is too slow to see the fall
      await page.evaluate(() => {
        const [real, from] = [Date.now, Date.now()];
        window.fullSpeed = () => (Date.now = real);
        Date.now = () => from + (real() - from) / 20;
      });
      await page.locator("#panel .go").click();
      for (let tries = 0; (await above()) < 20; tries++) {
        assert.ok(tries < 100, "a bottle of the glass that was chosen comes from above");
        await page.waitForTimeout(50);
      }
      await page.evaluate(() => window.fullSpeed());
      await page.waitForFunction(() => window.drift.bottles.get(1003) !== null, null, { timeout: 8000 });
      await page.locator("#panel .log li").first().waitFor();
      await page.waitForTimeout(1500);
      // nothing is left of the fall: one bottle, with its ring as the card's
      assert.equal(await above(), 0);
      assert.ok((await near(page, await there(page), "blue")) > 20, "the bottle is at its place");
      assert.equal(await page.evaluate(() => window.drift.bottles.selected), 1003);
    },
    { reduced: false },
  );
});

test("with reduced motion the sea is asked for at once, with no fall", async () => {
  await visit(desktop, async (page) => {
    await openDrop(page);
    await pressSea(page);
    await answered(page);
    state.asked.length = 0;
    await page.locator("#panel .go").click();
    await page.waitForFunction(() => window.drift.bottles.get(1003) !== null, null, { timeout: 3000 });
    assert.ok(state.asked.includes("/api/sea"));
  });
});

/** Whether a box is in the window and nothing else is drawn over its middle. */
const shown = (page, selector) =>
  page.evaluate((s) => {
    const node = document.querySelector(s);
    if (!node) return null;
    const r = node.getBoundingClientRect();
    const top = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
    return { x: r.x, y: r.y, w: r.width, h: r.height, on: Boolean(top && node.contains(top)), inside: r.x >= -1 && r.y >= -1 && r.right <= innerWidth + 1 && r.bottom <= innerHeight + 1 };
  }, selector);

test("at six sizes the form shows its button, in the window and over nothing, with a refusal and with a long name", async () => {
  for (const size of SIX) {
    await visit(
      size,
      async (page) => {
        await openDrop(page);
        await page.waitForTimeout(200);
        const prompt = await shown(page, "#panel");
        assert.ok(prompt.inside, `the prompt is in the window at ${size}`);
        if (size[0] < 720) assert.ok(prompt.h <= size[1] * 0.45 + 1, `the sheet leaves the sea at ${size}: ${prompt.h}`);
        for (const selector of ["#panel .ask", "#panel #drop-list", "#panel summary"]) {
          const box = await shown(page, selector);
          assert.ok(box.inside && box.on, `${selector} at ${size}: ${JSON.stringify(box)}`);
        }
        await page.locator("#drop-list").selectOption({ label: "Off Rhode Island" });
        await page.locator("#panel .go").waitFor();
        await answered(page);
        await page.waitForTimeout(400);
        for (const selector of ["#panel .go", "#panel .water", "#panel-close"]) {
          const box = await shown(page, selector);
          assert.ok(box.inside && box.on, `${selector} at ${size}: ${JSON.stringify(box)}`);
        }
        // the rest of the form is reached by scrolling it, above the button
        await page.locator("#panel-body").evaluate((n) => (n.scrollTop = n.scrollHeight));
        for (const selector of ["#panel .go", "#panel fieldset.glass input[value=clear]", "#panel .chosen", "#panel .name button"]) {
          const box = await shown(page, selector);
          assert.ok(box.inside && box.on, `${selector} at ${size}: ${JSON.stringify(box)}`);
        }
        await page.locator("#panel-body").evaluate((n) => (n.scrollTop = 0));
        assert.ok((await shown(page, "#panel")).inside);
        // the glass can be chosen without scrolling, on a small phone too
        const glass = await shown(page, "#panel fieldset.glass input[value=green]");
        const foot = await shown(page, "#panel .foot");
        assert.ok(glass.on && glass.y + glass.h <= foot.y + 1, `the glass at ${size}: ${JSON.stringify([glass, foot])}`);
        // the place is in the free part
        const place = await page.evaluate(() => {
          const d = window.drift;
          const [x, y] = d.chart.toScreen(41.28, -71.62);
          const f = d.freeInsets();
          return { x, y, f, w: d.chart.width, h: d.chart.height, clear: d.isClear(41.28, -71.62) };
        });
        assert.ok(place.clear, `${size}: ${JSON.stringify(place)}`);
        await page.locator("#panel .go").click();
        const alert = page.locator("#panel [role=alert]");
        await alert.waitFor();
        await page.waitForTimeout(300);
        for (const selector of ["#panel .go", "#panel [role=alert]"]) {
          const box = await shown(page, selector);
          assert.ok(box.inside && box.on, `${selector} after a refusal at ${size}: ${JSON.stringify(box)}`);
        }
        // the form scrolls and the button stays, with nothing of the form showing below it
        await page.locator("#panel-body").evaluate((n) => (n.scrollTop = n.scrollHeight / 3));
        const under = await page.evaluate(() => {
          const r = document.querySelector("#panel-body").getBoundingClientRect();
          const at = document.elementFromPoint(r.x + r.width / 2, r.bottom - 2);
          return at?.closest(".foot") ? "" : `${at?.tagName}.${at?.className} ${JSON.stringify(r)} ${JSON.stringify(document.querySelector(".foot").getBoundingClientRect())}`;
        });
        assert.equal(under, "", `the form shows below the button at ${size}`);
        await page.locator("#panel-body").evaluate((n) => (n.scrollTop = n.scrollHeight));
        const last = await shown(page, "#panel .go");
        assert.ok(last.inside && last.on);
        await page.locator("#panel-body").evaluate((n) => (n.scrollTop = 0));
        const first = await shown(page, "#panel .go");
        assert.ok(first.inside && first.on, `the button is in view with the form at the top at ${size}: ${JSON.stringify(first)}`);
      },
      { expect: ["429"], before: () => ((state.previewHook = flow(0.3, 0.1)), (state.dropHook = () => ({ status: 429, body: { error: "You can drop 3 bottles a day. Come back tomorrow for more." } }))) },
    );
  }
});

test("the place stays in the free part when the panel grows over it, from a press near the bottom of a phone", async () => {
  await visit(
    phone,
    async (page) => {
      await openDrop(page);
      const box = await page.locator("#panel").boundingBox();
      // a press just above the sheet that opens with the prompt
      await page.mouse.click(195, box.y - 30);
      await page.locator("#panel .go").waitFor();
      await answered(page);
      await page.waitForTimeout(1000);
      const clear = await page.evaluate(() => {
        const d = window.drift;
        const [, y] = d.chart.toScreen(...window.__place);
        return { y, top: d.panels.rect().top };
      });
      assert.ok(clear.y < clear.top - 28, JSON.stringify(clear));
    },
    {
      before: async (page) => {
        state.previewHook = ({ lat, lon }) => ({ status: 200, body: { current: { u: 0.2, v: 0.1 }, lat, lon } });
        await page.addInitScript(() => {
          window.__place = null;
          const watch = setInterval(() => {
            if (!window.drift) return;
            clearInterval(watch);
            window.drift.chart.on("water", (p) => (window.__place = [Math.round(p.lat * 1e4) / 1e4, Math.round(p.lon * 1e4) / 1e4]));
          }, 20);
        });
      },
    },
  );
});
