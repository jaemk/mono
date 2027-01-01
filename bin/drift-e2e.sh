#!/usr/bin/env bash
# bin/drift-e2e.sh
#
# Use drift's page in a browser, with `/api/*` answered by the made up sea of
# crates/drift/tests/made-up-sea.mjs (crates/drift/e2e). It needs no server, database, or build.
# Screenshots are written to local/drift-e2e/.
#
# Usage:
#   bash bin/drift-e2e.sh
#   bash bin/drift-e2e.sh "--test-name-pattern=wheel"   # options of node --test
#
# Runs every crates/drift/e2e/*.cjs except harness.cjs, one file at a time. Installs playwright-core
# under local/ the first time. The browser is playwright's own (npx playwright install chromium), or
# the one CHROME names. It draws without a graphics card.

set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
OUT="${ROOT}/local/drift-e2e"
mkdir -p "${OUT}"

if [ ! -d "${OUT}/node_modules/playwright-core" ]; then
    npm install --silent --no-save --prefix "${OUT}" playwright-core@1.66.1
fi

FILES=()
for f in "${ROOT}"/crates/drift/e2e/*.cjs; do
    [ "$(basename "${f}")" = "harness.cjs" ] || FILES+=("${f}")
done

OUT="${OUT}" NODE_PATH="${OUT}/node_modules" node --test --test-concurrency=1 "$@" "${FILES[@]}"
