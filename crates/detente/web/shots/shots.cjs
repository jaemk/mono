// Draws the pages of detente.sh on a phone (or a `small` one, or `wide`) from
// fixture.json, a public pull request cut short, so a change to them can be looked at. On a
// phone it says what does not fit (layout.cjs), and fails. Run by bin/detente-shots.sh:
//   node shots.cjs OUT_DIR [light|dark] [phone|small|turned|wide]
const { chromium, devices } = require("playwright-core");
const fs = require("fs");
const path = require("path");
const { layout } = require("./layout.cjs");

const assets = path.join(__dirname, "../../assets");
const fixture = JSON.parse(fs.readFileSync(path.join(__dirname, "fixture.json"), "utf8"));
const [out, scheme = "light", size = "phone"] = process.argv.slice(2);
const kinds = { js: "text/javascript", css: "text/css", html: "text/html", svg: "image/svg+xml", png: "image/png" };

const RUN = {
  id: 9, workflow: "release", number: 41, title: "release `2.90.0`", attempt: 1, event: "push", state: "WAITING", branch: "trunk",
  head: "c".repeat(40), actor: { login: "ann" }, startedAt: new Date(Date.now() - 12 * 60e3).toISOString(), url: "https://github.com", pulls: [7],
};
const job = (id, name, state, from, to, steps = []) => ({ id, name, state, steps,
  startedAt: from && `2026-12-20T01:${from}Z`, completedAt: to && `2026-12-20T01:${to}Z` });
const step = (name, state, from, to) => ({ ...job(0, name, state, from, to), id: undefined, steps: undefined });
const JOBS = [
  job(1, "check", "SUCCESS", "00:00", "04:12", [step("Checkout", "SUCCESS", "00:00", "00:03"), step("Run the tests", "SUCCESS", "00:03", "04:12")]),
  job(2, "binaries (macos-15)", "FAILURE", "04:13", "09:40", [step("Checkout", "SUCCESS", "04:13", "04:16"), ...["Install the toolchain", "Restore the cache", "Install what it links to"].map((name) => step(name, "SUCCESS", "04:16", "04:16")), step("Build the binaries for every target and sign them", "FAILURE", "04:16", "09:40"), step("Upload", "SKIPPED", "09:40", "09:40")]),
  job(3, "docs", "SKIPPED", "04:13", "04:13"), job(4, "publish", "WAITING"), job(5, "binaries (windows-2025)", "CANCELLED", "04:13", "09:41", [step("Checkout", "SUCCESS", "04:13", "04:16"), step("Build the binaries for every target and sign them", "CANCELLED", "04:16", "09:41")]),
];
const ENDED = { ...RUN, id: 8, workflow: "ci", number: 310, state: "SUCCESS", title: "Speed up skill install", branch: "skills", event: "pull_request", updatedAt: new Date(Date.now() - 60e3).toISOString() };
const LEFT = [["gh_2.90.0_macOS_universal", 14155776, false], ["test-results", 20480, false], ["coverage", 1024, true]]
  .map(([name, size, expired]) => ({ name, size, expired, url: "https://github.com/cli/cli/actions/runs/8/artifacts/1" }));
const GATES = [
  { environment: 3, name: "release", canApprove: true, wait: 0, reviewers: ["me"] },
  { environment: 4, name: "homebrew", canApprove: false, wait: 0, reviewers: ["bo", "ops"] },
];

// What the fixture's pull request was cut without.
Object.assign(fixture.pull, {
  viewerCanSubscribe: true, viewerSubscription: "SUBSCRIBED", locked: false, milestone: { number: 1, title: "2.90" },
  linked: { nodes: [{ number: 12, title: "Skills install one by one", state: "OPEN", repository: { nameWithOwner: "cli/cli" } }] },
  viewerCanEditFiles: true, headRef: { id: "R" }, headRepository: { nameWithOwner: "cli/cli" },
});
fixture.pull.reviews.nodes.forEach((review, i) => Object.assign(review, { id: `PRR_${i}`, url: `${fixture.pull.url}#pullrequestreview-${i}` }));

/** Its commits, newest first, and what the third says more of itself. */
const COMMITS = [
  [fixture.pull.headRefOid, "Name the account in the error when no token is found", "BagToad", 2],
  ["b".repeat(40), "Batch the blobs of `gh skill install` with GraphQL, 100 at a time, and spill the largest to disk", "BagToad", 26],
  ["e".repeat(40), "Read the tree once", "babakks", 27],
  ["f".repeat(40), "chore: update go.sum", "dependabot[bot]", 49],
  ["1".repeat(40), "Speed up skill install", "BagToad", 74],
].map(([sha, message, author, hours]) => ({ sha, message, author, date: new Date(Date.now() - hours * 3600e3).toISOString() }));
const BODY = "Every skill asked for the whole tree of the repository, which for github/awesome-copilot is 2.4 MB each time.\n\nThe tree is now read once and shared by all of them. See https://github.com/cli/cli/issues/12.";
fixture.pull.commits = { ...fixture.pull.commits, totalCount: COMMITS.length };
fixture.pull.deployed = { nodes: [{ commit: { deployments: { nodes: [
  { environment: "Preview – cli-manual", latestStatus: { state: "SUCCESS", environmentUrl: "https://cli-manual.example" } },
  { environment: "Preview – a-storybook-of-a-rather-long-name", latestStatus: { state: "FAILURE", environmentUrl: null } }] } } }] };

// It is in a stack at its address with a number of its own, and in a chain at another.
const STACKED = 15250;
const CHAINED = 15251;
const layer = (number, title, position, extra = {}) => ({ number, title, state: "OPEN", isDraft: false, base: `b${number - 1}`, branch: `b${number}`,
  checks: "SUCCESS", reviewDecision: "APPROVED", mergeable: "MERGEABLE", mergeStateStatus: "CLEAN", queued: false, stack: position ? 15260 : null, position, size: 5, behind: 0, ...extra });
const LAYERS = [
  layer(15246, "Read the accounts from the hosts file", 1, { state: "MERGED" }),
  layer(15248, "Resolve which account is meant for a repository, whatever the host", 2, { behind: 86, commits: 2 }),
  layer(STACKED, "Override the account with `GH_ACCOUNT`", 3, { commits: COMMITS.length }),
  layer(15252, "Store identities apart from tokens", 4, { checks: "PENDING", reviewDecision: "REVIEW_REQUIRED", mergeStateStatus: "BLOCKED" }),
  layer(15253, "Pick the account by the repository's owner", 5, { isDraft: true, checks: "FAILURE", reviewDecision: null, mergeStateStatus: "DRAFT" }),
];
const STACK = { number: 15260, base: "trunk", offered: null, layers: LAYERS, branches: [] };
const CHAIN = { number: null, base: "trunk", branches: [], offered: { action: "link", pulls: [15250, CHAINED] },
  layers: [layer(15250, LAYERS[2].title, null), layer(CHAINED, "Name the account in `gh auth status`", null)] };
const RULES = { mergeCommitAllowed: true, squashMergeAllowed: true, rebaseMergeAllowed: true, autoMergeAllowed: true, viewerPermission: "WRITE" };
/** Threads on code that is gone, two of them the reader's and one resolved. */
const OUTDATED = [["PRRT_o1", "internal/skills/installer/installer.go", false, "Can this hold more than one blob of 20 MiB at once? The cache keeps the bytes until the end."],
  ["PRRT_o2", "internal/skills/discovery/discovery.go", false, "Rename this: it is not a tree."], ["PRRT_o3", "go.mod", true, "Is this one needed?"]]
  .map(([id, path, isResolved, body]) => ({ id, path, isResolved, isOutdated: true, line: null, startLine: null, diffSide: "RIGHT", subjectType: "LINE",
    hunk: { nodes: [{ diffHunk: "@@ -40,3 +40,4 @@\n func install(opts *Options) error {\n+\tcache := map[string][]byte{}\n+\tfor _, skill := range opts.Skills {" }] },
    comments: { totalCount: 1, nodes: [{ id: `PRRC_${id}`, createdAt: fixture.pull.createdAt, body, bodyHTML: `<p>${body}</p>`, author: { login: "me" } }] } }));
