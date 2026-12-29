// Fails when the watcher (spec/watch.md, WATCH-7) hasn't looked in the last ten minutes, for
// .github/workflows/watch-check.yml: it can't tell by itself that it stopped.
//
//   node bin/watch-check.mjs
//
// After a deployment (.github/workflows/watch-deploy.yml) it waits until the watcher has looked once
// more, which takes about a minute. A watcher that starts and then can't look fails that.
//
//   node bin/watch-check.mjs --again

import { setTimeout as sleep } from "node:timers/promises";
import { pathToFileURL } from "node:url";

const WATCHER = "https://kom-watch.fly.dev/";
const MOST_MINUTES = 10;

/** When the watcher last looked, which is NaN when it doesn't say. Throws when it doesn't answer. */
async function looked(fetcher, url) {
  const res = await fetcher(url, { signal: AbortSignal.timeout(30_000) });
  return Date.parse((await res.json()).looked);
}

/** Whether the watcher still looks, after three tries, and what to say. */
export async function check({ fetcher = fetch, now = Date.now, pause = 20_000, url = WATCHER } = {}) {
  let why;
  for (let tries = 0; tries < 3; tries++) {
    if (tries) await sleep(pause);
    try {
      const minutes = Math.round((now() - (await looked(fetcher, url))) / 60_000);
      if (minutes <= MOST_MINUTES) return { ok: true, says: `the watcher last looked ${minutes} minutes ago` };
      why = Number.isNaN(minutes) ? "it doesn't say when it last looked" : `it last looked ${minutes} minutes ago`;
    } catch {
      why = "it doesn't answer";
    }
  }
  return { ok: false, says: `the watcher isn't watching: ${why}` };
}

/** Whether the watcher looks once more within some five minutes, and what to say. */
export async function again({ fetcher = fetch, pause = 20_000, url = WATCHER } = {}) {
  let first;
  for (let tries = 0; tries < 15; tries++) {
    if (tries) await sleep(pause);
    // it may not answer yet
    const at = await looked(fetcher, url).catch(() => undefined);
    if (at > first) return { ok: true, says: "the watcher looked again" };
    // when it starts, it says that time until it has looked
    if (at) first ??= at;
  }
  const why = first ? "it doesn't look again" : "it doesn't say when it last looked";
  return { ok: false, says: `the watcher isn't watching: ${why}` };
}

/** The line to print. GitHub shows a marked one on the run's page. */
export const line = ({ ok, says }, github) => (ok || !github ? says : `::error::${says}`);

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const asked = process.argv.includes("--again") ? again : check;
  const pause = process.env.PAUSE ? Number(process.env.PAUSE) : undefined;
  const found = await asked({ url: process.env.WATCHER_URL || WATCHER, pause });
  console.log(line(found, process.env.GITHUB_ACTIONS));
  process.exitCode = found.ok ? 0 : 1;
}
