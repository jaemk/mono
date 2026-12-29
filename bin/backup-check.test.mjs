// node --test bin/backup-check.test.mjs

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { LIST, MOST_HOURS, check, checkWatcher, judge, listBackups, startedAt } from "./backup-check.mjs";

const NOW = Date.parse("2026-12-29T10:43:00Z");
const TOKEN = "FlyV1 fm2_test";
const done = (backup_id) => ({ backup_id, status: "DONE" });
const failed = (backup_id) => ({ backup_id, status: "FAILED" });

/** A stand-in for Fly's api. `exec` says what each machine answers, by its id. */
function fly(machines, exec = {}) {
  const asked = [];
  const answer = (status, body) =>
    new Response(typeof body === "string" ? body : JSON.stringify(body), { status });
  const fetcher = async (url, options) => {
    asked.push({ url, ...options });
    const id = /machines\/(\w+)\/exec$/.exec(url)?.[1];
    if (!id) return Array.isArray(machines) ? answer(200, machines) : answer(machines, "no");
    const said = exec[id];
    return typeof said === "number" ? answer(said, "secret detail") : answer(200, said);
  };
  return { asked, fetcher };
}

const listed = (backups) => ({ exit_code: 0, stdout: JSON.stringify({ backups_list: backups }) });

test("a backup's id is when it started, in UTC", () => {
  assert.equal(startedAt("20261229T012949"), Date.parse("2026-12-29T01:29:49Z"));
  assert.throws(() => startedAt("nightly"), /not a time/);
});

test("a good backup of the last day passes", () => {
  const { ok, says } = judge([done("20261227T185933"), done("20261229T012949")], NOW);
  assert.equal(ok, true);
  assert.equal(says, "kom-db's last good backup is 9.2 hours old (2026-12-29 01:29 UTC), with 0 failed since");
});

test("an older one does not, and the failures since are counted", () => {
  // as it was on 2026-12-28, with a failure before the last good one
  const backups = [
    failed("20261227T185520"),
    done("20261227T185933"),
    failed("20261228T185937"),
    failed("20261228T190017"),
  ];
  const { ok, says } = judge(backups, Date.parse("2026-12-28T23:00:00Z"));
  assert.equal(ok, false);
  assert.match(says, /28\.0 hours old \(2026-12-27 18:59 UTC\), with 2 failed since/);
});

test("the limit is 26 hours, unless another is given", () => {
  assert.equal(MOST_HOURS, 26);
  const backups = [done("20261228T084300")];
  assert.equal(judge(backups, NOW).ok, true);
  assert.equal(judge(backups, NOW + 1000).ok, false);
  assert.equal(judge(backups, NOW, 25).ok, false);
  assert.equal(judge(backups, NOW, 0).ok, false);
});

test("the order of the list does not matter", () => {
  assert.equal(judge([done("20261229T012949"), done("20261220T181820")], NOW).ok, true);
});

test("failed and unfinished backups are not good ones", () => {
  const backups = [failed("20261229T012949"), { backup_id: "20261229T100000", status: "STARTED" }];
  assert.deepEqual(judge(backups, NOW), { ok: false, says: "kom-db has no good backup" });
  assert.deepEqual(judge([], NOW), { ok: false, says: "kom-db has no good backup" });
});

test("a running machine is asked, with the command that the token allows", async () => {
  const machines = [
    { id: "stopped1", state: "stopped" },
    { id: "started1", state: "started" },
    { id: "started2", state: "started" },
  ];
  const { asked, fetcher } = fly(machines, { started1: listed([done("20261229T012949")]) });
  assert.deepEqual(await listBackups(fetcher, TOKEN), [done("20261229T012949")]);
  assert.deepEqual(
    asked.map((a) => [a.method, a.url.replace(/.*kom-db/, ""), a.headers.authorization]),
    [
      ["GET", "/machines", TOKEN],
      ["POST", "/machines/started1/exec", TOKEN],
    ],
  );
  assert.deepEqual(JSON.parse(asked[1].body).command, LIST);
  const setup = readFileSync(new URL("./backup-check-setup.sh", import.meta.url), "utf8");
  assert.ok(setup.includes(`-- ${LIST.join(" ")} |`));
});

