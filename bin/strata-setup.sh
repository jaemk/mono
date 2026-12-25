#!/usr/bin/env bash
# Turn on https://strata.kominick.com, where people sign in with GitHub to draw their own repos
# (spec/strata.md). In order:
#   1. bash bin/strata-setup.sh cert   # add the host's certificate, show its DNS records
#   2. add those records, and run `cert` again until it says the host is ready
#   3. deploy the code, and register the GitHub App (below)
#   4. bash bin/strata-setup.sh on     # check the app with GitHub, set the secrets on
#                                      # kom-mono, which restarts it with the site on
# `on` changes nothing until the host is ready, as kominick.com/strata/ then redirects to it.
#
# Also:
#   bash bin/strata-setup.sh check    # only check the host and the app
#   bash bin/strata-setup.sh off      # back to the examples at kominick.com/strata/
#   bash bin/strata-setup.sh wider    # offer "sign in with OAuth" (below)
#   bash bin/strata-setup.sh narrow   # stop offering it
#
# Register the GitHub App at https://github.com/settings/apps/new with:
#   Homepage URL    https://strata.kominick.com
#   Callback URL    https://strata.kominick.com/callback
#   Expire user authorization tokens: on
#   Setup URL       https://strata.kominick.com/    Redirect on update: on
#   Webhook active: off
#   Repository permissions: read-only Contents (Metadata is added by GitHub)
#   Where can it be installed: any account, for others to use the site
# Then generate a client secret, and install the app on the repositories to draw.
#
# Wider access (optional, STRATA-8): the GitHub App reads only the repositories it is
# installed on. `wider` adds a second sign in through an OAuth app, which reaches every
# repository the user can. GitHub's only scope for private ones, `repo`, writes too, and
# the page says so. Register one at https://github.com/settings/applications/new with the
# same homepage and callback URLs, generate a client secret, and run
# `bash bin/strata-setup.sh wider`:
#   STRATA_OAUTH_CLIENT_ID, STRATA_OAUTH_CLIENT_SECRET
# It keeps the session key, so nobody is signed out.
#
# Inputs, from the environment or prompted for (the secret hidden):
#   STRATA_GITHUB_CLIENT_ID, STRATA_GITHUB_CLIENT_SECRET
#   STRATA_GITHUB_APP_SLUG   the app's name in its URL, github.com/apps/<slug>
#   STRATA_ALLOWED_USERS     GitHub logins that may sign in, comma separated;
#                            empty for anyone with a GitHub account
# The session key is generated, so running this again signs everyone out. Values
# are never printed, passed as arguments, or written to disk.

set -euo pipefail

APP=kom-mono
HOST=strata.kominick.com
MODE="${1:-}"

case "$MODE" in
    cert | on | check | off | wider | narrow) ;;
    *) echo "usage: $0 cert|on|check|off|wider|narrow" >&2; exit 2 ;;
esac

need() {
    for tool in "$@"; do
        command -v "$tool" >/dev/null || { echo "missing $tool" >&2; exit 1; }
    done
}

if [ "$MODE" = "off" ]; then
    need fly
    exec fly secrets unset STRATA_ENABLED -a "$APP"
fi

if [ "$MODE" = "narrow" ]; then
    need fly
    exec fly secrets unset STRATA_OAUTH_CLIENT_ID STRATA_OAUTH_CLIENT_SECRET -a "$APP"
fi

need curl openssl
[ "$MODE" = "check" ] || need fly

# Any answer over https will do: it takes the DNS records and a valid certificate.
host_ready() {
    curl -sS --max-time 20 -o /dev/null "https://$HOST/"
}

if [ "$MODE" = "cert" ]; then
    if host_ready; then
        echo "==> $HOST is ready"
        exit 0
    fi
    echo "==> adding the certificate for $HOST"
    fly certs add "$HOST" -a "$APP" || echo "(not added; it may be there already)"
    fly certs setup "$HOST" -a "$APP" || true
    echo "==> add the DNS records above, or a CNAME from $HOST to $APP.fly.dev,"
    echo "    then run this again until it says that $HOST is ready"
    exit 0
