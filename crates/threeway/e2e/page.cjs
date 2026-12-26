// Plays in a browser on the real server and a test database, signed in to a fake GitHub. Run by
// bin/threeway-e2e.sh, from the workspace:
//   SERVE=path/to/the/serve/example OUT=folder [CHROME=path] node --test page.cjs
const { after, afterEach, before, beforeEach, test } = require("node:test");
const assert = require("node:assert/strict");
const { spawn } = require("node:child_process");
const { createServer } = require("node:http");
const path = require("node:path");
const { chromium } = require("playwright-core");

const { SERVE, OUT, CHROME, THREEWAY_DATABASE_URL } = process.env;
/** Day 13 in every browser here, which has a puzzle in the migration. */
const NOON = new Date("2026-12-26T12:00:00Z");

let browser;
let hub;
let site;
let url;
let user;
let wrong;
const contexts = [];

const listen = (server) =>
  new Promise((up) => server.listen(0, "127.0.0.1", () => up(server.address().port)));

/** A GitHub that signs in `user`. */
async function github() {
  const server = createServer((request, response) => {
    const asked = new URL(request.url, "http://github");
    const json = (value) => response.setHeader("content-type", "application/json").end(JSON.stringify(value));
    if (asked.pathname === "/login/oauth/authorize") {
      const back = new URL(asked.searchParams.get("redirect_uri"));
      back.search = new URLSearchParams({ code: "good", state: asked.searchParams.get("state") });
      return response.writeHead(302, { location: back.href }).end();
    }
    if (asked.pathname === "/login/oauth/access_token") return json({ access_token: "token" });
    if (asked.pathname === "/user") return json(user);
    return response.writeHead(204).end();
  });
  return { server, url: `http://127.0.0.1:${await listen(server)}` };
}

async function freePort() {
  const server = createServer();
  const port = await listen(server);
  await new Promise((closed) => server.close(closed));
  return port;
}

before(async () => {
  browser = await chromium.launch({ executablePath: CHROME || undefined });
  hub = await github();
  const port = await freePort();
  url = `http://localhost:${port}/threeway/`;
  site = spawn(SERVE, [`127.0.0.1:${port}`], {
    env: {
      THREEWAY_DATABASE_URL, THREEWAY_URL: url.slice(0, -1), THREEWAY_GITHUB_CLIENT_ID: "app",
      THREEWAY_GITHUB_CLIENT_SECRET: "secret", THREEWAY_GITHUB_URL: hub.url, THREEWAY_GITHUB_API: hub.url,
    },
    stdio: ["ignore", "pipe", "inherit"],
  });
  await new Promise((up, failed) => {
    site.stdout.once("data", up);
    site.once("error", failed);
    site.once("exit", (code) => failed(new Error(`the server stopped: ${code}`)));
  });
});
after(async () => {
  await browser?.close();
  site?.kill();
  hub?.server.closeAllConnections();
  hub?.server.close();
});

let players = 0;
beforeEach(() => {
  // Somebody new each time, so that no test sees another's days.
  players += 1;
  user = { id: Date.now() * 10 + players, login: `ann${players}` };
  wrong = [];
});
afterEach(async (t) => {
  for (const [i, context] of contexts.entries()) {
    if (!t.passed) await context.pages()[0]?.screenshot({ path: path.join(OUT, `failed ${t.name} ${i}.png`) });
    await context.close();
  }
  contexts.length = 0;
});

/** A page in a browser of its own. */
async function open(size = { width: 1280, height: 900 }) {
  const context = await browser.newContext({ viewport: size, timezoneId: "UTC" });
  contexts.push(context);
  context.setDefaultTimeout(20_000);
  await context.clock.setFixedTime(NOON);
  const page = await context.newPage();
  page.on("pageerror", (error) => wrong.push(error.message));
  page.on("console", (said) => {
    if (/Content.Security.Policy/i.test(said.text())) wrong.push(said.text());
  });
  await page.goto(url);
  await page.locator("#game").waitFor();
  return page;
}

const shot = (page, name) => page.screenshot({ path: path.join(OUT, `${name}.png`) });
const answer = async (page, n) => (await (await page.request.get(`${url}api/puzzles/${n}`)).json()).merged;

async function commit(page, text) {
  await page.locator("#text").fill(text);
  await page.locator("#commit").click();
}
async function merge(page, n) {
  await commit(page, await answer(page, n));
  await page.locator("body.merged").waitFor();
}
async function signIn(page) {
  await page.locator("#sign-in").click();
  await page.locator("#player", { hasText: user.login }).waitFor();
}
/** How a day stands in the calendar. */
async function stands(page, date) {
  await page.locator("#which").click();
  const standing = await page.locator(`#calendar button[aria-label^="${date}:"]`).getAttribute("class");
  await page.keyboard.press("Escape");
  return standing;
}
/** Resolves once the server has what `action` makes the page send. */
const saved = (page, action) =>
  Promise.all([
    page.waitForResponse((r) => r.url().endsWith("/api/plays") && r.request().method() === "PUT" && r.ok()),
    action(),
  ]);

