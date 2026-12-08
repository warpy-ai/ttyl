#!/bin/sh
# Delete macOS AppleDouble files (._*) from the repo.
#
# macOS writes a ._name sidecar next to every file it touches on drives that
# can't hold extended attributes (exFAT, FAT32, SMB shares). Tools that glob a
# directory then pick them up as real files: Tauri's build, for one, reads
# src-tauri/target/**/permissions/._default.toml as a permission file and fails.
#
# Runs before `bun run dev`, `bun run build` and `bun tauri ...` in app/, and
# (the pre-commit hook only unstages staged ones). Safe to run by hand at any time.
set -eu

root=$(git -C "$(dirname "$0")" rev-parse --show-toplevel 2>/dev/null || (cd "$(dirname "$0")/.." && pwd))

# -type f: never touch a real directory that happens to start with "._".
count=$(find "$root" \( -name .git -o -name node_modules \) -prune -o -name '._*' -type f -print -delete 2>/dev/null | wc -l | tr -d ' ')
if [ "$count" != "0" ]; then
  echo "ttyl: removed $count macOS ._ file(s)"
fi
