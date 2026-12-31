// node --test watch/main.test.mjs: whole rounds, with a stand-in for everything that is asked.

import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { APP, CLUSTER, DB_APP, SITES, look } from "./checks.mjs";
import { MOST, line } from "./evidence.mjs";
import { Watcher } from "./main.mjs";

const MINUTE = 60_000;
const NOW = Date.parse("2026-12-29T10:00:00Z");
const LINK = "https://claude.ai/code/session_1";
const FIRE = "https://api.anthropic.com/v1/claude_code/routines/trig_1/fire";

const machine = (id) => ({
  id,
  state: "started",
  region: "iad",
  host_status: "ok",
  image_ref: { tag: "deployment-0123456789ab", digest: "sha256:1" },
  config: { guest: { cpus: 2, cpu_kind: "shared", memory_mb: 1024 }, env: { SECRET: "of the config" } },
  checks: [{ name: "status", status: "passing", updated_at: "2026-12-29T01:00:00Z" }],
  events: [{ type: "start", status: "started", source: "flyd", timestamp: NOW - 60 * MINUTE }],
});
const metric = (__name__, value, more) => ({
  metric: { __name__, app: DB_APP, instance: "a", ...more },
  value: [NOW / 1000, String(value)],
});
const METRICS = [
  metric("patroni_primary", 1),
  metric("patroni_primary", 0, { instance: "b" }),
  metric("patroni_postgres_running", 1),
  metric("patroni_postgres_running", 1, { instance: "b" }),
  metric("pg_downstream_count", 1, { state: "streaming" }),
];
/** Ten minutes of the sites, with so many answers that are errors. */
const traffic = (errors) =>
  Object.entries({ answers: 400, slow: 0, errors }).map(([what, value]) => ({
    metric: { what },
    value: [NOW / 1000, String(value)],
  }));

/** Everything that the watcher asks, with `world` to change what it answers. */
function outside(world) {
  const sent = { emails: [], sessions: [] };
  const fetcher = async (url, options = {}) => {
    const { pathname, host } = new URL(url);
    const body = options.body && JSON.parse(options.body);
    if (url === FIRE) {
      sent.sessions.push(body.text);
      return Response.json({ claude_code_session_url: LINK });
    }
    if (host === "api.resend.com") {
      if (world.noEmail) return new Response("", { status: 500 });
      sent.emails.push(body);
      return Response.json({ id: "1" });
    }
    if (pathname === "/status/databases") {
      const sites = Object.fromEntries(SITES.map((name) => [name, !world.down]));
      return Response.json({ sites }, { status: world.down ? 503 : 200 });
    }
    if (host === "api.machines.dev") {
      if (pathname === `/v1/apps/${APP}/machines`) return Response.json([machine("d")]);
      if (pathname === `/v1/postgres/${CLUSTER}/backups`) {
        return Response.json({ data: [{ type: "full", status: "completed", started_at: "2026-12-29T04:16:01Z" }] });
      }
      assert.equal(pathname, `/v1/postgres/${CLUSTER}`);
      const size = { cpu_kind: "shared", cpus: 2, memory_mb: 1024, disk_size_gb: 10, pg_major_version: "18" };
      const owner = { organization: { name: "of the owner" }, attached_apps: [] };
      return Response.json({ data: { status: "ready", plan: "basic", region: "iad", replicas: 1, ...size, ...owner } });
    }
    if (pathname === "/graphql") {
      return Response.json({ data: { app: { releases: { nodes: [{ version: 1, status: "complete", createdAt: "x" }] } } } });
    }
    if (pathname.endsWith("/query")) {
      const ofSites = new URL(url).searchParams.get("query").includes('"answers"');
      return Response.json({ data: { result: ofSites ? traffic(world.errors ?? 0) : METRICS } });
    }
    if (pathname.endsWith("/query_range")) {
      const values = [[NOW / 1000 - 600, "0.5"], [NOW / 1000, "0.03"]];
      return Response.json({ data: { result: [{ metric: { instance: "a" }, values }] } });
    }
    if (pathname.endsWith("/logs")) {
      const line = (message) => ({ attributes: { timestamp: new Date(NOW).toISOString(), instance: "a", message } });
      return Response.json({ data: ["FATAL: from 203.0.113.9", ...(world.log ?? [])].map(line), meta: { next_token: "1" } });
    }
    return new Response("");
  };
  return { fetcher, sent };
}

