// The list of all bottles and the notes. See bin/drift-e2e.sh.

const assert = require("node:assert/strict");
const { after, before, test: run } = require("node:test");
const { SIZES, said, start, stop, visit } = require("./harness.cjs");

const test = (name, fn) => run(name, { timeout: 180_000 }, fn);

before(start);
after(stop);

const { desktop, phone } = SIZES;

const openList = async (page) => {
  await page.locator("#open-list").click();
  await page.locator("#panel .list").waitFor();
};

test("the list has the bottles at sea, then those ashore, each group with its number", async () => {
  for (const size of [desktop, phone]) {
    await visit(size, async (page) => {
      await openList(page);
      assert.equal(await page.locator("#panel-title").innerText(), "All bottles");
      assert.deepEqual(await page.locator("#panel .group h3").allInnerTexts(), ["At sea, 27", "Ashore, 75"]);
      assert.equal(await page.locator("#panel .row").count(), 102);
      assert.match(await page.locator("#panel .row").first().getAttribute("href"), /^#b\/\d+$/);
    });
  }
});

test("a different order changes the rows, the farthest traveled first by default", async () => {
  await visit(desktop, async (page) => {
    await openList(page);
    assert.equal(await page.getByLabel("Order").inputValue(), "far");
    const miles = async () => (await page.locator("#panel .group").first().locator(".row .words span").allInnerTexts()).map((t) => Number(/([\d,]+)\smiles?$/.exec(t)[1].replace(/,/g, "")));
    const far = await miles();
    assert.deepEqual(far, [...far].sort((a, b) => b - a));
    const first = await page.locator("#panel .group").first().locator(".row").allInnerTexts();
    await page.getByLabel("Order").selectOption("long");
    await page.waitForFunction((was) => document.querySelector("#panel .group .row")?.textContent !== was, first[0]);
    const days = (await page.locator("#panel .group").first().locator(".row .words span").allInnerTexts()).map((t) => Number(/^([\d,]+)\sdays?|^Dropped today/.exec(t)?.[1]?.replace(/,/g, "") ?? 0));
    assert.deepEqual(days, [...days].sort((a, b) => b - a));
  });
});

test("a row opens the bottle, and the visitor's own bottles come first", async () => {
  await visit(
    desktop,
    async (page) => {
      await openList(page);
      assert.deepEqual((await page.locator("#panel .group h3").allInnerTexts()).slice(0, 2), ["Yours", "At sea, 26"]);
      assert.equal(await page.locator("#panel .row").first().getAttribute("href"), "#b/1001");
      await page.locator("#panel .row").nth(1).click();
      await page.locator("#panel .log li").first().waitFor();
      assert.match(await page.evaluate(() => location.hash), /^#b\/\d+$/);
    },
    {
      before: (page) =>
        page.addInitScript(() => {
          const now = Date.now() / 1000;
          localStorage.setItem("drift-yours", JSON.stringify([{ id: 1001, km: 0, at: now, vkm: 0, vat: now }]));
        }),
    },
  );
});

test("the notes explain the chart, and the units choice changes the numbers and is kept", async () => {
  await visit(desktop, async (page) => {
    await page.locator("#open-about").click();
    await page.locator("#panel .notes").waitFor();
    assert.equal(await page.locator("#panel-title").innerText(), "About this");
    for (const heading of ["What this is", "Where it comes from", "Your privacy"]) assert.equal(await page.getByRole("heading", { name: heading }).count(), 1, heading);
    assert.match(await page.locator("#panel [data-flow-date]").innerText(), /^The lines now on the chart are those of December 31, 2026\.$/);
    assert.equal(await page.locator('#panel input[name="units"][value="imperial"]').isChecked(), true);
    assert.match(await page.locator("#km-text").innerText(), /\b(mi|ft)$/);
    const spacing = page.locator("#panel [data-km]").first();
    assert.equal(await said(spacing), "6 miles");
    await page.locator('#panel input[name="units"][value="metric"]').check();
    assert.equal(await said(spacing), "9 km");
    assert.equal(await page.evaluate(() => localStorage.getItem("drift-units")), "metric");
    await page.waitForFunction(() => /\b(km|m)$/.test(document.querySelector("#km-text").textContent));
    await page.evaluate(() => window.drift.openBottle(1));
    await page.locator("#panel .log li").first().waitFor();
    assert.match(await page.locator("#panel .lead").innerText(), /\skm\s/);
  });
});

test("the notes have a switch for the moving lines", async () => {
  await visit(desktop, async (page) => {
    await page.locator("#open-about").click();
    const lines = page.locator("#panel [data-lines]");
    await lines.waitFor();
    const on = await page.evaluate(() => window.drift.water.enabled);
    assert.equal(await lines.isChecked(), on);
    await lines.click();
    assert.equal(await page.evaluate(() => window.drift.water.enabled), !on);
    await lines.click();
    assert.equal(await page.evaluate(() => window.drift.water.enabled), on);
  });
});
