// Looks at the sites and their database once a minute, and tells about what is wrong (spec/watch.md).
//
//   node watch/main.mjs          watch, and answer at / when it last looked
//   node watch/main.mjs --try    send one alert that says it is a trial, with everything it takes
//
// Set by watch/fly.toml and bin/watch-setup.sh. Without RESEND_API_KEY and ALERT_TO an email is only
// logged, and without CLAUDE_FIRE_URL and CLAUDE_FIRE_TOKEN no session is started.

import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { dirname } from "node:path";
import { pathToFileURL } from "node:url";
import { APP, DB, look, results, sources } from "./checks.mjs";
import { evidence } from "./evidence.mjs";
import { fly as flyApi } from "./fly.mjs";
import { fresh, news, sent, step, wantsSession } from "./incidents.mjs";
import { Follower } from "./logs.mjs";
import { compose, keyOf, send, start } from "./tell.mjs";

const MINUTE = 60_000;
/** A round that takes longer than this hangs, and starting again helps. */
const STUCK = 10 * MINUTE;

export class Watcher {
  constructor(env, { fetcher = fetch, now = Date.now, log = console.log } = {}) {
    Object.assign(this, { env, fetcher, now, log, looked: now() });
    this.file = env.STATE_FILE ?? "/data/state.json";
    this.state = this.load();
    this.fly = flyApi({ fetcher, read: env.FLY_READ_TOKEN, exec: env.FLY_EXEC_TOKEN });
    this.sources = sources({ fetcher, fly: this.fly, exec: env.FLY_EXEC_TOKEN, now });
    this.followers = [new Follower(this.fly, DB, "database"), new Follower(this.fly, APP, "app")];
  }

  load() {
    try {
      return { ...fresh(), ...JSON.parse(readFileSync(this.file, "utf8")) };
    } catch (err) {
      if (err.code !== "ENOENT") this.log(`starting without ${this.file}: ${err.message}`);
      return fresh();
    }
  }

  save() {
    try {
      mkdirSync(dirname(this.file), { recursive: true });
      writeFileSync(`${this.file}.new`, JSON.stringify(this.state));
      renameSync(`${this.file}.new`, this.file);
    } catch (err) {
      // telling matters more than remembering
      this.log(`can't write ${this.file}: ${err.message}`);
    }
  }

  /** Everything that is read each round: what the sources gave, and the logs in `followers`. */
  async read() {
    const [seen] = await Promise.all([
      look(this.sources),
      // only for the evidence, so a round goes on without them
      ...this.followers.map((f) => f.poll().catch((err) => this.log(`no log of ${f.app}: ${err.message}`))),
    ]);
    return seen;
  }

  async round() {
    const seen = await this.read();
    const now = this.now();
    step(this.state, results(seen, now), now);
    const told = news(this.state, now);
    this.save();
    if (told) await this.tell(told, seen);
    this.looked = this.now();
  }

  async tell(told, seen, preface = "") {
    const { state } = this;
    if (wantsSession(state, told, this.now())) {
      // counted first: if this stops half way, the next start must not begin another
      const about = told.still.map((p) => p.id);
      state.sessions.push(this.now());
      state.session = { about, why: "the watcher was interrupted" };
      this.save();
      const { fly, followers } = this;
      const { CLAUDE_FIRE_URL: fire, CLAUDE_FIRE_TOKEN: token } = this.env;
      let started;
      try {
        const text = await evidence({ told, state, seen, fly, followers, now: this.now() });
        started = await start(preface + text, { fetcher: this.fetcher, fire, token });
      } catch (err) {
        // the email has to go out whatever happens here
        this.log(`no evidence: ${err.stack}`);
        started = { why: "what it needs could not be gathered" };
      }
      state.session = { about, ...started };
      this.save();
    }
    const email = compose(told, { session: state.session, tz: this.env.TZ_SHOWN ?? "UTC" });
    if (preface) email.subject = `Trial: ${email.subject}`;
    this.log(`${email.subject}\n${email.text}`);
    const { RESEND_API_KEY: resend, ALERT_FROM: from, ALERT_TO: to } = this.env;
    if (resend && to) {
      try {
        await send(email, keyOf(told, state.emails.at(-1)), { fetcher: this.fetcher, resend, from, to });
      } catch (err) {
        // the next round tries again
        this.log(`the email was not sent: ${err.message}`);
        return false;
      }
    } else this.log("no email was sent: RESEND_API_KEY or ALERT_TO is not set");
    sent(state, told, this.now());
    this.save();
    return true;
  }

  /** One alert about nothing, to try the way it goes. It leaves the watcher's file alone. */
  async trial() {
    this.save = () => {};
    this.state = fresh();
    const seen = await this.read();
    for (const [name, { why }] of Object.entries(seen)) if (why !== undefined) this.log(`can't read ${name}: ${why}`);
    const problem = { id: "trial", says: "nothing, this is a trial of the alerts", since: this.now(), session: true };
    const told = { begun: [problem], over: [], still: [problem], last: false };
    return this.tell(told, seen, "This is a trial of the alerts, started by hand.\n\n");
  }
}

function serve(watcher, port) {
  const server = createServer((req, res) => {
    const ok = watcher.now() - watcher.looked < 5 * MINUTE;
    res.writeHead(ok ? 200 : 503, { "content-type": "application/json", "cache-control": "no-store" });
    // anyone can ask, so it says nothing of what is wrong
    res.end(JSON.stringify({ looked: new Date(watcher.looked).toISOString() }));
  });
  server.listen(port);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const watcher = new Watcher(process.env);
  if (process.argv.includes("--try")) {
    process.exitCode = (await watcher.trial()) ? 0 : 1;
  } else {
    process.on("SIGTERM", () => process.exit(0));
    serve(watcher, Number(process.env.PORT ?? 8080));
    const round = async () => {
      const began = Date.now();
      try {
        await watcher.round();
      } catch (err) {
        console.error("a round failed:", err);
      }
      setTimeout(round, Math.max(1000, MINUTE - (Date.now() - began)));
    };
    setInterval(() => {
      if (Date.now() - watcher.looked > STUCK) process.exit(1);
    }, MINUTE);
    console.log("watching");
    await round();
  }
}
