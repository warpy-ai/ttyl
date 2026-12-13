import { GlobalRegistrator } from '@happy-dom/global-registrator'
import { afterAll, beforeAll, expect, test } from 'bun:test'
import { act, type ReactElement } from 'react'
import { createRoot } from 'react-dom/client'
import type { MateView, SubagentEntry, TurnView } from '../lib/types.ts'

// A live turn: the words the mate is writing right now are the reply, ending in a caret.

let animate: Element['animate']
beforeAll(() => {
  GlobalRegistrator.register()
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  animate = Element.prototype.animate
  Element.prototype.animate = (() => ({ cancel() {}, effect: null })) as unknown as Element['animate']
})
afterAll(() => {
  Element.prototype.animate = animate
  GlobalRegistrator.unregister()
})

async function mount(el: ReactElement) {
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  await act(async () => root.render(el))
  return {
    host,
    render: (next: ReactElement) => act(async () => root.render(next)),
    click: (b: Element | null | undefined) => act(async () => (b as HTMLElement).click()),
    async done() {
      await act(async () => root.unmount())
      host.remove()
    },
  }
}

/** A step with what ttyld adds for a command: its whole command and the tail of what it printed. */
type Step = SubagentEntry & { input?: string; output?: string }
const ended = (entries: Step[]) => ({ turn: 't1', started_at: Date.now() - 60_000, ended_at: Date.now(), entries }) as TurnView
const toggles = (host: Element) => [...host.querySelectorAll('.turn-group-rows button[aria-expanded]')] as HTMLButtonElement[]

test('a command opens to its whole command and what it printed, each to copy; other steps stay plain rows', async () => {
  const copied: string[] = []
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async (text: string) => void copied.push(text) } })
  const { TurnSteps } = await import('./TurnSteps.tsx')
  const command = "bun test src --bail && cargo test --workspace -- --nocapture 2>&1 | tee /tmp/out.log | grep -v 'warning: unused'"
  const output = '…ok 225 tests\n3 fail\n  routing.test.ts:41 expected 2, got undefined'
  const t = await mount(
    <TurnSteps
      turn={ended([
        { kind: 'tool', text: 'Bash Run the app tests', at: 1, id: 's1', status: 'done', exit_code: 0, ended_at: 2, input: command, output },
        { kind: 'tool', text: 'Read app/src/lib/routing.ts', at: 3, id: 's2', status: 'done' },
      ])}
    />,
  )
  await t.click(t.host.querySelector('button[aria-expanded]'))
  // Only the command opens; the file read is a plain row.
  expect(toggles(t.host).map((b) => b.textContent)).toEqual(['Run the app tests'])
  const row = toggles(t.host)[0]
  expect(row!.getAttribute('aria-expanded')).toBe('false')
  expect(t.host.textContent).toContain('Read routing.ts')
  expect(t.host.textContent).not.toContain(command)

  await t.click(row)
  expect(row!.getAttribute('aria-expanded')).toBe('true')
  const block = row!.nextElementSibling!
  expect(block.textContent).toBe(`$${command}${output}`)
  await t.click(block.querySelector('button[aria-label="Copy command"]'))
  await t.click(block.querySelector('button[aria-label="Copy output"]'))
  expect(copied).toEqual([command, output])

  await t.click(row)
  expect(row!.getAttribute('aria-expanded')).toBe('false')
  expect(t.host.textContent).not.toContain(command)
  await t.done()
})

