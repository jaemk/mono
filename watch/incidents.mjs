// What is wrong, since when, and what was told about it (spec/watch.md). Only values in and out:
// `state` is what main.mjs keeps in a file.

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
export const DAY = 24 * HOUR;

/** Good rounds in a row before a problem is over. */
export const GOOD_ROUNDS = 5;
/** The time between two emails, and the most in a day: nod sends up to 90 of Resend's free 100. */
export const EMAIL_GAP = 10 * MINUTE;
export const EMAILS_A_DAY = 10;
/** The same for sessions, which use the account's allowance. */
export const SESSION_GAP = HOUR;
export const SESSIONS_A_DAY = 5;
/** How long problems that are over are remembered. */
const REMEMBERED = 7 * DAY;

export const fresh = () => ({
  // by id: { says, since, score, good, open, session }
  problems: {},
  // the open problems that the last email had: what it said, by id
  told: {},
  past: [],
  emails: [],
  sessions: [],
  // the last one started, with the ids it was about: { about, url } or { about, why }
  session: null,
});

/**
 * One round. Each result is `{ id, ok, says, rounds, session }`, where `ok` is null when it can't be
 * told: that neither confirms a problem nor ends it. A problem opens once it had `rounds` more bad
 * rounds than good ones, so one that comes and goes opens too, only later.
 */
export function step(state, results, now) {
  for (const { id, ok, says, rounds, session = true } of results) {
    if (ok === null) continue;
    const had = state.problems[id];
    if (!ok) {
      const p = had ?? { since: now, score: 0, open: false };
      p.score = Math.min(p.score + 1, rounds);
      p.good = 0;
      p.says = says;
      p.session = session;
      p.open ||= p.score === rounds;
      state.problems[id] = p;
    } else if (had) {
      had.score--;
      had.good++;
      if (had.open ? had.good < GOOD_ROUNDS : had.score > 0) continue;
      delete state.problems[id];
      if (had.open) state.past.push({ id, says: had.says, since: had.since, until: now });
    }
  }
  // a check that is no longer made can't end what it found
  const made = new Set(results.map((r) => r.id));
  for (const id of Object.keys(state.problems)) if (!made.has(id)) delete state.problems[id];
  state.past = state.past.filter((p) => p.until > now - REMEMBERED);
  state.emails = state.emails.filter((at) => at > now - DAY);
  state.sessions = state.sessions.filter((at) => at > now - DAY);
}

export const open = (state) =>
  Object.entries(state.problems)
    .filter(([, p]) => p.open)
    .map(([id, p]) => ({ id, ...p }));

/** What an email would say now: the problems that are new, over, and still there. Null for none. */
export function news(state, now) {
  const still = open(state);
  const begun = still.filter((p) => !(p.id in state.told));
  const over = Object.entries(state.told)
    .filter(([id]) => !still.some((p) => p.id === id))
    .map(([id, says]) => ({ id, says }));
  if (begun.length + over.length === 0) return null;
  if (state.emails.length >= EMAILS_A_DAY) return null;
  if (state.emails.length && now - state.emails.at(-1) < EMAIL_GAP) return null;
  return { begun, over, still, last: state.emails.length + 1 === EMAILS_A_DAY };
}

/** That the email with `told` was sent. */
export function sent(state, told, now) {
  state.told = Object.fromEntries(told.still.map((p) => [p.id, p.says]));
  state.emails.push(now);
  // what comes next is something else
  if (told.still.length === 0) state.session = null;
}

/** Whether to start a session about `told`. */
export const wantsSession = (state, told, now) =>
  told.begun.some((p) => p.session) &&
  state.sessions.length < SESSIONS_A_DAY &&
  !(state.sessions.length && now - state.sessions.at(-1) < SESSION_GAP);
