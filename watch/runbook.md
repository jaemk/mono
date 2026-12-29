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
- mono can't start without its databases, so a release that is deployed while they are away fails.

## Earlier outages

These were on `kom-db`, the cluster of three machines that the sites used until 2026-12-29 and that nobody
but its owner looked after.

- 2026-12-23, 27, and 28: the daily backup didn't fit in the 512 MB that the primary had then. The machine
  read its programs from disk over and over, which looks like a slow disk (waiting on io) and is not.
  Memory free fell under 11%, pressure rose over 40%, the kernel killed the backup ("Out of memory" in
  dmesg), and twice a replica took over. A release that was deployed meanwhile failed.
- After two of those the old primary could not join again, and the new one kept its log for it: 5.6 GB in a
  day.

## Commands

`fly mpg connect` and `fly mpg proxy` need Fly's tunnel, which some networks block. The others here don't.
`DATABASE` is a site's name.

Reading only:

    fly mpg status kyzl60x3ekl0pj9g
    fly mpg backup list kyzl60x3ekl0pj9g --all
    fly mpg queries active kyzl60x3ekl0pj9g --database DATABASE
    fly mpg queries slow kyzl60x3ekl0pj9g --database DATABASE
    fly checks list -a kom-mono
    fly logs -a kom-mono --no-tail
    fly releases -a kom-mono

Changing something, each of them the owner's decision:

- A release failed while the database was away: deploy it again once `/status/databases` is fine
  (`fly deploy -a kom-mono` from main).
- A machine of the sites is stuck: `fly machine restart ID -a kom-mono`. The other one serves meanwhile.
- Too many connections: find whose they are with `fly mpg queries active`, and restart the machine that holds
  them.
- The cluster itself is in trouble: https://status.fly.io first, then Fly's support in the dashboard. Nobody
  else can restart it or switch its primary.
- Data is lost or wrong: `fly mpg restore kyzl60x3ekl0pj9g --pitr-time TIME --name NAME` makes a second
  cluster as it was then, which costs as much as the first. The first one stays as it is. Copy what is
  missing out of it, or lead a site there with its `<NAME>_DATABASE_URL`, then destroy it.