test('a command that failed says how it exited, and one still running says so until it prints', async () => {
  const { TurnSteps } = await import('./TurnSteps.tsx')
  const lint: Step = { kind: 'tool', text: 'Bash bun run lint', at: 1, id: 's1', status: 'failed', exit_code: 2, ended_at: 2, input: 'bun run lint' }
  const killed: Step = { kind: 'tool', text: 'Bash cargo build', at: 3, id: 's2', status: 'failed', ended_at: 4 }
  const t = await mount(<TurnSteps turn={ended([lint, killed])} />)
  await t.click(t.host.querySelector('button[aria-expanded]'))
  const rows = t.host.querySelector('.turn-group-rows')!
  expect([...rows.children].map((r) => r.textContent)).toEqual(['bun run lint· Exited with code 2', 'cargo build· Failed'])
  expect([...rows.querySelectorAll('.turn-row-failed')].map((s) => s.textContent)).toEqual(['· Exited with code 2', '· Failed'])

  // Live: the command runs, prints, and its output is text, never markup.
  const live = (e: Step) => ({ turn: 't2', started_at: Date.now() - 5_000, entries: [e] }) as TurnView
  const run: Step = { kind: 'tool', text: 'Bash ./build.sh', at: 5, id: 's3', status: 'running', input: './build.sh' }
  await t.render(<TurnSteps turn={live(run)} live />)
  await t.click(t.host.querySelector('button[aria-expanded]'))
  await t.click(toggles(t.host)[0])
  expect(t.host.querySelector('.turn-cmd-body')?.textContent).toBe('$./build.shRunning…')
  await t.render(<TurnSteps turn={live({ ...run, output: '<img src=x onerror="alert(1)">built' })} live />)
  const body = t.host.querySelector('.turn-cmd-body')!
  expect(body.textContent).toBe('$./build.sh<img src=x onerror="alert(1)">built')
  expect(body.querySelector('img')).toBeNull()
  // Done with nothing printed: the command alone.
  await t.render(<TurnSteps turn={live({ ...run, status: 'done', exit_code: 0 })} live />)
  expect(t.host.querySelector('.turn-cmd-body')?.textContent).toBe('$./build.sh')
  await t.done()
})

