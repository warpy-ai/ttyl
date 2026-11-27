# ttyl for iPhone

The phone companion to ttyl. Your mates keep running on the Mac; the phone
watches them over your own Tailscale network and answers for you. Design:
the "ttyl for iPhone" canvas (floating honeycomb home).

- `TtylKit/` is the core, Foundation only: the session server's types, the
  live stream reducer, the honeycomb layout and the clip glyphs. `swift test`
  runs its tests on any Mac.
- `App/` is the SwiftUI app: home honeycomb, a mate's conversation and
  helpers, approvals, workspaces, new mate, pairing and settings.

## Run it

```sh
brew install xcodegen
cd ios
xcodegen generate
open ttyl.xcodeproj
```

Pick an iPhone simulator and run. To run on your own iPhone, set your team
in the target's Signing settings (or `DEVELOPMENT_TEAM` in `project.yml`).

CI builds the app for the Simulator on every pull request and uploads it
as the `ttyl-simulator` artifact. Unzip it and drag `ttyl.app` onto a
running Simulator to install it.

## Pairing

1. Tailscale on the Mac and the phone, signed in to the same account,
   with MagicDNS on (the default).
2. On the Mac: ttyl › Settings › Phone, turn it on, Pair a phone.
3. Scan the QR code with the phone's Camera app or inside ttyl, or type the
   Mac's Tailscale name and the code.

The phone talks to `ttyld` at `http://<mac>.<tailnet>.ts.net:37130`
(docs/SPEC.md, "Remote access"). Only `*.ts.net` is allowed over plain HTTP,
and that traffic stays inside Tailscale's WireGuard tunnel.

## Needs the Apple Developer team

- Running on a real iPhone, TestFlight and the App Store (signing).
- Push notifications and the lock screen Live Activity (APNs key, relay at
  push.ttyl.sh, session server phase 4). Until then notifications show
  while the app is open or recently used.
- HTTPS with `tailscale cert` for the App Store review.

## Languages

The app speaks English and Brazilian Portuguese and follows the phone's
language (iOS Settings › ttyl › Language picks one for ttyl alone). Strings
live in `App/Localizable.xcstrings`, keyed by the English text; see
docs/I18N.md. `python3 scripts/check-i18n.py` fails when a string has no
pt-BR entry.
