// Uses the page in a browser. See bin/fireflies-e2e.sh. The world is stepped by hand (`?manual`)
// with a fixed seed, date, and time, so every run sees the same fireflies.

const assert = require("node:assert/strict");
const { readFile } = require("node:fs/promises");
const { createServer } = require("node:http");
const { extname, join } = require("node:path");
const { after, before, test } = require("node:test");
const { chromium } = require("playwright-core");

const WEB = join(__dirname, "../../../../static/fireflies");
const TYPES = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".woff2": "font/woff2" };
const OUT = process.env.SHOTS || join(__dirname, "../../../../local/shots");
const JUNE = "manual&seed=1&now=2026-06-28T12:00:00";
const DESKTOP = { width: 1280, height: 800 };
const PHONE = { width: 390, height: 844 };
const SIDEWAYS = { width: 844, height: 390 };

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
  browser = await chromium.launch({ executablePath: process.env.CHROME || undefined });
});

after(async () => {
  await browser?.close();
  server?.close();
});

/** Opens the page at `query` and hands it to `use`. The test fails when the console said anything bad. */
async function visit(query, use, { viewport = DESKTOP, touch = false, reduced = false, routes, scale = 1 } = {}) {
  const context = await browser.newContext({
    viewport,
    deviceScaleFactor: scale,
    hasTouch: touch,
    isMobile: touch,
    reducedMotion: reduced ? "reduce" : "no-preference",
  });
  const page = await context.newPage();
  const bad = [];
  page.on("console", (message) => {
    if (message.type() === "error" || message.type() === "warning") bad.push(message.text());
  });
  page.on("pageerror", (error) => bad.push(error.message));
  if (routes) await routes(page);
  await page.goto(`${base}?${query}`);
  await page.waitForFunction(() => window.fireflies);
  await page.evaluate(() => document.fonts.ready);
  try {
    await use(page);
  } finally {
    await context.close();
  }
  assert.deepEqual(bad, [], "nothing in the console");
}

const shot = async (page, name) => {
  await page.evaluate(() => window.fireflies.draw());
  await page.screenshot({ path: join(OUT, `${name}.png`) });
};
const text = (page, selector) => page.locator(selector).innerText();
const step = (page, seconds) => page.evaluate((s) => window.fireflies.advance(s), seconds);

/** Steps until a firefly that is on the screen and free has its light on; returns where it is. */
const findLit = (page, kind) =>
  page.evaluate(async (kind) => {
    const { project } = await import("./camera.js");
    const f = window.fireflies;
    const w = f.world;
    for (let i = 0; i < 6000; i++) {
      for (const m of w.males.values()) {
        if (kind && m.kind.id !== kind) continue;
        if (m.state !== "free" || !m.cycle || !w.visible(m) || m.light(w.time) < 0.6) continue;
        const p = project(w.cam, m.x, m.d, m.h);
        if (p.x > 30 && p.x < w.cam.w - 30 && p.y > 80 && p.y < w.cam.safeBottom - 40) {
          return { id: m.id, x: p.x, y: p.y, kind: m.kind.id };
        }
      }
      f.advance(0.05);
    }
    return null;
  }, kind);

/** Steps to the moment at which a female's answer belongs to the followed male. */
const toAnswerTime = (page) =>
  page.evaluate(async () => {
    const { answerWindow } = await import("./answer.js");
    const f = window.fireflies;
    const w = f.world;
    for (let i = 0; i < 4000; i++) {
      const m = w.male;
      const win = answerWindow(m.kind, w.evening.tempF, m.flashEnd);
      if (m.cycle && m.state !== "leaving" && win.center > w.time + 0.01) {
        f.advance(win.center - w.time);
        return true;
      }
      f.advance(0.05);
    }
    return false;
  });

const heldFor = (page) =>
  page.evaluate(async () => {
    const { answerOf } = await import("./species.js");
    const w = window.fireflies.world;
    return Math.min(1, answerOf(w.male.kind, w.evening.tempF).dur);
  });

async function followOne(page, kind) {
  const lit = await findLit(page, kind);
  assert.ok(lit, "a firefly is lit");
  await page.mouse.click(lit.x, lit.y);
  assert.equal(await page.evaluate(() => window.fireflies.world.followed), lit.id);
  return lit;
}

