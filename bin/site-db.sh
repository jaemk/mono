#!/usr/bin/env bash
# Give a site its database (spec/database.md):
#   bash bin/site-db.sh NAME [CLUSTER]
#
# Creates the database NAME and a user of the same name on the managed postgres cluster, which is
# kom-pg unless CLUSTER is the id of another, such as a restored one (watch/runbook.md). It stages
# the connection string as kom-mono's secret NAME_DATABASE_URL, which the next deploy uses. What is
# there already is kept, so a run that stopped halfway can be repeated.
# The password goes from Fly into the secret, and is not printed or passed as an argument.

set -euo pipefail

APP=kom-mono
NAME="${1:-}"
CLUSTER="${2:-kyzl60x3ekl0pj9g}" # kom-pg

if ! [[ "$NAME" =~ ^[a-z][a-z0-9]{1,30}$ && "$CLUSTER" =~ ^[a-z0-9]{16}$ ]]; then
    echo "usage: $0 NAME [CLUSTER] (a name of lowercase letters and digits, a cluster's id)" >&2
    exit 2
fi
for tool in fly jq curl; do
    command -v "$tool" >/dev/null || { echo "missing $tool" >&2; exit 1; }
done

API="${FLY_API:-https://api.machines.dev}/v1/postgres/$CLUSTER"
TOKEN="$(fly auth token --quiet)"

ask() {
    # ask PATH: what Fly answers, with the token on standard input rather than among the arguments
    printf 'header = "Authorization: Bearer %s"\n' "$TOKEN" | curl -fsS -K - "$API/$1"
}

if ask databases | jq -e --arg name "$NAME" 'any(.data[]; .name == $name)' >/dev/null; then
    echo "==> the database $NAME exists"
else
    fly mpg databases create "$CLUSTER" --name "$NAME"
fi
if ask users | jq -e --arg name "$NAME" 'any(.data[]; .username == $name)' >/dev/null; then
    echo "==> the user $NAME exists"
else
    fly mpg users create "$CLUSTER" --username "$NAME" --role schema_admin
fi

# in a variable first: a password that could not be read must not empty the secret
PASS="$(ask "users/$NAME/credentials" | jq -er '.data.password | @uri')"
printf '%s_DATABASE_URL=postgres://%s:%s@direct.%s.flympg.net:5432/%s\n' \
    "${NAME^^}" "$NAME" "$PASS" "$CLUSTER" "$NAME" \
    | fly secrets import --stage -a "$APP"
unset PASS TOKEN
echo "==> the next deploy of $APP uses it as ${NAME^^}_DATABASE_URL"