/** The fixture's pull request as `number` of a stack or a chain. */
const inStack = (number) => ({ ...fixture.pull, ...(number === STACKED && { reviewThreads: { totalCount: 6, nodes: [...fixture.pull.reviewThreads.nodes, ...OUTDATED] } }), number, title: (number === STACKED ? LAYERS[2] : CHAIN.layers[1]).title, mergeable: "MERGEABLE", mergeStateStatus: "CLEAN",
  viewerLatestReview: { commit: { oid: "b".repeat(40) } }, reviewDecision: "APPROVED", latestReviews: { nodes: [{ databaseId: 9, state: "APPROVED", author: { login: "babakks" } }] }, latestOpinionatedReviews: null, isDraft: false, state: "OPEN", repository: { ...fixture.pull.repository, ...RULES }, baseRefName: "b15248",
  // One with nowhere to break, as many are named.
  ...(number === CHAINED && { baseRefName: "feature_add_user_authentication_flow_v2", headRef: { id: "R1" }, isCrossRepository: false }),
  stackEntry: number === STACKED ? { position: 3, stack: { number: 15260, size: 5 } } : null });
// The lists show where one is in its stack.
Object.assign(fixture.pulls.reviewed.nodes[1], { state: "OPEN", headRefOid: "b".repeat(40), viewerLatestReview: { commit: { oid: "a".repeat(40) } } });
fixture.pulls.requested.nodes[0].stackEntry = { position: 3, stack: { size: 5 } };
// It and the two after it are each into the branch of the next.
fixture.pulls.requested.nodes.slice(0, 3).forEach((pull, i) => Object.assign(pull, { state: "OPEN", headRefName: `part-${i}`, baseRefName: `part-${i + 1}` }));

/** The commit of the base that the pull request's changes start at, now and when it was reviewed. */
const STARTS = "d".repeat(40);
/** The changes since the review: of lines the pull request changes, and of one the base does. */
const SINCE = (() => {
  const [first] = fixture.files;
  const head = (kind, from, to = from) => first.patch.split("\n").slice(from - 1079, to - 1078).map((line) => kind + line.slice(1));
  const patch = ["@@ -12,3 +12,4 @@ import (", ' \t"net/http"', '+\t"os"', ' \t"path/filepath"', ' \t"testing"',
    "@@ -1083,7 +1084,8 @@ func TestDiscoverSkillsWithOptions(t *testing.T) {", ...head(" ", 1084, 1086),
    '-\t\treg.Register(httpmock.REST("GET", "repos/monalisa/octocat-skills/git/trees/HEAD"),', ...head("+", 1087, 1088), ...head(" ", 1089, 1091)].join("\n");
  return { files: [{ ...first, additions: 3, deletions: 1, patch }, { ...first, path: "go.mod" }], diverged: true, base: "b".repeat(40) };
})();

// One held up: by a check its base asks for, a review, and the base's own commits.
const HELD = 15240;
const SUGGESTED = "```suggestion\n\t// Named so that the account is told of when no token is found for it, however long the line is.\n\tif err := opts.Check(account); err != nil {\n\t\treturn err\n\t}\n```";
const [checked] = fixture.pull.commits.nodes;
const held = () => {
  const { contexts } = checked.commit.statusCheckRollup;
  const job = (c, databaseId, conclusion) => ({ ...c, databaseId, conclusion, checkSuite: { workflowRun: { databaseId: 9 } } });
  const nodes = contexts.nodes.map((c, i) => (i === 2 ? job(c, 77, "FAILURE") : i > 2 && i < 6 ? job(c, 77 + i, "CANCELLED") : c));
  const [first, ...threads] = fixture.pull.reviewThreads.nodes;
  // One waits for the reader, who asked in it.
  const [asked] = first.comments.nodes;
  const suggests = { ...first, comments: { totalCount: 1, nodes: [{ ...asked, id: "PRRC_s", body: SUGGESTED }] } };
  const open = threads.findIndex((t) => !t.isResolved);
  if (open >= 0) threads[open] = { ...threads[open], comments: { totalCount: 2, nodes: [{ ...asked, author: { login: "me" } }, asked] } };
  const rollup = (more) => ({ totalCount: COMMITS.length, nodes: [{ commit: { statusCheckRollup: { state: "FAILURE", contexts: { totalCount: nodes.length, nodes: more } } } }] });
  return { ...fixture.pull, number: HELD, mergeStateStatus: "BLOCKED", reviewDecision: "REVIEW_REQUIRED", viewerCanUpdate: true, viewerCanEnableAutoMerge: true, viewerCanUpdateBranch: true,
    commits: rollup(nodes), required: rollup([{ databaseId: 77, isRequired: true }]), repository: { ...RULES, viewerDefaultMergeMethod: "SQUASH" },
    reviews: { totalCount: 1, nodes: [{ id: "PRR_9", state: "PENDING", bodyHTML: "", createdAt: fixture.pull.createdAt, author: { login: "bo" } }] },
    reviewThreads: { totalCount: threads.length + 2, nodes: [suggests, { ...first, id: "PRRT_was", isOutdated: true, line: null }, ...threads] },
    labels: { nodes: [{ name: "enhancement", color: "a2eeef" }, { name: "gh-skill", color: "5319e7" }] },
    latestReviews: { nodes: [{ databaseId: 8, state: "COMMENTED", author: { __typename: "Bot", login: "copilot-pull-request-reviewer" } }] }, latestOpinionatedReviews: null };
};

// The reader's own, of one commit, about which nothing was said yet.
const OWN = 15241;
const own = () => ({ ...fixture.pull, number: OWN, viewerDidAuthor: true, viewerCanUpdate: true, mergeStateStatus: "CLEAN", reviewDecision: null, repository: RULES,
  commits: { ...fixture.pull.commits, totalCount: 1 }, comments: { totalCount: 0, nodes: [] }, reviews: { totalCount: 0, nodes: [] }, reviewThreads: { totalCount: 0, nodes: [] },
  reviewRequests: { nodes: [] }, latestReviews: { nodes: [] }, latestOpinionatedReviews: null, linked: null, milestone: null, body: "It says **who** is asked." });

// Code set in by a level more, with one change among it.
const SET_IN = { path: "internal/skills/walk.go", status: "modified", additions: 8, deletions: 5, patch: `@@ -40,10 +40,13 @@ func walk(root string, visit func(string) error) error {
 \tentries, err := os.ReadDir(root)
-\tfor _, entry := range entries {
-\t\tif err := visit(entry.Name()); err != nil {
-\t\t\treturn err
-\t\t}
-\t}
+\tif err == nil {
+\t\tfor _, entry := range entries {
+\t\t\tif err := visit(entry.Name()); err != nil {
+\t\t\t\treturn fmt.Errorf("%s: %w", entry.Name(), err)
+\t\t\t}
+\t\t}
+\t}
 \treturn err
 }` };

// A file of Markdown.
const GUIDE = { path: "docs/README.md", status: "modified", additions: 1, deletions: 1, patch: "@@ -1,3 +1,3 @@\n # GitHub CLI\n \n-`gh` is GitHub in a terminal.\n+`gh` is GitHub on the command line." };

// A file that a tool wrote.
const WRITTEN = { path: "vendor/modules.txt", status: "modified", additions: 1, deletions: 1, generated: true, patch: "@@ -1,2 +1,2 @@\n-# github.com/cli/go-gh/v2 v2.12.1\n+# github.com/cli/go-gh/v2 v2.12.2\n ## explicit" };

// Files without lines: a wide picture, and one that GitHub lists without its diff.
const BARE = [{ path: "docs/skills.png", status: "modified", additions: 0, deletions: 0, patch: null },
  { path: "internal/skills/testdata/trees.go", status: "modified", additions: 2957, deletions: 642, patch: null }];
const PICTURE = `<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="400"><rect width="1200" height="400" fill="hsl(200 60% 55%)"/></svg>`;