const otherKind = (page) =>
  page.evaluate(() => {
    const w = window.fireflies.world;
    return w.flying().find((k) => k !== w.male.kind).id;
  });

/** Answers each flash at the right moment with the space bar, until he has landed. */
async function callUntilLanded(page) {
  for (let i = 0; i < 6; i++) {
    const state = await page.evaluate(() => window.fireflies.world.male.state);
    if (state === "landing" || state === "landed") break;
    await answerWithSpace(page);
  }
  await step(page, 12);
  await page.waitForFunction(() => document.getElementById("line").textContent.startsWith("He landed"));
}

/** One answer with the space bar. */
async function answerWithSpace(page) {
  assert.ok(await toAnswerTime(page), "the time of the answer comes");
  const hold = await heldFor(page);
  await page.keyboard.down("Space");
  await step(page, hold);
  await page.keyboard.up("Space");
}

test("it opens on a June evening and says what to do", async () => {
  await visit(JUNE, async (page) => {
    assert.equal(await page.title(), "Fireflies");
    assert.equal(await text(page, "#evening-text"), "June 28, 72 F\n15 minutes after sunset");
    assert.equal(await text(page, "#line"), "Each kind of firefly has its own flash. Press a light to follow that firefly.");
    assert.equal(await page.locator("#strip-wrap").isVisible(), false);
    assert.equal(await page.locator("#choices").isVisible(), false);
    const painted = await page.evaluate(() => {
      const c = document.getElementById("meadow");
      const data = c.getContext("2d").getImageData(0, 0, c.width, c.height).data;
      const colors = new Set();
      for (let i = 0; i < data.length; i += 4 * 997) colors.add(`${data[i]},${data[i + 1]},${data[i + 2]}`);
      return colors.size;
    });
    assert.ok(painted > 20, "the meadow is drawn");
    await step(page, 3);
    await shot(page, "desktop-opening");
  });
});

test("it follows a firefly, names it wrongly and rightly, and calls it over with the space bar", async () => {
  await visit(JUNE, async (page) => {
    const lit = await followOne(page);
    assert.equal(await text(page, "#line"), "Watch a few of his flashes. Which kind is he?");
    assert.equal(await page.locator("#strip").isVisible(), true);
    const kinds = await page.locator(".choice[data-kind]").evaluateAll((list) => list.map((b) => b.dataset.kind));
    assert.ok(kinds.includes(lit.kind) && kinds.length >= 2, "the kinds of the evening are the choices");
    await step(page, 4);
    await shot(page, "desktop-followed");
    const wrong = await otherKind(page);
    await page.locator(`.choice[data-kind="${wrong}"]`).click();
    assert.match(await text(page, "#line"), /This one.* Which kind is he\?$/, "a wrong choice says what is different, and asks again");
    assert.equal(await page.locator("#answer").isVisible(), false);
    await page.locator(`.choice[data-kind="${lit.kind}"]`).click();
    assert.match(await text(page, "#line"), /^Yes, an? /);
    assert.match(await text(page, "#result"), /^Now answer him\. .*Hold "Answer" for /);
    assert.equal(await page.locator("#answer").isVisible(), true);
    // too early: right after his flash
    await step(page, 0.2);
    await page.keyboard.down("Space");
    await step(page, 0.3);
    await page.keyboard.up("Space");
    // after the first press the long text is gone and the line says what to do
    assert.equal(await text(page, "#line"), "Now answer him.");
    assert.equal(await page.locator("#result").isVisible(), false);
    // the right time, with the space bar
    await answerWithSpace(page);
    assert.match(await text(page, "#feedback"), /He saw it and is coming closer/);
    await shot(page, "desktop-answer");
    await callUntilLanded(page);
    assert.match(await text(page, "#line"), /^He landed next to your light\./);
    assert.equal(await page.locator("text=Keep this picture").isVisible(), true);
    await step(page, 2);
    await shot(page, "desktop-landed");
  });
});

