#!/usr/bin/env bash
# Regenerate the Flow of Funds icon set from the static master SVGs in assets/icons.
# Requires ImageMagick 7 (`magick`). Run from anywhere: scripts/gen-icons.sh
#
# Why this exists: the raster icons were once baked from art that carried the old
# brand red, so a token change drifted out of sync. Keep the masters as the single
# source of truth and regenerate here.
set -euo pipefail
cd "$(dirname "$0")/.."
SRC="assets/icons"
OUT="public"

# Render a 128-unit master SVG to an exact NxN PNG (native density, no upscaling).
render() { # <master.svg> <out.png> <px>
  local d=$(( 96 * $3 / 128 ))
  magick -background none -density "$d" "$SRC/$1" -resize "${3}x${3}" "$OUT/$2"
}

render icon.master.svg      icon-192.png      192
render icon.master.svg      icon-512.png      512
render maskable.master.svg  maskable-192.png  192
render maskable.master.svg  maskable-512.png  512
render apple.master.svg     apple-touch-icon.png 180

# Shipped SVG favicon = the static icon master (kept in sync).
cp "$SRC/icon.master.svg" "$OUT/icon.svg"

# Multi-resolution favicon.ico (Next.js serves src/app/favicon.ico at /favicon.ico).
magick -background none -density 384 "$SRC/icon.master.svg" -resize 64x64 \
  -define icon:auto-resize=48,32,16 src/app/favicon.ico

# The default share card is not drawn here: it is rendered dynamically by
# src/app/opengraph-image.tsx and served at /opengraph-image.

echo "Regenerated icons in $OUT/ and src/app/favicon.ico"
