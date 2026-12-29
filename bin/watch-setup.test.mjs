// node --test bin/watch-setup.test.mjs

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { chmodSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { fileURLToPath } from "node:url";

const SCRIPT = fileURLToPath(new URL("./watch-setup.sh", import.meta.url));
const TOKEN = "FlyV1 fm2_test";

// stand-ins, which write down their arguments and what a secret is set to
const FLY = `#!/usr/bin/env bash
echo "fly $*" >>"$CALLS"
if [ "$1" = tokens ]; then printf '%s' "$MADE"; fi
`;
const GH = `#!/usr/bin/env bash
echo "gh $*" >>"$CALLS"
if [ "$1" = secret ]; then echo "secret: $(cat)" >>"$CALLS"; fi
case "$*" in *--jq*) printf '%s' "$BRANCHES" ;; esac
`;

let dir;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "watch-setup-"));
  for (const [name, text] of [["fly", FLY], ["gh", GH]]) {
    writeFileSync(join(dir, name), text);
    chmodSync(join(dir, name), 0o755);
  }
  writeFileSync(join(dir, "calls"), "");
});

afterEach(() => rmSync(dir, { recursive: true }));

async function run(mode, { answer = "y", branches = "", made = JSON.stringify({ token: TOKEN }) } = {}) {
  const child = spawn("bash", [SCRIPT, mode], {
    // not the PATH of whoever runs this, which may have the real ones
    env: { PATH: `${dir}:/usr/bin:/bin`, CALLS: join(dir, "calls"), BRANCHES: branches, MADE: made },
  });
  let said = "";
  for (const out of [child.stdout, child.stderr]) out.on("data", (data) => (said += data));
  child.stdin.on("error", () => {});
  child.stdin.end(`${answer}\n`);
  const code = await new Promise((resolve) => child.on("close", resolve));
  const calls = readFileSync(join(dir, "calls"), "utf8").split("\n").filter(Boolean);
  return { code, said, calls };
}

const ENVIRONMENT = "repos/jaemk/mono/environments/kom-watch";
const LIMIT = [
  `gh api -X PUT ${ENVIRONMENT} --silent -F deployment_branch_policy[protected_branches]=false ` +
    "-F deployment_branch_policy[custom_branch_policies]=true",
  `gh api ${ENVIRONMENT}/deployment-branch-policies --jq .branch_policies[].name`,
];
const MAIN = `gh api -X POST ${ENVIRONMENT}/deployment-branch-policies --silent -f name=main -f type=branch`;
const MAKE = "fly tokens create deploy -a kom-watch --name GitHub deploys kom-watch --expiry 17520h --json";
const SAVE = ["gh secret set KOM_WATCH_DEPLOY_TOKEN -R jaemk/mono --env kom-watch", `secret: ${TOKEN}`];

test("GitHub gets a token for the watcher's app, for runs on main only, and it isn't shown", async () => {
  const { code, said, calls } = await run("github");
  assert.equal(code, 0, said);
  assert.deepEqual(calls, [...LIMIT, MAIN, MAKE, ...SAVE]);
  assert.doesNotMatch(said, /fm2_test/);
});

test("a new token takes the place of the one before", async () => {
  const { code, calls } = await run("github", { branches: "main" });
  assert.equal(code, 0);
  assert.deepEqual(calls, [...LIMIT, MAKE, ...SAVE]);
});

test("no token is made while other branches may use it", async () => {
  const { code, said, calls } = await run("github", { branches: "main\nother" });
  assert.equal(code, 1);
  assert.match(said, /other branches than main/);
  assert.deepEqual(calls, LIMIT);
});

test("a token that can't be made leaves the secret alone", async () => {
  for (const made of ["", "{}"]) {
    writeFileSync(join(dir, "calls"), "");
    const { code, calls } = await run("github", { branches: "main", made });
    assert.notEqual(code, 0);
    assert.deepEqual(calls, [...LIMIT, MAKE]);
  }
});

test("nothing happens without a yes", async () => {
  const { code, calls } = await run("github", { answer: "" });
  assert.equal(code, 1);
  assert.deepEqual(calls, []);
});

const DEPLOY = "fly deploy . --config watch/fly.toml --remote-only --ha=false --build-context-warn-size 0";

test("it deploys with fly, or with flyctl where that is its only name", async () => {
  assert.deepEqual((await run("deploy")).calls, [DEPLOY]);
  renameSync(join(dir, "fly"), join(dir, "flyctl"));
  assert.deepEqual((await run("deploy")).calls, [DEPLOY, DEPLOY]);
  rmSync(join(dir, "flyctl"));
  const { code, said } = await run("deploy");
  assert.equal(code, 1);
  assert.match(said, /missing fly/);
});
