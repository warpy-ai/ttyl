import { describe, expect, test } from 'bun:test'
import { claimSpare, readClaim } from './spare.ts'

const stream = (...chunks: string[]) => {
  const queue = chunks.filter(Boolean).map((x) => new TextEncoder().encode(x))
  return (buf: Uint8Array) => {
    const next = queue.shift()
    if (!next) return 0
    buf.set(next)
    return next.length
  }
}

describe('spare worker', () => {
  test('a claim split across chunks is read whole', () => {
    const line = JSON.stringify({ cwd: '/w', env: { A: '1' } })
    expect(readClaim(stream(line.slice(0, 7), line.slice(7) + '\n'))).toEqual({ cwd: '/w', env: { A: '1' } })
  })

  test('input that ends without a claim, or a bad one, is none', () => {
    expect(readClaim(stream(''))).toBeNull()
    expect(readClaim(stream('{"cwd":"/w"'))).toBeNull()
    expect(readClaim(stream('not json\n'))).toBeNull()
    expect(readClaim(stream('{"cwd":1,"env":{}}\n'))).toBeNull()
  })

  test('claiming takes the mate\'s environment and folder, and is no longer a spare', () => {
    const env: Record<string, string | undefined> = { TTYL_SPARE_WORKER: '1', KEEP: 'x' }
    const dirs: string[] = []
    claimSpare(stream('{"cwd":"/mate","env":{"TTYL_ENV_FILE":"/e","KEEP":"y"}}\n'), env, (d) => dirs.push(d), () => {})
    expect(dirs).toEqual(['/mate'])
    expect(env).toEqual({ KEEP: 'y', TTYL_ENV_FILE: '/e' })
  })

  test('with no claim the worker exits', () => {
    let code = -1
    const exit = ((c: number) => {
      code = c
      return undefined as never
    }) as (c: number) => never
    claimSpare(stream(), {}, () => {}, () => {}, exit)
    expect(code).toBe(0)
  })
})
