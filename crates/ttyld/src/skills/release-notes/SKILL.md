---
name: release-notes
description: Write release notes from merged work since the last release. Use when asked for release notes, a changelog entry or "what shipped".
---

# Release notes

1. Find the range: the last tag (`git describe --tags --abbrev=0`) to `HEAD`, or the range the person gave.
2. List merged pull requests and commits in that range. Read titles and bodies; open the diff only when a title doesn't say what changed for a user.
3. Group what changed for people who use the product: New, Better, Fixed. Drop internal work (refactors, CI, dependency bumps) unless it changes behaviour.
4. Write one line per item in plain words, starting with what the person can now do. Link the pull request.
5. Put the single most useful change on top as a short highlight.

Draft into a file or a reply; never tag, publish or post without being asked.
