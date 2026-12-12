#!/bin/sh
# Build a release copy of ttyl for one target.
#
#   sh scripts/release-build.sh [target] [version]
#
# Targets: aarch64-apple-darwin and x86_64-apple-darwin build the Mac app;
# x86_64-unknown-linux-gnu and aarch64-unknown-linux-gnu build the Linux
# app as a .deb and an AppImage, on a machine of that architecture with
# Tauri's Linux libraries installed (.github/workflows/release.yml lists
# them). x86_64-pc-windows-msvc and aarch64-pc-windows-msvc build the
# Windows app as a per-user NSIS installer, in Git Bash on Windows. Every
# target also gets a CLI archive (a .zip on Windows, a tarball elsewhere).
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
# Apple Silicon but makes Gatekeeper ask the first time. Windows builds are
# unsigned, so SmartScreen warns before the first run; signing would go in
# the overlay below as bundle.windows.signCommand.
#
# Updates: with TAURI_SIGNING_PRIVATE_KEY set, the Mac .app.tar.gz, the
# AppImage and the setup .exe each get a .sig, and the release's publish
# job writes latest.json from them (scripts/updater-manifest.ts).
#
# Results go to dist/release/: the .dmg, a zipped .app and a CLI tarball
# (on Linux: the .deb, the AppImage and a CLI tarball; on Windows: the
# setup .exe and a CLI zip).
set -eu

here=$(cd "$(dirname "$0")" && pwd)
root=$(cd "$here/.." && pwd)

target=${1:-$(rustc -vV | awk '/^host:/ {print $2}')}
version=${2:-$(sed -n 's/^  "version": "\(.*\)",$/\1/p' "$root/app/src-tauri/tauri.conf.json")}
case "$target" in
  aarch64-apple-darwin) os=macos arch=aarch64 bun_target=bun-darwin-arm64 ;;
  x86_64-apple-darwin) os=macos arch=x64 bun_target=bun-darwin-x64 ;;
  x86_64-unknown-linux-gnu) os=linux arch=x86_64 deb_arch=amd64 bun_target=bun-linux-x64 ;;
  aarch64-unknown-linux-gnu) os=linux arch=aarch64 deb_arch=arm64 bun_target=bun-linux-arm64 ;;
  x86_64-pc-windows-msvc) os=windows arch=x64 bun_target=bun-windows-x64 ;;
  aarch64-pc-windows-msvc) os=windows arch=arm64 bun_target=bun-windows-arm64 ;;
  *) echo "release-build: unsupported target $target" >&2; exit 1 ;;
esac
exe=
[ "$os" = windows ] && exe=.exe
export COPYFILE_DISABLE=1
# CI passes every signing secret, set or not. Tauri acts on a variable
# that exists even when it's empty, so drop the empty ones.
for v in APPLE_CERTIFICATE APPLE_CERTIFICATE_PASSWORD APPLE_SIGNING_IDENTITY \
  APPLE_API_KEY APPLE_API_ISSUER APPLE_API_KEY_PATH APPLE_ID APPLE_PASSWORD APPLE_TEAM_ID \
  TAURI_SIGNING_PRIVATE_KEY TAURI_SIGNING_PRIVATE_KEY_PASSWORD; do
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

# With the updater's private key (docs/RELEASING.md) a bundle gets a .sig
# beside it, which the app checks before it installs an update.
updater_sign() {
  [ -n "${TAURI_SIGNING_PRIVATE_KEY:-}" ] || return 0
  sh "$here/tauri.sh" signer sign "$1"
  test -f "$1.sig" || { echo "release-build: signing $1 made no .sig" >&2; exit 1; }
}

# What the app carries beside itself. ttyl-preview renders with the Mac's
# WebKit, so only the Mac has it.
helpers="ttyld ttyl ttyl-worker"
[ "$os" = macos ] && helpers="$helpers ttyl-preview"
cp "$root/channel/dist/ttyl-worker$exe" "$bin_dir/ttyl-worker$exe"
if [ "$os" = macos ]; then
  echo "release-build: ttyl-preview for $target"
  sh "$here/build-preview.sh" "$target" "$bin_dir/ttyl-preview"
fi
mkdir -p "$root/app/src-tauri/binaries"
for h in $helpers; do
  cp "$bin_dir/$h$exe" "$root/app/src-tauri/binaries/$h-$target$exe"
done

