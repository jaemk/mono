// Every sentence that the page says about the servers, made from the engine's records. No DOM.
// Names in a sentence are those of the game that was played.

export const CUSTOMERS = [
  { name: "Ana", seat: 12 },
  { name: "Ben", seat: 4 },
  { name: "Cleo", seat: 9 },
  { name: "Dev", seat: 15 },
];

const WORDS = ["none", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten"];

export const numberWord = (n) => WORDS[n] ?? String(n);
export const cap = (text) => text.charAt(0).toUpperCase() + text.slice(1);
export const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
export const bookingCount = (n) => (n === 0 ? "empty" : plural(n, "booking"));
export const moveCount = (n) => plural(n, "move");

export function andList(items) {
  if (items.length <= 1) return items.join("");
  if (items.length === 2) return `${items[0]} and ${items[1]}`;
  return `${items.slice(0, -1).join(", ")}, and ${items.at(-1)}`;
}

export const customer = (id) => CUSTOMERS[id - 1];
export const seatOf = (id) => `seat ${customer(id).seat}`;
const bookingOf = (id) => `${customer(id).name}'s booking`;

/** How many servers it takes to lead. */
export function quorum(setup) {
  return setup.rules[0] ? Math.floor(setup.servers / 2) + 1 : Math.ceil(setup.servers / 2);
}

const index = (letter) => letter.charCodeAt(0) - 65;

// What a server is, and the lines of its card

export function roleLine(server) {
  if (server.role === "leader") return `Leads round ${server.round}`;
  if (server.role === "candidate") {
    return `Asks for votes, round ${server.round}. Has ${server.votes} of the ${server.needed} it needs`;
  }
  return server.round === 0 ? "No leader yet" : `Follows, round ${server.round}`;
}

/** The round that a leader has not heard of, 0 when it is the latest round that any server is in. */
export function unheardRound(server, game) {
  if (server.role !== "leader") return 0;
  return Math.max(0, ...game.servers.filter((s) => s.round > server.round).map((s) => s.round));
}

export const unheardLine = (round) => `Hasn't heard of round ${round}`;

/** Null for a server in round 0 that has not voted: there is nothing to say. */
export function votedLine(server) {
  if (server.voted === server.id) return "Voted for itself";
  if (server.voted) return `Voted for ${server.voted}`;
  return server.round === 0 ? null : `Has not voted in round ${server.round}`;
}

export function listLine(server) {
  if (server.list.length === 0) return "List: empty";
  return `List: ${server.list.map((e) => customer(e.id).name).join(", ")}`;
}

// Envelopes

export function envelope(m) {
  const round = `round ${m.round}`;
  switch (m.kind) {
    case "request":
      return { title: `${m.from} asks for your vote`, sub: round };
    case "vote":
      return { title: `${m.from} votes for you`, sub: round };
    case "list":
      return { title: `${m.from} leads and sends its list`, sub: `${round}, ${bookingCount(m.list.length)}` };
    default:
      return { title: `${m.from} has your list`, sub: `${round}, ${bookingCount(m.count)}` };
  }
}

/** Why delivering the message now would do nothing, or null. */
export function reason(m) {
  switch (m.nothing) {
    case "earlier":
      return `would be ignored: round ${m.round} is over`;
    case "voted":
      return `would be refused: has voted for ${m.votedFor === m.to ? "itself" : m.votedFor}`;
    case "behind":
      return "would be refused: list is behind";
    case "news":
      return "changes nothing";
    default:
      return null;
  }
}

export function envelopeLabel(m) {
  const e = envelope(m);
  const why = reason(m);
  return `From ${m.from}. ${e.title}, ${e.sub}.${why ? ` ${cap(why)}.` : ""}`;
}

// Customers

export function customerLine(booking) {
  const { name } = customer(booking.id);
  const base = { name, seat: seatOf(booking.id), who: `${name}, ${seatOf(booking.id)}` };
  switch (booking.state) {
    case "waiting":
      return { ...base, state: "waiting" };
    case "listed":
      return { ...base, state: `on ${booking.takenBy}'s list` };
    case "confirmed":
      return { ...base, state: "confirmed" };
    default:
      return { ...base, state: "lost" };
  }
}

/** What may still be used, in the levels that limit it. Empty when all is used or nothing is limited. */
export function leftLine(setup, left) {
  const parts = [];
  if (setup.restarts > 0 && left.restarts > 0) parts.push(plural(left.restarts, "restart"));
  if (setup.copies > 0 && left.copies > 0) parts.push(plural(left.copies, "copy", "copies"));
  if (setup.bookings > 0 && left.bookings > 0) parts.push(plural(left.bookings, "booking"));
  return parts.length ? `Left to use: ${parts.join(", ")}.` : "";
}

/** The heading of a fold of messages that change nothing, for the mail of one server. */
export function foldLine(messages) {
  const n = messages.length;
  const old = messages.filter((m) => m.nothing === "earlier").length;
  if (old === n) return plural(n, "old message");
  if (old === 0) return `${plural(n, "message")} that ${n === 1 ? "changes" : "change"} nothing`;
  return `${n} that would change nothing`;
}

// What each server had at each move, rebuilt from the records

/** For each record, what the servers held before it, and at the end: the bookings by server and whom each voted for. */
export function replay(history, setup) {
  const n = setup.servers;
  let sets = Array.from({ length: n }, () => new Set());
  const voted = Array(n).fill(null);
  const snapshot = () => ({ sets: sets.map((s) => new Set(s)), voted: [...voted] });
  const before = [];
  for (const r of history) {
    before.push(snapshot());
    const a = index(r.actor);
    if (r.after.round > r.before.round) voted[a] = null;
    const e = r.effect;
    if (e.kind === "timed-out") voted[a] = r.actor;
    else if (e.kind === "granted") voted[a] = r.msg.from;
    else if (e.kind === "booked") sets[a].add(e.booking);
    else if (e.kind === "restarted") {
      if (!setup.rules[2]) voted[a] = null;
      if (!setup.rules[7]) sets[a] = new Set();
    } else if (e.kind === "took") {
      const theirs = new Set(r.msg.list.map((x) => x.id));
      sets[a] = e.dropped === 0 && setup.rules[8] ? new Set([...sets[a], ...theirs]) : theirs;
    }
  }
  return { before, after: snapshot() };
}

// What a move did

function clauses(base, list) {
  if (list.length === 0) return `${base}.`;
  if (list.length === 1) return `${base} and ${list[0]}.`;
  return `${base}, ${andList(list)}.`;
}

function lead(r) {
  const thing = r.msg.kind;
  return `${r.actor} got ${r.move === "copy" ? "a copy of " : ""}${r.msg.from}'s ${thing}`;
}

/** What a message that came from a later round, or from a candidate's own list, did to its recipient first. */
function moved(r) {
  const [b, a] = [r.before, r.after];
  if (a.round > b.round) {
    if (b.role === "leader") return [`stops leading round ${b.round} and goes to round ${a.round}`];
    if (b.role === "candidate") return [`stops asking for votes in round ${b.round} and goes to round ${a.round}`];
    return [];
  }
  if (b.role === "candidate" && a.role === "follower") return ["stops asking for votes"];
  return [];
}

function voteSentence(r, setup, history) {
  const e = r.effect;
  const m = r.msg;
  const late = m.round < r.after.round ? ` from round ${m.round}` : "";
  const first = `${r.actor} got ${r.move === "copy" ? "a copy of " : ""}${m.from}'s vote${late}`;
  const again = history.slice(0, r.n - 1).some(
    (p) => p.msg?.kind === "vote" && p.msg.from === m.from && p.actor === r.actor && /counted|leads/.test(p.effect.kind),
  );
  const extra = [];
  if (late) extra.push(`${r.actor} counts it in round ${r.after.round}`);
  if (again) extra.push(`${m.from}'s vote was counted before, and these servers count it again`);
  const lines = extra.length ? `. ${extra.map(cap).join(". ")}` : "";
  if (e.kind === "counted") return `${first}${lines}. It has ${e.have} of the ${e.need} votes it needs.`;
  const need = quorum(setup);
  const size = setup.servers;
  const enough = need * 2 > size ? "more than half" : "half, which is enough for these servers";
  return `${first}${lines}. It has ${need} of ${size}, ${enough}, and leads round ${r.after.round}.`;
}

export function sentence(r, setup, history, info) {
  const e = r.effect;
  const rec = { ...r, n: r.n };
  let text;
  switch (e.kind) {
    case "timed-out":
      return `${r.actor} waited too long for a leader. It asks for votes in round ${r.after.round} and votes for itself.`;
    case "restarted": {
      const was = info.before[r.n - 1];
      const a = index(r.actor);
      const lost = [];
      if (!setup.rules[2] && was.voted[a]) lost.push(`Its vote for ${was.voted[a] === r.actor ? "itself" : was.voted[a]} is gone.`);
      if (!setup.rules[7] && was.sets[a].size > 0) lost.push("Its list is gone.");
      if (lost.length === 0) lost.push("It still has what was on its disk.");
      const stepped =
        r.before.role === "leader"
          ? " It no longer leads."
          : r.before.role === "candidate"
            ? " It no longer asks for votes."
            : "";
      return `${r.actor} restarted.${stepped} ${lost.join(" ")}`;
    }
    case "booked": {
      const text = `${customer(e.booking).name} books ${seatOf(e.booking)} with ${r.actor}.`;
      return e.confirmed.length > 0
        ? `${text} ${r.actor} confirms it at once, before any other server has it.`
        : text;
    }
    case "granted":
      text = clauses(lead(r), [...moved(rec), `votes for ${r.msg.from}`]);
      break;
    case "refused-voted":
      text = clauses(lead(r), [
        ...moved(rec),
        `refuses, as it has voted for ${e.votedFor === r.actor ? "itself" : e.votedFor}`,
      ]);
      break;
    case "refused-behind":
      text = clauses(lead(r), [...moved(rec), `refuses, as ${r.msg.from}'s list is behind its own`]);
      break;
    case "earlier":
      text = `${lead(r)}. It is from round ${r.msg.round}, which is over for ${r.actor}, so it is ignored.`;
      break;
    case "counted":
    case "leads":
      text = voteSentence(rec, setup, history);
      break;
    case "took": {
      const parts = [...moved(rec)];
      if (e.dropped > 0) parts.push(`drops ${plural(e.dropped, "booking")} that it does not have`);
      if (e.added > 0) parts.push(`adds ${plural(e.added, "booking")}`);
      if (parts.length === 0 || (e.dropped === 0 && e.added === 0)) parts.push("has all of it already");
      text = `${clauses(lead(r), parts)} It tells ${r.msg.from} that it has the list.`;
      break;
    }
    case "confirmed": {
      const it = e.bookings.length === 1 ? "it" : "them";
      const have = `${cap(numberWord(quorum(setup)))} of ${numberWord(setup.servers)} have ${andList(e.bookings.map(bookingOf))}`;
      text = `${lead(r)}. ${have}, so ${r.actor} confirms ${it}.`;
      break;
    }
    case "noted":
      text = `${lead(r)}. ${r.msg.from} has ${plural(e.count, "booking")} of its list, so nothing new is confirmed.`;
      break;
    default:
      text = noNews(r);
  }
  return r.move === "copy" ? `${text} The original is still on its way.` : text;
}

function noNews(r) {
  const m = r.msg;
  if (m.kind === "vote") {
    return r.after.role === "candidate"
      ? `${lead(r)}. It had counted that vote already, so it changes nothing.`
      : `${lead(r)}, but ${r.actor} is not asking for votes, so it changes nothing.`;
  }
  if (m.kind === "list") return `${lead(r)}. ${r.actor} leads this round itself, so it changes nothing.`;
  if (r.after.role !== "leader") return `${lead(r)}, but ${r.actor} is not leading, so it changes nothing.`;
  return `${lead(r)}. ${r.actor} already knew that ${m.from} has that much of its list.`;
}

/** The sentence of each move of a game, in order. */
export function sentences(game) {
  const info = replay(game.history, game.setup);
  return game.history.map((r) => sentence(r, game.setup, game.history, info));
}

export function lastLine(game) {
  if (game.history.length === 0) return "Nothing has happened yet.";
  return sentences(game).at(-1);
}

/** What a move that is not yet made would be, in words, for a hint. */
export function moveText(mv, game) {
  const find = (id) => game.messages.find((m) => m.id === id);
  switch (mv.move) {
    case "timeout":
      return `Press "Time out" on ${String.fromCharCode(65 + mv.arg)}.`;
    case "restart":
      return `Press "Restart" on ${String.fromCharCode(65 + mv.arg)}.`;
    case "book":
      return `Press "Take a booking" on ${String.fromCharCode(65 + mv.arg)}.`;
    default: {
      const m = find(mv.arg);
      if (!m) return "Deliver a message.";
      const copy = mv.move === "copy" ? ' with "Keep a copy"' : "";
      const folded = m.nothing ? " It is in the fold at the end of the column." : "";
      return `In ${m.to}'s column, press the envelope "${envelope(m).title}"${copy}.${folded}`;
    }
  }
}

// The steps of the first level, and what to do in the others

const NOTES = {
  timeout:
    'Nothing arrives until you deliver it. A server that hears from no leader for a while asks the others for their votes. "Time out" ends that wait at once.',
  pale: "Messages that would change nothing now are folded at the end of the column.",
  restart: '"Restart" clears what a server has in memory. What it wrote to its disk is still there.',
  copies:
    'Real networks sometimes deliver a message twice. "Keep a copy" delivers it and leaves a copy that you can deliver again.',
};

const BOOKINGS_LEAD = 'Press "Take a booking" on a leader and the next customer books a seat with it.';
const BOOKINGS_REST = " The leader sends its list to the others and confirms the booking when enough of them have it.";

export function note(key, game) {
  if (key === "bookings") {
    // Where the leader confirms too early (level 6), what it says about enough servers would not be true.
    return game && !game.setup.rules[5] ? BOOKINGS_LEAD : BOOKINGS_LEAD + BOOKINGS_REST;
  }
  if (key === "different") {
    const r = game?.history.at(-1);
    const rival = game?.servers.find((s) => s.role === "leader" && s.id !== r?.actor);
    const me = game?.servers.find((s) => s.id === r?.actor);
    if (!rival || !me) return null;
    const [old, now] = rival.round < me.round ? [rival, me] : [me, rival];
    return `${old.id} still leads round ${old.round}, but ${now.id} leads round ${now.round} now. That is no mistake: ${old.id} can't confirm anything anymore, as the others no longer listen to round ${old.round}.`;
  }
  return NOTES[key] ?? null;
}

/** Two servers lead, in different rounds, after the last move. */
export function differentRounds(game) {
  const r = game.history.at(-1);
  if (r?.effect.kind !== "leads") return false;
  return game.servers.some((s) => s.role === "leader" && s.id !== r.actor && s.round !== r.after.round);
}

/** True when the first level can't be won in the round that its leader leads. */
function stuck(game, leader, candidates) {
  const need = game.servers[0].needed;
  const later = candidates.filter((c) => c.round !== leader.round);
  const room = game.servers.filter((s) => s.id !== leader.id && s.round < leader.round).length;
  return later.length > 0 || (candidates.length === 0 && room < need);
}

const orList = (items) => (items.length <= 1 ? items.join("") : `${items.slice(0, -1).join(", ")} or ${items.at(-1)}`);

/** Which button to press next in the first level, from the state of the servers. */
export function levelOneStep(game) {
  const servers = game.servers;
  const need = servers[0].needed;
  const leaders = servers.filter((s) => s.role === "leader");
  const candidates = servers.filter((s) => s.role === "candidate");
  const leader = leaders.at(-1);
  if (leader && stuck(game, leader, candidates)) {
    return {
      stuck: true,
      text: `${leader.id} leads round ${leader.round}, and the servers that could vote for a second leader in that round have all heard of it. Press "Undo" to go back.`,
    };
  }
  const c = candidates.at(-1);
  if (c) {
    const mine = game.messages.filter((m) => m.to === c.id && m.kind === "vote");
    if (mine.length > 0) {
      const from = mine.map((m) => m.from);
      return {
        text:
          from.length === 1
            ? `${from[0]} has voted. Press its vote to deliver it to ${c.id}.`
            : `${andList(from)} have voted. Press one of their votes to deliver it to ${c.id}.`,
      };
    }
    const requests = game.messages.filter((m) => m.from === c.id && m.kind === "request" && !m.nothing);
    if (requests.length === 0) {
      return { stuck: true, text: `No server can vote for ${c.id} anymore. Press "Undo" to go back.` };
    }
    const more = need - c.votes;
    const lacking = more === 1 ? "one more vote" : `${numberWord(more)} more votes`;
    const how =
      requests.length === 1
        ? `Press its request to ${requests[0].to}, the one that has not voted yet.`
        : "Press one of its requests to deliver it.";
    return { text: `${c.id} needs ${lacking}. ${how}` };
  }
  if (leader) {
    const unheard = servers.filter((s) => s.id !== leader.id && s.round < leader.round).map((s) => s.id);
    return {
      text: `${leader.id} leads round ${leader.round}. ${andList(unheard)} ${unheard.length === 1 ? "hasn't" : "haven't"} heard of it. Now do the same with ${orList(unheard)}: press "Time out" on one of them.`,
    };
  }
  const idle = servers.find((s) => s.moves.includes("timeout"));
  if (servers.every((s) => s.round === 0)) return { text: 'Start with A: press "Time out".' };
  return { text: `Press "Time out" on ${idle ? idle.id : "a server"}.` };
}

/** What to do in the other levels, and in the first one once it is solved. */
export function generalStep(game) {
  const leader = game.servers.find((s) => s.role === "leader");
  const candidate = game.servers.some((s) => s.role === "candidate");
  const parts = [];
  if (game.messages.length > 0) parts.push("Press an envelope to deliver it, or use a button on a server.");
  else if (!leader && !candidate) parts.push('Nothing is on the way. Press "Time out" on a server to get things going.');
  else parts.push("Nothing is on the way. Use a button on a server.");
  if (leader && game.left.bookings > 0 && leader.moves.includes("book")) {
    parts.push(`${leader.id} leads, so you can press "Take a booking" on it.`);
  }
  return parts.join(" ");
}

// The failure

const votersOf = (chain) => {
  const counts = new Map();
  for (const v of chain.votes) counts.set(v.from, (counts.get(v.from) ?? 0) + 1);
  const parts = ["its own vote"];
  for (const [from, n] of counts) parts.push(n === 1 ? `${from}'s vote` : `${from}'s vote, counted ${n === 2 ? "twice" : `${n} times`}`);
  return andList(parts);
};

const voterLetters = (chain) => [...new Set(chain.votes.map((v) => v.from))];

export function whatHappened(game) {
  const f = game.failure;
  if (!f) return "";
  if (f.kind === "two-leaders") {
    const [a, b] = f.leaders;
    const names = `${a.server} and ${b.server}`;
    return `${names} both lead round ${f.round}. ${a.server} was elected by ${votersOf(a)}. ${b.server} was elected by ${votersOf(b)}. Each of them would now sell seats, so two customers could be given the same seat.`;
  }
  const c = customer(f.booking);
  const seat = seatOf(f.booking);
  const leader = f.leader;
  return `${f.confirmedBy} confirmed ${c.name}'s booking of ${seat} in round ${f.confirmedRound}, so ${c.name} was told that it is booked. Then ${leader.server} was elected leader of round ${f.round}, and its list does not have the booking. ${cap(seat)} is for sale again.`;
}

const otherChain = (f, chain) => f.leaders.find((c) => c !== chain);

/** Who voted for whom in a round, as `{ voter, for, at }`, in the order of the moves. */
function ballots(f) {
  const out = [];
  for (const chain of f.leaders) {
    out.push({ voter: chain.server, for: chain.server, at: chain.timeout, chain });
    for (const v of chain.votes) out.push({ voter: v.from, for: chain.server, at: v.granted, chain });
  }
  return out.sort((x, y) => x.at - y.at);
}

function doubleVote(game) {
  const f = game.failure;
  const all = ballots(f);
  for (const first of all) {
    const second = all.find((b) => b.voter === first.voter && b.chain !== first.chain && b.at > first.at);
    if (!second) continue;
    const gave = (b) => (b.for === b.voter ? "itself" : b.for);
    const restart = game.history.findIndex(
      (r, i) => r.move === "restart" && r.actor === first.voter && i + 1 > first.at && i + 1 < second.at,
    );
    if (restart >= 0) {
      return `${first.voter} voted for ${gave(first)}, restarted, and voted for ${gave(second)} in the same round.`;
    }
    return `${first.voter} voted for ${gave(first)} and then for ${gave(second)}, both in round ${f.round}.`;
  }
  return null;
}

function countedTwice(game) {
  const f = game.failure;
  for (const chain of f.leaders) {
    const seen = new Set();
    for (const v of chain.votes) {
      if (!seen.has(v.from)) {
        seen.add(v.from);
        continue;
      }
      const have = chain.votes.length + 1;
      const behind = seen.size + 1;
      return `${v.from}'s vote for ${chain.server} arrived twice, so ${chain.server} had ${numberWord(have)} of ${numberWord(game.setup.servers)} with only ${numberWord(behind)} servers behind it.`;
    }
  }
  return null;
}

function lateVote(game) {
  const f = game.failure;
  for (const chain of f.leaders) {
    for (const v of chain.votes) {
      const arrived = game.history[v.at - 1];
      if (arrived.msg.round >= chain.round) continue;
      const other = otherChain(f, chain);
      const there = other && ballots(f).find((b) => b.chain === other && b.voter === v.from);
      const tail = !there
        ? ""
        : there.for === v.from
          ? ` In round ${chain.round}, ${v.from} asked for votes itself.`
          : ` In round ${chain.round}, ${v.from} voted for ${there.for}.`;
      return `${v.from} voted for ${chain.server} in round ${arrived.msg.round}, and that vote arrived when ${chain.server} was already asking for votes in round ${chain.round}. ${chain.server} counted it.${tail}`;
    }
  }
  return null;
}

const heldCount = (sets, id) => sets.filter((s) => s.has(id)).length;

function confirmedTooEarly(game, info) {
  const f = game.failure;
  const c = customer(f.booking);
  const at = info.before[f.confirmedAt]?.sets ?? info.after.sets;
  const holders = heldCount(at, f.booking);
  const had = holders === 1 ? `only ${f.confirmedBy} had it` : `${numberWord(holders)} of ${numberWord(game.setup.servers)} servers had it`;
  const lacking = game.servers.map((s) => s.id).filter((id) => !at[index(id)].has(f.booking));
  const voters = f.leader ? voterLetters(f.leader) : [];
  const knew = lacking.length === 0 ? "" : `${andList(lacking)} knew nothing of it`;
  const voted = voters.length ? `so ${andList(voters)} voted for ${f.leader.server}` : "";
  const second = [knew, voted].filter(Boolean).join(", ");
  // The mistake of the level already says that the leader confirms as soon as it has the booking.
  return `When ${c.name} was told, ${had}.${second ? ` ${cap(second)}.` : ""}`;
}

function votedAnyway(game, info) {
  const f = game.failure;
  if (!f.leader) return null;
  for (const v of f.leader.votes) {
    const had = info.before[v.granted - 1]?.sets[index(v.from)];
    if (had?.has(f.booking)) {
      return `${v.from} had ${bookingOf(f.booking)}, and still voted for ${f.leader.server}, which didn't.`;
    }
  }
  return null;
}

function forgotten(game, info) {
  const f = game.failure;
  const told = game.history[f.confirmedAt - 1]?.msg;
  const sender = told?.kind === "receipt" ? told.from : null;
  let found = null;
  game.history.forEach((r, i) => {
    if (r.move === "restart" && !game.setup.rules[7] && info.before[i].sets[index(r.actor)].has(f.booking)) {
      found = r.actor;
    }
  });
  if (!found) return null;
  if (found === sender) {
    return `${sender} told ${f.confirmedBy} that it had ${bookingOf(f.booking)}, and forgot it in a restart.`;
  }
  const first = sender
    ? `${f.confirmedBy} confirmed ${bookingOf(f.booking)} when ${sender} told it that it had it.`
    : `${f.confirmedBy} confirmed ${bookingOf(f.booking)}.`;
  return `${first} Later ${found} restarted and forgot its list, which had the booking.`;
}

function oldList(game, info) {
  const f = game.failure;
  const name = bookingOf(f.booking);
  const at = game.history.findIndex(
    (r, i) =>
      i + 1 > f.confirmedAt &&
      r.effect.kind === "took" &&
      r.effect.dropped > 0 &&
      info.before[i].sets[index(r.actor)].has(f.booking) &&
      !r.msg.list.some((x) => x.id === f.booking),
  );
  if (at < 0) return null;
  const r = game.history[at];
  const n = r.msg.list.length;
  const what = n === 0 ? "which was still empty" : `which had ${plural(n, "booking")} and not ${name}`;
  return `${r.msg.from}'s list from move ${r.msg.sentAt}, ${what}, arrived at ${r.actor} after ${name} was confirmed. ${r.actor} replaced its list with it, and the booking was gone from ${r.actor}.`;
}

function oldBooking(game, info) {
  const f = game.failure;
  if (!f.leader || f.takenRound >= f.confirmedRound) return null;
  const held = info.before[f.leader.elected - 1].sets[index(f.leader.server)];
  const later = game.bookings.find((b) => b.id !== f.booking && held.has(b.id) && b.takenRound > f.takenRound);
  if (!later) return null;
  const l = f.leader.server;
  return `${bookingOf(f.booking)} was from round ${f.takenRound}, and ${l} had ${bookingOf(later.id)} from round ${later.takenRound}, which is later. So ${l}'s list was not behind, and ${l} could be elected.`;
}

/** Why the mistake of this level allowed the failure, in the game that was played. Null when it does not fit. */
export function whyText(game, level) {
  const f = game.failure;
  if (!f) return null;
  const info = replay(game.history, game.setup);
  const need = quorum(game.setup);
  switch (level) {
    case 1:
      return `${cap(numberWord(need))} votes are half of ${numberWord(game.setup.servers)}, and the servers split into two halves.`;
    case 2:
    case 3:
      return doubleVote(game);
    case 4:
      return countedTwice(game);
    case 5:
      return lateVote(game);
    case 6:
      return confirmedTooEarly(game, info);
    case 7:
      return votedAnyway(game, info);
    case 8:
      return forgotten(game, info);
    case 9:
      return oldList(game, info);
    case 10:
      return oldBooking(game, info);
    default:
      return null;
  }
}

/** The rules that were off in a game of the workbench, by their text. */
export function offRules(setup, names) {
  return names.filter((_, i) => !setup.rules[i]);
}

/** The line about the number of moves. `best` is the player's best before, and is mentioned only when it is another number. */
export function resultMoves(moves, least, best = null) {
  let text;
  if (least == null) text = `${moveCount(moves)}.`;
  else text = moves === least ? `${moveCount(moves)}, the fewest possible.` : `${moveCount(moves)}. It can be done in ${least}.`;
  return best != null && best !== moves ? `${text} Your best is ${best}.` : text;
}

export const format = (n) => n.toLocaleString("en-US");

export function searchLimits(setup) {
  const parts = [`up to ${plural(setup.rounds, "round")}`];
  parts.push(plural(setup.bookings, "booking"));
  parts.push(plural(setup.restarts, "restart"));
  parts.push(plural(setup.copies, "copy", "copies"));
  return andList(parts);
}
