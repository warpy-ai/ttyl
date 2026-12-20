---
title: Releases
description: How ttyl builds are made: tag a version, and CI builds the desktop app for macOS, Windows and Linux and attaches it to the GitHub release.
---

## Cut a release

Push a tag that starts with `v`:

```sh
git tag v0.1.0-beta.2
git push origin v0.1.0-beta.2
```

The Release workflow (`.github/workflows/release.yml`) builds on `macos-15` and `macos-15-intel` (macOS), `ubuntu-22.04` and `ubuntu-22.04-arm` (Linux), and `windows-latest` and `windows-11-arm` (Windows), then attaches to that tag's GitHub release:

| File | What |
| --- | --- |
| `.dmg`, `.app.zip` (macOS), `-setup.exe` (Windows), `.deb`, `.AppImage` (Linux), `.pkg.tar.zst` (Arch) | The app. Exact names are in the [installation table](/docs/installation/) |
| `ttyl-cli_<version>_<target>.tar.gz` (`.zip` on Windows) | `ttyl` and `ttyld` on their own |
| `SHA256SUMS.txt` | Checksums |

- The version comes from the tag.
- A tag with a `-` (`v0.1.0-beta.1`) becomes a **prerelease**.
- To rebuild an existing tag, run the workflow by hand with its name.

## Build locally

```sh
sh scripts/release-build.sh                       # host target
sh scripts/release-build.sh x86_64-apple-darwin   # or name one
ls dist/release/
```

## What's in the bundle

The macOS bundle:

```text
ttyl.app/Contents/
  MacOS/ttyl                    the app
  MacOS/ttyld                   the daemon
  MacOS/ttyl-worker             the mate worker, compiled with Bun
```

Claude Code and the other coding agents come from the user's machine, not the bundle. The user doesn't need Bun.

## Signing and notarization

Without Apple secrets the builds are ad-hoc signed and not notarized (users right-click › Open the first time). Add these repository secrets to turn signing and notarization on:

| Secret | What |
| --- | --- |
| `APPLE_CERTIFICATE` | Base64 of a Developer ID Application `.p12` |
| `APPLE_CERTIFICATE_PASSWORD` | Its password |
| `APPLE_SIGNING_IDENTITY` | `Developer ID Application: Name (TEAMID)` |
| `APPLE_API_KEY`, `APPLE_API_ISSUER`, `APPLE_API_KEY_P8` | App Store Connect API key (preferred) |
| `APPLE_ID`, `APPLE_PASSWORD`, `APPLE_TEAM_ID` | Or an Apple ID with an app-specific password |
