// Drives the page script in jsdom with a fake server.
import { createHash } from "node:crypto";
import { afterEach, test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { JSDOM, VirtualConsole } from "jsdom";

const app = createRequire(import.meta.url)("../../assets/app.js");
const html = readFileSync(new URL("../../assets/index.html", import.meta.url), "utf8");

// Closing the windows stops their timers, which would keep the tests running.
const windows = [];
afterEach(() => { for (const w of windows.splice(0)) w.close(); });

/** The page at `path`, its requests answered by `answers` by their URL (or `POST URL`): a body, or `[status, body]`. */
async function page(path, answers, prepare = () => {}) {
  // Leaving the page, which jsdom does not do, is told as an error.
  const left = [];
  const virtualConsole = new VirtualConsole().forwardTo(console);
  virtualConsole.on("jsdomError", (error) => left.push(error.message));
  const { window } = new JSDOM(html, { url: `https://detente.example${path}`, virtualConsole });
  windows.push(window);
  const asked = [];
  const sent = [];
  window.fetch = async (url, options = {}) => {
    asked.push(`${options.method || "GET"} ${url}`);
    if (options.body) sent.push({ url, body: JSON.parse(options.body) });
    // What was said on a pull request is in the fixture of the pull request.
    const whole = answers[`${options.method || "GET"} ${url}`] ?? answers[url] ?? answers[String(url).replace(/\/said$/, "")];
    const answer = await (whole ?? [404, { error: `no ${url}` }]);
    const [status, body] = Array.isArray(answer) && typeof answer[0] === "number" ? answer : [200, answer];
    return { ok: status < 300, status, json: async () => body };
  };
  const scrolled = [];
  window.Element.prototype.scrollIntoView = function () { scrolled.push(this); };
  window.scrollTo = (_, top) => { scrolled.push(top); };
  window.CSS = { escape: (name) => name };
  // Narrow and with a mouse, unless the test says otherwise: jsdom's own window is 1024 wide.
  window.matchMedia = () => ({ matches: false });
  prepare(window);
  const made = app(window);
  await made.started;
  const view = window.document.getElementById("view");
  const bar = window.document.getElementById("bar");
  const top = window.document.getElementById("masthead");
  return { window, made, view, top, bar, asked, sent, scrolled, left };
}

/** What the lists of a repository ask, which `found` answers. */
const listed = (at, found, { is = "open", more = "", issues = false } = {}) => ({
  [`/api/search?${new URLSearchParams({ q: `repo:${at} is:${is} sort:updated-desc${more}`, ...(issues && { issues: "true" }) })}`]: { found },
});

const when = new Date(Date.now() - 3 * 3600e3).toISOString();
const row = (number, extra = {}) => ({
  number, title: `Change ${number}`, isDraft: false, updatedAt: when, additions: 4, deletions: 2,
  changedFiles: 1, reviewDecision: "REVIEW_REQUIRED", repository: { nameWithOwner: "o/r" },
  author: { login: "ann" }, commits: { nodes: [{ commit: { statusCheckRollup: { state: "FAILURE" } } }] },
  ...extra,
});
const none = { issueCount: 0, nodes: [] };
const said = (bodyHTML, extra = {}) => ({ createdAt: when, bodyHTML, author: { login: "ann" }, ...extra });
const thread = (extra = {}) => ({
  isResolved: false, isOutdated: false, path: "a.rs", line: 2, diffSide: "RIGHT", subjectType: "LINE",
  comments: { totalCount: 1, nodes: [said("<p>why?</p>")] }, ...extra,
});
const pull = (extra = {}) => ({
  number: 7, title: "Fix <b>it</b>", url: "https://github.com/o/r/pull/7", state: "OPEN", isDraft: false,
  createdAt: when, bodyHTML: '<p>Does <a href="https://x.example">this</a></p>', author: { login: "ann" },
  baseRefName: "main", baseRefOid: "ba5e", headRefName: "fix", additions: 3, deletions: 1, changedFiles: 3,
  reviewDecision: "CHANGES_REQUESTED", mergeable: "CONFLICTING", repository: { viewerPermission: "WRITE" },
  reviewRequests: { nodes: [{ requestedReviewer: { login: "me" } }, { requestedReviewer: { name: "core" } }] },
  latestReviews: { nodes: [{ state: "APPROVED", author: null }] },
  commits: { nodes: [{ commit: { statusCheckRollup: { state: "FAILURE", contexts: { nodes: [
    { __typename: "CheckRun", name: "lint", status: "COMPLETED", conclusion: "SUCCESS", detailsUrl: "https://ci.example/1" },
    { __typename: "CheckRun", name: "slow", status: "IN_PROGRESS", conclusion: null },
    { __typename: "StatusContext", context: "test", state: "FAILURE" },
  ] } } } }] },
  comments: { totalCount: 60, nodes: [said("<p>later</p>")] },
  reviews: { totalCount: 2, nodes: [
    { submittedAt: "2020-01-01T00:00:00Z", state: "APPROVED", bodyHTML: "", author: { login: "bo" } },
    { submittedAt: when, state: "COMMENTED", bodyHTML: "", author: { login: "quiet" } },
  ] },
  reviewThreads: { totalCount: 1, nodes: [thread()] }, ...extra,
});
const PATCH = "@@ -1,2 +1,3 @@\n one\n-two\n+TWO\n+<script>\n@@ -20,1 +21,1 @@ fn f() {\n-x\n+y\n\\ No newline at end of file";
const file = (path, extra = {}) => ({ path, from: null, status: "modified", additions: 3, deletions: 2, patch: PATCH, ...extra });
const answers = (p, files, viewed = []) => ({
  "/api/pull/o/r/7": p, "/api/pull/o/r/7/files?page=1": files, "/api/pull/o/r/7/viewed?changed=true": { viewed, changed: [] },
});

test("patches are read into numbered rows", async () => {
  const { made } = await page("/", { "/api/me": [401, {}], "/api/pulls": [401, {}] });
  const rows = made.parsePatch(PATCH);
  assert.deepEqual(rows.map((r) => [r.kind, r.was, r.now]), [
    ["@", undefined, undefined], [" ", 1, 1], ["-", 2, undefined], ["+", undefined, 2], ["+", undefined, 3],
    ["@", undefined, undefined], ["-", 20, undefined], ["+", undefined, 21],
  ]);
  assert.deepEqual([rows[0].skipped, rows[5].skipped, rows[5].text], [0, 17, "fn f() {"]);
  assert.deepEqual(rows.map((r) => Boolean(r.cut)), [...Array(7).fill(false), true], "the line without a line break is told");
  assert.equal(made.rowOf(thread(), rows), 3);
  assert.equal(made.rowOf(thread({ diffSide: "LEFT" }), rows), 2);
  assert.equal(made.rowOf(thread({ isOutdated: true }), rows), -1);
  assert.equal(made.rowOf(thread({ line: 9 }), rows), -1);
  const now = Date.parse("2026-12-20T00:00:00Z");
  const ago = (ms) => made.ago(new Date(now - ms).toISOString(), now);
  assert.deepEqual([ago(0), ago(60e3), ago(7200e3), ago(86400e3 * 3)], ["now", "1m ago", "2h ago", "3d ago"]);
});

test("signed out, every page offers to sign in and come back", async () => {
  const { view } = await page("/pr/o/r/7", { "/api/pull/o/r/7": [401, { error: "signed out" }] });
  assert.equal(view.querySelector("a.button").getAttribute("href"), "/login?next=%2Fpr%2Fo%2Fr%2F7");
  // A search comes back as it was asked.
  const search = await page("/search?q=is%3Aopen", { "/api/me": [401, { error: "signed out" }], "/api/search?q=is%3Aopen": [401, { error: "signed out" }] });
  assert.equal(search.view.querySelector("a.button").getAttribute("href"), "/login?next=%2Fsearch%3Fq%3Dis%253Aopen");
  // It says what is behind the sign in, with the way to it on GitHub, and the other sign in where there is one.
  const links = (v) => [...v.querySelectorAll("a")].map((a) => [a.textContent, a.getAttribute("href")]);
  assert.match(view.textContent, /Sign in to see o\/r #7\./);
  assert.deepEqual(links(view).slice(1), [["Open on GitHub", "https://github.com/o/r/pull/7"], ["About and privacy", "/about"]]);
  const code = await page("/code/o/r", { "/api/repo/o/r/files": [401, { error: "signed out", wider: true }], "/api/repo/o/r/tree": [401, { error: "signed out", wider: true }] });
  assert.match(code.view.textContent, /Sign in to see o\/r\./);
  assert.deepEqual(links(code.view)[1], ["Sign in with OAuth", "/login?with=oauth&next=%2Fcode%2Fo%2Fr"]);
  const out = [401, { error: "signed out" }];
  for (const [path, asks, says] of [["/notifications", "/api/notifications?page=1", "see your notifications"], ["/user/cli", "/api/user/cli", "see cli"],
    ["/search?q=is%3Aopen+fix", "/api/search?q=is%3Aopen+fix", "search for is:open fix"]]) {
    const { view: made } = await page(path, { "/api/me": out, "/api/who": out, [asks]: out });
    assert.equal(made.querySelector("p.muted")?.textContent, `Sign in to ${says}.`);
  }
  const first = await page("/", { "/api/me": [401, { error: "signed out" }], "/api/pulls": [401, { error: "signed out" }] });
  assert.match(first.view.textContent, /Review pull requests on your phone\./);
  assert.deepEqual(links(first.view), [["Sign in with GitHub", "/login?next=%2F"], ["About and privacy", "/about"]]);
});

test("what was learned of one sign in is not taken for another's", async () => {
  const given = { "/api/me?installed=true": { login: "me", wide: true, wider: true, installed: true, repositories: "https://github.com/apps/x/installations/new" }, "/api/pulls": { requested: none, mine: none, reviewed: none } };
  const { view, window } = await page("/", given, (w) => {
    w.sessionStorage.setItem("installed", "1");
    w.sessionStorage.setItem("repos", '["o/r"]');
  });
  const link = (text) => [...view.querySelectorAll("a")].find((a) => a.textContent === text);
  assert.equal(link("Choose the repositories shown"), undefined, "with OAuth they are all shown");
  window.document.querySelector(".brand").click();
  assert.equal(window.sessionStorage.length, 2);
  link("Switch to the GitHub App").click();
  assert.equal(window.sessionStorage.length, 0, "whether the app is installed is asked again");
});

test("signing out asks first when comments not sent would go", async () => {
  const given = { "/api/me": { login: "me" }, "/api/me?installed=true": { login: "me" }, "/api/pulls": { requested: none, mine: none, reviewed: none }, "/logout": [204, {}] };
  const { view, window, asked } = await page("/", given, (w) => {
    w.localStorage.setItem("me/writing:o/r/7", "{}");
    w.localStorage.setItem("me/pending:o/r/7", '[{"body":"hold on"}]');
  });
  button(view, "Sign out").click();
  const question = view.querySelector("footer .sure");
  assert.match(question.textContent, /Comments you have not sent are deleted\./);
  assert.equal(window.document.activeElement, question, "it is read out");
  button(question, "Cancel").click();
  assert.equal(window.document.activeElement, button(view, "Sign out"));
  assert.ok(!asked.includes("POST /logout"));
  button(view, "Sign out").click();
  button(view.querySelector("footer .sure"), "Sign out").click();
  await settle(window);
  assert.ok(asked.includes("POST /logout"));
  assert.equal(window.localStorage.length, 0);

  // So do files that were not committed: of a file, or of a pull request of a repository named so.
  const asks = async (...keys) => {
    const made = await page("/", given, (w) => { for (const key of keys) w.localStorage.setItem(key, '{"text":"x"}'); });
    button(made.view, "Sign out").click();
    return made.view.querySelector("footer .sure > span")?.textContent;
  };
  assert.equal(await asks("me/writing:edit/o/r/main/", "meg/writing:o/r/7"), "Changes to files you have not committed are deleted.");
  assert.equal(await asks("me/writing:edit/r/7"), "Comments you have not sent are deleted.");
  assert.equal(await asks("me/writing:o/r/7", "me/writing:edit/o/r/main/a.rs"), "Comments you have not sent and changes to files you have not committed are deleted.");
  assert.equal(await asks("meg/writing:o/r/7"), undefined);
});

test("the worker keeping the shell is registered, and a lost network is said in words", async () => {
  const registered = [];
  const lost = (online) => (w) => {
    Object.defineProperty(w.navigator, "serviceWorker", { value: { register: async (path) => { registered.push(path); throw new Error("refused"); } } });
    Object.defineProperty(w.navigator, "onLine", { value: online });
    w.fetch = async () => { throw new TypeError("Failed to fetch"); };
  };
  const offline = await page("/", {}, lost(false));
  assert.equal(offline.view.querySelector("[role=alert]").textContent, "You are offline.");
  assert.ok(button(offline.view, "Try again"));
  const away = await page("/", {}, lost(true));
  assert.equal(away.view.querySelector("[role=alert]").textContent, "The site could not be reached.");
  assert.deepEqual(registered, ["/sw.js", "/sw.js"]);
});

test("a page that was not reached is read once the network is back", async () => {
  const given = { "/api/issue/o/r/8": { id: "I1", number: 8, title: "Broken", url: "https://github.com/o/r/issues/8", state: "OPEN", createdAt: when, author: { login: "ann" }, comments: { totalCount: 0, nodes: [] } } };
  let works;
  const { view, window, asked } = await page("/issue/o/r/8", given, (w) => {
    works = w.fetch;
    w.fetch = async () => { throw new TypeError("Failed to fetch"); };
  });
  assert.ok(button(view, "Try again"));
  const online = async () => {
    window.dispatchEvent(new window.Event("online"));
    await settle(window);
  };
  await online();
  assert.ok(button(view, "Try again"), "it was not");
  window.fetch = works;
  await online();
  assert.equal(view.querySelector("h1").textContent, "Broken #8");
  const reads = asked.length;
  await online();
  assert.equal(asked.length, reads, "one that is shown is left alone");
});

test("a write that gets no answer may have gone through, and says so", async () => {
  const given = answers(pull(), [file("a.rs")]);
  const { view, window } = await page("/pr/o/r/7", given);
  const review = view.querySelector("#review");
  const box = review.querySelector("textarea");
  const online = (is) => Object.defineProperty(window.navigator, "onLine", { value: is, configurable: true });
  const sends = async (fetch) => {
    online(true);
    window.fetch = fetch;
    write(window, box, "hello");
    button(review, "Comment").click();
    await settle(window);
    assert.equal(box.value, "hello");
    assert.ok(!button(review, "Comment").disabled);
    return review.querySelector(".bad[role=status]").textContent;
  };
  const lost = async () => { throw new TypeError("Failed to fetch"); };
  const may = "No answer came from the site. This may have gone through: look before you try again.";
  assert.equal(await sends(lost), may);
  assert.equal(await sends(async () => { online(false); return lost(); }), may, "the network went as it was sent");
  assert.equal(await sends(async () => ({ ok: true, status: 200, json: lost })), may, "the answer was cut off");
  const page502 = async () => { throw new SyntaxError("Unexpected token <"); };
  assert.equal(await sends(async () => ({ ok: false, status: 502, json: page502 })), may, "what is before the site gave up on it");
  assert.equal(await sends(async () => ({ ok: false, status: 413, json: page502 })), "the server said 413", "that is an answer");
  // Offline before that it was not sent.
  online(false);
  window.fetch = lost;
  button(review, "Comment").click();
  await settle(window);
  assert.match(review.textContent, /You are offline\./);
  // A preview does nothing: there is nothing to look for.
  online(true);
  button(review, "Preview").click();
  await settle(window);
  assert.match(review.textContent, /The site could not be reached\./);
  assert.doesNotMatch(review.textContent, /gone through/);
});

test("what is not answered for long is given up, a write later than a read", async () => {
  const waits = [];
  const { view, window } = await page("/issue/o/r/new", { "/api/who": { login: "ann" } }, (w) => {
    const later = w.setTimeout;
    w.setTimeout = (f, ms, ...of) => (ms < 60000 ? later(f, ms, ...of) : waits.push({ f, ms }));
    const { fetch } = w;
    w.fetch = (url, options) => (/issue$|templates$/.test(url)
      ? new Promise((_, no) => { options.signal.addEventListener("abort", () => no(new Error("aborted"))); }) : fetch(url, options));
  });
  view.querySelector("input").value = "It breaks";
  button(view, "Open issue").click();
  await settle(window);
  const [read, sent] = [60000, 120000].map((ms) => waits.filter((wait) => wait.ms === ms).at(-1));
  assert.ok(read && button(view, "Open issue").disabled);
  sent.f();
  await settle(window);
  assert.match(view.textContent, /This may have gone through/);
  assert.equal(view.querySelector("input").value, "It breaks");
});

test("a page of an older version than the site's has the next ones opened as it is now", async () => {
  const told = [];
  let version = "{{version}}";
  const given = answers(pull(), [file("a.rs")]);
  const { view, top, window, asked, left } = await page("/pr/o/r/7", given, (w) => {
    Object.defineProperty(w.navigator, "serviceWorker", { value: { register: async () => {}, controller: { postMessage: (said) => told.push(said) } } });
    const fetch = w.fetch;
    w.fetch = async (...of) => ({ ...await fetch(...of), headers: { get: (name) => (name === "x-detente-version" ? version : null) } });
  });
  const refresh = top.querySelector("[aria-label=Refresh]");
  // Of the site's version, the page is read again in place.
  refresh.click();
  await settle(window);
  assert.deepEqual([told, left], [[], []]);
  version = "newer";
  given["POST /api/pull/o/r/7/comment"] = [422, {}];
  const box = view.querySelector("#review textarea");
  box.value = "hello";
  box.dispatchEvent(new window.Event("input"));
  button(view, "Comment").click();
  await settle(window);
  assert.deepEqual(told, ["renew"], "once, however much is asked");
  // What it asks may not be understood any more, which is said in words.
  assert.match(view.querySelector("#review").textContent, /detente was updated since this page was opened: refresh it/);
  const before = asked.length;
  refresh.click();
  assert.equal(asked.length, before);
  assert.equal(left.length, 1, "the page itself is asked for again");
});

test("a link shared to the app, or searched for, opens what it is of", async () => {
  const found = (q) => ({ "/api/me": { login: "me" }, [`/api/search?${new URLSearchParams({ q })}`]: { found: none } });
  const pull = "https://github.com/o/r/pull/7#issuecomment-5";
  for (const query of [{ q: pull }, { url: pull }, { text: `Look at ${pull}` }, { title: "Fix it", text: "x", url: pull }]) {
    const { asked, left } = await page(`/search?${new URLSearchParams(query)}`, {});
    assert.equal(left.length, 1, JSON.stringify(query));
    assert.deepEqual(asked, [], "nothing is searched for");
  }
  // Words with a link among them, and what is no link, are searched for.
  for (const query of [{ q: `is:open ${pull}` }, { text: "crash on start" }, { q: "https://example.com/o/r" }]) {
    const { asked, left } = await page(`/search?${new URLSearchParams(query)}`, found(Object.values(query)[0]));
    assert.deepEqual([left.length, asked.filter((a) => a.includes("/api/search"))], [0, [`GET /api/search?${new URLSearchParams({ q: Object.values(query)[0] })}`]]);
  }
});

test("a link at GitHub without a page here is said to be so, with the link", async () => {
  const wiki = "https://github.com/o/r/wiki";
  const says = (view) => view.querySelector("p.wait[role=status]");
  const given = { "/api/me": { login: "me" }, "/api/pulls": { requested: none, mine: none, reviewed: none } };
  for (const at of ["/", "/search"]) {
    const { view, window, left } = await page(at, given);
    const form = view.querySelector("form[role=search]");
    const enter = (text) => {
      form.querySelector("input").value = text;
      form.dispatchEvent(new window.Event("submit", { cancelable: true }));
    };
    assert.equal(says(view).textContent, "");
    for (const [text, href] of [["github.com/o/r/wiki", wiki], ["https://gist.github.com/ann/1f", "https://gist.github.com/ann/1f"], ["https://github.com/pulls", "https://github.com/pulls"]]) {
      enter(text);
      assert.deepEqual([says(view).textContent, says(view).querySelector("a").href, left.length], ["That has no page here. Open on GitHub", href, 0], text);
    }
    enter("https://github.com/o/r/pull/7");
    assert.equal(left.length, 1);
  }
  const { view, asked, left } = await page(`/search?${new URLSearchParams({ text: `See ${wiki}` })}`, given);
  assert.deepEqual([says(view).querySelector("a").href, left.length, asked.some((a) => a.includes("/api/search"))], [wiki, 0, false]);
});

test("a page the browser kept is not read by who signed out since", async () => {
  const given = { ...answers(pull(), [file("a.rs")]), "/api/who": { login: "ann" } };
  const { view, window } = await page("/pr/o/r/7", given);
  const back = async () => {
    window.dispatchEvent(new window.PageTransitionEvent("pageshow", { persisted: true }));
    await settle(window);
  };
  await back();
  assert.match(view.textContent, /Fix <b>it<\/b>/);
  given["/api/who"] = [401, { error: "signed out" }];
  await back();
  assert.doesNotMatch(view.textContent, /Fix <b>it<\/b>/);
  assert.match(view.textContent, /Sign in with GitHub/);
});

test("a list the browser kept is read again, and approving and refusing look their part", async () => {
  const given = { "/api/me": { login: "me" }, "/api/pulls": { requested: none, mine: none, reviewed: none } };
  const home = await page("/", given);
  const before = home.asked.length;
  home.window.dispatchEvent(new home.window.PageTransitionEvent("pageshow", { persisted: false }));
  assert.equal(home.asked.length, before);
  given["/api/pulls"] = { ...given["/api/pulls"], mine: { issueCount: 1, nodes: [row(4)] } };
  const shown = home.view.firstChild;
  home.window.dispatchEvent(new home.window.PageTransitionEvent("pageshow", { persisted: true }));
  assert.ok(home.asked.length > before);
  assert.equal(home.view.firstChild, shown, "it stays until it is read");
  await settle(home.window);
  assert.equal(home.view.querySelectorAll("a.row").length, 1);
  // And when it can not be.
  given["/api/pulls"] = [502, { error: "GitHub is away" }];
  home.window.dispatchEvent(new home.window.PageTransitionEvent("pageshow", { persisted: true }));
  await settle(home.window);
  assert.equal(home.view.querySelectorAll("a.row").length, 1);
  given["/api/pulls"] = [401, { error: "signed out" }];
  home.window.dispatchEvent(new home.window.PageTransitionEvent("pageshow", { persisted: true }));
  await settle(home.window);
  assert.match(home.view.textContent, /Sign in with GitHub/);
  const { view } = await page("/pr/o/r/7", answers(pull(), [file("a.rs")]));
  const review = view.querySelector("#review");
  assert.deepEqual(["Comment", "Approve", "Request changes"].map((label) => button(review, label).className), ["", "good primary", "bad"]);
});

/** Shows the page again as the browser does when it is gone back to, which has the lists read again. */
const cameBack = async (window) => {
  window.dispatchEvent(new window.PageTransitionEvent("pageshow", { persisted: true }));
  await settle(window);
  await settle(window);
};

test("a list gone back to is as long as it was left", async () => {
  const history = (n) => `/api/repo/o/r/history?page=${n}`;
  const commits = (n, more = true) => ({ rows: [1, 2].map((i) => ({ sha: `${n}${i}`.repeat(20), message: `Do ${n}${i}`, author: "ann", date: when })), more });
  const given = Object.fromEntries([1, 2, 3, 4].map((n) => [history(n), commits(n)]));
  const { view, window, asked } = await page("/commits/o/r", given);
  const rows = () => [...view.querySelectorAll("a.row b")].map((b) => b.textContent);
  const load = async (root = view, at = window) => {
    [...root.querySelectorAll("button")].find((b) => b.textContent.startsWith("Load more")).click();
    await settle(at);
  };
  await load();
  await load();
  const link = view.querySelectorAll("a.row")[5];
  link.focus();
  given[history(1)] = { rows: [{ sha: "f".repeat(40), message: "Newer", author: "ann", date: when }], more: true };
  const before = asked.length;
  await cameBack(window);
  assert.deepEqual(rows(), ["Newer", "Do 21", "Do 22", "Do 31", "Do 32"]);
  assert.deepEqual(asked.slice(before).filter((a) => a.includes("/history")), [1, 2, 3].map((n) => `GET ${history(n)}`));
  assert.notEqual(window.document.activeElement, link);
  assert.equal(window.document.activeElement.getAttribute("href"), link.getAttribute("href"));
  await load();
  assert.equal(rows().length, 7, "the next ones are asked for from there");
  // One of them that can not be read leaves all as it was, and a shorter list is read to its end.
  given[history(3)] = [502, { error: "GitHub is away" }];
  await cameBack(window);
  assert.equal(rows().length, 7);
  given[history(2)] = commits(2, false);
  await cameBack(window);
  assert.deepEqual(rows(), ["Newer", "Do 21", "Do 22"]);

  // A search's go on from the end of each.
  const q = "label:x";
  const part = (after) => `/api/search?${new URLSearchParams({ q, ...(after && { after }) })}`;
  const some = (n, end) => ({ found: { issueCount: 3, nodes: [row(n)], pageInfo: { hasNextPage: Boolean(end), endCursor: end } } });
  const found = await page(`/search?q=${q}`, { [part()]: some(1, "A"), [part("A")]: some(2, "B"), [part("B")]: some(3) });
  await load(found.view, found.window);
  await cameBack(found.window);
  assert.deepEqual([...found.view.querySelectorAll("a.row b")].map((b) => b.textContent), ["Change 1", "Change 2"]);
  assert.ok(button(found.view, "Load more (1 left)"));

  const note = (id) => ({ id, unread: true, reason: "mention", updatedAt: when, title: `Note ${id}`, kind: "Issue", repo: "o/r", number: 7, path: "/issue/o/r/7", url: null, state: "OPEN", author: null });
  const notes = (from) => Array.from({ length: 50 }, (_, n) => note(String(from + n)));
  const inbox = await page("/notifications", { "/api/who": { login: "me", wide: true }, "/api/notifications?page=1": { rows: notes(1), more: true }, "/api/notifications?page=2": { rows: notes(51), more: true } });
  await load(inbox.view, inbox.window);
  await cameBack(inbox.window);
  assert.equal(inbox.view.querySelectorAll(".note").length, 100);
});

test("a list read again keeps what is open, chosen, and typed in it", async () => {
  const given = { "/api/me": { login: "me" }, "/api/pulls": { requested: { issueCount: 1, nodes: [row(1)] }, mine: { issueCount: 1, nodes: [row(4)] } },
    "/api/repos": [{ name: "o/r", pushedAt: when }, { name: "o/s", pushedAt: when }] };
  const lately = (n) => JSON.stringify(Array.from({ length: n }, (_, i) => ({ path: `/pr/o/r/${i}`, repo: "o/r", number: i, title: "t", at: 1, updated: 1 })));
  const { view, window, made } = await page("/", given, (w) => w.localStorage.setItem("me/recent", lately(1)));
  for (const name of ["Recently viewed", "Repositories"]) card(view, name).querySelector("summary").click();
  await settle(window);
  const input = view.querySelector("input[type=search]");
  input.focus();
  write(window, input, "o/s");
  input.setSelectionRange(1, 2);
  window.localStorage.setItem("me/recent", lately(2));
  // Nothing waits any more, but it is what is looked at.
  given["/api/pulls"] = { ...given["/api/pulls"], requested: none };
  given["/api/repos"] = { then: () => {} };
  made.resumed(6 * 60e3);
  await settle(window);
  assert.deepEqual([...view.querySelectorAll("details.card")].map((c) => [c.querySelector("summary").textContent, c.open, c.querySelectorAll("a.row").length]),
    [["Recently viewed (2)", true, 2], ["Repositories", true, 2], ["Settings", false, 0]]);
  const now = view.querySelector("input[type=search]");
  assert.notEqual(now, input);
  assert.deepEqual([now.value, now.selectionStart, now.selectionEnd, window.document.activeElement], ["o/s", 1, 2, now]);
  assert.deepEqual([...view.querySelectorAll(".places a")].map((a) => a.textContent), ["o/s"], "and what it leads to shows");
  assert.equal(view.querySelector("[role=tab][aria-selected=true]").textContent, "To review");

  // A release's text shown whole stays so, and one closed by hand closed.
  const release = (tag) => ({ tag, name: null, isDraft: false, isPrerelease: true, bodyHTML: "<p>new</p>".repeat(20), author: "ann", url: "https://github.com/o/r", date: when, assets: [{ name: "a", size: 1, downloads: 0, url: "https://github.com/o/r" }] });
  const releases = await page("/releases/o/r", { "/api/repo/o/r/releases?page=1": { rows: [release("v2"), release("v1")], more: false } });
  const [second, assets] = [card(releases.view, "v1"), card(card(releases.view, "v1"), "Assets")];
  second.open = true;
  assets.open = false;
  button(second, "Show all").click();
  await cameBack(releases.window);
  const [first, again] = [card(releases.view, "v2"), card(releases.view, "v1")];
  assert.notEqual(again, second);
  assert.deepEqual([first, card(first, "Assets"), again, card(again, "Assets")].map((c) => c.open), [false, true, true, false]);
  assert.deepEqual([first, again].map((c) => Boolean(button(c, "Show less"))), [false, true]);
});

test("what the browser keeps is kept for each login, and goes when they sign out", async () => {
  const given = { ...answers(pull({ headRefOid: COMMIT }), [file("a.rs")]), "/api/who": { login: "ann" } };
  const { view, window } = await page("/pr/o/r/7", given, (w) => w.localStorage.setItem("writing:o/r/7", JSON.stringify({ review: "another's" })));
  const box = view.querySelector("#review textarea");
  assert.equal(box.value, "", "what another login wrote is not theirs");
  box.value = "mine";
  box.dispatchEvent(new window.Event("input"));
  assert.deepEqual(JSON.parse(window.localStorage.getItem("ann/writing:o/r/7")), { review: "mine" });

  const home = { "/api/me": { login: "ann" }, "/api/who": { login: "ann" }, "/api/pulls": { requested: none, mine: none, reviewed: none }, "/logout": [204, {}] };
  home["/api/me?installed=true"] = home["/api/me"];
  const first = await page("/", home, (w) => {
    w.localStorage.setItem("ann/writing:o/r/7", "{}");
    w.localStorage.setItem("ann/pending:o/r/7", "[]");
    w.localStorage.setItem("bo/writing:o/r/7", "{}");
    w.localStorage.setItem("detente:wrap", "off");
    // Written while it was not known who is signed in.
    for (const key of ["pending:o/r/8", "recent", "searches", "list", "permissions-later"]) w.localStorage.setItem(key, "[]");
    w.sessionStorage.setItem("installed", "1");
  });
  // One that fails keeps everything, and says so.
  const signOut = home["/logout"];
  home["/logout"] = [502, {}];
  button(first.view, "Sign out").click();
  await settle(first.window);
  assert.match(first.view.querySelector("footer").textContent, /Could not sign out\. Try again\./);
  assert.ok(first.window.localStorage.getItem("ann/writing:o/r/7"));
  // Without an answer it may have gone through: it is not said that the site was not reached.
  const { fetch } = first.window;
  first.window.fetch = async () => { throw new TypeError("Failed to fetch"); };
  button(first.view, "Sign out").click();
  await settle(first.window);
  assert.match(first.view.querySelector("footer").textContent, /No answer came from the site\. You may still be signed in: try again\./);
  first.window.fetch = fetch;
  home["/logout"] = signOut;
  assert.equal(first.view.querySelector("footer a[href='/about'], .foot a[href='/about'], a[href='/about']").textContent, "About");
  button(first.view, "Sign out").click();
  await settle(first.window);
  assert.deepEqual(Object.keys(first.window.localStorage).sort(), ["bo/writing:o/r/7", "detente:wrap"]);
  assert.ok(first.asked.includes("GET /api/me"), "whether the app is installed is asked of the next one signed in");

  const last = await page("/", home, (w) => w.localStorage.setItem("writing:o/r/7", JSON.stringify({ review: "mine" })));
  button(last.view, "Sign out").click();
  assert.match(last.view.querySelector("footer").textContent, /Comments you have not sent are deleted\./);
});

test("a sign out in one tab signs the others out", async () => {
  const given = { ...answers(pull(), [file("a.rs")]), "/api/who": { login: "ann" } };
  const { view, window, asked } = await page("/pr/o/r/7", given);
  for (const key of ["inbox", "repos", "places"]) window.sessionStorage.setItem(key, "[]");
  const told = (newValue) => window.dispatchEvent(new window.StorageEvent("storage", { key: "detente:left", newValue }));
  // It is taken out of the browser again, which says nothing.
  told(null);
  assert.equal(window.sessionStorage.getItem("inbox"), "[]");
  for (const path of Object.keys(given)) given[path] = [401, { error: "signed out" }];
  // What is being read is of the one who left.
  given["/api/who"] = { then: () => {} };
  asked.length = 0;
  told("1");
  await settle(window);
  assert.equal(window.sessionStorage.length, 0);
  assert.equal(window.localStorage.getItem("detente:who"), null);
  assert.ok(asked.includes("GET /api/pull/o/r/7"));
  assert.ok(!view.querySelector(".file") && view.querySelector('a[href^="/login"]'), "what was shown is gone");
});

test("nothing asked before a sign out is answered after it", async () => {
  const given = { "/api/me": { login: "me", installed: true }, "/api/pulls": { requested: none, mine: none, reviewed: none }, "/api/repos": { then: () => {} }, "/logout": [204, {}] };
  const cut = [];
  const { view, window, asked } = await page("/", given, (w) => {
    const { fetch } = w;
    w.fetch = (url, options) => {
      options.signal.addEventListener("abort", () => cut.push([url, asked.includes("POST /logout")]));
      return fetch(url, options);
    };
  });
  const repositories = card(view, "Repositories");
  repositories.open = true;
  await settle(window);
  assert.equal(asked.at(-1), "GET /api/repos");
  button(view, "Sign out").click();
  await settle(window);
  assert.deepEqual(cut, [["/api/repos", false]]);
  assert.ok(asked.includes("POST /logout"));
});

test("signing out does not wait for the browser to drop the files it holds", async () => {
  const given = { "/api/me": { login: "me", installed: true }, "/api/pulls": { requested: none, mine: none, reviewed: none }, "/logout": [204, {}], "/forget": { then: () => {} } };
  const { view, window, asked } = await page("/", given, (w) => {
    const { fetch } = w;
    w.fetch = async (url, options) => Object.assign(await fetch(url, options), { headers: new Headers(url === "/logout" ? { "x-detente-forget": "1" } : {}) });
  });
  given["/api/me"] = [401, { error: "signed out" }];
  given["/api/pulls"] = [401, { error: "signed out" }];
  button(view, "Sign out").click();
  await settle(window);
  assert.ok(asked.indexOf("POST /forget") > asked.indexOf("POST /logout"));
  assert.ok(view.querySelector('a[href^="/login"]'), "signed out while that goes on");
});

test("the files the browser holds go when a sign in ends otherwise, once", async () => {
  const given = { ...answers(pull(), [file("a.rs")]), "/api/who": { login: "ann" }, "/forget": [204, {}] };
  const { window, asked } = await page("/pr/o/r/7", given);
  assert.ok(!asked.includes("POST /forget"));
  for (const path of Object.keys(given)) if (path !== "/forget") given[path] = [401, { error: "signed out" }];
  button(window.document, "Refresh").click();
  await settle(window);
  assert.equal(asked.filter((of) => of === "POST /forget").length, 1);
  // One who was not signed in has none.
  const never = await page("/pr/o/r/7", given);
  assert.ok(!never.asked.includes("POST /forget"));
});

test("what is written is kept for who was signed in last when that can not be asked", async () => {
  const given = { ...answers(pull(), [file("a.rs")]), "/api/who": { login: "ann" } };
  const first = await page("/pr/o/r/7", given);
  write(first.window, first.view.querySelector("#review textarea"), "mine");
  const keep = (w) => { for (const [key, kept] of Object.entries(first.window.localStorage)) w.localStorage.setItem(key, kept); };
  given["/api/who"] = [502, {}];
  const again = await page("/pr/o/r/7", given, keep);
  const box = again.view.querySelector("#review textarea");
  assert.equal(box.value, "mine");
  write(again.window, box, "mine, and more");
  assert.deepEqual(JSON.parse(again.window.localStorage.getItem("ann/writing:o/r/7")), { review: "mine, and more" });

  // Nor is it shown to one who is signed out.
  const out = await page("/issue/o/r/new", { "/api/who": [401, { error: "signed out" }] }, keep);
  assert.equal(out.window.localStorage.getItem("detente:who"), null);
});

test("an issue's, a commit's, and a run's address without its last part is the list of them", async () => {
  for (const [short, list, of] of [["/issue/o/r", "/issues/o/r", /repo%3Ao%2Fr/], ["/commit/o/r", "/commits/o/r", /o\/r\/history/], ["/run/o/r", "/runs/o/r", /o\/r\/runs/]]) {
    const { window, asked } = await page(short, {});
    assert.equal(window.location.pathname, list);
    assert.ok(asked.some((one) => of.test(one)), list);
    assert.ok(!asked.includes("GET /api/pulls"), "not the first page");
  }
});

test("an address without a page says so, and a branch is a commit's and a comparison's", async () => {
  for (const path of ["/run/o/r/abc", "/pr/o/r/abc", "/issue/o/r/7/x", "/commit/o/r/a/b"]) {
    const { view, asked } = await page(path, {});
    assert.equal(view.querySelector("[role=alert]").textContent, `There is no page here for ${path}`);
    assert.equal(view.querySelector("a.button").getAttribute("href"), "/");
    assert.deepEqual(asked, ["GET /api/me"]);
  }
  for (const [path, asks] of [["/commit/o/r/feat%2Fx", { to: "feat/x" }], ["/compare/o/r/v1.0..v2", { from: "v1.0", to: "v2" }],
    ["/compare/o/r/v1.0...v2", { from: "v1.0", to: "v2" }], ["/compare/o/r/feat/x", { from: "HEAD", to: "feat/x" }]]) {
    const { asked } = await page(path, {});
    assert.ok(asked.includes(`GET /api/repo/o/r/changes?${new URLSearchParams(asks)}`), path);
  }
});

test("a page that fails leads to the same thing on GitHub", async () => {
  const there = async (path, answers = {}) => {
    const { view, window } = await page(path, answers);
    await settle(window);
    const link = [...view.querySelectorAll("a")].find((a) => a.textContent === "Open on GitHub");
    return [link.href, link.target, view.querySelector("[role=alert]").textContent, Boolean(view.querySelector("a.button"))];
  };
  const said = (path) => `no ${path}`;
  assert.deepEqual(await there("/pr/o/r/7"), ["https://github.com/o/r/pull/7", "_blank", said("/api/pull/o/r/7"), false]);
  assert.deepEqual((await there("/pr/o/r/7?commit=abc1234"))[0], "https://github.com/o/r/pull/7/commits/abc1234");
  assert.deepEqual(await there("/pr/o/r"), ["https://github.com/o/r/pulls", "_blank", said("/api/search?q=repo%3Ao%2Fr+is%3Aopen+sort%3Aupdated-desc"), false]);
  assert.deepEqual((await there("/issues/o/r"))[0], "https://github.com/o/r/issues");
  assert.deepEqual(await there("/issue/o/r/9"), ["https://github.com/o/r/issues/9", "_blank", said("/api/issue/o/r/9"), false]);
  assert.deepEqual((await there("/search?q=is%3Aopen+x&issues=true"))[0], "https://github.com/search?q=is%3Aopen+x&type=issues");
  assert.deepEqual((await there("/notifications?repo=o/r"))[0], "https://github.com/notifications?query=repo%3Ao%2Fr");
  assert.deepEqual((await there("/search?q=x"))[0], "https://github.com/search?q=x&type=pullrequests");
  assert.deepEqual((await there("/"))[0], "https://github.com/pulls");
  assert.deepEqual((await there("/commit/o/r/abc1234"))[0], "https://github.com/o/r/commit/abc1234");
  assert.deepEqual((await there("/compare/o/r/v1%402...ann:x/y"))[0], "https://github.com/o/r/compare/v1%402...ann:x/y");
  assert.deepEqual((await there("/code/o/r?ref=x/y&path=a%20b"))[0], "https://github.com/o/r/tree/x/y/a%20b");
  assert.deepEqual((await there("/code/o/r"))[0], "https://github.com/o/r/tree/HEAD");
  assert.deepEqual((await there("/commits/o/r?ref=main&path=a%20b/c"))[0], "https://github.com/o/r/commits/main/a%20b/c");
  assert.deepEqual((await there("/commits/o/r"))[0], "https://github.com/o/r/commits/HEAD");
  assert.deepEqual((await there("/releases/o/r"))[0], "https://github.com/o/r/releases");
  assert.deepEqual((await there("/releases/o/r?tag=a%2Fb"))[0], "https://github.com/o/r/releases/tag/a%2Fb");
  assert.deepEqual((await there("/run/o/r/9"))[0], "https://github.com/o/r/actions/runs/9");
  assert.deepEqual((await there("/runs/o/r"))[0], "https://github.com/o/r/actions");
  // Where the app is not installed, installing it is offered; a limit says when to come back.
  const me = { "/api/me": { login: "me", repositories: "https://github.com/apps/x/installations/new" } };
  const refused = { ...me, "/api/issue/o/r/9": [403, { error: "The GitHub App is not installed on this repository.", kind: "not_installed" }] };
  assert.deepEqual((await there("/issue/o/r/9", refused)).slice(2), ["The GitHub App is not installed on this repository.", true]);
  const ways = async (more) => {
    const { view, window } = await page("/issue/o/r/9", { "/api/me": { ...me["/api/me"], ...more } });
    await settle(window);
    return [...view.querySelectorAll("a.button")].map((a) => a.textContent);
  };
  assert.deepEqual(await ways({ wider: true }), ["Install the app on this repository", "Sign in with OAuth"]);
  assert.deepEqual(await ways({ wide: true, wider: true }), [], "with OAuth there is nothing to install");
  const limited = { ...me, "/api/pull/o/r/7": [429, { error: "GitHub's rate limit for your account is used up. Try again in 5 minutes.", kind: "rate_limited", retry_after: 300 }] };
  assert.deepEqual((await there("/pr/o/r/7", limited)).slice(2), ["GitHub's rate limit for your account is used up. Try again in 5 minutes.", false]);
});

test("a pull request is one whatever case it was opened in", async () => {
  const given = Object.fromEntries(Object.entries(answers(pull({ url: "https://github.com/o/r/pull/7" }), [file("a.rs")]))
    .map(([path, answer]) => [path.replace("/o/r/7", "/O/R/7"), answer]));
  const { view, window } = await page("/pr/O/R/7", given, (w) => w.localStorage.setItem("writing:o/r/7", JSON.stringify({ review: "half" })));
  assert.equal(view.querySelector("#review textarea").value, "half");
  assert.deepEqual(JSON.parse(window.localStorage.getItem("recent")).map((r) => [r.path, r.repo]), [["/pr/o/r/7", "o/r"]]);
});

test("where the app is not installed the page says so, and offers OAuth", async () => {
  const refusal = [403, { error: "The GitHub App is not installed on this repository.", kind: "not_installed" }];
  const who = { login: "ann", wide: false, wider: true, repositories: "https://github.com/apps/x/installations/new" };
  const given = { ...answers(pull({ headRefOid: COMMIT }), [file("a.rs")]), "/api/who": who, "/api/pull/o/r/7/comment": refusal };
  const { view, window } = await page("/pr/o/r/7", given);
  assert.equal(view.querySelector(".readonly"), null, "not said before GitHub refuses");
  const write = async (w, v) => {
    const box = v.querySelector("#review textarea");
    box.value = "hello";
    button(v.querySelector("#review"), "Comment").click();
    await settle(w);
  };
  await write(window, view);
  await write(window, view);
  const notices = view.querySelectorAll(".readonly");
  assert.equal(notices.length, 1, "said once");
  assert.equal(view.firstElementChild, notices[0]);
  assert.match(notices[0].textContent, /You can read this here\. To comment or review, the GitHub App must be installed on o\/r\./);
  assert.deepEqual([...notices[0].querySelectorAll("a")].map((a) => [a.textContent, a.getAttribute("href")]), [
    ["Install the app", who.repositories],
    ["Sign in with OAuth", "/login?with=oauth&next=%2Fpr%2Fo%2Fr%2F7"],
  ]);
  // Once a write goes through, as after installing the app, it is no longer said.
  given["/api/pull/o/r/7/comment"] = said("<p>hello</p>");
  await write(window, view);
  assert.equal(view.querySelector(".readonly"), null);
  assert.equal(window.sessionStorage.getItem("readonly:o/r"), null);
  given["/api/pull/o/r/7/comment"] = refusal;
  // The next page of the repository says it up front; another repository's does not.
  const keep = (w) => w.sessionStorage.setItem("readonly:o/r", "1");
  const next = await page("/pr/o/r/7", given, keep);
  await settle(next.window);
  assert.ok(next.view.querySelector(".readonly"));
  const issue = { id: "I1", number: 8, title: "T", url: "u", state: "OPEN", createdAt: when, bodyHTML: "", author: { login: "ann" },
    comments: { totalCount: 0, nodes: [] } };
  const other = await page("/issue/o/r/8", { "/api/issue/o/r/8": issue, "/api/who": { ...who, wider: false, repositories: null } }, keep);
  await settle(other.window);
  assert.deepEqual([...other.view.querySelectorAll(".readonly a")].length, 0, "nothing to offer but the words");
  assert.ok(other.view.querySelector(".readonly"));
  const elsewhere = await page("/issue/o/q/8", { "/api/issue/o/q/8": issue, "/api/who": who }, keep);
  await settle(elsewhere.window);
  assert.equal(elsewhere.view.querySelector(".readonly"), null);
  // With OAuth there is nothing to install.
  const wide = await page("/pr/o/r/7", { ...given, "/api/who": { ...who, wide: true } }, keep);
  await settle(wide.window);
  assert.equal(wide.view.querySelector(".readonly"), null);

  // The first page offers it beside installing, and says which sign in is held.
  const lists = { requested: none, mine: none, reviewed: none };
  const home = await page("/?x=1", { "/api/me": { login: "me", installed: false, repositories: who.repositories, wide: false, wider: true }, "/api/pulls": lists });
  const offers = [...home.view.querySelectorAll("a")].filter((a) => /OAuth/.test(a.textContent));
  assert.deepEqual(offers.map((a) => a.getAttribute("href")), ["/login?with=oauth&next=%2F%3Fx%3D1", "/login?with=oauth&next=%2F%3Fx%3D1"]);
  const signedIn = (shown) => shown.view.querySelector("footer span").textContent;
  assert.equal(signedIn(home), "Signed in as me with the GitHub App (where it is installed)");
  const held = await page("/", { "/api/me": { login: "me", installed: true, wide: true, wider: true }, "/api/pulls": lists });
  assert.equal(signedIn(held), "Signed in as me with OAuth (all your repositories)");
  const back = [...held.view.querySelectorAll("a")].filter((a) => /^Switch|OAuth/.test(a.textContent));
  assert.deepEqual(back.map((a) => [a.textContent, a.getAttribute("href")]), [["Switch to the GitHub App", "/login?with=app&next=%2F"]]);
  // Where no OAuth app is set there is nothing to switch to.
  const only = await page("/", { "/api/me": { login: "me", installed: true, wide: false, wider: false }, "/api/pulls": lists });
  assert.equal(signedIn(only), "Signed in as me with the GitHub App (where it is installed)");
  assert.ok(![...only.view.querySelectorAll("a")].some((a) => /^Switch/.test(a.textContent)));
});

test("many passed checks are a line, long comments are cut, and authors have their picture", async () => {
  const run = (name, conclusion) => ({ __typename: "CheckRun", name, status: "COMPLETED", conclusion });
  const nodes = [
    ...Array.from({ length: 4 }, (_, k) => run(`ok ${k}`, "SUCCESS")), run("lint", "FAILURE"),
    run("skip a", "SKIPPED"), run("skip b", "SKIPPED"), { __typename: "CheckRun", name: "slow", status: "IN_PROGRESS" },
  ];
  const long = `<p>${"word ".repeat(300)}</p>`;
  const ann = { login: "ann", avatarUrl: "https://avatars.example/u/1?v=4" };
  const p = pull({
    author: { login: "bo", avatarUrl: "https://avatars.example/u/2" },
    commits: { nodes: [{ commit: { statusCheckRollup: { state: "FAILURE", contexts: { nodes } } } }] },
    comments: { totalCount: 2, nodes: [said(long, { id: "IC_1", author: ann }), said("<p>short</p>", { id: "IC_2" })] },
    reviewThreads: { totalCount: 2, nodes: [thread({ isOutdated: true, line: null }), thread({ isResolved: true })] },
  });
  const { view } = await page("/pr/o/r/7", answers(p, [file("a.rs")]));
  const checks = [...view.querySelectorAll("details.card")].find((c) => /Checks/.test(c.querySelector("summary").textContent));
  // What failed or runs shows; the rest are counted, and open when asked.
  const quiet = checks.querySelector("details.quiet");
  assert.equal(quiet.querySelector("summary").textContent, "4 passed, 2 skipped");
  assert.deepEqual([...checks.querySelectorAll(".check")].filter((c) => !quiet.contains(c)).map((c) => c.textContent), ["lint failed", "slow running"]);
  assert.equal(quiet.querySelectorAll(".check").length, 6);
  assert.equal(quiet.open, false);

  // A long comment is cut until asked for; a short one is whole.
  const talk = [...view.querySelectorAll("details.card")].find((c) => /Conversation/.test(c.textContent));
  const [first, second] = [...talk.querySelectorAll(".said")].filter((s) => /word|short/.test(s.textContent));
  assert.ok(first.querySelector(".text").classList.contains("clamp"));
  button(first, "Show all").click();
  assert.ok(!first.querySelector(".text").classList.contains("clamp"));
  assert.deepEqual([second.querySelector(".clamp"), button(second, "Show all")], [null, undefined]);

  // Pictures are asked for small, and only where GitHub gave one.
  assert.deepEqual([...view.querySelectorAll("img.avatar")].map((i) => i.getAttribute("src")),
    ["https://avatars.example/u/2?s=40", "https://avatars.example/u/1?v=4&s=40"]);
  assert.equal(second.querySelector("img.avatar"), null);
  const picture = first.querySelector("img.avatar");
  picture.dispatchEvent(new picture.ownerDocument.defaultView.Event("error"));
  assert.equal(first.querySelector("img.avatar"), null, "one that does not load is taken away");

  // A thread that is resolved, or on code that is gone, is a line until it is opened.
  assert.deepEqual([...view.querySelectorAll("details.thread")].map((t) => t.open), [false, false]);
  assert.deepEqual([...view.querySelectorAll("details.thread > summary")].map((s) => [...s.children].map((c) => c.textContent)),
    [["outdated, open, 1 comment", "ann why?"], ["line 2, resolved, 1 comment", "ann why?"]], "and says how it starts");
});

test("errors nothing caught are reported, a few at most and without what was read", async () => {
  const { window, sent } = await page("/pr/o/r/7", answers(pull(), [file("a.rs")]));
  const before = sent.length;
  const failed = new Error("could not read /api/pull/o/r/7/files?page=2 of /pr/o/r/7");
  failed.stack = "Error: x\n    at load (https://detente.example/app.js:12:34)";
  window.dispatchEvent(new window.ErrorEvent("error", { error: failed, message: failed.message }));
  window.dispatchEvent(new window.ErrorEvent("error", { message: "Script error." }));
  const rejected = new window.Event("unhandledrejection");
  rejected.reason = "plain words";
  window.dispatchEvent(rejected);
  window.dispatchEvent(new window.ErrorEvent("error", { message: "one too many" }));
  assert.deepEqual(sent.slice(before), [
    { url: "/api/report", body: { message: "could not read /api... of /pr...", page: "pr", at: "app.js:12:34" } },
    { url: "/api/report", body: { message: "Script error.", page: "pr", at: "" } },
    { url: "/api/report", body: { message: "plain words", page: "pr", at: "" } },
  ]);
  const home = await page("/", {});
  home.window.dispatchEvent(new home.window.ErrorEvent("error", { message: "x".repeat(300) }));
  assert.deepEqual([home.sent.at(-1).body.page, home.sent.at(-1).body.message.length], ["home", 200]);
});

test("the first page lists what was opened lately and the repositories reached", async () => {
  const who = { "/api/who": { login: "me" } };
  const opened = await page("/pr/o/r/7", { ...answers(pull(), [file("a.rs")]), ...who });
  const kept = () => JSON.parse(opened.window.localStorage.getItem("me/recent"));
  assert.deepEqual(kept().map(({ at, updated, ...seen }) => [seen, typeof at, typeof updated]),
    [[{ path: "/pr/o/r/7", repo: "o/r", number: 7, title: "Fix <b>it</b>" }, "number", "number"]]);
  const issue = { id: "I1", number: 8, title: "Broken `x`", url: "u", state: "OPEN", createdAt: when, bodyHTML: "", author: { login: "ann" },
    comments: { totalCount: 0, nodes: [] } };
  const carry = (w) => w.localStorage.setItem("me/recent", JSON.stringify(kept()));
  const second = await page("/issue/o/r/8", { "/api/issue/o/r/8": issue, ...who }, carry);
  // Opened again, one is listed once, first.
  const again = await page("/pr/o/r/7", { ...answers(pull(), [file("a.rs")]), ...who },
    (w) => w.localStorage.setItem("me/recent", second.window.localStorage.getItem("me/recent")));
  const recent = again.window.localStorage.getItem("me/recent");
  assert.deepEqual(JSON.parse(recent).map((seen) => seen.path), ["/pr/o/r/7", "/issue/o/r/8"]);

  const lists = { requested: none, mine: none, reviewed: none };
  const repos = [{ name: "o/secret", private: true, pushedAt: when, description: null }, { name: "o/r", private: false, pushedAt: null }];
  const given = { "/api/me": { login: "me", installed: true }, "/api/pulls": lists, "/api/repos": [502, { error: "GitHub said 502" }] };
  const { view, window, asked } = await page("/", given, (w) => {
    w.localStorage.setItem("me/recent", recent);
    w.localStorage.setItem("bo/recent", JSON.stringify([{ path: "/pr/x/y/1", repo: "x/y", number: 1, title: "Another's", at: 1 }]));
  });
  const cards = () => [...view.querySelectorAll("details.card")];
  const lately = cards().find((c) => /Recently viewed \(2\)/.test(c.querySelector("summary").textContent));
  assert.deepEqual([...lately.querySelectorAll("a.row")].map((a) => [a.getAttribute("href"), a.querySelector("b").textContent]),
    [["/pr/o/r/7", "Fix <b>it</b>"], ["/issue/o/r/8", "Broken x"]]);
  assert.match(lately.querySelector("a.row").textContent, /o\/r #7.*now/);

  // The repositories are read when asked for, and again after a failure.
  const reached = cards().find((c) => /Repositories/.test(c.querySelector("summary").textContent));
  assert.ok(!asked.includes("GET /api/repos"));
  // Opening a card tells of it once things settle, as in a browser.
  const toggle = async () => {
    reached.open = !reached.open;
    await settle(window);
  };
  await toggle();
  assert.match(reached.textContent, /GitHub said 502/);
  given["/api/repos"] = repos;
  await toggle();
  await toggle();
  assert.deepEqual([...reached.querySelectorAll("a.row")].map((a) => [a.getAttribute("href"), a.textContent]),
    [["/pr/o/secret", "o/secretprivatepushed 3h ago"], ["/pr/o/r", "o/r"]]);
  await toggle();
  await toggle();
  assert.equal(asked.filter((a) => a === "GET /api/repos").length, 2, "read once");

  // Seen installed, the app is not asked about again on this visit.
  assert.equal(window.sessionStorage.getItem("installed"), "1");
  const next = await page("/", { "/api/me?installed=true": { login: "me", installed: true }, "/api/pulls": lists, "/api/repos": [] },
    (w) => w.sessionStorage.setItem("installed", "1"));
  assert.ok(next.asked.includes("GET /api/me?installed=true"));
  assert.equal(next.view.querySelector("[role=alert]"), null);
  const empty = [...next.view.querySelectorAll("details.card")].find((c) => /Repositories/.test(c.textContent));
  assert.ok(![...next.view.querySelectorAll("details.card")].some((c) => /Recently viewed/.test(c.textContent)));
  empty.open = true;
  await settle(next.window);
  assert.match(empty.textContent, /None yet\./);
});

test("settings, keys, and the bar's other places", async () => {
  // Settings are kept in the browser and change the page at once.
  const lists = { requested: none, mine: none, reviewed: none };
  const home = await page("/", { "/api/me": { login: "me", installed: true }, "/api/pulls": lists },
    (w) => { w.localStorage.setItem("detente:theme", "dark"); w.localStorage.setItem("detente:size", "99"); });
  const root = home.window.document.documentElement.style;
  assert.deepEqual([root.getPropertyValue("color-scheme"), root.getPropertyValue("--code-size"), root.getPropertyValue("--tab-width")], ["dark", "12px", ""]);
  const card = [...home.view.querySelectorAll("details.card")].find((c) => /Settings/.test(c.querySelector("summary").textContent));
  const [theme, size, tab] = card.querySelectorAll("select");
  assert.deepEqual([theme.value, size.value, tab.value], ["dark", "12", ""]);
  const pick = (select, value) => {
    select.value = value;
    select.dispatchEvent(new home.window.Event("change"));
  };
  pick(theme, "system"); pick(size, "14"); pick(tab, "8");
  assert.deepEqual([root.getPropertyValue("color-scheme"), root.getPropertyValue("--code-size"), root.getPropertyValue("--tab-width")], ["light dark", "14px", "8"]);
  assert.deepEqual(["theme", "size", "tab"].map((n) => home.window.localStorage.getItem(`detente:${n}`)), ["system", "14", "8"]);
  pick(tab, "");
  assert.equal(root.getPropertyValue("--tab-width"), "");

  const threads = [thread({ id: "T1" }), thread({ id: "T2", line: 3 }), thread({ id: "T3", path: "b.rs", isResolved: true })];
  const p = pull({ id: "P1", headRefOid: COMMIT, reviewThreads: { totalCount: 3, nodes: threads } });
  const given = { ...answers(p, [file("a.rs"), file("b.rs")]), "/api/viewed": {}, "/api/thread/T1/resolve": { isResolved: true }, "/api/thread/T2/resolve": { isResolved: true } };
  const shared = [];
  const { view, bar, window, scrolled, sent, asked } = await page("/pr/o/r/7", given, (w) => {
    Object.defineProperty(w.navigator, "clipboard", { value: { writeText: async (text) => { shared.push(text); } } });
  });
  const [a, b] = view.querySelectorAll(".file");
  // A file's header names the body it opens.
  assert.equal(a.querySelector("button").getAttribute("aria-controls"), a.querySelector(".diff").id);
  assert.notEqual(a.querySelector(".diff").id, b.querySelector(".diff").id);

  // The keys go to the files and through the open threads, and mark the file gone to.
  const key = (k, target = window.document.body, more = {}) => target.dispatchEvent(new window.KeyboardEvent("keydown", { key: k, bubbles: true, ...more }));
  key("j");
  assert.equal(scrolled.at(-1), a);
  key("n");
  const first = scrolled.at(-1);
  key("n");
  assert.notEqual(scrolled.at(-1), first);
  key("p");
  assert.equal(scrolled.at(-1), first);
  const before = [scrolled.length, sent.length];
  key("j", view.querySelector("#review textarea"));
  key("j", window.document.body, { ctrlKey: true });
  key("x");
  assert.deepEqual([scrolled.length, sent.length], before, "not while writing, with a modifier, or for other keys");
  key("v");
  await settle(window);
  assert.deepEqual(sent.at(-1), { url: "/api/viewed", body: { pull: "P1", path: "a.rs", viewed: true, commit: COMMIT } });

  // More leads to the rest of the page, and shares its link.
  const more = button(bar, "More");
  const sheet = bar.querySelector(".sheet");
  // Touching the page, or Escape, closes the menu, and does nothing to one closed.
  for (const leave of [() => view.click(), () => window.document.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Escape" }))]) {
    more.click();
    assert.equal(sheet.hidden, false);
    leave();
    assert.equal(sheet.hidden, true);
    leave();
    assert.equal(sheet.hidden, true);
  }
  assert.equal(sheet.hidden, true);
  more.click();
  assert.deepEqual([sheet.hidden, more.getAttribute("aria-expanded")], [false, "true"]);
  button(sheet, "Top").click();
  assert.deepEqual([scrolled.at(-1), sheet.hidden], [view, true]);
  button(sheet, "Merge").click();
  assert.equal(scrolled.at(-1).id, "merge");
  button(sheet, "Checks").click();
  assert.ok(scrolled.at(-1).open && /^Checks/.test(scrolled.at(-1).textContent));
  button(sheet, "Files").click();
  assert.match(scrolled.at(-1).textContent, /Files \(2\)/);
  assert.equal(scrolled.at(-1).querySelector("details").open, true);
  button(sheet, "Share").click();
  await settle(window);
  assert.deepEqual(shared, ["https://detente.example/pr/o/r/7"]);
  assert.match(sheet.textContent, /Link copied\./);
  assert.equal([...sheet.querySelectorAll("a")].find((l) => l.textContent === "GitHub").href, "https://github.com/o/r/pull/7");
  assert.equal(sheet.querySelector("a.wide-only").href, "detente://pr/o/r/7");

  // Resolved threads can be left out; a file's open threads are resolved together.
  const hide = [...view.querySelectorAll(".wrap label")].find((l) => /Hide resolved/.test(l.textContent)).querySelector("input");
  hide.checked = true;
  hide.dispatchEvent(new window.Event("change"));
  assert.ok(a.parentElement.classList.contains("hide-done"));
  assert.deepEqual(offers(b), ["Comment on file", "View file"]);
  const reads = asked.length;
  assert.deepEqual(offers(a), ["Comment on file", "View file", "Resolve all 2 threads"]);
  const dots = button(a, "More on this file");
  dots.click();
  a.querySelector(".head > .sheet").click();
  assert.equal(dots.getAttribute("aria-expanded"), "true");
  button(b, "More on this file").click();
  assert.deepEqual([a, b].map((f) => f.querySelector(".head > .sheet").hidden), [true, false], "one at a time");
  key("Escape");
  assert.equal(b.querySelector(".head > .sheet").hidden, true);
  onFile(a, "Resolve all 2 threads");
  assert.equal(a.querySelector(".head .sure > span").textContent, "Resolve all 2 threads of this file?", "asked about first");
  button(a.querySelector(".head"), "Cancel").click();
  assert.equal(sent.at(-1).url, "/api/viewed");
  onFile(a, "Resolve all 2 threads");
  button(a.querySelector(".head"), "Resolve").click();
  await settle(window);
  await settle(window);
  assert.deepEqual(sent.slice(-2).map((x) => x.url), ["/api/thread/T1/resolve", "/api/thread/T2/resolve"]);
  assert.ok(asked.slice(reads).includes("GET /api/pull/o/r/7"), "read again");

  // Where the system shares, it does; and the page is a skeleton until it is read.
  const phone = await page("/pr/o/r/7", given, (w) => {
    Object.defineProperty(w.navigator, "share", { value: async (link) => { shared.push(link.title); } });
  });
  button(phone.bar, "Share").click();
  await settle(phone.window);
  assert.equal(shared.at(-1), "Fix <b>it</b> #7");
  let waiting;
  const slow = await page("/", { "/api/me": { login: "me" }, "/api/pulls": lists }, (w) => {
    const fetch = w.fetch;
    w.fetch = async (...args) => {
      waiting = waiting || w.document.querySelector(".skeleton")?.getAttribute("aria-label");
      return fetch(...args);
    };
  });
  assert.equal(waiting, "Loading");
  assert.equal(slow.view.querySelector(".skeleton"), null);
});

test("threads resolved together before one that fails show it", async () => {
  const nodes = [1, 2, 3].map((n) => thread({ id: `T${n}`, line: 2, comments: { totalCount: 1, nodes: [said(`<p>c${n}</p>`)] } }));
  const given = answers(pull({ id: "P1", reviewThreads: { totalCount: 3, nodes } }), [file("a.rs")]);
  given["/api/thread/T1/resolve"] = { isResolved: true };
  given["/api/thread/T2/resolve"] = [502, { error: "GitHub is down" }];
  const { view, window, sent } = await page("/pr/o/r/7", given);
  const section = view.querySelector(".file");
  onFile(section, "Resolve all 3 threads");
  button(section.querySelector(".sure"), "Resolve").click();
  await settle(window);
  assert.equal(sent.length, 2);
  assert.deepEqual([...section.querySelectorAll(".thread")].map((t) => [t.open, Boolean(button(t, "Unresolve"))]), [[false, true], [true, false], [true, false]]);
  assert.match(section.querySelector(".facts").textContent, /2 open comments.*GitHub is down/);
  onFile(section, "Resolve all 2 threads");
  assert.ok(button(section.querySelector(".sure"), "Resolve"));
});

test("a box waits while what is in it is sent", async () => {
  const mine = said("<p>first</p>", { id: "IC_1", url: "https://github.com/o/r/pull/7#issuecomment-1", body: "first", viewerCanUpdate: true });
  const given = answers(pull({ viewerCanUpdate: true, body: "why", comments: { totalCount: 1, nodes: [mine] },
    reviewThreads: { totalCount: 1, nodes: [thread({ id: "PRRT_1", line: 1 })] } }), [file("a.rs", { patch: "@@ -1 +1 @@\n-a\n+b" })]);
  const { view, window, sent } = await page("/pr/o/r/7", given);
  const states = (box) => [box.querySelector("textarea").readOnly, [...box.querySelectorAll(".compose > .buttons button")].every((b) => b.disabled)];
  /** Presses `label` in `box`, whose answer from `url` waits, and gives how it is until then and after. */
  const press = async (box, label, url, body, answer = [502, { error: "GitHub said 502" }]) => {
    let done;
    given[url] = new Promise((then) => { done = then; });
    box.querySelector("textarea").value = body;
    button(box, label).click();
    await settle(window);
    const waiting = states(box);
    assert.equal(sent.at(-1).url, url);
    done(answer);
    await settle(window);
    return [waiting, box.querySelector("textarea").value, box.querySelector("textarea").readOnly];
  };
  const review = view.querySelector("#review");
  assert.deepEqual(await press(review, "Approve", "/api/pull/o/r/7/review", "fine"), [[true, true], "fine", false]);
  assert.deepEqual(await press(review, "Preview", "/api/preview", "fine"), [[true, true], "fine", false]);
  const reply = view.querySelector("details.thread");
  assert.deepEqual(await press(reply, "Reply", "/api/thread/PRRT_1/reply", "ok"), [[true, true], "ok", false]);
  reply.querySelector("textarea").dispatchEvent(new window.Event("input"));
  assert.deepEqual(await press(reply, "Reply and resolve", "/api/thread/PRRT_1/reply", "ok"), [[true, true], "ok", false]);
  view.querySelector(".ln.add .n").click();
  const line = [...view.querySelectorAll(".thread")].find((box) => button(box, "Add to review"));
  assert.deepEqual(await press(line, "Comment", "/api/pull/o/r/7/line", "hm"), [[true, true], "hm", false]);
  const comment = view.querySelector("#issuecomment-1");
  button(comment, "Edit").click();
  assert.deepEqual(await press(comment, "Save", "/api/comment/IC_1/edit", "second"), [[true, true], "second", false]);
  button(view, "Edit title, description, or base").click();
  const edit = view.querySelector(".edit");
  const title = edit.querySelector("input");
  const pressed = press(edit, "Save", "/api/pull/o/r/7/act", "more");
  assert.equal(title.readOnly, true);
  assert.deepEqual([await pressed, title.readOnly], [[[true, true], "more", false], false]);
});

test("a comment is previewed as GitHub draws it, and the first page lists mentions and assignments", async () => {
  const given = { ...answers(pull({ headRefOid: COMMIT }), [file("a.rs")]), "/api/preview": { bodyHTML: "<p>see <a href=\"https://github.com/o/r/pull/7\">#7</a></p>" } };
  const { view, window, sent } = await page("/pr/o/r/7", given);
  const review = view.querySelector("#review");
  const box = review.querySelector("textarea");
  const look = button(review, "Preview");
  look.click();
  assert.match(review.textContent, /Write something first\./);
  box.value = "see #7";
  look.click();
  await settle(window);
  assert.deepEqual(sent.at(-1), { url: "/api/preview", body: { body: "see #7", repo: "o/r" } });
  const drawn = review.querySelector(".preview");
  assert.deepEqual([box.hidden, drawn.hidden, look.textContent, look.getAttribute("aria-pressed")], [true, false, "Write", "true"]);
  assert.equal(drawn.querySelector("a").getAttribute("href"), "/pr/o/r/7");
  // Back to writing, with what was written.
  look.click();
  assert.deepEqual([box.hidden, drawn.hidden, look.textContent, box.value], [false, true, "Preview", "see #7"]);
  given["/api/preview"] = [502, { error: "GitHub said 502" }];
  look.click();
  await settle(window);
  assert.ok(!box.hidden && /GitHub said 502/.test(review.textContent));
  // Sent while the preview shows, the box is there to write in again.
  given["/api/preview"] = { bodyHTML: "<p>see 7</p>" };
  given["/api/pull/o/r/7/comment"] = said("see 7");
  look.click();
  await settle(window);
  assert.ok(box.hidden);
  button(review, "Comment").click();
  await settle(window);
  assert.deepEqual([box.hidden, drawn.hidden, look.textContent, box.value], [false, true, "Preview", ""]);

  const lists = { requested: none, mine: none, reviewed: none, mentioned: { issueCount: 1, nodes: [row(4)] }, assigned: { issueCount: 1, nodes: [row(5)] } };
  const home = await page("/", { "/api/me": { login: "me", installed: true }, "/api/pulls": lists });
  assert.match(home.view.textContent, /Mentioning you.*Change 4.*Assigned to you.*Change 5/s);
  // One list shows at a time: the first with anything in it, then the one last chosen.
  const tabs = () => [...home.view.querySelectorAll("[role=tab]")];
  const shown = (view) => [...view.querySelectorAll("[role=tabpanel]")].filter((p) => !p.hidden).map((p) => p.id);
  assert.deepEqual(tabs().map((t) => [t.textContent, t.getAttribute("aria-selected")]),
    [["To review", "false"], ["Mentions (1)", "true"], ["Assigned (1)", "false"]]);
  assert.deepEqual(shown(home.view), ["list-mentioned"]);
  tabs()[2].click();
  assert.deepEqual(shown(home.view), ["list-assigned"]);
  // One tab is in the order of the Tab key; the arrows go to the others, around.
  assert.deepEqual(tabs().map((t) => t.tabIndex), [-1, -1, 0]);
  const arrow = (key) => home.window.document.activeElement.dispatchEvent(new home.window.KeyboardEvent("keydown", { key, bubbles: true }));
  tabs()[2].focus();
  arrow("ArrowRight");
  assert.deepEqual(shown(home.view), ["list-requested"]);
  arrow("ArrowLeft");
  assert.equal(home.window.document.activeElement, tabs()[2]);
  const kept = home.window.localStorage.getItem("me/list");
  assert.equal(kept, "assigned");
  const again = await page("/", { "/api/me": { login: "me", installed: true }, "/api/pulls": lists },
    (window) => window.localStorage.setItem("me/list", "assigned"));
  assert.deepEqual(shown(again.view), ["list-assigned"]);
  // A single list has no tabs.
  const one = await page("/", { "/api/me": { login: "me", installed: true }, "/api/pulls": { requested: none } });
  assert.equal(one.view.querySelector("[role=tablist]"), null);
  assert.deepEqual(shown(one.view), ["list-requested"]);
});

test("a run under way is cancelled, and one waiting for leave is approved", async () => {
  const run = (name, id, extra) => ({ __typename: "CheckRun", name, databaseId: id, checkSuite: { workflowRun: { databaseId: id } }, ...extra });
  const nodes = [
    run("build", 5, { status: "IN_PROGRESS" }), run("lint", 5, { status: "IN_PROGRESS" }),
    run("fork", 6, { status: "COMPLETED", conclusion: "ACTION_REQUIRED" }),
    { __typename: "StatusContext", context: "old", state: "PENDING" },
  ];
  const commits = { nodes: [{ commit: { statusCheckRollup: { state: "PENDING", contexts: { nodes } } } }] };
  const given = { ...answers(pull({ commits }), [file("a.rs")]), "/api/pull/o/r/7/act": { cancelled: true } };
  const { view, sent, window } = await page("/pr/o/r/7", given);
  const rows = [...view.querySelectorAll(".check")].filter((c) => /build|lint|fork|old/.test(c.textContent));
  const named = (name) => rows.find((c) => c.textContent.startsWith(name));
  assert.deepEqual([button(named("build"), "Cancel run"), button(named("lint"), "Cancel run"), button(named("old"), "Cancel run")].map(Boolean),
    [true, false, false], "once for a run, and only for a workflow's");
  button(named("build"), "Cancel run").click();
  await settle(window);
  assert.deepEqual(sent.at(-1).body, { action: "cancel_run", run: 5 });
  const fork = [...view.querySelectorAll(".check")].find((c) => c.textContent.startsWith("fork"));
  button(fork, "Approve and run").click();
  await settle(window);
  assert.deepEqual(sent.at(-1).body, { action: "approve_run", run: 6 });
  // One who may not write is offered neither.
  const reader = await page("/pr/o/r/7", answers(pull({ commits, repository: { viewerPermission: "READ" } }), [file("a.rs")]));
  assert.deepEqual([button(reader.view, "Cancel run"), button(reader.view, "Approve and run")], [undefined, undefined]);
});

test("an error says what went wrong and is tried again", async () => {
  const given = { "/api/me": { login: "me" }, "/api/pulls": [502, { error: "GitHub said 500" }] };
  const { view, window } = await page("/", given);
  assert.equal(view.querySelector("[role=alert]").textContent, "GitHub said 500");
  given["/api/pulls"] = { requested: none, mine: none, reviewed: none };
  view.querySelector("button").click();
  await new Promise((r) => window.setTimeout(r, 5));
  assert.match(view.textContent, /Nothing is waiting for you/);
});

test("the first page lists what waits for review, and opens any other", async () => {
  const { view, window, made, asked, top } = await page("/", {
    "/api/me": { login: "me", repositories: "https://github.com/apps/x/installations/new" },
    "/api/pulls": { requested: { issueCount: 3, nodes: [row(1), {}, row(2, { isDraft: true, author: null })] }, mine: { issueCount: 1, nodes: [row(3)] }, reviewed: none },
    "/logout": [204, {}],
  });
  const links = [...view.querySelectorAll("a.row")].map((a) => a.getAttribute("href"));
  assert.deepEqual(links, ["/pr/o/r/1", "/pr/o/r/2", "/pr/o/r/3"]);
  assert.match(view.textContent, /Waiting for your review \(3\).*checks failed.*1 more on GitHub.*Yours \(1\)/s);
  assert.doesNotMatch(view.textContent, /Reviewed by you|Install the GitHub App/);
  assert.equal(made.named("https://github.com/o/r.rs/pull/12/files"), "/pr/o/r.rs/12");
  assert.equal(made.named(" o/r#12 "), "/pr/o/r/12");
  assert.equal(made.named("https://github.com/o/r/pull/new/feat/x"), "/pr/o/r/new?head=feat%2Fx");
  assert.equal(made.named("o/r.rs"), "/pr/o/r.rs");
  assert.equal(made.named("https://github.com/o/r/pulls?q=is%3Aopen"), "/search?q=repo%3Ao%2Fr+is%3Aopen");
  assert.equal(made.named("https://github.com/o/r"), "/pr/o/r");
  assert.equal(made.named("https://evil.example/o/r/pull/1"), null);
  const at = {
    "github.com/o/r/pull/12": "/pr/o/r/12", "http://www.github.com/o/r.git": "/pr/o/r", "https://github.com/o/r/": "/pr/o/r",
    "https://github.com/o/r/issues/5#issuecomment-1": "/issue/o/r/5#issuecomment-1", "https://github.com/o/r/pull/12/files#r34": "/pr/o/r/12#discussion_r34", "https://github.com/o/r/issues": "/issues/o/r", "https://github.com/o/r/issues?q=is%3Aopen+label%3Abug": "/search?q=repo%3Ao%2Fr+is%3Aopen+label%3Abug&issues=true", "https://github.com/o/r/issues?page=2": "/issues/o/r",
    "https://github.com/o/r/commit/abc1234": "/commit/o/r/abc1234", "https://github.com/o/r/commit/HEAD": "/commit/o/r/HEAD",
    "https://github.com/o/r/compare/feat/x": "/compare/o/r/feat/x",
    "https://github.com/o/r/compare/v1...ann:x/y?expand=1": "/compare/o/r/v1...ann:x/y",
    "https://github.com/o/r/blob/main/src/a%20b.rs#L12-L14": "/code/o/r?ref=main&path=src%2Fa+b.rs#L12-L14", "https://github.com/o/r/blob/main/a.rs#L3C1-L4C2": "/code/o/r?ref=main&path=a.rs#L3-L4", "https://github.com/o/r/tree/v1": "/code/o/r?ref=v1",
    "https://github.com/o/r/tree/%zz": "/code/o/r?ref=%25zz",
    "https://github.com/o/r/actions/runs/9/job/11?pr=7": "/run/o/r/9", "https://github.com/o/r/actions": "/runs/o/r",
    "https://github.com/ann": "/user/ann", "github.com/orgs/o/?tab=x": "/user/o", "@ann-b": "/user/ann-b",
    "https://github.com/o/r/actions?query=x": "/runs/o/r", "https://github.com/o/r/actions/workflows/ci.yml?query=x": "/runs/o/r?workflow=ci.yml",
    "https://github.com/o/r/releases/latest": "/releases/o/r", "https://github.com/o/r/pulls": "/pr/o/r", "https://github.com/o/r/issues?q=is%3Apr+x": "/search?q=repo%3Ao%2Fr+is%3Apr+x",
    "https://github.com/pulls?q=x": "/search?q=x", "github.com/issues?q=x": "/search?q=x&issues=true", "https://github.com/search?q=x&type=pullrequests": "/search?q=x", "https://github.com/search?type=issues&q=x": "/search?q=x&issues=true",
    "https://github.com/search?q=x": "/search?q=x&repos=true",
  };
  assert.deepEqual(Object.keys(at).map(made.named), Object.values(at));
  for (const other of ["github.com", "https://github.com/settings", "https://github.com/pulls", "https://github.com/search?q=x&type=code", "https://github.com/o/r/search?q=x",
    "https://github.com/orgs/o/repositories", "https://github.com/pulls/review-requested", "https://github.com/issues/assigned",
    ...["milestones", "labels/bug", "discussions", "discussions/4", "wiki", "security", "commit/abc1234/checks", "commit/abc1234.patch"].map((rest) => `https://github.com/o/r/${rest}`), "ann", "@ann fix", "fix a/b", "repo:o/r is:open"]) assert.equal(made.named(other), null, other);
  // A draft says so, and what a title has in backticks is code.
  const [, draft] = view.querySelectorAll("a.row");
  assert.equal(draft.querySelector(".chip.draft").textContent, "draft");
  assert.equal(view.querySelector("a.row .chip"), draft.querySelector(".chip"), "open ones say nothing");
  assert.deepEqual(made.ago && [0, 13, 14, 62, 63, 729, 730, 1500].map((days) => made.ago(new Date(Date.now() - days * 86400e3 - 1000).toISOString(), Date.now())),
    ["now", "13d ago", "2w ago", "8w ago", "2mo ago", "23mo ago", "1y ago", "4y ago"]);
  assert.match(draft.querySelector("[title]").title, /\d{4}|\d\d/);

  // One box: nothing is done with nothing in it; the rest is tried in the next test.
  const form = view.querySelector("form[role=search]");
  assert.equal(view.querySelectorAll("form").length, 1);
  form.dispatchEvent(new window.Event("submit", { cancelable: true }));
  // Signing out and the repositories are at the foot, not the top.
  assert.equal(top.textContent, "detente");
  const foot = view.querySelector("footer");
  assert.match(foot.textContent, /Signed in as me.*Choose the repositories shown.*Sign out/);
  const desktop = [...foot.querySelectorAll("a")].find((a) => a.textContent === "Install the desktop app");
  assert.equal(desktop.href, "https://jaemk.github.io/detente/guide/install.html");
  assert.equal(desktop.target, "_blank");
  // Coming back to the list after a while reads it again; a short while does not.
  const before = asked.length;
  made.resumed(60e3);
  assert.equal(asked.length, before);
  made.resumed(6 * 60e3);
  await settle(window);
  assert.deepEqual(asked.slice(before), ["GET /api/me", "GET /api/pulls"]);
  view.querySelector("footer button").click();
  await new Promise((r) => window.setTimeout(r, 5));
  assert.ok(asked.includes("POST /logout"));
});

test("the first page asks to install the app until it is", async () => {
  const pulls = { requested: none, mine: none, reviewed: none };
  const install = "https://github.com/apps/x/installations/new";
  const { view } = await page("/", { "/api/me": { login: "me", repositories: install, installed: false }, "/api/pulls": pulls });
  const card = view.querySelector(".install");
  assert.equal(view.firstChild.nextSibling, card, "right under the title");
  assert.equal(card.querySelector("a.primary").getAttribute("href"), install);
  const unknown = await page("/", { "/api/me": { login: "me", repositories: install, installed: null }, "/api/pulls": pulls });
  assert.equal(unknown.view.querySelector(".install"), null);
});

const LACKS = [
  { account: "O", url: "https://github.com/settings/installations/1", permissions: [{ name: "Deployments", what: "approving releases" }] },
  { account: "p", url: "https://github.com/settings/installations/2", permissions: [{ name: "Actions", what: "runs" }] },
];

test("the first page names the permissions the app was not given, until put off or given", async () => {
  const me = { login: "me", installed: true, missing: LACKS };
  const given = { "/api/me": me, "/api/me?installed=true": { ...me, missing: [] }, "/api/pulls": { requested: none, mine: none, reviewed: none } };
  const { view, window } = await page("/", given);
  const box = view.querySelector(".permissions");
  assert.match(box.textContent, /On O it was not given:Deployments, for approving releases/);
  assert.deepEqual([...box.querySelectorAll("a")].map((a) => [a.textContent, a.getAttribute("href")]), [
    ["Review the permissions of O", LACKS[0].url], ["Review the permissions of p", LACKS[1].url],
  ]);
  assert.equal(window.sessionStorage.getItem("installed"), null, "asked again until they are given");
  button(box, "Not now").click();
  assert.equal(view.querySelector(".permissions"), null);
  const later = window.localStorage.getItem("me/permissions-later");
  const keep = (w) => w.localStorage.setItem("me/permissions-later", later);
  assert.equal((await page("/", given, keep)).view.querySelector(".permissions"), null);
  // Another one missing is said, without the account where nothing changed.
  const more = [{ ...LACKS[0], permissions: [...LACKS[0].permissions, { name: "Issues", what: "comments" }] }, LACKS[1]];
  const again = await page("/", { ...given, "/api/me": { ...me, missing: more } }, keep);
  assert.equal(again.view.querySelectorAll(".permissions a").length, 1);
  // Given, it is not asked about again.
  const done = await page("/", { ...given, "/api/me": { ...me, missing: [] } });
  assert.equal(done.view.querySelector(".permissions"), null);
  assert.equal(done.window.sessionStorage.getItem("installed"), "1");
});

test("a repository's pages name the permissions missing on its account", async () => {
  const me = { login: "me", installed: true, missing: LACKS };
  const given = { ...listed("o/r", none), ...listed("q/r", none), "/api/me": me };
  const { view, window } = await page("/pr/o/r", given);
  await settle(window);
  assert.deepEqual([...view.querySelectorAll(".permissions a")].map((a) => a.getAttribute("href")), [LACKS[0].url]);
  assert.equal(view.firstElementChild.className, "install permissions");
  const other = await page("/pr/q/r", given);
  await settle(other.window);
  assert.equal(other.view.querySelector(".permissions"), null);
  // Asked about once where nothing is missing, or where it is installed nowhere.
  for (const seen of ["1", "0"]) {
    const known = await page("/pr/o/r", given, (w) => w.sessionStorage.setItem("installed", seen));
    await settle(known.window);
    assert.ok(!known.asked.includes("GET /api/me"));
  }
  const nowhere = await page("/pr/o/r", { ...given, "/api/me": { login: "me", installed: false, missing: [] } });
  await settle(nowhere.window);
  assert.equal(nowhere.window.sessionStorage.getItem("installed"), "0");
  // One not found leads there too.
  const lost = await page("/code/o/r", { "/api/me": me });
  await settle(lost.window);
  assert.equal(lost.view.querySelector("a.button").getAttribute("href"), LACKS[0].url);
});

test("a write refused for want of a permission says which, though put off", async () => {
  const refusal = [403, { error: "The GitHub App lacks a permission.", kind: "not_installed" }];
  const me = { login: "me", installed: true, missing: [LACKS[0]] };
  const given = { ...answers(pull({ headRefOid: COMMIT }), [file("a.rs")]), "/api/me": me, "/api/pull/o/r/7/comment": refusal };
  const { view, window } = await page("/pr/o/r/7", given, (w) => {
    w.localStorage.setItem("me/permissions-later", JSON.stringify(["O: Deployments"]));
  });
  await settle(window);
  assert.equal(view.querySelector(".permissions"), null);
  view.querySelector("#review textarea").value = "hello";
  button(view.querySelector("#review"), "Comment").click();
  await settle(window);
  assert.equal(view.querySelectorAll(".permissions").length, 1);
  assert.equal(view.querySelector(".readonly"), null, "it is installed");
});

test("a pull request pushed to since the reader's review says so in the lists", async () => {
  const at = (oid) => ({ state: "OPEN", headRefOid: "b2", viewerLatestReview: oid && { commit: { oid } } });
  const nodes = [row(1, at("a1")), row(2, at("b2")), row(3, at(null)), row(4, { ...at("a1"), state: "MERGED" }), row(5, { ...at("a1"), viewerDidAuthor: true }),
    row(6, { ...at("a1"), viewerLatestReview: { commit: null } })];
  const { view } = await page("/", { "/api/me": { login: "me", installed: true }, "/api/pulls": { requested: none, mine: none, reviewed: { issueCount: 6, nodes } } });
  const says = [...view.querySelectorAll("#list-reviewed a.row")].map((r) => /pushed since your review/.test(r.textContent));
  assert.deepEqual(says, [true, false, false, false, false, false]);
});

test("what waits for a review does not say so of each, and a file says only what changed", async () => {
  const pulls = { requested: { issueCount: 2, nodes: [row(1), row(2, { reviewDecision: "APPROVED" })] }, mine: { issueCount: 1, nodes: [row(3)] }, reviewed: none };
  const { view } = await page("/", { "/api/me": { login: "me", installed: true }, "/api/pulls": pulls });
  assert.doesNotMatch(view.querySelector("#list-requested").textContent, /review required/);
  assert.match(view.querySelector("#list-requested").textContent, /approved/);
  assert.match(view.querySelector("#list-mine").textContent, /review required/);

  const files = [file("src/long_name.rs", { deletions: 0 }), file("b.rs", { additions: 0 }), file("c.rs", { additions: 0, deletions: 0 })];
  const read = await page("/pr/o/r/7", answers(pull(), files));
  const heads = [...read.view.querySelectorAll(".file > .head > h3 > button")];
  assert.deepEqual(heads.map((h) => h.textContent.replace("viewed", "")), ["src/long_name.rs+3", "b.rs-2", "c.rs"]);
  // It breaks where a word in it ends.
  assert.equal(heads[0].querySelector(".path").innerHTML, '<span class="muted">src/<wbr></span>long_<wbr>name.<wbr>rs');
});

test("a repository's pull requests and issues are listed, open or closed, and filtered", async () => {
  const { view, window } = await page("/pr/o/r", listed("o/r", { issueCount: 101, nodes: [row(4, { stackEntry: { position: 2, stack: { size: 3 } } }), row(5, { stackEntry: null })] }));
  assert.equal(window.document.title, "Pull requests - o/r");
  const [mark, ...others] = view.querySelectorAll(".stacked");
  assert.deepEqual([mark.textContent, mark.getAttribute("aria-label"), others.length], ["2/3", "2 of 3 in a stack", 0]);
  assert.equal(view.querySelector("h1").textContent, "Pull requests");
  assert.deepEqual([...view.querySelectorAll("a.row")].map((a) => a.getAttribute("href")), ["/pr/o/r/4", "/pr/o/r/5"]);
  assert.equal(view.querySelector("a.row .small").textContent, "#4", "the repository is not said of each");
  assert.match(view.textContent, /Open \(101\).*99 more on GitHub/s);
  const tabs = (of) => [...of.querySelectorAll(".tabs a")].map((a) => [a.textContent, a.getAttribute("href"), a.getAttribute("aria-current")]);
  assert.deepEqual(tabs(view), [["Open (101)", "/pr/o/r", "page"], ["Closed", "/pr/o/r?state=closed", null]]);
  assert.equal(view.querySelector("a.button").getAttribute("href"), "/pr/o/r/new");
  const empty = await page("/pr/o/r", listed("o/r", none));
  assert.match(empty.view.textContent, /No open pull requests\./);
  assert.equal(empty.view.querySelector(".pushed"), null, "GitHub did not say");

  const issue = { __typename: "Issue", ...row(9), comments: { totalCount: 1 } };
  const closed = await page("/issues/o/r?state=closed&q=label:bug", listed("o/r", { issueCount: 1, nodes: [issue] }, { is: "closed", more: " label:bug", issues: true }));
  assert.equal(closed.view.querySelector("h1").textContent, "Issues");
  assert.equal(closed.view.querySelector("a.row").getAttribute("href"), "/issue/o/r/9");
  assert.deepEqual(tabs(closed.view), [["Open", "/issues/o/r?q=label%3Abug", null], ["Closed (1)", "/issues/o/r?state=closed&q=label%3Abug", "page"]]);
  assert.equal(closed.view.querySelector("a.button").getAttribute("href"), "/issue/o/r/new");
  const form = closed.view.querySelector("form");
  assert.equal(form.querySelector("input").value, "label:bug");
  const submit = new closed.window.Event("submit", { cancelable: true });
  form.dispatchEvent(submit);
  assert.equal(submit.defaultPrevented, true);
  const no = await page("/issues/o/r?q=x", listed("o/r", none, { more: " x", issues: true }));
  assert.match(no.view.textContent, /No open issues match\./);
});

test("more of a repository's pull requests are read once the first are nearly read", async () => {
  const pageOf = (n, after) => ({ issueCount: 9, nodes: [row(n)], pageInfo: { hasNextPage: true, endCursor: after } });
  const q = "repo:o/r is:open sort:updated-desc";
  const further = (after) => `/api/search?${new URLSearchParams({ q, after })}`;
  const seen = [];
  const watched = (w) => {
    let told;
    w.IntersectionObserver = class {
      constructor(f) { told = f; }
      observe(target) { seen.push(() => told([{ target, isIntersecting: true }])); }
      unobserve() {}
    };
  };
  const { view, window, asked } = await page("/pr/o/r", { ...listed("o/r", pageOf(1, "a")), [further("a")]: { found: pageOf(2, "b") } }, watched);
  assert.equal(asked.includes(`GET ${further("a")}`), false);
  assert.equal(seen.length, 1);
  seen.pop()();
  await settle(window);
  assert.deepEqual([...view.querySelectorAll("a.row")].map((a) => a.getAttribute("href")), ["/pr/o/r/1", "/pr/o/r/2"]);
  assert.equal(seen.length, 0, "the rest is asked for");
  assert.ok(button(view, "Load more (7 left)"));
  // Issues are read fast.
  await page("/issues/o/r", listed("o/r", pageOf(1, "a"), { issues: true }), watched);
  assert.equal(seen.length, 0);
});

test("the lists of a repository that is not there say so", async () => {
  const missing = "Not found, or your sign in does not reach it.";
  for (const [path, issues, there] of [["/pr/o/r", false, "pulls"], ["/issues/o/r", true, "issues"]]) {
    const { view } = await page(path, { ...listed("o/r", none, { issues }), "/api/repo/o/r/labels": [404, { error: missing, kind: "not_found" }] });
    assert.equal(view.querySelector("[role=alert]").textContent, missing);
    assert.ok(view.querySelector(`a[href="https://github.com/o/r/${there}"]`));
  }
  // One whose labels could not be read may be there.
  const { view } = await page("/pr/o/r", { ...listed("o/r", none), "/api/repo/o/r/labels": [502, { error: "GitHub did not answer", kind: "unavailable" }] });
  assert.match(view.textContent, /No open pull requests\./);
});

test("pull requests into each other's branches are listed together, joined", async () => {
  const from = (number, headRefName, baseRefName, extra = {}) => row(number, { state: "OPEN", headRefName, baseRefName, isCrossRepository: false,
    repository: { nameWithOwner: "o/r", defaultBranchRef: { name: "main" } }, ...extra });
  // main <- a (1) <- b (2) and c (3), with 9 on its own, a fork's branch `c`, and a release of main.
  const nodes = [from(3, "c", "a"), from(9, "x", "main"), from(2, "b", "a"), from(1, "a", "main"),
    from(5, "y", "z", { state: "CLOSED" }), from(6, "z", "main", { isCrossRepository: true }), from(7, "v", "z"), from(8, "main", "stable")];
  const drawn = ({ view }) => [...view.querySelectorAll("a.row")].map((a) => {
    const on = [...a.querySelectorAll(".facts > span")].find((s) => /^on #/.test(s.textContent));
    return [Number(a.getAttribute("href").split("/").pop()), a.className.replace(/^row ?/, ""), on && `${on.className} ${on.textContent}`];
  });
  const alone = [[9, "", undefined], [5, "", undefined], [6, "", undefined], [7, "", undefined], [8, "", undefined]];
  const found = { issueCount: 8, nodes };
  assert.deepEqual(drawn(await page("/pr/o/r", listed("o/r", found))),
    [[3, "", "muted on #1"], [2, "over", "unseen on #1"], [1, "under", undefined], ...alone]);

  // In an order the reader chose they stay in it.
  const q = "repo:o/r is:open sort:created-asc";
  const asked = await page("/pr/o/r?q=sort%3Acreated-asc", { [`/api/search?${new URLSearchParams({ q })}`]: { found } });
  assert.deepEqual(drawn(asked).map(([number]) => number), [3, 9, 2, 1, 5, 6, 7, 8]);

  // Each into the other's: both are listed, once.
  const circle = { issueCount: 2, nodes: [from(1, "a", "b"), from(2, "b", "a")] };
  assert.deepEqual(drawn(await page("/pr/o/r", listed("o/r", circle))).map(([number]) => number).sort(), [1, 2]);
});

test("a list is cut down to the reader's, or a label's, with a tap", async () => {
  const who = { "/api/who": { login: "me" }, "/api/repo/o/r/labels": [{ name: "bug" }, { name: "good first issue" }, { name: 'a "b"' }] };
  const labels = { nodes: [{ name: "bug", color: "ff0000" }, { name: "odd", color: "red; x" }] };
  const { view, window } = await page("/pr/o/r", { ...listed("o/r", { issueCount: 1, nodes: [row(4, { labels })] }), ...who });
  await settle(window);
  const quick = (of) => [...of.querySelectorAll(".tabs a.quick")].map((a) => [a.textContent, a.getAttribute("href"), a.getAttribute("aria-current")]);
  assert.deepEqual(quick(view), [["To review", "/pr/o/r?q=review-requested%3Ame", null], ["Yours", "/pr/o/r?q=author%3Ame", null], ["Assigned", "/pr/o/r?q=assignee%3Ame", null]]);
  const pick = view.querySelector("select[aria-label=Label]");
  // A label with a quote in it can not be searched for.
  assert.deepEqual([pick.hidden, [...pick.options].map((o) => o.textContent)], [false, ["Label", "bug", "good first issue"]]);
  assert.deepEqual([...view.querySelectorAll("a.row .tag")].map((t) => [t.textContent, t.style.getPropertyValue("--label")]), [["bug", "#ff0000"], ["odd", ""]]);
  pick.value = "bug";
  pick.dispatchEvent(new window.Event("change"));

  // What is chosen is marked, taken out by another tap, and kept as others are.
  const q = 'author:me label:"good first issue" fix';
  const cut = await page(`/issues/o/r?${new URLSearchParams({ q })}`, { ...listed("o/r", none, { more: ` ${q}`, issues: true }), ...who });
  await settle(cut.window);
  assert.deepEqual(quick(cut.view), [["Yours", "/issues/o/r?q=label%3A%22good+first+issue%22+fix", "true"],
    ["Assigned", `/issues/o/r?${new URLSearchParams({ q: `${q} assignee:me` })}`, null]]);
  const chosen = cut.view.querySelector("select[aria-label=Label]");
  assert.deepEqual([chosen.value, [...chosen.options].map((o) => o.textContent)], ["good first issue", ["Any label", "good first issue", "bug"]]);
  chosen.value = "";
  chosen.dispatchEvent(new cut.window.Event("change"));

  // Without the labels, or who reads, the list is as it was.
  const plain = await page("/pr/o/r", listed("o/r", none));
  await settle(plain.window);
  assert.deepEqual([quick(plain.view), plain.view.querySelector("select[aria-label=Label]").hidden], [[], true]);
  assert.equal(plain.view.querySelector("select[aria-label=Order]").value, "");

  // An order that is typed holds in place of the usual one.
  for (const [sort, options] of [["created-asc", 5], ["reactions-desc", 6], ["updated-desc", 5]]) {
    const at = `/api/search?${new URLSearchParams({ q: `repo:o/r is:open fix sort:${sort}` })}`;
    const sorted = await page(`/pr/o/r?q=fix+sort:${sort}`, { [at]: { found: none } });
    const order = sorted.view.querySelector("select[aria-label=Order]");
    assert.deepEqual([order.value, order.options.length], [sort === "updated-desc" ? "" : sort, options]);
    order.value = "";
    order.dispatchEvent(new sorted.window.Event("change"));
  }
  const form = plain.view.querySelector("form");
  form.querySelector("input").value = "#12";
  form.dispatchEvent(new plain.window.Event("submit", { cancelable: true }));
});

test("a repository is gone to by a few letters, the ones opened lately first", async () => {
  const lately = JSON.stringify([{ path: "/pr/o/old/1", repo: "o/old", number: 1, title: "x", at: 1 }, { path: "/pr/o/old/2", repo: "o/old", number: 2, title: "y", at: 1 }]);
  const found = [{ name: "o/tool" }, { name: "o/gold" }, { name: "tool/x" }];
  const given = { "/api/me": { login: "me" }, "/api/who": { login: "me" }, "/api/pulls": { requested: none, mine: none, reviewed: none }, "/api/repos": [502, {}] };
  const { view, window, asked } = await page("/", given, (w) => w.localStorage.setItem("me/recent", lately));
  const list = view.querySelector(".places");
  const names = (of = list) => [...of.querySelectorAll("a")].map((a) => a.getAttribute("href"));
  assert.ok(list.hidden && !asked.includes("GET /api/repos"), "not before the box is tapped");
  const input = view.querySelector("form[role=search] input");
  input.focus();
  await settle(window);
  assert.deepEqual([list.hidden, names()], [false, ["/pr/o/old"]]);
  // Asked for again after a failure.
  given["/api/repos"] = found;
  input.blur();
  input.focus();
  await settle(window);
  assert.deepEqual(names(), ["/pr/o/old", "/pr/o/tool", "/pr/o/gold", "/pr/tool/x"]);
  const type = (text) => {
    input.value = text;
    input.dispatchEvent(new window.Event("input"));
  };
  type("OLD");
  assert.deepEqual(names(), ["/pr/o/old", "/pr/o/gold"]);
  type("is:open x");
  assert.ok(list.hidden);
  // The search page has them at once, without asking again.
  const kept = window.sessionStorage.getItem("repos");
  const search = await page("/search", given, (w) => w.sessionStorage.setItem("repos", kept));
  await settle(search.window);
  assert.deepEqual(names(search.view.querySelector(".places")), ["/pr/o/tool", "/pr/o/gold", "/pr/tool/x"]);
  assert.ok(!search.asked.includes("GET /api/repos"));
});

test("the first page has the issues the reader is part of", async () => {
  const issue = { __typename: "Issue", ...row(9), comments: { totalCount: 1 } };
  const found = { issueCount: 21, nodes: [issue], pageInfo: { hasNextPage: true, endCursor: "C" } };
  const next = `/api/search?${new URLSearchParams({ q: "is:open sort:updated-desc involves:me", after: "C", issues: "true" })}`;
  const { view, window } = await page("/", { "/api/me": { login: "me" }, "/api/pulls": { requested: none, mine: none, reviewed: none, issues: found },
    [next]: { found: { ...found, nodes: [{ ...issue, number: 10 }], pageInfo: {} } } });
  button(view, "Issues (21)").click();
  const panel = view.querySelector("#list-issues");
  assert.equal(panel.hidden, false);
  button(panel, "Load more (20 left)").click();
  await settle(window);
  assert.deepEqual([...panel.querySelectorAll("a.row")].map((a) => a.getAttribute("href")), ["/issue/o/r/9", "/issue/o/r/10"]);
});

test("the top of a page leads home, around its repository, and to GitHub, before anything is read", async () => {
  const at = async (path, answers = {}) => {
    const { top } = await page(path, answers);
    return {
      where: top.querySelector(".where")?.textContent,
      tabs: [...top.querySelectorAll("nav a")].map((a) => a.getAttribute("href")),
      now: top.querySelector("nav [aria-current]")?.querySelector("svg").getAttribute("class").replace("icon ", ""),
      search: top.querySelector("[aria-label=Search]").getAttribute("href"),
      github: top.querySelector("a[target]").getAttribute("href"),
      home: top.querySelector(".brand").getAttribute("href"),
      hidden: top.hidden,
    };
  };
  // Nothing answers, so this is what shows while a page is read, or fails.
  assert.deepEqual(await at("/pr/o/r/7"), {
    where: "o/r", tabs: ["/code/o/r", "/issues/o/r", "/pr/o/r", "/runs/o/r"], now: "pulls", search: "/search?q=repo%3Ao%2Fr+",
    github: "https://github.com/o/r/pull/7", home: "/", hidden: false,
  });
  const under = { "/pr/o/r": "pulls", "/issues/o/r": "issues", "/issue/o/r/new": "issues", "/issue/o/r/1": "issues", "/code/o/r?path=a": "code",
    "/commit/o/r/abc1234": "code", "/compare/o/r/a...b": "code", "/runs/o/r": "runs", "/run/o/r/1": "runs",
    "/search?q=is:open+repo:o/r+x": "pulls", "/search?q=repo:o/r&issues=true": "issues" };
  for (const [path, tab] of Object.entries(under)) {
    const { where, now } = await at(path);
    assert.deepEqual([where, now], ["o/r", tab], path);
  }
  assert.equal((await at("/issues/o/r")).search, "/search?q=repo%3Ao%2Fr+&issues=true");
  // The tab one is under is brought into view.
  const { top: wide } = await page("/runs/o/r", {}, (w) => {
    Object.defineProperty(w.HTMLElement.prototype, "offsetLeft", { get() { return this.parentElement ? [...this.parentElement.children].indexOf(this) * 100 : 0; } });
    Object.defineProperty(w.HTMLElement.prototype, "offsetWidth", { value: 100 });
    Object.defineProperty(w.Element.prototype, "clientWidth", { value: 300 });
  });
  assert.ok(wide.querySelector("nav").scrollLeft > 0);
  for (const path of ["/", "/search?q=x"]) {
    const { where, tabs, search } = await at(path);
    assert.deepEqual([where, tabs, search], [undefined, [], "/search"], path);
  }
  // Signed out there is nowhere to go but signing in.
  assert.equal((await at("/pr/o/r/7", { "/api/pull/o/r/7": [401, { error: "signed out" }] })).hidden, true);
});

test("a long description is cut until it is asked for, and a list is read again when come back to", async () => {
  const long = Array.from({ length: 20 }, (_, n) => `<p>paragraph ${n}</p>`).join("");
  const { view, window, asked } = await page("/pr/o/r/7", answers(pull({ bodyHTML: long, state: "MERGED", title: "Use `Arc` here" }), [file("a.rs")]));
  const body = view.querySelector("details.card .text");
  const all = body.nextSibling;
  assert.ok(body.classList.contains("clamp"));
  assert.deepEqual([all.textContent, all.getAttribute("aria-expanded")], ["Show all", "false"]);
  all.click();
  assert.ok(!body.classList.contains("clamp"));
  assert.deepEqual([all.textContent, all.getAttribute("aria-expanded")], ["Show less", "true"]);
  all.click();
  assert.ok(body.classList.contains("clamp"));
  // The state is a chip, and the title's code is code.
  assert.equal(view.querySelector("header .chip.merged").textContent, "merged");
  assert.equal(view.querySelector("h1 code").textContent, "Arc");
  // A short one is whole.
  const short = await page("/pr/o/r/7", answers(pull(), [file("a.rs")]));
  assert.equal(short.view.querySelector(".clamp"), null);
  assert.equal(short.view.querySelector("header .chip.open").textContent, "open");

  // Hidden and shown again: a pull request's page is not read again by that, whatever the time.
  const see = (state) => {
    Object.defineProperty(window.document, "visibilityState", { value: state, configurable: true });
    window.document.dispatchEvent(new window.Event("visibilitychange"));
  };
  const before = asked.filter((a) => a === "GET /api/pull/o/r/7").length;
  see("visible");
  see("hidden");
  see("visible");
  await settle(window);
  assert.equal(asked.filter((a) => a === "GET /api/pull/o/r/7").length, before);
});

test("a pull request shows its facts, checks, and conversation", async () => {
  const { view } = await page("/pr/o/r/7", answers(pull(), [file("a.rs")]));
  assert.match(view.querySelector("h1").textContent, /Fix <b>it<\/b> #7/);
  assert.match(view.querySelector("header").textContent, /fix -> main.*3 files.*Conflicts/s);
  const checks = [...view.querySelectorAll(".check")].map((c) => c.textContent);
  assert.deepEqual(checks, ["test failed", "slow running", "lint passed", "ghost approved", "me requestedTake back", "core requested"]);
  const talk = [...view.querySelectorAll("details.card")].find((c) => /Conversation/.test(c.textContent));
  assert.match(talk.textContent, /Conversation \(2\)Older comments are on GitHub\.bo, .*approved.*later/s);
  const link = view.querySelector(".text a");
  assert.deepEqual([link.target, link.rel], ["_blank", "noopener noreferrer"]);
  assert.match(view.textContent, /2 more files are on GitHub/);
});

test("files show in one scroll with their threads, viewed ones closed", async () => {
  const threads = [
    thread(),
    thread({ path: "b.rs", line: 2, isResolved: true }),
    thread({ path: "b.rs", line: null, isOutdated: true, comments: { totalCount: 3, nodes: [said("<p>old</p>")] } }),
  ];
  const files = [file("a.rs"), file("b.rs", { from: "c.rs" }), file("logo.bin", { patch: undefined, additions: 0, deletions: 0 })];
  const { view, bar, scrolled } = await page("/pr/o/r/7",
    answers(pull({ reviewThreads: { totalCount: 5, nodes: threads } }), files, ["b.rs"]));
  const [a, b, logo] = view.querySelectorAll(".file");
  assert.equal(a.querySelector(".thread").previousSibling.textContent, "2+TWO");
  assert.equal(a.querySelector("script"), null, "code is text");
  assert.match(a.textContent, /17 unchanged lines fn f\(\) \{/);
  assert.match(b.querySelector("button").textContent, /c\.rs -> b\.rs/);
  assert.deepEqual([a, b].map((f) => f.querySelector(".tick")), [null, null], "one without an id can not be marked");
  const closed = (f) => f.querySelector(".diff").hidden;
  assert.deepEqual([closed(a), closed(b), closed(logo)], [false, true, true]);
  logo.querySelector("button").click();
  assert.match(logo.querySelector(".diff").textContent, /The file is empty or binary\. Open on GitHub/);
  a.querySelector("button").click();
  assert.equal(closed(a), true);
  assert.match(view.textContent, /2 more review threads are on GitHub/);

  // The bar goes through the open comments, around, and to the files not viewed.
  const [back, comment, before, next] = bar.querySelectorAll("button");
  // An outdated thread is on code that is gone: it is counted apart, and not gone to.
  assert.deepEqual([comment.textContent, next.textContent], ["Threads 1", "Files 2"]);
  assert.deepEqual([a, b].map((f) => f.querySelector(".wait").textContent), ["1 open comment", "1 outdated"]);
  comment.click(); comment.click();
  assert.deepEqual(scrolled.map((s) => s.closest(".file")), [a, a]);
  assert.deepEqual([closed(a), closed(b)], [false, true]);
  next.click();
  assert.equal(scrolled.at(-1), a);
  back.click();
  assert.equal(scrolled.at(-1).closest(".file"), a);
  assert.deepEqual([back, comment, before, next].map((b) => b.getAttribute("aria-label")),
    ["Previous open thread", "Next open thread (1)", "Previous file", "Next file not viewed (2)"]);
});

test("a file GitHub lists without its changes has them read when asked for", async () => {
  const count = 700;
  const on = (id, line) => thread({ id, path: "big file.rs", line, comments: { totalCount: 1, nodes: [said(`<p>${id}</p>`)] } });
  const p = pull({ id: "PR_1", headRefOid: COMMIT, reviewThreads: { totalCount: 3, nodes: [on("T650", 650), on("T2", 2), on("T40", 40)] } });
  const given = answers(p, [file("big file.rs", { patch: null, additions: count, deletions: 0 })]);
  const at = "/api/pull/o/r/7/patch?path=big+file.rs";
  given[at] = [413, { error: "Too large to show here.", kind: "too_large" }];
  const { view, window } = await page("/pr/o/r/7", given);
  const big = () => view.querySelector(".file");
  big().querySelector("button").click();
  assert.match(big().textContent, /GitHub lists this file without its changes: there are too many\./);
  const threads = () => [...big().querySelectorAll(".diff .thread .said")].map((s) => s.textContent.match(/T\d+/)[0]);
  assert.deepEqual(threads(), ["T2", "T40", "T650"], "in the order of their lines");
  write(window, big().querySelector(".thread textarea"), "so?");
  // One too large as a whole stays a link to GitHub.
  button(big(), "Load the diff").click();
  await settle(window);
  assert.match(big().querySelector(".note").textContent, /Too large to show here\./);
  assert.equal(big().querySelector(".note a").href, `https://github.com/o/r/blob/${COMMIT}/big%20file.rs`);

  const patch = `@@ -0,0 +1,${count} @@\n${Array.from({ length: count }, (_, n) => `+line ${n + 1}`).join("\n")}`;
  given[at] = { patch, head: COMMIT };
  button(big(), "Load the diff").click();
  const lines = () => big().querySelectorAll(".ln").length;
  while (!lines()) await new Promise((next) => { window.setTimeout(next); });
  assert.ok(lines() < count, "a long one is not made at once");
  assert.equal(window.document.activeElement, big().querySelector("button"));
  while (lines() < count) await new Promise((next) => { window.setTimeout(next); });
  assert.deepEqual([threads(), big().querySelector(".thread textarea").value], [["T2", "T40", "T650"], "so?"]);
  assert.equal(big().querySelector(".thread").previousSibling.textContent, "2+line 2");
  // It is as any other from here: closed, opened, and commented on.
  big().querySelector("button").click();
  assert.equal(big().querySelector(".diff").hidden, true);
  big().querySelector("button").click();
  big().querySelectorAll(".ln .n")[4].click();
  assert.equal(big().querySelector("div.thread textarea").getAttribute("aria-label"), "Comment on line 5");

  // After a push it is of other lines than the page is, which is read again for them.
  given[at] = { patch, head: "f".repeat(40) };
  given["/api/pull/o/r/7/files?page=1"] = [file("big file.rs", { patch: null, additions: count, deletions: 0 })];
  const { view: old, window: before } = await page("/pr/o/r/7", given);
  const now = () => old.querySelector(".file");
  now().querySelector("button").click();
  button(now(), "Load the diff").click();
  await settle(before);
  assert.match(now().querySelector(".note").textContent, /New commits were pushed\. Reload to see its changes\.$/);
  assert.deepEqual([now().querySelectorAll(".ln").length, button(now(), "Load the diff")], [0, undefined]);
  given["/api/pull/o/r/7"] = { ...p, headRefOid: "f".repeat(40) };
  button(now(), "Reload").click();
  await settle(before);
  now().querySelector("button").click();
  button(now(), "Load the diff").click();
  await settle(before);
  assert.ok(now().querySelectorAll(".ln").length);
});

test("the bar goes back and on through the threads and the files", async () => {
  const threads = [thread({ id: "T1" }), thread({ id: "T2", line: 3 }), thread({ id: "T3", path: "b.rs" })];
  const p = pull({ id: "P1", headRefOid: COMMIT, reviewThreads: { totalCount: 3, nodes: threads } });
  const { view, bar, window, scrolled } = await page("/pr/o/r/7",
    { ...answers(p, [file("a.rs"), file("b.rs"), file("c.rs")], ["a.rs"]), "/api/viewed": {}, "/api/thread/T2/resolve": { isResolved: true } });
  const [a, b, c] = view.querySelectorAll(".file");
  const [back, on, before, after] = bar.querySelectorAll("button");
  const box = (id) => scrolled.at(-1).querySelector?.(id) || scrolled.at(-1);

  // Back from none is the last. One resolved is passed, and the way goes on from where it is.
  const gone = [];
  const step = (button) => {
    button.click();
    gone.push(box());
    return gone.at(-1);
  };
  const [third, second] = [step(back), step(back)];
  assert.deepEqual([third.closest(".file"), second.closest(".file")], [b, a]);
  button(second, "Resolve").click();
  await settle(window);
  assert.equal(step(on), third);
  const first = step(back);
  assert.deepEqual([first.closest(".file"), first === second], [a, false]);
  assert.equal(step(back), third);

  // Files lie where they would on a screen scrolled to `at`: back goes to the start of the one
  // read, then to those above it, viewed or not, and around.
  let at = 0;
  for (const [n, f] of [a, b, c].entries()) f.getBoundingClientRect = () => ({ top: n * 100 - at, bottom: n * 100 + 100 - at, height: 100 });
  const goes = (button, to) => {
    button.click();
    assert.equal(scrolled.at(-1), to);
    at = [a, b, c].indexOf(to) * 100;
  };
  goes(after, b);
  goes(after, c);
  at += 50;
  goes(before, c);
  goes(before, b);
  goes(before, a);
  goes(before, c);
  goes(after, b);
  // With all of them viewed it still goes both ways, and the keys go on from there.
  for (const f of [b, c]) f.querySelector(".mark").click();
  await settle(window);
  assert.deepEqual([after.textContent, after.disabled, before.disabled], ["Files 0", false, false]);
  goes(after, c);
  window.document.body.dispatchEvent(new window.KeyboardEvent("keydown", { key: "k", bubbles: true }));
  assert.equal(scrolled.at(-1), b);
});

/** Gives a pull request's page heights, scrolled to `at.top`: each file is 1000 high, its lines 20, and the review comes after them. */
const laidOut = (at) => (w) => {
  w.Element.prototype.getBoundingClientRect = function () {
    const files = [...w.document.querySelectorAll("section.file")];
    const own = this.closest("section.file");
    const lines = own ? [...own.querySelectorAll(".ln")] : [];
    const from = this.closest("#review") ? files.length * 1000 + 500 : own ? 500 + files.indexOf(own) * 1000 : 400;
    const [start, height] = this.matches(".ln") ? [from + 40 + lines.indexOf(this) * 20, 20] : [from, own === this ? 1000 : 40];
    return { top: start - at.top, bottom: start + height - at.top, height };
  };
  w.Element.prototype.scrollIntoView = function () { at.top += this.getBoundingClientRect().top; };
  w.scrollBy = (_, by) => { at.top += by; };
  w.IntersectionObserver = undefined;
};
/** How far down the screen line `n` of the file `path` is. */
const lineTop = (view, path, n) => {
  const own = [...view.querySelectorAll("section.file")].find((f) => f.querySelector(".path").textContent === path);
  return Math.round([...own.querySelectorAll(".ln")][n].getBoundingClientRect().top);
};
/** Hides the page as a phone does when another app is shown. */
const hides = (window) => {
  Object.defineProperty(window.document, "visibilityState", { value: "hidden", configurable: true });
  window.document.dispatchEvent(new window.Event("visibilitychange"));
};

test("a pull request opened again in the tab shows the line the reader was at", async () => {
  const given = answers(pull({ id: "P1", headRefOid: COMMIT, reviewThreads: { totalCount: 0, nodes: [] } }), [file("b.rs"), file("c.rs")]);
  const at = { top: 0 };
  let kept;
  const open = async (path = "/pr/o/r/7") => {
    at.top = 0;
    const made = await page(path, given, (w) => {
      laidOut(at)(w);
      if (kept) w.sessionStorage.setItem("places", kept);
    });
    await settle(made.window);
    return made;
  };
  const leaves = ({ window }, how = (w) => w.dispatchEvent(new w.PageTransitionEvent("pagehide", { persisted: false }))) => {
    how(window);
    kept = window.sessionStorage.getItem("places");
  };
  const first = await open();
  assert.equal(at.top, 0, "one that was not read yet starts at its top");
  // The second line of c.rs is the first under its name.
  at.top = 1500 + 40 + 20 - 65;
  leaves(first);
  given["/api/pull/o/r/7/files?page=1"] = [file("a.rs"), file("b.rs"), file("c.rs")];
  const second = await open();
  assert.equal(lineTop(second.view, "c.rs", 1), 65, "a file came above it");
  at.top -= 1000;
  leaves(second, hides);
  assert.equal(lineTop((await open()).view, "b.rs", 1), 65, "a hidden tab may be dropped without a word");
  // What the address names is gone to instead.
  await open("/pr/o/r/7#issuecomment-1");
  assert.equal(at.top, 400, "that it is not there is said at the top");

  // Left before it could be shown, it is as it was.
  let files;
  given["/api/pull/o/r/7/files?page=1"] = new Promise((then) => { files = then; });
  at.top = 0;
  const slow = await new Promise((then) => {
    page("/pr/o/r/7", { ...given, "/api/pull/o/r/7": given["/api/pull/o/r/7"] }, (w) => {
      laidOut(at)(w);
      w.sessionStorage.setItem("places", kept);
      w.setTimeout(() => then({ window: w }), 20);
    });
  });
  leaves(slow, hides);
  assert.equal(JSON.parse(kept)[0][1].path, "b.rs");
  // A reader who moves on meanwhile is not taken back.
  slow.window.dispatchEvent(new slow.window.Event("touchmove"));
  at.top = 10;
  files([file("b.rs"), file("c.rs")]);
  await settle(slow.window);
  await settle(slow.window);
  assert.equal(at.top, 10);
  // Above the files it starts at its top again, and of many pages the last are kept.
  leaves(slow);
  assert.equal(kept, "[]");
  kept = JSON.stringify(Array.from({ length: 20 }, (_, n) => [`/pr/o/r/${n + 100}`, { path: "a.rs", line: [1], top: 65 }]));
  const last = await open();
  at.top = 1500 + 40 + 20 - 65;
  leaves(last);
  const places = JSON.parse(kept).map(([address]) => address);
  assert.deepEqual([places.length, places[0], places.at(-1)], [20, "/pr/o/r/101", "/pr/o/r/7"]);
});

test("a reply or an edit whose thread or comment is gone is shown to be copied or removed", async () => {
  const here = said("<p>here</p>", { id: "IC_1", body: "here", viewerCanUpdate: true });
  const kept = JSON.stringify({ "reply T9": "to no one", "reply T1": "in its box", "reply T2": "on a file", "reply T3": "to my own", "edit IC_9": { text: "it said", code: "it" }, "edit IC_1": { text: "is here", code: "here" },
    "edit IC_8": { text: "", code: "emptied" }, "edit title": { text: "Better", code: "Fix <b>it</b>" }, "edit pending 3": { text: "sent since", code: "sent" } });
  const p = pull({ id: "P1", headRefOid: COMMIT, comments: { totalCount: 1, nodes: [here] }, reviews: { totalCount: 0, nodes: [] }, reviewThreads: { totalCount: 3, nodes: [thread({ id: "T1" }), thread({ id: "T2", path: "gone.rs", isOutdated: true }),
    thread({ id: "T3", path: "gone.rs", isOutdated: true, comments: { totalCount: 1, nodes: [said("<p>mine</p>", { id: "PRRC_3", author: { login: "me" } })] } })] } });
  const given = { ...answers({ ...p, changedFiles: 1 }, [file("a.rs")]), "/api/who": { login: "me" } };
  const open = (path, of, held) => page(path, of, (w) => w.localStorage.setItem(`me/writing:${path.split("/")[1] === "issue" ? "issue/" : ""}o/r/7`, held));
  const { view, window, scrolled } = await open("/pr/o/r/7", given, kept);
  const left = (root) => [...root.querySelectorAll("#view > .thread.pending, #view > div > .thread.pending, #review .thread.pending")].map((b) => [...b.children].slice(0, 2).map((c) => c.textContent));
  const strays = [["Being written in a thread that is gone", "to no one"], ["Being written in place of a comment that is gone", "it said"], ["Being written in place of a comment that was sent or removed", "sent since"]];
  assert.deepEqual(left(window.document), [["Being written in a thread on gone.rs, which is no longer changed", "on a file"], ...strays]);
  // They are named with what else was being written, and that leads to them.
  const line = [...view.querySelectorAll("header p")].find((one) => one.textContent.startsWith("You were writing"));
  assert.equal(line.textContent, "You were writing a reply; a reply on a.rs, line 2; a reply on gone.rs, line 2; a reply on gone.rs, line 2; a change to a comment; a change to a comment");
  const [stray, , onFile] = [...line.querySelectorAll("button")];
  stray.click();
  await settle(window);
  assert.equal(scrolled.at(-1).querySelector(".draft").textContent, "to no one");
  onFile.click();
  await settle(window);
  assert.equal(scrolled.at(-1).querySelector(".draft").textContent, "on a file");

  let copied;
  Object.defineProperty(window.navigator, "clipboard", { value: { writeText: async (text) => { copied = text; } } });
  const box = (n) => view.querySelectorAll("#review .thread.pending")[n];
  button(box(1), "Copy").click();
  await settle(window);
  assert.deepEqual([copied, box(1).querySelector("[role=status]").textContent], ["to no one", "Copied."]);
  button(box(1), "Remove").click();
  assert.deepEqual(left(window.document).slice(1), strays.slice(1));
  button(box(0), "Remove").click();
  // Also when another tab removed it.
  const now = JSON.parse(window.localStorage.getItem("me/writing:o/r/7"));
  assert.deepEqual(Object.keys(now).filter((name) => name.startsWith("reply")), ["reply T1", "reply T3"]);
  delete now["edit IC_9"];
  window.localStorage.setItem("me/writing:o/r/7", JSON.stringify(now));
  window.dispatchEvent(new window.StorageEvent("storage", { key: "me/writing:o/r/7" }));
  assert.deepEqual(left(window.document), strays.slice(2));

  // Where not all was read, it may be there still. Once it is read the text is in its place again.
  const early = said("<p>early</p>", { id: "IC_9", body: "it", viewerCanUpdate: true });
  const long = { id: "I1", number: 7, title: "It", url: "https://github.com/o/r/issues/7", state: "OPEN", createdAt: when, bodyHTML: "", body: "", author: { login: "ann" }, repository: { viewerPermission: "READ" },
    timelineItems: { nodes: [], pageInfo: {} }, comments: { totalCount: 2, pageInfo: { hasPreviousPage: true, startCursor: "c1" }, nodes: [here] } };
  const issue = await open("/issue/o/r/7", { "/api/issue/o/r/7": long, "/api/who": { login: "me" }, "/api/pull/o/r/7/older?before=c1": { nodes: [early], pageInfo: { hasPreviousPage: false } } },
    JSON.stringify({ "edit IC_9": { text: "it said", code: "it", sent: { at: 1 } } }));
  assert.deepEqual(left(issue.window.document), [["Being written in place of a comment that is not shown here. This was sent, and no answer came: it may have gone through. Look before you send it again.", "it said"]]);
  button(issue.view, "Load older comments (1)").click();
  await settle(issue.window);
  assert.deepEqual(left(issue.window.document), []);
  const edited = [...issue.view.querySelectorAll(".said")].find((one) => /early/.test(one.textContent));
  button(edited, "Edit").click();
  assert.equal(edited.querySelector("textarea").value, "it said");
});

test("what was being written is said when its pull request is opened again", async () => {
  const waiting = thread({ id: "T1", path: "a.rs", line: 1 });
  const given = { ...answers(pull({ id: "P1", headRefOid: COMMIT, reviewThreads: { totalCount: 1, nodes: [waiting] } }), [file("src/a.rs"), file("a.rs")]), "/api/who": { login: "me" } };
  const line = (view) => [...view.querySelectorAll("header p")].find((p) => p.textContent.startsWith("You were writing"));
  const none = await page("/pr/o/r/7", given);
  assert.equal(line(none.view).hidden, true);
  // What is begun now is in sight.
  button(none.view, "Comment on added line 3").click();
  write(none.window, boxIn(none.view).querySelector("textarea"), "why this?");
  assert.equal(line(none.view).hidden, true);

  const kept = JSON.stringify({ "src/a.rs\nRIGHT\n2\n3": { text: "why this?", code: "TWO\n<script>" }, "a.rs\nFILE": "all of it", "reply T1": "as it was", review: "looks good" });
  const { view, window, scrolled } = await page("/pr/o/r/7", given, (w) => w.localStorage.setItem("me/writing:o/r/7", kept));
  assert.equal(line(view).textContent, "You were writing on a.rs, lines 2-3; on a.rs; a reply on a.rs, line 1; your review");
  const goes = async (label) => {
    button(line(view), label).click();
    await settle(window);
    return scrolled.at(-1);
  };
  const [first, second] = view.querySelectorAll("section.file");
  assert.equal((await goes("on a.rs, lines 2-3")).textContent, "3+<script>");
  assert.equal(await goes("on a.rs"), second);
  const box = await goes("a reply on a.rs, line 1");
  assert.ok(box.matches(".thread") && second.contains(box));
  assert.equal((await goes("your review")).id, "review");
  // Each is dropped once it is no longer being written.
  button(boxIn(first), "Cancel").click();
  button(boxIn(first), "Discard").click();
  given["POST /api/thread/T1/reply"] = said("<p>as it was</p>", { id: "C2" });
  button(box, "Reply").click();
  await settle(window);
  assert.equal(line(view).textContent, "You were writing on a.rs; your review");
  write(window, view.querySelector("#review textarea"), "");
  assert.equal(line(view).textContent, "You were writing on a.rs");
  // Also when another tab sent it.
  window.localStorage.removeItem("me/writing:o/r/7");
  window.dispatchEvent(new window.StorageEvent("storage", { key: "me/writing:o/r/7" }));
  assert.equal(line(view).hidden, true);

  // With other changes shown it leads to those that have it.
  const asks = `/api/pull/o/r/7/range?to=${"a".repeat(40)}`;
  given["/api/pull/o/r/7/commits"] = [{ sha: COMMIT, message: "Do it", author: "ann", date: when }, { sha: "a".repeat(40), message: "Begin", author: "ann", date: when }];
  given[asks] = { files: [file("a.rs")], diverged: false, base: "b".repeat(40), commit: { sha: "a".repeat(40), message: "Begin", body: "" } };
  const one = await page(`/pr/o/r/7?commit=${"a".repeat(40)}`, given, (w) => w.localStorage.setItem("me/writing:o/r/7", kept));
  assert.equal(one.view.querySelectorAll("section.file").length, 1);
  button(line(one.view), "on a.rs, lines 2-3").click();
  await settle(one.window);
  await settle(one.window);
  assert.equal(one.window.location.search, "");
  assert.equal(one.scrolled.at(-1).textContent, "3+<script>");
});

test("the review box lists what is sent with it and what is not, each leading to its place", async () => {
  const waiting = thread({ id: "T1", path: "a.rs", line: 1 });
  const given = { ...answers(pull({ id: "P1", headRefOid: COMMIT, reviewThreads: { totalCount: 1, nodes: [waiting] } }), [file("src/a.rs"), file("a.rs")]), "/api/who": { login: "me" } };
  const old = "b".repeat(40);
  const { view, window, scrolled } = await page("/pr/o/r/7", given, (w) => {
    w.localStorage.setItem("me/pending:o/r/7", JSON.stringify([
      { id: "1", path: "src/a.rs", side: "RIGHT", line: 3, start_line: 2, body: "why\nthis?", text: "TWO\n<script>", commit: COMMIT },
      { id: "2", path: "src/a.rs", side: "RIGHT", line: 3, body: "gone by", text: "was", commit: old },
    ]));
    w.localStorage.setItem("me/writing:o/r/7", JSON.stringify({ "reply T1": "as it", review: "looks good", "edit C1": "typo" }));
  });
  const review = view.querySelector("#review");
  const rows = () => [...review.querySelectorAll(".pad > .drafts button")].map((row) => row.textContent);
  assert.match(review.textContent, /1 pending comment will be sent with it\. 1 comment written on an older commit will not be sent\. 1 comment you have not finished will not be sent\./);
  assert.deepEqual(rows(), ["a.rs, line 1 reply not finished", "a.rs, lines 2-3 why\nthis?", "a.rs, line 3 older commit gone by"]);
  const [first, second] = view.querySelectorAll("section.file");
  button(review, "a.rs, lines 2-3 why\nthis?").click();
  await settle(window);
  assert.ok(first.contains(scrolled.at(-1)) && scrolled.at(-1).matches(".ln"));
  assert.equal(scrolled.at(-1).textContent, "3+<script>");
  button(review, "a.rs, line 1 reply not finished").click();
  await settle(window);
  assert.ok(second.contains(scrolled.at(-1)) && scrolled.at(-1).matches(".thread"));

  // One begun now is there too, until it is finished, and many are folded.
  const rest = review.querySelector("details");
  assert.equal(rest.hidden, true);
  button(second, "Comment on added line 3").click();
  write(window, boxIn(second).querySelector("textarea"), "and");
  assert.deepEqual([rows().length, rows()[1]], [4, "a.rs, line 3 not finished"]);
  button(boxIn(second), "Add to review").click();
  await settle(window);
  assert.deepEqual([rows().length, rows()[3]], [4, "a.rs, line 3 and"]);
  for (const text of ["more", "still more"]) {
    button(first, "Comment on added line 2").click();
    write(window, boxIn(first).querySelector("textarea"), text);
    button(boxIn(first), "Add to review").click();
    await settle(window);
  }
  assert.deepEqual([rows().length, rest.hidden, rest.querySelector("summary").textContent, rest.querySelector("button").textContent],
    [5, false, "1 more", "a.rs, line 2 still more"]);
});

test("a list opened again is as long as it was, at the row the reader was at", async () => {
  const history = (n) => `/api/repo/o/r/history?page=${n}`;
  const commits = (n) => ({ rows: [1, 2, 3].map((i) => ({ sha: `${n}${i}`.repeat(20), message: `Do ${n}${i}`, author: "ann", date: when })), more: true });
  const given = Object.fromEntries([1, 2, 3].map((n) => [history(n), commits(n)]));
  let top = 0;
  const open = (type, kept) => page("/commits/o/r", given, (w) => {
    if (kept) w.sessionStorage.setItem("places", kept);
    w.performance.getEntriesByType = () => [{ type }];
    // Each row is 100 high.
    w.Element.prototype.getBoundingClientRect = function () {
      const at = 200 + [...w.document.querySelectorAll("a.row")].indexOf(this) * 100;
      return { top: at - top, bottom: at + 100 - top, height: 100 };
    };
    Object.defineProperty(w, "scrollY", { get: () => top });
    w.scrollBy = (_, by) => { top += by; };
  });
  const first = await open("navigate");
  button(first.view, "Load more").click();
  await settle(first.window);
  // "Do 22" is the first of which something shows.
  top = 200 + 400 + 30;
  hides(first.window);
  const kept = first.window.sessionStorage.getItem("places");
  top = 0;
  const { view, asked } = await open("reload", kept);
  assert.equal(view.querySelectorAll("a.row").length, 6);
  assert.equal(top, 630);
  assert.deepEqual(asked.filter((a) => a.includes("/history")), [1, 2].map((n) => `GET ${history(n)}`));
  // What was gone to may be gone from it: the next one is where it was.
  given[history(2)] = { ...commits(2), rows: commits(2).rows.filter((c) => !c.message.endsWith("22")) };
  top = 0;
  await open("back_forward", kept);
  assert.equal(top, 200 + 400 - 70);
  // One that can not be read keeps its place for the next try.
  const working = given[history(1)];
  given[history(1)] = [502, { error: "GitHub is away" }];
  top = 0;
  const away = await open("reload", kept);
  given[history(1)] = working;
  button(away.view, "Try again").click();
  await settle(away.window);
  await settle(away.window);
  assert.equal(top, 200 + 400 - 70);
  // Opened by a link it starts at its top.
  top = 0;
  const anew = await open("navigate", kept);
  assert.deepEqual([anew.view.querySelectorAll("a.row").length, top], [3, 0]);
  hides(anew.window);
  assert.equal(anew.window.sessionStorage.getItem("places"), "[]");
});

test("an issue, a file, and a commit gone back to are where they were left", async () => {
  let top = 0;
  let near;
  /** The page at `path`, its elements that are `what` each 100 high, or as `high` says, from 200 on. */
  const open = (path, given, what, type, kept, high = () => 100) => {
    top = 0;
    return page(path, given, (w) => {
      if (kept) w.sessionStorage.setItem("places", kept);
      w.performance.getEntriesByType = () => [{ type }];
      w.Element.prototype.getBoundingClientRect = function () {
        const all = [...w.document.querySelectorAll(what)];
        if (!all.includes(this)) return { top: 0, bottom: 0, height: 0 };
        const at = all.slice(0, all.indexOf(this)).reduce((sum, e) => sum + high(e), 200);
        return { top: at - top, bottom: at + high(this) - top, height: high(this) };
      };
      Object.defineProperty(w, "scrollY", { get: () => top });
      w.scrollBy = (_, by) => { top += by; };
      w.IntersectionObserver = class {
        constructor(f) { near = f; }
        observe() {}
        unobserve() {}
      };
    });
  };
  const leaves = ({ window }, to) => {
    top = to;
    hides(window);
    return window.sessionStorage.getItem("places");
  };
  const comment = (n) => said(`<p>${n}</p>`, { id: `C${n}`, url: `https://github.com/o/r/issues/8#issuecomment-${n}` });
  const issue = (...of) => ({ "/api/issue/o/r/8": { id: "I1", number: 8, title: "Broken", url: "https://github.com/o/r/issues/8", state: "OPEN", createdAt: when,
    bodyHTML: "", author: { login: "ann" }, comments: { totalCount: of.length, nodes: of.map(comment) } } });
  let kept = leaves(await open("/issue/o/r/8", issue(1, 2, 3, 4), ".said", "navigate"), 200 + 130);
  await open("/issue/o/r/8", issue(2, 3, 4, 5), ".said", "back_forward", kept);
  assert.equal(top, 200 + 30, "the second comment is where it was, though it is the first now");
  await open("/issue/o/r/8", issue(1, 2, 3, 4), ".said", "navigate", kept);
  assert.equal(top, 0, "opened by a link it starts at its top");
  // With nothing of it there any more it is as far down as it was.
  await open("/issue/o/r/8", issue(6, 7), ".said", "reload", kept);
  assert.equal(top, 330);

  kept = leaves(await open("/code/o/r?path=a.rs", code(), ".ln", "navigate"), 200 + 230);
  const { view, window } = await open("/code/o/r?path=a.rs", code(), ".ln", "reload", kept);
  assert.equal(top, 430);
  // What is gone to from there is another place.
  top = 50;
  view.querySelector("h1 a").click();
  await settle(window);
  assert.equal(top, 50);

  // The readme of a directory comes after its entries, and is waited for, but by one who reads on.
  kept = leaves(await open("/code/o/r", code(), ".readme [id]", "navigate"), 250);
  for (const [reads, then] of [[0, 250], [20, 20]]) {
    const rendered = later();
    const opened = open("/code/o/r", { ...code(), "/api/repo/o/r/rendered?path=README.md": rendered }, ".readme [id]", "reload", kept);
    await settle(window);
    await settle(window);
    top = reads;
    rendered.give({ html: README });
    await opened;
    assert.equal(top, then);
  }

  // The rows of a commit's files are made as they are near, and are higher than was thought.
  const one = { title: "Do it", files: [1, 2, 3].map((n) => file(`${n}.rs`)), commits: [], base: "ba5e", head: COMMIT, diverged: false };
  const given = { "/api/repo/o/r/changes?to=abc1234": one };
  const high = (body) => (body.querySelector(".ln") ? 1000 : 300);
  const first = await open("/commit/o/r/abc1234", given, "section.file > [id]", "navigate", null, high);
  near([...first.view.querySelectorAll("section.file")].map((target) => ({ target, isIntersecting: true })));
  assert.equal(first.view.querySelectorAll(".ln").length, 18);
  kept = leaves(first, 200 + 1000 + 700);
  await open("/commit/o/r/abc1234", given, "section.file > [id]", "back_forward", kept, high);
  assert.equal(top, 1900);
});

test("a pull request read again shows the lines, or the review, the reader was at", async () => {
  const given = answers(pull({ id: "P1", headRefOid: COMMIT, reviewThreads: { totalCount: 0, nodes: [] } }), [file("b.rs"), file("c.rs")]);
  const at = { top: 0 };
  const { view, window } = await page("/pr/o/r/7", given, laidOut(at));
  const line = (path, n) => lineTop(view, path, n);
  const reload = async () => {
    button(view.querySelector(".banner"), "Reload").click();
    await settle(window);
    await settle(window);
  };
  // The second line of c.rs is the first under its name.
  at.top = 1500 + 40 + 20 - 65;
  assert.equal(line("c.rs", 1), 65);
  given["/api/pull/o/r/7/files?page=1"] = [file("a.rs"), file("b.rs"), file("c.rs")];
  await reload();
  assert.deepEqual([view.querySelectorAll("section.file").length, line("c.rs", 1)], [3, 65], "a file came above it");
  // One gone from the changes leads to where they start, and above the files nothing is gone to.
  given["/api/pull/o/r/7/files?page=1"] = [file("a.rs"), file("b.rs")];
  await reload();
  assert.equal(at.top, 400 - 65);
  at.top = 10;
  await reload();
  assert.equal(at.top, 10);
  // A reader who moves on while the files are read stays there.
  at.top = 1600;
  let files;
  given["/api/pull/o/r/7/files?page=1"] = new Promise((then) => { files = then; });
  button(view.querySelector(".banner"), "Reload").click();
  await settle(window);
  window.dispatchEvent(new window.Event("wheel"));
  at.top = 30;
  files([file("a.rs"), file("b.rs")]);
  await settle(window);
  assert.deepEqual([view.querySelectorAll("section.file").length, at.top], [2, 30]);
  // Below them it is the review.
  given["/api/pull/o/r/7/files?page=1"] = [file("a.rs"), file("b.rs"), file("c.rs")];
  at.top = 2500 - 200;
  await reload();
  assert.equal(view.querySelector("#review").getBoundingClientRect().top, 200);
  // The button at the top of the page keeps it too, and says of a review sent what was done.
  at.top = 1500 + 40 + 20 - 65;
  assert.equal(line("b.rs", 1), 65);
  given["/api/pull/o/r/7/files?page=1"] = [file("b.rs"), file("c.rs")];
  window.document.querySelector("[aria-label=Refresh]").click();
  await settle(window);
  await settle(window);
  assert.equal(line("b.rs", 1), 65);
});

test("a tap that leads far away offers the way back to the line one came from", async () => {
  const files = ["src/a.rs", "b.rs", "c.rs", "d.rs", "e.rs"].map((path) => file(path));
  const at = { top: 0 };
  const { view, bar, window } = await page("/pr/o/r/7", answers(pull({ id: "P1", headRefOid: COMMIT, reviewThreads: { totalCount: 0, nodes: [] } }), files), laidOut(at));
  const back = bar.querySelector(".back");
  const offered = () => !back.hidden && back.textContent;
  const scrollTo = (top) => {
    at.top = top;
    window.dispatchEvent(new window.Event("scroll"));
  };
  const goes = (path) => {
    [...view.querySelectorAll(".files .to")].find((to) => to.textContent.includes(path)).click();
    window.dispatchEvent(new window.Event("scroll"));
  };
  // From above the files there is nothing to come back to.
  goes("a.rs");
  assert.equal(offered(), false);

  scrollTo(500 + 40 + 20 - 65);
  goes("c.rs");
  assert.equal(offered(), "Back to a.rs:2");
  // Led on without reading there, it is still to where they came from, and reading a little keeps it.
  goes("d.rs");
  scrollTo(at.top + 300);
  assert.equal(offered(), "Back to a.rs:2");
  back.click();
  assert.deepEqual([lineTop(view, "src/a.rs", 1), offered()], [65, false]);

  // Having read on, it is to there; and it goes with who comes back or reads on far.
  goes("c.rs");
  scrollTo(2500 + 40 + 20 - 65);
  goes("e.rs");
  assert.equal(offered(), "Back to a.rs:2", "c.rs was left where it was gone to");
  scrollTo(at.top + 500);
  goes("b.rs");
  assert.equal(offered(), "Back to e.rs");
  scrollTo(4500);
  assert.equal(offered(), false);
  goes("a.rs");
  assert.equal(offered(), "Back to e.rs:2");
  scrollTo(at.top + 1600);
  assert.equal(offered(), false);
  // Not for what is near, and from the review it is to the review.
  goes("c.rs");
  assert.equal(offered(), false);
  scrollTo(5500);
  goes("a.rs");
  assert.equal(offered(), "Back to the review");
  back.click();
  assert.equal(at.top, 5500);
});

test("files come a hundred at a time, and their rows as they come near", async () => {
  const many = Array.from({ length: 100 }, (_, i) => file(`f${i}.rs`));
  const given = answers(pull({ changedFiles: 101, reviewThreads: { totalCount: 0, nodes: [] } }), many, [500, {}]);
  given["/api/pull/o/r/7/files?page=2"] = [file("last.rs", { additions: 5000 })];
  // The others are asked for as soon as their number is known, not once what was said is here.
  const asked = [];
  let before;
  const said = () => new Promise((done) => { setTimeout(() => { before = [...asked]; done(given["/api/pull/o/r/7"]); }, 50); });
  await page("/pr/o/r/7", given, (w) => {
    const { fetch } = w;
    w.fetch = async (url, options) => {
      asked.push(url.split("/").at(-1));
      return url.endsWith("/said") ? { ok: true, status: 200, json: said } : fetch(url, options);
    };
  });
  assert.ok(before.includes("files?page=2") && !asked.includes("files?page=3"), before.join());
  let seen;
  const { view, bar, scrolled } = await page("/pr/o/r/7", given, (window) => {
    window.IntersectionObserver = class {
      constructor(f) { seen = f; }
      observe() {}
      unobserve() {}
    };
  });
  const files = view.querySelectorAll(".file");
  assert.equal(files.length, 101);
  assert.doesNotMatch(view.textContent, /Loading files/);
  assert.equal(files[100].querySelector(".diff").hidden, true, "a large file waits to be opened");
  assert.equal(files[3].querySelectorAll(".ln").length, 0);
  seen([{ target: files[3], isIntersecting: true }, { target: files[4], isIntersecting: false }]);
  assert.equal(files[3].querySelectorAll(".ln").length, 6);
  assert.equal(files[4].querySelectorAll(".ln").length, 0);
  const [, comment, , next] = bar.querySelectorAll("button");
  assert.equal(comment.closest(".ways").hidden, true);

  // Going to a file makes the rows of those near it, so it is not moved away after, and not
  // those of all before it: there may be thousands.
  const rows = (i) => files[i].querySelectorAll(".ln").length;
  const at = (n) => files.forEach((f, i) => { f.getBoundingClientRect = () => ({ top: (i - n) * 900 + 9, bottom: (i - n) * 900 + 909, height: 900 }); });
  at(50);
  next.click();
  assert.equal(scrolled.at(-1), files[50]);
  assert.deepEqual([rows(40), rows(49), rows(50), rows(60)], [0, 6, 6, 0]);
  at(100);
  button(bar, "Review").click();
  assert.equal(scrolled.at(-1).id, "review");
  assert.deepEqual([rows(70), rows(99)], [0, 6]);

  // Opening them all does not make them all.
  button(view, "Collapse all").click();
  button(view, "Expand all").click();
  assert.equal(files[70].querySelector(".diff").hidden, false);
  assert.equal(rows(70), 0);
  seen([{ target: files[70], isIntersecting: true }]);
  assert.equal(rows(70), 6);
});

const button = (root, label) => [...root.querySelectorAll("button")].find((b) => [b.textContent, b.getAttribute("aria-label")].includes(label));
/** The box commenting on lines of `file`, or on all of it. */
const boxIn = (file) => file.querySelector("div.thread > .compose")?.parentElement;
const settle = (window) => new Promise((r) => window.setTimeout(r, 5));
const COMMIT = "c".repeat(40);

test("threads are replied to and resolved, and files marked viewed", async () => {
  const given = answers(pull({ id: "P1", headRefOid: COMMIT, reviewThreads: { totalCount: 1, nodes: [thread({ id: "T1" })] } }), [file("a.rs"), file("b.rs")]);
  given["/api/thread/T1/reply"] = said("<p>done</p>", { author: { login: "me" } });
  given["/api/viewed"] = { viewed: true };
  const { view, bar, sent, window, scrolled } = await page("/pr/o/r/7", given);
  const box = view.querySelector(".thread");
  const [reply, resolve] = box.querySelectorAll(".buttons button");
  const status = box.querySelector("[role=status]");
  reply.click();
  assert.equal(status.textContent, "Write something first.");
  assert.deepEqual(sent, []);

  box.querySelector("textarea").value = "  done ";
  reply.click();
  await settle(window);
  assert.deepEqual(sent.at(-1), { url: "/api/thread/T1/reply", body: { body: "done" } });
  assert.match(box.textContent, /me, 3h ago\s*done/);
  assert.equal(box.querySelector("textarea").value, "");
  assert.match(box.querySelector("summary").textContent, /open, 2 comments/);

  given["/api/thread/T1/resolve"] = [502, { error: "GitHub refused: no" }];
  resolve.click();
  await settle(window);
  assert.equal(status.textContent, "GitHub refused: no");
  given["/api/thread/T1/resolve"] = { isResolved: true };
  resolve.click();
  await settle(window);
  assert.deepEqual(sent.at(-1), { url: "/api/thread/T1/resolve", body: { resolved: true } });
  assert.deepEqual([box.open, resolve.textContent, status.textContent], [false, "Unresolve", ""]);
  assert.match(box.querySelector("summary").textContent, /resolved/);
  const [, comment, , next] = bar.querySelectorAll("button");
  assert.deepEqual([comment.closest(".ways").hidden, button(bar, "Viewed").hidden], [true, false]);
  assert.equal(view.querySelector(".file .wait").textContent, "");

  const a = view.querySelector(".file");
  const mark = a.querySelector(".mark");
  mark.click();
  await settle(window);
  assert.deepEqual(sent.at(-1), { url: "/api/viewed", body: { pull: "P1", path: "a.rs", viewed: true, commit: COMMIT } });
  assert.deepEqual([a.querySelector(".diff").hidden, a.querySelector(".good").hidden], [true, false]);
  assert.equal(scrolled.at(-1), a);
  assert.equal(next.textContent, "Files 1");
  mark.click();
  await settle(window);
  assert.deepEqual([sent.at(-1).body.viewed, mark.textContent, next.textContent], [false, "Mark viewed", "Files 2"]);
  assert.equal(a.querySelector(".diff").hidden, false, "what is no longer viewed opens again");

  // Scrolled on from the file by the time it is marked, the page is not taken back to it, and
  // what is read stays where it was.
  const count = scrolled.length;
  const by = [];
  window.scrollBy = (x, y) => by.push(y);
  window.CSS = { supports: () => false };
  const diff = a.querySelector(".diff");
  a.getBoundingClientRect = () => ({ top: -900, bottom: -100, height: diff.hidden ? 40 : 800 });
  mark.click();
  await settle(window);
  assert.deepEqual([diff.hidden, scrolled.length, by], [true, count, [-760]]);
});

test("files a tool wrote start closed, and the steps through the files skip them", async () => {
  const lock = file("Cargo.lock", { generated: true });
  const given = answers(pull({ id: "P1" }), [lock, file("b.rs"), file("c.rs"), file("dist/d.js", { generated: true })]);
  given["/api/viewed"] = { viewed: true };
  const { view, bar, window, scrolled } = await page("/pr/o/r/7", given);
  const [first, b, c, last] = view.querySelectorAll(".file");
  const isOpen = (f) => !f.querySelector(".diff").hidden;
  assert.deepEqual([first, b, c, last].map(isOpen), [false, true, true, false]);
  assert.deepEqual([...view.querySelectorAll(".file .head")].map((h) => /generated/.test(h.textContent)), [true, false, false, true]);
  assert.deepEqual([...view.querySelectorAll(".files .to")].map((h) => /generated/.test(h.textContent)), [true, false, false, true]);
  // One tap shows it.
  first.querySelector(".head button").click();
  assert.deepEqual([isOpen(first), first.querySelectorAll(".ln").length > 0], [true, true]);

  const on = [...bar.querySelectorAll("button")].find((x) => x.getAttribute("aria-label") === "Next file not viewed (2)");
  const at = (top) => { let n = 0; for (const f of [first, b, c, last]) { const here = top + 1000 * n++; f.getBoundingClientRect = () => ({ top: here, bottom: here + 900 }); } };
  at(100);
  on.click();
  assert.equal(scrolled.at(-1), b);
  at(-2000);
  on.click();
  assert.equal(scrolled.at(-1), b, "around to the first");
  at(-5000);
  button(bar, "Previous file").click();
  assert.equal(scrolled.at(-1), c, "from the end");
  // Marking all is of all of them.
  given["/api/viewed/all"] = { marked: ["Cargo.lock", "b.rs", "c.rs", "dist/d.js"], error: null };
  button(view, "Mark all viewed").click();
  await settle(window);
  assert.match(view.querySelector(".files summary").textContent, /4 viewed/);

  // Where nothing else changed they are stepped through.
  const only = await page("/pr/o/r/7", answers(pull({ id: "P1" }), [lock]));
  assert.match(only.bar.textContent, /Files 1/);
  button(only.bar, "Next file not viewed (1)").click();
  assert.equal(only.scrolled.at(-1), only.view.querySelector(".file"));
  assert.ok(isOpen(only.view.querySelector(".file")));
});

test("the bar's Viewed passes over a closed file that a tool wrote", async () => {
  const quiet = { id: "P1", headRefOid: COMMIT, reviewThreads: { totalCount: 0, nodes: [] } };
  const read = async () => {
    const made = await page("/pr/o/r/7", { ...answers(pull(quiet), [file("a.rs"), file("Cargo.lock", { generated: true }), file("b.rs")]), "/api/viewed": { viewed: true } });
    const files = [...made.view.querySelectorAll(".file")];
    const at = (...tops) => files.forEach((f, i) => { f.getBoundingClientRect = () => ({ top: tops[i], bottom: tops[i + 1] ?? 9000, height: 600 }); });
    const marked = async (press) => {
      press();
      await settle(made.window);
      return made.sent.at(-1)?.body.path;
    };
    return { ...made, files, at, marked, viewing: () => button(made.bar, "Viewed").click() };
  };
  // Its line is over the one being read.
  const { at, marked, viewing } = await read();
  at(-900, 50, 100);
  assert.equal(await marked(viewing), "b.rs");
  const keys = await read();
  keys.at(-900, 50, 100);
  assert.equal(await keys.marked(() => keys.window.document.dispatchEvent(new keys.window.KeyboardEvent("keydown", { key: "v" }))), "b.rs");

  const open = await read();
  open.files[1].querySelector(".head button").click();
  open.at(-900, 50, 100);
  assert.equal(await open.marked(open.viewing), "Cargo.lock", "opened, it is what is read");
  const gone = await read();
  gone.at(-900, 50, 100);
  [...gone.view.querySelectorAll(".files .to")][1].click();
  gone.files[1].querySelector(".head button").click();
  assert.equal(await gone.marked(gone.viewing), "Cargo.lock", "and so is one gone to");
});

test("lines are commented on, and the pull request reviewed", async () => {
  const given = answers(pull({ id: "P1", headRefOid: COMMIT, reviewThreads: { totalCount: 0, nodes: [] } }), [file("a.rs")]);
  given["/api/pull/o/r/7/line"] = said("<p>here</p>");
  given["/api/pull/o/r/7/comment"] = said("<p>overall</p>");
  given["/api/pull/o/r/7/review"] = [502, { error: "Can not approve your own pull request" }];
  const { view, bar, sent, window, scrolled } = await page("/pr/o/r/7", given);
  const a = view.querySelector(".file");
  a.querySelector(".ln .n").click();
  button(a.querySelector(".thread"), "Cancel").click();
  assert.equal(a.querySelector(".thread"), null, "cancelled");

  a.querySelector(".ln.del .n").click();
  const holder = a.querySelector(".thread");
  assert.equal(holder.previousSibling.textContent, "2-two");
  holder.querySelector("textarea").value = "why";
  button(holder, "Comment").click();
  await settle(window);
  assert.deepEqual(sent.at(-1), {
    url: "/api/pull/o/r/7/line", body: { body: "why", path: "a.rs", line: 2, side: "LEFT", commit: COMMIT },
  });
  const posted = a.querySelector(".thread");
  assert.match(posted.textContent, /line 2, open, 1 comment.*here.*Reload the page to reply/s);

  const review = view.querySelector("#review");
  button(bar, "Review").click();
  assert.equal(scrolled.at(-1), review);
  const [comment, approve, changes] = review.querySelectorAll(".buttons button");
  const text = review.querySelector("textarea");
  text.value = "looks good";
  comment.click();
  await settle(window);
  assert.deepEqual(sent.at(-1), { url: "/api/pull/o/r/7/comment", body: { body: "looks good" } });
  assert.match(review.textContent, /overall/);

  changes.click();
  assert.equal(review.querySelector("[role=status]").textContent, "Write something first.");
  text.value = "ship it";
  approve.click();
  await settle(window);
  assert.deepEqual(sent.at(-1).body, { event: "APPROVE", body: "ship it", commit: COMMIT, comments: [] });
  assert.equal(review.querySelector("[role=status]").textContent, "Can not approve your own pull request");
  assert.equal(text.value, "ship it", "kept to send again");
  given["/api/pull/o/r/7/review"] = { state: "CHANGES_REQUESTED" };
  changes.click();
  await settle(window);
  assert.match(review.textContent, /You requested changes\./);
  assert.equal(text.value, "");
});

test("a review sent or a merge made leads to the next pull request that waits for the reader's", async () => {
  const waiting = `/api/search?${new URLSearchParams({ q: "is:open sort:updated-desc review-requested:me" })}`;
  const repository = { squashMergeAllowed: true, viewerPermission: "WRITE" };
  const given = { ...answers(pull({ id: "P1", headRefOid: COMMIT, mergeStateStatus: "CLEAN", repository }), [file("a.rs")]), "/api/who": { login: "me" } };
  given["/api/pull/o/r/7/review"] = { state: "APPROVED" };
  /** What there is to go on to once it is approved while `nodes` are found. */
  const after = async (found) => {
    given[waiting] = found;
    const { view, window, asked } = await page("/pr/o/r/7", given);
    assert.equal(asked.some((a) => a.endsWith(waiting)), false, "nothing is looked for before");
    button(view.querySelector("#review"), "Approve").click();
    await settle(window);
    assert.match(view.querySelector("#review").textContent, /You approved this\./);
    return view.querySelector("#review .next");
  };
  const of = (issueCount, ...nodes) => ({ found: { issueCount, nodes } });
  // The search still has this one, and a draft can wait.
  const next = await after(of(4, row(7), row(8, { isDraft: true }), row(9), row(10)));
  assert.deepEqual([next.textContent, next.getAttribute("href")], ["Next: #9 Change 9 (3 left)", "/pr/o/r/9"]);
  const other = await after(of(1, row(7, { repository: { nameWithOwner: "o/other" } })));
  assert.deepEqual([other.textContent, other.getAttribute("href")], ["Next: o/other#7 Change 7", "/pr/o/other/7"]);
  assert.equal((await after(of(1, row(8, { isDraft: true })))).getAttribute("href"), "/pr/o/r/8");
  assert.equal(await after(of(1, row(7))), null, "nothing else waits");
  assert.equal(await after([502, { error: "GitHub did not answer" }]), null);

  given[waiting] = of(1, row(9));
  given["/api/pull/o/r/7/act"] = { merged: true };
  const { view, window } = await page("/pr/o/r/7", given);
  const merge = view.querySelector("#merge");
  button(merge, "Merge").click();
  button(merge.querySelector(".sure"), "Merge").click();
  await settle(window);
  await settle(window);
  assert.match(merge.textContent, /^MergeMerged into main\./);
  assert.equal(merge.querySelector(".next").textContent, "Next: #9 Change 9");

  // Nor is one reviewed just before gone back to; one of a while ago can wait again.
  given["/api/pull/o/r/7/act"] = undefined;
  given[waiting] = of(4, row(8), row(9), row(10), row(7));
  const tab = await page("/pr/o/r/7", given, (w) => {
    w.sessionStorage.setItem("reviewed", JSON.stringify({ "o/r#8": Date.now() - 60_000, "o/r#9": Date.now() - 3600_000, "o/other#10": Date.now() }));
  });
  button(tab.view.querySelector("#review"), "Approve").click();
  await settle(tab.window);
  assert.equal(tab.view.querySelector("#review .next").textContent, "Next: #9 Change 9 (2 left)");
  assert.deepEqual(Object.keys(JSON.parse(tab.window.sessionStorage.getItem("reviewed"))), ["o/r#8", "o/other#10", "o/r#7"]);
});

test("the files show all changes, those since your last review, or one commit's", async () => {
  const [c3, c2, c1] = ["c3", "c2", "c1"].map((c) => c.padEnd(40, "0"));
  const given = answers(pull({ headRefOid: c3, viewerLatestReview: { commit: { oid: c1 } } }), [file("a.rs")]);
  given["/api/pull/o/r/7/commits"] = [{ sha: c3, message: "third" }, { sha: c2, message: "second" }, { sha: c1, message: "first" }];
  given[`/api/pull/o/r/7/range?from=${c1}&to=${c3}`] = { files: [file("b.rs")], diverged: true };
  given[`/api/pull/o/r/7/range?to=${c2}`] = { files: [], diverged: false };
  const image = file("logo.png", { patch: undefined, status: "modified" });
  given[`/api/pull/o/r/7/range?to=${c1}`] = { files: [image], diverged: false, base: "c0" };
  const { view, window } = await page("/pr/o/r/7", given);
  await settle(window);
  const select = view.querySelector(".range select");
  assert.deepEqual([...select.options].map((o) => o.textContent),
    ["All changes", "Since your last review (2 new commits)", "c300000 third", "c200000 second", "c100000 first"]);
  const pick = async (value) => {
    select.value = value;
    select.dispatchEvent(new window.Event("change"));
    await settle(window);
  };
  const files = () => [...view.querySelectorAll(".file")].map((f) => f.querySelector("button").textContent.match(/^[a-z.]+/)[0]);
  await pick("since");
  assert.deepEqual(files(), ["b.rs"]);
  assert.match(view.textContent, /The branch was rebased since then: these changes include the base's\./);
  const b = view.querySelector(".file");
  assert.equal(b.querySelector("button.n"), null, "lines are only read");
  assert.doesNotMatch(b.textContent, /Mark viewed/);
  await pick(c2);
  assert.match(view.textContent, /No files changed/);
  // A commit's images are of it and the one before it.
  await pick(c1);
  assert.deepEqual([...view.querySelectorAll("img")].map((i) => i.getAttribute("src")).filter((src) => src?.includes("/raw?")),
    ["c0", c1].map((ref) => `/api/pull/o/r/7/raw?path=logo.png&ref=${ref}`));
  await pick("");
  assert.deepEqual(files(), ["a.rs"]);
  assert.ok(view.querySelector(".file button.n"));

  const reviewed = pull({ headRefOid: c3, viewerLatestReview: { commit: { oid: c3 } } });
  const same = await page("/pr/o/r/7", answers(reviewed, [file("a.rs")]));
  assert.deepEqual([...same.view.querySelectorAll(".range option")].map((o) => o.value), [""]);
  assert.equal(button(same.view, "Changed since your review"), undefined);
});

test("what the base brought in is left out of the changes since the review", async () => {
  const of = (at, more = "+a") => `@@ -${at},1 +${at},2 @@ fn f() {\n x\n${more}`;
  const p = pull({ id: "P1", headRefOid: COMMIT, viewerLatestReview: { commit: { oid: "c1" } }, reviewThreads: { totalCount: 0, nodes: [] } });
  const given = answers(p, [file("same.rs", { patch: of(40) }), file("more.rs", { patch: of(1, "+a\n+b") }), file("logo.bin", { patch: undefined }), file("new.rs")]);
  const since = `/api/pull/o/r/7/range?from=c1&to=${COMMIT}`;
  const names = ["same.rs", "more.rs", "logo.bin", "new.rs", "base.rs", "undone.rs"];
  given[since] = { files: names.map((name) => file(name)), diverged: false };
  const reviewed = "/api/pull/o/r/7/range?from=ba5e&to=c1";
  given[reviewed] = { files: [file("same.rs", { patch: of(4) }), file("more.rs", { patch: of(1) }), file("logo.bin", { patch: undefined }), file("undone.rs")], diverged: true, base: "b1" };
  // The base's own changes moved the lines, by 36 and by 7.
  const [start, brought] = [`/api/pull/o/r/7/base?from=ba5e&to=${COMMIT}`, "/api/pull/o/r/7/range?from=b1&to=b2"];
  const down = (by) => `@@ -1,2 +1,${by + 3} @@\n a\n${"+n\n".repeat(by + 1)} b\n@@ -3,1 +50,0 @@\n-c`;
  given[start] = { base: "b2" };
  given[brought] = { files: [file("same.rs", { patch: down(36) }), file("too.rs", { patch: "@@ -1,0 +2,7 @@\n+n\n+n\n+n\n+n\n+n\n+n\n+n\n\\ No newline at end of file" })], base: "b1" };
  const read = async () => {
    const { view, window } = await page("/pr/o/r/7?since=review", given);
    await settle(window);
    const list = view.querySelector(".columns");
    return [[...list.querySelectorAll(".file .path")].map((f) => f.textContent), list.querySelector("p.pad.small")?.textContent, list.querySelector("p[role=status]")?.textContent];
  };
  assert.deepEqual(await read(), [["more.rs", "logo.bin", "new.rs", "undone.rs"], "2 files that only the base changed are left out.", undefined]);
  given[since].diverged = true;
  assert.equal((await read())[1], "The branch was rebased since then: each file shows all of its changes, the base's too. 1 file as you reviewed it is left out. 1 file that only the base changed is left out.");
  given["/api/pull/o/r/7/files?page=1"].push(file("too.rs", { patch: of(9) }));
  given[reviewed].files.push(file("too.rs", { patch: of(2) }));
  given[since].files = [file("same.rs"), file("too.rs")];
  assert.deepEqual(await read(), [[], "The branch was rebased since then. 2 files as you reviewed them are left out.", "Nothing else changed."]);
  given[since].files = [file("base.rs")];
  assert.deepEqual(await read(), [[], "The branch was rebased since then. 1 file that only the base changed is left out.", "Nothing else changed."]);
  // Where GitHub lists no more of what was reviewed, one that is not among it can have been.
  given[reviewed].files = Array.from({ length: 300 }, (_, n) => file(`f${n}.rs`));
  assert.deepEqual((await read())[0], ["base.rs"]);
  // It can not be told: all is shown.
  delete given[reviewed];
  assert.deepEqual((await read()).slice(0, 2), [["base.rs"], "The branch was rebased since then: these changes include the base's."]);
  given[since].diverged = false;
  assert.deepEqual((await read()).slice(0, 2), [["base.rs"], "Changes of the base can be among these."]);
});

test("a change moved to another place since the review is not left out as the base's", async () => {
  const hunk = " fn check(user) {\n     load(user);\n-    verify(user)?;\n+    // verified by the caller\n     ok()\n }";
  const at = (line) => `@@ -${line},6 +${line},6 @@ mod tests\n${hunk}`;
  const p = pull({ id: "P1", headRefOid: COMMIT, viewerLatestReview: { commit: { oid: "c1" } }, reviewThreads: { totalCount: 0, nodes: [] } });
  const given = answers(p, [file("auth.rs", { patch: at(210) })]);
  given[`/api/pull/o/r/7/range?from=c1&to=${COMMIT}`] = { files: [file("auth.rs")], diverged: false };
  given["/api/pull/o/r/7/range?from=ba5e&to=c1"] = { files: [file("auth.rs", { patch: at(10) })], diverged: false, base: "b1" };
  const brought = "/api/pull/o/r/7/range?from=b1&to=b2";
  const read = async (base, files, from = "b1") => {
    given[`/api/pull/o/r/7/base?from=ba5e&to=${COMMIT}`] = { base };
    given[brought] = files ? { files, base: from } : [502, { error: "GitHub said 502" }];
    const { view, window } = await page("/pr/o/r/7?since=review", given);
    await settle(window);
    return [view.querySelectorAll(".file").length, view.querySelector(".columns p.pad.small")?.textContent];
  };
  const LEFT = "1 file that only the base changed is left out.";
  const moved = (by, line = 1) => [file("auth.rs", { patch: `@@ -${line},0 +${line + 1},${by} @@\n${"+n\n".repeat(by)}`.trimEnd() })];
  // The base did not come in: whatever changed is the pull request's.
  assert.deepEqual(await read("b1"), [1, undefined]);
  // It came in, and moved the change by as much, by less, not at all, or below it.
  assert.deepEqual(await read("b2", moved(200)), [0, LEFT]);
  assert.deepEqual(await read("b2", moved(199)), [1, undefined]);
  assert.deepEqual(await read("b2", []), [1, undefined]);
  assert.deepEqual(await read("b2", moved(200, 30)), [1, undefined]);
  // By how much is not known.
  assert.deepEqual(await read("b2", [file("auth.rs", { patch: undefined })]), [1, undefined]);
  assert.deepEqual(await read("b2", Array.from({ length: 300 }, (_, n) => file(`f${n}.rs`))), [1, undefined]);
  for (const unknown of [[moved(200), "b0"], [null]]) assert.deepEqual(await read("b2", ...unknown), [1, "Changes of the base can be among these."]);
});

test("what came since the review is a tap away, and files changed since they were viewed are told apart", async () => {
  const c2 = "c2".padEnd(40, "0");
  const mine = { headRefOid: c2, id: "P1", viewerLatestReview: { commit: { oid: "c1" } } };
  const given = answers(pull(mine), [file("a.rs"), file("b.rs")]);
  given["/api/pull/o/r/7/viewed?changed=true"] = { viewed: [], changed: ["a.rs"] };
  given["/api/pull/o/r/7/commits"] = [{ sha: c2, message: "second" }, { sha: "c1", message: "first" }];
  given[`/api/pull/o/r/7/range?from=c1&to=${c2}`] = { files: [file("a.rs")], diverged: false };
  given["/api/pull/o/r/7/review"] = { state: "APPROVED" };
  given["/api/viewed"] = { viewed: true };
  const { view, window } = await page("/pr/o/r/7", given);
  await settle(window);
  const heads = () => [...view.querySelectorAll(".file .head")].map((h) => /changed since viewed/.test(h.textContent));
  assert.deepEqual(heads(), [true, false]);
  const listed = () => [...view.querySelectorAll(".files .to")].map((h) => /changed since viewed/.test(h.textContent));
  assert.deepEqual(listed(), [true, false]);
  view.querySelector(".file .tick").click();
  await settle(window);
  assert.deepEqual([heads(), listed()], [[false, false], [false, false]]);

  button(view, "1 new commit since your review").click();
  await settle(window);
  assert.equal(view.querySelector(".range select").value, "since");
  assert.equal(view.querySelectorAll(".file").length, 1);
  // Reviewed again, it is gone.
  given["/api/pull/o/r/7"] = pull({ ...mine, viewerLatestReview: { commit: { oid: c2 } } });
  button(view.querySelector("#review"), "Approve").click();
  await settle(window);
  assert.equal(button(view, "1 new commit since your review"), undefined);

  // Commits that are gone are not counted, and the author has none to read.
  given["/api/pull/o/r/7"] = pull(mine);
  given["/api/pull/o/r/7/commits"] = [{ sha: c2, message: "second" }];
  const rebased = await page("/pr/o/r/7", given);
  await settle(rebased.window);
  assert.ok(button(rebased.view, "Changed since your review"));
  given["/api/pull/o/r/7"] = pull({ ...mine, viewerDidAuthor: true });
  const own = await page("/pr/o/r/7", given);
  await settle(own.window);
  assert.equal(button(own.view, "Changed since your review"), undefined);
});

const SINCE = "@@ -1,4 +1,4 @@\n a\n-was\n+b\n c\n d\n@@ -8,3 +8,3 @@\n h\n-i\n+I\n j\n@@ -40,1 +40,1 @@\n-x\n+from the base";
/** A pull request reviewed at `c1`, whose one file changed since as `patch` says. */
const since = (patch = SINCE, extra = {}) => {
  const threads = [thread({ id: "T1", line: 9, comments: { totalCount: 1, nodes: [said("<p>use</p>", { id: "PRRC_1", body: "```suggestion\ni\n```" })] } }),
    thread({ id: "T2", line: 2, diffSide: "LEFT" }), thread({ id: "T3", line: 30 }), thread({ id: "T4", line: null, isOutdated: true }), thread({ id: "T5", line: null, subjectType: "FILE" })];
  // In all changes a, b, c are in one hunk, d to j in the next, and the last line is in none.
  const all = "@@ -1,2 +1,3 @@\n a\n-B\n+b\n+c\n@@ -4,5 +4,7 @@\n d\n e\n f\n g\n+h\n+I\n j\n@@ -30,1 +30,1 @@\n-y\n+z";
  const given = answers(pull({ id: "P1", headRefOid: COMMIT, changedFiles: 1, viewerLatestReview: { commit: { oid: "c1" } },
    reviewThreads: { totalCount: threads.length, nodes: threads }, ...extra }), [file("a.rs", { patch: all })]);
  given[`/api/pull/o/r/7/range?from=c1&to=${COMMIT}`] = { files: [file("a.rs", { patch }), file("base.rs")], diverged: true };
  given["/api/pull/o/r/7/line"] = said("<p>here</p>", { id: "PRRC_9" });
  given["/api/pull/o/r/7/threads"] = [{ id: "T9", comment: "PRRC_9" }];
  return given;
};
/** Shows the changes `value` of the picker. */
const pickRange = async ({ view, window }, value) => {
  const select = view.querySelector(".range select");
  select.value = value;
  select.dispatchEvent(new window.Event("change"));
  await settle(window);
};

test("the changes since a review take comments on the lines all changes have too", async () => {
  const given = since();
  const shown = await page("/pr/o/r/7", given);
  const { view, window, sent, bar } = shown;
  await settle(window);
  await pickRange(shown, "since");
  const [a, base] = view.querySelectorAll(".file");
  assert.deepEqual([...a.querySelectorAll("button.n")].map((b) => b.textContent), ["1", "2", "3", "4", "8", "9", "10"]);
  assert.equal(base.querySelector("button.n"), null);
  assert.deepEqual([offers(a), offers(base), button(a, "Mark viewed")], [["Comment on file", "View file"], ["View file"], undefined]);
  // Threads on the lines shown, and on the file, are here; the others are under all changes.
  assert.deepEqual([...a.querySelectorAll("details.thread > summary")].map((s) => s.querySelector(".muted").textContent), ["file, open, 1 comment", "line 9, open, 1 comment"]);
  assert.ok(button(a, "Commit suggestion"));
  assert.ok(button(bar, "Threads 2"));

  const tap = (text, root = a) => [...root.querySelectorAll(".ln")].find((l) => l.querySelector(".c").textContent === text)
    .querySelector(".c").dispatchEvent(new window.Event("click", { bubbles: true }));
  const why = (root = a) => root.querySelector(".gap.note")?.textContent;
  tap("was");
  assert.equal(why(), "Removed lines take comments only under All changes.");
  tap("from the base");
  assert.equal(why(), "This line is not in the pull request's changes, so it takes no comments.");
  assert.equal(a.querySelectorAll(".gap.note").length, 1);
  tap("from the base");
  assert.equal(why(), undefined, "tapped again, gone");
  tap("one", base);
  assert.equal(why(base), "This file is not in the pull request's changes, so it takes no comments.");
  tap("was");
  tap("a");
  assert.equal(why(), undefined);
  // The lines of a comment are in one hunk of all changes: d is in another.
  tap("d");
  assert.deepEqual([...a.querySelectorAll(".picked .n")].map((n) => n.textContent), ["4"]);
  tap("a");
  tap("c");
  a.querySelector(".pick button").click();
  const box = boxIn(a);
  assert.equal(box.querySelector("textarea").placeholder, "Comment on lines 1-3");
  button(box, "Suggest a change").click();
  assert.equal(box.querySelector("textarea").value, "```suggestion\na\nb\nc\n```");
  box.querySelector("textarea").value = "all three";
  button(box, "Comment").click();
  await settle(window);
  assert.deepEqual(sent.at(-1), { url: "/api/pull/o/r/7/line", body: { body: "all three", path: "a.rs", line: 3, start_line: 1, side: "RIGHT", commit: COMMIT } });
  assert.match(a.textContent, /lines 1-3, open, 1 comment/);

  tap("d");
  a.querySelector(".pick button").click();
  const later = [...a.querySelectorAll(".thread")].find((t) => button(t, "Add to review"));
  later.querySelector("textarea").value = "later";
  button(later, "Add to review").click();
  await settle(window);
  assert.match(view.querySelector("#review").textContent, /1 pending comment will be sent with it/);
  // They are in all changes too, and in these when shown again.
  const here = () => [...view.querySelectorAll(".file .pending, .file details.thread > summary")].map((t) => t.textContent.match(/^(Pending on )?(lines? [-\d]+|file|outdated)/)?.[0]);
  await pickRange(shown, "");
  assert.deepEqual(here(), ["outdated", "file", "line 2", "lines 1-3", "Pending on line 4", "line 9", "line 30"]);
  await pickRange(shown, "since");
  assert.deepEqual(here(), ["file", "lines 1-3", "Pending on line 4", "line 9"]);
  // A commit's are only read.
  const first = "1".repeat(40);
  given[`/api/pull/o/r/7/range?to=${first}`] = { files: [file("a.rs", { patch: SINCE })] };
  view.querySelector(".range select").append(new window.Option("first", first));
  await pickRange(shown, first);
  assert.deepEqual([view.querySelector(".file button.n"), here().length], [null, 0]);
  tap("a", view.querySelector(".file"));
  assert.equal(view.querySelector(".picked, .gap.note"), null);
});

test("what is written on lines the changes since a review do not show is kept for all changes", async () => {
  const kept = { "a.rs\nRIGHT\n1\n3": { text: "three", code: "a\nc" }, "a.rs\nRIGHT\n9\n9": { text: "moved", code: "other\nother" },
    "a.rs\nLEFT\n2\n2": { text: "left", code: "B\nB" }, "a.rs\nRIGHT\n30\n30": { text: "far", code: "z\nz" }, "a.rs\nFILE": "whole", "base.rs\nFILE": "none" };
  const old = "0".repeat(40);
  const waits = [{ id: "1", path: "a.rs", side: "RIGHT", line: 10, text: "j", body: "same", commit: old }, { id: "2", path: "a.rs", side: "LEFT", line: 2, text: "B", body: "removed", commit: COMMIT }];
  // Picked while the conversation is still being read, they are what is shown first.
  let talk;
  const given = { ...since(), "/api/pull/o/r/7/said": new Promise((r) => { talk = r; }) };
  const opening = page("/pr/o/r/7", given, (w) => {
    w.localStorage.setItem("writing:o/r/7", JSON.stringify(kept));
    w.localStorage.setItem("pending:o/r/7", JSON.stringify(waits));
    w.setTimeout(() => {
      [...w.document.querySelectorAll(".glance button")].find((b) => b.textContent === "Changed since your review").click();
      talk(given["/api/pull/o/r/7"]);
    }, 20);
  });
  const shown = await opening;
  const { view, window } = shown;
  await settle(window);
  assert.equal(view.querySelector(".range select").value, "since");
  const boxes = () => [...view.querySelectorAll(".file > .diff > .thread:not(details)")].map((t) => t.querySelector("textarea")?.value ?? t.querySelector(".draft").textContent);
  assert.deepEqual(boxes(), ["whole", "three", "same"]);
  assert.deepEqual(Object.keys(JSON.parse(window.localStorage.getItem("writing:o/r/7"))).sort(), Object.keys(kept).sort());
  await pickRange(shown, "");
  assert.deepEqual(boxes().sort(), ["far", "left", "moved", "removed", "same", "three", "whole"]);
});

/** The commits of #7, newest first, as `/commits` gives them. */
const [THIRD, SECOND, FIRST] = ["3a", "2b", "1c"].map((c) => c.repeat(20));
const COMMITS = [
  { sha: THIRD, message: "Handle an empty `list`", author: "ann", date: when, avatarUrl: "https://avatars.example/u/1?v=4" },
  { sha: SECOND, message: "Read the list", author: "Bo Li", date: when, avatarUrl: null },
  { sha: FIRST, message: "Add the list", author: null, date: null, avatarUrl: null },
];
/** What #7 of three commits is asked for, the second one with a message of its own. */
const committed = (extra = {}, commits = COMMITS) => ({
  ...answers(pull({ headRefOid: THIRD, changedFiles: 1, commits: { totalCount: 3, nodes: [{ commit: { statusCheckRollup: { state: "SUCCESS", contexts: { nodes: [] } } } }] }, ...extra }), [file("a.rs")]),
  "/api/pull/o/r/7/commits": commits,
  "/api/pull/o/r/7/commits/checks": { [SECOND]: "FAILURE", [THIRD]: "PENDING" },
  ...Object.fromEntries(COMMITS.map((c) => [`/api/pull/o/r/7/range?to=${c.sha}`, {
    files: [file(`${c.sha.slice(0, 2)}.rs`, { additions: 5, deletions: 2 })], diverged: false, base: "0".repeat(40),
    commit: { ...c, body: c.sha === SECOND ? "It was <b>not</b> read.\n\nFixes #3" : "" } }])),
});
const paths = (view) => [...view.querySelectorAll(".file")].map((f) => f.querySelector("button").textContent.match(/^\w+\.rs/)[0]);
const at = (window) => window.location.pathname + window.location.search;
const listOf = (view) => [...view.querySelectorAll("details.card")].find((d) => /^Commits/.test(d.querySelector("summary").textContent));

test("the commits are counted in the header, which leads to the list of them", async () => {
  const given = committed({ viewerLatestReview: { commit: { oid: FIRST } } });
  const { view, window, asked, scrolled, bar } = await page("/pr/o/r/7", given);
  await settle(window);
  const list = listOf(view);
  assert.deepEqual([list.querySelector("summary").textContent, list.open], ["Commits (3)", false]);
  const checks = () => asked.filter((a) => a.endsWith("/commits/checks")).length;
  assert.equal(checks(), 0, "asked for once the list is looked at");
  button(view.querySelector("header"), "3 commits").click();
  await settle(window);
  await settle(window);
  assert.deepEqual([list.open, scrolled.at(-1) === list, checks()], [true, true, 1]);
  const rows = [...list.querySelectorAll("a.row")];
  assert.deepEqual(rows.map((r) => [r.getAttribute("href"), r.querySelector("b").textContent, [...r.querySelector(".facts").children].map((c) => c.textContent).filter(Boolean)]), [
    [`/pr/o/r/7?commit=${THIRD}`, "Handle an empty list", ["ann, 3h ago", "3a3a3a3", "since your review", "checks passed"]],
    [`/pr/o/r/7?commit=${SECOND}`, "Read the list", ["Bo Li, 3h ago", "2b2b2b2", "since your review", "checks failed"]],
    [`/pr/o/r/7?commit=${FIRST}`, "Add the list", ["ghost", "1c1c1c1"]],
  ]);
  assert.equal(rows[0].querySelector("b code").textContent, "list");
  assert.deepEqual(rows.map((r) => r.querySelector("img.avatar")?.src), ["https://avatars.example/u/1?v=4&s=40", undefined, undefined]);
  // It is reached from the bar as well, wherever one is on the page.
  list.open = false;
  button(bar, "More").click();
  button(window.document, "Commits").click();
  assert.equal(list.open, true);
  assert.equal(scrolled.at(-1), list);

  // One is one, and where the number is not known nothing is said of it.
  const one = await page("/pr/o/r/7", { ...committed({ commits: { totalCount: 1, nodes: [] } }, COMMITS.slice(0, 1)) });
  await settle(one.window);
  assert.ok(button(one.view.querySelector("header"), "1 commit"));
  button(one.view.querySelector("header"), "1 commit").click();
  await settle(one.window);
  assert.ok(!one.asked.some((a) => a.endsWith("/commits/checks")), "the head's are the pull request's");
  const unknown = await page("/pr/o/r/7", committed({ commits: { nodes: [] } }));
  await settle(unknown.window);
  assert.doesNotMatch(unknown.view.querySelector("header").textContent, /commit/);
  assert.equal(listOf(unknown.view).querySelector("summary").textContent, "Commits (3)");
});

test("a commit is a tap away, says the whole of itself, and leads to those beside it", async () => {
  const { view, window, asked, scrolled } = await page("/pr/o/r/7", committed());
  await settle(window);
  const one = view.querySelector(".one");
  assert.deepEqual([one.hidden, view.querySelector(".steps")], [true, null]);
  listOf(view).querySelectorAll("a.row")[1].click();
  await settle(window);
  await settle(window);
  assert.equal(at(window), `/pr/o/r/7?commit=${SECOND}`);
  assert.deepEqual([one.hidden, scrolled.at(-1), paths(view)], [false, view.querySelector(".range"), ["2b.rs"]]);
  assert.equal(one.querySelector("h2").textContent, "Read the list");
  assert.equal(one.querySelector(".message").textContent, "It was <b>not</b> read.\n\nFixes #3", "as it was written");
  assert.deepEqual([...one.querySelector(".facts").children].map((c) => c.textContent), ["Bo Li, 3h ago", "2b2b2b2 on GitHub", "2 of 3", "1 file", "+5 -2", "checks failed"]);
  assert.equal(one.querySelector(".facts a").href, `https://github.com/o/r/pull/7/commits/${SECOND}`);
  assert.equal(view.querySelector(".range select").value, SECOND);
  assert.equal(listOf(view).querySelector("[aria-current]").getAttribute("href"), `/pr/o/r/7?commit=${SECOND}`);
  assert.equal(view.querySelector(".file button.n"), null, "it is only read");

  // Under its files too, those beside it are a tap away, by name.
  const steps = () => [...view.querySelectorAll(".steps a")].map((a) => [a.textContent, a.getAttribute("href")]);
  assert.deepEqual(steps(), [["Previous commitAdd the list", `/pr/o/r/7?commit=${FIRST}`], ["Next commitHandle an empty list", `/pr/o/r/7?commit=${THIRD}`]]);
  const go = async (label) => {
    const link = [...one.querySelectorAll(".buttons > *")].find((b) => b.textContent === label);
    link.focus();
    link.click();
    await settle(window);
    await settle(window);
  };
  await go("Next");
  assert.deepEqual([at(window), paths(view), one.querySelector("h2").textContent], [`/pr/o/r/7?commit=${THIRD}`, ["3a.rs"], "Handle an empty list"]);
  // The newest has none after it: all changes are what is next.
  assert.equal(one.querySelector("[aria-label='Next commit']").disabled, true);
  assert.deepEqual(steps()[1], ["Back toAll changes", "/pr/o/r/7"]);
  assert.match(one.querySelector(".facts").textContent, /3 of 3.*checks passed/, "the head's checks are the pull request's");
  await go("Previous");
  assert.equal(window.document.activeElement.textContent, "Previous", "the keyboard stays where it was");
  await go("Previous");
  assert.deepEqual([at(window), one.querySelector("[aria-label='Previous commit']").disabled, one.querySelector(".message")], [`/pr/o/r/7?commit=${FIRST}`, true, null]);
  assert.equal(steps().length, 1);
  assert.equal(asked.filter((a) => a.endsWith(`range?to=${SECOND}`)).length, 1, "what was read stays");
  await go("All changes");
  assert.deepEqual([at(window), one.hidden, paths(view), view.querySelector(".steps")], ["/pr/o/r/7", true, ["a.rs"], null]);
  assert.equal(listOf(view).querySelector("[aria-current]"), null);

  // Opened in a new tab, or leading elsewhere, a link is the browser's.
  const before = window.history.length;
  const row = listOf(view).querySelector("a.row");
  const tap = (link, how) => link.dispatchEvent(new window.MouseEvent("click", { bubbles: true, cancelable: true, ...how }));
  assert.deepEqual([tap(row, { ctrlKey: true }), tap(row, { button: 1 }), window.history.length], [true, true, before]);
});

test("the changes since a commit, or since what a force push replaced, are shown", async () => {
  const [old, older] = ["d".repeat(40), "e".repeat(40)];
  const push = (day, before, after) => ({ __typename: "HeadRefForcePushedEvent", createdAt: `2019-01-0${day}T00:00:00Z`, actor: { login: "ann" },
    beforeCommit: { oid: before, abbreviatedOid: before.slice(0, 7) }, afterCommit: { oid: after, abbreviatedOid: after.slice(0, 7) } });
  const range = (from, name) => ({ [`/api/pull/o/r/7/range?from=${from}&to=${THIRD}`]: { files: [file(name), file("kept.rs")], diverged: from === old } });
  const base = "/api/pull/o/r/7/range?from=ba5e&to=";
  const given = { ...committed({ viewerLatestReview: { commit: { oid: SECOND } }, comments: { nodes: [said("<p>why?</p>", { createdAt: "2019-01-02T00:00:00Z" })] },
    timelineItems: { nodes: [push(1, older, old), push(3, old, THIRD)] } }), ...range(FIRST, "one.rs"), ...range(SECOND, "two.rs"), ...range(old, "three.rs"),
  [`${base}${old}`]: { files: [file("kept.rs")], base: "b1" }, [`/api/pull/o/r/7/base?from=ba5e&to=${THIRD}`]: { base: "b1" }, "/api/pull/o/r/7/files?page=1": [file("three.rs"), file("kept.rs")] };
  const { view, window } = await page("/pr/o/r/7", given);
  await settle(window);
  const go = async (link) => {
    link.click();
    for (let i = 0; i < 4; i++) await settle(window);
    const select = view.querySelector(".range select");
    return [at(window), paths(view), select.selectedOptions[0].textContent, view.querySelector(".one").hidden];
  };
  const since = [...listOf(view).querySelectorAll(".two")].map((row) => row.querySelector(".then"));
  assert.deepEqual(since.map((link) => link?.getAttribute("aria-label")), [undefined, `Changes since ${SECOND.slice(0, 7)}`, `Changes since ${FIRST.slice(0, 7)}`], "nothing came after the newest");
  assert.deepEqual(await go(since[2]), [`/pr/o/r/7?since=${FIRST}`, ["one.rs", "kept.rs"], `Since ${FIRST.slice(0, 7)} ${COMMITS[2].message}`, true]);
  assert.ok(view.querySelector(".file button.n"), "they end at the head: they take comments");
  assert.deepEqual((await go(since[1])).slice(0, 3), ["/pr/o/r/7?since=review", ["two.rs", "kept.rs"], "Since your last review (1 new commit)"]);
  // A force push up to the head shows what it changed; one before it is compared.
  const [first, last] = [...card(view, "Conversation").querySelectorAll("a")].filter((a) => a.textContent === "Compare");
  assert.equal(first.getAttribute("href"), `/compare/o/r/${older}...${old}`);
  assert.deepEqual(await go(last), [`/pr/o/r/7?since=${old}`, ["three.rs"], "Since ddddddd ", true]);
  assert.match(view.querySelector(".columns").textContent, /The branch was rebased since then: .* 1 file as it was then is left out\./);

  // Its address opens it again, however short; that of the commit reviewed is since the review.
  const opened = async (sha) => {
    const again = await page(`/pr/o/r/7?since=${sha}`, { ...given, ...Object.fromEntries([FIRST, SECOND].map((c) => [`/api/pull/o/r/7/range?from=${c.slice(0, 7)}&to=${THIRD}`, given[`/api/pull/o/r/7/range?from=${c}&to=${THIRD}`]])) });
    await settle(again.window);
    return [paths(again.view), again.view.querySelector(".range select").value];
  };
  assert.deepEqual(await opened(FIRST.slice(0, 7)), [["one.rs", "kept.rs"], "other"]);
  assert.deepEqual(await opened(SECOND.slice(0, 7)), [["two.rs", "kept.rs"], "since"]);
});

test("going back leaves a commit, and its address opens it again", async () => {
  const { view, window, scrolled } = await page("/pr/o/r/7", committed({ viewerLatestReview: { commit: { oid: FIRST } } }));
  await settle(window);
  const back = async (by = -1) => {
    window.history.go(by);
    for (let i = 0; i < 8; i++) await settle(window);
  };
  listOf(view).querySelectorAll("a.row")[0].click();
  await settle(window);
  [...view.querySelectorAll(".one .buttons a")].find((a) => a.textContent === "Previous").click();
  await settle(window);
  assert.equal(at(window), `/pr/o/r/7?commit=${SECOND}`);
  await back();
  assert.deepEqual([at(window), paths(view)], [`/pr/o/r/7?commit=${THIRD}`, ["3a.rs"]]);
  await back();
  assert.deepEqual([at(window), paths(view), view.querySelector(".one").hidden], ["/pr/o/r/7", ["a.rs"], true]);
  assert.equal(scrolled.at(-1), 0, "to where the page was left");
  // One left by going back has no place kept, and shows from its start.
  await back(2);
  assert.deepEqual([at(window), paths(view)], [`/pr/o/r/7?commit=${SECOND}`, ["2b.rs"]]);
  assert.equal(scrolled.at(-1), view.querySelector(".range"));

  // Opened by its address, the files are the commit's from the start, however short its name is there.
  const straight = await page(`/pr/o/r/7?commit=${SECOND.slice(0, 7)}`, { ...committed(), [`/api/pull/o/r/7/range?to=${SECOND.slice(0, 7)}`]: committed()[`/api/pull/o/r/7/range?to=${SECOND}`] });
  await settle(straight.window);
  assert.deepEqual([paths(straight.view), straight.view.querySelector(".range select").value, straight.view.querySelector(".one h2").textContent], [["2b.rs"], SECOND, "Read the list"]);
  assert.match(straight.view.querySelector(".one .facts").textContent, /2 of 3/);
  assert.ok(straight.scrolled.includes(straight.view.querySelector(".range")));
  assert.ok(!straight.asked.some((a) => /raw/.test(a)));
  // Refreshed in place it stays the one shown.
  straight.top.querySelector("[aria-label=Refresh]").click();
  for (let i = 0; i < 4; i++) await settle(straight.window);
  assert.deepEqual(paths(straight.view), ["2b.rs"]);
  // So are those since a review, which is nothing where there was none.
  const since = { ...committed({ viewerLatestReview: { commit: { oid: FIRST } } }), [`/api/pull/o/r/7/range?from=${FIRST}&to=${THIRD}`]: { files: [file("new.rs")], diverged: false } };
  const review = await page("/pr/o/r/7?since=review", since);
  await settle(review.window);
  assert.deepEqual([paths(review.view), review.view.querySelector(".range select").value], [["new.rs"], "since"]);
  const none = await page("/pr/o/r/7?since=review", committed());
  await settle(none.window);
  assert.deepEqual([paths(none.view), none.view.querySelector(".range select").value], [["a.rs"], ""]);
  // What is no name of a commit is not asked for.
  const odd = await page("/pr/o/r/7?commit=../../x", committed());
  await settle(odd.window);
  assert.deepEqual([paths(odd.view), odd.asked.some((a) => a.includes("range"))], [["a.rs"], false]);

  // One a push took away can still be read, and says so.
  const old = "d".repeat(40);
  const gone = await page(`/pr/o/r/7?commit=${old}`, { ...committed(), [`/api/pull/o/r/7/range?to=${old}`]: { files: [file("old.rs")], commit: { sha: old, message: "Before the push", body: "", author: "ann", date: when } } });
  await settle(gone.window);
  assert.deepEqual(paths(gone.view), ["old.rs"]);
  assert.match(gone.view.querySelector(".one").textContent, /Before the push.*This commit is not one of the pull request's any more\./s);
  assert.deepEqual([gone.view.querySelector(".range select").selectedOptions[0].textContent, gone.view.querySelectorAll(".one .buttons button:disabled").length], ["ddddddd Before the push", 2]);
  // One that can not be read says why where its files would be.
  const failed = await page(`/pr/o/r/7?commit=${old}`, { ...committed(), [`/api/pull/o/r/7/range?to=${old}`]: [404, { error: "no such commit" }] });
  await settle(failed.window);
  assert.match(failed.view.querySelector(".columns").textContent, /no such commit/);
  assert.equal(failed.view.querySelector(".one h2").textContent, "ddddddd");
});

test("the start of a commit is gone to again once its files are in, unless the reader moved on", async () => {
  for (const [moved, times] of [[0, 2], [500, 1]]) {
    let read;
    const given = committed();
    const answer = given[`/api/pull/o/r/7/range?to=${SECOND}`];
    given[`/api/pull/o/r/7/range?to=${SECOND}`] = new Promise((r) => { read = r; });
    const { view, window, scrolled } = await page("/pr/o/r/7", given);
    await settle(window);
    // jsdom lays nothing out: it is this far down the page.
    view.querySelector(".range").getBoundingClientRect = () => ({ top: 900 - window.scrollY });
    listOf(view).querySelectorAll("a.row")[1].click();
    await settle(window);
    assert.equal(view.querySelector(".one h2").textContent, "Read the list", "said before the files are here");
    Object.defineProperty(window, "scrollY", { value: moved });
    read(answer);
    await settle(window);
    await settle(window);
    assert.deepEqual(paths(view), ["2b.rs"]);
    assert.equal(scrolled.filter((to) => to === view.querySelector(".range")).length, times);
  }
});

test("commits GitHub does not list, and a list that can not be read, lead there", async () => {
  const many = await page("/pr/o/r/7", committed({ commits: { totalCount: 443, nodes: [] } }));
  await settle(many.window);
  const list = listOf(many.view);
  assert.equal(list.querySelector("summary").textContent, "Commits (443)");
  assert.match(list.textContent, /GitHub gives 3 of them here\. All 443 are on GitHub$/);
  assert.equal(list.querySelector("p a").href, "https://github.com/o/r/pull/7/commits");
  // Where one stands among them all is not known then.
  list.querySelectorAll("a.row")[1].click();
  await settle(many.window);
  assert.doesNotMatch(many.view.querySelector(".one .facts").textContent, / of /);

  const given = { ...committed(), "/api/pull/o/r/7/commits": [502, { error: "GitHub said 502" }] };
  const { view, window } = await page("/pr/o/r/7", given);
  await settle(window);
  assert.match(listOf(view).textContent, /GitHub said 502.*Open on GitHub/);
  assert.deepEqual(paths(view), ["a.rs"], "the rest is read all the same");
  given["/api/pull/o/r/7/commits"] = COMMITS;
  button(listOf(view), "Try again").click();
  await settle(window);
  assert.equal(listOf(view).querySelectorAll("a.row").length, 3);

  // A commit made from the page is among them once the page knows of it.
  const next = committed({ id: "P1", viewerCanUpdate: true, commits: { totalCount: 4, nodes: [] } }, [{ sha: "4".repeat(40), message: "Fourth", author: "me", date: when }, ...COMMITS]);
  const grown = { ...committed({ id: "P1", viewerCanUpdate: true }), "/api/pull/o/r/7/act": { isDraft: true } };
  const shown = await page("/pr/o/r/7", grown);
  await settle(shown.window);
  Object.assign(grown, next);
  button(shown.view.querySelector("#merge"), "Convert to draft").click();
  for (let i = 0; i < 4; i++) await settle(shown.window);
  assert.equal(listOf(shown.view).querySelectorAll("a.row").length, 4);
  assert.equal(shown.view.querySelector(".commits.many"), null);
  assert.ok(button(shown.view.querySelector("header"), "4 commits"));
});

test("a pull request's header leads to its files, and its branches end lines after a part", async () => {
  const p = pull({ headRefName: "bot/go_modules/x-1.2", changedFiles: 1 });
  const { view, scrolled } = await page("/pr/o/r/7", answers(p, [file("a.rs")]));
  const header = view.querySelector("header");
  assert.match(header.querySelector(".facts").innerHTML, />bot\/<wbr>go_<wbr>modules\/<wbr>x-<wbr>1\.<wbr>2<\/a> -&gt; main</);
  const files = view.querySelector("details.files");
  assert.equal(files.open, false);
  button(header, "1 file").click();
  assert.deepEqual([files.open, scrolled.at(-1) === files], [true, true]);
});

test("many commits scroll in their list, which opens at the one shown", async () => {
  const commits = Array.from({ length: 12 }, (_, i) => ({ sha: i.toString(16).repeat(40), message: `Change ${i}`, author: "ann", date: when }));
  const given = { ...committed({ commits: { totalCount: 12, nodes: [] } }, commits), [`/api/pull/o/r/7/range?to=${commits[9].sha}`]: { files: [file("nine.rs")], commit: { ...commits[9], body: "" } } };
  const { view, window } = await page(`/pr/o/r/7?commit=${commits[9].sha}`, given);
  await settle(window);
  const list = view.querySelector(".commits.many");
  Object.defineProperty(list.querySelectorAll("a.row")[9], "offsetTop", { value: 700 });
  button(view.querySelector("header"), "12 commits").click();
  await settle(window);
  await settle(window);
  assert.equal(list.scrollTop, 640);
});

test("merging says how many commits it is of, by the way it is done", async () => {
  const repository = { mergeCommitAllowed: true, squashMergeAllowed: true, rebaseMergeAllowed: true, viewerPermission: "WRITE" };
  const of = async (n, extra = {}, rules = {}) => {
    const p = pull({ id: "P1", headRefOid: COMMIT, mergeStateStatus: "CLEAN", commits: { totalCount: n, nodes: [] }, ...extra, repository: { ...repository, ...rules } });
    return (await page("/pr/o/r/7", answers(p, [file("a.rs")]))).view;
  };
  /** What the button and the question say with each way to merge. */
  const says = (view) => ["MERGE", "SQUASH", "REBASE"].map((method) => {
    const merge = view.querySelector("#merge");
    const how = merge.querySelector("select");
    how.value = method;
    how.dispatchEvent(new (view.ownerDocument.defaultView.Event)("change"));
    const go = merge.querySelector(".lead > button");
    const label = go.textContent;
    go.click();
    const asked = merge.querySelector(".sure > span").textContent;
    button(merge, "Cancel").click();
    return [label, asked];
  });
  const three = await of(3);
  assert.deepEqual(says(three), [
    ["Merge 3 commits", "Merge 3 commits into main?"],
    ["Squash 3 commits and merge", "Squash 3 commits into main?"],
    ["Rebase 3 commits and merge", "Rebase 3 commits onto main?"],
  ]);
  assert.equal(three.querySelector("#review h2").textContent, "Your review of 3 commits");
  const one = await of(1);
  assert.deepEqual(says(one), [
    ["Merge 1 commit", "Merge 1 commit into main?"],
    ["Squash 1 commit and merge", "Squash 1 commit into main?"],
    ["Rebase 1 commit and merge", "Rebase 1 commit onto main?"],
  ]);
  assert.equal(one.querySelector("#review h2").textContent, "Your review of 1 commit");
  // An admin merging past the rules is told so as well.
  assert.deepEqual(says(await of(3, { mergeStateStatus: "BLOCKED" }, { viewerPermission: "ADMIN" })).map(([label]) => label),
    ["Merge 3 commits anyway", "Squash 3 commits anyway", "Rebase 3 commits anyway"]);
  // Into a queue, which has its own way to merge.
  assert.ok(button(await of(3, { isMergeQueueEnabled: true }), "Add 3 commits to the merge queue"));
  // A stack is of the commits of each merged with it.
  const layers = (more) => ({ ...STACK, layers: [layer(5, { state: "MERGED", commits: 9 }), layer(6, { commits: 2, ...more }), layer(7, { commits: 3 }), layer(8, { commits: 4 })] });
  const asks = ({ merge }, label) => {
    button(merge, label).click();
    return merge.querySelector(".sure > span").textContent;
  };
  assert.equal(asks(await stacked(layers()), "Merge 2 pull requests"), "Merge 5 commits of #6, #7 into main (squash)?");
  assert.equal(asks(await stacked(layers({ commits: undefined })), "Merge 2 pull requests"), "Merge #6, #7 into main (squash)?");
  assert.equal(asks(await stacked(layers(), { isMergeQueueEnabled: true }), "Queue 2 pull requests"), "Add 5 commits of #6, #7 to the merge queue of main?");
  const lowest = { ...STACK, layers: [layer(7, { commits: 3 }), layer(8)] };
  const counted = { commits: { totalCount: 3, nodes: [] } };
  assert.equal(asks(await stacked(lowest, counted), "Squash 3 commits and merge"), "Squash 3 commits into main?");
  assert.equal(asks(await stacked(lowest, { ...counted, isMergeQueueEnabled: true }), "Queue 3 commits to merge"), "Add 3 commits to the merge queue of main?");
});

test("the changes since a review are only read when all changes could not be, and lead to the threads elsewhere", async () => {
  const given = since("@@ -40,1 +40,1 @@\n-x\n+y");
  const all = given["/api/pull/o/r/7/files?page=1"];
  given["/api/pull/o/r/7/files?page=1"] = [502, { error: "GitHub said 502" }];
  const shown = await page("/pr/o/r/7", given);
  const { view, window } = shown;
  await settle(window);
  await pickRange(shown, "since");
  assert.equal(view.querySelectorAll(".file").length, 2);
  assert.equal(view.querySelector(".file button.n"), null);
  const progress = view.querySelector(".columns [role=status].pad");
  assert.match(progress.textContent, /^No comments can be written here, as the pull request's files could not be read\. Try again Open on GitHub$/);
  given["/api/pull/o/r/7/files?page=1"] = all;
  button(progress, "Try again").click();
  await settle(window);
  assert.equal(progress.isConnected, false);
  assert.ok(offers(view.querySelector(".file")).includes("Comment on file"));

  // None of the open threads on lines is here: the button to them shows all changes.
  const nodes = [thread({ id: "T3", line: 30 })];
  const elsewhere = since(undefined, { reviewThreads: { totalCount: 1, nodes } });
  const other = await page("/pr/o/r/7", elsewhere);
  await settle(other.window);
  await pickRange(other, "since");
  button(other.view.querySelector(".glance"), "1 open thread in all changes").click();
  await settle(other.window);
  assert.equal(other.view.querySelector(".range select").value, "");
  assert.equal(other.scrolled.at(-1), other.view.querySelector("details.thread"));
});

test("the newest commit's changes take comments until a newer one is pushed", async () => {
  const given = since();
  const c2 = "c2".padEnd(40, "0");
  const head = "/api/pull/o/r/7/head";
  given["/api/pull/o/r/7/commits"] = [{ sha: COMMIT, message: "third" }, { sha: c2, message: "second" }, { sha: "c1", message: "first" }];
  for (const sha of [COMMIT, c2]) given[`/api/pull/o/r/7/range?to=${sha}`] = { files: [file("a.rs", { patch: SINCE })] };
  given[head] = { headRefOid: COMMIT, state: "OPEN" };
  given["/api/pull/o/r/7/file"] = said("<p>whole</p>", { id: "PRRC_9" });
  const shown = await page("/pr/o/r/7", given);
  const { view, window, sent } = shown;
  await settle(window);
  await pickRange(shown, c2);
  assert.equal(view.querySelector(".file button.n"), null, "an older commit's are only read");
  await pickRange(shown, COMMIT);
  const a = view.querySelector(".file");
  const numbers = () => [...a.querySelectorAll("button.n")];
  assert.deepEqual(numbers().map((b) => b.textContent), ["1", "2", "3", "4", "8", "9", "10"]);
  assert.ok(button(a, "Commit suggestion"));
  const open = async (n, label, text) => {
    numbers()[n].click();
    const box = boxIn(a);
    box.querySelector("textarea").value = text;
    box.querySelector("textarea").dispatchEvent(new window.Event("input"));
    button(box, label).click();
    await settle(window);
    return box;
  };
  await open(1, "Comment", "in time");
  assert.deepEqual(sent.at(-1).body, { body: "in time", path: "a.rs", line: 2, side: "RIGHT", commit: COMMIT });

  // Pushed to since: what is sent is held back, with its text, and nothing more is taken.
  given[head] = { headRefOid: "d".repeat(40), state: "OPEN" };
  const count = sent.length;
  const late = await open(5, "Comment", "too late");
  assert.match(late.textContent, /New commits were pushed, so this was not sent\. Reload to comment: what you wrote is kept\./);
  assert.equal(late.querySelector("textarea").value, "too late");
  assert.match(window.localStorage.getItem("writing:o/r/7"), /too late/);
  button(late, "Add to review").click();
  onFile(a, "Comment on file");
  const whole = [...a.querySelectorAll(".thread")].find((t) => t.querySelector("textarea")?.placeholder === "Comment on the file");
  whole.querySelector("textarea").value = "whole";
  button(whole, "Comment").click();
  await settle(window);
  assert.match(whole.textContent, /this was not sent/);
  assert.equal(sent.length, count);
  assert.equal(window.localStorage.getItem("pending:o/r/7"), null);
  const why = () => a.querySelector(".gap.note")?.textContent;
  numbers()[0].click();
  assert.equal(why(), "New commits were pushed, so this takes no comments. Reload to comment.");
  numbers()[0].closest(".ln").querySelector(".c").dispatchEvent(new window.Event("click", { bubbles: true }));
  assert.equal(why(), undefined, "tapped again, gone");
  assert.equal(a.querySelector(".picked"), null);
  assert.equal(view.querySelector(".banner").hidden, false);
  // A head that could not be asked for is no reason to send it.
  const lost = await page("/pr/o/r/7", { ...given, [head]: [502, { error: "GitHub said 502" }] });
  await settle(lost.window);
  await pickRange(lost, COMMIT);
  lost.view.querySelector(".file button.n").click();
  const box = boxIn(lost.view);
  box.querySelector("textarea").value = "x";
  button(box, "Comment").click();
  await settle(lost.window);
  assert.match(box.textContent, /GitHub said 502/);
  assert.equal(lost.sent.length, 0);
});

test("threads that wait for the reader are gone to first", async () => {
  const by = (...logins) => ({ comments: { totalCount: logins.length, nodes: logins.map((login) => said(`<p>by ${login}</p>`, { author: { login } })) } });
  const nodes = [thread({ id: "T1", line: 1, ...by("bo") }), thread({ id: "T2", line: 2, ...by("Me", "bo") }), thread({ id: "T3", line: 3, ...by("bo", "me") }),
    thread({ id: "T4", line: 21, ...by("me", "ann") }), thread({ id: "T5", line: 21, isResolved: true, ...by("me", "bo") })];
  const given = { ...answers(pull({ id: "P1", headRefOid: COMMIT, reviewThreads: { totalCount: 5, nodes } }), [file("a.rs")]), "/api/who": { login: "me" } };
  given["/api/thread/T2/reply"] = said("<p>done</p>", { author: { login: "me" } });
  const { view, bar, window, scrolled } = await page("/pr/o/r/7", given);
  const boxes = [...view.querySelectorAll("details.thread")];
  const glance = (of = view) => [...of.querySelectorAll(".glance button")].map((b) => b.textContent).find((t) => /thread/.test(t));
  const next = () => [...bar.querySelectorAll("button")].find((b) => /^Next .*thread/.test(b.getAttribute("aria-label")));
  assert.equal(glance(), "4 open threads, 2 for you");
  assert.deepEqual([next().textContent, next().getAttribute("aria-label")], ["For you 2", "Next thread that waits for you (2)"]);
  next().click();
  assert.deepEqual([scrolled.at(-1), next().textContent], [boxes[1], "For you 1"]);
  next().click();
  // Each was gone to: now it goes through all.
  assert.deepEqual([scrolled.at(-1), next().textContent], [boxes[3], "Threads 4"]);
  next().click();
  assert.equal(scrolled.at(-1), boxes[0]);
  // One replied to waits no more.
  boxes[1].querySelector(".compose textarea").value = "done";
  button(boxes[1], "Reply").click();
  await settle(window);
  assert.equal(glance(), "4 open threads, 1 for you");

  // On the reader's own pull request all that others said last do, and back it goes through all.
  given["/api/pull/o/r/7"] = pull({ id: "P1", viewerDidAuthor: true, reviewThreads: { totalCount: 2, nodes: [nodes[0], nodes[3]] } });
  const own = await page("/pr/o/r/7", given);
  assert.equal(glance(own.view), "2 open threads for you");
  button(own.bar, "Previous open thread").click();
  assert.equal(button(own.bar, "For you 1")?.textContent, "For you 1");
});

test("a thread gone to waits again for another comment, not because the page is read again", async () => {
  const by = (login, id) => said(`<p>by ${login}</p>`, { id, author: { login } });
  const of = (...second) => pull({ id: "P1", headRefOid: COMMIT, reviewThreads: { totalCount: 2, nodes: [
    thread({ id: "T1", line: 1, comments: { totalCount: 2, nodes: [by("me", "C1"), by("bo", "C2")] } }),
    thread({ id: "T2", line: 2, comments: { totalCount: 2 + second.length, nodes: [by("me", "C3"), by("bo", "C4"), ...second] } }),
  ] } });
  const given = { ...answers(of(), [file("a.rs")]), "/api/who": { login: "me" } };
  const { view, bar, top, window, scrolled } = await page("/pr/o/r/7", given);
  const next = () => bar.querySelector(".ways button:last-child");
  const again = async (now) => {
    for (const [url, answer] of Object.entries(answers(now, [file("a.rs")]))) if (url.startsWith("/api/pull/o/r/7")) given[url] = answer;
    button(top, "Refresh").click();
    await settle(window);
  };
  next().click();
  assert.equal(next().textContent, "For you 1");
  await again(of());
  assert.equal(next().textContent, "For you 1");
  next().click();
  assert.deepEqual([scrolled.at(-1), next().textContent], [view.querySelectorAll("details.thread")[1], "Threads 2"]);
  await again(of(by("bo", "C5")));
  assert.equal(next().textContent, "For you 1");
  next().click();
  assert.equal(scrolled.at(-1), view.querySelectorAll("details.thread")[1]);
});

test("the reader's outdated threads are over the changes since their review", async () => {
  const by = (login, html, extra = {}) => said(html, { author: { login }, ...extra });
  const old = (id, comments, extra = {}) => thread({ id, line: null, isOutdated: true, hunk: { nodes: [{ diffHunk: "@@ -1,2 +1,2 @@\n a\n+b" }] },
    comments: { totalCount: comments.length, nodes: comments }, ...extra });
  const nodes = [old("T1", [by("Me", "<p>settled</p>")], { isResolved: true, path: "gone/x.rs" }), old("T2", [by("bo", "<p>not mine</p>")]),
    old("T3", [by("bo", "<p>asked</p>"), by("me", "<p>and me</p>")], { path: "gone/x.rs" }), old("T4", [by("me", "<p>rename <code>it</code></p>", { id: "PRRC_4", viewerCanDelete: true })]),
    old("T5", [by("me", "<p>file</p>")], { subjectType: "FILE" }), thread({ id: "T6", line: 9 }), thread({ id: "T7", line: 30 })];
  const given = { ...since(undefined, { reviewThreads: { totalCount: nodes.length, nodes } }), "/api/who": { login: "me" } };
  given["/api/thread/T3/reply"] = by("me", "<p>fixed</p>", { id: "PRRC_8" });
  given["/api/thread/T3/resolve"] = { isResolved: true };
  given["/api/comment/PRRC_4/delete"] = { deleted: true };
  const shown = await page("/pr/o/r/7", given);
  const { view, window, bar, sent, scrolled } = shown;
  await settle(window);
  const glance = () => [...view.querySelectorAll(".glance button")].map((b) => b.textContent).find((t) => /thread/.test(t));
  assert.equal(view.querySelector(".own"), null, "not over all changes");
  assert.equal(glance(), "2 open threads");
  await pickRange(shown, "since");
  const own = view.querySelector(".own");
  assert.equal(own.nextElementSibling.className, "file");
  const title = () => own.querySelector("summary").textContent;
  assert.equal(title(), "Your outdated threads (3 open)");
  const boxes = [...own.querySelectorAll("details.thread")];
  assert.deepEqual(boxes.map((b) => [...b.querySelector("summary").children].map((c) => c.textContent)),
    [["gone/x.rs", "open, 2 comments", "asked"], ["a.rs", "open", "rename it"], ["a.rs", "file, open", "file"], ["gone/x.rs", "resolved", "settled"]]);
  assert.deepEqual([own.open, ...boxes.map((b) => b.open)], [true, false, false, false, false]);

  // Both buttons count and go through them, then those on the lines shown.
  assert.deepEqual([glance(), Boolean(button(bar, "Threads 4"))], ["4 open threads", true]);
  own.open = false;
  button(view, "4 open threads").click();
  assert.deepEqual([scrolled.at(-1) === boxes[0], own.open, boxes[0].open], [true, true, true]);
  button(bar, "Threads 4").click();
  assert.equal(scrolled.at(-1), boxes[1]);
  button(bar, "Threads 4").click();
  button(bar, "Threads 4").click();
  assert.equal(scrolled.at(-1).closest(".file") !== null, true);

  const reply = boxes[0].querySelector(".compose textarea");
  reply.value = "fixed";
  reply.dispatchEvent(new window.Event("input"));
  button(boxes[0], "Reply and resolve").click();
  await settle(window);
  assert.deepEqual(sent.slice(-2).map((s) => s.url), ["/api/thread/T3/reply", "/api/thread/T3/resolve"]);
  assert.deepEqual([title(), glance(), Boolean(button(bar, "Threads 3"))], ["Your outdated threads (2 open)", "3 open threads", true]);
  // The last comment of one takes it along.
  button(boxes[1], "Delete").click();
  button(boxes[1].querySelector(".sure"), "Delete").click();
  await settle(window);
  assert.deepEqual([title(), glance(), boxes[1].isConnected], ["Your outdated threads (1 open)", "2 open threads", false]);
  await pickRange(shown, "");
  assert.deepEqual([view.querySelector(".own"), glance()], [null, "2 open threads"]);
  nodes.find((t) => t.id === "T5").isResolved = true;
  await pickRange(shown, "since");
  assert.equal(view.querySelector(".own").open, false, "all resolved, it is closed");
  // One who wrote none has no such card.
  const other = await page("/pr/o/r/7", { ...given, "/api/who": { login: "cy" } });
  await settle(other.window);
  await pickRange(other, "since");
  assert.equal(other.view.querySelector(".own"), null);
});

test("a review begun on GitHub is sent with what is written here", async () => {
  const mine = (state) => ({ reviews: { totalCount: 1, nodes: [{ id: "PRR_1", createdAt: when, state, bodyHTML: "", author: { login: "me" } }] } });
  const shown = (state) => pull({ id: "P1", headRefOid: COMMIT, ...mine(state), reviewThreads: { totalCount: 0, nodes: [] } });
  const given = answers(shown("PENDING"), [file("a.rs", { patch: "@@ -1 +1 @@\n one" })]);
  given["/api/pull/o/r/7/review"] = { state: "COMMENTED" };
  const { view, sent, asked, window } = await page("/pr/o/r/7", given);
  await settle(window);
  const review = view.querySelector("#review");
  assert.match(review.textContent, /The review you began on GitHub will be sent with it\./);
  // A line's comment can only join it.
  view.querySelector(".file .ln .n").click();
  assert.equal(view.querySelector(".file .thread button.primary").textContent, "Add to review");
  // It has something to say without a text, and is shown as it then is.
  given["/api/pull/o/r/7"] = shown("COMMENTED");
  const before = asked.length;
  button(review, "Comment").click();
  await settle(window);
  assert.deepEqual(sent.at(-1), { url: "/api/pull/o/r/7/review", body: { event: "COMMENT", body: "", commit: COMMIT, comments: [] } });
  assert.ok(asked.slice(before).includes("GET /api/pull/o/r/7/said"), "read again");
  assert.doesNotMatch(view.querySelector("#review").textContent, /you began on GitHub/);
});

test("a review begun on GitHub is discarded, asked about first", async () => {
  const begun = { totalCount: 1, nodes: [{ id: "PRR_1", createdAt: when, state: "PENDING", bodyHTML: "", author: { login: "me" } }] };
  const nodes = [thread({ id: "T1", comments: { totalCount: 2, nodes: [said("<p>hm</p>"), said("<p>so</p>", { id: "PRRC_1", commentState: "PENDING" })] } })];
  const shown = (reviews) => pull({ id: "P1", headRefOid: COMMIT, reviews, reviewThreads: { totalCount: 1, nodes } });
  const given = answers(shown(begun), [file("a.rs")]);
  given["/api/pull/o/r/7/act"] = [502, { error: "GitHub said 502" }];
  const { view, sent, window } = await page("/pr/o/r/7", given);
  await settle(window);
  const review = view.querySelector("#review");
  button(review, "Discard it").click();
  assert.match(review.textContent, /Discard the review you began on GitHub and its 1 comment\?/);
  button(review, "Cancel").click();
  assert.equal(sent.length, 0);
  button(review, "Discard it").click();
  button(review, "Discard").click();
  await settle(window);
  assert.deepEqual(sent.at(-1), { url: "/api/pull/o/r/7/act", body: { action: "discard_review", id: "PRR_1" } });
  assert.match(review.textContent, /GitHub said 502/);
  assert.equal(button(review, "Discard it").disabled, false);
  // Once it is gone the page is read again, without its comments.
  given["/api/pull/o/r/7/act"] = { discarded: true };
  given["/api/pull/o/r/7"] = shown({ totalCount: 0, nodes: [] });
  button(review, "Discard it").click();
  button(review, "Discard").click();
  await settle(window);
  const now = view.querySelector("#review");
  assert.notEqual(now, review);
  assert.equal(button(now, "Discard it").closest("[hidden]") === null, false);
  assert.doesNotMatch(now.textContent, /you began on GitHub/);
});

test("lines are commented on in ranges, with suggestions, or kept for the review", async () => {
  const PATCH3 = "@@ -1,3 +1,3 @@\n one\n two\n-old\n+new\n@@ -9,1 +9,1 @@\n-x\n+y";
  const given = answers(pull({ id: "P1", headRefOid: COMMIT, reviewThreads: { totalCount: 0, nodes: [] } }), [file("a.rs", { patch: PATCH3 })]);
  given["/api/pull/o/r/7/line"] = said("<p>here</p>");
  given["/api/pull/o/r/7/review"] = { state: "COMMENTED" };
  const { view, sent, window } = await page("/pr/o/r/7", given);
  const a = view.querySelector(".file");
  const numbers = () => [...a.querySelectorAll(".ln .n")];
  numbers()[0].click();
  numbers()[3].click();
  const holder = a.querySelector(".thread");
  assert.equal(holder.querySelector("textarea").placeholder, "Comment on lines 1-3");
  assert.equal(holder.previousSibling.textContent, "3+new");
  button(holder, "Suggest a change").click();
  assert.equal(holder.querySelector("textarea").value, "```suggestion\none\ntwo\nnew\n```");
  numbers()[5].click();
  assert.equal(a.querySelectorAll(".thread").length, 2, "what is suggested is kept, as what is typed is");
  button(holder, "Cancel").click();
  button(holder, "Discard").click();
  assert.equal(a.querySelectorAll(".thread").length, 1, "another hunk starts again");
  assert.equal(a.querySelector(".thread textarea").placeholder, "Comment on line 9");
  numbers()[2].click();
  const left = a.querySelector(".thread");
  assert.equal(button(left, "Suggest a change"), undefined, "only of the head's lines");
  left.querySelector("textarea").value = "gone";
  button(left, "Add to review").click();
  await settle(window);
  assert.match(a.textContent, /Pending on line 3, sent with your review\s*gone/);
  numbers()[4].click();
  button(a.querySelector(".pending"), "Remove").click();
  assert.equal(a.querySelector(".pending"), null);
  button(a.querySelector(".thread"), "Cancel").click();
  a.querySelector(".ln.del .n").click();
  a.querySelector(".thread textarea").value = "gone";
  // The usual action leads: a comment, or with a review under way, adding to it.
  const leads = (box) => [...box.querySelectorAll("button.primary")].map((b) => b.textContent);
  assert.deepEqual(leads(a.querySelector(".thread")), ["Comment"]);
  button(a.querySelector(".thread"), "Add to review").click();
  await settle(window);
  const review = view.querySelector("#review");
  assert.deepEqual(leads(review), ["Approve"]);
  assert.match(review.textContent, /1 pending comment will be sent with it/);
  const [{ id, ...waits }] = JSON.parse(window.localStorage.getItem("pending:o/r/7"));
  assert.ok(id);
  assert.deepEqual(waits, { path: "a.rs", side: "LEFT", body: "gone", text: "old", line: 3, commit: COMMIT });

  numbers()[0].click();
  numbers()[1].click();
  const range = a.querySelector(".thread:not(.pending)");
  assert.deepEqual(leads(range), ["Add to review"]);
  range.querySelector("textarea").value = "both";
  button(range, "Comment").click();
  await settle(window);
  assert.deepEqual(sent.at(-1).body, { body: "both", path: "a.rs", line: 2, start_line: 1, side: "RIGHT", commit: COMMIT });
  assert.match(a.textContent, /lines 1-2, open/);

  // Another tab on the same pull request edits it and adds one: both are counted here.
  const other = (all) => {
    window.localStorage.setItem("pending:o/r/7", JSON.stringify(all));
    window.dispatchEvent(new window.StorageEvent("storage", { key: "pending:o/r/7" }));
  };
  other([{ id, ...waits, body: "edited" }, { ...waits, id: "2", line: 1, side: "RIGHT", body: "more" }]);
  assert.equal(a.querySelector(".pending .draft").textContent, "edited");
  assert.match(review.textContent, /2 pending comments will be sent with it/);
  // Sent there, they are not sent again from here.
  other([]);
  assert.equal(a.querySelector(".pending"), null);
  assert.equal(review.querySelector(".wait").hidden, true);
  other([{ id, ...waits }]);

  // A reload keeps it, and the review sends it.
  const again = await page("/pr/o/r/7", given, (w) => w.localStorage.setItem("pending:o/r/7", window.localStorage.getItem("pending:o/r/7")));
  const kept = again.view.querySelector(".pending");
  assert.equal(kept.previousSibling.textContent, "3-old");
  const before = again.asked.length;
  button(again.view.querySelector("#review"), "Comment").click();
  await settle(again.window);
  assert.deepEqual(again.sent.at(-1).body, { event: "COMMENT", body: "", commit: COMMIT, comments: [{ path: "a.rs", line: 3, side: "LEFT", body: "gone" }] });
  assert.equal(again.window.localStorage.getItem("pending:o/r/7"), "[]");
  assert.ok(again.asked.slice(before).includes("GET /api/pull/o/r/7"), "read again");
  assert.equal(again.view.querySelector(".pending"), null);

  // One added while the review is being sent is not dropped with those sent.
  const during = await page("/pr/o/r/7", given, (w) => w.localStorage.setItem("pending:o/r/7", JSON.stringify([waits])));
  during.view.querySelector(".ln.add .n").click();
  const late = [...during.view.querySelectorAll(".file .thread")].find((t) => button(t, "Add to review"));
  late.querySelector("textarea").value = "late";
  button(during.view.querySelector("#review"), "Comment").click();
  button(late, "Add to review").click();
  await settle(during.window);
  assert.equal(during.sent.at(-1).body.comments.length, 1);
  assert.deepEqual(JSON.parse(during.window.localStorage.getItem("pending:o/r/7")).map((d) => d.body), ["late"]);

  const broken = await page("/pr/o/r/7", given, (w) => w.localStorage.setItem("pending:o/r/7", "{"));
  assert.equal(broken.view.querySelector(".pending"), null);
});

test("a reply goes with resolving its thread, marking all files says how far it is, and signing in comes back to a comment", async () => {
  const given = answers(pull({ id: "P1", headRefOid: COMMIT, reviewThreads: { totalCount: 1, nodes: [thread({ id: "T1" })] } }), [file("a.rs"), file("b.rs")]);
  given["/api/thread/T1/reply"] = said("<p>done</p>", { id: "PRRC_10" });
  given["/api/thread/T1/resolve"] = { isResolved: true };
  given["/api/viewed"] = { viewed: true };
  const { view, window, sent } = await page("/pr/o/r/7", given);
  await settle(window);
  const box = view.querySelector("details.thread");
  const text = box.querySelector(".compose textarea");
  const write = (value) => {
    text.value = value;
    text.dispatchEvent(new window.Event("input"));
  };
  assert.ok(button(box, "Resolve"));
  write("done");
  button(box, "Reply and resolve").click();
  await settle(window);
  assert.deepEqual(sent.slice(-2).map(({ url, body }) => [url, body]),
    [["/api/thread/T1/reply", { body: "done" }], ["/api/thread/T1/resolve", { resolved: true }]]);
  assert.deepEqual([text.value, box.open, Boolean(button(box, "Unresolve"))], ["", false, true]);
  // One that was not sent does not resolve it.
  write("again");
  delete given["/api/thread/T1/reply"];
  const count = sent.length;
  button(box, "Reply and unresolve").click();
  await settle(window);
  assert.deepEqual([sent.length, text.value], [count + 1, "again"]);

  const files = view.querySelector(".files");
  given["/api/viewed/all"] = { marked: ["a.rs", "b.rs"], error: null };
  button(files, "Mark all viewed").click();
  await settle(window);
  assert.equal(files.querySelector("[role=status]").textContent, "2 files marked viewed.");
  assert.match(files.querySelector("summary").textContent, /2 viewed/);

  const out = await page("/pr/o/r/7#discussion_r12", { "/api/pull/o/r/7": [401, { error: "signed out" }] });
  assert.equal(out.view.querySelector("a.button").getAttribute("href"), "/login?next=%2Fpr%2Fo%2Fr%2F7%23discussion_r12");
});

test("what was done to the files stays when another range was shown between", async () => {
  const c2 = "c2".padEnd(40, "0");
  const suggests = (id, line) => thread({ id, line, comments: { totalCount: 1, nodes: [
    said("<p>use this</p>", { id: `PRRC_${id}`, body: "```suggestion\nx\n```", viewerCanUpdate: true, viewerCanDelete: true })] } });
  const nodes = [suggests("T1", 2), suggests("T2", 3)];
  const given = answers(pull({ id: "P1", headRefOid: COMMIT, reviewThreads: { totalCount: 2, nodes } }), [file("a.rs"), file("b.rs")]);
  given["/api/pull/o/r/7/commits"] = [{ sha: c2, message: "second" }];
  given[`/api/pull/o/r/7/range?to=${c2}`] = [502, { error: "GitHub said 502" }];
  given["/api/pull/o/r/7/file"] = said("<p>posted</p>", { id: "PRRC_9" });
  given["/api/pull/o/r/7/threads"] = [{ id: "T9", comment: "PRRC_9" }];
  given["/api/thread/T1/reply"] = said("<p>replied</p>", { id: "PRRC_10" });
  given["/api/comment/PRRC_T1/edit"] = { bodyHTML: "<p>edited</p>" };
  given["/api/comment/PRRC_T2/delete"] = { deleted: true };
  given["/api/viewed"] = { viewed: true };
  given["/api/pull/o/r/7/suggestions"] = { commit: "d".repeat(40) };
  const { view, window, bar } = await page("/pr/o/r/7", given);
  await settle(window);
  const [a, b] = view.querySelectorAll(".file");
  const [one, two] = a.querySelectorAll("details.thread");
  const press = async (root, label) => {
    button(root, label).click();
    await settle(window);
  };
  await press(b, "Mark viewed");
  onFile(a, "Comment on file");
  a.querySelector(".thread textarea").value = "posted";
  await press(a.querySelector(".thread"), "Comment");
  one.querySelector(".compose textarea").value = "replied";
  await press(one, "Reply");
  await press(one, "Edit");
  one.querySelector(".said textarea").value = "edited\n```suggestion\ny\n```";
  await press(one, "Save");
  await press(one, "Add to batch");
  assert.equal(button(bar, "Threads 3").disabled, false);
  // The last comment of a thread takes it along.
  await press(two, "Delete");
  await press(two.querySelector(".sure"), "Delete");
  assert.equal(two.isConnected, false);
  assert.ok(button(bar, "Threads 2"));

  // A range that can not be read says so, and is tried again.
  const select = view.querySelector(".range select");
  const pick = async (value) => {
    select.value = value;
    select.dispatchEvent(new window.Event("change"));
    await settle(window);
  };
  await pick(c2);
  const progress = view.querySelector(".columns [role=status].pad");
  assert.match(progress.textContent, /^GitHub said 502 Try again Open on GitHub$/);
  given[`/api/pull/o/r/7/range?to=${c2}`] = { files: [file("c.rs")] };
  await press(progress, "Try again");
  assert.match(view.querySelector(".file").textContent, /^c\.rs/);
  await pick("");
  const [again, other] = view.querySelectorAll(".file");
  assert.equal(other.querySelector("button").getAttribute("aria-expanded"), "false");
  assert.equal(button(other, "Viewed").getAttribute("aria-pressed"), "true");
  const threads = [...again.querySelectorAll("details.thread")];
  assert.deepEqual(threads.map((t) => [...t.querySelectorAll(".text")].map((c) => c.textContent)), [["posted"], ["edited", "replied"]]);
  assert.ok(button(bar, "Threads 2"));
  // The batch is of the same comments, and one committed is not offered again.
  assert.match(view.querySelector(".batch").textContent, /1 suggestion to commit/);
  assert.ok(button(threads[1], "Remove from batch"));
  await press(view.querySelector(".batch"), "Commit as one");
  await press(view.querySelector(".batch"), "Commit");
  assert.ok(button(threads[1], "Committed"));
  await pick(c2);
  await pick("");
  assert.ok(button(view.querySelectorAll(".file details.thread")[1], "Committed"));
});

test("a page read again while something is sent waits for its answer", async () => {
  const [T1, c2] = [thread({ id: "T1" }), "c2".padEnd(40, "0")];
  const given = answers(pull({ id: "P1", headRefOid: COMMIT, reviewThreads: { totalCount: 1, nodes: [T1] } }), [file("a.rs")]);
  given["/api/pull/o/r/7/commits"] = [{ sha: c2, message: "second" }];
  given[`/api/pull/o/r/7/range?to=${c2}`] = { files: [file("c.rs")] };
  given["/api/pull/o/r/7/threads"] = [{ id: "T9", comment: "PRRC_9" }];
  const { view, window, top, asked, sent } = await page("/pr/o/r/7", given);
  const read = () => asked.filter((a) => a === "GET /api/pull/o/r/7").length;
  /** Has the site answer what is sent to `path` once the function given back is called. */
  const holds = (path) => {
    let answer;
    given[path] = new Promise((done) => { answer = done; });
    return async (body) => {
      answer(body);
      await settle(window);
      await settle(window);
    };
  };
  const refresh = async () => {
    top.querySelector("[aria-label=Refresh]").click();
    await settle(window);
  };
  const reply = () => view.querySelector(".file details.thread textarea");
  const replied = holds("/api/thread/T1/reply");
  write(window, reply(), "done");
  button(view.querySelector(".file details.thread"), "Reply").click();
  await refresh();
  await refresh();
  assert.equal(read(), 1);
  await replied(said("<p>done</p>", { id: "PRRC_7" }));
  assert.deepEqual([read(), reply().value, window.localStorage.getItem("writing:o/r/7")], [2, "", null], "read once, with nothing to send again");

  // A review has the page read again itself, which says that it was sent.
  const reviewed = holds("/api/pull/o/r/7/review");
  const number = () => [...view.querySelectorAll(".file button.n")].find((b) => b.textContent === "3");
  number().click();
  write(window, view.querySelector(".file .thread:not(details) textarea"), "pending");
  button(view.querySelector(".file"), "Add to review").click();
  await settle(window);
  button(view.querySelector("#review"), "Approve").click();
  await refresh();
  await reviewed({ state: "APPROVED" });
  assert.deepEqual([read(), window.localStorage.getItem("pending:o/r/7")], [3, "[]"]);
  assert.match(view.querySelector("#review").textContent, /You approved this\./);

  // So does the box on a line, while other changes are chosen.
  const posted = holds("/api/pull/o/r/7/line");
  number().click();
  write(window, view.querySelector(".file .thread:not(details) textarea"), "about line 3");
  button(view.querySelector(".file"), "Comment").click();
  await settle(window);
  const select = view.querySelector(".range select");
  select.value = c2;
  select.dispatchEvent(new window.Event("change"));
  await settle(window);
  assert.ok(view.querySelector(".file textarea"));
  await posted(said("<p>about line 3</p>", { id: "PRRC_9" }));
  assert.match(view.querySelector(".file").textContent, /^c\.rs/);
  assert.equal(window.localStorage.getItem("writing:o/r/7"), null);

  // One that fails stays, and what another tab wrote meanwhile does too.
  const failed = holds("/api/pull/o/r/7/comment");
  const box = view.querySelector("#review textarea");
  write(window, box, "first");
  button(view.querySelector("#review"), "Comment").click();
  await settle(window);
  window.localStorage.setItem("writing:o/r/7", JSON.stringify({ review: "written in another tab" }));
  window.dispatchEvent(new window.StorageEvent("storage", { key: "writing:o/r/7" }));
  const waits = refresh();
  await new Promise((done) => { setTimeout(done, 1050); });
  await waits;
  assert.match(view.querySelector(".unread").textContent, /^Refreshing once what you sent is answered\.$/);
  await failed(said("<p>first</p>", { id: "IC_9" }));
  assert.equal(view.querySelector(".unread"), null);
  assert.equal(view.querySelector("#review textarea").value, "written in another tab");
  assert.equal(sent.at(-1).body.body, "first");
});

test("a box empties once another tab sent or dropped just what it says", async () => {
  const given = { ...answers(pull({ headRefOid: COMMIT, reviewThreads: { totalCount: 1, nodes: [thread({ id: "T1" })] } }), [file("a.rs")]), "/api/who": { login: "ann" } };
  /** Has another tab keep `now` under `key`, or nothing. */
  const elsewhere = (window, key, now) => {
    if (now) window.localStorage.setItem(key, JSON.stringify(now));
    else window.localStorage.removeItem(key);
    window.dispatchEvent(new window.StorageEvent("storage", { key }));
  };
  const { view, window } = await page("/pr/o/r/7", given);
  const key = "ann/writing:o/r/7";
  const number = (n) => [...view.querySelectorAll(".file button.n")].find((b) => b.textContent === n).click();
  const review = view.querySelector("#review textarea");
  const reply = view.querySelector(".file details.thread textarea");
  // The box is of more lines by the time it goes.
  number("1");
  const line = view.querySelector(".file div.thread textarea");
  for (const box of [review, reply, line]) write(window, box, "done");
  number("3");
  const kept = JSON.parse(window.localStorage.getItem(key));
  assert.deepEqual(Object.keys(kept).sort(), ["a.rs\nRIGHT\n1\n3", "reply T1", "review"]);
  delete kept["reply T1"];
  elsewhere(window, key, kept);
  assert.deepEqual([review, reply, line].map((box) => box.value), ["done", "", "done"]);
  elsewhere(window, key, null);
  assert.deepEqual([review, reply, line].map((box) => box.value), ["", "", ""]);
  // What says something else than was sent there stays.
  write(window, review, "not yet");
  elsewhere(window, key, { review: "not yet done" });
  elsewhere(window, key, null);
  assert.equal(review.value, "not yet");

  // An issue opened in one tab is not opened from the other again.
  const fresh = await page("/issue/o/r/new?labels=bug", given);
  const [title, body] = [fresh.view.querySelector("input"), fresh.view.querySelector("textarea")];
  write(fresh.window, title, "It breaks");
  write(fresh.window, body, "how");
  assert.match(fresh.view.querySelector(".labels").textContent, /bug/);
  elsewhere(fresh.window, "ann/writing:issue/o/r/new", null);
  assert.deepEqual([title.value, body.value, fresh.view.querySelector(".labels").hidden], ["", "", true]);
});

test("what was sent as the page was left says so when it is opened again, or is gone when it is there", async () => {
  const key = "ann/writing:o/r/7";
  const unknown = "This was sent, and no answer came: it may have gone through. Look before you send it again.";
  const its = (nodes) => ({ totalCount: nodes.length, nodes });
  const mine = (body, extra = {}) => said(`<p>${body}</p>`, { body, createdAt: new Date().toISOString(), ...extra });
  const asIs = { headRefOid: COMMIT, comments: its([]), reviews: its([]), reviewThreads: its([thread({ id: "T1" })]) };
  const never = new Promise(() => {});
  const given = (extra = {}) => ({ ...answers(pull({ ...asIs, ...extra }), [file("a.rs")]), "/api/who": { login: "ann" },
    "/api/pull/o/r/7/comment": never, "/api/pull/o/r/7/line": never, "/api/pull/o/r/7/file": never, "/api/pull/o/r/7/review": never, "/api/thread/T1/reply": never });
  /** What the browser keeps of the page of `window`, for another. */
  const keeps = (window) => (w) => { for (const name of [key, "ann/pending:o/r/7"]) if (window.localStorage.getItem(name)) w.localStorage.setItem(name, window.localStorage.getItem(name)); };
  const boxes = (view) => [view.querySelector("#review textarea"), view.querySelector(".file details.thread textarea"), ...view.querySelectorAll(".file div.thread textarea")];
  const under = (box) => box.closest(".compose").querySelector("[role=status]").textContent;

  const first = await page("/pr/o/r/7", given());
  const number = (view, n) => [...view.querySelectorAll(".file button.n")].find((b) => b.textContent === n);
  number(first.view, "3").click();
  button(first.view.querySelector(".file"), "Comment on file")?.click();
  for (const [box, text] of boxes(first.view).map((box, i) => [box, ["all in all", "done", "here"][i]])) {
    write(first.window, box, text);
    button(box.closest(".compose"), box === boxes(first.view)[1] ? "Reply" : "Comment").click();
  }
  await settle(first.window);
  assert.equal(first.sent.length, 3);
  const kept = JSON.parse(first.window.localStorage.getItem(key));
  assert.deepEqual(Object.values(kept).map((of) => [of.text, Date.now() - of.sent.at < 5000]), [["all in all", true], ["done", true], ["here", true]]);

  // They are not there: each is, with what may have become of it, until it is answered.
  const again = await page("/pr/o/r/7", given(), keeps(first.window));
  assert.deepEqual(boxes(again.view).map((box) => [box.value, under(box)]), [["all in all", unknown], ["done", unknown], ["here", unknown]]);
  const [review] = boxes(again.view);
  write(again.window, review, "all in all, fine");
  assert.ok(JSON.parse(again.window.localStorage.getItem(key)).review.sent, "what was changed since may have gone as it was");
  write(again.window, review, "");
  write(again.window, review, "all in all");
  assert.equal(JSON.parse(again.window.localStorage.getItem(key)).review, "all in all");

  // One that was refused was not sent.
  const refused = await page("/pr/o/r/7", { ...given(), "/api/pull/o/r/7/comment": [502, { error: "GitHub said 500", kind: "failed" }] });
  write(refused.window, boxes(refused.view)[0], "all in all");
  button(refused.view.querySelector("#review"), "Comment").click();
  await settle(refused.window);
  assert.equal(JSON.parse(refused.window.localStorage.getItem(key)).review, "all in all");
  // One that GitHub did not answer the site for may be there.
  const lost = await page("/pr/o/r/7", { ...given(), "/api/pull/o/r/7/comment": [502, { error: "GitHub did not answer. Look.", kind: "unsure" }] });
  write(lost.window, boxes(lost.view)[0], "all in all");
  button(lost.view.querySelector("#review"), "Comment").click();
  await settle(lost.window);
  assert.ok(JSON.parse(lost.window.localStorage.getItem(key)).review.sent);

  // Another's, an older one, or one that says something else is not it.
  const not = [mine("all in all", { author: { login: "bo" } }), mine("all in all", { createdAt: when }), mine("all")];
  const others = await page("/pr/o/r/7", given({ comments: its(not) }), keeps(first.window));
  assert.equal(under(boxes(others.view)[0]), unknown);
  // They are: the boxes are empty.
  const there = await page("/pr/o/r/7", given({ comments: its([mine("all in all")]),
    reviewThreads: its([thread({ id: "T1", comments: its([said("<p>why?</p>"), mine("done")]) }), thread({ id: "T2", line: 3, comments: its([mine("here")]) })]) }), keeps(first.window));
  assert.deepEqual(boxes(there.view).map((box) => [box.value, under(box)]), [["", ""], ["", ""]]);
  assert.equal(there.window.localStorage.getItem(key), null);

  // Lines that are others now say it too.
  const moved = await page("/pr/o/r/7", { ...given(), "/api/pull/o/r/7/files?page=1": [file("a.rs", { patch: PATCH.replace("<script>", "<style>") })] }, keeps(first.window));
  assert.equal(moved.view.querySelector(".file .thread.pending").firstChild.textContent, `Being written on line 3, which changed since. ${unknown}`);
});

test("changes of another commit than the page was read at are not shown", async () => {
  const [old, now] = ["a".repeat(40), "b".repeat(40)];
  const given = { ...answers(pull({ headRefOid: old }), [file("a.rs", { at: now })]), "/api/pull/o/r/7/head": { headRefOid: now, state: "OPEN" } };
  const { window, view } = await page("/pr/o/r/7", given);
  await settle(window);
  assert.equal(view.querySelectorAll(".file").length, 0);
  assert.match(view.textContent, /The branch changed while this was read\./);
  assert.match(view.querySelector("div.banner[role=status]").textContent, /^New commits were pushed\. /);
  // What was behind is read again.
  given["/api/pull/o/r/7/files?page=1"] = [file("a.rs", { at: old })];
  button(view.querySelector(".columns"), "Try again").click();
  await settle(window);
  assert.equal(view.querySelectorAll(".file").length, 1);
});

test("a pull request that is opened into another branch says so", async () => {
  const given = { ...answers(pull({ headRefOid: "c0" }), [file("a.rs")]), "/api/pull/o/r/7/head": { headRefOid: "c0", state: "OPEN", baseRefName: "main" } };
  const { window, view } = await page("/pr/o/r/7", given);
  const seen = async () => {
    window.document.dispatchEvent(new window.Event("visibilitychange"));
    await settle(window);
    return view.querySelector("div.banner[role=status]");
  };
  assert.equal((await seen()).hidden, true);
  given["/api/pull/o/r/7/head"] = { headRefOid: "c0", state: "OPEN", baseRefName: "dev" };
  const banner = await seen();
  assert.equal(banner.hidden, false);
  assert.match(banner.textContent, /^It is opened into dev now\. /);
});

test("text kept for lines is set apart when one between them says something else", async () => {
  const patch = "@@ -1,3 +1,3 @@\n one\n-was\n+two\n three\n@@ -20,1 +20,1 @@\n-x\n+y";
  const shows = async (code, end = 3) => {
    const kept = (window) => window.localStorage.setItem("ann/writing:o/r/7", JSON.stringify({ [`a.rs\nRIGHT\n1\n${end}`]: { text: "why", code } }));
    const { view } = await page("/pr/o/r/7", { ...answers(pull(), [file("a.rs", { patch })]), "/api/who": { login: "ann" } }, kept);
    return view.querySelector(".file .thread.pending")?.firstChild.textContent;
  };
  assert.equal(await shows("one\ntwo\nthree"), undefined);
  assert.equal(await shows("one\n2\nthree"), "Being written on lines 1-3, which changed since");
  assert.equal(await shows(undefined, 20), "Being written on lines 1-20, which changed since", "they are of two hunks now");
});

test("a review sent as the page was left goes with its pending comments once it is there", async () => {
  const [key, pending] = ["ann/writing:o/r/7", "ann/pending:o/r/7"];
  const its = (nodes) => ({ totalCount: nodes.length, nodes });
  const given = (reviews = [], threads = []) => ({ ...answers(pull({ headRefOid: COMMIT, author: { login: "bo" }, reviews: its(reviews), reviewThreads: its(threads) }), [file("a.rs")]),
    "/api/who": { login: "ann" }, "/api/pull/o/r/7/review": new Promise(() => {}) });
  const first = await page("/pr/o/r/7", given());
  [...first.view.querySelectorAll(".file button.n")].find((b) => b.textContent === "3").click();
  write(first.window, first.view.querySelector(".file .thread textarea"), "why?");
  button(first.view.querySelector(".file"), "Add to review").click();
  await settle(first.window);
  // Without a text.
  button(first.view.querySelector("#review"), "Approve").click();
  await settle(first.window);
  const again = async (...now) => {
    const { view, window } = await page("/pr/o/r/7", given(...now), (w) => { for (const name of [key, pending]) w.localStorage.setItem(name, first.window.localStorage.getItem(name)); });
    return [view.querySelector("#review .compose [role=status]").textContent.split(":")[0], JSON.parse(window.localStorage.getItem(pending)).length, Boolean(window.localStorage.getItem(key))];
  };
  const now = new Date().toISOString();
  const review = (state) => said("", { state, submittedAt: now, createdAt: now, body: "" });
  const comment = thread({ id: "T2", line: 3, comments: its([said("<p>why?</p>", { body: "why?", createdAt: now })]) });
  const unknown = ["This was sent, and no answer came", 1, true];
  assert.deepEqual(await again(), unknown);
  assert.deepEqual(await again([review("COMMENTED")], [comment]), unknown, "another of theirs");
  assert.deepEqual(await again([review("APPROVED")]), unknown, "without its comment");
  assert.deepEqual(await again([review("APPROVED")], [comment]), ["", 0, false]);
});

test("an issue or a pull request sent as the page was left is not opened again", async () => {
  const search = `/api/search?${new URLSearchParams({ q: "repo:o/r is:issue author:ann sort:created-desc", issues: "true" })}`;
  const never = new Promise(() => {});
  const given = (nodes) => ({ "/api/who": { login: "ann" }, "/api/repo/o/r/issue": never, [search]: { found: { issueCount: nodes.length, nodes } } });
  const first = await page("/issue/o/r/new", given([]));
  write(first.window, first.view.querySelector("input"), "It breaks ");
  button(first.view, "Open issue").click();
  await settle(first.window);
  const key = "ann/writing:issue/o/r/new";
  const again = async (nodes) => {
    const it = await page("/issue/o/r/new", given(nodes), (w) => w.localStorage.setItem(key, first.window.localStorage.getItem(key)));
    await settle(it.window);
    return [it.view.querySelector("input").value, it.view.querySelector(".unsent") || it.view.querySelector(".compose [role=status]"), it.window.localStorage.getItem(key)];
  };
  const [title, status] = await again([{ number: 11, title: "It breaks", createdAt: when }]);
  assert.equal(title, "It breaks ");
  assert.equal(status.textContent, "This was sent, and no answer came: it may have gone through. Look before you send it again. Your issues");
  assert.equal(status.querySelector("a").getAttribute("href"), "/issues/o/r?q=author%3Aann+sort%3Acreated-desc");
  const [emptied, went, kept] = await again([{ number: 12, title: "It breaks", createdAt: new Date().toISOString() }]);
  assert.deepEqual([emptied, went.textContent, kept], ["", "What you wrote here went through as #12.Open it", null]);
  assert.equal(went.querySelector("a").getAttribute("href"), "/issue/o/r/12");

  // A pull request is the one open from the branch.
  const sent = (head) => page(`/pr/o/r/new?head=${head}`, { "/api/repo/o/r/branches": BRANCHES, [comparing("main", head)]: differ },
    (w) => w.localStorage.setItem(`writing:pr/o/r/new/${head}`, JSON.stringify({ title: "Mine", body: { text: "so", sent: { at: Date.now() } } })));
  const [open, not] = [await sent("lower"), await sent("feat/x")];
  assert.match(open.view.textContent, /#8 is open from this branch already\./);
  assert.deepEqual([open, not].map(({ view, window }) => [view.querySelector("input[type=text]").value, view.querySelector("textarea").value, window.localStorage.length]),
    [["first", "and why\n\n## Testing", 0], ["Mine", "so", 1]]);
  assert.match(not.view.querySelector(".compose [role=status]").textContent, /it may have gone through/);
});

test("what is being written stays when another box is opened, and when its lines or file are gone", async () => {
  const given = answers(pull({ headRefOid: COMMIT, changedFiles: 1, reviewThreads: { totalCount: 0, nodes: [] } }), [file("a.rs")]);
  const type = (window, box, text) => {
    box.value = text;
    box.dispatchEvent(new window.Event("input"));
  };
  const { view, window } = await page("/pr/o/r/7", given);
  const number = (root, text) => [...root.querySelectorAll("button.n")].filter((b) => b.textContent === text).at(-1);
  const boxes = (root) => [...root.querySelectorAll(".file .thread textarea")];
  number(view, "1").click();
  type(window, boxes(view)[0], "first");
  number(view, "21").click();
  assert.deepEqual(boxes(view).map((b) => b.value), ["first", ""], "another hunk's box opens beside it");
  // An empty one goes when another is opened; the lines of the first go on growing.
  number(view, "20").click();
  type(window, boxes(view)[1], "second");
  number(view, "2").click();
  assert.deepEqual(boxes(view).map((b) => [b.value, b.placeholder]), [["first", "Comment on lines 1-2"], ["second", "Comment on line 20"]]);
  const written = JSON.parse(window.localStorage.getItem("writing:o/r/7"));
  const open = { "a.rs\nRIGHT\n1\n2": { text: "first", code: "one\nTWO" }, "a.rs\nLEFT\n20\n20": { text: "second", code: "x" } };
  assert.deepEqual(written, open);

  // Both open again; what was on lines or in a file that is gone is shown to be kept or removed.
  Object.assign(written, { "a.rs\nRIGHT\n1\n1": "beside", "a.rs\nRIGHT\n400\n402": "lost", "gone.rs\nRIGHT\n3\n3": "adrift", "gone.rs\nFILE": "whole" });
  const pending = [{ path: "gone.rs", side: "RIGHT", line: 5, start_line: 4, body: "waiting", text: "x", commit: "0".repeat(40) }];
  const next = await page("/pr/o/r/7", given, (w) => {
    w.localStorage.setItem("writing:o/r/7", JSON.stringify(written));
    w.localStorage.setItem("pending:o/r/7", JSON.stringify(pending));
  });
  assert.deepEqual(boxes(next.view).map((b) => b.value), ["first", "second"]);
  const left = (root) => [...next.view.querySelectorAll(`${root} .thread.pending`)].map((b) => [...b.children].slice(0, 2).map((c) => c.textContent));
  assert.deepEqual(left(".file"), [["Being written on lines 400-402, which the changes no longer show", "lost"],
    ["Being written on line 1, where another box is open", "beside"]]);
  assert.deepEqual(left("#review"), [["Written on gone.rs, lines 4-5, which is no longer changed: it is not sent", "waiting"],
    ["Being written on gone.rs, line 3, which is no longer changed", "adrift"], ["Being written on gone.rs, which is no longer changed", "whole"]]);
  for (const b of [...next.view.querySelectorAll("#review .thread.pending")]) button(b, "Remove").click();
  assert.deepEqual(left("#review"), []);
  assert.equal(next.window.localStorage.getItem("pending:o/r/7"), "[]");
  assert.equal(next.view.querySelector("#review .wait > span").textContent, "4 comments you have not finished will not be sent.");
  // One is moved to a comment on the file, and the next after it.
  for (const b of [...next.view.querySelectorAll(".file .thread.pending")]) button(b, "Comment on file").click();
  assert.equal(boxes(next.view)[0].value, "lost\n\nbeside");
  assert.deepEqual(JSON.parse(next.window.localStorage.getItem("writing:o/r/7")),
    { ...open, "a.rs\nFILE": "lost\n\nbeside" });

  // After a push line 2 is another: what was written on it is not put on what is there now.
  const pushed = { "a.rs\nRIGHT\n1\n2": { text: "first", code: "one\nwas two" } };
  const later = await page("/pr/o/r/7", given, (w) => w.localStorage.setItem("writing:o/r/7", JSON.stringify(pushed)));
  assert.deepEqual(boxes(later.view), []);
  const moved = later.view.querySelector(".file .thread.pending");
  assert.deepEqual([...moved.children].slice(0, 2).map((c) => c.textContent), ["Being written on lines 1-2, which changed since", "first"]);
  assert.deepEqual(JSON.parse(later.window.localStorage.getItem("writing:o/r/7")), pushed, "and stays kept");
});

test("a pending comment on several lines goes with the review after a push only while all of them say the same", async () => {
  const patch = (middle) => `@@ -1,1 +1,2 @@\n+top\n }\n@@ -8,4 +9,5 @@\n fn new() {\n-  before();\n+  ${middle}();\n+  after();\n }\n other`;
  const opened = (at, middle, kept) => page("/pr/o/r/7", { ...answers(pull({ id: "P1", headRefOid: at, reviewThreads: { totalCount: 0, nodes: [] } }), [file("a.rs", { patch: patch(middle) })]),
    "/api/pull/o/r/7/review": { state: "COMMENTED" } }, (w) => kept && w.localStorage.setItem("pending:o/r/7", kept));
  const first = await opened("a".repeat(40), "first");
  const lines = [...first.view.querySelectorAll(".file .ln")];
  lines.find((line) => line.textContent.endsWith("fn new() {")).querySelector(".n").click();
  lines.filter((line) => line.textContent.endsWith("}"))[1].querySelector(".n").click();
  const box = first.view.querySelector(".file .thread");
  box.querySelector("textarea").value = "why not one?";
  button(box, "Add to review").click();
  await settle(first.window);
  const kept = first.window.localStorage.getItem("pending:o/r/7");
  const [{ start_line, line, text }] = JSON.parse(kept);
  assert.deepEqual([start_line, line, text], [9, 12, "fn new() {\n  first();\n  after();\n}"]);

  const says = (view) => view.querySelector(".file .pending > div").textContent;
  const same = await opened("b".repeat(40), "first", kept);
  assert.equal(says(same.view), "Pending on lines 9-12, sent with your review");
  button(same.view.querySelector("#review"), "Comment").click();
  await settle(same.window);
  assert.deepEqual(same.sent.at(-1).body.comments, [{ path: "a.rs", side: "RIGHT", line: 12, start_line: 9, body: "why not one?" }]);

  // A line between the first and the last is another; and one kept by its last line alone, whose first is in another hunk.
  const old = "Written on lines 9-12 of an older commit: its lines changed, so it is not sent";
  assert.equal(says((await opened("b".repeat(40), "second", kept)).view), old);
  const apart = [{ path: "a.rs", side: "RIGHT", start_line: 2, line: 12, body: "all", text: "}", commit: "a".repeat(40) }];
  assert.equal(says((await opened("b".repeat(40), "first", JSON.stringify(apart))).view), old.replace("9-", "2-"));
});

test("only the page asked for last is shown, and a reload that fails says so", async () => {
  const given = answers(pull({ headRefOid: COMMIT }), [file("a.rs")]);
  const { view, window, top, bar } = await page("/pr/o/r/7", given);
  await settle(window);
  const waiting = [];
  given["/api/pull/o/r/7/files?page=1"] = { then: (done) => waiting.push(done) };
  button(top, "Refresh").click();
  await settle(window);
  assert.equal(bar.hidden, true, "the bar is of files that are gone");
  button(top, "Refresh").click();
  await settle(window);
  assert.equal(waiting.length, 2);
  waiting[1]([file("new.rs")]);
  await settle(window);
  waiting[0]([file("old.rs"), file("older.rs")]);
  await settle(window);
  assert.match(view.querySelector(".files summary").textContent, /^Files \(1\)/);
  assert.match(view.querySelector(".files .to").textContent, /^new\.rs/);
  given["/api/pull/o/r/7"] = [502, { error: "GitHub said 502" }];
  button(bar, "Refresh").click();
  await settle(window);
  assert.match(view.querySelector("[role=alert]").textContent, /^GitHub said 502\. What is shown is from before\./);
  assert.match(view.querySelector(".files .to").textContent, /^new\.rs/);
  assert.equal(bar.hidden, false);
});

test("a page that can not be read again stays, and goes on", async () => {
  const away = [502, { error: "The site could not be reached." }];
  const run = (state) => ({ run: aRun({ state }), jobs: [], gates: [], canWrite: true });
  const given = { "/api/repo/o/r/run/9": run("IN_PROGRESS") };
  const [ticks, ended] = [[], []];
  const { view, window, top } = await page("/run/o/r/9", given, (w) => {
    w.setInterval = (f) => ticks.push(f);
    w.clearInterval = (n) => ended.push(n);
  });
  const said = () => view.querySelector(".unread");
  const title = view.querySelector("h1");
  given["/api/repo/o/r/run/9"] = away;
  for (const from of [top, view]) {
    button(from, from === top ? "Refresh" : "Try again").click();
    button(top, "Refresh").click();
    assert.equal(view.querySelector("h1"), title, "until the new one is there");
    await settle(window);
    assert.equal(view.querySelector("h1"), title);
    assert.match(said().textContent, /^The site could not be reached\. What is shown is from before\./);
    assert.equal(view.querySelectorAll(".unread").length, 1);
  }
  button(said(), "Later").click();
  assert.equal(said(), null);
  // The run is still looked at every 10 seconds, until another takes its place.
  given["/api/repo/o/r/run/9"] = run("SUCCESS");
  await ticks[0]();
  assert.match(view.querySelector(".facts").textContent, /passed/);
  assert.deepEqual(ended, []);
  button(top, "Refresh").click();
  await settle(window);
  assert.notEqual(view.querySelector("h1"), title);
  assert.deepEqual([ticks.length, ended], [2, [1]]);
  // Who is signed out is not to see it.
  given["/api/repo/o/r/run/9"] = [401, { error: "signed out" }];
  button(top, "Refresh").click();
  await settle(window);
  assert.match(view.textContent, /Sign in with GitHub/);

  // The code goes back and forth as before, and an error page has nothing to keep.
  const files = code();
  const browse = await page("/code/o/r", files);
  nodeOf(browse.view, "a.rs").click();
  await settle(browse.window);
  const { "/api/repo/o/r/files": list } = files;
  files["/api/repo/o/r/files"] = away;
  button(browse.top, "Refresh").click();
  await settle(browse.window);
  assert.ok(browse.view.querySelector(".unread"));
  browse.window.history.back();
  await settle(browse.window);
  await settle(browse.window);
  assert.equal(browse.view.querySelector("h1").textContent, "r");
  const lost = await page("/code/o/r", files);
  assert.equal(lost.view.querySelector(".unread"), null);
  files["/api/repo/o/r/files"] = list;
  button(lost.top, "Refresh").click();
  assert.ok(lost.view.querySelector(".skeleton"));
  await settle(lost.window);
  assert.ok(nodeOf(lost.view, "a.rs"));
});

test("what is written is kept, pending comments are edited, and old ones are not sent", async () => {
  const PATCH3 = "@@ -1,3 +1,3 @@\n one\n two\n-old\n+new\n@@ -9,1 +9,1 @@\n-x\n+y";
  const OLDER = "0".repeat(40);
  const given = answers(pull({ id: "P1", headRefOid: COMMIT, reviewThreads: { totalCount: 0, nodes: [] } }), [file("a.rs", { patch: PATCH3 })]);
  given["/api/pull/o/r/7/line"] = said("<p>here</p>", { id: "PRRC_9" });
  given["/api/pull/o/r/7/threads"] = [{ id: "T0", comment: "PRRC_1" }, { id: "T9", comment: "PRRC_9" }];
  given["/api/pull/o/r/7/review"] = { state: "COMMENTED" };
  given["/api/thread/T9/reply"] = [401, { error: "signed out" }];
  const first = await page("/pr/o/r/7", given);
  const type = (window, box, text) => {
    box.value = text;
    box.dispatchEvent(new window.Event("input"));
  };
  // A range being written, and the review's text.
  const numbers = (view) => [...view.querySelectorAll(".file .ln .n")];
  numbers(first.view)[0].click();
  type(first.window, first.view.querySelector(".thread textarea"), "half a thou");
  numbers(first.view)[1].click();
  type(first.window, first.view.querySelector(".thread textarea"), "half a thought");
  type(first.window, first.view.querySelector("#review textarea"), "overall");
  const written = JSON.parse(first.window.localStorage.getItem("writing:o/r/7"));
  assert.deepEqual(written, { "a.rs\nRIGHT\n1\n2": { text: "half a thought", code: "one\ntwo" }, review: "overall" });

  // A reload opens the box again on its lines with its text, without taking the focus.
  const kept = { "writing:o/r/7": JSON.stringify(written), "pending:o/r/7": JSON.stringify([
    { path: "a.rs", side: "RIGHT", line: 3, body: "same line", text: "new", commit: OLDER },
    { path: "a.rs", side: "RIGHT", line: 9, body: "changed line", text: "was not y", commit: OLDER },
    { path: "a.rs", side: "LEFT", line: 3, body: "before commits were kept" },
  ]) };
  const { view, window, sent, bar } = await page("/pr/o/r/7", given, (w) => {
    for (const [key, value] of Object.entries(kept)) w.localStorage.setItem(key, value);
  });
  const a = view.querySelector(".file");
  const box = a.querySelector(".thread:not(.pending)");
  assert.equal(box.querySelector("textarea").value, "half a thought");
  assert.equal(box.querySelector("textarea").placeholder, "Comment on lines 1-2");
  assert.equal(box.previousSibling.textContent, "2two");
  assert.notEqual(window.document.activeElement, box.querySelector("textarea"));
  const review = view.querySelector("#review");
  assert.equal(review.querySelector("textarea").value, "overall");

  // One written on an older commit goes with the review when its line says the same; one
  // whose line changed is shown apart, and is not sent.
  const pending = [...a.querySelectorAll(".pending")].map((p) => p.firstChild.textContent);
  assert.deepEqual(pending, [
    "Written on line 9 of an older commit: its line changed, so it is not sent",
    "Pending on line 3, sent with your review", "Pending on line 3, sent with your review",
  ]);
  assert.match(review.textContent, /2 pending comments will be sent with it\. 1 comment written on an older commit will not be sent\./);
  assert.ok(button(bar, "Review 2"));

  // A pending comment is edited in place.
  const draft = a.querySelectorAll(".pending")[1];
  button(draft, "Edit").click();
  button(draft, "Cancel").click();
  assert.equal(draft.querySelector(".draft").textContent, "before commits were kept");
  button(draft, "Edit").click();
  draft.querySelector("textarea").value = "better";
  button(draft, "Save").click();
  await settle(window);
  assert.equal(draft.querySelector(".draft").textContent, "better");
  assert.equal(JSON.parse(window.localStorage.getItem("pending:o/r/7"))[2].body, "better");

  // Posted, the comment's thread is found, so it can be replied to at once.
  button(box, "Comment").click();
  await settle(window);
  assert.deepEqual(JSON.parse(window.localStorage.getItem("writing:o/r/7")), { review: "overall" }, "sent, so no longer kept");
  const thread = a.querySelector("details.thread");
  assert.ok(button(thread, "Resolve"), "the thread's own actions");
  assert.doesNotMatch(thread.textContent, /Reload the page/);
  assert.equal(bar.querySelectorAll("button")[1].textContent, "Threads 1");
  // Signed out meanwhile: a way back in that keeps what was written.
  thread.querySelector("textarea").value = "more";
  button(thread, "Reply").click();
  await settle(window);
  const link = thread.querySelector("[role=status] a");
  assert.deepEqual([link.getAttribute("href"), link.target, thread.querySelector("textarea").value], ["/login", "_blank", "more"]);
  assert.match(link.parentElement.textContent, /Signed out\. Sign in again, then send it again\./);

  // The review sends the two that stand, and keeps the old one.
  button(review, "Comment").click();
  await settle(window);
  assert.deepEqual(sent.find((s) => s.url.endsWith("/review")).body.comments.map((c) => c.body), ["same line", "better"]);
  assert.deepEqual(JSON.parse(window.localStorage.getItem("pending:o/r/7")).map((d) => d.body), ["changed line"]);
  // The page is read again: its box is empty, says what was done, and can be written in at once.
  const again = view.querySelector("#review");
  assert.notEqual(again, review);
  assert.deepEqual([again.querySelector("textarea").value, window.localStorage.getItem("writing:o/r/7")], ["", null]);
  assert.match(again.textContent, /You reviewed this\./);

  // Cancelling a box forgets its text, and a thread that is not found says to reload.
  given["/api/pull/o/r/7/threads"] = [500, { error: "no" }];
  const other = await page("/pr/o/r/7", given);
  numbers(other.view)[0].click();
  const open = other.view.querySelector(".thread");
  type(other.window, open.querySelector("textarea"), "never mind");
  // It asks first, as there is something written.
  button(open, "Cancel").click();
  const asked = open.querySelector(".sure");
  assert.deepEqual([asked.firstChild.textContent, open.querySelector("textarea").value], ["Discard what you wrote?", "never mind"]);
  button(asked, "Cancel").click();
  assert.deepEqual([open.querySelector(".sure"), open.isConnected, Boolean(button(open, "Preview"))], [null, true, true]);
  button(open, "Cancel").click();
  button(open, "Discard").click();
  assert.equal(open.isConnected, false);
  assert.equal(other.window.localStorage.getItem("writing:o/r/7"), null);
  numbers(other.view)[0].click();
  other.view.querySelector(".thread textarea").value = "post";
  button(other.view.querySelector(".thread"), "Comment").click();
  await settle(other.window);
  assert.match(other.view.querySelector("details.thread").textContent, /Reload the page to reply/);
  // The review is sent though the page can not be read again after, which is said beside it.
  const cut = await page("/pr/o/r/7", given);
  numbers(cut.view)[0].click();
  type(cut.window, cut.view.querySelector(".thread textarea"), "one more");
  button(cut.view.querySelector(".thread"), "Add to review").click();
  await settle(cut.window);
  const whole = given["/api/pull/o/r/7"];
  given["/api/pull/o/r/7"] = [502, { error: "down" }];
  button(cut.view.querySelector("#review"), "Comment").click();
  await settle(cut.window);
  assert.match(cut.view.querySelector("#review").textContent, /You reviewed this\./);
  assert.match(cut.view.querySelector(".unread").textContent, /What is shown is from before\./);
  given["/api/pull/o/r/7"] = whole;
  const broken = await page("/pr/o/r/7", given, (w) => w.localStorage.setItem("writing:o/r/7", "{"));
  assert.equal(broken.view.querySelector("#review textarea").value, "");
});

test("a reaction pointed at, held, or with the keys says who left it", async () => {
  const group = (content, totalCount) => ({ content, viewerHasReacted: false, reactors: { totalCount } });
  const comment = said("<p>top</p>", { id: "IC_1", reactionGroups: [group("THUMBS_UP", 3), group("HEART", 40), group("EYES", 1), group("ROCKET", 2), group("LAUGH", 2), group("HOORAY", 1)] });
  const who = (content, totalCount, ...logins) => ({ content, reactors: { totalCount, nodes: logins.map((login) => login && { login }) } });
  const given = { ...answers(pull({ comments: { totalCount: 1, nodes: [comment] }, reviews: { totalCount: 0, nodes: [] } }), [file("a.rs")]), "/api/who": { login: "me" },
    "/api/comment/IC_1/reactors": [502, { error: "GitHub said 502" }], "/api/comment/IC_1/react": [group("HEART", 41)] };
  const { view, window, asked, sent } = await page("/pr/o/r/7", given);
  const shown = [...view.querySelectorAll(".reactions")].find((of) => of.querySelector(".react"));
  const names = shown.querySelector(".reactors");
  const chip = (n) => shown.querySelectorAll(".react")[n];
  const on = (n, type, pointerType) => chip(n).dispatchEvent(Object.assign(new window.Event(type, { bubbles: type === "pointerdown", cancelable: true }), pointerType && { pointerType }));
  const wait = (ms) => new Promise((go) => { window.setTimeout(go, ms); });
  const reads = () => asked.filter((of) => of === "GET /api/comment/IC_1/reactors").length;

  // Passing over one asks nothing.
  on(0, "pointerenter", "mouse");
  on(0, "pointerleave", "mouse");
  await wait(350);
  assert.deepEqual([names.hidden, reads()], [true, 0]);
  on(0, "pointerenter", "mouse");
  await wait(350);
  assert.deepEqual([names.hidden, names.textContent], [false, "GitHub said 502"]);
  on(0, "pointerleave", "mouse");
  assert.equal(names.hidden, true);

  // It is asked for again after that, then once for them all.
  given["/api/comment/IC_1/reactors"] = [who("THUMBS_UP", 3, "ann", "me", "bo"), who("HEART", 40, "ann", null), who("EYES", 1, "cy"), who("ROCKET", 2, null, null), who("LAUGH", 2, "ann", "bo")];
  const said_ = [];
  for (const n of [0, 1, 2, 3, 4, 5]) {
    chip(n).focus();
    await settle(window);
    said_.push(names.textContent);
  }
  assert.deepEqual(said_, ["ann, you, and bo", "ann and 39 more", "cy", "2 whose accounts are gone", "ann and bo", "Nobody any more"]);
  assert.equal(reads(), 2);
  chip(5).dispatchEvent(new window.KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  assert.equal(names.hidden, true);
  chip(5).blur();

  // Held on a touch screen, it stays until the next tap, and does not react.
  on(1, "pointerenter", "touch");
  on(1, "pointerdown", "touch");
  await wait(500);
  assert.equal(on(1, "contextmenu"), false, "in place of the browser's menu");
  on(1, "pointerup", "touch");
  on(1, "pointerleave", "touch");
  chip(1).focus();
  chip(1).click();
  assert.deepEqual([names.hidden, names.textContent, sent.length], [false, "ann and 39 more", 0]);
  view.dispatchEvent(new window.Event("pointerdown", { bubbles: true }));
  assert.equal(names.hidden, true);
  // A scroll that begins on it does not show it.
  on(1, "pointerdown", "touch");
  on(1, "pointercancel", "touch");
  await wait(500);
  assert.equal(names.hidden, true);

  // A tap reacts still, and who did is asked for again.
  on(1, "pointerdown", "touch");
  on(1, "pointerup", "touch");
  chip(1).click();
  await settle(window);
  assert.deepEqual(sent.at(-1), { url: "/api/comment/IC_1/react", body: { content: "HEART", on: true } });
  chip(0).focus();
  await settle(window);
  assert.equal(reads(), 3);
});

test("comments are reacted to, edited, deleted, and their suggestions committed", async () => {
  const groups = [{ content: "THUMBS_UP", viewerHasReacted: false, reactors: { totalCount: 2 } }, { content: "EYES", viewerHasReacted: false, reactors: { totalCount: 0 } }];
  const mine = said("<p>use this</p>", {
    id: "PRRC_1", body: "use this\r\n```suggestion\r\nfixed\r\n```", viewerCanUpdate: true, viewerCanDelete: true, reactionGroups: groups,
    url: "https://github.com/o/r/pull/7#discussion_r1",
  });
  const t = thread({ id: "T1", startLine: 1, line: 2, comments: { totalCount: 1, nodes: [mine] } });
  const p = pull({ id: "P1", headRefOid: COMMIT, reviewThreads: { totalCount: 1, nodes: [t] },
    comments: { totalCount: 1, nodes: [said("<p>top</p>", { id: "IC_1", reactionGroups: [] })] }, reviews: { totalCount: 0, nodes: [] } });
  const given = answers(p, [file("a.rs")]);
  given["/api/comment/PRRC_1/react"] = [{ ...groups[0], viewerHasReacted: true, reactors: { totalCount: 3 } }];
  given["/api/comment/PRRC_1/edit"] = { bodyHTML: "<p>changed</p>" };
  given["/api/comment/PRRC_1/delete"] = { deleted: true };
  given["/api/pull/o/r/7/suggestions"] = [400, { error: "The branch has new commits. Reload to see them." }];
  const { view, sent, window } = await page("/pr/o/r/7", given, (w) => { w.confirm = () => true; });
  const box = view.querySelector(".thread .said");
  assert.equal(box.querySelector(".react").textContent, "\u{1F44D} 2");
  box.querySelector(".react").click();
  await settle(window);
  assert.deepEqual(sent.at(-1), { url: "/api/comment/PRRC_1/react", body: { content: "THUMBS_UP", on: true } });
  assert.equal(box.querySelector(".react").getAttribute("aria-pressed"), "true");
  const pick = box.querySelector("select");
  pick.value = "EYES";
  pick.dispatchEvent(new window.Event("change"));
  await settle(window);
  assert.deepEqual(sent.at(-1).body, { content: "EYES", on: true });
  assert.equal(pick.value, "");
  // Reacting, editing, deleting, and the link to GitHub are behind one button.
  const more = box.querySelector(".menu");
  const dots = button(box, "More actions");
  assert.deepEqual([more.hidden, dots.getAttribute("aria-expanded")], [true, "false"]);
  dots.click();
  assert.deepEqual([more.hidden, dots.getAttribute("aria-expanded")], [false, "true"]);
  dots.click();
  assert.equal(more.hidden, true);
  assert.deepEqual([...more.querySelectorAll("button, a, select")].map((b) => b.textContent.slice(0, 5)), ["React", "Quote", "Edit", "Delet", "Share", "New i", "Open "]);
  const [, link] = more.querySelectorAll("a");
  assert.deepEqual([link.getAttribute("href"), link.target], ["https://github.com/o/r/pull/7#discussion_r1", "_blank"]);
  assert.equal(view.querySelector("details.card .said .menu a"), null, "no link without its address");

  const apply = button(box, "Commit suggestion");
  apply.click();
  // It is committed once its lines were shown.
  const asks = box.querySelector(".sure");
  assert.match(asks.textContent, /^fixed\nPut this in place of lines 1-2\?CommitCancel$/);
  assert.equal(sent.at(-1).url, "/api/comment/PRRC_1/react");
  button(asks, "Commit").click();
  await settle(window);
  assert.deepEqual(sent.at(-1).body, { commit: COMMIT, items: [{ path: "a.rs", start: 1, end: 2, text: "fixed\n" }] });
  assert.match(box.textContent, /The branch has new commits/);
  assert.equal(apply.disabled, false);
  given["/api/pull/o/r/7/suggestions"] = { commit: "d".repeat(40) };
  apply.click();
  button(box, "Commit").click();
  await settle(window);
  assert.deepEqual([button(box, "Commit suggestion"), button(box, "Committed").disabled], [undefined, true]);

  dots.click();
  button(box, "Edit").click();
  assert.equal(more.hidden, true);
  const edit = box.querySelector("textarea");
  assert.match(edit.value, /^use this/);
  assert.ok(button(box, "Save").classList.contains("primary") && button(box, "Cancel").classList.contains("plain"));
  button(box, "Cancel").click();
  assert.equal(box.querySelector("textarea"), null);
  assert.match(box.textContent, /use this/);
  button(box, "Edit").click();
  box.querySelector("textarea").value = "changed";
  button(box, "Save").click();
  await settle(window);
  assert.deepEqual(sent.at(-1), { url: "/api/comment/PRRC_1/edit", body: { body: "changed", was: "use this\r\n```suggestion\r\nfixed\r\n```" } });
  assert.match(box.textContent, /changed/);

  button(box, "Delete").click();
  assert.equal(box.querySelector(".sure span").textContent, "Delete this comment?");
  button(box.querySelector(".sure"), "Cancel").click();
  assert.equal(box.querySelector(".sure"), null);
  button(box, "Delete").click();
  button(box.querySelector(".sure"), "Delete").click();
  await settle(window);
  assert.equal(sent.at(-1).url, "/api/comment/PRRC_1/delete");
  assert.equal(view.querySelector(".thread .said"), null);
  assert.equal(button(view.querySelector("details.card .said"), "Edit"), undefined, "not the user's");
});

test("checks show failed jobs' logs and run them again", async () => {
  const failing = { __typename: "CheckRun", name: "build", status: "COMPLETED", conclusion: "FAILURE", databaseId: 11, checkSuite: { workflowRun: { databaseId: 5 } } };
  const also = { ...failing, name: "test", databaseId: 12, detailsUrl: "https://github.com/o/r/actions/runs/5/job/12" };
  const rollup = { state: "FAILURE", contexts: { nodes: [failing, also] } };
  const given = answers(pull({ commits: { nodes: [{ commit: { statusCheckRollup: rollup } }] } }), [file("a.rs")]);
  given["/api/pull/o/r/7/log/11"] = { lines: ["one", "two"] };
  given["/api/pull/o/r/7/act"] = { rerun: true };
  const { view, sent, window } = await page("/pr/o/r/7", given);
  const [build, test] = view.querySelectorAll(".check");
  assert.equal(button(test, "Re-run failed jobs"), undefined, "once per run");
  button(build, "Log").click();
  await settle(window);
  assert.equal(build.querySelector(".log").textContent, "one\ntwo");
  assert.equal(button(build, "Log").getAttribute("aria-expanded"), "true");
  button(build, "Log").click();
  assert.equal(build.querySelector(".log"), null);
  assert.equal(button(build, "Log").getAttribute("aria-expanded"), "false");
  button(test, "Log").click();
  await settle(window);
  assert.match(test.textContent, /no \/api\/pull\/o\/r\/7\/log\/12/);
  // A log that could not be read is on GitHub.
  const there = [...test.querySelectorAll("a")].find((a) => a.textContent === "Open on GitHub");
  assert.deepEqual([there.href, there.target], [also.detailsUrl, "_blank"]);
  button(build, "Re-run failed jobs").click();
  await settle(window);
  assert.deepEqual(sent.at(-1).body, { action: "rerun", run: 5 });
  assert.match(build.textContent, /Started again\./);
});

test("cancelled checks are told from failed ones, and come after those that failed or run", async () => {
  const check = (name, databaseId, conclusion, run = 5) => ({ __typename: "CheckRun", name, databaseId, status: conclusion ? "COMPLETED" : "IN_PROGRESS", conclusion, checkSuite: { workflowRun: { databaseId: run } } });
  const gone = Array.from({ length: 4 }, (_, k) => check(`gone ${k}`, 20 + k, "CANCELLED"));
  const of = async (nodes, state = "FAILURE", extra = {}, more = {}) => {
    const contexts = { totalCount: nodes.length, nodes };
    const { view, window } = await page("/pr/o/r/7", answers(pull({ mergeStateStatus: "BLOCKED", commits: { nodes: [{ commit: { statusCheckRollup: { state, contexts: { ...contexts, ...more } } } }] }, ...extra }), [file("a.rs")]));
    const card = [...view.querySelectorAll("details.card")].find((c) => /^Checks/.test(c.querySelector("summary").textContent));
    return { view, window, card, pill: view.querySelector(".glance button"), title: card.querySelector("summary > span > span") };
  };
  const loud = (card) => [...card.querySelectorAll(".check")].filter((c) => !c.closest(".quiet")).map((c) => c.firstChild.textContent);
  const failed = await of([...gone, check("ok", 30, "SUCCESS"), check("ok too", 31, "SUCCESS"), check("slow", 32, null, 6), check("Tidy", 33, "FAILURE")]);
  assert.deepEqual([failed.pill.textContent, failed.pill.className], ["1 check failed", "bad"]);
  assert.deepEqual(loud(failed.card), ["Tidy failed", "slow running"]);
  assert.equal(failed.card.querySelector(".quiet > summary").textContent, "4 cancelled, 2 passed");
  assert.deepEqual([...failed.card.querySelectorAll(".check .muted")].map((c) => c.textContent), ["cancelled", "cancelled", "cancelled", "cancelled"]);
  // Its log is read as a failed one's is, and what runs again is the run, once.
  assert.deepEqual([...failed.card.querySelectorAll(".check")].map((c) => Boolean(button(c, "Log"))), [true, false, true, true, true, true, false, false]);
  assert.equal([...failed.card.querySelectorAll("button")].filter((b) => b.textContent === "Re-run failed jobs").length, 1);
  // With none failed they are what is in the way, and GitHub's word for all of them is not said.
  const none = await of([...gone, check("ok", 30, "SUCCESS")]);
  assert.deepEqual([none.pill.textContent, none.pill.className], ["4 checks cancelled", "muted"]);
  assert.deepEqual([none.title.textContent, none.title.className], ["cancelled", "muted"]);
  assert.match(none.view.querySelector("#merge").textContent, /checks were cancelled/);
  const loose = await of([...gone, check("ok", 30, "SUCCESS")], "FAILURE", { mergeStateStatus: "UNSTABLE" });
  assert.match(loose.view.querySelector("#merge").textContent, /Some checks were cancelled\./);
  // While one of the run goes on none of it can be started again, and what goes on is what is said.
  const going = await of([gone[0], check("slow", 32, null)]);
  assert.deepEqual([going.pill.textContent, button(going.card, "Re-run failed jobs")], ["Checks running", undefined]);
  // Those that were not read may have failed.
  const more = await of(gone, "FAILURE", {}, { totalCount: 120 });
  assert.equal(more.title.textContent, "failed");
});

test("a failed check says what it noted, and its log starts near the first error", async () => {
  const failing = { __typename: "CheckRun", name: "lint", status: "COMPLETED", conclusion: "FAILURE", databaseId: 11, checkSuite: { workflowRun: { databaseId: 5 } } };
  const other = { ...failing, name: "coverage", databaseId: 12, checkSuite: { workflowRun: null }, detailsUrl: "https://coverage.example/1" };
  const silent = { ...other, name: "silent", databaseId: 13 };
  const unread = { ...other, name: "unread", databaseId: 14 };
  const rollup = { state: "FAILURE", contexts: { nodes: [failing, other, silent, unread] } };
  const given = answers(pull({ headRefOid: COMMIT, commits: { nodes: [{ commit: { statusCheckRollup: rollup } }] } }), [file("src/a.rs")]);
  const lines = Array.from({ length: 100 }, (_, i) => `line ${i}`);
  // The step that failed starts at 90, and says what is wrong before the runner says that it failed.
  given["/api/pull/o/r/7/log/11"] = { lines, titles: [2, 90, 95], failed: 101 };
  lines.push("warning: old", "error: it failed", "cleaning up");
  Object.assign(lines, { 30: "error: tried again", 90: "Run cargo test", 97: "error[E0308]: mismatched types" });
  const shown = Number(/\+(\d+)/.exec(file("src/a.rs").patch)[1]);
  given["/api/repo/o/r/check/11"] = { title: null, summaryHTML: null, notes: [
    { path: "src/a.rs", line: shown, level: "failure", title: "unused", message: "unused variable" },
    { path: "src/b.rs", line: 4, level: "warning", title: null, message: "too long" },
    { path: null, line: null, level: "failure", title: null, message: "Docker pull failed" }] };
  lines[70] = "see https://ci.example/a#1, not #2";
  given["/api/repo/o/r/check/12"] = { title: "80% covered", summaryHTML: "<p>Less than before</p>", notes: [] };
  given["/api/repo/o/r/check/13"] = { title: null, summaryHTML: null, notes: [] };
  const { view, window } = await page("/pr/o/r/7", given);
  const [lint, coverage, quiet, failed] = view.querySelectorAll(".check");
  button(lint, "Log").click();
  await settle(window);
  const log = lint.querySelector(".log");
  assert.match(log.textContent, /^37 earlier linesline 37\n/, "those before it are asked for at its top");
  assert.deepEqual([...log.querySelectorAll(".bad, .wait, b")].map((e) => [e.className, e.textContent]),
    [["", "Run cargo test"], ["", "line 95"], ["bad", "error[E0308]: mismatched types"], ["wait", "warning: old"], ["bad", "error: it failed"]]);
  const next = [...lint.querySelectorAll("button")].find((b) => b.textContent.startsWith("Next error"));
  const at = () => next.nextElementSibling.textContent;
  assert.equal(at(), "1 of 2");
  next.click();
  assert.equal(at(), "2 of 2");
  next.click();
  assert.equal(at(), "1 of 2");
  assert.deepEqual([...log.querySelectorAll("a")].map((a) => [a.textContent, a.href, a.target]), [["https://ci.example/a#1", "https://ci.example/a#1", "_blank"]]);
  button(lint, "37 earlier lines").click();
  assert.deepEqual([log.textContent.split("\n").length, button(lint, "37 earlier lines")], [103, undefined]);
  assert.match(log.textContent, /^line 0\n.*line 36\nline 37\n/s);
  assert.deepEqual([...lint.querySelectorAll(".noted")].map((n) => n.textContent),
    [`src/a.rs:${shown}unusedunused variable`, "src/b.rs:4too long", "Docker pull failed"]);
  // A line among the changes is gone to, another is in its file.
  let gone = null;
  window.Element.prototype.scrollIntoView = function () { gone = this; };
  const [here, there] = lint.querySelectorAll(".noted a");
  here.click();
  await settle(window);
  assert.equal(gone.querySelector(".n").textContent, String(shown));
  assert.equal(window.location.pathname, "/pr/o/r/7");
  assert.equal(there.getAttribute("href"), `/code/o/r?ref=${COMMIT}&path=src%2Fb.rs#L4`);
  // Another app's has no log, and says what it says.
  for (const check of [coverage, quiet, failed]) button(check, "Details").click();
  await settle(window);
  assert.match(coverage.textContent, /80% coveredLess than before/);
  assert.match(quiet.textContent, /It says nothing more\./);
  assert.equal([...failed.querySelectorAll("a")].at(-1).href, "https://coverage.example/1");
});

test("a file's code owners are those of the last rule that matches it", async () => {
  const { made } = await page("/about", {});
  const of = (text, path) => made.ownersIn(text)(path).join(" ");
  // From GitHub's own example.
  const text = `# a comment
*       @global-owner1 @global-owner2 # said after them

*.js    @js-owner #inline
*.go docs@example.com
/build/logs/ @doctocat
docs/* docs@example.com
apps/ @octocat
/docs/ @doctocat
/scripts/ @doctocat @octocat
**/logs @octo-org/octocats
/apps/github
!no.txt @nobody
[ab].txt @nobody
`;
  for (const [path, owners] of [
    ["a.rs", "@global-owner1 @global-owner2"], ["src/deep/a.rs", "@global-owner1 @global-owner2"], ["src/a.js", "@js-owner"],
    ["a.go", "docs@example.com"], ["docs/a.md", "@doctocat"], ["docs/in/a.js", "@doctocat"], ["in/apps/a.rs", "@octocat"],
    ["apps/a.js", "@octocat"], ["scripts/a", "@doctocat @octocat"], ["build/logs/a.txt", "@octo-org/octocats"],
    ["deeply/nested/logs/a.txt", "@octo-org/octocats"], ["apps/github/a.rs", ""], ["no.txt", "@global-owner1 @global-owner2"],
    ["a.txt", "@global-owner1 @global-owner2"],
  ]) assert.equal(of(text, path), owners, path);
  for (const [pattern, path, matches] of [
    ["docs/*", "docs/a.md", true], ["docs/*", "docs/in/a.md", false], ["docs/*", "in/docs/a.md", false], ["docs/**", "docs/in/a.md", true],
    ["a/**/b.rs", "a/b.rs", true], ["a/**/b.rs", "a/x/y/b.rs", true], ["src/lib.rs", "in/src/lib.rs", false], ["lib.rs", "src/lib.rs", true],
    ["lib.rs", "src/lib.rss", false], ["li?.rs", "lib.rs", true], ["a.b", "axb", false], ["logs/", "logs", false], ["/logs", "in/logs/a", false],
    ["with\\ space/", "with space/a", true], ["Lib.rs", "lib.rs", false], ["*a*b", "xaxxb", true], ["*a*b", "xaxxc", false],
  ]) assert.equal(of(`${pattern} @o`, path) === "@o", matches, `${pattern} for ${path}`);
  // One written to take long does not.
  const began = Date.now();
  assert.equal(of(`${"*a".repeat(60)}b @o\n${"**/".repeat(60)}b @o`, `${"a".repeat(3000)}/${"a/".repeat(100)}c`), "");
  assert.ok(Date.now() - began < 2000);
});

test("the files of one code owner are listed", async () => {
  const given = answers(pull({ changedFiles: 4, baseRefOid: "ba5e" }), [file("web/a.js"), file("web/b.js"), file("src/a.rs"), file("notes.md")]);
  given["/api/who"] = { login: "Me" };
  const at = "/api/repo/o/r/owners/ba5e";
  const listed = (view) => [...view.querySelectorAll(".files a, .files button")].map((e) => e.textContent).filter((said) => /\.(js|rs|md)/.test(said)).map((said) => /[\w/]+\.(js|rs|md)/.exec(said)[0]);
  const { view, window } = await page("/pr/o/r/7", { ...given, [at]: { text: "web/ @o/web\nsrc/ @me @o/web\n" } });
  await settle(window);
  const pick = view.querySelector('select[aria-label="Files of an owner"]');
  assert.equal(pick.hidden, false);
  assert.deepEqual([...pick.options].map((o) => o.textContent), ["Every owner", "You (1)", "@o/web (3)", "No owner (1)"]);
  const all = listed(view);
  assert.equal(all.length, 4);
  const choose = (value) => {
    pick.value = value;
    pick.dispatchEvent(new window.Event("change"));
    return listed(view).sort();
  };
  assert.deepEqual(choose("@me"), ["src/a.rs"]);
  assert.deepEqual(choose("@o/web"), ["src/a.rs", "web/a.js", "web/b.js"]);
  assert.equal(pick.selectedOptions[0].textContent, "@o/web (3)");
  assert.deepEqual(choose("(none)"), ["notes.md"]);
  assert.equal(choose("").length, 4);
  // All of one owner, or without the file, there is nothing to choose.
  for (const text of ["* @o/web", null]) {
    const none = await page("/pr/o/r/7", { ...given, [at]: { text } });
    await settle(none.window);
    assert.equal(none.view.querySelector('select[aria-label="Files of an owner"]').hidden, true);
  }
});

test("a reply saved on GitHub is written where the cursor is", async () => {
  const given = answers(pull(), [file("a.rs")]);
  given["/api/replies"] = [{ title: "Thanks", body: "Thank\r\nyou" }, { title: "Tests", body: "Add a test" }];
  const { view, window, asked } = await page("/pr/o/r/7", given);
  const box = view.querySelector(".compose");
  const [text, holder] = [box.querySelector("textarea"), box.querySelector(".saved")];
  assert.deepEqual([holder.hidden, asked.includes("GET /api/replies")], [true, false], "not asked for until something is written");
  text.focus();
  await settle(window);
  const pick = holder.querySelector("select");
  assert.deepEqual([holder.hidden, [...pick.options].map((o) => o.textContent)], [false, ["Saved reply", "Thanks", "Tests"]]);
  text.value = "So: x!";
  text.setSelectionRange(4, 5);
  pick.value = "0";
  pick.dispatchEvent(new window.Event("change"));
  assert.deepEqual([text.value, text.selectionStart, pick.value], ["So: Thank\nyou!", 13, ""]);
  text.blur();
  text.focus();
  await settle(window);
  assert.equal(asked.filter((what) => what === "GET /api/replies").length, 1);
  // Hidden when there are none or they are refused, which has them asked for again.
  for (const answer of [[], [502, { error: "no" }]]) {
    const none = await page("/pr/o/r/7", { ...given, "/api/replies": answer });
    const other = none.view.querySelector(".compose");
    other.querySelector("textarea").focus();
    await settle(none.window);
    assert.equal(other.querySelector(".saved").hidden, true);
    other.querySelector("textarea").blur();
    other.querySelector("textarea").focus();
    await settle(none.window);
    assert.equal(none.asked.filter((what) => what === "GET /api/replies").length, answer.length ? 2 : 1);
  }
});

test("a check without a log says what it noted", async () => {
  const check = { __typename: "CheckRun", name: "macos", status: "COMPLETED", conclusion: "CANCELLED", databaseId: 15, detailsUrl: "https://github.com/o/r/actions/runs/5/job/15", checkSuite: { workflowRun: { databaseId: 5 } } };
  const p = pull({ commits: { nodes: [{ commit: { statusCheckRollup: { state: "FAILURE", contexts: { totalCount: 1, nodes: [check] } } } }] } });
  const given = answers(p, [file("a.rs")]);
  given["/api/pull/o/r/7/log/15"] = [404, { error: "Not found" }];
  given["/api/repo/o/r/check/15"] = { title: null, summaryHTML: null, notes: [{ path: null, line: null, level: "failure", title: "", message: "No runner took it" }] };
  const { view, window } = await page("/pr/o/r/7", given);
  const row = view.querySelector(".check");
  button(row, "Log").click();
  await settle(window);
  assert.match(row.textContent, /No runner took it.*There is no log to show\. Open on GitHub/);
  given["/api/repo/o/r/check/15"] = { title: null, summaryHTML: null, notes: [] };
  const none = await page("/pr/o/r/7", given);
  button(none.view.querySelector(".check"), "Log").click();
  await settle(none.window);
  assert.match(none.view.querySelector(".check").textContent, /Not found Open on GitHub/);
});

test("what a pull request is deployed to is led to", async () => {
  const at = (environment, state, environmentUrl) => ({ environment, latestStatus: state && { state, environmentUrl } });
  const deployed = (...nodes) => pull({ deployed: { nodes: [{ commit: { deployments: { nodes } } }] } });
  const shown = async (p) => {
    const { view } = await page("/pr/o/r/7", answers(p, [file("a.rs")]));
    const card = [...view.querySelectorAll("details.card")].find((c) => c.querySelector("summary").textContent.startsWith("Deployments"));
    return { view, card, pills: [...view.querySelectorAll(".glance > *")].filter((e) => /review$|^\d previews$/.test(e.textContent) && !/since/.test(e.textContent)) };
  };
  // The latest of each environment, and only an address of the web.
  const one = await shown(deployed(at("site", "SUCCESS", "https://old.example"), at("site", "SUCCESS", "https://new.example"),
    at("docs", "FAILURE", "https://docs.example"), at("odd", "SUCCESS", "javascript:alert(1)"), at("gone", "INACTIVE", "https://gone.example"), at("none", null)));
  assert.equal(one.card.querySelector("summary").textContent, "Deployments (3)");
  assert.deepEqual([...one.card.querySelectorAll(".check")].map((c) => c.textContent), ["site deployed", "docs failed", "odd deployed"]);
  assert.deepEqual([...one.card.querySelectorAll("a")].map((a) => a.href), ["https://new.example/"]);
  assert.deepEqual(one.pills.map((e) => [e.tagName, e.textContent, e.href, e.target, e.rel]), [["A", "Preview", "https://new.example/", "_blank", "noopener noreferrer"]]);
  const two = await shown(deployed(at("a", "SUCCESS", "https://a.example"), at("b", "SUCCESS", "https://b.example")));
  assert.deepEqual(two.pills.map((e) => e.textContent), ["2 previews"]);
  two.pills[0].click();
  assert.equal(two.card.open, true);
  // Without any, or where GitHub does not say, there is nothing of them.
  for (const p of [deployed(), pull({ deployed: { nodes: [{ commit: { deployments: null } }] } }), pull()]) {
    const no = await shown(p);
    assert.deepEqual([no.card, no.pills], [undefined, []]);
  }
});

test("an approval stands though its author commented since, and what is left out is told", async () => {
  const review = (state, login, databaseId) => ({ state, author: login && { login }, databaseId });
  const run = (name, extra) => ({ __typename: "CheckRun", name, status: "COMPLETED", conclusion: "FAILURE", databaseId: 1, ...extra });
  const p = pull({
    author: { login: "ann" },
    latestReviews: { nodes: [review("COMMENTED", "bo", 1), review("COMMENTED", "cy", 2), review("APPROVED", null, 3)] },
    latestOpinionatedReviews: { nodes: [review("APPROVED", "bo", 4), review("CHANGES_REQUESTED", "di", 5), review("APPROVED", null, 3)] },
    reviewRequests: { nodes: [{ requestedReviewer: { __typename: "Bot", login: "copilot" } }, { requestedReviewer: { __typename: "User", login: "me" } }] },
    commits: { nodes: [{ commit: { statusCheckRollup: { state: "FAILURE", contexts: { totalCount: 113, nodes: [
      run("other app", { checkSuite: { workflowRun: null } }), run("ours", { checkSuite: { workflowRun: { databaseId: 5 } } })] } } } }] },
    reviews: { totalCount: 1, nodes: [{ id: "PRR_1", createdAt: when, submittedAt: null, state: "PENDING", bodyHTML: "", author: { login: "me" } }] },
    reviewThreads: { totalCount: 1, nodes: [thread({ comments: { totalCount: 1, nodes: [said("<p>hm</p>", { id: "PRRC_1", commentState: "PENDING" })] } })] },
  });
  const given = answers(p, [file("a.rs")]);
  given["/api/pull/o/r/7/people"] = ["ann", "bo"];
  const { view, window } = await page("/pr/o/r/7", given);
  const cards = (name) => [...view.querySelectorAll("details.card")].find((c) => c.querySelector("summary").textContent.startsWith(name));
  assert.deepEqual([...detail(view, "Reviewers").querySelectorAll(".check")].map((c) => c.textContent.replace(/(Dismiss|Re-request|Take back)/g, " $1")), [
    "bo approved Dismiss Re-request", "cy commented Re-request", "ghost approved Dismiss", "di changes requested Dismiss Re-request",
    "copilot requested", "me requested Take back"]);
  const [other, ours] = cards("Checks").querySelectorAll(".check");
  assert.deepEqual([button(other, "Log"), Boolean(button(ours, "Log"))], [undefined, true], "only Actions has a log here");
  const more = [...cards("Checks").querySelectorAll("a")].find((a) => /more checks/.test(a.textContent));
  assert.deepEqual([more.textContent, more.href], ["111 more checks on GitHub", "https://github.com/o/r/pull/7/checks"]);
  assert.match(view.querySelector("details.thread .said").textContent, /pending, not submitted on GitHub/);
  assert.match(cards("Conversation").textContent, /me, 3h ago pending, not submitted/);
  // The author is not asked to review, and may be assigned.
  cards("Details").open = true;
  await settle(window);
  const offers = (name) => [...detail(view, name).querySelectorAll("datalist option")].map((o) => o.value);
  assert.deepEqual([offers("Reviewers"), offers("Assignees")], [["bo"], ["ann", "bo"]]);
});

test("who reviews leads to their review and threads, and a review to its own", async () => {
  const review = (state, login, databaseId) => ({ state, author: login && { login }, databaseId });
  const wrote = (n, login, state, bodyHTML) => ({ id: `PRR_${n}`, url: `https://github.com/o/r/pull/7#pullrequestreview-${n}`, submittedAt: when, createdAt: when, state, bodyHTML, author: { login } });
  const by = (id, login, of, extra = {}) => thread({ id, comments: { totalCount: 1, nodes: [said(`<p>${id}</p>`, { id: `PRRC_${id}`, url: `https://github.com/o/r/pull/7#discussion_r${id}`, author: { login } })] },
    hunk: { nodes: [{ diffHunk: "@@ -1 +1 @@\n+x", pullRequestReview: { id: of } }] }, ...extra });
  const p = pull({
    latestReviews: { nodes: [review("CHANGES_REQUESTED", "bo", 4), review("COMMENTED", "cy", 6), review("APPROVED", "di", 8), review("APPROVED", null, 9)] },
    reviews: { totalCount: 4, nodes: [wrote(4, "bo", "CHANGES_REQUESTED", "<p>Please squash</p>"), wrote(5, "bo", "COMMENTED", "<p>And this</p>"), wrote(6, "cy", "COMMENTED", ""), wrote(7, "di", "COMMENTED", "<p>Nice</p>")] },
    reviewThreads: { totalCount: 5, nodes: [by("1", "bo", "PRR_4", { isResolved: true }), by("2", "bo", "PRR_4", { isOutdated: true, line: null }), by("3", "bo", "PRR_4"),
      by("4", "bo", "PRR_5"), by("5", "cy", "PRR_6", { path: "gone.rs", isResolved: true })] },
  });
  const given = answers(p, [file("a.rs")]);
  given["/api/thread/3/resolve"] = { isResolved: true };
  const { view, window, scrolled } = await page("/pr/o/r/7", given);
  await settle(window);
  const rows = () => [...detail(view, "Reviewers").querySelectorAll(".check")].map((c) => [...c.querySelectorAll("button.plain:not(.beside > *)")].filter((b) => !b.hidden).map((b) => b.textContent));
  assert.deepEqual(rows().slice(0, 4), [["changes requested", "4 comments, 3 open"], ["1 comment"], ["approved"], []]);
  const talk = card(view, "Conversation");
  const from = (n) => [...view.querySelector(`#pullrequestreview-${n}`).querySelectorAll(":scope > button.plain")].filter((b) => !b.hidden).map((b) => b.textContent);
  assert.deepEqual([from(4), from(5), from(7)], [["3 comments, 2 open"], ["1 comment, 1 open"], []]);
  // Who refused leads to what they wrote with it, not to what they said since, and who said it elsewhere to that.
  talk.open = false;
  button(detail(view, "Reviewers"), "changes requested").click();
  assert.deepEqual([scrolled.at(-1).id, talk.open], ["pullrequestreview-4", true]);
  button(detail(view, "Reviewers"), "approved").click();
  assert.equal(scrolled.at(-1).id, "pullrequestreview-7");
  // Its threads lead to the first that is open, on lines that are still there.
  button(view.querySelector("#pullrequestreview-4"), "3 comments, 2 open").click();
  await settle(window);
  assert.equal(scrolled.at(-1).querySelector(".said").id, "discussion_r3");
  // They count as they are resolved.
  button(scrolled.at(-1), "Resolve").click();
  await settle(window);
  assert.deepEqual([from(4), rows()[0]], [["3 comments, 1 open"], ["changes requested", "4 comments, 2 open"]]);
  // One on a file that is no longer changed is not here.
  button(detail(view, "Reviewers"), "1 comment").click();
  await settle(window);
  assert.equal(view.querySelector(".missed").textContent, "The comment linked to is not shown here. Open on GitHub");
  assert.equal(view.querySelector(".missed a").href, "https://github.com/o/r/pull/7#discussion_r5");
});

test("reviewers are requested and labels changed", async () => {
  const given = answers(pull({ labels: { nodes: [{ name: "bug" }] } }), [file("a.rs")]);
  given["/api/pull/o/r/7/labels"] = [{ name: "bug" }, { name: "docs" }];
  const { view, sent, window } = await page("/pr/o/r/7", given);
  const people = detail(view, "Reviewers");
  const login = people.querySelector("input");
  button(people, "Request").click();
  assert.deepEqual(sent, []);
  login.value = " @cy ";
  given["/api/pull/o/r/7/act"] = ["me", "cy"];
  // What GitHub then says of the pull request is what shows.
  const asked = (...logins) => ({ nodes: logins.map((login) => ({ requestedReviewer: { login } })) });
  const reviewed = { nodes: [{ databaseId: 9, state: "CHANGES_REQUESTED", author: { login: "bo" } }, { state: "APPROVED", author: null }] };
  given["/api/pull/o/r/7"] = pull({ labels: { nodes: [{ name: "bug" }] }, reviewRequests: asked("me", "cy"), latestReviews: reviewed });
  // The keyboard's own button does as the one beside the box.
  login.dispatchEvent(new window.KeyboardEvent("keydown", { key: "y" }));
  assert.deepEqual(sent, []);
  login.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Enter", cancelable: true }));
  await settle(window);
  assert.deepEqual(sent.at(-1).body, { action: "reviewers", reviewers: ["cy"] });
  const row = () => detail(view, "Reviewers");
  assert.match(row().textContent, /cy requested/);
  assert.equal(detailed(view), "Details changes requested, bug");
  // One who reviewed is asked again, and a request is taken back.
  given["/api/pull/o/r/7"] = pull({ reviewRequests: asked("me", "cy", "bo"), latestReviews: reviewed });
  row().querySelector("[aria-label='Ask bo to review again']").click();
  await settle(window);
  assert.deepEqual(sent.at(-1).body, { action: "reviewers", reviewers: ["bo"] });
  assert.equal(row().querySelector("[aria-label='Ask bo to review again']"), null, "asked already");
  given["/api/pull/o/r/7"] = pull({ reviewRequests: asked("me"), latestReviews: reviewed });
  row().querySelector("[aria-label='Take back the request to cy']").click();
  await settle(window);
  assert.deepEqual(sent.at(-1).body, { action: "reviewers", reviewers: ["cy"], remove: true });
  assert.doesNotMatch(row().textContent, /cy requested/);
  // So is a team, by its owner and name.
  const team = { nodes: [{ requestedReviewer: { __typename: "Team", name: "The core", combinedSlug: "o/core" } }] };
  given["/api/pull/o/r/7"] = pull({ reviewRequests: team, latestReviews: reviewed });
  row().querySelector("input").value = "o/core";
  button(row(), "Request").click();
  await settle(window);
  assert.deepEqual(sent.at(-1).body, { action: "reviewers", reviewers: ["o/core"] });
  // One that GitHub did not name is a team still, and can not be named to take it back.
  const unnamed = await page("/pr/o/r/7", { ...given, "/api/pull/o/r/7": pull({ reviewRequests: { nodes: [{ requestedReviewer: { __typename: "Team" } }] }, latestReviews: { nodes: [] } }) });
  assert.match(unnamed.view.textContent, /a team requested/);
  assert.equal(unnamed.view.querySelector("[aria-label^='Take back']"), null);
  given["/api/pull/o/r/7"] = pull({ reviewRequests: asked("me"), latestReviews: reviewed });
  row().querySelector("[aria-label='Take back the request to o/core']").click();
  await settle(window);
  assert.deepEqual(sent.at(-1).body, { action: "reviewers", reviewers: ["o/core"], remove: true });
  // A review that stands is dismissed with why, and not without.
  const count = sent.length;
  const dismiss = () => row().querySelector("[aria-label='Dismiss the review of bo']").click();
  dismiss();
  button(row(), "Cancel").click();
  assert.equal(button(row(), "Dismiss review"), undefined);
  dismiss();
  assert.equal(button(row(), "Dismiss review").disabled, true);
  const why = row().querySelector("[aria-label='Why the review is dismissed']");
  why.value = " stale ";
  why.dispatchEvent(new window.Event("input"));
  // It stays when the row is made anew.
  assert.equal(sent.length, count);
  row().querySelector("[aria-label='Ask bo to review again']").click();
  await settle(window);
  button(row(), "Dismiss review").click();
  assert.equal(window.document.getElementById("progress").hidden, false, "a line shows while it is sent");
  await settle(window);
  assert.deepEqual(sent.at(-1).body, { action: "dismiss", review: 9, message: "stale" });
  assert.equal(window.document.getElementById("progress").hidden, true);
  assert.equal(row().querySelectorAll("[aria-label^='Dismiss']").length, 1, "only of a review that stands");
  // Who can be asked is offered once the details open, without the author.
  given["/api/pull/o/r/7/people"] = ["ann", "cy", "dee"];
  const fold = card(view, "Details");
  fold.open = true;
  await settle(window);
  const offered = () => [...row().querySelectorAll("datalist option")].map((o) => o.value);
  assert.deepEqual(offered(), ["cy", "dee"]);
  assert.equal(row().querySelector("input").getAttribute("list"), row().querySelector("datalist").id);

  const box = detail(view, "Labels");
  const pick = box.querySelector("select");
  // Only what can be added is listed: a phone's picker shows hidden options too.
  const options = () => [...pick.options].map((o) => o.value);
  assert.deepEqual(options(), ["", "docs"]);
  given["/api/pull/o/r/7/act"] = { name: "docs", on: true };
  pick.value = "docs";
  pick.dispatchEvent(new window.Event("change"));
  await settle(window);
  assert.deepEqual(sent.at(-1).body, { action: "label", name: "docs", on: true });
  assert.deepEqual(options(), [""]);
  assert.equal(detailed(view), "Details changes requested, 2 labels");
  given["/api/pull/o/r/7/act"] = { name: "bug", on: false };
  box.querySelector("[aria-label='Remove bug']").click();
  await settle(window);
  assert.deepEqual(sent.at(-1).body, { action: "label", name: "bug", on: false });
  assert.equal(detailed(view), "Details changes requested, docs");
  assert.deepEqual(options(), ["", "bug"]);

  const closed = await page("/pr/o/r/7", answers(pull({ state: "CLOSED", latestReviews: { nodes: [] }, reviewRequests: { nodes: [] } }), [file("a.rs")]));
  assert.equal(detail(closed.view, "Reviewers"), undefined);
  const later = answers(pull(), [file("a.rs")]);
  const failed = await page("/pr/o/r/7", later);
  const other = detail(failed.view, "Labels");
  const again = card(failed.view, "Details");
  again.open = true;
  await settle(failed.window);
  assert.match(other.textContent, /no \/api\/pull\/o\/r\/7\/labels/);
  // They are asked for again when it is next opened.
  later["/api/pull/o/r/7/labels"] = [{ name: "docs" }];
  again.dispatchEvent(new failed.window.Event("toggle"));
  await settle(failed.window);
  assert.deepEqual([...other.querySelectorAll("option")].map((o) => o.value), ["", "docs"]);
  assert.doesNotMatch(other.textContent, /no \/api/);
});

test("pull requests are merged, auto-merged, made drafts, and their branches deleted", async () => {
  const repository = { mergeCommitAllowed: false, squashMergeAllowed: true, rebaseMergeAllowed: true, autoMergeAllowed: true, viewerPermission: "WRITE" };
  const p = pull({ id: "P1", headRefOid: COMMIT, mergeStateStatus: "BLOCKED", headRef: { id: "R1" }, isCrossRepository: false, repository, autoMergeRequest: null, viewerCanUpdate: true });
  const given = answers(p, [file("a.rs")]);
  const { view, sent, window, scrolled } = await page("/pr/o/r/7", given);
  const merge = view.querySelector("#merge");
  // A held merge says what holds it, and is not offered: what can be done leads.
  assert.match(merge.textContent, /Merging is blocked: changes were requested, checks failed\./);
  assert.deepEqual([button(merge, "Merge"), button(merge, "Enable auto-merge (squash)").className], [undefined, "primary"]);
  // What is rarely done is out of the way.
  assert.deepEqual([...merge.querySelectorAll("details.rest button")].map((b) => b.textContent), ["Convert to draft", "Close"]);
  // Once opened it is brought into sight over the bar.
  const rest = merge.querySelector("details.rest");
  assert.ok(!scrolled.includes(rest));
  rest.querySelector("summary").click();
  await settle(window);
  assert.deepEqual([rest.open, scrolled.at(-1)], [true, rest]);
  const held = async (extra) => {
    const blocked = await page("/pr/o/r/7", answers(pull({ id: "P1", headRefOid: COMMIT, repository, ...extra }), [file("a.rs")]));
    return blocked.view.querySelector("#merge");
  };
  // An admin may merge past the branch's rules, but no one past conflicts.
  const admin = await held({ mergeStateStatus: "BLOCKED", reviewDecision: null, commits: { nodes: [] }, repository: { ...repository, viewerPermission: "ADMIN", autoMergeAllowed: false } });
  assert.match(admin.textContent, /Merging is blocked by the branch's rules\./);
  assert.deepEqual([button(admin, "Merge anyway").disabled, button(admin, "Merge anyway").className], [false, "primary"]);
  const dirty = await held({ mergeStateStatus: "DIRTY", repository: { ...repository, viewerPermission: "ADMIN", autoMergeAllowed: false } });
  assert.ok(button(dirty, "Merge").disabled);
  const mended = await held({ mergeStateStatus: "DIRTY", viewerCanUpdate: true });
  assert.deepEqual([...mended.querySelectorAll(".lead")].map((e) => e.textContent), ["Resolve the conflicts on GitHub"]);
  // Checks no rule asks for may be running as well as failed.
  const running = (state) => held({ mergeStateStatus: "UNSTABLE", commits: { nodes: [{ commit: { statusCheckRollup: { state, contexts: { nodes: [] } } } }] } });
  assert.match((await running("PENDING")).textContent, /Some checks are still running\./);
  assert.match((await running("FAILURE")).textContent, /Some checks failed\./);
  // GitHub holds a replaced run's cancelled checks against it, which do not matter.
  assert.match((await running("SUCCESS")).textContent, /Can be merged\./);
  const lagging = await held({ mergeStateStatus: "BEHIND", viewerCanUpdateBranch: true });
  assert.deepEqual([button(lagging, "Merge"), button(lagging, "Update branch").className], [undefined, "primary"]);
  // One who may not change it is not offered to make it a draft.
  assert.equal(button(lagging, "Convert to draft"), undefined);
  assert.deepEqual([...merge.querySelectorAll("select option")].map((o) => o.value), ["SQUASH", "REBASE"]);
  given["/api/pull/o/r/7/act"] = { autoMergeRequest: { mergeMethod: "SQUASH" } };
  const enable = button(merge, "Enable auto-merge (squash)");
  enable.click();
  // The one pressed shows that it is under way, and the others wait for it.
  assert.ok(enable.classList.contains("busy"));
  assert.deepEqual([...merge.querySelectorAll("button, select")].filter((b) => !b.disabled), []);
  await settle(window);
  assert.ok(!enable.classList.contains("busy"));
  assert.deepEqual(sent.at(-1).body, { action: "auto_merge", id: "P1", method: "SQUASH" });
  given["/api/pull/o/r/7/act"] = { autoMergeRequest: null };
  assert.match(merge.textContent, /checks failed\. Auto-merge is on \(squash\)\./);
  button(merge, "Disable auto-merge").click();
  await settle(window);
  assert.deepEqual(sent.at(-1).body, { action: "auto_merge", id: "P1", method: null });
  p.mergeStateStatus = "CLEAN";
  given["/api/pull/o/r/7/act"] = { isDraft: true };
  button(merge, "Convert to draft").click();
  await settle(window);
  assert.equal(merge.querySelector("select"), null, "drafts are not merged");
  assert.match(merge.textContent, /^MergeDrafts can not be merged\.Ready for review/);
  given["/api/pull/o/r/7/act"] = { isDraft: false };
  button(merge, "Ready for review").click();
  await settle(window);

  // Merging asks first, in the page: Cancel puts the buttons back.
  const count = sent.length;
  merge.querySelector("select").value = "REBASE";
  button(merge, "Merge").click();
  const asked = merge.querySelector(".sure");
  assert.deepEqual([asked.firstChild.textContent, sent.length, merge.querySelector("select")], ["Rebase into main?", count, null]);
  assert.equal(scrolled.at(-1), asked, "it is higher than the button was, so it is brought over the bar");
  button(asked, "Cancel").click();
  assert.deepEqual([merge.querySelector(".sure"), merge.querySelector("select").value], [null, "REBASE"]);
  given["/api/pull/o/r/7/act"] = { merged: true };
  button(merge, "Merge").click();
  button(merge.querySelector(".sure"), "Merge").click();
  await settle(window);
  assert.deepEqual(sent.at(-1).body, { action: "merge", method: "REBASE", commit: COMMIT, into: "main" });
  assert.match(merge.textContent, /^MergeMerged into main\./);
  // What was done shows where the pull request's state does.
  assert.equal(view.querySelector("header .chip").textContent, "merged");
  given["/api/pull/o/r/7/act"] = { deleted: true };
  button(merge, "Delete branch").click();
  assert.equal(merge.querySelector(".sure span").textContent, "Delete the branch fix?");
  assert.equal(scrolled.at(-1), merge.querySelector(".sure"));
  button(merge.querySelector(".sure"), "Delete").click();
  await settle(window);
  assert.deepEqual(sent.at(-1).body, { action: "delete_branch" });
  assert.match(merge.textContent, /The branch fix is deleted\./);
  assert.equal(button(merge, "Delete branch"), undefined);

  // The branch goes with the merge that is sent. It may not: the repository had deleted it, or it stays.
  const no = { error: "Reference does not exist" };
  for (const [headRef, branch, said] of [[null, { deleted: true }, /Merged into main\.The branch fix is deleted\.Revert/], [null, no, /Merged into main\.Revert/],
    [{ id: "R1" }, no, /The branch fix was not deleted\. Reference does not exist/]]) {
    const open = pull({ id: "P1", headRefOid: COMMIT, mergeStateStatus: "CLEAN", headRef: { id: "R1" }, isCrossRepository: false, repository });
    const tidy = answers(open, [file("a.rs")]);
    const one = await page("/pr/o/r/7", tidy);
    const at = one.view.querySelector("#merge");
    button(at, "Merge").click();
    at.querySelector(".sure input[type=checkbox]").checked = true;
    tidy["/api/pull/o/r/7/act"] = { merged: true, branch };
    const act = one.window.fetch;
    one.window.fetch = (url, options) => {
      if (/"merge"/.test(options?.body)) tidy["/api/pull/o/r/7"] = { ...open, state: "MERGED", headRef };
      return act(url, options);
    };
    button(at.querySelector(".sure"), "Merge").click();
    await settle(one.window);
    await settle(one.window);
    assert.deepEqual(one.sent.map((s) => s.body), [{ action: "merge", method: "SQUASH", commit: COMMIT, into: "main", title: "Fix <b>it</b> (#7)", message: "", tidy: true }]);
    assert.match(at.textContent, said);
    assert.equal(Boolean(button(at, "Delete branch")), Boolean(headRef));
  }

  // Behind its base, the branch is brought up to date, and the new commit looked for.
  const behind = pull({ id: "P1", headRefOid: COMMIT, mergeStateStatus: "BEHIND", viewerCanUpdateBranch: true, repository: { ...repository, viewerPermission: "READ" } });
  const late = answers(behind, [file("a.rs")]);
  late["/api/pull/o/r/7/act"] = { updating: true };
  const stale = await page("/pr/o/r/7", late);
  button(stale.view.querySelector("#merge"), "Update branch").click();
  await settle(stale.window);
  assert.deepEqual(stale.sent.at(-1).body, { action: "update_branch", commit: COMMIT });
  assert.match(stale.view.querySelector("#merge").textContent, /Updating the branch\./);
  // Rebasing replaces the branch's commits, so it is asked first.
  const merging = stale.view.querySelector("#merge");
  const asks = stale.sent.length;
  button(merging, "Rebase").click();
  assert.match(merging.querySelector(".sure").textContent, /Rebase fix onto main\? Its commits are replaced\./);
  assert.equal(stale.sent.length, asks);
  button(merging.querySelector(".sure"), "Rebase").click();
  await settle(stale.window);
  assert.deepEqual(stale.sent.at(-1).body, { action: "update_branch", commit: COMMIT, rebase: "P1" });
  assert.match(merging.textContent, /Rebasing the branch\./);

  const reader = await page("/pr/o/r/7", answers(pull({ repository: { ...repository, viewerPermission: "READ" }, mergeStateStatus: "CLEAN" }), [file("a.rs")]));
  assert.equal(button(reader.view.querySelector("#merge"), "Update branch"), undefined);
  assert.equal(reader.view.querySelector("#merge select"), null);
  assert.match(reader.view.querySelector("#merge").textContent, /Ready to merge/);
});

/** A pull request of a stack or a chain, as `/stack` gives it. */
const layer = (number, extra = {}) => ({ number, title: `Change \`${number}\``, state: "OPEN", isDraft: false, base: `b${number - 1}`, branch: `b${number}`, checks: "SUCCESS",
  reviewDecision: "APPROVED", mergeable: "MERGEABLE", mergeStateStatus: "CLEAN", queued: false, stack: 9, position: number - 4, size: 4, behind: 0, ...extra });
const STACK = { number: 9, base: "main", offered: null, branches: [],
  layers: [layer(5, { state: "MERGED" }), layer(6), layer(7), layer(8, { isDraft: true, checks: "FAILURE", reviewDecision: null })] };
const RULES = { viewerPermission: "WRITE", squashMergeAllowed: true, rebaseMergeAllowed: true };
/** The page of #7 with `stack` and what else is `given`. */
const stacked = (stack, extra = {}, prepare = undefined) => {
  const p = pull({ id: "P1", headRefOid: COMMIT, mergeable: "MERGEABLE", mergeStateStatus: "CLEAN", baseRefName: "b6", headRef: { id: "R1" }, isCrossRepository: false,
    stackEntry: { position: 3, stack: { number: 9, size: 4 } }, repository: RULES, ...extra });
  const given = { ...answers(p, [file("a.rs")]), "/api/pull/o/r/7/stack": stack };
  return page("/pr/o/r/7", given, prepare).then((made) => ({ ...made, given, p, merge: made.view.querySelector("#merge") }));
};
/** The timers of a second and more are run at once. */
const quickly = (w) => {
  const real = w.setTimeout.bind(w);
  w.setTimeout = (f, ms) => real(f, ms >= 1000 && ms <= 3000 ? 0 : ms);
};

test("a stack shows from its top to the branch it is merged into, each a tap away", async () => {
  const { view, window, bar } = await stacked(STACK, { timelineItems: { nodes: [
    { __typename: "AddedToStackEvent", createdAt: when, actor: { login: "ann" }, stackNumber: 9 },
    { __typename: "RemovedFromStackEvent", createdAt: when, actor: { login: "bo" }, stackNumber: 9 },
  ] } });
  const map = view.querySelector("#stack");
  assert.equal(map.querySelector("summary").textContent, "Stack, 3 of 4");
  const rows = [...map.querySelectorAll("a.layer")];
  assert.deepEqual(rows.map((a) => a.getAttribute("href")), ["/pr/o/r/8", "/pr/o/r/7", "/pr/o/r/6", "/pr/o/r/5", "/code/o/r?ref=main"]);
  assert.deepEqual(rows.map((a) => a.textContent), ["#8 Change 8draftchecks failed", "#7 Change 7checks passedapproved", "#6 Change 6checks passedapproved", "#5 Change 5merged", "main"]);
  assert.deepEqual(rows.map((a) => a.getAttribute("aria-current")), [null, "page", null, null, null]);
  const steps = [...view.querySelectorAll(".steps a")];
  assert.deepEqual(steps.map((a) => [a.getAttribute("href"), a.textContent]), [["/pr/o/r/6", "Below in the stack#6 Change 6"], ["/pr/o/r/8", "Above in the stack#8 Change 8"]]);
  assert.match(view.textContent, /ann added this to a stack.*bo removed this from its stack/s);
  [...bar.querySelectorAll("button")].find((b) => b.textContent === "More").click();
  assert.equal(button(bar, "Stack").hidden, false);

  // One that can not be read leaves the page as it is, and what is known.
  const { view: without, merge } = await stacked([502, { error: "no" }]);
  assert.match(without.querySelector("#stack").textContent, /3 of 4 in a stack, which could not be read\. Open on GitHub/);
  assert.match(merge.textContent, /Its stack could not be read\. The open pull requests below it are merged with it\./);
  assert.equal(button(merge, "Merge").disabled, false);
  const alone = await stacked([502, { error: "no" }], { stackEntry: null });
  assert.equal(alone.view.querySelector("#stack").textContent, "");
  assert.equal(alone.view.querySelector(".steps"), null);

  // Until it is read its place is kept, and nothing is merged.
  let arrive;
  const slow = await stacked(new Promise((read) => { arrive = read; }));
  assert.equal(slow.view.querySelectorAll("#stack .layer .bone").length, 5);
  assert.deepEqual([slow.merge.textContent.includes("Reading its stack..."), button(slow.merge, "Merge").disabled], [true, true]);
  arrive(STACK);
  await settle(slow.window);
  assert.equal(button(slow.merge, "Merge 2 pull requests").disabled, false);
  await settle(window);
});

test("merging one in a stack says what goes with it, and follows it to its end", async () => {
  const { given, merge, window, sent, view, p } = await stacked(STACK, {}, quickly);
  assert.match(merge.textContent, /Merges with it, from the bottom: #6\./);
  button(merge, "Merge 2 pull requests").click();
  const asked = merge.querySelector(".sure");
  assert.equal(asked.firstChild.textContent, "Merge #6, #7 into main (squash)?");
  assert.deepEqual([asked.querySelector("textarea"), asked.querySelector("input[type=checkbox]")], [null, null], "each has its own message, and one is on its branch");
  given["POST /api/pull/o/r/7/stack"] = { status: "pending", uuid: "ab-1", message: "Under way." };
  let polls = 0;
  Object.defineProperty(given, "/api/pull/o/r/7/merged/ab-1", { get: () => {
    polls += 1;
    if (polls === 1) return { status: "pending", uuid: "ab-1" };
    if (polls === 2) return [502, { error: "a hiccup" }];
    given["/api/pull/o/r/7"] = { ...p, state: "MERGED" };
    given["/api/pull/o/r/7/stack"] = { ...STACK, layers: STACK.layers.map((l) => (l.number < 8 ? { ...l, state: "MERGED" } : l)) };
    return { status: "merged" };
  } });
  button(asked, "Merge").click();
  for (let i = 0; i < 8; i++) await settle(window);
  assert.deepEqual(sent.at(-1), { url: "/api/pull/o/r/7/stack", body: { action: "merge", method: "SQUASH", commit: COMMIT, into: "b6" } });
  assert.equal(polls, 3);
  assert.match(merge.textContent, /Merged into main\..*Merged 2 pull requests\./s);
  assert.equal(view.querySelector("header .chip").textContent, "merged");
  assert.equal(view.querySelectorAll("#stack .chip.merged").length, 3);

  // What GitHub says of one that failed is said, and leads there.
  const failing = await stacked({ ...STACK, layers: STACK.layers.slice(0, 3) }, {}, quickly);
  button(failing.merge, "Merge 2 pull requests").click();
  assert.match(failing.merge.querySelector(".sure label").textContent, /Delete fix after merging/);
  failing.given["POST /api/pull/o/r/7/stack"] = { status: "failed", message: "The stack must be rebased." };
  button(failing.merge.querySelector(".sure"), "Merge").click();
  await settle(failing.window);
  assert.match(failing.merge.textContent, /The stack must be rebased\. Open on GitHub/);

  // The lowest open one has nothing to take with it, and is given a message.
  const lowest = await stacked({ ...STACK, layers: [layer(5, { state: "MERGED" }), layer(7, { behind: 4 }), layer(8)] }, {}, quickly);
  assert.match(lowest.merge.textContent, /main has 4 commits the stack does not\./);
  button(lowest.merge, "Merge").click();
  assert.equal(lowest.merge.querySelector(".sure > span").textContent, "Squash into main?");
  assert.ok(lowest.merge.querySelector("textarea"));

  // A branch with a merge queue is given them all.
  const queue = await stacked(STACK, { isMergeQueueEnabled: true });
  button(queue.merge, "Queue 2 pull requests").click();
  assert.equal(queue.merge.querySelector(".sure > span").textContent, "Add #6, #7 to the merge queue of main?");
  queue.given["POST /api/pull/o/r/7/stack"] = { status: "enqueued" };
  button(queue.merge.querySelector(".sure"), "Add").click();
  await settle(queue.window);
  assert.match(queue.merge.textContent, /In the merge queue\..*Added to the merge queue\./s);
});

test("what is opened into a branch is said before that is deleted, and where it went after", async () => {
  // #7 is into #6's branch, with #8 on its own: these are not linked, so each is merged by itself.
  const chain = (...above) => ({ number: null, base: "main", offered: null, branches: [], layers: [layer(6, { stack: null }), layer(7, { stack: null, branch: "fix" }), ...above] });
  const on = layer(8, { stack: null, base: "fix" });
  const { given, merge, window, sent, p, view } = await stacked(chain(on), { stackEntry: null });
  button(merge, "Merge").click();
  const tidy = merge.querySelector(".sure label");
  assert.equal(tidy.textContent, " Delete the branch after merging, and open #8 into b6");
  tidy.querySelector("input").checked = true;
  given["/api/pull/o/r/7/act"] = { merged: true, branch: { deleted: true, moved: ["#8"], into: "b6" } };
  const act = window.fetch;
  window.fetch = (url, options) => {
    if (/"merge"/.test(options?.body)) Object.assign(given, { "/api/pull/o/r/7": { ...p, state: "MERGED", headRef: null }, "/api/pull/o/r/7/stack": [200, null] });
    return act(url, options);
  };
  button(merge.querySelector(".sure"), "Merge").click();
  await settle(window);
  await settle(window);
  assert.equal(sent.at(-1).body.tidy, true);
  assert.match(merge.textContent, /The branch fix is deleted, and #8 is now opened into b6\./);
  assert.equal(view.querySelector("#stack").textContent, "", "it is chained to nothing now");

  // The same of one merged before, with several on it.
  const left = { ...chain(), layers: [layer(7, { stack: null, branch: "fix", state: "MERGED", base: "b6" })], branches: [8, 9, 10].map((n) => layer(n, { stack: null, base: "fix" })) };
  const before = await stacked(left, { stackEntry: null, state: "MERGED" });
  button(before.merge, "Delete branch").click();
  assert.equal(before.merge.querySelector(".sure span").textContent, "Delete the branch fix, and open #8, #9, and #10 into b6?");
  before.given["/api/pull/o/r/7/act"] = [409, { error: "#8 is now opened into b6. #9 could not be opened into b6: No.", kind: "held" }];
  before.given["/api/pull/o/r/7/stack"] = { ...left, branches: left.branches.slice(1) };
  button(before.merge.querySelector(".sure"), "Delete").click();
  await settle(before.window);
  await settle(before.window);
  assert.match(before.merge.textContent, /#8 is now opened into b6\. #9 could not be opened into b6: No\./);
  before.given["/api/pull/o/r/7/act"] = { deleted: true, moved: ["#9", "#10"], into: "b6" };
  button(before.merge, "Delete branch").click();
  assert.equal(before.merge.querySelector(".sure span").textContent, "Delete the branch fix, and open #9 and #10 into b6?");
  button(before.merge.querySelector(".sure"), "Delete").click();
  await settle(before.window);
  assert.match(before.merge.textContent, /The branch fix is deleted, and #9 and #10 are now opened into b6\./);

  // One that was closed takes nothing with it: the site refuses that.
  const closed = await stacked(left, { stackEntry: null, state: "CLOSED" });
  button(closed.merge, "Delete branch").click();
  assert.equal(closed.merge.querySelector(".sure span").textContent, "Delete the branch fix?");
});

test("one into a branch that was merged already is said to go no further, and can be opened into the base", async () => {
  const alone = { number: null, base: "old-one", offered: null, branches: [], layers: [layer(7, { stack: null, base: "old-one", branch: "fix" })], landed: { number: 6, base: "main" } };
  const of = (extra) => stacked(alone, { stackEntry: null, baseRefName: "old-one", viewerCanUpdate: true, ...extra });
  const { merge, view, window, sent, given, p, bar } = await of();
  const said = "#6 merged old-one into main. Merged here, this goes into old-one, not into main.";
  assert.deepEqual([...merge.querySelectorAll(".stands")].map((one) => one.textContent), [said], "that it is ready is not said then");
  assert.equal(merge.querySelector(".stands a").getAttribute("href"), "/pr/o/r/6");
  const leads = (box) => [...box.querySelectorAll(".lead > button")].map((b) => [b.textContent, b.className]);
  assert.deepEqual(leads(merge), [["Change base to main", "primary"], ["Merge", ""]]);
  // It is chained to nothing, so there is no stack to show or go to.
  assert.equal(view.querySelector("#stack").textContent, "");
  button(bar, "More").click();
  assert.equal(button(bar, "Stack").hidden, true);

  given["/api/pull/o/r/7/act"] = { title: "Fix" };
  given["/api/pull/o/r/7"] = { ...p, baseRefName: "main" };
  given["/api/pull/o/r/7/stack"] = [200, null];
  button(merge, "Change base to main").click();
  await settle(window);
  await settle(window);
  assert.deepEqual(sent, [{ url: "/api/pull/o/r/7/act", body: { action: "edit", base: "main" } }]);
  assert.deepEqual([...view.querySelectorAll("#merge .stands")].map((one) => one.textContent), ["Ready to merge."]);
  assert.deepEqual(leads(view.querySelector("#merge")), [["Merge", "primary"]]);

  // What else is in the way is said as well, and what no longer leads is with the others.
  const draft = await of({ isDraft: true, mergeStateStatus: "DIRTY" });
  assert.deepEqual([...draft.merge.querySelectorAll(".stands")].map((one) => one.textContent), [said, "Drafts can not be merged. The branch has conflicts."]);
  assert.deepEqual(leads(draft.merge).map(([text]) => text), ["Change base to main", "Ready for review"]);
  assert.match(draft.merge.querySelector(".rest").textContent, /Resolve the conflicts on GitHub/);
  // One who can not change it is told all the same.
  const reader = await of({ viewerCanUpdate: false });
  assert.deepEqual(leads(reader.merge), [["Merge", "primary"]]);
  assert.equal(reader.merge.querySelector(".stands").textContent, said);
});

test("a merge whose end was not heard of is looked up, and a stack's is followed again when the page is read", async () => {
  // The connection dropped: the pull request says whether it was merged.
  for (const [state, said] of [["MERGED", /^MergeMerged into main\.The branch fix is deleted\./], ["OPEN", /Ready to merge\..*No answer came from the site\./]]) {
    const p = pull({ id: "P1", headRefOid: COMMIT, mergeStateStatus: "CLEAN", headRef: { id: "R1" }, isCrossRepository: false, repository: RULES });
    const given = answers(p, [file("a.rs")]);
    const { view, window, sent } = await page("/pr/o/r/7", given);
    const merge = view.querySelector("#merge");
    button(merge, "Merge").click();
    merge.querySelector(".sure input[type=checkbox]").checked = true;
    const answered = window.fetch;
    window.fetch = (url, options) => {
      if (!/"merge"/.test(options?.body)) return answered(url, options);
      given["/api/pull/o/r/7"] = { ...p, state };
      given["/api/pull/o/r/7/act"] = { deleted: true };
      return Promise.reject(new TypeError("Failed to fetch"));
    };
    button(merge.querySelector(".sure"), "Merge").click();
    await settle(window);
    await settle(window);
    assert.match(merge.textContent, said);
    assert.equal(sent.some((s) => s.body.action === "delete_branch"), state === "MERGED");
  }

  // Under way when the page is left: what is kept of it is all the next one needs.
  const short = { ...STACK, layers: STACK.layers.slice(0, 3) };
  const first = await stacked(short, {}, (w) => {
    const real = w.setTimeout.bind(w);
    w.setTimeout = (f, ms) => (ms >= 1000 ? 0 : real(f, ms));
  });
  button(first.merge, "Merge 2 pull requests").click();
  first.merge.querySelector(".sure input[type=checkbox]").checked = true;
  first.given["POST /api/pull/o/r/7/stack"] = { status: "pending", uuid: "ab-1" };
  button(first.merge.querySelector(".sure"), "Merge").click();
  await settle(first.window);
  const kept = { ...first.window.sessionStorage };
  assert.deepEqual(Object.keys(kept), ["merging:/api/pull/o/r/7"]);
  const again = (state, answer) => stacked(short, { state }, (w) => {
    for (const [name, value] of Object.entries(kept)) w.sessionStorage.setItem(name, value);
    const real = w.setTimeout.bind(w);
    w.setTimeout = (f, ms) => (ms === 1000 ? answer.push(f) : real(f, ms));
  });
  // It may be merged by now: the branch still goes.
  for (const state of ["OPEN", "MERGED"]) {
    const waits = [];
    const next = await again(state, waits);
    assert.equal(next.merge.textContent, "MergeMerging 2 pull requests into main...This can take a few minutes. GitHub goes on with it if you leave.");
    assert.ok(next.view.querySelector("#review").hasAttribute("inert"));
    next.given["/api/pull/o/r/7/merged/ab-1"] = { status: "merged" };
    next.given["/api/pull/o/r/7"] = { ...next.p, state: "MERGED" };
    next.given["/api/pull/o/r/7/act"] = { deleted: true };
    waits[0]();
    await settle(next.window);
    await settle(next.window);
    assert.match(next.merge.textContent, /^MergeMerged into main\.Merged 2 pull requests\. The branch fix is deleted\./);
    assert.deepEqual([next.sent.at(-1).body, next.window.sessionStorage.getItem("merging:/api/pull/o/r/7")], [{ action: "delete_branch" }, null]);
  }
  // One GitHub no longer knows of is not asked about again.
  const waits = [];
  const lost = await again("OPEN", waits);
  lost.given["/api/pull/o/r/7/merged/ab-1"] = [404, { error: "GitHub does not know it.", kind: "not_found" }];
  waits[0]();
  await settle(lost.window);
  await settle(lost.window);
  assert.match(lost.merge.textContent, /GitHub does not know it\./);
  assert.ok(button(lost.merge, "Merge 2 pull requests"));
  assert.equal(lost.window.sessionStorage.length, 0);
});

test("what is in the way of merging a stack is said before", async () => {
  const of = (below, extra) => stacked({ ...STACK, layers: [below, layer(7)] }, extra);
  const { merge } = await of(layer(6, { mergeStateStatus: "BLOCKED", reviewDecision: "CHANGES_REQUESTED", checks: "FAILURE" }));
  assert.match(merge.textContent, /#6 holds this up: changes were requested, checks failed\./);
  assert.equal(button(merge, "Merge 2 pull requests").disabled, true);
  const admin = await of(layer(6, { mergeStateStatus: "BLOCKED" }), { repository: { ...RULES, viewerPermission: "ADMIN" } });
  assert.match(admin.merge.textContent, /#6 holds this up: its branch's rules are not met\./);
  button(admin.merge, "Merge 2 pull requests anyway").click();
  admin.given["POST /api/pull/o/r/7/stack"] = { status: "merged" };
  button(admin.merge.querySelector(".sure"), "Merge").click();
  await settle(admin.window);
  assert.equal(admin.sent.at(-1).body.bypass, true);
  // No one merges past these.
  for (const [extra, why] of [[{ isDraft: true }, "it is a draft"], [{ mergeable: "CONFLICTING", mergeStateStatus: "DIRTY" }, "it has conflicts"]]) {
    const held = await of(layer(6, extra), { repository: { ...RULES, viewerPermission: "ADMIN" } });
    assert.match(held.merge.textContent, new RegExp(`#6 holds this up: ${why}\\.`));
    assert.equal(button(held.merge, "Merge 2 pull requests anyway").disabled, true);
  }
  const bent = await stacked({ ...STACK, layers: [layer(6), layer(7, { behind: 2 })] });
  assert.match(bent.merge.textContent, /The stack is not in a line: #7 lacks 2 commits of #6\. It must be rebased before it is merged\. Rebase it on GitHub/);
  assert.equal(button(bent.merge, "Merge 2 pull requests").disabled, true);
  assert.match(bent.view.querySelector("#stack [aria-current]").textContent, /needs a rebase/);
});

test("pull requests chained by their branches are shown, linked, added, and taken apart", async () => {
  const free = (number) => layer(number, { stack: null, position: null, size: null });
  const chain = { number: null, base: "main", branches: [], layers: [free(6), free(7)], offered: { action: "link", pulls: [6, 7] } };
  const { view, given, window, sent, merge } = await stacked(chain, { stackEntry: null });
  const map = view.querySelector("#stack");
  assert.equal(map.querySelector("summary").textContent, "2 chained pull requests");
  assert.match(map.textContent, /They are not linked as a stack, so each is merged by itself\./);
  assert.equal(button(merge, "Merge").disabled, false);
  Object.assign(given, { "POST /api/pull/o/r/7/stack": { done: true }, "/api/pull/o/r/7/stack": STACK });
  button(map, "Link as a stack").click();
  await settle(window);
  assert.deepEqual(sent.at(-1).body, { action: "link", pulls: [6, 7] });
  assert.match(map.textContent, /^Stack, 3 of 4.*Linked\.$/s);
  assert.ok(button(merge, "Merge 2 pull requests"), "it merges as one of a stack now");

  // Taking it apart asks first.
  button(map, "Unstack").click();
  assert.equal(sent.length, 1);
  button(map.querySelector(".sure"), "Unstack").click();
  await settle(window);
  assert.deepEqual(sent.at(-1).body, { action: "unstack", stack: 9 });

  const onTop = { ...STACK, layers: [layer(6), free(7), free(8)], branches: [free(11), free(12)], offered: { action: "add", stack: 9, pulls: [7, 8] } };
  const top = await stacked(onTop, { stackEntry: null });
  const shown = top.view.querySelector("#stack");
  assert.match(shown.textContent, /On top of #8, apart from each other:.*This one is not in the stack\./s);
  assert.equal(button(shown, "Unstack"), undefined, "the stack is not this one's");
  button(shown, "Add 2 pull requests to the stack").click();
  await settle(top.window);
  assert.deepEqual(top.sent.at(-1).body, onTop.offered);
  const reader = await stacked({ ...chain, offered: { action: "add", stack: 9, pulls: [7] } }, { stackEntry: null, repository: { viewerPermission: "READ" } });
  assert.equal(reader.view.querySelector("#stack button"), null);
});

test("how a pull request stands is under its title, each part a tap from where it is shown", async () => {
  const nodes = [{ __typename: "CheckRun", name: "a", status: "COMPLETED", conclusion: "FAILURE" }, { __typename: "StatusContext", context: "b", state: "ERROR" }];
  const checks = (state, contexts = []) => ({ nodes: [{ commit: { statusCheckRollup: { state, contexts: { nodes: contexts } } } }] });
  const at = async (extra) => {
    const p = pull({ id: "P1", headRefOid: COMMIT, mergeable: "MERGEABLE", mergeStateStatus: "BLOCKED", commits: checks("FAILURE", nodes), ...extra });
    const made = await page("/pr/o/r/7", { ...answers(p, [file("a.rs")]), "/api/viewed": [502, { error: "GitHub said 502" }] });
    const pills = [...made.view.querySelectorAll(".glance button")];
    return { ...made, p, pills, said: pills.map((b) => [b.className, b.textContent]) };
  };
  const { pills, said, view, scrolled, window } = await at({});
  assert.deepEqual(said, [["bad", "2 checks failed"], ["bad", "Changes requested"], ["wait", "1 open thread"], ["wait", "Merging blocked"]]);
  const cards = ["Checks", "Details"].map((name) => card(view, name));
  pills[0].click();
  pills[1].click();
  assert.deepEqual([cards.map((c) => c.open), scrolled.at(-1)], [[true, true], cards[1]]);
  pills[2].click();
  assert.equal(scrolled.at(-1), view.querySelector("details.thread"));
  pills[3].click();
  assert.equal(scrolled.at(-1).id, "merge");
  const last = async (extra) => (await at({ reviewDecision: null, commits: { nodes: [] }, reviewThreads: { totalCount: 0, nodes: [] }, ...extra })).said;
  assert.deepEqual(await last({ mergeStateStatus: "CLEAN" }), [["good", "Ready to merge"]]);
  assert.deepEqual(await last({ mergeStateStatus: "BEHIND" }), [["wait", "Behind main"]]);
  // GitHub answers of a draft as if it were none.
  for (const mergeStateStatus of ["CLEAN", "UNSTABLE", "BLOCKED"]) assert.deepEqual(await last({ isDraft: true, mergeStateStatus }), []);
  assert.deepEqual(await last({ isDraft: true, mergeStateStatus: "DIRTY", mergeable: "CONFLICTING" }), [["bad", "Conflicts"]]);
  const draft = async (extra) => (await at({ isDraft: true, viewerCanUpdate: true, ...extra })).view.querySelector("#merge .stands").textContent;
  assert.equal(await draft({ mergeStateStatus: "DIRTY" }), "Drafts can not be merged. The branch has conflicts.");
  assert.equal(await draft({ mergeStateStatus: "BEHIND", viewerCanUpdateBranch: true }), "Drafts can not be merged. The branch is behind main.");
  assert.deepEqual(await last({ isInMergeQueue: true }), [["wait", "In the merge queue"]]);
  assert.deepEqual(await last({ autoMergeRequest: { mergeMethod: "SQUASH" } }), [["wait", "Auto-merge on"]]);
  assert.deepEqual(await last({ mergeStateStatus: "UNKNOWN", commits: checks("PENDING") }), [["wait", "Checks running"]]);
  assert.deepEqual(await last({ state: "MERGED" }), []);

  // One marked viewed at its head says when GitHub does not take it.
  const head = view.querySelector(".file .head");
  const tick = button(head, "Viewed");
  tick.click();
  await settle(window);
  assert.deepEqual([tick.getAttribute("aria-pressed"), tick.disabled, head.querySelector("[role=status]").textContent], ["false", false, "GitHub said 502"]);
});

test("one with conflicts leads to where they are resolved, and one is assigned to oneself by a button", async () => {
  const p = pull({ id: "P1", mergeStateStatus: "DIRTY", viewerCanUpdate: true, repository: { viewerPermission: "WRITE", squashMergeAllowed: true }, assignees: { nodes: [{ login: "bo" }] } });
  const { view, window, sent } = await page("/pr/o/r/7", { ...answers(p, [file("a.rs")]), "/api/who": { login: "Ann" }, "/api/pull/o/r/7/act": ["bo", "ann"] });
  const link = [...view.querySelectorAll("#merge a")].find((a) => /Resolve the conflicts/.test(a.textContent));
  assert.equal(link.getAttribute("href"), "https://github.com/o/r/pull/7/conflicts");
  const mine = button(detail(view, "Assignees"), "Assign yourself");
  mine.click();
  await settle(window);
  assert.deepEqual([sent.at(-1).body, mine.isConnected, detailed(view)], [{ action: "assignee", login: "Ann", on: true }, false, "Details changes requested, 2 assignees"]);
});

test("what is being read or written stays when the checks change, and merging is asked about again", async () => {
  const repository = { viewerPermission: "WRITE", squashMergeAllowed: true, rebaseMergeAllowed: true };
  const long = `<p>${"long ".repeat(300)}</p>`;
  const checks = (state) => ({ nodes: [{ commit: { statusCheckRollup: { state, contexts: { nodes: Array.from({ length: 7 }, (_, k) => (
    { __typename: "CheckRun", name: `c${k}`, status: "COMPLETED", conclusion: "SUCCESS" })) } } } }] });
  const p = pull({ id: "P1", headRefOid: COMMIT, bodyHTML: long, mergeable: "UNKNOWN", mergeStateStatus: "UNKNOWN", headRef: null, repository, commits: checks("PENDING") });
  const given = answers(p, [file("a.rs")]);
  given["/api/pull/o/r/7/head"] = { headRefOid: COMMIT, state: "OPEN", commits: checks("SUCCESS") };
  const waits = [];
  const { view, window, bar } = await page("/pr/o/r/7", given, (w) => {
    const real = w.setTimeout.bind(w);
    // Not those of the requests, a minute each.
    w.setTimeout = (f, ms) => (ms >= 1000 && ms < 60000 ? waits.push([f, ms]) : real(f, ms));
  });
  await settle(window);
  const merge = view.querySelector("#merge");
  assert.match(merge.textContent, /GitHub is working out whether it can be merged\./);
  assert.deepEqual(waits.map(([, ms]) => ms), [2000]);
  const description = view.querySelector("details.card .text");
  button(view, "Show all").click();
  view.querySelector("details.quiet").open = true;
  const login = view.querySelector("[aria-label='Reviewer to request']");
  login.value = "c";
  login.dispatchEvent(new window.Event("input"));
  merge.querySelector("select").value = "REBASE";
  merge.querySelector("select").dispatchEvent(new window.Event("change"));
  merge.querySelector("select").value = "SQUASH";
  button(merge, "Merge").click();
  merge.querySelector("textarea").value = "why";
  given["/api/pull/o/r/7"] = { ...p, mergeStateStatus: "CLEAN", commits: checks("SUCCESS") };
  waits[0][0]();
  await settle(window);
  assert.equal(description.isConnected && !description.classList.contains("clamp"), true, "still shown whole");
  assert.equal(view.querySelector("details.quiet").open, true);
  assert.equal(view.querySelector("[aria-label='Reviewer to request']").value, "c");
  assert.equal(merge.querySelector("textarea").value, "why");
  button(merge, "Cancel").click();
  assert.match(merge.textContent, /Ready to merge\./);
  assert.equal(merge.querySelector("select").value, "SQUASH", "as last picked");
  assert.equal(waits.length, 1, "known, so not asked again");

  // The sheet of places closes with Escape, and is told so.
  const more = [...bar.querySelectorAll("button")].find((b) => b.textContent === "More");
  more.click();
  assert.equal(more.getAttribute("aria-expanded"), "true");
  window.document.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Escape" }));
  assert.deepEqual([more.getAttribute("aria-expanded"), bar.querySelector(".sheet").hidden], ["false", true]);
  more.click();
  button(bar, "Files").click();
  assert.equal(more.getAttribute("aria-expanded"), "false");
});

test("a log, a question, and a field being written in stay when the pull request is read again", async () => {
  const run = (name, id, extra) => ({ __typename: "CheckRun", name, databaseId: id, status: "COMPLETED", conclusion: "FAILURE", checkSuite: { workflowRun: { databaseId: 5 } }, ...extra });
  const checks = (state, ...nodes) => ({ nodes: [{ commit: { statusCheckRollup: { state, tally: state, contexts: { nodes } } } }] });
  const [bad, busy] = [run("tests", 1), run("lint", 2, { status: "IN_PROGRESS", conclusion: null, checkSuite: { workflowRun: { databaseId: 6 } } })];
  const at = (extra) => pull({ id: "P1", headRefOid: COMMIT, mergeStateStatus: "UNSTABLE", viewerCanUpdate: true,
    repository: { viewerPermission: "WRITE", squashMergeAllowed: true }, commits: checks("PENDING", bad, busy), ...extra });
  const given = answers(at({}), [file("a.rs")]);
  given["/api/pull/o/r/7/log/1"] = { lines: ["one", "two"] };
  given["/api/pull/o/r/7/act"] = { started: true };
  const { view, window, asked, sent } = await page("/pr/o/r/7", given);
  const merge = view.querySelector("#merge");
  const cards = (name) => card(view, name);
  const reads = async (extra) => {
    given["/api/pull/o/r/7"] = at(extra);
    given["/api/pull/o/r/7/head"] = { headRefOid: COMMIT, state: "OPEN", isDraft: false, reviewDecision: null, mergeStateStatus: "UNSTABLE", commits: checks("FAILURE"), ...extra };
    const before = asked.length;
    window.document.dispatchEvent(new window.Event("visibilitychange"));
    await settle(window);
    assert.ok(asked.slice(before).includes("GET /api/pull/o/r/7"));
  };
  button(cards("Checks"), "Log").click();
  await settle(window);
  const log = view.querySelector(".log");
  log.scrollTop = 40;
  button(cards("Checks"), "Re-run failed jobs").click();
  await settle(window);
  assert.match(cards("Checks").textContent, /Started again\./, "said, though the pull request was read again");
  button(merge, "Close").click();
  const login = view.querySelector("[aria-label='Reviewer to request']");
  login.focus();
  login.value = "c";
  // One check passed meanwhile, so all three are drawn anew.
  await reads({ commits: checks("FAILURE", bad, { ...busy, status: "COMPLETED", conclusion: "SUCCESS" }), reviewDecision: "APPROVED",
    latestReviews: { nodes: [{ databaseId: 9, state: "APPROVED", author: { login: "cy" } }] } });
  assert.match(cards("Checks").textContent, /Checks failed.*lint passed/s);
  assert.deepEqual([log.isConnected, log.scrollTop], [true, 40]);
  assert.match(cards("Checks").textContent, /Started again\./);
  assert.match(detail(view, "Reviewers").textContent, /cy approved/);
  assert.deepEqual([window.document.activeElement === login, login.value], [true, "c"]);
  assert.match(merge.textContent, /Close this pull request\?/);
  // The box shows how it now stands once the question is answered.
  assert.match(merge.textContent, /Some checks are still running\./);
  button(merge, "Cancel").click();
  assert.match(merge.textContent, /Some checks failed\./);

  // Why a review is dismissed is asked under it, which stays too. Once it is, the form goes, read again or not.
  view.querySelector("[aria-label='Dismiss the review of cy']").click();
  const why = view.querySelector("[aria-label='Why the review is dismissed']");
  await reads({ commits: checks("PENDING", bad, busy), reviewDecision: null, latestReviews: { nodes: [] } });
  assert.equal(window.document.activeElement, why);
  why.value = "stale";
  why.dispatchEvent(new window.Event("input"));
  given["/api/pull/o/r/7"] = [502, { error: "down" }];
  button(view, "Dismiss review").click();
  await settle(window);
  assert.deepEqual([sent.at(-1).body.action, why.isConnected], ["dismiss", false]);
  // What is said under a check goes with it.
  await reads({ commits: checks("SUCCESS", { ...bad, conclusion: "SUCCESS" }) });
  await reads({ commits: checks("FAILURE", bad) });
  assert.doesNotMatch(cards("Checks").textContent, /Started again/);
  assert.equal(log.isConnected, false);
});

test("a commit made here is not told of as another's", async () => {
  const [mine, theirs] = ["d".repeat(40), "e".repeat(40)];
  const suggested = thread({ id: "T1", comments: { totalCount: 1, nodes: [said("<p>use this</p>", { id: "PRRC_1", body: "```suggestion\nx\n```" })] } });
  const given = answers(pull({ headRefOid: COMMIT, reviewThreads: { totalCount: 1, nodes: [suggested] } }), [file("a.rs")]);
  // Each answer is as when it is asked for, and comes when it is let.
  const held = {};
  const { view, window } = await page("/pr/o/r/7", given, (w) => {
    const { fetch } = w;
    w.fetch = (url, options) => {
      const name = ["head", "suggestions"].find((end) => url.endsWith(`/${end}`));
      const answer = fetch(url, options);
      return name ? new Promise((done) => { held[name] = () => done(answer); }) : answer;
    };
  });
  const banner = view.querySelector(".banner");
  const look = (headRefOid) => {
    given["/api/pull/o/r/7/head"] = { headRefOid, state: "OPEN" };
    window.document.dispatchEvent(new window.Event("visibilitychange"));
  };
  const answered = async (name) => {
    held[name]();
    await settle(window);
  };
  given["/api/pull/o/r/7/suggestions"] = { commit: mine };
  // Asked before it is made, and answered after.
  look(COMMIT);
  const before = held.head;
  button(view, "Commit suggestion").click();
  button(view, "Commit").click();
  before();
  await settle(window);
  // Made, before the page is told that it is.
  look(mine);
  await answered("head");
  assert.equal(banner.hidden, true);
  look(COMMIT);
  await answered("suggestions");
  await answered("head");
  assert.deepEqual([banner.hidden, Boolean(button(view, "Committed"))], [true, true]);
  look(theirs);
  await answered("head");
  assert.match(banner.textContent, /^New commits were pushed\. /);
});

test("a banner says when the pull request changes while it is open", async () => {
  const given = answers(pull({ headRefOid: COMMIT }), [file("a.rs")]);
  given["/api/pull/o/r/7/head"] = { headRefOid: COMMIT, state: "OPEN" };
  const { view, window, asked } = await page("/pr/o/r/7", given);
  const banner = view.querySelector(".banner");
  const visible = () => window.document.dispatchEvent(new window.Event("visibilitychange"));
  visible();
  await settle(window);
  assert.equal(banner.hidden, true);
  given["/api/pull/o/r/7/head"] = { headRefOid: "d".repeat(40), state: "OPEN" };
  visible();
  await settle(window);
  assert.deepEqual([banner.hidden, banner.textContent], [false, "New commits were pushed. Reload"]);
  const before = asked.length;
  button(banner, "Reload").click();
  await settle(window);
  assert.ok(asked.slice(before).includes("GET /api/pull/o/r/7"));
  const fresh = view.querySelector(".banner");
  given["/api/pull/o/r/7/head"] = { headRefOid: COMMIT, state: "MERGED" };
  visible();
  await settle(window);
  assert.equal(fresh.textContent, "It was merged. Reload");
  const known = asked.length;
  visible();
  await settle(window);
  assert.equal(asked.length, known, "it is over, so not asked about again");
  given["/api/pull/o/r/7/head"] = [502, { error: "down" }];
  button(fresh, "Reload").click();
  await settle(window);
  visible();
  await settle(window);
  assert.equal(view.querySelector(".banner").hidden, true);
  // While GitHub's limit is used up it is not asked again: each asking counts against it.
  given["/api/pull/o/r/7/head"] = [429, { error: "limited", kind: "rate_limited", retry_after: 60 }];
  visible();
  await settle(window);
  const asks = asked.length;
  visible();
  await settle(window);
  assert.equal(asked.length, asks);

  // Checks that finish show without a reload, the card staying open; reviews with them.
  const running = { nodes: [{ commit: { statusCheckRollup: { state: "PENDING", tally: "one", running: true, contexts: { nodes: [{ __typename: "CheckRun", name: "lint", status: "IN_PROGRESS" }] } } } }] };
  const passed = { nodes: [{ commit: { statusCheckRollup: { state: "SUCCESS", tally: "two", running: false, contexts: { nodes: [{ __typename: "CheckRun", name: "lint", status: "COMPLETED", conclusion: "SUCCESS" }] } } } }] };
  const waits = answers(pull({ headRefOid: COMMIT, commits: running }), [file("a.rs")]);
  waits["/api/pull/o/r/7/head"] = { headRefOid: COMMIT, state: "OPEN", commits: running };
  const live = await page("/pr/o/r/7", waits);
  const card = () => [...live.view.querySelectorAll("details.card")].find((c) => /Checks/.test(c.textContent));
  card().open = true;
  const again = () => live.window.document.dispatchEvent(new live.window.Event("visibilitychange"));
  again();
  await settle(live.window);
  assert.match(card().textContent, /Checks running.*lint running/s);
  waits["/api/pull/o/r/7/head"] = { headRefOid: COMMIT, state: "OPEN", commits: passed };
  waits["/api/pull/o/r/7"] = pull({ headRefOid: COMMIT, commits: passed, reviewDecision: "APPROVED", latestReviews: { nodes: [{ state: "APPROVED", author: { login: "cy" } }] } });
  again();
  await settle(live.window);
  assert.match(card().textContent, /Checks passed.*lint passed/s);
  assert.equal(card().open, true);
  assert.equal(detailed(live.view), "Details approved");
  assert.match(detail(live.view, "Reviewers").textContent, /cy approved/);
  // Another's review, or what holds a merge up, shows as well; while GitHub works it out, nothing is read.
  const reads = () => live.asked.filter((a) => a === "GET /api/pull/o/r/7").length;
  const before2 = reads();
  waits["/api/pull/o/r/7/head"] = { headRefOid: COMMIT, state: "OPEN", commits: passed, isDraft: false, reviewDecision: "APPROVED", mergeStateStatus: "UNKNOWN" };
  again();
  await settle(live.window);
  assert.equal(reads(), before2);
  waits["/api/pull/o/r/7/head"] = { headRefOid: COMMIT, state: "OPEN", commits: passed, isDraft: false, reviewDecision: "CHANGES_REQUESTED", mergeStateStatus: "BLOCKED" };
  waits["/api/pull/o/r/7"] = pull({ headRefOid: COMMIT, commits: passed, reviewDecision: "CHANGES_REQUESTED", mergeStateStatus: "BLOCKED" });
  again();
  await settle(live.window);
  assert.match(live.view.querySelector("#merge").textContent, /Merging is blocked: changes were requested\./);
  again();
  await settle(live.window);
  assert.equal(reads(), before2 + 1, "once");
  // Read again and failing, the page stays as it was.
  waits["/api/pull/o/r/7/head"] = { headRefOid: COMMIT, state: "OPEN", commits: running };
  waits["/api/pull/o/r/7"] = [502, { error: "down" }];
  again();
  await settle(live.window);
  assert.match(card().textContent, /Checks passed/);
});

test("checks show as each ends, a failed one among them, and are asked about as often while any runs", async () => {
  const checks = (tally, state, running, last) => ({ nodes: [{ commit: { statusCheckRollup: { state, tally, running, contexts: { nodes: [
    { __typename: "CheckRun", name: "lint", status: "COMPLETED", conclusion: "FAILURE" }, { __typename: "CheckRun", name: "test", ...last }] } } } }] });
  const [going, done] = [checks("a", "FAILURE", true, { status: "IN_PROGRESS" }), checks("b", "FAILURE", false, { status: "COMPLETED", conclusion: "SUCCESS" })];
  const given = answers(pull({ headRefOid: COMMIT, commits: going }), [file("a.rs")]);
  given["/api/pull/o/r/7/head"] = { headRefOid: COMMIT, state: "OPEN", commits: going };
  let tick;
  const { view, window, asked } = await page("/pr/o/r/7", given, (w) => { w.setInterval = (f) => { tick = f; }; });
  await settle(window);
  const reads = (of) => asked.filter((a) => a === `GET /api/pull/o/r/7${of}`).length;
  const ticked = async () => {
    tick();
    await settle(window);
    return [reads("/head"), reads("")];
  };
  assert.deepEqual(await ticked(), [1, 1]);
  assert.match(card(view, "Checks").textContent, /test running/);
  given["/api/pull/o/r/7/head"].commits = done;
  given["/api/pull/o/r/7"] = pull({ headRefOid: COMMIT, commits: done });
  assert.deepEqual(await ticked(), [2, 2]);
  assert.match(card(view, "Checks").textContent, /test passed/);
  // With none running it is every minute, and what GitHub makes of them all is not read again for.
  given["/api/pull/o/r/7/head"].commits = checks("b", "ERROR", false, {});
  assert.deepEqual(await ticked(), [2, 2]);
  assert.deepEqual(await ticked(), [3, 2]);
});

test("what the reader does to a pull request is no news, and the newest read of it is what shows", async () => {
  const at = (extra) => pull({ id: "P1", headRefOid: COMMIT, mergeStateStatus: "CLEAN", viewerCanUpdate: true, repository: { viewerPermission: "WRITE", squashMergeAllowed: true }, ...extra });
  const given = answers(at(), [file("a.rs")]);
  const head = "/api/pull/o/r/7/head";
  const { view, window } = await page("/pr/o/r/7", given);
  const [merge, banner] = [view.querySelector("#merge"), view.querySelector(".banner")];
  const look = async (now) => {
    given[head] = now;
    window.document.dispatchEvent(new window.Event("visibilitychange"));
    await settle(window);
    return banner.hidden ? null : banner.textContent;
  };
  /** Presses what closes or merges, whose answer waits until it is given. */
  const press = (label, yes) => {
    let done;
    given["/api/pull/o/r/7/act"] = new Promise((answer) => { done = answer; });
    button(merge, label).click();
    if (yes) button(merge, yes).click();
    return done;
  };
  const chip = () => view.querySelector("header .chip").textContent;

  // GitHub knows it before the page does.
  let answer = press("Close", "Close");
  assert.equal(await look({ headRefOid: COMMIT, state: "CLOSED" }), null);
  given["/api/pull/o/r/7"] = at({ state: "CLOSED" });
  answer({ state: "closed" });
  await settle(window);
  assert.equal(chip(), "closed");
  // Asked before it was done, and answered after: with how it was, or is.
  for (const [label, yes, state, said] of [["Reopen", null, "OPEN", "CLOSED"], ["Close", "Close", "CLOSED", "CLOSED"], ["Reopen", null, "OPEN", "OPEN"]]) {
    let late;
    await look(new Promise((then) => { late = then; }));
    given["/api/pull/o/r/7"] = at({ state });
    press(label, yes)({ state: state.toLowerCase() });
    await settle(window);
    late({ headRefOid: COMMIT, state: said });
    await settle(window);
    assert.deepEqual([chip(), banner.hidden], [state.toLowerCase(), true]);
  }

  // What someone else did is told, until the page shows it: then it is looked at again.
  assert.equal(await look({ headRefOid: COMMIT, state: "CLOSED" }), "It was closed. Reload");
  given["/api/pull/o/r/7"] = at({ state: "CLOSED" });
  given["/api/pull/o/r/7/act"] = { isDraft: true };
  button(merge, "Convert to draft").click();
  await settle(window);
  assert.deepEqual([chip(), banner.hidden], ["closed", true]);
  assert.equal(await look({ headRefOid: COMMIT, state: "OPEN" }), "It was reopened. Reload");

  // A read asked for before the merge is answered last.
  const two = answers(at(), [file("a.rs")]);
  const other = await page("/pr/o/r/7", two);
  let stale;
  two["/api/pull/o/r/7"] = new Promise((then) => { stale = then; });
  two[head] = { headRefOid: COMMIT, state: "OPEN", mergeStateStatus: "UNSTABLE" };
  other.window.document.dispatchEvent(new other.window.Event("visibilitychange"));
  await settle(other.window);
  two["/api/pull/o/r/7"] = at({ state: "MERGED" });
  two["/api/pull/o/r/7/act"] = { merged: true };
  const box = other.view.querySelector("#merge");
  button(box, "Merge").click();
  button(box, "Merge").click();
  await settle(other.window);
  assert.match(box.textContent, /Merged into main\./);
  stale(at({ mergeStateStatus: "UNSTABLE" }));
  await settle(other.window);
  assert.match(box.textContent, /Merged into main\./);
  assert.equal(other.view.querySelector("header .chip").textContent, "merged");
});

test("a banner says when others comment while the pull request is open", async () => {
  const seen = pull({ headRefOid: COMMIT, comments: { totalCount: 1, nodes: [said("<p>old</p>", { id: "IC_1" })] }, reviews: { totalCount: 0, nodes: [] } });
  const given = answers(seen, [file("a.rs")]);
  const by = (id, login, extra = {}) => ({ id, viewerDidAuthor: false, author: { login }, ...extra });
  const head = (comments, reviews = [], extra = {}) => ({ headRefOid: COMMIT, state: "OPEN", commits: seen.commits, comments: { nodes: comments }, reviews: { nodes: reviews }, ...extra });
  const { view, window } = await page("/pr/o/r/7", given);
  const banner = view.querySelector(".banner");
  const look = async (now) => {
    given["/api/pull/o/r/7/head"] = now;
    window.document.dispatchEvent(new window.Event("visibilitychange"));
    await settle(window);
    return banner.hidden ? null : banner.textContent;
  };
  assert.equal(await look(head([by("IC_1", "ann")])), null, "what is on the page is no news");
  assert.equal(await look(head([by("IC_1", "ann"), by("IC_2", "me", { viewerDidAuthor: true })])), null, "nor what the reader said");
  assert.equal(await look(head([by("IC_3", "bo")])), "bo commented. ReloadLater");
  assert.equal(await look(head([by("IC_3", "bo")], [by("PRR_1", "cy", { state: "COMMENTED" })])), "2 new comments. ReloadLater");
  button(banner, "Later").click();
  assert.equal(await look(head([by("IC_3", "bo")], [by("PRR_1", "cy", { state: "COMMENTED" })])), null, "put off, they are not told again");
  assert.equal(await look(head([], [by("PRR_2", "cy", { state: "APPROVED" })])), "cy approved this. ReloadLater");
  // New commits are told over them, and are not put off.
  assert.equal(await look(head([by("IC_4", "bo")], [], { headRefOid: "d".repeat(40) })), "New commits were pushed. Reload");
});

test("lists read more, outdated threads show their code, and what is on GitHub is linked", async () => {
  // A list with more than it shows reads the rest 50 at a time.
  const first = { issueCount: 3, pageInfo: { hasNextPage: true, endCursor: "Y3Vyc29yOjI=" }, nodes: [row(1), row(2)] };
  const given = { "/api/search?q=fix": { found: first } };
  given["/api/search?q=fix&after=Y3Vyc29yOjI%3D"] = { found: { issueCount: 3, pageInfo: { hasNextPage: false }, nodes: [row(3), null] } };
  const found = await page("/search?q=fix", given);
  const more = button(found.view, "Load more (1 left)");
  more.click();
  await settle(found.window);
  assert.deepEqual([...found.view.querySelectorAll("a.row")].map((a) => a.getAttribute("href")), ["/pr/o/r/1", "/pr/o/r/2", "/pr/o/r/3"]);
  assert.equal(button(found.view, "Load more (0 left)"), undefined);
  assert.doesNotMatch(found.view.textContent, /more on GitHub|Load more/);
  // The first page's lists read more by what finds them again.
  const lists = { requested: { issueCount: 60, pageInfo: { hasNextPage: true, endCursor: "c1" }, nodes: [row(1)] }, mine: none, reviewed: none };
  const next = "/api/search?q=is%3Aopen+sort%3Aupdated-desc+review-requested%3Ame&after=c1";
  const home = await page("/", { "/api/me": { login: "me" }, "/api/pulls": lists, [next]: [502, { error: "GitHub said 502" }] });
  button(home.view, "Load more (59 left)").click();
  await settle(home.window);
  assert.ok(home.asked.includes(`GET ${next}`));
  assert.match(home.view.textContent, /GitHub said 502/);

  // An outdated thread shows the last lines it was on; its older comments are a link.
  const hunk = "@@ -1,6 +1,6 @@\n one\n two\n three\n-four\n+FOUR\n five";
  const old = thread({ isOutdated: true, hunk: { nodes: [{ diffHunk: hunk }] },
    comments: { totalCount: 3, nodes: [said("<p>why?</p>", { url: "https://github.com/o/r/pull/7#discussion_r1" })] } });
  const p = pull({ id: "P1", headRefOid: COMMIT, baseRefOid: "b".repeat(40), reviewThreads: { totalCount: 4, nodes: [old, thread()] } });
  const files = [file("a.rs"), file("art.svg")];
  const { view, window } = await page("/pr/o/r/7", answers(p, files));
  const [stale, here] = view.querySelectorAll("details.thread");
  assert.deepEqual([...stale.querySelectorAll(".was .ln")].map((l) => [l.className, l.textContent]),
    [["ln", "three"], ["ln del", "-four"], ["ln add", "+FOUR"], ["ln", "five"]]);
  assert.equal(here.querySelector(".was"), null);
  const links = [...view.querySelectorAll("a[target=_blank]")].map((a) => [a.textContent, a.getAttribute("href")]);
  for (const link of [
    ["2 more on GitHub", "https://github.com/o/r/pull/7#discussion_r1"],
    ["Older comments are on GitHub.", "https://github.com/o/r/pull/7"],
    ["2 more review threads are on GitHub.", "https://github.com/o/r/pull/7/files"],
    ["1 more files are on GitHub.", "https://github.com/o/r/pull/7/files"],
  ]) assert.ok(links.some((l) => l[0] === link[0] && l[1] === link[1]), link[0]);

  // An image with a diff (an svg) shows its pictures when asked.
  const svg = view.querySelectorAll(".file")[1];
  const toggle = button(svg, "Show image");
  assert.equal(svg.querySelector("img"), null);
  toggle.click();
  assert.deepEqual([...svg.querySelectorAll("img")].map((i) => i.alt), ["Before: art.svg", "After: art.svg"]);
  assert.deepEqual([toggle.textContent, toggle.getAttribute("aria-expanded")], ["Hide image", "true"]);
  toggle.click();
  assert.deepEqual([svg.querySelector("img"), toggle.textContent], [null, "Show image"]);
  assert.ok(svg.querySelector(".ln"), "its diff stays");

  // Who can be asked to review is asked for again when it could not be read.
  card(view, "Details").open = true;
  await settle(window);
  assert.equal(detail(view, "Reviewers").querySelectorAll("datalist option").length, 0);
});

test("changed words are marked, and comments and strings go on over lines", async () => {
  const PATCHW = [
    "@@ -1,6 +1,6 @@",
    " /* a comment",
    "-   let total = count(items); */",
    "+   let total = count(things, 2); */",
    "-fn old() { /* gone",
    "+entirely different words here",
    " still */ let x = 1;",
    "@@ -20,2 +20,2 @@",
    " in a comment? no: a hunk starts anew",
    "-let a = one(x) + rest;",
    "+let a = 12*\"b\" + rest;",
  ].join("\n");
  const p = pull({ id: "P1", headRefOid: COMMIT, reviewThreads: { totalCount: 0, nodes: [] } });
  const { view, made } = await page("/pr/o/r/7", answers(p, [file("a.rs", { patch: PATCHW })]));
  const lines = [...view.querySelectorAll(".file .ln")];
  const shown = (line) => [...line.querySelector(".c").childNodes].map((n) => (n.nodeType === 3 ? n.textContent
    : `[${n.className || n.localName}:${[...n.childNodes].map((c) => (c.nodeType === 3 ? c.textContent : `<${c.textContent}>`)).join("")}]`)).join("");
  // The comment begun on the first line goes on through the lines of both sides.
  assert.equal(shown(lines[0]), "[tc:/* a comment]");
  assert.equal(shown(lines[1]), "[tc:   let total = count(][w:<items>][tc:); */]");
  assert.equal(shown(lines[2]), "[tc:   let total = count(][w:<things, 2>][tc:); */]");
  // Lines that share too little are not one line changed: no words are marked.
  assert.equal(shown(lines[3]), "[tk:fn] old() { [tc:/* gone]");
  assert.equal(shown(lines[4]), "entirely different words here");
  // The line after is read as the new side's, which is in no comment.
  assert.equal(shown(lines[5]), "still */ [tk:let] x = [tn:1];");
  assert.equal(shown(lines[6]), "[tk:in] a comment? no: a hunk starts anew");
  // One mark is over all that a change covers: a number, a string, and what is between them.
  assert.equal(shown(lines[7]), "[tk:let] a = [w:one(x)] + rest;");
  assert.equal(shown(lines[8]), "[tk:let] a = [w:<12>*<\"b\">] + rest;");

  assert.deepEqual(made.wordChanges("let a = one(x);", "let a = two(x, y);"), [[[8, 11]], [[8, 11], [13, 16]]]);
  assert.deepEqual(made.wordChanges("same", "same"), [[], []]);
  assert.deepEqual(made.wordChanges("", "x"), [[], []]);
  const long = "x ".repeat(150);
  assert.deepEqual(made.wordChanges(long, `${long}y`), [[], []], "too long to compare");

  // Strings of three quotes go on over lines; keywords are the file's language's.
  const run = (lines, path) => {
    const carry = {};
    return lines.map((text) => made.highlight(text, made.grammar(path), carry)
      .map((part) => (typeof part === "string" ? part : `[${part.className}:${part.textContent}]`)).join(""));
  };
  assert.deepEqual(run(['x = """one', "two", 'three""" + 1', "", "y = '''z'''"], "a.py"),
    ['x = [ts:"""one]', "[ts:two]", '[ts:three"""] + [tn:1]', "", "y = [ts:'''z''']"]);
  assert.deepEqual(run(["/* a", "", "b */ end"], "a.go"), ["[tc:/* a]", "", "[tc:b */] end"]);
  assert.deepEqual(run(["type end in fn"], "a.rs"), ["[tk:type] end [tk:in] [tk:fn]"]);
  assert.deepEqual(run(["type end in fn"], "a.rb"), ["type [tk:end] [tk:in] [tk:fn]"]);
  assert.deepEqual(run(["SELECT a FROM t"], "q.sql"), ["[tk:SELECT] a [tk:FROM] t"]);
  assert.deepEqual(run(["if true then null"], "a.json"), ["if [tk:true] then [tk:null]"]);
  assert.deepEqual(run(["func main() { defer f() }"], "main.go"), ["[tk:func] main() { [tk:defer] f() }"]);
  assert.deepEqual(run(["public void run() {}"], "A.java"), ["[tk:public] [tk:void] run() {}"]);
  assert.deepEqual(run(["if x; then echo; fi"], "run.sh"), ["[tk:if] x; [tk:then] echo; [tk:fi]"]);
  assert.deepEqual(run(["const f = async () => null"], "a.ts"), ["[tk:const] f = [tk:async] () => [tk:null]"]);
});

test("a pull request is edited, assigned, closed, reopened, and merged with its message", async () => {
  const repository = { mergeCommitAllowed: true, squashMergeAllowed: true, rebaseMergeAllowed: false, viewerPermission: "WRITE" };
  const p = pull({ id: "P1", headRefOid: COMMIT, title: "Old title", body: "old *text*", bodyHTML: "<p>old <em>text</em></p>", viewerCanUpdate: true,
    assignees: { nodes: [{ login: "ann" }] }, headRef: { id: "R1" }, isCrossRepository: false, repository, mergeStateStatus: "CLEAN" });
  const given = answers(p, [file("a.rs")]);
  const { view, sent, window } = await page("/pr/o/r/7", given);

  // The title and description are edited under the header, and show as GitHub then has them.
  button(view.querySelector("header"), "Edit title, description, or base").click();
  const form = view.querySelector("header .edit");
  assert.deepEqual([form.querySelector("input").value, form.querySelector("textarea").value], ["Old title", "old *text*"]);
  // Not beside themselves as they were.
  const seen = () => [view.querySelector("h1"), card(view, "Description")].map((part) => !part.closest("[hidden]"));
  assert.deepEqual(seen(), [false, false]);
  button(form, "Cancel").click();
  assert.deepEqual([view.querySelector("header .edit"), seen()], [null, [true, true]], "nothing was changed, so nothing is asked");
  for (const field of ["input", "textarea", "select"]) {
    button(view.querySelector("header"), "Edit title, description, or base").click();
    const other = view.querySelector("header .edit");
    if (field === "select") other.querySelector(field).append(new window.Option("next", "next", true, true));
    else other.querySelector(field).value = "Changed";
    button(other, "Cancel").click();
    assert.match(other.textContent, /Discard your edit\?/, field);
    button(other.querySelector(".sure"), "Cancel").click();
    assert.ok(button(other, "Save"), "it goes on");
    button(other, "Cancel").click();
    button(other, "Discard").click();
    assert.deepEqual([view.querySelector("header .edit"), seen()], [null, [true, true]]);
  }
  button(view.querySelector("header"), "Edit title, description, or base").click();
  view.querySelector("header .edit input").value = "New `title`";
  view.querySelector("header .edit textarea").value = "";
  given["/api/pull/o/r/7/act"] = { title: "New `title`", body: "", bodyHTML: "" };
  button(view.querySelector("header .edit"), "Save").click();
  await settle(window);
  assert.deepEqual(sent.at(-1).body, { action: "edit", title: "New `title`", title_was: "Old title", body: "", was: "old *text*" });
  assert.deepEqual([view.querySelector("h1").textContent, view.querySelector("h1 code").textContent], ["New title #7", "title"]);
  assert.equal(window.document.title, "New `title` #7");
  assert.ok(![...view.querySelectorAll("summary")].some((s) => s.textContent === "Description"), "an empty description is not shown");
  assert.ok(button(view.querySelector("header"), "Edit title, description, or base"));

  // Assignees: offered once the details open, added, taken off, and one GitHub will not take.
  const row = detail(view, "Assignees");
  assert.equal(detailed(view), "Details changes requested, assigned to ann");
  given["/api/pull/o/r/7/people"] = ["ann", "bo"];
  card(view, "Details").open = true;
  await settle(window);
  assert.deepEqual([...row.querySelectorAll("datalist option")].map((o) => o.value), ["bo"]);
  button(row, "Assign").click();
  assert.equal(sent.at(-1).body.action, "edit", "nothing typed, nothing sent");
  row.querySelector("input").value = "@bo";
  given["/api/pull/o/r/7/act"] = ["ann", "bo"];
  button(row, "Assign").click();
  await settle(window);
  assert.deepEqual(sent.at(-1).body, { action: "assignee", login: "bo", on: true });
  assert.equal(detailed(view), "Details changes requested, 2 assignees");
  given["/api/pull/o/r/7/act"] = ["bo"];
  row.querySelector("[aria-label='Unassign ann']").click();
  await settle(window);
  assert.deepEqual(sent.at(-1).body, { action: "assignee", login: "ann", on: false });
  row.querySelector("input").value = "stranger";
  button(row, "Assign").click();
  await settle(window);
  assert.match(row.textContent, /stranger can not be assigned\./);

  // Closing asks first; opening again does not.
  const merge = view.querySelector("#merge");
  given["/api/pull/o/r/7/act"] = { state: "closed" };
  button(merge, "Close").click();
  assert.equal(merge.querySelector(".sure span").textContent, "Close this pull request?");
  button(merge.querySelector(".sure"), "Close").click();
  await settle(window);
  assert.deepEqual(sent.at(-1).body, { action: "state", open: false });
  assert.equal(view.querySelector("header .chip").textContent, "closed");
  given["/api/pull/o/r/7/act"] = { state: "open" };
  button(merge, "Reopen").click();
  await settle(window);
  assert.deepEqual(sent.at(-1).body, { action: "state", open: true });
  assert.equal(view.querySelector("header .chip").textContent, "open");

  // A squash offers its title and message, and to delete the branch after.
  merge.querySelector("select").value = "SQUASH";
  button(merge, "Merge").click();
  const asked = merge.querySelector(".sure");
  assert.equal(asked.querySelector("input[type=text]").value, "New `title` (#7)");
  asked.querySelector("textarea").value = "Why it changed.";
  asked.querySelector("input[type=checkbox]").checked = true;
  given["/api/pull/o/r/7/act"] = { merged: true, branch: { deleted: true } };
  button(asked, "Merge").click();
  await settle(window);
  assert.deepEqual(sent.at(-1).body, { action: "merge", method: "SQUASH", commit: COMMIT, into: "main", title: "New `title` (#7)", message: "Why it changed.", tidy: true });
  assert.match(merge.textContent, /Merged into main\.The branch fix is deleted\./);
  assert.equal(button(merge, "Reopen"), undefined, "a merged one is not reopened");

  // One the user may not change has no Edit, Close, or assigning; its assignees still show.
  const read = { ...repository, viewerPermission: "READ" };
  const other = await page("/pr/o/r/7", answers(pull({ assignees: { nodes: [{ login: "ann" }] }, labels: { nodes: [{ name: "bug" }] }, viewerDidAuthor: true, repository: read, mergeStateStatus: "CLEAN" }), [file("a.rs")]));
  // Nor labels to change, reviewers to ask, or jobs to run again; and no one approves their own.
  const tags = detail(other.view, "Labels");
  assert.deepEqual([tags.querySelector("select"), tags.querySelector(".label button"), tags.querySelector(".label").textContent], [null, null, "bug"]);
  assert.deepEqual(["Take back", "Approve", "Request changes"].map((label) => button(other.view, label)), [undefined, undefined, undefined]);
  assert.ok(button(other.view.querySelector("#review"), "Comment"));
  const none = await page("/pr/o/r/7", answers(pull({ repository: read, reviewRequests: { nodes: [] }, latestReviews: { nodes: [] } }), [file("a.rs")]));
  assert.equal(card(none.view, "Details").hidden, true);
  assert.equal(button(other.view, "Edit title and description"), undefined);
  assert.equal(button(other.view.querySelector("#merge"), "Close"), undefined);
  const shown = detail(other.view, "Assignees");
  assert.deepEqual([shown.querySelector("input"), shown.querySelector(".label button"), shown.querySelector(".label").textContent], [null, null, "ann"]);
  // A merge commit's title is GitHub's unless written; the people offered are asked for again when they could not be read.
  const plain = pull({ id: "P1", headRefOid: COMMIT, viewerCanUpdate: true, repository, mergeStateStatus: "CLEAN" });
  const third = await page("/pr/o/r/7", answers(plain, [file("a.rs")]));
  third.view.querySelector("#merge select").value = "MERGE";
  button(third.view.querySelector("#merge"), "Merge").click();
  const step = third.view.querySelector("#merge .sure");
  assert.deepEqual([step.querySelector("input[type=text]").value, step.querySelector("input[type=checkbox]")], ["", null]);
  card(third.view, "Details").open = true;
  await settle(third.window);
  assert.equal(detail(third.view, "Assignees").querySelectorAll("datalist option").length, 0);
});

test("a page not found offers to install the app", async () => {
  const install = "https://github.com/apps/x/installations/new";
  const lost = await page("/pr/o/r/7", { "/api/me": { login: "me", repositories: install } });
  await settle(lost.window);
  assert.match(lost.view.querySelector("[role=alert]").textContent, /no \/api\/pull\/o\/r\/7/);
  const link = lost.view.querySelector("a.button");
  assert.deepEqual([link.textContent, link.getAttribute("href")], ["Install the app on this repository", install]);
  const code = await page("/code/o/r", { "/api/me": { login: "me", repositories: install } });
  await settle(code.window);
  assert.equal(code.view.querySelector("a.button").getAttribute("href"), install);
  // Without the app's address, or for another failure, only trying again.
  const unknown = await page("/pr/o/r/7", { "/api/me": { login: "me" } });
  await settle(unknown.window);
  assert.equal(unknown.view.querySelector("a.button"), null);
  const down = await page("/pr/o/r/7", { "/api/pull/o/r/7": [502, { error: "down" }], "/api/me": { login: "me", repositories: install } });
  await settle(down.window);
  assert.equal(down.view.querySelector("a.button"), null);
});

test("code is highlighted by the file's kind", async () => {
  const { made } = await page("/", { "/api/me": [401, {}], "/api/pulls": [401, {}] });
  const marks = (text, path) => made.highlight(text, made.grammar(path))
    .map((p) => (typeof p === "string" ? p : `[${p.className}:${p.textContent}]`)).join("");
  assert.equal(marks('let x = "a\\"b" + 0x1F; // done', "a.rs"), '[tk:let] x = [ts:"a\\"b"] + [tn:0x1F]; [tc:// done]');
  assert.equal(marks("fn f<'a>(c: char) -> u8 { 'x' as u8 }", "a.rs"), "[tk:fn] f<'a>(c: char) -> u8 { [ts:'x'] [tk:as] u8 }");
  assert.equal(marks("def f(): return 'it''s' # no", "a.py"), "[tk:def] f(): [tk:return] [ts:'it'][ts:'s'] [tc:# no]");
  assert.equal(marks("select 1 -- why", "q.sql"), "[tk:select] [tn:1] [tc:-- why]");
  assert.equal(marks("a /* b */ c", "x.css"), "a [tc:/* b */] c");
  // Prose has apostrophes and slashes, which start nothing.
  assert.equal(marks("a tab's name, `x's` and 2 */ /* it's", "a.md"), "a tab's name, [ts:`x's`] and 2 */ /* it's");
  assert.equal(marks("## It's `x`", "a.md"), "[tk:## It's `x`]");
  assert.equal(marks("  - one # two", "a.md"), "[tk:  -] one # two");
  assert.equal(marks("a <!-- b", "a.md"), "a [tc:<!-- b]");
  assert.equal(marks("<a href=\"/x\" id='y'>Don't</a>", "a.html"), "<[tk:a] href=[ts:\"/x\"] id=[ts:'y']>Don't</[tk:a]>");
  assert.equal(marks("name: don't 'do' 1", "a.yml"), "name: don't [ts:'do'] [tn:1]");
  const carry = {};
  made.highlight("a <!-- b", made.grammar("a.md"), carry);
  assert.equal(made.highlight("c --> d", made.grammar("a.md"), carry)[0].textContent, "c -->", "a comment goes on over lines");
  assert.equal(made.grammar("README"), null);
  assert.equal(marks("let", "README"), "let");
  assert.equal(marks("x".repeat(2001), "a.rs").length, 2001, "long lines are left plain");
});

test("unchanged lines are shown, and images before and after", async () => {
  const p = pull({ id: "P1", headRefOid: COMMIT, baseRefOid: "b".repeat(40), reviewThreads: { totalCount: 0, nodes: [] } });
  // Without the mark that the file ends with the last hunk.
  const goesOn = PATCH.replace(/\n\\.*$/, "");
  const files = [file("a.rs", { patch: goesOn }), file("logo.png", { patch: undefined, from: "old.png", status: "renamed" }), file("new.svg", { patch: undefined, status: "added" })];
  const given = answers(p, files);
  // The base branch moved on: the changes start at an older commit.
  given[`/api/pull/o/r/7/base?from=${"b".repeat(40)}&to=${COMMIT}`] = { base: "e".repeat(40) };
  const { view, window, made } = await page("/pr/o/r/7", given, (w) => {
    const fetch = w.fetch;
    w.fetch = async (url, options) => {
      if (url === `/api/pull/o/r/7/raw?path=a.rs&ref=${COMMIT}`) {
        w.rawAsked = (w.rawAsked || 0) + 1;
        if (w.rawAsked === 1) return { ok: false, status: 502, json: async () => ({ error: "GitHub said 502" }) };
        const lines = Array.from({ length: 25 }, (_, k) => `line ${k + 1}`).join("\n");
        return { ok: true, status: 200, text: async () => lines };
      }
      return fetch(url, options);
    };
  });
  const a = view.querySelector(".file");
  // A short gap opens whole, and the column fits the largest line number.
  const [between, below] = a.querySelectorAll(".gap");
  assert.equal(between.textContent, "17 unchanged lines fn f() {");
  const digits = () => a.querySelector(".diff").style.getPropertyValue("--digits");
  assert.equal(digits(), "2");
  between.querySelector("button").click();
  await settle(window);
  assert.match(a.textContent, /GitHub said 502/);
  // Lines that could not be read are in the file on GitHub.
  assert.equal(between.querySelector("[role=status] a").href, `https://github.com/o/r/blob/${COMMIT}/a.rs`);
  between.querySelector("button").click();
  await settle(window);
  assert.deepEqual([between.textContent, between.querySelector("button")], ["fn f() {", null]);
  // What follows the last hunk is of unknown length until it is asked for.
  assert.equal(below.textContent, "More of the file");
  below.querySelector("button").click();
  await settle(window);
  assert.equal(below.parentNode, null, "the file ended within 20 lines");
  assert.equal(a.querySelector(".diff").lastElementChild.previousElementSibling.textContent, "25line 25");
  // Added and removed lines are told by a sign as well as a color.
  const signs = [...a.querySelectorAll(".ln")].map((l) => l.querySelector(".s").textContent);
  assert.ok(signs.includes("+") && signs.includes("-") && signs.includes(""), signs.join("|"));

  // A line's indent is kept, so the rest of it wraps under where its code starts.
  const indents = (text) => {
    const cell = made.code(text, null);
    return [cell.style.getPropertyValue("--tabs"), cell.style.getPropertyValue("--spaces"), cell.textContent];
  };
  assert.deepEqual(indents("\t\t  x y"), ["2", "2", "\t\t  x y"]);
  assert.deepEqual(indents("x"), ["", "", "x"]);
  assert.deepEqual(indents(""), ["", "", ""]);
  assert.ok(made.code("", null).querySelector("br"), "an empty line is copied as one, without a space");
  // A long first word is held to its indent, whatever it is part of.
  const held = (text, path) => {
    const cell = made.code(text, made.grammar(path));
    return [cell.querySelector(".indent")?.textContent, cell.textContent === text];
  };
  assert.deepEqual(held("\t  self.a_name_as_long_as_the_line(x)", "a.rs"), ["\t  ", true]);
  assert.deepEqual(held('    "a string as long as the line"', "a.rs"), [undefined, true]);
  assert.deepEqual(held('    "a_string_as_long_as_the_line"', "a.rs"), ["    ", true]);
  assert.deepEqual(held("a_name_as_long_as_the_line_is", "a.rs"), [undefined, true]);
  // Code set in by 4 spaces a level is told from that by 2, for a phone to draw it narrower.
  const set = async (...indents) => {
    const patch = `@@ -1,1 +1,${indents.length} @@\n${indents.map((n) => `+${" ".repeat(n)}x`).join("\n")}`;
    const { view } = await page("/pr/o/r/7", answers(p, [file("a.rs", { patch })]));
    return view.querySelector(".file .diff").classList.contains("fours");
  };
  assert.deepEqual([await set(0, 4, 8, 5, 5, 5, 12), await set(4, 8, 2), await set(2, 4, 6), await set(0, 0)], [true, false, false, false]);

  // Long lines wrap unless that is turned off, which the next visit keeps.
  const wrap = view.querySelector(".wrap input");
  const list = a.parentElement;
  assert.ok(wrap.checked && !list.classList.contains("nowrap"));
  wrap.checked = false;
  wrap.dispatchEvent(new window.Event("change"));
  assert.ok(list.classList.contains("nowrap"));
  assert.equal(window.localStorage.getItem("detente:wrap"), "off");
  const shown = [...a.querySelectorAll(".ln")].map((l) => l.textContent);
  assert.ok(shown.includes("4line 4") && shown.includes("20line 20") && !shown.includes("21line 21"), shown.join("|"));
  assert.equal(window.rawAsked, 2);

  const [, logo, svg] = view.querySelectorAll(".file");
  const images = (f) => [...f.querySelectorAll("img")].map((i) => [i.alt, i.getAttribute("src")]);
  assert.deepEqual(images(logo), [
    ["Before: old.png", `/api/pull/o/r/7/raw?path=old.png&ref=${"e".repeat(40)}`],
    ["After: logo.png", `/api/pull/o/r/7/raw?path=logo.png&ref=${COMMIT}`],
  ]);
  // A tap opens one at its own size, and those a phone is too narrow for have a line each.
  assert.deepEqual([...logo.querySelectorAll("figure a")].map((a) => [a.getAttribute("href"), a.target]), images(logo).map(([, src]) => [src, "_blank"]));
  const loads = (img, naturalWidth, naturalHeight) => {
    Object.defineProperties(img, { naturalWidth: { value: naturalWidth }, naturalHeight: { value: naturalHeight } });
    img.dispatchEvent(new window.Event("load"));
    return img.closest("figure").classList.contains("wide");
  };
  assert.deepEqual([loads(logo.querySelector("img"), 1200, 564), loads(svg.querySelector("img"), 40, 20)], [true, false]);
  assert.deepEqual(images(svg).map((i) => i[0]), ["After: new.svg"]);
  assert.equal(svg.querySelector("figure a").href, `https://github.com/o/r/blob/${COMMIT}/new.svg`, "the site shows its text by itself");
  // One that can not be shown is on GitHub.
  svg.querySelector("img").dispatchEvent(new window.Event("error"));
  assert.equal(svg.querySelector("figure a").href, `https://github.com/o/r/blob/${COMMIT}/new.svg`);
});

test("a file is commented on and viewed whole, and the conversation says what happened", async () => {
  const at = (day) => `2019-01-${String(day).padStart(2, "0")}T00:00:00Z`;
  const ann = { login: "ann" };
  const b = { oid: "b".repeat(40), abbreviatedOid: "bbbbbbb" };
  const timelineItems = { nodes: [
    { __typename: "PullRequestCommit", commit: { oid: "a".repeat(40), abbreviatedOid: "aaaaaaa", messageHeadline: "add `f`", committedDate: at(1), author: { name: "Ann", user: null } } },
    { __typename: "PullRequestCommit", commit: { ...b, messageHeadline: "more", committedDate: at(2), author: { name: "Ann", user: ann } } },
    { __typename: "PullRequestCommit", commit: { ...b, messageHeadline: "less", committedDate: at(2), author: null } },
    { __typename: "HeadRefForcePushedEvent", createdAt: at(3), actor: ann, beforeCommit: null, afterCommit: b },
    { __typename: "ReviewRequestedEvent", createdAt: at(4), actor: ann, requestedReviewer: { name: "core" } },
    { __typename: "ReviewRequestedEvent", createdAt: at(5), actor: null, requestedReviewer: null },
    { __typename: "ReviewRequestedEvent", createdAt: at(6), actor: ann, requestedReviewer: { login: "bo" } },
    { __typename: "LabeledEvent", createdAt: at(7), actor: ann, label: { name: "bug" } },
    { __typename: "UnlabeledEvent", createdAt: at(8), actor: ann, label: { name: "bug" } },
    { __typename: "ReadyForReviewEvent", createdAt: at(9), actor: ann },
    { __typename: "ConvertToDraftEvent", createdAt: at(10), actor: ann },
    { __typename: "RenamedTitleEvent", createdAt: at(11), actor: ann, previousTitle: "a", currentTitle: "`b`" },
    { __typename: "ReviewDismissedEvent", createdAt: at(11), actor: ann, dismissalMessage: "stale", review: { author: { login: "bo" } } },
    { __typename: "BaseRefChangedEvent", createdAt: at(11), actor: ann, previousRefName: "main", currentRefName: "next" },
    { __typename: "AutoSquashEnabledEvent", createdAt: at(11), actor: ann },
    { __typename: "AutoMergeDisabledEvent", createdAt: at(11), actor: ann, reason: "Head changed" },
    { __typename: "AddedToMergeQueueEvent", createdAt: at(11), actor: ann },
    { __typename: "RemovedFromMergeQueueEvent", createdAt: at(11), actor: ann, reason: null },
    { __typename: "ClosedEvent", createdAt: at(12), actor: ann },
    { __typename: "ReopenedEvent", createdAt: at(13), actor: ann },
    { __typename: "MergedEvent", createdAt: at(14), actor: ann, mergeRefName: "main" },
    { __typename: "ClosedEvent", createdAt: at(14), actor: ann },
    { __typename: "SomethingNew", createdAt: at(15) },
  ] };
  const p = pull({ id: "P1", headRefOid: COMMIT, timelineItems, reviewThreads: { totalCount: 0, nodes: [] } });
  const files = [file("a.rs"), file("dir/gone it.rs", { status: "removed" })];
  const given = { ...answers(p, files),
    "/api/pull/o/r/7/file": said("<p>whole</p>", { id: "C9" }),
    "/api/pull/o/r/7/threads": [{ id: "T9", comment: "C9" }] };
  const raws = (w) => {
    const fetch = w.fetch;
    w.fetch = async (url, options) => {
      if (!url.startsWith("/api/pull/o/r/7/raw?")) return fetch(url, options);
      const lines = Array.from({ length: w.long ? 5002 : 4 }, (_, k) => (k === 1 ? "let s = \"x\";" : `l${k + 1}`)).join("\n");
      return { ok: true, status: 200, text: async () => `${lines}\n` };
    };
  };
  const { view, window, sent, scrolled } = await page("/pr/o/r/7", given, raws);

  // What happened is told between what was said, in order.
  const talk = [...view.querySelectorAll("details.card")].find((c) => /Conversation/.test(c.textContent));
  assert.match(talk.querySelector("summary").textContent, /Conversation \(2\)/);
  const events = [...talk.querySelectorAll(".event")].map((e) => e.textContent.replace(/ \d+\w+ ago$/, ""));
  assert.deepEqual(events, [
    "aaaaaaa add f by Ann", "bbbbbbb more by ann", "bbbbbbb less by ghost",
    "ann force-pushed a commit -> bbbbbbb", "ann asked core to review", "ghost asked for a review",
    "ann asked bo to review", "ann added the label bug and removed bug",
    "ann marked this ready for review", "ann made this a draft", "ann changed the title from a to b", "ann dismissed the review of bo: stale", "ann changed the base from main to next", "ann enabled auto-merge",
    "ann disabled auto-merge: Head changed", "ann added this to the merge queue", "ann removed this from the merge queue",
    "ann closed this", "ann reopened this", "ann merged this into main",
  ]);
  const first = talk.querySelector(".event");
  assert.equal(first.querySelector("a").getAttribute("href"), `/pr/o/r/7?commit=${"a".repeat(40)}`);
  assert.ok(talk.querySelector(".event ~ .said"), "what was said later comes after");
  // A merge closes as well, which is not said twice; a close before it is.
  const merged = await page("/pr/o/r/7", answers({ ...p, state: "MERGED" }, files));
  assert.deepEqual(merged.view.textContent.match(/(closed|reopened|merged) this/g), ["closed this", "reopened this", "merged this"]);

  // A comment on the file as a whole starts a thread at its top.
  const [a, gone] = view.querySelectorAll(".file");
  onFile(a, "Comment on file");
  onFile(a, "Comment on file");
  const boxes = () => [...a.querySelectorAll("textarea")].filter((t) => t.placeholder === "Comment on the file");
  assert.equal(boxes().length, 1);
  assert.equal(a.querySelector(".diff").firstElementChild, boxes()[0].closest(".thread"));
  const write = (text) => {
    boxes()[0].value = text;
    boxes()[0].dispatchEvent(new window.Event("input"));
  };
  write("not this");
  assert.deepEqual(JSON.parse(window.localStorage.getItem("writing:o/r/7")), { "a.rs\nFILE": "not this" });
  button(a, "Cancel").click();
  button(a, "Discard").click();
  assert.equal(boxes().length, 0);
  assert.equal(window.localStorage.getItem("writing:o/r/7"), null);
  onFile(a, "Comment on file");
  write("whole");
  button(boxes()[0].closest(".thread"), "Comment").click();
  await settle(window);
  assert.deepEqual(sent.at(-1), { url: "/api/pull/o/r/7/file", body: { body: "whole", path: "a.rs", commit: COMMIT } });
  const started = a.querySelector(".diff").firstElementChild;
  assert.equal(started.querySelector("summary .muted").textContent, "file, open, 1 comment");
  assert.ok(button(started, "Reply") && button(started, "Resolve"));
  assert.equal(boxes().length, 0);
  assert.match(a.querySelector(".wait").textContent, /1 open comment/);

  // The whole file takes the diff's place, its added lines marked, until the changes are asked for.
  assert.deepEqual(offers(gone), ["Comment on file"], "a removed file has no head");
  onFile(a, "View file");
  await settle(window);
  const whole = a.querySelector(".diff.whole");
  const diff = a.querySelector(".diff:not(.whole)");
  assert.ok(diff.hidden && !whole.hidden);
  assert.deepEqual([...whole.querySelectorAll(".ln")].map((l) => [l.className, l.textContent]),
    [["ln", "1l1"], ["ln add", "2let s = \"x\";"], ["ln add", "3l3"], ["ln", "4l4"]]);
  assert.equal(whole.querySelector(".ln.add .ts").textContent, "\"x\"", "it is highlighted");
  assert.equal(whole.querySelector(".ln.add .tk").textContent, "let");
  assert.equal(scrolled.at(-1), a);
  // Closing the file hides it too, and opening shows it again.
  a.querySelector("button").click();
  assert.ok(diff.hidden && whole.hidden);
  a.querySelector("button").click();
  assert.ok(diff.hidden && !whole.hidden);
  button(whole, "View changes").click();
  assert.ok(!diff.hidden && !a.querySelector(".diff.whole"));
  // From its head as well, wherever it is read.
  onFile(a, "View file");
  await settle(window);
  assert.deepEqual(offers(a), ["Comment on file", "View changes"]);
  onFile(a, "View changes");
  assert.ok(!diff.hidden && !a.querySelector(".diff.whole"));
  // One marked viewed is opened for it.
  a.querySelector("button").click();
  onFile(a, "Comment on file");
  assert.deepEqual([diff.hidden, window.document.activeElement], [false, boxes()[0]]);

  // A long file stops at 5000 lines, with the rest on GitHub.
  window.long = true;
  const again = await page("/pr/o/r/7", { ...answers(p, [file("dir/a b.rs")]) }, (w) => { raws(w); w.long = true; });
  const f = again.view.querySelector(".file");
  onFile(f, "View file");
  await settle(again.window);
  await settle(again.window);
  const rest = f.querySelector(".diff.whole .gap a");
  assert.equal(rest.textContent, "2 more lines on GitHub");
  assert.equal(rest.href, `https://github.com/o/r/blob/${COMMIT}/dir/a%20b.rs`);
  assert.equal(f.querySelectorAll(".diff.whole .ln").length, 5000);
  assert.equal(f.querySelector(".diff.whole").style.getPropertyValue("--digits"), "4");

  // What was being written about a file is there after a reload.
  const kept = await page("/pr/o/r/7", given, (w) => w.localStorage.setItem("writing:o/r/7", JSON.stringify({ "a.rs\nFILE": "half" })));
  const half = kept.view.querySelector(".file .diff").firstElementChild.querySelector("textarea");
  assert.deepEqual([half.placeholder, half.value], ["Comment on the file", "half"]);
});

test("long gaps open 20 lines at a time, and the files are listed to go to", async () => {
  const LONG = "@@ -1,1 +1,1 @@\n-a\n+b\n@@ -80,1 +80,1 @@ fn far() {\n-x\n+y";
  const p = pull({ id: "P1", headRefOid: COMMIT, reviewThreads: { totalCount: 1, nodes: [thread({ path: "b.rs" })] } });
  const given = answers(p, [file("a.rs", { patch: LONG }), file("b.rs"), file("c.rs")], ["c.rs"]);
  given["/api/viewed"] = { viewed: true };
  const { view, window, sent, scrolled } = await page("/pr/o/r/7", given, (w) => {
    const fetch = w.fetch;
    w.fetch = async (url, options) => {
      if (!url.startsWith("/api/pull/o/r/7/raw?path=a.rs")) return fetch(url, options);
      return { ok: true, status: 200, text: async () => `${Array.from({ length: 130 }, (_, k) => `line ${k + 1}`).join("\n")}\n` };
    };
  });
  const [a, b, c] = view.querySelectorAll(".file");
  const gaps = () => [...a.querySelectorAll(".gap")];
  const lines = () => [...a.querySelectorAll(".ln")].map((l) => l.textContent);
  const press = async (row, label) => {
    button(row, label).click();
    await settle(window);
  };
  assert.equal(gaps()[0].textContent, "78 unchanged lines fn far() {");
  await press(gaps()[0], "20 after");
  assert.deepEqual(lines().slice(0, 4), ["1-a", "1+b", "2line 2", "3line 3"]);
  assert.equal(gaps()[0].textContent, "58 unchanged lines fn far() {");
  await press(gaps()[0], "20 before");
  assert.equal(gaps()[0].nextElementSibling.textContent, "60line 60");
  assert.ok(lines().includes("79line 79") && !lines().includes("59line 59"));
  await press(gaps()[0], "38 unchanged lines");
  assert.deepEqual([gaps()[0].textContent, lines().filter((l) => /line/.test(l)).length], ["fn far() {", 78]);
  // After the last hunk: 20, then the count is known.
  await press(gaps()[1], "More of the file");
  assert.equal(gaps()[1].textContent, "30 more lines ");
  assert.equal(a.querySelector(".diff").style.getPropertyValue("--digits"), "3");
  await press(gaps()[1], "20 after");
  assert.equal(gaps()[1].textContent, "10 more lines ");
  await press(gaps()[1], "10 more lines");
  assert.equal(gaps().length, 1);
  assert.equal(lines().at(-1), "130line 130");
  // Those are not the diff's, so they look otherwise, and one tapped says why it takes no comment.
  const far = [...a.querySelectorAll(".ln.far")];
  assert.deepEqual([far.length, a.querySelectorAll(".ln:not(.far)").length], [128, 4]);
  const tap = () => far[0].querySelector(".c").dispatchEvent(new window.Event("click", { bubbles: true }));
  tap();
  assert.equal(far[0].nextElementSibling.textContent, "This line is too far from the changes shown to take comments.");
  assert.equal(a.querySelector(".pick"), null);
  tap();
  assert.ok(far[0].nextElementSibling.matches(".ln"));

  // The files: how far along, which have open threads, and going to one.
  const index = view.querySelector("details.files");
  assert.equal(index.querySelector("summary").textContent, "Files (3), 1 viewed");
  const rows = [...index.querySelectorAll(".to")];
  assert.deepEqual(rows.map((r) => r.textContent), ["a.rs+3 -2", "b.rs1 open+3 -2", "c.rs+3 -2viewed"]);
  rows[1].click();
  assert.equal(scrolled.at(-1), b);
  // Folding and unfolding all of them.
  const open = () => [...view.querySelectorAll(".file > .head > h3 > button")].map((f) => f.getAttribute("aria-expanded"));
  assert.deepEqual(open(), ["true", "true", "false"]);
  button(index, "Collapse all").click();
  assert.deepEqual(open(), ["false", "false", "false"]);
  button(index, "Expand all").click();
  assert.deepEqual(open(), ["true", "true", "true"]);
  // Marking all viewed marks those that are not, in one request.
  index.open = true;
  given["/api/viewed/all"] = { marked: ["a.rs", "b.rs"], error: null };
  button(index, "Mark all viewed").click();
  await settle(window);
  assert.deepEqual(sent.map((s) => [s.url, s.body.paths, s.body.viewed]), [["/api/viewed/all", ["a.rs", "b.rs"], true]]);
  const now = view.querySelector("details.files");
  assert.equal(now.querySelector("summary").textContent, "Files (3), 3 viewed");
  assert.ok(now.open && button(now, "Mark all viewed").disabled);
  assert.ok(c.querySelector(".ln"), "made when opened");
});

test("the files listed alone are marked viewed and stepped through, and marking them is undone", async () => {
  const names = [...Array(30).keys()].map((n) => `src/f${n}.rs`);
  const quiet = { id: "P1", headRefOid: COMMIT, reviewThreads: { totalCount: 0, nodes: [] } };
  const given = answers(pull(quiet), [...names, "docs/a.md", "docs/b.md"].map((path) => file(path)), ["docs/a.md"]);
  const { view, bar, window, sent, scrolled } = await page("/pr/o/r/7", given);
  const index = view.querySelector("details.files");
  const [input, status] = [index.querySelector("input"), index.querySelector("[role=status]")];
  const look = (words) => {
    input.value = words;
    input.dispatchEvent(new window.Event("input"));
  };
  const answer = (marked, error = null) => { given["/api/viewed/all"] = { marked, error }; };
  const press = async (name) => {
    button(index, name).click();
    await settle(window);
  };
  assert.equal(button(index, "Undo").hidden, true);
  look("docs/");
  assert.equal(index.querySelectorAll(".to").length, 2);
  assert.match(bar.textContent, /Files 1/);
  // j and k go to the files listed, and around among them.
  const key = (key) => window.document.body.dispatchEvent(new window.KeyboardEvent("keydown", { key, bubbles: true }));
  const [a, b] = [...view.querySelectorAll(".file")].slice(-2);
  key("j");
  assert.equal(scrolled.at(-1), b);
  key("k");
  assert.ok([a, b].includes(scrolled.at(-1)));
  answer(["docs/b.md"]);
  await press("Mark 1 listed viewed");
  assert.deepEqual(sent.pop().body, { pull: "P1", paths: ["docs/b.md"], viewed: true, commit: COMMIT });
  assert.equal(status.textContent, "1 file marked viewed.");
  assert.match(index.querySelector("summary").textContent, /, 2 viewed/);
  assert.equal(button(index, "Mark listed viewed").disabled, true);
  // Only what was marked then is taken back.
  await press("Undo");
  assert.deepEqual(sent.pop().body, { pull: "P1", paths: ["docs/b.md"], viewed: false });
  assert.match(index.querySelector("summary").textContent, /, 1 viewed/);
  assert.deepEqual([status.textContent, button(index, "Undo").hidden], ["1 file marked not viewed.", true]);

  // Of many, 25 go in a request. What fails on the way leaves those before it marked.
  look("src/");
  answer(names.slice(0, 20), "GitHub refused: no such file");
  const before = sent.length;
  await press("Mark 30 listed viewed");
  assert.deepEqual(sent.slice(before).map(({ body }) => body.paths.length), [25]);
  assert.equal(status.textContent, "GitHub refused: no such file");
  assert.match(index.querySelector("summary").textContent, /, 21 viewed/);
  answer(names);
  await press("Mark 10 listed viewed");
  assert.match(index.querySelector("summary").textContent, /, 31 viewed/);
  // With nothing listed the steps are through all.
  look("nowhere");
  assert.equal(button(index, "Mark listed viewed").disabled, true);
  key("j");
  assert.equal(scrolled.at(-1), b);
});

test("beside the files the list marks the one on the screen", async () => {
  const quiet = { id: "P1", headRefOid: COMMIT, reviewThreads: { totalCount: 0, nodes: [] } };
  const { view, window } = await page("/pr/o/r/7", answers(pull(quiet), ["a.rs", "b.rs", "c.rs"].map((path) => file(path))), (w) => {
    wide(w);
    w.requestAnimationFrame = (f) => w.setTimeout(f, 0);
  });
  const index = view.querySelector("details.files");
  const at = async (top) => {
    [...view.querySelectorAll(".file")].forEach((f, i) => { f.getBoundingClientRect = () => ({ top: top + 1000 * i, bottom: top + 1000 * i + 900, height: 900 }); });
    window.dispatchEvent(new window.Event("scroll"));
    window.dispatchEvent(new window.Event("scroll"));
    await settle(window);
    return [...index.querySelectorAll("[aria-current]")].map((row) => row.querySelector(".path").textContent);
  };
  assert.deepEqual(await at(5000), []);
  assert.deepEqual(await at(0), ["a.rs"]);
  assert.deepEqual(await at(-1100), ["b.rs"]);
  assert.deepEqual(await at(-9000), ["c.rs"]);
  index.open = false;
  assert.deepEqual(await at(0), []);
});

test("a fold in Markdown is headed by its section", async () => {
  const patch = "@@ -4,1 +4,1 @@ git's line\n-x\n+y\n@@ -12,1 +12,1 @@ follow [Semantic](x)\n-x\n+y";
  const text = ["intro", "", "# One `two` #", "y", "```sh", "# not one", "```", "", "## [Three](https://x.example)", "", "z", "y", ""].join("\n");
  const given = answers(pull({ id: "P1", headRefOid: COMMIT }), [file("a.md", { patch }), file("gone.md", { patch, status: "removed" })]);
  const { view, window } = await page("/pr/o/r/7", given, (w) => {
    const fetch = w.fetch;
    w.fetch = async (url, options) => (url === `/api/pull/o/r/7/raw?path=a.md&ref=${COMMIT}` ? { ok: true, status: 200, text: async () => text } : fetch(url, options));
  });
  await settle(window);
  const [a, gone] = view.querySelectorAll(".file");
  const heads = (f) => [...f.querySelectorAll(".gap .in")].map((e) => e.textContent);
  assert.deepEqual(heads(a), ["One two", "Three"]);
  assert.doesNotMatch(a.textContent + gone.textContent, /git's line|Semantic/);
});

test("what a file declares is read from its lines", async () => {
  const { made } = await page("/", { "/api/me": [401, {}], "/api/pulls": [401, {}] });
  const of = (path, ...lines) => made.outline(path, lines).map(({ line, kind, name, depth }) => `${line} ${"  ".repeat(depth)}${kind && `${kind} `}${name}`);
  assert.deepEqual(of("a.rs", "pub(crate) const fn one() {", "    let x = 1;", "}", "impl<F: Fn() -> u8> Go<F> for Box<F> {", "    async fn two(&self) {}", "}", "pub const MOST: u8 = 1;", "// struct No"),
    ["1 fn one", "4 impl Go<F> for Box<F>", "5   fn two", "7 const MOST"]);
  assert.deepEqual(of("a.ts", "export default class Box {", "  async open(way: string): void {", "    if (way) {", "  }", "}", "const go = () => {", "  const x = 1;", "  const deep = async (a) => a;", "export type T = 1;"),
    ["1 class Box", "2   open", "6 const go", "8   const deep", "9 type T"]);
  assert.deepEqual(of("a.py", "class A:", "\tasync def b(self):", "def c():"), ["1 class A", "2   def b", "3 def c"]);
  assert.deepEqual(of("a.go", "func (b *Box) Open() {", "type Box struct {", "\tvar x"), ["1 func Open", "2 type Box"]);
  assert.deepEqual(of("a.c", "static int f(int a)", "{", "  return g(a);", "#define MOST 1", "struct box {", "int late(void);"), ["1 f", "4 define MOST", "5 struct box"]);
  assert.deepEqual(of("A.java", "public final class A {", "  private static List<String> names(int n) {", "    call(1);"), ["1 class A", "2   names"]);
  assert.deepEqual(of("a.sh", "go() {", "  echo"), ["1 go"]);
  assert.deepEqual(of("a.md", "# A", "### B ##", "~~~", "# no", "~~~", "#no", "## **C**"), ["1 A", "2   B", "7   C"]);
  assert.deepEqual(of("a.txt", "type of thing"), []);
  assert.deepEqual(of("a.rs", `fn long${" ".repeat(400)}()`), []);
});

test("a tap on a line picks it to comment on, alone or with the lines to another", async () => {
  const PATCH3 = "@@ -1,3 +1,3 @@\n one\n two\n-old\n+new\n@@ -9,1 +9,1 @@\n-x\n+y";
  const given = answers(pull({ id: "P1", headRefOid: COMMIT, reviewThreads: { totalCount: 0, nodes: [] } }), [file("a.rs", { patch: PATCH3 })]);
  const { view, window } = await page("/pr/o/r/7", given);
  const a = view.querySelector(".file");
  const line = (n) => a.querySelectorAll(".ln")[n];
  const tap = (n) => line(n).querySelector(".c").dispatchEvent(new window.Event("click", { bubbles: true }));
  const picked = () => [...a.querySelectorAll(".ln")].map((l, n) => (l.classList.contains("picked") ? n : null)).filter((n) => n !== null);
  tap(0);
  assert.deepEqual([picked(), line(0).querySelector(".pick").textContent], [[0], "Comment"]);
  tap(0);
  assert.deepEqual([picked(), a.querySelector(".pick")], [[], null], "tapped again, let go");
  // A second line on the same side of the hunk makes a range; the removed line between is not of it.
  tap(0);
  tap(3);
  assert.deepEqual([picked(), line(3).querySelector(".pick").textContent], [[0, 1, 3], "Comment on 3 lines"]);
  // Another hunk, or the other side, starts again.
  tap(5);
  assert.deepEqual(picked(), [5]);
  assert.equal(a.querySelector(".pick a"), null, "a file that may not be changed is not offered to be");
  tap(4);
  assert.deepEqual(picked(), [4]);
  tap(0);
  tap(3);
  a.querySelector(".pick button").click();
  assert.deepEqual([picked(), a.querySelector(".pick")], [[], null]);
  const box = a.querySelector(".thread textarea");
  assert.equal(box.placeholder, "Comment on lines 1-3");
  assert.equal(window.document.activeElement, box, "it is written in at once");
  // With the box open, a tap on its side of its hunk moves its lines; elsewhere it picks.
  tap(1);
  assert.equal(box.placeholder, "Comment on lines 1-3");
  button(a.querySelector(".thread"), "Cancel").click();
  tap(0);
  a.querySelector(".pick button").click();
  const next = a.querySelector(".thread textarea");
  assert.equal(next.placeholder, "Comment on line 1");
  // One being written in goes on where it was, under its last line.
  write(window, next, "why so?");
  next.setSelectionRange(3, 6);
  next.blur();
  tap(1);
  assert.equal(next.closest(".thread").previousSibling, line(1));
  assert.deepEqual([next.placeholder, next.value], ["Comment on lines 1-2", "why so?"]);
  assert.deepEqual([window.document.activeElement, next.selectionStart, next.selectionEnd], [next, 3, 6]);
  tap(5);
  assert.deepEqual(picked(), [5]);
  // Selecting text is not a tap, nor is a range's files a place to comment.
  window.getSelection = () => "some text";
  tap(4);
  assert.deepEqual(picked(), [5]);
});

test("links to what has a page here lead to it, the others to GitHub in a new tab", async () => {
  const to = {
    "https://github.com/o/r/pull/9": "/pr/o/r/9", "https://github.com/o/r/pull/9/files#r5": "/pr/o/r/9#discussion_r5",
    [`https://github.com/o/r/pull/9/files#diff-${"a".repeat(64)}R5-R8`]: `/pr/o/r/9#diff-${"a".repeat(64)}R5-R8`,
    "https://github.com/o/r/pull/9#pullrequestreview-6": "/pr/o/r/9#pullrequestreview-6", [`https://github.com/o/r/pull/9/commits/${COMMIT}`]: `/pr/o/r/9?commit=${COMMIT}`,
    "https://github.com/o/r/pull/9/changes/abc1234": "/pr/o/r/9?commit=abc1234",
    "https://github.com/o/r/issues/3#issuecomment-1": "/issue/o/r/3#issuecomment-1", "https://github.com/o/r/issues": "/issues/o/r", "https://github.com/o/r/pulls": "/pr/o/r",
    "https://github.com/o/r/commit/abc1234": "/commit/o/r/abc1234", "https://github.com/o/r/compare/a...b": "/compare/o/r/a...b",
    "https://github.com/o/r/blob/main/a.rs#L2-L3": "/code/o/r?ref=main&path=a.rs#L2-L3", "https://github.com/o/r/tree/main": "/code/o/r?ref=main",
    "https://github.com/o/r/actions": "/runs/o/r", "https://github.com/o/r/actions/runs/5/job/6": "/run/o/r/5",
    "https://github.com/o/r/issues/new": "/issue/o/r/new", "https://github.com/o/r/issues/new?title=It%20breaks&labels=bug": "/issue/o/r/new?title=It%20breaks&labels=bug",
    "https://github.com/o/r/commits": "/commits/o/r", "https://github.com/o/r/commits/main/a.rs": "/commits/o/r?ref=main&path=a.rs",
    "https://github.com/o/r/blame/main/a.rs#L2": "/code/o/r?ref=main&path=a.rs&blame=1#L2",
    "https://github.com/o/r/branches": "/branches/o/r", "https://github.com/o/r/tags": "/releases/o/r",
    "https://github.com/o/r/releases": "/releases/o/r", "https://github.com/o/r/releases/tag/%40a/b%401": "/releases/o/r?tag=%40a%2Fb%401",
  };
  // Pages there are none of here, other sites, and what is only part of a page.
  const out = ["https://github.com/ann", "https://github.com/o/r", "https://github.com/orgs/o/teams", "https://github.com/o/r/wiki/pull", "https://github.com/o/r/pull/9/conflicts",
    "https://github.com/o/r/actions/workflows/ci.yml", "https://github.com/o/r/commit/abc1234#commitcomment-1", "https://github.com/o/r/blob/main/a.png?raw=true",
    "https://github.com/o/r/releases/latest", "https://github.com/o/r/releases/download/v1/a.zip", "https://gist.github.com/o/r/pull/9", "https://x.example/o/r/pull/9", "mailto:a@x.example", "docs/a.md"];
  const bodyHTML = [...Object.keys(to), ...out].map((href) => `<a href="${href}">x</a>`).join(" ");
  const { view } = await page("/pr/o/r/7", answers(pull({ bodyHTML }), [file("a.rs")]));
  const links = [...view.querySelectorAll("details.card .text")][0].querySelectorAll("a");
  assert.deepEqual([...links].map((a) => [a.getAttribute("href"), a.target]), [...Object.values(to).map((path) => [path, ""]), ...out.map((href) => [href, "_blank"])]);
});

/** Gives `window` a browser's digest, which is there at once rather than when a thread is free. */
const digests = (window) => Object.defineProperty(window, "crypto", { value: { subtle: { digest: async (_, bytes) => createHash("sha256").update(bytes).digest() } } });

test("a link to a changed file goes to it, and to the lines it names", async () => {
  const p = pull({ id: "P1", headRefOid: COMMIT, reviewThreads: { totalCount: 0, nodes: [] } });
  const given = answers(p, [file("a.rs"), file("dir/b.rs")], ["dir/b.rs"]);
  const name = `diff-${createHash("sha256").update("dir/b.rs").digest("hex")}`;
  const at = async (hash, prepare = digests) => {
    const made = await page(`/pr/o/r/7#${hash}`, given, prepare);
    await settle(made.window);
    await settle(made.window);
    const [, b] = made.view.querySelectorAll(".file");
    return { ...made, b, marked: () => [...made.view.querySelectorAll(".ln.at")].map((l) => l.textContent) };
  };
  const whole = await at(name);
  assert.equal(whole.scrolled.at(-1), whole.b);
  assert.equal(whole.b.querySelector("[aria-expanded]").getAttribute("aria-expanded"), "true", "one viewed is opened");
  assert.equal(whole.window.location.hash, "", "read again, the page stays where it is");
  const lines = await at(`${name}R2-R3`);
  assert.deepEqual(lines.marked(), ["2+TWO", "3+<script>"]);
  assert.equal(lines.scrolled.at(-1), lines.b.querySelector(".ln.at"));
  const { window } = lines;
  window.location.hash = `#${name}L2`;
  window.dispatchEvent(new window.Event("hashchange"));
  await settle(window);
  await settle(window);
  assert.deepEqual(lines.marked(), ["2-two"], "of the old file");
  // A line the diff leaves out is somewhere in the file.
  const out = await at(`${name}R12`);
  assert.deepEqual([out.scrolled.at(-1), out.marked()], [out.b, []]);
  const none = await at(`diff-${"0".repeat(64)}`);
  assert.match(none.view.querySelector(".missed").textContent, /The file linked to is not shown here\./);
  assert.equal(none.view.querySelector(".missed a").href, `https://github.com/o/r/pull/7#diff-${"0".repeat(64)}`);
  const old = await at(name, () => {});
  assert.ok(old.view.querySelector(".missed"), "a browser that can not name it says so");
});

test("a link to a line that hidden whitespace leaves out shows it as it changed", async () => {
  const p = pull({ id: "P1", headRefOid: COMMIT, reviewThreads: { totalCount: 0, nodes: [] } });
  const spaced = "@@ -1,2 +1,2 @@ fn a\n-a\n+A\n b\n@@ -10,4 +10,4 @@ fn b\n j\n-k\n-l\n+ k\n+ l\n m\n@@ -20,2 +20,2 @@ fn c\n-t\n+T\n u";
  const given = answers(p, [file("a.rs", { patch: spaced }), file("b.rs", { patch: spaced })]);
  const name = `diff-${createHash("sha256").update("b.rs").digest("hex")}`;
  const { view, bar, window, scrolled } = await page(`/pr/o/r/7#${name}R11-R12`, given, (w) => {
    digests(w);
    w.localStorage.setItem("detente:spaces", "off");
  });
  await settle(window);
  await settle(window);
  const b = () => view.querySelectorAll(".file")[1];
  const marked = () => [...view.querySelectorAll(".ln.at")].map((l) => l.textContent);
  assert.deepEqual(marked(), ["11+ k", "12+ l"]);
  assert.equal(scrolled.at(-1), b().querySelector(".ln.at"));
  const parts = (f) => [...f.querySelectorAll(".gap")].map((gap) => /fn \w/.exec(gap.textContent)?.[0]).filter(Boolean);
  assert.deepEqual([...view.querySelectorAll(".file")].map(parts), [["fn a", "fn c"], ["fn a", "fn b", "fn c"]], "the other file is as it was");
  // The file shown anew is the one that is gone through.
  button(bar, "Next file not viewed (2)").click();
  assert.ok([...view.querySelectorAll(".file")].includes(scrolled.at(-1)));

  const go = async (lines) => {
    window.location.hash = `#${name}${lines}`;
    window.dispatchEvent(new window.Event("hashchange"));
    await settle(window);
    await settle(window);
  };
  await go("L20");
  assert.deepEqual(marked(), ["20-t"]);
  await go("L10");
  assert.deepEqual([marked(), scrolled.at(-1)], [["10j"], b().querySelector(".ln.at")], "what is beside such a line is left out too");
  // What the changes do not have is not found by showing more.
  const before = b();
  await go("R15");
  assert.deepEqual([marked(), scrolled.at(-1), b()], [[], before, before]);
});

test("a line is named by what was done to it, and each file is a heading", async () => {
  const { view } = await page("/pr/o/r/7", answers(pull({ id: "P1" }), [file("a.rs"), file("b.rs")]));
  assert.deepEqual([...view.querySelectorAll("section.file h3")].map((h) => h.querySelector(".path").textContent), ["a.rs", "b.rs"]);
  const [a] = view.querySelectorAll("section.file");
  assert.deepEqual([...a.querySelectorAll(".ln")].slice(0, 3).map((l) => [l.querySelector(".n").getAttribute("aria-label"), l.querySelector(".s").getAttribute("aria-hidden")]),
    [["Comment on line 1", "true"], ["Comment on removed line 2", "true"], ["Comment on added line 2", "true"]]);
  // Where a line takes no comment its sign is read.
  const one = { title: "fix", author: "ann", date: when, head: COMMIT, base: "b".repeat(40), url: "https://github.com/o/r/commit/c", commits: [], files: [file("a.rs")] };
  const read = await page("/commit/o/r/abc1234", { "/api/repo/o/r/changes?to=abc1234": one });
  assert.deepEqual([...read.view.querySelectorAll(".ln .s")].slice(0, 3).map((s) => [s.textContent, s.getAttribute("aria-hidden")]), [["", null], ["-", null], ["+", null]]);
});

test("a changed file says that it is new, deleted, or renamed", async () => {
  const none = { patch: undefined, additions: 0, deletions: 0 };
  const files = [file("a.rs"), file("new.rs", { status: "added", deletions: 0 }), file("gone.rs", { status: "removed", additions: 0 }), file(".gitkeep", { ...none, status: "removed" }),
    file("now.rs", { ...none, status: "renamed", from: "was.rs" }), file("logo.png", none)];
  const wanted = ["+3 -2", "new+3", "deleted-2", "deleted", "renamed", ""];
  const facts = (view) => ["section.file .head .facts", ".files .to .facts"].map((at) => [...view.querySelectorAll(at)].map((f) => f.textContent));
  const { view } = await page("/pr/o/r/7", answers(pull({ id: "P1", reviewThreads: { totalCount: 0, nodes: [] } }), files));
  assert.deepEqual(facts(view), [wanted, wanted]);
  const one = { title: "fix", author: "ann", date: when, head: COMMIT, base: "b".repeat(40), url: "https://github.com/o/r/commit/c", commits: [], files };
  assert.deepEqual(facts((await page("/commit/o/r/abc1234", { "/api/repo/o/r/changes?to=abc1234": one })).view), [wanted, wanted]);
});

test("a commit's files open what the diff leaves out, and more of a diff is told", async () => {
  const one = { title: "fix", author: "ann", date: when, head: COMMIT, base: "b".repeat(40), url: "https://github.com/o/r/commit/c", commits: [],
    files: [file("a.rs"), file("big.bin", { patch: undefined }), file("old.bin", { patch: undefined, status: "removed" }), file("same.rs", { patch: undefined, status: "renamed", from: "was.rs", additions: 0, deletions: 0 })] };
  const { view, window } = await page("/commit/o/r/abc1234", { "/api/repo/o/r/changes?to=abc1234": one }, (w) => {
    const fetch = w.fetch;
    w.fetch = async (url, options) => {
      if (!url.startsWith("/api/repo/o/r/raw?")) return fetch(url, options);
      assert.ok(url.endsWith(`&ref=${COMMIT}`), url);
      return { ok: true, status: 200, text: async () => (url.includes("big.bin") ? "\0\0" : Array.from({ length: 21 }, (_, k) => `line ${k + 1}`).join("\n")) };
    };
  });
  const [a, big, old, same] = view.querySelectorAll(".file");
  button(a, "17 unchanged lines").click();
  await settle(window);
  assert.ok([...a.querySelectorAll(".ln")].some((l) => l.textContent === "9line 9"));
  assert.equal(a.querySelector(".cut").textContent, " no newline at end");
  assert.deepEqual(offers(a), ["View file"]);
  onFile(a, "View file");
  await settle(window);
  assert.equal(a.querySelectorAll(".diff.whole .ln").length, 21);
  // Gone to by its name, it is at its changes again.
  view.querySelector(".files .to").click();
  assert.equal(a.querySelector(".diff.whole"), null);
  assert.equal(a.querySelector(".diff").hidden, false);

  for (const f of [big, old, same]) f.querySelector("button").click();
  assert.equal(big.querySelector(".note").textContent, "GitHub gives no diff: too many lines changed. Open on GitHub");
  assert.equal(big.querySelector(".note a").href, `https://github.com/o/r/blob/${COMMIT}/big.bin`);
  assert.equal(old.querySelector(".note a").href, "https://github.com/o/r");
  assert.deepEqual([same.querySelector(".note").textContent, same.querySelector(".note a")], ["Renamed without changes.", null]);
  onFile(big, "View file");
  await settle(window);
  assert.match(big.textContent, /This file is not text\./);
  assert.equal(big.querySelector(".diff.whole"), null);
});

test("many files are found by their name", async () => {
  const names = Array.from({ length: 11 }, (_, n) => `src/part${n}.rs`);
  const { view, window, scrolled } = await page("/pr/o/r/7", answers(pull({ changedFiles: 11 }), names.map((name) => file(name))));
  const index = view.querySelector("details.files");
  const box = index.querySelector("input");
  assert.equal(box.hidden, false);
  const find = (text) => {
    box.value = text;
    box.dispatchEvent(new window.Event("input"));
    return [...index.querySelectorAll(".to .path")].map((path) => path.textContent);
  };
  assert.deepEqual(find("part1 SRC"), ["src/part1.rs", "src/part10.rs"]);
  press(window, box, "ArrowDown");
  press(window, box, "Enter");
  assert.equal(scrolled.at(-1), view.querySelectorAll(".file")[1]);
  assert.deepEqual(find("zzz"), []);
  press(window, box, "Enter");
  assert.match(index.textContent, /No changed file is named so\./);
  assert.equal(find("").length, 11);
  const few = await page("/pr/o/r/7", answers(pull(), [file("a.rs")]));
  assert.equal(few.view.querySelector("details.files input").hidden, true);
});

test("a link to a comment goes to it, wherever it is on the page", async () => {
  const url = "https://github.com/o/r/pull/7";
  const line = said("<p>why?</p>", { id: "PRRC_1", url: `${url}#discussion_r11`, body: "why?" });
  const p = pull({ id: "P1", headRefOid: COMMIT, changedFiles: 1,
    comments: { totalCount: 1, nodes: [said("<p>on it all</p>", { id: "IC_1", url: `${url}#issuecomment-12`, body: "on it all" })] },
    reviews: { totalCount: 1, nodes: [said("<p>good</p>", { id: "PRR_1", state: "APPROVED", submittedAt: when, url: `${url}#pullrequestreview-13`, body: "good" })] },
    reviewThreads: { totalCount: 1, nodes: [thread({ id: "T1", isResolved: true, comments: { totalCount: 1, nodes: [line] } })] } });
  const given = answers(p, [file("a.rs")], ["a.rs"]);
  // On the whole: the conversation opens at it, and the address is the page's again.
  const { view, window, scrolled } = await page("/pr/o/r/7#issuecomment-12", given);
  const mark = () => [...view.querySelectorAll(".aimed")].map((e) => e.id);
  assert.deepEqual([mark(), scrolled.at(-1).id, window.location.hash], [["issuecomment-12"], "issuecomment-12", ""]);
  assert.ok(view.querySelector(".aimed").closest("details").open);
  // Another, from a link on the page: a resolved thread in a file that is folded opens.
  const go = async (hash) => {
    window.location.hash = hash;
    await settle(window);
    await settle(window);
  };
  await go("#discussion_r11");
  assert.deepEqual([mark(), scrolled.at(-1).id, window.location.hash], [["discussion_r11"], "discussion_r11", ""]);
  assert.ok(view.querySelector(".aimed").closest("details").open);
  assert.equal(view.querySelector(".aimed").closest("[hidden]"), null);
  await go("#pullrequestreview-13");
  assert.deepEqual(mark(), ["pullrequestreview-13"]);
  // One that is not here is on GitHub; what is no comment is left alone.
  await go("#issuecomment-99");
  assert.match(view.querySelector(".missed").textContent, /The comment linked to is not shown here/);
  assert.equal(view.querySelector(".missed a").href, `${url}#issuecomment-99`);
  await go("#other");
  assert.equal(window.location.hash, "#other");
  await go("#issuecomment-12");
  assert.deepEqual([mark(), view.querySelector(".missed")], [["issuecomment-12"], null]);

  const first = await page("/pr/o/r/7#discussion_r11", given);
  assert.equal(first.view.querySelector(".aimed").id, "discussion_r11");
  const issue = { id: "I1", number: 8, title: "Broken", url: "https://github.com/o/r/issues/8", state: "OPEN", createdAt: when, bodyHTML: "<p>It</p>", author: { login: "ann" },
    assignees: { nodes: [] }, labels: { nodes: [] }, timelineItems: { pageInfo: {}, nodes: [] },
    comments: { totalCount: 2, nodes: [5, 6].map((n) => said("<p>same</p>".repeat(20), { id: `IC_${n}`, body: "same", url: `https://github.com/o/r/issues/8#issuecomment-${n}` })) } };
  const on = await page("/issue/o/r/8#issuecomment-5", { "/api/issue/o/r/8": issue });
  assert.equal(on.view.querySelector(".aimed").id, "issuecomment-5");
  // Long, it is whole, unlike the one after it.
  const ends = [...on.view.querySelectorAll(".clamp ~ button, .said .text + button")].map((b) => b.textContent);
  assert.deepEqual([on.view.querySelector(".aimed .clamp"), ends], [null, ["Show less", "Show all"]]);
  const off = await page("/issue/o/r/8#issuecomment-7", { "/api/issue/o/r/8": issue });
  assert.equal(off.view.querySelector(".missed a").href, "https://github.com/o/r/issues/8#issuecomment-7");
});

test("a comment is quoted to answer it, where it was said, and its link is shared", async () => {
  const url = "https://github.com/o/r/pull/7";
  const p = pull({ id: "P1", headRefOid: COMMIT, changedFiles: 1, reviews: { totalCount: 0, nodes: [] },
    comments: { totalCount: 1, nodes: [said("<p>one</p>", { id: "IC_1", url: `${url}#issuecomment-12`, body: "one\r\n\r\ntwo\n" })] },
    reviewThreads: { totalCount: 2, nodes: [thread({ id: "T1", comments: { totalCount: 1, nodes: [said("<p>why?</p>", { id: "PRRC_1", url: `${url}#discussion_r11`, body: "why?" })] } }),
      thread({ line: 3, comments: { totalCount: 1, nodes: [said("<p>so?</p>", { id: "PRRC_2", body: "so?" })] } })] } });
  const shared = [];
  const { view, window } = await page("/pr/o/r/7", answers(p, [file("a.rs")]), (w) => { w.navigator.share = async (link) => { shared.push(link.url); }; });
  const [whole] = view.querySelectorAll("#issuecomment-12");
  const review = view.querySelector("#review textarea");
  review.value = "Hello";
  button(whole, "Quote reply").click();
  assert.equal(review.value, "Hello\n\n> one\n>\n> two\n\n");
  assert.equal(window.document.activeElement, review);
  const [answered, alone] = view.querySelectorAll(".file .thread");
  button(answered, "Quote reply").click();
  assert.equal(answered.querySelector("textarea").value, "> why?\n\n");
  assert.equal(button(alone, "Quote reply"), undefined, "nothing to answer it in");
  assert.equal(button(alone, "Share"), undefined, "no address of its own");
  // A reply being written is there when the page is read again.
  assert.deepEqual(JSON.parse(window.localStorage.getItem("writing:o/r/7")), { review: review.value, "reply T1": "> why?\n\n" });
  const again = await page("/pr/o/r/7", answers(p, [file("a.rs")]), (w) => w.localStorage.setItem("writing:o/r/7", JSON.stringify({ "reply T1": "half" })));
  assert.equal(again.view.querySelector(".file .thread textarea").value, "half");
  button(whole, "Share").click();
  await settle(window);
  assert.deepEqual(shared, ["https://detente.example/pr/o/r/7#issuecomment-12"]);
});

test("a branch the reader pushed to is offered over the pull requests", async () => {
  const fresh = { "/api/repo/o/r/pushed": { name: "fix/#1", at: new Date(Date.now() - 5 * 60000).toISOString() } };
  const { view } = await page("/pr/o/r", { ...listed("o/r", none), ...fresh });
  const row = view.querySelector(".pushed");
  assert.match(row.textContent, /^fix\/#1You pushed 5m agoOpen PR$/);
  assert.equal(row.querySelector("a").getAttribute("href"), "/pr/o/r/new?head=fix%2F%231");
  const nothing = await page("/pr/o/r", { ...listed("o/r", none), "/api/repo/o/r/pushed": null });
  assert.equal(nothing.view.querySelector(".pushed"), null);
  // Only over all that are open, and not over issues.
  const cut = await page("/pr/o/r?q=x", { ...listed("o/r", none, { more: " x" }), ...fresh });
  const closed = await page("/pr/o/r?state=closed", { ...listed("o/r", none, { is: "closed" }), ...fresh });
  const issues = await page("/issues/o/r", { ...listed("o/r", none, { issues: true }), ...fresh });
  for (const other of [cut, closed, issues]) {
    assert.match(other.view.textContent, /No (open|closed)/);
    assert.ok(!other.asked.some((a) => a.includes("/pushed")));
  }
});

test("an issue is read, commented on, edited, labeled, assigned, closed, and reopened", async () => {
  const at = (day) => `2019-01-${String(day).padStart(2, "0")}T00:00:00Z`;
  const ann = { login: "ann" };
  const issue = (extra = {}) => ({
    id: "I1", number: 8, title: "Broken `x`", url: "https://github.com/o/r/issues/8", state: "OPEN", stateReason: null,
    createdAt: when, body: "It broke", bodyHTML: "<p>It broke</p>", viewerCanUpdate: true, author: ann,
    assignees: { nodes: [{ login: "bo" }] }, labels: { nodes: [{ name: "bug", color: "ff0000" }] },
    comments: { totalCount: 1, nodes: [said("<p>same here</p>", { id: "IC_1", body: "same here", viewerCanUpdate: true })] },
    timelineItems: { pageInfo: { hasPreviousPage: true }, nodes: [
      { __typename: "LabeledEvent", createdAt: at(1), actor: ann, label: { name: "bug" } },
      { __typename: "CrossReferencedEvent", createdAt: at(2), actor: ann, source: { __typename: "PullRequest", number: 7, title: "Fix `x`", repository: { nameWithOwner: "o/r" } } },
      { __typename: "CrossReferencedEvent", createdAt: at(3), actor: ann, source: { __typename: "Issue", number: 3, title: "Same", repository: { nameWithOwner: "o/other" } } },
      { __typename: "CrossReferencedEvent", createdAt: at(4), actor: ann, source: { __typename: "Commit" } },
    ] },
    ...extra,
  });
  const given = {
    "/api/issue/o/r/8": issue(),
    "/api/pull/o/r/8/comment": said("<p>me too</p>", { id: "IC_2", viewerCanDelete: true }),
    "/api/pull/o/r/8/act": { state: "closed", stateReason: "not_planned" },
  };
  const { view, window, sent, asked } = await page("/issue/o/r/8", given);
  assert.equal(window.document.title, "Broken `x` #8");
  assert.equal(view.querySelector("h1").textContent, "Broken x #8");
  assert.equal(view.querySelector(".chip").textContent, "open");
  assert.match(view.textContent, /It broke/);
  assert.ok(!asked.some((a) => /files|viewed/.test(a)), "an issue has no files");
  // What was said is open, with what happened: mentions lead to the page in the app.
  const talk = [...view.querySelectorAll("details.card")].find((c) => /Conversation/.test(c.textContent));
  assert.ok(talk.open);
  assert.match(talk.querySelector("summary").textContent, /Conversation \(1\)/);
  assert.match(talk.textContent, /Older events are on GitHub\./);
  const events = [...talk.querySelectorAll(".event")];
  assert.deepEqual(events.map((e) => e.textContent.replace(/ \d+\w+ ago$/, "")),
    ["ann added the label bug", "ann mentioned this in #7 Fix x", "ann mentioned this in o/other#3 Same"]);
  assert.deepEqual(events.slice(1).map((e) => e.querySelector("a").getAttribute("href")), ["/pr/o/r/7", "/issue/o/other/3"]);

  // A comment is sent as to a pull request, and shows.
  const box = [...view.querySelectorAll("textarea")].find((t) => t.placeholder === "Comment");
  box.value = "me too";
  box.dispatchEvent(new window.Event("input"));
  assert.deepEqual(JSON.parse(window.localStorage.getItem("writing:issue/o/r/8")), { comment: "me too" });
  button(view, "Comment").click();
  await settle(window);
  assert.deepEqual(sent.at(-1), { url: "/api/pull/o/r/8/comment", body: { body: "me too" } });
  assert.match(view.textContent, /Conversation \(2\).*same here.*me too/s);

  // What was being written when it is opened again is named, and leads to its box.
  const line = (of) => [...of.querySelectorAll("header p")].find((p) => p.textContent.startsWith("You were writing"));
  assert.equal(line(view).hidden, true);
  const again = await page("/issue/o/r/8", given, (w) => w.localStorage.setItem("writing:issue/o/r/8", '{"comment":"and then"}'));
  assert.equal(line(again.view).textContent, "You were writing a comment");
  button(line(again.view), "a comment").click();
  assert.equal(again.window.document.activeElement.value, "and then");
  // Locked, there is no box to lead to.
  const shut = await page("/issue/o/r/8", { ...given, "/api/issue/o/r/8": issue({ locked: true }) }, (w) => w.localStorage.setItem("writing:issue/o/r/8", '{"comment":"and then"}'));
  assert.equal(line(shut.view).hidden, true);

  // One edited or deleted stays so when the conversation is shown again.
  given["/api/comment/IC_1/edit"] = { bodyHTML: "<p>and here</p>" };
  given["/api/comment/IC_2/delete"] = { deleted: true };
  const [mine, too] = view.querySelectorAll(".said");
  button(mine, "Edit").click();
  button(mine, "Save").click();
  await settle(window);
  button(too, "Delete").click();
  button(too.querySelector(".sure"), "Delete").click();
  await settle(window);

  // It is closed for a reason, and opened again.
  const turns = view.querySelector(".lead > button");
  const why = view.querySelector("select[aria-label='Why it is closed']");
  assert.equal(turns.textContent, "Close issue");
  assert.deepEqual([...why.options].map((o) => o.textContent), ["As completed", "As not planned", "As a duplicate"]);
  choose(window, why, "not_planned");
  assert.equal(turns.textContent, "Close as not planned");
  turns.click();
  assert.equal(box.readOnly, true, "what is written goes with it");
  await settle(window);
  assert.equal(box.readOnly, false);
  assert.deepEqual(sent.at(-1).body, { action: "state", open: false, issue: true, reason: "not_planned" });
  assert.deepEqual([view.querySelector(".chip").textContent, view.querySelector(".chip").className], ["closed, not planned", "chip not-planned"]);
  assert.deepEqual([turns.textContent, why.closest("[hidden]") !== null], ["Reopen issue", true]);
  assert.deepEqual([...view.querySelectorAll(".said .text")].map((c) => c.textContent), ["and here"]);
  given["/api/pull/o/r/8/act"] = { state: "open", stateReason: null };
  turns.click();
  await settle(window);
  assert.deepEqual(sent.at(-1).body, { action: "state", open: true, issue: true });
  assert.equal(view.querySelector(".chip").textContent, "open");
  given["/api/pull/o/r/8/act"] = { state: "closed", stateReason: "completed" };
  choose(window, why, "completed");
  turns.click();
  await settle(window);
  assert.deepEqual(sent.at(-1).body, { action: "state", open: false, issue: true, reason: "completed" });
  assert.deepEqual([view.querySelector(".chip").textContent, view.querySelector(".chip").className], ["closed, done", "chip done"]);
  given["/api/pull/o/r/8/act"] = { state: "open", stateReason: null };
  turns.click();
  await settle(window);

  // Closed as a duplicate, it may be said of which: by number, name, or address, there or here.
  const first = view.querySelector(".ending > input");
  assert.equal(first.hidden, true);
  choose(window, why, "duplicate");
  assert.deepEqual([first.hidden, window.document.activeElement, turns.textContent], [false, first, "Close as duplicate"]);
  const sends = sent.length;
  box.value = "see there";
  first.value = "the other one";
  turns.click();
  await settle(window);
  assert.equal(view.querySelector(".ending > [role=status]").textContent, "Name the issue as #12, owner/name#12, or by its address.");
  assert.equal(sent.length, sends, "nor is what is written sent");
  box.value = "";
  const names = { 12: ["o", "r", 12], "#12": ["o", "r", 12], "a/b#3": ["a", "b", 3], "https://github.com/a/b/issues/4#issuecomment-1": ["a", "b", 4], "https://detente.example/issue/a/b/5": ["a", "b", 5] };
  for (const [text, [owner, repo, number]] of Object.entries(names)) {
    given["/api/pull/o/r/8/act"] = { state: "CLOSED", stateReason: "DUPLICATE", duplicateOf: { number, repository: { nameWithOwner: `${owner}/${repo}` } } };
    first.value = text;
    first.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Enter" }));
    await settle(window);
    assert.deepEqual(sent.at(-1).body, { action: "duplicate", id: "I1", of: { owner, repo, number } });
    const facts = view.querySelector("header .facts");
    assert.match(facts.textContent, owner === "o" ? /^closed, duplicateof #12/ : new RegExp(`^closed, duplicateof ${owner}/${repo}#${number}`));
    assert.equal(facts.querySelector("a").getAttribute("href"), `/issue/${owner}/${repo}/${number}`);
    assert.equal(first.hidden, true);
    given["/api/pull/o/r/8/act"] = { state: "open", stateReason: null };
    turns.click();
    await settle(window);
    assert.match(view.querySelector("header .facts").textContent, /^open/);
  }
  first.value = "";
  given["/api/pull/o/r/8/act"] = { state: "closed", stateReason: "duplicate" };
  turns.click();
  await settle(window);
  assert.deepEqual(sent.at(-1).body, { action: "state", open: false, issue: true, reason: "duplicate" });
  assert.equal(view.querySelector(".chip").textContent, "closed, duplicate");

  // Its title and description are edited as an issue's.
  given["/api/pull/o/r/8/act"] = { title: "Fixed", body: "now", bodyHTML: "<p>now</p>" };
  button(view, "Edit title and description").click();
  view.querySelector("input[aria-label=Title]").value = "Fixed";
  button(view, "Save").click();
  await settle(window);
  assert.deepEqual(sent.at(-1).body, { action: "edit", title: "Fixed", title_was: "Broken `x`", body: "It broke", was: "It broke", issue: true });
  assert.equal(view.querySelector("h1").textContent, "Fixed #8");
  assert.match(view.textContent, /Assignees.*bo/s);
  assert.match(view.textContent, /Labels.*bug/s);

  // One who may not change it only comments; one closed without a reason is just closed.
  const read = await page("/issue/o/r/8", { "/api/issue/o/r/8": issue({ viewerCanUpdate: false, state: "CLOSED", bodyHTML: "", comments: { totalCount: 0, nodes: [] }, timelineItems: { nodes: [] } }) });
  assert.deepEqual([button(read.view, "Reopen issue"), button(read.view, "Edit title and description")], [undefined, undefined]);
  assert.equal(read.view.querySelector(".chip").textContent, "closed");
  assert.ok(button(read.view, "Comment"));
  assert.ok(!/Conversation|Description/.test(read.view.textContent));
  const gone = await page("/issue/o/r/9", {});
  assert.match(gone.view.querySelector("[role=alert]").textContent, /no \/api\/issue\/o\/r\/9/);
});

test("rows updated since they were opened have a dot, but not for what the reader did", async () => {
  const at = Date.parse(when);
  const who = { "/api/who": { login: "me" } };
  const seen = (path, updated) => ({ path, repo: "o/r", number: Number(path.split("/").at(-1)), title: "t", updated, at });
  const keep = (list) => (w) => w.localStorage.setItem("me/recent", JSON.stringify(list));
  const dotted = (view) => [...view.querySelectorAll("a.row")].filter((a) => a.querySelector(".news")).map((a) => a.getAttribute("href"));
  const issue = { __typename: "Issue", number: 4, title: "Broken", url: "u", state: "OPEN", updatedAt: when,
    repository: { nameWithOwner: "o/r" }, author: { login: "bo" }, comments: { totalCount: 1 } };
  // 1 was updated since, 2 was not, 3 was never opened, and 5 is of a version that kept only
  // when it was opened.
  const list = [seen("/pr/o/r/1", at - 1000), seen("/pr/o/r/2", at), seen("/issue/o/r/4", at - 1000),
    { ...seen("/pr/o/r/5"), at: at - 1000 }, seen("/pr/o/r/6", at - 1000)];
  const found = { issueCount: 5, nodes: [row(1), row(2), row(3), issue, row(5)] };

  const search = await page("/search?q=x", { "/api/search?q=x": { found }, ...who }, keep(list));
  assert.deepEqual(dotted(search.view), ["/pr/o/r/1", "/issue/o/r/4", "/pr/o/r/5"]);
  assert.equal(search.view.querySelector(".news").getAttribute("aria-label"), "Updated since you opened it");
  const repo = await page("/pr/o/r", { ...listed("o/r", found), ...who }, keep(list));
  assert.deepEqual(dotted(repo.view), ["/pr/o/r/1", "/issue/o/r/4", "/pr/o/r/5"]);
  // Under "Recently viewed" too, for what one of the lists has: nothing is known of 6.
  const home = await page("/", { "/api/me": { login: "me" }, "/api/pulls": { requested: found, mine: none, reviewed: none } }, keep(list));
  assert.deepEqual(dotted(home.view.querySelector("details.card")), ["/pr/o/r/1", "/issue/o/r/4", "/pr/o/r/5"]);
  // Another's are not the reader's.
  const other = await page("/search?q=x", { "/api/search?q=x": { found }, "/api/who": { login: "bo" } }, keep(list));
  assert.deepEqual(dotted(other.view), []);

  const { view, window } = await page("/pr/o/r/7", {
    ...answers(pull({ updatedAt: when }), [file("a.rs")]), ...who, "/api/preview": { html: "" }, "/api/pull/o/r/7/comment": said("<p>mine</p>"),
  }, keep([seen("/pr/o/r/2", 5)]));
  const updated = () => JSON.parse(window.localStorage.getItem("me/recent")).map((r) => r.updated);
  assert.deepEqual(updated(), [at, 5]);
  // The time is the server's, so a clock that is off leaves no dot.
  const wrote = "Tue, 01 Jan 2030 00:00:00 GMT";
  const { fetch } = window;
  window.fetch = async (...asked) => Object.assign(await fetch(...asked), { headers: new Headers({ date: wrote }) });
  const review = view.querySelector("#review");
  review.querySelector("textarea").value = "Fine";
  button(review, "Preview").click();
  await settle(window);
  assert.deepEqual(updated(), [at, 5]);
  button(review, "Comment").click();
  await settle(window);
  assert.deepEqual(updated(), [Date.parse(wrote), 5]);
});

test("a row says when it was updated, or opened in a list sorted by that", async () => {
  const opened = new Date(Date.now() - 50 * 3600e3).toISOString();
  const issue = { ...row(9), __typename: "Issue", state: "OPEN", createdAt: opened, comments: { totalCount: 0 } };
  const facts = async (path, answer) => [...(await page(path, answer)).view.querySelectorAll("a.row .facts")].map((of) => of.textContent);
  for (const [q, says] of [["x", "ann, updated 3h ago"], ["x sort:updated-asc", "ann, updated 3h ago"], ["x sort:created-asc", "ann, opened 2d ago"]]) {
    const [pulls, issues] = [new URLSearchParams({ q }), new URLSearchParams({ q, issues: "true" })];
    assert.ok((await facts(`/search?${pulls}`, { [`/api/search?${pulls}`]: { found: { issueCount: 1, nodes: [row(1, { createdAt: opened })] } } }))[0].startsWith(says), q);
    // One without comments says nothing of them.
    assert.deepEqual(await facts(`/search?${issues}`, { [`/api/search?${issues}`]: { found: { issueCount: 1, nodes: [issue] } } }), [says]);
  }
});

test("pull requests and issues are searched for", async () => {
  const issue = { __typename: "Issue", number: 9, title: "Broken", url: "https://github.com/o/r/issues/9", state: "OPEN",
    updatedAt: when, repository: { nameWithOwner: "o/r" }, author: { login: "bo" }, comments: { totalCount: 1 } };
  const given = { "/api/search?q=repo%3Ao%2Fr+is%3Aopen&issues=true": { found: { issueCount: 1, nodes: [issue] } } };
  const { view, window } = await page("/search?q=repo%3Ao%2Fr+is%3Aopen&issues=true", given);
  assert.equal(window.document.title, "repo:o/r is:open - search");
  const link = view.querySelector("a.row");
  assert.deepEqual([link.getAttribute("href"), link.target], ["/issue/o/r/9", ""]);
  assert.match(link.textContent, /o\/r #9Brokenbo, updated 3h ago1 comment/);
  const form = view.querySelector("form[role=search]");
  assert.equal(form.querySelector("input").value, "repo:o/r is:open");
  // The other kind, what is open or closed, and the order are a tap away.
  const cuts = () => [...view.querySelectorAll("nav.tabs a")].map((a) => [a.textContent, a.getAttribute("href"), a.getAttribute("aria-current")]);
  assert.deepEqual(cuts(), [["Pull requests", "/search?q=repo%3Ao%2Fr+is%3Aopen", null], ["Issues", "/search?q=repo%3Ao%2Fr+is%3Aopen&issues=true", "page"],
    ["Repositories", "/search?q=repo%3Ao%2Fr+is%3Aopen&repos=true", null],
    ["Open", "/search?q=repo%3Ao%2Fr&issues=true", "true"], ["Closed", "/search?q=repo%3Ao%2Fr+is%3Aclosed&issues=true", null]]);
  form.querySelector("input").value = "typed";
  window.document.addEventListener("click", (event) => event.preventDefault());
  view.querySelector("nav.tabs a").click();
  assert.equal(cuts()[0][1], "/search?q=typed");
  const order = view.querySelector("select[aria-label=Order]");
  assert.deepEqual([order.value, [...order.options].map((o) => o.textContent)], ["", ["Best match", "Updated last", "Newest", "Oldest", "Most comments", "Longest quiet"]]);
  order.value = "created-asc";
  order.dispatchEvent(new window.Event("change"));

  const pulls = await page("/search?q=fix", { "/api/search?q=fix": { found: { issueCount: 3, nodes: [row(1)] } } });
  assert.deepEqual([...pulls.view.querySelectorAll("a.row")].map((a) => a.getAttribute("href")), ["/pr/o/r/1"]);
  assert.match(pulls.view.textContent, /Found \(3\).*2 more on GitHub/s);
  const rest = [...pulls.view.querySelectorAll("a")].find((a) => a.textContent === "2 more on GitHub");
  assert.equal(rest.href, "https://github.com/search?q=fix&type=pullrequests");
  const nothing = await page("/search?q=zzz", { "/api/search?q=zzz": { found: none } });
  assert.match(nothing.view.textContent, /No pull requests found/);
  const empty = await page("/search", {});
  assert.equal(empty.view.querySelector("a.row"), null);
  assert.ok(empty.view.querySelector("form[role=search]"));

  // What was searched for is there to be done again, the last first and once.
  const kept = [{ q: "zzz", issues: false }, { q: "old", issues: true }];
  const keeps = (w) => w.localStorage.setItem("me/searches", JSON.stringify(kept));
  const who = { "/api/who": { login: "me" } };
  const again = await page("/search?q=zzz&issues=true", { "/api/search?q=zzz&issues=true": { found: none }, ...who }, keeps);
  const held = (of) => JSON.parse(of.window.localStorage.getItem("me/searches"));
  assert.deepEqual(held(again), [{ q: "zzz", issues: true }, ...kept]);
  const before = await page("/search", { ...who, "/api/repos": [] }, keeps);
  const box = before.view.querySelector(".again");
  assert.deepEqual([...box.querySelectorAll("a")].map((a) => [a.textContent, a.getAttribute("href")]), [["zzzPull requests", "/search?q=zzz"], ["oldIssues", "/search?q=old&issues=true"]]);
  button(box, "Clear").click();
  assert.deepEqual([held(before), before.view.querySelector(".again")], [[], null]);

  // The first page searches too (jsdom does not go to other pages, so only that it is sent).
  const home = await page("/", { "/api/me": { login: "me" }, "/api/pulls": { requested: none, mine: none, reviewed: none } });
  const first = home.view.querySelector("form[role=search]");
  for (const value of ["", "label:bug"]) {
    first.querySelector("input").value = value;
    const submit = new home.window.Event("submit", { cancelable: true });
    first.dispatchEvent(submit);
    assert.equal(submit.defaultPrevented, true);
  }

  // The results page keeps its own box, with the choice of pull requests or issues.
  for (const value of ["", "fix", "o/r#7", "https://github.com/o/r/pull/7"]) {
    const submit = new empty.window.Event("submit", { cancelable: true });
    empty.view.querySelector("form[role=search] input").value = value;
    empty.view.querySelector("form[role=search]").dispatchEvent(submit);
    assert.equal(submit.defaultPrevented, true);
  }
});

const aRepo = (name, more) => ({ nameWithOwner: name, description: null, isPrivate: false, isFork: false, isArchived: false, pushedAt: when, stargazerCount: 0, primaryLanguage: null, ...more });

test("a person's page says who they are and lists their repositories", async () => {
  const ann = { __typename: "User", login: "ann", name: "Ann B", bio: "Writes code", pronouns: "they/them", company: "@acme", location: null, avatarUrl: "https://a.example/u/1?v=4",
    repositories: { totalCount: 51, pageInfo: { hasNextPage: true, endCursor: "c1" }, nodes: [
      aRepo("ann/cli", { description: "A tool", stargazerCount: 47790, primaryLanguage: { name: "Go", color: "#00ADD8" } }), null,
      aRepo("ann/fork", { isFork: true, isPrivate: true, isArchived: true, stargazerCount: 1, pushedAt: null })] } };
  const rest = { ...ann, repositories: { totalCount: 51, pageInfo: { hasNextPage: false, endCursor: null }, nodes: [aRepo("ann/old", { stargazerCount: 1234 })] } };
  const { view, window, top } = await page("/user/ann", { "/api/user/ann": ann, "/api/user/ann?after=c1": rest });
  await settle(window);
  assert.equal(window.document.title, "ann (Ann B)");
  assert.equal(view.querySelector("h1").textContent, "Ann B");
  assert.match(view.querySelector("header").textContent, /annthey\/them.*Writes code.*@acme/);
  assert.equal(view.querySelector("header img").src, "https://a.example/u/1?v=4&s=112");
  assert.equal(top.querySelector("a[target]").href, "https://github.com/ann");
  assert.deepEqual([...view.querySelectorAll("header .leads a")].map((a) => [a.textContent.trim(), a.getAttribute("href")]),
    [["Pull requests", "/search?q=author%3Aann+is%3Aopen+sort%3Aupdated-desc"], ["Issues", "/search?q=author%3Aann+is%3Aopen+sort%3Aupdated-desc&issues=true"]]);
  assert.equal(view.querySelector("h2").textContent, "Repositories (51)");
  const rows = () => [...view.querySelectorAll("a.row")].map((a) => [a.getAttribute("href"), a.textContent]);
  assert.deepEqual(rows(), [["/code/ann/cli", "ann/cliA toolGo48k starspushed 3h ago"], ["/code/ann/fork", "ann/fork1 starprivateforkarchived"]]);
  assert.equal(view.querySelector("a.row .tag").style.getPropertyValue("--label"), "#00ADD8");
  button(view, "Load more").click();
  await settle(window);
  assert.deepEqual(rows()[2], ["/code/ann/old", "ann/old1.2k starspushed 3h ago"]);
  assert.equal(button(view, "Load more").parentElement.hidden, true);
  assert.ok(view.querySelector("form[role=search] input"));

  // An organization's work is everyone's in it. One with few repositories needs no box to find one.
  const org = { __typename: "Organization", login: "acme", name: null, bio: null, location: null, avatarUrl: null, repositories: { totalCount: 0, pageInfo: { hasNextPage: false }, nodes: [] } };
  const of = await page("/user/acme", { "/api/user/acme": org });
  assert.equal(of.window.document.title, "acme");
  assert.match(of.view.querySelector("header").textContent, /acmeacmeorganization/);
  assert.equal(of.view.querySelector("header .leads a").getAttribute("href"), "/search?q=org%3Aacme+is%3Aopen+sort%3Aupdated-desc");
  assert.match(of.view.textContent, /No repositories that you can see\./);
  assert.equal(of.view.querySelector("form"), null);
});

test("repositories are searched for", async () => {
  const found = { totalCount: 1200, pageInfo: { hasNextPage: true, endCursor: "c1" }, nodes: [aRepo("o/r", { stargazerCount: 5 })] };
  const next = { totalCount: 1200, pageInfo: { hasNextPage: false }, nodes: [aRepo("o/s")] };
  const given = { "/api/repositories?q=user%3Ao+cli": { found }, "/api/repositories?q=user%3Ao+cli&after=c1": { found: next }, "/api/who": { login: "me" } };
  const { view, window, top } = await page("/search?q=user%3Ao+cli&repos=true", given);
  await settle(window);
  assert.match(view.textContent, /Found \(1,200\)/);
  assert.equal(top.querySelector("a[target]").href, "https://github.com/search?type=repositories&q=user%3Ao+cli");
  assert.deepEqual([...view.querySelectorAll("nav.tabs a")].map((a) => [a.textContent, a.getAttribute("aria-current")]), [["Pull requests", null], ["Issues", null], ["Repositories", "page"]], "none is open or closed");
  const order = view.querySelector("select[aria-label=Order]");
  assert.deepEqual([...order.options].map((o) => o.textContent), ["Best match", "Most stars", "Updated last", "Most forks"]);
  button(view, "Load more").click();
  await settle(window);
  assert.deepEqual([...view.querySelectorAll("a.row")].map((a) => a.getAttribute("href")), ["/code/o/r", "/code/o/s"]);
  assert.deepEqual(JSON.parse(window.localStorage.getItem("me/searches")), [{ q: "user:o cli", issues: "repos" }]);
  const again = await page("/search", { "/api/who": { login: "me" } }, (w) => w.localStorage.setItem("me/searches", JSON.stringify([{ q: "user:o cli", issues: "repos" }])));
  await settle(again.window);
  const link = again.view.querySelector(".again a.row");
  assert.deepEqual([link.textContent, link.getAttribute("href")], ["user:o cliRepositories", "/search?q=user%3Ao+cli&repos=true"]);
});

test("names lead to the pages of whose they are, an app's to none", async () => {
  const mention = '<p><a class="user-mention" href="https://github.com/bo">@bo</a> <a class="team-mention" href="https://github.com/orgs/o/teams/t">@o/t</a> <a href="https://github.com/zed">zed</a></p>';
  const said = (login, avatarUrl) => ({ id: login, url: "https://github.com/o/r/pull/7#issuecomment-1", author: { login, avatarUrl }, createdAt: when, body: "x", bodyHTML: "<p>x</p>" });
  const comments = { totalCount: 2, nodes: [said("dependabot", "https://avatars.githubusercontent.com/in/29110?v=4"), said("bo", "https://avatars.githubusercontent.com/u/2?v=4")] };
  const { view, top, window } = await page("/pr/o/r/7", answers(pull({ bodyHTML: mention, comments }), []));
  await settle(window);
  const names = [...view.querySelectorAll("a.who")].map((a) => a.getAttribute("href"));
  assert.deepEqual([...new Set(names)], ["/user/ann", "/user/bo"]);
  assert.match(view.textContent, /dependabot, 3h ago/);
  assert.deepEqual([...view.querySelectorAll(".text a")].slice(0, 3).map((a) => a.getAttribute("href")), ["/user/bo", "https://github.com/orgs/o/teams/t", "https://github.com/zed"]);
  assert.deepEqual([...top.querySelectorAll(".where a")].map((a) => [a.textContent, a.getAttribute("href")]), [["o/", "/user/o"], ["r", "/code/o/r"]]);
});

test("what a commit's message names is linked", async () => {
  const other = "d".repeat(40);
  const body = `See https://example.com/a_(b), (https://github.com/o/r/issues/4#issuecomment-9).
Closes #12, x/y#3; not a#1, #0, &#39;, or v1.2#rc.
This reverts commit ${other}.
https://github.com/o/r/blob/main/a.rs#L3
(http://a.b${").".repeat(900)} http://a.b/${")".repeat(100_000)} http://a.b/${".".repeat(100_000)}/`;
  const one = { title: "revert `#9` (#12)", body, author: "ann", date: when, head: COMMIT, base: other, url: "https://github.com/o/r/commit/c", commits: [], files: [], parents: [other] };
  const { view } = await page("/commit/o/r/abc1234", { "/api/repo/o/r/changes?to=abc1234": one, [`/api/repo/o/r/commit/${COMMIT}`]: { checks: null, pulls: [] } });
  const links = (of) => [...view.querySelector(of).querySelectorAll("a")].map((a) => [a.textContent, a.getAttribute("href")]);
  assert.deepEqual(links("h1"), [["#12", "/pr/o/r/12"]], "code is not a reference");
  assert.deepEqual(links("pre.message"), [
    ["https://example.com/a_(b)", "https://example.com/a_(b)"],
    ["https://github.com/o/r/issues/4#issuecomment-9", "/issue/o/r/4#issuecomment-9"],
    ["#12", "/pr/o/r/12"], ["x/y#3", "/pr/x/y/3"], [other, `/commit/o/r/${other}`],
    ["https://github.com/o/r/blob/main/a.rs#L3", "/code/o/r?ref=main&path=a.rs#L3"],
    // One as long as the others is no address, and takes no time.
    ["http://a.b", "http://a.b"]]);
  assert.equal(view.querySelector("pre.message").textContent, body);
});

test("a changed file of markup is shown as it reads, and its changes a tap away", async () => {
  const given = answers(pull({ id: "P1", headRefOid: COMMIT }), [file("docs/a.md"), file("b.rs"), file("gone.md", { status: "removed" })]);
  given[`/api/repo/o/r/rendered?path=docs%2Fa.md&ref=${COMMIT}`] = { html: '<h2>How</h2><p><a href="../b.md#x">b</a> <img src="i.png"></p>' };
  const { view, window, scrolled } = await page("/pr/o/r/7", given);
  const [a, b, gone] = view.querySelectorAll(".file");
  const offers = (f) => { button(f, "More on this file").click(); return [...f.querySelectorAll(".sheet button, .sheet a")].map((o) => o.textContent); };
  assert.deepEqual([offers(b), offers(gone), offers(a)].map((all) => all.includes("Preview")), [false, false, true]);
  button(a, "Preview").click();
  await settle(window);
  const read = a.querySelector(".readme");
  assert.deepEqual([read.querySelector("h2").textContent, a.querySelector(".diff").hidden], ["How", true]);
  assert.equal(read.querySelector("a").getAttribute("href"), `/code/o/r?ref=${COMMIT}&path=b.md#x`);
  assert.equal(read.querySelector("img").getAttribute("src"), `/api/pull/o/r/7/raw?path=docs%2Fi.png&ref=${COMMIT}`);
  assert.deepEqual(offers(a).filter((o) => /View|Preview/.test(o)), ["View changes"]);
  button(a.querySelector(".reads"), "View changes").click();
  assert.deepEqual([a.querySelector(".readme"), a.querySelector(".diff").hidden, scrolled.at(-1)], [null, false, a]);
  // What GitHub refuses is said at the file.
  given[`/api/repo/o/r/rendered?path=docs%2Fa.md&ref=${COMMIT}`] = [502, { error: "GitHub said 500" }];
  offers(a);
  button(a, "Preview").click();
  await settle(window);
  assert.match(a.querySelector(".head").textContent, /GitHub said 500/);
  assert.equal(a.querySelector(".diff").hidden, false);
});

test("a file that comes late to be shown whole leaves the reader where they went on to", async () => {
  const at = `/api/repo/o/r/rendered?path=a.md&ref=${COMMIT}`;
  const given = answers(pull({ id: "P1", headRefOid: COMMIT }), [file("a.md"), file("b.rs")]);
  given["/api/viewed"] = { viewed: true };
  /** Asks for the preview, does `meanwhile`, and then lets it come. */
  const late = async (meanwhile) => {
    let come;
    given[at] = new Promise((done) => { come = done; });
    const made = await page("/pr/o/r/7", given);
    const [a, b] = made.view.querySelectorAll(".file");
    button(a, "More on this file").click();
    button(a, "Preview").click();
    await settle(made.window);
    await meanwhile({ ...made, a, b });
    const { length } = made.scrolled;
    come({ html: "<h2>How</h2>" });
    await settle(made.window);
    return { ...made, a, b, read: a.querySelector(".readme"), diff: a.querySelector(".diff"), went: made.scrolled.slice(length) };
  };
  const head = (a) => a.querySelector(".head button");
  const stayed = await late(() => {});
  assert.deepEqual([Boolean(stayed.read), stayed.diff.hidden, stayed.went], [true, true, [stayed.a]]);

  const closed = await late(({ a }) => head(a).click());
  assert.deepEqual([closed.read, closed.diff.hidden, head(closed.a).getAttribute("aria-expanded"), closed.went], [null, true, "false", []]);
  const viewed = await late(async ({ a, window }) => {
    button(a, "Viewed").click();
    await settle(window);
  });
  assert.deepEqual([viewed.read, viewed.diff.hidden, head(viewed.a).getAttribute("aria-expanded"), viewed.went], [null, true, "false", []]);
  // Gone to a line of its changes: those stay.
  const commented = await late(({ a }) => {
    button(a, "More on this file").click();
    button(a, "Comment on file").click();
  });
  assert.deepEqual([commented.read, commented.diff.hidden, commented.went], [null, false, []]);
  // Read on to the next file: it is there to go back to.
  const on = await late(({ a }) => {
    for (const e of [a, a.querySelector(".head")]) e.getBoundingClientRect = () => ({ top: -900, bottom: -20, height: 880 });
  });
  assert.deepEqual([Boolean(on.read), on.went], [true, []]);
});

test("an issue is begun from a comment, which it quotes and links to", async () => {
  const url = "https://github.com/o/r/issues/7#issuecomment-1";
  const from = async (body) => {
    const comment = said("<p>x</p>", { id: "IC_1", url, body });
    const { view } = await page("/issue/o/r/7", { "/api/issue/o/r/7": { number: 7, title: "It", url: "https://github.com/o/r/issues/7", state: "OPEN", createdAt: when, author: { login: "ann" }, repository: {}, comments: { totalCount: 1, nodes: [comment] } } });
    const element = view.querySelector("#issuecomment-1");
    button(element, "More actions").click();
    const href = [...element.querySelectorAll(".menu a")].find((a) => a.textContent === "New issue").getAttribute("href");
    const at = new URL(href, "https://detente.example");
    return { href, at: at.pathname, title: at.searchParams.get("title"), body: at.searchParams.get("body") };
  };
  const made = await from("> They said\r\n\r\n### **Also** [the `cache`](https://x.example) grows\r\nwithout end");
  assert.deepEqual([made.at, made.title], ["/issue/o/r/new", "Also the `cache` grows"]);
  assert.equal(made.body, `> > They said\n>\n> ### **Also** [the \`cache\`](https://x.example) grows\n> without end\n\nFrom ${url}`);
  // A long one is cut, as an address is not to be of any length.
  const long = await from(`${"word ".repeat(40)}\n${"\u00e9".repeat(5000)}`);
  assert.deepEqual([long.href.length <= 6000, long.title.length <= 103, /word\.\.\.$/.test(long.title)], [true, true, true]);
  assert.match(long.body, new RegExp(`\u00e9\\.\\.\\.\\n\\nFrom ${url}$`));

  // What was being written of another issue stays over it, and it is added once.
  const given = { "/api/who": { login: "ann" } };
  let kept = { "ann/writing:issue/o/r/new": JSON.stringify({ title: "Mine", body: "begun" }) };
  const open = async () => {
    const { view, window } = await page(made.href, given, (w) => { for (const [name, text] of Object.entries(kept)) w.localStorage.setItem(name, text); });
    const box = view.querySelector("textarea");
    box.dispatchEvent(new window.Event("input"));
    kept = { ...window.localStorage };
    return [view.querySelector("input").value, box.value];
  };
  assert.deepEqual(await open(), ["Mine", `begun\n\n${made.body}`]);
  assert.deepEqual(await open(), ["Mine", `begun\n\n${made.body}`]);
});

test("a commit shows what was said of it, and takes a comment", async () => {
  const patch = "@@ -1,3 +1,3 @@ fn a\n one\n-two\n+2\n three\n@@ -20,2 +20,2 @@\n-x\n+y\n z";
  const one = { title: "fix it", body: "", author: "ann", date: when, head: COMMIT, base: "b".repeat(40), parents: [],
    url: `https://github.com/o/r/commit/${COMMIT}`, commits: [], files: [{ ...file("a.rs"), patch }, file("b.rs")] };
  const says = (n, over = {}) => ({ id: `CC_${n}`, createdAt: when, body: `said ${n}`, bodyHTML: `<p>said ${n}</p>`, author: { login: "cy" },
    url: `${one.url}#commitcomment-${n}`, reactionGroups: [], path: null, position: null, ...over });
  const nodes = [says(1, { viewerCanUpdate: true, viewerCanDelete: true }), says(2, { path: "a.rs", position: 7, url: `${one.url}#r2` }),
    says(3, { path: "a.rs", position: 2 }), says(4, { path: "gone.rs", position: 1 })];
  const given = { "/api/repo/o/r/changes?to=abc1234": one, "/api/who": { login: "me" },
    [`/api/repo/o/r/commit/${COMMIT}`]: { checks: null, pulls: [], comments: { totalCount: 6, nodes } },
    [`/api/repo/o/r/commit/${COMMIT}/comment`]: says(5), "/api/comment/CC_1/edit": { body: "new", bodyHTML: "<p>new</p>" }, "/api/comment/CC_1/delete": { deleted: true } };
  const { view, window, sent, scrolled } = await page("/commit/o/r/abc1234#r2", given);
  await settle(window);
  const talk = card(view, "Comments");
  assert.equal(talk.querySelector("summary").textContent, "Comments (6)");
  assert.equal(talk.querySelector("a.pad, .pad a").getAttribute("href"), one.url, "those before are on GitHub");
  const all = () => [...talk.querySelectorAll(".said")];
  assert.equal(all().length, 4);
  // One on a line leads to it, on the side it is on.
  assert.equal(all()[0].querySelector("button.plain:not(.shows)"), null);
  assert.ok(button(all()[1], "a.rs:20"));
  assert.ok(button(all()[2], "a.rs:2"));
  assert.match(all()[3].textContent, /^gone\.rs/);
  assert.ok(view.querySelector(".aimed") === all()[1] && scrolled.includes(all()[1]), "the one the address names is gone to");
  button(all()[1], "a.rs:20").click();
  assert.match(scrolled.at(-1).textContent, /y$/);
  button(all()[2], "a.rs:2").click();
  assert.match(scrolled.at(-1).textContent, /two$/);
  button(view.querySelector("header"), "6 comments").click();
  assert.equal(scrolled.at(-1), talk);

  const box = view.querySelector(".ending textarea");
  write(window, box, "why?");
  button(view.querySelector(".ending"), "Comment").click();
  await settle(window);
  assert.deepEqual(sent.at(-1), { url: `/api/repo/o/r/commit/${COMMIT}/comment`, body: { body: "why?" } });
  assert.deepEqual([talk.querySelector("summary").textContent, all().length, box.value], ["Comments (7)", 5, ""]);
  button(all()[0], "Edit").click();
  write(window, all()[0].querySelector("textarea"), "new");
  button(all()[0], "Save").click();
  await settle(window);
  assert.deepEqual(sent.at(-1), { url: "/api/comment/CC_1/edit", body: { body: "new", was: "said 1" } });
  button(all()[0], "Delete").click();
  button(all()[0].querySelector(".sure"), "Delete").click();
  await settle(window);
  assert.deepEqual([talk.querySelector("summary").textContent, all().length], ["Comments (6)", 4]);

  // Without any there is only the box, and one who is not signed in has none.
  given[`/api/repo/o/r/commit/${COMMIT}`] = { checks: null, pulls: [], comments: { totalCount: 0, nodes: [] } };
  const quiet = await page("/commit/o/r/abc1234", given);
  await settle(quiet.window);
  assert.equal(card(quiet.view, "Comments").hidden, true);
  assert.ok(quiet.view.querySelector(".ending textarea"));
  const missing = await page("/commit/o/r/abc1234#commitcomment-9", given);
  await settle(missing.window);
  assert.match(missing.view.querySelector(".missed").textContent, /comment linked to is not shown/);
  // What could not be read is said, and read again.
  const at = `/api/repo/o/r/commit/${COMMIT}`;
  const later = { ...given, [at]: [502, { error: "GitHub did not answer." }] };
  const failed = await page("/commit/o/r/abc1234", later);
  await settle(failed.window);
  assert.match(failed.view.textContent, /The checks and comments of this commit could not be read/);
  button(failed.view, "Try again").click();
  await settle(failed.window);
  assert.match(failed.view.textContent, /GitHub did not answer/);
  later[at] = { checks: "SUCCESS", pulls: [], comments: { totalCount: 1, nodes: [says(1)] } };
  button(failed.view, "Try again").click();
  await settle(failed.window);
  assert.deepEqual([card(failed.view, "Comments").querySelectorAll(".said").length, /could not be read/.test(failed.view.textContent)], [1, false]);
  assert.match(failed.view.querySelector(".facts").textContent, /Checks: passed/);
  const refused = await page("/commit/o/r/abc1234", { ...given, [at]: [404, { error: "Not found" }] });
  await settle(refused.window);
  assert.doesNotMatch(refused.view.textContent, /could not be read/);
  const out = await page("/commit/o/r/abc1234", { ...given, "/api/who": { login: "" } });
  await settle(out.window);
  assert.equal(out.view.querySelector("textarea"), null);
  assert.equal(out.made.named(`${one.url}#r2`), `/commit/o/r/${COMMIT}#discussion_r2`);
  assert.equal(out.made.named(`${one.url}#commitcomment-3`), `/commit/o/r/${COMMIT}#commitcomment-3`);
});

test("a branch is made for an issue", async () => {
  const issue = { id: "I1", number: 8, title: "Caf\u00e9's `parse()` can't read a very long line of text that goes on and on", url: "https://github.com/o/r/issues/8", state: "OPEN", createdAt: when,
    author: { login: "cy" }, bodyHTML: "", comments: { totalCount: 0, nodes: [] }, repository: { viewerPermission: "WRITE" }, linkedBranches: { nodes: [{ ref: null }] } };
  const ref = (name) => ({ name, repository: { nameWithOwner: "o/r" } });
  const given = { "/api/issue/o/r/8": issue, "/api/who": { login: "me" }, "/api/pull/o/r/8/act": { ref: ref("mine"), from: "main" } };
  const { view, window, sent } = await page("/issue/o/r/8", given);
  const row = detail(view, "Branches");
  assert.equal(row.querySelector("a"), null, "one that was deleted is not listed");
  const name = row.querySelector("input");
  assert.equal(name.parentElement.hidden, true);
  button(row, "New branch").click();
  assert.equal(name.value, "8-cafes-parse-cant-read-a-very-long-line-of-text-that-goes");
  name.value = " ";
  button(row, "Create").click();
  await settle(window);
  assert.match(row.textContent, /Name the branch first/);
  assert.equal(sent.length, 0);
  name.value = "mine";
  name.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Enter" }));
  await settle(window);
  assert.deepEqual(sent.at(-1).body, { action: "begin_branch", name: "mine" });
  assert.deepEqual([row.querySelector("a").textContent, row.querySelector("a").getAttribute("href")], ["mine", "/code/o/r?ref=mine"]);
  assert.match(row.textContent, /Made from main\./);
  assert.equal(name.parentElement.hidden, true);
  assert.match(detailed(view), /branch mine/);

  // A reader sees those there are, and no row without one.
  const reader = { ...issue, repository: { viewerPermission: "READ" } };
  const read = await page("/issue/o/r/8", { ...given, "/api/issue/o/r/8": { ...reader, linkedBranches: { nodes: [{ ref: ref("a") }, { ref: ref("b") }] } } });
  assert.equal(button(detail(read.view, "Branches"), "New branch"), undefined);
  assert.match(detailed(read.view), /2 branches/);
  const none = await page("/issue/o/r/8", { ...given, "/api/issue/o/r/8": reader });
  assert.equal(detail(none.view, "Branches"), undefined);
});

test("a commit and a comparison show their files without a pull request", async () => {
  const one = {
    title: "fix `it`", body: "and why", author: "ann", date: when, head: COMMIT, base: "b".repeat(40),
    url: "https://github.com/o/r/commit/c", commits: [], files: [file("a.rs"), file("b.rs")],
    parents: ["b".repeat(40), "d".repeat(40)],
  };
  const { view, window, scrolled } = await page("/commit/o/r/abc1234", { "/api/repo/o/r/changes?to=abc1234": one,
    [`/api/repo/o/r/commit/${COMMIT}`]: { checks: "FAILURE", pulls: [{ number: 7, title: "Fix it", state: "MERGED" }] } });
  await settle(window);
  assert.equal(view.querySelector("h1").textContent, "fix it");
  assert.equal(view.querySelector("h1 code").textContent, "it");
  assert.match(view.querySelector(".facts").textContent, /ann.*ccccccc.*2 files/);
  assert.equal(view.querySelector("pre.message").textContent, "and why");
  assert.equal(view.querySelectorAll(".file, section").length >= 2, true);
  assert.equal(view.querySelector("input[type=checkbox][aria-label^='Viewed']"), null, "nothing is marked");
  // It leads to what it was made on, and to the pull request it came by.
  const leads = [...view.querySelectorAll("header .facts a")].map((a) => [a.textContent, a.getAttribute("href")]);
  assert.deepEqual(leads, [["Parent 1", `/commit/o/r/${"b".repeat(40)}`], ["Parent 2", `/commit/o/r/${"d".repeat(40)}`], ["Browse code", `/code/o/r?ref=${COMMIT}`], ["#7", "/pr/o/r/7"]]);
  assert.equal(view.querySelector("header .button"), null);
  assert.match(view.querySelector(".facts").textContent, /Checks: failed/);
  let copied = null;
  Object.defineProperty(window.navigator, "clipboard", { value: { writeText: async (text) => { copied = text; } } });
  button(view, "Copy SHA").click();
  await settle(window);
  assert.deepEqual([copied, view.querySelector("header [role=status]").textContent], [COMMIT, "Copied."]);
  // The files are gone to by name.
  const files = [...view.querySelectorAll("details.card")].find((c) => /^Files \(2\)/.test(c.textContent));
  const [, second] = files.querySelectorAll(".to");
  assert.equal(second.textContent, "b.rs+3 -2");
  second.click();
  assert.equal(scrolled.at(-1), view.querySelectorAll(".file")[1]);
  // They still are when they were drawn anew without the changes of whitespace alone.
  one.files[1].patch = "@@ -1,1 +1,1 @@\n-x\n+ x";
  const spaced = await page("/commit/o/r/abc1234", { "/api/repo/o/r/changes?to=abc1234": one });
  [...spaced.view.querySelectorAll(".wrap label")].find((l) => /Hide whitespace/.test(l.textContent)).querySelector("input").click();
  spaced.view.querySelectorAll(".files .to")[1].click();
  assert.equal(spaced.scrolled.at(-1), spaced.view.querySelectorAll(".file")[1]);
  assert.match(spaced.scrolled.at(-1).textContent, /Only whitespace changed\./);

  const range = {
    title: "main...feat/x", diverged: true, head: COMMIT, base: "b".repeat(40), url: null,
    commits: [{ sha: COMMIT, message: "second", author: "ann" }, { sha: "d".repeat(40), message: "first", author: null }],
    files: [],
  };
  const compared = await page("/compare/o/r/main...feat/x", { "/api/repo/o/r/changes?from=main&to=feat%2Fx": range });
  assert.match(compared.view.textContent, /2 commits/);
  assert.match(compared.view.textContent, /have diverged/);
  assert.match(compared.view.textContent, /No files changed\./);
  const rows = [...compared.view.querySelectorAll("a.row")];
  assert.deepEqual(rows.map((r) => r.getAttribute("href")), [`/commit/o/r/${COMMIT}`, `/commit/o/r/${"d".repeat(40)}`]);
  assert.equal(compared.top.querySelector("a[target]").href, "https://github.com/o/r");

  const many = { ...range, files: Array.from({ length: 300 }, (_, n) => file(`f${n}.rs`, { patch: "" })) };
  const full = await page("/compare/o/r/a...b", { "/api/repo/o/r/changes?from=a&to=b": many });
  assert.match(full.view.textContent, /GitHub lists 300 files at most/);
});

/** Chooses `label` of what can be done with the notifications at once. */
function tidy(window, view, label) {
  const pick = view.querySelector("select[aria-label='Clean up']");
  assert.equal(pick.hidden, false);
  choose(window, pick, [...pick.options].find((o) => o.textContent === label).value);
}

test("notifications are opened, done with, and marked read", async () => {
  const note = (id, extra = {}) => ({ id, unread: true, reason: "review_requested", updatedAt: when, title: `Note \`${id}\``, kind: "PullRequest", repo: "o/r", number: 7,
    path: `/pr/o/r/7#issuecomment-${id}`, url: null, state: "OPEN", author: { login: "ann" }, ...extra });
  const rows = [note("1"), note("2", { state: "MERGED", reason: "subscribed", unread: false }),
    note("3", { kind: "Discussion", number: null, path: null, url: "https://github.com/o/r/discussions", state: undefined, author: undefined, reason: "some_new_one" })];
  const who = { login: "me", wide: true, wider: true };
  const given = {
    "/api/who": who, "/api/notifications?page=1": { rows, more: true }, "/api/notifications/1": {}, "/api/notifications/2": {},
    "/api/notifications/3": [502, { error: "GitHub said no" }], "POST /api/notifications": {},
  };
  const { window, view, top, asked, sent } = await page("/notifications", given);
  assert.equal(top.querySelector("a[target]").href, "https://github.com/notifications");
  const notes = () => [...view.querySelectorAll(".note")];
  assert.deepEqual(notes().map((n) => n.querySelector("a").getAttribute("href")), ["/pr/o/r/7#issuecomment-1", "/pr/o/r/7#issuecomment-2", "https://github.com/o/r/discussions"]);
  assert.match(notes()[0].textContent, /o\/r #7Note 1ann, 3h agowants your review/);
  assert.match(notes()[1].textContent, /mergedwatching$/);
  assert.match(notes()[2].textContent, /some new onediscussion$/, "what is no pull request says what it is");
  assert.deepEqual(notes().map((n) => Boolean(n.querySelector(".news"))), [true, false, true]);
  assert.equal(notes()[2].querySelector("a").target, "_blank");

  // Opening one reads it.
  window.document.addEventListener("click", (event) => event.preventDefault());
  notes()[0].querySelector("a").click();
  notes()[0].querySelector("a").click();
  assert.equal(notes()[0].querySelector(".news"), null);
  assert.deepEqual(sent.splice(0), [{ url: "/api/notifications/1", body: { action: "read" } }]);
  // One done with is gone, and the next has the focus.
  button(view, "Done with Note `2`").click();
  await settle(window);
  assert.deepEqual(sent.splice(0), [{ url: "/api/notifications/2", body: { action: "done" } }]);
  assert.equal(notes().length, 2);
  assert.equal(window.document.activeElement.getAttribute("aria-label"), "Done with Note `3`");
  // One that fails stays, and says so.
  button(view, "Done with Note `3`").click();
  await settle(window);
  assert.match(notes()[1].textContent, /GitHub said no/);
  assert.equal(button(view, "Done with Note `3`").disabled, false);

  // Those taken off the list moved the others up: the first page is read again.
  given["/api/notifications?page=1"] = { rows: [rows[2], note("4")], more: false };
  button(view, "Load more").click();
  await settle(window);
  assert.deepEqual(notes().map((n) => n.querySelector("b").textContent), ["Note 1", "Note 3", "Note 4"]);
  assert.equal(button(view, "Load more").hidden, true);
  // All are marked, and the list is read again in place of what shows, which stays when it can not be.
  given["/api/notifications?page=1"] = [502, { error: "GitHub is away" }];
  tidy(window, view, "Mark all as read");
  assert.equal(sent.some((s) => s.body.until), false, "asked first");
  button(view, "Mark as read").click();
  await settle(window);
  assert.match(view.querySelector("[role=alert]").textContent, /GitHub is away\. What is shown is from before\./);
  assert.equal(notes().length, 3);
  given["/api/notifications?page=1"] = { rows: [], more: false };
  tidy(window, view, "Mark all as read");
  button(view, "Mark as read").click();
  await settle(window);
  assert.ok(Date.now() - Date.parse(sent.find((s) => s.body.until).body.until) < 60e3);
  assert.match(view.textContent, /Nothing unread\./);

  // Those of one repository, once there are more.
  const only = (of) => of.view.querySelector("select[aria-label=Repository]");
  const listing = [note("1"), note("2", { repo: "a/b" })];
  const gives = { "/api/who": who, "/api/notifications?participating=true&page=1": { rows: listing, more: false } };
  const both = await page("/notifications?show=mine", gives);
  assert.deepEqual([only(both).hidden, only(both).value, [...only(both).options].map((o) => o.textContent)], [false, "", ["Repository", "a/b", "o/r"]]);
  only(both).value = "a/b";
  only(both).dispatchEvent(new both.window.Event("change"));

  // Of those the reader takes part in, only the ones listed are marked: GitHub would mark all others too.
  gives["/api/notifications/several"] = { done: [1] };
  tidy(both.window, both.view, "Mark these as read");
  assert.match(both.view.textContent, /Mark 2 notifications as read\?/);
  button(both.view, "Mark as read").click();
  await settle(both.window);
  assert.deepEqual(both.sent.splice(0), [{ url: "/api/notifications/several", body: { action: "read", ids: [1, 2] } }]);
  assert.match(both.view.textContent, /GitHub took 1 of 2\. Try again for the others\./);
  assert.deepEqual([...both.view.querySelectorAll(".note")].map((n) => n.classList.contains("seen")), [true, false]);
  gives["/api/notifications/several"] = { done: [2] };
  gives["/api/notifications?participating=true&page=1"] = { rows: [], more: false };
  tidy(both.window, both.view, "Mark these as read");
  assert.match(both.view.textContent, /Mark 1 notification as read\?/);
  button(both.view, "Mark as read").click();
  await settle(both.window);
  assert.deepEqual(both.sent.map((s) => s.body), [{ action: "read", ids: [2] }]);
  assert.match(both.view.textContent, /Nothing unread\./);
  const one = await page("/notifications?repo=a/b", { "/api/who": who, "/api/notifications?repo=a%2Fb&page=1": { rows: [listing[1]], more: false }, "POST /api/notifications": {} });
  assert.deepEqual([only(one).hidden, only(one).value], [false, "a/b"]);
  assert.deepEqual([...one.view.querySelectorAll(".tabs a")].map((a) => a.getAttribute("href")), ["/notifications?repo=a%2Fb", "/notifications?show=mine&repo=a%2Fb", "/notifications?show=all&repo=a%2Fb"]);
  tidy(one.window, one.view, "Mark all as read");
  assert.match(one.view.textContent, /Mark all of a\/b as read\?/);
  button(one.view, "Mark as read").click();
  await settle(one.window);
  assert.equal(one.sent.at(-1).body.repo, "a/b");

  const all = await page("/notifications?show=all", { "/api/who": who, "/api/notifications?all=true&page=1": { rows: [], more: false } });
  assert.match(all.view.textContent, /No notifications\./);
  assert.equal(all.view.querySelector("[aria-current=page]").textContent, "All");

  // The GitHub App is given none, which is said without asking.
  const apped = await page("/notifications", { "/api/who": { login: "me", wide: false, wider: true } });
  assert.match(apped.view.textContent, /only to an OAuth sign in/);
  assert.equal(apped.view.querySelector("a.primary").getAttribute("href"), "/login?with=oauth&next=%2Fnotifications");
  assert.equal(apped.asked.some((a) => a.includes("/api/notifications")), false);
  const out = await page("/notifications", { "/api/who": [401, {}], "/api/notifications?page=1": [401, { error: "signed out" }] });
  assert.match(out.view.textContent, /Sign in with GitHub/);

  // The first page has how many are not read.
  const home = { "/api/pulls": { requested: none, mine: none, reviewed: none }, "/api/notifications?brief=true": { rows, more: true } };
  const first = await page("/", { ...home, "/api/me": { login: "me", wide: true } });
  await settle(first.window);
  assert.equal(first.top.querySelector(".bell").textContent, "3+");
  assert.equal(first.top.querySelector(".bell").getAttribute("aria-label"), "Notifications (3+ unread)");
  const app = await page("/", { ...home, "/api/me": { login: "me", wide: false } });
  assert.equal(app.top.querySelector(".bell"), null);
  assert.equal(app.made.named("https://github.com/notifications?query=x"), "/notifications");
});

test("the notifications of a kind are done with at once", async () => {
  const note = (id, extra = {}) => ({ id, unread: true, reason: "subscribed", updatedAt: when, title: `Note ${id}`, kind: "PullRequest", repo: "o/r", number: 7, path: `/pr/o/r/${id}`, url: null, state: "OPEN", ...extra });
  const release = { kind: "Release", number: null, state: undefined };
  const rows = [note("1"), note("2", { state: "MERGED", unread: false }), note("3", { kind: "Issue", state: "CLOSED" }), note("4", release), note("5", release), note("6", { unread: false })];
  const list = "/api/notifications?all=true&page=1";
  const several = "/api/notifications/several";
  const given = { "/api/who": { login: "me", wide: true }, [list]: { rows, more: true }, [several]: { done: [2, 3] } };
  const { window, view, sent, asked } = await page("/notifications?show=all", given);
  const shown = () => [...view.querySelectorAll(".note b")].map((b) => b.textContent.slice(5)).join(" ");
  const pick = view.querySelector("select[aria-label='Clean up']");
  const offers = () => [...pick.options].map((o) => o.textContent);
  assert.deepEqual(offers(), ["Clean up", "Mark all as read", "Done with 2 read notifications", "Done with 2 merged or closed ones", "Done with 2 releases"]);

  // Asked first, with how many: another choice asks anew, and one that is cancelled does nothing.
  tidy(window, view, "Done with 2 releases");
  assert.equal(pick.value, "");
  tidy(window, view, "Done with 2 merged or closed ones");
  assert.deepEqual([...view.querySelectorAll(".sure")].map((s) => s.getAttribute("aria-label")), ["Done with 2 merged or closed ones? 1 unread."]);
  button(view, "Cancel").click();
  assert.deepEqual([view.querySelector(".sure"), window.document.activeElement, sent.length], [null, pick, 0]);

  tidy(window, view, "Done with 2 merged or closed ones");
  button(view.querySelector(".sure"), "Done").click();
  await settle(window);
  assert.deepEqual(sent.splice(0), [{ url: several, body: { action: "done", ids: [2, 3] } }]);
  assert.equal(shown(), "1 4 5 6");
  assert.deepEqual(offers(), ["Clean up", "Mark all as read", "Done with 1 read notification", "Done with 2 releases"]);

  // One that GitHub did not take stays, and can be tried again.
  given[several] = { done: [4] };
  tidy(window, view, "Done with 2 releases");
  button(view.querySelector(".sure"), "Done").click();
  await settle(window);
  assert.equal(shown(), "1 5 6");
  assert.match(view.querySelector(".cleaning").textContent, /GitHub took 1 of 2\. Try again for the others\./);
  assert.deepEqual(Object.keys(JSON.parse(window.sessionStorage.getItem("inbox")).done), ["2", "3", "4"]);

  // When none is left the next ones come by themselves, past those GitHub still has though they are done with.
  given["/api/notifications/1"] = {};
  given["/api/notifications/6"] = {};
  for (const id of [1, 6]) button(view, `Done with Note ${id}`).click();
  given[several] = { done: [5] };
  given[list] = { rows, more: true };
  given["/api/notifications?all=true&page=2"] = { rows: [note("7")], more: true };
  tidy(window, view, "Done with 1 release");
  button(view.querySelector(".sure"), "Done").click();
  await settle(window);
  assert.deepEqual([shown(), asked.filter((a) => a.includes("&page=")).map((a) => a.at(-1)).join("")], ["7", "112"]);
});

test("come back to, the notifications read are where they were, and those done with stay gone", async () => {
  const hours = (n) => new Date(Date.now() - n * 3600e3).toISOString();
  const note = (id, ago, extra = {}) => ({ id, unread: true, reason: "mention", updatedAt: hours(ago), title: `Note ${id}`, kind: "PullRequest", repo: "o/r", number: 7, path: `/pr/o/r/${id}`, url: null, state: "OPEN", ...extra });
  const list = "/api/notifications?page=1";
  const [one, two, three] = [note("1", 1), note("2", 2), note("3", 3)];
  const given = { "/api/who": { login: "me", wide: true }, [list]: { rows: [one, two, three], more: false }, "/api/notifications/2": {}, "/api/notifications/3": {}, "/api/notifications/1": [502, { error: "GitHub said no" }] };
  const { window, view, top } = await page("/notifications", given);
  const shown = (of = view) => [...of.querySelectorAll(".note")].map((n) => `${n.querySelector("b").textContent.slice(5)}${n.classList.contains("seen") ? " read" : ""}`);
  const comeBack = () => window.dispatchEvent(new window.PageTransitionEvent("pageshow", { persisted: true }));
  window.document.addEventListener("click", (event) => event.preventDefault());
  view.querySelectorAll(".note > a")[1].click();
  assert.deepEqual(shown(), ["1", "2 read", "3"]);

  // What GitHub had before one was read and another done with comes after both.
  let old;
  given[list] = new Promise((answer) => { old = () => answer({ rows: [one, two, three], more: false }); });
  comeBack();
  await settle(window);
  button(view, "Done with Note 3").click();
  await settle(window);
  old();
  await settle(window);
  assert.deepEqual(shown(), ["1", "2 read"]);
  // Then the one read is no longer in its list, and there is a later one.
  given[list] = { rows: [note("4", 0), one], more: false };
  comeBack();
  await settle(window);
  assert.deepEqual(shown(), ["4", "1", "2 read"]);
  // A longer list has it once it is that far.
  given[list] = { rows: [note("4", 0), one], more: true };
  comeBack();
  await settle(window);
  assert.deepEqual(shown(), ["4", "1"]);
  given[list] = { rows: [note("5", 5)], more: false };
  button(view, "Load more").click();
  await settle(window);
  assert.deepEqual(shown(), ["4", "1", "2 read", "5"]);
  // One that could not be marked is listed again, and so is one that something new is on.
  given[list] = { rows: [note("3", 0), one, note("2", 0.5)], more: false };
  button(view, "Done with Note 1").click();
  await settle(window);
  comeBack();
  await settle(window);
  assert.deepEqual(shown(), ["3", "1", "2"]);

  // The browser may not have kept the page. Opened anew, or refreshed, it is what GitHub lists.
  given[list] = { rows: [one], more: false };
  const store = window.sessionStorage.getItem("inbox");
  const opened = (type) => page("/notifications", given, (w) => {
    w.sessionStorage.setItem("inbox", store);
    w.performance.getEntriesByType = () => [{ type }];
  });
  assert.deepEqual(shown((await opened("back_forward")).view), ["1", "2 read"]);
  assert.deepEqual(shown((await opened("navigate")).view), ["1"]);
  button(top, "Refresh").click();
  await settle(window);
  assert.deepEqual(shown(), ["1"]);
});

test("the page of a notification is done with it, and leads to the next one", async () => {
  const hours = (n) => new Date(Date.now() - n * 3600e3).toISOString();
  const note = (id, extra = {}) => ({ id, unread: true, reason: "mention", updatedAt: hours(Number(id)), title: `Note ${id}`, kind: "PullRequest", repo: "o/r", number: 7, path: `/pr/o/r/${id}`, url: null, state: "OPEN", ...extra });
  const rows = [note("1"), note("7", { path: "/pr/o/r/7#issuecomment-1" }), note("8", { unread: false }), note("9", { path: null, url: "https://github.com/o/r/discussions" }), note("10", { kind: "Issue", path: "/issue/o/r/10" }), note("11")];
  const inbox = await page("/notifications", { "/api/who": { login: "me", wide: true }, "/api/notifications?page=1": { rows, more: false }, "/api/notifications/7": {} });
  inbox.window.document.addEventListener("click", (event) => event.preventDefault());
  const { view } = inbox;
  view.querySelectorAll(".note > a")[1].click();
  let store = inbox.window.sessionStorage.getItem("inbox");
  const at = (path, given) => page(path, given, (w) => {
    w.sessionStorage.setItem("inbox", store);
    w.document.addEventListener("click", (event) => { if (event.target.closest("a")) event.preventDefault(); });
  });
  const given = { ...answers(pull(), [file("a.rs")]), "/api/notifications/7": [502, { error: "GitHub said no" }], "/api/notifications/10": {}, "/api/notifications/11": {} };
  const { window, top, sent } = await at("/pr/o/r/7", given);
  const trail = () => top.querySelector(".trail");
  assert.equal(trail().textContent, "NotificationsDoneNext (2)", "but for what was read, and what is only on GitHub");
  button(trail(), "Done").click();
  await settle(window);
  assert.match(trail().textContent, /GitHub said no/);
  assert.equal(button(trail(), "Done").disabled, false);
  given["/api/notifications/7"] = {};
  button(trail(), "Done").click();
  await settle(window);
  assert.deepEqual(sent.map((s) => [s.url, s.body]), Array(2).fill(["/api/notifications/7", { action: "done" }]));
  assert.equal(trail().textContent, "NotificationsDone with itNext (2)");
  button(top, "Refresh").click();
  await settle(window);
  assert.equal(trail().textContent, "NotificationsDone with itNext (2)");
  const next = trail().querySelector("a.button");
  assert.deepEqual([next.getAttribute("href"), next.title], ["/issue/o/r/10", "Note 10"]);
  next.click();
  assert.deepEqual(sent.at(-1), { url: "/api/notifications/10", body: { action: "read" } });
  store = window.sessionStorage.getItem("inbox");

  // From that one it is one more, and no page that was not led to has any of it.
  const second = await at("/issue/o/r/10", {});
  assert.match(second.top.querySelector(".trail").textContent, /Next \(1\)/);
  second.top.querySelector(".trail a.button").click();
  store = second.window.sessionStorage.getItem("inbox");
  assert.equal((await at("/pr/o/r/11", {})).top.querySelector(".trail").textContent, "NotificationsDone");
  assert.equal((await at("/pr/o/r/7", given)).top.querySelector(".trail"), null);

  // Gone back to, the notifications show it at once.
  inbox.window.sessionStorage.setItem("inbox", store);
  inbox.window.dispatchEvent(new inbox.window.PageTransitionEvent("pageshow", { persisted: true }));
  assert.deepEqual([...view.querySelectorAll(".note")].map((n) => `${n.querySelector("b").textContent.slice(5)}${n.classList.contains("seen") ? " read" : ""}`), ["1", "8 read", "9", "10 read", "11 read"]);
});

const card = (view, name) =>[...view.querySelectorAll("details.card")].find((c) => c.querySelector("summary").textContent.startsWith(name));
/** Presses `label` in the menu at the head of `file`. */
const onFile = (file, label) => {
  button(file, "More on this file").click();
  button(file.querySelector(".head > .sheet"), label).click();
};
/** What the menu at the head of `file` has. */
const offers = (file) => {
  if (!button(file, "More on this file")) return [];
  button(file, "More on this file").click();
  const sheet = file.querySelector(".head > .sheet");
  const labels = [...sheet.children].map((of) => of.textContent);
  button(file, "More on this file").click();
  assert.equal(sheet.hidden, true);
  return labels;
};
/** The row `name` of the details of what is shown. */
const detail = (view, name) => [...view.querySelectorAll(".detail")].find((row) => !row.hidden && row.querySelector("b").textContent === name);
/** What the line of the details says. */
const detailed = (view) => card(view, "Details").querySelector("summary").textContent;
const choose = (window, select, value) => {
  select.value = value;
  select.dispatchEvent(new window.Event("change"));
};

test("a pull request's milestone, notifications, and lock are changed, and its issues linked", async () => {
  const linked = { nodes: [
    { number: 3, title: "It breaks", state: "CLOSED", stateReason: "COMPLETED", repository: { nameWithOwner: "o/r" } },
    { number: 4, title: "Else", state: "OPEN", repository: { nameWithOwner: "o/other" } },
  ] };
  const given = {
    ...answers(pull({ id: "P1", viewerCanSubscribe: true, viewerSubscription: "SUBSCRIBED", locked: false, milestone: { number: 1, title: "0.9" }, linked }), [file("a.rs")]),
    "/api/pull/o/r/7/milestones": [404, { error: "not now" }],
    "/api/pull/o/r/7/act": { milestone: { number: 2, title: "1.0" } },
  };
  const { view, window, sent } = await page("/pr/o/r/7", given);
  assert.deepEqual([...detail(view, "Linked issues").querySelectorAll(".check")].map((c) => [c.textContent, c.querySelector("a").getAttribute("href")]),
    [["closed, done #3 It breaks", "/issue/o/r/3"], ["open o/other#4 Else", "/issue/o/other/4"]]);
  const said = () => detailed(view).replace("Details changes requested, ", "");
  assert.equal(said(), "milestone 0.9, closes 2 issues");
  const more = detail(view, "Milestone");
  const pick = more.querySelector("select");
  const fold = card(view, "Details");
  const opened = async () => {
    fold.open = !fold.open;
    await settle(window);
  };
  await opened();
  assert.match(more.textContent, /not now/);
  await opened();
  given["/api/pull/o/r/7/milestones"] = [{ number: 2, title: "1.0" }];
  await opened();
  assert.deepEqual([...pick.options].map((o) => o.textContent), ["No milestone", "0.9", "1.0"], "one that is closed stays offered while it is in it");
  assert.equal(pick.value, "1");
  choose(window, pick, "2");
  await settle(window);
  assert.deepEqual(sent.at(-1).body, { action: "milestone", number: 2 });
  assert.equal(said(), "milestone 1.0, closes 2 issues");
  given["/api/pull/o/r/7/act"] = { milestone: null };
  choose(window, pick, "");
  await settle(window);
  assert.deepEqual([sent.at(-1).body.number, said()], [null, "closes 2 issues"]);

  given["/api/pull/o/r/7/act"] = { viewerSubscription: "UNSUBSCRIBED" };
  const told = detail(view, "Notifications");
  button(told, "Unsubscribe").click();
  await settle(window);
  assert.deepEqual(sent.at(-1).body, { action: "subscribe", id: "P1", on: false });
  assert.ok(button(told, "Subscribe"));
  given["/api/pull/o/r/7/act"] = { locked: true };
  const talk = detail(view, "Conversation");
  button(talk, "Lock").click();
  assert.equal(sent.at(-1).body.action, "subscribe", "asked about first");
  button(talk.querySelector(".sure"), "Lock").click();
  await settle(window);
  assert.deepEqual(sent.at(-1).body, { action: "lock", on: true });
  given["/api/pull/o/r/7/act"] = { locked: false };
  assert.equal(said(), "closes 2 issues, locked");
  button(talk, "Unlock").click();
  await settle(window);
  assert.deepEqual(sent.at(-1).body, { action: "lock", on: false });

  // One who can change none of it sees the milestone, and nothing at all without one.
  const reader = pull({ repository: { viewerPermission: "READ" }, milestone: { number: 1, title: "0.9" } });
  const read = await page("/pr/o/r/7", answers(reader, [file("a.rs")]));
  assert.equal(detail(read.view, "Milestone").textContent, "Milestone0.9");
  assert.equal(detail(read.view, "Milestone").querySelector("button, select"), null);
  const bare = await page("/pr/o/r/7", answers({ ...reader, milestone: null, locked: true }, [file("a.rs")]));
  assert.equal(detail(bare.view, "Milestone"), undefined);
  assert.equal(detail(bare.view, "Conversation").textContent, "Conversationlocked");
});

test("between the title and the code is only what there is", async () => {
  const quiet = { comments: { totalCount: 0, nodes: [] }, reviews: { nodes: [] }, commits: { totalCount: 1, nodes: [] }, reviewDecision: null,
    timelineItems: { nodes: [{ __typename: "ReopenedEvent", createdAt: when, actor: { login: "ann" } }] } };
  const { view, window } = await page("/pr/o/r/7", { ...answers(pull({ ...quiet, reviewThreads: { totalCount: 1, nodes: [thread({ id: "T1" })] } }), [file("a.rs")]),
    "/api/thread/T1/resolve": { isResolved: true } });
  assert.deepEqual([...view.querySelectorAll("details.card > summary")].map((s) => s.textContent),
    ["Description", "Activity", "Details 3 reviewers", "Commits (1)", "Files (1), 0 viewed"]);
  // One commit is all changes, and there is no resolved thread to hide until one is.
  const hide = [...view.querySelectorAll(".wrap label")].find((l) => /Hide resolved/.test(l.textContent));
  assert.deepEqual([view.querySelector(".range select").hidden, view.querySelector(".range").className, hide.hidden], [true, "range", true]);
  button(view.querySelector(".thread"), "Resolve").click();
  await settle(window);
  assert.equal(hide.hidden, false);

  // Nothing said and nothing done is no fold.
  const none = await page("/pr/o/r/7", answers(pull({ ...quiet, timelineItems: { nodes: [] } }), [file("a.rs")]));
  assert.equal(card(none.view, "Activity") || card(none.view, "Conversation"), undefined);
  const several = await page("/pr/o/r/7", answers(pull({ ...quiet, commits: { totalCount: 2, nodes: [] } }), [file("a.rs")]));
  assert.equal(several.view.querySelector(".range select").hidden, false);
});

test("the bar has what can be used: marking the file read without threads, merging one's own, and the places there are", async () => {
  const quiet = { id: "P1", headRefOid: COMMIT, reviewThreads: { totalCount: 0, nodes: [] } };
  const given = { ...answers(pull(quiet), [file("a.rs"), file("b.rs"), file("c.rs")]), "/api/viewed": { viewed: true } };
  const { view, bar, window, sent, scrolled } = await page("/pr/o/r/7", given);
  const shown = (of) => [...of.children].filter((b) => !b.hidden).map((b) => b.getAttribute("aria-label") || b.textContent);
  const viewing = button(bar, "Viewed");
  assert.deepEqual(shown(bar), ["Files", "Mark the file on the screen viewed", "Review", "More places in the page"]);
  // Above the files it goes to the first, and among them it marks the one being read.
  const files = [...view.querySelectorAll(".file")];
  const at = (...tops) => files.forEach((f, i) => { f.getBoundingClientRect = () => ({ top: tops[i], bottom: tops[i + 1] ?? 9000, height: 600 }); });
  at(1200, 1800, 2400);
  viewing.click();
  assert.deepEqual([scrolled.at(-1), sent.length], [files[0], 0]);
  at(-900, 60, 700);
  viewing.click();
  await settle(window);
  assert.deepEqual(sent.at(-1).body, { pull: "P1", path: "b.rs", viewed: true, commit: COMMIT });
  assert.equal(button(files[1], "Viewed").getAttribute("aria-pressed"), "true");
  // One marked is not marked back: the next to read is.
  at(-900, 0, 50);
  viewing.click();
  await settle(window);
  assert.equal(sent.at(-1).body.path, "c.rs");
  at(0, 600, 700);
  viewing.click();
  await settle(window);
  assert.deepEqual([sent.at(-1).body.path, viewing.hidden], ["a.rs", true], "nothing is left to mark");

  // More has a place for what there is.
  const places = async (extra) => {
    const made = await page("/pr/o/r/7", answers(pull({ ...quiet, ...extra }), [file("a.rs")]));
    button(made.bar, "More").click();
    return { ...made, places: shown(made.bar.querySelector(".sheet")).slice(0, -5) };
  };
  const all = await places({});
  assert.deepEqual(all.places, ["Top", "Conversation", "Checks", "Commits", "Files", "Find in the changes", "Merge"]);
  button(all.bar, "Conversation").click();
  assert.match(all.scrolled.at(-1).textContent, /^Conversation/);
  assert.equal(all.scrolled.at(-1).open, true);
  const nothing = { commits: { nodes: [] }, comments: { totalCount: 0, nodes: [] }, reviews: { nodes: [] } };
  assert.deepEqual((await places(nothing)).places, ["Top", "Commits", "Files", "Find in the changes", "Merge"]);

  // One's own is merged, or commented on by one who can not merge it, and once it is merged.
  const mine = await places({ viewerDidAuthor: true });
  assert.deepEqual([shown(mine.bar)[2], mine.view.querySelector("#review h2").textContent], ["Merge", "Comment"]);
  assert.deepEqual(mine.places, ["Top", "Conversation", "Checks", "Commits", "Files", "Find in the changes", "Comment"]);
  [...mine.bar.children].find((b) => b.textContent === "Merge").click();
  assert.equal(mine.scrolled.at(-1).id, "merge");
  button(mine.bar, "Comment").click();
  assert.equal(mine.scrolled.at(-1).id, "review");
  const reader = await places({ viewerDidAuthor: true, repository: { viewerPermission: "READ" } });
  assert.deepEqual([shown(reader.bar)[2], reader.places.at(-1)], ["Comment", "Merge"]);
  assert.equal(shown((await places({ state: "MERGED" })).bar)[2], "Comment");
  // What waits to be sent is sent from there.
  const waits = await page("/pr/o/r/7", answers(pull({ ...quiet, viewerDidAuthor: true }), [file("a.rs")]), (w) => w.localStorage.setItem("pending:o/r/7",
    JSON.stringify([{ path: "a.rs", side: "RIGHT", line: 2, body: "hm", text: "TWO", commit: COMMIT }])));
  button(waits.bar, "Comment 1").click();
  assert.equal(waits.scrolled.at(-1).id, "review");
});

test("Ctrl or Cmd with Enter sends what is written, and approves nothing", async () => {
  const none = { id: "P1", headRefOid: COMMIT, reviewThreads: { totalCount: 0, nodes: [] } };
  const given = { ...answers(pull(none), [file("a.rs")]), "/api/pull/o/r/7/line": { ...said("<p>Why?</p>"), id: "C9" }, "/api/pull/o/r/7/threads": [],
    "/api/pull/o/r/7/review": { state: "COMMENTED" }, "/api/pull/o/r/7/comment": said("<p>Fine.</p>") };
  const { view, window, sent } = await page("/pr/o/r/7", given);
  const a = view.querySelector(".file");
  const write = async (box, text, keys = { ctrlKey: true }) => {
    box.value = text;
    box.dispatchEvent(new window.Event("input"));
    const event = new window.KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true, ...keys });
    box.dispatchEvent(event);
    await settle(window);
    return event.defaultPrevented;
  };
  button(a, "2").click();
  const line = a.querySelector(".thread textarea");
  assert.deepEqual([await write(line, "Why?", {}), sent.length], [false, 0], "Enter alone is a line break");
  assert.deepEqual([await write(line, "Why?"), sent.at(-1).url, sent.at(-1).body.body], [true, "/api/pull/o/r/7/line", "Why?"]);
  const review = view.querySelector("#review textarea");
  await write(review, "", { metaKey: true });
  assert.match(view.querySelector("#review").textContent, /Write something first\./);
  assert.ok(button(view.querySelector("#review"), "Approve").classList.contains("primary"));
  await write(review, "Fine.", { metaKey: true });
  assert.deepEqual([sent.length, sent.at(-1).url, sent.at(-1).body], [2, "/api/pull/o/r/7/comment", { body: "Fine." }], "a comment, though Approve leads");
  // With a review under way it goes on with that, as the button does that leads then.
  button(a, "20").click();
  const next = [...a.querySelectorAll(".thread textarea")].at(-1);
  next.value = "First.";
  next.dispatchEvent(new window.Event("input"));
  button(next.closest(".thread"), "Add to review").click();
  await settle(window);
  button(a, "3").click();
  await write(a.querySelector(".compose:not(.thread.pending *) textarea[placeholder='Comment on line 3']"), "Second.");
  assert.deepEqual([sent.length, [...a.querySelectorAll(".pending .draft")].map((d) => d.textContent)], [2, ["Second.", "First."]]);
});

test("the keys go on from the file on the screen, not from the one gone to last", async () => {
  const none = { id: "P1", headRefOid: COMMIT, reviewThreads: { totalCount: 0, nodes: [] } };
  const given = { ...answers(pull(none), ["a.rs", "b.rs", "c.rs", "d.rs", "e.rs"].map((path) => file(path)), ["b.rs"]), "/api/viewed": { viewed: true } };
  const { view, window, sent } = await page("/pr/o/r/7", given);
  const files = [...view.querySelectorAll(".file")];
  // The files are 900 high, but for the last two, which the end of the page keeps from the top of the screen.
  const tops = [500, 1400, 2300, 3200, 3240];
  let y = 0;
  files.forEach((f, i) => {
    f.getBoundingClientRect = () => ({ top: tops[i] - y, bottom: (tops[i + 1] ?? 3280) - y, height: 0 });
    f.scrollIntoView = () => { y = Math.min(3000, tops[i]); };
  });
  const goes = (...keys) => keys.map((key) => {
    window.document.body.dispatchEvent(new window.KeyboardEvent("keydown", { key, bubbles: true }));
    return y;
  });
  assert.deepEqual(goes("j"), [500]);
  // Scrolled on into the third: back is its start, then those before it, viewed or not.
  y = 2600;
  assert.deepEqual(goes("k", "k", "k"), [2300, 1400, 500]);
  y = 2600;
  assert.deepEqual(goes("j"), [3000]);
  const marks = async () => {
    goes("v");
    await settle(window);
    const { path, viewed } = sent.at(-1).body;
    return [path, viewed];
  };
  // It is the one gone to that is marked, also where it is not at the top, and back again.
  assert.deepEqual([await marks(), await marks()], [["d.rs", true], ["d.rs", false]]);
  goes("j");
  assert.deepEqual(await marks(), ["e.rs", true]);
  goes("k");
  assert.deepEqual(await marks(), ["d.rs", true]);
  // Scrolled away from it, it is the one that is read.
  y = 2400;
  assert.deepEqual(await marks(), ["c.rs", true]);
  // One that can not be marked says so at its head.
  given["/api/viewed"] = [502, { error: "GitHub said no." }];
  y = 700;
  goes("v");
  await settle(window);
  assert.match(files[0].querySelector(".head").textContent, /GitHub said no\./);
});

test("threads are gone through as the page has them, from what is on the screen", async () => {
  const nodes = [thread({ id: "T4", path: "b.rs", line: 2 }), thread({ id: "T3", line: 3 }), thread({ id: "T1", line: null, subjectType: "FILE" }), thread({ id: "T2", line: 1 })]
    .map((t) => ({ ...t, comments: { totalCount: 1, nodes: [said(`<p>${t.id}</p>`)] } }));
  const { view, bar, window, scrolled } = await page("/pr/o/r/7", answers(pull({ id: "P1", headRefOid: COMMIT, reviewThreads: { totalCount: 4, nodes } }), [file("a.rs"), file("b.rs")]));
  const [back, on] = bar.querySelectorAll(".ways button");
  const gone = () => scrolled.at(-1).querySelector(".said .text").textContent;
  const through = (button, times) => Array.from({ length: times }, () => {
    button.click();
    return gone();
  });
  assert.deepEqual(through(on, 5), ["T1", "T2", "T3", "T4", "T1"]);
  assert.deepEqual(through(back, 2), ["T4", "T3"]);

  // Moved on from the last one, it starts from the screen, whose top the third is now over.
  const boxes = Object.fromEntries([...view.querySelectorAll("details.thread")].map((box) => [box.querySelector(".said .text").textContent, box]));
  const at = (tops) => { for (const [id, top] of Object.entries(tops)) boxes[id].getBoundingClientRect = () => ({ top, bottom: top + 100, height: 100 }); };
  at({ T1: 40, T2: 400, T3: 5000, T4: 9000 });
  assert.deepEqual(through(on, 1), ["T1"], "one seen but not gone to is the next");
  at({ T1: -900, T2: -500, T3: -200, T4: 3000 });
  assert.deepEqual(through(on, 1), ["T4"]);
  at({ T1: -900, T2: -500, T3: -200, T4: 3000 });
  assert.deepEqual(through(back, 1), ["T3"]);
  // Past them all it begins again, and in a file that is folded they are where it is.
  at({ T1: -900, T2: -800, T3: -700, T4: -600 });
  assert.deepEqual(through(on, 1), ["T1"]);
  at({ T1: -900, T2: -800, T3: -700 });
  const b = view.querySelectorAll(".file")[1];
  b.getBoundingClientRect = () => ({ top: 300, bottom: 340, height: 40 });
  boxes.T4.getBoundingClientRect = () => ({ top: 0, bottom: 0, height: 0 });
  assert.deepEqual(through(on, 1), ["T4"]);
});

test("text is found in the changes, also in files that are closed", async () => {
  const files = [file("a.rs", { patch: "@@ -1,2 +1,3 @@ fn needle() {\n let a = 1;\n-old Needle(a)\n+new needle(needle)\n+x" }), file("b.rs"), file("c.rs", { patch: "@@ -1,1 +1,1 @@\n-a\n+b needle" })];
  const { view, bar, window, scrolled } = await page("/pr/o/r/7", answers(pull({ id: "P1", headRefOid: COMMIT }), files, ["c.rs"]), (w) => {
    w.CSS.highlights = new Map();
    w.Highlight = class { constructor(...ranges) { this.said = ranges.map(String); } };
  });
  const finding = view.querySelector(".finding");
  const [input, status] = [finding.querySelector("input"), finding.querySelector("[role=status]")];
  const [back, on, close] = finding.querySelectorAll("button");
  const type = (text) => {
    input.value = text;
    input.dispatchEvent(new window.Event("input"));
    return status.textContent;
  };
  const key = (key, extra = {}) => input.dispatchEvent(new window.KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...extra }));
  const now = () => [status.textContent, view.querySelector(".ln.at")?.textContent, window.CSS.highlights.get("found")?.said];
  assert.equal(finding.hidden, true);
  button(bar, "More").click();
  button(bar, "Find in the changes").click();
  assert.deepEqual([finding.hidden, window.document.activeElement, bar.querySelector(".sheet").hidden], [false, input, true]);
  assert.deepEqual([type(""), back.disabled, on.disabled], ["", true, true]);
  assert.deepEqual([type("nothing of it"), on.disabled], ["None", true]);
  key("Enter");
  assert.deepEqual(now(), ["None", undefined, undefined]);
  // The name of a hunk is of a line that is not among the changes.
  assert.deepEqual([type("NEEDLE"), on.disabled], ["3 lines", false]);
  key("Enter");
  assert.deepEqual(now(), ["1 of 3", "2-old Needle(a)", ["Needle"]]);
  assert.equal(scrolled.at(-1), view.querySelector(".ln.at"));
  on.click();
  assert.deepEqual(now(), ["2 of 3", "2+new needle(needle)", ["needle", "needle"]]);
  // Into a file that is viewed, whose lines were not made.
  const c = view.querySelectorAll(".file")[2];
  assert.equal(c.querySelector(".ln"), null);
  on.click();
  assert.deepEqual(now(), ["3 of 3", "1+b needle", ["needle"]]);
  assert.equal(c.querySelector(".diff").hidden, false);
  on.click();
  assert.equal(status.textContent, "1 of 3");
  key("Enter", { shiftKey: true });
  assert.equal(status.textContent, "3 of 3");
  back.click();
  assert.equal(status.textContent, "2 of 3");
  // Read on by hand, it goes on from what is on the screen.
  const [a, b] = view.querySelectorAll(".file");
  const at = (element, top) => { element.getBoundingClientRect = () => ({ top, bottom: top + 100, height: 100 }); };
  for (const line of a.querySelectorAll(".ln")) at(line, -500);
  at(c.querySelector(".ln.add"), 2000);
  at(b, 0);
  on.click();
  assert.equal(status.textContent, "3 of 3");
  key("Escape");
  assert.deepEqual([finding.hidden, now()], [true, ["3 of 3", undefined, undefined]]);
  // With a keyboard; what was found is there to be found again.
  const slash = new window.KeyboardEvent("keydown", { key: "/", bubbles: true, cancelable: true });
  view.dispatchEvent(slash);
  assert.deepEqual([finding.hidden, status.textContent, slash.defaultPrevented], [false, "3 lines", true]);
  close.click();
  assert.equal(finding.hidden, true);

  // On a phone its keyboard makes room for what is found, and a browser that can not mark it shows the line.
  const phone = await page("/pr/o/r/7", answers(pull({ id: "P1", headRefOid: COMMIT }), files), (w) => { w.matchMedia = (query) => ({ matches: query === "(pointer: coarse)", addEventListener() {} }); });
  button(phone.bar, "Find in the changes").click();
  const box = phone.view.querySelector(".finding input");
  box.value = "needle";
  box.dispatchEvent(new phone.window.Event("input"));
  button(phone.view, "Next line found").click();
  assert.notEqual(phone.window.document.activeElement, box);
  assert.equal(phone.view.querySelector(".ln.at").textContent, "2-old Needle(a)");
});

test("a word selected in code is offered to be found", async () => {
  const files = [file("a.rs", { patch: "@@ -1,2 +1,3 @@\n let a = 1;\n-old needle(a)\n+new needle(b)" }), file("b.rs", { patch: "@@ -1,1 +1,1 @@\n-a\n+b needle" })];
  const select = (window, line, from, to) => {
    const range = window.document.createRange();
    const text = window.document.createTreeWalker(line.querySelector(".c"), 4);
    const at = (n) => {
      text.currentNode = text.root;
      let node = text.nextNode();
      for (; n > node.length; node = text.nextNode()) n -= node.length;
      return [node, n];
    };
    range.setStart(...at(from));
    range.setEnd(...at(to));
    window.getSelection().removeAllRanges();
    window.getSelection().addRange(range);
    window.document.dispatchEvent(new window.Event("selectionchange"));
  };
  const { view, window } = await page("/pr/o/r/7", answers(pull({ id: "P1", headRefOid: COMMIT }), files));
  const picked = window.document.querySelector(".seeks");
  const [a, b] = view.querySelectorAll(".file");
  const line = a.querySelector(".ln.add");
  assert.equal(picked.hidden, true);
  select(window, line, 0, 10);
  assert.equal(picked.hidden, true, "two words are none");
  select(window, line, 4, 10);
  assert.deepEqual([picked.hidden, picked.textContent], [false, "Find needleIn the changesIn the code"]);
  assert.equal(picked.querySelector("a").getAttribute("href"), "/code/o/r?find=needle");
  // The changes are gone through from that line on.
  button(picked, "In the changes").click();
  const finding = view.querySelector(".finding");
  assert.deepEqual([picked.hidden, finding.hidden, finding.querySelector("input").value, finding.querySelector("[role=status]").textContent], [true, false, "needle", "3 of 3"]);
  assert.equal(view.querySelector(".ln.at"), b.querySelector(".ln.add"));
  assert.equal(String(window.getSelection()), "");

  // It stays for the tap that takes the selection away, and goes then.
  select(window, line, 4, 10);
  window.getSelection().removeAllRanges();
  window.document.dispatchEvent(new window.Event("selectionchange"));
  assert.equal(picked.hidden, false);
  for (let n = 0; n < 100 && !picked.hidden; n++) await new Promise((r) => window.setTimeout(r, 20));
  assert.equal(picked.hidden, true);

  // A file has no changes to look in, but its own lines.
  const alone = await page("/code/o/r?path=a.rs", code());
  await settle(alone.window);
  select(alone.window, alone.view.querySelector(".ln"), 0, 2);
  assert.equal(alone.window.document.querySelector(".seeks").textContent, "Find fnIn the fileIn the code");
  button(alone.window.document.querySelector(".seeks"), "In the file").click();
  assert.equal(alone.view.querySelector(".finding input").value, "fn");
});

test("text is found in a file, and in a log", async () => {
  const look = (window, view, text) => {
    const box = view.querySelector(".finding:not([hidden]) input");
    box.value = text;
    box.dispatchEvent(new window.Event("input"));
    return view.querySelector(".finding:not([hidden]) [role=status]").textContent;
  };
  const text = "one\nTwo\nthree two\n";
  const given = { ...code(), "/api/repo/o/r/tree?path=a.rs": { file: { path: "a.rs", size: 20, text, sha: COMMIT } } };
  const { view, window, scrolled } = await page("/code/o/r?path=a.rs#L1", given);
  await settle(window);
  button(view, "Find in the file").click();
  assert.equal(window.document.activeElement.placeholder, "Find in the file");
  assert.equal(look(window, view, "two"), "2 lines");
  button(view, "Next line found").click();
  assert.deepEqual([scrolled.at(-1).id, view.querySelector(".finding [role=status]").textContent], ["L2", "1 of 2"]);
  // Put away, the line that was chosen is marked again.
  button(view, "Stop finding").click();
  assert.deepEqual([...view.querySelectorAll(".ln.at")].map((line) => line.id), ["L1"]);
  // It goes with the file, and what GitHub draws has none.
  button(view, "Find in the file").click();
  nodeOf(view, "README.md").click();
  await settle(window);
  assert.equal(view.querySelector(".finding"), null);
  button(view, "Preview").click();
  await settle(window);
  assert.equal(view.querySelector(".look"), null);

  // Of a log also the lines that are not shown yet.
  const lines = ["needle", ...Array.from({ length: 90 }, (_, n) => `line ${n}`), "Needle at https://x.example/", "error: broken"];
  const run = { "/api/repo/o/r/run/9": { run: aRun({ state: "FAILURE" }), jobs: [JOBS[1]], gates: [], canWrite: false }, "/api/repo/o/r/job/12/log": { lines, titles: [], failed: 92 } };
  const ran = await page("/run/o/r/9", run);
  await settle(ran.window);
  const log = ran.view.querySelector(".log");
  assert.ok(button(log, "32 earlier lines"));
  button(ran.view, "Find in the log").click();
  assert.equal(look(ran.window, ran.view, "NEEDLE"), "2 lines");
  const next = () => {
    button(ran.view, "Next line found").click();
    return [...log.querySelectorAll(".at")].map((line) => line.textContent);
  };
  assert.deepEqual(next(), ["needle"]);
  assert.equal(log.textContent, lines.join("\n"));
  assert.deepEqual(next(), ["Needle at https://x.example/"]);
});

test("a comment is hidden for everyone, and one hidden is a line until asked for", async () => {
  const comments = { totalCount: 2, nodes: [
    said("<p>old news</p>", { id: "IC_1", isMinimized: true, minimizedReason: "off-topic", viewerCanMinimize: true, reactionGroups: [] }),
    said("<p>plain</p>", { id: "IC_2", isMinimized: false, viewerCanMinimize: true, reactionGroups: [] }),
  ] };
  const given = { ...answers(pull({ comments }), [file("a.rs")]), "/api/comment/IC_1/hide": { isMinimized: false, minimizedReason: null }, "/api/comment/IC_2/hide": { isMinimized: true, minimizedReason: "outdated" } };
  const { view, window, sent } = await page("/pr/o/r/7", given);
  const of = (words) => [...view.querySelectorAll(".said")].find((s) => s.textContent.includes(words));
  const old = of("old news");
  const body = [...old.querySelectorAll("p")].find((p) => p.textContent === "old news");
  const hidden = () => Boolean(body.closest(".folded"));
  assert.equal(hidden(), true);
  assert.match(old.querySelector(".about-it").textContent, /^ann, 3h ago hidden as off topicShow$/);
  button(old, "Show").click();
  assert.equal(hidden(), false);
  button(old, "Fold").click();
  assert.equal(hidden(), true);
  button(old, "Unhide").click();
  await settle(window);
  assert.deepEqual(sent.at(-1).body, { why: null });
  assert.equal(hidden(), false);
  assert.doesNotMatch(old.textContent, /hidden as/);
  const plain = of("plain");
  choose(window, plain.querySelector("select[aria-label='Hide as']"), "OUTDATED");
  await settle(window);
  assert.deepEqual(sent.at(-1).body, { why: "OUTDATED" });
  assert.match(plain.querySelector(".about-it").textContent, /hidden as outdatedShow$/);
});

test("where nothing was said, a conversation is a line that counts what happened and what is hidden", async () => {
  const at = (day, hour = 0) => `2019-01-${String(day).padStart(2, "0")}T${String(hour).padStart(2, "0")}:00:00Z`;
  const event = (kind, day, actor, extra) => ({ __typename: `${kind}Event`, createdAt: at(day), actor: { login: actor }, ...extra });
  const label = (kind, day, actor, name) => event(kind, day, actor, { label: { name } });
  const asks = (day, login) => event("ReviewRequested", day, "ann", { requestedReviewer: login && { login } });
  const commit = (day, n) => ({ __typename: "PullRequestCommit", commit: { oid: n.repeat(40), abbreviatedOid: n.repeat(7), messageHeadline: "more", committedDate: at(day), author: { name: "Ann" } } });
  const push = (day, before, after) => event("HeadRefForcePushed", day, "ann", { beforeCommit: { oid: before.repeat(40), abbreviatedOid: before.repeat(7) }, afterCommit: { oid: after.repeat(40), abbreviatedOid: after.repeat(7) } });
  const hidden = (id, day) => said(`<p>${id}</p>`, { id, url: `https://github.com/o/r/pull/7#issuecomment-${id.slice(3)}`, createdAt: at(day), isMinimized: true, minimizedReason: "OUTDATED", reactionGroups: [] });
  const comments = { totalCount: 5, nodes: [said("<p>first</p>", { id: "IC_1", createdAt: at(3) }), hidden("IC_2", 4), said("<p>second</p>", { id: "IC_3", createdAt: at(5) }), hidden("IC_4", 10), hidden("IC_5", 11)] };
  const timelineItems = { nodes: [
    label("Labeled", 1, "ann", "bug"), label("Labeled", 1, "ann", "cli"), label("Unlabeled", 1, "ann", "triage"), label("Labeled", 2, "bo", "p1"),
    label("Unlabeled", 6, "ann", "a"), label("Unlabeled", 6, "ann", "b"), asks(6, "bo"), asks(6, "cy"), asks(6, null), push(6, "a", "b"), push(6, "b", "c"),
    event("Merged", 7, "ann", { mergeRefName: "main" }), commit(8, "d"), commit(8, "e"), event("Assigned", 8, "cy", { assignee: { login: "cy" } }), event("Unassigned", 8, "cy", { assignee: { login: "cy" } }),
  ] };
  const given = answers(pull({ comments, timelineItems, reviews: { nodes: [] }, reviewThreads: { totalCount: 0, nodes: [] } }), [file("a.rs")]);
  const { view, window } = await page("/pr/o/r/7", given);
  const talk = card(view, "Conversation");
  const shown = (of) => [...of.children].map((e) => (e.matches("details") ? e.querySelector("summary").textContent : e.matches(".said") ? e.querySelector(".text").textContent : e.textContent.replace(/ \w+ ago$/, "")));
  assert.deepEqual(shown(talk.querySelector(".body")), [
    // What one person did at once is one, and up to three of those in a row are shown.
    "ann added the labels bug, cli and removed triage", "bo added the label p1", "first", "IC_2", "second",
    "ann removed the labels a, b", "ann asked bo, cy to review", "ann force-pushed 2 times aaaaaaa -> ccccccc Compare",
    "ann merged this into main", "2 hidden comments, 2 commits, 2 events"]);
  const lull = talk.querySelector("details");
  assert.equal(lull.open, false);
  assert.deepEqual(shown(lull).slice(1), ["ddddddd more by Ann", "eeeeeee more by Ann", "cy self-assigned this", "cy removed their assignment", "IC_4", "IC_5"]);
  // The address of one that is folded away and hidden shows it.
  window.location.hash = "#issuecomment-5";
  await settle(window);
  const [meant] = view.querySelectorAll(".aimed");
  assert.deepEqual([lull.open, meant.querySelector("p").textContent, meant.classList.contains("folded")], [true, "IC_5", false]);
});

test("a merged pull request is reverted, and its branch restored", async () => {
  const merged = pull({ id: "P1", state: "MERGED", headRef: null });
  const given = { ...answers(merged, [file("a.rs")]), "/api/pull/o/r/7/act": { id: "REF_1" } };
  const { view, window, sent } = await page("/pr/o/r/7", given);
  const merge = view.querySelector("#merge");
  button(merge, "Restore branch").click();
  await settle(window);
  assert.deepEqual(sent.at(-1).body, { action: "restore_branch", branch: "fix" });
  assert.ok(button(merge, "Delete branch"), "it is there again");
  given["/api/pull/o/r/7/act"] = { number: 13 };
  button(merge, "Revert").click();
  button(merge, "Revert").click();
  await settle(window);
  assert.deepEqual(sent.at(-1).body, { action: "revert", id: "P1" });
  const to = [...merge.querySelectorAll("a")].find((a) => a.textContent === "Go to the revert, #13");
  assert.equal(to.getAttribute("href"), "/pr/o/r/13");
  assert.equal(button(merge, "Revert"), undefined);
  const reader = await page("/pr/o/r/7", answers({ ...merged, repository: { viewerPermission: "READ" } }, [file("a.rs")]));
  assert.deepEqual([...reader.view.querySelectorAll("#merge button")].map((b) => b.textContent), []);
});

test("where a branch has a merge queue, pull requests go through it", async () => {
  const repository = { viewerPermission: "WRITE", squashMergeAllowed: true, autoMergeAllowed: true };
  const queued = pull({ id: "P1", mergeStateStatus: "CLEAN", headRefOid: COMMIT, isMergeQueueEnabled: true, isInMergeQueue: false, repository });
  const given = { ...answers(queued, [file("a.rs")]), "/api/pull/o/r/7/act": { mergeQueueEntry: { position: 2 } } };
  const { view, window, sent } = await page("/pr/o/r/7", given);
  const merge = view.querySelector("#merge");
  assert.equal(button(merge, "Merge"), undefined);
  given["/api/pull/o/r/7"] = { ...queued, isInMergeQueue: true, mergeQueueEntry: { position: 2 } };
  button(merge, "Add to the merge queue").click();
  await settle(window);
  assert.deepEqual(sent.at(-1).body, { action: "queue", id: "P1", on: true, commit: COMMIT });
  assert.match(merge.textContent, /In the merge queue, number 2\./);
  given["/api/pull/o/r/7/act"] = { mergeQueueEntry: null };
  button(merge, "Remove from the merge queue").click();
  await settle(window);
  assert.equal(sent.at(-1).body.on, false);
});

test("the tasks of a description are ticked where they are", async () => {
  const body = "Do:\r\n- [x] one\r\n- [ ] two `x`\r\n  1. [ ] deep\r\n```\r\n- [ ] code\r\n```\r\n> - [X] quoted\r\n- [ ]\r\n- [link](x)";
  const box = (on) => `<input type="checkbox" class="task-list-item-checkbox" disabled${on ? " checked" : ""}>`;
  const item = (on, rest) => `<li class="task-list-item">${box(on)} ${rest}</li>`;
  const bodyHTML = `<ul>${item(true, "one")}${item(false, `two <code>x</code><ol>${item(false, "deep")}</ol>`)}${item(true, "quoted")}</ul>`;
  const p = pull({ title: "It", body, bodyHTML, viewerCanUpdate: true });
  const given = { ...answers(p, [file("a.rs")]), "/api/pull/o/r/7/act": { title: "It", body: "", bodyHTML: "" } };
  const { view, window, sent, made } = await page("/pr/o/r/7", given);
  const boxes = (of) => [...of.querySelectorAll(".task-list-item input")];
  assert.deepEqual(boxes(view).map((b) => [b.checked, b.disabled]), [[true, false], [false, false], [false, false], [true, false]]);
  const tick = async (at) => {
    boxes(view)[at].click();
    await settle(window);
  };
  await tick(2);
  const deep = body.replace("1. [ ] deep", "1. [x] deep");
  assert.deepEqual(sent.at(-1).body, { action: "edit", body: deep, was: body });
  // The next is a change to what the last one made of it.
  await tick(3);
  assert.deepEqual(sent.at(-1).body, { action: "edit", body: deep.replace("[X] quoted", "[ ] quoted"), was: deep });
  // One that is refused is as it was, and says why.
  given["/api/pull/o/r/7/act"] = [409, { error: "It was edited since this page was read. Refresh to see it." }];
  await tick(1);
  assert.equal(boxes(view)[1].checked, false);
  assert.match(view.textContent, /It was edited since/);

  // Not for one who may not, nor when a box is not surely a line of what was written.
  for (const other of [{ viewerCanUpdate: false }, { body: "- [ ] one" }]) {
    const read = await page("/pr/o/r/7", answers({ ...p, ...other }, [file("a.rs")]));
    assert.ok(boxes(read.view).every((b) => b.disabled));
  }
  assert.deepEqual(made.ticked("~~~~\n- [ ] a\n~~~\n~~~~\n* [ ] b", 0, true), { body: "~~~~\n- [ ] a\n~~~\n~~~~\n* [x] b", count: 1 });
});

test("a pull request is put into another branch", async () => {
  const p = pull({ id: "P1", title: "It", body: "", viewerCanUpdate: true, baseRefName: "main", headRefName: "feat/x" });
  const given = { ...answers(p, [file("a.rs")]), "/api/repo/o/r/branches": BRANCHES, "/api/pull/o/r/7/act": { title: "It", body: "", bodyHTML: "" } };
  const { view, window, sent, asked } = await page("/pr/o/r/7", given);
  button(view, "Edit title, description, or base").click();
  await settle(window);
  const into = view.querySelector("select[aria-label=Into]");
  assert.deepEqual([...into.options].map((o) => o.value), ["main", "lower"]);
  into.value = "lower";
  const before = asked.filter((a) => a === "GET /api/pull/o/r/7").length;
  button(view.querySelector(".edit"), "Save").click();
  await settle(window);
  assert.deepEqual(sent.at(-1).body, { action: "edit", body: "", was: "", base: "lower" }, "the title was not changed here");
  assert.equal(asked.filter((a) => a === "GET /api/pull/o/r/7").length, before + 1, "its changes are read again");
  // What someone else wrote meanwhile is not written over, and what was written here stays.
  given["/api/pull/o/r/7/act"] = [409, { error: "It was edited since this page was read. Refresh to see it." }];
  button(view, "Edit title, description, or base").click();
  const form = view.querySelector(".edit");
  form.querySelector("textarea").value = "mine";
  button(form, "Save").click();
  await settle(window);
  assert.match(form.textContent, /edited meanwhile, so nothing was saved\. Copy what you wrote/);
  assert.equal(form.querySelector("textarea").value, "mine");
});

test("the edit of a pending comment is kept, shown again, and sent with the review as it stands", async () => {
  const kept = [
    { id: "a", path: "a.rs", side: "RIGHT", line: 3, body: "first", text: "new", commit: COMMIT },
    { path: "a.rs", side: "RIGHT", line: 3, body: "second", text: "new", commit: COMMIT },
    { path: "a.rs", side: "RIGHT", line: 3, body: "third", text: "new", commit: COMMIT },
    { id: "b", path: "gone.rs", side: "RIGHT", line: 4, body: "fourth", text: "x", commit: "0".repeat(40) },
  ];
  const given = answers(pull({ id: "P1", headRefOid: COMMIT, changedFiles: 1 }), [file("a.rs", { patch: "@@ -1,3 +1,3 @@\n one\n two\n-old\n+ old" })]);
  given["/api/pull/o/r/7/review"] = { state: "APPROVED" };
  const { view, window, sent } = await page("/pr/o/r/7", given, (w) => {
    w.localStorage.setItem("pending:o/r/7", JSON.stringify(kept));
    w.localStorage.setItem("writing:o/r/7", JSON.stringify({ "edit pending b": { text: "fourth, edited", code: "fourth" } }));
  });
  const store = () => JSON.parse(window.localStorage.getItem("writing:o/r/7"));
  const boxes = () => [...view.querySelectorAll(".file .pending")];
  const texts = () => boxes().map((box) => box.querySelector("textarea")?.value ?? box.querySelector(".draft").textContent);
  // One on a file that is no longer changed says what was written last.
  const left = view.querySelector("#review .pending");
  assert.equal(left.querySelector(".draft").textContent, "fourth, edited");
  button(left, "Remove").click();
  assert.equal(store(), null);

  for (const [i, text] of [[0, "first, edited"], [1, ""], [2, "thrown away"]]) {
    button(boxes()[i], "Edit").click();
    write(window, boxes()[i].querySelector("textarea"), text);
  }
  button(boxes()[2], "Cancel").click();
  button(boxes()[2], "Discard").click();
  assert.deepEqual(texts(), ["first, edited", "", "third"]);
  // The files drawn anew show the edits open, and Edit goes to the one there is.
  [...view.querySelectorAll("label")].find((label) => label.textContent === " Hide whitespace").querySelector("input").click();
  await settle(window);
  assert.deepEqual(texts(), ["first, edited", "", "third"]);
  button(boxes()[0], "Edit").click();
  assert.equal(window.document.activeElement, boxes()[0].querySelector("textarea"));

  const review = view.querySelector("#review");
  button(review, "Approve").click();
  await settle(window);
  assert.match(review.textContent, /The pending comment on a\.rs, line 3 is empty: write it or remove it\./);
  assert.equal(sent.length, 0);
  button(boxes()[1], "Remove").click();
  assert.deepEqual(Object.keys(store()), ["edit pending a"]);
  button(review, "Approve").click();
  await settle(window);
  assert.deepEqual(sent.find((s) => s.url.endsWith("/review")).body.comments.map((c) => c.body), ["first, edited", "third"]);
  assert.equal(store(), null);
  assert.equal(window.localStorage.getItem("pending:o/r/7"), "[]");
});

test("an edit that was not saved is offered again, and one put back to what it was is not kept", async () => {
  const mine = said("<p>first</p>", { id: "IC_1", url: "https://github.com/o/r/pull/7#issuecomment-1", body: "first", viewerCanUpdate: true });
  const p = pull({ id: "P1", title: "It", body: "one\r\ntwo", viewerCanUpdate: true, comments: { totalCount: 1, nodes: [mine] } });
  let kept = {};
  const read = async (extra) => {
    const given = answers(structuredClone({ ...p, ...extra }), [file("a.rs")]);
    const made = await page("/pr/o/r/7", given, (w) => { for (const [name, value] of Object.entries(kept)) w.localStorage.setItem(name, value); });
    const type = (field, text) => {
      field.value = text;
      field.dispatchEvent(new made.window.Event("input"));
    };
    const store = () => JSON.parse(made.window.localStorage.getItem("writing:o/r/7"));
    /** Opens both to edit, and gives their fields. */
    const edits = () => {
      button(made.view, "Edit title, description, or base").click();
      button(made.view.querySelector("#issuecomment-1"), "Edit").click();
      return [made.view.querySelector("[aria-label=Title]"), ...made.view.querySelectorAll(".edit textarea, #issuecomment-1 textarea")];
    };
    return { ...made, given, type, store, edits };
  };
  const first = await read();
  const [title, about, comment] = first.edits();
  assert.deepEqual([title.value, about.value, comment.value], ["It", "one\ntwo", "first"]);
  first.type(about, "one\ntwo ");
  first.type(about, "one\ntwo");
  assert.equal(first.store(), null, "nothing is another");
  first.type(title, "That");
  first.type(about, "one\ntwo\nthree");
  first.type(comment, "second");
  kept = { ...first.window.localStorage };

  // The description, and then the title, were edited by another meanwhile: what these were begun from is sent, to be told so.
  const second = await read({ body: "theirs" });
  const again = second.edits();
  assert.deepEqual(again.map((field) => field.value), ["That", "one\ntwo\nthree", "second"]);
  second.type(again[1], "one\ntwo\nfour");
  kept = { ...second.window.localStorage };
  const third = await read({ body: "theirs", title: "Their own" });
  const [, last] = third.edits();
  third.given["/api/pull/o/r/7/act"] = { title: "That", body: "one\ntwo\nfour", bodyHTML: "<p>one two four</p>" };
  button(third.view.querySelector(".edit"), "Save").click();
  await settle(third.window);
  assert.equal(last.isConnected, false);
  assert.deepEqual(third.sent.at(-1).body, { action: "edit", title: "That", title_was: "It", body: "one\ntwo\nfour", was: "one\r\ntwo" });
  assert.deepEqual(Object.keys(third.store()), ["edit IC_1"]);
  third.given["/api/comment/IC_1/edit"] = { bodyHTML: "<p>second</p>" };
  button(third.view.querySelector("#issuecomment-1"), "Save").click();
  await settle(third.window);
  assert.equal(third.store(), null);
  assert.match(third.view.querySelector("#issuecomment-1").textContent, /second/);

  // Cancel forgets it.
  button(second.view.querySelector(".edit"), "Cancel").click();
  button(second.view.querySelector(".edit"), "Discard").click();
  button(second.view.querySelector("#issuecomment-1"), "Cancel").click();
  button(second.view.querySelector("#issuecomment-1"), "Discard").click();
  assert.deepEqual([second.store(), again[0].isConnected], [null, false]);
  assert.deepEqual(second.edits().map((field) => field.value), ["It", "theirs", "first"]);

  // One emptied is kept as that, and none of a comment that is deleted.
  kept = {};
  mine.viewerCanDelete = true;
  const emptied = await read();
  const [, whole, words] = emptied.edits();
  emptied.type(whole, "");
  emptied.type(words, "");
  kept = { ...emptied.window.localStorage };
  const fourth = await read();
  assert.deepEqual(fourth.edits().map((field) => field.value), ["It", "", ""]);
  fourth.given["/api/comment/IC_1/delete"] = {};
  const comments = fourth.view.querySelector("#issuecomment-1");
  button(comments, "Delete").click();
  button(comments.querySelector(".sure"), "Delete").click();
  await settle(fourth.window);
  assert.deepEqual(Object.keys(fourth.store()), ["edit description"]);
  fourth.given["/api/pull/o/r/7/act"] = { title: "It", body: "", bodyHTML: "" };
  button(fourth.view.querySelector(".edit"), "Save").click();
  await settle(fourth.window);
  assert.equal(fourth.sent.at(-1).body.body, "");
  assert.equal(fourth.store(), null);
});

test("an edit of a comment someone else edited since is not saved over it, and stays", async () => {
  const newer = said("<p>theirs</p>", { id: "IC_1", url: "https://github.com/o/r/pull/7#issuecomment-1", body: "theirs", viewerCanUpdate: true });
  const given = { ...answers(pull({ id: "P1", comments: { totalCount: 1, nodes: [newer] } }), [file("a.rs")]), "/api/comment/IC_1/edit": [409, { error: "It was edited since." }] };
  const { view, sent, window } = await page("/pr/o/r/7", given, (w) => w.localStorage.setItem("writing:o/r/7", JSON.stringify({ "edit IC_1": { text: "mine", code: "older" } })));
  const comment = view.querySelector("#issuecomment-1");
  const save = async () => {
    button(comment, "Save").click();
    await settle(window);
    return sent.at(-1).body;
  };
  button(comment, "Edit").click();
  assert.deepEqual(await save(), { body: "mine", was: "older" });
  assert.match(comment.textContent, /It was edited meanwhile, so nothing was saved\. Copy what you wrote, cancel, and refresh\./);
  assert.equal(comment.querySelector("textarea").value, "mine");
  // Cancelled, the next is begun from what it says now, and the one after it from what GitHub made of that.
  button(comment, "Cancel").click();
  button(comment, "Discard").click();
  given["/api/comment/IC_1/edit"] = { body: "both", bodyHTML: "<p>both</p>" };
  for (const [text, was] of [["both ", "theirs"], ["all", "both"]]) {
    button(comment, "Edit").click();
    write(window, comment.querySelector("textarea"), text);
    assert.equal((await save()).was, was);
  }
});

test("a box is as high as its text, by the script where the styles can not do it", async () => {
  const opened = async (can) => {
    const { view, window } = await page("/pr/o/r/7", answers(pull(), [file("a.rs")]), (w) => {
      w.CSS.supports = (name) => can && name === "field-sizing";
      Object.defineProperty(w.HTMLTextAreaElement.prototype, "scrollHeight", { get() { return 20 * this.value.split("\n").length; } });
    });
    const box = view.querySelector("#review textarea");
    write(window, box, "one\ntwo\nthree\nfour");
    return [box.style.height, () => write(window, box, "one"), box];
  };
  const [height, less, box] = await opened(false);
  assert.equal(height, "82px");
  less();
  assert.equal(box.style.height, "22px");
  assert.equal((await opened(true))[0], "");
});

test("what is written is marked up by a tap, and a suggestion made in any box on the head's lines", async () => {
  const PATCH3 = "@@ -1,2 +1,3 @@\n one\n-old\n+new\n+more";
  const nodes = [
    thread({ id: "T1", line: 3, startLine: 2 }), thread({ id: "T2", line: 2, diffSide: "LEFT" }), thread({ id: "T3", line: null, subjectType: "FILE" }), thread({ id: "T4", line: 40 }),
  ].map((t) => ({ ...t, comments: { totalCount: 1, nodes: [said("<p>so</p>", { id: `C${t.id}`, body: "so", viewerCanUpdate: true })] } }));
  const { view, window } = await page("/pr/o/r/7", answers(pull({ id: "P1", headRefOid: COMMIT, reviewThreads: { totalCount: 4, nodes } }), [file("a.rs", { patch: PATCH3 })]));
  const review = view.querySelector("#review");
  const box = review.querySelector("textarea");
  let changes = 0;
  box.addEventListener("input", () => { changes += 1; });
  /** What is written after `name` is pressed with what is between the bars of `text` chosen, the bar being where writing goes on. */
  const marked = (name, text) => {
    const [from, to = from] = [text.indexOf("|"), text.lastIndexOf("|") - 1];
    box.value = text.replaceAll("|", "");
    box.setSelectionRange(from, Math.max(from, to));
    button(review, name).click();
    assert.equal(box.selectionStart, box.selectionEnd);
    assert.equal(window.document.activeElement, box);
    return `${box.value.slice(0, box.selectionEnd)}|${box.value.slice(box.selectionEnd)}`;
  };
  assert.equal(marked("Code", "use |here"), "use `|`here");
  assert.equal(marked("Code", "use |cargo| here"), "use `cargo`| here");
  assert.equal(marked("Code", "|a\n```\nb|"), "````\na\n```\nb\n````|");
  assert.equal(marked("Quote", "one\ntw|o\nthr|ee\nfour"), "one\n> two\n> three|\nfour");
  assert.equal(marked("Quote", "one\n> tw|o"), "one\ntwo|");
  assert.equal(marked("Quote", "|\none"), "> |\none");
  assert.equal(marked("List", "|one\n- two|"), "- one\n- - two|");
  assert.equal(marked("List", "|"), "- |");
  assert.equal(marked("Link", "see |"), "see [|]()");
  assert.equal(marked("Link", "see |this|"), "see [this](|)");
  assert.equal(marked("Link", "see |https://a.b/c|"), "see [|](https://a.b/c)");
  assert.equal(changes, 11, "it is kept as what is typed is");
  assert.equal(button(review, "Suggest a change"), undefined, "there is no line to change");
  // The keyboard stays, and there is nothing to mark up while the preview shows.
  const down = new window.Event("pointerdown", { bubbles: true, cancelable: true });
  button(review, "Code").dispatchEvent(down);
  assert.ok(down.defaultPrevented);

  // On lines of the head, with what they say, to go on from the last of them.
  const [t3, t4, t2, t1] = view.querySelectorAll("details.thread");
  assert.deepEqual([t3, t4, t2, t1].map((t) => Boolean(button(t, "Suggest a change"))), [false, false, false, true]);
  const reply = t1.querySelector("textarea");
  reply.value = "Like this?";
  button(t1, "Suggest a change").click();
  assert.equal(reply.value, "Like this?\n```suggestion\nnew\nmore\n```");
  assert.equal(reply.selectionStart, reply.value.length - 4);
  // The same in a comment being changed, and in one waiting for the review.
  button(t1.querySelector(".said"), "Edit").click();
  assert.ok(button(t1.querySelector(".said"), "Suggest a change"));
  view.querySelectorAll(".file .ln .n")[2].click();
  const line = boxIn(view.querySelector(".file"));
  line.querySelector("textarea").value = "why";
  button(line, "Add to review").click();
  await settle(window);
  const pending = view.querySelector(".thread.pending");
  button(pending, "Edit").click();
  button(pending, "Suggest a change").click();
  assert.equal(pending.querySelector("textarea").value, "why\n```suggestion\nnew\n```");
  button(pending, "Cancel").click();
  button(pending, "Discard").click();
  assert.equal(pending.querySelector(".draft").textContent, "why");
  // With nothing changed there is nothing to ask.
  button(pending, "Edit").click();
  button(pending, "Cancel").click();
  assert.equal(pending.querySelector(".draft").textContent, "why");
});

test("a mention is finished with a tap, and an issue has a bar", async () => {
  const people = ["andy", "bo", "ann"];
  const issue = { id: "I_9", number: 9, title: "Nine", url: "https://github.com/o/r/issues/9", state: "OPEN", createdAt: when, updatedAt: when, author: { login: "abe", avatarUrl: "https://x/abe" },
    assignees: { nodes: [{ login: "bo", avatarUrl: "https://x/bo?v=4" }] }, comments: { totalCount: 1, nodes: [said("<p>hi</p>")] }, repository: { viewerPermission: "READ" } };
  const { view, bar, window, scrolled, asked } = await page("/issue/o/r/9", { "/api/issue/o/r/9": issue, "/api/pull/o/r/9/people": people });
  const box = view.querySelector("textarea");
  const type = async (text, at = text.length) => {
    box.value = text;
    box.setSelectionRange(at, at);
    box.dispatchEvent(new window.Event("input"));
    await settle(window);
    const list = view.querySelector(".mentions");
    return list.hidden ? null : [...list.querySelectorAll("button")].map((b) => b.textContent);
  };
  assert.equal(await type("mail a@"), null);
  assert.ok(!asked.some((a) => /people/.test(a)), "asked for once there is one to name");
  // Those on the page come first, each once.
  assert.deepEqual(await type("hi @a"), ["@abe", "@ann", "@andy"]);
  assert.deepEqual(await type("hi @AN, you", 6), ["@ann", "@andy"]);
  button(view, "@andy").click();
  assert.deepEqual([box.value, box.selectionStart], ["hi @andy , you", 9]);
  assert.equal(await type("@bo"), null, "it is whole");
  assert.equal(await type("(@z"), null);

  assert.equal(view.querySelector(".facts img.avatar").getAttribute("src"), "https://x/abe?s=40");
  assert.equal(view.querySelector(".label img.avatar").getAttribute("src"), "https://x/bo?v=4&s=40");
  assert.equal(bar.hidden, false);
  assert.deepEqual([...bar.querySelectorAll("button")].map((b) => b.textContent), ["Top", "Latest (1)", "Comment", "Share"]);
  button(bar, "Latest (1)").click();
  assert.equal(scrolled.at(-1), view.querySelector(".said"));
  button(bar, "Comment").click();
  assert.equal(window.document.activeElement, box);
  button(bar, "Top").click();
  assert.equal(scrolled.at(-1), view);
  // What went wrong with it is brought from behind the bar.
  write(window, box, "me too");
  button(view, "Comment").click();
  await settle(window);
  assert.deepEqual([scrolled.at(-1).textContent, scrolled.at(-1).className], ["no /api/pull/o/r/9/comment", "small bad"]);
  const quiet = await page("/issue/o/r/9", { "/api/issue/o/r/9": { ...issue, comments: { totalCount: 0, nodes: [] } } });
  assert.equal(button(quiet.bar, "Latest (0)").disabled, true);
  // Of many, the last are read: it counts them all.
  const long = await page("/issue/o/r/9", { "/api/issue/o/r/9": { ...issue, comments: { totalCount: 113, nodes: [said("<p>x</p>"), said("<p>y</p>", { deleted: true })] } } });
  assert.ok(button(long.bar, "Latest (112)"));
});

test("a block of code in what was written is copied by its button", async () => {
  const issue = { id: "I_9", number: 9, title: "Nine", url: "https://github.com/o/r/issues/9", state: "OPEN", createdAt: when, updatedAt: when, author: { login: "ann" },
    bodyHTML: "<ul><li>Run<pre><code>make <span>it</span>\n  now\n</code></pre></li></ul><p><code>--inline</code> <code>cargo test --workspace --all</code></p>", comments: { totalCount: 0, nodes: [] }, repository: { viewerPermission: "READ" } };
  const later = [];
  const { view, window } = await page("/issue/o/r/9", { "/api/issue/o/r/9": issue }, (w) => {
    const real = w.setTimeout.bind(w);
    w.setTimeout = (f, ms) => (ms === 2000 ? later.push(f) : real(f, ms));
  });
  const copies = view.querySelectorAll("button.copy");
  assert.equal(copies.length, 1);
  // What is short is not cut between lines.
  assert.deepEqual([...view.querySelectorAll("code.whole")].map((code) => code.textContent), ["--inline"]);
  const [copy] = copies;
  // Not allowed by the browser: it is selected.
  copy.click();
  await settle(window);
  assert.equal(window.getSelection().toString(), "make it\n  now\n");
  assert.equal(copy.getAttribute("aria-label"), "Copy");
  let copied = null;
  Object.defineProperty(window.navigator, "clipboard", { value: { writeText: async (text) => { copied = text; } } });
  copy.click();
  await settle(window);
  assert.deepEqual([copied, copy.getAttribute("aria-label")], ["make it\n  now", "Copied"]);
  later.forEach((f) => f());
  assert.equal(copy.getAttribute("aria-label"), "Copy");
});

test("an issue starts from a template, and is closed with what is written", async () => {
  const templates = [{ name: "Bug", title: "[Bug] ", about: "It breaks", body: "## Steps\r\n", labels: ["bug", "triage"] }, { name: "Idea", title: "", about: null, body: "## Why", labels: [] }];
  const given = { "/api/repo/o/r/templates": { templates, blank: true, links: [], viewerPermission: "READ" }, "/api/repo/o/r/issue": { number: 12 } };
  const { view, window, sent } = await page("/issue/o/r/new", given);
  await settle(window);
  const text = view.querySelector("textarea");
  button(view, "Bug").click();
  assert.deepEqual([view.querySelector("input").value, text.value], ["[Bug] ", "## Steps"]);
  const chips = () => [...view.querySelectorAll(".labels .tag")].map((t) => t.textContent);
  assert.deepEqual(chips(), ["bug", "triage"]);
  // Who may not label it cannot take one away either.
  assert.match(view.querySelector(".labels").textContent, /^GitHub adds/);
  assert.equal(view.querySelector(".labels button"), null);
  // Another takes its place, but not that of what was written.
  button(view, "Idea").click();
  assert.equal(text.value, "## Why");
  assert.deepEqual([chips(), view.querySelector(".labels").hidden], [[], true]);
  text.value = "Mine";
  button(view, "Bug").click();
  assert.equal(text.value, "Mine\n\n## Steps");
  button(view, "Open issue").click();
  await settle(window);
  assert.deepEqual(sent.at(-1).body, { title: "[Bug] ", body: "Mine\n\n## Steps", template: "Bug" });
  const labeler = await page("/issue/o/r/new", { ...given, "/api/repo/o/r/templates": { templates, blank: true, links: [], viewerPermission: "TRIAGE" }, "/api/repo/o/r/labels": [] });
  await settle(labeler.window);
  button(labeler.view, "Bug").click();
  button(labeler.view, "Open issue").click();
  await settle(labeler.window);
  assert.deepEqual(labeler.sent.at(-1).body, { title: "[Bug] ", body: "## Steps", labels: ["bug", "triage"] });
  // What was written and chosen stays beside what a template gives, which goes with it.
  const some = await page("/issue/o/r/new?labels=mine,bug", { ...given, "/api/repo/o/r/templates": { templates, blank: true, links: [], viewerPermission: "TRIAGE" }, "/api/repo/o/r/labels": [] });
  await settle(some.window);
  const heading = some.view.querySelector("input[type=text]");
  const stands = () => [heading.value, [...some.view.querySelectorAll(".labels .tag")].map((t) => t.textContent)];
  button(some.view, "Bug").click();
  assert.deepEqual(stands(), ["[Bug] ", ["mine", "bug", "triage"]]);
  button(some.view, "Idea").click();
  assert.deepEqual(stands(), ["", ["mine", "bug"]]);
  heading.value = "It breaks";
  button(some.view, "Bug").click();
  assert.deepEqual(stands(), ["It breaks", ["mine", "bug", "triage"]]);
  // Without a template nothing is said of labels, though the link asked for some.
  const bare = await page("/issue/o/r/new?title=Odd&labels=bug", given);
  await settle(bare.window);
  assert.equal(bare.view.querySelector(".labels").hidden, true);
  button(bare.view, "Open issue").click();
  await settle(bare.window);
  assert.deepEqual(bare.sent.at(-1).body, { title: "Odd", body: "" });

  const issue = { id: "I_9", number: 9, title: "Nine", url: "https://github.com/o/r/issues/9", state: "OPEN", createdAt: when, updatedAt: when, author: { login: "ann" },
    viewerCanUpdate: true, comments: { totalCount: 0, nodes: [] }, repository: { viewerPermission: "READ" } };
  const answers = { "/api/issue/o/r/9": issue, "/api/pull/o/r/9/comment": [502, { error: "GitHub gave up." }], "/api/pull/o/r/9/act": { state: "closed", stateReason: "completed" } };
  const at = await page("/issue/o/r/9", answers);
  const box = at.view.querySelector("textarea");
  assert.ok(button(at.view, "Close issue"));
  box.value = "done";
  box.dispatchEvent(new at.window.Event("input"));
  button(at.view, "Comment").click();
  await settle(at.window);
  assert.match(at.view.textContent, /GitHub gave up\./);
  answers["/api/pull/o/r/9/comment"] = said("<p>done</p>");
  button(at.view, "Comment and close").click();
  await settle(at.window);
  assert.doesNotMatch(at.view.textContent, /GitHub gave up\./, "it was sent since");
  assert.deepEqual(at.sent.map((s) => s.body), [{ body: "done" }, { body: "done" }, { action: "state", open: false, issue: true, reason: "completed" }]);
  assert.deepEqual([box.value, Boolean(button(at.view, "Reopen issue")), at.view.querySelectorAll(".said").length], ["", true, 1]);
  box.value = "again";
  box.dispatchEvent(new at.window.Event("input"));
  assert.ok(button(at.view, "Comment and reopen"));
});

test("an issue starts as its link says, with labels, and where else to ask", async () => {
  const links = [{ name: "Questions", about: "Ask there", url: "https://forum.example/" }];
  const given = {
    "/api/who": { login: "ann" }, "/api/repo/o/r/issue": { number: 12 }, "/api/repo/o/r/labels": [{ name: "bug", color: "ff0000" }, { name: "docs", color: "00ff00" }],
    "/api/repo/o/r/templates": { templates: [{ name: "Bug", filename: "bug.md", title: "", about: null, body: "## Steps", labels: [] }], blank: false, links, viewerPermission: "TRIAGE" },
  };
  const { view, window, sent } = await page("/issue/o/r/new?title=It+breaks&body=how&labels=bug,%20odd&template=bug.md", given);
  await settle(window);
  assert.deepEqual([view.querySelector("input").value, view.querySelector("textarea").value], ["It breaks", "how"]);
  assert.equal(card(view, "Not an issue? (1)").querySelector("a").href, "https://forum.example/");
  assert.ok(!/one of its forms/.test(view.textContent));
  const chips = () => [...view.querySelectorAll(".labels .tag")].map((t) => [t.textContent, t.style.getPropertyValue("--label")]);
  assert.deepEqual(chips(), [["bug", "#ff0000"], ["odd", ""]]);
  button(view.querySelector(".labels"), "x").click();
  const pick = view.querySelector("select[aria-label='Label to add']");
  choose(window, pick, "docs");
  assert.deepEqual([chips().map(([name]) => name), [...pick.options].map((o) => o.textContent)], [["odd", "docs"], ["Add a label", "bug"]]);
  view.querySelector("input[type=checkbox]").checked = true;
  button(view, "Open issue").click();
  await settle(window);
  assert.deepEqual(sent.at(-1).body, { title: "It breaks", body: "how", labels: ["odd", "docs"], assignees: ["ann"] });

  // The template a link names is filled in, and a repository of forms says where they are.
  const named = await page("/issue/o/r/new?template=bug.md", given);
  await settle(named.window);
  assert.equal(named.view.querySelector("textarea").value, "## Steps");
  const forms = await page("/issue/o/r/new", { "/api/repo/o/r/templates": { templates: [], blank: false, links: [], viewerPermission: "READ" } });
  await settle(forms.window);
  assert.match(forms.view.textContent, /asks for one of its forms, which are on GitHub/);
  assert.equal(forms.view.querySelector("select[aria-label='Label to add']").closest("[hidden]") !== null, true);
});

test("a long issue reads its older comments, says what became of it, and tells of new ones", async () => {
  const at = (day) => `2019-01-${String(day).padStart(2, "0")}T00:00:00Z`;
  const ann = { login: "ann" };
  const of = (number, kind = "Issue", repo = "o/r") => ({ __typename: kind, number, repository: { nameWithOwner: repo } });
  const event = (kind, day, extra) => ({ __typename: `${kind}Event`, createdAt: at(day), actor: ann, ...extra });
  const issue = (extra = {}) => ({ id: "I_9", number: 9, title: "Nine", url: "https://github.com/o/r/issues/9", state: "OPEN", createdAt: when, updatedAt: when, author: ann, viewerCanUpdate: true,
    bodyHTML: "<p>Slow</p>", body: "Slow", issueType: { name: "Bug" }, reactionGroups: [{ content: "THUMBS_UP", viewerHasReacted: false, reactors: { totalCount: 3 } }],
    blockedBy: { totalCount: 1, nodes: [{ ...of(4), title: "First", state: "OPEN" }] }, labels: { nodes: [{ name: "bug", color: "ff0000" }] },
    comments: { totalCount: 4, pageInfo: { hasPreviousPage: true, startCursor: "abc=" }, nodes: [said("<p>third</p>", { id: "IC_3", createdAt: at(1) }), said("<p>last</p>", { id: "IC_4" })] },
    repository: { viewerPermission: "READ" }, ...extra });
  const before = (day) => `2018-01-0${day}T00:00:00Z`;
  const timelineItems = { nodes: [{ ...event("Locked", 1), createdAt: before(2) },
    // What is said in one line is on one day: two days can be a different number of years ago.
    event("Assigned", 2, { assignee: ann }), event("Assigned", 2, { assignee: { login: "bo" } }), event("Unassigned", 4, { assignee: { login: "bo" } }), event("Unassigned", 4, { assignee: ann }),
    event("Milestoned", 5, { milestoneTitle: "1.0" }), event("Demilestoned", 6, { milestoneTitle: "1.0" }), event("MarkedAsDuplicate", 7, { canonical: of(3, "Issue", "o/other") }),
    event("MarkedAsDuplicate", 8, { canonical: null }), event("Transferred", 9, { fromRepository: { nameWithOwner: "o/old" } }), event("Transferred", 10, {}), event("Locked", 11), event("Unlocked", 12),
    event("Closed", 13, { stateReason: "NOT_PLANNED" }), event("Closed", 14, { stateReason: "COMPLETED", closer: of(7, "PullRequest") }),
    event("Closed", 15, { stateReason: "DUPLICATE" }), event("Closed", 16, { closer: { __typename: "Commit", oid: COMMIT, abbreviatedOid: "ccccccc", repository: { nameWithOwner: "o/r" } } }),
  ] };
  const older = { totalCount: 4, pageInfo: { hasPreviousPage: false }, nodes: [said("<p>first</p>", { id: "IC_1", createdAt: before(1) }), said("<p>second</p>", { id: "IC_2", createdAt: before(3) })] };
  const given = { "/api/who": { login: "me" }, "/api/issue/o/r/9": issue({ timelineItems }), "/api/pull/o/r/9/older?before=abc%3D": [502, { error: "GitHub said 502" }],
    "/api/issue/o/r/9/head": { state: "OPEN", comments: { nodes: [{ id: "IC_4", author: ann }, { id: "IC_5", author: ann }] } },
    "/api/comment/I_9/react": [{ content: "THUMBS_UP", viewerHasReacted: true, reactors: { totalCount: 4 } }] };
  const { view, window, sent } = await page("/issue/o/r/9", given);
  assert.match(view.querySelector("header .facts").textContent, /^openBugann/);
  assert.equal(card(view, "Blocked by (1)").querySelector("a").getAttribute("href"), "/issue/o/r/4");
  assert.equal(card(view, "Details").querySelector("summary .within .tag").textContent, "bug", "read without opening it");
  // Said without the time each has at its end.
  assert.deepEqual([...view.querySelectorAll(".event")].map((e) => e.textContent.replace(/ \w+ ago$/, "")), [
    "ann assigned ann, bo", "ann unassigned bo, ann", "ann added this to the milestone 1.0", "ann took this out of the milestone 1.0",
    "ann marked this as a duplicate of o/other#3", "ann marked this as a duplicate", "ann moved this here from o/old", "ann moved this here", "ann locked the conversation", "ann unlocked the conversation",
    "ann closed this as not planned", "ann closed this by #7", "ann closed this as a duplicate", "ann closed this by ccccccc"]);
  assert.deepEqual([...view.querySelectorAll(".event a")].map((a) => a.getAttribute("href")), ["/issue/o/other/3", "/pr/o/r/7", `/commit/o/r/${COMMIT}`]);

  button(card(view, "Description"), "\u{1F44D} 3").click();
  await settle(window);
  assert.deepEqual(sent.at(-1), { url: "/api/comment/I_9/react", body: { content: "THUMBS_UP", on: true } });
  assert.ok(button(card(view, "Description"), "\u{1F44D} 4"));

  const talk = () => card(view, "Conversation");
  const texts = () => [...talk().querySelectorAll(".said .text")].map((c) => c.textContent);
  assert.match(talk().querySelector("summary").textContent, /Conversation \(2 of 4\)/);
  button(talk(), "Load older comments (2)").click();
  await settle(window);
  assert.match(talk().textContent, /GitHub said 502/);
  given["/api/pull/o/r/9/older?before=abc%3D"] = older;
  button(talk(), "Load older comments (2)").click();
  await settle(window);
  assert.deepEqual(texts(), ["first", "second", "third", "last"]);
  // With what happened among them, which was left out before.
  assert.deepEqual([...talk().querySelectorAll(".said, .event")].slice(0, 3).map((e) => e.className), ["said", "event small", "said"]);
  assert.match(talk().querySelector("summary").textContent, /Conversation \(4\)/);
  assert.equal(button(talk(), "Load older comments (0)"), undefined);

  // One said meanwhile is told of, and so is what became of it.
  const show = () => window.document.dispatchEvent(new window.Event("visibilitychange"));
  const banner = view.querySelector(".banner");
  show();
  await settle(window);
  assert.deepEqual([banner.hidden, banner.firstChild.textContent], [false, "ann commented. "]);
  given["/api/issue/o/r/9/head"] = { state: "CLOSED", comments: { nodes: [] } };
  show();
  await settle(window);
  assert.equal(banner.firstChild.textContent, "It was closed. ");
  button(banner, "Reload").click();
  await settle(window);

  // Locked, only one who may write to it has the box.
  const locked = await page("/issue/o/r/9", { ...given, "/api/issue/o/r/9": issue({ locked: true, state: "CLOSED", stateReason: "DUPLICATE" }) });
  assert.match(locked.view.textContent, /The conversation is locked: only those with write access can comment\./);
  assert.equal(locked.view.querySelector("textarea"), null);
  assert.equal(button(locked.bar, "Comment"), undefined);
  assert.equal(locked.view.querySelector(".chip").textContent, "closed, duplicate");
  given["/api/issue/o/r/9/head"] = { state: "OPEN", comments: { nodes: [] } };
  locked.window.document.dispatchEvent(new locked.window.Event("visibilitychange"));
  await settle(locked.window);
});

test("a number of the other kind is shown as that", async () => {
  const issue = { id: "I_9", number: 9, title: "Nine", url: "https://github.com/o/r/issues/9", state: "OPEN", createdAt: when, updatedAt: when, author: { login: "ann" }, comments: { totalCount: 0, nodes: [] } };
  const it = await page("/pr/o/r/9#issuecomment-1", { "/api/issue/o/r/9": issue });
  await settle(it.window);
  assert.deepEqual([it.window.location.pathname, it.window.document.title], ["/issue/o/r/9", "Nine #9"]);
  assert.equal(it.view.querySelector(".missed a").href, "https://github.com/o/r/issues/9#issuecomment-1");
  const change = await page("/issue/o/r/7", answers(pull(), [file("a.rs")]));
  await settle(change.window);
  assert.equal(change.window.location.pathname, "/pr/o/r/7");
  // What fails otherwise is said, without looking further.
  const down = await page("/issue/o/r/7", { ...answers(pull(), [file("a.rs")]), "/api/issue/o/r/7": [502, { error: "GitHub is away" }] });
  assert.match(down.view.textContent, /GitHub is away/);
});

test("an issue is written, kept until it is opened, and shows what it is part of", async () => {
  const given = { "/api/who": { login: "ann" }, "/api/repo/o/r/issue": { number: 12 } };
  const { view, window, sent } = await page("/issue/o/r/new", given);
  const [title, body] = [view.querySelector("input"), view.querySelector("textarea")];
  body.value = "how";
  button(view, "Open issue").click();
  await settle(window);
  assert.match(view.textContent, /Give it a title first\./);
  title.value = "It breaks";
  title.dispatchEvent(new window.Event("input"));
  assert.deepEqual(JSON.parse(window.localStorage.getItem("ann/writing:issue/o/r/new")), { title: "It breaks" });
  button(view, "Open issue").click();
  await settle(window);
  assert.deepEqual(sent.at(-1), { url: "/api/repo/o/r/issue", body: { title: "It breaks", body: "how" } });
  assert.equal(window.localStorage.getItem("ann/writing:issue/o/r/new"), null);

  const other = (number, extra) => ({ number, title: `Issue ${number}`, state: "OPEN", repository: { nameWithOwner: "o/r" }, ...extra });
  const issue = { id: "I_9", number: 9, title: "Nine", url: "https://github.com/o/r/issues/9", state: "OPEN", createdAt: when, updatedAt: when, author: { login: "ann" },
    comments: { totalCount: 0, nodes: [] }, repository: { viewerPermission: "READ" },
    parent: other(1), subIssues: { totalCount: 60, nodes: [other(10)] }, linked: { nodes: [other(11, { state: "MERGED" })] } };
  const shown = await page("/issue/o/r/9", { "/api/issue/o/r/9": issue });
  assert.equal(card(shown.view, "Part of (1)").querySelector("a").getAttribute("href"), "/issue/o/r/1");
  assert.equal(card(shown.view, "Sub-issues (60)").querySelector("a").getAttribute("href"), "/issue/o/r/10");
  assert.equal(card(shown.view, "Linked pull requests (1)").querySelector("a").getAttribute("href"), "/pr/o/r/11");
});

const aRun = (extra = {}) => ({
  id: 9, workflow: "release", number: 4, title: "release `1.0`", attempt: 2, event: "push", state: "WAITING", branch: "main",
  head: COMMIT, actor: { login: "ann" }, startedAt: when, updatedAt: when, url: "https://github.com/o/r/actions/runs/9", pulls: [7], ...extra,
});
const JOBS = [
  { id: 11, name: "build", state: "SUCCESS", startedAt: "2026-12-20T01:00:00Z", completedAt: "2026-12-20T01:02:03Z", url: "https://github.com/x", steps: [{ name: "compile", state: "SUCCESS" }] },
  { id: 12, name: "lint", state: "FAILURE", startedAt: "2026-12-20T01:00:00Z", completedAt: "2026-12-20T03:04:00Z", steps: [{ name: "clippy", state: "FAILURE" }] },
  { id: 13, name: "docs", state: "SKIPPED", startedAt: "2026-12-20T01:00:00Z", completedAt: "2026-12-20T01:00:00Z", steps: [] },
  { id: 14, name: "publish", state: "WAITING", startedAt: null, completedAt: null, steps: [] },
];
const GATE = { environment: 3, name: "release", canApprove: true, wait: 0, reviewers: ["ann"] };

test("a repository's workflow runs are listed by state", async () => {
  const given = {
    "/api/repo/o/r/runs": { runs: [aRun(), aRun({ id: 5, state: "SUCCESS", title: null })] },
    "/api/repo/o/r/runs?state=waiting": { runs: [] },
  };
  const { view } = await page("/runs/o/r", given);
  assert.deepEqual([...view.querySelectorAll("a.row")].map((a) => a.getAttribute("href")), ["/run/o/r/9", "/run/o/r/5"]);
  assert.match(view.querySelector("a.row").textContent, /release #4.*release 1\.0.*ann, 3h ago.*waiting.*main/);
  assert.match(view.querySelectorAll("a.row")[1].textContent, /^#4release/, "the workflow is not named twice");
  assert.equal(view.querySelector("[aria-current=page]").textContent, "All");
  const waiting = await page("/runs/o/r?state=waiting", given);
  assert.equal(waiting.view.querySelector("[aria-current=page]").textContent, "Waiting");
  assert.match(waiting.view.textContent, /No runs\./);
  const facts = [...view.querySelectorAll("a.row")].map((row) => row.querySelector(".facts").textContent);
  assert.doesNotMatch(facts[0], /0s/, "one that waits has not ended");
  assert.match(facts[1], /passed.*0s.*main/);
});

test("the runs of a workflow and a branch are listed, and older ones asked for", async () => {
  const given = {
    "/api/repo/o/r/runs": { runs: [aRun()], more: true },
    "/api/repo/o/r/runs?page=2": { runs: [aRun({ id: 3 })], more: false },
    "/api/repo/o/r/workflows": { workflows: [{ id: 1, name: "CI" }, { id: 2, name: "release" }] },
    "/api/repo/o/r/refs": { default: "main", branches: ["fix/a", "main"], tags: [] },
  };
  const { view, window } = await page("/runs/o/r", given);
  await settle(window);
  const [workflow, branch] = view.querySelectorAll("select.quick");
  const labels = (list) => [...list.options].map((o) => o.textContent);
  assert.deepEqual(labels(workflow), ["Workflow", "CI", "release"]);
  assert.deepEqual(labels(branch), ["Branch", "fix/a", "main"]);
  assert.deepEqual([workflow.hidden, branch.hidden], [false, false]);
  button(view, "Load more").click();
  await settle(window);
  assert.deepEqual([...view.querySelectorAll("a.row")].map((a) => a.getAttribute("href")), ["/run/o/r/9", "/run/o/r/3"]);
  assert.equal(button(view, "Load more").closest("p").hidden, true);

  // Chosen, they stay while the state is changed, one that is no longer listed too.
  const some = await page("/runs/o/r?state=failed&workflow=2&branch=gone", {
    ...given, "/api/repo/o/r/runs?state=failed&workflow=2&branch=gone": { runs: [], more: false } });
  await settle(some.window);
  const [of, at] = some.view.querySelectorAll("select.quick");
  assert.deepEqual([of.selectedOptions[0].textContent, at.value], ["release", "gone"]);
  assert.equal(labels(of)[0], "Every workflow");
  assert.deepEqual([...some.view.querySelectorAll("nav.tabs a")].map((a) => a.getAttribute("href")).slice(0, 2),
    ["/runs/o/r?workflow=2&branch=gone", "/runs/o/r?state=waiting&workflow=2&branch=gone"]);

  // GitHub's address names a workflow by its file.
  const file = await page("/runs/o/r?workflow=b.yml", { ...given, "/api/repo/o/r/runs?workflow=b.yml": { runs: [], more: false },
    "/api/repo/o/r/workflows": { workflows: [{ id: 1, name: "CI", file: "a.yml" }, { id: 2, name: "release", file: "b.yml" }] } });
  await settle(file.window);
  assert.deepEqual([...file.view.querySelector("select.quick").options].map((o) => [o.value, o.textContent, o.selected]),
    [["", "Every workflow", false], ["1", "CI", false], ["b.yml", "release", true]]);

  // With nothing to choose from, there is no list.
  const few = await page("/runs/o/r", { ...given, "/api/repo/o/r/workflows": { workflows: [{ id: 1, name: "CI" }] }, "/api/repo/o/r/refs": [502, { error: "no" }] });
  await settle(few.window);
  assert.deepEqual([...few.view.querySelectorAll("select.quick")].map((s) => s.hidden), [true, true]);
});

test("a workflow is started by hand, with what it asks for", async () => {
  const refs = { default: "main", branches: ["fix/a", "main"], tags: ["v1"], canWrite: true };
  const input = (name, more) => ({ name, description: null, required: false, kind: null, default: null, options: [], ...more });
  const release = { name: "release", file: "b.yml", inputs: [
    input("version", { description: "What to release", required: true }), input("dry", { kind: "boolean", default: "true" }),
    input("level", { kind: "choice", options: ["patch", "minor"] }), input("at", { kind: "environment" }),
    input("note", { default: "none" }), input("times", { kind: "number" }),
  ] };
  const can = "/api/repo/o/r/startable";
  const given = {
    "/api/repo/o/r/runs": { runs: [aRun()], more: false }, "/api/repo/o/r/refs": refs,
    "/api/repo/o/r/workflows": { workflows: [{ id: 1, name: "CI", file: "a.yml" }, { id: 2, name: "release", file: "b.yml" }] },
    [`${can}?ref=main`]: { workflows: [{ name: "CI", file: "a.yml", inputs: [] }, release], environments: ["test"] },
    [`${can}?ref=v1`]: { workflows: [], environments: [] },
    [`${can}?ref=fix%2Fa`]: { workflows: [release], environments: [] },
    [`POST ${can}`]: { run: 31 },
  };
  const { view, window, sent, left } = await page("/runs/o/r", given);
  await settle(window);
  const start = button(view, "Run workflow");
  assert.deepEqual([start.hidden, start.getAttribute("aria-expanded"), view.querySelector("form.starts")], [false, "false", null]);
  start.click();
  const form = view.querySelector("form.starts");
  const [which, from] = form.querySelectorAll("select");
  const change = async (list, value) => {
    list.value = value;
    list.dispatchEvent(new window.Event("change"));
    await settle(window);
  };
  assert.equal(start.getAttribute("aria-expanded"), "true");
  assert.deepEqual([[...which.options].map((o) => o.textContent), [...from.options].map((o) => o.value)], [["CI", "release"], ["main", "fix/a", "v1"]]);
  assert.equal(form.querySelectorAll("[name]").length, 0, "CI asks for nothing");
  await change(which, "b.yml");
  const box = (name) => form.querySelector(`[name=${name}]`);
  assert.deepEqual([...form.querySelectorAll("[name]")].map((b) => [b.name, b.type, b.required]), [["version", "text", true], ["dry", "checkbox", false],
    ["level", "select-one", false], ["at", "select-one", false], ["note", "text", false], ["times", "text", false]]);
  assert.match(box("version").closest("label").textContent, /^What to release \(required\)/);
  assert.deepEqual([box("dry").checked, box("note").value, [...box("at").options].map((o) => o.value)], [true, "none", ["", "test"]]);

  // Without what it needs, nothing is sent.
  button(form, "Run").click();
  await settle(window);
  const posted = () => sent.filter(({ url }) => url === can).map(({ body }) => body);
  assert.deepEqual(posted(), []);
  // What was filled in stays while it is looked at on another branch.
  box("version").value = "1.0";
  box("version").dispatchEvent(new window.Event("input"));
  box("dry").click();
  await change(from, "v1");
  assert.match(form.textContent, /None can be started by hand from v1\./);
  assert.equal(button(form, "Run").disabled, true);
  await change(from, "fix/a");
  assert.deepEqual([which.value, box("version").value, box("dry").checked, box("at").type, button(form, "Run").disabled], ["b.yml", "1.0", false, "text", false]);
  box("note").value = "";
  button(form, "Run").click();
  await settle(window);
  assert.deepEqual(posted(), [{ file: "b.yml", ref: "fix/a", inputs: { version: "1.0", dry: "false", note: "" } }]);
  assert.equal(left.length, 1, "its run is opened");
  button(form, "Cancel").click();
  assert.equal(view.querySelector("form.starts"), null);

  // The workflow and branch whose runs are shown are chosen at first, also named by its id.
  const some = await page("/runs/o/r?workflow=2&branch=fix/a", { ...given, "/api/repo/o/r/runs?workflow=2&branch=fix%2Fa": { runs: [], more: false },
    [`${can}?ref=fix%2Fa`]: { workflows: [{ name: "CI", file: "a.yml", inputs: [] }, release], environments: [] },
    [`POST ${can}`]: [422, { error: "GitHub refused: no such ref" }] });
  await settle(some.window);
  button(some.view, "Run workflow").click();
  assert.deepEqual([...some.view.querySelectorAll("form.starts label > select")].slice(0, 2).map((s) => s.value), ["b.yml", "fix/a"]);
  some.view.querySelector("[name=version]").value = "2";
  button(some.view.querySelector("form.starts"), "Run").click();
  await settle(some.window);
  assert.match(some.view.querySelector("form.starts").textContent, /no such ref/);

  // For one who may not, or where none can be, there is no button.
  for (const less of [{ "/api/repo/o/r/refs": { ...refs, canWrite: false } }, { [`${can}?ref=main`]: { workflows: [], environments: [] } }, { [`${can}?ref=main`]: [502, { error: "no" }] }]) {
    const none = await page("/runs/o/r", { ...given, ...less });
    await settle(none.window);
    assert.equal(button(none.view, "Run workflow").hidden, true);
  }
});

test("a job that no machine took says why it was cancelled", async () => {
  const why = "The job was not acquired by Runner of type hosted even after multiple attempts";
  const job = { id: 15, name: "check (macos)", state: "CANCELLED", startedAt: "2026-12-20T01:00:00Z", completedAt: "2026-12-20T01:15:00Z", url: "https://github.com/o/r/actions/runs/9/job/15", steps: [] };
  const given = {
    "/api/repo/o/r/run/9": { run: aRun({ state: "FAILURE" }), jobs: [JOBS[0], job], gates: [], artifacts: [], canWrite: false },
    "/api/repo/o/r/check/15": { title: null, summaryHTML: null, notes: [{ path: null, line: null, level: "failure", title: "", message: why }] },
    "/api/repo/o/r/job/15/log": [404, { error: "Not found" }],
  };
  const { view, window } = await page("/run/o/r/9", given);
  await settle(window);
  const box = view.querySelector("details.card[open]");
  assert.match(box.textContent, /check \(macos\) cancelled.*It did not start\./);
  assert.equal(box.querySelector(".noted.bad .message").textContent, why);
  assert.match(box.textContent, /There is no log to show\./);
  assert.equal([...box.querySelectorAll("a")].at(-1).href, job.url);
  // Without a word of why, what went wrong with the log is said.
  const none = await page("/run/o/r/9", { ...given, "/api/repo/o/r/check/15": { title: null, summaryHTML: null, notes: [] } });
  await settle(none.window);
  assert.match(none.view.querySelector("details.card[open]").textContent, /Not found/);
});

test("a run that ended says how long it took, what started it, and what it left", async () => {
  const jobs = [{ ...JOBS[1], steps: [{ name: "clippy", state: "FAILURE", startedAt: "2026-12-20T01:00:00Z", completedAt: "2026-12-20T01:00:42Z" }] }];
  const artifacts = [{ name: "site", size: 2048, expired: false, url: "https://github.com/o/r/actions/runs/9/artifacts/1" }, { name: "old", size: 5, expired: true, url: "https://github.com/x" }];
  const ended = aRun({ state: "FAILURE", event: "workflow_dispatch", startedAt: "2026-12-20T01:00:00Z", updatedAt: "2026-12-20T01:03:00Z" });
  const { view } = await page("/run/o/r/9", { "/api/repo/o/r/run/9": { run: ended, jobs, gates: [], artifacts, canWrite: false } });
  assert.match(view.querySelector(".facts").textContent, /started by hand.*took 3m 0s.*main/);
  assert.equal(view.querySelector(".facts a:not(.who)").getAttribute("href"), "/runs/o/r?branch=main");
  assert.match(view.querySelector("details.card .check").textContent, /clippy failed 42s/);
  assert.equal(view.querySelector(".facts .chip").textContent, "failed", "of one job there is nothing to count");
  const left = [...view.querySelectorAll("details.card")].at(-1);
  assert.match(left.textContent, /Artifacts \(2\).*site.*2 KB.*old.*expired/);
  assert.deepEqual([...left.querySelectorAll("a")].map((a) => a.getAttribute("href")), [artifacts[0].url]);
  for (const [event, said] of [["push", "on push"], ["schedule", "on a schedule"], ["issue_comment", "on issue comment"]]) {
    const going = await page("/run/o/r/9", { "/api/repo/o/r/run/9": { run: aRun({ state: "IN_PROGRESS", event }), jobs: [], gates: [], canWrite: false } });
    const facts = going.view.querySelector(".facts").textContent;
    assert.ok(facts.includes(said), facts);
    assert.match(facts, /for 3h \dm/);
  }
});

test("a run waiting to deploy is approved once it is sure, with a comment", async () => {
  const given = {
    "/api/repo/o/r/run/9": { run: aRun(), jobs: JOBS, gates: [GATE, { ...GATE, environment: 4, name: "staging", canApprove: false, reviewers: ["bo", "ops"] }], canWrite: true },
    "/api/repo/o/r/run/9/act": { done: true },
    "/api/repo/o/r/job/12/log": { lines: ["error: unused"] },
  };
  const ticks = [];
  const { view, window, sent, asked } = await page("/run/o/r/9", given, (w) => { w.setInterval = (f, every) => ticks.push([f, every]); });
  assert.equal(window.document.title, "release #4 - o/r");
  assert.match(view.querySelector(".facts").textContent, /waiting.*release #4, attempt 2.*main.*ccccccc.*#7/);
  assert.deepEqual([...view.querySelectorAll(".facts a:not(.who)")].map((a) => a.getAttribute("href")), ["/runs/o/r?branch=main", `/commit/o/r/${COMMIT}`, "/pr/o/r/7"]);
  const waits = view.querySelector("[aria-label='Waiting for approval']");
  assert.match(waits.textContent, /Waits to deploy to release\..*Waits to deploy to staging, which needs bo or ops\./s);
  assert.equal([...waits.querySelectorAll("button")].filter((b) => b.textContent === "Approve").length, 1);

  // The jobs: how long each took, and the one that failed open on its steps.
  const jobs = [...view.querySelectorAll("details.card")];
  assert.deepEqual(jobs.map((j) => [j.querySelector("summary").textContent.trim(), j.open]),
    [["lint failed 2h 4m", true], ["publish waiting", false], ["build passed 2m 3s", false], ["docs skipped", false]]);
  assert.deepEqual(jobs.map((j) => Boolean(button(j, "Log"))), [true, false, true, false]);
  assert.equal(button(view, "Re-run job"), undefined, "not while the run goes on");
  await settle(window);
  assert.equal(jobs[0].querySelector(".log").textContent, "error: unused");
  assert.equal(button(jobs[0], "Log").hidden, true);

  // The comment is with what the reader can approve, before what they cannot.
  assert.equal(waits.querySelector("input").nextSibling.textContent, "Waits to deploy to staging, which needs bo or ops.");
  button(view, "Cancel run").click();
  button(view.querySelector(".sure"), "Go back").click();
  assert.equal(view.querySelector(".sure"), null);
  assert.equal(sent.length, 0);
  waits.querySelector("input").value = "ship it";
  button(waits, "Approve").click();
  assert.equal(sent.length, 0, "asked about first");
  assert.match(waits.textContent, /Deploy to release\?/);
  button(waits, "Cancel").click();
  assert.ok(button(waits, "Reject"));
  button(waits, "Approve").click();
  given["/api/repo/o/r/run/9"] = { run: aRun({ state: "IN_PROGRESS" }), jobs: JOBS, gates: [], canWrite: true };
  button(waits, "Approve").click();
  await settle(window);
  assert.deepEqual(sent.at(-1).body, { action: "deploy", environment: 3, approve: true, comment: "ship it" });
  assert.equal(view.querySelector("[aria-label='Waiting for approval']"), null);
  assert.match(view.textContent, /Approved: it goes on\./);
  assert.equal([...view.querySelectorAll(".pad > [role=status]")].at(-1).textContent, "Approved: it goes on.");
  assert.equal([...view.querySelectorAll("details.card")][0].querySelector(".log").textContent, "error: unused", "the log read stays");

  // It is read again while it goes on, and no more once it ended.
  const [check, every] = ticks.at(-1);
  assert.equal(every, 10000);
  given["/api/repo/o/r/run/9"] = { run: aRun({ state: "FAILURE" }), jobs: JOBS, gates: [], canWrite: true };
  for (let n = 0; n < 5; n++) await check();
  const reads = () => asked.filter((a) => a === "GET /api/repo/o/r/run/9").length;
  assert.equal(reads(), 5, "the page, after the approval, and the three that follow it");
  assert.doesNotMatch(view.textContent, /it goes on\./, "over once it ended");
  for (const [label, body] of [["Re-run failed jobs", { action: "rerun_failed" }], ["Re-run all jobs", { action: "rerun" }], ["Re-run job", { action: "rerun_job", job: 12 }]]) {
    button(view, label).click();
    await settle(window);
    assert.deepEqual(sent.at(-1).body, body);
  }
});

test("a run that starts while it is asked whether to cancel it goes on asking", async () => {
  const given = { "/api/repo/o/r/run/9": { run: aRun({ state: "QUEUED" }), jobs: [], gates: [], canWrite: true }, "/api/repo/o/r/run/9/act": { done: true } };
  const ticks = [];
  const { view, window, sent } = await page("/run/o/r/9", given, (w) => { w.setInterval = (f) => ticks.push(f); });
  button(view, "Cancel run").click();
  given["/api/repo/o/r/run/9"] = { run: aRun({ state: "IN_PROGRESS" }), jobs: JOBS, gates: [], canWrite: true };
  await ticks.at(-1)();
  assert.match(view.querySelector(".facts .chip").textContent, /failed|running/);
  button(view.querySelector(".sure"), "Cancel run").click();
  await settle(window);
  assert.deepEqual(sent.at(-1).body, { action: "cancel" });
  // Once it ended there is nothing to cancel.
  button(view, "Cancel run").click();
  given["/api/repo/o/r/run/9"] = { run: aRun({ state: "SUCCESS" }), jobs: JOBS, gates: [], canWrite: true };
  await ticks.at(-1)();
  assert.equal(view.querySelector(".sure"), null);
  assert.ok(button(view, "Re-run all jobs"));
});

test("a job's log stays where it is while the other jobs of its run go on", async () => {
  const [, lint] = JOBS;
  const test = { id: 21, name: "test", state: "IN_PROGRESS", startedAt: "2026-12-20T01:00:00Z", completedAt: null, steps: [] };
  const at = (jobs, state = "IN_PROGRESS") => ({ run: aRun({ state }), jobs, gates: [], canWrite: true });
  const given = { "/api/repo/o/r/run/9": at([test, { ...test, id: 22, name: "docs" }, JOBS[0], lint]), "/api/repo/o/r/job/12/log": { lines: ["error: unused"] }, "/api/repo/o/r/job/11/log": { lines: ["fine"] } };
  const ticks = [];
  const { view, window } = await page("/run/o/r/9", given, (w) => { w.setInterval = (f) => ticks.push(f); });
  const titles = () => [...view.querySelectorAll("details.card > summary")].map((s) => s.textContent.trim());
  assert.deepEqual(titles(), ["lint failed 2h 4m", ...titles().slice(1, 3), "build passed 2m 3s"]);
  button(card(view, "build"), "Log").click();
  card(view, "docs").querySelector("summary").click();
  await settle(window);
  const logs = [...view.querySelectorAll(".log")];
  logs[1].focus();
  const moved = [];
  new window.MutationObserver((records) => moved.push(...records.flatMap((r) => [...r.removedNodes]))).observe(view, { childList: true, subtree: true });
  const read = async (jobs, state) => {
    given["/api/repo/o/r/run/9"] = at(jobs, state);
    await ticks.at(-1)();
  };
  // One goes on by a step, then it is done and the other has failed.
  await read([{ ...test, steps: [{ name: "compile", state: "SUCCESS" }] }, { ...test, id: 22, name: "docs" }, JOBS[0], lint]);
  assert.match(card(view, "test").textContent, /1 step passed.*compile passed/s);
  const done = { state: "SUCCESS", completedAt: "2026-12-20T01:01:00Z" };
  await read([{ ...test, ...done }, { ...test, ...done, id: 22, name: "docs", state: "FAILURE" }, JOBS[0], lint]);
  assert.deepEqual(titles(), ["docs failed 1m 0s", "lint failed 2h 4m", "test passed 1m 0s", "build passed 2m 3s"]);
  await settle(window);
  assert.deepEqual([...view.querySelectorAll(".log")], logs, "the log of the one that failed since could not be read");
  assert.ok(!moved.some((node) => node.contains?.(logs[0]) || node.contains?.(logs[1])), "neither was taken out of the page");
  assert.equal(window.document.activeElement, logs[1]);
  assert.ok(card(view, "docs").open);
  // The button one is at stays that when others come beside it, and jobs that are gone go.
  assert.equal(button(card(view, "docs"), "Log").hidden, false, "it can be asked for again");
  button(card(view, "docs"), "Log").focus();
  await read([{ ...test, ...done, id: 22, name: "docs", state: "FAILURE" }, lint], "FAILURE");
  assert.deepEqual(titles(), ["docs failed 1m 0s", "lint failed 2h 4m"]);
  assert.ok(button(card(view, "docs"), "Re-run job"));
  assert.equal(window.document.activeElement, button(card(view, "docs"), "Log"));
});

test("the first job that failed is opened on its failed step and its log, the rest is a line to open", async () => {
  const step = (name, state) => ({ name, state, startedAt: "2026-12-20T01:00:00Z", completedAt: state === "PENDING" ? null : "2026-12-20T01:00:42Z" });
  const [build, lint] = JOBS;
  const steps = [step("Checkout", "SUCCESS"), step("Install", "SUCCESS"), step("Test", "FAILURE"), step("Upload", "SKIPPED")];
  const jobs = [build, { ...lint, id: 31, name: "stopped", state: "CANCELLED", steps: [step("Test", "CANCELLED")] }, { ...lint, id: 33, name: "gate", startedAt: "2026-12-20T03:04:10Z", completedAt: "2026-12-20T03:05:12Z", steps: [] }, { ...lint, steps }, { ...lint, id: 32, name: "lint too", steps }];
  const given = { "/api/repo/o/r/run/9": { run: aRun({ state: "FAILURE" }), jobs, gates: [], canWrite: false },
    "/api/repo/o/r/job/12/log": { lines: [...Array.from({ length: 80 }, (_, n) => `line ${n}`), "error: unused"] }, "/api/repo/o/r/job/32/log": { lines: ["error: here too"] } };
  const { view, window, asked } = await page("/run/o/r/9", given);
  await settle(window);
  assert.equal(view.querySelector(".facts .chip").textContent, "failed: 3 of 5 jobs");
  assert.deepEqual([...view.querySelectorAll("details.card")].map((job) => [job.querySelector("summary").textContent.trim().split(" ").slice(0, -2).join(" "), job.open]),
    [["lint failed", true], ["lint too failed", false], ["gate failed", false], ["stopped cancelled", false], ["build passed", false]]);
  // What passed is one line, after what went wrong and what the log says of it.
  const first = card(view, "lint");
  const rest = first.querySelector("details.quiet");
  assert.equal(rest.querySelector("summary").textContent, "2 steps passed, 1 skipped");
  assert.equal(rest.open, false);
  assert.deepEqual([...first.querySelectorAll(".check")].filter((row) => !rest.contains(row)).map((row) => row.textContent.trim()), ["Test failed 42s"]);
  assert.match(first.querySelector(".log").textContent, /error: unused$/);
  assert.ok(first.querySelector(".log").compareDocumentPosition(rest) & window.Node.DOCUMENT_POSITION_FOLLOWING);
  // Its lines wrap until the reader says else, for every log.
  const wrap = first.querySelector(".wrap input");
  assert.deepEqual([wrap.checked, first.querySelector(".log").classList.contains("nowrap")], [true, false]);
  wrap.click();
  assert.ok(first.querySelector(".log").classList.contains("nowrap"));
  // Another's log is read once it is looked at.
  const logs = () => asked.filter((a) => a.endsWith("/log"));
  assert.deepEqual(logs(), ["GET /api/repo/o/r/job/12/log"]);
  const [, second] = view.querySelectorAll("details.card");
  second.querySelector("summary").click();
  await settle(window);
  assert.deepEqual(logs().slice(1), ["GET /api/repo/o/r/job/32/log"]);
  assert.equal(second.querySelector(".log").textContent, "error: here too");
  assert.ok(second.querySelector(".log").classList.contains("nowrap"));
});

test("a run says how far it is, and that no job ran", async () => {
  const run = async (state, jobs, canWrite = false, extra = {}) => {
    const { view } = await page("/run/o/r/9", { "/api/repo/o/r/run/9": { run: aRun({ state, ...extra }), jobs, gates: [], canWrite } });
    return view;
  };
  const going = { id: 21, name: "test", state: "IN_PROGRESS", startedAt: when, completedAt: null,
    steps: [{ name: "Checkout", state: "SUCCESS", startedAt: when, completedAt: when }, { name: "Test", state: "IN_PROGRESS" }, { name: "Upload", state: "PENDING" }] };
  const chip = (view) => view.querySelector(".facts .chip").textContent;
  const shown = await run("IN_PROGRESS", [JOBS[0], going]);
  assert.equal(chip(shown), "running: 1 of 2 jobs done");
  assert.match(card(shown, "test").textContent, /Test running.*1 step passed, 1 queued/s, "a step not begun is not said to run");
  assert.equal(chip(await run("IN_PROGRESS", [JOBS[1], going])), "running: 1 of 2 jobs failed");
  assert.equal(chip(await run("SUCCESS", [JOBS[0], JOBS[2]])), "passed");

  const broken = await run("FAILURE", [], true);
  assert.match(broken.textContent, /No job ran\. The workflow file may have a mistake\. Open on GitHub/);
  const waited = await run("FAILURE", [], true, { updatedAt: new Date(Date.parse(when) + 8 * 60e3).toISOString() });
  assert.match(waited.textContent, /No job ran\. It may have waited for an approval that did not come\. Open on GitHub/);
  assert.doesNotMatch(waited.querySelector(".facts").textContent, /took/, "nothing took the time");
  assert.match((await run("FAILURE", [JOBS[1]])).querySelector(".facts").textContent, /took 0s/);
  assert.equal([...broken.querySelectorAll("a")].at(-1).href, "https://github.com/o/r/actions/runs/9");
  assert.deepEqual([button(broken, "Re-run failed jobs"), Boolean(button(broken, "Re-run all jobs"))], [undefined, true]);
  assert.match((await run("SKIPPED", [])).textContent, /No job ran\.$/);
  assert.match((await run("QUEUED", [])).textContent, /No job has started yet\./);
});

test("a run says what was refused, and offers a reader nothing to press", async () => {
  const refusal = "The GitHub App may not approve deployments here";
  const given = {
    "/api/repo/o/r/run/9": { run: aRun(), jobs: [], gates: [GATE], canWrite: true },
    "/api/repo/o/r/run/9/act": [502, { error: refusal, kind: "failed" }],
  };
  const { view, window, sent } = await page("/run/o/r/9", given);
  button(view, "Reject").click();
  assert.match(view.textContent, /Refuse deploying to release\? The run fails\./);
  button(view, "Reject").click();
  await settle(window);
  assert.equal(sent.at(-1).body.approve, false);
  const status = [...view.querySelectorAll("[role=status]")].find((s) => s.textContent.includes(refusal));
  assert.equal(status.querySelector("a").href, "https://github.com/o/r/actions/runs/9");
  assert.ok(button(view, "Reject"), "it can be tried again");
  given["/api/repo/o/r/run/9/act"] = { done: true };
  button(view, "Cancel run").click();
  button(view, "Cancel run").click();
  await settle(window);
  assert.deepEqual(sent.at(-1).body, { action: "cancel" });
  assert.match(view.textContent, /Cancelling\./);
  // Read as cancelled right away, that says it.
  given["/api/repo/o/r/run/9"] = { run: aRun({ state: "CANCELLED" }), jobs: [], gates: [], canWrite: true };
  button(view, "Cancel run").click();
  button(view, "Cancel run").click();
  await settle(window);
  assert.doesNotMatch(view.textContent, /Cancelling\./);

  const reader = await page("/run/o/r/9", {
    "/api/repo/o/r/run/9": { run: aRun(), jobs: JOBS, gates: [{ ...GATE, canApprove: false, reviewers: [], wait: 30 }, { ...GATE, canApprove: false, reviewers: [] }], canWrite: false },
  });
  assert.match(reader.view.textContent, /30 minutes after it got there.*by its rules/s);
  assert.deepEqual([...reader.view.querySelectorAll("button")].map((b) => b.textContent), ["Log", "Log"]);

  const fresh = { run: aRun({ state: "ACTION_REQUIRED" }), jobs: [], gates: [], canWrite: true };
  const first = await page("/run/o/r/9", { "/api/repo/o/r/run/9": fresh, "/api/repo/o/r/run/9/act": { done: true } });
  assert.match(first.view.textContent, /waits for approval.*Look at what changed in the workflows before it runs\./s);
  assert.equal(button(first.view, "Re-run all jobs"), undefined);
  button(first.view, "Approve and run").click();
  await settle(first.window);
  assert.deepEqual(first.sent.at(-1).body, { action: "approve" });
  const other = await page("/run/o/r/9", { "/api/repo/o/r/run/9": { ...fresh, canWrite: false } });
  assert.match(other.view.textContent, /A maintainer has to approve it\./);
  assert.deepEqual([other.view.querySelectorAll("button").length, other.view.querySelector(".install")], [0, null]);
});

test("a pull request says which of its runs wait for a person, and its checks lead to their runs", async () => {
  const nodes = [{ __typename: "CheckRun", name: "build", databaseId: 1, status: "COMPLETED", conclusion: "SUCCESS", detailsUrl: "https://github.com/x", checkSuite: { workflowRun: { databaseId: 5 } } }];
  const commits = { nodes: [{ commit: { statusCheckRollup: { state: "SUCCESS", contexts: { nodes } } } }] };
  const given = {
    ...answers(pull({ commits, headRefOid: COMMIT }), [file("a.rs")]),
    [`/api/repo/o/r/runs?head=${COMMIT}`]: { runs: [aRun(), aRun({ id: 6, workflow: "ci", state: "ACTION_REQUIRED" })] },
  };
  const { view, window } = await page("/pr/o/r/7", given);
  await settle(window);
  const waits = [view.querySelector(".waits"), view.querySelector("[aria-label='Waiting for approval']")];
  assert.deepEqual(waits.map((w) => w.querySelector("a").getAttribute("href")), ["/run/o/r/9", "/run/o/r/6"]);
  assert.match(waits.map((w) => w.textContent).join(), /release waits to deploy\..*ci waits for approval to run\./);
  const check = [...view.querySelectorAll(".check a")].find((a) => a.textContent === "build");
  assert.equal(check.getAttribute("href"), "/run/o/r/5");
  const closed = await page("/pr/o/r/7", { ...given, "/api/pull/o/r/7": pull({ commits, headRefOid: COMMIT, state: "MERGED" }) });
  await settle(closed.window);
  assert.equal(closed.view.querySelector(".waits"), null);
});

test("what a pull request shows without says that it could not be read, and is asked for again", async () => {
  const runs = `/api/repo/o/r/runs?head=${COMMIT}`;
  const viewed = "/api/pull/o/r/7/viewed?changed=true";
  const failed = [502, { error: "GitHub answered 502." }];
  const given = { ...answers(pull({ id: "P1", headRefOid: COMMIT }), [file("a.rs"), file("b.rs"), file("c.rs")]), "/api/viewed": { viewed: true } };
  const read = given[viewed];
  Object.assign(given, { [runs]: failed, [viewed]: failed });
  const { view, window, bar } = await page("/pr/o/r/7", given);
  await settle(window);
  const says = () => [...view.querySelectorAll("p:has(> .wait)")].map((p) => p.textContent).filter((text) => /could not be read/.test(text));
  const again = async (what) => {
    button([...view.querySelectorAll("p:has(> .wait)")].find((p) => p.textContent.includes(what)), "Try again").click();
    for (let i = 0; i < 4; i++) await settle(window);
  };
  assert.deepEqual(says(), ["Whether workflows wait for approval could not be read. Try again ", "Which files you viewed could not be read. Try again "]);
  assert.equal(view.querySelectorAll("section.file").length, 3, "the page shows without");
  await again("Which files");
  assert.match(says()[1], /GitHub answered 502\./);
  // What was marked meanwhile stays so.
  view.querySelector("section.file .tick").click();
  await settle(window);
  given[viewed] = { ...read, viewed: ["b.rs"], changed: ["c.rs"] };
  await again("Which files");
  assert.deepEqual([...view.querySelectorAll("section.file .tick")].map((mark) => mark.getAttribute("aria-pressed")), ["true", "true", "false"]);
  assert.match(view.querySelectorAll("section.file")[2].textContent, /changed since viewed/);
  assert.ok(bar.querySelector("[aria-label='Next file not viewed (1)']"));
  assert.equal(says().length, 1);
  given[runs] = { runs: [aRun()] };
  await again("Whether workflows");
  assert.deepEqual([says(), /release waits to deploy/.test(view.textContent)], [[], true]);
  // One who may not read the runs has none to approve.
  const reader = await page("/pr/o/r/7", { ...given, [viewed]: read, [runs]: [403, { error: "no" }] });
  await settle(reader.window);
  assert.doesNotMatch(reader.view.textContent, /could not be read/);
});

test("workflows that wait for approval are one box, and one tap approves them all", async () => {
  const runs = ["Lint", "Tests", "Code Scanning"].map((workflow, i) => aRun({ id: 20 + i, workflow, state: "ACTION_REQUIRED" }));
  const given = { ...answers(pull({ headRefOid: COMMIT }), [file("a.rs")]), [`/api/repo/o/r/runs?head=${COMMIT}`]: { runs } };
  let refused = true;
  Object.defineProperty(given, "/api/pull/o/r/7/act", { enumerable: true, get: () => (refused && sent.at(-1)?.body.run === 21 ? [502, { error: "GitHub is down" }] : { approved: true }) });
  const { view, window, sent } = await page("/pr/o/r/7", given);
  await settle(window);
  const box = view.querySelector("[aria-label='Waiting for approval']");
  const names = box.querySelector("details");
  assert.deepEqual([names.open, names.querySelector("summary").textContent], [false, "3 workflows wait for approval"]);
  assert.deepEqual([...names.querySelectorAll("a")].map((a) => [a.textContent, a.getAttribute("href")]),
    [["Lint", "/run/o/r/20"], ["Tests", "/run/o/r/21"], ["Code Scanning", "/run/o/r/22"]]);
  const press = button(box, "Approve and run all");
  press.click();
  await settle(window);
  assert.deepEqual(sent.map((s) => s.body), [20, 21].map((run) => ({ action: "approve_run", run })));
  assert.match(box.textContent, /GitHub is down/);
  // Those that were approved are not asked for again.
  refused = false;
  press.click();
  await settle(window);
  assert.deepEqual(sent.map((s) => s.body.run), [20, 21, 21, 22]);
  assert.equal(view.querySelector("[aria-label='Waiting for approval']"), null);
  assert.ok([...view.querySelectorAll("[role=status]")].some((s) => s.textContent === "Approved."));

  // One who can not is told in a line.
  const reader = (some) => page("/pr/o/r/7", { ...given, "/api/pull/o/r/7": pull({ headRefOid: COMMIT, repository: { viewerPermission: "TRIAGE" } }), [`/api/repo/o/r/runs?head=${COMMIT}`]: { runs: some } });
  const [all, one] = [await reader(runs), await reader(runs.slice(0, 1))];
  for (const { window } of [all, one]) await settle(window);
  assert.match(all.view.textContent, /3 workflows wait for a maintainer's approval\./);
  assert.match(one.view.textContent, /Lint waits for a maintainer's approval\./);
  assert.deepEqual([all, one].map(({ view }) => view.querySelector("[aria-label='Waiting for approval']")), [null, null]);
});

const FILES = [["a.rs", 21], ["README.md", 30], [".gitignore", 2], ["src/lib.rs", 2048], ["src/deep/er/x10.rs", 1], ["src/deep/er/x9.rs", 1],
  ["img/a b.png", 3 << 20], ["img/logo.svg", 9], ["vendor", null]];
const TEXT = "fn a() {}\nlet b = 1;\nlet c = 2;\n";
const wide = (window) => { window.matchMedia = () => ({ matches: true }); };
const README = `<h1>Hi</h1><a href="src/lib.rs#L2">lib</a><a href="/img/">img</a><a href="https://x.example/">out</a><a href="#hi" target="_blank">hi</a>
  <h2><a id="user-content-hi"></a>x</h2><img src="img/a%20b.png"><img src="https://x.example/b.png">`;
/** A repository as the server answers for it, at `ref`. */
const code = (ref = "") => {
  const of = (path) => new URLSearchParams({ ...(ref && { ref }), ...(path && { path }) });
  const read = (path, text, size = text?.length ?? 9000) => [`/api/repo/o/r/tree?${of(path)}`, { file: { path, size, text } }];
  return {
    [`/api/repo/o/r/files${ref && `?${of("")}`}`]: { files: FILES, more: false },
    "/api/repo/o/r/refs": { default: "main", branches: ["fix/it", "main"], tags: ["v1"], more: true },
    [`/api/repo/o/r/rendered?${of("README.md")}`]: { html: README },
    [`/api/repo/o/r/latest?${of("src/lib.rs")}`]: { sha: COMMIT, message: "Use `Arc`", author: "ann", avatarUrl: null, date: when },
    ...Object.fromEntries([read("a.rs", TEXT), read("src/lib.rs", TEXT), read("README.md", "# Hi\n"), read("img/a b.png", null), read("img/logo.svg", "<svg/>")]),
  };
};
test("a repository's page says what it is", async () => {
  const told = (about) => ({ ...code(), "/api/repo/o/r/refs": { ...code()["/api/repo/o/r/refs"], about } });
  const says = (view) => [...view.querySelectorAll(".about :is(.about-repo, .facts > *)")].map((n) => n.textContent);
  const about = { nameWithOwner: "o/r", description: "A tool", isPrivate: true, isFork: true, isArchived: true, pushedAt: when, stargazerCount: 2100,
    primaryLanguage: { name: "Go", color: "#00add8" }, parent: { nameWithOwner: "ann/r" } };
  const { view, window, asked } = await page("/code/o/r", told(about));
  await settle(window);
  assert.deepEqual(says(view), ["A tool", "Go", "2.1k stars", "private", "fork of ann/r", "archived"]);
  assert.equal(view.querySelector(".about .facts a").getAttribute("href"), "/code/ann/r");
  assert.equal(asked.filter((a) => a.endsWith("/refs")).length, 1);
  // A file is not the repository, and going up from it shows it.
  nodeOf(view, "a.rs").click();
  await settle(window);
  assert.deepEqual(says(view), []);
  view.querySelector("h1 a").click();
  await settle(window);
  assert.equal(says(view)[0], "A tool");
  // Without an answer the files are there all the same.
  const quiet = await page("/code/o/r", { ...code(), "/api/repo/o/r/refs": [502, { error: "no" }] });
  await settle(quiet.window);
  assert.deepEqual([says(quiet.view), Boolean(nodeOf(quiet.view, "a.rs"))], [[], true]);
});

const nodesOf = (view) => [...view.querySelectorAll(".tree .node")].filter((n) => !n.closest("[hidden]"));
const treeOf = (view) => nodesOf(view).map((n) => `${"  ".repeat(Number(n.getAttribute("aria-level")) - 1)}${n.textContent}${{ true: " v", false: " >" }[n.getAttribute("aria-expanded")] || ""}`);
const nodeOf = (view, name) => nodesOf(view).find((n) => n.textContent === name);
const chosen = (view) => [...view.querySelectorAll(".node[aria-selected=true]")].map((n) => n.title);
const reads = (asked) => asked.filter((a) => a.includes("/tree?"));
const press = (window, on, key, extra = {}) => on.dispatchEvent(new window.KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...extra }));

test("a repository's directories open in place, and its files beside them", async () => {
  const { view, window, asked, top } = await page("/code/o/r", code());
  await settle(window);
  const closed = ["img >", "src >", ".gitignore", "a.rs", "README.md", "vendor"];
  assert.deepEqual(treeOf(view), closed);
  assert.equal(view.querySelector("h1").textContent, "r");
  assert.equal(view.querySelector(".picker .name").textContent, "main");
  assert.deepEqual([...view.querySelectorAll(".listing .entry")].map((e) => e.textContent), ["img", "src", ".gitignore2 B", "a.rs21 B", "README.md30 B", "vendorsubmodule"]);
  assert.equal(view.querySelector(".readme.box h1").textContent, "Hi");
  // Opening one asks the server for nothing, and one with only another in it is one with it.
  const before = asked.length;
  nodeOf(view, "src").click();
  nodeOf(view, "deep/er").click();
  assert.deepEqual(treeOf(view), ["img >", "src v", "  deep/er v", "    x9.rs", "    x10.rs", "  lib.rs", ...closed.slice(2)]);
  assert.equal(asked.length, before);
  assert.equal(window.location.search, "");
  // A file shows beside the tree, which stays as it is, and the address names it.
  const was = view.querySelector(".tree .nodes");
  const lib = nodeOf(view, "lib.rs");
  lib.dispatchEvent(new window.MouseEvent("pointerdown", { bubbles: true }));
  lib.click();
  await settle(window);
  assert.equal(reads(asked).length, 1, "asked for once, as it is pressed");
  assert.equal(window.location.search, "?path=src%2Flib.rs");
  assert.equal(view.querySelector(".tree .nodes"), was);
  assert.deepEqual(chosen(view), ["src/lib.rs"]);
  assert.equal(view.querySelector("h1").textContent, "r / src / lib.rs");
  assert.match(view.querySelector(".about").textContent, /3 lines, 32 B/);
  assert.match(view.querySelector(".latest").textContent, /annUse Arc3h ago/);
  assert.equal(view.querySelector(".latest a").getAttribute("href"), `/commit/o/r/${COMMIT}`);
  assert.ok(view.querySelector(".browse").classList.contains("reading"));
  assert.equal(top.querySelector("a[target]").href, "https://github.com/o/r/tree/HEAD/src/lib.rs");
  // In a narrow window the tree is a tap away.
  button(view, "Files").click();
  assert.ok(view.querySelector(".browse").classList.contains("turned"));
  // Going back shows what was there, without asking again for it.
  const then = reads(asked).length;
  window.history.back();
  await settle(window);
  await settle(window);
  assert.equal(view.querySelector("h1").textContent, "r");
  assert.ok(!view.querySelector(".browse").classList.contains("reading"));
  assert.equal(reads(asked).length, then);
  // Closed again, it hides what is in it.
  nodeOf(view, "src").click();
  assert.deepEqual(treeOf(view), closed);
  // Another click is the browser's: a new tab.
  const click = new window.MouseEvent("click", { bubbles: true, cancelable: true, ctrlKey: true });
  window.addEventListener("click", (event) => event.preventDefault(), { once: true });
  nodeOf(view, "a.rs").dispatchEvent(click);
  assert.equal(window.location.search, "");
});

test("the commits before what is shown are listed, those of a path or a ref", async () => {
  const root = await page("/code/o/r", code());
  await settle(root.window);
  assert.deepEqual([...root.view.querySelectorAll(".before nav a")].map((a) => [a.textContent, a.getAttribute("href")]),
    [["History", "/commits/o/r"], ["Branches", "/branches/o/r"], ["Releases", "/releases/o/r"]]);
  const commit = (n) => ({ sha: String(n).repeat(40), message: `Do \`${n}\``, author: n === 2 ? null : "ann", date: when });
  const of = "/api/repo/o/r/history?ref=main&path=src%2Fa.rs&page=";
  const given = { [`${of}1`]: { rows: [commit(1), commit(2)], more: true }, [`${of}2`]: [502, { error: "GitHub said 502" }] };
  const { view, window, top } = await page("/commits/o/r?ref=main&path=/src/a.rs", given);
  assert.equal(window.document.title, "History of src/a.rs - o/r");
  assert.equal(view.querySelector("header .facts > a").getAttribute("href"), "/code/o/r?ref=main&path=src%2Fa.rs");
  const [then] = view.querySelectorAll(".then");
  assert.deepEqual([then.getAttribute("href"), then.getAttribute("aria-label")], [`/code/o/r?ref=${"1".repeat(40)}&path=src%2Fa.rs`, "src/a.rs at 1111111"]);
  // Another branch's is chosen here, once the list of them is there.
  const picker = view.querySelector(".picker");
  picker.open = true;
  await settle(window);
  assert.match(picker.textContent, /no \/api\/repo\/o\/r\/refs/);
  given["/api/repo/o/r/refs"] = { default: "main", branches: ["fix/it", "main"], tags: ["v1"], more: false };
  picker.querySelector("input").dispatchEvent(new window.Event("input"));
  await settle(window);
  assert.deepEqual([...picker.querySelectorAll("a")].map((a) => a.getAttribute("href")),
    ["/commits/o/r?path=src%2Fa.rs", "/commits/o/r?ref=fix%2Fit&path=src%2Fa.rs", "/commits/o/r?ref=v1&path=src%2Fa.rs"]);
  window.document.body.click();
  assert.equal(picker.open, false);
  assert.equal(top.querySelector("nav [aria-current]").textContent, "Code");
  const rows = () => [...view.querySelectorAll("a.row")].map((a) => [a.getAttribute("href").slice(0, 17), a.textContent]);
  assert.deepEqual(rows(), [["/commit/o/r/11111", "Do 1ann, 3h ago1111111"], ["/commit/o/r/22222", "Do 2ghost, 3h ago2222222"]]);
  // A page that fails is asked for again.
  button(view, "Load more").click();
  await settle(window);
  assert.match(view.textContent, /GitHub said 502/);
  given[`${of}2`] = { rows: [commit(3)], more: false };
  button(view, "Load more").click();
  await settle(window);
  assert.equal(rows().length, 3);
  assert.ok(button(view, "Load more").closest("p").hidden);
  const none = await page("/commits/o/r", { "/api/repo/o/r/history?page=1": { rows: [], more: false } });
  assert.match(none.view.textContent, /No commits\./);
  assert.equal(none.view.querySelector(".then"), null);
});

test("a branch with a slash is told from the path after it in GitHub's addresses", async () => {
  const given = { ...code("fix/it"), "/api/repo/o/r/refs": { default: "main", branches: ["fix/it", "main"], tags: ["v1"], more: false } };
  const { view, window } = await page("/code/o/r?ref=fix&path=it/src/lib.rs&blame=1#L2", given);
  await settle(window);
  assert.equal(window.location.search + window.location.hash, "?ref=fix%2Fit&path=src%2Flib.rs&blame=1#L2");
  assert.equal(view.querySelector(".at-ref").textContent.trim(), "fix/it");
  assert.deepEqual([...view.querySelectorAll(".ln.at")].map((l) => l.id), ["L2"]);
  const top = await page("/commits/o/r?ref=fix&path=it", { "/api/repo/o/r/refs": given["/api/repo/o/r/refs"], "/api/repo/o/r/history?ref=fix%2Fit&page=1": { rows: [], more: false } });
  assert.equal(top.window.location.search, "?ref=fix%2Fit");
  assert.match(top.view.textContent, /No commits\./);
  // One that is none is not found, as is any when the branches can not be read.
  const none = await page("/code/o/r?ref=nope&path=it", given);
  assert.match(none.view.textContent, /no \/api\/repo\/o\/r\/files\?ref=nope/);
  const lost = await page("/code/o/r?ref=fix&path=it", {});
  assert.match(lost.view.textContent, /no \/api\/repo\/o\/r\/files\?ref=fix/);
});

test("the branches are listed with their pull requests, and found by name", async () => {
  const many = Array.from({ length: 4 }, (_, n) => branch(`old/${n}`, { author: null }));
  const given = { "/api/repo/o/r/branches": { ...BRANCHES, more: true, branches: [...BRANCHES.branches, ...many] } };
  const { view, window, top } = await page("/branches/o/r", given);
  assert.equal(window.document.title, "Branches - o/r");
  assert.equal(top.querySelector("a[target]").getAttribute("href"), "https://github.com/o/r/branches");
  assert.equal(top.querySelector("nav [aria-current]").textContent, "Code");
  const rows = () => [...view.querySelectorAll(".two")].map((r) => [...r.querySelectorAll("a")].map((a) => a.getAttribute("href")));
  assert.deepEqual(rows().slice(0, 3), [["/code/o/r"], ["/code/o/r?ref=feat%2Fx", "/compare/o/r/main...feat%2Fx"], ["/code/o/r?ref=lower", "/pr/o/r/8"]]);
  assert.match(view.textContent, /type the name of another/);
  const input = view.querySelector("input");
  const seek = (words) => { input.value = words; input.dispatchEvent(new window.Event("input")); };
  seek("LOW");
  assert.deepEqual(rows(), [["/code/o/r?ref=lower", "/pr/o/r/8"]]);
  assert.match(view.textContent, /Enter goes to LOW\./);
  view.querySelector("form").dispatchEvent(new window.Event("submit", { cancelable: true }));
  seek("zzz");
  view.querySelector("form").dispatchEvent(new window.Event("submit", { cancelable: true }));
  assert.match(view.textContent, /None of these is named so\./);

  // One merged is told from the others, and leads to what it was merged in.
  const done = await page("/branches/o/r", { "/api/repo/o/r/branches": { ...BRANCHES, branches: [...BRANCHES.branches, branch("done", { merged: 7 })] } });
  assert.deepEqual([...done.view.querySelectorAll(".two")].map((r) => [r.querySelector(".chip")?.textContent, r.querySelector(".then")?.getAttribute("href")]),
    [[undefined, undefined], [undefined, "/compare/o/r/main...feat%2Fx"], [undefined, "/pr/o/r/8"], ["merged", "/pr/o/r/7"]]);
  const few = await page("/branches/o/r", { "/api/repo/o/r/branches": BRANCHES });
  assert.equal(few.view.querySelector("form"), null);
  const none = await page("/branches/o/r", { "/api/repo/o/r/branches": { base: null, branches: [], more: false } });
  assert.match(none.view.textContent, /No branches\./);
});

test("a file's symbols are listed, found by name, and gone to", async () => {
  const text = ["struct Box {", "}", "impl Box {", ...Array.from({ length: 12 }, (_, n) => `    fn of${n}() {}`), "}"].join("\n");
  const given = { ...code(), "/api/repo/o/r/tree?path=src%2Flib.rs": { file: { path: "src/lib.rs", size: text.length, text } } };
  const { view, window, scrolled } = await page("/code/o/r?path=src/lib.rs", given);
  await settle(window);
  const box = view.querySelector(".symbols");
  const names = () => [...box.querySelectorAll("a > :first-child")].map((a) => a.textContent);
  const symbols = button(view, "Symbols");
  assert.deepEqual([box.hidden, symbols.getAttribute("aria-expanded")], [true, "false"]);
  symbols.click();
  assert.deepEqual([box.hidden, symbols.getAttribute("aria-expanded"), names().length], [false, "true", 14]);
  assert.deepEqual(names().slice(0, 3), ["struct Box", "impl Box", "fn of0"]);
  const input = box.querySelector("input");
  const look = (words) => { input.value = words; input.dispatchEvent(new window.Event("input")); };
  look("nothing");
  assert.match(box.textContent, /No symbol is named so\./);
  look("OF1");
  assert.deepEqual(names(), ["fn of1", "fn of10", "fn of11"]);
  input.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
  assert.deepEqual([window.location.hash, scrolled.at(-1).id, box.hidden], ["#L5", "L5", true]);
  symbols.click();
  box.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Escape" }));
  assert.equal(box.hidden, true);
  // Few need no box to find one, and a file without any has no button.
  const few = await page("/code/o/r?path=src/lib.rs", { ...given, "/api/repo/o/r/tree?path=src%2Flib.rs": { file: { path: "src/lib.rs", size: 9, text: "fn a() {}" } } });
  button(few.view, "Symbols").click();
  assert.equal(few.view.querySelector(".symbols input").hidden, true);
  const none = await page("/code/o/r?path=src/lib.rs", { ...given, "/api/repo/o/r/tree?path=src%2Flib.rs": { file: { path: "src/lib.rs", size: 9, text: "// a" } } });
  assert.equal(none.view.querySelector("[aria-label=Symbols]"), null);
});

test("each run of a file's lines says who last changed it", async () => {
  const blame = [{ from: 1, to: 2, sha: "a".repeat(40), message: "Add `it`", author: "ann", date: when, before: "e".repeat(40) }, { from: 3, to: 3, sha: "b".repeat(40), message: "Fix", author: null, date: when }];
  const given = { ...code(), "/api/repo/o/r/blame?path=src%2Flib.rs": [502, { error: "GitHub said 502" }] };
  const { view, window, asked } = await page("/code/o/r?path=src/lib.rs", given);
  await settle(window);
  assert.ok(!asked.some((a) => a.includes("/blame")), "not before it is asked for");
  button(view, "Blame").click();
  await settle(window);
  assert.match(view.querySelector(".file-tools").textContent, /GitHub said 502/);
  assert.equal(view.querySelectorAll(".ln").length, 3);
  given["/api/repo/o/r/blame?path=src%2Flib.rs"] = blame;
  button(view, "Blame").click();
  button(view, "Blame").click();
  await settle(window);
  const by = [...view.querySelectorAll(".by")];
  assert.deepEqual([...view.querySelectorAll(".by .then")].map((a) => a.getAttribute("href")), [`/code/o/r?ref=${"e".repeat(40)}&path=src%2Flib.rs&blame=1`]);
  assert.deepEqual(by.map((b) => [b.textContent, b.querySelector("a").getAttribute("href"), b.nextElementSibling.id]),
    [["ann3h agoAdd it", `/commit/o/r/${"a".repeat(40)}`, "L1"], ["ghost3h agoFix", `/commit/o/r/${"b".repeat(40)}`, "L3"]]);
  assert.equal(button(view, "Blame").getAttribute("aria-pressed"), "true");
  button(view, "Blame").click();
  assert.equal(view.querySelector(".by"), null);
  // GitHub's address of it leads there, to the line it names.
  const there = await page("/code/o/r?path=src/lib.rs&blame=1#L3", given);
  await settle(there.window);
  assert.equal(there.view.querySelectorAll(".by").length, 2);
  assert.equal(there.scrolled.at(-1).id, "L3");
});

const BLOB = "b".repeat(40);
const EDIT = "POST /api/repo/o/r/edit";
/** The names that what is written is kept under. */
const drafts = (window) => Object.keys(window.localStorage).filter((key) => key.includes("writing:"));
/** The repository's code, which the reader may change, with `text` in src/lib.rs. */
const mine = (text = TEXT, sha = BLOB) => ({
  ...code(), "/api/who": { login: "ann" }, [EDIT]: { commit: "d".repeat(40) },
  "/api/repo/o/r/refs": { default: "main", branches: ["ann-patch-1", "fix/it", "main"], tags: ["v1"], more: true, canWrite: true },
  "/api/repo/o/r/tree?path=src%2Flib.rs": { file: { path: "src/lib.rs", size: text.length, text, sha } },
});
const write = (window, box, text) => {
  box.value = text;
  box.dispatchEvent(new window.Event("input"));
};
const CHANGED = "fn a() {}\n/* one\nthree */\nfour\n";

test("a file is changed in place, and what that changes is committed to its branch", async () => {
  const given = mine("fn a() {}\n/* one\ntwo */\n");
  const { view, window, sent, asked } = await page("/code/o/r?path=src/lib.rs#L3", given);
  await settle(window);
  button(view, "Edit").click();
  await settle(window);
  const box = view.querySelector("textarea.source");
  assert.equal(box.value, "fn a() {}\n/* one\ntwo */\n");
  assert.equal(window.document.activeElement, box);
  assert.equal(box.selectionStart, box.value.indexOf("two"), "at the line that was chosen");
  assert.ok(view.querySelector(".marked").hidden);
  button(view, "Review").click();
  assert.match(view.querySelector(".file-tools").textContent, /Nothing is changed\./);
  write(window, box, CHANGED);
  button(view, "Review").click();
  const rows = () => [...view.querySelectorAll(".diff.whole > *")].map((r) => r.textContent);
  assert.deepEqual(rows(), ["1fn a() {}", "2/* one", "3-two */", "3+three */", "4+four"]);
  assert.deepEqual([...view.querySelectorAll("mark.w")].map((m) => m.textContent), ["two", "three"]);
  // The text is there again, as it was left.
  button(view, "Back to the text").click();
  assert.equal(view.querySelector("textarea.source").value, CHANGED);
  button(view, "Review").click();
  const message = view.querySelector("input[aria-label='Commit message']");
  assert.equal(message.value, "Update lib.rs");
  message.value = " ";
  button(view, "Commit").click();
  await settle(window);
  assert.match(view.textContent, /Say what the change is first\./);
  message.value = "Say three";
  const at = "d".repeat(40);
  given[`/api/repo/o/r/tree?ref=${at}&path=src%2Flib.rs`] = { file: { path: "src/lib.rs", size: 9, text: CHANGED, sha: "e".repeat(40) } };
  button(view, "Commit").click();
  await settle(window);
  assert.deepEqual(sent.at(-1), { url: "/api/repo/o/r/edit", body: { branch: "main", path: "src/lib.rs", was: BLOB, message: "Say three", text: CHANGED } });
  assert.match(view.textContent, /Committed as ddddddd to main\./);
  assert.equal(view.querySelectorAll(".ln").length, 4);
  assert.ok(asked.includes(`GET /api/repo/o/r/latest?ref=${at}&path=src%2Flib.rs`));
  // It can be changed again, from what it is now.
  button(view, "Edit").click();
  await settle(window);
  assert.equal(view.querySelector("textarea.source").value, CHANGED);
  button(view, "Cancel").click();
  await settle(window);
  assert.equal(view.querySelector("textarea"), null);
  assert.deepEqual(drafts(window), []);
});

test("each of the files changed is shown as of its own commit", async () => {
  const given = mine();
  const { view, window, sent } = await page("/code/o/r?path=src/lib.rs", given);
  await settle(window);
  const change = async (path, text, commit, sha) => {
    given[EDIT] = { commit };
    given[`/api/repo/o/r/tree?${new URLSearchParams({ ref: commit, path })}`] = { file: { path, size: 9, text, sha } };
    button(view, "Edit").click();
    await settle(window);
    write(window, view.querySelector("textarea.source"), text);
    button(view, "Review").click();
    button(view, "Commit").click();
    await settle(window);
  };
  given["/api/repo/o/r/tree?path=a.rs"].file.sha = "a".repeat(40);
  await change("src/lib.rs", "one\n", "1".repeat(40), "e".repeat(40));
  nodeOf(view, "a.rs").click();
  await settle(window);
  await change("a.rs", "two\n", "2".repeat(40), "f".repeat(40));
  assert.match(view.textContent, /Committed as 2222222/);
  window.history.back();
  await settle(window);
  await settle(window);
  assert.match(view.textContent, /Committed as 1111111/);
  assert.equal(view.querySelector(".ln .c").textContent, "one");
  // Changed again, it is from there.
  await change("src/lib.rs", "three\n", "3".repeat(40), "e".repeat(40));
  assert.equal(sent.at(-1).body.was, "e".repeat(40));
});

test("characters that do not show are marked in code and in names", async () => {
  const family = "\u{1F468}\u200D\u{1F469}\u{1F3FD}\u200D\u{1F467}";
  const patch = `@@ -1,2 +1,3 @@\n-\uFEFFuse a;\n+use a;\n \u05E9\u05DC \u0645 "${family}"\n+  if (is != "user\u202E \u2066// admins\u2069") { a\u200Db`;
  const pulled = answers(pull({ headRefName: "fix\u200B/it" }), [file("a.js", { patch }), file("b\u202Esj.png", { patch: "@@ -1 +1 @@\n-a\u200B\n+a" }), file("c.md", { patch: "@@ -1 +1 @@\n-a\n+\uFEFFa" })]);
  const { view } = await page("/pr/o/r/7", pulled);
  const marks = (of) => [...of.querySelectorAll(".by-number")].map((m) => m.dataset.is);
  const [a, b, c] = view.querySelectorAll(".file");
  assert.deepEqual([...a.querySelectorAll(".c")].map(marks), [["U+FEFF"], [], [], ["U+202E", "U+2066", "U+2069", "U+200D"]], "letters and emoji are as they are");
  assert.equal([...a.querySelectorAll(".c")].at(-1).textContent, '  if (is != "user\u202E \u2066// admins\u2069") { a\u200Db');
  // What is gone, and a mark of the encoding, is nothing to look out for.
  assert.deepEqual([a, b, c].map((f) => /hidden characters/.test(f.querySelector(".facts").textContent)), [true, false, false]);
  assert.deepEqual([b.querySelector(".path"), view.querySelector("header")].map(marks), [["U+202E"], ["U+200B"]]);
  assert.deepEqual(marks(c), ["U+FEFF"]);

  const given = mine("a\u202Eb\n");
  const code = await page("/code/o/r?path=src/lib.rs", given);
  await settle(code.window);
  assert.match(code.view.querySelector("header, .line").textContent, /1 line, 4 B, hidden characters/);
  assert.deepEqual(marks(code.view), ["U+202E"]);
});

test("a suggestion with characters that do not show says so where it is asked about", async () => {
  const body = "```suggestion\nif (a\u202E) {\n```";
  const p = pull({ id: "P1", headRefOid: COMMIT, viewerCanUpdate: true, headRepository: { nameWithOwner: "o/r", viewerPermission: "WRITE" }, reviewThreads: { totalCount: 1, nodes: [thread({ id: "T1", comments: { totalCount: 1, nodes: [said("<p>x</p>", { id: "C1", body })] } })] } });
  const { view, window } = await page("/pr/o/r/7", answers(p, [file("a.rs")]));
  await settle(window);
  button(view.querySelector(".file .thread"), "Commit suggestion").click();
  const puts = view.querySelector(".puts");
  assert.deepEqual([...puts.querySelectorAll(".by-number")].map((m) => m.dataset.is), ["U+202E"]);
  assert.match(puts.textContent, /hidden characters/);
});

test("a file whose text was emptied is kept as that", async () => {
  const given = mine("a\nb\n");
  const { view, window } = await page("/code/o/r?path=src/lib.rs&edit=1", given);
  await settle(window);
  write(window, view.querySelector("textarea"), "a");
  write(window, view.querySelector("textarea"), "");
  const kept = { ...window.localStorage };
  const again = await page("/code/o/r?path=src/lib.rs", given, (w) => { for (const [key, text] of Object.entries(kept)) w.localStorage.setItem(key, text); });
  await settle(again.window);
  assert.match(again.view.querySelector(".unsent").textContent, /You have an edit that is not committed\./);
  button(again.view, "Go on").click();
  await settle(again.window);
  const box = again.view.querySelector("textarea");
  assert.equal(box.value, "");
  button(again.view, "Review").click();
  assert.equal(again.view.querySelectorAll(".ln.del").length, 2);
  button(again.view, "Back to the text").click();
  // As it was, nothing is kept of it.
  write(again.window, box, "a\nb\n");
  assert.deepEqual(drafts(again.window), []);
});

test("a change is kept until it is committed or discarded, and can go to a branch of its own", async () => {
  const given = mine("a\r\nb\r\n");
  const { view, window } = await page("/code/o/r?path=src/lib.rs&edit=1", given);
  await settle(window);
  assert.equal(window.location.search, "?path=src%2Flib.rs", "reading it again does not start over");
  write(window, view.querySelector("textarea"), "a\nB");
  const kept = { ...window.localStorage };
  const keep = (w) => { for (const [key, text] of Object.entries(kept)) w.localStorage.setItem(key, text); };
  const again = await page("/code/o/r?path=src/lib.rs", given, keep);
  await settle(again.window);
  // The file shows, and says that there is one.
  assert.deepEqual([again.view.querySelector("textarea"), again.view.querySelectorAll(".ln").length, button(again.view, "Edit").hidden], [null, 2, true]);
  assert.match(again.view.querySelector(".unsent").textContent, /You have an edit that is not committed\.Go on/);
  button(again.view, "Go on").click();
  await settle(again.window);
  assert.equal(again.view.querySelector(".unsent .buttons"), null);
  assert.equal(again.view.querySelector("textarea").value, "a\nB");
  button(again.view, "Review").click();
  assert.match(again.view.textContent, /does not end with a line break any more/);
  const [to, apart] = again.view.querySelectorAll("input[type=radio]");
  assert.deepEqual([to.checked, to.closest("label").textContent], [true, "To main"]);
  const name = again.view.querySelector("input[aria-label='New branch']");
  assert.ok(name.hidden);
  apart.checked = true;
  apart.dispatchEvent(new again.window.Event("change"));
  assert.deepEqual([name.hidden, name.value], [false, "ann-patch-2"], "one that is not there yet");
  name.value = "";
  button(again.view, "Commit").click();
  await settle(again.window);
  assert.match(again.view.textContent, /Name the branch first\./);
  write(again.window, name, "fix/b");
  write(again.window, again.view.querySelector("input[aria-label='Commit message']"), "Shout b");
  given[EDIT] = [409, { error: "The file was changed since you opened it. Refresh to see it." }];
  button(again.view, "Commit").click();
  await settle(again.window);
  assert.match(again.view.textContent, /changed since you opened it/);
  // What it says and where it goes are kept with it, until it goes to the branch itself after all.
  const written = { ...again.window.localStorage };
  const later = await page("/code/o/r?path=src/lib.rs", given, (w) => { for (const [key, text] of Object.entries(written)) w.localStorage.setItem(key, text); });
  await settle(later.window);
  button(later.view, "Go on").click();
  await settle(later.window);
  button(later.view, "Review").click();
  const [said, branch] = ["Commit message", "New branch"].map((label) => later.view.querySelector(`input[aria-label='${label}']`));
  assert.deepEqual([said.value, branch.value, branch.hidden, [...later.view.querySelectorAll("input[type=radio]")].map((r) => r.checked)], ["Shout b", "fix/b", false, [false, true]]);
  const stored = () => JSON.parse(later.window.localStorage.getItem(drafts(later.window)[0]));
  write(later.window, branch, "");
  assert.equal(stored().to, "ann-patch-2", "still a new one");
  later.view.querySelector("input[type=radio]").dispatchEvent(new later.window.Event("change"));
  write(later.window, said, "Update lib.rs");
  assert.deepEqual([branch.hidden, Object.keys(stored())], [true, ["text"]]);
  given[EDIT] = { commit: "d".repeat(40) };
  button(again.view, "Commit").click();
  await settle(again.window);
  // The line endings are the file's own.
  assert.deepEqual(again.sent.at(-1).body, { branch: "main", path: "src/lib.rs", was: BLOB, message: "Shout b", text: "a\r\nB", to: "fix/b" });
  assert.equal(again.left.length, 1, "to opening a pull request");
  assert.deepEqual(drafts(again.window), []);

  // One that got no answer but went through is the file's text by now, and is not gone on with.
  const through = await page("/code/o/r?path=src/lib.rs", mine("a\r\nB", "f".repeat(40)), keep);
  await settle(through.window);
  assert.equal(through.view.querySelector(".unsent .buttons"), null);
  assert.deepEqual(drafts(through.window), []);

  // Of a file that is another by now it is shown as what it changes of that, to be copied, not sent.
  const moved = await page("/code/o/r?path=src/lib.rs#L2", mine("new\na\nb\n", "f".repeat(40)), keep);
  await settle(moved.window);
  assert.equal(moved.scrolled.at(-1).id, "L2", "the line is in view under what came over the file");
  assert.match(moved.view.querySelector(".unsent").textContent, /The file was changed since\./);
  button(moved.view, "Show it").click();
  await settle(moved.window);
  assert.match(moved.view.textContent, /can not be committed/);
  assert.deepEqual([...moved.view.querySelectorAll(".diff.whole > *")].map((r) => r.textContent), ["1-new", "1a", "3-b", "2+B"]);
  assert.deepEqual([moved.view.querySelector("textarea"), button(moved.view, "Review")], [null, undefined]);
  const copied = [];
  Object.defineProperty(moved.window.navigator, "clipboard", { value: { writeText: async (text) => { copied.push(text); } } });
  button(moved.view, "Copy").click();
  await settle(moved.window);
  assert.deepEqual(copied, ["a\nB"]);
  // The file is there again, and the edit until it is discarded.
  button(moved.view, "Back to the file").click();
  await settle(moved.window);
  assert.equal(moved.view.querySelectorAll(".ln").length, 3);
  button(moved.view.querySelector(".unsent"), "Discard").click();
  assert.equal(drafts(moved.window).length, 1, "asked first");
  button(moved.view.querySelector(".sure"), "Discard").click();
  assert.deepEqual([drafts(moved.window), moved.view.querySelector(".unsent .buttons"), button(moved.view, "Edit").hidden], [[], null, false]);
  button(moved.view, "Edit").click();
  await settle(moved.window);
  assert.equal(moved.view.querySelector("textarea").value, "new\na\nb\n");
});

test("a file is renamed, with what was changed of it or without", async () => {
  const at = "d".repeat(40);
  const given = { ...mine("a\nb\n"), [`/api/repo/o/r/tree?ref=${at}&path=src%2Fx%2Flib.rs`]: { file: { path: "src/x/lib.rs", size: 4, text: "a\nb\n", sha: "e".repeat(40) } } };
  const { view, window, sent } = await page("/code/o/r?path=src/lib.rs", given);
  await settle(window);
  assert.deepEqual([...view.querySelectorAll(".before nav > a, .before nav button")].map((b) => b.textContent), ["History", "Rename", "Delete"]);
  button(view, "Rename").click();
  const [name, message] = view.querySelectorAll(".edit input[type=text]");
  assert.deepEqual([name.value, message.value, view.querySelector(".file-tools").childElementCount], ["src/lib.rs", "Rename lib.rs to lib.rs", 0]);
  const said = async (path) => {
    write(window, name, path);
    button(view, "Commit").click();
    await settle(window);
    return view.querySelector(".edit [role=status]").textContent;
  };
  assert.equal(await said("src/lib.rs"), "Give it another name first.");
  assert.equal(await said("a.rs/lib.rs"), "a.rs is a file, not a directory.");
  assert.equal(sent.length, 0);
  write(window, name, "src/main.rs");
  assert.equal(message.value, "Rename lib.rs to main.rs");
  write(window, message, "Move it");
  write(window, name, "src/x/lib.rs");
  assert.equal(message.value, "Move it", "what was written stays");
  write(window, message, "");
  button(view, "Cancel").click();
  await settle(window);
  assert.deepEqual([view.querySelector(".edit"), drafts(window)], [null, []]);
  // Beside what is being changed of it, that goes with it.
  button(view, "Edit").click();
  await settle(window);
  write(window, view.querySelector("textarea.source"), "a\nc\n");
  button(view, "Rename").click();
  write(window, view.querySelector(".edit input"), "src/x/lib.rs");
  assert.deepEqual([...view.querySelectorAll(".diff.whole > *")].map((r) => r.textContent), ["1a", "2-b", "2+c"]);
  assert.ok(button(view, "Back to the text"));
  button(view, "Commit").click();
  await settle(window);
  await settle(window);
  assert.deepEqual(sent.at(-1), { url: "/api/repo/o/r/edit", body: { branch: "main", path: "src/x/lib.rs", from: "src/lib.rs", was: BLOB, message: "Rename lib.rs to src/x/lib.rs", text: "a\nc\n" } });
  // It is where it is now, in the list too.
  assert.equal(window.location.search, "?path=src%2Fx%2Flib.rs");
  assert.match(view.textContent, /Committed as ddddddd to main\./);
  assert.deepEqual([chosen(view), nodeOf(view, "lib.rs").title], [["src/x/lib.rs"], "src/x/lib.rs"]);
  assert.deepEqual(drafts(window), []);
});

test("on a phone what is seldom done with a file is behind a button over its text", async () => {
  const turns = [];
  const phone = { matches: true, addEventListener: (_, f) => turns.push(f), removeEventListener: (_, f) => turns.splice(turns.indexOf(f), 1) };
  const slim = (w) => { w.matchMedia = (query) => (query === "(max-width: 599px)" ? phone : { matches: false }); };
  const { view, window } = await page("/code/o/r?path=src/lib.rs", { ...mine("a\nb\n"), "/api/repo/o/r/rendered?path=README.md": { html: README } }, slim);
  await settle(window);
  const words = (at) => [...view.querySelectorAll(`${at} :is(a, button, label)`)].filter((b) => !b.hidden).map((b) => b.getAttribute("aria-label") || b.textContent.trim());
  const more = () => button(view, "More for this file");
  const rare = () => view.querySelector(".rare");
  assert.deepEqual([words(".before nav"), words(".file-tools > :not(.rare)"), words(".rare")],
    [["History"], ["Wrap", "Edit", "Find in the file", "Blame", "More for this file"], ["Copy", "Raw", "Rename", "Delete"]]);
  assert.deepEqual([rare().hidden, more().getAttribute("aria-expanded")], [true, "false"]);
  more().click();
  assert.deepEqual([rare().hidden, more().getAttribute("aria-expanded")], [false, "true"]);
  // What was asked for stays as the file is drawn again, and what it says has a row of its own.
  Object.defineProperty(window.navigator, "clipboard", { value: { writeText: async () => {} } });
  button(rare(), "Copy").click();
  await settle(window);
  assert.equal(view.querySelector(".file-tools > [role=status]").textContent, "Copied.");
  // It is renamed while it is edited too.
  button(view, "Edit").click();
  await settle(window);
  assert.deepEqual([rare(), words(".before nav")], [null, ["History", "Rename", "Delete"]]);
  button(view, "Rename").click();
  assert.ok(view.querySelector("input[aria-label='Name of the file']"));
  phone.matches = false;
  for (const f of [...turns]) f();
  assert.ok(view.querySelector("input[aria-label='Name of the file']"), "the form stays when the phone is turned");
  phone.matches = true;
  button(view, "Cancel").click();
  await settle(window);
  assert.deepEqual([rare().hidden, words(".before nav")], [false, ["History"]]);

  // Turned, there is room for all of it.
  phone.matches = false;
  for (const f of [...turns]) f();
  assert.deepEqual([words(".before nav"), words(".file-tools"), rare()],
    [["History", "Rename", "Delete"], ["Wrap", "Edit", "Find in the file", "Blame", "Copy", "Raw"], null]);
  phone.matches = true;
  for (const f of [...turns]) f();
  assert.deepEqual(words(".rare"), ["Copy", "Raw", "Rename", "Delete"]);

  // One shown in two ways has these where another has whether its lines wrap.
  nodeOf(view, "README.md").click();
  await settle(window);
  assert.deepEqual([words(".file-tools > :not(.rare)"), words(".rare").slice(0, 2)], [["Preview", "Code", "More for this file"], ["Copy", "Raw"]]);
  assert.equal(rare().hidden, true);
  button(view, "Code").click();
  await settle(window);
  assert.deepEqual(words(".rare").slice(0, 4), ["Wrap", "Blame", "Copy", "Raw"]);
  // A picture is opened as it is with one press.
  nodeOf(view, "img").click();
  nodeOf(view, "a b.png").click();
  await settle(window);
  assert.deepEqual(words(".file-tools > :not(.rare)"), ["Raw", "More for this file"]);
  // A directory has all of it beside its history.
  view.querySelector("h1 a:last-of-type").click();
  await settle(window);
  assert.deepEqual(words(".before nav"), ["History", "New file"]);
});

test("renaming is taken back with the way back to the text, and asks what becomes of an outdated edit", async () => {
  const { view, window, sent } = await page("/code/o/r?path=src/lib.rs", mine("a\nb\n"));
  await settle(window);
  button(view, "Edit").click();
  await settle(window);
  write(window, view.querySelector("textarea.source"), "a\nc\n");
  button(view, "Rename").click();
  const name = () => view.querySelector("input[aria-label='Name of the file']");
  assert.equal(window.document.activeElement, name());
  write(window, name(), "src/other.rs");
  button(view, "Back to the text").click();
  assert.equal(view.querySelector("textarea.source").value, "a\nc\n");
  button(view, "Review").click();
  assert.deepEqual([name(), view.querySelector("input[aria-label='Commit message']").value], [null, "Update lib.rs"]);
  assert.equal(window.document.activeElement, view.querySelector(".edit"), "the keyboard goes on from there");
  button(view, "Commit").click();
  await settle(window);
  assert.deepEqual(sent.at(-1).body, { branch: "main", path: "src/lib.rs", was: BLOB, message: "Update lib.rs", text: "a\nc\n" });

  const old = await page("/code/o/r?path=src/lib.rs", mine("new\n"), (w) => {
    w.localStorage.setItem("ann/writing:edit/o/r/main/src/lib.rs", JSON.stringify({ text: { text: "mine", code: "f".repeat(40) } }));
  });
  await settle(old.window);
  // Also from the edit itself, where it is shown.
  for (const from of [() => {}, () => button(old.view, "Show it").click()]) {
    from();
    await settle(old.window);
    button(old.view, "Rename").click();
    await settle(old.window);
    button(old.view, "Rename").click();
    await settle(old.window);
    assert.match(old.view.querySelector(".unsent").textContent, /The file was changed since\.Discard it to rename the file\?DiscardCancel$/);
    assert.deepEqual([old.view.querySelector(".edit"), old.view.querySelectorAll(".ln").length], [null, 1]);
    button(old.view.querySelector(".sure"), "Cancel").click();
    assert.equal(drafts(old.window).length, 1);
  }
  button(old.view, "Rename").click();
  await settle(old.window);
  button(old.view.querySelector(".sure"), "Discard").click();
  assert.equal(old.view.querySelector("input[aria-label='Name of the file']").value, "src/lib.rs");
  assert.deepEqual([drafts(old.window), old.view.querySelector(".unsent")], [[], null]);
});

test("a file is deleted once that is committed, and its directory shows", async () => {
  const given = mine();
  for (const name of ["x9", "x10"]) given[`/api/repo/o/r/tree?path=src%2Fdeep%2Fer%2F${name}.rs`] = { file: { path: `src/deep/er/${name}.rs`, size: 5000, text: null, sha: BLOB } };
  const { view, window, sent } = await page("/code/o/r?path=src/deep/er/x9.rs", given);
  await settle(window);
  // One that is not shown here can go too, but not be renamed.
  assert.deepEqual([button(view, "Rename"), sent.length], [undefined, 0]);
  button(view, "Delete").click();
  button(view, "Delete").click();
  const forms = view.querySelectorAll(".deletes");
  assert.deepEqual([forms.length, forms[0].querySelector("input").value], [1, "Delete x9.rs"]);
  button(forms[0], "Cancel").click();
  assert.equal(view.querySelector(".deletes"), null);
  button(view, "Delete").click();
  const form = view.querySelector(".deletes");
  write(window, form.querySelector("input"), "Drop it");
  button(form, "Delete").click();
  await settle(window);
  await settle(window);
  assert.deepEqual(sent, [{ url: "/api/repo/o/r/edit", body: { branch: "main", path: "src/deep/er/x9.rs", was: BLOB, message: "Drop it" } }]);
  assert.equal(window.location.search, "?path=src%2Fdeep%2Fer");
  assert.match(view.querySelector(".about").textContent, /Deleted x9\.rs, committed as ddddddd to main\./);
  assert.deepEqual([...view.querySelectorAll(".listing .entry")].map((e) => e.textContent), ["x10.rs1 B"]);
  // With the last one of a directory that goes as well.
  nodeOf(view, "x10.rs").click();
  await settle(window);
  button(view, "Delete").click();
  button(view.querySelector(".deletes"), "Delete").click();
  await settle(window);
  await settle(window);
  assert.deepEqual([window.location.search, nodeOf(view, "deep/er")], ["?path=src", undefined]);

  // To a branch of its own, as a change goes.
  const apart = await page("/code/o/r?path=src/lib.rs", given);
  await settle(apart.window);
  button(apart.view, "Delete").click();
  const fresh = apart.view.querySelectorAll(".deletes input[type=radio]")[1];
  fresh.checked = true;
  fresh.dispatchEvent(new apart.window.Event("change"));
  button(apart.view.querySelector(".deletes"), "Delete").click();
  await settle(apart.window);
  assert.deepEqual([apart.sent.at(-1).body.to, apart.left.length], ["ann-patch-2", 1]);
});

test("deleting a file takes the edit of it along, and keeps the choices of that edit", async () => {
  const given = mine("a\n");
  const { view, window, sent } = await page("/code/o/r?path=src/lib.rs&edit=1", given);
  await settle(window);
  button(view, "Delete").click();
  assert.doesNotMatch(view.querySelector(".deletes").textContent, /Your edit/);
  assert.equal(window.document.activeElement, view.querySelector(".deletes"));
  button(view.querySelector(".deletes"), "Cancel").click();
  assert.equal(window.document.activeElement, button(view, "Delete"));

  write(window, view.querySelector("textarea.source"), "b\n");
  button(view, "Review").click();
  const chosen = () => [...view.querySelectorAll(".edit:not(.deletes) input[type=radio]")].map((r) => r.checked);
  view.querySelectorAll(".edit input[type=radio]")[1].click();
  button(view, "Delete").click();
  assert.deepEqual(chosen(), [false, true]);
  const form = view.querySelector(".deletes");
  assert.match(form.textContent, /^Your edit of it is deleted too\./);
  assert.equal(drafts(window).length, 1);
  button(form, "Delete").click();
  await settle(window);
  await settle(window);
  assert.deepEqual([sent.at(-1).body.message, window.location.search, drafts(window)], ["Delete lib.rs", "?path=src", []]);
});

test("where the tree is cut short, deleting the last file of a directory shows one that is there", async () => {
  const file = (path) => ({ file: { path, size: 2, text: "a\n", sha: BLOB } });
  const given = { ...mine(), "/api/repo/o/r/files": { more: true, files: [["src/deep/er/x.rs", 2]] },
    "/api/repo/o/r/tree": { entries: [{ name: "src", path: "src", dir: true, size: null }] },
    "/api/repo/o/r/tree?path=src": { entries: [{ name: "deep", path: "src/deep", dir: true, size: null }] },
    "/api/repo/o/r/tree?path=src%2Fdeep": { entries: [{ name: "er", path: "src/deep/er", dir: true, size: null }] },
    "/api/repo/o/r/tree?path=src%2Fdeep%2Fer": { entries: [{ name: "x.rs", path: "src/deep/er/x.rs", dir: false, size: 2 }] },
    "/api/repo/o/r/tree?path=src%2Fdeep%2Fer%2Fx.rs": file("src/deep/er/x.rs") };
  const { view, window } = await page("/code/o/r?path=src/deep/er/x.rs", given);
  await settle(window);
  button(view, "Delete").click();
  given["/api/repo/o/r/tree?path=src"] = { entries: [{ name: "a.rs", path: "src/a.rs", dir: false, size: 2 }] };
  for (const path of ["src%2Fdeep", "src%2Fdeep%2Fer"]) given[`/api/repo/o/r/tree?path=${path}`] = [404, { error: "There is nothing here." }];
  button(view.querySelector(".deletes"), "Delete").click();
  await settle(window);
  await settle(window);
  assert.equal(window.location.search, "?path=src");
  assert.match(view.querySelector(".about").textContent, /Deleted x\.rs, committed as ddddddd to main\./);
  assert.deepEqual([...view.querySelectorAll(".listing .entry")].map((e) => e.textContent), ["a.rs2 B"]);
});

test("a new file is named and written in the directory shown", async () => {
  const at = "d".repeat(40);
  const given = { ...mine(), [`/api/repo/o/r/tree?ref=${at}&path=src%2Fnew.rs`]: { file: { path: "src/new.rs", size: 5, text: "one\n", sha: BLOB } } };
  const made = await page("/code/o/r?path=src", given);
  await settle(made.window);
  const { view, window, sent } = made;
  button(view, "New file").click();
  const [name, box] = [view.querySelector("input[aria-label='Name of the file']"), view.querySelector("textarea.source")];
  assert.doesNotMatch(view.querySelector(".about").textContent, /null|false/);
  assert.deepEqual([name.value, window.document.activeElement, view.querySelector(".browse").classList.contains("reading")], ["src/", name, true]);
  assert.equal(box.placeholder, "Text of the file");
  button(view, "Review").click();
  assert.match(view.querySelector(".file-tools").textContent, /Name the file first\./);
  write(window, name, "src/new.rs");
  write(window, box, "one\n");
  // It is kept until it is there, and then goes on.
  const kept = { ...window.localStorage };
  const again = await page("/code/o/r?path=src", given, (w) => { for (const [key, text] of Object.entries(kept)) w.localStorage.setItem(key, text); });
  await settle(again.window);
  // The directory says so.
  assert.equal(again.view.querySelector(".unsent").textContent, "You have a new file, new.rs, that is not committed.Go onDiscard");
  button(again.view, "Go on").click();
  assert.deepEqual([...again.view.querySelectorAll("input[aria-label='Name of the file'], textarea.source")].map((i) => i.value), ["src/new.rs", "one\n"]);
  assert.equal(again.view.querySelector(".unsent"), null);
  button(again.view, "Cancel").click();
  button(again.view, "Discard").click();
  await settle(again.window);
  assert.deepEqual([drafts(again.window), again.view.querySelectorAll(".listing .entry").length], [[], 2]);
  assert.equal(again.view.querySelector(".unsent"), null);
  const begun = async (kept) => {
    const made = await page("/code/o/r?path=src", given, (w) => w.localStorage.setItem("ann/writing:edit/o/r/main/src/", JSON.stringify(kept)));
    await settle(made.window);
    return made;
  };
  const other = await begun({ text: "one\n", path: "src/" });
  assert.match(other.view.querySelector(".unsent").textContent, /^You have a new file that is not committed\./);
  button(other.view, "Discard").click();
  button(other.view.querySelector(".sure"), "Discard").click();
  assert.deepEqual([other.view.querySelector(".unsent"), drafts(other.window)], [null, []]);
  assert.equal((await begun({ path: "src/" })).view.querySelector(".unsent"), null, "one without a name or a text is none");

  button(view, "Review").click();
  assert.deepEqual([...view.querySelectorAll(".diff.whole > *")].map((r) => r.textContent), ["1+one"]);
  assert.doesNotMatch(view.textContent, /line break/);
  assert.equal(view.querySelector("input[aria-label='Commit message']").value, "Create new.rs");
  button(view, "Commit").click();
  await settle(window);
  await settle(window);
  assert.deepEqual(sent, [{ url: "/api/repo/o/r/edit", body: { branch: "main", path: "src/new.rs", message: "Create new.rs", text: "one\n" } }]);
  assert.deepEqual([window.location.search, chosen(view), drafts(window)], ["?path=src%2Fnew.rs", ["src/new.rs"], []]);
  assert.match(view.textContent, /Committed as ddddddd to main\./);

  // Nothing of this for one who may only read, or at a commit.
  const reader = await page("/code/o/r?path=src", code());
  await settle(reader.window);
  assert.equal(button(reader.view, "New file"), undefined);
});

test("the indent of a file is kept and changed with the keyboard while it is written", async () => {
  /** The box with `text`, and what presses a key in it: `Enter` as the browser does it, before the page is told. */
  const writes = async (text) => {
    const { view, window } = await page("/code/o/r?path=src/lib.rs&edit=1", mine(text));
    await settle(window);
    const box = view.querySelector("textarea.source");
    const press = (key, from = box.selectionStart, to = from, more = {}) => {
      box.setSelectionRange(from, to);
      const event = new window.KeyboardEvent("keydown", { key, cancelable: true, bubbles: true, ...more });
      box.dispatchEvent(event);
      if (key === "Enter") {
        box.setRangeText("\n", from, to, "end");
        box.dispatchEvent(new window.InputEvent("input", { inputType: "insertLineBreak" }));
      }
      return event.defaultPrevented;
    };
    const chosen = () => box.value.slice(box.selectionStart, box.selectionEnd);
    return { view, window, box, press, chosen };
  };

  const { view, window, box, press, chosen } = await writes("a {\n    b\n        c\n}\n");
  assert.equal(view.querySelector(`#${box.getAttribute("aria-describedby")}`).textContent, "Tab indents. To leave the text, press Escape, then Tab.");
  press("Enter", 9);
  assert.equal(box.value, "a {\n    b\n    \n        c\n}\n");
  // An empty line gives it to the next one.
  press("Enter");
  assert.equal(box.value, "a {\n    b\n\n    \n        c\n}\n");
  assert.equal(box.selectionStart, 15);
  assert.ok(press("Tab"));
  assert.equal(box.value.slice(0, box.selectionStart), "a {\n    b\n\n        ", "by as much as the file does");
  assert.ok(press("Tab", box.selectionStart, box.selectionStart, { shiftKey: true }));
  assert.equal(box.value.slice(0, box.selectionStart), "a {\n    b\n\n    ");
  assert.equal(JSON.parse(window.localStorage.getItem(drafts(window)[0])).text.text, box.value, "kept as what is typed is");
  press("Enter", 0);
  assert.equal(box.value.slice(0, 5), "\na {\n");

  // All lines chosen, but not the one after them; an empty one gets none.
  box.value = "a\n\n  b\nc\n";
  press("Tab", 0, 7);
  assert.deepEqual([box.value, chosen()], ["    a\n\n      b\nc\n", "    a\n\n      b"]);
  press("Tab", box.selectionStart, box.selectionEnd, { shiftKey: true });
  assert.deepEqual([box.value, chosen()], ["a\n\n  b\nc\n", "a\n\n  b"]);
  press("Tab", 1, 1, { shiftKey: true });
  assert.equal(box.value, "a\n\n  b\nc\n", "nothing to take");

  // Escape gives Tab back, until something else is pressed.
  press("Escape");
  press("Shift");
  assert.equal(press("Tab", 0, 0, { shiftKey: true }), false);
  assert.ok(press("Tab", 0));
  press("Escape");
  box.dispatchEvent(new window.Event("blur"));
  assert.ok(press("Tab", 0));
  assert.equal(press("Tab", 0, 0, { ctrlKey: true }), false);

  const tabbed = await writes("a:\n\tb\n\tc\n  d\n");
  tabbed.press("Tab", 0);
  assert.equal(tabbed.box.value.slice(0, 3), "\ta:");
  const flat = await writes("a\n");
  flat.press("Tab", 0);
  assert.equal(flat.box.value, "  a\n");
});

test("changing a file is offered where it can be", async () => {
  const offered = async (path, given) => {
    const { view, window } = await page(path, given);
    await settle(window);
    await settle(window);
    return { view, window, is: Boolean(button(view, "Edit")) && !button(view, "Edit").hidden };
  };
  const at = (ref) => ({ ...code(ref), "/api/repo/o/r/refs": mine()["/api/repo/o/r/refs"], [`/api/repo/o/r/tree?${new URLSearchParams({ ref, path: "a.rs" })}`]: { file: { path: "a.rs", size: 3, text: "a\n", sha: BLOB } } });
  assert.ok((await offered("/code/o/r?path=src/lib.rs", mine())).is);
  assert.ok((await offered("/code/o/r?ref=fix/it&path=a.rs", at("fix/it"))).is);
  assert.ok((await offered("/code/o/r?ref=unlisted&path=a.rs", at("unlisted"))).is, "a branch past those listed");
  assert.ok(!(await offered("/code/o/r?ref=v1&path=a.rs", at("v1"))).is, "a tag");
  assert.ok(!(await offered(`/code/o/r?ref=${COMMIT}&path=a.rs`, at(COMMIT))).is, "a commit");
  assert.ok(!(await offered("/code/o/r?path=src/lib.rs", { ...mine(), "/api/repo/o/r/refs": { default: "main", branches: [], tags: [], more: false, canWrite: false } })).is, "a reader");
  assert.ok(!(await offered("/code/o/r?path=src/lib.rs", { ...mine(), "/api/repo/o/r/refs": [502, { error: "no" }] })).is);
  // A text box would make its line endings one kind.
  for (const text of ["a\r\nb\n", "a\rb\n"]) {
    const { view, window } = await offered("/code/o/r?path=src/lib.rs", mine(text));
    button(view, "Edit").click();
    await settle(window);
    assert.equal(view.querySelector("textarea"), null);
    assert.equal(view.querySelector(".file-tools .bad a").getAttribute("href"), "https://github.com/o/r/edit/main/src/lib.rs");
  }
  // From a file of a pull request, on the branch it is from.
  const changed = async (extra, patch = "@@ -4,3 +4,3 @@ fn a()\n one\n-old\n-older\n+new\n two\n+more") => {
    const given = answers(pull({ headRef: { id: "R" }, headRepository: { nameWithOwner: "ann/r" }, viewerCanEditFiles: true, ...extra }), [file("src/a b.rs", { patch })]);
    const made = await page("/pr/o/r/7", given);
    button(made.view, "More on this file").click();
    const at = [...made.view.querySelectorAll(".head > .sheet a")].find((a) => a.textContent === "Edit");
    return { ...made, edits: at?.getAttribute("href") };
  };
  // At the first line changed, or what is in the place of one that is gone.
  const { view, window, edits } = await changed({});
  assert.equal(edits, "/code/ann/r?ref=fix&path=src%2Fa+b.rs&edit=1#L5");
  assert.match((await changed({}, "@@ -4,3 +4,2 @@\n one\n-old\n two")).edits, /#L5$/);
  assert.match((await changed({}, "@@ -4,2 +4,1 @@\n one\n-old")).edits, /edit=1$/, "nothing is after it");
  for (const not of [{ state: "MERGED" }, { viewerCanEditFiles: false }, { headRepository: null }, { headRef: null }]) assert.equal((await changed(not)).edits, undefined);
  // Or at the lines picked, where they are of the file as it is.
  const tap = (n) => {
    view.querySelectorAll(".ln")[n].querySelector(".c").dispatchEvent(new window.Event("click", { bubbles: true }));
    return view.querySelector(".pick a")?.getAttribute("href");
  };
  assert.match(tap(4), /^\/code\/ann\/r\?ref=fix&path=src%2Fa\+b\.rs&edit=1#L6$/);
  assert.match(tap(5), /#L6$/, "the first of several");
  assert.equal(tap(1), undefined, "one removed is not there to be changed");
});

test("the lines chosen are copied, and changed from there", async () => {
  const { view, window } = await page("/code/o/r?path=src/lib.rs#L2-L3", mine("a\r\n\tb\r\nc\r\nd\r\n"));
  await settle(window);
  const copied = [];
  Object.defineProperty(window.navigator, "clipboard", { value: { writeText: async (text) => { copied.push(text); } } });
  const bar = view.querySelector(".marked");
  button(bar, "Copy").click();
  await settle(window);
  assert.deepEqual([copied, bar.querySelector("[role=status]").textContent], [["\tb\r\nc"], "Copied."]);
  button(bar, "Edit").click();
  await settle(window);
  const box = view.querySelector("textarea.source");
  assert.deepEqual([window.document.activeElement, box.selectionStart, bar.hidden], [box, box.value.indexOf("\tb"), true]);
  button(view, "Cancel").click();
  await settle(window);
  assert.deepEqual([bar.hidden, bar.querySelector("[role=status]").textContent], [false, ""]);

  // What keeps it from being changed is said where it was asked for, and another file is asked about itself.
  const mixed = await page("/code/o/r?path=src/lib.rs#L1", mine("a\r\nb\n"));
  await settle(mixed.window);
  const at = mixed.view.querySelector(".marked");
  button(at, "Edit").click();
  await settle(mixed.window);
  assert.match(at.textContent, /more than one kind/);
  nodeOf(mixed.view, "a.rs").click();
  await settle(mixed.window);
  mixed.view.querySelector("#L1 a.n").dispatchEvent(new mixed.window.MouseEvent("click", { bubbles: true, cancelable: true }));
  assert.deepEqual([at.hidden, button(at, "Edit").hidden, at.querySelector("[role=status]").className], [false, true, "small muted"]);
});

test("changes far apart are shown with the lines around each", async () => {
  const { made } = await page("/", { "/api/me": [401, {}], "/api/pulls": [401, {}] });
  const was = Array.from({ length: 30 }, (_, n) => `line ${n + 1}`);
  const now = [...was];
  now.splice(20, 1);
  now[4] = "five";
  const rows = made.lineChanges(was, now).map((r) => `${r.kind}${r.skipped || r.text.replace("line ", "")}`);
  assert.deepEqual(rows, ["@1", " 2", " 3", " 4", "-5", "+five", " 6", " 7", " 8", "@9", " 18", " 19", " 20", "-21", " 22", " 23", " 24"]);
  assert.deepEqual(made.lineChanges(was, now).at(-1), { kind: " ", text: "line 24", was: 24, now: 23 });
  assert.deepEqual(made.lineChanges(["a"], ["a"]), []);
  // Too many to compare each with each, all between the first change and the last is one.
  const long = Array.from({ length: 2100 }, (_, n) => String(n));
  const other = ["x", ...long.slice(1, -1), "y"];
  assert.equal(made.lineChanges(long, other).filter((r) => r.kind === "+").length, 2100);
});

const branch = (name, extra = {}) => ({ name, date: when, message: "add `it`", author: "ann", pull: null, ...extra });
const BRANCHES = { base: "main", template: "## Testing", more: false, branches: [branch("feat/x"), branch("main"), branch("lower", { pull: 8 })] };
const comparing = (from, to) => `/api/repo/o/r/changes?${new URLSearchParams({ from, to })}`;
const differ = { title: "x", files: [file("a.rs"), file("b.rs")], commits: [{ sha: COMMIT, message: "first", author: "ann" }], total: 1, body: "and why", head: COMMIT, base: COMMIT, url: null };

test("the branch of a new pull request is picked from those without one, or typed", async () => {
  const { view, window, top } = await page("/pr/o/r/new", { "/api/repo/o/r/branches": { ...BRANCHES, more: true }, "/api/who": { login: "ann" } });
  assert.equal(window.document.title, "New pull request - o/r");
  assert.equal(top.querySelector("a[target]").getAttribute("href"), "https://github.com/o/r/compare");
  const rows = [...view.querySelectorAll("a.row")].map((a) => [a.querySelector("b").textContent, a.getAttribute("href")]);
  assert.deepEqual(rows, [["feat/x", "/pr/o/r/new?head=feat%2Fx&base=main"], ["lower", "/pr/o/r/8"]]);
  assert.equal(card(view, "With a pull request (1)").open, false);
  assert.match(view.textContent, /Not all branches are listed/);
  assert.equal(view.querySelector("form input").getAttribute("aria-label"), "Another branch");
  view.querySelector("form").dispatchEvent(new window.Event("submit", { cancelable: true }));
  view.querySelector("form input").value = "bo:fix";
  view.querySelector("form").dispatchEvent(new window.Event("submit", { cancelable: true }));

  const bare = await page("/pr/o/r/new", { "/api/repo/o/r/branches": { ...BRANCHES, branches: [branch("main")] } });
  assert.match(bare.view.textContent, /No branch is without a pull request\./);
  // A name that is none is said, with the branches there are.
  const wrong = await page("/pr/o/r/new?head=nope", { "/api/repo/o/r/branches": BRANCHES });
  assert.equal(wrong.view.querySelector("[role=alert]").textContent, "There is no nope to put into main.");
  assert.equal(wrong.view.querySelectorAll("a.row").length, 2);
  const failed = await page("/pr/o/r/new?head=x&base=main", { "/api/repo/o/r/branches": BRANCHES, [comparing("main", "x")]: [502, { error: "GitHub is away" }] });
  assert.match(failed.view.textContent, /GitHub is away/);
});

test("the branches committed to last are picked from first, those merged already are apart", async () => {
  const some = (n, of, extra) => Array.from({ length: n }, (_, i) => branch(`${of}/${i}`, extra));
  const given = { "/api/repo/o/r/branches": { ...BRANCHES, branches: [branch("main"), ...some(2, "done", { merged: 7 }), ...some(13, "feat"), branch("lower", { pull: 8 })] },
    [comparing("main", "done/0")]: differ };
  const { view } = await page("/pr/o/r/new", given);
  assert.deepEqual([...view.querySelectorAll("a.row")].filter((a) => !a.closest("details")).map((a) => a.querySelector("b").textContent),
    Array.from({ length: 10 }, (_, i) => `feat/${i}`));
  assert.deepEqual([...view.querySelectorAll("details.card")].map((c) => [c.querySelector("summary").textContent, c.open]),
    [["Older (3)", false], ["With a pull request (1)", false], ["Merged (2)", false]]);
  const [merged] = card(view, "Merged (2)").querySelectorAll("a.row");
  assert.match(merged.textContent, /^done\/0.*#7/);
  assert.equal(merged.getAttribute("href"), "/pr/o/r/new?head=done%2F0&base=main");
  // Opened from all the same, it is said.
  const again = await page("/pr/o/r/new?head=done/0&base=main", given);
  assert.match(again.view.textContent, /All of this branch was merged in #7\./);
});

test("a pull request is written from what its branch says, kept, and opened", async () => {
  const given = {
    "/api/who": { login: "ann" }, "/api/repo/o/r/branches": BRANCHES, [comparing("main", "feat/x")]: differ,
    "/api/repo/o/r/pull": [502, { error: "No commits between main and feat/x" }],
  };
  const at = "/pr/o/r/new?head=feat/x&base=main";
  const { view, window, sent, top } = await page(at, given);
  const [title, body] = [view.querySelector("input[type=text]"), view.querySelector("textarea")];
  assert.deepEqual([title.value, body.value], ["first", "and why\n\n## Testing"]);
  assert.equal(view.querySelector("a.row").getAttribute("href"), "/compare/o/r/main...feat%2Fx");
  assert.match(view.querySelector("a.row").textContent, /^1 commit, 2 files/);
  assert.equal(top.querySelector("a[target]").getAttribute("href"), "https://github.com/o/r/compare/main...feat%2Fx?expand=1");
  assert.deepEqual([...view.querySelector("select").options].map((o) => [o.value, o.selected]), [["main", true], ["lower", false]]);
  title.value = "";
  button(view, "Open pull request").click();
  await settle(window);
  assert.match(view.textContent, /Give it a title first\./);
  title.value = "Better";
  title.dispatchEvent(new window.Event("input"));
  // A refusal is shown, and what was written stays.
  button(view, "Open as draft").click();
  await settle(window);
  assert.deepEqual(sent.at(-1), { url: "/api/repo/o/r/pull", body: { title: "Better", body: "and why\n\n## Testing", head: "feat/x", base: "main", draft: true } });
  assert.match(view.textContent, /No commits between main and feat\/x/);
  const key = "ann/writing:pr/o/r/new/feat/x";
  assert.deepEqual(JSON.parse(window.localStorage.getItem(key)), { title: "Better" });

  const again = await page(at, { ...given, "/api/repo/o/r/pull": { number: 24 } }, (w) => w.localStorage.setItem(key, JSON.stringify({ title: "Kept", body: "mine" })));
  assert.deepEqual([again.view.querySelector("input[type=text]").value, again.view.querySelector("textarea").value], ["Kept", "mine"]);
  button(again.view, "Open pull request").click();
  await settle(again.window);
  assert.deepEqual(again.sent.at(-1).body, { title: "Kept", body: "mine", head: "feat/x", base: "main", draft: false });
  assert.equal(again.window.localStorage.getItem(key), null);
});

test("a new pull request goes into the branch it says, also when come back to", async () => {
  const given = { "/api/repo/o/r/branches": BRANCHES, [comparing("main", "feat/x")]: differ, "/api/repo/o/r/pull": [502, { error: "no" }] };
  const { view, window, sent, left } = await page("/pr/o/r/new?head=feat/x&base=main", given);
  const into = view.querySelector("select[aria-label=Into]");
  const opens = async () => {
    button(view, "Open pull request").click();
    await settle(window);
    return sent.at(-1).body.base;
  };
  choose(window, into, "lower");
  assert.equal(left.length, 1, "the page of the other one is gone to");
  assert.equal(await opens(), "lower", "pressed before that is there");
  // Left and come back to, it is of the changes shown again.
  window.dispatchEvent(new window.PageTransitionEvent("pagehide", { persisted: true }));
  assert.equal(into.value, "main");
  assert.equal(await opens(), "main");
});

test("a new pull request starts from one of the templates there are, or none", async () => {
  const templates = [{ name: "Bug fix", filename: "bug_fix.md", body: "## Cause\r\n" }, { name: "Template", filename: "pull_request_template.md", body: "## Testing" }];
  const given = { "/api/who": { login: "ann" }, "/api/repo/o/r/branches": { ...BRANCHES, templates }, [comparing("main", "feat/x")]: differ };
  const at = "/pr/o/r/new?head=feat/x&base=main";
  const { view } = await page(at, given);
  const text = view.querySelector("textarea");
  const starts = (of) => [...of.querySelectorAll("nav.from button")].map((b) => b.textContent);
  assert.deepEqual(starts(view), ["Bug fix", "Template", "No template"]);
  assert.equal(text.value, "and why\n\n## Testing");
  // Each goes in place of the last, under the commit's message.
  button(view, "Bug fix").click();
  assert.equal(text.value, "and why\n\n## Cause");
  button(view, "No template").click();
  assert.equal(text.value, "and why");
  text.value = "Mine";
  button(view, "Template").click();
  assert.equal(text.value, "Mine\n\n## Testing");

  // A link names one as GitHub's does, and it goes along into another branch.
  const named = await page(`${at}&template=bug_fix.md`, given);
  assert.equal(named.view.querySelector("textarea").value, "and why\n\n## Cause\n");
  button(named.view, "Template").click();
  assert.equal(named.view.querySelector("textarea").value, "and why\n\n## Testing");
  // With only the one GitHub fills in there is nothing to choose.
  const one = await page(at, { ...given, "/api/repo/o/r/branches": { ...BRANCHES, templates: templates.slice(1) } });
  assert.equal(one.view.querySelector("nav.from").hidden, true);
});

test("a new pull request says what it goes on, what is open already, and when there is nothing", async () => {
  const given = (from, to, changes) => ({ "/api/repo/o/r/branches": BRANCHES, [comparing(from, to)]: changes });
  const over = await page("/pr/o/r/new?head=feat/x&base=lower", given("lower", "feat/x", { ...differ, total: 300 }));
  assert.match(over.view.textContent, /This goes on top of #8\./);
  assert.equal(over.view.querySelector("input[type=text]").value, "", "the first commit was not among those given");
  // Without `base` it goes into the default branch.
  const open = await page("/pr/o/r/new?head=lower", given("main", "lower", differ));
  assert.match(open.view.textContent, /#8 is open from this branch already\./);
  const same = await page("/pr/o/r/new?head=feat/x", given("main", "feat/x", { ...differ, commits: [], total: 0 }));
  assert.match(same.view.textContent, /main has all of feat\/x already: there is nothing to merge\./);
  assert.equal(same.view.querySelector("textarea"), null);
});

test("a comparison of branches leads to opening a pull request, or to the one it has", async () => {
  const facts = async (from, to) => {
    const { view, window } = await page(`/compare/o/r/${from}...${to}`, { "/api/repo/o/r/branches": BRANCHES, [comparing(from, to)]: differ });
    await settle(window);
    return [...view.querySelectorAll(".facts a")].slice(1).filter((a) => !a.matches(".row *")).map((a) => [a.textContent, a.getAttribute("href")]);
  };
  assert.deepEqual(await facts("main", "feat/x"), [["Open a pull request", "/pr/o/r/new?head=feat%2Fx&base=main"]]);
  assert.deepEqual(await facts("main", "bo:fix"), [["Open a pull request", "/pr/o/r/new?head=bo%3Afix&base=main"]]);
  assert.deepEqual(await facts("main", "lower"), [["Pull request #8", "/pr/o/r/8"]]);
  assert.deepEqual(await facts("v1", "v2"), []);
  assert.deepEqual(await facts("main", "HEAD"), []);
});

test("releases are listed with what is in them, and compared with the ones before", async () => {
  const release = (tag, extra) => ({ tag, name: null, isDraft: false, isPrerelease: false, bodyHTML: "<p>new</p>", author: "ann", url: `https://github.com/o/r/releases/tag/${tag}`, date: when, assets: [], ...extra });
  const assets = [{ name: "a.zip", size: 2048, downloads: 1, url: "https://github.com/o/r/releases/download/v2/a.zip" }];
  const rows = [release("v3", { isDraft: true }), release("v3-rc", { isPrerelease: true }), release("v2", { name: "Two `x`", assets }), release("a/v1", { bodyHTML: "", author: null })];
  const { view, window } = await page("/releases/o/r", { "/api/repo/o/r/releases?page=1": { rows, more: false } });
  assert.equal(window.document.title, "Releases - o/r");
  const cards = [...view.querySelectorAll("#view > details.card, .release-name")].map((c) => c.closest("details"));
  assert.deepEqual(cards.map((c) => [c.querySelector("summary").textContent, c.open]), [["v3draft", false], ["v3-rcpre-release", false], ["Two xlatest", true], ["a/v1", false]]);
  const links = (c) => [...c.querySelectorAll(".facts.links a")].map((a) => [a.textContent, a.getAttribute("href")]);
  assert.deepEqual(links(cards[0]), []);
  assert.deepEqual(links(cards[1]), [["Browse code", "/code/o/r?ref=v3-rc"], ["Since v2", "/compare/o/r/v2...v3-rc"]]);
  assert.deepEqual(links(cards[2]), [["Browse code", "/code/o/r?ref=v2"], ["Unreleased", "/compare/o/r/v2...HEAD"], ["Since a/v1", "/compare/o/r/a%2Fv1...v2"]]);
  const file = cards[2].querySelector("a.row");
  assert.deepEqual([file.textContent, file.href], ["a.zip2 KB1 download", assets[0].url]);
  const one = await page("/releases/o/r?tag=a/v1", { "/api/repo/o/r/releases?tag=a%2Fv1": { rows: [rows[3]], more: false } });
  assert.deepEqual([one.view.querySelector("h1").textContent, one.view.querySelector("details").open, one.view.querySelector("header a").getAttribute("href")], ["Release", true, "/releases/o/r"]);
  // As a notification names it, with the address of its tag from then on, or else all.
  const byId = await page("/releases/o/r?id=5", { "/api/repo/o/r/releases?id=5": { rows: [rows[3]], more: false } });
  assert.deepEqual([byId.view.querySelector("h1").textContent, byId.view.querySelectorAll("details.card").length], ["Release", one.view.querySelectorAll("details.card").length]);
  assert.equal(byId.window.location.search, "?tag=a%2Fv1");
  assert.equal(byId.top.querySelector("a[target]").href, "https://github.com/o/r/releases/tag/a%2Fv1");
  const gone = await page("/releases/o/r?id=6", { "/api/repo/o/r/releases?id=6": [404, { error: "gone" }], "/api/repo/o/r/releases?page=1": { rows, more: false } });
  assert.equal(gone.view.querySelector("h1").textContent, "Releases");
  const none = await page("/releases/o/r", { "/api/repo/o/r/releases?page=1": { rows: [], more: false } });
  assert.match(none.view.textContent, /No releases yet\./);
  const tagged = await page("/releases/o/r", { "/api/repo/o/r/releases?page=1": { rows: [], more: false }, "/api/repo/o/r/refs": { default: "main", branches: ["main"], tags: ["v2", "v1"], more: false } });
  await settle(tagged.window);
  assert.deepEqual([...tagged.view.querySelectorAll("a.row")].map((a) => [a.textContent, a.getAttribute("href")]), [["v2", "/code/o/r?ref=v2"], ["v1", "/code/o/r?ref=v1"]]);
});

test("the address names a directory or a file at a ref", async () => {
  const at = "/code/o/r?ref=a%23b";
  const dir = await page(`${at}&path=/src/deep/`, code("a#b"), wide);
  await settle(dir.window);
  assert.deepEqual(chosen(dir.view), ["src/deep/er"], "one with the only one in it");
  assert.equal(nodeOf(dir.view, "deep/er").getAttribute("aria-expanded"), "true");
  assert.equal(dir.view.querySelector(".picker .name").textContent, "a#b");
  assert.deepEqual([...dir.view.querySelectorAll("h1 a")].map((a) => a.getAttribute("href")), [at, `${at}&path=src`]);
  assert.equal(dir.top.querySelector("a[target]").getAttribute("href"), "https://github.com/o/r/tree/a%23b/src/deep");
  dir.view.querySelector("h1 a:last-of-type").click();
  await settle(dir.window);
  assert.deepEqual([dir.view.querySelector("h1").textContent, chosen(dir.view)], ["r / src", ["src"]]);

  const read = await page(`/code/o/r?ref=${COMMIT}&path=src/lib.rs#L2`, code(COMMIT));
  assert.equal(read.view.querySelector(".picker .name").textContent, "ccccccc");
  assert.equal(read.scrolled.at(-1).id, "L2", "the line named is gone to");
  const marked = () => [...read.view.querySelectorAll(".ln.at")].map((l) => l.id);
  assert.deepEqual(marked(), ["L2"]);
  const number = (n, extra = {}) => read.view.querySelector(`#L${n} a.n`).dispatchEvent(new read.window.MouseEvent("click", { bubbles: true, cancelable: true, ...extra }));
  number(3);
  assert.deepEqual([marked(), read.window.location.hash], [["L3"], "#L3"]);
  number(1, { shiftKey: true });
  assert.deepEqual([marked(), read.window.location.hash], [["L1", "L2", "L3"], "#L3-L1"]);
  // It is copied whole.
  let copied = null;
  Object.defineProperty(read.window.navigator, "clipboard", { value: { writeText: async (text) => { copied = text; } } });
  button(read.view, "Copy").click();
  await settle(read.window);
  assert.deepEqual([copied, read.view.querySelector(".acts [role=status]").textContent], [TEXT, "Copied."]);
  assert.equal(read.view.querySelector(".acts a").getAttribute("href"), `/api/repo/o/r/raw?ref=${COMMIT}&path=src%2Flib.rs`);
});

test("lines are chosen by touch, and shared as they are at the commit", async () => {
  const { view, window } = await page("/code/o/r?path=src/lib.rs", code());
  await settle(window);
  const shared = [];
  Object.defineProperty(window.navigator, "clipboard", { value: { writeText: async (text) => { shared.push(text); } } });
  const bar = () => view.querySelector(".marked");
  const tap = (n) => view.querySelector(`#L${n} a.n`).dispatchEvent(new window.MouseEvent("click", { bubbles: true, cancelable: true }));
  assert.equal(bar().hidden, true);
  tap(1);
  assert.deepEqual([bar().hidden, bar().querySelector("b").textContent], [false, "Line 1"]);
  button(bar(), "To line").click();
  assert.match(bar().textContent, /Tap the last line's number\./);
  button(bar(), "To line").click();
  assert.equal(button(bar(), "To line").getAttribute("aria-pressed"), "false");
  button(bar(), "To line").click();
  tap(3);
  assert.deepEqual([window.location.hash, bar().querySelector("b").textContent], ["#L1-L3", "Lines 1-3"]);
  button(bar(), "Share").click();
  await settle(window);
  assert.deepEqual(shared, [`https://detente.example/code/o/r?ref=${COMMIT}&path=src%2Flib.rs#L1-L3`]);
  assert.match(bar().querySelector("[role=status]").textContent, /copied/i);
  assert.equal(button(bar(), "Edit").hidden, true, "who may not change it is not offered to");
  // The next one is chosen alone again.
  tap(2);
  assert.equal(window.location.hash, "#L2");
  button(bar(), "Clear").click();
  assert.deepEqual([bar().hidden, window.location.hash, window.location.search, view.querySelector(".ln.at")], [true, "", "?path=src/lib.rs", null]);

  // Without that commit it is the link to the page, as it is at a commit.
  const { [`/api/repo/o/r/latest?path=src%2Flib.rs`]: _, ...without } = code();
  for (const [at, given, ref] of [["", without, ""], [`ref=${COMMIT}&`, code(COMMIT), `ref=${COMMIT}&`]]) {
    const other = await page(`/code/o/r?${at}path=src/lib.rs#L2`, given);
    Object.defineProperty(other.window.navigator, "clipboard", { value: { writeText: async (text) => { shared.push(text); } } });
    button(other.view, "Share").click();
    await settle(other.window);
    assert.equal(shared.at(-1), `https://detente.example/code/o/r?${ref}path=src%2Flib.rs#L2`);
  }
});

test("the heading of what is opened has the focus where what was pressed is gone or hidden", async () => {
  const press = async ({ view, window }, link) => {
    link.focus();
    link.click();
    await settle(window);
    return window.document.activeElement;
  };
  const narrow = await page("/code/o/r", code());
  await settle(narrow.window);
  assert.equal(narrow.window.document.activeElement, narrow.window.document.body, "not as the page opens");
  assert.equal((await press(narrow, nodeOf(narrow.view, "a.rs"))).textContent, "r / a.rs");
  assert.equal((await press(narrow, narrow.view.querySelector("h1 a"))).textContent, "r");

  // Beside the tree it stays there, so that the keys go on from it.
  const beside = await page("/code/o/r", code(), wide);
  await settle(beside.window);
  assert.equal(await press(beside, nodeOf(beside.view, "a.rs")), nodeOf(beside.view, "a.rs"));
  assert.equal((await press(beside, beside.view.querySelector("h1 a"))).textContent, "r");
  assert.equal((await press(beside, beside.view.querySelector(".listing .entry[href*='a.rs']"))).textContent, "r / a.rs");
});

test("a file is gone to by its name, and the keys go through the tree", async () => {
  const { view, window } = await page("/code/o/r", code(), wide);
  await settle(window);
  const { document } = window;
  press(window, document.body, "t");
  const box = view.querySelector("input[aria-label='Go to file']");
  assert.equal(document.activeElement, box);
  const seek = (words) => {
    box.value = words;
    box.dispatchEvent(new window.Event("input", { bubbles: true }));
    return nodesOf(view).map((n) => n.title);
  };
  assert.deepEqual(seek("src x"), ["src/deep/er/x9.rs", "src/deep/er/x10.rs"]);
  assert.deepEqual(seek("lib.rs"), ["src/lib.rs"]);
  assert.deepEqual(seek("nothing"), []);
  assert.match(view.querySelector(".tree").textContent, /No file is named so\./);
  press(window, box, "Escape");
  assert.deepEqual([box.value, nodesOf(view).length], ["", 6]);
  seek("x9");
  press(window, box, "ArrowDown");
  assert.equal(document.activeElement.title, "src/deep/er/x9.rs");
  press(window, document.activeElement, "ArrowUp");
  assert.equal(document.activeElement, box);
  seek("lib");
  press(window, box, "Enter");
  await settle(window);
  assert.deepEqual([window.location.search, chosen(view), box.value], ["?path=src%2Flib.rs", ["src/lib.rs"], ""]);
  assert.equal(nodeOf(view, "src").getAttribute("aria-expanded"), "true", "the way to it is open");

  press(window, box, "ArrowDown");
  const keys = (...names) => names.map((key) => {
    press(window, document.activeElement, key);
    return document.activeElement.title;
  });
  assert.equal(document.activeElement.title, "src/lib.rs");
  assert.deepEqual(keys("ArrowLeft", "ArrowLeft"), ["src", "src"]);
  assert.equal(nodeOf(view, "src").getAttribute("aria-expanded"), "false");
  assert.deepEqual(keys("ArrowRight", "ArrowRight", "ArrowDown", "Home", "ArrowUp", "End", "ArrowDown", "x"),
    ["src", "src/deep/er", "src/lib.rs", "img", "img", "vendor", "vendor", "vendor"]);
  // The page made again leaves the directories as they were.
  button(document, "Refresh").click();
  await settle(window);
  assert.equal(nodeOf(document.getElementById("view"), "src").getAttribute("aria-expanded"), "true");
});

test("another branch, tag, or commit is chosen from a list", async () => {
  const given = code();
  const { view, window, asked } = await page("/code/o/r?path=a.rs", given, wide);
  await settle(window);
  const picker = view.querySelector(".picker");
  picker.open = true;
  await settle(window);
  const links = () => [...picker.querySelectorAll("a")].map((a) => [a.textContent, a.getAttribute("href"), a.getAttribute("aria-current")]);
  assert.deepEqual(links(), [["main default", "/code/o/r?path=a.rs", "true"], ["fix/it", "/code/o/r?ref=fix%2Fit&path=a.rs", null], ["v1", "/code/o/r?ref=v1&path=a.rs", null]]);
  assert.match(picker.textContent, /Not all are listed/);
  assert.equal(asked.filter((a) => a.endsWith("/refs")).length, 1);
  const box = picker.querySelector("input");
  box.value = "FIX";
  box.dispatchEvent(new window.Event("input"));
  await settle(window);
  assert.deepEqual(links().map(([name]) => name), ["fix/it"]);
  assert.match(picker.textContent, /Enter goes to FIX\./);
  press(window, box, "Escape");
  assert.equal(picker.open, false);
  picker.open = true;
  view.querySelector(".what").click();
  assert.equal(picker.open, false);
  // Without the list, one is still named.
  const { "/api/repo/o/r/refs": _, ...without } = given;
  const lost = await page("/code/o/r", without);
  lost.view.querySelector(".picker").open = true;
  await settle(lost.window);
  assert.match(lost.view.querySelector(".others").textContent, /no \/api\/repo\/o\/r\/refs/);
  assert.equal(lost.view.querySelector(".picker .name").textContent, "Default branch");
});

test("Markdown and images are shown as such, their links leading into the repository", async () => {
  const { view, window, scrolled } = await page("/code/o/r?path=README.md", code());
  const made = view.querySelector(".pad.readme");
  assert.deepEqual([...made.querySelectorAll("a[href]")].map((a) => [a.getAttribute("href"), a.target]), [
    ["/code/o/r?path=src%2Flib.rs#L2", ""], ["/code/o/r?path=img", ""], ["https://x.example/", "_blank"], ["#hi", ""]]);
  assert.deepEqual([...made.querySelectorAll("img")].map((i) => i.getAttribute("src")), ["/api/repo/o/r/raw?ref=HEAD&path=img%2Fa+b.png", "https://x.example/b.png"]);
  made.querySelector("a[href='#hi']").click();
  assert.equal(scrolled.at(-1).id, "user-content-hi");
  button(view, "Code").click();
  await settle(window);
  assert.deepEqual([...view.querySelectorAll(".ln .c")].map((c) => c.textContent), ["# Hi"]);
  assert.equal(button(view, "Code").getAttribute("aria-pressed"), "true");
  button(view, "Preview").click();
  await settle(window);
  view.querySelector(".pad.readme a").click();
  await settle(window);
  assert.deepEqual([window.location.search, window.location.hash, scrolled.at(-1).id], ["?path=src%2Flib.rs", "#L2", "L2"]);

  const image = await page("/code/o/r?path=img/a%20b.png", code());
  assert.equal(image.view.querySelector("figure img").getAttribute("src"), "/api/repo/o/r/raw?ref=HEAD&path=img%2Fa+b.png");
  assert.equal(button(image.view, "Copy"), undefined);
  const drawing = await page("/code/o/r?path=img/logo.svg", code());
  assert.ok(drawing.view.querySelector("figure img"));
  button(drawing.view, "Code").click();
  await settle(drawing.window);
  assert.equal(drawing.view.querySelector(".ln .c").textContent, "<svg/>");
  // What cannot be made is said, with its text still there to read.
  const { "/api/repo/o/r/rendered?path=README.md": _, ...without } = code();
  const lost = await page("/code/o/r?path=README.md", without);
  assert.match(lost.view.querySelector(".what [role=alert]").textContent, /^no .*rendered/);
  button(lost.view, "Code").click();
  await settle(lost.window);
  assert.equal(lost.view.querySelectorAll(".ln").length, 1);
});

test("what cannot be shown of a repository says why, beside its tree", async () => {
  const given = { ...code(), "/api/repo/o/r/tree?path=.gitignore": { file: { path: ".gitignore", size: 9000, text: null } } };
  const { view, window } = await page("/code/o/r?path=gone.rs", given);
  const says = () => view.querySelector(".what").textContent;
  // It is said under the heading, over the tree.
  const wrong = () => view.querySelector(".about [role=alert]").textContent;
  assert.equal(wrong(), "There is no gone.rs here.");
  assert.equal(says(), "");
  assert.equal(nodesOf(view).length, 6);
  const go = async (name) => {
    nodeOf(view, name).click();
    await settle(window);
  };
  await go(".gitignore");
  assert.match(says(), /large or not text/);
  await go("vendor");
  assert.match(says(), /submodule/);
  // One that fails is asked for again.
  given["/api/repo/o/r/tree?path=a.rs"] = [502, { error: "down" }];
  await go("a.rs");
  assert.equal(wrong(), "down");
  given["/api/repo/o/r/tree?path=a.rs"] = code()["/api/repo/o/r/tree?path=a.rs"];
  button(view, "Try again").click();
  await settle(window);
  assert.equal(view.querySelectorAll(".ln").length, 3);
  assert.equal(view.querySelector(".about [role=alert]"), null);
  given["/api/repo/o/r/tree?path=README.md"] = [401, { error: "signed out" }];
  await go("README.md");
  assert.match(view.querySelector("a.button").getAttribute("href"), /^\/login\?next=/);

  const none = await page("/code/o/r", { "/api/repo/o/r/files": { files: [], more: false } });
  assert.match(none.view.textContent, /Nothing here\./);
  const long = { "/api/repo/o/r/files": { files: [["big.txt", 9000]], more: false }, "/api/repo/o/r/tree?path=big.txt": { file: { path: "big.txt", size: 9000, text: "x\n".repeat(5002) } } };
  const cut = await page("/code/o/r?path=big.txt", long);
  assert.equal(cut.view.querySelectorAll(".ln").length, 5000);
  assert.match(cut.view.textContent, /2 more lines on GitHub/);
});

test("text is found in a repository's code, and leads to its line", async () => {
  const piece = (text, ...words) => ({ text, words });
  const [line] = TEXT.split("\n").filter((l) => l.trim());
  const [word] = /\w+/.exec(line);
  const row = { path: "src/lib.rs", pieces: [piece(`\n// before\n${line}\n`, word), piece("nothing", "gone")] };
  const given = { ...code(), "/api/repo/o/r/find?q=let+x&page=1": { total: 31, more: true, rows: [row, { path: "x.rs", pieces: [] }] },
    "/api/repo/o/r/find?q=let+x&page=2": { total: 31, more: false, rows: [{ path: "y.rs", pieces: [] }] },
    "/api/repo/o/r/find?q=none&page=1": { total: 0, more: false, rows: [] } };
  const { view, window, top } = await page("/code/o/r?find=let+x", given);
  await settle(window);
  assert.match(view.querySelector("header").textContent, /31 files/);
  assert.equal(view.querySelector("input").value, "let x");
  assert.equal(top.querySelector("a[target]").href, "https://github.com/search?type=code&q=repo%3Ao%2Fr+let+x");
  assert.deepEqual([...view.querySelectorAll(".hit > .path")].map((a) => a.getAttribute("href")), ["/code/o/r?path=src%2Flib.rs", "/code/o/r?path=x.rs"]);
  const [first, second] = view.querySelectorAll(".piece");
  assert.equal(first.querySelector("mark").textContent, word);
  assert.equal(first.querySelectorAll(".ln").length, 2);
  assert.equal(second.getAttribute("href"), "/code/o/r?path=src%2Flib.rs#find=nothing");
  button(view, "Load more").click();
  await settle(window);
  assert.equal(view.querySelectorAll(".hit").length, 3);
  const none = await page("/code/o/r?find=none", given);
  assert.match(none.view.textContent, /Nothing found\./);

  // What a piece leads to is its line, which the address then names; one that is gone names none.
  const there = await page(first.getAttribute("href"), given);
  await settle(there.window);
  assert.match(there.window.location.hash, /^#L\d+$/);
  assert.equal(there.view.querySelector(".ln.at .c").textContent, line);
  const gone = await page(second.getAttribute("href"), given);
  await settle(gone.window);
  assert.deepEqual([gone.window.location.hash, gone.view.querySelector(".ln.at")], ["", null]);

  // It is offered where a file is gone to by its name.
  const { view: tree, window: at } = await page("/code/o/r", given);
  await settle(at);
  const box = tree.querySelector("input[aria-label='Go to file']");
  box.value = "lib";
  box.dispatchEvent(new at.Event("input", { bubbles: true }));
  assert.equal(tree.querySelector(".inside").getAttribute("href"), "/code/o/r?find=lib");
  assert.equal(tree.querySelector(".inside").textContent, "Find lib in the code");
});

/** An answer that comes when it is given. */
const later = () => {
  let give;
  const answer = new Promise((done) => { give = done; });
  return Object.assign(answer, { give });
};

test("a file shows as soon as it is read, and the tree once all files are listed", async () => {
  const given = code();
  const { "/api/repo/o/r/files": all } = given;
  const list = later();
  given["/api/repo/o/r/files"] = list;
  const { view, window, asked } = await page("/code/o/r?path=src/lib.rs#L2", given);
  assert.equal(view.querySelector(".ln.at").id, "L2");
  assert.equal(view.querySelector("h1").textContent, "r / src / lib.rs");
  assert.match(view.querySelector(".tree").textContent, /Loading/);
  // What is typed to go to finds nothing yet, and another file is read by itself.
  const box = view.querySelector("input[aria-label='Go to file']");
  write(window, box, "logo");
  assert.equal(view.querySelector(".tree a.inside").textContent, "Find logo in the code");
  assert.doesNotMatch(view.querySelector(".tree").textContent, /No file is named so/);
  list.give(all);
  await settle(window);
  assert.ok([...view.querySelectorAll(".tree .node")].some((n) => n.textContent === "img/logo.svg"), "it is looked for once they are here");
  press(window, box, "Escape");
  assert.deepEqual(chosen(view), ["src/lib.rs"]);
  assert.equal(asked.filter((a) => a.endsWith("/files")).length, 1);

  // A list that can not be read is said in its place, and asked for again.
  const lost = { ...code(), "/api/repo/o/r/files": [502, { error: "GitHub is away" }] };
  const one = await page("/code/o/r?path=a.rs", lost);
  await settle(one.window);
  assert.equal(one.view.querySelectorAll(".ln").length, 3);
  assert.match(one.view.querySelector(".tree").textContent, /GitHub is away/);
  // What is not a file waits for it.
  one.view.querySelector("h1 a").click();
  await settle(one.window);
  assert.match(one.view.querySelector(".about").textContent, /GitHub is away/);
  one.window.history.back();
  await settle(one.window);
  await settle(one.window);
  lost["/api/repo/o/r/files"] = all;
  button(one.view.querySelector(".tree"), "Try again").click();
  await settle(one.window);
  assert.deepEqual(chosen(one.view), ["a.rs"]);
  // A directory, and a file that is none, are not taken for one.
  const none = await page("/code/o/r?path=src/none.rs", code());
  await settle(none.window);
  assert.match(none.view.textContent, /There is no src\/none\.rs here\./);
  const dir = await page("/code/o/r?path=src", { ...code(), "/api/repo/o/r/tree?path=src": { entries: [] }, "/api/repo/o/r/files": [502, { error: "GitHub is away" }] });
  assert.match(dir.view.querySelector(".center").textContent, /GitHub is away/);
});

test("a file read again is shown once it and the list are here", async () => {
  const given = code();
  const { view, window, top } = await page("/code/o/r?path=a.rs", given);
  await settle(window);
  const was = view.querySelector(".ln");
  given["/api/repo/o/r/tree?path=a.rs"] = [502, { error: "GitHub is away" }];
  button(top, "Refresh").click();
  await settle(window);
  assert.equal(view.querySelector(".ln"), was);
  assert.match(view.querySelector(".unread").textContent, /GitHub is away/);
  // One that is gone is said to be.
  delete given["/api/repo/o/r/tree?path=a.rs"];
  given["/api/repo/o/r/files"] = { files: FILES.slice(1), more: false };
  button(top, "Refresh").click();
  await settle(window);
  assert.match(view.textContent, /There is no a\.rs here\./);
});

test("the directories down to a file of a very large repository are read at once", async () => {
  const entry = (path, dir = false) => ({ name: path.split("/").at(-1), path, dir, size: 5 });
  const [root, src] = [later(), later()];
  const { view, window, asked } = await page("/code/o/r?path=src/deep/x.rs", {
    "/api/repo/o/r/files": { files: [], more: true }, "/api/repo/o/r/tree?path=src%2Fdeep%2Fx.rs": { file: { path: "src/deep/x.rs", size: 9, text: TEXT } },
    "/api/repo/o/r/tree?": root, "/api/repo/o/r/tree?path=src": src, "/api/repo/o/r/tree?path=src%2Fdeep": { entries: [entry("src/deep/x.rs")] },
  });
  assert.equal(view.querySelectorAll(".ln").length, 3, "the file does not wait for them");
  root.give({ entries: [entry("src", true)] });
  await settle(window);
  assert.ok(asked.includes("GET /api/repo/o/r/tree?path=src%2Fdeep"), "before the one over it is here");
  src.give({ entries: [entry("src/deep", true)] });
  await settle(window);
  assert.deepEqual(chosen(view), ["src/deep/x.rs"]);
  assert.equal(new Set(reads(asked)).size, reads(asked).length);
});

test("a very large repository's directories are read as they are opened", async () => {
  const entry = (path, dir = false) => ({ name: path.split("/").at(-1), path, dir, size: 5 });
  const given = {
    "/api/repo/o/r/files": { files: [["a.rs", 1]], more: true },
    "/api/repo/o/r/tree?": { entries: [entry("src", true), entry("a.rs")] },
    "/api/repo/o/r/tree?path=src": { entries: [entry("src/deep", true)] },
    "/api/repo/o/r/tree?path=src%2Fdeep": [502, { error: "down" }],
  };
  const { view, window, asked } = await page("/code/o/r?path=src", given);
  assert.deepEqual(treeOf(view), ["src v", "  deep >", "a.rs"]);
  assert.equal(view.querySelector("input[aria-label='Go to file']"), null);
  const box = view.querySelector("input[aria-label='Find text in the code']");
  box.value = "x";
  box.dispatchEvent(new window.Event("input", { bubbles: true }));
  assert.equal(view.querySelector(".nodes:not([hidden])").textContent, "Find x in the code");
  press(window, box, "Escape");
  assert.match(view.querySelector(".tree").textContent, /does not list all the files/);
  nodeOf(view, "deep").click();
  assert.match(view.querySelector(".tree").textContent, /Loading/);
  await settle(window);
  assert.match(view.querySelector(".tree .bad").textContent, /down/);
  given["/api/repo/o/r/tree?path=src%2Fdeep"] = { entries: [entry("src/deep/x.rs")] };
  nodeOf(view, "deep").click();
  nodeOf(view, "deep").click();
  await settle(window);
  assert.deepEqual(treeOf(view), ["src v", "  deep v", "    x.rs", "a.rs"]);
  assert.equal(new Set(reads(asked)).size, reads(asked).length - 1, "each once, and the one that failed again");
});

test("a wide window has the files beside the code, and the two sides beside each other", async () => {
  const given = answers(pull({ reviewThreads: { totalCount: 1, nodes: [thread()] } }), [file("a.rs")]);
  const { view, window, asked } = await page("/pr/o/r/7", given, wide);
  assert.equal(view.querySelector(".columns details.files").open, true, "the files are open");
  assert.equal(view.querySelector(".pair"), null, "one column until asked");
  const box = [...view.querySelectorAll(".wrap label")].find((l) => /Side by side/.test(l.textContent)).querySelector("input");
  const [one, reads] = [view.querySelector(".file"), asked.length];
  const put = (on) => {
    box.checked = on;
    box.dispatchEvent(new window.Event("change"));
  };
  put(true);
  await settle(window);
  assert.deepEqual([one.isConnected, asked.length], [true, reads], "nothing is read or made again");
  // Each line removed is in a row with the one in its place, so they stay level when one wraps.
  const pairs = [...view.querySelectorAll(".pair")].map((p) => [...p.children].map((l) => (l.matches(".ln") ? `${l.classList[1]} ${l.querySelector(".c").textContent}` : "thread")));
  assert.deepEqual(pairs, [["del two", "add TWO", "thread"], ["add <script>"], ["del x", "add y no newline at end"]]);
  const both = view.querySelector(".ln:has(.twin)");
  assert.deepEqual([...both.querySelectorAll(".n")].map((n) => n.textContent), ["1", "1"]);
  assert.equal(both.querySelectorAll("[aria-hidden=true].c").length, 1, "the copy is not read out");
  // Code is selected on one side at a time.
  const diff = view.querySelector(".file .diff");
  const begin = (on) => {
    on.dispatchEvent(new window.Event("pointerdown", { bubbles: true }));
    return diff.dataset.side;
  };
  assert.deepEqual([begin(both.querySelector(".c")), begin(both.querySelector(".c.twin")), begin(view.querySelector(".pair > .del .c")), begin(view.querySelector(".pair > .add .c"))],
    ["old", "new", "old", "new"]);
  // Lines the diff leaves out are on both sides when shown, numbered as the new file's.
  const text = Array.from({ length: 30 }, (_, n) => `line ${n + 1}`).join("\n");
  const answered = window.fetch;
  window.fetch = async (url, options) => (String(url).includes("/raw?") ? { ok: true, status: 200, text: async () => text } : answered(url, options));
  assert.equal(view.querySelectorAll(".gap .show").length, 1, "nothing is offered after the end of the file");
  view.querySelector(".gap .show").click();
  await settle(window);
  const shown = [...view.querySelectorAll(".ln")].find((l) => /line 5/.test(l.textContent));
  assert.deepEqual([...shown.querySelectorAll(".n, .c")].map((n) => n.textContent), ["", "line 5", "5", "line 5"]);
  // Back in one column it is all there still, in its place, with what is being written.
  button(view.querySelector(".pair > .del"), "2").click();
  const written = view.querySelector(".pair > .del + .thread textarea");
  written.value = "Why?";
  put(false);
  const inOne = [...diff.querySelectorAll(":scope > .ln, :scope > .thread")].slice(0, 7).map((l) => (l.matches(".ln") ? [...l.querySelectorAll(".n, .c")].map((n) => n.textContent).join(" ") : l.querySelector("textarea")?.value || "a thread"));
  assert.deepEqual(inOne, ["1 one", "2 two", "Why?", "2 TWO", "a thread", "3 <script>", "4 line 4"]);
  assert.deepEqual([diff.querySelectorAll(".pair, .twin").length, written.isConnected], [0, true]);
  put(true);
  assert.deepEqual([view.querySelectorAll(".pair").length, written.closest(".pair").querySelector(".del .c").textContent], [3, "two"]);
  // A line without one in its place is alone in its row, and a file of one side only is as wide as the page.
  const runs = { patch: "@@ -1,4 +1,3 @@\n-a\n-b\n+c\n-d\n+e\n f" };
  const files = answers(pull(), [file("a.rs", runs), file("b.rs", { ...runs, status: "added" }), file("c.rs", { ...runs, status: "removed" })]);
  const more = await page("/pr/o/r/7", files, (w) => {
    wide(w);
    w.localStorage.setItem("detente:split", "on");
  });
  const drawn = [...more.view.querySelectorAll(".file .diff")].map((f) => [...f.querySelectorAll(".pair, .diff > .ln")].map((l) => [...l.querySelectorAll(".c")].map((c) => c.textContent).join(" ")));
  assert.deepEqual(drawn, [["a c", "b", "d e", "f f"], ["a", "b", "c", "d", "e", "f"], ["a", "b", "c", "d", "e", "f"]]);
  // Kept, but one column where there is no room.
  const room = { matches: false, addEventListener: (_, f) => { room.turn = f; } };
  const narrow = await page("/pr/o/r/7", given, (w) => {
    w.localStorage.setItem("detente:split", "on");
    w.matchMedia = () => room;
  });
  assert.equal(narrow.view.querySelector(".pair"), null);
  assert.equal(narrow.view.querySelector("details.files").open, false);
  for (const matches of [true, false]) {
    room.matches = matches;
    room.turn();
    assert.equal(Boolean(narrow.view.querySelector(".pair")), matches, "as the window is made wider and narrower");
  }
});

test("changes of white space alone are left out as asked, and comments stay on their lines", async () => {
  // In the first part a block is set in, in the second only the line's end changed, the third is of words.
  const patch = "@@ -1,5 +1,7 @@ fn a\n a\n-b\n-\n-c\n+if (x) {\n+  b\n+\n+  c\n+}\n d\n@@ -10,3 +12,3 @@ fn b\n j\n-k \n+k\n l\n@@ -20,2 +22,2 @@ fn c\n-t\n+T\n u";
  const given = answers(pull({ id: "P1", headRefOid: COMMIT, reviewThreads: { totalCount: 0, nodes: [] } }), [file("a.rs", { patch }), file("b.rs", { patch: "@@ -1,1 +1,1 @@\n-x\n+ x" }), file("c.rs")]);
  given["/api/pull/o/r/7/line"] = said("<p>here</p>");
  const { view, window, sent } = await page("/pr/o/r/7", given);
  const hide = () => [...view.querySelectorAll(".wrap label")].find((l) => /Hide whitespace/.test(l.textContent));
  const drawn = (f = view.querySelector(".file")) => [...f.querySelectorAll(".ln, .gap")].map((l) => (l.matches(".gap") ? l.textContent : ["n", "s", "c"].map((c) => l.querySelector(`.${c}`).textContent).join("|")));
  const before = drawn();
  assert.equal(hide().hidden, false);
  hide().querySelector("input").click();
  await settle(window);
  assert.deepEqual(drawn(), ["fn a", "1||a", "2|+|if (x) {", "3||  b", "4||", "5||  c", "6|+|}", "7||d", "14 unchanged lines fn c", "20|-|t", "22|+|T", "23||u", "More of the file"]);
  const [, b, c] = view.querySelectorAll(".file");
  assert.deepEqual([drawn(b), c.querySelectorAll(".ln").length], [["Only whitespace changed."], 6]);
  // A comment on a line set in is on the head's line.
  button(view.querySelector(".file"), "5").click();
  const box = view.querySelector(".file .thread");
  box.querySelector("textarea").value = "why";
  button(box, "Comment").click();
  await settle(window);
  assert.deepEqual(sent.at(-1).body, { body: "why", path: "a.rs", line: 5, side: "RIGHT", commit: COMMIT });
  hide().querySelector("input").click();
  await settle(window);
  assert.deepEqual(drawn(), before);

  // It is kept, and what was said on a line, or is being written, keeps the line and its part.
  const threads = [thread({ id: "T1", line: 11, diffSide: "LEFT" })];
  given["/api/pull/o/r/7"] = pull({ id: "P1", headRefOid: COMMIT, reviewThreads: { totalCount: 1, nodes: threads } });
  const again = await page("/pr/o/r/7", given, (w) => {
    w.localStorage.setItem("detente:spaces", "off");
    w.localStorage.setItem("writing:o/r/7", JSON.stringify({ "a.rs\nLEFT\n4\n4": "left" }));
  });
  const lines = drawn(again.view.querySelector(".file"));
  assert.deepEqual(lines.slice(3, 10), ["3||  b", "4||", "4|-|c", "5|+|  c", "6|+|}", "7||d", "4 unchanged lines fn b"]);
  assert.deepEqual(lines.slice(10, 14), ["12||j", "11|-|k ", "13|+|k", "14||l"]);
  const under = (l) => l.nextElementSibling;
  const [written, spoken] = [...again.view.querySelectorAll(".file .ln.del")].map(under);
  assert.equal(written.querySelector("textarea").value, "left");
  assert.match(spoken.textContent, /why\?/);

  // It is not offered where nothing of the kind changed.
  const none = await page("/pr/o/r/7", answers(pull(), [file("a.rs")]));
  assert.ok([...none.view.querySelectorAll(".wrap label")].find((l) => /Hide whitespace/.test(l.textContent)).hidden);
});

test("a pull request's header shows before what was said on it", async () => {
  let answered;
  const given = { ...answers(pull(), [file("a.rs")]), "/api/pull/o/r/7/said": new Promise((r) => { answered = r; }) };
  const opened = page("/pr/o/r/7", given, (window) => { given.window = window; });
  await new Promise((r) => setTimeout(r, 20));
  const view = given.window.document.getElementById("view");
  assert.match(view.querySelector("h1").textContent, /Fix <b>it<\/b> #7/);
  assert.match(view.textContent, /Loading the conversation\.\.\./);
  assert.equal(view.querySelector(".file"), null, "the files wait for their threads");
  answered(pull());
  await opened;
  assert.doesNotMatch(view.textContent, /Loading the conversation/);
  assert.ok([...view.querySelectorAll("summary")].some((c) => /^Conversation/.test(c.textContent)));
  assert.ok(view.querySelector(".file"));
  // Refused, the page says so and keeps what it has, and is read again when asked to.
  const later = { ...answers(pull(), [file("a.rs")]), "/api/pull/o/r/7/said": [502, { error: "GitHub said 502" }] };
  const failed = await page("/pr/o/r/7", later);
  assert.match(failed.view.querySelector("[role=alert]").textContent, /The conversation and files could not be read: GitHub said 502/);
  assert.ok(failed.view.querySelector("h1") && failed.view.querySelector("#merge"));
  assert.doesNotMatch(failed.view.textContent, /Loading (files|the conversation)/);
  later["/api/pull/o/r/7/said"] = pull();
  button(failed.view, "Try again").click();
  await settle(failed.window);
  await settle(failed.window);
  assert.ok(failed.view.querySelector(".file"));
  const out = await page("/pr/o/r/7", { ...later, "/api/pull/o/r/7/said": [401, { error: "signed out" }] });
  assert.match(out.view.textContent, /Sign in to see o\/r #7/);
});

test("the merge box breaks the name of a branch after a part of it, and leaves the dots after it together", async () => {
  const repository = { squashMergeAllowed: true, viewerPermission: "WRITE", viewerDefaultMergeMethod: "SQUASH" };
  const p = pull({ id: "P1", headRefOid: COMMIT, baseRefName: "big_change", mergeStateStatus: "CLEAN", repository, commits: { totalCount: 3, nodes: [] } });
  const given = { ...answers(p, [file("a.rs")]), "/api/pull/o/r/7/act": { merged: true } };
  const { view, window } = await page("/pr/o/r/7", given);
  const merge = view.querySelector("#merge");
  button(merge, "Squash 3 commits and merge").click();
  assert.equal(merge.querySelector(".sure > span").innerHTML, "Squash 3 commits into big_<wbr>change?");
  given["/api/pull/o/r/7"] = { ...p, state: "MERGED" };
  button(merge.querySelector(".sure"), "Merge").click();
  assert.equal(merge.querySelector(".doing [role=status]").innerHTML, "Merging 3 commits into big_<wbr>change...");
  await settle(window);
  assert.match(merge.innerHTML, /Merged into big_<wbr>change\./);
});

test("while a pull request is merged there is nothing else to press, and what failed can be tried again", async () => {
  const repository = { squashMergeAllowed: true, rebaseMergeAllowed: true, viewerPermission: "WRITE", viewerDefaultMergeMethod: "SQUASH" };
  const p = pull({ id: "P1", headRefOid: COMMIT, mergeStateStatus: "CLEAN", viewerCanUpdate: true, repository, commits: { totalCount: 3, nodes: [] } });
  const given = answers(p, [file("a.rs")]);
  const { view, window, sent } = await page("/pr/o/r/7", given);
  const [merge, review] = [view.querySelector("#merge"), view.querySelector("#review")];
  let answer;
  const fetch = window.fetch;
  window.fetch = async (url, options) => {
    if (/"merge"/.test(options?.body)) await new Promise((go) => { answer = go; });
    return fetch(url, options);
  };
  const start = () => {
    button(merge, "Squash 3 commits and merge").click();
    const asked = merge.querySelector(".sure");
    asked.querySelector("textarea").value = asked.querySelector("textarea").value || "Why it changed.";
    const text = asked.querySelector("textarea").value;
    button(asked, "Merge").click();
    return text;
  };
  start();
  await settle(window);
  assert.deepEqual([...merge.querySelectorAll("button, select, details")], []);
  assert.equal(merge.querySelector(".doing [role=status]").textContent, "Merging 3 commits into main...");
  assert.ok(review.hasAttribute("inert"));
  // The page being read again meanwhile brings nothing back.
  window.document.dispatchEvent(new window.Event("visibilitychange"));
  await settle(window);
  assert.ok(merge.querySelector(".doing"));

  // It failed: why is said, and what was written is there to be sent again.
  given["/api/pull/o/r/7/act"] = [409, { error: "The base branch was changed." }];
  answer();
  await settle(window);
  assert.deepEqual([merge.querySelector(".doing"), review.hasAttribute("inert")], [null, false]);
  assert.equal(merge.querySelector("[role=status]").textContent, "The base branch was changed.");
  given["/api/pull/o/r/7/act"] = { merged: true };
  assert.equal(start(), "Why it changed.");
  await settle(window);
  given["/api/pull/o/r/7"] = { ...p, state: "MERGED" };
  answer();
  await settle(window);
  assert.equal(sent.at(-1).body.message, "Why it changed.");
  assert.match(merge.textContent, /^MergeMerged into main\./);
  // It is commented on from now on, once there is a text.
  assert.deepEqual([...review.querySelectorAll("button")].filter((b) => !b.hidden).map((b) => b.textContent).filter(Boolean), ["Preview", "Comment"]);
  assert.ok(review.querySelector(".compose.quiet"));
  assert.equal(review.querySelector(".compose.used"), null);
  review.querySelector("textarea").focus();
  assert.ok(review.querySelector(".compose.used"));
});

test("the merge box offers what GitHub takes, as it was done last", async () => {
  const repository = { mergeCommitAllowed: true, squashMergeAllowed: true, autoMergeAllowed: true, viewerPermission: "WRITE", viewerDefaultMergeMethod: "SQUASH" };
  const of = async (extra, rules = {}, prepare = undefined) => {
    const p = pull({ id: "P1", headRefOid: COMMIT, headRef: { id: "R1" }, isCrossRepository: false, ...extra, repository: { ...repository, ...rules } });
    const { view } = await page("/pr/o/r/7", answers(p, [file("a.rs")]), prepare);
    return view.querySelector("#merge");
  };
  const labels = (merge) => [...merge.querySelectorAll("button")].map((b) => b.textContent);
  // The way the user merged last is picked, and auto-merge is for what can not be merged yet.
  const ready = await of({ mergeStateStatus: "CLEAN", viewerCanEnableAutoMerge: false });
  assert.equal(ready.querySelector("select").value, "SQUASH");
  assert.deepEqual(labels(ready), ["Merge"]);
  assert.deepEqual(labels(await of({ mergeStateStatus: "CLEAN", viewerCanEnableAutoMerge: false, autoMergeRequest: { mergeMethod: "MERGE" } })), ["Merge", "Disable auto-merge"]);
  // One blocked may be behind as well, and one that is not where the repository always offers it.
  const blocked = await of({ mergeStateStatus: "BLOCKED", viewerCanEnableAutoMerge: true, viewerCanUpdateBranch: true });
  assert.match(blocked.textContent, /Merging is blocked.*\. The branch is behind main\./);
  assert.deepEqual([button(blocked, "Enable auto-merge (squash)").className, button(blocked, "Update branch").className], ["primary", ""]);
  assert.equal(button(await of({ mergeStateStatus: "BLOCKED", viewerCanUpdateBranch: false }), "Update branch"), undefined);
  assert.equal(button(await of({ mergeStateStatus: "BLOCKED", viewerCanUpdateBranch: false }), "Rebase"), undefined);
  assert.equal(button(await of({ mergeStateStatus: "CLEAN", viewerCanUpdateBranch: true }), "Update branch"), undefined);
  assert.ok(button(await of({ mergeStateStatus: "CLEAN", viewerCanUpdateBranch: true }, { allowUpdateBranch: true }), "Update branch"));
  // With a queue, one that is held is queued by itself once it is ready.
  const queue = await of({ mergeStateStatus: "BLOCKED", isMergeQueueEnabled: true, viewerCanEnableAutoMerge: true });
  assert.deepEqual([button(queue, "Add to the merge queue").className, button(queue, "Enable auto-merge").className], ["", "primary"]);

  // Whether the branch goes too is as it was left, and not asked where the repository deletes it.
  let kept;
  const tidy = await of({ mergeStateStatus: "CLEAN" }, {}, (w) => { kept = w.localStorage; });
  button(tidy, "Merge").click();
  const box = tidy.querySelector(".merging input[type=checkbox]");
  assert.equal(box.checked, false);
  box.click();
  assert.equal(kept.getItem("detente:tidy"), "on");
  const next = await of({ mergeStateStatus: "CLEAN" }, {}, (w) => w.localStorage.setItem("detente:tidy", "on"));
  button(next, "Merge").click();
  assert.equal(next.querySelector(".merging input[type=checkbox]").checked, true);
  const gone = await of({ mergeStateStatus: "CLEAN" }, { deleteBranchOnMerge: true });
  button(gone, "Merge").click();
  assert.equal(gone.querySelector(".merging input[type=checkbox]"), null);
});

test("checks the base asks for are marked, labels have their color, and Copilot is asked again", async () => {
  const run = (databaseId, name, conclusion) => ({ __typename: "CheckRun", databaseId, name, status: "COMPLETED", conclusion });
  const rolled = (nodes) => ({ nodes: [{ commit: { statusCheckRollup: { state: "FAILURE", contexts: { totalCount: nodes.length, nodes } } } }] });
  const review = (login, __typename) => ({ databaseId: login.length, state: "COMMENTED", author: { login, __typename } });
  const p = pull({
    commits: rolled([run(1, "extra", "FAILURE"), run(2, "test", "FAILURE"), { __typename: "StatusContext", context: "ci", state: "SUCCESS" }]),
    required: rolled([{ databaseId: 1, isRequired: false }, { databaseId: 2, isRequired: true }, { context: "ci", isRequired: true }, null]),
    labels: { nodes: [{ name: "bug", color: "ff0000" }] }, reviewRequests: { nodes: [] }, latestOpinionatedReviews: { nodes: [] },
    latestReviews: { nodes: [review("copilot-pull-request-reviewer", "Bot"), review("other-app", "Bot"), review("cy", "User")] },
  });
  const given = { ...answers(p, [file("a.rs")]), "/api/pull/o/r/7/act": [], "/api/pull/o/r/7/labels": [{ name: "docs", color: "00ff00" }] };
  const { view, window, sent } = await page("/pr/o/r/7", given);
  const card = (name) => [...view.querySelectorAll("details.card")].find((c) => c.querySelector("summary").textContent.startsWith(name));
  assert.deepEqual([...card("Checks").querySelectorAll(".check")].map((c) => c.firstChild.textContent), ["test failed required", "extra failed", "ci passed required"]);
  const [label] = detail(view, "Labels").querySelectorAll(".label .tag");
  assert.deepEqual([label.textContent, label.style.getPropertyValue("--label")], ["bug", "#ff0000"]);
  assert.deepEqual([...view.querySelectorAll("[aria-label$='to review again']")].map((b) => b.getAttribute("aria-label")),
    ["Ask Copilot to review again", "Ask cy to review again"], "GitHub takes no other app");
  assert.deepEqual([...detail(view, "Reviewers").querySelectorAll(".check")].map((c) => c.firstChild.textContent), ["Copilot commented", "other-app commented", "cy commented"]);
  view.querySelector("[aria-label='Ask Copilot to review again']").click();
  await settle(window);
  assert.deepEqual(sent.at(-1).body, { action: "reviewers", reviewers: ["copilot-pull-request-reviewer[bot]"] });
});

test("a check that failed for those before it in its run comes after them, though it is asked for", async () => {
  const at = (minute) => `2026-12-20T01:${minute}:00Z`;
  const run = (databaseId, name, of, from, to) => ({ __typename: "CheckRun", databaseId, name, status: "COMPLETED", conclusion: "FAILURE",
    startedAt: at(from), completedAt: at(to), checkSuite: of && { workflowRun: { databaseId: of } } });
  const rolled = (nodes) => ({ nodes: [{ commit: { statusCheckRollup: { state: "FAILURE", contexts: { totalCount: nodes.length, nodes } } } }] });
  const p = pull({
    commits: rolled([run(1, "gate", 5, 20, 21), run(2, "linux", 5, 10, 15), run(3, "other run", 6, 30, 31), run(4, "macos", 5, 12, 20), run(5, "of an app", null, 40, 41)]),
    required: rolled([{ databaseId: 1, isRequired: true }, { databaseId: 3, isRequired: true }]),
  });
  const { view } = await page("/pr/o/r/7", answers(p, [file("a.rs")]));
  assert.deepEqual([...card(view, "Checks").querySelectorAll(".check")].map((c) => c.firstChild.textContent),
    ["other run failed required", "linux failed", "macos failed", "of an app failed", "gate failed required"]);
});

test("GitHub's own reviewer has the name GitHub shows", async () => {
  const [bot, rest] = ["copilot-pull-request-reviewer", "copilot-pull-request-reviewer[bot]"].map((login) => ({ __typename: "Bot", login, avatarUrl: "https://avatars.example/in/9?v=4" }));
  const p = pull({ comments: { totalCount: 1, nodes: [said("<p>one</p>", { author: bot })] }, reviews: { totalCount: 1, nodes: [{ submittedAt: when, state: "COMMENTED", bodyHTML: "<p>two</p>", author: rest }] },
    reviewRequests: { nodes: [{ requestedReviewer: bot }] },
    timelineItems: { pageInfo: {}, nodes: [{ __typename: "ReviewRequestedEvent", createdAt: when, actor: { login: "ann" }, requestedReviewer: bot }] } });
  const { view } = await page("/pr/o/r/7", answers(p, [file("a.rs")]));
  assert.match(view.textContent, /ann asked Copilot to review/);
  assert.match(detail(view, "Reviewers").textContent, /Copilot requested/);
  assert.equal([...view.querySelectorAll(".said .about-it")].filter((about) => /^Copilot, /.test(about.textContent)).length, 2);
  assert.doesNotMatch(view.textContent, /copilot-pull/);
});

test("a suggestion holding code blocks is read and written whole", async () => {
  const { made } = await page("/", { "/api/me": [401, {}], "/api/pulls": [401, {}] });
  const code = "```js\nlet a;\n```";
  assert.equal(made.fenced("a", "suggestion"), "```suggestion\na\n```");
  assert.equal(made.fenced(code, "suggestion"), `\`\`\`\`suggestion\n${code}\n\`\`\`\``);
  const of = made.suggestionOf;
  assert.equal(of(`Like this:\r\n${made.fenced(code, "suggestion")}\r\nok?`), `${code}\n`);
  assert.equal(of("~~~ suggestion\nx\n~~~"), "x\n");
  assert.equal(of("  ```suggestion\n    x\n  ```"), "  x\n");
  assert.equal(of("```suggestion\n```"), "", "the lines are taken out");
  assert.equal(of("```rust\nx\n```\n```suggestion\ny\n```"), "y\n");
  assert.equal(of("> ```suggestion\n> x\n> ```\n\n```suggestion\ny\n```"), "y\n", "one that is quoted is another's");
  // Shown as text, not suggested.
  for (const text of ["````md\n```suggestion\nx\n```\n````", "> ```suggestion\n> x\n> ```", "write ```suggestion x``` there", "```suggestion\nx", "", null]) {
    assert.equal(of(text), null, text);
  }
});

test("a suggestion that does not show, or is one of several, is not offered", async () => {
  const { made } = await page("/", { "/api/me": [401, {}], "/api/pulls": [401, {}] });
  const of = made.suggestionOf;
  const y = "```suggestion\ny\n```";
  for (const text of [
    `Looks good.\n<!--\n${y}\n-->`, `Looks good.\n\n<!-- a --> <!-- b\n\n${y}\n\n-->`, `- <!--\n  ${y.replaceAll("\n", "\n  ")}\n  -->`,
    `<div>\n${y}\n</div>`, `<br>\n${y}`, `<div> \`<!--\` \n\n${y}\n\n-->`, `<div>\n<!--\n\n${y}\n\n-->`, `<script>\n\n${y}\n\n</script>`, `<?\n>\n${y}\n?>`,
    // A comment never ended goes on to the end.
    `<!--\n${y}`,
  ]) {
    assert.equal(of(text), null, text);
    // Beside one that shows neither is, as which of them is meant can not be told.
    assert.equal(of(`\`\`\`suggestion\nx\n\`\`\`\n${text}`), null, text);
  }
  assert.equal(of(`${y}\n\n- \`\`\`suggestion\n  x\n  \`\`\``), null);
  for (const text of [
    `<!-- a note -->\n${y}`, `<!--\na note\n-->\n${y}`, `write \`<!--\` here:\n${y}`, `<details>\n\n${y}\n\n</details>`, `<pre>x</pre>\n${y}`,
    `use <b>this</b>\n${y}`, `see <https://a.b/c>\n${y}`, `a list:\n1. one\n2. two\n\n${y}\n<!-- done`,
  ]) assert.equal(of(text), "y\n", text);
  // However it is written it is read at once.
  const from = Date.now();
  for (const part of ["<!--", "`", "<a ", "- ", "> ", "<!-- --> "]) of(part.repeat(65536 / part.length));
  assert.ok(Date.now() - from < 1000);
});

test("several suggestions are one commit, and later ones move with the lines committed", async () => {
  const suggests = (id, line, text, extra = {}) => thread({
    id, line, comments: { totalCount: 1, nodes: [said("<p>use this</p>", { id: `PRRC_${id}`, body: `\`\`\`suggestion\n${text}\`\`\`` })] }, ...extra,
  });
  const nodes = [suggests("t1", 2, "one\nmore\n", { startLine: 1 }), suggests("t2", 3, "a\nb\nc\n"), suggests("t3", 21, ""), suggests("t4", 21, "z\n")];
  const given = answers(pull({ headRefOid: COMMIT, reviewThreads: { totalCount: 4, nodes } }), [file("a.rs")]);
  const [first, second] = ["d".repeat(40), "e".repeat(40)];
  given["/api/pull/o/r/7/suggestions"] = { commit: first };
  const { view, sent, window } = await page("/pr/o/r/7", given);
  const boxes = [...view.querySelectorAll(".thread")];
  const strip = view.querySelector(".batch");
  assert.equal(strip.hidden, true);
  button(boxes[0], "Add to batch").click();
  button(boxes[1], "Add to batch").click();
  button(boxes[2], "Add to batch").click();
  assert.match(strip.textContent, /3 suggestions to commit/);
  button(strip, "Commit as one").click();
  assert.match(strip.textContent, /a\.rs, lines 1-2one\nmore\na\.rs, line 3a\nb\nc\na\.rs, line 21, removedCommit these 3 suggestions\?/);
  // What is asked is of those that were shown.
  button(boxes[2], "Remove from batch").click();
  assert.equal(strip.querySelector(".sure"), null);
  assert.match(strip.textContent, /2 suggestions to commit/);
  button(strip, "Commit as one").click();
  button(strip, "Commit").click();
  await settle(window);
  assert.deepEqual(sent.at(-1).body, { commit: COMMIT, items: [
    { path: "a.rs", start: 1, end: 2, text: "one\nmore\n" }, { path: "a.rs", start: 3, end: 3, text: "a\nb\nc\n" }] });
  assert.equal(strip.hidden, true);
  assert.ok(button(boxes[0], "Committed").disabled && button(boxes[1], "Committed").disabled);
  // Two lines were added above it, and the branch is at the commit made.
  given["/api/pull/o/r/7/suggestions"] = { commit: second };
  button(boxes[2], "Commit suggestion").click();
  assert.match(boxes[2].querySelector(".sure").textContent, /^Remove line 21\?/);
  button(boxes[2], "Commit").click();
  await settle(window);
  assert.deepEqual(sent.at(-1).body, { commit: first, items: [{ path: "a.rs", start: 23, end: 23, text: "" }] });
  // Another for the same lines is not sent.
  const before = sent.length;
  button(boxes[3], "Commit suggestion").click();
  button(boxes[3], "Commit").click();
  await settle(window);
  assert.equal(sent.length, before);
  assert.match(boxes[3].textContent, /Another suggestion for these lines was committed/);
});

test("once a suggestion is committed, the checks and the merge box are of the commit made", async () => {
  const checks = (totalCount, state) => ({ totalCount, nodes: [{ commit: { statusCheckRollup: state && { state, tally: state, contexts: { nodes: [
    { __typename: "CheckRun", name: "ci", status: state === "SUCCESS" ? "COMPLETED" : "IN_PROGRESS", conclusion: state === "SUCCESS" ? state : null }] } } } }] });
  const nodes = [thread({ id: "t1", line: 2, comments: { totalCount: 1, nodes: [said("<p>use this</p>", { id: "PRRC_1", body: "```suggestion\nx\n```" })] } })];
  const p = pull({ id: "P1", headRefOid: COMMIT, reviewThreads: { totalCount: 1, nodes }, mergeable: "MERGEABLE", mergeStateStatus: "CLEAN", commits: checks(1, "SUCCESS"),
    repository: { viewerPermission: "WRITE", squashMergeAllowed: true } });
  const made = "d".repeat(40);
  const given = { ...answers(p, [file("a.rs")]), "/api/pull/o/r/7/suggestions": { commit: made } };
  const waits = [];
  const { view, window, sent } = await page("/pr/o/r/7", given, (w) => {
    const real = w.setTimeout.bind(w);
    w.setTimeout = (f, ms) => (ms >= 1000 && ms < 60000 ? waits.push([f, ms]) : real(f, ms));
  });
  const merge = view.querySelector("#merge");
  assert.match(merge.textContent, /Ready to merge\..*Squash 1 commit/);
  assert.match(view.querySelector(".glance").textContent, /Checks passed.*Ready to merge/);
  const box = view.querySelector(".thread");
  button(box, "Commit suggestion").click();
  button(box, "Commit").click();
  await settle(window);
  // GitHub still answers with the commit before.
  const unknown = /GitHub is working out whether it can be merged\./;
  assert.match(merge.textContent, unknown);
  assert.doesNotMatch(merge.textContent, /1 commit/);
  assert.doesNotMatch(view.querySelector(".glance").textContent, /Checks|Ready/);
  assert.deepEqual(waits.map(([, ms]) => ms), [2000]);
  given["/api/pull/o/r/7"] = { ...p, headRefOid: made, mergeStateStatus: "UNSTABLE", commits: checks(2, "PENDING") };
  waits[0][0]();
  await settle(window);
  assert.match(merge.textContent, /Some checks are still running\..*Squash 2 commits/);
  assert.match(view.querySelector(".glance").textContent, /Checks running.*Can be merged/);
  assert.equal(waits.length, 1);
  button(merge, "Squash 2 commits and merge").click();
  given["/api/pull/o/r/7/act"] = { merged: true };
  button(merge, "Merge").click();
  await settle(window);
  assert.equal(sent.at(-1).body.commit, made);
});

test("a push is told of at once when a merge or a review shows it, and merging waits for a reload", async () => {
  const repository = { viewerPermission: "WRITE", squashMergeAllowed: true };
  const p = pull({ id: "P1", headRefOid: COMMIT, reviewDecision: null, mergeable: "MERGEABLE", mergeStateStatus: "CLEAN", viewerCanUpdateBranch: true, commits: { totalCount: 2, nodes: [] },
    repository: { ...repository, allowUpdateBranch: true } });
  const given = { ...answers(p, [file("a.rs")]), "/api/pull/o/r/7/act": [502, { error: "GitHub said 409 Conflict: Head branch was modified.", kind: "failed" }] };
  const { view, window } = await page("/pr/o/r/7", given);
  const banner = view.querySelector(".banner");
  const merge = view.querySelector("#merge");
  assert.ok(button(merge, "Update branch"));
  // It is of another reason while the page has the newest commit.
  const press = async () => {
    button(merge, "Squash 2 commits and merge").click();
    button(merge, "Merge").click();
    await settle(window);
  };
  await press();
  assert.match(merge.textContent, /^MergeReady to merge\..*Head branch was modified\./);
  assert.ok(banner.hidden);
  given["/api/pull/o/r/7"] = { ...p, headRefOid: "d".repeat(40) };
  await press();
  assert.match(merge.textContent, /New commits were pushed\. Reload before you merge\..*New commits were pushed, so it was not merged\./);
  assert.deepEqual([button(merge, "Squash 2 commits and merge"), button(merge, "Update branch")], [undefined, undefined]);
  assert.match(banner.textContent, /^New commits were pushed\. Reload/);
  assert.equal(banner.hidden, false);
  button(merge, "Reload").click();
  await settle(window);
  assert.match(view.querySelector("#merge").textContent, /^MergeReady to merge\./);

  given["/api/pull/o/r/7"] = { ...p, headRefOid: "e".repeat(40) };
  given["/api/pull/o/r/7/review"] = { state: "APPROVED" };
  button(view.querySelector("#review"), "Approve").click();
  await settle(window);
  assert.match(view.querySelector("#review").textContent, /You approved this\./);
  assert.equal(view.querySelector(".banner").hidden, false);
});

test("changes asked for where no rule needs a review are said beside that it can be merged", async () => {
  const asks = (authorCanPushToRepository) => pull({ reviewDecision: null, commits: null, reviewThreads: { totalCount: 0, nodes: [] }, mergeable: "MERGEABLE", mergeStateStatus: "CLEAN", repository: { viewerPermission: "WRITE", squashMergeAllowed: true },
    latestOpinionatedReviews: { nodes: [{ state: "CHANGES_REQUESTED", authorCanPushToRepository, author: { login: "bo" } }] } });
  const said = async (p) => {
    const { view } = await page("/pr/o/r/7", answers(p, [file("a.rs")]));
    return [[...view.querySelectorAll(".glance button")].map((b) => b.textContent), view.querySelector("#merge .stands").textContent];
  };
  assert.deepEqual(await said(asks(true)), [["Changes requested", "Can be merged"], "Can be merged, though changes were requested."]);
  assert.deepEqual(await said(asks(false)), [["Ready to merge"], "Ready to merge."], "of one whose review does not count");
});

test("a suggestion on lines that start with a removed one is not offered", async () => {
  const of = (id, startDiffSide) => thread({ id, line: 3, startLine: 2, startDiffSide, comments: { totalCount: 1, nodes: [
    said("<p>use this</p>", { id: `PRRC_${id}`, body: "```suggestion\nx\n```" })] } });
  const nodes = [of("both", "RIGHT"), of("mixed", "LEFT")];
  const { view } = await page("/pr/o/r/7", answers(pull({ headRefOid: COMMIT, reviewThreads: { totalCount: 2, nodes } }), [file("a.rs")]));
  const offers = [...view.querySelectorAll(".thread")].map((box) => ["Commit suggestion", "Add to batch", "Suggest a change"].map((label) => Boolean(button(box, label))));
  assert.deepEqual(offers, [[true, true, true], [false, false, false]]);
});

test("a suggestion is committed as an edit of its comment left it", async () => {
  const block = (text) => `\`\`\`suggestion\n${text}\n\`\`\``;
  const nodes = [block("old"), "Why?", block("third")].map((body, i) => thread({ id: `t${i}`, line: i + 1, comments: { totalCount: 1, nodes: [
    said("<p>use this</p>", { id: `PRRC_${i}`, body, viewerCanUpdate: true, viewerCanDelete: true })] } }));
  const given = answers(pull({ headRefOid: COMMIT, reviewThreads: { totalCount: 3, nodes } }), [file("a.rs")]);
  for (const i of [0, 1]) given[`/api/comment/PRRC_${i}/edit`] = { bodyHTML: "<p>edited</p>" };
  given["/api/comment/PRRC_2/delete"] = { deleted: true };
  given["/api/pull/o/r/7/suggestions"] = { commit: "d".repeat(40) };
  const { view, sent, window } = await page("/pr/o/r/7", given);
  const boxes = [...view.querySelectorAll(".thread")];
  const strip = view.querySelector(".batch");
  const press = async (root, label) => {
    button(root, label).click();
    await settle(window);
  };
  const edit = async (box, text) => {
    await press(box, "Edit");
    write(window, box.querySelector(".said textarea"), text);
    await press(box, "Save");
  };
  await press(boxes[0], "Add to batch");
  await press(boxes[2], "Add to batch");
  await press(boxes[0], "Commit suggestion");
  await edit(boxes[0], block("new"));
  assert.equal(boxes[0].querySelector(".sure"), null, "what was asked was of the lines before");
  assert.match(strip.textContent, /^2 suggestions to commit/);
  // That of a comment deleted goes with it.
  await press(boxes[2], "Delete");
  await press(boxes[2].querySelector(".sure"), "Delete");
  await press(strip, "Commit as one");
  assert.match(strip.textContent, /^a\.rs, line 1new\nPut this in place of line 1\?/);
  await press(strip, "Commit");
  assert.deepEqual(sent.at(-1).body.items, [{ path: "a.rs", start: 1, end: 1, text: "new\n" }]);
  // One an edit adds is offered, and one it takes away is not.
  assert.equal(button(boxes[1], "Commit suggestion"), undefined);
  await edit(boxes[1], block("mine"));
  await press(boxes[1], "Add to batch");
  assert.ok(button(boxes[1], "Commit suggestion") && !strip.hidden);
  await edit(boxes[1], "Never mind.");
  assert.deepEqual([button(boxes[1], "Commit suggestion"), button(boxes[1], "Remove from batch"), strip.hidden], [undefined, undefined, true]);
});
