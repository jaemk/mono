// The headless chrome or firefox of the browser checks.
//
// ACCEPTANCE_BROWSER is the browser binary; by default the first of
// google-chrome, chromium, and firefox found under /usr/bin. A path naming
// firefox is driven as firefox, anything else as chrome.

import assert from "node:assert/strict";
import fs from "node:fs";
import puppeteer from "puppeteer-core";

const BROWSER =
  process.env.ACCEPTANCE_BROWSER ||
  ["/usr/bin/google-chrome", "/usr/bin/chromium", "/usr/bin/chromium-browser", "/usr/bin/firefox"].find((p) =>
    fs.existsSync(p),
  );

/** Start the browser with a profile of its own, which `close` removes. */
export async function launch() {
  assert.ok(BROWSER, "no browser found; set ACCEPTANCE_BROWSER");
  const firefox = /firefox/.test(BROWSER);
  // a profile under the checkout, which a snap firefox can read (its /tmp is private)
  const cache = new URL("./node_modules/.cache/", import.meta.url).pathname;
  fs.mkdirSync(cache, { recursive: true });
  const profile = fs.mkdtempSync(`${cache}browser-`);
  const browser = await puppeteer.launch({
    browser: firefox ? "firefox" : "chrome",
    executablePath: BROWSER,
    headless: true,
    userDataDir: profile,
    args: firefox ? [] : ["--no-sandbox"],
  });
  const close = async () => {
    await browser.close();
    // its helpers end a moment after it, and may still write there
    fs.rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  };
  return { browser, close };
}
