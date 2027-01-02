# Runbook

What is known about how the sites and their database fail, for whoever looks into an alert (`spec/watch.md`).

## How it fits together

- `kom-mono` is one program that serves every site, on a machine in iad and one in sjc. The one in sjc
  stops when nobody uses it, which is normal. Fly deploys each push to main.
- `kom-pg` (`kyzl60x3ekl0pj9g`) is a postgres 18 cluster that Fly manages, in iad: a primary and a replica
  with 1 GB each. Each site has its own database there. Fly makes the replica the primary when the primary
  is gone, updates it, and backs it up. Its machines, their logs, and their memory can't be seen.
- Fly works on it on Sundays from 1:00 to 4:00 New York time. A few seconds without a database then are
  normal.
- Postgres takes 112 connections and needs about 20 itself. The sites' machines open at most 34 each.
- mono starts without its databases (`spec/database.md`, DB-7). A site whose database is away at that time
  answers 503 and says that it is back soon, `/status/databases` has it as `false`, and it opens by itself
  within seconds of the database's return. So a release that is deployed while the databases are away goes
  through, and applies its migrations once they are back. A site that was open when its database went away
  answers 500 where it needs it, and also recovers by itself.
- A release fails when a migration fails or a database turns the site down (its user, its password, or its
  name is wrong). Fly runs `mono migrate` first, in a machine that is gone afterwards, so nothing is replaced
  then. The log says `can't migrate:`, or `can't start:` for a machine, with the site and the reason. For
  threeway, tidepool, herring, drift, and plume that doesn't count: they stay as if their database was away,
  and the log says `can't open:`.

## Earlier outages

These were on `kom-db`, the cluster of three machines that the sites used until 2026-12-29 and that nobody
but its owner looked after.

- 2026-12-23, 27, and 28: the daily backup didn't fit in the 512 MB that the primary had then. The machine
  read its programs from disk over and over, which looks like a slow disk (waiting on io) and is not.
  Memory free fell under 11%, pressure rose over 40%, the kernel killed the backup ("Out of memory" in
  dmesg), and twice a replica took over. A release that was deployed meanwhile failed, as mono didn't start
  without its databases then.
- After two of those the old primary could not join again, and the new one kept its log for it: 5.6 GB in a
  day.

This one was on `kom-mono`, and its cause is not proven:

- 2026-12-31, about 03:55 to 04:05 UTC: 27 of 745 requests took over a second, all of them in iad, and then
  it was fast again. Fly didn't hold back the cpu, 68% of memory was free, nothing waited for a lock, the
  replica followed, and nothing was answered 500 or 504. One statement of spot's
  (`update spot.users set last_poll`) took over a second at 04:03:52, but the connections at work were 0.01 on
  average, about 6 seconds in all. Which requests were slow isn't known, as the log didn't say then how long
  they took. It does now, as below, so the next one like it can be told.

## When it is slow

What was measured on 2026-12-29, to compare with:

- A page that asks its database took 8 ms longer than one that doesn't on the machine in iad, and 160 ms
  longer on the one in sjc, which is about 60 ms away from the database and asks it more than once.
- Small lookups take 0.2 ms in `kom-pg`. Heavy ones take up to twice as long as they did in `kom-db`.
- `kom-pg` is at work for 1% of the time. The most in ten minutes was 7%.
- A machine takes 2 to 3 seconds to start, in sjc too. A request that is sent to it meanwhile waits for that
  long. When it takes over about nine, Fly's proxy gives up and logs `failed to connect to machine`.

Where to look:

- A statement that takes over a second is in mono's log as `slow statement`, with how it begins. komino's
  cleanup of quiet players took 2.4 seconds once, just after a release, and nobody waits for it.
- A machine of the sites gets 6% of a cpu, and saves up what it doesn't use for bursts. After a release it has
  little saved. When that is gone Fly holds it back, and everything it serves is slow.
- Many connections that wait for a lock, or a transaction that stays open: something holds rows that others
  need. `fly mpg queries active` has what it runs.

### What the log says of it

mono logs what takes over a second (`spec/watch.md`, WATCH-11). A session gets it under "Requests that took
over a second" and "What was slow behind them", a line for each kind and hour with the first time, the last,
and the slowest. In `fly logs` it is every line with `"slow":true`, and those of sqlx. Compare the times: first
which requests were slow, then what else was at that time.

- Look for `stalled: ` first, with how long. The program stood still, so everything under way took that much
  longer, and other lines from that time tell of the same thing. Requests of sites that have nothing in common
  are slow together. Either Fly didn't run the machine (compare "seconds of ten minutes that Fly kept a machine
  from its cpu") or some work of ours held the only thread. The log doesn't say which.
