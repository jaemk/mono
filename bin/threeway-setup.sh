#!/usr/bin/env bash
# Set up https://kominick.com/threeway/, which keeps its puzzles and players in a database
# (spec/threeway.md). In order:
#   1. bash bin/threeway-setup.sh db        # its database and write token; restarts nothing
#   2. deploy the code, which creates the tables and adds the first puzzles
#   3. register the GitHub OAuth app (below)
#   4. bash bin/threeway-setup.sh sign-in   # check the app with GitHub, set its secrets on
#                                           # kom-mono, which restarts it with sign in on
#
# Also:
#   bash bin/threeway-setup.sh check     # only check the app
#   bash bin/threeway-setup.sh off       # stop offering sign in; what players have is kept
#
# `db` creates the database `threeway` and its user on kom-db, and generates the token that
# adding puzzles takes. The token is also written to ~/.config/threeway/token, readable by you
# only, for refill.mjs in threeway's own repository. Running it again keeps the database and
# replaces the token.
#
# Register the OAuth app at https://github.com/settings/applications/new with:
#   Homepage URL                 https://kominick.com/threeway/
#   Authorization callback URL   https://kominick.com/threeway/callback
# Then generate a client secret. The site asks for no scopes: it reads the player's public
# login and id, and keeps no token.
#
# Inputs for sign-in and check, from the environment or prompted for (the secret hidden):
#   THREEWAY_GITHUB_CLIENT_ID, THREEWAY_GITHUB_CLIENT_SECRET
# Secrets are never printed or passed as arguments.

set -euo pipefail

APP=kom-mono
DB_APP=kom-db
TOKEN_FILE="$HOME/.config/threeway/token"
MODE="${1:-}"

case "$MODE" in
    db | sign-in | check | off) ;;
    *) echo "usage: $0 db|sign-in|check|off" >&2; exit 2 ;;
esac

need() {
    for tool in "$@"; do
        command -v "$tool" >/dev/null || { echo "missing $tool" >&2; exit 1; }
    done
}

sure() {
    local answer
    read -r -p "$1 [y/N] " answer
    [ "$answer" = "y" ] || { echo "nothing changed"; exit 1; }
}

if [ "$MODE" = "off" ]; then
    need fly
    exec fly secrets unset THREEWAY_GITHUB_CLIENT_ID THREEWAY_GITHUB_CLIENT_SECRET -a "$APP"
fi

if [ "$MODE" = "db" ]; then
    need fly jq openssl
    # Only names and digests are listed.
    SECRETS="$(fly secrets list -a "$APP" --json | jq -r '.[].name')"
    if grep -qx THREEWAY_DATABASE_URL <<<"$SECRETS"; then
        echo "==> $APP has a database for threeway already"
        sure "Replace the write token on $APP and in $TOKEN_FILE?"
    else
        sure "Create the database and user 'threeway' on $DB_APP, and set the secrets on $APP?"
        fly postgres attach "$DB_APP" -a "$APP" --superuser=false \
            --database-name threeway --database-user threeway \
            --variable-name THREEWAY_DATABASE_URL --yes
    fi

    TOKEN="$(openssl rand -hex 32)"
    printf '%s=%s\n' THREEWAY_ENABLED true THREEWAY_WRITE_TOKEN "$TOKEN" \
        | fly secrets import --stage -a "$APP"
    (umask 077 && mkdir -p "$(dirname "$TOKEN_FILE")" && printf '%s\n' "$TOKEN" >"$TOKEN_FILE")
    chmod 600 "$TOKEN_FILE"
    unset TOKEN
    echo "==> the next deploy uses them. If the code is live already: fly secrets deploy -a $APP"
    exit 0
fi

need curl
[ "$MODE" = "check" ] || need fly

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

ask THREEWAY_GITHUB_CLIENT_ID "OAuth app's client ID" '[A-Za-z0-9.]{12,}'
ask THREEWAY_GITHUB_CLIENT_SECRET "OAuth app's client secret" '[A-Za-z0-9_]{20,}' hidden

# Asked about a token that is not one, GitHub says 401 to a wrong id or secret,
# and 404 or 422 to the right ones.
echo "==> checking the client id and secret with GitHub"
CODE="$(printf 'user = "%s:%s"\n' "$THREEWAY_GITHUB_CLIENT_ID" "$THREEWAY_GITHUB_CLIENT_SECRET" \
    | curl -sS -K - -o /dev/null -w '%{http_code}' -X POST \
        -H 'accept: application/vnd.github+json' -d '{"access_token":"none"}' \
        "${THREEWAY_GITHUB_API:-https://api.github.com}/applications/$THREEWAY_GITHUB_CLIENT_ID/token")"
case "$CODE" in
    404 | 422) echo "==> they are right" ;;
    401) echo "GitHub refused the client id and secret" >&2; exit 1 ;;
    *) echo "GitHub answered $CODE; try again" >&2; exit 1 ;;
esac
[ "$MODE" = "sign-in" ] || exit 0

sure "Set the two secrets on $APP and restart it, which serves every site?"
printf '%s=%s\n' \
    THREEWAY_GITHUB_CLIENT_ID "$THREEWAY_GITHUB_CLIENT_ID" \
    THREEWAY_GITHUB_CLIENT_SECRET "$THREEWAY_GITHUB_CLIENT_SECRET" \
    | fly secrets import -a "$APP"
unset THREEWAY_GITHUB_CLIENT_SECRET
echo "==> once it has restarted, https://kominick.com/threeway/ offers signing in"
