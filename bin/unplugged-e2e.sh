#!/usr/bin/env bash
# bin/unplugged-e2e.sh
#
# Use the page of /unplugged/ in a browser (crates/unplugged/e2e). It needs no database and no
# build: a small static file server serves static/unplugged/. Screenshots are written to
# local/unplugged-e2e/.
#
# Usage:
#   bash bin/unplugged-e2e.sh
#   bash bin/unplugged-e2e.sh "--test-name-pattern=workbench"   # options of node --test
#
# Installs playwright-core under local/ the first time. The browser is playwright's own
# (npx playwright install chromium), or the one CHROME names.

set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
OUT="${ROOT}/local/unplugged-e2e"
mkdir -p "${OUT}"

if [ ! -d "${OUT}/node_modules/playwright-core" ]; then
    npm install --silent --no-save --prefix "${OUT}" playwright-core@1.66.1
fi

OUT="${OUT}" NODE_PATH="${OUT}/node_modules" node --test "$@" "${ROOT}/crates/unplugged/e2e/page.cjs"
