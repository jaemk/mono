#!/usr/bin/env bash
# bin/side-projects.sh
#
# Copy the pages of threeway and tidepool here from their own repositories, which build and test
# them. Then draw strata's examples again from clones of public repositories. Strata's page is the
# npm package in crates/strata/web (bin/strata-page.sh).
#
# Usage:
#   bash bin/side-projects.sh [DIR]    # where the clones are; the parent of this one by default
#
# Run `make wasm` in tidepool first when its Rust changed.

set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
FROM="$(cd "${1:-${ROOT}/..}" && pwd)"

for project in threeway tidepool; do
    # its web/ in place of what is there, without the tests
    to="${ROOT}/static/${project}"
    find "$to" -mindepth 1 -maxdepth 1 -type f -delete
    find "${FROM}/${project}/web" -maxdepth 1 -type f ! -name '*.test.mjs' \
        -exec install -m 644 {} "$to/" \;
    echo "${project} -> static/${project}"
done

# Lines of the code are in these, so only public repositories, as they are on GitHub.
DATA="${ROOT}/crates/strata/assets/data"
EXAMPLES=(cached:master self_update:master migrant:main detente:main)
cargo build --quiet --release --manifest-path "${FROM}/strata/Cargo.toml"
for example in "${EXAMPLES[@]}"; do
    name="${example%%:*}"
    "${FROM}/strata/target/release/strata" data "${FROM}/${name}" \
        --rev "origin/${example##*:}" -o "${DATA}/${name}.json"
done
printf '%s\n' "${EXAMPLES[@]%%:*}" | jq -R . | jq -cs . > "${DATA}/index.json"
