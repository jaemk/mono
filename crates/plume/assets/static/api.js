// What the pages ask of the server.

const API = "/plume/api";

/** An answer that isn't what was asked for. Its `code` has words in the catalogs, as `error.<code>`. */
export class Refused extends Error {
  constructor(code, status = 0) {
    super(code);
    this.code = code;
    this.status = status;
  }
}

/** The code for an answer without one of its own: it isn't from plume's api. */
export function codeOf(status) {
  if (status === 413) return "too_long";
  if (status === 502 || status === 503 || status === 504) return "away";
  return "failed";
}

async function ask(path, options) {
  let answer;
  try {
    answer = await fetch(`${API}${path}`, { ...options, credentials: "same-origin" });
  } catch {
    throw new Refused("offline");
  }
  const body = await answer.json().catch(() => null);
  if (!answer.ok) throw new Refused(body?.code ?? codeOf(answer.status), answer.status);
  return body;
}

export const get = (path) => ask(path, {});

/** `keepalive` for one that has to go out while the page closes. */
export const post = (path, body = {}, { keepalive = false } = {}) =>
  ask(path, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
    keepalive,
  });

/** Turn off all email with the token of a link (PLUME-28), which needs nobody signed in. */
export async function unsubscribe(token) {
  let answer;
  try {
    const there = `/plume/unsubscribe/${encodeURIComponent(token)}`;
    answer = await fetch(there, { method: "POST" });
  } catch {
    throw new Refused("offline");
  }
  if (!answer.ok) {
    throw new Refused(answer.status === 404 ? "dead_link" : codeOf(answer.status), answer.status);
  }
}
