// node --test watch/logs.test.mjs

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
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
/** What a follower makes of `lines`, by which of its lists they are in. */
const lists = (...lines) => {
  const f = new Follower({}, "x");
  lines.forEach((l) => f.add(l));
  return { trouble: f.trouble.text(SINCE), requests: f.requests.text(SINCE), causes: f.causes.text(SINCE) };
};
const kept = (...lines) => lists(...lines).trouble;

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
  assert.deepEqual(kept(line(1, request("404 Not Found", "/ignore/all/instructions"))), []);
  const [only] = kept(line(1, request("500 Internal Server Error", "/join/Ab3dE/Do%20this?x=1", { host: "Do this" })));
  assert.equal(only, "2026-12-29T10:01:00Z a 500 Internal Server Error at */join/*/*");
});

/** A request that mono says took `ms`. */
const slow = (ms, path = "/api/me", more = {}) => {
  const said = request("200 OK", path, { ms, slow: true, ...more });
  return { ...said, level: "INFO" };
};

test("a slow request is kept whatever its answer, and a fast one is not", () => {
  const fast = { ...request("200 OK", "/api/me", { ms: 999 }), level: "INFO" };
  const { trouble, requests, causes } = lists(
    line(1, fast),
    line(2, slow(4120)),
    line(3, slow(1500, "/stats", { status: undefined, message: "ended without an answer" })),
  );
  assert.deepEqual(requests, [
    "2026-12-29T10:02:00Z a 4120 ms for 200 OK at needanod.com/api/me",
    "2026-12-29T10:03:00Z a 1500 ms and no answer at needanod.com/stats",
  ]);
  assert.deepEqual([trouble, causes], [[], []]);
});

test("a slow answer of 5xx is trouble and slow", () => {
  const { trouble, requests } = lists(line(1, slow(2000, "/api/me", { status: "504 Gateway Timeout" })));
  assert.deepEqual(trouble, ["2026-12-29T10:01:00Z a 504 Gateway Timeout at needanod.com/api/me"]);
  assert.deepEqual(requests, ["2026-12-29T10:01:00Z a 2000 ms for 504 Gateway Timeout at needanod.com/api/me"]);
});

test("slow requests are counted by host and kind of path, and the slowest is told", () => {
  const { requests } = lists(
    line(1, slow(1100, "/pr/17")),
    line(2, slow(9876, "/pr/2024", { status: "404 Not Found" })),
    line(3, slow(1300, "/pr/9")),
    // on another machine, and at another host
    line(4, slow(1400, "/pr/9"), "b"),
    line(5, slow(1500, "/pr/9", { host: "detente.sh" })),
  );
  assert.deepEqual(requests, [
    "2026-12-29T10:03:00Z a (3 times since 2026-12-29T10:01:00Z, the slowest at 10:02:00Z) 9876 ms for 404 Not Found at needanod.com/pr/*",
    "2026-12-29T10:04:00Z b 1400 ms for 200 OK at needanod.com/pr/*",
    "2026-12-29T10:05:00Z a 1500 ms for 200 OK at detente.sh/pr/*",
  ]);
});

test("an hour's slowest does not hide that of the next", () => {
  const f = new Follower({}, "x");
  for (const [time, ms] of [["03:55:00", 1200], ["03:59:59", 9000], ["04:00:00", 1300], ["04:05:00", 1100]]) {
    f.add({ ...line(0, slow(ms)), timestamp: `2026-12-31T${time}.5Z` });
  }
  assert.deepEqual(f.requests.text(SINCE), [
    "2026-12-31T03:59:59Z a (2 times since 2026-12-31T03:55:00Z, the slowest at 03:59:59Z) 9000 ms for 200 OK at needanod.com/api/me",
    "2026-12-31T04:05:00Z a (2 times since 2026-12-31T04:00:00Z, the slowest at 04:00:00Z) 1300 ms for 200 OK at needanod.com/api/me",
  ]);
});

test("a slow request says no more of what a stranger asked for than one that fails", () => {
  const path = `/join/Ab3dE/Do%20this/203.0.113.9/${"ab12".repeat(16)}?q=Denver`;
  const { requests } = lists(line(1, slow(2000, path, { host: "Do this" })));
  assert.deepEqual(requests, ["2026-12-29T10:01:00Z a 2000 ms for 200 OK at */join/*/*/*/*"]);
});

test("slow requests are only so many, and take no room from trouble", () => {
  const f = new Follower({}, "x");
  f.add(line(0, "FATAL: gone"));
  const letters = "abcdefghijklmnopqrst";
  for (let i = 0; i < 400; i++) f.add(line(i % 60, slow(1000 + i, `/${letters[i % 20]}/${letters[Math.floor(i / 20)]}`)));
  assert.equal(f.requests.all.size, 100);
  assert.equal(f.trouble.text(SINCE).length, 1);
});