- The radar: the slow requests are `/outside/radar/*`, and there is `slow radar tile: ` with the steps of the
  slowest one.
  - `first try` of 2000 ms, then `second try after a timeout`: its source was slow or lost the first request.
    `slow call to iem.weather.im` comes with it, and counts each try.
  - `second try after an error`: its source couldn't make the tile at first, which it does for a few in a hundred
    (`spec/outside.md`, OUT-12).
  - `waiting for a turn`: only 8 tiles are fetched at a time for everybody, and these waited for others. When
    the source is slow too, that is why.
  - `waiting for another visitor's fetch`: someone else had asked for the same tile, or rarely for one that
    shares its lock.
  - `repainting`: our own work on the picture.
- A database:
  - `sqlx::query of SITE: slow statement: execution time exceeded alert threshold: ` and how the statement
    begins.
  - `sqlx::pool::acquire of SITE: acquired connection, but time to acquire exceeded slow threshold`: the wait
    for a connection, as all of the pool's were taken or a new one took long to open. The log doesn't say which.
  - Of several sites at once, it is the database or the way to it. Of one site, it is what that site does.
- Another service: `slow call to NAME: `. NAME is a host (`api.weather.gov` and others for the weather, the
  pools, and the stream), or `GitHub`, `GitHub for a sign in` (threeway's, three calls together), `Spotify`,
  `the email service`, `a push service`, or `paste's storage`.
  - `api.weather.gov` is often slow in the first minutes after the hour and the half hour. The weather page then
    shows an old answer if it has one (`spec/outside.md`, OUT-9), so the slow requests are for spots that nobody
    asked for since mono started, or not for hours. A release empties all of it.
- None of mono's: "answers that took over a second in ten minutes" has clearly more than there are slow requests
  in the log for that time and region. mono had its answer ready in time, and what took long was sending it,
  Fly's proxy (which also waits for a machine that starts), or the visitor's connection. The log doesn't say
  which.
- A slow request and nothing slow behind it: the handler's own work, a visitor who sent something large slowly,
  or a call that isn't timed: detente's previews of what is written, the end of a job's log, and signing out of
  detente or strata.

`and no answer` is a request that ended first, mostly as its visitor left. A slow statement or call without a
slow request at the time is work in the background, for which nobody waits.

## Commands

`fly mpg connect` and `fly mpg proxy` need Fly's tunnel, which some networks block. The others here don't.
`DATABASE` is a site's name.

Reading only, and not with `--json` for the first, which prints the password of an administrator:

    fly mpg status kyzl60x3ekl0pj9g
    fly mpg backup list kyzl60x3ekl0pj9g --all
    fly mpg queries active kyzl60x3ekl0pj9g --database DATABASE
    fly mpg queries slow kyzl60x3ekl0pj9g --range 7d
    fly checks list -a kom-mono
    fly logs -a kom-mono --no-tail
    fly releases -a kom-mono

Changing something, each of them the owner's decision:

- A release failed for a reason that is gone: deploy it again (`fly deploy -a kom-mono` from main).
- A machine of the sites is stuck: `fly machine restart ID -a kom-mono`. The other one serves meanwhile.
- Too many connections: find whose they are with `fly mpg queries active`, and restart the machine that holds
  them.
- The cluster itself is in trouble: https://status.fly.io first, then Fly's support in the dashboard. Nobody
  else can restart it or switch its primary.
- Data is lost or wrong: restore it, as below.

## Restoring

A restore makes a second cluster, as the first one was at a moment of the last 10 days. The first one stays
as it is. It was tried on 2026-12-29: the second one was ready within two and a half minutes, and had every
row of all six databases as of the moment that was asked for.

    fly mpg restore kyzl60x3ekl0pj9g --pitr-time 2026-12-29T07:03:32Z --name kom-pg-restored
    fly mpg list --org personal

- The last minute or two can't be asked for yet ("within the recovery window"). Try again a little later.
- The second one costs as much as the first for as long as it is there.
- Its users have other passwords. `bash bin/site-db.sh NAME CLUSTER` stages the right one.
- Sequences are up to 32 ahead, so some ids are skipped. None is given twice.

When some rows are missing, copy them out of the second cluster (`fly mpg connect CLUSTER`), then destroy it
with `fly mpg destroy CLUSTER`. Look at the id twice: that can't be undone.

When a site should go on with the second cluster:

    bash bin/site-db.sh NAME CLUSTER
    fly secrets deploy -a kom-mono

What the site wrote after that moment is only in the first one. When all of them move, the id also changes in
`bin/site-db.sh`, `watch/checks.mjs` (with the name of its metrics), `Makefile`, and here.
