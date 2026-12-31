#!/usr/bin/env bash
# bin/fireflies-e2e.sh
#
# Use the fireflies page in a browser, at a fixed date, time, and set of random numbers
# (crates/mono/tests/fireflies/page.cjs). It needs no server, database, or build. Screenshots are
# written to local/shots/.
#
# Usage:
#   bash bin/fireflies-e2e.sh
#   bash bin/fireflies-e2e.sh "--test-name-pattern=phone"   # options of node --test
#
# Installs playwright-core under local/ the first time. The browser is playwright's own
# (npx playwright install chromium), or the one CHROME names.

set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
OUT="${ROOT}/local/fireflies-e2e"
mkdir -p "${OUT}"

if [ ! -d "${OUT}/node_modules/playwright-core" ]; then
    npm install --silent --no-save --prefix "${OUT}" playwright-core@1.55.1
fi

SHOTS="${ROOT}/local/shots"
mkdir -p "${SHOTS}"

SHOTS="${SHOTS}" NODE_PATH="${OUT}/node_modules" node --test "$@" "${ROOT}/crates/mono/tests/fireflies/page.cjs"
