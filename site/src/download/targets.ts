// Every file the download page offers, by a stable id. /download/<id> on the
// site sends the browser to that file of the latest release, so a link never
// goes stale when the version changes. `api/download.ts` reads this table too.
// The names are the ones scripts/release-build.sh gives the release's files.

const RELEASE = 'https://github.com/warpy-ai/ttyl/releases/download'

export const TARGETS: Record<string, (version: string) => string> = {
  'macos-arm64': (v) => `ttyl_${v}_aarch64.dmg`,
  'macos-x64': (v) => `ttyl_${v}_x64.dmg`,
  'windows-x64': (v) => `ttyl_${v}_x64-setup.exe`,
  'windows-arm64': (v) => `ttyl_${v}_arm64-setup.exe`,
  'linux-deb': (v) => `ttyl_${v}_amd64.deb`,
  'linux-deb-arm64': (v) => `ttyl_${v}_arm64.deb`,
  'linux-appimage': (v) => `ttyl_${v}_x86_64.AppImage`,
  'linux-appimage-arm64': (v) => `ttyl_${v}_aarch64.AppImage`,
  'cli-macos-arm64': (v) => `ttyl-cli_${v}_aarch64-apple-darwin.tar.gz`,
  'cli-macos-x64': (v) => `ttyl-cli_${v}_x86_64-apple-darwin.tar.gz`,
  'cli-linux-x64': (v) => `ttyl-cli_${v}_x86_64-unknown-linux-gnu.tar.gz`,
  'cli-linux-arm64': (v) => `ttyl-cli_${v}_aarch64-unknown-linux-gnu.tar.gz`,
  'cli-windows-x64': (v) => `ttyl-cli_${v}_x86_64-pc-windows-msvc.zip`,
  'cli-windows-arm64': (v) => `ttyl-cli_${v}_aarch64-pc-windows-msvc.zip`,
}

/** Where a target's file lives in the release of `version` (no leading v), or undefined for an unknown id. */
export function urlFor(id: string, version: string): string | undefined {
  const name = Object.hasOwn(TARGETS, id) ? TARGETS[id] : undefined
  return name && `${RELEASE}/v${version}/${name(version)}`
}
