#!/usr/bin/env bash
# Set up https://kominick.com/plume, the pen pals (spec/plume.md). In order:
#   1. bash bin/plume-setup.sh db       # its database; restarts nothing
#   2. deploy the code, which creates the tables
#   3. bash bin/plume-admin.sh invite   # a link that makes the first account
#   4. bash bin/plume-setup.sh email    # if it is to send email; restarts kom-mono
#
# Also:
#   bash bin/plume-setup.sh off         # take the pages away; what is in the database is kept
#
# `db` creates the database `plume` and its user (bin/site-db.sh).
#
# `email` takes, from the environment or prompted for (the key hidden):
#   PLUME_RESEND_API_KEY   https://resend.com/api-keys, one that may only send, for the domain of
#                          PLUME_EMAIL_FROM
#   PLUME_EMAIL_FROM       like: Plume <plume@mail.example.com>
#   PLUME_OPERATOR_EMAIL   who is told that there is a report
# Secrets are never printed or passed as arguments.

set -euo pipefail

APP=kom-mono
MODE="${1:-}"

case "$MODE" in
    db | email | off) ;;
    *) echo "usage: $0 db|email|off" >&2; exit 2 ;;
esac

for tool in fly jq; do
    command -v "$tool" >/dev/null || { echo "missing $tool" >&2; exit 1; }
done

sure() {
    local answer
    read -r -p "$1 [y/N] " answer
    [ "$answer" = "y" ] || { echo "nothing changed"; exit 1; }
}

if [ "$MODE" = "off" ]; then
    sure "Take plume's pages away from $APP and restart it, which serves every site?"
    exec fly secrets unset PLUME_ENABLED -a "$APP"
fi

if [ "$MODE" = "db" ]; then
    # Only names and digests are listed.
    SECRETS="$(fly secrets list -a "$APP" --json | jq -r '.[].name')"
    if grep -qx PLUME_DATABASE_URL <<<"$SECRETS"; then
        echo "==> $APP has a database for plume already"
    else
        sure "Create the database and user 'plume', and set the secrets on $APP?"
        bash "$(dirname "$0")/site-db.sh" plume
    fi
    fly secrets set --stage -a "$APP" PLUME_ENABLED=true
    echo "==> the next deploy uses them. If the code is live already: fly secrets deploy -a $APP"
    exit 0
fi

ask() {
    # ask NAME PROMPT PATTERN [hidden]: $NAME from the environment, else read
    local name="$1" prompt="$2" pattern="$3" hidden="${4:-}" value="${!1:-}"
    if [ -z "$value" ]; then
        if [ -n "$hidden" ]; then
            read -r -s -p "$prompt: " value
            echo
        else
            read -r -p "$prompt: " value
        fi
    fi
    if ! [[ "$value" =~ ^$pattern$ ]]; then
        echo "$name does not look right" >&2
        exit 1
    fi
    printf -v "$name" '%s' "$value"
}

ADDRESS='[^@<>[:space:]]+@[^@<>[:space:]]+\.[a-z]+'
ask PLUME_RESEND_API_KEY "Resend API key" 're_[A-Za-z0-9_]+' hidden
ask PLUME_EMAIL_FROM "From, like Plume <plume@mail.example.com>" "[^<>]+ <$ADDRESS>"
ask PLUME_OPERATOR_EMAIL "Who is told that there is a report" "$ADDRESS"

sure "Set the three secrets on $APP and restart it, which serves every site?"
printf '%s=%s\n' \
    PLUME_RESEND_API_KEY "$PLUME_RESEND_API_KEY" \
    PLUME_EMAIL_FROM "$PLUME_EMAIL_FROM" \
    PLUME_OPERATOR_EMAIL "$PLUME_OPERATOR_EMAIL" \
    | fly secrets import -a "$APP"
unset PLUME_RESEND_API_KEY
echo "==> once it has restarted, the account page of plume offers email"
