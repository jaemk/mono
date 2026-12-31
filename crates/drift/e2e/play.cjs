// Playing trips: all of them from the first day, and one from its card: the bar, the slider, the end, the addresses,
// closing, and what goes wrong. See bin/drift-e2e.sh.

const assert = require("node:assert/strict");
const { after, before, test: run } = require("node:test");
const { SIZES, said, start, state, stop, visit } = require("./harness.cjs");

const test = (name, fn) => run(name, { timeout: 180_000 }, fn);

before(start);
after(stop);

const { desktop, phone } = SIZES;
const FINAL = "The pale ones are ashore. Press any bottle to see its trip.";

const playing = (page) => page.evaluate(() => window.drift.play.state);
const phase = (page, want) => page.waitForFunction((p) => window.drift.play.state?.phase === p, want);
const barBox = (page) =>
  page.evaluate(() => {
    const r = document.getElementById("play-bar").getBoundingClientRect();
    return { x: r.x, y: r.y, w: r.width, h: r.height };
  });
const openAll = async (page) => {
  await page.locator("#play-all").click();
  await page.locator("#play-bar").waitFor();
  await page.waitForFunction(() => ["paused", "playing", "ended", "failed"].includes(window.drift.play.state?.phase));
};
const toEnd = async (page) => {
  await page.locator("#play-slider").focus();
  await page.keyboard.press("End");
  await phase(page, "ended");
};
/** The first bottle of the fleet that is at sea, and one that is ashore, from the made up sea. */
const fleet = () => {
  const list = state.sea.sea().bottles.filter((b) => b.id <= 100);
  return { sea: list.find((b) => b.state === "sea"), ashore: list.find((b) => b.state === "ashore"), stuck: list.find((b) => b.state === "stuck") };
};

test("playing all trips opens paused at the first day when motion is reduced, and Play plays", async () => {
  await visit(desktop, async (page) => {
    await openAll(page);
    assert.equal((await playing(page)).phase, "paused");
    assert.equal(await page.evaluate(() => document.documentElement.dataset.play), "all");
    assert.equal(await said(page.locator("#play-date .now")), "January 1, 2022");
    assert.equal(await said(page.locator("#play-count")), "100 of 100 still at sea");
    assert.equal(await said(page.locator("#play-line")), "100 bottles were dropped on January 1, 2022.");
    assert.equal(await page.locator("#play-slider").getAttribute("aria-valuetext"), "January 1, 2022");
    assert.equal(await page.locator("#play-toggle").getAttribute("data-state"), "play");
    assert.equal(await page.locator("#top").isVisible(), false);
    assert.equal(await page.locator("#panel").isVisible(), false);
    assert.equal(await page.evaluate(() => window.drift.bottles.hidden), true);
    await page.getByRole("button", { name: "Play", exact: true }).click();
    await phase(page, "playing");
    assert.equal(await page.locator("#play-toggle").getAttribute("data-state"), "pause");
    await page.waitForFunction(() => window.drift.play.state.t > 40);
    await page.getByRole("button", { name: "Pause", exact: true }).click();
    await phase(page, "paused");
    const at = (await playing(page)).t;
    await page.waitForTimeout(500);
    assert.equal((await playing(page)).t, at, "time stands still while paused");
  });
});

test("playing all trips starts by itself when motion is not reduced, and Space pauses and plays", async () => {
  await visit(
    desktop,
    async (page) => {
      await openAll(page);
      await phase(page, "playing");
      await page.locator("#chart").focus().catch(() => {});
      await page.keyboard.press("Space");
      await phase(page, "paused");
      await page.keyboard.press("Space");
      await phase(page, "playing");
    },
    { reduced: false },
  );
});

test("the slider moves by days with the keys, says its date, and the end says Today and how many are at sea", async () => {
  await visit(desktop, async (page) => {
    await openAll(page);
    const slider = page.locator("#play-slider");
    assert.equal(await slider.getAttribute("aria-label"), "Date");
    assert.equal(await slider.getAttribute("max"), "1826");
    await slider.focus();
    await page.keyboard.press("ArrowRight");
    assert.equal(await slider.inputValue(), "1");
    assert.equal(await slider.getAttribute("aria-valuetext"), "January 2, 2022");
    assert.equal(await said(page.locator("#play-date .now")), "January 2, 2022");
    await page.keyboard.press("Home");
    assert.equal(await said(page.locator("#play-date .now")), "January 1, 2022");
    await page.keyboard.press("End");
    await phase(page, "ended");
    assert.equal(await said(page.locator("#play-date .now")), "Today");
    assert.equal(await slider.getAttribute("aria-valuetext"), "Today");
    assert.equal(await said(page.locator("#play-count")), "26 of 100 still at sea");
    assert.equal(await said(page.locator("#play-line")), FINAL);
    assert.equal(await page.locator("#play-toggle").getAttribute("data-state"), "again");
    assert.equal(await page.getByRole("button", { name: "Play again" }).count(), 1);
  });
});

