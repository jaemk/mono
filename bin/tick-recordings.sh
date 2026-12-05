#!/usr/bin/env bash
# bin/tick-recordings.sh
#
# Allow, revoke, or list recording uploads for tick accounts (TACCT-23),
# straight in the tick database. Run by hand: it asks for the database
# password unless TICK_DB_PASS holds it.
#
# Usage:
#   bin/tick-recordings.sh allow <username>
#   bin/tick-recordings.sh revoke <username>
#   bin/tick-recordings.sh list
#
# Production: in another terminal, open a proxy to the database first:
#   fly proxy 15432:5432 -a kom-db
# The defaults then reach it: 127.0.0.1:15432, database tick, user tick.
# Override with TICK_DB_HOST, TICK_DB_PORT, TICK_DB_NAME, and TICK_DB_USER
# (e.g. TICK_DB_USER=postgres to use the admin password).

set -euo pipefail

usage() {
    echo "usage: $0 allow <username> | revoke <username> | list" >&2
    exit 2
}

cmd="${1:-}"
case "${cmd}" in
    allow | revoke) [ $# -eq 2 ] || usage ;;
    list) [ $# -eq 1 ] || usage ;;
    *) usage ;;
esac

host="${TICK_DB_HOST:-127.0.0.1}"
port="${TICK_DB_PORT:-15432}"
db="${TICK_DB_NAME:-tick}"
user="${TICK_DB_USER:-tick}"

if ! command -v psql >/dev/null 2>&1; then
    echo "ERROR: psql is not installed" >&2
    exit 1
fi

if [ -z "${TICK_DB_PASS:-}" ]; then
    read -rsp "password for ${user}@${host}:${port}/${db}: " TICK_DB_PASS
    echo >&2
fi
export PGPASSWORD="${TICK_DB_PASS}"

psql_tick() {
    psql -X -q -v ON_ERROR_STOP=1 -h "${host}" -p "${port}" -U "${user}" -d "${db}" "$@"
}

if [ "${cmd}" = "list" ]; then
    psql_tick -c "SELECT a.username,
                         (SELECT count(*) FROM recordings r WHERE r.account_id = a.id) AS recordings
                  FROM accounts a WHERE a.recordings ORDER BY a.username"
    exit 0
fi

value=false
[ "${cmd}" = "allow" ] && value=true
# the username goes in as a quoted psql variable, never spliced into the sql
updated="$(psql_tick -tA -v username="$2" -v value="${value}" <<'SQL'
UPDATE accounts SET recordings = :value
WHERE username = lower(trim(:'username'))
RETURNING username;
SQL
)"

if [ -z "${updated}" ]; then
    echo "no tick account named '$2'" >&2
    exit 1
fi
if [ "${value}" = "true" ]; then
    echo "recording uploads allowed for ${updated}"
else
    echo "recording uploads revoked for ${updated}"
fi
