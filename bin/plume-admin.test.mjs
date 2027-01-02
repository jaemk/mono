// node --test bin/plume-admin.test.mjs

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";

const ADMIN = fileURLToPath(new URL("./plume-admin.sh", import.meta.url));
const SETUP = fileURLToPath(new URL("./plume-setup.sh", import.meta.url));

// a stand-in for fly, which writes down its arguments, an argument to a line, and what the secrets
// command is given
const FLY = `#!/usr/bin/env bash
if [ "$1 $2" = "secrets list" ]; then echo '[{"name":"PLUME_DATABASE_URL"}]'; exit; fi
printf '%s\\n' "$@" >>"$CALLS"
if [ "$1 $2" = "secrets import" ]; then cat >>"$CALLS"; fi
`;

let dir;

before(() => {
  dir = mkdtempSync(join(tmpdir(), "plume-admin-"));
  writeFileSync(join(dir, "fly"), FLY);
  chmodSync(join(dir, "fly"), 0o755);
});
after(() => rmSync(dir, { recursive: true }));

function run(script, args, { input = "", env = {} } = {}) {
  writeFileSync(join(dir, "calls"), "");
  const all = { PATH: dir + delimiter + process.env.PATH, CALLS: join(dir, "calls"), ...env };
  const { status, stdout, stderr } = spawnSync("bash", [script, ...args], { input, env: all, encoding: "utf8" });
  const calls = readFileSync(join(dir, "calls"), "utf8").split("\n").filter(Boolean);
  return { code: status, said: stdout + stderr, calls };
}

test("a command runs on a machine of the app", () => {
  for (const args of [["invite"], ["report", "12"], ["suspend", "marie.curie-2"]]) {
    const { code, calls } = run(ADMIN, args);
    assert.equal(code, 0);
    assert.deepEqual(calls, ["ssh", "console", "-q", "-a", "kom-mono", "-C", `/app/mono plume ${args.join(" ")}`]);
  }
});

test("what can't be undone asks first", () => {
  assert.deepEqual(run(ADMIN, ["delete", "marie"], { input: "n\n" }).calls, []);
  assert.equal(run(ADMIN, ["delete-group", "3"], { input: "y\n" }).calls.at(-1), "/app/mono plume delete-group 3");
});

test("only plain words get through", () => {
  for (const args of [[], ["invite; id"], ["suspend", "a b"], ["report", "$(id)"], ["suspend", "a", "b"]]) {
    const { code, calls } = run(ADMIN, args);
    assert.equal(code, 2);
    assert.deepEqual(calls, []);
  }
  assert.match(run(ADMIN, []).said, /^bash bin\/plume-admin\.sh invite /);
});

test("a database that is there is kept, and the next deploy serves plume", () => {
  assert.deepEqual(run(SETUP, ["db"]).calls, ["secrets", "set", "--stage", "-a", "kom-mono", "PLUME_ENABLED=true"]);
});

test("email's secrets are given on standard input, and not shown", () => {
  const env = {
    PLUME_RESEND_API_KEY: "re_secret",
    PLUME_EMAIL_FROM: "Plume <plume@mail.example.com>",
    PLUME_OPERATOR_EMAIL: "me@example.com",
  };
  const { code, said, calls } = run(SETUP, ["email"], { input: "y\n", env });
  assert.equal(code, 0, said);
  assert.deepEqual(calls, ["secrets", "import", "-a", "kom-mono", ...Object.entries(env).map((e) => e.join("="))]);
  assert.doesNotMatch(said, /re_secret/);
  for (const wrong of [{ PLUME_RESEND_API_KEY: "x" }, { PLUME_EMAIL_FROM: "plume@example.com" }, { PLUME_OPERATOR_EMAIL: "me" }]) {
    const { code, calls } = run(SETUP, ["email"], { input: "y\n", env: { ...env, ...wrong } });
    assert.equal(code, 1);
    assert.deepEqual(calls, []);
  }
});
