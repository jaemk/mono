// Post-deploy browser checks for the weather page: "Use my location", the
// search with its list of places and the saved places, a day's hours, and the radar. The browser's
// own location is a stand-in; the forecasts are weather.gov's, and the radar is the Iowa
// Environmental Mesonet's.
//
//   make acceptance
//   ACCEPTANCE_BASE=http://localhost:3000 node --test acceptance/outside.test.mjs
//
// See browser.mjs for ACCEPTANCE_BROWSER.

import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { launch } from "./browser.mjs";

const HOST = "outside.kominick.com";
const LOCAL = process.env.ACCEPTANCE_BASE;
const PHONE = { width: 390, height: 844, isMobile: true, hasTouch: true };

let browser;
let close;
let server;
let base = `https://${HOST}`;

/** The page is picked by hostname, so a local server is asked for it by name. */
function byName(req, res) {
  const headers = { ...req.headers, host: HOST };
  const asked = http
    .request(new URL(req.url, LOCAL), { method: req.method, headers }, (answer) => {
      res.writeHead(answer.statusCode, answer.headers);
      answer.pipe(res);
    })
    .on("error", () => res.writeHead(502).end());
  req.pipe(asked);
  // an answer that nobody reads would keep the tests from ending
  res.on("close", () => asked.destroy());
}

before(async () => {
  if (LOCAL) {
    server = http.createServer(byName);
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    base = `http://127.0.0.1:${server.address().port}`;
  }
  ({ browser, close } = await launch());
});

after(async () => {
  // first, as a server that is left open when closing the browser fails keeps the tests from ending
  server?.close();
  server?.closeAllConnections();
  await close?.();
});

/**
 * From the next page loaded on, the browser says it is at `position`, fails to
 * with an error `code`, or can't say at all. It says whether it is `allowed` to
 * without asking.
 */
const locate = (page, { position, code, allowed = false, after = 10 }) =>
  page.evaluateOnNewDocument(
    (position, code, allowed, after) => {
      const geolocation = {
        getCurrentPosition: (found, failed) => {
          const tell = () => (position ? found({ coords: position }) : failed({ code }));
          // "manual": the test says when, with `window.tell()`
          if (after === "manual") window.tell = tell;
          else setTimeout(tell, after);
        },
      };
      const stand = (name, value) => Object.defineProperty(navigator, name, { value, configurable: true });
      stand("geolocation", position || code ? geolocation : undefined);
      stand("permissions", { query: async () => ({ state: allowed ? "granted" : "prompt" }) });
    },
    position,
    code,
    allowed,
    after,
  );

/**
 * Keep the page to its own site: what it asks of others is answered with nothing. `answer` can give
 * the answer to a request of its path instead of the site.
 */
async function ownSiteOnly(page, answer) {
  const own = new URL(base).host;
  await page.setRequestInterception(true);
  page.on("request", (request) => {
    if (request.isInterceptResolutionHandled()) return;
    const url = request.url();
    const other = /^https?:/.test(url) && new URL(url).host !== own;
    const answered = answer?.(new URL(url).pathname);
    if (other) request.abort("blockedbyclient");
    else if (answered) request.respond(answered);
    else request.continue();
  });
}

/** Open the page in a browser of its own; see `locate` and `ownSiteOnly`. */
async function open(t, where, answer) {
  const context = await browser.createBrowserContext();
  t.after(() => context.close());
  const page = await context.newPage();
  await ownSiteOnly(page, answer);
  await page.setViewport(PHONE);
  await locate(page, where);
  await page.goto(`${base}/`, { waitUntil: "load" });
  return page;
}

const place = (page) => page.$eval("h1", (h) => h.textContent);
const shown = (page) => page.$eval("#locate", (b) => b.getClientRects().length > 0);
const press = (page, selector) => Promise.all([page.waitForNavigation(), page.click(selector)]);
const HOME = ".saved [value=home]";
const saved = (page) => page.$$eval(".saved [name=go]", (all) => all.map((b) => b.textContent));
const said = (page) => page.$eval("#located", (p) => p.textContent);

test("outside shows the weather where the visitor is, and goes back to Charlestown", async (t) => {
  const page = await open(t, { position: { latitude: 39.739235, longitude: -104.99025 } });
  assert.match(await place(page), /, RI$/);
  assert.ok(await shown(page));

  await press(page, "#locate");
  const there = new URL(page.url());
  assert.equal(there.pathname + there.search, "/?at=39.74,-104.99", "only the rounded spot is sent");
  assert.match(await place(page), /, CO$/);
  assert.ok(await page.$(".week"), "the week is listed");

  await page.goto(`${base}/`, { waitUntil: "load" });
  assert.match(await place(page), /, CO$/, "it is remembered");
  await press(page, HOME);
  assert.equal(new URL(page.url()).search, "");
  assert.match(await place(page), /, RI$/);
});

test("outside finds a town, and saves and removes it", async (t) => {
  const page = await open(t, {});
  await page.setViewport({ ...PHONE, width: 320 });
  const fits = async () => {
    const wide = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
    assert.ok(wide <= 0, `${wide}px wider than the screen`);
  };
  const search = async (text) => {
    await page.$eval(".find input", (i) => (i.value = ""));
    await page.type(".find input", text);
    await press(page, ".find button");
    await fits();
  };
  await search("Denver, CO");
  await press(page, ".found li:first-child button");
  assert.match(new URL(page.url()).search, /^\?at=39\.7\d*,-10\d\.\d+$/);
  assert.equal(await place(page), "Denver, CO");
  await press(page, ".saved [name=save]");
  assert.deepEqual(await saved(page), ["Charlestown, RI", "Denver, CO"]);
  assert.equal(await page.$eval(".saved [aria-current]", (b) => b.textContent), "Denver, CO");
  await fits();

  await search("Newport RI");
  assert.match(await page.$eval(".found li:first-child", (l) => l.textContent), /Newport, RI/);
  await press(page, ".found li:first-child button");
  await page.goto(`${base}/`, { waitUntil: "load" });
  assert.equal(await place(page), "Newport, RI", "the one chosen last");
  assert.deepEqual(await saved(page), ["Charlestown, RI", "Denver, CO"]);

  await press(page, ".saved [name=go]:nth-of-type(2)");
  assert.equal(await place(page), "Denver, CO");
  await press(page, ".saved [name=remove]");
  assert.deepEqual(await saved(page), ["Charlestown, RI"]);

  await search("Qqqqqxz");
  assert.match(await place(page), /^No place found/);
});

const INPUT = ".find input";
const LIST = "#place-list";

