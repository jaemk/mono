# Database

The sites that keep something share one postgres cluster, `kom-pg` (`kyzl60x3ekl0pj9g`), which Fly
manages: postgres 18 on the Basic plan in iad, a primary and a replica. Each site has its own database
and user. It takes over from the Fly app `kom-db`, which stays, read only, as the way back.

## Connections

### DB-4
A site has one setting, the secret `<NAME>_DATABASE_URL`, for its pool and for its migrations
(`migrations/<name>`). `bin/site-db.sh NAME` creates the database and the user, and stages the secret.
Every user can read and write every database, as Fly has no narrower role. The user tells who is
connected and keeps nobody out.

### DB-5
The sites use the cluster's direct address and not its pooler: advisory locks, `LISTEN`, and statement
timeouts belong to a session. Postgres takes 112 connections and needs about 20 itself; a machine's
pools and dedicated connections are at most 36. A pool replaces a connection after 10 minutes and
closes one that nothing used for 5, before Fly's proxy does. It asks a connection whether it still works as
it comes back and before using one that lay unused for over 5 seconds, and not before every statement: each
question is a round trip, which takes 60 ms from sjc.

### DB-7
The program starts without its databases (`crates/mono/src/startup.rs`). For each site, all at the same
time, it asks the database whether it takes writes, applies the site's migrations (only with `MIGRATE=true`,
which the image sets), begins the site's background work, and opens the site. It listens once that is done,
or after ten seconds when a database is away, and two minutes at most.

Sites with something to migrate take turns. One without, which is all of them unless a release brings a
migration, only asks and waits for no other. Fly stops the machine in sjc when it is idle and starts it for
a request, and gives up on it after about nine seconds. Each question to the database in iad takes long from
there: when every site took its turn at each start, that was 14 seconds.

A release applies its migrations before it replaces a machine: `release_command` in `fly.toml` runs
`mono migrate` in a machine of its own in iad, which does the same as a start up to there and ends. The
machines then have nothing left to apply. What runs meanwhile is the old release, so a migration has to work
with that too. When the command fails, nothing is replaced. A site whose database is away then gets its
migrations from the first machine that starts once it is back.

A site that isn't open answers 503 with `Retry-After`: a page that says "Back soon" and loads itself again,
or JSON with `code` and `message` for what doesn't ask for html. threeway, tidepool, herring, and drift still give their
files, and answer so only where they need the database. The program tries again every five seconds, and opens
the site when it works. Sites without a database don't notice.

A database that answers but turns the site down (its user, password, or name is wrong), or a migration that
fails, three times in a row, is no passing trouble. The program ends then, so a release that breaks a site
fails and the old one stays. threeway, tidepool, herring, drift, and plume are never needed: they stay shut,
and are tried again every minute.

## Backups

### DB-6
Fly backs `kom-pg` up by itself, archives its log as it goes, and keeps both for 10 days. `fly mpg restore`
makes a new cluster from a backup or as of a moment. That was tried on 2026-12-29 and had every row
(`watch/runbook.md`, which has the steps). The watcher tells when the last
good backup is over 26 hours old and when the log isn't archived (`spec/watch.md`, WATCH-2).

### DB-1, DB-2, DB-3
Removed: they were about the backups of `kom-db` and the workflow that looked for them.
