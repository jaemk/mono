// Drives the page script in jsdom with a fake server.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { JSDOM } from "jsdom";

const app = createRequire(import.meta.url)("../../assets/app.js");
const html = readFileSync(new URL("../../assets/index.html", import.meta.url), "utf8");

/** The page at `path`, its requests answered by `answers`: a body, or `[status, body]`. */
async function page(path, answers, prepare = () => {}) {
  const { window } = new JSDOM(html, { url: `https://detente.example${path}` });
  const asked = [];
  window.fetch = async (url, options = {}) => {
    asked.push(`${options.method || "GET"} ${url}`);
    const answer = answers[url] ?? [404, { error: `no ${url}` }];
    const [status, body] = Array.isArray(answer) && typeof answer[0] === "number" ? answer : [200, answer];
    return { ok: status < 300, status, json: async () => body };
  };
  const scrolled = [];
  window.Element.prototype.scrollIntoView = function () { scrolled.push(this); };
  prepare(window);
  const made = app(window);
  await made.started;
  const view = window.document.getElementById("view");
  const bar = window.document.getElementById("bar");
  return { window, made, view, bar, asked, scrolled };
}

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
  baseRefName: "main", headRefName: "fix", additions: 3, deletions: 1, changedFiles: 3,
  reviewDecision: "CHANGES_REQUESTED", mergeable: "CONFLICTING",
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
  "/api/pull/o/r/7": p, "/api/pull/o/r/7/files?page=1": files, "/api/pull/o/r/7/viewed": viewed,
});

test("patches are read into numbered rows", async () => {
  const { made } = await page("/", { "/api/me": [401, {}], "/api/pulls": [401, {}] });
  const rows = made.parsePatch(PATCH);
  assert.deepEqual(rows.map((r) => [r.kind, r.was, r.now]), [
    ["@", undefined, undefined], [" ", 1, 1], ["-", 2, undefined], ["+", undefined, 2], ["+", undefined, 3],
    ["@", undefined, undefined], ["-", 20, undefined], ["+", undefined, 21],
  ]);
  assert.deepEqual([rows[0].skipped, rows[5].skipped, rows[5].text], [0, 17, "fn f() {"]);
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
  const { view, window, made, asked } = await page("/", {
    "/api/me": { login: "me", repositories: "https://github.com/apps/x/installations/new" },
    "/api/pulls": { requested: { issueCount: 3, nodes: [row(1), {}, row(2, { isDraft: true, author: null })] }, mine: { issueCount: 1, nodes: [row(3)] }, reviewed: none },
    "/logout": [204, {}],
  });
  const links = [...view.querySelectorAll("a.row")].map((a) => a.getAttribute("href"));
  assert.deepEqual(links, ["/pr/o/r/1", "/pr/o/r/2", "/pr/o/r/3"]);
  assert.match(view.textContent, /Waiting for your review \(3\).*checks failed.*1 more on GitHub.*Yours \(1\)/s);
  assert.doesNotMatch(view.textContent, /Reviewed by you/);
  assert.equal(made.named("https://github.com/o/r.rs/pull/12/files"), "/pr/o/r.rs/12");
  assert.equal(made.named(" o/r#12 "), "/pr/o/r/12");
  assert.equal(made.named("https://evil.example/o/r/pull/1"), null);
  const input = view.querySelector("input");
  input.value = "nonsense";
  view.querySelector("form").dispatchEvent(new window.Event("submit", { cancelable: true }));
  assert.match(input.validationMessage, /Not a pull request/);
  input.dispatchEvent(new window.Event("input"));
  assert.equal(input.validationMessage, "");
  view.querySelector("header button").click();
  await new Promise((r) => window.setTimeout(r, 5));
  assert.ok(asked.includes("POST /logout"));
});

test("a pull request shows its facts, checks, and conversation", async () => {
  const { view } = await page("/pr/o/r/7", answers(pull(), [file("a.rs")]));
  assert.match(view.querySelector("h1").textContent, /Fix <b>it<\/b> #7/);
  assert.match(view.querySelector("header").textContent, /fix -> main.*3 files.*conflicts/s);
  const checks = [...view.querySelectorAll(".check")].map((c) => c.textContent);
  assert.deepEqual(checks, ["test failed", "slow running", "lint passed", "ghost approved", "me requested", "core requested"]);
  const talk = [...view.querySelectorAll("details.card")].at(-1);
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
  const files = [file("a.rs"), file("b.rs", { from: "c.rs" }), file("logo.png", { patch: undefined })];
  const { view, bar, scrolled } = await page("/pr/o/r/7",
    answers(pull({ reviewThreads: { totalCount: 5, nodes: threads } }), files, ["b.rs"]));
  const [a, b, logo] = view.querySelectorAll(".file");
  assert.equal(a.querySelector(".thread").previousSibling.textContent, "2TWO");
  assert.equal(a.querySelector("script"), null, "code is text");
  assert.match(a.textContent, /17 unchanged lines fn f\(\) \{/);
  assert.match(b.querySelector("button").textContent, /c\.rs -> b\.rs.*viewed/);
  const closed = (f) => f.querySelector(".diff").hidden;
  assert.deepEqual([closed(a), closed(b), closed(logo)], [false, true, true]);
  logo.querySelector("button").click();
  assert.match(logo.querySelector(".diff").textContent, /binary or too large/);
  a.querySelector("button").click();
  assert.equal(closed(a), true);
  assert.match(view.textContent, /2 more review threads are on GitHub/);

  // The bar goes through the open comments, around, and to the files not viewed.
  const [comment, next] = bar.querySelectorAll("button");
  assert.deepEqual([comment.textContent, next.textContent], ["Next comment (2)", "Next file (2)"]);
  comment.click(); comment.click(); comment.click();
  assert.deepEqual(scrolled.map((s) => s.closest(".file")), [a, b, a]);
  assert.deepEqual([closed(a), closed(b)], [false, false]);
  next.click();
  assert.equal(scrolled.at(-1), a);
});

test("files come a hundred at a time, and their rows as they come near", async () => {
  const many = Array.from({ length: 100 }, (_, i) => file(`f${i}.rs`));
  const given = answers(pull({ changedFiles: 101, reviewThreads: { totalCount: 0, nodes: [] } }), many, [500, {}]);
  given["/api/pull/o/r/7/files?page=2"] = [file("last.rs", { additions: 5000 })];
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
  assert.equal(view.querySelector("[role=status]"), null);
  assert.equal(files[100].querySelector(".diff").hidden, true, "a large file waits to be opened");
  assert.equal(files[3].querySelectorAll(".ln").length, 0);
  seen([{ target: files[3], isIntersecting: true }, { target: files[4], isIntersecting: false }]);
  assert.equal(files[3].querySelectorAll(".ln").length, 6);
  assert.equal(files[4].querySelectorAll(".ln").length, 0);
  const [comment, next] = bar.querySelectorAll("button");
  assert.equal(comment.disabled, true);

  // Going to a file makes the rows of those before it, so it is not moved away after.
  files.forEach((f, i) => { f.getBoundingClientRect = () => ({ top: i < 50 ? -1 : 9 }); });
  next.click();
  assert.equal(scrolled.at(-1), files[50]);
  assert.equal(files[49].querySelectorAll(".ln").length, 6);
  assert.equal(files[51].querySelectorAll(".ln").length, 0);
});
