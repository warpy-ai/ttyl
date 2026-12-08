import { describe, expect, test } from 'bun:test'
import { activitySender, activityTracker, liveTurn, STEPS_RETRY_MS } from '../src/activity.ts'
import { psSeconds, treeCpu, workSampler, type Proc } from '../src/busy.ts'
import type { Request } from '../src/protocol.ts'

describe('busy', () => {
  test("ps's time column, in seconds", () => {
    expect(psSeconds('0:01.50')).toBe(1.5)
    expect(psSeconds('12:03')).toBe(723)
    expect(psSeconds('01:00:00')).toBe(3600)
    expect(psSeconds('2-00:00:01')).toBe(172_801)
    expect(psSeconds('junk')).toBe(0)
  })

  test('only the tools below the agent count, not the agent itself', () => {
    const procs: Proc[] = [
      { pid: 1, ppid: 0, cpu: 0 },
      { pid: 10, ppid: 1, cpu: 50 }, // the worker
      { pid: 11, ppid: 10, cpu: 40 }, // the agent
      { pid: 12, ppid: 11, cpu: 3 }, // bash
      { pid: 13, ppid: 12, cpu: 7 }, // cargo
      { pid: 20, ppid: 1, cpu: 99 }, // someone else
    ]
    expect([...treeCpu(procs, 10)]).toEqual([
      [12, 3],
      [13, 7],
    ])
  })

  test('work is CPU used since the last look; a failing ps counts as work', () => {
    let cargo = 7
    let agent = 40
    const ps = (): Proc[] => [
      { pid: 11, ppid: 10, cpu: agent },
      { pid: 13, ppid: 11, cpu: cargo },
    ]
    const worked = workSampler(10, ps, 1)
    expect(worked()).toBe(false)
    cargo += 30
    expect(worked()).toBe(true)
    // An agent spinning on its own, with its tool asleep, isn't work.
    agent += 30
    cargo += 0.2
    expect(worked()).toBe(false)
    const broken = workSampler(10, () => {
      throw new Error('no ps')
    })
    expect(broken()).toBe(true)
  })

  test('an open tool call beats until it ends, and the turn ending closes it', async () => {
    const out: Request[] = []
    let n = 0
    const live = liveTurn((f) => out.push(f), () => 5, 1, { everyMs: 5, work: () => n++ % 2 === 1 })
    live.begin('m_1')
    live.toolStart('t1', 'Bash cargo build')
    live.toolStart('t2', 'Read a.ts')
    await Bun.sleep(30)
    const beats = out.filter((f) => f.type === 'busy')
    expect(beats.length).toBeGreaterThan(1)
    expect(beats[0]).toEqual({ type: 'busy', tool: 'Bash cargo build', since: 5, working: true })
    live.toolEnd('t1')
    live.toolEnd('t2')
    expect(out.at(-1)).toEqual({ type: 'busy', tool: null, since: null, working: false })
    const after = out.length
    await Bun.sleep(20)
    expect(out.length).toBe(after)
    // A short tool sends nothing; the turn's end closes what is open.
    live.toolStart('t3', 'Bash sleep 900')
    live.toolEnd('t3')
    expect(out.length).toBe(after)
    live.toolStart('t4', 'Bash sleep 900')
    await Bun.sleep(12)
    live.end()
    expect(out.filter((f) => f.type === 'busy').at(-1)).toEqual({ type: 'busy', tool: null, since: null, working: false })
  })

  test("a Claude mate's tool call is open from its tool_use to its tool_result", async () => {
    const out: Request[] = []
    const a = activityTracker((f) => out.push(f), () => 1, 1, { everyMs: 5, work: () => true })
    a.begin('m_1')
    const use = { type: 'assistant', parent_tool_use_id: null, message: { content: [{ type: 'tool_use', id: 'tu1', name: 'Bash', input: { command: 'cargo build' } }] } }
    a.feed(use)
    await Bun.sleep(15)
    expect(out.some((f) => f.type === 'busy' && f.tool === 'Bash cargo build' && f.working)).toBe(true)
    a.feed({ type: 'user', parent_tool_use_id: null, message: { content: [{ type: 'tool_result', tool_use_id: 'tu1', content: 'ok' }] } })
    expect(out.at(-1)).toEqual({ type: 'busy', tool: null, since: null, working: false })
    a.end()
  })

  test("an older ttyld refusing a beat doesn't turn the live steps off", async () => {
    const sent: string[] = []
    const logs: string[] = []
    const hub = {
      request: async (r: Request) => {
        if (r.type === 'busy') throw new Error('unknown variant `busy`')
        sent.push(r.type)
      },
    }
    const send = activitySender(hub, (m) => logs.push(m))
    send({ type: 'busy', tool: 'Bash x', since: 1, working: true })
    await Bun.sleep(1)
    send({ type: 'activity', turn: 'm_1' })
    await Bun.sleep(1)
    expect(sent).toEqual(['activity'])
    expect(logs).toEqual([])
  })

  test('a slow ttyld that took steps before never turns them off', async () => {
    let down = false
    const sent: string[] = []
    const logs: string[] = []
    const hub = {
      request: async (r: Request) => {
        if (down) throw new Error('the ttyl app did not answer; it may not be running')
        sent.push((r as { turn: string }).turn)
      },
    }
    const send = activitySender(hub, (m) => logs.push(m))
    send({ type: 'activity', turn: 'a' })
    await Bun.sleep(1)
    down = true
    send({ type: 'activity', turn: 'b' })
    send({ type: 'activity', turn: 'c' })
    await Bun.sleep(1)
    down = false
    send({ type: 'activity', turn: 'd' })
    await Bun.sleep(1)
    expect(sent).toEqual(['a', 'd'])
    expect(logs).toEqual([
      'live turn steps failed (the ttyl app did not answer; it may not be running); still sending them',
      'live turn steps are back',
    ])
  })

  test('a ttyld that never took a step pauses them, then they try again', async () => {
    let t = 0
    let old = true
    const sent: string[] = []
    const logs: string[] = []
    const hub = {
      request: async (r: Request) => {
        if (old) throw new Error('the ttyl app did not answer; it may not be running')
        sent.push((r as { turn: string }).turn)
      },
    }
    const send = activitySender(hub, (m) => logs.push(m), () => t)
    send({ type: 'activity', turn: 'a' })
    await Bun.sleep(1)
    expect(logs).toHaveLength(1)
    expect(logs[0]).toStartWith(`live turn steps paused for ${STEPS_RETRY_MS / 1000} s`)
    old = false
    t = STEPS_RETRY_MS - 1
    send({ type: 'activity', turn: 'b' })
    await Bun.sleep(1)
    expect(sent).toEqual([])
    t = STEPS_RETRY_MS
    send({ type: 'activity', turn: 'c' })
    await Bun.sleep(1)
    expect(sent).toEqual(['c'])
    expect(logs.at(-1)).toBe('live turn steps are back')
  })
})
