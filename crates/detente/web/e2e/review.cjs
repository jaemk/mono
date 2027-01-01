// Signs in to the real server in a browser and reviews a pull request, with GitHub a fake
// (DWEB-63). Run by bin/detente-e2e.sh:
//   SERVE=path/to/the/serve/example [CHROME=path] [OUT=dir for a screenshot on failure] node --test review.cjs
const { after, afterEach, before, beforeEach, test } = require("node:test");
const assert = require("node:assert/strict");
const { spawn } = require("node:child_process");
const { createHash } = require("node:crypto");
const { createServer } = require("node:net");
const path = require("node:path");
const { chromium, devices } = require("playwright-core");
const { github } = require("./github.cjs");
const fixture = require("../shots/fixture.json");

/** A port nothing listens on. */
const freePort = () => new Promise((found) => {
  const server = createServer().listen(0, "127.0.0.1", () => {
    const { port } = server.address();
    server.close(() => found(port));
  });
});

/** The policy's hash of the style GitHub gives a picture: "max-width: 100%;". */
const PICTURE = "sha256-A25Nx21M7Q7hCe0YwzJvn1yi9HwqynHl2Ya4vmTJhyY=";

let browser;
let hub;
let site;
let origin;
let context;
let page;
let wrong;

before(async () => { browser = await chromium.launch({ executablePath: process.env.CHROME || undefined }); });
after(() => browser?.close());

/** Starts the site on `port`, as the one at `origin`, which was at the hosts `before`. */
async function serve(port, before = "") {
  site = spawn(process.env.SERVE, [`127.0.0.1:${port}`], {
    env: {
      DETENTE_ORIGIN: origin, DETENTE_MOVED_FROM: before, DETENTE_GITHUB_CLIENT_ID: "app", DETENTE_GITHUB_CLIENT_SECRET: "secret",
      DETENTE_SESSION_KEY: "0123456789abcdef0123456789abcdef", DETENTE_GITHUB_APP_SLUG: "detente-app",
      DETENTE_GITHUB_URL: hub.url, DETENTE_GITHUB_API: hub.url,
    },
    stdio: ["ignore", "pipe", "inherit"],
  });
  await new Promise((up, failed) => {
    site.stdout.once("data", up);
    site.once("error", failed);
    site.once("exit", (code) => failed(new Error(`the server stopped: ${code}`)));
  });
}

beforeEach(async () => {
  hub = await github();
  const port = await freePort();
  origin = `http://localhost:${port}`;
  await serve(port);
  context = await browser.newContext(devices["iPhone 14"]);
  context.setDefaultTimeout(15_000);
  page = await context.newPage();
  // Pictures are of the real GitHub, which is not asked.
  await page.route((url) => url.origin !== hub.url && !url.hostname.endsWith("localhost"), (route) => route.abort());
  wrong = [];
  page.on("pageerror", (error) => wrong.push(error.message));
  page.on("console", (said) => {
    const text = said.text();
    // GitHub puts a style on pictures in what people wrote, which the page's own stands for.
    if (/Content.Security.Policy/i.test(text) && !text.includes(PICTURE)) wrong.push(text);
  });
});

afterEach(async (t) => {
  if (!t.passed && process.env.OUT) {
    await page?.screenshot({ path: path.join(process.env.OUT, `failed ${t.name}.png`) }).catch(() => {});
  }
  await context?.close();
  site?.kill();
  hub?.close();
});

/** Signs in from the page at `where`, coming back to it. */
async function signIn(where = "/") {
  await page.goto(origin + where);
  await page.locator("a.button", { hasText: "Sign in" }).first().click();
  await page.waitForURL(origin + where);
}
/** What GitHub was asked to do with `method` at a path ending in `end`. */
const did = (method, end) => hub.asked.filter((a) => a.method === method && a.path.endsWith(end));
const button = (name, of = page) => of.getByRole("button", { name, exact: true });

