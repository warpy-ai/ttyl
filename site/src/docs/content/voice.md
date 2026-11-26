---
title: Voice
description: Talk to mates with push-to-talk or open mic, transcribed on your Mac, and have them read replies aloud.
---

Speech is transcribed **on your Mac** with whisper.cpp. Audio is never stored or sent anywhere. The model (about 140 MB) downloads the first time you use voice.

## Modes

| Mode | Start | Stop | Send |
| --- | --- | --- | --- |
| Off | – | – | – |
| Push-to-talk | Hold [[⌃⌥Space]] or the mic button | Release | 600 ms after release; [[Esc]] cancels |
| Open mic | [[⌥⌘V]], the menu bar, or [[⌥]]-click the mic | Toggle again, lock the screen, or 10 minutes of silence | Each utterance, after a 700 ms pause |

Switch modes from **Voice** in the menu bar menu. While the mic is live, the bar shows a pulsing orb and the menu bar icon a red dot.

## The flow

1. **Listening**: the orb pulses with your voice.
2. **Partial transcript**: words appear in the field, dimmed.
3. **Final transcript**: routing is applied and target chips appear.
4. **Send window**: a thin countdown along the bar's bottom edge. [[Esc]] cancels; any key starts editing instead.
5. **Sent**: briefly `→ #3 research`, then the field clears.

## Routing by voice

Voice uses the same rules as [typing](/docs/talking-to-mates/), plus three for speech:

```text
"research check my PRs"        a leading name works without a comma ("hey" / "OK" are ignored)
"everyone, stand-up"           "everyone", "all of you" or "all mates" means @all
"number three, run the tests"  a leading number means #3 (open mates only)
```

- **Follow-ups** (open mic): for 20 seconds after an utterance routes to a mate, the next ones go to the same mate without its name. A countdown ring on its chip shows the window.
- **Unaddressed speech** (open mic): an utterance with no name, outside a follow-up window, never starts a mate. It waits in a review tray above the bar; click to send, or let it fade after 30 seconds. Stray room conversation never becomes work.

## Words to listen for

Whisper is told what to expect before every transcript: `ttyl`, your open mates' names, and your own list from **Settings › Voice & alerts › Words to listen for** (comma-separated, up to 60):

```text
Tauri, ttyld, LIN-42, pstack, Kubernetes, Priya
```

It's a hint, not a filter: anything else you say still comes through.

## Spoken replies

| Mode | What is read aloud |
| --- | --- |
| Off | Nothing on its own. `▶` on a reply still reads it. |
| When I talk (default) | Replies to something you *said*, up to about 400 characters. Typed messages get quiet replies. |
| Short | A sentence or two of every reply. Routines stay quiet. |
| Everything | Every reply, routines included, up to about a minute. |

- Code blocks and tables become "The code is in the box."; links read their words.
- With several mates open, the name comes first: "research says: …". One voice at a time.
- Starting push-to-talk, or **Stop speaking** in the menu bar, stops it mid-sentence. Open mic ignores audio while a mate speaks.
- Nothing is spoken while the screen is locked.

### Voices

- **Mac voices** (default): spoken by macOS, nothing leaves the Mac. Each mate gets a different voice, preferring Premium and Enhanced ones.
- **OpenAI** or **ElevenLabs** (opt in): better voices, but the spoken text goes to that provider. Keys live in the macOS Keychain.
- Pick a voice per mate under **Settings › Voice & alerts**, with `▶` to hear it. Choices follow the mate's name.
