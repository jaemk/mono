#!/usr/bin/env bash
# bin/install-migrant.sh
#
# Install the migrant CLI (postgres) at MIGRANT_VERSION from its published
# Cargo.lock, replacing any other one: CI's Rust cache can bring an old one back,
# which cargo won't overwrite unasked. Extra arguments go to `cargo install`.

set -euo pipefail

VERSION="${MIGRANT_VERSION:-1.0.0-rc.9}"
cargo install migrant --version "${VERSION}" --features postgres --locked --force "$@"
