import { afterEach, expect, test } from 'bun:test'
import { GET } from '../api/download.ts'
import { GET as release } from '../api/release.ts'
import { TARGETS, urlFor } from '../src/download/targets.ts'

const v = '0.1.2-beta.4'
const base = `https://github.com/warpy-ai/ttyl/releases/download/v${v}`

test('every target names a file of the release', () => {
  for (const id of Object.keys(TARGETS)) expect(urlFor(id, v), id).toStartWith(`${base}/ttyl`)
  expect(urlFor('macos-arm64', v)).toBe(`${base}/ttyl_${v}_aarch64.dmg`)
  expect(urlFor('windows-x64', v)).toBe(`${base}/ttyl_${v}_x64-setup.exe`)
  expect(urlFor('cli-linux-x64', v)).toBe(`${base}/ttyl-cli_${v}_x86_64-unknown-linux-gnu.tar.gz`)
})

test('unknown ids and prototype names find nothing', () => {
  expect(urlFor('nope', v)).toBeUndefined()
  expect(urlFor('constructor', v)).toBeUndefined()
  expect(urlFor('__proto__', v)).toBeUndefined()
})

const real = globalThis.fetch
afterEach(() => {
  globalThis.fetch = real
})
const feed = (version: unknown, status = 200) => {
  globalThis.fetch = (async () => (status === 200 ? Response.json({ version }) : new Response('no', { status }))) as unknown as typeof fetch
}
const get = (t: string) => GET(new Request(`https://www.ttyl.sh/api/download?t=${t}`))
const RELEASES = 'https://github.com/warpy-ai/ttyl/releases/latest'

test('the route redirects to the file, or to the releases page', async () => {
  feed(v)
  const ok = await get('macos-arm64')
  expect(ok.status).toBe(302)
  expect(ok.headers.get('location')).toBe(`${base}/ttyl_${v}_aarch64.dmg`)
  expect(ok.headers.get('cache-control')).toContain('s-maxage')
  expect((await get('nope')).headers.get('location')).toBe(RELEASES)

  feed(undefined, 404)
  const down = await get('macos-arm64')
  expect(down.headers.get('location')).toBe(RELEASES)
  expect(down.headers.get('cache-control')).toBe('no-store')
})

test('a feed that is not a version is not trusted', async () => {
  feed('../../evil')
  expect((await get('macos-arm64')).headers.get('location')).toBe(RELEASES)
})

test('the release route gives the tag', async () => {
  feed(v)
  expect(await (await release()).json()).toEqual({ tag: `v${v}` })
  feed(undefined, 500)
  expect((await release()).status).toBe(502)
})
