// A GitHub that signs its one user in and keeps what is done to its one pull request, that of
// ../shots/fixture.json. It answers what the end-to-end test needs, and 404 to the rest.
const crypto = require("node:crypto");
const http = require("node:http");
const fixture = require("../shots/fixture.json");

const REPO = "cli/cli";
/** The files of its default branch. */
const FILES = {
  "README.md": "# Tools\n", "cmd/gen/main.go": "package main\n", "internal/greet.go": "package internal\n\nfunc Greet() {}\n",
};
/** The commits of its pull request, oldest first, each with one of its files and how its checks went. */
const COMMITS = [
  { sha: "a".repeat(40), message: "Read the tree once\n\nIt was read for <b>every</b> skill.", file: fixture.files[1], checks: "SUCCESS" },
  { sha: "9".repeat(40), message: "Test the frontmatter", file: fixture.files[2], checks: "FAILURE" },
  { sha: fixture.pull.headRefOid, message: "Lock the file once", file: fixture.files[4], checks: "SUCCESS" },
];
const README = '<h1>Tools</h1><p><a href="internal/greet.go#L3">greet</a></p>';

/** Starts one: its `url`, what it was `asked`, and `touch`, someone else updating the pull request. */
async function github(login = "ann") {
  const pull = structuredClone(fixture.pull);
  pull.updatedAt = "2026-12-18T14:20:30Z";
  pull.viewerDidAuthor = false;
  pull.commits.totalCount = COMMITS.length;
  const viewed = new Set();
  const asked = [];
  const tokens = new Set();
  let challenge = "";
  let made = 0;
  /** The pull request below it in a stack, when it is in one. */
  let below = null;
  let polls = 0;
  /** The commit reviewed, and the file changed since. */
  let since = null;
  const files = { ...FILES };
  /** The blob a file is, as git names it. */
  const blob = (text) => crypto.createHash("sha1").update(`blob ${Buffer.byteLength(text)}\0${text}`).digest("hex");

  const row = () => ({ ...pull, __typename: "PullRequest", repository: { nameWithOwner: REPO } });
  /** Answers the lists with the pull request first in each asked for. */
  const list = () => ({ issueCount: 1, pageInfo: { hasNextPage: false, endCursor: null }, nodes: [row()] });
  const user = { login };
  const written = (body) => ({
    node_id: `IC_${made += 1}`, body, body_html: `<p>${body}</p>`, created_at: new Date().toISOString(), user,
    html_url: `https://github.com/${REPO}/pull/${pull.number}`,
  });
  /** A changed file, as the REST api has it. */
  const changed = ({ path: filename, from, ...file }) => ({ ...file, filename, previous_filename: from });
  const updated = (at = new Date()) => { pull.updatedAt = at.toISOString(); };

  function graphql({ query, variables }) {
    const outdated = pull.reviewThreads.nodes.find((t) => t.id === variables.id && t.isOutdated);
    if (outdated && query.includes("addPullRequestReviewThreadReply")) {
      return { addPullRequestReviewThreadReply: { comment: { id: "PRRC_reply", createdAt: new Date().toISOString(), body: variables.body, bodyHTML: `<p>${variables.body}</p>`, author: user } } };
    }
    if (outdated && query.includes("resolveReviewThread")) {
      outdated.isResolved = true;
      return { resolveReviewThread: { thread: { isResolved: true } } };
    }
    if (query.includes("file(path: $from)")) {
      const at = (path) => (files[path] ? { oid: blob(files[path]), mode: 0o100644 } : null);
      return { repository: { ref: { target: { oid: "c".repeat(40), from: at(variables.from), to: at(variables.to) } } } };
    }
    if (query.includes("createCommitOnBranch")) {
      for (const { path } of variables.gone || []) delete files[path];
      for (const { path, contents } of variables.files) files[path] = Buffer.from(contents, "base64").toString();
      return { createCommitOnBranch: { commit: { oid: "d".repeat(40) } } };
    }
    if (query.includes("reactors(first: 30)")) {
      const nodes = [{ login: "ann" }, { login: "bo" }];
      return { node: { reactionGroups: pull.reactionGroups.map((g) => ({ ...g, reactors: { ...g.reactors, nodes } })) } };
    }
    if (query.includes("addReaction(")) {
      for (const g of pull.reactionGroups) if (g.content === variables.content) Object.assign(g, { viewerHasReacted: true, reactors: { totalCount: g.reactors.totalCount + 1 } });
      return { addReaction: { subject: { reactionGroups: pull.reactionGroups } } };
    }
    if (/^\s*mutation/.test(query)) {
      if (variables.id !== pull.id) return null;
      if (query.includes("m0:")) {
        const paths = Object.keys(variables).filter((name) => /^p\d+$/.test(name)).map((name) => variables[name]);
        for (const path of paths) viewed[query.includes("unmarkFileAsViewed") ? "delete" : "add"](path);
        return Object.fromEntries(paths.map((_, i) => [`m${i}`, { pullRequest: { headRefOid: pull.headRefOid } }]));
      }
      if (query.includes("unmarkFileAsViewed")) viewed.delete(variables.path);
      else if (query.includes("markFileAsViewed")) viewed.add(variables.path);
      else return null;
      return { done: { clientMutationId: null } };
    }
    if (query.includes("behindBy")) return { repository: { c0: { compare: { behindBy: 3 } }, c1: { compare: { behindBy: 0 } } } };
    if (query.includes("baseRefName: $branch")) return { repository: { pullRequests: { nodes: [] } } };
    if (query.includes("fragment layer on")) {
      const entries = below && { nodes: [{ pullRequest: below }, { pullRequest: pull }] };
      const stackEntry = below && { ...pull.stackEntry, stack: { ...pull.stackEntry.stack, baseRefName: "trunk", entries } };
      return { repository: { defaultBranchRef: { name: "trunk" }, pullRequest: { ...pull, stackEntry } } };
    }
    if (query.includes("$requested")) return { requested: list(), mine: null, reviewed: null, mentioned: null, assigned: null };
    if (query.includes("$open")) return { open: list() };
    if (query.includes("$found")) return { found: list() };
    if (query.includes("defaultBranchRef")) {
      const names = (...all) => ({ totalCount: all.length, nodes: all.map((name) => ({ name })) });
      return { repository: { defaultBranchRef: { name: "trunk" }, viewerPermission: "WRITE", isArchived: false, branches: names("fix/it", "trunk"), tags: names("v1") } };
    }
    if (`${variables.owner}/${variables.name}` !== REPO || variables.number !== pull.number) return { repository: null };
    if (query.includes("states: PENDING")) return { repository: { pullRequest: { headRefOid: pull.headRefOid, reviews: { nodes: [] } } } };
    if (query.includes("commits(last: 100)")) {
      const nodes = COMMITS.map((c) => ({ commit: { oid: c.sha, statusCheckRollup: { state: c.checks } } }));
      return { repository: { pullRequest: { commits: { nodes } } } };
    }
    if (query.includes("viewerViewedState")) {
      const nodes = fixture.files.map(({ path }) => ({ path, viewerViewedState: viewed.has(path) ? "VIEWED" : "UNVIEWED" }));
      return { repository: { pullRequest: { files: { pageInfo: { hasNextPage: false }, nodes } } } };
    }
    return { repository: { pullRequest: pull } };
  }

  /** What the REST api answers, or undefined for 404. */
  function rest(method, path, body, accept = "") {
    const at = `${method} ${path}`;
    if (at === `GET /repos/${REPO}/git/trees/HEAD`) {
      const dirs = ["cmd", "cmd/gen", "internal"].map((of) => ({ path: of, type: "tree" }));
      return { truncated: false, tree: [...dirs, ...Object.entries(files).map(([of, text]) => ({ path: of, type: "blob", size: text.length }))] };
    }
    if (at === `GET /repos/${REPO}/commits`) {
      return [{ sha: "c".repeat(40), commit: { message: "Greet everyone", author: { name: "ann", date: "2026-12-18T14:20:30Z" } }, author: user }];
    }
    const named = at.startsWith(`GET /repos/${REPO}/contents/`) && path.split("/contents/")[1];
    if (named && files[named]) {
      if (accept.includes("html")) return README;
      return { path: named, size: files[named].length, sha: blob(files[named]), encoding: "base64", content: Buffer.from(files[named]).toString("base64") };
    }
    if (at === "GET /user") return user;
    if (at === "GET /user/installations") return { total_count: 1, installations: [{ id: 1 }] };
    if (at === `GET /repos/${REPO}/pulls/${pull.number}/files`) {
      return fixture.files.map(changed);
    }
    const committed = (c) => ({ sha: c.sha, commit: { message: c.message, author: { name: login, date: "2026-12-18T14:20:30Z" } }, author: user });
    if (since && at === `GET /repos/${REPO}/compare/${since.from}...${pull.headRefOid}`) {
      return { status: "ahead", merge_base_commit: { sha: since.from }, files: [since.file] };
    }
    if (since && at === `GET /repos/${REPO}/pulls/${pull.number}/commits`) return [since.from, pull.headRefOid].map((sha) => ({ sha, commit: { message: `at ${sha[0]}` } }));
    if (since && at === `GET /repos/${REPO}/commits/${pull.headRefOid}`) return { ...committed({ sha: pull.headRefOid, message: "at f" }), parents: [{ sha: since.from }], files: [since.file] };
    if (at === `GET /repos/${REPO}/pulls/${pull.number}/commits`) return COMMITS.map(committed);
    const commit = COMMITS.find((c) => at === `GET /repos/${REPO}/commits/${c.sha}`);
    if (commit) return { ...committed(commit), parents: [{ sha: "0".repeat(40) }], files: [changed(commit.file)] };
    if (at === `PUT /repos/${REPO}/pulls/${pull.number}/merge`) {
      pull.state = "MERGED";
      return { merged: true, sha: "d".repeat(40) };
    }
    if (at === `POST /repos/${REPO}/pulls/${pull.number}/comments`) return { ...written(body.body), node_id: "PRRC_new" };
    if (at === `PUT /repos/${REPO}/pulls/${pull.number}/merge-async`) return { status: "pending", details: { message: "Under way.", uuid: "ab-1" } };
    if (at === `GET /repos/${REPO}/pulls/${pull.number}/merge-async/ab-1`) {
      polls += 1;
      if (polls === 1) return { status: "pending", details: { message: "Under way.", uuid: "ab-1" } };
      for (const one of [below, pull]) one.state = "MERGED";
      return { status: "merged", details: { message: "Merged.", sha: "d".repeat(40) } };
    }
    if (at === `POST /repos/${REPO}/issues/${pull.number}/comments`) {
      const comment = written(body.body);
      pull.comments.nodes.push({ id: comment.node_id, createdAt: comment.created_at, body: body.body, bodyHTML: comment.body_html, author: user });
      pull.comments.totalCount += 1;
      updated();
      return comment;
    }
    if (at === `POST /repos/${REPO}/pulls/${pull.number}/reviews`) {
      const state = { APPROVE: "APPROVED", REQUEST_CHANGES: "CHANGES_REQUESTED", COMMENT: "COMMENTED" }[body.event];
      pull.latestReviews.nodes.push({ databaseId: 1, state, author: user });
      updated();
      return { ...written(body.body || ""), state };
    }
    return undefined;
  }

  const server = http.createServer(async (request, response) => {
    const url = new URL(request.url, "http://github");
    let text = "";
    for await (const part of request) text += part;
    const say = (status, body) => {
      const html = typeof body === "string";
      response.writeHead(status, { "content-type": html ? "text/html" : "application/json" });
      response.end(html ? body : JSON.stringify(body));
    };
    if (url.pathname === "/login/oauth/authorize") {
      challenge = url.searchParams.get("code_challenge");
      const back = new URL(url.searchParams.get("redirect_uri"));
      back.search = new URLSearchParams({ code: "code", state: url.searchParams.get("state") });
      response.writeHead(302, { location: back.href });
      return response.end();
    }
    if (url.pathname === "/login/oauth/access_token") {
      const form = new URLSearchParams(text);
      const proof = crypto.createHash("sha256").update(form.get("code_verifier") || "").digest("base64url");
      if (form.get("code") !== "code" || proof !== challenge) return say(200, { error: "bad_verification_code" });
      const token = `token-${tokens.size + 1}`;
      tokens.add(token);
      return say(200, { access_token: token, expires_in: 28800, refresh_token: "refresh" });
    }
    const body = text ? JSON.parse(text) : null;
    asked.push({ method: request.method, path: url.pathname, body });
    // Taking a token's access away is asked for as the app.
    if (request.method === "DELETE" && /^\/applications\/[^/]+\/token$/.test(url.pathname)) {
      tokens.delete(body.access_token);
      response.writeHead(204);
      return response.end();
    }
    if (!tokens.has((request.headers.authorization || "").replace(/^Bearer /, ""))) return say(401, { message: "Bad credentials" });
    if (url.pathname === "/graphql") {
      const data = graphql(body);
      return say(200, data ? { data } : { data: null, errors: [{ message: "not in the fake" }] });
    }
    const found = rest(request.method, url.pathname, body, request.headers.accept);
    return found === undefined ? say(404, { message: "Not Found" }) : say(200, found);
  });
  const ready = { state: "OPEN", isDraft: false, mergeable: "MERGEABLE", mergeStateStatus: "CLEAN", reviewDecision: "APPROVED" };
  await new Promise((listening) => { server.listen(0, "127.0.0.1", listening); });
  return {
    url: `http://127.0.0.1:${server.address().port}`, repo: REPO, pull, viewed, asked, tokens,
    /** Makes the pull request one that can be merged. */
    ready: () => Object.assign(pull, ready),
    /** Puts the pull request second in a stack of two. */
    stacked: () => {
      const entry = (position) => ({ position, stack: { number: 9, size: 2 } });
      Object.assign(pull, ready, { baseRefName: "lower", stackEntry: entry(2), repository: { ...pull.repository, viewerPermission: "WRITE", squashMergeAllowed: true } });
      below = { ...ready, number: 11, title: "The lower half", baseRefName: "trunk", headRefName: "lower", isCrossRepository: false, stackEntry: entry(1), commits: { totalCount: 2, nodes: [] } };
    },
    /** Reviewed by the user at an older commit, with the first file changed by `patch` since. */
    reviewed: (patch) => {
      const [{ path: filename }] = fixture.files;
      since = { from: "b".repeat(40), file: { filename, status: "modified", additions: 1, deletions: 1, patch } };
      Object.assign(pull, { viewerLatestReview: { commit: { oid: since.from } }, state: "OPEN" });
      pull.commits.totalCount = 2;
      return filename;
    },
    /** Has three react to the description. */
    react: () => { pull.reactionGroups = [{ content: "HEART", viewerHasReacted: false, reactors: { totalCount: 3 } }]; },
    /** Starts a thread as the user, on code that is gone since. */
    outdate: (body) => {
      const said = { id: "PRRC_old", createdAt: pull.createdAt, body, bodyHTML: `<p>${body}</p>`, author: user };
      pull.reviewThreads.nodes.push({ id: "PRRT_old", path: "gone.go", isResolved: false, isOutdated: true, line: null, startLine: null, diffSide: "RIGHT", subjectType: "LINE",
        hunk: { nodes: [{ diffHunk: "@@ -1,1 +1,1 @@\n+gone" }] }, comments: { totalCount: 1, nodes: [said] } });
      pull.reviewThreads.totalCount += 1;
    },
    /** Pushes a commit. */
    push: () => { pull.headRefOid = "e".repeat(40); },
    touch: () => updated(new Date(Date.now() + 60_000)),
    close: () => { server.closeAllConnections(); server.close(); },
  };
}

module.exports = { github };