function setUp(t, world = {}, env = {}) {
  const dir = mkdtempSync(join(tmpdir(), "watch-"));
  t.after(() => rmSync(dir, { recursive: true }));
  let now = NOW;
  const said = [];
  const { fetcher, sent } = outside(world);
  const all = {
    STATE_FILE: join(dir, "deeper", "state.json"),
    FLY_READ_TOKEN: "read-token",
    RESEND_API_KEY: "re_test",
    ALERT_FROM: "Watch <watch@example.com>",
    ALERT_TO: "me@example.com",
    CLAUDE_FIRE_URL: FIRE,
    CLAUDE_FIRE_TOKEN: "sk-test",
    ...env,
  };
  const make = () => new Watcher(all, { fetcher, now: () => now, log: (s) => said.push(s) });
  const rounds = async (watcher, times) => {
    for (let i = 0; i < times; i++) {
      await watcher.round();
      now += MINUTE;
    }
  };
  return { file: all.STATE_FILE, make, rounds, said, sent, wait: (ms) => (now += ms), world };
}

test("nobody is told while all is well", async (t) => {
  const { make, rounds, sent, said } = setUp(t);
  await rounds(make(), 20);
  assert.deepEqual(sent, { emails: [], sessions: [] });
  assert.deepEqual(said, []);
});

test("an outage: one session, one email, and another email when it is over", async (t) => {
  const { make, rounds, sent, world } = setUp(t, { down: true });
  const watcher = make();
  await rounds(watcher, 2);
  assert.equal(sent.emails.length, 0);
  await rounds(watcher, 20);
  assert.equal(sent.sessions.length, 1);
  assert.equal(sent.emails.length, 1);
  assert.deepEqual(sent.emails[0].to, ["me@example.com"]);
  assert.match(sent.emails[0].subject, /^Wrong: no answer, or no writes, from the database of komino, nod/);
  assert.ok(sent.emails[0].text.includes(LINK));
  world.down = false;
  await rounds(watcher, 20);
  assert.equal(sent.sessions.length, 1);
  assert.equal(sent.emails.length, 2);
  assert.match(sent.emails[1].subject, /^Over: no answer/);
  assert.ok(sent.emails[1].text.includes(`What Claude found: ${LINK}`));
});