test("signing in, commenting, and approving", async () => {
  await signIn();
  const { number, title, headRefOid } = hub.pull;
  const row = page.locator(`a.row[href="/pr/${hub.repo}/${number}"]`).first();
  await row.waitFor();
  assert.equal(await row.locator(".news").count(), 0);
  await row.click();
  await page.waitForURL(`${origin}/pr/${hub.repo}/${number}`);
  assert.equal(await page.locator("h1").innerText(), `${title.replaceAll("`", "")} #${number}`);
  await page.locator(".file .ln").first().waitFor();

  const review = page.locator("#review");
  await review.locator("textarea").fill("Looks right");
  await button("Comment", review).click();
  await review.locator(".said", { hasText: "Looks right" }).waitFor();
  assert.deepEqual(did("POST", "/comments").map((a) => a.body), [{ body: "Looks right" }]);

  await button("Approve", review).click();
  await review.getByText("You approved this.").waitFor();
  assert.deepEqual(did("POST", "/reviews").map((a) => a.body), [{ event: "APPROVE", commit_id: headRefOid }]);

  // The comment is GitHub's now, and what the reader did is no news to them.
  await page.reload();
  // It is in the conversation, which is closed on a phone.
  await page.locator(".said", { hasText: "Looks right" }).waitFor({ state: "attached" });
  await page.goto(origin);
  await row.waitFor();
  assert.equal(await row.locator(".news").count(), 0);
  hub.touch();
  await page.reload();
  await row.locator(".news").waitFor();
  if (process.env.OUT) await page.screenshot({ path: path.join(process.env.OUT, "home.png") });
  assert.deepEqual(wrong, []);
});

test("a list gone back to is read again where it was left", async () => {
  await signIn(`/pr/${hub.repo}`);
  await page.locator("a.row").first().waitFor();
  await page.setViewportSize({ width: 390, height: 200 });
  await page.evaluate(() => window.scrollTo(0, 90));
  const row = await page.locator("a.row").first().elementHandle();
  // As the browser does with a page it kept.
  await page.evaluate(() => { window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true })); });
  await page.waitForFunction((old) => !old.isConnected && document.querySelector("a.row"), row);
  assert.equal(await page.evaluate(() => window.scrollY), 90);
  assert.deepEqual(wrong, []);
});

test("the site's address of before leads to the one it has now", async () => {
  const where = `/pr/${hub.repo}/${hub.pull.number}`;
  const { port } = new URL(origin);
  const [before, now] = [`http://before.localhost:${port}`, origin];
  site.kill();
  await new Promise((gone) => { site.once("exit", gone); });
  origin = before;
  await serve(port);
  await signIn(where);
  await page.evaluate(() => navigator.serviceWorker.ready);
  // Its worker opens the kept app from now on.
  await page.reload();
  await page.waitForFunction(() => navigator.serviceWorker.controller);
  const review = page.locator("#review");
  await review.locator("textarea").fill("Not sent yet");

  site.kill();
  await new Promise((gone) => { site.once("exit", gone); });
  origin = now;
  await serve(port, "before.localhost");
  await page.goto(before + where, { waitUntil: "commit" });
  const kept = page.locator("#texts textarea");
  await kept.waitFor();
  assert.equal(await kept.inputValue(), "Not sent yet");
  assert.equal(await page.evaluate(async () => (await navigator.serviceWorker.getRegistrations()).length + (await caches.keys()).length), 0);
  // It is there until it is dropped.
  await page.reload();
  await button("Delete these and go").click();
  await page.waitForURL(now + where);
  await page.locator("a.button", { hasText: "Sign in" }).first().waitFor();

  await page.goto(`${before}${where}?commit=abc1234#discussion_r1`, { waitUntil: "commit" });
  await page.waitForURL(`${now}${where}?commit=abc1234#discussion_r1`);
  assert.deepEqual(wrong, []);
});

