# Database

The sites that keep something share one postgres cluster, `kom-pg` (`kyzl60x3ekl0pj9g`), which Fly
manages: postgres 18 on the Basic plan in iad, a primary and a replica. Each site has its own database
and user. It takes over from the Fly app `kom-db`, which stays, read only, as the way back.

## Connections

### DB-4
A site has one setting, the secret `<NAME>_DATABASE_URL`, for its pool and for its migrations
(`bin/start.sh`). `bin/site-db.sh NAME` creates the database and the user, and stages the secret.
Every user can read and write every database, as Fly has no narrower role. The user tells who is
connected and keeps nobody out.

### DB-5
The sites use the cluster's direct address and not its pooler: advisory locks, `LISTEN`, and statement
timeouts belong to a session. Postgres takes 112 connections and needs about 20 itself; a machine's
pools and dedicated connections are at most 34. A pool replaces a connection after 10 minutes and
closes one that nothing used for 5, before Fly's proxy does.

## Backups

### DB-6
Fly backs `kom-pg` up by itself, archives its log as it goes, and keeps both for 10 days. `fly mpg restore`
makes a new cluster from a backup or as of a moment (`watch/runbook.md`). The watcher tells when the last
good backup is over 26 hours old and when the log isn't archived (`spec/watch.md`, WATCH-2).

## Backups of `kom-db`

### DB-1
The primary makes a full backup every 24 hours and archives its log as it goes, into a bucket. That is
Fly's `postgres-flex` image at work; a backup that fails is tried again for a while, then the next day.
It needs about 200 MB of memory beside postgres, so a machine has 1 GB.

### DB-2
A workflow asks once a day when the last good backup started, and fails when that is more than 26 hours
ago, when there is none, or when it can't tell after three tries. GitHub mails about it.
`gh workflow run backup-check.yml -f hours=0` fails on purpose, to try the mail.

### DB-3
The workflow's token (`KOM_DB_BACKUP_TOKEN`, made by `bin/backup-check-setup.sh`) may run one command on
the machines, the one that lists the backups, and read the app's machines and settings. The workflow's
log is public: it says how old the last good backup is and how many failed since, and nothing else that
Fly answered.