/** The mean brightness of the pixels of the canvas in a box of `size` pixels around a point. */
const brightnessAt = (page, x, y, size = 6) =>
  page.evaluate(
    ({ x, y, size }) => {
      const c = document.getElementById("meadow");
      const k = c.width / c.clientWidth;
      const sx = Math.round((x - size) * k);
      const sy = Math.round((y - size) * k);
      const sw = Math.round(2 * size * k);
      const copy = document.createElement("canvas");
      copy.width = sw;
      copy.height = sw;
      const cc = copy.getContext("2d", { willReadFrequently: true });
      cc.drawImage(c, sx, sy, sw, sw, 0, 0, sw, sw);
      const data = cc.getImageData(0, 0, sw, sw).data;
      let sum = 0;
      for (let i = 0; i < data.length; i += 4) sum += data[i] + data[i + 1] + data[i + 2];
      return sum / (data.length / 4) / 3;
    },
    { x, y, size },
  );

test("when he lands the flashes since the first answer are drawn once more in the meadow, and kept", async () => {
  await visit(JUNE, async (page) => {
    const lit = await followOne(page);
    await page.locator(`.choice[data-kind="${lit.kind}"]`).click();
    await callUntilLanded(page);
    await step(page, 3);
    const found = await page.evaluate(async () => {
      const { project } = await import("./camera.js");
      const w = window.fireflies.world;
      window.fireflies.draw();
      const spots = w.picture.samples.filter((s) => s.b > 0.1).map((s) => project(w.cam, s.x, s.d, s.h));
      const top = Math.max(...w.picture.samples.map((s) => s.b));
      return { total: w.picture.samples.length, top, answers: w.picture.answers, spots, safeTop: w.cam.safeTop, safeBottom: w.cam.safeBottom, h: w.cam.h };
    });
    assert.ok(found.spots.length > 5,`the flashes are in the picture: ${JSON.stringify(found).slice(0, 300)}`);
    assert.ok(found.answers >= 4);
    // the picture is on the screen, above the tray and under the header
    const inside = found.spots.filter((p) => p.y > found.safeTop && p.y < found.safeBottom && p.x > 0 && p.x < 1280);
    assert.ok(inside.length >= found.spots.length * 0.9, "the picture is on the screen, between the header and the tray");
    const shown = found.spots.filter((p, i) => i % 5 === 0 && p.y > found.safeTop && p.y < found.safeBottom);
    let bright = 0;
    for (const p of shown) if ((await brightnessAt(page, p.x, p.y, 3)) > 45) bright++;
    assert.ok(bright >= shown.length * 0.6, `${bright} of ${shown.length} places of the flashes are lit`);
    // it stays while he is there, and goes when the visitor follows another one
    const stays = await page.evaluate(() => window.fireflies.world.picture !== null);
    assert.equal(stays, true);
    await page.locator("text=Follow another one").click();
    assert.equal(await page.evaluate(() => window.fireflies.world.picture), null);
    await shot(page, "desktop-picture");
  });
});

test("an answer at the wrong time says how far off it was", async () => {
  await visit(JUNE, async (page) => {
    await followOne(page);
    await page.locator(`.choice[data-kind="${await page.evaluate(() => window.fireflies.world.male.kind.id)}"]`).click();
    assert.ok(await toAnswerTime(page));
    await step(page, 1.2);
    await page.keyboard.down("Space");
    await page.keyboard.up("Space");
    assert.match(await text(page, "#feedback"), /^Too late, by \d+(\.\d)? seconds?\./);
  });
});