test("a running turn ends in its working row, its phrase on hover, after its steps and its words; the header keeps every other phrase", async () => {
  const { LiveTurn } = await import('../views/Box.tsx')
  const { PanelStatus } = await import('./PanelStatus.tsx')
  const mate = (status: MateView['status']) => ({ id: 'c1', number: 1, slot: 0, status, status_since: Date.now() - 17_000, status_note: null }) as MateView
  const turn = {
    turn: 't1',
    started_at: Date.now() - 20_000,
    entries: [{ kind: 'tool', text: 'Bash bun test', at: Date.now() - 15_000 }],
    draft: { kind: 'text', text: 'Fixed the resolver.' },
  } as TurnView
  const refs = { hash: () => null, url: () => null }
  // The phrase a tab card shows, for the same mate and turn.
  const card = await mount(<PanelStatus mate={mate('running')} turn={turn} />)
  const phrase = card.host.textContent!
  expect(phrase).toContain('17s')
  await card.done()

  const t = await mount(<LiveTurn mate={mate('running')} turn={turn} phase="working" refs={refs} />)
  const status = t.host.querySelector('.working-row[role=status]') as HTMLElement
  // Rare's AI status: the word from the turn (its words stream, so Writing) and the time.
  expect(status.querySelector('[data-slot=ai-status]')?.getAttribute('data-state')).toBe('writing')
  expect(status.textContent).toStartWith('Writing')
  expect(status.title).toBe(phrase.replace(/\s*·\s*/g, ' · '))
  const steps = t.host.querySelector('.steps-row')!
  const words = t.host.querySelector('.msg.mate.writing')!
  expect(steps.compareDocumentPosition(words) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  expect(words.compareDocumentPosition(status) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  // Waiting on you: the foot has no phrase, the header says what it asks.
  await t.render(<LiveTurn mate={mate('ask')} turn={turn} phase="asking" refs={refs} />)
  expect(t.host.querySelector('[role=status]')).toBeNull()
  await t.done()

  const header = await mount(<PanelStatus mate={mate('running')} turn={turn} at="header" />)
  expect(header.host.textContent).toBe('')
  for (const [status, text] of [['ask', 'Needs you'], ['stalled', 'Stalled · 17s'], ['error', 'Hit a problem']] as const) {
    await header.render(<PanelStatus mate={mate(status)} turn={turn} at="header" />)
    expect(header.host.textContent).toBe(text)
    await header.render(<PanelStatus mate={mate(status)} turn={turn} at="foot" />)
    expect(header.host.textContent).toBe('')
  }
  await header.done()
})

test('the draft keeps its caret once its words are on screen, and offers no copy yet', async () => {
  const { LiveTurn } = await import('../views/Box.tsx')
  const turn = { turn: 't1', started_at: Date.now(), entries: [], draft: { kind: 'text', text: 'Fixed the resolver. Running the suite ' } } as TurnView
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  await act(async () => root.render(<LiveTurn turn={turn} phase="working" refs={{ hash: () => null, url: () => null }} />))
  for (let n = 0; n < 100 && !host.textContent?.includes('suite'); n++) await act(() => new Promise((r) => setTimeout(r, 20)))
  expect(host.querySelector('.msg.mate.writing')?.textContent).toBe('Fixed the resolver. Running the suite')
  expect(host.querySelector('.msg.mate.writing [data-slot=streaming-response-caret]')).not.toBeNull()
  expect(host.querySelector('button[aria-label=Copy]')).toBeNull()
  await act(async () => root.unmount())
  host.remove()
})

test("a finished turn's marks say where its time went", async () => {
  const { timings } = await import('./TurnSteps.tsx')
  const turn = (over: Partial<TurnView>) => ({ turn: 't1', started_at: 10_000, ended_at: 396_000, entries: [], ...over }) as TurnView
  const marks = { sent_at: 8_000, delivered_at: 9_000, first_output_at: 24_000, replied_at: 30_000 }
  expect(timings(turn({ marks }))).toBe('Waited 2s · first output in 14s · answered in 6s · finished 6m 06s later')
  // A Codex or ACP worker replies once the turn ended: nothing comes after the reply.
  expect(timings(turn({ marks: { ...marks, replied_at: 397_000 } }))).toBe('Waited 2s · first output in 14s · answered in 6m 13s')
  // A turn that ends within a second of its reply has nothing to add.
  expect(timings(turn({ marks: { ...marks, replied_at: 395_600 } }))).toBe('Waited 2s · first output in 14s · answered in 6m 12s')
  // An older ttyld sends no marks.
  expect(timings(turn({}))).toBeNull()
})

test('the tool in flight shows how long it has run, and a finished turn leads with its timings', async () => {
  const { TurnSteps } = await import('./TurnSteps.tsx')
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  const now = Date.now()
  const turn = (ago: number, over: Partial<TurnView> = {}) =>
    ({ turn: 't1', started_at: now - 400_000, entries: [{ kind: 'tool', text: 'Bash cargo test', at: now - ago }], ...over }) as TurnView
  const latest = () => host.querySelector('.turn-group-latest')?.textContent
  const beat = { tool: 'Bash cargo test', since: now - 360_000, active: true }

  // Six minutes in, with the worker's beat.
  await act(async () => root.render(<TurnSteps turn={turn(360_000)} live busy={beat} />))
  expect(latest()).toBe('cargo test · 6m 00s')
  // Past a beat with none, the tool has ended: no timer.
  await act(async () => root.render(<TurnSteps turn={turn(360_000)} live />))
  expect(latest()).toBe('cargo test')
  // A tool too young for a beat counts from its step.
  await act(async () => root.render(<TurnSteps turn={turn(3_000)} live />))
  expect(latest()).toBe('cargo test · 3s')

  const done = turn(3_000, { ended_at: now, marks: { sent_at: now - 401_000, first_output_at: now - 396_000 } })
  await act(async () => root.render(<TurnSteps turn={done} />))
  expect(host.querySelector('.turn-timings')?.textContent).toBe('Waited 1s · first output in 4s')
  await act(async () => root.unmount())
  host.remove()
})

test('the timer only follows the step the beat names', async () => {
  const { TurnSteps } = await import('./TurnSteps.tsx')
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  const now = Date.now()
  const turn = (...entries: Partial<SubagentEntry>[]) =>
    ({ turn: 't1', started_at: now - 400_000, entries: entries.map((e) => ({ kind: 'tool', at: now - 60_000, ...e })) }) as TurnView
  const latest = () => host.querySelector('.turn-group-latest')?.textContent
  const beat = { tool: 'Bash cargo test', since: now - 60_000, active: true }
  const show = (t: TurnView, busy = beat) => act(async () => root.render(<TurnSteps turn={t} live busy={busy} />))

  await show(turn({ text: 'Bash cargo test' }))
  expect(latest()).toBe('cargo test · 1m 00s')
  // An error came after it.
  await show(turn({ text: 'Bash cargo test' }, { kind: 'error', text: 'permission denied' }))
  expect(latest()).toBe('permission denied')
  // A newer tool than the one the beat names.
  await show(turn({ text: 'Bash cargo test' }, { text: 'Read src/main.rs' }))
  expect(latest()).toBe('Read main.rs')
  // The beat cuts its line to 200 characters; the step keeps all of it.
  const long = `Bash ${'x'.repeat(300)}`
  await show(turn({ text: long }), { ...beat, tool: `${long.slice(0, 199)}…` })
  expect(latest()).toBe(`${'x'.repeat(300)} · 1m 00s`)
  await act(async () => root.unmount())
  host.remove()
})
