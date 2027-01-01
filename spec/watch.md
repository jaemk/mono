# Watch

`kom-watch` is a small Fly app that looks at the sites and their database once a minute. When something
is wrong it emails a person and starts a Claude session that finds out why. It is in `watch/`, without
dependencies, and `bin/watch-setup.sh` sets it up.

### WATCH-1
`https://kominick.com/status/databases` says, by site, whether its database answers within five seconds
and takes writes: `{"version": "...", "sites": {"nod": true, ...}}`, with status 503 when one doesn't. It
uses each site's own connections. An answer is given again for ten seconds, so asking often costs the
databases nothing. A site that isn't open yet (`spec/database.md`, DB-7) is `false`. `/status` doesn't ask
them: it only says that the program runs.

### WATCH-2
These are looked at every minute. The limits are in `watch/checks.mjs`; those of memory, errors, and speed
are from the outages of December 2026 and the days around them. Fly doesn't show the memory or the cpu of
`kom-pg`'s machines, nor their logs.

| What | Wrong when | Minutes |
|------|------------|---------|
| a page of each host: kominick.com, needanod.com, detente.sh, strata.kominick.com, tidepools.earth | it answers anything but 200 | 3 |
| the sites' databases (WATCH-1) | one doesn't answer, takes no writes, or is missing | 3 |
| `kom-pg` (`spec/database.md`) | Fly calls it anything but ready | 5 |
| its primary | there isn't exactly one | 10 |
| its replica | postgres is down on a machine, the replica doesn't follow, or it is over 256 MB behind | 10 |
| its connections | over 80% of those that postgres takes are open | 5 |
| its work | over ten minutes, more than one connection was at work all the time | 5 |
| its transactions | one is open for over 5 minutes | 5 |
| its locks | 3 connections or more wait for one | 5 |
| its disk | it keeps over 7.5 GB, of the 10 GB it began with | 5 |
| the log's way into the backup | the last try failed, or nothing for two hours (a quiet hour has nothing to put there) | 5 |
| the last good backup | it is over 26 hours old, or there is none | 3 |
| memory of `kom-mono` | under 15% free, or over 40% of a minute spent waiting on it | 5 |
| errors of `kom-mono` | 5 answers or more of 500 or 504 in ten minutes | 2 |
| speed of `kom-mono` | 10 answers or more took over a second in ten minutes | 3 |
| cpu of `kom-mono` | Fly kept a machine from it for over 120 seconds of ten minutes | 5 |
| `kom-mono`'s machines | a check fails | 5 |
| the last release of `kom-mono` | it failed | 2 |
| versions on `kom-mono`'s machines | they differ, for longer than a deployment takes | 30 |
| what the watcher reads | it can't be read | 15 |

### WATCH-3
A problem begins once it had that many more bad minutes than good ones, so one that comes and goes counts
too. It is over after five good minutes in a row. When something can't be read, its problems neither
begin nor end.

### WATCH-4
An email tells of the problems that began and that are over, each once, with those that are still there.
It goes out at once, or ten minutes after the one before. There are at most 10 in 24 hours, the last of
which says so: nod sends up to 90 of the 100 that Resend's free plan has a day. One that can't be sent is
tried again each minute.

It comes from `ALERT_FROM` in `watch/fly.toml`, at `notifications.kominick.com`, which is for what the sites of
kominick.com send. nod has its own domain, and both count toward the 100. Resend limits the watcher's key to
the domain, so the address and the key's domain change together.

### WATCH-5
When a problem begins, the watcher first starts a Claude scheduled task through its API trigger, and
puts the session's link in the email. That is at most one session an hour and 5 in 24 hours, and none
when all that is wrong is that something can't be read. The session has no way into Fly. The watcher
gives it what it needs: the problems, the state of the database cluster, the sites' machines with their
checks and events, releases, backups, six hours of metrics, and what the sites' log says of slow requests, of
what was slow behind them (WATCH-11), and of trouble. Each part has a limit of its own, so none crowds out
another. The task's prompt is `watch/task.md`. The session gets that first and what the watcher gave as a
second message, once it ends its turn, so the prompt has it wait. It diagnoses and reports, and changes
nothing. `watch/runbook.md` has what is known about earlier outages.

### WATCH-6
A log has parts that strangers choose, and visitors' addresses. Of requests, only answers of 5xx and those
that took over a second are kept, with the host and the plain words of the path. Of other lines, only those
that tell of trouble, or of what was slow (WATCH-11), are. IP addresses, email addresses, and what looks like
a key are taken out of all of them. Fly gives only the last minutes of a log, so what is kept begins when the
watcher last started, and the evidence says from when on.

Lines that say the same are one, by machine: how many there were, the first time, and the last. Of slow
requests that is one for each host and kind of path, and of what was slow one for each cause. Those begin
again every hour and keep the slowest, with its milliseconds and when it was.

### WATCH-7
The watcher runs in sjc: the database and the sites' first machine are in iad. What it told is in a file on
its volume, so starting again tells nothing twice. It ends itself when a round hangs for ten minutes, and
Fly starts it again. `https://kom-watch.fly.dev/` says when it last looked and nothing else. A
workflow (`.github/workflows/watch-check.yml`) asks once a day and fails when that is more than ten minutes
ago, so GitHub mails when the watcher is gone.

### WATCH-8
Its token for Fly reads the organization and changes nothing. That includes what is in the managed
databases, which Fly lets such a token query, so it is as private as they are. It ends after two years, and
before that the watcher tells that it can't read Fly. The Resend key may only send, and the task's token may
only start that task. All of them, and the address that is emailed, are secrets of the app.

### WATCH-9
`bash bin/watch-setup.sh try` sends one alert the whole way, with a session and an email that say it is a
trial.

### WATCH-10
A merge to main that changes what runs on `kom-watch` deploys it, through
`.github/workflows/watch-deploy.yml`: its programs, `watch/fly.toml`, or how its image is built. Its tests run
first, and the workflow fails, which GitHub mails about, when the watcher doesn't look again afterwards.
Tests and texts alone deploy nothing. Fly's own integration deploys only `kom-mono`. The workflow's token is
for this one app and ends after two years. It can run commands on the watcher's machine, so it is as private
as the secrets there (WATCH-8): GitHub gives it only to runs on main, from the environment `kom-watch`.
`bash bin/watch-setup.sh github` makes it, and makes a new one. `bash bin/watch-setup.sh deploy` deploys by
hand.

### WATCH-11
mono's log says how long each request took and what was slow meanwhile, so that an alert about the speed of
`kom-mono` (WATCH-2) can be traced to its cause. Slow is what takes over a second.

- The line of a request has `ms`, from when mono has the request until its answer is ready. Sending the
  answer, Fly's proxy, and the visitor's connection aren't in it, while Fly's own measure has them. A slow one
  also has `slow`. One that ended after over a second without an answer, as when its visitor left, has a line
  too: `ended without an answer`, without a status.
- `slow call to NAME`: another service took long, or was given up. NAME is its host or what it is to us.
- `slow radar tile`: with how long each step of the slowest took, so that waiting for a turn, for another
  visitor's fetch, and for the source can be told apart.
- `stalled`: the program stood still, so that everything it served waited. It sleeps half a second at a time
  and says so when it wakes over half a second late.
- sqlx's own `slow statement` and `time to acquire exceeded slow threshold`, for a statement and for the wait
  for a connection of a pool. The span `site` says whose database it was, for all that a site logs.

Calls, tiles, and stalls can come by the hundred, so there is one line in ten seconds for each kind, with how
many there were and the slowest. None says what was asked for: no place, search, tile, token, or url.
