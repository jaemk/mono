#!/usr/bin/env bash
# bin/plume-e2e.sh
#
# Have several members write to each other on plume in a browser, on its real server, with a throwaway
# database (bin/test-db.sh) and a stand-in for the mail service (crates/plume/e2e). Nothing is sent to
# anyone. Screenshots are written to local/plume-e2e/.
#
# Usage:
#   bash bin/plume-e2e.sh
#
# Installs playwright-core under local/ the first time. The browser is playwright's own
# (npx playwright install chromium), or the one CHROME names.

set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
OUT="${ROOT}/local/plume-e2e"
builtin cd "${ROOT}"

if [ "${1:-}" != "with-db" ]; then
    mkdir -p "${OUT}"
    if [ ! -d "${OUT}/node_modules/playwright-core" ]; then
        npm install --silent --no-save --prefix "${OUT}" playwright-core@1.66.1
    fi
    cargo build --quiet -p plume --example plume-serve
    exec ./bin/test-db.sh bash bin/plume-e2e.sh with-db
fi

SERVE="${CARGO_TARGET_DIR:-${ROOT}/target}/debug/examples/plume-serve" OUT="${OUT}" \
    NODE_PATH="${OUT}/node_modules" node --test "${ROOT}/crates/plume/e2e/page.cjs"
