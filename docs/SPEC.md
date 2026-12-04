# ttyl — Product Boundaries and Compliance Rules

Implementation details live in code and tests (`crates/ttyl-api`, `crates/ttyld`, `channel`, `app`, `ios`). This file records only legal/compliance constraints and product boundaries that code alone does not explain.

## Product boundaries

- Single-user and self-hosted. Each person runs their own copy on their own Mac with their own agent sign-ins.
- Mates run only on the Mac. The iPhone app pairs over Tailscale to read, answer, message, and start mates.
- No hosted multi-tenant service, no Windows/Linux desktop builds, and no auto-posting on external social platforms.

## Compliance rules

ttyl never touches Claude credentials and never pretends to be Claude Code. Claude runs only as the unmodified Claude Code binary or the official Agent SDK, signed in through Anthropic's own flow.

| # | Rule | Source |
| --- | --- | --- |
| 1 | Run Claude only as the published Claude Code binary or official Agent SDK. No forks, patches, or wrappers that alter it. | [Legal and compliance](https://code.claude.com/docs/en/legal-and-compliance) |
| 2 | Subscription sign-in happens only through `/login` inside Claude Code on the host, done by the owner. Never read, copy, or store Claude credentials or session tokens. | [Legal and compliance](https://code.claude.com/docs/en/legal-and-compliance) |
| 3 | Per-profile auth mode: subscription mode runs the owner's installed `claude` with their normal environment; API-key mode passes only a Console key and an isolated config folder. Decided by Lucas on 2026-11-25; revisit if Anthropic objects. | [Agent SDK overview](https://code.claude.com/docs/en/agent-sdk/overview) |
| 4 | Never call `api.anthropic.com` directly with a subscription token or spoof Claude Code headers, user agent, or system-prompt identity. | Anthropic third-party harness enforcement (2026) |
| 5 | One person per subscription, used at ordinary individual levels. | [Legal and compliance](https://code.claude.com/docs/en/legal-and-compliance) |
| 6 | In opt-in `--engine tmux`, `--dangerously-load-development-channels` loads the research-preview channel and the owner accepts its dialog by hand, never by script. | [Channels reference](https://code.claude.com/docs/en/channels-reference) |
| 7 | Never call the product "Claude Code" or mimic its visuals ("ttyl, powered by Claude" is fine). Clip glyphs are original silhouettes with no faces, no eyes, and no animated paperclip assistant. | [Agent SDK overview](https://code.claude.com/docs/en/agent-sdk/overview) |
| 8 | Mate behavior falls under Anthropic's Usage Policy. | [Usage Policy](https://www.anthropic.com/legal/aup) |