test("a reaction held says who left it, and one tapped is joined", async () => {
  hub.react();
  await signIn(`/pr/${hub.repo}/${hub.pull.number}`);
  const chip = page.locator(".react").first();
  const names = page.locator(".reactions > .reactors").first();
  await chip.waitFor();
  await chip.evaluate((e) => e.scrollIntoView({ block: "center" }));
  const { x, y, width, height } = await chip.boundingBox();
  const fingers = await context.newCDPSession(page);
  const touch = (type, ...touchPoints) => fingers.send("Input.dispatchTouchEvent", { type, touchPoints });
  const reacted = () => hub.asked.filter(({ body }) => body?.query?.includes("addReaction(")).length;
  await touch("touchStart", { x: x + width / 2, y: y + height / 2 });
  await names.filter({ hasText: "you, bo, and 1 more" }).waitFor();
  const at = await names.boundingBox();
  assert.ok(at.y + at.height <= y && at.x >= 0 && at.x + at.width <= page.viewportSize().width, "above the finger, on the screen");
  // Longer than the browser takes for a long press of its own.
  await page.waitForTimeout(800);
  await touch("touchEnd");
  await page.waitForTimeout(300);
  assert.deepEqual([await names.isVisible(), reacted()], [true, 0]);
  await chip.tap();
  await chip.filter({ hasText: "4" }).waitFor();
  assert.deepEqual([await names.isVisible(), reacted()], [false, 1]);
  assert.deepEqual(wrong, []);
});

test("a pull request opened again is where it was left, with what was being written", async () => {
  const where = `/pr/${hub.repo}/${hub.pull.number}`;
  await signIn(where);
  /** The first line of code that is under the names of the files, and where. */
  const reads = () => page.evaluate(() => {
    const line = [...document.querySelectorAll(".file .ln")].find((line) => line.getBoundingClientRect().bottom > 80);
    return [line.closest(".file").querySelector(".path").textContent, line.textContent, Math.round(line.getBoundingClientRect().top)];
  });
  const file = page.locator(".file").nth(1);
  const line = file.locator(".ln").nth(12);
  // Its rows are made once it is near.
  await file.evaluate((file) => file.scrollIntoView());
  await line.waitFor();
  await line.evaluate((line) => window.scrollTo(0, line.getBoundingClientRect().top + window.scrollY - 300));
  await page.waitForTimeout(300);
  const before = await reads();
  const same = async () => {
    await page.locator(".file .ln").first().waitFor();
    await page.waitForTimeout(500);
    assert.deepEqual(await reads(), before);
  };
  await page.reload();
  await same();
  await page.goto(`${origin}/about`);
  await page.goBack();
  await same();
  // What is begun on a line is named at the top, and a tap away.
  await line.locator("button.n").tap();
  const box = page.locator("div.thread > .compose textarea");
  await box.fill("Is this right?");
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.reload();
  const said = page.locator("header p", { hasText: "You were writing on" });
  await said.waitFor();
  assert.equal(await page.evaluate(() => window.scrollY), 0);
  await said.locator("button").tap();
  await page.waitForTimeout(300);
  assert.equal(await box.inputValue(), "Is this right?");
  const { y } = await box.boundingBox();
  assert.ok(y > 0 && y < page.viewportSize().height, `at ${y}`);
  assert.deepEqual(wrong, []);
});

test("a file marked viewed stays so", async () => {
  const where = `/pr/${hub.repo}/${hub.pull.number}`;
  await signIn(where);
  const file = page.locator(".file").first();
  await button("Viewed", file).tap();
  await file.locator(".diff").waitFor({ state: "hidden" });
  assert.equal(hub.viewed.size, 1);
  await page.reload();
  await page.locator(".file", { hasText: [...hub.viewed][0] }).locator(".tick[aria-pressed=true]").waitFor();
  assert.deepEqual(wrong, []);
});

test("all files are marked viewed, and the marks are taken back", async () => {
  await signIn(`/pr/${hub.repo}/${hub.pull.number}`);
  const files = page.locator("details.files");
  await files.locator("summary").click();
  const before = new Set(hub.viewed);
  await button("Mark all viewed", files).tap();
  await files.getByText(/^\d+ files? marked viewed\.$/).waitFor();
  assert.deepEqual([...hub.viewed].sort(), fixture.files.map(({ path }) => path).sort());
  await button("Undo", files).tap();
  await files.getByText(/^\d+ files? marked not viewed\.$/).waitFor();
  assert.deepEqual(new Set(hub.viewed), before);
  assert.deepEqual(wrong, []);
});

