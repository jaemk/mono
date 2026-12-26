#!/usr/bin/env bash
# bin/strata-page.sh
#
# Install strata's page, the `@jaemk/strata` npm package, in crates/strata/web, where the server
# serves it from. `make test-rust` and bin/strata-e2e.sh run this when the version changed, and the
# Dockerfile installs its own.
#
# Usage:
#   bash bin/strata-page.sh            # the version in package-lock.json
#   bash bin/strata-page.sh TARBALL    # another build, from `make npm` in the strata project
#
# Finds node as bin/test-js.sh does: on PATH, then under nvm, and otherwise in a container
# (TEST_NODE_IMAGE, default node:24).

set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
WEB="${ROOT}/crates/strata/web"
QUIET=(--ignore-scripts --no-audit --no-fund --loglevel=error)

if ! command -v npm >/dev/null 2>&1 && [ -s "${NVM_DIR:-${HOME}/.nvm}/nvm.sh" ]; then
    # shellcheck disable=SC1091
    set +u; source "${NVM_DIR:-${HOME}/.nvm}/nvm.sh" >/dev/null; set -u
    nvm use --silent default >/dev/null 2>&1 || true
fi

if [ $# -gt 0 ]; then
    tarball="$(cd "$(dirname "$1")" && pwd)/$(basename "$1")"
    npm install --prefix "${WEB}" --no-save --no-package-lock "${QUIET[@]}" "${tarball}"
elif command -v npm >/dev/null 2>&1; then
    npm ci --prefix "${WEB}" "${QUIET[@]}"
elif command -v docker >/dev/null 2>&1; then
    docker run --rm --user "$(id -u):$(id -g)" --env HOME=/tmp -v "${WEB}:/web" -w /web \
        "${TEST_NODE_IMAGE:-node:24}" npm ci "${QUIET[@]}"
else
    echo "ERROR: node is not installed (on PATH or via nvm) and docker is not" >&2
    echo "       available to run it in a container." >&2
    exit 1
fi
# What make compares with package-lock.json.
touch "${WEB}/node_modules/.package-lock.json"
