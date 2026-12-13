import { expect, test } from 'bun:test'
import { renderToStaticMarkup } from 'react-dom/server'
import { TalkHeader, TalkNote, TalkStrip } from '../components/TalkPanel.tsx'
import type { Bridge } from './bridge.ts'
import { HEADER_MAX, LIVE_MS, STRIP_MAX, mergeTalk, nextChange, noteText, panelTalks, shortLabel, talkSide, withTalks } from './talks.ts'
import type { MessageView, TalkView } from './types.ts'

const NOW = 1_000_000_000

const talk = (over: Partial<TalkView> = {}): TalkView => ({
  id: 'tk1',
  kind: 'consult',
  workspace: 1,
  from_id: 'eng',
  from_label: '#2 eng',
  to_id: 'pm',
  to_label: '#1 pm',
  summary: 'does it cover the share sheet?',
  ok: true,
  at: NOW,
  ...over,
})

const msg = (id: string, at: number, over: Partial<MessageView> = {}): MessageView => ({
  id,
  mate_id: 'eng',
  role: 'mate',
  text: id,
  group: null,
  recipients: null,
  reply_to: null,
  file: null,
  created_at: at,
  ...over,
})

test('a box keeps the talks it made or was the target of, newest first, once each', () => {
  let list: TalkView[] = []
  list = mergeTalk(list, talk({ id: 'a', at: 1 }), 'eng')
  list = mergeTalk(list, talk({ id: 'b', at: 3, from_id: 'review', to_id: 'eng' }), 'eng')
  list = mergeTalk(list, talk({ id: 'c', at: 2, from_id: 'review', to_id: 'pm' }), 'eng')
  list = mergeTalk(list, talk({ id: 'a', at: 1, ok: false }), 'eng')
  expect(list.map((x) => x.id)).toEqual(['b', 'a'])
  expect(list[1]!.ok).toBe(false)
})

test('a chip names the other party with the arrow for its side; a recall names its query', () => {
  expect(talkSide(talk(), 'eng', NOW)).toEqual({ kind: 'consult', state: 'live', dir: 'out', party: 'pm' })
  expect(talkSide(talk(), 'pm', NOW)).toEqual({ kind: 'consult', state: 'live', dir: 'in', party: 'eng' })
  expect(talkSide(talk({ kind: 'recall', to_id: undefined, to_label: undefined, summary: 'queued writes' }), 'eng', NOW).party).toBe('“queued writes”')
  expect(shortLabel('#3 review')).toBe('review')
  expect(shortLabel('#3')).toBe('#3')
})

test('a talk is live for a while after it ends, failed when it failed, then done', () => {
  expect(talkSide(talk(), 'eng', NOW + LIVE_MS - 1).state).toBe('live')
  expect(talkSide(talk(), 'eng', NOW + LIVE_MS).state).toBe('done')
  expect(talkSide(talk({ ok: false }), 'eng', NOW).state).toBe('failed')
  expect(nextChange([talk()], NOW + 1000)).toBe(LIVE_MS - 1000)
  expect(nextChange([talk()], NOW + LIVE_MS)).toBeNull()
})

test('the header holds at most 2 live talks; the strip the last 4 others', () => {
  const list = Array.from({ length: 8 }, (_, i) => talk({ id: `t${i}`, at: i < 3 ? NOW - i : NOW - LIVE_MS - i }))
  const { header, strip } = panelTalks(list, NOW)
  expect(header.map((x) => x.id)).toEqual(['t0', 't1'])
  expect(header.length).toBe(HEADER_MAX)
  expect(strip.map((x) => x.id)).toEqual(['t2', 't3', 't4', 't5'])
  expect(strip.length).toBe(STRIP_MAX)
})

test('each note reads from its box’s side', () => {
  expect(noteText(talk(), 'eng')).toBe('Asked pm: does it cover the share sheet?')
  expect(noteText(talk(), 'pm')).toBe('eng asked: does it cover the share sheet?')
  expect(noteText(talk({ kind: 'read_box', from_id: 'review', from_label: '#3 review', to_id: 'eng', to_label: '#2 eng' }), 'review')).toBe("Read eng's box")
  expect(noteText(talk({ kind: 'read_box', from_id: 'review', from_label: '#3 review', to_id: 'eng', to_label: '#2 eng' }), 'eng')).toBe('review read this box')
  expect(noteText(talk({ kind: 'recall', to_id: undefined, summary: 'share sheet' }), 'eng')).toBe('Recall “share sheet”')
  expect(noteText(talk({ ok: false }), 'eng')).toBe('Asked pm: does it cover the share sheet? · failed')
})

test('notes sit in the column at their time, and a consult says it once', () => {
  const messages = [
    msg('m1', NOW - 10_000),
    msg('line', NOW + 100, { role: 'system', text: 'Consulted #1 pm: does it cover the share sheet?' }),
    msg('m2', NOW + 5_000),
    // A handoff line with the same words is the run's, and stays.
    msg('h', NOW + 6_000, { role: 'system', text: 'Consulted by nobody', run: 'r1' }),
  ]
  const before = talk({ id: 'old', at: NOW - 20_000, kind: 'recall' })
  const rows = withTalks(messages, [talk(), before, talk({ id: 'late', kind: 'read_box', at: NOW + 9_000 })], 'eng')
  expect(rows.map((m) => m.id)).toEqual(['m1', 'talk-tk1', 'm2', 'h', 'talk-late'])
  expect(rows[1]!.talk?.id).toBe('tk1')
  expect(rows[1]!.role).toBe('system')
  expect(withTalks(messages, [], 'eng')).toBe(messages)
})

test('the panel draws live chips, the strip and a note, in theme tokens', () => {
  const bridge = { openBox: () => {} } as unknown as Bridge
  const head = renderToStaticMarkup(<TalkHeader bridge={bridge} talks={[talk()]} mateId="eng" now={NOW} />)
  expect(head).toContain('talk-head')
  expect(head).toContain('talk-chip live')
  expect(head).toContain('→')
  expect(head).toContain('pm')
  const strip = renderToStaticMarkup(<TalkStrip bridge={bridge} talks={[talk({ ok: false })]} mateId="pm" now={NOW} />)
  expect(strip).toContain('talk-chip failed')
  expect(strip).toContain('←')
  expect(renderToStaticMarkup(<TalkStrip bridge={bridge} talks={[]} mateId="pm" now={NOW} />)).toBe('')
  const note = renderToStaticMarkup(<TalkNote talk={talk()} mateId="eng" text="Asked pm: x" time="14:51" />)
  expect(note).toContain('msg talk-note')
  expect(note).toContain('14:51')
})
