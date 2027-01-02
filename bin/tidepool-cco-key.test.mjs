// node --test bin/tidepool-cco-key.test.mjs

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { after, before, beforeEach, test } from "node:test";
import { fileURLToPath } from "node:url";

const SCRIPT = fileURLToPath(new URL("./tidepool-cco-key.sh", import.meta.url));
const KEY = "test-key-0123456789";
const WAVES = { type: "FeatureCollection", features: [{ properties: { sensor: "Porthleven", hs: 2.1 } }] };

// stand-ins that write down their arguments, and fly's what it is given
const FLY = `#!/usr/bin/env bash
echo "fly $*" >>"$CALLS"
cat >>"$CALLS"
`;
const CURL = `#!/usr/bin/env bash
echo "curl $*" >>"$CALLS"
exec "$REAL_CURL" "$@"
`;

let dir, server, api, asked, status;

before(async () => {
  dir = mkdtempSync(join(tmpdir(), "cco-key-"));
  for (const [name, text] of [["fly", FLY], ["curl", CURL]]) {
    writeFileSync(join(dir, name), text);
    chmodSync(join(dir, name), 0o755);
  }
  server = createServer((request, response) => {
    asked.push([request.url, request.headers["x-api-key"], request.headers.referer]);
    response.statusCode = status;
    response.end(status === 200 ? JSON.stringify(WAVES) : "no");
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
  rmSync(join(dir, "waves.json"), { force: true });
  asked = [];
  status = 200;
});

const realCurl = () => {
  const found = process.env.PATH.split(delimiter).map((at) => join(at, "curl")).find(existsSync);
  assert.ok(found, "curl");
  return found;
};

async function run(typed, ...args) {
  const child = spawn("bash", [SCRIPT, ...args], {
    env: { PATH: dir + delimiter + process.env.PATH, CCO_API: api, CALLS: join(dir, "calls"), REAL_CURL: realCurl() },
  });
  let said = "";
  for (const out of [child.stdout, child.stderr]) out.on("data", (data) => (said += data));
  child.stdin.on("error", () => {}); // it can end before it has read all
  child.stdin.end(typed);
  const code = await new Promise((resolve) => child.on("close", resolve));
  const calls = readFileSync(join(dir, "calls"), "utf8").split("\n").filter(Boolean);
  return { code, said, calls };
}

test("a key that works is staged, with one request that names our domain", async () => {
  const { code, said, calls } = await run(`  ${KEY} \n`);
  assert.equal(code, 0, said);
  assert.deepEqual(asked, [["/observations/waves/latest.geojson", KEY, "https://tidepools.earth/"]]);
  assert.deepEqual(calls.slice(1), ["fly secrets import --stage -a kom-mono", `TIDEPOOL_EARTH_CCO_KEY=${KEY}`]);
  assert.match(said, /the key works: 1 stations/);
});

test("the key isn't shown, and is no argument of a program", async () => {
  const { said, calls } = await run(`${KEY}\n`);
  assert.ok(!said.includes(KEY));
  for (const call of calls.filter((call) => /^(curl|fly) /.test(call))) assert.ok(!call.includes(KEY), call);
});

test("the answer is kept when a file is named, without the key", async () => {
  const file = join(dir, "waves.json");
  assert.equal((await run(`${KEY}\n`, file)).code, 0);
  assert.deepEqual(JSON.parse(readFileSync(file, "utf8")), WAVES);
});

test("a key that they refuse is not staged", async () => {
  for (const [answer, why] of [[401, /don't know this key/], [403, /another domain/], [503, /503/]]) {
    status = answer;
    const { code, said, calls } = await run(`${KEY}\n`);
    assert.equal(code, 1);
    assert.match(said, why);
    assert.ok(!calls.some((call) => call.startsWith("fly")), said);
  }
});

test("what can't be a key is not tried", async () => {
  for (const typed of ["", "\n", "short\n", "key with \"quotes\" in it\n", "a=1;touch /tmp/x\n"]) {
    const { code, calls } = await run(typed);
    assert.equal(code, 2, typed);
    assert.deepEqual([asked, calls], [[], []]);
  }
});
