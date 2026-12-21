#!/usr/bin/env bash
# Turn on https://detente.kominick.com (spec/detente-web.md):
#   1. check the GitHub App's client id and secret with GitHub
#   2. set the secrets on kom-mono, which restarts it with the site on
#   3. add the certificate for the host, and show the DNS records it needs
#
# Usage:
#   bash bin/detente-setup.sh          # everything; asks before changing anything
#   bash bin/detente-setup.sh check    # only check the inputs
#   bash bin/detente-setup.sh off      # stop serving the site
#
# First deploy the code, and register a GitHub App at
# https://github.com/settings/apps/new with:
#   Homepage URL    https://detente.kominick.com
#   Callback URL    https://detente.kominick.com/callback
#   Expire user authorization tokens: on    Webhook active: off
#   Repository permissions: Pull requests read and write; read-only Checks,
#     Commit statuses, Contents (Metadata is added by GitHub)
#   Where can it be installed: only on this account
# Then generate a client secret, and install the app on the repositories to review.
#
# Inputs, from the environment or prompted for (the secret hidden):
#   DETENTE_GITHUB_CLIENT_ID, DETENTE_GITHUB_CLIENT_SECRET
#   DETENTE_GITHUB_APP_SLUG   the app's name in its URL, github.com/apps/<slug>
#   DETENTE_ALLOWED_USERS     GitHub logins that may sign in, comma separated;
#                             empty for anyone with a GitHub account
# The session key is generated, so running this again signs everyone out. Values
# are never printed, passed as arguments, or written to disk.

set -euo pipefail

APP=kom-mono
HOST=detente.kominick.com
MODE="${1:-all}"

case "$MODE" in
    all | check | off) ;;
    *) echo "usage: $0 [check|off]" >&2; exit 2 ;;
esac

need() {
    for tool in "$@"; do
        command -v "$tool" >/dev/null || { echo "missing $tool" >&2; exit 1; }
    done
}

if [ "$MODE" = "off" ]; then
    need fly
    exec fly secrets unset DETENTE_ENABLED -a "$APP"
fi

need curl openssl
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

ask DETENTE_GITHUB_CLIENT_ID "Client ID (not the App ID)" '[A-Za-z0-9.]{12,}'
ask DETENTE_GITHUB_CLIENT_SECRET "Client secret" '[A-Za-z0-9_]{20,}' hidden
ask DETENTE_GITHUB_APP_SLUG "App slug (github.com/apps/<slug>)" '[a-z0-9-]+'
ask DETENTE_ALLOWED_USERS "GitHub logins that may sign in (empty for anyone)" '([A-Za-z0-9-]+(,[A-Za-z0-9-]+)*)?'

# Asked about a token that is not one, GitHub says 401 to a wrong id or secret,
# and 404 or 422 to the right ones.
echo "==> checking the client id and secret with GitHub"
CODE="$(printf 'user = "%s:%s"\n' "$DETENTE_GITHUB_CLIENT_ID" "$DETENTE_GITHUB_CLIENT_SECRET" \
    | curl -sS -K - -o /dev/null -w '%{http_code}' -X POST \
        -H 'accept: application/vnd.github+json' -d '{"access_token":"none"}' \
        "${DETENTE_GITHUB_API:-https://api.github.com}/applications/$DETENTE_GITHUB_CLIENT_ID/token")"
case "$CODE" in
    404 | 422) echo "==> they are right" ;;
    401) echo "GitHub refused the client id and secret" >&2; exit 1 ;;
    *) echo "GitHub answered $CODE; try again" >&2; exit 1 ;;
esac

if [ "$MODE" = "check" ]; then
    exit 0
fi

read -r -p "Set the secrets on $APP and restart it, which serves every site? [y/N] " SURE
[ "$SURE" = "y" ] || { echo "nothing changed"; exit 1; }

SESSION_KEY="$(openssl rand -hex 32)"
echo "==> setting the secrets on $APP"
printf '%s=%s\n' \
    DETENTE_ENABLED true \
    DETENTE_GITHUB_CLIENT_ID "$DETENTE_GITHUB_CLIENT_ID" \
    DETENTE_GITHUB_CLIENT_SECRET "$DETENTE_GITHUB_CLIENT_SECRET" \
    DETENTE_GITHUB_APP_SLUG "$DETENTE_GITHUB_APP_SLUG" \
    DETENTE_SESSION_KEY "$SESSION_KEY" \
    | fly secrets import -a "$APP"
if [ -n "$DETENTE_ALLOWED_USERS" ]; then
    printf 'DETENTE_ALLOWED_USERS=%s\n' "$DETENTE_ALLOWED_USERS" | fly secrets import -a "$APP"
else
    fly secrets unset DETENTE_ALLOWED_USERS -a "$APP" || echo "(no list of logins was set)"
fi
unset SESSION_KEY DETENTE_GITHUB_CLIENT_SECRET

echo "==> adding the certificate for $HOST"
fly certs add "$HOST" -a "$APP" || echo "(not added; it may be there already)"
fly certs setup "$HOST" -a "$APP" || true
echo "==> add the DNS records above, or a CNAME from $HOST to $APP.fly.dev."
echo "    Once 'fly certs check $HOST -a $APP' passes, open https://$HOST"