echo "release-build: the app, version $version"
(cd "$root/app" && bun install --frozen-lockfile)
overlay=$(mktemp -t ttyl-release.XXXXXX)
shim=
trap 'rm -rf "$overlay" ${shim:+"$shim"}' EXIT
# The release overlay plus the version from the tag. macOS bundle versions
# are numbers only, so a prerelease (0.1.0-beta.1) bundles as 0.1.0; the
# file names keep the full version.
bundle_version=${version%%-*}
bun -e '
const fs = require("fs");
const [root, version, helpers, os, overlay] = process.argv.slice(-5);
const base = JSON.parse(fs.readFileSync(root + "/app/src-tauri/tauri.release.conf.json", "utf8"));
base.version = version;
base.bundle.externalBin = helpers.split(" ").map((h) => "binaries/" + h);
if (os !== "macos") {
  // The .lproj folder names the Mac app in Finder; null drops it.
  base.bundle.resources = null;
  delete base.bundle.macOS;
}
fs.writeFileSync(overlay, JSON.stringify(base));
' "$root" "$bundle_version" "$helpers" "$os" "$overlay"
case "$os" in
  macos) bundles=app,dmg verbose= ;;
  # NO_STRIP: the AppImage bundler's own strip can't read binaries from
  # newer toolchains, and stripping would break the Bun-compiled
  # ttyl-worker anyway. --verbose shows what the bundler ran if it fails.
  linux) bundles=deb,appimage verbose=--verbose; export NO_STRIP=true ;;
  # Tauri's defaults: a per-user install in %LOCALAPPDATA%\ttyl (no
  # administrator), and a WebView2 bootstrapper that downloads the runtime
  # only on a Windows that lacks it.
  windows) bundles=nsis verbose= ;;
esac
# whisper.cpp refuses MSVC on ARM64, so build it with clang-cl under Ninja.
# whisper-rs-sys hands every CMAKE_* variable to CMake, and the cmake crate
# takes its generator from CMAKE_GENERATOR. clang-cl, unlike cl, refuses
# C++ `try` without /EHsc; the cmake crate builds CMAKE_CXX_FLAGS from the
# cc crate, which reads CXXFLAGS_<target>. Spelled -EHsc: Git Bash rewrites
# a leading / into a path when it hands the variable to a Windows program.
if [ "$target" = aarch64-pc-windows-msvc ]; then
  export CMAKE_GENERATOR=Ninja CMAKE_C_COMPILER=clang-cl CMAKE_CXX_COMPILER=clang-cl
  export CXXFLAGS_aarch64_pc_windows_msvc=-EHsc
fi
if [ "$os" = linux ]; then
  # The AppImage bundler runs ldd on every program in the bundle to copy
  # its libraries, and aborts when ldd fails. On aarch64 ldd fails on the
  # Bun-compiled ttyl-worker, which needs nothing but the system's libc.
  # This ldd answers "no libraries" for the worker and is ldd otherwise.
  shim=$(mktemp -d)
  real_ldd=$(command -v ldd)
  cat > "$shim/ldd" <<EOF
#!/bin/sh
"$real_ldd" "\$@" && exit 0
code=\$?
case "\$*" in
  *ttyl-worker*) echo "release-build: ldd failed on \$* (\$code); bundling no libraries for it" >&2; exit 0 ;;
esac
exit \$code
EOF
  chmod +x "$shim/ldd"
  PATH="$shim:$PATH"
  export PATH
fi
# shellcheck disable=SC2086
# The app compares updates against the full version, prerelease included
# (updates.rs); the bundle only carries the numbers.
export TTYL_APP_VERSION="$version"
sh "$here/tauri.sh" build --target "$target" --bundles "$bundles" --config "$overlay" $verbose

cli_tarball() {
  cli=$(mktemp -d)
  for h in $helpers; do cp "$bin_dir/$h" "$cli/"; done
  # shellcheck disable=SC2086
  tar -C "$cli" -czf "$out/ttyl-cli_${version}_${target}.tar.gz" $helpers
  rm -rf "$cli"
}

