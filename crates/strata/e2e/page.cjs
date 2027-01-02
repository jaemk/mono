// Signs in to the real server in a browser and draws a repository, with GitHub a fake that git
// answers for (STRATA-13). Run by bin/strata-e2e.sh, from the workspace:
//   SERVE=path/to/the/serve/example OUT=folder [CHROME=path] node --test page.cjs
const { after, afterEach, before, beforeEach, test } = require("node:test");
const assert = require("node:assert/strict");
const { spawn } = require("node:child_process");
const { mkdtempSync, rmSync } = require("node:fs");
const { createServer } = require("node:net");
const path = require("node:path");
const { chromium, devices } = require("playwright-core");
const { github, repository } = require("./github.cjs");

const { SERVE, OUT, CHROME } = process.env;

/** A port nothing listens on. */
const freePort = () =>
  new Promise((found) => {
    const server = createServer().listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      server.close(() => found(port));
    });
  });

const lines = (count, of) => Array.from({ length: count }, (_, i) => `${of} ${i}\n`).join("");

let browser;
let folder;
let project;
let hub;
let site;
let origin;
let context;
let page;
let wrong;

before(async () => {
  browser = await chromium.launch({ executablePath: CHROME || undefined });
  folder = mkdtempSync(path.join(OUT, "repos-"));
  project = repository(folder, "ann/quarry");
  for (let year = 0; year < 5; year++) {
    for (let month = 0; month < 12; month++)
      project.commit({ [`part${month}.rs`]: lines(20 + 10 * year, `y${year} m${month}`) }, `year ${year} month ${month}`);
    project.tag(`v${year}.0`);
  }
  project.push();
  repository(folder, "ann/nothing-private");
});
after(async () => {
  await browser?.close();
  if (folder) rmSync(folder, { recursive: true });
});

beforeEach(async () => {
  hub = await github(folder);
  hub.repos = ["ann/quarry", "ann/nothing-private"];
  const port = await freePort();
  origin = `http://localhost:${port}`;
  site = spawn(SERVE, [`127.0.0.1:${port}`], {
    env: {
      STRATA_ORIGIN: origin, STRATA_GITHUB_CLIENT_ID: "app", STRATA_GITHUB_CLIENT_SECRET: "secret",
      STRATA_SESSION_KEY: "0123456789abcdef0123456789abcdef", STRATA_GITHUB_APP_SLUG: "strata-app",
      STRATA_GITHUB_URL: hub.url, STRATA_GITHUB_API: hub.url,
    },
    stdio: ["ignore", "pipe", "inherit"],
  });
  await new Promise((up, failed) => {
    site.stdout.once("data", up);
    site.once("error", failed);
    site.once("exit", (code) => failed(new Error(`the server stopped: ${code}`)));
  });
  wrong = [];
  await open({ viewport: { width: 1280, height: 800 } });
});

afterEach(async (t) => {
  if (!t.passed) await page?.screenshot({ path: path.join(OUT, `failed ${t.name}.png`) }).catch(() => {});
  await context?.close();
  site?.kill();
  hub?.close();
});

/** A browser of its own, at a size. */
async function open(size) {
  await context?.close();
  context = await browser.newContext(size);
  context.setDefaultTimeout(20_000);
  page = await context.newPage();
  page.on("pageerror", (error) => wrong.push(error.message));
  page.on("console", (said) => {
    if (/Content.Security.Policy/i.test(said.text())) wrong.push(said.text());
  });
}

const shot = async (name) => {
  // All of it, where there is something drawn.
  if (await page.locator("#at").isVisible()) await page.locator("#at").fill(await commits());
  await page.screenshot({ path: path.join(OUT, `${name}.png`) });
};
const drawn = async (name) => {
  await page.locator("#sheet").waitFor();
  assert.equal(await page.locator("#name").innerText(), name);
};
/** How many there are to go through. */
const commits = () => page.locator("#at").getAttribute("max");
const packs = () => hub.asked.filter((asked) => asked === "POST /ann/quarry.git/git-upload-pack").length;