fi

if [ "$MODE" != "wider" ] && ! host_ready; then
    echo "$HOST has no DNS records or certificate yet; run: bash $0 cert" >&2
    exit 1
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

# Asked about a token that is not one, GitHub says 401 to a wrong id or secret,
# and 404 or 422 to the right ones.
check() {
    # check ID SECRET
    local code
    echo "==> checking the client id and secret with GitHub"
    code="$(printf 'user = "%s:%s"\n' "$1" "$2" \
        | curl -sS -K - -o /dev/null -w '%{http_code}' -X POST \
            -H 'accept: application/vnd.github+json' -d '{"access_token":"none"}' \
            "${STRATA_GITHUB_API:-https://api.github.com}/applications/$1/token")"
    case "$code" in
        404 | 422) echo "==> they are right" ;;
        401) echo "GitHub refused the client id and secret" >&2; exit 1 ;;
        *) echo "GitHub answered $code; try again" >&2; exit 1 ;;
    esac
}

if [ "$MODE" = "wider" ]; then
    ask STRATA_OAUTH_CLIENT_ID "OAuth app's client ID" '[A-Za-z0-9.]{12,}'
    ask STRATA_OAUTH_CLIENT_SECRET "OAuth app's client secret" '[A-Za-z0-9_]{20,}' hidden
    check "$STRATA_OAUTH_CLIENT_ID" "$STRATA_OAUTH_CLIENT_SECRET"
    read -r -p "Set the two secrets on $APP and restart it, which serves every site? [y/N] " SURE
    [ "$SURE" = "y" ] || { echo "nothing changed"; exit 1; }
    printf '%s=%s\n' \
        STRATA_OAUTH_CLIENT_ID "$STRATA_OAUTH_CLIENT_ID" \
        STRATA_OAUTH_CLIENT_SECRET "$STRATA_OAUTH_CLIENT_SECRET" \
        | fly secrets import -a "$APP"
    unset STRATA_OAUTH_CLIENT_SECRET
    echo "==> the site offers signing in with OAuth once it has restarted"
    exit 0
fi

ask STRATA_GITHUB_CLIENT_ID "Client ID (not the App ID)" '[A-Za-z0-9.]{12,}'
ask STRATA_GITHUB_CLIENT_SECRET "Client secret" '[A-Za-z0-9_]{20,}' hidden
ask STRATA_GITHUB_APP_SLUG "App slug (github.com/apps/<slug>)" '[a-z0-9-]+'
ask STRATA_ALLOWED_USERS "GitHub logins that may sign in (empty for anyone)" '([A-Za-z0-9-]+(,[A-Za-z0-9-]+)*)?'

check "$STRATA_GITHUB_CLIENT_ID" "$STRATA_GITHUB_CLIENT_SECRET"

if [ "$MODE" = "check" ]; then
    exit 0
fi

read -r -p "Set the secrets on $APP and restart it, which serves every site? [y/N] " SURE
[ "$SURE" = "y" ] || { echo "nothing changed"; exit 1; }

SESSION_KEY="$(openssl rand -hex 32)"
echo "==> setting the secrets on $APP"
printf '%s=%s\n' \
    STRATA_ENABLED true \
    STRATA_GITHUB_CLIENT_ID "$STRATA_GITHUB_CLIENT_ID" \
    STRATA_GITHUB_CLIENT_SECRET "$STRATA_GITHUB_CLIENT_SECRET" \
    STRATA_GITHUB_APP_SLUG "$STRATA_GITHUB_APP_SLUG" \
    STRATA_SESSION_KEY "$SESSION_KEY" \
    | fly secrets import -a "$APP"
if [ -n "$STRATA_ALLOWED_USERS" ]; then
    printf 'STRATA_ALLOWED_USERS=%s\n' "$STRATA_ALLOWED_USERS" | fly secrets import -a "$APP"
else
    fly secrets unset STRATA_ALLOWED_USERS -a "$APP" || echo "(no list of logins was set)"
fi
unset SESSION_KEY STRATA_GITHUB_CLIENT_SECRET

echo "==> once it has restarted, open https://$HOST"