test("a link to a comment in the files leads to it", async () => {
  const thread = hub.pull.reviewThreads.nodes.at(-1);
  const { hash } = new URL(thread.comments.nodes.at(-1).url);
  await signIn();
  await page.goto(`${origin}/${hub.repo}/pull/${hub.pull.number}/files${hash.replace("discussion_", "")}`);
  const said = page.locator(hash);
  await page.locator(`${hash}.aimed`).waitFor();
  // The files around it have their rows by then, and do not move it away.
  await page.waitForTimeout(500);
  const box = await said.boundingBox();
  assert.ok(box.y >= 0 && box.y < page.viewportSize().height, `at ${box.y}`);
  assert.equal(new URL(page.url()).hash, "");
  await button("More actions", said).tap();
  await button("Quote reply", said).tap();
  const reply = page.locator(".thread", { has: said }).locator("textarea");
  assert.match(await reply.inputValue(), /^> /);
  // Left and come back to, the reply is still there.
  await page.goto(origin);
  await page.goto(`${origin}/pr/${hub.repo}/${hub.pull.number}${hash}`);
  await page.locator(`${hash}.aimed`).waitFor();
  assert.match(await reply.inputValue(), /^> /);
  assert.deepEqual(wrong, []);
});

test("a link to a line of a file leads to it, and code keeps its tabs", async () => {
  await context.addInitScript(() => window.localStorage.setItem("detente:tab", "4"));
  await signIn();
  const [{ path: name }] = fixture.files;
  await page.goto(`${origin}/${hub.repo}/pull/${hub.pull.number}/files#diff-${createHash("sha256").update(name).digest("hex")}R1085`);
  const line = page.locator(".file .ln.at");
  await line.waitFor();
  assert.match(await line.innerText(), /1085[^]*reg := &httpmock/);
  await page.waitForTimeout(500);
  const box = await line.boundingBox();
  assert.ok(box.y >= 0 && box.y < page.viewportSize().height, `at ${box.y}`);
  // How far in the code of lines of 2 and 3 tabs and of none starts, in characters.
  const indents = () => page.locator(".file .diff").first().evaluate((diff) => {
    const lines = [...diff.querySelectorAll(".ln .c")];
    const probe = diff.appendChild(document.createElement("span"));
    probe.style.cssText = "position: absolute; width: 100ch";
    const wide = probe.getBoundingClientRect().width / 100;
    probe.remove();
    return ["})", "reg := &httpmock.Registry{}"].map((text) => {
      const cell = lines.find((c) => c.textContent.trim() === text);
      const words = document.createTreeWalker(cell, NodeFilter.SHOW_TEXT);
      const first = words.nextNode();
      const range = document.createRange();
      const at = /\S/.exec(first.data).index;
      range.setStart(first, at);
      range.setEnd(first, at + 1);
      const tabs = /^\t*/.exec(cell.textContent)[0].length;
      return [tabs * 4, Math.round((range.getBoundingClientRect().left - cell.getBoundingClientRect().left) / wide)];
    });
  });
  for (const wrapped of [true, false]) {
    if (!wrapped) await page.getByLabel("Wrap long lines").tap();
    for (const [wanted, is] of await indents()) assert.equal(is, wanted, wrapped ? "wrapped" : "not wrapped");
  }
  // Selected, it is the code alone.
  const copied = await page.locator(".file .diff").first().evaluate((diff) => {
    const lines = [...diff.querySelectorAll(".ln")];
    const first = lines.findIndex((l) => l.querySelector(".n").textContent === "1082");
    window.getSelection().setBaseAndExtent(lines[first], 0, lines[first + 3], lines[first + 3].childNodes.length);
    return String(window.getSelection());
  });
  assert.match(copied, /^\t\}\n\n\tt\.Run\(.*\n\t\treg := &httpmock\.Registry\{\}\n?$/);
  assert.deepEqual(wrong, []);
});

