// What the browser tests share: plume's own server on the throwaway database of bin/test-db.sh, a stand-in
// for the mail service, and people who each have a browser of their own.

const assert = require("node:assert/strict");
const { execFile, spawn } = require("node:child_process");
const { once } = require("node:events");
const { readFileSync } = require("node:fs");
const { createServer } = require("node:http");
const { join } = require("node:path");
const { promisify } = require("node:util");
const { chromium } = require("playwright-core");

const ROOT = join(__dirname, "../../..");
const WORDS = join(__dirname, "../assets/static/words");
const SIZES = { desktop: [1280, 900], phone: [390, 844], small: [320, 640] };

const state = {
  server: null,
  mail: null,
  browser: null,
  base: "",
  env: {},
  /** The emails that plume sent, as the mail service got them. */
  sent: [],
  contexts: [],
};

/** The words for `key` in a catalog, with `{name}` of `fields` put in. */
function wordsOf(locale) {
  const catalog = JSON.parse(readFileSync(join(WORDS, `${locale}.json`), "utf8"));
  return (key, fields = {}) => {
    assert.ok(key in catalog, `${locale}.json has ${key}`);
    return catalog[key].replace(/\{(\w+)\}/g, (all, name) => fields[name] ?? all);
  };
}
const en = wordsOf("en");
const fr = wordsOf("fr");

async function start() {
  state.mail = createServer(async (request, response) => {
    let text = "";
    for await (const chunk of request) text += chunk;
    state.sent.push(JSON.parse(text));
    response.writeHead(200, { "content-type": "application/json" });
    response.end('{"id":"1"}');
  });
  const ready = (server) => new Promise((done) => server.listen(0, "127.0.0.1", () => done(server.address().port)));
  const mailPort = await ready(state.mail);
  // a port that is free now, for plume to take
  const free = createServer();
  const port = await ready(free);
  await new Promise((done) => free.close(done));
  state.base = `http://127.0.0.1:${port}`;
  state.env = {
    ...process.env,
    PLUME_ENABLED: "true",
    PLUME_REAL_HOSTNAME: state.base,
    PLUME_RESEND_API_KEY: "a-key",
    PLUME_EMAIL_FROM: "Plume <plume@mail.test>",
    PLUME_RESEND_URL: `http://127.0.0.1:${mailPort}`,
  };
  state.server = spawn(process.env.SERVE, [`127.0.0.1:${port}`], {
    cwd: ROOT,
    env: state.env,
    stdio: ["ignore", "pipe", "inherit"],
  });
  const said = new Promise((done, fail) => {
    state.server.stdout.on("data", (data) => String(data).includes("listening") && done());
    state.server.once("exit", (code) => fail(new Error(`plume ended with ${code}`)));
  });
  await said;
  state.browser = await chromium.launch({ executablePath: process.env.CHROME || undefined });
}

async function stop() {
  await state.browser?.close();
  state.mail?.close();
  if (state.server && state.server.exitCode === null) {
    state.server.removeAllListeners("exit");
    state.server.kill();
    await once(state.server, "exit");
  }
}

/** What `mono plume ARGS` prints. */
async function operator(...args) {
  const { stdout } = await promisify(execFile)(process.env.SERVE, args, { cwd: ROOT, env: state.env });
  return stdout;
}

/** The address that an email has with `path` in it. */
const linkIn = (text, path) => text.split(/\s+/).find((word) => word.startsWith(`${state.base}${path}`));

/**
 * A browser of somebody's own. Errors on its pages, and requests to other sites, are in `page.errors`;
 * those that the server answers on purpose with a refusal aren't.
 */
