// Browser checks for the coin flip, in a headless chrome or firefox.
//
//   make acceptance                            against the live page
//   bash bin/outside-e2e.sh                    against a server of its own
//
// See browser.mjs for ACCEPTANCE_BROWSER.

import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { launch } from "./browser.mjs";

const BASE = (process.env.ACCEPTANCE_BASE || "https://kominick.com").replace(/\/$/, "");
const TIMEOUT_MS = 30000;

let browser;
let close;

before(async () => {
  ({ browser, close } = await launch());
});

after(() => close?.());

test("a name being typed is left alone while an earlier one is saved", async (t) => {
  const context = await browser.createBrowserContext();
  t.after(() => context.close());
  const page = await context.newPage();
  // the saves wait until they are let through
  const held = [];
  const saved = [];
  let holding = true;
  await page.setRequestInterception(true);
  page.on("request", (r) => {
    if (!r.url().endsWith("/flip/api/coin")) return void r.continue().catch(() => {});
    saved.push(JSON.parse(r.postData()));
    if (holding) held.push(r);
    else r.continue().catch(() => {});
  });
  const until = (fn, ...args) => page.waitForFunction(fn, { timeout: TIMEOUT_MS }, ...args);
  const name = () => page.$eval("#heads-name", (input) => input.value);

  await page.goto(`${BASE}/flip`, { waitUntil: "load" });
  await page.click("#customize-toggle");
  await page.click("#heads-name", { count: 3 });
  await page.keyboard.type("Pizza ");
  await until(() => document.getElementById("coin-status").textContent === "saving...");
  // typed on while it is saved
  await page.keyboard.type("or ");
  holding = false;
  await Promise.all(held.map((r) => r.continue()));
  await page.keyboard.type("pie ");
  await until(() => document.getElementById("coin-status").textContent === "saved to this browser");
  assert.equal(await name(), "Pizza or pie ");
  assert.deepEqual([saved[0].heads_name, saved.at(-1).heads_name], ["Pizza ", "Pizza or pie "]);

  // the spaces around it go once it is left
  await page.keyboard.press("Tab");
  assert.equal(await name(), "Pizza or pie");
  await page.reload({ waitUntil: "load" });
  assert.equal(await name(), "Pizza or pie");
  assert.equal(await page.$eval("#face-heads", (face) => face.textContent), "Pizza or pie");
});
