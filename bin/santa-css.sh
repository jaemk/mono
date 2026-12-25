#!/usr/bin/env bash
# Rebuild the santa-run page's css from the Tailwind classes in it. Run it after
# changing a class name on the page:
#   ./bin/santa-css.sh [year]
set -euo pipefail

cd "$(dirname "$0")/../crates/santa-run/assets/${1:-2026}"
printf '@tailwind base;\n@tailwind components;\n@tailwind utilities;\n' |
    npx --yes tailwindcss@3.4.17 --input - --content ./index.html --minify --output page.css