/** What a screen reader is told of the search field and its list. */
const combo = (page) =>
  page.evaluate(() => {
    const input = document.querySelector(".find input");
    const list = document.getElementById("place-list");
    const box = list.parentElement;
    const none = box.querySelector(".none");
    const options = [...list.children];
    return {
      boxHidden: box.hidden,
      none: none.hidden ? null : none.textContent,
      noneInList: list.contains(none),
      role: input.getAttribute("role"),
      expanded: input.getAttribute("aria-expanded"),
      controls: input.getAttribute("aria-controls"),
      autocomplete: input.getAttribute("aria-autocomplete"),
      activedescendant: input.getAttribute("aria-activedescendant"),
      listRole: list.getAttribute("role"),
      hidden: list.hidden,
      roles: [...new Set(options.map((o) => o.getAttribute("role")))],
      selected: options.map((o) => o.getAttribute("aria-selected")),
      ids: options.map((o) => o.id),
      names: options.map((o) => o.querySelector("b").textContent),
      said: document.querySelector(".find [role=status]").textContent,
      focused: document.activeElement === input,
    };
  });
const opened = (page) => page.waitForSelector(`${LIST}:not([hidden])`);
const closed = async (page) => {
  const { boxHidden, hidden, none, expanded, activedescendant, said } = await combo(page);
  assert.deepEqual([boxHidden, hidden, none, expanded, activedescendant, said], [true, true, null, "false", null, ""]);
};
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Make the page's own fetch of the lists record what it asks for, and `answer` some of them: a
 * function of the text that gives a list to answer with after `after` milliseconds, or "fail". Its
 * places are as the page has them, `{ name: "A, XX", at: "1,1", county }`.
 */
const spy = (page, answer = () => null) =>
  page.evaluateOnNewDocument(`{
    const { fetch } = window;
    const answer = ${answer};
    window.asked = [];
    window.fetch = (url, ...rest) => {
      const text = decodeURIComponent(String(url).split("q=")[1] ?? "");
      if (!String(url).startsWith("/places?")) return fetch(url, ...rest);
      window.asked.push(text);
      const made = answer(text);
      if (made === "fail") return Promise.reject(new TypeError("offline"));
      if (!made) return fetch(url, ...rest);
      const places = made.places.map((place) => {
        const [name, state] = place.name.split(", ");
        const [lat, long] = place.at.split(",").map(Number);
        return { name, state, county: place.county ?? null, zip: null, lat, long, population: null };
      });
      return new Promise((resolve) => setTimeout(() => resolve(Response.json({ places })), made.after));
    };
  }`);
const asked = (page) => page.evaluate(() => window.asked);

/** Open the page with the search's fetches spied on, see `spy`. */
async function searching(t, answer, width = 390) {
  const context = await browser.createBrowserContext();
  t.after(() => context.close());
  const page = await context.newPage();
  await ownSiteOnly(page);
  await page.setViewport({ ...PHONE, width });
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  t.after(() => assert.deepEqual(errors, []));
  await spy(page, answer);
  await page.goto(`${base}/`, { waitUntil: "load" });
  return page;
}
const enter = (page) => Promise.all([page.waitForNavigation(), page.keyboard.press("Enter")]);

test("outside lists places while a search is typed, and goes to the one chosen with the keys", async (t) => {
  const page = await searching(t);
  const start = await combo(page);
  assert.deepEqual(
    [start.role, start.expanded, start.controls, start.autocomplete, start.activedescendant, start.listRole, start.hidden],
    ["combobox", "false", "place-list", "list", null, "listbox", true],
  );

  await page.type(INPUT, "n");
  await wait(400);
  assert.deepEqual(await asked(page), [], "one letter is too few");
  await page.type(INPUT, "ewport, R");
  await opened(page);
  const list = await combo(page);
  assert.equal(list.expanded, "true");
  assert.equal(list.activedescendant, null, "none is chosen until a key says so");
  assert.ok(list.names.length > 0 && list.names.length <= 8);
  assert.deepEqual(list.roles, ["option"]);
  assert.ok(list.selected.every((s) => s === "false"));
  assert.match(list.said, /^\d+ places? found$/);
  assert.equal(list.said, `${list.names.length} ${list.names.length === 1 ? "place" : "places"} found`);
  assert.equal(list.focused, true, "the field keeps the keys");
  const rows = await page.$$eval(`${LIST} li`, (all) => all.map((o) => o.getBoundingClientRect().height));
  assert.ok(rows.every((h) => h >= 44), `rows are ${rows} pixels high`);
  const county = await page.$eval(`${LIST} li span`, (s) => s.textContent);
  assert.match(county, / County$/);

  await page.keyboard.press("ArrowDown");
  let now = await combo(page);
  assert.deepEqual([now.selected.indexOf("true"), now.activedescendant], [0, now.ids[0]]);
  // the pointer doesn't take it from the keys
  await (await page.$(`${LIST} li:nth-child(2)`)).hover();
  assert.equal((await combo(page)).selected.indexOf("true"), 0);
  await page.keyboard.press("ArrowUp");
  now = await combo(page);
  assert.equal(now.selected.indexOf("true"), now.ids.length - 1, "up from the first wraps");
  assert.equal(now.activedescendant, now.ids.at(-1));
  await page.keyboard.press("ArrowDown");
  assert.equal((await combo(page)).selected.indexOf("true"), 0, "down from the last wraps");
  assert.equal((await combo(page)).selected.filter((s) => s === "true").length, 1);

  assert.equal(await page.$eval(`${LIST} li[aria-selected=true] b`, (b) => b.textContent), "Newport, RI");
  await enter(page);
  assert.equal(await place(page), "Newport, RI");
  assert.match(new URL(page.url()).search, /^\?at=41\.\d+,-71\.\d+$/);
  await page.goto(`${base}/`, { waitUntil: "load" });
  assert.equal(await place(page), "Newport, RI", "it is remembered");
});

test("outside goes to the place that is tapped, and keeps its ZIP code in the name", async (t) => {
  const page = await searching(t);
  await page.type(INPUT, "02813");
  await opened(page);
  assert.deepEqual((await combo(page)).names, ["Charlestown, RI 02813"]);
  await Promise.all([page.waitForNavigation(), (await page.$(`${LIST} li`)).tap()]);
  assert.equal(await place(page), "Charlestown, RI 02813");
  assert.match(new URL(page.url()).search, /^\?at=41\.\d+,-71\.\d+$/);
});

test("outside tells two places of one town found by their ZIP codes apart", async (t) => {
  const page = await searching(t);
  const choose = async (zip) => {
    await page.$eval(INPUT, (i) => (i.value = ""));
    await page.type(INPUT, zip);
    await opened(page);
    await Promise.all([page.waitForNavigation(), page.click(`${LIST} li`)]);
    await press(page, ".saved [name=save]");
  };
  await choose("02903");
  await choose("02906");
  const names = await saved(page);
  assert.equal(names.length, 3);
  assert.deepEqual(names.slice(1), ["Providence, RI 02903", "Providence, RI 02906"]);
  assert.equal(await place(page), "Providence, RI 02906");
  assert.equal(await page.$eval(".saved [aria-current]", (b) => b.textContent), "Providence, RI 02906");
});

