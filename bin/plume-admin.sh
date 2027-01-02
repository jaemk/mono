#!/usr/bin/env bash
# What an operator of plume does (spec/plume.md, PLUME-34), on a running machine of kom-mono:
#   bash bin/plume-admin.sh invite                 a link that makes an account (one use, 14 days)
#   bash bin/plume-admin.sh reports                open reports
#   bash bin/plume-admin.sh report ID              what a report is about
#   bash bin/plume-admin.sh close ID               close a report
#   bash bin/plume-admin.sh suspend USERNAME       keep someone from signing in
#   bash bin/plume-admin.sh unsuspend USERNAME     let them in again
#   bash bin/plume-admin.sh delete USERNAME        delete an account
#   bash bin/plume-admin.sh groups                 all groups, with their ids and owners
#   bash bin/plume-admin.sh delete-group ID        delete a group
#
# On a development database: cargo run --bin mono -- plume ...

set -euo pipefail

APP=kom-mono

if [ $# -eq 0 ] || [ $# -gt 2 ]; then
    grep '^#   bash' "$0" | cut -c5- >&2
    exit 2
fi
for arg in "$@"; do
    # fly takes the command as one string
    if ! [[ "$arg" =~ ^[A-Za-z0-9._-]+$ ]]; then
        echo "'$arg' is no command, username, or id" >&2
        exit 2
    fi
done
command -v fly >/dev/null || { echo "missing fly" >&2; exit 1; }

case "$1" in
    delete | delete-group)
        read -r -p "$1 ${2:-}: this can't be undone. Go on? [y/N] " answer
        [ "$answer" = "y" ] || { echo "nothing changed"; exit 1; }
        ;;
esac

exec fly ssh console -q -a "$APP" -C "/app/mono plume $*"
