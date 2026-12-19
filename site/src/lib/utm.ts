// The UTM convention for every link we post (docs/LAUNCH.md). One source per
// place a link is posted; medium and campaign say what kind of post it is.

export const UTM_SOURCES = ['x', 'hn', 'reddit', 'tabnews', 'creator', 'github'] as const
export type UtmSource = (typeof UTM_SOURCES)[number]

/** How each source's links are tagged: `utm_medium` is the kind of place, not the product surface. */
export const UTM_MEDIUM: Record<UtmSource, string> = {
  x: 'social',
  hn: 'forum',
  reddit: 'forum',
  tabnews: 'forum',
  creator: 'creator',
  github: 'repo',
}

export type Tagged = { source: UtmSource; campaign: string; content?: string }

/** `url` with utm_source/utm_medium/utm_campaign (and utm_content when given) set. Existing UTM values are replaced. */
export function tagged(url: string, { source, campaign, content }: Tagged): string {
  const u = new URL(url)
  u.searchParams.set('utm_source', source)
  u.searchParams.set('utm_medium', UTM_MEDIUM[source])
  u.searchParams.set('utm_campaign', campaign)
  if (content) u.searchParams.set('utm_content', content)
  else u.searchParams.delete('utm_content')
  return u.toString()
}