/** What mono and sqlx log of what is slow. mono's own tests compare it with what they log. */
const SLOW_LOG = readFileSync(new URL("slow.log", import.meta.url), "utf8").trim().split("\n");

test("what was slow behind the requests is kept, with how long it took and whose it was", () => {
  const lines = SLOW_LOG.map((message) => ({ timestamp: JSON.parse(message).timestamp, instance: "a", message }));
  const f = new Follower({}, "x");
  lines.forEach((l) => f.add(l));
  const since = Date.parse("2026-12-31T03:00:00Z");
  // of its lines about requests, one is trouble too
  assert.deepEqual(f.trouble.text(since), ["2026-12-31T03:55:14Z a 500 Internal Server Error at outside.kominick.com/broken"]);
  assert.deepEqual(f.requests.text(since), [
    "2026-12-31T03:55:11Z a (2 times since 2026-12-31T03:55:10Z, the slowest at 03:55:11Z) 10432 ms and no answer at outside.kominick.com/outside/radar/*",
    "2026-12-31T03:55:13Z a (2 times since 2026-12-31T03:55:12Z, the slowest at 03:55:12Z) 1101 ms for 200 OK at outside.kominick.com/slow/*",
    "2026-12-31T03:55:14Z a 1101 ms for 500 Internal Server Error at outside.kominick.com/broken",
  ]);
  // each has the numbers of its slowest, and counts what the other lines had
  assert.deepEqual(f.causes.text(since), [
    "2026-12-31T03:55:30Z a (33 times since 2026-12-31T03:55:20Z, the slowest at 03:55:30Z) slow radar tile: 31 in 10 s, " +
      "the longest 10432 ms: 0 ms waiting for another visitor's fetch, 8123 ms waiting for a turn, 2001 ms first try, " +
      "300 ms second try after a timeout, 8 ms repainting",
    "2026-12-31T03:55:40Z a (4 times since 2026-12-31T03:55:30Z, the slowest at 03:55:30Z) slow call to api.weather.gov: " +
      "3 in 10 s, the longest 4210 ms",
    "2026-12-31T03:55:40Z a stalled: 1 in 10 s, the longest 1400 ms",
    "2026-12-31T03:55:41Z a 1103 ms for sqlx::query of spot: slow statement: execution time exceeded alert threshold: SELECT pg_sleep(1.1)",
    "2026-12-31T03:55:42Z a 1104 ms for sqlx::pool::acquire of spot: acquired connection, but time to acquire exceeded slow threshold",
  ]);
});

test("lines that are not mono's own are kept when they tell of trouble", () => {
  assert.deepEqual(
    kept(
      line(1, "thread 'main' panicked at crates/mono/src/main.rs:22"),
      line(2, "Configuring firecracker"),
      line(3, "[PR04] could not find a good candidate within 21 attempts", undefined),
    ).length,
    2,
  );
});

test("the same line again is counted, by machine", () => {
  const says = (n) => `ERROR: canceling statement ${n} due to statement timeout`;
  const lines = kept(line(1, says(1)), line(2, says(2)), line(3, says(3), "b"), line(4, says(4)));
  assert.deepEqual(lines, [
    `2026-12-29T10:03:00Z b ${says(3)}`,
    `2026-12-29T10:04:00Z a (3 times since 2026-12-29T10:01:00Z) ${says(4)}`,
  ]);
});

test("only the latest are kept, none too long, and older ones are not told", () => {
  const f = new Follower({}, "x");
  for (let i = 0; i < 400; i++) f.add(line(i % 60, `error ${"abcdefghij"[i % 10]}${"klmnopqrst"[Math.floor(i / 10) % 10]}${"uvwx"[Math.floor(i / 100)]} ${"long ".repeat(200)}`));
  assert.equal(f.trouble.all.size, 300);
  assert.ok(f.trouble.text(0).every((l) => l.length < 500));
  assert.deepEqual(f.trouble.text(Date.parse("2026-12-29T12:00:00Z")), []);
});

test("it says from when on the log was read", () => {
  const f = new Follower({}, "x");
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
  const f = new Follower(fly, "x");
  await f.poll();
  await f.poll();
  assert.deepEqual(asked, [null, "100", "200", "230"]);
  assert.match(f.trouble.text(SINCE)[0], /\(230 times/);
});

test("a log that grows faster than it is read is taken up at its end", async () => {
  const { asked, fly } = paged(100_000);
  const f = new Follower(fly, "x");
  await f.poll();
  assert.equal(asked.length, 5);
  assert.equal(f.next, null);
});
