# ttyl for iPhone

The phone companion to ttyl. Your mates keep running on the Mac; the phone
watches them over your own Tailscale network and answers for you.

Home is a queue under a honeycomb. The honeycomb is an overview of every
mate, most urgent in the middle, each with a dithered halo for its state
(`App/Dither.metal`: amber for an ask, a turning blue arc while it works, red
for a crash). Under it, what needs you comes first, then what's working, put
off and done. An ask opens on its own review screen with a sticky Deny /
Allow bar. Colours come from the Mac's theme table,
`app/src/lib/themes.json`, which the app bundles: TtylKit's theme engine
mixes them the way the Mac does (`app/src/lib/theme.ts`). Settings ›
Appearance picks the theme, Auto, Light or Dark, the accent and the density.

- `TtylKit/` is the core, Foundation only: the session server's types, the
  live stream reducer, the honeycomb layout and the clip glyphs. `swift test`
  runs its tests on any Mac.
- `App/` is the SwiftUI app: home, the review screen for asks, a mate's
  conversation with its live steps and helpers, workspaces, new mate,
  pairing and settings.

## Run it

```sh
brew install xcodegen
cd ios
xcodegen generate
open ttyl.xcodeproj
```

Pick an iPhone simulator and run. To run on your own iPhone, set your team
in the target's Signing settings (or `DEVELOPMENT_TEAM` in `project.yml`).

Without a Mac to pair with, a Debug build has a made-up one: add `-demo` to
the scheme's launch arguments (and `-demoBriefing` for the "while you were
away" line, `-demoPublishEvery 20` for a new version of release-notes'
artifact every 20 seconds, `-demoOpen m4` to start in release-notes'
conversation, `-demoSettings appearance` to start in Settings ›
Appearance). You can edit and comment on the release notes, and the mate
answers with a version of its own. It never touches the network.

The mic in home's field records a voice message. The phone turns it into
text with Apple's Speech framework, on the phone where it can, and sends
the text the way typed text goes. In the demo, a made-up voice speaks.

CI builds the app for the Simulator on every pull request and uploads it
as the `ttyl-simulator` artifact. Unzip it and drag `ttyl.app` onto a
running Simulator to install it.

The Apple Watch app is designed but not built: [docs/IOS-WATCH.md](../docs/IOS-WATCH.md).

## Pairing

1. Tailscale on the Mac and the phone, signed in to the same account,
   with MagicDNS on (the default).
2. On the Mac: ttyl › Settings › Phone, turn it on, Pair a phone.
3. Scan the QR code with the phone's Camera app or inside ttyl, or type the
   Mac's Tailscale name and the code.

The phone talks to `ttyld` at `http://<mac>.<tailnet>.ts.net:37130`
(`crates/ttyld/src/remote.rs`). Only `*.ts.net` is allowed over plain HTTP,
and that traffic stays inside Tailscale's WireGuard tunnel.

## Share to ttyl

`Share/` is a share extension (`sh.ttyl.phone.share`): text, links, Safari
pages, files and pictures shared from any app go to a workspace on the
paired Mac, where ttyld picks the mate, or to a new mate, with an optional
note. Pictures go as images or as the text Vision reads from them on the
phone. It reads the pairing from the Keychain group `sh.ttyl.shared`, which
the app moves an older pairing into on launch, so it needs a signed build:
the unsigned CI Simulator build can't share the pairing.

## TestFlight

The app is `sh.ttyl.phone` in team `4Q82Y5P7LU`, App Store Connect app
6840314019, with its share extension `sh.ttyl.phone.share` inside.

- **From GitHub:** Actions › TestFlight › Run workflow (or push a tag
  `ios-v0.1.0`). It archives with the iOS 26 SDK, signed ad hoc, then signs
  the export with the cloud-managed distribution certificate through the App
  Store Connect API key (`APPLE_API_KEY`, `APPLE_API_ISSUER`,
  `APPLE_API_KEY_P8`, Admin role) and uploads. The build number is the run
  number. No run creates a certificate.
- **From your Mac:** `xcodegen generate`, open the project, pick
  "Any iOS Device", Product › Archive, then Distribute App › TestFlight &
  App Store. Raise `CURRENT_PROJECT_VERSION` first if CI already used it.

Ready for review: the app icon (`App/Assets.xcassets`, made from
`scripts/app-icon.svg` with `node scripts/make-icon.cjs`), the privacy
manifest (`App/PrivacyInfo.xcprivacy`: no tracking, no collected data,
UserDefaults for settings) and `ITSAppUsesNonExemptEncryption = NO`, so
uploads skip the export compliance question.

Still to come: push notifications and the lock screen Live Activity (APNs
key, relay at push.ttyl.sh, session server phase 4), and HTTPS with
`tailscale cert` before App Store review.

## Languages

The app speaks English and Brazilian Portuguese and follows the phone's
language (iOS Settings › ttyl › Language picks one for ttyl alone). Strings
live in `App/Localizable.xcstrings`, keyed by the English text.
`python3 scripts/check-i18n.py` fails when a string has no pt-BR entry.