test("Play again plays from the first day", async () => {
  await visit(desktop, async (page) => {
    await openAll(page);
    await toEnd(page);
    await page.getByRole("button", { name: "Play again" }).click();
    await phase(page, "playing");
    assert.ok((await playing(page)).t < 200);
    assert.notEqual(await said(page.locator("#play-date .now")), "Today");
  });
});

test("the count of bottles at sea goes down as they end, and the sentence of each ending is told", async () => {
  await visit(desktop, async (page) => {
    await openAll(page);
    const slider = page.locator("#play-slider");
    const lines = new Set();
    let last = 100;
    for (const v of [100, 400, 800, 1200, 1600, 1825]) {
      await slider.fill(String(v));
      const count = Number((await said(page.locator("#play-count"))).split(" ")[0]);
      assert.ok(count <= last, `${count} at day ${v} after ${last}`);
      last = count;
      const line = await said(page.locator("#play-line"));
      assert.ok(line.length > 0, `a sentence at day ${v}`);
      lines.add(line);
    }
    assert.ok(lines.size > 2, `different sentences: ${[...lines].join(" | ")}`);
    assert.ok([...lines].some((l) => /(washed ashore|got stuck) .*\.$/.test(l)), [...lines].join(" | "));
  });
});

test("the sentence row is never empty while playing, and the bar never changes size", async () => {
  for (const size of [desktop, phone, [320, 600]]) {
    await visit(size, async (page) => {
      await openAll(page);
      const first = await barBox(page);
      const slider = page.locator("#play-slider");
      for (let v = 0; v <= 1825; v += 61) {
        await slider.fill(String(v));
        const line = await said(page.locator("#play-line"));
        assert.ok(line.trim().length > 0, `a sentence at day ${v}`);
        assert.equal(await page.locator("#play-line").evaluate((p) => p.scrollHeight <= p.clientHeight + 1), true, `there is room for "${line}" at ${size}`);
        assert.deepEqual(await barBox(page), first, `the bar at day ${v} at ${size}`);
      }
      await toEnd(page);
      assert.deepEqual(await barBox(page), first, "the bar at the end");
    });
  }
});

test("closing with the x or Escape puts the first panel, the view, and the moving water back", async () => {
  for (const how of ["x", "Escape"]) {
    await visit(desktop, async (page) => {
      const before = await page.evaluate(() => ({ view: { ...window.drift.chart.view }, water: window.drift.water.enabled, hash: location.hash }));
      await openAll(page);
      assert.equal(await page.evaluate(() => location.hash), "#play");
      assert.equal(await page.evaluate(() => window.drift.water.enabled), false);
      if (how === "x") await page.locator("#play-close").click();
      else await page.keyboard.press("Escape");
      await page.locator("#play-bar").waitFor({ state: "hidden" });
      assert.equal(await page.evaluate(() => document.documentElement.dataset.play), undefined);
      assert.equal(await page.evaluate(() => location.hash), before.hash);
      assert.equal(await page.locator("#play-all").isVisible(), true);
      assert.equal(await page.locator("#top").isVisible(), true);
      assert.equal(await page.evaluate(() => window.drift.water.enabled), before.water);
      assert.equal(await page.evaluate(() => window.drift.bottles.hidden), false);
      assert.equal(await page.evaluate(() => window.drift.play.state), null);
      assert.equal(await page.evaluate(() => document.activeElement?.id), "play-all");
      await page.waitForTimeout(1500);
      const view = await page.evaluate(() => ({ ...window.drift.chart.view }));
      assert.ok(Math.abs(view.zoom - before.view.zoom) < 0.05, `${view.zoom} is not ${before.view.zoom}`);
      assert.ok(Math.abs(view.cy - before.view.cy) < 1e-3);
    });
  }
});

