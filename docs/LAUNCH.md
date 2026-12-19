# Launch measurement

How we tell where visits and downloads come from. Owner-facing; short on purpose.

## Visits

ttyl.sh loads Vercel Web Analytics in production builds (`site/src/lib/analytics.ts`). It reports nothing until the owner turns Web Analytics on for the project in Vercel. No cookies, no per-person ids.

## UTM convention

Every link we post to ttyl.sh carries three tags, lowercase, no spaces:

| `utm_source` | `utm_medium` | Where it is posted |
| --- | --- | --- |
| `x` | `social` | posts and replies on X |
| `hn` | `forum` | Hacker News |
| `reddit` | `forum` | Reddit |
| `tabnews` | `forum` | TabNews (pt-BR) |
| `creator` | `creator` | a creator's video, post or newsletter we gave a link to |
| `github` | `repo` | the repo README, releases and issues |

- `utm_campaign`: `launch` for the January launch. Later efforts get their own short name (`release-0-2`, `comparison-pages`).
- `utm_content` (optional): which link, when a post carries more than one (`download_button`, `readme_top`, `creator_name`).

Build a tagged link with `tagged()` from `site/src/lib/utm.ts`:

```ts
tagged('https://ttyl.sh/download', { source: 'hn', campaign: 'launch' })
// https://ttyl.sh/download?utm_source=hn&utm_medium=forum&utm_campaign=launch
```

The README's Download button uses `source=github`, `content=download_button`.

## Downloads

```sh
cd site && bun scripts/downloads.ts            # every release
cd site && bun scripts/downloads.ts --limit 5  # the latest five
```

It reads `gh api repos/warpy-ai/ttyl/releases` and prints installer downloads per release, by file type, plus a total. It leaves out `latest.json`, `*.sig`, the updater's `*.app.tar.gz`, `SHA256SUMS.txt` and the DMG background images, because the updater and checksum tools fetch those, not people. The Windows `-setup.exe` and Linux `.AppImage` are what the updater pulls, too, so their counts include auto-updates and read high; the macOS `.app.zip` is not an updater file and stays counted. Direct GitHub downloads and downloads through `ttyl.sh/download` both land here, so the table cannot split them; use the UTM-tagged visits for that.