/**
 * Keep the page from leaving when a place is chosen, as it would when the server is slow. Gives
 * the places that were chosen, as the page sends them (the page's own form submissions), and the
 * POSTs that the browser made (what is under the list, when it is pressed).
 */
async function holdChoices(page) {
  await page.evaluate(() => {
    window.chosen = [];
    HTMLFormElement.prototype.submit = function () {
      window.chosen.push(this.elements.go.value);
    };
  });
  const posts = [];
  page.on("request", (request) => request.method() === "POST" && posts.push(request.url()));
  return { chosen: () => page.evaluate(() => window.chosen), posts };
}

test("outside cuts a name that is too long to keep before its state", async (t) => {
  const long = (text) => ({ after: 10, places: [{ name: `${text} ${"x".repeat(80)}, RI`, at: "41.491,-71.309" }] });
  const page = await searching(t, long);
  const held = await holdChoices(page);
  await page.type(INPUT, "newport");
  await opened(page);
  await page.click(`${LIST} li`);
  const [go] = await held.chosen();
  assert.equal(go, `41.491,-71.309 newport ${"x".repeat(48)}, RI`);
  assert.equal(go.length - "41.491,-71.309 ".length, 60);
});

/** Double click on `selector`. */
async function doubleClick(page, selector) {
  const row = await page.$(selector);
  const box = await row.boundingBox();
  await page.mouse.click(box.x + 20, box.y + box.height / 2, { count: 2 });
  await wait(300);
}

test("outside takes the first click on a place only, and leaves the list there", async (t) => {
  const page = await searching(t);
  // with a place saved, there are buttons under the list
  await page.goto(`${base}/?at=39.74,-104.99`, { waitUntil: "load" });
  await press(page, ".saved [name=save]");
  await page.type(INPUT, "Newport, RI");
  await opened(page);
  const wanted = await page.$eval(`${LIST} li`, (o) => [o.querySelector("b").textContent, o.id]);
  const held = await holdChoices(page);
  await doubleClick(page, `${LIST} li:first-child`);
  assert.deepEqual(held.posts, [], "what is under the list wasn't pressed");
  const [go, ...more] = await held.chosen();
  assert.deepEqual(more, [], "one choice");
  assert.match(go, /^41\.\d+,-71\.\d+ /);
  assert.equal(go.split(" ").slice(1).join(" "), wanted[0]);
  assert.equal((await combo(page)).hidden, false, "the list stays until the page is gone");
  // nor do the keys do more, or close it
  await page.keyboard.press("Enter");
  await page.keyboard.press("Tab");
  await wait(300);
  assert.equal((await held.chosen()).length, 1);
  assert.deepEqual(held.posts, []);
  assert.equal((await combo(page)).hidden, false);
  // Escape stops the load in a browser: the field is free then
  await page.focus(INPUT);
  await page.keyboard.press("Escape");
  await closed(page);
  assert.equal((await held.chosen()).length, 1);
});

test("outside closes the list with Escape, Tab, and leaving, and asks once for a text", async (t) => {
  const page = await searching(t);
  await page.type(INPUT, "newp");
  await opened(page);
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Escape");
  await closed(page);
  assert.equal(await page.$eval(INPUT, (i) => i.value), "newp", "the field is kept while a list is closed");
  assert.equal((await combo(page)).focused, true);

  // the same text is not asked for again
  await page.keyboard.press("ArrowDown");
  await opened(page);
  assert.deepEqual(await asked(page), ["newp"]);
  assert.equal((await combo(page)).activedescendant, null);
  await page.keyboard.press("Tab");
  await closed(page);

  await page.focus(INPUT);
  await page.keyboard.press("Backspace");
  await opened(page);
  await page.click("h1");
  await closed(page);
  assert.deepEqual(await asked(page), ["newp", "new"]);

  // shorter than two letters closes it
  await page.focus(INPUT);
  await page.keyboard.press("ArrowDown");
  await opened(page);
  await page.evaluate(() => {
    const input = document.querySelector(".find input");
    input.value = "n";
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await closed(page);
});

test("outside opens the results when Enter is pressed with none chosen", async (t) => {
  const page = await searching(t);
  await page.type(INPUT, "Denver, CO");
  await opened(page);
  await enter(page);
  assert.equal(new URL(page.url()).searchParams.get("q"), "Denver, CO");
  assert.match(await place(page), /^Places found for Denver, CO$/);
  await page.waitForSelector(".found li");
  assert.match(await page.$eval(".found footer", (f) => f.textContent), /GeoNames/);
  await closed(page);
});

test("outside doesn't show an answer that is out of date", async (t) => {
  const late = (text) =>
    text === "ne" ? { after: 1000, places: [{ name: "Late, XX", at: "1,1", county: "Old" }] } : null;
  const page = await searching(t, late);
  await page.type(INPUT, "ne");
  await wait(300);
  assert.deepEqual(await asked(page), ["ne"]);
  await page.type(INPUT, "wport");
  await opened(page);
  assert.equal((await combo(page)).names[0], "Newport, RI");
  await wait(1200);
  const { names } = await combo(page);
  assert.ok(!names.includes("Late, XX"), names.join());

  // and not once it is closed either
  const slow = await searching(t, (text) => ({ after: 600, places: [{ name: "Slow, XX", at: "1,1", county: "Old" }] }));
  await slow.type(INPUT, "ab");
  await wait(300);
  await slow.keyboard.press("Tab");
  await wait(900);
  assert.equal((await combo(slow)).hidden, true);
});

/** Say to the page, as a keyboard does, that `text` is a word that is still being composed. */
async function compose(page, text) {
  const client = await page.createCDPSession();
  await client.send("Input.imeSetComposition", { text, selectionStart: text.length, selectionEnd: text.length });
  return client;
}

test("outside lists places for a word that is still being composed", async (t) => {
  const page = await searching(t);
  await page.focus(INPUT);
  await compose(page, "newport");
  await opened(page);
  assert.deepEqual(await asked(page), ["newport"]);
  assert.equal((await combo(page)).names[0], "Newport, RI");
});

test("outside leaves Enter, the arrows, and Escape to a keyboard that composes", async (t) => {
  const page = await searching(t);
  await page.type(INPUT, "newport");
  await opened(page);
  await page.keyboard.press("ArrowDown");
  const marked = (await combo(page)).selected.indexOf("true");
  assert.equal(marked, 0);
  const posted = [];
  page.on("request", (request) => {
    if (request.method() === "POST") posted.push(request.postData());
  });
  // as the browser says them while a word is composed
  const press = (key, keyCode) =>
    page.$eval(
      INPUT,
      (input, key, keyCode) => {
        const event = new KeyboardEvent("keydown", { key, keyCode, isComposing: true, bubbles: true, cancelable: true });
        input.dispatchEvent(event);
        return event.defaultPrevented;
      },
      key,
      keyCode,
    );
  for (const [key, keyCode] of [["Enter", 13], ["ArrowDown", 40], ["ArrowUp", 38], ["Escape", 27], ["Tab", 9]]) {
    assert.equal(await press(key, keyCode), false, key);
  }
  await wait(300);
  assert.deepEqual(posted, []);
  const now = await combo(page);
  assert.equal(now.hidden, false);
  assert.equal(now.selected.indexOf("true"), marked);
});

test("outside shows no old list when the page is restored, and keeps one that is open when it loads", async (t) => {
  const page = await searching(t);
  await page.type(INPUT, "newport");
  await opened(page);
  // the first showing of a page is not coming back to it
  await page.evaluate(() => dispatchEvent(new PageTransitionEvent("pageshow", { persisted: false })));
  assert.equal((await combo(page)).hidden, false);
  await page.evaluate(() => dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true })));
  await closed(page);
  // and the field gives the list again when it is clicked
  await page.click(INPUT);
  await opened(page);
});