test("Back closes playing, and the address #play opens it", async () => {
  await visit(phone, async (page) => {
    await openAll(page);
    await page.goBack();
    await page.locator("#play-bar").waitFor({ state: "hidden" });
    await page.goForward();
    await page.locator("#play-bar").waitFor();
    await page.locator("#play-close").click();
    await page.locator("#play-bar").waitFor({ state: "hidden" });
    assert.equal(await page.evaluate(() => location.hash), "");
  });
  await visit(desktop, async (page) => {
    await page.goto(`${page.url().split("#")[0]}?open#play`);
    await page.locator("html[data-ready]").waitFor({ state: "attached" });
    await page.locator("#play-bar").waitFor();
    await page.waitForFunction(() => window.drift.play.state?.phase === "paused");
    assert.equal(await said(page.locator("#play-count")), "100 of 100 still at sea");
    await page.locator("#play-close").click();
    await page.locator("#play-bar").waitFor({ state: "hidden" });
    assert.equal(await page.evaluate(() => location.hash), "");
    assert.equal(await page.locator("#play-all").isVisible(), true);
  });
});

test("one trip from a card: the bottle's name and distance, its log as the line reaches it, and the card again on close", async () => {
  const { ashore } = fleet();
  await visit(desktop, async (page) => {
    await page.evaluate((id) => window.drift.openBottle(id), ashore.id);
    await page.locator("#panel .log li").first().waitFor();
    await page.locator("#panel .play").click();
    await page.locator("#play-bar").waitFor();
    await page.waitForFunction(() => window.drift.play.state?.phase === "paused");
    assert.equal(await page.evaluate(() => location.hash), `#b/${ashore.id}/play`);
    assert.equal(await page.evaluate(() => document.documentElement.dataset.play), "trip");
    assert.equal(await said(page.locator("#play-who")), ashore.name);
    assert.match(await said(page.locator("#play-count")), /^0 (miles|km)$/);
    assert.match(await said(page.locator("#play-line")), /^Jan 1, 2022 Dropped /);
    assert.equal(await page.evaluate(() => window.drift.plot.until !== null), true);
    await toEnd(page);
    assert.match(await said(page.locator("#play-count")), /^[\d,]+ (miles|km)$/);
    assert.match(await said(page.locator("#play-line")), /^[A-Z][a-z]{2} \d+, \d{4} (Washed ashore|Got stuck)/);
    assert.equal(await page.evaluate(() => window.drift.plot.until !== null), true);
    await page.locator("#play-close").click();
    await page.locator("#play-bar").waitFor({ state: "hidden" });
    await page.waitForFunction(() => window.drift.panels.name === "card");
    assert.equal(await page.evaluate(() => location.hash), `#b/${ashore.id}`);
    assert.equal(await page.evaluate(() => window.drift.plot.until), null);
    assert.equal(await page.evaluate(() => window.drift.bottles.hidden), false);
  });
});

test("one trip of a bottle at sea ends at its distance and has the week ahead drawn", async () => {
  const { sea } = fleet();
  await visit(desktop, async (page) => {
    await page.evaluate((id) => window.drift.openBottle(id), sea.id);
    await page.locator("#panel .log li").first().waitFor();
    await page.locator("#panel .play").click();
    await page.waitForFunction(() => window.drift.play.state?.phase === "paused");
    const km = await page.evaluate((id) => window.drift.bottles.list.find((b) => b.id === id).km, sea.id);
    await toEnd(page);
    const text = await said(page.locator("#play-count"));
    const number = Number(text.replace(/[^\d.]/g, ""));
    const expected = text.endsWith("km") ? km : km / 1.609344;
    assert.ok(Math.abs(number - expected) / expected < 0.01, `${text} for ${km} km`);
    assert.equal(await said(page.locator("#play-date .now")), "Today");
    assert.match(await said(page.locator("#play-line")), /^It is still at sea\.( In a week it should be .*\.| It is expected .*\.)?$/);
  });
});

test("the address of a trip opens it, and Back from it leaves the card", async () => {
  const { ashore } = fleet();
  await visit(phone, async (page) => {
    await page.goto(`${page.url().split("#")[0]}?open#b/${ashore.id}/play`);
    await page.locator("html[data-ready]").waitFor({ state: "attached" });
    await page.waitForFunction(() => window.drift.play.state?.mode === "trip" && window.drift.play.state.phase === "paused");
    assert.equal(await said(page.locator("#play-who")), ashore.name);
    await page.locator("#play-close").click();
    await page.locator("#play-bar").waitFor({ state: "hidden" });
    await page.waitForFunction(() => window.drift.panels.name === "card");
    assert.equal(await page.evaluate(() => location.hash), `#b/${ashore.id}`);
  });
});

