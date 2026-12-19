import { expect, test } from 'bun:test'
import { isInstaller, tally } from '../scripts/downloads.ts'
import { tagged } from '../src/lib/utm.ts'

test('installers count; updater and checksum files do not', () => {
  for (const n of ['ttyl_1_aarch64.dmg', 'ttyl_1_x64-setup.exe', 'a.msi', 'ttyl_1_amd64.deb', 'ttyl_1_x86_64.AppImage', 'ttyl-bin-1-1-x86_64.pkg.tar.zst', 'ttyl-cli_1_x86_64-unknown-linux-gnu.tar.gz'])
    expect(isInstaller(n), n).toBe(true)
  for (const n of ['latest.json', 'ttyl_1_x64-setup.exe.sig', 'ttyl_1_aarch64.app.tar.gz', 'ttyl_1_aarch64.app.tar.gz.sig', 'SHA256SUMS.txt', 'dmg-window-x64.png'])
    expect(isInstaller(n), n).toBe(false)
})

test('tally sums per kind, skips drafts', () => {
  const rows = tally([
    { tag_name: 'v1', assets: [{ name: 'a.dmg', download_count: 3 }, { name: 'b.dmg', download_count: 2 }, { name: 'latest.json', download_count: 99 }, { name: 'c.exe', download_count: 1 }] },
    { tag_name: 'v2', draft: true, assets: [{ name: 'a.dmg', download_count: 50 }] },
  ])
  expect(rows).toEqual([{ tag: 'v1', counts: { dmg: 5, exe: 1 }, total: 6 }])
})

test('tagged sets the convention and replaces old values', () => {
  expect(tagged('https://ttyl.sh/download', { source: 'hn', campaign: 'launch' })).toBe('https://ttyl.sh/download?utm_source=hn&utm_medium=forum&utm_campaign=launch')
  const u = new URL(tagged('https://ttyl.sh/?utm_source=x&utm_content=old&a=1', { source: 'github', campaign: 'launch', content: 'readme' }))
  expect(u.searchParams.get('utm_source')).toBe('github')
  expect(u.searchParams.get('utm_content')).toBe('readme')
  expect(u.searchParams.get('a')).toBe('1')
})
