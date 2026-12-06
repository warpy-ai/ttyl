import { expect, test } from 'bun:test'
import { mergeSettled } from './inbox.ts'
import { firstPick, mergeMessage, mergeSession, nextGroup, rateIn, sessionDividers, splitWaiting, switcherRows, type SwitcherRow } from './sessions.ts'
import type { MessageView, SessionView } from './types.ts'

const msg = (id: string, session?: string): MessageView => ({
  id,
  mate_id: 'c_1',
  role: 'user',
  text: id,
  group: null,
  recipients: null,
  reply_to: null,
  file: null,
  created_at: 0,
  ...(session ? { session } : {}),
})

const session = (id: string, title: string, updated_at = 0): SessionView => ({
  id,
  title,
  state: 'waiting',
  agent: 'claude',
  mate_id: 'c_1',
  run_id: null,
  updated_at,
  last_message: null,
})

const sessions = [session('a', 'The code word is otter'), session('b', 'Fix the login test')]

test('a cleared mate shows the divider at once, before it says anything new', () => {
  expect(sessionDividers([msg('1', 'a'), msg('2', 'a')], 'b', sessions)).toEqual([{ at: 2, saved: 'The code word is otter' }])
})

test('going back to an earlier session says so', () => {
  const box = [msg('1', 'a'), msg('2', 'b'), msg('3', 'a')]
  expect(sessionDividers(box, 'a', sessions)).toEqual([
    { at: 1, saved: 'The code word is otter' },
    { at: 2, saved: 'Fix the login test', back: 'The code word is otter' },
  ])
})

test('one session, or messages from before sessions, draw nothing', () => {
  expect(sessionDividers([msg('1', 'a'), msg('2', 'a')], 'a', sessions)).toEqual([])
  expect(sessionDividers([msg('1'), msg('2', 'a')], 'a', sessions)).toEqual([])
  expect(sessionDividers([], 'a', sessions)).toEqual([])
})

test('what you sent while the mate wrapped up moves past its answer, into the next session', () => {
  const asked = msg('2', 'a')
  const box = [msg('1', 'a'), asked, msg('3', 'a')]
  const moved = mergeMessage(box, { ...asked, session: 'b' })
  expect(moved.map((m) => m.id)).toEqual(['1', '3', '2'])
  expect(sessionDividers(moved, 'b', sessions)).toEqual([{ at: 2, saved: 'The code word is otter' }])
  // Sent again in the same session (a search's results), it stays put; a new one goes last.
  expect(mergeMessage(box, { ...asked, text: 'edited' }).map((m) => m.text)).toEqual(['1', 'edited', '3'])
  expect(mergeMessage(box, msg('4', 'a')).map((m) => m.id)).toEqual(['1', '2', '3', '4'])
})

test('a session event updates the list and keeps it newest first', () => {
  const list = [session('a', 'A', 2), session('b', 'B', 1)]
  expect(mergeSession(list, session('b', 'B renamed', 3)).map((s) => s.title)).toEqual(['B renamed', 'A'])
  expect(mergeSession(list, session('c', 'C', 0)).map((s) => s.id)).toEqual(['a', 'b', 'c'])
})

test('a reassigned session leaves its first mate\'s box and list and lands after the new mate\'s own (docs/PROJECTS-PHASE-4.md, 4.7)', () => {
  const pmBox = [msg('1', 'a'), msg('2', 'b')]
  const engBox = [{ ...msg('9', 'e'), mate_id: 'c_2' }]
  const moved = { ...msg('1', 'a'), mate_id: 'c_2' }
  expect(mergeMessage(pmBox, moved, 'c_1').map((m) => m.id)).toEqual(['2'])
  expect(mergeMessage(engBox, moved, 'c_2').map((m) => m.id)).toEqual(['9', '1'])
  // Another mate's message never joins the box.
  expect(mergeMessage(pmBox, { ...msg('7', 'e'), mate_id: 'c_2' }, 'c_1')).toBe(pmBox)

  const pmList = [session('a', 'A', 2), session('b', 'B', 1)]
  const gone = { ...session('a', 'A', 3), mate_id: 'c_2' }
  expect(mergeSession(pmList, gone, 'c_1').map((s) => s.id)).toEqual(['b'])
  expect(mergeSession([session('e', 'E', 1)], gone, 'c_2').map((s) => s.id)).toEqual(['a', 'e'])
  expect(mergeSession(pmList, { ...session('z', 'Z'), mate_id: 'c_2' }, 'c_1')).toBe(pmList)
})

test('a backlog session decodes with where it came from and joins no mate\'s list or the Settled group (docs/PROJECTS-PHASE-5.md, 5.0)', () => {
  const wire =
    '{"id":"se_9","title":"Login redirect loop","state":"backlog","agent":"codex","mate_id":null,"run_id":null,' +
    '"updated_at":7,"last_message":"Fixed.","outcome":"Fixed.","workspace":2,' +
    '"imported":{"agent":"codex","folder":"/src/shop","last_active":7,"gone":false}}'
  const backlog: SessionView = JSON.parse(wire)
  expect(backlog.state).toBe('backlog')
  expect(backlog.imported).toEqual({ agent: 'codex', folder: '/src/shop', last_active: 7, gone: false })
  const pmList = [session('a', 'A', 2)]
  expect(mergeSession(pmList, backlog, 'c_1')).toBe(pmList)
  // The project's list has it.
  expect(mergeSession(pmList, backlog).map((s) => s.id)).toEqual(['se_9', 'a'])
  expect(mergeSettled([], backlog)).toEqual([])
})