test("it calls a firefly over by touch", async () => {
  await visit(
    JUNE,
    async (page) => {
      const lit = await findLit(page);
      assert.ok(lit);
      const session = await page.context().newCDPSession(page);
      const touch = (type, x, y) =>
        session.send("Input.dispatchTouchEvent", { type, touchPoints: type === "touchEnd" ? [] : [{ x, y }] });
      await touch("touchStart", lit.x, lit.y);
      await touch("touchEnd", lit.x, lit.y);
      assert.equal(await page.evaluate(() => window.fireflies.world.followed), lit.id);
      await page.locator(`.choice[data-kind="${lit.kind}"]`).tap();
      assert.equal(await page.evaluate(() => window.fireflies.follow.named), true, "a tap names him");
      assert.ok(await toAnswerTime(page));
      const hold = await heldFor(page);
      // a place on the grass where no light is near, so that the touch calls and does not pick
      const free = await page.evaluate(async () => {
        const { project } = await import("./camera.js");
        const w = window.fireflies.world;
        const lights = [...w.males.values()].map((m) => project(w.cam, m.x, m.d, m.h));
        let best = { x: 20, y: 300, away: 0 };
        for (let x = 20; x < w.cam.w; x += 40) {
          const y = w.cam.safeBottom - 120;
          const away = Math.min(...lights.map((p) => Math.hypot(p.x - x, p.y - y)));
          if (away > best.away) best = { x, y, away };
        }
        return best;
      });
      assert.ok(free.away > 60);
      await touch("touchStart", free.x, free.y);
      await page.waitForFunction(() => window.fireflies.world.light.on);
      await step(page, hold);
      await touch("touchEnd", free.x, free.y);
      const state = await page.evaluate(() => JSON.stringify({ named: window.fireflies.follow.named, result: document.getElementById("result").textContent }));
      assert.match(await text(page, "#feedback"), /He saw it and is coming closer/, state);
      assert.equal(await page.evaluate(() => window.fireflies.world.followed), lit.id);
    },
    { viewport: PHONE, touch: true },
  );
});

test("the Answer button lights the light while it is held", async () => {
  await visit(JUNE, async (page) => {
    const lit = await followOne(page);
    await page.locator(`.choice[data-kind="${lit.kind}"]`).click();
    assert.ok(await toAnswerTime(page));
    const box = await page.locator("#answer").boundingBox();
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    assert.equal(await page.evaluate(() => window.fireflies.world.light.on), true);
    await page.mouse.up();
    assert.equal(await page.evaluate(() => window.fireflies.world.light.on), false);
    assert.match(await text(page, "#feedback"), /He saw it|Too/);
  });
});

test("the firefly that is followed is never under the header or the tray, at four sizes", async () => {
  for (const [name, viewport, touch] of [
    ["desktop", DESKTOP, false],
    ["phone", PHONE, true],
    ["narrow", { width: 320, height: 600 }, true],
    ["sideways", SIDEWAYS, true],
  ]) {
    await visit(
      JUNE,
      async (page) => {
        const lit = await followOne(page, "pyralis");
        await page.locator(`.choice[data-kind="${lit.kind}"]`).click();
        for (let i = 0; i < 8; i++) {
          await step(page, 0.5);
          const at = await page.evaluate(async () => {
            const { project } = await import("./camera.js");
            const w = window.fireflies.world;
            const m = w.male;
            const p = project(w.cam, m.x, m.d, m.h);
            const l = project(w.cam, w.light.x, w.light.d, w.light.h);
            return { x: p.x, y: p.y, lightY: l.y, top: w.cam.safeTop, bottom: w.cam.safeBottom, w: w.cam.w };
          });
          assert.ok(at.y > at.top && at.y < at.bottom, `${name}: he is at ${at.y}, between ${at.top} and ${at.bottom}`);
          assert.ok(at.x > 0 && at.x < at.w, `${name}: he is at ${at.x} of ${at.w}`);
          assert.ok(at.lightY < at.bottom, `${name}: the light is at ${at.lightY}, above ${at.bottom}`);
        }
      },
      { viewport, touch },
    );
  }
});

/** Steps to the first ring, which says where to press, and takes a picture of it. */
async function ringShot(page, name) {
  const found = await page.evaluate(() => {
    const w = window.fireflies.world;
    for (let i = 0; i < 400 && !(w.hint && w.hint.until > w.time); i++) window.fireflies.advance(0.05);
    return w.hint !== null;
  });
  assert.ok(found, "a ring comes");
  await shot(page, name);
}

test("the first ring points at a flash, until one is followed", async () => {
  await visit(JUNE, async (page) => {
    await ringShot(page, "desktop-first-ring");
    await followOne(page);
    await page.evaluate(() => {
      window.fireflies.world.hint = null;
    });
    await step(page, 30);
    assert.equal(await page.evaluate(() => window.fireflies.world.hint), null);
  });
});

