// Draws the pages of detente.kominick.com on a phone (or `wide`) from fixture.json, a public
// pull request cut short, so a change to them can be looked at. Run by bin/detente-shots.sh:
//   node shots.cjs OUT_DIR [light|dark] [phone|wide]
const { chromium, devices } = require("playwright-core");
const fs = require("fs");
const path = require("path");

const assets = path.join(__dirname, "../../assets");
const fixture = JSON.parse(fs.readFileSync(path.join(__dirname, "fixture.json"), "utf8"));
const [out, scheme = "light", size = "phone"] = process.argv.slice(2);
const kinds = { js: "text/javascript", css: "text/css", html: "text/html", svg: "image/svg+xml" };

/** What the site answers at `url`, or nothing. */
function answer(url) {
  const at = url.pathname;
  if (at === "/api/me") return { login: "me", installed: true };
  if (at === "/api/who") return { login: "me" };
  if (at === "/api/pulls") return fixture.pulls;
  if (/^\/api\/pull\/[^/]+\/[^/]+\/\d+(\/said)?$/.test(at)) return fixture.pull;
  if (at.endsWith("/files")) return fixture.files;
  if (at.endsWith("/viewed")) return [fixture.files[1].path];
  if (at.endsWith("/commits")) return [{ sha: "a".repeat(40), message: "Speed up skill install" }];
  if (at.endsWith("/head")) return { headRefOid: fixture.pull.headRefOid, state: "OPEN" };
  if (at.endsWith("/changes")) return fixture.changes;
  if (at.endsWith("/tree")) return url.searchParams.get("path") ? fixture.blob : fixture.tree;
  return null;
}

(async () => {
  const browser = await chromium.launch({ executablePath: process.env.CHROME || undefined });
  const screen = size === "wide" ? { viewport: { width: 1280, height: 860 } } : devices["iPhone 14"];
  const context = await browser.newContext({ ...screen, colorScheme: scheme });
  const page = await context.newPage();
  let failed = false;
  page.on("pageerror", (error) => { failed = true; console.error(`error in the page: ${error.message}`); });
  await page.route("**/*", (route) => {
    const url = new URL(route.request().url());
    if (url.host !== "detente.test") return route.abort();
    if (url.pathname.startsWith("/api/")) {
      const body = answer(url);
      return route.fulfill({ status: body ? 200 : 404, contentType: "application/json", body: JSON.stringify(body || { error: "not in the fixture" }) });
    }
    const file = ["/app.js", "/app.css", "/icon.svg"].includes(url.pathname) ? url.pathname.slice(1) : "index.html";
    return route.fulfill({ contentType: kinds[file.split(".").pop()], body: fs.readFileSync(path.join(assets, file)) });
  });
  const shot = async (name) => {
    await page.waitForTimeout(300);
    await page.screenshot({ path: path.join(out, `${name}-${size}-${scheme}.png`) });
  };
  const open = async (where, until) => {
    await page.goto(`https://detente.test${where}`);
    await page.waitForSelector(until);
  };

  await open("/", "a.row");
  await shot("home");
  const { number } = fixture.pull;
  await open(`/pr/cli/cli/${number}`, ".ln");
  await shot("pull");
  await page.locator(".file").first().evaluate((e) => e.scrollIntoView());
  await shot("files");
  await page.locator(".thread").first().evaluate((e) => e.scrollIntoView({ block: "center" }));
  await shot("thread");
  if (size === "wide") {
    await page.evaluate(() => window.localStorage.setItem("detente:split", "on"));
    await open(`/pr/cli/cli/${number}`, ".pair");
    await page.locator(".file").nth(3).evaluate((e) => e.scrollIntoView());
    await shot("split");
  }
  await page.locator("#review").evaluate((e) => e.scrollIntoView());
  await shot("review");
  await open("/commit/cli/cli/ccccccc", ".ln");
  await shot("commit");
  await open("/code/cli/cli", "a.row");
  await shot("tree");
  await open("/code/cli/cli?path=internal/greet.go#L6", ".ln");
  await shot("code");
  await browser.close();
  process.exitCode = failed ? 1 : 0;
})();
