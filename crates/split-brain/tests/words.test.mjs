// The sentences of the page: what each says is true for the game that was played, for the least
// way of each level and for another way.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { Engine } from "../../../static/split-brain/engine.js";
import { LEVELS, RULES } from "../../../static/split-brain/levels.js";
import * as words from "../../../static/split-brain/words.js";

const root = fileURLToPath(new URL("../../../", import.meta.url));
const engine = Engine.fromBytes(readFileSync(`${root}static/split-brain/split-brain.wasm`));
const catalog = engine.levels();

/** The game on a level after these moves. */
function play(level, moves) {
  let state = engine.level(level);
  for (const mv of moves) {
    state = engine.move(mv);
    assert.ok(state, `${mv.move}:${mv.arg} is not legal on level ${level}`);
  }
  return state;
}

/** Plays the checker's way from the current game to its failure. */
function finishWithChecker(level) {
  engine.search(1e9);
  let r;
  do r = engine.run(100000);
  while (r.state === "running");
  assert.equal(r.state, "found", `level ${level}`);
  let state = engine.state();
  for (const mv of r.moves) state = engine.move(mv);
  return state;
}

/** A way that does not start as the least way does: another server times out first. */
function otherWay(level) {
  const way = catalog.levels[level - 1].way;
  const first = way[0].arg === 1 ? 2 : 1;
  play(level, [{ move: "timeout", arg: first }]);
  return finishWithChecker(level);
}

const shortest = (level) => play(level, catalog.levels[level - 1].way);

const forbidden = /\b(term|log|entry|entries|RPC|quorum|commit|committed)\b/i;

const games = [];
for (let level = 1; level <= 10; level++) {
  games.push({ level, label: "the least way", game: shortest(level) });
  games.push({ level, label: "another way", game: otherWay(level) });
}

test("both ways of each level end as the level says", () => {
  for (const { level, label, game } of games) {
    assert.equal(game.failure.kind, catalog.levels[level - 1].fails, `${label} of level ${level}`);
  }
});

test("no sentence of any game uses the words that the page keeps for the end", () => {
  for (const { level, label, game } of games) {
    const all = [
      ...words.sentences(game),
      words.whatHappened(game),
      words.whyText(game, level),
      LEVELS[level].mistake,
      LEVELS[level].rule,
      ...game.servers.flatMap((s) => [words.roleLine(s), words.votedLine(s), words.listLine(s)]),
    ];
    for (const text of all) {
      assert.ok(text, `${label} of level ${level}`);
      assert.doesNotMatch(text, forbidden, `${label} of level ${level}: ${text}`);
      assert.doesNotMatch(text, /[^\x00-\x7f]/, text);
      assert.doesNotMatch(text, /!/, text);
    }
  }
});

test("each move has a sentence", () => {
  for (const { game } of games) assert.equal(words.sentences(game).length, game.moves);
});

test("the words of the desk follow the brief", () => {
  let g = engine.level(1);
  assert.equal(words.lastLine(g), "Nothing has happened yet.");
  assert.equal(words.roleLine(g.servers[0]), "No leader yet");
  assert.equal(words.votedLine(g.servers[0]), null);
  assert.equal(words.listLine(g.servers[0]), "List: empty");
  g = engine.move({ move: "timeout", arg: 0 });
  assert.equal(
    words.lastLine(g),
    "A waited too long for a leader. It asks for votes in round 1 and votes for itself.",
  );
  assert.equal(words.roleLine(g.servers[0]), "Asks for votes, round 1. Has 1 of the 2 it needs");
  assert.equal(words.votedLine(g.servers[0]), "Voted for itself");
  const m = g.messages.find((x) => x.to === "B");
  assert.deepEqual(words.envelope(m), { title: "A asks for your vote", sub: "round 1" });
  assert.equal(words.reason(m), null);
  assert.match(words.envelopeLabel(m), /^From A\. A asks for your vote, round 1\.$/);
  g = engine.move({ move: "deliver", arg: m.id });
  assert.equal(words.lastLine(g), "B got A's request and votes for A.");
  assert.equal(words.votedLine(g.servers[1]), "Voted for A");
  const vote = g.messages.find((x) => x.kind === "vote");
  assert.deepEqual(words.envelope(vote), { title: "B votes for you", sub: "round 1" });
  g = engine.move({ move: "deliver", arg: vote.id });
  assert.equal(
    words.lastLine(g),
    "A got B's vote. It has 2 of 4, half, which is enough for these servers, and leads round 1.",
  );
  assert.equal(words.roleLine(g.servers[0]), "Leads round 1");
  const list = g.messages.find((x) => x.kind === "list");
  assert.deepEqual(words.envelope(list), { title: "A leads and sends its list", sub: "round 1, empty" });
});

