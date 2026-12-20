import { describe, expect, test } from 'bun:test'
import { createDemoStory } from './demo-story.ts'
import type { RouterChatLine } from './routerChat.ts'

/** The story on a clock the test moves, with the daemon's two hooks recorded. */
function harness() {
  let t = 1_000_000
  const timers: { at: number; fn: () => void }[] = []
  const lines = new Map<string, RouterChatLine>()
  const merges: { number: number; run: string; summary: string; title: string }[] = []
  const dropped: string[] = []
  const story = createDemoStory({
    workspace: 1,
    now: () => t,
    mateId: (n) => `c_${n}`,
    repo: 'acme/web',
    emit: (ev) => lines.set(ev.message.id, ev.message),
    askMerge: (number, run, summary, title) => merges.push({ number, run, summary, title }),
    dropMerge: (run) => dropped.push(run),
    later: (fn, ms) => (timers.push({ at: t + ms, fn }), 0 as never),
  })
  const run = (ms: number) => {
    const end = t + ms
    for (;;) {
      const next = timers.filter((x) => x.at <= end).sort((a, b) => a.at - b.at)[0]
      if (!next) break
      timers.splice(timers.indexOf(next), 1)
      t = next.at
      next.fn()
    }
    t = end
  }
  return { story, run, lines, merges, dropped }
}

describe('demo story', () => {
  test('is at rest until the owner says a goal', () => {
    const { story } = harness()
    expect(story.chat()).toEqual([])
    expect(story.debug(10).events).toEqual([])
    expect(story.board().stages.every((s) => s.mates.every((m) => !m.busy))).toBe(true)
    expect(story.score('r_81')).toBeNull()
  })

  test('three lanes run, one asks, the answer leads to a scored PR and a merge card', () => {
    const { story, run, lines, merges } = harness()
    story.goal('Rate limit /share')
    run(4_000)
    expect((story.board().leases ?? []).map((l) => l.run).sort()).toEqual(['r_81', 'r_82', 'r_83'])
    expect(story.board().stages[0]!.mates.filter((m) => m.busy)).toHaveLength(3)

    run(12_000)
    const ask = [...lines.values()].find((l) => l.kind === 'ask')
    expect(ask?.kind).toBe('ask')
    expect(ask?.options).toEqual(['Per IP', 'Per user'])
    // Nothing moves on without the owner.
    run(60_000)
    expect(merges).toEqual([])
    expect(story.score('r_81')).toBeNull()

    story.answer('Per user')
    expect([...lines.values()].find((l) => l.kind === 'ask')!.state).toBe('answered')
    run(15_000)
    expect(story.score('r_81')?.run_score?.pass).toBe(true)
    expect(merges.map((m) => [m.number, m.run, m.title])).toEqual([[58, 'r_81', 'Rate limit /share']])
    expect(story.board().leases).toEqual([])
  })

  test('a new goal starts over, and its events sit past the cursor a poller already holds', () => {
    const { story, run, merges, dropped } = harness()
    story.goal('one')
    run(14_000)
    story.answer('Per user')
    run(15_000)
    expect(merges).toHaveLength(1)
    const held = story.page(0, 1000).events.at(-1)!.seq
    story.goal('two')
    expect(dropped).toEqual(['r_81'])
    expect(story.chat().map((l) => l.text)).toEqual(['two'])
    expect(story.score('r_81')).toBeNull()
    run(4_000)
    const fresh = story.page(held, 100).events
    expect(fresh.length).toBeGreaterThan(3)
    expect(fresh.every((e) => e.seq > held)).toBe(true)
    expect(story.debug(1).last_seq).toBeGreaterThan(held)
  })

  test('the PR follows the owner’s answer', () => {
    for (const [pick, by] of [['Per IP', 'IP'], ['Per user', 'user']] as const) {
      const { story, run, merges } = harness()
      story.goal('Rate limit /share')
      run(14_000)
      story.answer(pick)
      run(15_000)
      expect(merges[0]!.summary).toContain(`per ${by} `)
      const impl = story.score('r_81')!.stages.find((s) => s.stage === 'implement')!
      expect(impl.criteria[0]!.hint).toBe(`Limits per ${by}, as answered`)
      expect(story.page(0, 100).events.some((e) => e.detail.includes(`keying the limit by ${by}`))).toBe(true)
    }
  })

  test('only its own workspace and run read the story', () => {
    const { story, run } = harness()
    story.goal('one')
    run(14_000)
    story.answer('Per user')
    run(15_000)
    expect(story.owns(1)).toBe(true)
    expect(story.owns(2)).toBe(false)
    expect(story.chat(2)).toEqual([])
    expect(story.scores(2)).toEqual([])
    expect(story.scores(1)).toHaveLength(1)
    expect(story.score('r_82')).toBeNull()
    expect(story.score('r_81')).not.toBeNull()
  })

  test('the event page reads after a cursor', () => {
    const { story, run } = harness()
    story.goal('one')
    run(3_000)
    const all = story.page(0, 100)
    expect(all.more).toBe(false)
    const rest = story.page(all.events[1]!.seq, 100)
    expect(rest.events).toHaveLength(all.events.length - 2)
  })
})
