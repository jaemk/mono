// node --test watch/incidents.test.mjs

import assert from "node:assert/strict";
import { test } from "node:test";
import {
  DAY,
  EMAILS_A_DAY,
  EMAIL_GAP,
  GOOD_ROUNDS,
  SESSIONS_A_DAY,
  SESSION_GAP,
  fresh,
  news,
  open,
  sent,
  step,
  wantsSession,
} from "./incidents.mjs";

const MINUTE = 60_000;
const START = Date.parse("2026-12-28T19:00:00Z");
const bad = (id, more) => ({ id, ok: false, says: `${id} is bad`, rounds: 3, ...more });
const good = (id) => ({ id, ok: true, says: null, rounds: 3 });
const unknown = (id) => ({ id, ok: null, rounds: 3 });

/** A watcher's memory that takes a round a minute. */
function rounds(state = fresh()) {
  let now = START;
  return {
    state,
    now: () => now,
    wait: (ms) => (now += ms),
    take(results, times = 1) {
      for (let i = 0; i < times; i++) {
        step(state, results, now);
        now += MINUTE;
      }
    },
  };
}
const ids = (all) => all.map((p) => p.id);

test("a problem opens once it lasted, and says since when", () => {
  const r = rounds();
  r.take([bad("db")], 2);
  assert.deepEqual(open(r.state), []);
  assert.equal(news(r.state, r.now()), null);
  r.take([bad("db")]);
  const { begun, over, still } = news(r.state, r.now());
  assert.deepEqual([ids(begun), over, ids(still)], [["db"], [], ["db"]]);
  assert.equal(begun[0].since, START);
  assert.equal(begun[0].says, "db is bad");
});

test("one that is bad for a moment is forgotten", () => {
  const r = rounds();
  r.take([bad("db")], 2);
  r.take([good("db")], 2);
  assert.deepEqual(r.state.problems, {});
  assert.deepEqual(r.state.past, []);
});

test("one that comes and goes opens too, only later", () => {
  const r = rounds();
  let took = 0;
  while (open(r.state).length === 0 && took < 30) r.take([++took % 3 === 0 ? good("db") : bad("db")]);
  assert.equal(took, 5);
  assert.equal(open(r.state)[0].since, START);
});

test("it is over after enough good rounds in a row", () => {
  const r = rounds();
  r.take([bad("db")], 3);
  r.take([good("db")], GOOD_ROUNDS - 1);
  r.take([bad("db")]);
  r.take([good("db")], GOOD_ROUNDS - 1);
  assert.equal(open(r.state).length, 1);
  r.take([good("db")]);
  assert.equal(open(r.state).length, 0);
  assert.equal(r.state.past.length, 1);
  assert.equal(r.state.past[0].since, START);
  r.wait(8 * DAY);
  r.take([good("db")]);
  assert.deepEqual(r.state.past, []);
});

test("not being able to tell neither opens nor ends a problem", () => {
  const r = rounds();
  r.take([unknown("db")], 10);
  assert.deepEqual(r.state.problems, {});
  r.take([bad("db")], 2);
  r.take([unknown("db")], 10);
  assert.equal(open(r.state).length, 0);
  r.take([bad("db")]);
  r.take([unknown("db")], 60);
  assert.equal(open(r.state).length, 1);
});

test("a check that is gone after an update leaves no problem behind", () => {
  const r = rounds();
  r.take([bad("old")], 3);
  sent(r.state, news(r.state, r.now()), r.now());
  r.wait(EMAIL_GAP);
  r.take([good("new")]);
  assert.deepEqual(ids(news(r.state, r.now()).over), ["old"]);
});

test("each problem is told once when it begins and once when it is over", () => {
  const r = rounds();
  r.take([bad("db"), good("page")], 3);
  sent(r.state, news(r.state, r.now()), r.now());
  r.take([bad("db"), good("page")], 30);
  assert.equal(news(r.state, r.now()), null);
  r.take([bad("db"), bad("page")], 3);
  const second = news(r.state, r.now());
  assert.deepEqual([ids(second.begun), ids(second.still)], [["page"], ["db", "page"]]);
  sent(r.state, second, r.now());
  r.take([good("db"), good("page")], 15);
  const third = news(r.state, r.now());
  assert.deepEqual([third.begun, ids(third.over), third.still], [[], ["db", "page"], []]);
  assert.equal(third.over[0].says, "db is bad");
  sent(r.state, third, r.now());
  assert.equal(news(r.state, r.now()), null);
});

test("an email that was not sent is still due", () => {
  const r = rounds();
  r.take([bad("db")], 3);
  assert.ok(news(r.state, r.now()));
  r.take([bad("db")]);
  assert.ok(news(r.state, r.now()));
});

test("what happens soon after an email waits for the next", () => {
  const r = rounds();
  r.take([bad("db"), good("page")], 3);
  sent(r.state, news(r.state, r.now()), r.now());
  r.take([bad("db"), bad("page")], 5);
  assert.equal(news(r.state, r.now()), null);
  r.take([bad("db"), bad("page")], 5);
  assert.deepEqual(ids(news(r.state, r.now()).begun), ["page"]);
});

test("a day has a most of emails, the last of which says so", () => {
  const r = rounds();
  let count = 0;
  let last;
  for (let i = 0; i < 40; i++) {
    r.take([bad("db")], 10);
    for (const results of [[bad("db")], [good("db")]]) {
      r.take(results, 11);
      const told = news(r.state, r.now());
      if (!told) continue;
      count++;
      last = told.last;
      if (count < EMAILS_A_DAY) assert.equal(last, false);
      sent(r.state, told, r.now());
    }
  }
  assert.equal(count, EMAILS_A_DAY);
  assert.equal(last, true);
  // what is open then is told when there is room again
  r.wait(DAY);
  r.take([bad("other")], 3);
  assert.deepEqual(ids(news(r.state, r.now()).begun), ["other"]);
});

test("a session is wanted for what is new, at most one an hour and five a day", () => {
  const r = rounds();
  r.take([bad("db"), bad("sight", { session: false })], 3);
  const told = news(r.state, r.now());
  assert.equal(wantsSession(r.state, told, r.now()), true);
  assert.equal(wantsSession(r.state, { ...told, begun: [] }, r.now()), false);
  const blind = told.begun.filter((p) => p.id === "sight");
  assert.equal(wantsSession(r.state, { ...told, begun: blind }, r.now()), false);
  r.state.sessions.push(r.now());
  assert.equal(wantsSession(r.state, told, r.now() + SESSION_GAP - 1), false);
  assert.equal(wantsSession(r.state, told, r.now() + SESSION_GAP), true);
  for (let i = 1; i < SESSIONS_A_DAY; i++) r.state.sessions.push(r.now() + i * SESSION_GAP);
  assert.equal(wantsSession(r.state, told, r.now() + 6 * SESSION_GAP), false);
});

test("the session is forgotten when everything is over", () => {
  const r = rounds();
  r.take([bad("db")], 3);
  r.state.session = { about: ["db"], url: "https://claude.ai/code/x" };
  sent(r.state, news(r.state, r.now()), r.now());
  assert.ok(r.state.session);
  r.take([good("db")], 12);
  sent(r.state, news(r.state, r.now()), r.now());
  assert.equal(r.state.session, null);
});

test("the state survives being written to a file", () => {
  const r = rounds();
  r.take([bad("db")], 3);
  const again = rounds(JSON.parse(JSON.stringify(r.state)));
  assert.deepEqual(ids(news(again.state, r.now()).begun), ["db"]);
});
