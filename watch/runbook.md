# Runbook

What is known about how the sites and their database fail, for whoever looks into an alert (`spec/watch.md`).

## How it fits together

- `kom-mono` is one program that serves every site, on a machine in ewr and one in lax. The one in lax
  stops when nobody uses it, which is normal. Fly deploys each push to main.
- `kom-db` is a postgres cluster that Fly calls unmanaged, three machines in ewr with 1 GB each: a primary
  and two replicas. Each site has its own database there. The machines run `repmgrd`, which makes a replica
  the primary when the primary is gone, and `haproxy`, which leads connections to the primary.
- For that, more than half of the registered machines have to be there: 2 of 3. A stopped machine still
  counts as registered.
- When a former primary can't join again it is a zombie: its databases only read, and it makes the
  other machines start `haproxy` again every five minutes, which refuses connections for about a second.
- The primary makes a full backup once a day and needs about 200 MB for it. A primary whose backup is
  overdue starts one as soon as it boots.

## Earlier outages

- 2026-12-23, 27, and 28: the daily backup didn't fit in the 512 MB that the primary had then. The machine
  read its programs from disk over and over, which looks like a slow disk (waiting on io) and is not.
  Memory free fell under 11%, pressure rose over 40%, the kernel killed the backup ("Out of memory" in
  dmesg), and twice a replica took over. A release that was deployed meanwhile failed, as mono can't start
  without its databases. The machines have 1 GB since 2026-12-29.
- After two of those the old primary was a zombie, and the new one kept its log for it: 5.6 GB in a day.

## Commands

`fly ssh console` and `fly postgres failover` need Fly's tunnel, which some networks block. `fly machine exec`
doesn't. `ID` is a machine's id.

Reading only:

    fly checks list -a kom-db
    fly machine exec ID "dmesg" -a kom-db
    fly machine exec ID "flexctl backup list" -a kom-db
    fly machine exec ID "repmgr -f /data/repmgr.conf cluster show" -a kom-db
    fly logs -a kom-db --no-tail
    fly releases -a kom-mono

Changing something, each of them the owner's decision:

- A release failed while the database was away: deploy it again once `/status/databases` is fine
  (`fly deploy -a kom-mono` from main).
- A replica is stuck: `fly machine restart ID -a kom-db`. Never the only replica: the primary would be
  alone, which is less than half, and would stop taking writes. Clone one first
  (`fly machine clone ID -a kom-db`).
- Switch the primary by hand, about ten seconds without a database: check that the replica is 0 seconds
  behind, stop the primary (`fly machine stop ID --signal SIGINT --timeout 60s --wait-timeout 60s -a kom-db`),
  on the replica `repmgr -f /data/repmgr.conf standby promote --siblings-follow`, then start the old one.
- Give a machine more memory: `fly machine update ID --vm-memory 1024 -a kom-db`. It restarts, and costs more.
- Get rid of a zombie: compare its data with the primary's first, and have two good machines. Then destroy
  the machine, check with `cluster show` that it is no longer registered, and destroy its volume.
- Make a backup now: `fly postgres backup create -a kom-db`. It can report a deadline although it goes on, so
  look at the list.
