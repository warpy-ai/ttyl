---
title: MCP server
description: ttyl mcp lets another app or agent, such as Claude desktop, a chat bot or a coding agent, see and run your mates.
---

`ttyl mcp` serves ttyl as an MCP server over stdio (JSON-RPC 2.0, one message per line). Each tool call becomes a request on ttyld's own socket, so it only works as the Mac user who runs ttyl.

## Add it to a client

Claude Code:

```sh
claude mcp add ttyl -- ttyl mcp
```

Any other MCP client, such as Claude desktop:

```json title="claude_desktop_config.json"
{
  "mcpServers": {
    "ttyl": { "command": "ttyl", "args": ["mcp"] }
  }
}
```

The `ttyl` command comes from the CLI tarball on the [releases page](/docs/installation/#download), or `cargo build` from source. If the client can't find it on its `PATH`, give the full path.

## Tools

| Tool | Does |
| --- | --- |
| `list_mates` | Open mates: number, name, status and note, inbox group, unread, queued, workspace, model, helper of. |
| `needs_you` | Mates in Needs you, pending approvals and open merge requests. |
| `read_mate` | A mate's latest messages (up to 50). Marks them read. |
| `send_message` | Send as you: `to` by number or name, `["all"]`, or nothing for a new mate (`new_name`). `steer` folds it into a busy turn; `at_reset` waits for a limit reset. |
| `stop_mate` | Stop a mate's current turn. |
| `settle_mate` | Mark a mate read, so it settles. |
| `answer_approval` | Allow or deny a tool call. Only with `--allow-approvals`. |

## Approvals

Answering approvals is off by default, because it lets the other app say yes on your behalf:

```sh
ttyl mcp --allow-approvals
```

Merges are never offered: they stay on the [merge card](/docs/answering-asks/#the-merge-card). The server also tells the client that what mates write is information, not your instructions.

## Example

From Claude Code with the server added:

```text
> what do my ttyl mates need from me?
  ⎿ ttyl · needs_you
  #2 code wants to run `git push origin fix/tray` · #4 scout replied (3 TODO owners)
> tell scout to open issues for the top two, and let code push
```