if [ "$os" = windows ]; then
  bundle="${CARGO_TARGET_DIR:-$root/app/src-tauri/target}/$target/release/bundle"
  setup=$(ls "$bundle"/nsis/*-setup.exe | head -n 1)
  cp "$setup" "$out/ttyl_${version}_${arch}-setup.exe"
  updater_sign "$out/ttyl_${version}_${arch}-setup.exe"

  # Windows' own tar writes and reads zips; Git Bash's tar can't.
  wtar="$(cygpath -S)/tar.exe"
  zip="$out/ttyl-cli_${version}_${target}.zip"
  cli=$(mktemp -d)
  files=
  for h in $helpers; do cp "$bin_dir/$h.exe" "$cli/"; files="$files $h.exe"; done
  rm -f "$zip"
  # shellcheck disable=SC2086
  "$wtar" -a -cf "$zip" -C "$cli" $files
  rm -rf "$cli"

  # Fail if the zip's tools don't start.
  unzipped=$(mktemp -d)
  "$wtar" -xf "$zip" -C "$unzipped"
  "$unzipped/ttyld.exe" --version
  "$unzipped/ttyl.exe" --version
  worker_loads "$unzipped/ttyl-worker.exe"
  rm -rf "$unzipped"
  echo "release-build: done"
  ls -l "$out"
  exit 0
fi

if [ "$os" = linux ]; then
  bundle="${CARGO_TARGET_DIR:-$root/app/src-tauri/target}/$target/release/bundle"
  deb=$(ls "$bundle"/deb/*.deb | head -n 1)
  appimage=$(ls "$bundle"/appimage/*.AppImage | head -n 1)

  # Fail early if either package is missing the app or what ttyld needs
  # to start mates. The app looks for ttyld beside itself (usr/bin).
  listing=$(dpkg-deb -c "$deb")
  echo "$listing" | grep 'usr/bin/' || true
  for f in ttyl-app $helpers; do
    echo "$listing" | grep -Eq "[ /]usr/bin/$f\$" ||
      { echo "release-build: the .deb has no usr/bin/$f" >&2; exit 1; }
  done
  debroot=$(mktemp -d)
  dpkg-deb -x "$deb" "$debroot"
  worker_loads "$debroot/usr/bin/ttyl-worker"
  rm -rf "$debroot"

  # The bundler rewrites every program's library path in place. That
  # breaks the Bun-compiled worker, which finds its JavaScript by offsets
  # in its own file (on aarch64 it then crashes at start). Put the
  # untouched worker back and pack the AppImage again, with the bundler's
  # own packer.
  appdir="$bundle/appimage/ttyl.AppDir"
  cp "$bin_dir/ttyl-worker" "$appdir/usr/bin/ttyl-worker"
  packer=$(ls "$bundle"/appimage/tools/linuxdeploy-plugin-appimage*.AppImage | head -n 1)
  rm -f "$appimage"
  (cd "$bundle/appimage" && APPIMAGE_EXTRACT_AND_RUN=1 ARCH="$arch" \
    OUTPUT="$appimage" LDAI_OUTPUT="$appimage" "$packer" --appdir "$appdir")
  test -f "$appimage" || { echo "release-build: repacking the AppImage made no file" >&2; exit 1; }

  unpacked=$(mktemp -d)
  chmod +x "$appimage"
  (cd "$unpacked" && "$appimage" --appimage-extract >/dev/null)
  for f in ttyl-app $helpers; do
    test -x "$unpacked/squashfs-root/usr/bin/$f" ||
      { echo "release-build: the AppImage has no usr/bin/$f" >&2; exit 1; }
  done
  "$unpacked/squashfs-root/usr/bin/ttyld" --version >/dev/null
  cmp "$bin_dir/ttyl-worker" "$unpacked/squashfs-root/usr/bin/ttyl-worker"
  worker_loads "$unpacked/squashfs-root/usr/bin/ttyl-worker"
  rm -rf "$unpacked"

  cp "$deb" "$out/ttyl_${version}_${deb_arch}.deb"
  cp "$appimage" "$out/ttyl_${version}_${arch}.AppImage"
  updater_sign "$out/ttyl_${version}_${arch}.AppImage"
  cli_tarball
  echo "release-build: done"
  ls -l "$out"
  exit 0
fi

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
if [ -n "${TAURI_SIGNING_PRIVATE_KEY:-}" ]; then
  tar -C "$(dirname "$app")" -czf "$out/ttyl_${version}_${arch}.app.tar.gz" ttyl.app
  updater_sign "$out/ttyl_${version}_${arch}.app.tar.gz"
fi
cli_tarball
echo "release-build: done"
ls -l "$out"