test("it changes the date and the temperature", async () => {
  await visit(JUNE, async (page) => {
    await page.locator("#evening").click();
    await page.locator("#temp").fill("55");
    assert.equal(await text(page, "#evening-text"), "June 28, 55 F\n15 minutes after sunset");
    assert.equal(await text(page, "#temp-out"), "55 F");
    await page.locator("#temp").fill("49");
    assert.equal(await text(page, "#line"), "Fireflies stay in the grass below 50 F.");
    assert.equal(await page.evaluate(() => window.fireflies.world.onScreenMales().length), 0);
    await page.locator("text=Make it warmer").click();
    assert.ok((await page.evaluate(() => window.fireflies.world.evening.tempF)) >= 50);
    await page.locator("#day").fill("355");
    assert.match(await text(page, "#evening-text"), /^December 21, 32 F\n/);
    assert.match(await text(page, "#line"), /^None fly on this date\./);
    assert.equal(await page.evaluate(() => window.fireflies.world.males.size), 0);
    assert.equal(await page.evaluate(() => window.fireflies.scene.winter), true, "snow when it is usually freezing");
    await page.locator("#day").fill("180");
    assert.equal(await page.evaluate(() => window.fireflies.world.evening.tempF), 72, "back into the season it is 72 F");
    await page.locator("#day").fill("355");
    assert.match(await text(page, "#flying"), /^None fly on this date/);
    await page.locator("#day").fill("180");
    assert.match(await text(page, "#flying"), /^Flying on June \d+: .*big dipper/i);
    await page.locator("#day").fill("355");
    await page.locator("text=Show me June").click();
    assert.equal(await page.evaluate(() => window.fireflies.scene.winter), false);
    assert.equal(await text(page, "#evening-text"), "June 28, 72 F\n15 minutes after sunset");
    await page.locator("#minutes").fill("-15");
    assert.match(await text(page, "#minutes-out"), /^15 minutes before sunset$/);
    await shot(page, "desktop-settings");
    await page.locator("#minutes").fill("-20");
    assert.match(await text(page, "#line"), /^None fly at this hour\. The .* start in \d+ minutes\.$/);
    await page.locator("text=Go there").click();
    assert.ok((await page.evaluate(() => window.fireflies.world.evening.minutes)) > -20, "Go there moves on");
    await page.locator("#minutes").fill("20");
    await page.locator("#later").click();
    assert.ok((await page.evaluate(() => window.fireflies.world.evening.minutes)) > 20, "Later moves on");
  });
});

const TIDEPOOL = (air, sky) => async (page) => {
  await page.route("**/tidepool/api/inputs*", (route) =>
    route.fulfill({
      contentType: "application/json",
      body: JSON.stringify({ readings: [{ air, sky, weatherAt: 1, from: 0 }] }),
    }),
  );
};

for (const [label, viewport] of [
  ["desktop", DESKTOP],
  ["phone", PHONE],
]) {
  test(`tonight in July takes the air from tidepool, ${label}`, async () => {
    await visit(
      "manual&seed=1&now=2026-07-15T21:00:00",
      async (page) => {
        await page.locator("#evening").click();
        await page.locator("#tonight").click();
        await page.waitForFunction(() => /^Tonight:/.test(document.getElementById("tonight-note").textContent));
        assert.equal(await text(page, "#tonight-note"), "Tonight: 70 F and partly cloudy at Westerly airport, from tidepool.");
        assert.equal(await text(page, "#evening-text"), "July 15, 70 F\n15 minutes after sunset");
        await shot(page, `${label}-tonight-july`);
      },
      { viewport, routes: TIDEPOOL(211, "Partly cloudy") },
    );
  });

  test(`tonight in December is an empty meadow with snow, ${label}`, async () => {
    await visit(
      "manual&seed=1&now=2026-12-30T21:00:00",
      async (page) => {
        await page.locator("#evening").click();
        await page.locator("#tonight").click();
        await page.waitForFunction(() => /^December 30, /.test(document.getElementById("evening-text").textContent));
        await page.keyboard.press("Escape");
        const line = await text(page, "#line");
        assert.match(line, /^Tonight there are none\. It is 25 F in Westerly, and the fireflies are larvae now, in the soil and under bark\./);
        assert.equal(await page.evaluate(() => window.fireflies.world.males.size), 0);
        assert.equal(await page.locator("text=Show me June").isVisible(), true);
        await step(page, 1);
        await shot(page, `${label}-tonight-december`);
      },
      { viewport, routes: TIDEPOOL(-39, "Snow") },
    );
  });
}

