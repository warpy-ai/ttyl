// `---\nkey: value\n---` at the top of a post. Shared by the blog and
// vite.config.ts, so it must not import anything that needs a browser.

export function frontMatter(src: string): { meta: Record<string, string>; body: string } {
  const m = /^---\n([\s\S]*?)\n---\n?/.exec(src)
  const meta: Record<string, string> = {}
  if (!m) return { meta, body: src }
  for (const line of m[1]!.split('\n')) {
    const i = line.indexOf(':')
    if (i > 0) meta[line.slice(0, i).trim()] = line.slice(i + 1).trim()
  }
  return { meta, body: src.slice(m[0].length) }
}