test("a line changed since the review is commented on", async () => {
  // Line 1087 is among the pull request's changes, and the first hunk is not.
  const path = hub.reviewed("@@ -12,1 +12,1 @@\n-old\n+base\n@@ -1087,1 +1087,1 @@\n-\t\treg.Add(\n+\t\treg.Register(");
  await signIn(`/pr/${hub.repo}/${hub.pull.number}`);
  await page.locator(".file .ln").first().waitFor();
  await page.getByRole("button", { name: /since your review$/ }).tap();
  const line = (text) => page.locator(".file .ln", { hasText: text }).locator(".c");
  await line("base").tap();
  await page.getByText("This line is not in the pull request's changes, so it takes no comments.").waitFor();
  await line("reg.Register(").tap();
  await button("Comment", page.locator(".ln")).tap();
  const box = page.locator(".thread", { has: button("Suggest a change") });
  await box.locator("textarea").fill("Why this?");
  await button("Comment", box).tap();
  await page.locator(".file .said", { hasText: "Why this?" }).waitFor();
  assert.deepEqual(did("POST", `/pulls/${hub.pull.number}/comments`).map((a) => a.body),
    [{ body: "Why this?", commit_id: hub.pull.headRefOid, path, line: 1087, side: "RIGHT" }]);
  assert.deepEqual(wrong, []);
});

test("the reader's outdated thread is answered and resolved from the changes since the review", async () => {
  hub.reviewed("@@ -1087,1 +1087,1 @@\n-\t\treg.Add(\n+\t\treg.Register(");
  hub.outdate("Rename this.");
  await signIn(`/pr/${hub.repo}/${hub.pull.number}`);
  await page.locator(".file .ln").first().waitFor();
  await page.getByRole("button", { name: /since your review$/ }).tap();
  const own = page.locator(".own");
  await own.getByText("Your outdated threads (1 open)").waitFor();
  await own.locator(".thread > summary", { hasText: "Rename this." }).tap();
  await own.locator(".thread textarea").fill("Better now.");
  await button("Reply and resolve", own).tap();
  await own.getByText("Your outdated threads (1 resolved)").waitFor();
  const [replied] = hub.asked.filter((a) => a.path === "/graphql" && a.body.query.includes("addPullRequestReviewThreadReply"));
  assert.deepEqual(replied.body.variables, { id: "PRRT_old", body: "Better now." });
  assert.deepEqual(wrong, []);
});

test("the newest commit takes comments until another is pushed", async () => {
  const path = hub.reviewed("@@ -1087,1 +1087,1 @@\n-\t\treg.Add(\n+\t\treg.Register(");
  const { headRefOid } = hub.pull;
  await signIn(`/pr/${hub.repo}/${hub.pull.number}`);
  await page.locator(".file .ln").first().waitFor();
  await page.locator(".range option", { hasText: "at f" }).waitFor({ state: "attached" });
  await page.locator(".range select").selectOption(headRefOid);
  const write = async (text) => {
    await page.locator(".file .ln.add .n", { hasText: "1087" }).tap();
    const box = page.locator(".thread", { has: button("Suggest a change") });
    await box.locator("textarea").fill(text);
    await button("Comment", box).tap();
    return box;
  };
  await write("Why this?");
  await page.locator(".file .said", { hasText: "Why this?" }).waitFor();
  hub.push();
  const box = await write("And this?");
  await box.getByText("New commits were pushed, so this was not sent.").waitFor();
  await page.locator(".banner").getByText("New commits were pushed.").waitFor();
  assert.deepEqual(did("POST", `/pulls/${hub.pull.number}/comments`).map((a) => a.body),
    [{ body: "Why this?", commit_id: headRefOid, path, line: 1087, side: "RIGHT" }]);
  assert.deepEqual(wrong, []);
});