test("tonight with no reading from tidepool uses the usual temperature", async () => {
  await visit(
    "manual&seed=1&now=2026-07-15T21:00:00",
    async (page) => {
      await page.locator("#evening").click();
      await page.locator("#tonight").click();
      await page.waitForFunction(() => /^No answer/.test(document.getElementById("tonight-note").textContent));
      assert.equal(await text(page, "#tonight-note"), "No answer from tidepool, so this is the usual 70 F for July.");
    },
    { routes: (page) => page.route("**/tidepool/api/inputs*", (route) => route.fulfill({ contentType: "application/json", body: '{"readings":[]}' })) },
  );
});

test("tonight is the day when it is pressed, not when the page was opened", async () => {
  await visit(
    "manual&seed=1",
    async (page) => {
      await page.evaluate((day) => (window.wall += day), 86_400_000);
      await page.locator("#evening").click();
      await page.locator("#tonight").click();
      await page.waitForFunction(() => /^No answer/.test(document.getElementById("tonight-note").textContent));
      assert.equal(await text(page, "#evening-text"), "July 16, 70 F\n15 minutes after sunset");
    },
    {
      routes: async (page) => {
        // 9 pm on July 15 in Rhode Island
        await page.addInitScript((ms) => {
          window.wall = ms;
          Date.now = () => window.wall;
        }, Date.parse("2026-07-16T01:00:00Z"));
        await page.route("**/tidepool/api/inputs*", (route) => route.fulfill({ contentType: "application/json", body: '{"readings":[]}' }));
      },
    },
  );
});

test("the field notes keep what was done, and the storage can fail", async () => {
  await visit(JUNE, async (page) => {
    const lit = await followOne(page);
    await page.locator(`.choice[data-kind="${lit.kind}"]`).click();
    await page.locator("#notes-open").click();
    assert.equal(await page.locator("#notes").isVisible(), true);
    assert.equal(await page.locator(".kind").count(), 6);
    assert.match(await text(page, ".kind:first-of-type"), /Big dipper/);
    assert.match(await text(page, "#notes"), /What helps them/);
    assert.match(await text(page, "#notes"), /A flashlight disturbs them/);
    assert.equal(await page.locator(".kind .marks", { hasText: "Seen and named" }).count(), 1);
    assert.equal(await page.locator(".kind .marks", { hasText: "Called over" }).count(), 0, "not called over before he lands");
    await shot(page, "desktop-notes");
    await page.keyboard.press("Escape");
    assert.equal(await page.locator("#notes").isVisible(), false);
    const kept = await page.evaluate(() => JSON.parse(localStorage.getItem("fireflies.notes")).kinds);
    assert.equal(kept[lit.kind].named, true);
  });
  await visit(JUNE, async (page) => {
    await followOne(page);
  }, {
    routes: (page) =>
      page.addInitScript(() => {
        Object.defineProperty(window, "localStorage", { get: () => ({ getItem: () => { throw new Error("off"); }, setItem: () => { throw new Error("off"); } }) });
      }),
  });
});

test("it works by keyboard: the kinds that fly are reached by Tab", async () => {
  await visit(JUNE, async (page) => {
    for (let i = 0; i < 4; i++) await page.keyboard.press("Tab");
    const focused = await page.evaluate(() => document.activeElement.textContent);
    assert.match(focused, /Follow an? /);
    await page.evaluate(() => window.fireflies.advance(2));
    await page.keyboard.down("ArrowRight");
    await page.evaluate(() => window.fireflies.advance(0.5));
    await page.keyboard.up("ArrowRight");
    assert.ok((await page.evaluate(() => window.fireflies.world.cam.x)) !== 0, "the arrow keys move the view");
  });
});

