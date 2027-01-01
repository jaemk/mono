#!/usr/bin/env bash
# bin/tidepool-e2e.sh
#
# Use tidepool's page in a browser, at a fixed time and with made up readings (crates/tidepool/e2e).
# It needs no server, database, or build. Screenshots are written to local/tidepool-e2e/.
#
# Usage:
#   bash bin/tidepool-e2e.sh
#   bash bin/tidepool-e2e.sh "--test-name-pattern=new moon"   # options of node --test
#
# Installs playwright-core under local/ the first time. The browser is playwright's own
# (npx playwright install chromium), or the one CHROME names. It draws without a graphics card, which
# takes most of the cpu. ANGLE=gl-egl uses the card.

set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
OUT="${ROOT}/local/tidepool-e2e"
mkdir -p "${OUT}"

if [ ! -d "${OUT}/node_modules/playwright-core" ]; then
    npm install --silent --no-save --prefix "${OUT}" playwright-core@1.66.1
fi

OUT="${OUT}" NODE_PATH="${OUT}/node_modules" node --test "$@" "${ROOT}/crates/tidepool/e2e/page.cjs"
