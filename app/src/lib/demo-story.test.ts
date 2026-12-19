import { describe, expect, test } from 'bun:test'
import { createDemoStory } from './demo-story.ts'
import type { RouterChatLine } from './routerChat.ts'

/** The story on a clock the test moves, with the daemon's two hooks recorded. */
function harness() {
  let t = 1_000_000
  const timers: { at: number; fn: () => void }[] = []
  const lines = new Map<string, RouterChatLine>()
  const merges: { number: number; run: string }[] = []
  const story = createDemoStory({
    workspace: 1,
    now: () => t,
    mateId: (n) => `c_${n}`,
    repo: 'acme/web',
    emit: (ev) => lines.set(ev.message.id, ev.message),
    askMerge: (number, run) => merges.push({ number, run }),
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
  return { story, run, lines, merges }
}

describe('demo story', () => {
  test('is at rest until the owner says a goal', () => {
    const { story } = harness()
    expect(story.chat()).toEqual([])
    expect(story.debug(10).events).toEqual([])
    expect(story.board().stages.every((s) => s.mates.every((m) => !m.busy))).toBe(true)
    expect(story.score()).toBeNull()
  })

  test('three lanes run, one asks, the answer leads to a scored PR and a merge card', () => {
    const { story, run, lines, merges } = harness()
    story.goal('Rate limit /share')
    run(4_000)
    expect((story.board().leases ?? []).map((l) => l.run).sort()).toEqual(['r_81', 'r_82', 'r_83'])
    expect(story.board().stages[0]!.mates.filter((m) => m.busy)).toHaveLength(3)

    run(12_000)
    const ask = lines.get('story-ask')
    expect(ask?.kind).toBe('ask')
    expect(ask?.options).toEqual(['Per IP', 'Per user'])
    // Nothing moves on without the owner.
    run(60_000)
    expect(merges).toEqual([])
    expect(story.score()).toBeNull()

    story.answer('Per user')
    expect(lines.get('story-ask')!.state).toBe('answered')
    run(15_000)
    expect(story.score()?.run_score?.pass).toBe(true)
    expect(merges).toEqual([{ number: 58, run: 'r_81' }])
    expect(story.board().leases).toEqual([])
  })

  test('a new goal starts over', () => {
    const { story, run } = harness()
    story.goal('one')
    run(20_000)
    story.goal('two')
    expect(story.chat().map((l) => l.text)).toEqual(['two'])
    expect(story.page(0, 100).events).toEqual([])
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
