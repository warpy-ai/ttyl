#!/bin/sh
# Build ttyl-preview, the Swift helper ttyld runs for a mate's `preview`
# tool (crates/ttyl-preview/main.swift), for one Mac architecture.
#
#   sh scripts/build-preview.sh <aarch64-apple-darwin|x86_64-apple-darwin> <out>
#
# ttyld looks for it beside itself (or at TTYL_PREVIEW_BIN). The target is
# the app's minimum macOS (tauri.conf.json, minimumSystemVersion).
set -eu

here=$(cd "$(dirname "$0")" && pwd)
root=$(cd "$here/.." && pwd)
target=$1
out=$2
case "$target" in
  aarch64-apple-darwin) arch=arm64 ;;
  x86_64-apple-darwin) arch=x86_64 ;;
  *) echo "build-preview: unsupported target $target" >&2; exit 1 ;;
esac
min=$(sed -n 's/.*"minimumSystemVersion": "\(.*\)".*/\1/p' "$root/app/src-tauri/tauri.conf.json")
mkdir -p "$(dirname "$out")"
xcrun swiftc -O -target "$arch-apple-macos${min:-13.0}" \
  -module-name ttyl_preview "$root/crates/ttyl-preview/main.swift" -o "$out"
