// The latest release's version, read on the server from the release's
// `latest.json` (the updater's feed). That is a plain file on GitHub's CDN,
// not its API, so it has no per-IP request limit that shared hosts run into.
// The CDN caches each answer, so GitHub sees a handful of requests however
// many people visit.

export const RELEASES = 'https://github.com/warpy-ai/ttyl/releases/latest'
export const CACHE = 'public, s-maxage=300, stale-while-revalidate=86400'
const FEED = `${RELEASES}/download/latest.json`

/** The latest version without its leading v, e.g. 0.1.2-beta.4, or null if the feed can't be read. */
export async function latest(): Promise<string | null> {
  try {
    const r = await fetch(FEED)
    if (!r.ok) return null
    const { version } = (await r.json()) as { version?: unknown }
    return typeof version === 'string' && /^\d+\.\d+\.\d+[\w.+-]*$/.test(version) ? version : null
  } catch {
    return null
  }
}