test("a day is merged and stays so without signing in", async () => {
  const page = await open();
  assert.equal(await page.locator("#which").innerText(), "Number 13, 26 December");
  assert.equal(await page.locator("#later").isDisabled(), true);
  await merge(page, 13);
  assert.equal(await page.locator("#verdict").innerText(), "Merged in 1 try");
  await page.locator("#earlier").click();
  await page.locator("#which", { hasText: "Number 12, 25 December" }).waitFor();
  await merge(page, 12);
  await page.reload();
  await page.locator("body.merged").waitFor();
  assert.equal(await stands(page, "26 December"), "merged");
  assert.equal(await stands(page, "25 December"), "late");
  assert.equal(await stands(page, "24 December"), "open");
  await page.locator("#which").click();
  assert.equal(await page.locator("#streak").innerText(), "Merged today");
  assert.match(await page.locator("#guest").innerText(), /only in this browser/);
  assert.equal(await page.locator("#calendar button").count(), 13);
  assert.deepEqual(wrong, []);
});

test("days follow the player who signs in", async () => {
  const page = await open();
  await merge(page, 13);
  await signIn(page);
  await page.locator("body.merged").waitFor();
  await page.goto(`${url}?n=11`);
  await page.locator("#which", { hasText: "Number 11" }).waitFor();
  await saved(page, () => commit(page, (`${ANSWERLESS}\n`)));
  await page.locator("#which").click();
  await shot(page, "days");
  assert.match(await page.locator("#saved").innerText(), new RegExp(user.login));
  await page.keyboard.press("Escape");

  const phone = await open({ width: 390, height: 844 });
  assert.equal(await stands(phone, "26 December"), "open");
  await shot(phone, "phone signed out");
  await signIn(phone);
  assert.equal(await stands(phone, "26 December"), "merged");
  assert.equal(await stands(phone, "24 December"), "conflict");
  await phone.locator("#which").click();
  await shot(phone, "phone days");
  await phone.keyboard.press("Escape");
  // What is typed on one is there on the other.
  await phone.goto(`${url}?n=10`);
  await phone.locator("#which", { hasText: "Number 10" }).waitFor();
  await saved(phone, () => phone.locator("#text").fill("// typed on the phone"));
  await page.goto(`${url}?n=10`);
  await page.locator("#which", { hasText: "Number 10" }).waitFor();
  assert.equal(await page.locator("#text").inputValue(), "// typed on the phone");
  assert.deepEqual(wrong, []);
});

/** A file that runs, and does none of what a puzzle asks. */
const ANSWERLESS = "export const nothing = 1;";

test("signing out leaves nothing of the player in the browser", async () => {
  const page = await open();
  await signIn(page);
  await saved(page, () => merge(page, 13));
  await page.locator("#player").click();
  await page.locator("#sign-out").click();
  await page.locator("#sign-in").waitFor();
  await page.locator("#game").waitFor();
  assert.equal(await stands(page, "26 December"), "open");
  assert.doesNotMatch(await page.evaluate(() => JSON.stringify(localStorage)), /done/);
  await signIn(page);
  assert.equal(await stands(page, "26 December"), "merged");
});

test("a player can delete the account", async () => {
  const page = await open();
  await merge(page, 13);
  await signIn(page);
  page.on("dialog", (dialog) => dialog.accept());
  await page.locator("#player").click();
  await page.locator("#delete").click();
  await page.locator("#sign-in").waitFor();
  await signIn(page);
  assert.equal(await stands(page, "26 December"), "open");
});

test("a sign in comes back to the day it left", async () => {
  const page = await open();
  await page.goto(`${url}?n=5`);
  await page.locator("#which", { hasText: "Number 5" }).waitFor();
  await signIn(page);
  await page.locator("#which", { hasText: "Number 5" }).waitFor();
  assert.equal(page.url(), `${url}?n=5`);
});

test("days to come can't be opened", async () => {
  const page = await open();
  await page.goto(`${url}?n=20`);
  await page.locator("#which", { hasText: "Number 13" }).waitFor();
  const far = await page.request.get(`${url}api/puzzles/2000`);
  assert.equal(far.status(), 404);
});

test("what is typed runs, and reaches nothing", async () => {
  const page = await open();
  const reach = (code) => `const got = await (async () => { ${code} })().then(() => "in", (e) => String(e));
    throw new Error("said " + got);`;
  await commit(page, reach('const r = await fetch("/threeway/api/me"); await r.text();'));
  await page.locator("#results small").first().waitFor();
  assert.match(await page.locator("#results small").first().innerText(), /said TypeError/);
  await commit(page, "while (true);");
  await page.locator("#verdict", { hasText: "did not finish" }).waitFor();
});

test("when the server is away the day goes on, and is sent later", async () => {
  const page = await open();
  await signIn(page);
  const lost = page.waitForEvent("requestfailed", (r) => r.url().endsWith("/api/plays"));
  await page.route("**/api/plays", (route) => route.abort());
  await merge(page, 13);
  await lost;
  await page.unroute("**/api/plays");
  // It is sent as this page closes or as the next one loads, whichever gets there first.
  await page.reload();
  await page.locator("#game").waitFor();
  const other = await open();
  await signIn(other);
  assert.equal(await stands(other, "26 December"), "merged");
});