test("outside keeps what is typed while an answer is on its way from opening a list that was closed", async (t) => {
  const slow = (text) => ({ after: 600, places: [{ name: "Slow, XX", at: "1,1", county: "Old" }] });
  for (const close of ["Escape", "Tab", "click"]) {
    const page = await searching(t, slow);
    await page.type(INPUT, "ab");
    await wait(300);
    if (close === "click") await page.click("h1");
    else await page.keyboard.press(close);
    assert.equal(await page.$eval(INPUT, (i) => i.value), "ab", `${close} leaves the field`);
    await wait(700);
    await closed(page);
  }

  // and a choice leaves the list as it was chosen from
  const page = await searching(t, (text) => ({
    after: text === "new" ? 600 : 10,
    places: [{ name: `${text}, XX`, at: "1,1" }],
  }));
  await holdChoices(page);
  await page.type(INPUT, "ne");
  await opened(page);
  await page.type(INPUT, "w");
  await wait(300);
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Enter");
  await wait(800);
  assert.deepEqual((await combo(page)).names, ["ne, XX"]);
});

test("outside closes the list when the search is made, as the page may stay", async (t) => {
  const page = await searching(t);
  await page.evaluate(() => document.querySelector(".find").addEventListener("submit", (e) => e.preventDefault()));
  await page.type(INPUT, "newport");
  await opened(page);
  await page.keyboard.press("Enter");
  await closed(page);
});

test("outside brings the list back for a click in the field, and the down arrow", async (t) => {
  const page = await searching(t);
  await page.focus(INPUT);
  await wait(300);
  assert.deepEqual(await asked(page), [], "nothing is asked for when the field gets the focus");
  await page.type(INPUT, "newp");
  await opened(page);
  // clicking while it is open doesn't close it, nor ask again
  await page.click(INPUT);
  await wait(300);
  assert.equal((await combo(page)).hidden, false);
  assert.deepEqual(await asked(page), ["newp"]);
  await page.keyboard.press("Escape");
  await closed(page);
  await page.click(INPUT);
  await opened(page);
  await page.click("h1");
  await closed(page);
  // a tap
  const field = await (await page.$(INPUT)).boundingBox();
  await page.touchscreen.tap(field.x + 30, field.y + field.height / 2);
  await opened(page);
  assert.deepEqual(await asked(page), ["newp"], "the answer was kept");
  await page.keyboard.press("Escape");
  await page.keyboard.press("ArrowDown");
  await opened(page);
  assert.equal((await combo(page)).activedescendant, null);

  // on the results page, where the field has what was searched for
  await page.goto(`${base}/?q=Denver`, { waitUntil: "load" });
  await wait(300);
  await closed(page);
  await page.click(INPUT);
  await opened(page);
  assert.equal((await combo(page)).names[0], "Denver, CO");
});