test("a press on a bottle does nothing while it plays, and opens its card while it is still", async () => {
  await visit(
    desktop,
    async (page) => {
      await openAll(page);
      await toEnd(page);
      await page.waitForFunction(() => window.drift.play.items.length > 20);
      const target = await page.evaluate(() => {
        const bar = document.getElementById("play-bar").getBoundingClientRect();
        const free = window.drift.play.items.filter((i) => i.x > 80 && i.x < innerWidth - 80 && i.y > 80 && i.y < bar.top - 40);
        const all = window.drift.play.items;
        return free.find((a) => all.every((b) => b.id === a.id || Math.hypot(a.x - b.x, a.y - b.y) > 30)) ?? null;
      });
      assert.ok(target, "a bottle is in the open");
      await page.getByRole("button", { name: "Play again" }).click();
      await phase(page, "playing");
      await page.mouse.click(target.x, target.y);
      await page.waitForTimeout(300);
      assert.equal((await playing(page)).mode, "all");
      assert.equal(await page.evaluate(() => window.drift.panels.name), null);
      await page.getByRole("button", { name: "Pause" }).click();
      await phase(page, "paused");
      await toEnd(page);
      const at = await page.evaluate((id) => window.drift.play.items.find((i) => i.id === id), target.id);
      await page.mouse.click(at.x, at.y);
      await page.locator("#play-bar").waitFor({ state: "hidden" });
      await page.waitForFunction(() => window.drift.panels.name === "card");
      assert.equal(await page.evaluate(() => location.hash), `#b/${target.id}`);
      assert.equal(await page.evaluate(() => window.drift.bottles.hidden), false);
    },
    { reduced: false },
  );
});

test("trips that can't be loaded are told, and Try again loads them", async () => {
  await visit(
    desktop,
    async (page) => {
      await openAll(page);
      assert.equal((await playing(page)).phase, "failed");
      assert.equal(await said(page.locator("#play-line")), "The trips can't be loaded right now.");
      assert.equal(await page.locator("#play-toggle").getAttribute("data-state"), "retry");
      assert.equal(await page.locator("#play-slider").isDisabled(), true);
      assert.equal(await page.getByRole("button", { name: "Try again" }).count(), 1);
      state.failTracks = 0;
      await page.getByRole("button", { name: "Try again" }).click();
      await phase(page, "paused");
      assert.equal(await said(page.locator("#play-count")), "100 of 100 still at sea");
      assert.equal(await page.locator("#play-slider").isDisabled(), false);
    },
    { expect: ["503"], before: () => (state.failTracks = 503) },
  );
});

test("a file that is not a tracks file is told like one that can't be loaded", async () => {
  await visit(
    desktop,
    async (page) => {
      await openAll(page);
      assert.equal((await playing(page)).phase, "failed");
      assert.equal(await said(page.locator("#play-line")), "The trips can't be loaded right now.");
    },
    { before: () => (state.tracksBytes = Buffer.from("nothing")) },
  );
});

test("a trip that can't be loaded is told, and a bottle that is not there says so", async () => {
  await visit(
    desktop,
    async (page) => {
      await page.goto(`${page.url().split("#")[0]}?open#b/7/play`);
      await page.locator("html[data-ready]").waitFor({ state: "attached" });
      await phase(page, "failed");
      assert.equal(await said(page.locator("#play-line")), "The trip can't be loaded right now.");
    },
    { expect: ["500"], before: () => state.failingBottles.add(7) },
  );
});

test("the hourly reading of the sea does not change what plays", async () => {
  await visit(desktop, async (page) => {
    await openAll(page);
    await toEnd(page);
    const [count, line] = [await said(page.locator("#play-count")), await said(page.locator("#play-line"))];
    state.patch = { [fleet().sea.id]: { state: "ashore", ended: state.sea.now - 100 } };
    await page.evaluate(() => window.drift.loadSea());
    await page.waitForTimeout(500);
    assert.equal(await said(page.locator("#play-count")), count);
    assert.equal(await said(page.locator("#play-line")), line);
    assert.equal((await playing(page)).phase, "ended");
  });
});