// Code set in deep, by 4 spaces a level, far into its file.
const DEEP = { path: "script/label_assets.py", status: "modified", additions: 4, deletions: 1, patch: `@@ -162,9 +162,12 @@ def label_assets(paths, labels, dry_run=False):
     for path in paths:
         for label in labels:
             try:
-                asset = upload(path, label, timeout=30)
+                asset = upload(path, label, timeout=30, retries=3, checksum=digests[path])
+                if asset.state != "uploaded":
+                    for other in asset.release.assets_named(label):
+                        raise AssetError(f"{path} was not uploaded as {label}")
             except AssetError as error:
                 failed.append((path, label, error))
     return failed` };
const { author, comments, createdAt, bodyHTML } = fixture.pull;
const TASKS = [["x", "Read the tree once"], [" ", "Batch the blobs with GraphQL, 100 at a time, and spill the largest ones to disk"], [" ", "Say how far along it is"]];
const ISSUE = {
  id: "I1", number: 12, title: "Skills install one by one", url: "https://github.com/cli/cli/issues/12", state: "OPEN", createdAt, author, comments,
  bodyHTML: `<p>A skill of 565 files takes over three minutes.</p><ul class="contains-task-list">${TASKS.map(([on, what]) => `<li class="task-list-item"><input type="checkbox" disabled class="task-list-item-checkbox"${on === "x" ? " checked" : ""}> ${what}</li>`).join("")}</ul>`,
  viewerCanUpdate: true, viewerCanSubscribe: true, viewerSubscription: "SUBSCRIBED", locked: false, repository: { viewerPermission: "WRITE" },
  body: TASKS.map(([on, what]) => `- [${on}] ${what}`).join("\n"),
  assignees: { nodes: [{ login: "bo" }] }, labels: { nodes: [{ name: "enhancement", color: "a2eeef" }] }, issueType: { name: "Feature" },
  reactionGroups: [["THUMBS_UP", 12, true], ["ROCKET", 3, false]].map(([content, totalCount, viewerHasReacted]) => ({ content, viewerHasReacted, reactors: { totalCount } })),
  linkedBranches: { nodes: [{ ref: { name: "bagtoad/12-skills-install-one-by-one", repository: { nameWithOwner: "cli/cli" } } }] },
  blockedBy: { totalCount: 1, nodes: [{ number: 9, title: "Read trees in one request", state: "OPEN", repository: { nameWithOwner: "cli/cli" } }] },
  timelineItems: { nodes: [{ __typename: "AssignedEvent", createdAt, actor: author, assignee: { login: "bo" } }, { __typename: "MilestonedEvent", createdAt, actor: author, milestoneTitle: "2.90" }] },
};

/** An issue where more happened and was hidden than said. */
const LONG = (() => {
  const day = (n) => new Date(Date.now() - (60 - n) * 24 * 3600e3).toISOString();
  const said = (n, login, body, why) => ({ id: `IC_l${n}`, url: `https://github.com/cli/cli/issues/44930#issuecomment-${n}`, createdAt: day(n), author: { login }, bodyHTML: `<p>${body}</p>`, body,
    isMinimized: Boolean(why), minimizedReason: why, viewerCanMinimize: true, reactionGroups: [] });
  const event = (n, kind, login, more) => ({ __typename: `${kind}Event`, createdAt: day(n), actor: { login }, ...more });
  const label = (n, kind, name) => event(n, kind, "cliAutomation", { label: { name } });
  const mention = (n) => event(n, "CrossReferenced", "BagToad", { source: { __typename: "PullRequest", number: 15300 + n, title: "Read the tree once", repository: { nameWithOwner: "cli/cli" } } });
  return { ...ISSUE, id: "I2", number: 44930, title: "Tracking issue for installing skills", blockedBy: null,
    state: "CLOSED", stateReason: "DUPLICATE", duplicateOf: { number: 44929, repository: { nameWithOwner: "cli/cli" } },
    comments: { totalCount: 6, nodes: [said(2, "BagToad", "This tracks what is left."), said(4, "github-actions", "Nothing happened here for 30 days.", "OUTDATED"), said(6, "babakks", "The tree is read once now."),
      ...[20, 21, 22].map((n) => said(n, "a-triage-bot-of-a-long-name", "Nothing happened here for 30 days.", "OUTDATED")), said(40, "williammartin", "What is left is the lock file.")] },
    timelineItems: { nodes: [label(1, "Labeled", "enhancement"), label(1, "Labeled", "gh-skill"), label(1, "Unlabeled", "needs-triage"), event(3, "Assigned", "BagToad", { assignee: { login: "babakks" } }), ...[10, 11, 12, 13, 14, 41, 42].map(mention)] } };
})();

const FILES = [".github/CONTRIBUTING.md", ".github/workflows/release.yml", ".gitignore", ".golangci.yml", "LICENSE", "Makefile", "README.md",
  "cmd/gen-docs/main.go", "cmd/gh/main.go", "docs/README.md", "docs/images/install.png", "docs/install_linux.md", "go.mod", "go.sum",
  "internal/browser/browser.go", "internal/config/config.go", "internal/config/config_test.go", "internal/greet.go", "pkg/cmd/skill/install.go",
  "pkg/cmd/skill/install_test.go", "script/build.go", "script/label-assets", "site/index.html"].map((name, i) => [name, 400 * (i + 1) ** 2]);
const README = `<h1>GitHub CLI</h1><p><code>gh</code> is GitHub on the command line. It brings pull requests, issues, and other GitHub concepts to the
  terminal next to where you are already working with <code>git</code>. See <a href="docs/install_linux.md">how to install it</a>.</p>
  <h2>Installation</h2><pre><code>brew install gh
gh auth login</code></pre><ul><li>macOS</li><li>Linux</li><li>Windows</li></ul>`;

const note = (n, title, reason, extra = {}) => ({ id: String(n), unread: true, title, reason, repo: "cli/cli", kind: "PullRequest", number: n, state: "OPEN",
  author: { login: "BagToad" }, path: `/pr/cli/cli/${n}`, updatedAt: RUN.startedAt, ...extra });
const NOTES = [
  note(15365, "Speed up `gh skill install` with GraphQL batching and tree reuse", "review_requested"),
  note(12, "Skills install one by one", "mention", { kind: "Issue", path: "/issue/cli/cli/12" }),
  note(1, "ci workflow run failed for trunk branch", "ci_activity", { kind: "CheckSuite", number: null, state: undefined, author: undefined, path: "/runs/cli/cli" }),
  note(15385, "chore(deps): Bump github.com/google/go-containerregistry from 0.20.6 to 0.21.0", "subscribed", { state: "MERGED", unread: false, author: { login: "dependabot" } }),
  note(2, "Your repository has dependencies with security vulnerabilities", "security_alert", { kind: "RepositoryDependabotAlertsThread", number: null, state: undefined, author: undefined,
    path: null, url: "https://github.com/cli/cli/security/dependabot", repo: "an-organization-of-a-long-name/a-repository-of-a-long-name-too" }),
  ...[["GitHub CLI 2.100.0", 9], ["GitHub CLI 2.99.1", 8]].map(([name, id]) => note(id, name, "subscribed", { kind: "Release", number: null, state: undefined, author: undefined, path: `/releases/cli/cli?id=${id}` })),
];

/** Ends the merge being asked for, and whether one was. */
let finish = null;
let merged = false;
/** Whether the sign in is the OAuth app's. */
let wide = false;
/** Whether no one is signed in. */
let signedOut = false;
/** What the server puts in the signed out page where an OAuth app is set. */
const WIDER = '<p><a class="button" href="/login?with=oauth">Sign in with OAuth</a></p><p class="small muted">With OAuth it acts in every repository your account can, without installing the app, and shows your notifications.</p>';
/** The runs of a pull request that wait for a person. */
let waiting = [RUN];
const UNAPPROVED = ["Code Scanning", "Unit and Integration Tests", "Lint", "PR Triaging"].map((workflow, i) => ({ ...RUN, id: 20 + i, workflow, state: "ACTION_REQUIRED" }));
/** What the app was not given where it is installed. */
let missing = [];

/** Gives whoever is named a picture, as GitHub does. */
function pictured(_, value) {
  const name = value?.login || (typeof value?.author === "string" && value.author);
  return name ? { ...value, avatarUrl: `https://avatars.test/${name}` } : value;
}

