#!/bin/sh
# Build a release copy of ttyl for one target.
#
#   sh scripts/release-build.sh [target] [version]
#
# Targets: aarch64-apple-darwin and x86_64-apple-darwin build the Mac app;
# x86_64-unknown-linux-gnu and aarch64-unknown-linux-gnu build the CLI
# tarball alone (ttyl, ttyld and ttyl-worker), on a machine of that
# architecture. There is no Linux desktop app yet.
#
# The app bundle carries ttyld, ttyl-preview (the helper it renders a
# mate's preview with) and ttyl-worker (the channel and the Agent SDK
# worker, compiled with Bun), all in Contents/MacOS, where ttyld looks for
# the worker beside itself. The owner needs no Bun; Claude Code and the
# other coding agents still come from their machine.
#
# Signing: with APPLE_SIGNING_IDENTITY (and APPLE_CERTIFICATE on CI) Tauri
# signs with the hardened runtime, and with APPLE_API_* or APPLE_ID it also
# notarizes. Without them the build is ad-hoc signed ("-"), which runs on
# Apple Silicon but makes Gatekeeper ask the first time.
#
# Results go to dist/release/: the .dmg, a zipped .app and a CLI tarball
# (on Linux, the CLI tarball).
set -eu

here=$(cd "$(dirname "$0")" && pwd)
root=$(cd "$here/.." && pwd)

target=${1:-$(rustc -vV | awk '/^host:/ {print $2}')}
version=${2:-$(sed -n 's/^  "version": "\(.*\)",$/\1/p' "$root/app/src-tauri/tauri.conf.json")}
case "$target" in
  aarch64-apple-darwin) os=macos arch=aarch64 bun_target=bun-darwin-arm64 ;;
  x86_64-apple-darwin) os=macos arch=x64 bun_target=bun-darwin-x64 ;;
  x86_64-unknown-linux-gnu) os=linux arch=x64 bun_target=bun-linux-x64 ;;
  aarch64-unknown-linux-gnu) os=linux arch=aarch64 bun_target=bun-linux-arm64 ;;
  *) echo "release-build: unsupported target $target" >&2; exit 1 ;;
esac
export COPYFILE_DISABLE=1
# CI passes every signing secret, set or not. Tauri acts on a variable
# that exists even when it's empty, so drop the empty ones.
for v in APPLE_CERTIFICATE APPLE_CERTIFICATE_PASSWORD APPLE_SIGNING_IDENTITY \
  APPLE_API_KEY APPLE_API_ISSUER APPLE_API_KEY_PATH APPLE_ID APPLE_PASSWORD APPLE_TEAM_ID; do
  eval "[ -n \"\${$v:-}\" ]" || unset "$v"
done
: "${APPLE_SIGNING_IDENTITY:=-}"
export APPLE_SIGNING_IDENTITY

out="$root/dist/release"
mkdir -p "$out"
rustup target add "$target" >/dev/null 2>&1 || true

echo "release-build: ttyld and the ttyl CLI for $target"
(cd "$root" && cargo build --release --locked --target "$target" -p ttyld --bins)
bin_dir="${CARGO_TARGET_DIR:-$root/target}/$target/release"

echo "release-build: ttyl-worker for $bun_target"
(cd "$root/channel" && bun install --frozen-lockfile && bun run build --target="$bun_target")

# A worker that loads stops on the TTYL_ENV_FILE a mate would give it.
worker_loads() {
  smoke=$(env -i PATH=/usr/bin:/bin "$1" sdk 2>&1 >/dev/null || true)
  case "$smoke" in
    *"TTYL_ENV_FILE is not set"*) ;;
    *) echo "release-build: ttyl-worker sdk didn't load: $smoke" >&2; exit 1 ;;
  esac
}

# Linux: the CLI tarball is the whole release. ttyl-preview renders with
# the Mac's WebKit, so it isn't in it.
if [ "$os" = linux ]; then
  worker_loads "$root/channel/dist/ttyl-worker"
  "$bin_dir/ttyl" --version >/dev/null
  "$bin_dir/ttyld" --version >/dev/null
  cli=$(mktemp -d)
  cp "$bin_dir/ttyl" "$bin_dir/ttyld" "$root/channel/dist/ttyl-worker" "$cli/"
  tar -C "$cli" -czf "$out/ttyl-cli_${version}_${target}.tar.gz" ttyl ttyld ttyl-worker
  rm -rf "$cli"
  echo "release-build: done"
  ls -l "$out"
  exit 0
