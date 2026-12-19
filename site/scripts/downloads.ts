// Installer downloads per release: `bun scripts/downloads.ts [--limit N]`.
// Reads `gh api repos/warpy-ai/ttyl/releases` and sums download_count per
// installer file. Leaves out what the updater and checksum tooling fetch
// (latest.json, *.sig, the updater's .app.tar.gz, SHA256SUMS) and the DMG
// background images. The Windows `-setup.exe` and Linux `.AppImage` are also
// what the updater downloads, so those counts include auto-updates; the
// `.app.zip` is not an updater file and stays counted.

import { spawnSync } from 'node:child_process'

export type Asset = { name: string; download_count: number }
export type Release = { tag_name: string; draft?: boolean; assets: Asset[] }

const INSTALLER = /\.(dmg|exe|msi|deb|AppImage|pkg|zip)$|\.pkg\.tar\.(zst|xz)$|\.tar\.gz$/
const NOT_INSTALLER = /\.sig$|\.app\.tar\.gz$|^latest\.json$|^SHA256SUMS/

export const isInstaller = (name: string): boolean => INSTALLER.test(name) && !NOT_INSTALLER.test(name)

export type Row = { tag: string; counts: Record<string, number>; total: number }

/** Per release: installer downloads by kind (file extension) and in total. Drafts are skipped. */
export function tally(releases: Release[]): Row[] {
  return releases
    .filter((r) => !r.draft)
    .map((r) => {
      const counts: Record<string, number> = {}
      let total = 0
      for (const a of r.assets) {
        if (!isInstaller(a.name)) continue
        const kind = /\.pkg\.tar\./.test(a.name) ? 'pkg' : a.name.match(/\.(dmg|exe|msi|deb|AppImage|zip|tar\.gz)$/)?.[1] ?? 'other'
        counts[kind] = (counts[kind] ?? 0) + a.download_count
        total += a.download_count
      }
      return { tag: r.tag_name, counts, total }
    })
}

export function table(rows: Row[]): string {
  const kinds = [...new Set(rows.flatMap((r) => Object.keys(r.counts)))].sort()
  const head = ['release', ...kinds, 'total']
  const body = rows.map((r) => [r.tag, ...kinds.map((k) => String(r.counts[k] ?? 0)), String(r.total)])
  const sum = ['all', ...kinds.map((k) => String(rows.reduce((n, r) => n + (r.counts[k] ?? 0), 0))), String(rows.reduce((n, r) => n + r.total, 0))]
  const all = [head, ...body, sum]
  const w = head.map((_, i) => Math.max(...all.map((r) => r[i]!.length)))
  const line = (r: string[]) => r.map((c, i) => (i === 0 ? c.padEnd(w[i]!) : c.padStart(w[i]!))).join('  ')
  return [line(head), ...body.map(line), '-'.repeat(line(head).length), line(sum)].join('\n')
}

if (import.meta.main) {
  const i = process.argv.indexOf('--limit')
  const limit = i > 0 ? Number(process.argv[i + 1]) : 0
  const r = spawnSync('gh', ['api', '--paginate', '--slurp', 'repos/warpy-ai/ttyl/releases'], { encoding: 'utf8', maxBuffer: 64 << 20 })
  if (r.status !== 0) {
    console.error(r.stderr || 'gh api failed; is gh installed and signed in?')
    process.exit(1)
  }
  const releases = (JSON.parse(r.stdout) as Release[][]).flat()
  console.log(table(tally(limit > 0 ? releases.slice(0, limit) : releases)))
}
