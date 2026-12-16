import { expect, test } from 'bun:test'
import { acquireBuildSlot, isHeavyBuild, releaseBuildSlot } from '../src/build-slot.ts'
import type { Request } from '../src/protocol.ts'

test('cargo and xcodebuild count as heavy, however they are started', () => {
  for (const c of [
    'cargo test',
    'cargo build --release',
    'cd crates && cargo clippy -- -D warnings',
    'RUST_LOG=x CARGO_TARGET_DIR=/t cargo test -p ttyld',
    'xcodebuild -scheme App build',
    'make && cargo check',
    '(cargo run)',
    '~/.cargo/bin/cargo test',
    '$HOME/.cargo/bin/cargo test -p ttyld',
    '"$HOME/.cargo/bin/cargo" build',
    'time cargo test',
    'nice -n 10 cargo build',
    'env FOO=1 cargo check',
    'sudo nice cargo test',
    'bun run tauri build',
    'npx tauri build',
  ])
    expect(isHeavyBuild(c)).toBe(true)
})

test('cheap cargo subcommands, other commands and non-commands are left alone', () => {
  for (const c of ['cargo fmt --all', '~/.cargo/bin/cargo fmt', 'time cargo --version', 'tauri dev', 'cargo metadata', 'echo cargo', 'ls cargo-target', 'bun test', 'git log', '', undefined, 7])
    expect(isHeavyBuild(c)).toBe(false)
})

const hubAnswering = (answers: (string | Error | undefined)[]) => {
  const seen: Request[] = []
  return {
    seen,
    request: async (r: Request) => {
      seen.push(r)
      const a = answers.shift()
      if (a instanceof Error) throw a
      return a
    },
  }
}

test('a full machine makes the build wait, and the granted token comes back', async () => {
  const hub = hubAnswering(['wait:2/2', 'wait:2/2', 'granted:b7'])
  const waits: string[] = []
  const slept: number[] = []
  const t = await acquireBuildSlot(hub, 'cargo test', { pollMs: 5, sleep: async (ms) => void slept.push(ms), onWait: (r) => waits.push(r) })
  expect(t).toBe('b7')
  expect(waits).toEqual(['2/2'])
  expect(slept).toEqual([5, 5])
  expect(hub.seen[0]).toEqual({ type: 'build_slot', action: 'acquire', command: 'cargo test' })
})

test('the build runs without a slot when ttyld errors, says nothing or the wait runs out', async () => {
  expect(await acquireBuildSlot(hubAnswering([new Error('closed')]), 'cargo test')).toBeUndefined()
  expect(await acquireBuildSlot(hubAnswering([undefined]), 'cargo test')).toBeUndefined()
  const full = { request: async () => 'wait:2/2' as string }
  expect(await acquireBuildSlot(full, 'cargo test', { pollMs: 10, maxWaitMs: 30, sleep: async () => {} })).toBeUndefined()
})

test('an aborted wait gives up at once', async () => {
  const c = new AbortController()
  c.abort()
  expect(await acquireBuildSlot(hubAnswering(['wait:2/2']), 'cargo test', { signal: c.signal })).toBeUndefined()
})

test('release hands the token back and never throws', async () => {
  const hub = hubAnswering(['ok'])
  await releaseBuildSlot(hub, 'b7')
  expect(hub.seen[0]).toEqual({ type: 'build_slot', action: 'release', token: 'b7' })
  await releaseBuildSlot(hubAnswering([new Error('gone')]), 'b7')
})
