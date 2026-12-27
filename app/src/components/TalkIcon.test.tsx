import { expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { renderToStaticMarkup } from 'react-dom/server'
import { CAPTAIN_PATH, RouterMark, TALK_KINDS, TALK_PATHS, TALK_STATES, TalkChip, TalkIcon, talkLabel } from './TalkIcon.tsx'

// The talk icon family (R5): 15 kinds, four states, three sizes; a chip
// names the other party with an arrow and never mirrors its glyph.

test('the sheet has the 15 kinds, each with a label and its own glyph', () => {
  expect(TALK_KINDS).toEqual(['router', 'delegate', 'handoff', 'consult', 'answer', 'read_box', 'recall', 'helper', 'ask', 'merge', 'fanout', 'done', 'bounce', 'propose', 'stuck'])
  const glyphs = new Set(TALK_KINDS.map((k) => TALK_PATHS[k].join(' ')))
  expect(glyphs.size).toBe(15)
  for (const k of TALK_KINDS) expect(talkLabel(k).length).toBeGreaterThan(0)
})

test('every state but done carries a dot; the state is the class that colours it', () => {
  for (const s of TALK_STATES) {
    const html = renderToStaticMarkup(<TalkIcon kind="consult" state={s} />)
    expect(html).toContain(`talk-icon ${s}`)
    expect(html.includes('talk-dot')).toBe(s !== 'done')
  }
})

test('sizes 12, 14 and 16 draw on one 24 box with round caps and no fill', () => {
  for (const size of [12, 14, 16] as const) {
    const html = renderToStaticMarkup(<TalkIcon kind="handoff" size={size} />)
    expect(html).toContain(`width="${size}"`)
    expect(html).toContain('viewBox="0 0 24 24"')
    expect(html).toContain('fill="none"')
    expect(html).toContain('stroke-linecap="round"')
    expect(html).toContain('stroke-linejoin="round"')
    expect(html).toContain(`stroke-width="${size === 16 ? 1.8 : 2}"`)
  }
})

test('a chip says the direction with an arrow and keeps the glyph as drawn', () => {
  const out = renderToStaticMarkup(<TalkChip kind="consult" state="live" dir="out" party="review" />)
  const inc = renderToStaticMarkup(<TalkChip kind="consult" state="live" dir="in" party="eng-2" />)
  expect(out).toContain('→')
  expect(out).toContain('review')
  expect(inc).toContain('←')
  expect(inc).toContain('eng-2')
  // Same glyph both ways, and nothing flips it.
  const glyph = (h: string) => h.slice(h.indexOf('<svg'), h.indexOf('</svg>'))
  expect(glyph(out)).toBe(glyph(inc))
  expect(out + inc).not.toMatch(/scale\(-1|scaleX|rotate/)
})

test('a paired chip gets the outline class; a clickable chip is a button', () => {
  expect(renderToStaticMarkup(<TalkChip kind="handoff" dir="out" party="qa" paired />)).toContain('talk-chip done paired')
  expect(renderToStaticMarkup(<TalkChip kind="handoff" dir="out" party="qa" onClick={() => {}} />)).toMatch(/^<button type="button" class="talk-chip/)
})

test('the Captain is one cap: its mark, Settings › Captain and the iPhone draw the same path', () => {
  const html = renderToStaticMarkup(<RouterMark />)
  expect(html).toContain('router-mark')
  expect(html).toContain(CAPTAIN_PATH)
  expect(readFileSync(new URL('../views/Manage.tsx', import.meta.url), 'utf8')).toContain('CAPTAIN_PATH')
  expect(readFileSync(new URL('../../../ios/TtylKit/Sources/TtylKit/Glyphs.swift', import.meta.url), 'utf8')).toContain(`"${CAPTAIN_PATH}"`)
})

test('talk.css uses theme tokens only, and never a mate hue', () => {
  const css = readFileSync(new URL('./talk.css', import.meta.url), 'utf8')
  expect(css).not.toMatch(/#[0-9a-fA-F]{3,8}\b/)
  expect(css).not.toMatch(/rgba?\(/)
  expect(css).not.toContain('--tint-')
})
