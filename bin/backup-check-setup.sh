#!/usr/bin/env bash
# Give .github/workflows/backup-check.yml the token it lists kom-db's backups with
# (spec/database.md). Run it once, before or after the workflow is merged:
#   bash bin/backup-check-setup.sh
#
# The token may run one command on kom-db's machines, `flexctl backup list --json`, and read
# the app's machines and settings, not its secrets or its data. It goes straight into the
# repository's secrets and is not printed. Running this again replaces the secret; the older token stays
# valid until it is revoked:
#   fly tokens list -a kom-db
#   fly tokens revoke ID

set -euo pipefail

REPO=jaemk/mono
DB_APP=kom-db
SECRET=KOM_DB_BACKUP_TOKEN

for tool in fly gh jq; do
    command -v "$tool" >/dev/null || { echo "missing $tool" >&2; exit 1; }
done

read -r -p "Create a token that may only list $DB_APP's backups, and save it as $SECRET in $REPO? [y/N] " answer
[ "$answer" = "y" ] || { echo "nothing changed"; exit 1; }

# in a variable first: a token that could not be made must not empty the secret
TOKEN="$(fly tokens create machine-exec -a "$DB_APP" --name "mono backup check" --json \
    -- flexctl backup list --json | jq -er .token)"
gh secret set "$SECRET" -R "$REPO" <<<"$TOKEN"
echo "==> saved. Once the workflow is on main: gh workflow run backup-check.yml -R $REPO"
