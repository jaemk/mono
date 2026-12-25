// A GitHub that is only what strata asks of it, on this machine: its sign in, the few reads of its
// API, and git's own protocol, answered by the real git from repositories in a folder.
const { execFileSync, spawn } = require("node:child_process");
const { mkdirSync, writeFileSync } = require("node:fs");
const { createServer } = require("node:http");
const path = require("node:path");

/** Serves the bare repositories at `folder/<owner>/<name>.git`. */
async function github(folder) {
  const hub = {
    asked: [],
    /** Those the app is installed on, the last pushed first. */
    repos: [],
    /** Whether the token still works. */
    signedIn: true,
  };
  const server = createServer(async (request, response) => {
    const url = new URL(request.url, "http://github");
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    const body = Buffer.concat(chunks);
    hub.asked.push(`${request.method} ${url.pathname}`);
    const json = (value, status = 200) => {
      response.writeHead(status, { "content-type": "application/json" });
      response.end(JSON.stringify(value));
    };

    if (url.pathname === "/login/oauth/authorize") {
      const back = new URL(url.searchParams.get("redirect_uri"));
      back.search = new URLSearchParams({ code: "good", state: url.searchParams.get("state") });
      response.writeHead(302, { location: back.href });
      return response.end();
    }
    if (url.pathname === "/login/oauth/access_token") {
      hub.signedIn = true;
      return json({ access_token: "token", expires_in: 28800, refresh_token: "refresh" });
    }
    if (request.method === "DELETE") {
      hub.signedIn = false;
      response.writeHead(204);
      return response.end();
    }

    const git = /^\/([\w-]+\/[\w-]+\.git)\/git-upload-pack$/.exec(url.pathname);
    if (git) {
      const pack = spawn("git", ["upload-pack", "--stateless-rpc", path.join(folder, git[1])], {
        env: { ...process.env, GIT_PROTOCOL: request.headers["git-protocol"] },
        stdio: ["pipe", "pipe", "inherit"],
      });
      response.writeHead(200, { "content-type": "application/x-git-upload-pack-result" });
      pack.stdout.pipe(response);
      return pack.stdin.end(body);
    }

    if (!hub.signedIn) return json({ message: "Bad credentials" }, 401);
    const about = (name) => ({
      full_name: name,
      private: name.endsWith("-private"),
      html_url: `https://github.com/${name}`,
      pushed_at: `2026-12-${String(28 - hub.repos.indexOf(name)).padStart(2, "0")}T00:00:00Z`,
    });
    if (url.pathname === "/user") return json({ login: "ann" });
    if (url.pathname === "/user/installations")
      return json({ total_count: 1, installations: [{ id: 1 }] });
    if (url.pathname === "/user/installations/1/repositories")
      return json({ repositories: hub.repos.map(about) });
    const name = url.pathname.replace("/repos/", "");
    return hub.repos.includes(name) ? json(about(name)) : json({ message: "Not Found" }, 404);
  });
  await new Promise((up) => server.listen(0, "127.0.0.1", up));
  hub.url = `http://127.0.0.1:${server.address().port}`;
  hub.close = () => {
    server.closeAllConnections();
    server.close();
  };
  return hub;
}

/** Makes a repository, and gives what adds a commit to it. */
function repository(folder, name) {
  const bare = path.join(folder, `${name}.git`);
  const work = path.join(folder, "work", name);
  mkdirSync(work, { recursive: true });
  let made = 0;
  const git = (at, ...args) =>
    execFileSync("git", ["-C", at, ...args], {
      env: {
        ...process.env,
        GIT_CONFIG_GLOBAL: "/dev/null",
        GIT_AUTHOR_NAME: "Ann", GIT_AUTHOR_EMAIL: "ann@example.com",
        GIT_COMMITTER_NAME: "Ann", GIT_COMMITTER_EMAIL: "ann@example.com",
        // A commit a month, from 2020.
        GIT_AUTHOR_DATE: `${1577880000 + made * 2629800} +0000`,
        GIT_COMMITTER_DATE: `${1577880000 + made * 2629800} +0000`,
      },
      stdio: ["ignore", "pipe", "inherit"],
    });
  execFileSync("git", ["init", "--quiet", "--bare", "--initial-branch=main", bare]);
  git(bare, "config", "uploadpack.allowFilter", "true");
  git(work, "init", "--quiet", "--initial-branch=main");
  git(work, "remote", "add", "origin", bare);
  return {
    commit(files, subject) {
      for (const [file, text] of Object.entries(files)) writeFileSync(path.join(work, file), text);
      git(work, "add", "--all");
      git(work, "commit", "--quiet", "--message", subject);
      made += 1;
    },
    tag: (tag) => git(work, "tag", "--annotate", "--message", tag, tag),
    push: () => git(work, "push", "--quiet", "--tags", "origin", "main"),
  };
}

module.exports = { github, repository };
