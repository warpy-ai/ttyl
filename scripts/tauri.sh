#!/bin/sh
# Run the Tauri CLI for the app, working around macOS AppleDouble files.
#
# On drives without native extended attributes (exFAT, FAT, SMB, NTFS) macOS
# writes a ._name sidecar for every file cargo produces, *while* it builds.
# Tauri's build script then reads target/**/permissions/._default.toml and
# panics. Cleaning beforehand can't win that race, so when the repo sits on
# such a drive we point cargo's target dir at the internal disk instead.
# Set CARGO_TARGET_DIR yourself to override.
set -eu

here=$(cd "$(dirname "$0")" && pwd)
root=$(cd "$here/.." && pwd)

sh "$here/clean-appledouble.sh"
export COPYFILE_DISABLE=1

if [ "$(uname -s)" = "Darwin" ] && [ -z "${CARGO_TARGET_DIR:-}" ]; then
  mountpoint=$(df -P "$root" | awk 'NR==2 {print $NF}')
  fstype=$(mount | awk -v mp="$mountpoint" 'index($0, " on " mp " (") { sub(/.* \(/, ""); sub(/,.*/, ""); print; exit }')
  case "$fstype" in
    exfat|msdos|smbfs|ntfs|*fuse*)
      id=$(printf '%s' "$root" | cksum | awk '{print $1}')
      export CARGO_TARGET_DIR="$HOME/Library/Caches/ttyl/target-$id"
      mkdir -p "$CARGO_TARGET_DIR"
      echo "ttyl: repo is on $fstype, building in $CARGO_TARGET_DIR"
      ;;
  esac
fi

# The app starts ttyld when nothing answers on its socket, so build the
# daemon first and tell the app where it is. Without this `tauri dev` has no
# ttyld to start and the app can't connect. A TTYLD_BIN you set is kept.
case "${1:-}" in
  dev)
    if [ -z "${TTYLD_BIN:-}" ]; then
      echo "ttyl: building ttyld"
      (cd "$root" && cargo build -p ttyld --bins)
      export TTYLD_BIN="${CARGO_TARGET_DIR:-$root/target}/debug/ttyld"
      # A mate's preview tool runs this beside ttyld.
      sh "$here/build-preview.sh" "$(rustc -vV | awk '/^host:/ {print $2}')" "$(dirname "$TTYLD_BIN")/ttyl-preview" ||
        echo "ttyl: couldn't build ttyl-preview; mates' preview will say it's unavailable" >&2
    fi
    echo "ttyl: the app will start $TTYLD_BIN"
    if [ ! -d "$root/channel/node_modules" ]; then
      echo "ttyl: installing the channel's dependencies"
      (cd "$root/channel" && bun install)
    fi
    # The Agent SDK needs crypto.X509Certificate; older Bun crashes every mate.
    if ! bun -e "process.exit(require('node:crypto').X509Certificate ? 0 : 1)" 2>/dev/null; then
      echo "ttyl: your Bun ($(bun --version)) is too old to run mates. Run: bun upgrade" >&2
      exit 1
    fi
    ;;
esac

cd "$root/app"
exec ./node_modules/.bin/tauri "$@"
