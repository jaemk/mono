#!/usr/bin/env bash
# bin/detente-e2e.sh
#
# Drive detente's real server and pages in a browser, signed in to a fake GitHub
# (crates/detente/web/e2e). Nothing reaches GitHub, and no database is needed. Screenshots,
# one of each test that fails, are written to local/detente-e2e/. Then draw the pages on two
# phones (crates/detente/web/shots), which fails when something does not fit them.
#
# Usage:
#   bash bin/detente-e2e.sh
#
# Installs playwright-core under local/ the first time. The browser is playwright's own
# (npx playwright install chromium), or the one CHROME names.

set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
OUT="${ROOT}/local/detente-e2e"
mkdir -p "${OUT}"

if [ ! -d "${OUT}/node_modules/playwright-core" ]; then
    npm install --silent --no-save --prefix "${OUT}" playwright-core@1.55.1
fi

cargo build --quiet --manifest-path "${ROOT}/Cargo.toml" -p detente --example serve
SERVE="${CARGO_TARGET_DIR:-${ROOT}/target}/debug/examples/serve" OUT="${OUT}" \
    NODE_PATH="${OUT}/node_modules" node --test "${ROOT}/crates/detente/web/e2e/review.cjs"

mkdir -p "${OUT}/shots"
for how in "light phone" "dark small"; do
    # shellcheck disable=SC2086 # two arguments
    NODE_PATH="${OUT}/node_modules" node "${ROOT}/crates/detente/web/shots/shots.cjs" "${OUT}/shots" ${how}
done
