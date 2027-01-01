#!/usr/bin/env bash
# bin/places-e2e.sh
#
# Use the page of the places API in a browser, with made up answers
# (crates/mono/tests/places/page.cjs). It needs no server, database, or build. Screenshots are
# written to local/places-e2e/.
#
# Usage:
#   bash bin/places-e2e.sh
#   bash bin/places-e2e.sh "--test-name-pattern=phone"   # options of node --test
#
# Installs playwright-core under local/ the first time. The browser is playwright's own
# (npx playwright install chromium), or the one CHROME names.

set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
OUT="${ROOT}/local/places-e2e"
mkdir -p "${OUT}"

if [ ! -d "${OUT}/node_modules/playwright-core" ]; then
    npm install --silent --no-save --prefix "${OUT}" playwright-core@1.66.1
fi

OUT="${OUT}" NODE_PATH="${OUT}/node_modules" node --test "$@" "${ROOT}/crates/mono/tests/places/page.cjs"