fi

mkdir -p "$root/app/src-tauri/binaries"
cp "$bin_dir/ttyld" "$root/app/src-tauri/binaries/ttyld-$target"
cp "$bin_dir/ttyl" "$root/app/src-tauri/binaries/ttyl-$target"
cp "$root/channel/dist/ttyl-worker" "$root/app/src-tauri/binaries/ttyl-worker-$target"

echo "release-build: ttyl-preview for $target"
sh "$here/build-preview.sh" "$target" "$bin_dir/ttyl-preview"
cp "$bin_dir/ttyl-preview" "$root/app/src-tauri/binaries/ttyl-preview-$target"

echo "release-build: the app, version $version"
(cd "$root/app" && bun install --frozen-lockfile)
overlay=$(mktemp -t ttyl-release.XXXXXX)
trap 'rm -f "$overlay"' EXIT
# The release overlay plus the version from the tag. macOS bundle versions
# are numbers only, so a prerelease (0.1.0-beta.1) bundles as 0.1.0; the
# file names keep the full version.
bundle_version=${version%%-*}
bun -e "
const base = JSON.parse(require('fs').readFileSync('$root/app/src-tauri/tauri.release.conf.json', 'utf8'));
base.version = '$bundle_version';
require('fs').writeFileSync('$overlay', JSON.stringify(base));
"
sh "$here/tauri.sh" build --target "$target" --bundles app,dmg --config "$overlay"

# tauri.sh may have moved the app's target dir (repo on exFAT); look there too.
bundle=
for t in "${CARGO_TARGET_DIR:-}" "$root/app/src-tauri/target" "$HOME/Library/Caches/ttyl"/target-*; do
  if [ -n "$t" ] && [ -d "$t/$target/release/bundle/macos/ttyl.app" ]; then
    bundle="$t/$target/release/bundle"
    break
  fi
done
[ -n "$bundle" ] || { echo "release-build: can't find the built ttyl.app" >&2; exit 1; }
app="$bundle/macos/ttyl.app"
dmg=$(ls "$bundle"/dmg/*.dmg | head -n 1)

# Fail early if the bundle is missing what ttyld needs to start mates.
test -x "$app/Contents/MacOS/ttyld"
test -x "$app/Contents/MacOS/ttyl"
test -x "$app/Contents/MacOS/ttyl-preview"
test -x "$app/Contents/MacOS/ttyl-worker"
codesign --verify --deep --strict "$app"

# Fail if the signed worker can't load. Under the hardened runtime Bun's
# JIT needs com.apple.security.cs.allow-jit (Entitlements.plist); without
# it the SDK role dies on SharedArrayBuffer.
worker="$app/Contents/MacOS/ttyl-worker"
codesign -d --entitlements - "$worker" 2>&1 | grep -q com.apple.security.cs.allow-jit ||
  { echo "release-build: ttyl-worker isn't signed with allow-jit" >&2; exit 1; }
worker_loads "$worker"

# Fail if Finder didn't style the .dmg (on CI that needs
# TAURI_BUNDLER_DMG_IGNORE_CI=true): it must carry the background and the
# .DS_Store that holds the window size and icon positions.
mnt=$(mktemp -d)
hdiutil attach "$dmg" -readonly -nobrowse -noautoopen -mountpoint "$mnt" >/dev/null
styled=1
test -f "$mnt/.background/background.tiff" || styled=0
test -f "$mnt/.DS_Store" || styled=0
hdiutil detach "$mnt" >/dev/null || hdiutil detach -force "$mnt" >/dev/null
[ "$styled" = 1 ] || { echo "release-build: the .dmg has no installer background or layout" >&2; exit 1; }

cp "$dmg" "$out/ttyl_${version}_${arch}.dmg"
ditto -c -k --sequesterRsrc --keepParent "$app" "$out/ttyl_${version}_${arch}.app.zip"
cli=$(mktemp -d)
cp "$bin_dir/ttyl" "$bin_dir/ttyld" "$bin_dir/ttyl-preview" "$root/channel/dist/ttyl-worker" "$cli/"
tar -C "$cli" -czf "$out/ttyl-cli_${version}_${target}.tar.gz" ttyl ttyld ttyl-preview ttyl-worker
rm -rf "$cli"
echo "release-build: done"
ls -l "$out"