// ---- the box's session switcher (docs/PROJECTS-PHASE-6.md, 6.4) ----

const show = (rows: SwitcherRow[]) => rows.map((r) => (r.kind === 'new' ? 'new' : `${r.kind}:${r.session.id}${r.kind === 'own' && r.current ? '*' : ''}`))
const own = [session('old', 'Tray menu on double click', 10), session('now', 'Fix the login test', 30), session('mid', 'Pricing page headline', 20)]
const queued = (id: string, title: string, updated_at: number, agent = 'codex'): SessionView => ({
  ...session(id, title, updated_at),
  state: 'backlog',
  mate_id: null,
  agent,
  imported: { agent, folder: '~/code/x', last_active: updated_at, gone: false },
})
const queue = [queued('b1', 'Which SQLite tokenizer for recall?', 5, 'gemini'), queued('b2', 'The hub reconnect test fails', 50)]

test('the switcher lists New session, then the mate’s sessions, then the backlog, each newest first', () => {
  expect(show(switcherRows(own, 'now', queue))).toEqual(['new', 'own:now*', 'own:mid', 'own:old', 'backlog:b2', 'backlog:b1'])
  // A session a mate has taken from the backlog isn't offered.
  expect(show(switcherRows(own, 'now', [{ ...queue[0]!, state: 'waiting' }]))).toEqual(['new', 'own:now*', 'own:mid', 'own:old'])
})

test('typing filters every group by title or agent; New session stays', () => {
  expect(show(switcherRows(own, 'now', queue, 'test'))).toEqual(['new', 'own:now*', 'backlog:b2'])
  expect(show(switcherRows(own, 'now', queue, 'gemini'))).toEqual(['new', 'backlog:b1'])
  expect(show(switcherRows(own, 'now', queue, 'TRAY double'))).toEqual(['new', 'own:old'])
  expect(show(switcherRows(own, 'now', queue, 'nothing like it'))).toEqual(['new'])
})

test('it starts on the newest session the mate could move to, never the current one', () => {
  const rows = switcherRows(own, 'now', queue)
  expect(show([rows[firstPick(rows)]!])).toEqual(['own:mid'])
  // With one session, the current: New session.
  expect(firstPick(switcherRows([own[1]!], 'now', []))).toBe(0)
  // Filtered to the backlog: its first row.
  const hub = switcherRows(own, 'now', queue, 'hub')
  expect(show([hub[firstPick(hub)]!])).toEqual(['backlog:b2'])
})

test('⇥ and ⇧⇥ jump to the next and the previous group, round the end', () => {
  const rows = switcherRows(own, 'now', queue)
  expect(nextGroup(rows, 2, 1)).toBe(4)
  expect(nextGroup(rows, 4, 1)).toBe(0)
  expect(nextGroup(rows, 0, 1)).toBe(1)
  expect(nextGroup(rows, 0, -1)).toBe(4)
  expect(nextGroup(rows, 5, -1)).toBe(1)
  // No backlog: two groups.
  expect(nextGroup(switcherRows(own, 'now', []), 3, 1)).toBe(0)
})

test('a message the mate moved into comes again with a later place, and goes where it moved', () => {
  const back = { ...msg('2', 'b'), seq: 2 }
  const box = [{ ...msg('1', 'a'), seq: 1 }, back, { ...msg('3', 'a'), seq: 3 }]
  expect(mergeMessage(box, { ...back, seq: 9 }).map((m) => m.id)).toEqual(['1', '3', '2'])
  // The same place (a search's results) keeps it where it is.
  expect(mergeMessage(box, { ...back, text: 'edited' }).map((m) => m.text)).toEqual(['1', 'edited', '3'])
})

test('what you sent for another session waits apart, under the conversation', () => {
  const back = msg('2', 'b')
  const box = [msg('1', 'a'), back, { ...msg('3', 'a'), role: 'mate' as const }]
  const { flow, waiting } = splitWaiting(box, 'a', new Set(['2']))
  expect(flow.map((m) => m.id)).toEqual(['1', '3'])
  expect(waiting.map((m) => m.id)).toEqual(['2'])
  // No divider around it: the box reads as session a only.
  expect(sessionDividers(flow, 'a', sessions)).toEqual([])
  // Once answered (not queued), or once the mate is there, it is part of the conversation.
  expect(splitWaiting(box, 'a', new Set()).waiting).toEqual([])
  expect(splitWaiting(box, 'b', new Set(['2'])).waiting).toEqual([])
})

test('a rating patches the reply in place, and a reply the box lacks changes nothing', () => {
  const box = [msg('1'), { ...msg('2'), role: 'mate' as const }]
  const up = rateIn(box, '2', 'up')
  expect(up.map((m) => m.rating)).toEqual([undefined, 'up'])
  expect(up[0]).toBe(box[0])
  expect(rateIn(up, '2', 'up')).toBe(up)
  expect('rating' in rateIn(up, '2', null)[1]!).toBe(false)
  expect(rateIn(box, 'gone', 'down')).toBe(box)
})
