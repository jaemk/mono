// Who is told: a person by email, and a Claude session that looks into it (spec/watch.md).

import { createHash } from "node:crypto";

const LONGEST = 30_000;

/** The email about `told` (news() in incidents.mjs), with the last `session` when it was about that. */
export function compose(told, { session, tz }) {
  const { begun, over, still, last } = told;
  const time = (ms) =>
    new Intl.DateTimeFormat("en-US", { timeZone: tz, dateStyle: "medium", timeStyle: "short" }).format(ms);
  const more = (all) => (all.length > 1 ? ` and ${all.length - 1} more` : "");
  const old = still.filter((p) => !begun.includes(p));
  const since = (p) => `- ${p.says} (since ${time(p.since)})`;
  const parts = [];
  if (begun.length) parts.push(["Wrong now:", ...begun.map(since)]);
  if (over.length) parts.push(["Over:", ...over.map((p) => `- ${p.says}`)]);
  if (old.length) parts.push(["Still wrong:", ...old.map(since)]);
  if (still.length === 0) parts.push(["Everything that is watched is fine again."]);
  const about = (all) => session && all.some((p) => session.about.includes(p.id));
  if (session && !session.url && about(begun)) parts.push([`Claude could not be started: ${session.why}`]);
  else if (about(begun)) parts.push([`Claude is looking into it, and only reports: ${session.url}`]);
  else if (session?.url && about([...over, ...still])) parts.push([`What Claude found: ${session.url}`]);
  if (last) parts.push(["This is the last email for a day, to stay within what can be sent."]);
  const subject = begun.length
    ? `Wrong: ${begun[0].says}${more(begun)}`
    : `Over: ${over[0].says}${more(over)}`;
  return { subject: subject.slice(0, 180), text: `${parts.map((p) => p.join("\n")).join("\n\n")}\n` };
}

/** The same for every try to send one email, and another after `before`, when the last was sent. */
export const keyOf = ({ begun, over }, before = 0) =>
  createHash("sha256")
    .update(JSON.stringify([before, begun.map((p) => [p.id, p.since]), over.map((p) => p.id)]))
    .digest("hex");

/** Sends an email through Resend, or throws. */
export async function send({ subject, text }, key, { fetcher = fetch, resend, from, to }) {
  const res = await fetcher("https://api.resend.com/emails", {
    method: "POST",
    headers: {
      authorization: `Bearer ${resend}`,
      "content-type": "application/json",
      "idempotency-key": key,
    },
    body: JSON.stringify({ from, to: [to], subject, text }),
    signal: AbortSignal.timeout(LONGEST),
  });
  await res.body?.cancel();
  // 409: an earlier try with this key arrived, with another text
  if (!res.ok && res.status !== 409) throw new Error(`Resend answered ${res.status}`);
}

/** Starts the scheduled task at `fire` with `text`: `{ url }`, or `{ why }` when it didn't start. */
export async function start(text, { fetcher = fetch, fire, token }) {
  if (!fire || !token) return { why: "it isn't set up" };
  try {
    // never tried twice: each call starts one more
    const res = await fetcher(fire, {
      method: "POST",
      headers: {
        authorization: `Bearer ${token}`,
        "anthropic-version": "2023-06-01",
        "content-type": "application/json",
      },
      body: JSON.stringify({ text }),
      signal: AbortSignal.timeout(LONGEST),
    });
    if (!res.ok) return { why: `it answered ${res.status}` };
    const { claude_code_session_url: url } = await res.json();
    return /^https:\/\/claude\.ai\//.test(url) ? { url } : { why: "it answered without a link" };
  } catch (err) {
    return { why: err.name === "TimeoutError" ? "no answer in time" : "it can't be reached" };
  }
}