/** A repository as a list has it. */
const listed = (name, description, stars, language, more) => ({ nameWithOwner: name, description, isPrivate: false, isFork: false, isArchived: false, pushedAt: RUN.startedAt, stargazerCount: stars, primaryLanguage: language, ...more });
const GO = { name: "Go", color: "#00ADD8" };
const REPOSITORIES = [listed("cli/cli", "GitHub's official command line tool", 47790, GO), listed("cli/go-gh", "A Go module for interacting with gh and the GitHub API from the command line.", 457, GO),
  listed("cli/oauth", null, 512, GO, { isFork: true }), listed("cli/gh-extension-precompile", "Action for publishing binary GitHub CLI extensions", 1410, { name: "Shell", color: "#89e051" }, { isArchived: true })];
const ACCOUNT = { __typename: "User", login: "BagToad", name: "Kynan Ware", bio: "Stop procrastinating, build cool stuff", pronouns: "they/them", company: "GitHub", location: "Alberta, Canada", avatarUrl: "https://avatars.test/BagToad",
  repositories: { totalCount: 54, pageInfo: { hasNextPage: true, endCursor: "x" }, nodes: REPOSITORIES } };

/** What the site answers at `url`, or nothing. */
function answer(url) {
  const at = url.pathname;
  if (at.endsWith("/runs")) {
    return { runs: url.searchParams.get("head") ? waiting : [RUN, { ...ENDED, state: "IN_PROGRESS" }, ENDED, { ...ENDED, id: 6, state: "FAILURE", branch: "dependabot/go_modules/github.com/google/go-containerregistry-0.21.0" }], more: true };
  }
  if (at.endsWith("/workflows")) return { workflows: ["ci", "Code Scanning", "Deployment", "PR Automation: close stale pull requests"].map((name, id) => ({ id: id + 1, name })) };
  if (at.endsWith("/startable")) return { environments: ["production", "staging"], workflows: [{ name: "Deployment", file: "deployment.yml", inputs: [
    { name: "tag_name", description: "The tag to release, e.g. v2.90.0", required: true, kind: "string", default: null, options: [] },
    { name: "environment", description: null, required: false, kind: "environment", default: "production", options: [] },
    { name: "platforms", description: "Which platforms to build for", required: false, kind: "choice", default: "all", options: ["all", "linux", "macos"] },
    { name: "release", description: "Whether to publish it", required: false, kind: "boolean", default: "true", options: [] }] }] };
  if (/\/owners\/\w+$/.test(at)) return { text: "* @cli/code-reviewers\n/internal/skills/ @cli/skill-reviewers @me\n/internal/skills/installer/ @BagToad\n" };
  if (at === "/api/replies") return [{ title: "Needs a test", body: "Please add a test for this." }, { title: "Thanks", body: "Thank you!" }];
  if (at.endsWith("/run/6")) return { run: { ...ENDED, id: 6, state: "FAILURE" }, jobs: [JOBS[0], { ...JOBS[4], id: 15, name: "check (macos-15)", steps: [] }], gates: [], artifacts: [], canWrite: true };
  if (at.endsWith("/job/15/log")) return null;
  if (at.endsWith("/check/15")) return { title: null, summaryHTML: null, notes: [
    { path: null, line: null, level: "failure", title: "", message: "The job was not acquired by Runner of type hosted even after multiple attempts" },
    { path: null, line: null, level: "notice", title: "", message: "Due to capacity constraints, jobs targeting macOS arm64 runners may experience longer queue times." }] };
  if (at.endsWith("/run/9")) return { run: RUN, jobs: JOBS, gates: GATES, artifacts: [], canWrite: true };
  if (at.endsWith("/run/8")) return { run: { ...ENDED, state: "FAILURE" }, jobs: [...JOBS.slice(0, 3), JOBS[4]], gates: [], artifacts: LEFT, canWrite: true };
  if (at.endsWith("/run/7")) return { run: { ...ENDED, id: 7, state: "FAILURE" }, jobs: [], gates: [], artifacts: [], canWrite: true };
  if (at.endsWith("/find")) {
    const text = "\n// NewClient makes a client that talks to host.\nfunc NewClient(host string, opts ...Option) (*Client, error) {\n\tif host == \"\" {\n";
    return { total: 12, more: true, rows: [{ path: "internal/browser/browser.go", pieces: [{ text, words: ["NewClient", "NewClient"] }, { text: "\tclient, err := NewClient(cfg.Host(), WithTimeout(30*time.Second))", words: ["NewClient"] }] },
      { path: "pkg/cmd/skill/install_test.go", pieces: [{ text: "\t\t\tclient, err := NewClient(tt.host)\n\t\t\trequire.NoError(t, err)\n", words: ["NewClient"] }] }] };
  }
  if (at.endsWith("/log")) {
    const lines = Array.from({ length: 130 }, (_, i) => `test skills::test_${i} ... ok`);
    return { titles: [0], failed: 135, lines: ["Run cargo test", ...lines, "test skills::install ... FAILED", "---- skills::install stdout ----", "thread 'skills::install' panicked at internal/skills/install.rs:42:9:", "assertion failed: tree.contains(\"SKILL.md\")",
      "error: Process completed with exit code 1.", "Post job cleanup.", ...Array.from({ length: 14 }, () => "/usr/bin/git config --local --unset-all http.https://github.com/.extraheader")] };
  }
  if (/\/check\/\d+$/.test(at)) {
    return { title: null, summaryHTML: null, notes: [
      { path: fixture.files[1].path, line: 42, level: "failure", title: "unused", message: "ineffectual assignment to err (ineffassign)" },
      { path: null, line: null, level: "warning", title: null, message: "Node.js 20 actions are deprecated. The following actions run on Node.js 20 and may not work as expected: actions/checkout@v4." }] };
  }
  if (at === "/api/me") return { login: "me", installed: true, wide, wider: true, repositories: "https://github.com/apps/x/installations/new", missing };
  if (at === "/api/who") return { login: "me", wide, wider: true };
  if (at.startsWith("/api/user/")) return ACCOUNT;
  if (at === "/api/repositories") return { found: { totalCount: 1204, pageInfo: { hasNextPage: true, endCursor: "x" }, nodes: REPOSITORIES } };
  if (at === "/api/notifications") return { rows: NOTES, more: false };
  if (at === "/api/pulls") return fixture.pulls;
  if (at.endsWith("/stack")) return { [STACKED]: STACK, [CHAINED]: CHAIN }[at.split("/").at(-2)];
  if (at.endsWith("/review")) return { state: "APPROVED" };
  if (/^\/api\/pull\/[^/]+\/[^/]+\/\d+(\/said)?$/.test(at)) return at.includes(HELD) ? held() : at.includes(OWN) ? own() : at.includes(STACKED) || at.includes(CHAINED) ? { ...inStack(Number(at.split("/")[5])), ...(merged && { state: "MERGED" }) } : fixture.pull;
  if (at.startsWith("/api/repo/") && at.endsWith("/files")) return { files: FILES, more: false };
  if (at.endsWith("/files")) return at.includes(OWN) ? [DEEP, ...fixture.files] : at.includes(HELD) ? [...fixture.files, ...BARE, GUIDE, SET_IN, WRITTEN] : fixture.files;
  if (at.endsWith("/range")) {
    if (url.searchParams.get("from") === fixture.pull.baseRefOid) return { files: [], diverged: true, base: STARTS };
    if (url.searchParams.get("from")) return SINCE;
    const commit = COMMITS.find((c) => c.sha.startsWith(url.searchParams.get("to")));
    return { files: fixture.files.slice(1, 3), diverged: false, base: "d".repeat(40), commit: { ...commit, body: commit === COMMITS[2] ? BODY : "" } };
  }
  if (at.endsWith("/base")) return { base: STARTS };
  if (at.endsWith("/history")) {
    const commits = [["a", "Merge pull request #15386 from cli/dependabot/codeql"], ["b", "Speed up `gh skill install` with GraphQL batching"], ["c", "Preserve published release lookup errors"]];
    return { rows: commits.map(([sha, message]) => ({ sha: sha.repeat(40), message, author: "BagToad", date: RUN.startedAt })), more: true };
  }
  if (at.endsWith("/blame")) {
    return [[1, "a", "Add greetings"], [6, "b", "Say more than hello when someone new comes by, in their language"], [9, "a", "Add greetings"]]
      .map(([from, sha, message]) => ({ from, sha: sha.repeat(40), before: "d".repeat(40), message, author: "BagToad", date: RUN.startedAt }));
  }
  if (at.endsWith("/releases")) {
    const release = { tag: "v2.108.0", name: "GitHub CLI 2.108.0", isDraft: false, isPrerelease: false, bodyHTML: README, author: "github-actions", date: RUN.startedAt,
      url: "https://github.com/cli/cli/releases/tag/v2.108.0", assets: [{ name: "gh_2.108.0_checksums.txt", size: 1971, downloads: 107394, url: "https://github.com/x" }] };
    return { rows: [{ ...release, tag: "v2.109.0-pre", name: "2.109.0 preview", isPrerelease: true }, release, { ...release, tag: "v2.107.0", name: "GitHub CLI 2.107.0" }], more: true };
  }
  if (at.endsWith("/people")) return ["babakks", "BagToad", "williammartin"];
  if (at.endsWith("/labels")) return [["bug", "d73a4a"], ["enhancement", "a2eeef"], ["gh-skill", "5319e7"]].map(([name, color]) => ({ name, color }));
  if (at.endsWith("/refs")) return { about: { nameWithOwner: "cli/cli", description: "GitHub's official command line tool", isPrivate: true, isFork: true, isArchived: true, stargazerCount: 41200,
    primaryLanguage: { name: "Go", color: "#00add8" }, parent: { nameWithOwner: "a-rather-long-owner/command-line-tool" } }, default: "trunk", branches: ["babakks/expiring-tokens", "bagtoad/speed-up-skill-add", "trunk"], tags: ["v2.90.0", "v2.89.1", "v2.89.0"], more: true, canWrite: true };
  if (at.endsWith("/latest")) return { sha: "c".repeat(40), message: "Speed up `gh skill install` with GraphQL batching", author: "BagToad", date: RUN.startedAt };
  if (at.endsWith("/rendered")) return { html: README };
  if (at.endsWith("/viewed")) return { viewed: [fixture.files[1].path], changed: [fixture.files[0].path] };
  if (at.endsWith("/commits")) return at.includes(OWN) ? COMMITS.slice(0, 1) : COMMITS;
  if (at.endsWith("/commits/checks")) return Object.fromEntries(COMMITS.map((c, i) => [c.sha, ["SUCCESS", "SUCCESS", "FAILURE", "PENDING", null][i]]));
  if (at.endsWith("/head")) {
    const comments = { nodes: at.includes(HELD) ? [{ id: "IC_new", viewerDidAuthor: false, author: { login: "BagToad" } }] : [] };
    return { headRefOid: fixture.pull.headRefOid, state: "OPEN", commits: at.includes(HELD) ? held().commits : fixture.pull.commits, comments };
  }
  if (/\/commit\/\w+$/.test(at)) {
    const said = (n, login, body, over = {}) => ({ id: `CC_${n}`, url: `https://github.com/cli/cli/commit/ccccccc#commitcomment-${n}`, createdAt, author: { login }, body, bodyHTML: `<p>${body}</p>`, reactionGroups: [], path: null, ...over });
    const nodes = [said(1, "babakks", "This is what made the install slow again in 2.107."), said(2, "williammartin", "Is the recursive tree cut off for a large repository?", { path: "internal/skills/discovery/discovery_test.go", position: 6, viewerCanUpdate: true, viewerCanDelete: true })];
    return { checks: "SUCCESS", pulls: [{ number: 15380, title: "Speed up", state: "MERGED" }], comments: { totalCount: 2, nodes } };
  }
  if (at.endsWith("/changes")) return { ...fixture.changes, parents: ["d".repeat(40)], ...(url.searchParams.get("from") && { commits: [{ sha: "a".repeat(40), message: fixture.changes.title, author: "BagToad" }], total: 1 }) };
  if (at.endsWith("/templates")) {
    return { templates: ["Bug report", "Submit a design proposal", "Submit a request"].map((name) => ({ name, title: "", body: "## Describe it", labels: ["bug"] })), blank: true, viewerPermission: at.includes("go-gh") ? "READ" : "TRIAGE",
      links: [{ name: "Ask a question on how to use GitHub CLI", about: "For general-purpose questions and answers, see the Discussions section.", url: "https://github.com/cli/cli/discussions" }] };
  }
  if (at.endsWith("/branches")) {
    const branches = [["bagtoad/speed-up-skill-add", "Speed up `gh skill install` with GraphQL batching"], ["bagtoad/skill-search", "Search the skills of an organization", null, 15370], ["babakks/expiring-tokens", "Refresh tokens that expire while a long command is running"],
      ["trunk", "Merge pull request #15386"], ["dependabot/go_modules/github.com/google/go-containerregistry-0.21.0", "Bump go-containerregistry", 15380],
      ...Array.from({ length: 12 }, (_, i) => [`wm/attempt-${i + 1}`, "Try another way"])];
    const templates = [["Bug fix", "bug_fix.md", "## Cause"], ["New command", "new_command.md", "## Usage"], ["Template", "pull_request_template.md", "## Description\n\n## Testing"]].map(([name, filename, body]) => ({ name, filename, body }));
    return { base: "trunk", template: templates[2].body, templates, more: true, branches: branches.map(([name, message, pull = null, merged = null]) => ({ name, message, pull, merged, author: "BagToad", date: RUN.startedAt })) };
  }
  if (at.endsWith("/pushed")) return { name: "bagtoad/speed-up-skill-add-with-batches", at: RUN.startedAt };
  if (at === "/api/repos") return ["cli/cli", "cli/go-gh"].map((name) => ({ name, private: name !== "cli/cli", pushedAt: RUN.startedAt }));
  if (at.endsWith("/milestones")) return [{ number: 1, title: "2.90" }];
  if (at === "/api/search") {
    const issue = { ...ISSUE, __typename: "Issue", updatedAt: RUN.startedAt, repository: { nameWithOwner: "cli/cli" } };
    const labels = { nodes: [{ name: "dependencies", color: "0366d6" }, { name: "needs-triage", color: "ededed" }] };
    return { found: url.searchParams.get("issues") ? { issueCount: 1, nodes: [issue] }
      : { ...fixture.pulls.requested, nodes: fixture.pulls.requested.nodes.map((p, i) => ({ ...p, ...(i % 2 === 0 && { labels }) })) } };
  }
  if (at === "/api/comment/I1/reactors") {
    const logins = ["BagToad", "williammartin", "babakks", "me", "andyfeller"];
    return ISSUE.reactionGroups.map((g) => ({ ...g, reactors: { ...g.reactors, nodes: logins.slice(0, g.reactors.totalCount).map((login) => ({ login })) } }));
  }
  if (at.startsWith("/api/issue/")) return at.endsWith("/44930") ? LONG : ISSUE;
  if (at.endsWith("/tree")) return url.searchParams.get("path") ? { file: { ...fixture.blob.file, sha: "b".repeat(40) } } : fixture.tree;
  return null;
}