test("outside says when no place is found, in the box of the list and not as a place", async (t) => {
  const page = await searching(t);
  await page.type(INPUT, "Qqqqqxz");
  await page.waitForFunction(() => !document.querySelector("#place-list").parentElement.hidden);
  const none = await combo(page);
  assert.deepEqual(
    [none.boxHidden, none.hidden, none.none, none.noneInList, none.expanded, none.said, none.names],
    [false, true, "No places found", false, "false", "No places found", []],
  );
  const box = await page.$eval(".suggestions .none", (p) => [p.getBoundingClientRect().height, getComputedStyle(p).cursor]);
  assert.ok(box[0] > 0 && box[1] !== "pointer");
  // pressing it does nothing and keeps the field's focus
  await page.click(".suggestions .none");
  assert.equal((await combo(page)).focused, true);
  assert.deepEqual(await page.$$("#place-list li"), []);
  // it closes as the list does
  await page.keyboard.press("Escape");
  await closed(page);
  await page.click(INPUT);
  assert.equal((await combo(page)).none, "No places found");
  await page.keyboard.press("Tab");
  await closed(page);
  await page.focus(INPUT);
  await page.keyboard.press("ArrowDown");
  assert.equal((await combo(page)).none, "No places found");
  await page.evaluate(() => {
    const input = document.querySelector(".find input");
    input.value = "q";
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await closed(page);
  assert.equal((await asked(page)).length, 1);
});

test("outside tells a screen reader of the places only when they change", async (t) => {
  const same = () => ({ after: 10, places: [{ name: "A, XX", at: "1,1" }, { name: "B, XX", at: "2,2" }] });
  const page = await searching(t, same);
  await page.evaluate(() => {
    window.changes = 0;
    new MutationObserver((all) => (window.changes += all.length)).observe(document.querySelector(".find [role=status]"), {
      childList: true,
      characterData: true,
      subtree: true,
    });
  });
  await page.type(INPUT, "ab");
  await opened(page);
  await page.type(INPUT, "c");
  await wait(400);
  await page.type(INPUT, "d");
  await wait(400);
  assert.deepEqual(await asked(page), ["ab", "abc", "abcd"]);
  assert.equal(await page.evaluate(() => window.changes), 1);
  assert.equal((await combo(page)).said, "2 places found");
});

test("outside keeps the place that is marked when the next answer has it too", async (t) => {
  const answer = (text) => {
    const answers = {
      ne: [["A, XX", "1,1"], ["B, XX", "2,2"], ["C, XX", "3,3"]],
      new: [["B, XX", "2,2"], ["A, XX", "1,1"]],
      newp: [["C, XX", "3,3"], ["D, XX", "4,4"]],
    };
    return { after: 10, places: (answers[text] ?? []).map(([name, at]) => ({ name, at })) };
  };
  const page = await searching(t, answer);
  await page.type(INPUT, "ne");
  await opened(page);
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("ArrowDown");
  const marked = async () => {
    const { names, selected, activedescendant, ids } = await combo(page);
    const at = selected.indexOf("true");
    return [names[at], activedescendant === ids[at]];
  };
  assert.deepEqual(await marked(), ["B, XX", true]);
  await page.type(INPUT, "w");
  await page.waitForFunction(() => document.querySelector("#place-list li b").textContent === "B, XX");
  assert.deepEqual(await marked(), ["B, XX", true], "it is the same place, on another row");
  // a place that isn't in the next answer isn't marked
  await page.type(INPUT, "p");
  await page.waitForFunction(() => document.querySelector("#place-list li b").textContent === "C, XX");
  assert.equal((await combo(page)).selected.indexOf("true"), -1);
  assert.equal((await combo(page)).activedescendant, null);
});

test("outside shows an answer while the keys go on, but never one for an earlier text after a later one", async (t) => {
  // every answer takes 300 ms, and a key comes every 200: no answer is for the text that is there
  const page = await searching(t, (text) => ({ after: 300, places: [{ name: `${text}, XX`, at: "1,1" }] }));
  await page.focus(INPUT);
  const typing = page.keyboard.type("newport", { delay: 200 });
  await wait(1000);
  assert.equal((await combo(page)).boxHidden, false, "the list is there before the last key");
  await typing;
  await page.waitForFunction(() => document.querySelector("#place-list li b")?.textContent === "newport, XX");
  // a key that comes a little early or late may share its search with the next
  const sent = (await asked(page)).length;
  assert.ok(sent >= 3 && sent <= 6, `${sent} searches`);

  // the answer for the later text comes first
  const late = await searching(t, (text) => ({ after: text === "ne" ? 800 : 10, places: [{ name: `${text}, XX`, at: "1,1" }] }));
  await late.type(INPUT, "ne");
  await wait(250);
  await late.type(INPUT, "w");
  await late.waitForFunction(() => document.querySelector("#place-list li b")?.textContent === "new, XX");
  await wait(900);
  assert.deepEqual((await combo(late)).names, ["new, XX"]);
});

test("outside lists places again when the field is used after a place was chosen", async (t) => {
  const page = await searching(t);
  const held = await holdChoices(page);
  await page.type(INPUT, "newport");
  await opened(page);
  await page.click(`${LIST} li`);
  assert.equal((await held.chosen()).length, 1);

  // typing frees the field, and the list is the one of what is there now
  await page.keyboard.press("Backspace");
  await page.waitForFunction(() => window.asked.length === 2);
  assert.deepEqual(await asked(page), ["newport", "newpor"]);
  await wait(200);
  await page.click(`${LIST} li:nth-child(2)`);
  assert.equal((await held.chosen()).length, 2, "a place can be chosen again");
  assert.deepEqual(held.posts, []);

  // so does Escape, which the browser takes to stop the page from loading, and keeps to itself
  await page.focus(INPUT);
  const prevented = await page.$eval(INPUT, (input) => {
    const event = new KeyboardEvent("keydown", { key: "Escape", keyCode: 27, bubbles: true, cancelable: true });
    input.dispatchEvent(event);
    return event.defaultPrevented;
  });
  assert.equal(prevented, false, "Escape is left to the browser");
  await closed(page);
  await page.keyboard.press("Backspace");
  await opened(page);
  await page.click(`${LIST} li`);
  assert.equal((await held.chosen()).length, 3);
  // the second click while the page loads sends nothing
  await page.click(`${LIST} li`);
  await wait(300);
  assert.equal((await held.chosen()).length, 3);
});

test("outside lists places again when the page was restored and the field is typed in", async (t) => {
  const page = await searching(t);
  await page.type(INPUT, "newport");
  await opened(page);
  await page.evaluate(() => dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true })));
  await closed(page);
  await page.keyboard.press("Backspace");
  await opened(page);
  assert.deepEqual(await asked(page), ["newport", "newpor"]);
  // the old answers are gone: the first text is asked for again
  await page.keyboard.type("t");
  await page.waitForFunction(() => window.asked.length === 3);
  assert.deepEqual(await asked(page), ["newport", "newpor", "newport"]);
});

test("outside doesn't let the answer for a longer text replace the list of one that was typed again", async (t) => {
  const page = await searching(t, (text) => ({
    after: text === "new" ? 800 : 10,
    places: [{ name: `${text}, XX`, at: "1,1" }],
  }));
  await page.type(INPUT, "ne");
  await page.waitForFunction(() => document.querySelector("#place-list li b")?.textContent === "ne, XX");
  await page.type(INPUT, "w");
  await wait(300);
  assert.deepEqual(await asked(page), ["ne", "new"]);
  await page.keyboard.press("Backspace");
  await page.waitForFunction(() => document.querySelector("#place-list li b")?.textContent === "ne, XX");
  await wait(900);
  assert.deepEqual((await combo(page)).names, ["ne, XX"], "the late answer is not shown");
});

test("outside asks again for a text that was typed again while an older answer is shown", async (t) => {
  const page = await searching(t, (text) => ({
    after: text === "new" ? 800 : 10,
    places: [{ name: `${text}, XX`, at: "1,1" }],
  }));
  await page.type(INPUT, "ne");
  await page.waitForFunction(() => document.querySelector("#place-list li b")?.textContent === "ne, XX");
  await page.type(INPUT, "w");
  await wait(300);
  // the list goes back to the text that is there, and the answer for "new" is still on its way
  await page.keyboard.press("Backspace");
  await page.waitForFunction(() => document.querySelector("#place-list li b")?.textContent === "ne, XX");
  await page.type(INPUT, "w");
  await page.waitForFunction(() => document.querySelector("#place-list li b")?.textContent === "new, XX");
  assert.deepEqual(await asked(page), ["ne", "new", "new"], "it asked again");
});

test("outside asks for nothing and shows nothing for one or two digits", async (t) => {
  const page = await searching(t);
  await page.type(INPUT, "0");
  await wait(400);
  await page.keyboard.type("2");
  await wait(400);
  assert.deepEqual(await asked(page), []);
  await closed(page);
  // a click and the down arrow don't ask either
  await page.click(INPUT);
  await page.keyboard.press("ArrowDown");
  await wait(300);
  assert.deepEqual(await asked(page), []);
  await closed(page);
  await page.keyboard.type("8");
  await opened(page);
  assert.deepEqual(await asked(page), ["028"]);
  assert.ok((await combo(page)).names.length > 0);
  // back to two digits, the list is gone
  await page.keyboard.press("Backspace");
  await closed(page);
});

