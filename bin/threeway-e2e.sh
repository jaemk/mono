#!/usr/bin/env bash
# bin/threeway-e2e.sh
#
# Play threeway in a browser on its real server, with a throwaway database (bin/test-db.sh) and
# signed in to a fake GitHub (crates/threeway/e2e). Nothing reaches GitHub. Screenshots are
# written to local/threeway-e2e/.
#
# Usage:
#   bash bin/threeway-e2e.sh
#
# Installs playwright-core under local/ the first time. The browser is playwright's own
# (npx playwright install chromium), or the one CHROME names.

set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
OUT="${ROOT}/local/threeway-e2e"
builtin cd "${ROOT}"

if [ "${1:-}" != "with-db" ]; then
    mkdir -p "${OUT}"
    if [ ! -d "${OUT}/node_modules/playwright-core" ]; then
        npm install --silent --no-save --prefix "${OUT}" playwright-core@1.66.1
    fi
    cargo build --quiet -p threeway --example threeway-serve
    exec ./bin/test-db.sh bash bin/threeway-e2e.sh with-db
fi

SERVE="${CARGO_TARGET_DIR:-${ROOT}/target}/debug/examples/threeway-serve" OUT="${OUT}" \
    NODE_PATH="${OUT}/node_modules" node --test "${ROOT}/crates/threeway/e2e/page.cjs"
