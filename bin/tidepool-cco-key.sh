#!/usr/bin/env bash
# Give tidepool the key for the waves at Porthleven, from the National Network of Regional Coastal
# Monitoring Programmes (https://coastalmonitoring.org/ccoresources/api/):
#   bash bin/tidepool-cco-key.sh [FILE]
#
# Asks for the key for tidepools.earth without showing it, tries it with one request, and stages it as
# kom-mono's secret TIDEPOOL_EARTH_CCO_KEY, which the next deploy uses. Restarts nothing. The key is
# not printed, saved here, or passed as an argument. With FILE, the answer to the request is kept
# there: the latest waves at every station, without the key.

set -euo pipefail

APP=kom-mono
API="${CCO_API:-https://coastalmonitoring.org}"
# the key is for this domain, and a server has to say so itself
SITE=https://tidepools.earth/
SECRET=TIDEPOOL_EARTH_CCO_KEY

for tool in fly jq curl; do
    command -v "$tool" >/dev/null || { echo "missing $tool" >&2; exit 1; }
done

read -rsp "API key: " KEY || true
echo
KEY="${KEY//[[:space:]]/}"
if ! [[ "$KEY" =~ ^[A-Za-z0-9._~+/=-]{8,}$ ]]; then
    echo "that doesn't look like a key, nothing changed" >&2
    exit 2
fi

ANSWER="$(mktemp)"
trap 'rm -f "$ANSWER"' EXIT
STATUS="$(printf 'X-API-Key: %s\n' "$KEY" \
    | curl -sS --max-time 60 -H @- -e "$SITE" -o "$ANSWER" -w '%{http_code}' \
        "$API/observations/waves/latest.geojson")" || STATUS="no answer"
case "$STATUS" in
    200) ;;
    401) echo "401: they don't know this key, nothing changed" >&2; exit 1 ;;
    403) echo "403: the key is for another domain than $SITE, nothing changed" >&2; exit 1 ;;
    *) echo "their server says: $STATUS. Nothing changed, try again later" >&2; exit 1 ;;
esac
COUNT="$(jq -er '.features | length' "$ANSWER")"
echo "==> the key works: $COUNT stations measure waves"
if [ -n "${1:-}" ]; then
    cp "$ANSWER" "$1"
    echo "==> their latest waves are in $1"
fi

printf '%s=%s\n' "$SECRET" "$KEY" | fly secrets import --stage -a "$APP"
unset KEY
echo "==> the next deploy of $APP has it as $SECRET"