(async () => {
  const browser = await chromium.launch({ executablePath: process.env.CHROME || undefined });
  const phone = { small: devices["iPhone SE"], phone: devices["iPhone 14"], turned: devices["iPhone 14 landscape"] }[size];
  const screen = phone || { viewport: { width: 1280, height: 860 } };
  const context = await browser.newContext({ ...screen, colorScheme: scheme });
  const page = await context.newPage();
  let failed = false;
  page.on("pageerror", (error) => { failed = true; console.error(`error in the page: ${error.message}`); });
  await page.route("**/*", (route) => {
    const url = new URL(route.request().url());
    if (url.host === "avatars.test") {
      const hue = [...url.pathname].reduce((sum, c) => sum + c.charCodeAt(0) * 47, 0) % 360;
      return route.fulfill({ contentType: "image/svg+xml", body: `<svg xmlns="http://www.w3.org/2000/svg" width="40" height="40"><rect width="40" height="40" fill="hsl(${hue} 60% 55%)"/></svg>` });
    }
    if (url.host !== "detente.test") return route.abort();
    if (url.pathname.endsWith("/raw") && url.searchParams.get("path").endsWith(".png")) return route.fulfill({ contentType: "image/svg+xml", body: PICTURE });
    if (url.pathname.startsWith("/api/") && signedOut) {
      return route.fulfill({ status: 401, contentType: "application/json", body: JSON.stringify({ error: "signed out", kind: "signed_out", wider: true }) });
    }
    if (url.pathname.endsWith("/act")) {
      return new Promise((end) => { finish = end; }).then(() => {
        merged = true;
        return route.fulfill({ contentType: "application/json", body: JSON.stringify({ merged }) });
      });
    }
    if (url.pathname.startsWith("/api/")) {
      const body = answer(url);
      return route.fulfill({ status: body ? 200 : 404, contentType: "application/json", body: JSON.stringify(body || { error: "not in the fixture" }, pictured) });
    }
    const name = { "/about": "about.html", "/landing": "landing.html", "/callback": "error.html" }[url.pathname] || url.pathname.slice(1);
    const file = fs.existsSync(path.join(assets, name)) && name ? name : "index.html";
    const body = fs.readFileSync(path.join(assets, file));
    // What the server puts in its own pages.
    const filled = () => String(body).replace("{{wider}}", WIDER).replace("{{to}}", "/login").replace("{{label}}", "Try again").replace("{{said}}", "That sign in was cancelled or took too long.");
    return route.fulfill({ contentType: kinds[file.split(".").pop()], body: file.endsWith(".html") ? filled() : body });
  });
  const shot = async (name) => {
    await page.waitForTimeout(300);
    await page.screenshot({ path: path.join(out, `${name}-${size}-${scheme}.png`) });
    for (const wrong of phone ? await page.evaluate(layout) : []) {
      failed = true;
      console.error(`${name} (${size}, ${scheme}): ${wrong}`);
    }
  };
  const open = async (where, until) => {
    await page.goto(`https://detente.test${where}`);
    await page.waitForSelector(until);
  };

  // Files over it are only as high as they are once they have been in view.
  const to = async (where) => {
    for (let i = 0; i < 4; i++) {
      await page.locator(where).evaluate((e) => e.scrollIntoView());
      await page.waitForTimeout(100);
    }
  };

  await open("/", "a.row");
  await shot("home");
  // What is closed at first, open.
  const unfold = () => page.evaluate(() => { for (const card of document.querySelectorAll("details.card")) card.open = true; });
  await unfold();
  await page.getByRole("tab", { name: /^Reviewed/ }).click();
  await shot("home-reviewed");
  await page.getByRole("tab", { name: /^To review/ }).click();
  await page.locator("footer").scrollIntoViewIfNeeded();
  await shot("home-end");
  await page.locator("form.open input").tap().catch(() => page.locator("form.open input").click());
  await page.locator(".places a").nth(1).waitFor();
  await shot("places");
  await open("/notifications", "h1");
  await shot("notifications-app");
  wide = true;
  await open("/", ".bell > span");
  await shot("home-oauth");
  await open("/notifications", ".note");
  await shot("notifications");
  await page.selectOption("select[aria-label='Clean up']", "release");
  await shot("notifications-clean");
  await page.locator(".note > a").first().click();
  await page.locator(".trail .button").waitFor();
  await shot("trail");
  wide = false;
  await open("/pr/cli/cli", "a.row");
  await shot("repo");
  await open("/issues/cli/cli", "a.row");
  await shot("issues");
  await open("/issues/cli/cli?q=label:bug+author:me", "a.row");
  await shot("issues-cut");
  await open("/search?q=repo:cli/cli+is:open", "a.row");
  await shot("search");
  await open("/search?q=user:cli+stars:%3E100&repos=true", "a.row");
  await shot("search-repositories");
  await open("/user/BagToad", "a.row");
  await shot("account");
  await open("/search?q=label:bug&issues=true", "a.row");
  await open("/search", ".again a");
  await shot("search-again");
  await open("/issue/cli/cli/12", "textarea");
  await shot("issue");
  await page.locator("details.card > summary", { hasText: "Details" }).click();
  await page.getByRole("button", { name: "New branch" }).click();
  await page.locator(".detail", { hasText: "Branches" }).evaluate((e) => e.scrollIntoView({ block: "center" }));
  await shot("issue-branch");
  await page.locator("details.card > summary", { hasText: "Details" }).click();
  await page.locator(".react").first().focus();
  await page.locator(".reactors", { hasText: "BagToad" }).waitFor();
  await page.locator(".react").first().evaluate((e) => e.scrollIntoView({ block: "center" }));
  await shot("issue-reactors");
  await page.locator(".react").first().blur();
  await page.locator(".ending select:not([title])").selectOption("not_planned");
  await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
  await shot("issue-end");
  await page.locator(".ending select:not([title])").selectOption("duplicate");
  await shot("issue-duplicate");
  await page.locator("#bar button", { hasText: "Comment" }).click();
  await page.keyboard.type("Thanks @b");
  await page.locator(".mentions button").first().waitFor();
  await shot("mention");
  await open("/issue/cli/cli/44930", "textarea");
  await shot("issue-closed");
  await page.locator("details.card > summary", { hasText: "Conversation" }).evaluate((e) => e.scrollIntoView());
  await shot("conversation");
  await page.locator(".lull > summary").click();
  await page.locator(".lull").evaluate((e) => e.scrollIntoView());
  await shot("conversation-lull");
  await open("/about", "main");
  await shot("about");
  await open("/landing", "main");
  await shot("landing");
  await open("/callback", "main");
  await shot("error");
  signedOut = true;
  await open(`/pr/cli/cli/${fixture.pull.number}`, ".center");
  await shot("signed-out");
  signedOut = false;
  const { number } = fixture.pull;
  await open(`/pr/cli/cli/${number}`, ".ln");
  await shot("pull");
  await page.locator(".file").first().evaluate((e) => e.scrollIntoView());
  await shot("files");
  await page.locator(".thread").first().evaluate((e) => e.scrollIntoView({ block: "center" }));
  await shot("thread");
  await page.locator(".thread .dots").first().click();
  await shot("comment-menu");
  await open(`/pr/cli/cli/${number}`, ".ln");
  await page.locator(".file .ln.add .n").nth(3).click();
  await page.locator(".file .compose", { has: page.getByRole("button", { name: "Suggest a change" }) }).evaluate((e) => e.scrollIntoView({ block: "center" }));
  await shot("line-comment");
  if (phone) {
    // Zoomed to 150% and to 200%.
    for (const width of [262, 196]) {
      await page.setViewportSize({ width, height: 500 });
      await page.locator(".file .compose .aids").first().evaluate((e) => e.scrollIntoView({ block: "center" }));
      await shot(`zoomed-${width}`);
    }
    await page.setViewportSize(screen.viewport);
  }
  // Long lines that do not wrap, scrolled, with some picked.
  await page.evaluate(() => window.localStorage.setItem("detente:wrap", "off"));
  await open(`/pr/cli/cli/${number}`, ".ln");
  for (const n of [1, 3]) await page.locator(".file .ln.add .c").nth(n).evaluate((e) => e.click());
  await page.locator(".file .diff").first().evaluate((e) => { e.scrollLeft = 160; e.scrollIntoView(); });
  await shot("not-wrapped");
  await page.evaluate(() => window.localStorage.removeItem("detente:wrap"));
  await open(`/pr/cli/cli/${number}#${new URL(fixture.pull.reviewThreads.nodes[1].comments.nodes[1].url).hash.slice(1)}`, ".aimed");
  await shot("comment-linked");
  if (size === "wide") {
    // The files folded give their column to the code, and a thread is no wider than it is read well.
    await open(`/pr/cli/cli/${number}`, ".thread");
    await page.setViewportSize({ width: 1700, height: 860 });
    await page.locator(".files > summary").click();
    await page.locator(".file").first().evaluate((e) => e.scrollIntoView());
    await shot("files-folded");
    const [code, thread] = await page.evaluate(() => [".file", ".file .thread"].map((which) => document.querySelector(which).offsetWidth));
    if (code < 1500 || thread > 1000) {
      failed = true;
      console.error(`files-folded (${size}, ${scheme}): the code is ${code}px wide, a thread ${thread}px`);
    }
    await page.setViewportSize(screen.viewport);
    await page.evaluate(() => window.localStorage.setItem("detente:split", "on"));
    await open(`/pr/cli/cli/${number}`, ".pair");
    await page.locator(".file").nth(4).evaluate((e) => e.scrollIntoView());
    await page.locator(".pair:has(.del + .add)").first().evaluate((e) => e.scrollIntoView({ block: "center" }));
    await shot("split");
  }
  await open(`/pr/cli/cli/${number}`, ".ln");
  await page.locator("details.card > summary", { hasText: "Details" }).click();
  await page.locator("details.card:has(.detail)").evaluate((e) => e.scrollIntoView());
  await shot("details");
  await to("#review");
  await shot("review");
  await unfold();
  await page.locator("#bar button", { hasText: "More" }).click();
  await shot("menu");
  await open(`/pr/cli/cli/${STACKED}`, "a.layer");
  await page.waitForSelector(".ln");
  await shot("stack");
  await page.locator(".steps").evaluate((e) => e.scrollIntoView());
  await shot("stack-steps");
  await page.locator("#merge").getByRole("button", { name: "Merge 2 pull requests" }).click();
  await to("#merge");
  await shot("stack-merge");
  await page.locator("details.card > summary", { hasText: "Details" }).click();
  await page.getByRole("button", { name: /^Dismiss the review/ }).first().click();
  await page.locator("details.card:has(.detail)").evaluate((e) => e.scrollIntoView());
  await shot("dismiss");
  await page.locator("details.thread[open] textarea").first().fill("Done in the last commit.");
  await page.locator("details.thread[open] .compose").first().evaluate((e) => e.scrollIntoView({ block: "center" }));
  await shot("thread-reply");
  await open(`/pr/cli/cli/${STACKED}`, "a.layer");
  await page.waitForSelector(".ln");
  await page.getByRole("button", { name: /since your review$/ }).click();
  await page.locator(".own").waitFor();
  await shot("since-threads");
  await page.locator(".own .thread > summary").first().click();
  await shot("since-thread");
  await page.locator(".ln", { hasText: "/git/trees/HEAD" }).locator(".c").click();
  await shot("since");
  await page.locator(".ln.add .n", { hasText: "1088" }).click();
  await page.keyboard.type("Is this one still needed?");
  await page.locator(".aids").getByRole("button", { name: "Cancel" }).last().click();
  await page.locator(".thread .sure").evaluate((e) => e.scrollIntoView({ block: "center" }));
  await shot("comment-asked");
  await page.locator(".thread .sure").getByRole("button", { name: "Cancel" }).click();
  await page.getByRole("button", { name: "Add to review" }).click();
  await page.locator(".pending").evaluate((e) => e.scrollIntoView({ block: "center" }));
  await shot("since-pending");
  // The commits, one of them, what is after its files, and merging them.
  await open(`/pr/cli/cli/${STACKED}`, ".ln");
  await page.locator("header").getByRole("button", { name: "5 commits" }).click();
  await page.locator(".commits a.row", { hasText: "checks failed" }).waitFor();
  await shot("commits");
  await page.locator(".commits a.row", { hasText: "Read the tree once" }).click();
  await page.locator(".one .message").waitFor();
  await page.waitForSelector(".ln");
  await shot("commit-shown");
  await page.locator(".steps").first().evaluate((e) => e.scrollIntoView({ block: "center" }));
  await shot("commit-steps");
  await page.locator(".commits").evaluate((e) => e.scrollIntoView());
  await shot("commits-shown");
  await open(`/pr/cli/cli/${CHAINED}`, "a.layer");
  await page.waitForSelector(".ln");
  await shot("chain");
  await page.locator("#merge select").selectOption("SQUASH");
  await to("#merge");
  await shot("merge");
  // From the end of the page the question is brought over the bar.
  await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
  await page.getByRole("button", { name: "Squash 5 commits and merge" }).click();
  await shot("merge-asked");
  // While it merges, and after.
  await page.locator(".sure").getByRole("button", { name: "Merge" }).click();
  await page.locator(".doing").waitFor();
  await shot("merging");
  finish();
  await page.locator(".stands.merged").waitFor();
  await to("#merge");
  await shot("merged");
  await open(`/pr/cli/cli/${HELD}`, ".ln");
  await page.locator(".files").evaluate((e) => { e.open = true; e.scrollIntoView(); });
  await shot("files-generated");
  await to("section.file:last-child");
  await shot("generated");
  await to("section.file:nth-last-child(5)");
  await page.locator("section.file:nth-last-child(4) .head > h3 > button").click();
  await page.locator("figure.wide").nth(1).waitFor();
  await shot("without-lines");
  await to(".wrap");
  await shot("offers");
  await page.getByLabel("Hide whitespace").check();
  await page.waitForSelector(".ln");
  await to("section.file:nth-last-child(2)");
  await shot("spaces");
  await page.getByLabel("Hide whitespace").uncheck();
  await to("section.file:nth-last-child(3)");
  await page.locator("section.file:nth-last-child(3) .dots").click();
  await shot("read-offered");
  await page.getByRole("button", { name: "Preview" }).click();
  await page.locator(".reads").waitFor();
  await shot("file-read");
  await page.locator(".reads").getByRole("button", { name: "View changes" }).first().click();
  // A long touch selects a word.
  await page.locator("section.file:nth-last-child(2) .ln.del .c", { hasText: "visit" }).evaluate((line) => {
    const text = document.createTreeWalker(line, 4);
    while (!text.nextNode().data.includes("visit"));
    const from = text.currentNode.data.indexOf("visit");
    getSelection().setBaseAndExtent(text.currentNode, from, text.currentNode, from + 5);
  });
  await page.locator(".seeks").waitFor();
  await shot("word");
  await page.locator(".seeks").getByRole("button", { name: "In the changes" }).click();
  await shot("word-found");
  await page.getByRole("button", { name: "Stop finding" }).click();
  await page.locator("details.card:has(.detail)").evaluate((e) => e.scrollIntoView({ block: "center" }));
  await shot("folds");
  await page.locator("details.card > summary", { hasText: "Checks" }).click();
  await page.locator("details.quiet > summary", { hasText: "cancelled" }).click();
  await page.locator("details.card > summary", { hasText: "Checks" }).evaluate((e) => e.scrollIntoView());
  await shot("held-checks");
  await page.locator(".file").first().evaluate((e) => e.scrollIntoView());
  await page.locator(".head > .dots").first().click();
  await shot("file-menu");
  await page.locator(".head > .sheet button", { hasText: "Resolve all" }).click();
  await shot("file-asked");
  await page.getByRole("button", { name: "Commit suggestion" }).first().click();
  await page.locator(".thread .sure").evaluate((e) => e.scrollIntoView({ block: "center" }));
  await shot("suggestion-asked");
  await page.locator(".thread .sure").getByRole("button", { name: "Cancel" }).click();
  await page.getByRole("button", { name: "Add to batch" }).first().click();
  await page.getByRole("button", { name: "Commit as one" }).click();
  await shot("batch-asked");
  await page.locator(".batch").getByRole("button", { name: "Cancel" }).click();
  await page.getByRole("button", { name: "Remove from batch" }).first().click();
  await page.locator(".mark").first().evaluate((e) => e.scrollIntoView({ block: "center" }));
  await shot("file-end");
  await to("#merge");
  await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
  await page.locator(".banner").waitFor();
  await shot("held-merge");
  await page.getByRole("button", { name: "Discard it" }).click();
  await to("#review");
  await shot("review-begun");
  await page.locator("#review .sure").getByRole("button", { name: "Cancel" }).click();
  await page.locator("#review").getByRole("button", { name: "Approve" }).click();
  await page.locator("#review .next").waitFor();
  await to("#review");
  await shot("reviewed");
  await open(`/pr/cli/cli/${OWN}`, ".ln");
  await page.locator("details.card", { hasText: "Description" }).locator("summary").first().click();
  await shot("own");
  await page.getByRole("button", { name: /^Edit title/ }).click();
  await page.locator(".edit > input").fill("Speed up skill installs, add nested files");
  await page.locator(".edit").getByRole("button", { name: "Cancel" }).click();
  await shot("title-edit");
  await page.getByRole("button", { name: "Discard" }).click();
  await to(".file:has(.fours)");
  await shot("deep");
  await page.locator("#bar > button", { hasText: "More" }).click();
  await page.getByRole("button", { name: "Find in the changes" }).click();
  await page.keyboard.type("frontmatter");
  await page.keyboard.press("Enter");
  await page.getByRole("button", { name: "Next line found" }).click();
  await shot("found");
  await page.getByRole("button", { name: "Stop finding" }).click();
  await page.locator("#bar > button", { hasText: "Merge" }).click();
  await page.locator("#bar > button", { hasText: "More" }).click();
  await shot("own-end");
  waiting = [RUN, ...UNAPPROVED];
  await open(`/pr/cli/cli/${HELD}`, ".install");
  await page.locator(".install summary").click();
  await page.locator(".install").evaluate((e) => e.scrollIntoView({ block: "center" }));
  await shot("approval");
  fixture.pull.repository.viewerPermission = "READ";
  await open(`/pr/cli/cli/${number}`, ".waits");
  await page.locator(".waits").evaluate((e) => e.scrollIntoView({ block: "center" }));
  await shot("approval-reader");
  fixture.pull.repository.viewerPermission = "WRITE";
  await open("/commit/cli/cli/ccccccc", ".ln");
  await shot("commit");
  await page.locator(".said").last().waitFor();
  await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
  await shot("commit-comments");
  await open("/code/cli/cli?find=NewClient", ".piece");
  await shot("find");
  await open("/code/cli/cli", ".readme.box");
  await page.locator(".node", { hasText: "internal" }).click();
  await shot("tree");
  await page.getByRole("searchbox", { name: "Go to file" }).fill("install");
  await shot("tree-find");
  await page.locator(".picker > summary").click();
  await page.locator(".others a").first().waitFor();
  await shot("refs");
  await page.getByRole("button", { name: "New file" }).click();
  await page.getByLabel("Name of the file").fill("docs/skills.md");
  await page.locator("textarea.source").fill("# Skills\n\nA skill is a directory with a `SKILL.md`.\n");
  await shot("code-new");
  await open("/code/cli/cli", ".unsent");
  await shot("code-new-kept");
  await page.getByRole("button", { name: "Discard" }).click();
  await page.locator(".sure").getByRole("button", { name: "Discard" }).click();
  await open("/code/cli/cli?path=README.md", ".pad.readme");
  await shot("markdown");
  await open("/code/cli/cli?path=internal/greet.go#L6", ".ln");
  await shot("code");
  // What is seldom done with a file is behind a button on a phone.
  const more = page.getByRole("button", { name: "More for this file" });
  const rare = async (name) => {
    if (await more.count() && await more.getAttribute("aria-expanded") === "false") {
      await more.click();
      await shot("code-more");
    }
    await page.getByRole("button", { name }).click();
  };
  await rare("Delete");
  await shot("code-delete");
  await page.locator(".deletes").getByRole("button", { name: "Cancel" }).click();
  await rare("Rename");
  await page.getByLabel("Name of the file").fill("internal/hello.go");
  await shot("code-rename");
  await page.locator(".edit").getByRole("button", { name: "Cancel" }).click();
  await page.locator(".marked").getByRole("button", { name: "Edit" }).click();
  await shot("code-edit");
  const source = page.locator("textarea.source");
  await source.fill((await source.inputValue()).replace('"you"', '"stranger"'));
  await page.getByRole("button", { name: "Review" }).click();
  await page.getByText("To a new branch, for a pull request").click();
  await shot("code-review");
  await page.reload();
  await page.locator(".unsent button").first().waitFor();
  await shot("code-kept");
  // As if it had been written of what the file was before.
  await page.evaluate(() => {
    const key = Object.keys(window.localStorage).find((name) => name.includes("writing:edit/"));
    const kept = JSON.parse(window.localStorage.getItem(key));
    window.localStorage.setItem(key, JSON.stringify({ ...kept, text: { ...kept.text, code: "f".repeat(40) } }));
  });
  await open("/code/cli/cli?path=internal/greet.go", ".unsent button");
  await page.getByRole("button", { name: "Show it" }).click();
  await shot("code-outdated");
  await rare("Rename");
  await shot("code-outdated-rename");
  await page.locator(".sure").getByRole("button", { name: "Cancel" }).click();
  await rare("Delete");
  await shot("code-delete-kept");
  await page.locator(".deletes").getByRole("button", { name: "Cancel" }).click();
  await page.getByRole("button", { name: "Discard" }).click();
  await page.locator(".sure").getByRole("button", { name: "Discard" }).click();
  await open("/code/cli/cli?path=internal/greet.go&blame=1", ".by");
  await shot("blame");
  await open("/commits/cli/cli", "a.row");
  await shot("history");
  await open("/commits/cli/cli?path=internal/greet.go&ref=bagtoad/speed-up-skill-add", "a.row");
  await shot("history-file");
  await open("/branches/cli/cli", "a.row");
  await shot("branches");
  await open("/releases/cli/cli", "details.card");
  await shot("releases");
  await open("/pr/cli/cli/new", "a.row");
  await shot("new-pull-from");
  await page.locator("details.card > summary", { hasText: "Merged" }).click();
  await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
  await shot("new-pull-merged");
  await open("/pr/cli/cli/new?head=bagtoad/speed-up-skill-add&base=trunk", "textarea");
  await shot("new-pull");
  await open("/issue/cli/cli/new", ".quick");
  await page.locator(".quick").first().click();
  await shot("new-issue");
  await open("/issue/cli/go-gh/new", ".quick");
  await page.locator(".quick").first().click();
  await shot("new-issue-reader");
  await open("/runs/cli/cli", "a.row");
  await shot("runs");
  await page.getByRole("button", { name: "Run workflow" }).click();
  await shot("run-start");
  await page.locator(".starts").getByRole("button", { name: "Cancel" }).evaluate((e) => e.scrollIntoView({ block: "end" }));
  await shot("run-start-end");
  await open("/run/cli/cli/6", ".noted");
  await shot("run-unstarted");
  await open("/pr/cli/cli/15365", ".glance a");
  await shot("previewed");
  await page.locator("details.card > summary", { hasText: "Deployments" }).click();
  await page.locator("details.card", { hasText: "Deployments" }).evaluate((e) => e.scrollIntoView());
  await shot("deployments");
  await page.locator('select[aria-label="Files of an owner"]').waitFor({ state: "attached" });
  await page.locator("details.files").evaluate((e) => { e.open = true; e.scrollIntoView(); });
  await page.locator('select[aria-label="Files of an owner"]').selectOption("@me");
  await shot("owned");
  await page.locator("textarea").first().click();
  await page.locator(".saved:not([hidden])").first().waitFor();
  await shot("saved-replies");
  await open("/run/cli/cli/9", "details.card");
  await shot("run");
  await page.locator(".log .bad").first().waitFor();
  await page.locator("details.card", { hasText: "binaries" }).first().evaluate((e) => e.scrollIntoView());
  await shot("run-log");
  await page.getByRole("button", { name: "Approve" }).click();
  await shot("run-asked");
  await open("/run/cli/cli/7", "h1");
  await shot("run-without-jobs");
  await open("/run/cli/cli/8", ".log .bad");
  await shot("run-failed");
  await page.locator("details.card", { hasText: "Artifacts" }).locator("summary").click();
  await page.locator("details.card", { hasText: "Artifacts" }).evaluate((e) => e.scrollIntoView({ block: "end" }));
  await shot("run-ended");
  missing = [{ account: "cli", url: "https://github.com/organizations/cli/settings/installations/1",
    permissions: [{ name: "Actions", what: "runs, their logs, and starting them again" }, { name: "Deployments", what: "approving releases" }] }];
  await page.evaluate(() => window.sessionStorage.clear());
  await open("/", ".permissions");
  await shot("permissions");
  await browser.close();
  process.exitCode = failed ? 1 : 0;
})();