for (const [label, viewport, touch] of [
  ["phone", PHONE, true],
  ["sideways", SIDEWAYS, true],
  ["narrow", { width: 320, height: 600 }, true],
]) {
  test(`it fits a screen of ${viewport.width} by ${viewport.height}`, async () => {
    await visit(
      JUNE,
      async (page) => {
        const fits = () =>
          page.evaluate(() => {
            const out = [];
            for (const id of ["tray", "top", "settings"]) {
              const e = document.getElementById(id);
              if (e.hidden) continue;
              const r = e.getBoundingClientRect();
              if (r.left < -1 || r.right > innerWidth + 1 || r.top < -1 || r.bottom > innerHeight + 1) out.push([id, r.left, r.top, r.right, r.bottom]);
            }
            if (document.documentElement.scrollWidth > innerWidth) out.push(["page is wider"]);
            return out;
          });
        assert.deepEqual(await fits(), []);
        await shot(page, `${label}-opening`);
        await ringShot(page, `${label}-first-ring`);
        const lit = await followOne(page);
        await step(page, 3);
        assert.deepEqual(await fits(), []);
        await shot(page, `${label}-followed`);
        await page.locator(`.choice[data-kind="${lit.kind}"]`).click();
        await answerWithSpace(page);
        await step(page, 0.5);
        assert.deepEqual(await fits(), []);
        await shot(page, `${label}-answer`);
        await callUntilLanded(page);
        await shot(page, `${label}-picture`);
        await step(page, 2);
        await shot(page, `${label}-landed`);
        await page.locator("text=Follow another one").click();
        await page.locator("#evening").click();
        assert.deepEqual(await fits(), []);
        await shot(page, `${label}-settings`);
        await page.locator("#evening").click();
        await page.locator("#notes-open").click();
        await shot(page, `${label}-notes`);
        await page.keyboard.press("Escape");
        await page.locator("#evening").click();
        await page.locator("#day").fill("355");
        await page.locator("#evening").click();
        await step(page, 1);
        await shot(page, `${label}-winter`);
      },
      { viewport, touch },
    );
  });
}

for (const [label, viewport, touch] of [
  ["desktop", DESKTOP, false],
  ["phone", PHONE, true],
  ["sideways", SIDEWAYS, true],
]) {
  test(`${label}: 70 minutes after sunset on the date with the most kinds flying`, async () => {
    // the date is found with the page's own rules for who flies
    const probe = await browser.newPage();
    await probe.goto(`${base}?${JUNE}`);
    await probe.waitForFunction(() => window.fireflies);
    const best = await probe.evaluate(async () => {
      const { whoFlies, headcount } = await import("./evening.js");
      let best = { count: 0, crowd: 0 };
      for (let m = 5; m <= 9; m++) {
        for (let d = 1; d <= 28; d += 1) {
          const kinds = whoFlies({ y: 2026, m, d, minutes: 70, tempF: 72 });
          // the most kinds, and of those the date with the most males
          const crowd = kinds.reduce((sum, kind) => sum + headcount(kind, 2026, m, d), 0);
          if (kinds.length > best.count || (kinds.length === best.count && crowd > best.crowd)) best = { count: kinds.length, crowd, m, d };
        }
      }
      return best;
    });
    await probe.close();
    assert.ok(best.count >= 3, `${best.count} kinds fly`);
    await visit(
      `manual&seed=1&now=2026-06-28T12:00:00&date=${best.m}-${best.d}&minutes=70`,
      async (page) => {
        await step(page, 20);
        // on to a moment when several are lit at once
        await page.evaluate(() => {
          const w = window.fireflies.world;
          const lit = () => w.onScreenMales().filter((m) => m.light(w.time) > 0.4).length;
          for (let i = 0; i < 6000 && lit() < 2; i++) window.fireflies.advance(0.05);
        });
        const lit = await page.evaluate(() => {
          const w = window.fireflies.world;
          return w.onScreenMales().filter((m) => m.light(w.time) > 0.4).length;
        });
        assert.ok(lit >= 1, `${lit} lit on the screen`);
        const flying = await page.evaluate(() => window.fireflies.world.flying().length);
        assert.ok(flying >= 3, `${flying} kinds are flying`);
        await shot(page, `${label}-late`);
      },
      { viewport, touch },
    );
  });
}

