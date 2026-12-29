#!/usr/bin/env bash
# Set up kom-watch, which looks after the sites and their database (spec/watch.md). In order:
#   1. bash bin/watch-setup.sh app      # the Fly app, its volume, and its two tokens for Fly
#   2. bash bin/watch-setup.sh deploy   # build it and start it; again after each change to watch/
#   3. bash bin/watch-setup.sh alerts   # who it tells: asks for the four values below
#   4. bash bin/watch-setup.sh try      # one trial alert: a Claude session and an email
#
# Inputs for alerts, from the environment or prompted for (the secret ones hidden). An empty answer
# leaves that one as it is:
#   ALERT_TO            the address to email
#   RESEND_API_KEY      https://resend.com/api-keys, with sending access for the domain of ALERT_FROM in
#                       watch/fly.toml
#   CLAUDE_FIRE_URL     https://claude.ai/code/routines, the task of watch/task.md, Edit, add an API
#   CLAUDE_FIRE_TOKEN   trigger: its URL, and the token that it generates (shown once)
#
# The tokens for Fly are made here and last two years: one reads the organization, the other may only
# list kom-db's backups and read the kernel's messages there. Running `app` again replaces them; the
# older ones stay valid until they are revoked (fly tokens list, fly tokens revoke ID).
# Secrets are never printed or passed as arguments.

set -euo pipefail
cd "$(dirname "$0")/.."

APP=kom-watch
DB_APP=kom-db
ORG=personal
REGION=iad
TWO_YEARS=17520h
MODE="${1:-}"

need() {
    for tool in "$@"; do
        command -v "$tool" >/dev/null || { echo "missing $tool" >&2; exit 1; }
    done
}

sure() {
    local answer
    if [ "${YES:-}" = "1" ]; then return; fi
    read -r -p "$1 [y/N] " answer
    [ "$answer" = "y" ] || { echo "nothing changed"; exit 1; }
}

case "$MODE" in
app)
    need fly jq
    sure "Create the Fly app $APP if there is none, and give it two new tokens that read from Fly?"
    if ! fly apps list --json | jq -e --arg app "$APP" 'any(.[]; .Name == $app)' >/dev/null; then
        fly apps create "$APP" --org "$ORG"
    fi
    if [ "$(fly volumes list -a "$APP" --json | jq length)" = "0" ]; then
        # what is in it can be lost: only what was told already
        fly volumes create state -a "$APP" --region "$REGION" --size 1 --scheduled-snapshots=false --yes
    fi
    # in variables first: a token that could not be made must not empty a secret
    READ="$(fly tokens create readonly --org "$ORG" --name "$APP reads" --expiry "$TWO_YEARS" --json \
        | jq -er .token)"
    EXEC="$(fly tokens create machine-exec -a "$DB_APP" --name "$APP commands" --expiry "$TWO_YEARS" --json \
        --command "flexctl backup list --json" --command "dmesg" | jq -er .token)"
    printf '%s=%s\n' FLY_READ_TOKEN "$READ" FLY_EXEC_TOKEN "$EXEC" | fly secrets import --stage -a "$APP"
    unset READ EXEC
    echo "==> next: bash bin/watch-setup.sh deploy"
    ;;
deploy)
    need fly
    # its warning counts what watch/Dockerfile.dockerignore leaves out
    fly deploy . --config watch/fly.toml --ha=false --build-context-warn-size 0
    ;;
alerts)
    need fly
    ask() {
        # ask NAME PROMPT PATTERN [hidden]: $NAME from the environment, else read; empty is kept empty
        local name="$1" prompt="$2" pattern="$3" hidden="${4:-}" value="${!1:-}"
        if [ -z "$value" ]; then
            if [ -n "$hidden" ]; then
                read -r -s -p "$prompt (hidden): " value
                echo
            else
                read -r -p "$prompt: " value
            fi
        fi
        if [ -n "$value" ] && ! [[ "$value" =~ ^$pattern$ ]]; then
            echo "$name does not look right" >&2
            exit 1
        fi
        printf -v "$name" '%s' "$value"
    }
    ask ALERT_TO "Email address to alert" '[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+'
    ask RESEND_API_KEY "Resend API key" 're_[A-Za-z0-9_]+' hidden
    ask CLAUDE_FIRE_URL "URL of the task's API trigger" \
        'https://api\.anthropic\.com/v1/claude_code/routines/trig_[A-Za-z0-9]+/fire'
    ask CLAUDE_FIRE_TOKEN "Token of the task's API trigger" 'sk-ant-[A-Za-z0-9_-]+' hidden
    SET=""
    for name in ALERT_TO RESEND_API_KEY CLAUDE_FIRE_URL CLAUDE_FIRE_TOKEN; do
        [ -z "${!name}" ] || SET+="$name=${!name}"$'\n'
    done
    [ -n "$SET" ] || { echo "nothing changed"; exit 1; }
    printf '%s' "$SET" | fly secrets import -a "$APP"
    unset SET RESEND_API_KEY CLAUDE_FIRE_TOKEN
    echo "==> next: bash bin/watch-setup.sh try"
    ;;
try)
    need fly jq
    sure "Start one Claude session and send one email, both marked as a trial?"
    ID="$(fly machine list -a "$APP" --json | jq -er '[.[] | select(.state == "started")][0].id')"
    fly machine exec "$ID" "node /mono/watch/main.mjs --try" -a "$APP" --timeout 180
    ;;
*)
    echo "usage: $0 app|deploy|alerts|try" >&2
    exit 2
    ;;
esac