test("the commits are listed, each is a tap away, and going back comes back to the list", async () => {
  const [first, second] = ["a", "9"].map((c) => c.repeat(40));
  const where = `/pr/${hub.repo}/${hub.pull.number}`;
  await signIn(where);
  await page.locator(".file .ln").first().waitFor();
  await button("3 commits", page.locator("header.pad")).tap();
  const list = page.locator(".commits");
  await list.locator("a.row", { hasText: "checks failed" }).waitFor();
  assert.deepEqual(await list.locator("a.row b").allInnerTexts(), ["Lock the file once", "Test the frontmatter", "Read the tree once"]);
  const place = () => page.evaluate(() => Math.round(window.scrollY));
  await page.waitForFunction(() => window.scrollY > 0);
  const left = await place();

  const one = page.locator(".one");
  const files = () => page.locator("section.file").count();
  /** Waits for the commit `title`, shown with its one file from its start. */
  const shows = async (title) => {
    await one.locator("h2", { hasText: title }).waitFor();
    await page.waitForFunction(() => document.querySelectorAll(".file .ln").length && !document.querySelector(".filling"));
    assert.equal(await files(), 1);
  };
  const top = async () => Math.round((await page.locator(".range").boundingBox()).y);
  await list.locator("a.row", { hasText: "Read the tree once" }).tap();
  await shows("Read the tree once");
  assert.equal(page.url(), `${origin}${where}?commit=${first}`);
  assert.ok(Math.abs(await top()) < 3, `at ${await top()}`);
  assert.equal(await one.locator(".message").innerText(), "It was read for <b>every</b> skill.");
  assert.match(await one.locator(".facts").innerText(), /1 of 3/);
  assert.match(await page.locator("section.file").innerText(), /frontmatter\.go/);
  await one.getByRole("link", { name: "Next commit" }).tap();
  await shows("Test the frontmatter");
  assert.equal(page.url(), `${origin}${where}?commit=${second}`);
  assert.ok(Math.abs(await top()) < 3, `at ${await top()}`);

  // Back through them, to where the list was left.
  await page.goBack();
  await shows("Read the tree once");
  await page.goBack();
  await one.waitFor({ state: "hidden" });
  await page.waitForFunction((all) => document.querySelectorAll("section.file").length === all, fixture.files.length);
  assert.equal(page.url(), origin + where);
  assert.ok(Math.abs(await place() - left) < 3, `at ${await place()}, left at ${left}`);
  assert.equal(await list.isVisible(), true);

  // A commit's address stays its own, here and as GitHub has it.
  await page.goForward();
  await shows("Read the tree once");
  await page.reload();
  await shows("Read the tree once");
  await one.getByRole("link", { name: "All changes" }).tap();
  await page.waitForFunction((all) => document.querySelectorAll("section.file").length === all, fixture.files.length);
  await page.goto(`${origin}/${hub.repo}/pull/${hub.pull.number}/commits/${second}`);
  await shows("Test the frontmatter");
  assert.equal(page.url(), `${origin}${where}?commit=${second}`);
  // Nothing is wider than the phone.
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), page.viewportSize().width);
  assert.deepEqual(wrong, []);
});

test("merging says how many commits it is of", async () => {
  hub.ready();
  await signIn(`/pr/${hub.repo}/${hub.pull.number}`);
  const merge = page.locator("#merge");
  await page.locator("#review h2", { hasText: "Your review of 3 commits" }).waitFor();
  await page.setViewportSize({ width: 360, height: 640 });
  const says = async (method, label, question) => {
    await merge.locator("select").selectOption(method);
    const go = button(label, merge);
    assert.ok((await go.boundingBox()).height < 50, `${label} is on one line`);
    await go.tap();
    await merge.getByText(question, { exact: true }).waitFor();
  };
  await says("MERGE", "Merge 3 commits", "Merge 3 commits into trunk?");
  await button("Cancel", merge).tap();
  await says("REBASE", "Rebase 3 commits and merge", "Rebase 3 commits onto trunk?");
  await button("Cancel", merge).tap();
  await says("SQUASH", "Squash 3 commits and merge", "Squash 3 commits into trunk?");
  // While it merges there is that to read, and nothing to press.
  let go;
  await page.route("**/act", async (route) => {
    await new Promise((end) => { go = end; });
    await route.continue();
  });
  await button("Merge", merge).tap();
  await merge.getByText("Merging 3 commits into trunk...").waitFor();
  assert.equal(await merge.locator("button, select, summary").count(), 0);
  assert.equal(await page.locator("#review[inert]").count(), 1);
  go();
  await merge.getByText("Merged into trunk.").waitFor();
  assert.equal(await page.locator("#review[inert]").count(), 0);
  await page.unroute("**/act");
  const [asked] = did("PUT", "/merge");
  assert.deepEqual([asked.body.merge_method, asked.body.sha], ["squash", hub.pull.headRefOid]);
  assert.deepEqual(wrong, []);
});

