#!/usr/bin/env bash
# bin/outside-e2e.sh
#
# Run the weather page's browser checks (acceptance/outside.test.mjs) against the real server,
# with throwaway databases (bin/test-db.sh) and stand-ins for weather.gov and the radar's source
# (bin/outside-e2e.mjs). The browser's requests to other hosts, such as the fonts', are blocked, so
# nothing reaches the internet.
#
# Usage:
#   bash bin/outside-e2e.sh [command...]
#
# The command takes the place of the checks, and is told where the server is in ACCEPTANCE_BASE.
# The browser is the one CHROME or ACCEPTANCE_BROWSER names (see acceptance/browser.mjs).

set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
builtin cd "${ROOT}"

if [ "${1:-}" != "with-db" ]; then
    npm ci --prefix acceptance --no-audit --no-fund --loglevel=error
    cargo build --quiet -p mono
    exec ./bin/test-db.sh bash bin/outside-e2e.sh with-db "$@"
fi
shift

exec node bin/outside-e2e.mjs "$@"
