#!/usr/bin/env bash
# bin/herring-e2e.sh
#
# Use herring's page in a browser, with the clock and `/herring/api/water` given by the test
# (crates/herring/e2e). It needs no server, database, or build. Screenshots are written to
# local/herring-e2e/.
#
# Usage:
#   bash bin/herring-e2e.sh
#   bash bin/herring-e2e.sh "--test-name-pattern=count"   # options of node --test
#
# Installs playwright-core under local/ the first time. The browser is playwright's own
# (npx playwright install chromium), or the one CHROME names. It draws without a graphics card.

set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
OUT="${ROOT}/local/herring-e2e"
mkdir -p "${OUT}"

if [ ! -d "${OUT}/node_modules/playwright-core" ]; then
    npm install --silent --no-save --prefix "${OUT}" playwright-core@1.66.1
fi

OUT="${OUT}" NODE_PATH="${OUT}/node_modules" node --test "$@" "${ROOT}/crates/herring/e2e/page.cjs"
