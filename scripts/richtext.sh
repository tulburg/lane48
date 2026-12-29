#!/bin/bash
# Brings in RichText.md (github.com/tulburg/RichText.md) and builds the copy the window loads.
# With a path, first copies that checkout's src/, richtext.css and LICENSE into vendor/richtext.md.
# The build runs locally with Bun and fetches nothing.
set -euo pipefail
cd "$(dirname "$0")/.."
if [ $# -gt 0 ]; then
  rm -rf vendor/richtext.md/src
  cp -R "$1/src" "$1/richtext.css" "$1/LICENSE" vendor/richtext.md/
  git -C "$1" rev-parse HEAD > vendor/richtext.md/COMMIT
fi
mkdir -p ui/vendor
bun build vendor/richtext.md/src/index.ts --outfile ui/vendor/richtext.js --format esm --target browser
cp vendor/richtext.md/richtext.css ui/vendor/richtext.css
