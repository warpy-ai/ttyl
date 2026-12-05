# ttyl on Apple Watch

Status: design only, 2026-12-05. Nothing here is built. There is no watchOS target, no Watch code, and no Watch route in ttyld. This file records the approved design so the build can start from it.

The design is five boards from the iPhone redesign canvas: `WatchHive`, `WatchAsk`, `WatchError`, `WatchGlance` and `WatchVoice`, each 208 × 248 pt on black. The canvas note over them reads "Apple Watch: the hive is the app". The boards are not in this repository.

## What the Watch is for

The Watch shows the honeycomb, lets you answer a yes-or-no ask, restarts a mate that stopped, and sends a short voice message. Reading a conversation, artifacts, settings and pairing stay on the iPhone.

## Screens

### Hive

The home screen is the honeycomb and nothing else.

- The header shows `ttyl` on the left and the needs-you count in amber on the right ("3 need you").
- Mates sit in the honeycomb, most urgent in the middle, in the phone's order. The centre bubble is 48 pt, the first ring 40 pt, and the outer ring 30 pt.
- Each bubble is a dark disc with the mate's glyph in its slot tint. An ask has a 2 pt amber border and an amber `?` badge. An error has a 2 pt red border and a red `!` badge. A stalled mate has a dashed grey border. Settled and put-off mates are dimmed.
- A dashed `+` cell sits at the edge of the comb.
- A white mic button in the bottom-right corner opens **Voice**.

Only ask and error bubbles open a screen: an ask opens **Ask**, an error opens **Error**. The board gives working and settled bubbles, and the `+` cell, no tap.

### Ask

- The header has a back chevron, the mate's name in its tint, and a mic button that replies to that mate by voice.
- Under the header is the mate's bubble with its amber halo.
- The ask's title is in bold ("Push to GitHub?"). The command or input follows in monospace (`git push origin fix/refs-flake`).
- **Deny** and **Allow** fill the bottom as two 44 pt pills. Allow is amber.

A mate that asks a question rather than for an approval gets its answer through the header mic.

### Error

- The header has a back chevron, the mate's name in its tint, and how long ago it stopped ("6m").
- Under the header is the mate's bubble with its red halo, then "Stopped" in bold and one line of why ("Exit 137 on Blog index pagination. Work so far is kept.").
- One **Restart** pill fills the bottom.

### Voice

- The header has a back chevron and a **To** chip. Tapping the chip moves to the next target: each workspace (a coloured dot and its name), a mate, then **New mate**.
- A caption under the header says what the target does: "Workspace · ttyl picks the mate", "Mate · in ttyl", or "Starts a mate in ttyl".
- A 44 pt orb in the target's colour holds a mic glyph. Its halo breathes with your voice.
- The transcript appears live under the orb, with the words not yet settled in grey.
- **Cancel** and **Send** fill the bottom.

After **Send**, the orb turns green with a check mark. The caption says where the message went ("Routed to code", "Sent to code", or "Started a mate in ttyl"), and one **Say more** pill replaces the two.

Voice is text on the wire. The Watch sends the transcript as an ordinary message, the same way the iPhone's voice row does. ttyld never receives audio.

### Smart Stack and complication

- **Smart Stack widget:** a small honeycomb of 13 pt dots with their halos, then `ttyl`, the needs-you count ("3 need you") and the oldest ask ("code asks · 1m").
- **Circular complication:** the needs-you count in amber over `TTYL`, with a faint amber halo. The board sets a breakdown beside it: "2 asks", "1 error" and "2 working".

## The dither and the orb states

Every halo is the phone's dithered glow drawn in 2 pt cells (the phone's honeycomb uses 3 pt). A cell is lit when the glow's opacity at its centre beats the 8 × 8 Bayer threshold, as in [`Dither.metal`](../ios/App/Dither.metal). The board animates at 30 fps. With Reduce Motion on, it draws one still frame.

The hive states use the same numbers as the `halos` function in [`HoneycombView.swift`](../ios/App/Views/HoneycombView.swift). In the table, `r` is the bubble's radius and `t` is the time in seconds.