test("outside asks again with the down arrow after a request failed", async (t) => {
  const once = () => {
    window.tries = (window.tries ?? 0) + 1;
    return window.tries === 1 ? "fail" : null;
  };
  const page = await searching(t, once);
  await page.type(INPUT, "newp");
  await wait(500);
  assert.deepEqual(await asked(page), ["newp"]);
  await closed(page);
  await page.keyboard.press("ArrowDown");
  await opened(page);
  assert.deepEqual(await asked(page), ["newp", "newp"]);
});

test("outside leaves Enter to the form when the keyboard says 229 but is not composing", async (t) => {
  const page = await searching(t);
  const held = await holdChoices(page);
  await page.type(INPUT, "newport");
  await opened(page);
  await page.keyboard.press("ArrowDown");
  const prevented = await page.$eval(INPUT, (input) => {
    const event = new KeyboardEvent("keydown", {
      key: "Enter",
      keyCode: 229,
      isComposing: false,
      bubbles: true,
      cancelable: true,
    });
    input.dispatchEvent(event);
    return event.defaultPrevented;
  });
  await wait(300);
  assert.equal(prevented, false);
  assert.deepEqual(await held.chosen(), [], "nothing is chosen");
  assert.equal((await combo(page)).hidden, false);
});

test("outside sends what is typed as it is typed, and the server reads it so", async (t) => {
  const page = await searching(t);
  const seen = [];
  page.on("response", async (response) => {
    if (new URL(response.url()).pathname === "/places") seen.push([response.url(), response.status()]);
  });
  await page.type(INPUT, "a&b#c%");
  await wait(600);
  assert.equal(seen.length, 1);
  assert.equal(new URL(seen[0][0]).search, "?q=a%26b%23c%25");
  assert.equal(seen[0][1], 200);
  assert.deepEqual(await asked(page), ["a&b#c%"]);
});

test("outside finds places with the form alone when scripts are off", async (t) => {
  const page = await open(t, {});
  await page.setJavaScriptEnabled(false);
  await page.goto(`${base}/`, { waitUntil: "load" });
  assert.equal(await page.$("#place-list"), null, "the list is not made");
  await page.type(INPUT, "Denver, CO");
  await enter(page);
  assert.equal(new URL(page.url()).searchParams.get("q"), "Denver, CO");
  assert.ok(await page.$(".found li"), "the places are in the page");
});

test("outside asks once for text that is typed at once", async (t) => {
  const page = await searching(t);
  await page.type(INPUT, "newport");
  await wait(500);
  assert.deepEqual(await asked(page), ["newport"]);
});

test("outside scrolls to the place that is marked", async (t) => {
  const page = await searching(t);
  await page.setViewport({ ...PHONE, height: 330 });
  await page.type(INPUT, "Spring");
  await opened(page);
  const inView = () =>
    // (a fraction of a pixel is the page rounding its rows)
    page.$$eval(`${LIST} li[aria-selected=true]`, (rows) => rows.map((r) => r.getBoundingClientRect().bottom <= innerHeight + 1));
  await page.keyboard.press("ArrowUp");
  assert.deepEqual(await inView(), [true], "the last of the places is in view");
  assert.ok((await page.evaluate(() => scrollY)) > 0);
});

test("outside marks the place that is marked in forced colors without a color of its own", async (t) => {
  const page = await searching(t);
  await page.emulateMediaFeatures([{ name: "forced-colors", value: "active" }]);
  await page.type(INPUT, "Spring");
  await opened(page);
  await page.keyboard.press("ArrowDown");
  const colors = await page.$$eval(`${LIST} li`, (rows) => {
    const canvas = getComputedStyle(document.body).backgroundColor;
    return {
      canvas,
      bars: rows.map((r) => getComputedStyle(r).borderLeftColor),
      backgrounds: rows.map((r) => getComputedStyle(r).backgroundColor),
      texts: rows.map((r) => getComputedStyle(r.querySelector("span")).color),
    };
  });
  assert.equal(new Set(colors.bars.slice(1)).size, 1);
  assert.equal(colors.bars[1], colors.canvas, "the other bars are the page's");
  assert.equal(colors.bars[0], colors.texts[0], "the bar of the marked place is in its text's color");
  assert.notEqual(colors.backgrounds[0], colors.backgrounds[1]);
  assert.notEqual(colors.texts[0], colors.texts[1]);
});

test("outside makes the county as dark as the name on a row with a mark", async (t) => {
  const page = await searching(t);
  await page.emulateMediaFeatures([{ name: "prefers-color-scheme", value: "light" }]);
  await page.type(INPUT, "Spring");
  await opened(page);
  await page.keyboard.press("ArrowDown");
  const [marked, other] = await page.$$eval(`${LIST} li:nth-child(-n+2)`, (rows) =>
    rows.map((r) => [getComputedStyle(r.querySelector("b")).color, getComputedStyle(r.querySelector("span")).color]),
  );
  assert.equal(marked[1], marked[0]);
  assert.notEqual(other[1], other[0]);
});

test("outside goes on searching when the list can't be fetched", async (t) => {
  const page = await searching(t, () => "fail");
  await page.type(INPUT, "Newport");
  await wait(500);
  assert.deepEqual((await asked(page)).length, 1);
  await closed(page);
  await enter(page);
  assert.match(await place(page), /^Places found for Newport$/);
  assert.ok(await page.$(".found li"));
});

test("outside fits the list on the smallest screen", async (t) => {
  const page = await searching(t, undefined, 320);
  await page.type(INPUT, "Port");
  await opened(page);
  const { over, right, left } = await page.evaluate(() => {
    const box = document.querySelector(".suggestions").getBoundingClientRect();
    return { over: document.documentElement.scrollWidth - innerWidth, right: box.right, left: box.left };
  });
  assert.ok(over <= 0, `${over}px wider than the screen`);
  assert.ok(right <= 320 && left >= 0, `from ${left} to ${right}`);
  const field = await page.$eval(INPUT, (i) => i.getBoundingClientRect().width);
  assert.ok(right - left >= field - 1, "as wide as the field");
});

test("outside follows the browser when it may", async (t) => {
  const page = await open(t, { position: { latitude: 39.739235, longitude: -104.99025 } });
  await press(page, "#locate");
  const opened = async (where) => {
    await locate(page, where);
    await page.goto(`${base}/`, { waitUntil: "load" });
    // it is told where it is after 10ms, and would go from there
    await new Promise((resolve) => setTimeout(resolve, 1000));
    await page.waitForFunction(() => document.readyState === "complete");
    return new URL(page.url()).search;
  };
  const boulder = { latitude: 40.014986, longitude: -105.270546 };
  assert.equal(await opened({ position: boulder }), "", "it would have to ask");
  assert.equal(await opened({ position: { latitude: 39.75, longitude: -104.98 }, allowed: true }), "", "it is near");
  assert.equal(await opened({ position: boulder, allowed: true }), "?at=40.01,-105.27");
  assert.equal(await opened({ position: boulder, allowed: true }), "", "it is there already");
});

