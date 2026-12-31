#!/usr/bin/env bash
# bin/split-brain-e2e.sh
#
# Use the page of /split-brain/ in a browser (crates/split-brain/e2e). It needs no database and no
# build: a small static file server serves static/split-brain/. Screenshots are written to
# local/shots/.
#
# Usage:
#   bash bin/split-brain-e2e.sh
#   bash bin/split-brain-e2e.sh "--test-name-pattern=workbench"   # options of node --test
#
# Installs playwright-core under local/ the first time. The browser is the one CHROME names, else
# the newest chromium in playwright's cache, else playwright's own (npx playwright install chromium).

set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
OUT="${ROOT}/local/split-brain-e2e"
SHOTS="${ROOT}/local/shots"
mkdir -p "${OUT}" "${SHOTS}"

if [ ! -d "${OUT}/node_modules/playwright-core" ]; then
    npm install --silent --no-save --prefix "${OUT}" playwright-core@1.55.1
fi

if [ -z "${CHROME:-}" ]; then
    for candidate in "${HOME}"/.cache/ms-playwright/chromium-*/chrome-linux64/chrome; do
        if [ -x "${candidate}" ]; then
            CHROME="${candidate}"
        fi
    done
fi

CHROME="${CHROME:-}" SHOTS="${SHOTS}" NODE_PATH="${OUT}/node_modules" node --test "$@" "${ROOT}/crates/split-brain/e2e/page.cjs"