async function signIn() {
  await page.goto(origin);
  await page.getByRole("link", { name: "Sign in with GitHub" }).click();
  await page.waitForURL(`${origin}/`);
}

test("an example is drawn for anyone, with the way to sign in", async () => {
  await page.goto(origin);
  await drawn("cached");
  assert.deepEqual(await page.locator("#repo optgroup").evaluateAll((all) => all.map((g) => g.label)), ["Examples"]);
  await shot("signed-out");
  await page.locator("#repo").selectOption("migrant");
  await page.waitForURL(`${origin}/?repo=migrant`);
  await drawn("migrant");
  assert.deepEqual(hub.asked, []);
  assert.deepEqual(wrong, []);
});

test("a visitor's own repo is read in the browser, and once while it stays the same", async () => {
  await signIn();
  await drawn("quarry");
  assert.equal(await commits(), "60");
  assert.deepEqual(
    await page.locator("#repo optgroup").first().locator("option").allInnerTexts(),
    ["ann/quarry", "ann/nothing-private (private)"],
  );
  assert.match(await page.locator("#account").innerText(), /Signed in as ann\./);
  await shot("signed-in");
  // Its refs and its pack.
  assert.equal(packs(), 2);
  await page.reload();
  await drawn("quarry");
  assert.equal(packs(), 3, "only its refs were asked for again");

  project.commit({ "more.rs": lines(30, "more") }, "add more");
  project.push();
  await context.route("**/api/pack/**", async (route) => {
    await page.getByText("Waiting for GitHub").waitFor();
    await shot("asking");
    await route.continue();
  });
  await page.reload();
  await drawn("quarry");
  assert.equal(await commits(), "61");
  assert.equal(packs(), 5);
  assert.deepEqual(wrong, []);
});

test("what cannot be drawn says why, with the choice of another", async () => {
  await signIn();
  await drawn("quarry");
  await page.locator("#repo").selectOption("ann/nothing-private");
  await page.getByText("This repo doesn't have any commits yet.").waitFor();
  await shot("trouble");
  await page.locator("#repo").selectOption("ann/quarry");
  await drawn("quarry");

  await page.goto(`${origin}/?repo=ann/unknown`);
  await page.getByText("This repo doesn't exist, or strata doesn't have access to it.").waitFor();
  assert.ok(await page.locator("#repo").isVisible());
  // Its own message is all that went wrong.
  assert.deepEqual(wrong, []);
});

test("the page says what it waits for while GitHub is slow", async () => {
  await signIn();
  await drawn("quarry");
  let go;
  const held = new Promise((ready) => (go = ready));
  await page.route("**/api/repos", async (route) => {
    await held;
    await route.continue();
  });
  await page.reload();
  await page.getByRole("heading", { name: "Your repos" }).waitFor();
  assert.ok(await page.getByText("Waiting for GitHub").isVisible());
  await shot("waiting");
  go();
  await drawn("quarry");
  assert.equal(await page.locator("#wait").isVisible(), false);
  assert.deepEqual(wrong, []);
});

