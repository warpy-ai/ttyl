// /download/<id> (see vercel.json) -> the file itself: a redirect to that file
// of the latest release, so the browser starts downloading at once from the
// site's own link. Unknown ids and GitHub trouble land on the releases page.

import { urlFor } from '../src/download/targets.ts'
import { CACHE, latest, RELEASES } from './_release.ts'

export async function GET(request: Request): Promise<Response> {
  const id = new URL(request.url).searchParams.get('t') ?? ''
  const version = await latest()
  const to = version && urlFor(id, version)
  if (!to) return new Response(null, { status: 302, headers: { location: RELEASES, 'cache-control': 'no-store' } })
  return new Response(null, { status: 302, headers: { location: to, 'cache-control': CACHE } })
}