async function browser({ locale = "en-US", size = "desktop", dark = false } = {}) {
  const [width, height] = SIZES[size];
  const context = await state.browser.newContext({
    baseURL: state.base,
    locale,
    viewport: { width, height },
    hasTouch: width < 600,
    colorScheme: dark ? "dark" : "light",
    reducedMotion: "reduce",
  });
  const page = await context.newPage();
  page.setDefaultTimeout(20_000);
  page.errors = [];
  page.on("pageerror", (error) => page.errors.push(error.message));
  page.on("console", (m) => {
    // a refusal (4xx) is logged by the browser itself
    if (m.type() === "error" && !/status of 4\d\d/.test(m.text())) page.errors.push(m.text());
  });
  page.on("request", (r) => {
    if (!r.url().startsWith(`${state.base}/`) && !r.url().startsWith("data:")) page.errors.push(`asked ${r.url()}`);
  });
  state.contexts.push(context);
  return page;
}

/** Wait until the page at the address is there, and its fonts. */
async function settled(page) {
  await page.locator("#main:not([aria-busy]) h1").first().waitFor();
  await page.evaluate(() => document.fonts.ready);
}

async function open(page, path) {
  await page.goto(path);
  await settled(page);
}

/** What is wrong with the page as it is now, as far as a script can tell. */
const flaws = (page) =>
  page.evaluate(() => {
    const found = [];
    const wide = document.documentElement.scrollWidth - document.documentElement.clientWidth;
    if (wide > 0) {
      const edge = document.documentElement.clientWidth;
      const over = [...document.querySelectorAll("body *")].filter((e) => e.getBoundingClientRect().right > edge + 1);
      found.push(`${wide}px too wide: ${over.slice(0, 3).map((e) => `${e.tagName}.${e.className}`)}`);
    }
    const headings = document.querySelectorAll("h1").length;
    if (headings !== 1) found.push(`${headings} first headings`);
    const shown = (e) => e.checkVisibility() && !e.closest("[hidden]");
    for (const e of document.querySelectorAll("a, button, input, select, textarea, summary")) {
      if (!shown(e)) continue;
      const name = e.getAttribute("aria-label") || [...(e.labels ?? [])].map((l) => l.textContent).join("") || e.textContent;
      if (!name.trim()) found.push(`no name: ${e.outerHTML.slice(0, 80)}`);
      const { width, height } = e.getBoundingClientRect();
      if (e.matches("button, input, select, textarea") && (height < 20 || width < 20)) {
        found.push(`too small to press (${width}x${height}): ${name}`);
      }
    }
    const ids = [...document.querySelectorAll("[id]")].map((e) => e.id);
    for (const id of ids) if (ids.indexOf(id) !== ids.lastIndexOf(id)) found.push(`twice: #${id}`);
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    while (walker.nextNode()) {
      const text = walker.currentNode.data.trim();
      if (/^[a-z_]+(\.[a-zA-Z0-9_]+)+$/.test(text) || /\{\w+\}|undefined|\bnull\b|NaN/.test(text)) {
        found.push(`not words: ${text}`);
      }
    }
    return found;
  });

/** Look over the page in every size and both themes, with a screenshot of each as `name`. */
async function look(page, name) {
  const before = page.viewportSize();
  for (const [size, [width, height]] of Object.entries(SIZES)) {
    await page.setViewportSize({ width, height });
    assert.deepEqual(await flaws(page), [], `${name}, ${size}`);
    for (const colorScheme of size === "small" ? ["light"] : ["light", "dark"]) {
      await page.emulateMedia({ colorScheme });
      await page.screenshot({ path: join(process.env.OUT, `${name}-${size}-${colorScheme}.png`), fullPage: true });
    }
  }
  await page.setViewportSize(before);
  await page.emulateMedia({ colorScheme: "light" });
  assert.deepEqual(page.errors, []);
}

/** The next email to `to` that `wanted` is true of. The sweeper sends them every 15 seconds. */
async function email(to, wanted = () => true) {
  const until = Date.now() + 40_000;
  for (;;) {
    const at = state.sent.findIndex((m) => m.to[0] === to && wanted(m));
    if (at >= 0) return state.sent.splice(at, 1)[0];
    assert.ok(Date.now() < until, `no email to ${to}; there were: ${state.sent.map((m) => m.subject).join("; ")}`);
    await new Promise((done) => setTimeout(done, 200));
  }
}

module.exports = { browser, email, en, flaws, fr, linkIn, look, open, operator, settled, SIZES, start, state, stop };