test("repos that don't load aren't taken for none", async () => {
  await signIn();
  await drawn("quarry");
  await page.route("**/api/repos", (route) =>
    route.fulfill({ status: 502, json: { error: "GitHub did not answer", kind: "failed" } }),
  );
  await page.goto(origin);
  await drawn("cached");
  assert.match(await page.locator("#account").innerText(), /Signed in as ann\. Your repos didn't load\./);
  assert.doesNotMatch(await page.locator("#account").innerText(), /haven't shared/);
  await shot("no-repos");
  await page.unroute("**/api/repos");
  await page.getByRole("link", { name: "Try again" }).click();
  await drawn("quarry");

  // None at all is another thing.
  hub.repos = [];
  await page.goto(origin);
  await drawn("cached");
  await page.getByText("You haven't shared any repos with strata yet.").waitFor();
  assert.deepEqual(wrong, []);
});

test("with the keyboard a repo is opened by a button, as each key changes the choice", async () => {
  await page.goto(origin);
  await drawn("cached");
  const choice = () => page.locator("#repo").inputValue();
  const button = page.getByRole("button", { name: "Show", exact: true });
  await page.locator("#repo").focus();
  const first = await choice();
  await page.keyboard.press("ArrowDown");
  const second = await choice();
  await page.keyboard.press("ArrowDown");
  const third = await choice();
  assert.equal(new Set([first, second, third]).size, 3);
  await button.waitFor();
  await page.screenshot({ path: path.join(OUT, "keyboard.png") });
  assert.equal(page.url(), `${origin}/`);
  await page.keyboard.press("ArrowUp");
  await page.keyboard.press("ArrowUp");
  assert.equal(await choice(), first);
  assert.equal(await button.isVisible(), false, "the repo on the page needs no button");

  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Tab");
  await page.keyboard.press("Enter");
  await page.waitForURL(`${origin}/?repo=${second}`);
  await drawn(second);
  assert.deepEqual(wrong, []);
});

test("signing out leaves nothing of a repo in the browser", async () => {
  await signIn();
  await drawn("quarry");
  assert.equal(await page.evaluate(() => caches.keys().then((keys) => keys.length)), 1);
  await page.getByRole("button", { name: "Sign out" }).click();
  await page.getByRole("link", { name: "Sign in with GitHub" }).waitFor();
  await drawn("cached");
  assert.equal(await page.evaluate(() => caches.keys().then((keys) => keys.length)), 0);
  assert.ok(hub.asked.includes("DELETE /applications/app/token"));

  await page.goto(`${origin}/?repo=ann/quarry`);
  await page.getByText("Sign in to see ann/quarry.").waitFor();
  await page.getByRole("link", { name: "Sign in with GitHub" }).click();
  await page.waitForURL(/\?repo=ann(\/|%2F)quarry$/);
});

test("a session that ended at GitHub shows the examples and the way to sign in", async () => {
  await signIn();
  await drawn("quarry");
  hub.signedIn = false;
  await page.goto(origin);
  await drawn("cached");
  await page.getByRole("link", { name: "Sign in with GitHub" }).waitFor();
});

test("it fits a phone", async () => {
  await open(devices["iPhone 14"]);
  await page.goto(origin);
  await drawn("cached");
  await shot("phone-signed-out");
  // The choice of a repo and all of the rock are on the first screen.
  const fits = () =>
    page.evaluate(() => {
      const time = document.querySelector(".time").getBoundingClientRect();
      return document.documentElement.scrollWidth <= innerWidth && time.bottom <= innerHeight;
    });
  assert.ok(await fits());

  // What is picked is said on the screen, from the lists below and from the rock.
  const said = async (text) => {
    await page.locator("#picked").getByText(text).waitFor();
    await page.waitForFunction(() => {
      const { top, bottom } = document.querySelector("#picked h2").getBoundingClientRect();
      return top >= 0 && bottom <= innerHeight;
    });
  };
  await page.locator("#gap-list button").first().click();
  await said(/^Removed [\d,]+ lines, \d+% of the code at the time$/);
  await page.locator("#ages button").first().click();
  await said(/on the main branch$/);
  await page.locator("#ages button").first().click();
  await page.evaluate(() => scrollTo(0, 0));
  const rock = await page.locator("#marks").boundingBox();
  // Near the ground, where every part has layers. The zoom takes half a second to go back.
  await page.waitForFunction(() => document.querySelector("#whole").hidden);
  await page.mouse.click(rock.x + rock.width * 0.45, rock.y + rock.height * 0.85);
  await said(/still in the code$/);
  await page.evaluate(() => scrollTo(0, 0));

  await signIn();
  await drawn("quarry");
  await shot("phone-signed-in");
  assert.ok(await fits());
  const above = await page.evaluate(
    () => document.querySelector("#source").getBoundingClientRect().bottom <= document.querySelector("#rock").getBoundingClientRect().top,
  );
  assert.ok(above, "the choice of a repo is over the rock");
});
