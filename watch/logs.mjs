// The lines of mono's log that say something is wrong or slow, kept as they come, as Fly only gives
// the last few minutes of a log. Strangers choose parts of a log (paths, names), and it has the
// visitors' addresses, so only what is listed here is kept (WATCH-6).

// how many different ones are kept: of trouble, of slow requests, and of what was slow behind them
const TROUBLES = 300;
const REQUESTS = 100;
const CAUSES = 50;
const PAGES_A_ROUND = 5;
const LONGEST_LINE = 400;

const COLORS = /\x1b\[[\d;]*m/g;
const TROUBLE =
  /\b(error|fatal|panic|panicked|fail(ed|ure|ing|s)?|warn(ing)?|kill(ed)?|oom|out of memory|timed? ?out|refused|read-?only|zombie|unhealthy|unreachable|promot\w+|failover|could not|cannot|unable)\b/i;
// what mono puts in each line that is about a request
const REQUEST = "mono::middleware";
// what sqlx says is slow, and the seconds in it
const SLOW_IN_SQLX = { "sqlx::query": "elapsed_secs", "sqlx::pool::acquire": "acquired_after_secs" };

/** `text` without addresses, emails, and what could be a key. */
export function scrub(text) {
  return text
    .replace(COLORS, "")
    .replace(/[\w.+-]+@[\w-]+(\.[\w-]+)+/g, "(email)")
    .replace(/\b\d{1,3}(\.\d{1,3}){3}\b/g, "(address)")
    .replace(/(?<![\w:])(?:[\da-f]{0,4}:){3,7}[\da-f]{0,4}(?![\w:])/gi, "(address)")
    .replace(/[\w+/=-]{24,}/g, (word) => (/\d/.test(word) && /[a-z]/i.test(word) ? "(key)" : word));
}

/** Which of the site's pages a path is, without what is only in the one that was asked for. */
const shape = (path) =>
  path
    .split("?")[0]
    .split("/")
    .slice(0, 6)
    .map((part) => (/^[a-z-]{0,20}$/.test(part) ? part : "*"))
    .join("/");

/** Where a request went, with nothing that a stranger can write. */
function place({ host, path }) {
  const known = /^[a-z\d.:-]{1,60}$/.test(host) ? host : "*";
  return `${known}${shape(String(path))}`;
}

/** What was slow, and for how long, when that is what `line` says (WATCH-11). */
function cause({ target, fields, spans = [] }) {
  if (fields.slow === true) {
    const { message = "", ms, count } = fields;
    // the rest of it is about the slowest of these
    return { key: message.split(": ")[0], says: message, ms, count };
  }
  const ms = Math.round(1000 * fields[SLOW_IN_SQLX[target]]);
  if (!(ms >= 0)) return null;
  const site = spans.find((span) => span.name === "site")?.site ?? "an unknown site";
  const what = `${target} of ${site}: ${[fields.message, fields.summary].filter(Boolean).join(": ")}`;
  return { key: what, says: `${ms} ms for ${what}`, ms };
}

/** What to keep of a line, by which of the lists it is for. */
function keep(message) {
  let line;
  try {
    line = JSON.parse(message);
  } catch {
    // Fly's own lines, and what a panic prints
    return TROUBLE.test(message) ? { trouble: { says: message } } : {};
  }
  const { level, target, fields = {} } = line ?? {};
  if (target === REQUEST) {
    const at = place(fields);
    const kept = {};
    // a stranger's scan for pages that aren't there is no trouble of ours
    if (/^5/.test(fields.status)) kept.trouble = { says: `${fields.status} at ${at}` };
    if (fields.slow === true) {
      const { status, ms } = fields;
      const end = status ? `for ${status}` : "and no answer";
      kept.requests = { key: at, says: `${ms} ms ${end} at ${at}`, ms };
    }
    return kept;
  }
  if (level !== "ERROR" && level !== "WARN") return {};
  const slow = cause({ ...line, fields });
  if (slow) return { causes: slow };
  const why = [fields.message, fields.error, fields.summary].filter(Boolean).join(": ");
  return { trouble: { says: `${level} ${target}: ${why}` } };
}

/** The `most` latest things that a log said, each once with how often it did. */
class Lines {
  constructor(most) {
    this.most = most;
    // by what they are about: { count, first, last, instance, says }, and { ms, when } of the slowest
    this.all = new Map();
  }

  /** `ms` is how long it took, for what is slow: the slowest is the one that is told, by the hour, or
   *  that of another day would hide what is slow now. */
  add(at, instance, { says, key = says, ms, count = 1 }) {
    says = tidy(says);
    // the same thing at another time is the same line
    key = `${ms === undefined ? "" : at.slice(0, 13)} ${instance} ${tidy(key).replace(/\d+/g, "#")}`;
    const had = this.all.get(key);
    // the page after a gap can begin with lines that were read already
    if (had && at < had.last) return;
    const told = had?.ms >= ms ? { says: had.says, ms: had.ms, when: had.when } : { says, ms, when: at };
    this.all.delete(key);
    this.all.set(key, { count: (had?.count ?? 0) + count, first: had?.first ?? at, last: at, instance, ...told });
    if (this.all.size > this.most) this.all.delete(this.all.keys().next().value);
  }

  /** The lines of the time after `since`, the last one last. */
  text(since) {
    const from = new Date(since).toISOString().slice(0, 19);
    return [...this.all.values()]
      .filter((l) => l.last >= from)
      .map(({ count, first, last, instance, says, ms, when }) => {
        const slowest = ms === undefined ? "" : `, the slowest at ${when.slice(11)}Z`;
        const often = count > 1 ? `(${count} times since ${first}Z${slowest}) ` : "";
        return `${last}Z ${instance ?? "fly"} ${often}${says}`;
      });
  }
}

const tidy = (text) => scrub(text).replace(/\s+/g, " ").trim().slice(0, LONGEST_LINE);

/** Follows the log of `app`: [`Follower.poll`] once a round, then the [`Lines.text`] of each list. */
export class Follower {
  constructor(fly, app) {
    // `begins`: when the first line was written of all that were read
    Object.assign(this, { fly, app, next: null, begins: null });
    this.trouble = new Lines(TROUBLES);
    this.requests = new Lines(REQUESTS);
    this.causes = new Lines(CAUSES);
  }

  async poll() {
    for (let page = 0; page < PAGES_A_ROUND; page++) {
      const { lines, next } = await this.fly.logs(this.app, this.next);
      for (const line of lines) this.add(line);
      const same = next === this.next;
      this.next = next;
      if (same || lines.length < 100) return;
    }
    // too far behind: go on from the end
    this.next = null;
  }

  add({ timestamp, instance, message }) {
    const at = String(timestamp).slice(0, 19);
    if (this.begins === null || at < this.begins) this.begins = at;
    for (const [list, kept] of Object.entries(keep(String(message)))) this[list].add(at, instance, kept);
  }

  /** From when on the lists can tell: later than `since` when the watcher started after it. */
  reach(since) {
    const from = new Date(since).toISOString().slice(0, 19);
    if (this.begins === null) return "of which no line was read";
    return `from ${this.begins > from ? this.begins : from}Z on`;
  }
}
