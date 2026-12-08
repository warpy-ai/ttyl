# huddle

Team workflows for ttyl mates. A mate on huddle routes each task to a playbook. It does small work itself and hands the rest to subagents, helpers or other mates, in parallel where the files don't overlap. Then it checks the combined result before it reports.

huddle is based on [pstack](https://github.com/cursor/plugins/tree/main/pstack). pstack assumes one chat that starts short-lived subagents. huddle assumes a team: persistent mates with roles and memory, running different agents, talking through `handoff`, `consult` and helpers, and ending at `request_merge`. See `NOTICE`.

## Install

In ttyl: `/plugin add warpy-ai/ttyl huddle`, or add the `plugins/huddle` folder from the Plugins tab.

In Claude Code:

```
/plugin marketplace add warpy-ai/ttyl
/plugin install huddle@ttyl
```

## What's inside

Each skill runs as `/huddle:<name>` in ttyl and Claude Code.

| Skill | Use it for |
| --- | --- |
| `huddle-mode` | Start here. Delegation ladder, team rules, autonomy, playbook index. |
| `fanout` | Split a task into parallel slices across subagents, helpers and mates, then collect one result. |
| `relay` | pm spec, eng build, review, `request_merge`. |
| `panel` | The same brief to mates on different vendors: adversarial review or a bakeoff. |
| `checks` | Which checks to run in this repo, and the local traps (exFAT `._*`, throwaway ttyld env, Tauri shell). |
| `open-pr` | One PR per area, never stacked, short structured body. |
| `blast-radius` | What a change breaks outside its diff, with the safety fact proven by a run. |
| `why` | Design history from commits, PRs and mate memory. |
| `unslop` | Prose rules for replies, PRs and docs. |

Playbooks live in `skills/huddle-mode/playbooks/`: investigation, bug-fix, feature, refactoring, design-parity, babysit, pickup, pause, figure-it-out. `skills/huddle-mode/worker.md` is the contract every delegate reads first. `agents/huddle-worker.md` is the subagent that reads it.

## Agents

Today ttyld gives plugins only to Claude mates. Every skill here is a plain `SKILL.md`, so Codex and ACP mates can use them once ttyld syncs plugin skills to them too.
