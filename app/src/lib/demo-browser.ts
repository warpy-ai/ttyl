// The shared browser in the browser demo: no Chromium here, so the page is
// a drawn landing page at desktop or phone width, sent as frames the way
// ttyld sends its screencast (lib/browser.ts).

import type { BrowserIn, BrowserOut, BrowserPage } from './browser.ts'
import type { MateView } from './types.ts'

type Sink = (m: BrowserOut | null) => void

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;')

/** The sample landing page at `w`×`h`, as SVG. */
function landing(w: number, h: number): string {
  const phone = w < 600
  const cx = w / 2
  const font = `font-family="Inter, system-ui, sans-serif"`
  const mono = `font-family="JetBrains Mono, ui-monospace, monospace"`
  const parts: string[] = [`<rect width="${w}" height="${h}" fill="#08090A"/>`]
  parts.push(`<text x="32" y="44" ${mono} font-size="15" font-weight="500" fill="#F4F4F5">ttyl</text>`)
  if (!phone) ['Docs', 'Mates', 'Changelog'].forEach((l, i) => parts.push(`<text x="${96 + i * 70}" y="44" ${font} font-size="13" fill="#A1A1AA">${l}</text>`))
  parts.push(`<rect x="${w - 130}" y="24" width="98" height="30" rx="8" fill="#18181B"/><text x="${w - 81}" y="44" ${font} font-size="13" fill="#F4F4F5" text-anchor="middle">Download</text>`)
  const lines = phone ? ['Every agent you', 'run, in one', 'window'] : ['Every agent you run, in', 'one window']
  const size = phone ? 34 : 56
  let y = phone ? 150 : 190
  for (const l of lines) parts.push(`<text x="${cx}" y="${(y += size * 1.08)}" ${font} font-size="${size}" font-weight="700" fill="#F4F4F5" text-anchor="middle" letter-spacing="-1">${esc(l)}</text>`)
  y += 44
  const sub = phone ? ['ttyl keeps your mates side by side,', 'asks before anything risky, and', 'follows you to your phone.'] : ['ttyl keeps your mates side by side, asks before anything risky,', 'and follows you to your phone.']
  for (const l of sub) parts.push(`<text x="${cx}" y="${(y += 26)}" ${font} font-size="17" fill="#A1A1AA" text-anchor="middle">${esc(l)}</text>`)
  y += 40
  const bw = phone ? 250 : 230
  if (phone) {
    parts.push(`<rect x="${cx - bw / 2}" y="${y}" width="${bw}" height="44" rx="10" fill="#F4F4F5"/><text x="${cx}" y="${y + 28}" ${font} font-size="15" font-weight="600" fill="#08090A" text-anchor="middle">Download ttyl for macOS</text>`)
    parts.push(`<rect x="${cx - bw / 2}" y="${y + 56}" width="${bw}" height="44" rx="10" fill="#18181B"/><text x="${cx}" y="${y + 84}" ${mono} font-size="14" fill="#F4F4F5" text-anchor="middle">$ brew install ttyl</text>`)
    y += 140
  } else {
    parts.push(`<rect x="${cx - bw - 6}" y="${y}" width="${bw}" height="44" rx="10" fill="#F4F4F5"/><text x="${cx - bw / 2 - 6}" y="${y + 28}" ${font} font-size="15" font-weight="600" fill="#08090A" text-anchor="middle">Download ttyl for macOS</text>`)
    parts.push(`<rect x="${cx + 6}" y="${y}" width="190" height="44" rx="10" fill="#18181B"/><text x="${cx + 101}" y="${y + 28}" ${mono} font-size="14" fill="#F4F4F5" text-anchor="middle">$ brew install ttyl</text>`)
    y += 110
  }
  const cards: [string, string, number][] = [
    ['Side by side', 'Claude, Codex and ACP mates in one grid.', 18],
    ['Asks first', 'A push or a delete waits for your yes.', 18],
    ['On your phone', 'Answer an ask from the couch.', 10],
  ]
  const gap = 16
  const cw = phone ? w - 64 : (w - 64 - gap * 2) / 3
  cards.forEach(([head, body, pad], i) => {
    const x = phone ? 32 : 32 + i * (cw + gap)
    const top = phone ? y + i * 96 : y
    const ch = 56 + pad * 2
    parts.push(`<rect x="${x}" y="${top}" width="${cw}" height="${ch}" rx="12" fill="#111113"/>`)
    parts.push(`<text x="${x + 20}" y="${top + pad + 22}" ${font} font-size="15" font-weight="600" fill="#F4F4F5">${esc(head)}</text>`)
    parts.push(`<text x="${x + 20}" y="${top + pad + 46}" ${font} font-size="14" fill="#A1A1AA">${esc(body)}</text>`)
  })
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">${parts.join('')}</svg>`
}

/** `mates`: the mates testing the page, each with a tab of its own on it. */
export function createDemoBrowser(mates: () => MateView[]) {
  const sinks = new Map<number, Set<Sink>>()
  const pages = new Map<number, BrowserPage>()
  const sizes = new Map<number, [number, number]>()
  const pageOf = (ws: number): BrowserPage =>
    pages.get(ws) ??
    pages.set(ws, {
      tab: 't1',
      title: 'ttyl, every agent in one window',
      url: 'http://localhost:4321/',
      back: true,
      forward: false,
      phone: false,
      tabs: mates().map((m, i) => ({ id: `t${i + 1}`, title: 'ttyl, every agent in one window', url: 'http://localhost:4321/', owner: `#${m.number} ${m.name}`, owner_id: m.id })),
    }).get(ws)!
  const emit = (ws: number, m: BrowserOut) => sinks.get(ws)?.forEach((s) => s(m))
  const frame = (ws: number): BrowserOut => {
    const p = pageOf(ws)
    const [w, h] = p.phone ? [390, 844] : (sizes.get(ws) ?? [1280, 800])
    return { kind: 'frame', tab: p.tab, data: btoa(landing(w, h)), w, h, sx: 0, sy: 0, mime: 'image/svg+xml' }
  }
  const both = (ws: number) => (emit(ws, { kind: 'page', ...pageOf(ws) }), emit(ws, frame(ws)))
  return {
    attach(ws: number, sink: Sink): () => void {
      const set = sinks.get(ws) ?? sinks.set(ws, new Set()).get(ws)!
      set.add(sink)
      queueMicrotask(() => (sink({ kind: 'page', ...pageOf(ws) }), sink(frame(ws))))
      return () => void set.delete(sink)
    },
    send(ws: number, msg: BrowserIn) {
      const p = pageOf(ws)
      if (msg.kind === 'size') return void (sizes.set(ws, [msg.w, msg.h]), p.phone || emit(ws, frame(ws)))
      if (msg.kind === 'width') pages.set(ws, { ...p, phone: msg.phone })
      else if (msg.kind === 'open') pages.set(ws, { ...p, url: /^[a-z]+:/.test(msg.url) ? msg.url : `http://${msg.url}`, back: true })
      else if (msg.kind !== 'go') return
      both(ws)
    },
  }
}
