---
title: Settings
description: The settings panel, its tabs, and the defaults ttyl starts with.
---

Open settings with `/settings [tab]`, [[⌘K]] then a tab's name, or the menu bar menu. It opens on **General** as a sheet inside the window, with a sidebar of tabs; [[Esc]] or `×` closes it.

| Tab | What's there |
| --- | --- |
| **General** | Language, what new mates and workspaces start with, and every [keyboard shortcut](/docs/keyboard-shortcuts/). |
| **Workspaces** | Each [workspace](/docs/workspaces/#workspace-settings)'s name, folder, repositories, context and environment. |
| **Skills** | [Skills and plugins](/docs/plugins/) your mates load. |
| **Team** | The [coding team](/docs/coding-team/): repository, roles, triage routine, recent runs and an activity graph. |
| **Routines** | [Routines](/docs/routines/): schedule, prompt, pause, **Run now**. |
| **Profiles** | [Profiles](/docs/profiles/): mates and routines using each, mode, **Remove…**. |
| **Apps** | [Apps](/docs/integrations/) mates can use, for every profile or the ones you pick. |
| **Phone** | [Phone access](/docs/phone/) and paired devices. |
| **Voice & alerts** | [Voice](/docs/voice/), words to listen for, spoken replies and voices, [notifications](/docs/notifications/). |
| **About** | Version, credits and licenses. |

## Defaults

| Setting | Default |
| --- | --- |
| Show the window | [[⌥Space]] |
| Voice mode | Off |
| Push-to-talk | [[⌃⌥Space]] (hold) |
| Speak replies | When I talk |
| Voices | Mac voices, a different one per mate |
| Notifications | On, except when the box is visible |
| Max open mates | 9 (helpers don't count) |
| Agent for new mates | Claude Code |
| Permissions for new mates | Ask first |
| Touch ID for Allow | Per profile, off |
| Appearance | Follows the system |
| Language | Same as macOS |

## Accessibility

- Every surface is reachable by keyboard. VoiceOver reads icons as "Mate 3, research, running, reading 4 files".
- Status never relies on colour alone.
- Reduce Motion replaces motion with cross-fades; Reduce Transparency makes glass opaque.

## Where things live

| Path | What |
| --- | --- |
| `~/Library/Application Support/ttyl/` | ttyld's data: `ttyl.db`, plugins, workspace `.env` files, `ttyld.log` |
| `~/ttyl/profiles/` | [Profiles](/docs/profiles/), committed nightly to a local git repo |
| `~/ttyl/repos/<owner>/<name>` | Repositories cloned from GitHub, unless **General** names another folder |
| macOS Keychain, `ai.warpy.ttyl` | Integration tokens, your GitHub sign-in, voice provider keys |
