import { GlobalRegistrator } from '@happy-dom/global-registrator'
import { afterAll, beforeAll, expect, test } from 'bun:test'
import { moveLocalRatings } from './ratings.ts'

beforeAll(() => GlobalRegistrator.register())
afterAll(() => GlobalRegistrator.unregister())

const KEY = 'ttyl.ratings'

/** A ttyld that knows replies `m1` and `m2`, refuses the owner's `u1`, and is unreachable when `down`. */
function ttyld(down = false) {
  const rated: [string, unknown][] = []
  const api = async <T,>(method: string, path: string, body?: unknown): Promise<T> => {
    if (down) throw new Error('ttyld is not running')
    const id = decodeURIComponent(path.split('/')[3]!)
    expect([method, path.split('/')[4]]).toEqual(['PUT', 'rating'])
    if (id === 'u1') throw new Error("only a mate's reply takes a rating")
    if (id !== 'm1' && id !== 'm2') throw new Error(`no message ${id}`)
    rated.push([id, (body as { rating: unknown }).rating])
    return null as T
  }
  return { api, rated }
}

test("this Mac's old ratings go to ttyld once, and the key goes", async () => {
  localStorage.setItem(KEY, JSON.stringify([['m1', 'up'], ['gone', 'down'], ['u1', 'up'], ['m2', 'down'], ['bad', 'meh']]))
  const t = ttyld()
  await moveLocalRatings(t)
  expect(t.rated).toEqual([['m1', 'up'], ['m2', 'down']])
  expect(localStorage.getItem(KEY)).toBeNull()
  await moveLocalRatings(t)
  expect(t.rated.length).toBe(2)
})

test('with ttyld unreachable the ratings wait for the next start', async () => {
  localStorage.setItem(KEY, JSON.stringify([['m1', 'up']]))
  await moveLocalRatings(ttyld(true))
  expect(JSON.parse(localStorage.getItem(KEY)!)).toEqual([['m1', 'up']])
  localStorage.clear()
})

test('storage that refuses the write leaves the move quiet', async () => {
  const real = globalThis.localStorage
  const refusing = { getItem: () => JSON.stringify([['m1', 'up'], ['m2', 'boom']]), setItem: refuse, removeItem: refuse }
  function refuse(): never {
    throw new Error('SecurityError')
  }
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: refusing })
  try {
    const t = ttyld()
    await expect(moveLocalRatings(t)).resolves.toBeUndefined()
    expect(t.rated).toEqual([['m1', 'up']])
  } finally {
    Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: real })
  }
})
