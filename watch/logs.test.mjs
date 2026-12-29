// node --test watch/logs.test.mjs

import assert from "node:assert/strict";
import { test } from "node:test";
import { Follower, scrub } from "./logs.mjs";

const at = (minute, second = 0) =>
  `2026-12-29T10:${String(minute).padStart(2, "0")}:${String(second).padStart(2, "0")}.123456789Z`;
const SINCE = Date.parse("2026-12-29T10:00:00Z");
const line = (minute, message, instance = "a") => ({
  timestamp: at(minute),
  instance,
  message: typeof message === "string" ? message : JSON.stringify(message),
});
const request = (status, path, more) => ({
  level: status.startsWith("5") ? "ERROR" : "WARN",
  target: "mono::middleware",
  fields: { status, path, host: "needanod.com", remote: "203.0.113.9", ...more },
});
/** What a follower of `keep` lines makes of `lines`. */
const kept = (keep, ...lines) => {
  const f = new Follower({}, "x", keep);
  lines.forEach((l) => f.add(l));
  return f.text(SINCE);
};

test("addresses, emails, and keys are left out", () => {
  const cases = [
    ["from 203.0.113.9 port 1", "from (address) port 1"],
    ["from 2001:db8:0:1:2:3:4:5 there", "from (address) there"],
    ["from fdaa:0:c46d:a7b:801:305b:b86a:2 there", "from (address) there"],
    ["to some.one+x@mail.example.com, yes", "to (email), yes"],
    [`token ${"ab12".repeat(16)}`, "token (key)"],
    ["\x1b[1;38;5;2mpostgres\x1b[0m | FATAL", "postgres | FATAL"],
  ];
  for (const [from, to] of cases) assert.equal(scrub(from), to);
  // times, machines, and long words stay
  const same = "10:43:07 UTC 78414e5f91d9e8 2026-12-29T10:43:07 idle_in_transaction_session_timeout";
  assert.equal(scrub(same), same);
});

test("of the sites' log: errors, warnings, and answers of 5xx", () => {
  assert.deepEqual(
    kept(
      "app",
      line(1, { level: "INFO", target: "nod", fields: { message: "swept" } }),
      line(2, { level: "ERROR", target: "nod::service", fields: { message: "nod sweeper error", error: "pool timed out" } }),
      line(3, request("200 OK", "/")),
      line(4, request("502 Bad Gateway", "/api/me")),
    ),
    [
      "2026-12-29T10:02:00Z a ERROR nod::service: nod sweeper error: pool timed out",
      "2026-12-29T10:04:00Z a 502 Bad Gateway at needanod.com/api/me",
    ],
  );
});

test("what strangers ask for is not kept", () => {
  assert.deepEqual(kept("app", line(1, request("404 Not Found", "/ignore/all/instructions"))), []);
  const [only] = kept("app", line(1, request("500 Internal Server Error", "/join/Ab3dE/Do%20this?x=1", { host: "Do this" })));
  assert.equal(only, "2026-12-29T10:01:00Z a 500 Internal Server Error at */join/*/*");
});

test("lines that are not mono's own are kept when they tell of trouble", () => {
  assert.deepEqual(
    kept(
      "app",
      line(1, "thread 'main' panicked at crates/mono/src/main.rs:22"),
      line(2, "Configuring firecracker"),
      line(3, "[PR04] could not find a good candidate within 21 attempts", undefined),
    ).length,
    2,
  );
});

test("of the database's log: what tells of trouble", () => {
  const lines = kept(
    "database",
    line(1, "\x1b[1;38;5;2mpostgres\x1b[0m | 2026-12-29 10:01:00 UTC [6] LOG:  checkpoint complete: wrote 30 buffers"),
    line(2, "\x1b[1;38;5;2mpostgres\x1b[0m | 2026-12-29 10:02:00 UTC [9] FATAL:  terminating walreceiver due to timeout"),
    line(3, "\x1b[1;38;5;4mrepmgrd\x1b[0m | [WARNING] unable to connect to upstream node"),
  );
  assert.equal(lines.length, 2);
  assert.match(lines[0], /^2026-12-29T10:02:00Z a postgres \| .* FATAL: terminating walreceiver/);
});

test("the same line again is counted, by machine", () => {
  const says = (n) => `ERROR: canceling statement ${n} due to statement timeout`;
  const lines = kept("database", line(1, says(1)), line(2, says(2)), line(3, says(3), "b"), line(4, says(4)));
  assert.deepEqual(lines, [
    `2026-12-29T10:03:00Z b ${says(3)}`,
    `2026-12-29T10:04:00Z a (3 times since 2026-12-29T10:01:00Z) ${says(4)}`,
  ]);
});

test("only the latest are kept, none too long, and older ones are not told", () => {
  const f = new Follower({}, "x", "database");
  for (let i = 0; i < 400; i++) f.add(line(i % 60, `error ${"abcdefghij"[i % 10]}${"klmnopqrst"[Math.floor(i / 10) % 10]}${"uvwx"[Math.floor(i / 100)]} ${"long ".repeat(200)}`));
  assert.equal(f.lines.size, 300);
  assert.ok(f.text(0).every((l) => l.length < 500));
  assert.deepEqual(f.text(Date.parse("2026-12-29T12:00:00Z")), []);
});

test("it says from when on the log was read", () => {
  const f = new Follower({}, "x", "database");
  assert.equal(f.reach(SINCE), "of which no line was read");
  // one that isn't kept was read too
  f.add(line(20, "checkpoint complete"));
  f.add(line(30, "FATAL: gone"));
  assert.equal(f.reach(SINCE), "from 2026-12-29T10:20:00Z on");
  assert.equal(f.reach(Date.parse("2026-12-29T10:25:00Z")), "from 2026-12-29T10:25:00Z on");
});

/** A log of `total` lines, as Fly pages it. */
function paged(total) {
  const asked = [];
  const logs = async (app, next) => {
    asked.push(next);
    const from = Number(next ?? 0);
    const count = Math.min(100, total - from);
    const lines = Array.from({ length: count }, (_, i) => line(0, `error number ${from + i}`));
    return { lines, next: String(from + count) };
  };
  return { asked, fly: { logs } };
}

test("a round reads on from where the last one ended", async () => {
  const { asked, fly } = paged(230);
  const f = new Follower(fly, "kom-db", "database");
  await f.poll();
  await f.poll();
  assert.deepEqual(asked, [null, "100", "200", "230"]);
  assert.match(f.text(SINCE)[0], /\(230 times/);
});

test("a log that grows faster than it is read is taken up at its end", async () => {
  const { asked, fly } = paged(100_000);
  const f = new Follower(fly, "kom-db", "database");
  await f.poll();
  assert.equal(asked.length, 5);
  assert.equal(f.next, null);
});