test("pale envelopes say why", () => {
  let s = engine.level(1);
  s = engine.move({ move: "timeout", arg: 0 });
  s = engine.move({ move: "timeout", arg: 1 });
  s = engine.move({ move: "timeout", arg: 1 });
  const request = s.messages.find((m) => m.from === "A" && m.to === "B");
  assert.equal(request.nothing, "earlier");
  assert.equal(words.reason(request), "would be ignored: round 1 is over");
  s = engine.level(1);
  s = engine.move({ move: "timeout", arg: 0 });
  s = engine.move({ move: "timeout", arg: 2 });
  const to = s.messages.find((m) => m.from === "A" && m.to === "C");
  assert.equal(to.nothing, "voted");
  assert.equal(words.reason(to), "would be refused: has voted for itself");
  assert.equal(words.reason({ nothing: "news", to: "A" }), "changes nothing");
  assert.equal(words.reason({ nothing: "behind", to: "A" }), "would be refused: list is behind");
  assert.equal(words.reason({ nothing: "voted", votedFor: "C", to: "A" }), "would be refused: has voted for C");
  assert.equal(words.reason({ nothing: null }), null);
  assert.match(words.envelopeLabel(to), /Would be refused: has voted for itself\.$/);
});

test("the messages of a list and a receipt say how many bookings", () => {
  const g = shortest(6);
  const sentList = g.messages.find((m) => m.kind === "list" && m.list.length > 0);
  assert.match(words.envelope(sentList).sub, /^round \d, 1 booking$/);
  const receipt = { kind: "receipt", from: "B", round: 1, count: 2 };
  assert.deepEqual(words.envelope(receipt), { title: "B has your list", sub: "round 1, 2 bookings" });
});

