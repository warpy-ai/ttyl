// Writes latest.json, the in-app updater's feed, from a release's signed
// bundles (scripts/release-build.sh makes a .sig beside each one when the
// updater's private key is set; docs/RELEASING.md).
//
//   bun scripts/updater-manifest.ts <dir> <tag> <owner/repo>
//
// With no .sig in <dir> it writes nothing: that release is unsigned and
// the app keeps saying updates need a signed release.

import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const TARGETS: Array<[RegExp, string]> = [
  [/_aarch64\.app\.tar\.gz$/, 'darwin-aarch64'],
  [/_x64\.app\.tar\.gz$/, 'darwin-x86_64'],
  [/_x86_64\.AppImage$/, 'linux-x86_64'],
  [/_aarch64\.AppImage$/, 'linux-aarch64'],
  [/_x64-setup\.exe$/, 'windows-x86_64'],
  [/_arm64-setup\.exe$/, 'windows-aarch64'],
]

export interface Manifest {
  version: string
  pub_date: string
  notes: string
  platforms: Record<string, { signature: string; url: string }>
}

export function manifest(files: string[], read: (f: string) => string, tag: string, repo: string, now = new Date()): Manifest | null {
  const platforms: Manifest['platforms'] = {}
  for (const f of files) {
    const target = TARGETS.find(([re]) => re.test(f))?.[1]
    if (!target || !files.includes(`${f}.sig`)) continue
    platforms[target] = { signature: read(`${f}.sig`).trim(), url: `https://github.com/${repo}/releases/download/${tag}/${f}` }
  }
  if (Object.keys(platforms).length === 0) return null
  return { version: tag.replace(/^v/, ''), pub_date: now.toISOString(), notes: `https://github.com/${repo}/releases/tag/${tag}`, platforms }
}

if (import.meta.main) {
  const [dir, tag, repo] = process.argv.slice(2)
  if (!dir || !tag || !repo || !existsSync(dir)) {
    console.error('usage: bun scripts/updater-manifest.ts <dir> <tag> <owner/repo>')
    process.exit(2)
  }
  const m = manifest(readdirSync(dir), (f) => readFileSync(join(dir, f), 'utf8'), tag, repo)
  if (!m) {
    console.log('updater-manifest: no signed bundles, so no latest.json')
  } else {
    writeFileSync(join(dir, 'latest.json'), JSON.stringify(m, null, 2))
    console.log(`updater-manifest: latest.json for ${Object.keys(m.platforms).join(', ')}`)
  }
}
