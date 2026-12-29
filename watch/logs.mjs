// The lines of the apps' logs that say something is wrong, kept as they come, as Fly only gives the
// last few minutes of a log. Strangers choose parts of a log (paths, names), and it has the visitors'
// addresses, so only what is listed here is kept (WATCH-6).

const LINES = 300;
const PAGES_A_ROUND = 5;
const LONGEST_LINE = 400;

const COLORS = /\x1b\[[\d;]*m/g;
const TROUBLE =
  /\b(error|fatal|panic|panicked|fail(ed|ure|ing|s)?|warn(ing)?|kill(ed)?|oom|out of memory|timed? ?out|refused|read-?only|zombie|unhealthy|unreachable|promot\w+|failover|could not|cannot|unable)\b/i;
// what mono puts in each line that is about a request
const REQUEST = "mono::middleware";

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

/** What to keep of a line of mono's log, or null. */
function ofApp(message) {
  let line;
  try {
    line = JSON.parse(message);
  } catch {
    // Fly's own lines, and what a panic prints
    return TROUBLE.test(message) ? message : null;
  }
  const { level, target, fields = {} } = line ?? {};
  if (target === REQUEST) {
    // a stranger's scan for pages that aren't there is no trouble of ours
    if (!/^5/.test(fields.status)) return null;
    const host = /^[a-z\d.:-]{1,60}$/.test(fields.host) ? fields.host : "*";
    return `${fields.status} at ${host}${shape(String(fields.path))}`;
  }
  if (level !== "ERROR" && level !== "WARN") return null;
  const why = [fields.message, fields.error, fields.summary].filter(Boolean).join(": ");
  return `${level} ${target}: ${why}`;
}

const ofDatabase = (message) => (TROUBLE.test(message.replace(COLORS, "")) ? message : null);

/** Follows the log of `app`: [`Follower.poll`] once a round, then [`Follower.text`]. */
export class Follower {
  /** @param keep "app" for mono's lines, "database" for kom-db's */
  constructor(fly, app, keep) {
    // `begins`: when the first line was written of all that were read
    Object.assign(this, { fly, app, keep: keep === "app" ? ofApp : ofDatabase, next: null, begins: null });
    // by what they say: { count, first, last, machine }
    this.lines = new Map();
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
    const kept = this.keep(String(message));
    if (kept === null) return;
    const says = scrub(kept).replace(/\s+/g, " ").trim().slice(0, LONGEST_LINE);
    // the same thing at another time is the same line
    const key = `${instance} ${says.replace(/\d+/g, "#")}`;
    const had = this.lines.get(key);
    // the page after a gap can begin with lines that were read already
    if (had && at < had.last) return;
    this.lines.delete(key);
    this.lines.set(key, { count: (had?.count ?? 0) + 1, first: had?.first ?? at, last: at, instance, says });
    if (this.lines.size > LINES) this.lines.delete(this.lines.keys().next().value);
  }

  /** From when on [`Follower.text`] can tell: later than `since` when the watcher started after it. */
  reach(since) {
    const from = new Date(since).toISOString().slice(0, 19);
    if (this.begins === null) return "of which no line was read";
    return `from ${this.begins > from ? this.begins : from}Z on`;
  }

  /** The lines of the time after `since`, the last one last. */
  text(since) {
    const from = new Date(since).toISOString().slice(0, 19);
    return [...this.lines.values()]
      .filter((l) => l.last >= from)
      .map((l) => `${l.last}Z ${l.instance ?? "fly"} ${l.count > 1 ? `(${l.count} times since ${l.first}Z) ` : ""}${l.says}`);
  }
}
