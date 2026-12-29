// node --test watch/tell.test.mjs

import assert from "node:assert/strict";
import { test } from "node:test";
import { compose, keyOf, send, start } from "./tell.mjs";

const SINCE = Date.parse("2026-12-28T19:01:00Z");
const TZ = "America/New_York";
const problem = (id, says = `${id} is bad`) => ({ id, says, since: SINCE });
const told = (more) => ({ begun: [], over: [], still: [], last: false, ...more });
const link = "https://claude.ai/code/session_1";

test("an email about something new says what, since when, and where Claude looks into it", () => {
  const db = problem("db");
  const session = { about: ["db"], url: link };
  const { subject, text } = compose(told({ begun: [db], still: [db] }), { session, tz: TZ });
  assert.equal(subject, "Wrong: db is bad");
  assert.equal(
    text.replace(/\u202f/g, " "),
    `Wrong now:\n- db is bad (since Dec 28, 2026, 2:01 PM)\n\nClaude is looking into it, and only reports: ${link}\n`,
  );
});

test("several problems, some of them older", () => {
  const [a, b, c] = ["a", "b", "c"].map((id) => problem(id));
  const { subject, text } = compose(told({ begun: [a, b], still: [a, b, c], over: [problem("d")] }), { tz: TZ });
  assert.equal(subject, "Wrong: a is bad and 1 more");
  assert.match(text, /Wrong now:\n- a .*\n- b .*\n\nOver:\n- d is bad\n\nStill wrong:\n- c /);
  assert.doesNotMatch(text, /Claude|fine again/);
});

test("when it is over it says so, with what Claude found", () => {
  const session = { about: ["db"], url: link };
  const { subject, text } = compose(told({ over: [problem("db")] }), { session, tz: TZ });
  assert.equal(subject, "Over: db is bad");
  assert.match(text, /Everything that is watched is fine again\./);
  assert.ok(text.includes(`What Claude found: ${link}`));
});

test("a session about something else is not claimed, and one that didn't start is told", () => {
  const db = problem("db");
  const news = told({ begun: [db], still: [db] });
  assert.doesNotMatch(compose(news, { session: { about: ["page"], url: link }, tz: TZ }).text, /Claude/);
  const { text } = compose(news, { session: { about: ["db"], why: "it answered 429" }, tz: TZ });
  assert.match(text, /Claude could not be started: it answered 429/);
});

test("the last email of a day says that it is", () => {
  const db = problem("db");
  assert.match(compose(told({ begun: [db], still: [db], last: true }), { tz: TZ }).text, /last email for a day/);
  assert.ok(compose(told({ begun: [problem("x", "long ".repeat(99))] }), { tz: TZ }).subject.length <= 180);
});

test("a try has the key of the one before, and the next email another", () => {
  const news = told({ over: [problem("db")] });
  assert.equal(keyOf(news, 1), keyOf({ ...news, still: [problem("x")] }, 1));
  assert.notEqual(keyOf(news, 1), keyOf(news, 2));
  assert.notEqual(keyOf(told({ begun: [problem("db")] }), 1), keyOf(news, 1));
});

const EMAIL = { subject: "Wrong: x", text: "x\n" };
const via = { resend: "re_test", from: "Watch <watch@example.com>", to: "me@example.com" };

test("an email goes to Resend", async () => {
  let asked;
  const fetcher = async (url, options) => {
    asked = { url, ...options };
    return Response.json({ id: "1" });
  };
  await send(EMAIL, "key1", { fetcher, ...via });
  assert.equal(asked.url, "https://api.resend.com/emails");
  assert.equal(asked.headers.authorization, "Bearer re_test");
  assert.equal(asked.headers["idempotency-key"], "key1");
  assert.deepEqual(JSON.parse(asked.body), { from: via.from, to: [via.to], ...EMAIL });
});

test("one that Resend has already is sent, one that it refuses is not", async () => {
  const answering = (status) => ({ fetcher: async () => new Response("detail", { status }), ...via });
  await send(EMAIL, "key1", answering(409));
  await assert.rejects(send(EMAIL, "key1", answering(422)), /^Error: Resend answered 422$/);
});

const task = { fire: "https://api.anthropic.com/v1/claude_code/routines/trig_1/fire", token: "sk-test" };

test("a session is started with the text, once", async () => {
  const asked = [];
  const fetcher = async (url, options) => {
    asked.push({ url, ...options });
    return Response.json({ claude_code_session_url: link });
  };
  assert.deepEqual(await start("evidence", { fetcher, ...task }), { url: link });
  assert.equal(asked.length, 1);
  assert.equal(asked[0].url, task.fire);
  assert.equal(asked[0].headers.authorization, "Bearer sk-test");
  assert.equal(asked[0].headers["anthropic-version"], "2023-06-01");
  assert.deepEqual(JSON.parse(asked[0].body), { text: "evidence" });
});

test("why one didn't start is told without what was answered", async () => {
  let calls = 0;
  const answering = (answer) => ({
    fetcher: async () => {
      calls++;
      return answer();
    },
    ...task,
  });
  const cases = [
    [() => new Response("secret detail", { status: 429 }), "it answered 429"],
    [() => Response.json({}), "it answered without a link"],
    [() => Response.json({ claude_code_session_url: "javascript:x" }), "it answered without a link"],
    [() => { throw new TypeError("fetch failed"); }, "it can't be reached"],
    [() => { throw new DOMException("late", "TimeoutError"); }, "no answer in time"],
  ];
  for (const [answer, why] of cases) assert.deepEqual(await start("x", answering(answer)), { why });
  assert.equal(calls, cases.length);
  assert.deepEqual(await start("x", {}), { why: "it isn't set up" });
});