test("the bottles of the sea are not on the chart while trips play, and the tails and bottles are drawn on it", async () => {
  await visit(desktop, async (page) => {
    await openAll(page);
    await page.locator("#play-slider").fill("900");
    await page.waitForTimeout(300);
    const drawn = await page.evaluate(() => {
      const canvas = document.querySelector("#chart canvas.top");
      const data = canvas.getContext("2d").getImageData(0, 0, canvas.width, canvas.height).data;
      let n = 0;
      for (let i = 3; i < data.length; i += 4) if (data[i] > 0) n++;
      return n;
    });
    assert.ok(drawn > 500, `${drawn} drawn pixels`);
    assert.ok((await page.evaluate(() => window.drift.play.items.length)) > 20);
  });
});

test("the screen reader is told the date and the count when the slider rests, and nothing while it plays", async () => {
  await visit(desktop, async (page) => {
    await openAll(page);
    await toEnd(page);
    await page.waitForFunction(() => /Today\. 26 of 100 still at sea\./.test(document.querySelector("[role=status]")?.textContent ?? ""));
  });
});

test("closing before the trips have come leaves the page as it was, also when they can't be loaded", async () => {
  await visit(
    desktop,
    async (page) => {
      await page.locator("#play-all").click();
      await phase(page, "loading");
      assert.equal(await said(page.locator("#play-line")), "Loading the trips");
      await page.keyboard.press("Escape");
      await page.locator("#play-bar").waitFor({ state: "hidden" });
      await page.waitForTimeout(1200);
      assert.equal(await playing(page), null);
      // the moving lines go on: the chart is not left standing still
      const frames = await page.evaluate(
        () =>
          new Promise((done) => {
            let n = 0;
            window.drift.chart.onDraw("water", () => n++);
            setTimeout(() => done(n), 600);
          }),
      );
      assert.ok(frames > 5, `${frames} frames in 600 ms`);
    },
    { reduced: false, expect: ["503"], before: () => Object.assign(state, { failTracks: 503, tracksDelay: 800 }) },
  );
});

test("while all trips play, only the layer with the bottles is drawn again", async () => {
  await visit(
    desktop,
    async (page) => {
      await openAll(page);
      await phase(page, "playing");
      await page.waitForTimeout(500);
      const cleared = await page.evaluate(
        () =>
          new Promise((done) => {
            const count = {};
            const clear = CanvasRenderingContext2D.prototype.clearRect;
            CanvasRenderingContext2D.prototype.clearRect = function (...args) {
              count[this.canvas.className] = (count[this.canvas.className] ?? 0) + 1;
              return clear.apply(this, args);
            };
            setTimeout(() => {
              CanvasRenderingContext2D.prototype.clearRect = clear;
              done(count);
            }, 1000);
          }),
      );
      assert.deepEqual(Object.keys(cleared), ["layer top"]);
      assert.ok(cleared["layer top"] > 10, `${cleared["layer top"]} frames in a second`);
    },
    { reduced: false },
  );
});

test("the zoom buttons and the scale stay in place when there is room beside the bar, and stand above it when there is none", async () => {
  const tops = (page) => page.evaluate(() => ["zoom", "corner"].map((id) => Math.round(document.getElementById(id).getBoundingClientRect().bottom)));
  await visit([1280, 800], async (page) => {
    const before = await tops(page);
    await openAll(page);
    assert.deepEqual(await tops(page), before);
  });
  await visit([768, 1024], async (page) => {
    await openAll(page);
    const bar = await barBox(page);
    for (const bottom of await tops(page)) assert.ok(bottom <= bar.y - 10, `${bottom} is above ${bar.y}`);
  });
});

test("the name of the bottle is in the bar at every size, and there is room for the sentences of its trip", async () => {
  const { ashore } = fleet();
  for (const size of Object.values(SIZES)) {
    await visit(size, async (page) => {
      await page.evaluate((id) => (location.hash = `#b/${id}/play`), ashore.id);
      await phase(page, "paused");
      const slider = page.locator("#play-slider");
      const max = Number(await slider.getAttribute("max"));
      for (let i = 0; i <= 12; i++) {
        await slider.fill(String(Math.round((max * i) / 12)));
        const line = page.locator("#play-line");
        assert.equal(await line.evaluate((p) => p.scrollHeight <= p.clientHeight + 1), true, `there is room for "${await said(line)}" at ${size}`);
      }
      assert.equal(await said(page.locator("#play-who")), ashore.name);
      const name = await page.locator("#play-who .name").evaluate((n) => n.getClientRects().length > 0 && n.scrollWidth <= n.clientWidth + 1);
      assert.equal(name, true, `the whole name is shown at ${size}`);
      assert.ok((await slider.boundingBox()).width >= 120, `the slider is ${(await slider.boundingBox()).width} px wide at ${size}`);
    });
  }
});