test("a stack is merged with what is below it, and followed to its end", async () => {
  hub.stacked();
  await signIn(`/pr/${hub.repo}/${hub.pull.number}`);
  const map = page.locator("#stack");
  await map.locator("a.layer").nth(2).waitFor();
  assert.deepEqual(await map.locator("a.layer b").allInnerTexts(), [`#${hub.pull.number} ${hub.pull.title.replaceAll("`", "")}`, "#11 The lower half", "trunk"]);
  const merge = page.locator("#merge");
  await button("Merge 2 pull requests", merge).tap();
  await merge.getByText(`Merge 5 commits of #11, #${hub.pull.number} into trunk`).waitFor();
  await button("Merge", merge).tap();
  await merge.getByText("Merged 2 pull requests.").waitFor();
  const [asked] = did("PUT", "/merge-async");
  assert.deepEqual([asked.body.sha, asked.body.merge_action, asked.body.bypass_rules], [hub.pull.headRefOid, "default", false]);
  assert.equal(await map.locator(".chip.merged").count(), 2);
  assert.deepEqual(wrong, []);
});

test("what is not there says so, and signing out ends the token", async () => {
  await signIn();
  await page.goto(`${origin}/pr/${hub.repo}/1`);
  const alert = page.locator("#view [role=alert]");
  await alert.waitFor();
  assert.match(await alert.innerText(), /Not found/);
  await page.goto(origin);
  assert.equal(hub.tokens.size, 1);
  // Browsers with much in their cache take long to clear it, which is not waited for.
  let cleared;
  const clearing = new Promise((asked) => {
    page.route("**/forget", async (route) => {
      asked();
      await new Promise((go) => { cleared = go; });
      await route.continue();
    });
  });
  await button("Sign out").click();
  await page.locator("a.button", { hasText: "Sign in" }).first().waitFor();
  await clearing;
  const forgot = page.waitForResponse((answer) => answer.url().endsWith("/forget"));
  cleared();
  assert.equal((await (await forgot).allHeaders())["clear-site-data"], '"cache"');
  assert.equal(hub.tokens.size, 0);
  assert.deepEqual(wrong, []);
});

test("pages open from what the worker keeps, and with the site gone", async () => {
  await signIn();
  const ready = () => page.evaluate(async () => {
    await navigator.serviceWorker.ready;
    const cache = await caches.open((await caches.keys())[0]);
    return (await cache.keys()).map((kept) => new URL(kept.url).pathname);
  });
  while ((await ready()).length < 5) {
    // The first page is kept when it is next opened.
    await page.goto(origin);
    await page.locator("a.row").first().waitFor();
  }
  assert.deepEqual((await ready()).sort(), ["/", "/app.css", "/app.js", "/icon.svg", "/shell"]);
  // The document, script, and styles of the next page are not waited for.
  const served = [];
  page.on("response", (answer) => served.push([new URL(answer.url()).pathname, answer.fromServiceWorker()]));
  const pull = `/pr/${hub.repo}/${hub.pull.number}`;
  await page.goto(origin + pull);
  await page.locator(".file .ln").first().waitFor();
  for (const name of [pull, "/app.js", "/app.css"]) {
    assert.deepEqual(served.filter(([path]) => path === name), [[name, true]]);
  }
  site.kill();
  await page.goto(origin);
  await page.locator("#view [role=alert]", { hasText: "The site could not be reached." }).waitFor();
  assert.deepEqual(wrong, []);
});

test("a repository's files are browsed without leaving the page", async () => {
  await signIn(`/code/${hub.repo}`);
  const node = (name) => page.locator(".tree").getByRole("treeitem", { name, exact: true });
  await page.locator(".readme h1", { hasText: "Tools" }).waitFor();
  await page.evaluate(() => { window.same = true; });
  await node("internal").tap();
  await node("greet.go").tap();
  await page.locator("#L3", { hasText: "func Greet" }).waitFor();
  assert.equal(new URL(page.url()).search, "?path=internal%2Fgreet.go");
  assert.equal(await node("internal").isVisible(), false, "the file has the room on a phone");
  await button("Files").tap();
  await node("cmd/gen").tap();
  await node("main.go").tap();
  await page.locator("#L1", { hasText: "package main" }).waitFor();
  await page.goBack();
  await page.locator("#L3", { hasText: "func Greet" }).waitFor();
  await page.goBack();
  await page.locator(".readme a", { hasText: "greet" }).tap();
  await page.locator("#L3.at").waitFor();
  assert.equal(await page.evaluate(() => window.same), true);
  assert.equal(did("GET", "/contents/internal/greet.go").length, 1);
  await page.locator(".latest", { hasText: "Greet everyone" }).waitFor();
  // Its own address leads there too.
  await page.goto(`${origin}/${hub.repo}/blob/HEAD/internal/greet.go#L1`);
  await page.locator("#L1.at").waitFor();
  assert.deepEqual(wrong, []);
});

test("a file is changed on the phone and committed", async () => {
  await signIn(`/code/${hub.repo}?path=internal/greet.go#L3`);
  await page.locator("#L3.at").waitFor();
  await page.locator(".marked").getByRole("button", { name: "Edit" }).tap();
  const box = page.locator("textarea.source");
  const text = await box.inputValue();
  assert.equal(await box.evaluate((e) => e.value.slice(e.selectionStart)), "func Greet() {}\n", "at the line that was chosen");
  // A line break keeps the indent, Tab adds to it, and both are undone as what is typed is.
  await box.evaluate((e) => { e.setSelectionRange(e.value.length, e.value.length); });
  for (const key of ["Tab", "x", "Enter", "Tab", "y"]) await page.keyboard.press(key);
  assert.equal(await box.inputValue(), `${text}  x\n    y`);
  await page.keyboard.press("Shift+Tab");
  assert.equal(await box.inputValue(), `${text}  x\n  y`);
  for (let n = 0; n < 9 && await box.inputValue() !== text; n++) await page.keyboard.press("Control+z");
  assert.equal(await box.inputValue(), text);
  await page.keyboard.press("Escape");
  await page.keyboard.press("Tab");
  assert.equal(await box.evaluate((e) => e === document.activeElement), false);
  await box.fill(text.replace("Greet()", "Greet(name string)"));
  // It is there after the page is left.
  await page.reload();
  await button("Go on").tap();
  await page.locator("textarea.source").waitFor();
  await button("Review").tap();
  await page.locator(".ln.add", { hasText: "Greet(name string)" }).waitFor();
  await page.getByLabel("Commit message").fill("Greet by name");
  await button("Commit").tap();
  await page.getByText("Committed as ddddddd to trunk.").waitFor();
  await page.locator("#L3", { hasText: "func Greet(name string) {}" }).waitFor();
  const [{ body }] = did("POST", "/graphql").filter(({ body: { query } }) => query.includes("createCommitOnBranch"));
  assert.deepEqual([body.variables.branch, body.variables.headline, body.variables.head], ["trunk", "Greet by name", "c".repeat(40)]);
  assert.deepEqual(wrong, []);
});

test("a file is renamed, deleted, and made on the phone", async () => {
  await signIn(`/code/${hub.repo}?path=internal/greet.go`);
  const more = page.getByRole("button", { name: "More for this file" });
  await more.tap();
  await button("Rename").tap();
  await page.getByLabel("Name of the file").fill("internal/hello/hi.go");
  assert.equal(await page.getByLabel("Commit message").inputValue(), "Rename greet.go to internal/hello/hi.go");
  await button("Commit").tap();
  await page.locator("h1", { hasText: "hi.go" }).waitFor();
  assert.equal(new URL(page.url()).search, "?path=internal%2Fhello%2Fhi.go");
  await page.locator("#L3", { hasText: "func Greet" }).waitFor();
  await more.tap();
  await button("Delete").tap();
  await page.locator(".deletes").getByRole("button", { name: "Delete" }).tap();
  // Nothing is left of its directories.
  await page.getByText("Deleted hi.go, committed as ddddddd to trunk.").waitFor();
  assert.equal(new URL(page.url()).search, "");
  await button("New file").tap();
  await page.keyboard.type("notes/one.txt");
  await page.locator("textarea.source").fill("one\n");
  await button("Review").tap();
  await button("Commit").tap();
  await page.locator("#L1", { hasText: "one" }).waitFor();
  await button("Files").tap();
  await page.locator(".tree").getByRole("treeitem", { name: "one.txt" }).waitFor();
  assert.deepEqual(wrong, []);
});
