import { expect, test } from 'bun:test'
import { renderToStaticMarkup } from 'react-dom/server'
import { TalkHeader, TalkNote, TalkStrip } from '../components/TalkPanel.tsx'
import type { Bridge } from './bridge.ts'
import { HEADER_MAX, STRIP_MAX, mergeTalk, noteText, panelTalks, shortLabel, talkRows, talkSide, withTalks } from './talks.ts'
import type { LiveTalk, MateView, MessageView, TalkView } from './types.ts'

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
  expect(talkSide(talk(), 'eng')).toEqual({ kind: 'consult', state: 'done', dir: 'out', party: 'pm' })
  expect(talkSide(talk(), 'pm')).toEqual({ kind: 'consult', state: 'done', dir: 'in', party: 'eng' })
  expect(talkSide(talk({ kind: 'recall', to_id: undefined, to_label: undefined, summary: 'queued writes' }), 'eng').party).toBe('“queued writes”')
  expect(shortLabel('#3 review')).toBe('review')
  expect(shortLabel('#3')).toBe('#3')
})

const live = (over: Partial<LiveTalk> = {}): LiveTalk => ({
  id: 'lt1',
  kind: 'consult',
  workspace: 1,
  from_id: 'eng',
  from_label: '#2 eng',
  to_id: 'review',
  to_label: '#3 review',
  summary: 'is it safe?',
  started_at: NOW + 10,
  ...over,
})

test('a stored talk is done, or failed; only a talk ttyld has open is live, however recent', () => {
  expect(talkSide(talk({ at: Date.now() }), 'eng').state).toBe('done')
  expect(talkSide(talk({ ok: false }), 'eng').state).toBe('failed')
  const rows = talkRows([talk({ at: NOW + 5 })], [live()], 'eng')
  expect(rows.map((r) => [r.id, r.state])).toEqual([['lt1', 'live'], ['tk1', 'done']])
  // Ended: no longer live, failed when it failed.
  expect(talkRows([], [live({ ended_at: NOW + 20, ok: false })], 'eng')[0]!.state).toBe('failed')
  expect(talkRows([], [live({ ended_at: NOW + 20, ok: true })], 'eng')[0]!.state).toBe('done')
})

test('a live consult that ended is its stored talk once; handoffs name their run and the router has no box', () => {
  const rows = talkRows([talk({ id: 'tk9', at: NOW + 20 })], [live({ ended_at: NOW + 20, ok: true, talk_id: 'tk9' }), live({ id: 'h1', kind: 'handoff', from_id: 'router', from_label: 'router', to_id: 'eng', to_label: '#2 eng', run_tag: 'LIN-73', started_at: NOW + 30 })], 'eng')
  expect(rows.map((r) => r.id)).toEqual(['h1', 'tk9'])
  expect(rows[0]).toMatchObject({ kind: 'handoff', dir: 'in', party: 'LIN-73', other: undefined, state: 'live' })
  // Someone else's talk is not this box's.
  expect(talkRows([], [live({ from_id: 'pm', to_id: 'qa' })], 'eng')).toEqual([])
})

test('the header holds at most 2 live talks, the strip the latest 4', () => {
  const lives = Array.from({ length: 5 }, (_, i) => live({ id: `l${i}`, started_at: NOW + i }))
  const old = Array.from({ length: 3 }, (_, i) => talk({ id: `t${i}`, at: NOW - 10 - i }))
  const { header, strip } = panelTalks(talkRows(old, lives, 'eng'))
  expect(header.map((x) => x.id)).toEqual(['l4', 'l3'])
  expect(header.length).toBe(HEADER_MAX)
  expect(strip.map((x) => x.id)).toEqual(['l4', 'l3', 'l2', 'l1'])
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
  const pm = { id: 'pm', number: 1, name: 'pm', slot: 1, status: 'waiting', unread: 0 } as unknown as MateView
  const mates = new Map([['pm', pm]])
  const rows = talkRows([talk()], [live({ to_id: 'pm', to_label: '#1 pm' })], 'eng')
  const head = renderToStaticMarkup(<TalkHeader bridge={bridge} rows={panelTalks(rows).header} mates={mates} />)
  expect(head).toContain('talk-head')
  expect(head).toContain('talk-chip live')
  expect(head).toContain('→')
  // The header chip carries the other end's tile, not its name.
  expect(head).toContain('mate-tile')
  const strip = renderToStaticMarkup(<TalkStrip bridge={bridge} rows={panelTalks(rows).strip} mates={mates} />)
  expect(strip).toContain('talk-strip')
  expect(strip).toContain('talk-chip live')
  expect(strip).toContain('talk-chip done')
  expect(strip).toContain('pm')
  expect(renderToStaticMarkup(<TalkStrip bridge={bridge} rows={[]} mates={mates} />)).toBe('')
  const note = renderToStaticMarkup(<TalkNote talk={talk()} mateId="eng" text="Asked pm: x" time="14:51" />)
  expect(note).toContain('msg talk-note')
  expect(note).toContain('14:51')
})

test('the strip chip says what happened, not who: asked, reading, a failed run', () => {
  const word = (rows: ReturnType<typeof talkRows>) => rows[0]!.word
  expect(word(talkRows([talk()], [], 'eng'))).toBe('asked')
  expect(word(talkRows([talk({ kind: 'read_box' })], [], 'eng'))).toBe('read')
  expect(word(talkRows([talk({ ok: false })], [], 'eng'))).toBe('failed')
  expect(word(talkRows([], [live({ kind: 'read_box' })], 'eng'))).toBe('reading')
  expect(word(talkRows([], [live({ id: 'h1', kind: 'handoff', to_id: 'eng', to_label: '#2 eng', from_id: 'router', run_tag: '#13', started_at: NOW, ended_at: NOW + 1, ok: false })], 'eng'))).toBe('#13 failed')
})
