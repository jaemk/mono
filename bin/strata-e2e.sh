#!/usr/bin/env bash
# bin/strata-e2e.sh
#
# Drive strata's real server and page in a browser, signed in to a fake GitHub whose repositories
# git serves (crates/strata/e2e). Nothing reaches GitHub, and no database is needed. Screenshots
# are written to local/strata-e2e/.
#
# Usage:
#   bash bin/strata-e2e.sh
#
# Installs playwright-core under local/ the first time. The browser is playwright's own
# (npx playwright install chromium), or the one CHROME names.

set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
OUT="${ROOT}/local/strata-e2e"
mkdir -p "${OUT}"

if [ ! -d "${OUT}/node_modules/playwright-core" ]; then
    npm install --silent --no-save --prefix "${OUT}" playwright-core@1.55.1
fi

builtin cd "${ROOT}"
make --silent crates/strata/web/node_modules/.package-lock.json
cargo build --quiet -p strata --example strata-serve
SERVE="${CARGO_TARGET_DIR:-${ROOT}/target}/debug/examples/strata-serve" OUT="${OUT}" \
    NODE_PATH="${OUT}/node_modules" node --test "${ROOT}/crates/strata/e2e/page.cjs"