test("outside follows the browser from 0.03 degrees away, and not from 0.01", async (t) => {
  const page = await open(t, { position: { latitude: 39.739235, longitude: -104.99025 } });
  await press(page, "#locate");
  const opened = async (where, goes) => {
    await locate(page, { ...where, allowed: true, after: "manual" });
    await page.goto(`${base}/`, { waitUntil: "load" });
    await page.waitForFunction(() => window.tell);
    await page.evaluate(() => window.tell());
    if (goes) await page.waitForFunction(() => location.search !== "");
    else await wait(500);
    return new URL(page.url()).search;
  };
  // the page is at 39.74,-104.99
  assert.equal(await opened({ position: { latitude: 39.75, longitude: -104.98 } }, false), "", "0.01 away");
  assert.equal(
    await opened({ position: { latitude: 39.739, longitude: -104.96 } }, true),
    "?at=39.74,-104.96",
    "0.03 away",
  );
});

test("outside doesn't follow the browser away from a search that is being typed", async (t) => {
  const page = await open(t, { position: { latitude: 39.739235, longitude: -104.99025 } });
  await press(page, "#locate");
  const boulder = { latitude: 40.014986, longitude: -105.270546 };
  // the browser says where it is when the test says so, once the page has been typed in
  const later = { position: boulder, allowed: true, after: "manual" };
  const stays = async (typing, goes = false) => {
    await locate(page, later);
    await page.goto(`${base}/`, { waitUntil: "load" });
    await typing();
    await page.waitForFunction(() => window.tell);
    await page.evaluate(() => window.tell());
    if (goes) {
      await page.waitForFunction(() => location.search !== "");
    } else {
      // it would have gone by now
      await wait(500);
    }
    return new URL(page.url()).search;
  };
  assert.equal(await stays(() => page.focus(INPUT)), "", "while the field has the focus");
  assert.equal(
    await stays(async () => {
      await page.type(INPUT, "ab");
      await page.click("h1");
    }),
    "",
    "with what was typed left in it",
  );
  assert.equal(await page.$eval(INPUT, (i) => i.value), "ab");
  // nothing typed, and the focus elsewhere: it goes
  assert.equal(await stays(async () => {}, true), "?at=40.01,-105.27");
});

test("outside is ready to be asked again after coming back to it", async (t) => {
  const page = await open(t, { position: { latitude: 39.739235, longitude: -104.99025 } });
  // a page brought back from memory doesn't load, so page.goBack() would wait
  // for nothing
  const at = (search) =>
    page.waitForFunction((s) => location.search === s && document.readyState === "complete", {}, search);
  await page.click("#locate");
  await at("?at=39.74,-104.99");
  await page.evaluate(() => setTimeout(() => history.back()));
  await at("");
  assert.equal(await said(page), "");
  await page.click("#locate");
  await at("?at=39.74,-104.99");
  assert.match(await place(page), /, CO$/);
});

