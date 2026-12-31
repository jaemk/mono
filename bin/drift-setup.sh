#!/usr/bin/env bash
# Set up the bottles of https://kominick.com/drift/, which are kept in a database (spec/drift.md).
# In order:
#   1. bash bin/drift-setup.sh      # its database; restarts nothing
#   2. deploy the code, which creates the tables, puts the fleet in the sea, and begins to move it
#
# Creates the database `drift` and its user (bin/site-db.sh). There is nothing else to set: the
# marine API and NOAA's currents need no keys, and what is asked of them is limited in the code.
#
# To stop moving the bottles, which keeps what there is:
#   fly secrets unset DRIFT_ENABLED -a kom-mono

set -euo pipefail

APP=kom-mono

for tool in fly jq; do
    command -v "$tool" >/dev/null || { echo "missing $tool" >&2; exit 1; }
done

# Only names and digests are listed.
SECRETS="$(fly secrets list -a "$APP" --json | jq -r '.[].name')"
if grep -qx DRIFT_DATABASE_URL <<<"$SECRETS"; then
    echo "==> $APP has a database for drift already"
else
    read -r -p "Create the database and user 'drift', and set the secrets on $APP? [y/N] " answer
    [ "$answer" = "y" ] || { echo "nothing changed"; exit 1; }
    bash "$(dirname "$0")/site-db.sh" drift
fi

fly secrets set --stage -a "$APP" DRIFT_ENABLED=true
echo "==> the next deploy uses them. If the code is live already: fly secrets deploy -a $APP"
