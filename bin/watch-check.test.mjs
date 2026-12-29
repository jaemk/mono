// node --test bin/watch-check.test.mjs

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:http";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { again, check, line } from "./watch-check.mjs";

const NOW = Date.parse("2026-12-29T10:43:00Z");
const answering = (answer) => ({ fetcher: async () => answer(), now: () => NOW, pause: 0 });
const looked = (minutes) => () =>
  Response.json({ looked: new Date(NOW - minutes * 60_000).toISOString() }, { status: 503 });

test("the watcher has to have looked in the last ten minutes", async () => {
  const cases = [
    [looked(1), true, "the watcher last looked 1 minutes ago"],
    [looked(10), true, "the watcher last looked 10 minutes ago"],
    [looked(45), false, "the watcher isn't watching: it last looked 45 minutes ago"],
    [() => Response.json({}), false, "the watcher isn't watching: it doesn't say when it last looked"],
    [() => new Response("<html>"), false, "the watcher isn't watching: it doesn't answer"],
    [() => { throw new TypeError("fetch failed"); }, false, "the watcher isn't watching: it doesn't answer"],
  ];
  for (const [answer, ok, says] of cases) assert.deepEqual(await check(answering(answer)), { ok, says });
});

test("a try that fails is made up for by the next, up to three", async () => {
  let calls = 0;
  const flaky = answering(() => (++calls < 3 ? new Response("", { status: 502 }) : looked(1)()));
  assert.equal((await check(flaky)).ok, true);
  assert.equal(calls, 3);
  calls = -1;
  assert.equal((await check(flaky)).ok, false);
});

test("after a deployment the watcher has to look once more", async () => {
  const none = () => new Response("", { status: 502 });
  const cases = [
    [[looked(2), looked(2), looked(1)], true, "the watcher looked again"],
    [[none, () => Response.json({}), looked(2), none, looked(1)], true, "the watcher looked again"],
    [[looked(1)], false, "the watcher isn't watching: it doesn't look again"],
    [[none], false, "the watcher isn't watching: it doesn't say when it last looked"],
  ];
  for (const [answers, ok, says] of cases) {
    let calls = 0;
    const found = await again(answering(() => answers[Math.min(calls++, answers.length - 1)]()));
    assert.deepEqual(found, { ok, says });
    assert.equal(calls, ok ? answers.length : 15);
  }
});

test("only a failure is marked, and only for GitHub", () => {
  assert.equal(line({ ok: false, says: "gone" }, "true"), "::error::gone");
  assert.equal(line({ ok: false, says: "gone" }, undefined), "gone");
  assert.equal(line({ ok: true, says: "there" }, "true"), "there");
});

test("the program asks the watcher and says what it found", async (t) => {
  const server = createServer((req, res) => res.end(JSON.stringify({ looked: new Date().toISOString() })));
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => server.close());
  const run = async (...args) => {
    const program = spawn(process.execPath, [fileURLToPath(new URL("./watch-check.mjs", import.meta.url)), ...args], {
      env: { WATCHER_URL: `http://127.0.0.1:${server.address().port}/`, PAUSE: "10" },
    });
    let said = "";
    program.stdout.on("data", (some) => (said += some));
    const [status] = await once(program, "close");
    return { said, status };
  };
  assert.deepEqual(await run(), { said: "the watcher last looked 0 minutes ago\n", status: 0 });
  assert.deepEqual(await run("--again"), { said: "the watcher looked again\n", status: 0 });
});
