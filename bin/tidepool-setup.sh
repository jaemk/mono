#!/usr/bin/env bash
# Set up the readings of https://kominick.com/tidepool/, which are kept in a database
# (spec/side-projects.md). In order:
#   1. bash bin/tidepool-setup.sh    # its database; restarts nothing
#   2. deploy the code, which creates the tables and starts measuring
#
# Creates the database `tidepool` and its user (bin/site-db.sh). There is nothing else to set: the
# sources need no keys.
#
# To stop measuring, which keeps what there is:
#   fly secrets unset TIDEPOOL_ENABLED -a kom-mono

set -euo pipefail

APP=kom-mono

for tool in fly jq; do
    command -v "$tool" >/dev/null || { echo "missing $tool" >&2; exit 1; }
done

# Only names and digests are listed.
SECRETS="$(fly secrets list -a "$APP" --json | jq -r '.[].name')"
if grep -qx TIDEPOOL_DATABASE_URL <<<"$SECRETS"; then
    echo "==> $APP has a database for tidepool already"
else
    read -r -p "Create the database and user 'tidepool', and set the secrets on $APP? [y/N] " answer
    [ "$answer" = "y" ] || { echo "nothing changed"; exit 1; }
    bash "$(dirname "$0")/site-db.sh" tidepool
fi

fly secrets set --stage -a "$APP" TIDEPOOL_ENABLED=true
echo "==> the next deploy uses them. If the code is live already: fly secrets deploy -a $APP"
