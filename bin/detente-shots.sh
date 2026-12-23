#!/usr/bin/env bash
# bin/detente-shots.sh
#
# Draw detente.kominick.com's pages from a fixture (crates/detente/web/shots) and write the
# screenshots to local/detente-shots/, to look at a change to them. Nothing reaches GitHub.
# On a phone it fails when something does not fit it, is too small to tap, or is hard to read.
#
# Usage:
#   bash bin/detente-shots.sh [light|dark] [phone|small|turned|wide]
#
# Installs playwright-core under local/ the first time. The browser is playwright's own
# (npx playwright install chromium), or the one CHROME names.

set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
OUT="${ROOT}/local/detente-shots"
mkdir -p "${OUT}"

if [ ! -d "${OUT}/node_modules/playwright-core" ]; then
    npm install --silent --no-save --prefix "${OUT}" playwright-core@1.55.1
fi

NODE_PATH="${OUT}/node_modules" node "${ROOT}/crates/detente/web/shots/shots.cjs" "${OUT}" "${1:-light}" "${2:-phone}"
echo "Wrote ${OUT}"
