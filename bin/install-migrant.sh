#!/usr/bin/env bash
# bin/install-migrant.sh
#
# Install the migrant CLI (postgres) at MIGRANT_VERSION. cargo 1.100+ builds
# `cargo install` from the crate's published Cargo.lock, and migrant 0.14.0's
# pins an openssl-sys that can't build against OpenSSL 3.5, so this fetches the
# crate, re-resolves its dependencies, and installs from that copy.

set -euo pipefail

VERSION="${MIGRANT_VERSION:-0.14.0}"
WORK="$(mktemp -d)"
trap 'rm -rf "${WORK}"' EXIT

curl -fsSL "https://crates.io/api/v1/crates/migrant/${VERSION}/download" | tar -xz -C "${WORK}"
SRC="${WORK}/migrant-${VERSION}"
cargo update --manifest-path "${SRC}/Cargo.toml"
cargo install --path "${SRC}" --features postgres --locked "$@"
