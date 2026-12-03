# Security policy

ttyl runs coding agents on your machine and can reach your files, your
terminal and the accounts you connect to it, so we take reports seriously.

## Reporting a vulnerability

Please don't open a public issue, pull request or discussion for a security
problem. Report it privately through GitHub instead:

**[Report a vulnerability](https://github.com/warpy-ai/ttyl/security/advisories/new)**

Include what you found, how to reproduce it, and the version or commit you
tested. We'll acknowledge the report within three working days and keep you
posted until it's fixed. Once a fix ships we publish an advisory, crediting
you if you'd like.

## Supported versions

Only the latest release gets security fixes.

## Scope

In scope: the desktop app, `ttyld`, the `ttyl` CLI, the channel, the iPhone
app, and the release and CI setup in this repository.

Out of scope: bugs in the agents ttyl runs (Claude Code, Codex and others),
which belong with their own projects, and findings that need an attacker to
already control your user account.