| State | Colour | Shape |
| --- | --- | --- |
| Ask | `Theme.ask` | A glow out to `r × (1.85 + 0.2 sin(2πt / 1.6))` that breathes every 1.6 s, opacity 0.82 |
| Error | `Theme.error` | A still glow out to `1.7 r`, opacity 0.75 |
| Stalled | `Theme.dim` | A still glow out to `1.35 r`, opacity 0.5 (the phone's `reply` glow) |
| Working | `Theme.running` | A comet on a circle of `1.3 r` with a 120° tail, one turn every 1.4 s, opacity 0.8 |
| Settled, put off | none | No halo. The bubble is dimmed |
| Voice, listening | The target's colour | A glow out to `r × (1.45 + 0.75 × level)`, opacity 0.85. `level` is the mic level from 0 to 1 |
| Voice, sent | `Theme.ok` | A still glow out to `1.6 r`, opacity 0.7 |

The boards use the canvas's dark colours. The build uses the app's own tokens from [`Theme.swift`](../ios/App/Theme.swift).

## Data each screen needs

Every screen reads the same `Board` the phone builds ([`Board.swift`](../ios/TtylKit/Sources/TtylKit/Board.swift)). The routes below are all on ttyld's phone allowlist (`allowed` in [`remote.rs`](../crates/ttyld/src/remote.rs)).

| Screen | Data | Source today |
| --- | --- | --- |
| Hive | Mates in order, each bubble's state, the needs-you count | `Client.mates()` (`GET /v1/mates`) and `Client.approvals()` (`GET /v1/approvals`), then `Board.byPriority`, `Board.bubble(of:)`, `Board.needsYouCount` |
| Hive | Glyph and tint per mate | `Glyph.shapes(slot:)`, `Glyph.tint(slot:)` from `Mate.slot` |
| Ask | The ask and its mate | `Board.approval(for:)`: `toolName`, `description`, `inputPreview` |
| Ask | Deny and Allow | `Client.answer(approval:_:)` (`POST /v1/approvals/{id}`) |
| Error | Why and since when | `Mate.statusNote`, `Mate.statusSince` |
| Error | Restart | `Client.restart(_:)` (`POST /v1/mates/{id}/restart`) |
| Voice | Targets | `Client.workspaces()` (`GET /v1/workspaces`) for names, `Mate.label` for mates |
| Voice | Send | `Client.send(_:)` (`POST /v1/messages`) with `SendMessage(ask:project:)` for a workspace, `SendMessage(to:text:)` for a mate, `SendMessage(newMate:workspace:model:)` for a new mate |
| Voice | Where it went | `SendResult.deliveries` and `SendResult.created`. For a workspace, `SendResult.route` is still `deciding` |
| Smart Stack | Counts, the oldest ask and its age | The same `Board`: `byPriority`, `bubble(of:)`, `statusSince` |

The board's ask title ("Push to GitHub?") is sample copy. ttyld sends no short title, so use the phone's `ReviewView.askLine(_:)`, which falls back to `ReviewView.title(_:)`, a title from the tool's category.

## What is missing

- **Live updates.** The phone follows `GET /v1/stream`, a WebSocket. watchOS blocks WebSockets for ordinary apps ([TN3135](https://developer.apple.com/documentation/technotes/tn3135-low-level-networking-on-watchos)), so the Watch must poll the HTTP routes above or get its board from the phone.
- **Where a routed message went.** "Routed to code" needs the route's final mate. Only the stream's route events carry it. ttyld has no `GET /v1/routes/{id}`.
- **Workspace colours.** The Voice board gives each workspace a coloured dot. `Workspace` has `n`, `name`, `mates` and `lead`, and no colour.
- **Transcription.** The Speech framework is not on watchOS: neither `SFSpeechRecognizer` nor `SpeechAnalyzer` lists it.
- **Push.** Notifications reach a device only while the iPhone app runs ([`Notifications.swift`](../ios/App/Notifications.swift)). Pushes wait for the APNs relay in [the iPhone README](../ios/README.md).

## Open questions for the build

1. **Target setup.** Add a watchOS app target to [`project.yml`](../ios/project.yml), embedded in `sh.ttyl.phone`, and a widget extension for the Smart Stack and the complication. TtylKit is Foundation only, but [`Package.swift`](../ios/TtylKit/Package.swift) lists only iOS and macOS. Which watchOS version is the floor?
2. **How the Watch gets the pairing.** The phone keeps its `Pairing` in the Keychain as this-device-only ([`Keychain.swift`](../ios/App/Keychain.swift)), so the Watch cannot read it. Does the phone hand its token over with WatchConnectivity, so ttyld sees one device? Or does the Watch pair as its own device, which the Mac can then remove alone?
3. **How the Watch reaches the Mac.** ttyld listens only on Tailscale addresses and checks the caller with `tailscale whois`. Tailscale has no watchOS app. It is not yet tested whether a Watch request through its paired iPhone uses the phone's tunnel. Away from the phone, the Watch cannot reach the tailnet at all. Should every call go through the iPhone app with WatchConnectivity instead?
4. **Voice.** System dictation works on the Watch but shows its own sheet, not the orb and the live transcript. Recording on the Watch and transcribing on the phone keeps the design but needs the phone nearby. Which one?
5. **Complications.** Widgets do not animate, so each halo is a still frame. How often does the widget refresh without a stream or a push, and from which data: the Watch's own poll or the phone?
6. **Notifications.** The phone's approval notification already carries **Allow** and **Deny**, and iOS shows it on the Watch while the iPhone is locked. Does the Watch app need its own notification view with the orb, or is the system one enough until the APNs relay exists?
7. **Taps the boards leave open.** What do a working bubble, a settled bubble and the `+` cell do?
