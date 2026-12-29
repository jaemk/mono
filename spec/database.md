# Database

The sites that keep something share one postgres cluster, the Fly app `kom-db`, each with its own
database and user. Fly calls it unmanaged: its machines and backups are ours to look after.

## Backups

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
