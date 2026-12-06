---
title: GitHub
description: Sign in once with the ttyl GitHub App to pick repositories for workspaces, and see how mates' pull requests show up in their boxes.
---

ttyl uses GitHub in two separate ways:

| | For | Signed in as |
| --- | --- | --- |
| **ttyl GitHub App** | Listing and cloning your repositories in the workspace form | You, once, from the app. Read-only. |
| **GitHub integration** | Mates opening PRs, commenting, reading issues | Per [profile](/docs/profiles/), through [integrations](/docs/integrations/) |

## Sign in with GitHub

In a workspace's repository list, choose **Sign in with GitHub…**. ttyl uses GitHub's device flow, so there's no callback and no secret in the app.

1. Your one-time code shows large in an amber card.
2. **Copy code and open GitHub** copies it and opens `github.com/login/device`. Paste it there.
3. Back in ttyl, the card goes away by itself and your repositories fill the list, most recently pushed first.

![The GitHub sign-in code in an amber card with Copy code and open GitHub](/shots/guide/new-workspace-github.webp)

- **Change which repositories** (in the list's footer) chooses what the app can see, on GitHub.
- **Sign out** forgets the sign-in.
- The token lives in your macOS Keychain (`ai.warpy.ttyl` / `github:owner`), never in a file or an API response.

## Cloning

A GitHub pick is cloned when you save the workspace, to:

```text
~/ttyl/repos/<owner>/<name>
```

To clone somewhere else, pick a folder in **Settings › General**; clones go to `<folder>/<owner>/<name>`. One that's already there is reused. The token reaches git through environment variables as an `http.extraheader`, so it's never written to the clone's config.

## Pull requests in boxes

When a mate links a pull request, a chip sits in its box header: green while open, grey as a draft, purple once merged, red if closed. Hover for the repository and title; click to open it on GitHub. When the last open one merges and the mate is idle, the mate [settles by itself](/docs/inbox/#settled-by-a-merge).

In a mate's replies, `#880` and `owner/repo#880` open on GitHub, in the repository of the pull request that mate (or its helpers, parent or workspace) linked last.

## Merges

Mates never merge. On the [coding team](/docs/coding-team/), review asks with a merge card and ttyl squash-merges only when you click **Squash and merge**, using the profile's GitHub sign-in.
