#!/bin/sh
# Rebuilds vendor/collab-libs.js from vendor/collab-libs.entry.js. Needs Node and npm.
set -e
here="$(cd "$(dirname "$0")/.." && pwd)"
tmp="$(mktemp -d)"
cp "$here/vendor/collab-libs.entry.js" "$tmp/entry.js"
cd "$tmp"
npm init -y >/dev/null
npm install --no-audit --no-fund yjs@13.6.33 y-indexeddb@9.0.12 trystero@0.27.0 @trystero-p2p/torrent@0.27.0 esbuild@0.28.2
npx esbuild entry.js --bundle --format=esm --minify --platform=browser --outfile="$here/vendor/collab-libs.js"
rm -rf "$tmp"
echo "Wrote vendor/collab-libs.js"
