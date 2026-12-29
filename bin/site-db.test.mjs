// node --test bin/site-db.test.mjs

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { after, before, beforeEach, test } from "node:test";
import { fileURLToPath } from "node:url";

const SCRIPT = fileURLToPath(new URL("./site-db.sh", import.meta.url));
const TOKEN = "fm2_test";

// a stand-in for fly, which writes down its arguments and what the secrets command is given
const FLY = `#!/usr/bin/env bash
if [ "$1 $2" = "auth token" ]; then echo ${TOKEN}; exit; fi
echo "$*" >>"$CALLS"
if [ "$1" = "secrets" ]; then cat >>"$CALLS"; fi
`;

let dir, server, api, there;

before(async () => {
  dir = mkdtempSync(join(tmpdir(), "site-db-"));
  writeFileSync(join(dir, "fly"), FLY);
  chmodSync(join(dir, "fly"), 0o755);
  server = createServer((request, response) => {
    const path = request.url.replace(/^\/v1\/postgres\/\w+\//, "");
    const answer = {
      databases: there.databases.map((name) => ({ name })),
      users: there.users.map((username) => ({ username, role: "schema_admin" })),
      "users/newsite/credentials": there.password && { username: "newsite", password: there.password },
    }[path];
    const allowed = request.headers.authorization === `Bearer ${TOKEN}`;
    response.statusCode = !allowed ? 401 : answer ? 200 : 404;
    response.end(JSON.stringify(response.statusCode === 200 ? { data: answer } : { error: "no" }));
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  api = `http://127.0.0.1:${server.address().port}`;
});

after(() => {
  server.close();
  rmSync(dir, { recursive: true });
});

beforeEach(() => {
  writeFileSync(join(dir, "calls"), "");
  there = { databases: ["spot"], users: ["fly-user", "spot"], password: "p/w" };
});

async function run(...args) {
  const child = spawn("bash", [SCRIPT, ...args], {
    env: { PATH: dir + delimiter + process.env.PATH, FLY_API: api, CALLS: join(dir, "calls") },
  });
  let said = "";
  for (const out of [child.stdout, child.stderr]) out.on("data", (data) => (said += data));
  const code = await new Promise((resolve) => child.on("close", resolve));
  const calls = readFileSync(join(dir, "calls"), "utf8").split("\n").filter(Boolean);
  return { code, said, calls };
}

const SECRET = [
  "secrets import --stage -a kom-mono",
  "NEWSITE_DATABASE_URL=postgres://newsite:p%2Fw@direct.kyzl60x3ekl0pj9g.flympg.net:5432/newsite",
];

test("a new site gets a database, a user, and the secret, and the password isn't shown", async () => {
  const { code, said, calls } = await run("newsite");
  assert.equal(code, 0, said);
  assert.deepEqual(calls, [
    "mpg databases create kyzl60x3ekl0pj9g --name newsite",
    "mpg users create kyzl60x3ekl0pj9g --username newsite --role schema_admin",
    ...SECRET,
  ]);
  assert.doesNotMatch(said, /p\/w|p%2Fw|fm2_test/);
});

test("what is there already is kept", async () => {
  there.databases.push("newsite");
  there.users.push("newsite");
  assert.deepEqual((await run("newsite")).calls, SECRET);
});

test("a site can be led to another cluster", async () => {
  there.databases.push("newsite");
  there.users.push("newsite");
  const { calls } = await run("newsite", "0123456789abcdef");
  assert.deepEqual(calls, [SECRET[0], SECRET[1].replace("kyzl60x3ekl0pj9g", "0123456789abcdef")]);
});

test("a password that can't be read leaves the secret alone", async () => {
  there.password = undefined;
  const { code, calls } = await run("newsite");
  assert.notEqual(code, 0);
  assert.ok(!calls.some((call) => call.startsWith("secrets")));
});

test("only a plain name and a cluster's id are taken", async () => {
  for (const args of [[], ["New"], ["a b"], ["x;y"], ["-a"], ["newsite", "kom-pg"], ["newsite", "../../v1/apps/x"]]) {
    const { code, said, calls } = await run(...args);
    assert.equal(code, 2);
    assert.match(said, /^usage: /);
    assert.deepEqual(calls, []);
  }
});