test("when one machine can't list them, the next is asked", async () => {
  const machines = ["a", "b", "c", "d"].map((id) => ({ id, state: "started" }));
  const { fetcher } = fly(machines, {
    a: 500,
    b: { exit_code: 1, stdout: "" },
    c: { exit_code: 0, stdout: "not json" },
    d: listed([done("20261229T012949")]),
  });
  assert.equal((await listBackups(fetcher, TOKEN)).length, 1);
});

test("not being able to tell fails after three tries, and repeats nothing that Fly said", async () => {
  const cases = [
    [fly(401), "Fly answered 401"],
    [fly([{ id: "a", state: "stopped" }]), "no machine of kom-db is running"],
    [fly([{ id: "a", state: "started" }], { a: 403 }), "Fly answered 403"],
    [fly([{ id: "a", state: "started" }], { a: { exit_code: 3, stdout: "secret detail" } }), "listing the backups ended with 3"],
    [fly([{ id: "a", state: "started" }], { a: { stdout: "secret detail" } }), "the list of backups is not JSON"],
    [fly([{ id: "a", state: "started" }], { a: { stdout: "{}" } }), "the list of backups has another form"],
  ];
  for (const [{ asked, fetcher }, why] of cases) {
    const { ok, says } = await check({ fetcher, token: TOKEN, pause: 0 });
    assert.equal(ok, false);
    assert.equal(says, `can't tell whether kom-db is backed up: ${why}`);
    assert.equal(asked.filter((a) => a.method === "GET").length, 3);
  }
});

test("a try that fails is made up for by the next", async () => {
  const { fetcher } = fly([{ id: "a", state: "started" }], { a: listed([done("20261229T012949")]) });
  let calls = 0;
  const flaky = (...args) => {
    if (calls++ === 0) throw new Error("fetch failed");
    return fetcher(...args);
  };
  const { ok } = await check({ fetcher: flaky, token: TOKEN, now: () => NOW, pause: 0 });
  assert.equal(ok, true);
});

test("the watcher has to have looked in the last ten minutes", async () => {
  const answering = (answer) => ({ fetcher: async () => answer(), now: () => NOW, pause: 0 });
  const looked = (minutes) => () =>
    Response.json({ looked: new Date(NOW - minutes * 60_000).toISOString() }, { status: 503 });
  const cases = [
    [looked(1), true, "the watcher last looked 1 minutes ago"],
    [looked(10), true, "the watcher last looked 10 minutes ago"],
    [looked(45), false, "the watcher isn't watching: it last looked 45 minutes ago"],
    [() => Response.json({}), false, "the watcher isn't watching: it doesn't say when it last looked"],
    [() => new Response("<html>"), false, "the watcher isn't watching: it doesn't answer"],
    [() => { throw new TypeError("fetch failed"); }, false, "the watcher isn't watching: it doesn't answer"],
  ];
  for (const [answer, ok, says] of cases) assert.deepEqual(await checkWatcher(answering(answer)), { ok, says });
  let calls = 0;
  const flaky = answering(() => (calls++ ? looked(1)() : new Response("", { status: 502 })));
  assert.equal((await checkWatcher(flaky)).ok, true);
});

test("the program fails without a token, and marks why for GitHub", () => {
  const run = (env) =>
    spawnSync(process.execPath, [fileURLToPath(new URL("./backup-check.mjs", import.meta.url))], {
      encoding: "utf8",
      env,
    });
  const here = run({});
  assert.equal(here.status, 1);
  assert.equal(here.stdout, "KOM_DB_BACKUP_TOKEN is not set\n");
  assert.equal(run({ GITHUB_ACTIONS: "true" }).stdout, "::error::KOM_DB_BACKUP_TOKEN is not set\n");
});