test("a booking and a confirmation are told as the brief says", () => {
  const way = catalog.levels[5].way;
  let g = engine.level(6);
  for (const mv of way.slice(0, 5)) g = engine.move(mv);
  g = engine.move(way[5]);
  assert.equal(
    words.lastLine(g),
    "Ana books seat 12 with A. A confirms it at once, before any other server has it.",
  );
  assert.equal(words.customerLine(g.bookings[0]).state, "confirmed");

  // With the rule on, a confirmation comes with the receipt that makes more than half.
  let h = engine.custom({ servers: 3, bookings: 1, restarts: 0, copies: 0, rounds: 3, rules: 1023 });
  h = engine.move({ move: "timeout", arg: 0 });
  h = engine.move({ move: "deliver", arg: 0 });
  h = engine.move({ move: "deliver", arg: 2 });
  h = engine.move({ move: "book", arg: 0 });
  assert.equal(words.lastLine(h), "Ana books seat 12 with A.");
  assert.equal(words.customerLine(h.bookings[0]).state, "on A's list");
  const toB = h.messages.filter((m) => m.kind === "list" && m.to === "B").at(-1);
  h = engine.move({ move: "deliver", arg: toB.id });
  assert.match(words.lastLine(h), /^B got A's list and adds 1 booking\. It tells A that it has the list\.$/);
  const receipt = h.messages.find((m) => m.kind === "receipt");
  h = engine.move({ move: "deliver", arg: receipt.id });
  assert.equal(words.lastLine(h), "A got B's receipt. Two of three have Ana's booking, so A confirms it.");
});

test("a restart says what is gone", () => {
  const way = catalog.levels[2].way;
  let g = engine.level(3);
  for (const mv of way.slice(0, 5)) g = engine.move(mv);
  const [restart] = [way[4]];
  assert.equal(restart.move, "restart");
  assert.match(words.lastLine(g), /^B restarted\. Its vote for A is gone\.$/);
  // With the vote on the disk, nothing is lost.
  g = engine.custom({ servers: 3, bookings: 0, restarts: 1, copies: 0, rounds: 3, rules: 1023 });
  g = engine.move({ move: "restart", arg: 0 });
  assert.equal(words.lastLine(g), "A restarted. It still has what was on its disk.");
});

test("copies and late votes are told", () => {
  const way = catalog.levels[3].way;
  let g = engine.level(4);
  for (const mv of way.slice(0, 3)) g = engine.move(mv);
  assert.match(words.lastLine(g), /^A got a copy of B's vote\. It has 2 of the 3 votes it needs\. The original is still on its way\.$/);
  g = engine.move(way[3]);
  assert.match(words.lastLine(g), /B's vote was counted before, and these servers count it again/);
  assert.match(words.lastLine(g), /and leads round 1\.$/);
});

test("the steps of the first level follow the state, from the start to the failure", () => {
  const way = catalog.levels[0].way;
  let g = engine.level(1);
  assert.equal(words.levelOneStep(g).text, 'Start with A: press "Time out".');
  g = engine.move(way[0]);
  assert.equal(words.levelOneStep(g).text, "A needs one more vote. Press one of its requests to deliver it.");
  g = engine.move(way[1]);
  assert.equal(words.levelOneStep(g).text, "B has voted. Press its vote to deliver it to A.");
  g = engine.move(way[2]);
  assert.equal(
    words.levelOneStep(g).text,
    'A leads round 1. C and D haven\'t heard of it. Now do the same with C or D: press "Time out" on one of them.',
  );
  g = engine.move(way[3]);
  assert.equal(words.levelOneStep(g).text, "C needs one more vote. Press its request to D, the one that has not voted yet.");
  g = engine.move(way[4]);
  assert.equal(words.levelOneStep(g).text, "D has voted. Press its vote to deliver it to C.");
  g = engine.move(way[5]);
  assert.ok(g.failure);
});

test("the first level says when its goal is out of reach, and what to do", () => {
  const way = catalog.levels[0].way;
  let g = engine.level(1);
  for (const mv of way.slice(0, 3)) g = engine.move(mv);
  // A's request to C reaches C, so only D has not heard of round 1.
  const toC = g.messages.find((m) => m.from === "A" && m.to === "C" && m.kind === "request");
  g = engine.move({ move: "deliver", arg: toC.id });
  const step = words.levelOneStep(g);
  assert.ok(step.stuck);
  assert.match(step.text, /Press "Undo" to go back\.$/);
  // Going back to before it gives the steps again.
  g = engine.back(3);
  assert.ok(!words.levelOneStep(g).stuck);
});

test("the other levels say what can be done", () => {
  let g = engine.level(2);
  assert.match(words.generalStep(g), /^Nothing is on the way\. Press "Time out"/);
  g = engine.move({ move: "timeout", arg: 0 });
  assert.match(words.generalStep(g), /^Press an envelope to deliver it/);
  g = play(6, catalog.levels[5].way.slice(0, 5));
  assert.match(words.generalStep(g), /A leads, so you can press "Take a booking" on it\.$/);
});

test("two leaders in different rounds are no mistake, and the page says so", () => {
  // Level 5: B is elected in round 2 while A, elected in round 1, still leads.
  let g = engine.level(11);
  const ids = () => g.messages;
  g = engine.move({ move: "timeout", arg: 0 });
  g = engine.move({ move: "deliver", arg: ids().find((m) => m.to === "B" && m.kind === "request").id });
  g = engine.move({ move: "deliver", arg: ids().find((m) => m.kind === "vote").id });
  assert.equal(words.differentRounds(g), false);
  assert.equal(g.servers[0].role, "leader");
  g = engine.move({ move: "timeout", arg: 2 });
  g = engine.move({ move: "timeout", arg: 2 });
  g = engine.move({ move: "deliver", arg: ids().filter((m) => m.from === "C" && m.to === "B").at(-1).id });
  g = engine.move({ move: "deliver", arg: ids().find((m) => m.from === "B" && m.to === "C" && m.kind === "vote").id });
  assert.ok(g.servers.some((s) => s.role === "leader" && s.id === "C"));
  assert.equal(words.differentRounds(g), true);
  const text = words.note("different", g);
  assert.match(text, /^A still leads round 1, but C leads round 2 now\. That is no mistake: A can't confirm anything anymore/);
});

test("what happened is told by who was elected by whom", () => {
  for (const { level, game } of games) {
    const text = words.whatHappened(game);
    const f = game.failure;
    if (f.kind === "two-leaders") {
      const [a, b] = f.leaders;
      assert.ok(text.startsWith(`${a.server} and ${b.server} both lead round ${f.round}. `), text);
      for (const c of f.leaders) {
        const voters = new Set(c.votes.map((v) => v.from));
        for (const v of voters) assert.match(text, new RegExp(`${c.server} was elected by [^.]*${v}'s vote`), text);
      }
    } else {
      const c = words.customer(f.booking);
      assert.ok(text.includes(`${f.confirmedBy} confirmed ${c.name}'s booking`), text);
      assert.ok(text.includes(`${f.leader.server} was elected leader of round ${f.round}`), text);
    }
    assert.ok(level);
  }
});

// What each level's why says is checked against the moves of the game itself.

const find = (game, f) => game.history.findIndex(f) + 1;
const both = (level) => games.filter((g) => g.level === level);
const voterOf = (f) => f.leader.votes.map((v) => v.from).filter((x) => x !== f.leader.server).join(" and ");

test("level 1: half of the servers elected each leader", () => {
  for (const { game } of both(1)) {
    assert.equal(
      words.whyText(game, 1),
      "Two votes are half of four, and the servers split into two halves.",
    );
    for (const c of game.failure.leaders) assert.equal(c.votes.length + 1, 2);
  }
});

test("level 2 and 3: the server that voted twice did vote for both, in one round", () => {
  for (const level of [2, 3]) {
    for (const { game } of both(level)) {
      const text = words.whyText(game, level);
      const m = text.match(/^(\w) voted for (\w+)(, restarted,)? (?:and then for|and voted for) (\w+)/);
      assert.ok(m, text);
      const [, voter, first, restarted, second] = m;
      const votes = game.history.filter(
        (r) => r.actor === voter && (r.effect.kind === "granted" || r.effect.kind === "timed-out") && r.after.round === game.failure.round,
      );
      const gave = votes.map((r) => (r.effect.kind === "timed-out" ? voter : r.msg.from));
      const name = (x) => (x === voter ? "itself" : x);
      assert.equal(gave.length >= 2, true, text);
      assert.equal(name(gave[0]), first, text);
      assert.ok(gave.slice(1).some((g) => name(g) === second), text);
      const restarts = game.history.filter((r) => r.move === "restart" && r.actor === voter).length;
      assert.equal(Boolean(restarted), level === 3 && restarts > 0, text);
      assert.equal(level === 3, Boolean(restarted), text);
    }
  }
});

test("level 4: a vote did arrive twice, and the count is as the sentence says", () => {
  for (const { game } of both(4)) {
    const text = words.whyText(game, 4);
    const m = text.match(/^(\w)'s vote for (\w) arrived twice, so \2 had (\w+) of four with only (\w+) servers behind it\.$/);
    assert.ok(m, text);
    const [, voter, leader, have, behind] = m;
    const arrivals = game.history.filter(
      (r) => r.msg?.kind === "vote" && r.msg.from === voter && r.actor === leader && /counted|leads/.test(r.effect.kind),
    );
    assert.ok(arrivals.length >= 2, text);
    const chain = game.failure.leaders.find((c) => c.server === leader);
    assert.equal(words.numberWord(chain.votes.length + 1), have);
    assert.equal(words.numberWord(new Set(chain.votes.map((v) => v.from)).size + 1), behind);
    assert.ok(chain.votes.length + 1 > new Set(chain.votes.map((v) => v.from)).size + 1);
  }
});

test("level 5: the vote that was counted is from an earlier round than its leader's", () => {
  for (const { game } of both(5)) {
    const text = words.whyText(game, 5);
    const m = text.match(/^(\w) voted for (\w) in round (\d), and that vote arrived when \2 was already asking for votes in round (\d)\. \2 counted it\./);
    assert.ok(m, text);
    const [, voter, leader, early, late] = m;
    assert.ok(Number(early) < Number(late), text);
    const counted = game.history.find(
      (r) => r.msg?.kind === "vote" && r.msg.from === voter && r.actor === leader && r.msg.round === Number(early) && r.after.round === Number(late),
    );
    assert.ok(counted, text);
    assert.match(counted.effect.kind, /counted|leads/);
  }
});

test("level 6: the booking was confirmed with one copy of it", () => {
  for (const { game } of both(6)) {
    const text = words.whyText(game, 6);
    const f = game.failure;
    assert.ok(text.startsWith(`When Ana was told, only ${f.confirmedBy} had it. `), text);
    assert.ok(text.endsWith(`so ${voterOf(f)} voted for ${f.leader.server}.`), text);
    const booked = game.history[f.confirmedAt - 1];
    assert.equal(booked.effect.kind, "booked");
    assert.deepEqual(booked.effect.confirmed, [1]);
    assert.ok(!game.history.slice(0, f.confirmedAt).some((r) => r.effect.kind === "took"), text);
  }
});

test("level 7: the voter had the booking before it voted for a leader without it", () => {
  for (const { game } of both(7)) {
    const text = words.whyText(game, 7);
    const m = text.match(/^(\w) had Ana's booking, and still voted for (\w), which didn't\.$/);
    assert.ok(m, text);
    const [, voter, leader] = m;
    assert.equal(game.failure.leader.server, leader);
    const granted = find(game, (r) => r.actor === voter && r.effect.kind === "granted" && r.msg.from === leader);
    const took = find(game, (r) => r.actor === voter && r.effect.kind === "took" && r.msg.list.length > 0);
    const booked = find(game, (r) => r.actor === voter && r.effect.kind === "booked");
    assert.ok(granted > 0 && (took > 0 || booked > 0) && Math.max(took, booked) < granted, text);
  }
});

test("level 8: the server that told the leader restarted and lost its list", () => {
  for (const { game } of both(8)) {
    const text = words.whyText(game, 8);
    const f = game.failure;
    const receipt = game.history[f.confirmedAt - 1];
    assert.equal(receipt.effect.kind, "confirmed");
    const who = receipt.msg.from;
    const restart = find(game, (r) => r.move === "restart" && r.actor === who);
    assert.ok(restart > f.confirmedAt - 1, text);
    assert.equal(text, `${who} told ${f.confirmedBy} that it had Ana's booking, and forgot it in a restart.`);
  }
});

test("level 9: an older list arrived after the confirmation, and its move did send it", () => {
  for (const { game } of both(9)) {
    const text = words.whyText(game, 9);
    const m = text.match(/^(\w)'s list from move (\d+), (.*?), arrived at (\w) after Ana's booking was confirmed\. \4 replaced its list with it/);
    assert.ok(m, text);
    const [, from, sentAt, , to] = m;
    const arrival = game.history.find((r) => r.msg?.kind === "list" && r.msg.from === from && r.actor === to && r.msg.sentAt === Number(sentAt));
    assert.ok(arrival, text);
    assert.equal(arrival.effect.kind, "took");
    assert.ok(arrival.effect.dropped > 0);
    assert.ok(arrival.n > game.failure.confirmedAt, text);
    assert.ok(!arrival.msg.list.some((x) => x.id === 1), text);
    assert.ok(game.history[Number(sentAt) - 1].sent.includes(arrival.msg.id));
  }
});

test("level 10: the confirmed booking is older than one that the leader had", () => {
  for (const { game } of both(10)) {
    const text = words.whyText(game, 10);
    const f = game.failure;
    const m = text.match(/^(\w+)'s booking was from round (\d), and (\w) had (\w+)'s booking from round (\d), which is later\. So \3's list was not behind, and \3 could be elected\.$/);
    assert.ok(m, text);
    const [, , taken, leader, , later] = m;
    assert.equal(Number(taken), f.takenRound);
    assert.equal(leader, f.leader.server);
    assert.ok(Number(later) > Number(taken));
    assert.ok(Number(taken) < f.confirmedRound);
    const booked = game.history.find((r) => r.effect.kind === "booked" && r.after.round === Number(later) && r.actor !== undefined);
    assert.ok(booked, text);
  }
});

test("the two ways of each level are not the same game", () => {
  for (let level = 1; level <= 10; level++) {
    const [a, b] = both(level).map((g) => g.game.history.map((r) => `${r.move}${r.actor}`).join());
    assert.notEqual(a, b, `level ${level}`);
  }
});

test("the explanations of the least ways, word for word", () => {
  const got = games
    .filter((g) => g.label === "the least way")
    .map((g) => [words.whatHappened(g.game), words.whyText(g.game, g.level)]);
  const lost = (round, by, leader, leaderRound) =>
    `${by} confirmed Ana's booking of seat 12 in round ${round}, so Ana was told that it is booked. Then ${leader} was elected leader of round ${leaderRound}, and its list does not have the booking. Seat 12 is for sale again.`;
  const two = (a, b, round, byA, byB) =>
    `${a} and ${b} both lead round ${round}. ${a} was elected by ${byA}. ${b} was elected by ${byB}. Each of them would now sell seats, so two customers could be given the same seat.`;
  assert.deepEqual(got, [
    [
      two("A", "C", 1, "its own vote and B's vote", "its own vote and D's vote"),
      "Two votes are half of four, and the servers split into two halves.",
    ],
    [
      two("A", "C", 1, "its own vote and B's vote", "its own vote and B's vote"),
      "B voted for A and then for C, both in round 1.",
    ],
    [
      two("A", "C", 1, "its own vote and B's vote", "its own vote and B's vote"),
      "B voted for A, restarted, and voted for C in the same round.",
    ],
    [
      two("A", "C", 1, "its own vote and B's vote, counted twice", "its own vote and D's vote, counted twice"),
      "B's vote for A arrived twice, so A had three of four with only two servers behind it.",
    ],
    [
      two("B", "A", 2, "its own vote and C's vote", "its own vote and B's vote"),
      "B voted for A in round 1, and that vote arrived when A was already asking for votes in round 2. A counted it. In round 2, B asked for votes itself.",
    ],
    [
      lost(1, "A", "B", 2),
      "When Ana was told, only A had it. B and C knew nothing of it, so C voted for B.",
    ],
    [lost(1, "A", "B", 2), "C had Ana's booking, and still voted for B, which didn't."],
    [lost(1, "A", "B", 2), "C told A that it had Ana's booking, and forgot it in a restart."],
    [
      lost(1, "A", "B", 2),
      "A's list from move 3, which was still empty, arrived at C after Ana's booking was confirmed. C replaced its list with it, and the booking was gone from C.",
    ],
    [
      lost(3, "A", "B", 4),
      "Ana's booking was from round 1, and B had Ben's booking from round 2, which is later. So B's list was not behind, and B could be elected.",
    ],
  ]);
});

test("no sentence is said twice in what happened and why they let it happen", () => {
  for (const { level, label, game } of games) {
    const sentences = [words.whatHappened(game), LEVELS[level].mistake, words.whyText(game, level)]
      .join(" ")
      .split(/(?<=\.)\s+/)
      .map((s) => s.trim());
    assert.equal(new Set(sentences).size, sentences.length, `${label} of level ${level}: ${sentences.join(" | ")}`);
  }
});

test("the result lines count the moves", () => {
  assert.equal(words.resultMoves(6, 6), "6 moves, the fewest possible.");
  assert.equal(words.resultMoves(9, 6), "9 moves. It can be done in 6.");
  assert.equal(words.resultMoves(9, 6, 7), "9 moves. It can be done in 6. Your best is 7.");
  assert.equal(words.resultMoves(6, 6, 6), "6 moves, the fewest possible.");
  assert.equal(words.resultMoves(1, null), "1 move.");
  assert.equal(words.format(1295641), "1,295,641");
  assert.equal(
    words.searchLimits({ rounds: 3, bookings: 2, restarts: 2, copies: 1 }),
    "up to 3 rounds, 2 bookings, 2 restarts, and 1 copy",
  );
  assert.deepEqual(words.offRules({ rules: [true, false, true] }, ["a", "b", "c"]), ["b"]);
  assert.deepEqual(words.offRules({ rules: [true, true, true] }, ["a", "b", "c"]), []);
});

test("the workbench lists as many rules as the engine has, in its order", () => {
  assert.equal(RULES.length, engine.level(1).setup.rules.length);
  assert.equal(RULES.length, 10);
  for (const text of RULES) assert.doesNotMatch(text, /[^\x00-\x7f]|!/);
});

test("a leader that is behind the others says which round it has not heard of", () => {
  const g = { servers: [{ id: "A", role: "leader", round: 1 }, { id: "B", role: "follower", round: 2 }, { id: "C", role: "follower", round: 3 }] };
  assert.equal(words.unheardRound(g.servers[0], g), 3);
  assert.equal(words.unheardRound(g.servers[1], g), 0);
  assert.equal(words.unheardRound({ id: "A", role: "leader", round: 3 }, g), 0);
  assert.equal(words.unheardLine(3), "Hasn't heard of round 3");
});

test("the fold says what is in it", () => {
  const m = (nothing) => ({ nothing });
  assert.equal(words.foldLine([m("earlier"), m("earlier"), m("earlier")]), "3 old messages");
  assert.equal(words.foldLine([m("earlier")]), "1 old message");
  assert.equal(words.foldLine([m("voted"), m("behind"), m("news")]), "3 messages that change nothing");
  assert.equal(words.foldLine([m("voted")]), "1 message that changes nothing");
  assert.equal(words.foldLine([m("earlier"), m("voted"), m("news")]), "3 that would change nothing");
});

test("the line of what is left to use names only what is left", () => {
  const setup = { restarts: 1, copies: 1, bookings: 1 };
  assert.equal(words.leftLine(setup, { restarts: 1, copies: 1, bookings: 1 }), "Left to use: 1 restart, 1 copy, 1 booking.");
  assert.equal(words.leftLine(setup, { restarts: 0, copies: 1, bookings: 0 }), "Left to use: 1 copy.");
  assert.equal(words.leftLine(setup, { restarts: 0, copies: 0, bookings: 0 }), "");
  assert.equal(words.leftLine({ restarts: 2, copies: 0, bookings: 0 }, { restarts: 2, copies: 0, bookings: 0 }), "Left to use: 2 restarts.");
});

test("a customer's ticket says lost, not gone", () => {
  const line = words.customerLine({ id: 1, state: "lost", takenBy: "A" });
  assert.equal(line.state, "lost");
  assert.equal(line.name, "Ana");
  assert.equal(line.seat, "seat 12");
});

test("the notes of the first time", () => {
  assert.match(words.note("timeout"), /^Nothing arrives until you deliver it\./);
  assert.equal(words.note("pale"), "Messages that would change nothing now are folded at the end of the column.");
  assert.match(words.note("copies"), /"Keep a copy"/);
  const level6 = engine.level(6);
  const level5 = engine.level(5);
  assert.doesNotMatch(words.note("bookings", level6), /confirms the booking/);
  assert.match(words.note("bookings", level5), /confirms the booking when enough of them have it/);
});
