#!/bin/sh
# Rebuilds vendor/collab-libs.js and vendor/media-libs.js from their .entry.js files. Needs Node and npm.
set -e
here="$(cd "$(dirname "$0")/.." && pwd)"
tmp="$(mktemp -d)"
cp "$here/vendor/collab-libs.entry.js" "$tmp/collab.js"
cp "$here/vendor/media-libs.entry.js" "$tmp/media.js"
cd "$tmp"
npm init -y >/dev/null
npm install --no-audit --no-fund yjs@13.6.33 y-indexeddb@9.0.12 trystero@0.27.0 @trystero-p2p/torrent@0.27.0 mp4-muxer@5.2.2 webm-muxer@5.1.4 esbuild@0.28.2
npx esbuild collab.js --bundle --format=esm --minify --platform=browser --outfile="$here/vendor/collab-libs.js"
npx esbuild media.js --bundle --format=esm --minify --platform=browser --outfile="$here/vendor/media-libs.js"
rm -rf "$tmp"
echo "Wrote vendor/collab-libs.js and vendor/media-libs.js"
