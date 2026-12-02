import { expect, test } from 'bun:test'
import { mergeSettled } from './inbox.ts'
import { mergeMessage, mergeSession, sessionDividers } from './sessions.ts'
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
