#!/usr/bin/env bash
# bin/install-migrant.sh
#
# Install the migrant CLI (postgres) at MIGRANT_VERSION from its published
# Cargo.lock. Extra arguments are passed to `cargo install` (e.g. --force).

set -euo pipefail

VERSION="${MIGRANT_VERSION:-1.0.0-rc.4}"
cargo install migrant --version "${VERSION}" --features postgres --locked "$@"