test("a metric over its limit starts a session too, while every page answers", async (t) => {
  const { make, rounds, sent, world } = setUp(t, { errors: 40 });
  const watcher = make();
  await rounds(watcher, 10);
  assert.equal(sent.sessions.length, 1);
  assert.match(sent.sessions[0], /- kom-mono answered 40 requests with an error in ten minutes \(since /);
  assert.equal(sent.emails.length, 1);
  assert.match(sent.emails[0].subject, /^Wrong: kom-mono answered 40 requests with an error/);
  assert.ok(sent.emails[0].text.includes(LINK));
  world.errors = 0;
  await rounds(watcher, 10);
  assert.equal(sent.sessions.length, 1);
  assert.match(sent.emails[1].subject, /^Over: kom-mono answered/);
});

test("the session gets what it can't look up, and no key or address", async (t) => {
  const { make, rounds, sent } = setUp(t, { down: true });
  await rounds(make(), 3);
  const [text] = sent.sessions;
  for (const part of [
    "- no answer, or no writes, from the database of",
    "ready, plan basic, iad, 1 replicas, shared 2 cpus 1024 MB, 10 GB disk, postgres 18",
    "d iad started, host ok, shared 2 cpus 1024 MB, version 0123456789ab",
    "v1 complete",
    "2026-12-29T04:16:01Z full completed",
    "share of memory free on kom-mono\na: 09:50=0.50 10:00=0.03 (until 10:00)",
    "Trouble in the log of kom-mono, from 2026-12-29T10:00:00Z on\n",
    "FATAL: from (address)",
  ]) {
    assert.ok(text.includes(part), part);
  }
  for (const secret of ["read-token", "re_test", "sk-test", "me@example.com", "of the config", "of the owner", "203.0.113.9"]) {
    assert.ok(!text.includes(secret), secret);
  }
  assert.ok(text.length <= MOST);
});

test("what was slow has parts of its own, and takes no room from trouble however much there is", async (t) => {
  const letters = "abcdefghij";
  const asked = (i) => {
    const path = `/${letters[i % 10].repeat(20)}/${letters[Math.floor(i / 10)].repeat(20)}`;
    const fields = { path, host: "kominick.com", status: "200 OK", ms: 1001 + i, slow: true };
    return JSON.stringify({ level: "INFO", target: "mono::middleware", fields });
  };
  const fields = { message: "stalled: 1 in 10 s, the longest 1400 ms", slow: true, ms: 1400, count: 1 };
  const stalled = JSON.stringify({ level: "WARN", target: "common::trace", fields });
  const log = [stalled, ...Array.from({ length: 90 }, (_, i) => asked(i))];
  const { make, rounds, sent } = setUp(t, { down: true, log });
  await rounds(make(), 3);
  const [text] = sent.sessions;
  assert.ok(text.length <= MOST);
  const part = (title) => text.split("\n\n## ").find((p) => p.startsWith(title));
  const requests = part("Requests that took over a second, by kind, in the log of kom-mono, from 2026-12-29T10:00:00Z on\n");
  assert.match(requests, /\n\(the first \d+ characters are left out\)\n/);
  assert.ok(requests.length < 4200, requests.length);
  assert.ok(requests.endsWith(`1090 ms for 200 OK at kominick.com/${"j".repeat(20)}/${"i".repeat(20)}`), requests.slice(-200));
  assert.match(part("What was slow behind them, in the log of kom-mono, "), /stalled: 1 in 10 s, the longest 1400 ms$/);
  assert.match(part("Trouble in the log of kom-mono, "), /FATAL: from \(address\)$/);
});

test("an email that fails is tried again, without another session", async (t) => {
  const { make, rounds, said, sent, world } = setUp(t, { down: true, noEmail: true });
  const watcher = make();
  await rounds(watcher, 6);
  assert.ok(said.includes("the email was not sent: Resend answered 500"));
  world.noEmail = false;
  await rounds(watcher, 3);
  assert.equal(sent.emails.length, 1);
  assert.equal(sent.sessions.length, 1);
  assert.ok(sent.emails[0].text.includes(LINK));
});

test("the email goes out even when the evidence can't be put together", async (t) => {
  const { make, rounds, sent } = setUp(t, { down: true });
  const watcher = make();
  watcher.followers = null;
  watcher.read = () => look(watcher.sources);
  await rounds(watcher, 3);
  assert.equal(sent.sessions.length, 0);
  assert.match(sent.emails[0].text, /Claude could not be started: what it needs could not be gathered/);
});

test("starting again in the middle of an outage tells nothing twice", async (t) => {
  const { make, rounds, sent } = setUp(t, { down: true });
  await rounds(make(), 5);
  await rounds(make(), 30);
  assert.equal(sent.emails.length, 1);
  assert.equal(sent.sessions.length, 1);
});

test("a file that can't be read is no reason to stop", async (t) => {
  const { file, make, rounds, said, sent } = setUp(t, { down: true });
  await rounds(make(), 1);
  writeFileSync(file, "{ half");
  const watcher = make();
  assert.match(said[0], /^starting without /);
  await rounds(watcher, 3);
  assert.equal(sent.emails.length, 1);
  assert.ok(JSON.parse(readFileSync(file, "utf8")).told.databases);
});

test("without its settings it watches and logs what it would tell", async (t) => {
  const none = { RESEND_API_KEY: "", CLAUDE_FIRE_URL: "" };
  const { make, rounds, said, sent } = setUp(t, { down: true }, none);
  await rounds(make(), 10);
  assert.deepEqual(sent, { emails: [], sessions: [] });
  assert.equal(said.filter((s) => s.startsWith("Wrong: ")).length, 1);
  assert.match(said[0], /Claude could not be started: it isn't set up/);
});

test("a trial tells once, says what it is, and leaves the file alone", async (t) => {
  const { file, make, rounds, sent } = setUp(t);
  await rounds(make(), 1);
  const before = readFileSync(file, "utf8");
  assert.equal(await make().trial(), true);
  assert.equal(readFileSync(file, "utf8"), before);
  assert.match(sent.sessions[0], /^This is a trial of the alerts/);
  assert.equal(sent.emails.length, 1);
  assert.match(sent.emails[0].subject, /^Trial: Wrong: nothing, this is a trial/);
  assert.ok(sent.emails[0].text.includes(LINK));
});

test("a series is short where nothing changes", () => {
  const values = [0.5, 0.5, 0.501, 0.03, 0.03].map((v, i) => [NOW + i * 10 * MINUTE, v]);
  assert.equal(line({ metric: { instance: "a" }, values }), "a: 10:00=0.50 10:30=0.03 (until 10:40)");
  assert.equal(line({ metric: { instance: "a", datname: "nod" }, values: [[NOW, 4]] }), "a nod: 10:00=4 (until 10:00)");
  assert.equal(line({ metric: { region: "sjc" }, values: [[NOW, 4]] }), "sjc: 10:00=4 (until 10:00)");
  assert.equal(line({ metric: { status: "502" }, values: [[NOW, 4]] }), "502: 10:00=4 (until 10:00)");
  assert.equal(line({ metric: {}, values: [[NOW, 4]] }), "all: 10:00=4 (until 10:00)");
});
