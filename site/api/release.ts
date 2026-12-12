// The latest release's tag, for the download page's version label.

import { CACHE, latest } from './_release.ts'

export async function GET(): Promise<Response> {
  const version = await latest()
  if (!version) return Response.json({ tag: null }, { status: 502, headers: { 'cache-control': 'no-store' } })
  return Response.json({ tag: `v${version}` }, { headers: { 'cache-control': CACHE } })
}