/** The size and the number of the pictures that a frame puts on the meadow, and what it makes anew. */
const workOf = (page, frames) =>
  page.evaluate((frames) => {
    const f = window.fireflies;
    f.advance(1 / 60);
    f.draw();
    const { canvas } = f.scene;
    const kind = CanvasRenderingContext2D.prototype;
    const drawImage = kind.drawImage;
    const create = document.createElement;
    const out = { blits: 0, screens: 0, made: 0 };
    kind.drawImage = function (image, ...rest) {
      if (this.canvas === canvas) {
        const [x, y, w = image.width, h = image.height] = rest.length > 4 ? rest.slice(-4) : rest;
        const k = this.getTransform();
        // the part that is on the screen
        const across = Math.min(canvas.width, (x + w) * k.a) - Math.max(0, x * k.a);
        const down = Math.min(canvas.height, (y + h) * k.d) - Math.max(0, y * k.d);
        if (across > 0 && down > 0) {
          out.blits++;
          out.screens += (across * down) / (canvas.width * canvas.height);
        }
      }
      return drawImage.call(this, image, ...rest);
    };
    document.createElement = function (name) {
      if (name === "canvas") out.made++;
      return create.call(document, name);
    };
    const start = performance.now();
    for (let i = 0; i < frames; i++) {
      f.advance(1 / 60);
      f.draw();
    }
    const ms = (performance.now() - start) / frames;
    kind.drawImage = drawImage;
    document.createElement = create;
    return { blits: out.blits / frames, screens: out.screens / frames, made: out.made, ms };
  }, frames);

// How long a frame takes depends on the machine, and on what else it does. What it draws does not.
for (const [label, viewport, touch, scale] of [
  ["desktop", DESKTOP, false, 2],
  ["phone", PHONE, true, 3],
]) {
  test(`${label}: a frame in the evening with the most lights is a bounded amount of drawing`, async () => {
    await visit(
      "manual&seed=1&now=2026-07-01T12:00:00&date=7-1&minutes=20",
      async (page) => {
        const work = await workOf(page, 120);
        console.log(`${label}: ${work.blits.toFixed(0)} pictures, ${work.screens.toFixed(1)} screens of pixels, ${work.ms.toFixed(1)} ms a frame`);
        assert.ok(work.made <= 8, `${work.made} canvases made in 120 frames: at most the glow of each color, once`);
        assert.ok(work.blits < 150, `${work.blits} pictures a frame`);
        assert.ok(work.screens < 6, `${work.screens} screens of pixels a frame`);
        const sharp = await page.evaluate(() => window.fireflies.scene.dpr);
        assert.equal(sharp, label === "phone" ? 1.25 : 1.5);
      },
      { viewport, touch, scale },
    );
  });
}

test("a machine that is too slow draws with fewer pixels, and the meadow stays", async () => {
  await visit("seed=1&now=2026-06-28T12:00:00", async (page) => {
    // each frame takes as long as its pixels do, on a machine that needs 120 ms for the finest
    await page.evaluate(() => {
      const f = window.fireflies;
      const draw = f.scene.draw.bind(f.scene);
      f.scene.draw = (time) => {
        const until = performance.now() + 120 * (f.scene.dpr / f.first) ** 2;
        draw(time);
        while (performance.now() < until);
      };
      f.first = f.scene.dpr;
    });
    await page.waitForFunction(() => window.fireflies.scene.level === 2, null, { timeout: 60000 });
    const { width, clientWidth } = await page.evaluate(() => {
      const { canvas } = window.fireflies.scene;
      return { width: canvas.width, clientWidth: canvas.clientWidth };
    });
    assert.equal(width, Math.round(clientWidth * 0.55));
    const bright = await brightnessAt(page, 640, 150);
    assert.ok(bright > 20, "the sky is drawn");
  });
});

test("with reduced motion the view stays where it is", async () => {
  await visit(
    JUNE,
    async (page) => {
      await followOne(page);
      await step(page, 10);
      const lift = await page.evaluate(() => window.fireflies.world.cam.lift);
      await step(page, 2);
      assert.equal(await page.evaluate(() => window.fireflies.world.cam.lift), lift);
    },
    { reduced: true },
  );
});