test("outside says why it can't use a location", async (t) => {
  const reasons = [
    [1, /didn't allow it/],
    [2, /couldn't be found/],
    [3, /couldn't be found/],
  ];
  for (const [code, reason] of reasons) {
    const page = await open(t, { code });
    await page.click("#locate");
    await page.waitForFunction(() => !/^(Finding.*)?$/.test(document.getElementById("located").textContent));
    assert.match(await said(page), reason);
    assert.equal(new URL(page.url()).search, "");
    assert.match(await place(page), /, RI$/);
    const wide = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
    assert.ok(wide <= 0, `${wide}px wider than the screen`);
  }
});

test("outside lists a day hour by hour when it is opened", async (t) => {
  const page = await open(t, {});
  await page.setViewport({ ...PHONE, width: 320 });
  const second = ".week > li:nth-child(2)";
  const tables = () => page.$$eval(`${second} .hours`, (all) => all.filter((t) => t.checkVisibility()).length);
  assert.equal(await tables(), 0, "it starts closed");
  await page.click(`${second} summary`);
  assert.equal(await tables(), 2, "the day's and the night's");

  const text = (selector) => page.$$eval(`${second} ${selector}`, (all) => all.map((c) => c.textContent));
  const heads = ["Hour", "Temp", "Wind mph", "Precip", "Humidity", "Clouds"];
  assert.deepEqual(await text(".hours thead th"), [...heads, ...heads]);
  const rows = await page.$$eval(`${second} .hours tbody tr`, (all) =>
    all.map((r) => [...r.cells].map((c) => c.textContent).join("|")),
  );
  // an hour more or less when the clocks change
  assert.ok(Math.abs(rows.length - 24) <= 1, `${rows.length} hours`);
  for (const row of rows) {
    assert.match(row, /^\d+ [AP]M\|-?\d+°\|(Calm|[NESW]{1,3} \d+)\|\d+%\|\d+%\|\d+%$/);
  }
  const wide = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
  assert.ok(wide <= 0, `${wide}px wider than the screen`);
});

/** The radar's title, with plain spaces, once its picture is the one shown. */
const radar = (page, like) =>
  page
    .waitForFunction(
      (like) => {
        const title = document.querySelector("#radar h2").textContent.replace(/\s/g, " ");
        return !document.querySelector("#radar .busy") && new RegExp(like).test(title) && title;
      },
      {},
      like,
    )
    .then((title) => title.jsonValue());
const toRadar = (page) => page.$eval("#radar", (r) => r.scrollIntoView());
const slideTo = (page, to) =>
  page.$eval(
    "#radar input",
    (slider, to) => {
      slider.value = to;
      slider.dispatchEvent(new Event("input"));
    },
    to,
  );

test("outside plays the radar from the last hour into the forecast", async (t) => {
  const page = await open(t, {});
  await page.setViewport({ ...PHONE, width: 320 });
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  const asked = [];
  page.on("request", (r) => asked.push(r.url()));
  await toRadar(page);
  const time = "\\w{3} \\d+:\\d\\d [AP]M$";
  const now = await radar(page, `^Radar at ${time}`);
  const colors = await page.$eval("#radar canvas", (c) => {
    const { data } = c.getContext("2d").getImageData(0, 0, c.width, c.height);
    return new Set(new Uint32Array(data.buffer)).size;
  });
  assert.ok(colors > 2, "the map is drawn");

  await page.click("#radar .play");
  assert.equal(await page.$eval("#radar .play", (b) => b.textContent), "Pause");
  const ahead = await radar(page, `^Forecast for ${time}`);
  await page.click("#radar .play");
  assert.equal(await page.$eval("#radar .play", (b) => b.textContent), "Play");

  await slideTo(page, 0);
  const first = await radar(page, "^Radar at");
  assert.equal(new Set([now, ahead, first]).size, 3, `${now}, ${ahead}, ${first}`);

  await page.click("#radar .zoom button");
  await radar(page, "^Radar at");
  const tiles = asked.filter((url) => url.endsWith(".png"));
  assert.ok(tiles.every((url) => url.startsWith(`${base}/outside/radar/`)), "the tiles are this site's");
  const zooms = new Set(tiles.map((url) => url.split("/").at(-3)));
  assert.deepEqual([...zooms], ["6", "7"]);
  assert.equal(await page.$eval("#radar .trouble", (p) => p.textContent), "");
  const wide = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
  assert.ok(wide <= 0, `${wide}px wider than the screen`);
  assert.deepEqual(errors, []);
});

test("outside says when there is no radar", async (t) => {
  const page = await open(t, {});
  const answer = (frames) =>
    page.evaluateOnNewDocument((frames) => {
      const { fetch } = window;
      window.fetch = (url) =>
        url === "/outside/radar" ? Promise.resolve(Response.json({ frames }, { status: frames.length ? 200 : 502 })) : fetch(url);
    }, frames);
  const controls = () => page.$eval("#radar .times", (c) => c.checkVisibility());

  await answer([]);
  await page.reload({ waitUntil: "load" });
  await toRadar(page);
  await radar(page, "^No radar right now$");
  assert.equal(await controls(), false);

  // a list whose pictures aren't there
  const at = (minutes) => new Date(Date.now() + minutes * 60 * 1000).toISOString();
  const tiles = "/outside/radar/seen-202001010000";
  await answer([
    { time: at(-15), forecast: false, tiles },
    { time: at(0), forecast: false, tiles: `${tiles}x` },
  ]);
  await page.reload({ waitUntil: "load" });
  await toRadar(page);
  await radar(page, "^Radar at");
  assert.match(await page.$eval("#radar .trouble", (p) => p.textContent), /couldn't be loaded/);
  assert.equal(await controls(), true);
});

// OUT-12
test("outside shows a radar picture with a part missing, and goes on playing", async (t) => {
  const at = (minutes) => new Date(Date.now() + minutes * 60 * 1000).toISOString();
  const frames = [-30, -15, 0].map((m, i) => ({ time: at(m), forecast: false, tiles: `/outside/radar/seen-${i}` }));
  // one pixel, which the page stretches over the tile
  const rain = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGPgbuH7DwAC2AGdx8MCQgAAAABJRU5ErkJggg==",
    "base64",
  );
  let gone = (x) => x === "18";
  const asked = [];
  const page = await open(t, {}, (path) => {
    if (path === "/outside/radar") return { contentType: "application/json", body: JSON.stringify({ frames }) };
    const tile = /^\/outside\/radar\/seen-(\d)\/6\/(\d+)\//.exec(path);
    if (!tile) return null;
    asked.push(tile[1]);
    return gone(tile[2]) ? { status: 502 } : { contentType: "image/png", body: rain };
  });
  await toRadar(page);
  await radar(page, "^Radar at");
  const trouble = () => page.$eval("#radar .trouble", (p) => p.textContent);
  assert.match(await trouble(), /^Part of this picture is missing/);
  /** How much of the map's left and right edge is the color of the rain. */
  const wet = () =>
    page.$eval("#radar canvas", (c) =>
      [0, 0.9].map((from) => {
        const { data } = c.getContext("2d").getImageData(c.width * from, 0, c.width / 10, c.height);
        const pixels = [...new Uint32Array(data.buffer)];
        return pixels.filter((p) => p === 0xff0e840b).length / pixels.length;
      }),
    );
  const [left, right] = await wet();
  assert.equal(left, 0);
  assert.ok(right > 0.5, `${right} of the right edge`);

  const shows = (i) => page.waitForFunction((i) => document.querySelector("#radar input").value === i, {}, String(i));
  await page.click("#radar .play");
  for (const i of [0, 1, 2, 0]) await shows(i);
  assert.equal(await page.$eval("#radar .play", (b) => b.textContent), "Pause");
  assert.equal(await trouble(), "");
  await page.click("#radar .play");
  assert.match(await trouble(), /^Part of this picture is missing/);
  assert.ok(asked.length < 20, `${asked.length} tiles were asked for, also those that failed just before`);

  // later it is asked for again
  gone = () => false;
  await wait(10500);
  await slideTo(page, 2);
  await page.waitForFunction(() => !document.querySelector("#radar .trouble").textContent);
  assert.ok((await wet())[0] > 0.5);
});

// OUT-13
test("outside stays in place while it loads", async (t) => {
  const page = await open(t, { code: 1 });
  const asked = [];
  page.on("request", (r) => asked.push(r.url()));
  await page.evaluateOnNewDocument(() => {
    window.moved = 0;
    new PerformanceObserver((list) => {
      for (const shift of list.getEntries()) window.moved += shift.value;
    }).observe({ type: "layout-shift", buffered: true });
  });
  await page.reload({ waitUntil: "networkidle0" });
  await toRadar(page);
  await radar(page, "^Radar at");
  const moved = await page.evaluate(() => window.moved);
  assert.ok(moved < 0.02, `moved by ${moved}`);
  assert.deepEqual(asked.filter((url) => !url.startsWith(base) && !url.startsWith("data:")), [], "only this site is asked");
  assert.ok(await page.evaluate(() => document.fonts.check('500 15px "Barlow Condensed"')));

  // without scripts there is neither a button nor a radar that can't be used
  await page.setJavaScriptEnabled(false);
  await page.reload({ waitUntil: "load" });
  const boxes = await Promise.all(["#locate", "#radar"].map(async (part) => (await page.$(part)).boundingBox()));
  assert.deepEqual(boxes, [null, null]);
});

test("outside loads again when it is installed and come back to after an hour", async (t) => {
  /** Whether coming back `minutes` later loads the page again. */
  const loadsAgain = async (minutes, installed) => {
    const page = await open(t, {});
    await page.evaluate(
      (minutes, installed) => {
        const { matchMedia } = window;
        window.matchMedia = (query) => (query.includes("display-mode") ? { matches: installed } : matchMedia(query));
        const later = Date.now() + minutes * 60 * 1000;
        Date.now = () => later;
        window.before = true;
        setTimeout(() => document.dispatchEvent(new Event("visibilitychange")));
      },
      minutes,
      installed,
    );
    return page.waitForFunction(() => !window.before && document.readyState === "complete", { timeout: 5000 }).then(
      () => true,
      (e) => {
        if (e.name !== "TimeoutError") throw e;
        return false;
      },
    );
  };
  assert.equal(await loadsAgain(61, true), true);
  assert.equal(await loadsAgain(59, true), false, "it is not an hour old");
  assert.equal(await loadsAgain(61, false), false, "a browser has its own button");
});

test("outside doesn't offer what the browser can't do", async (t) => {
  const page = await open(t, {});
  assert.equal(await shown(page), false);
  assert.ok(await page.$(".week"));
});
