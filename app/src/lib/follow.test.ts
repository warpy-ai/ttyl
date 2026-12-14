import { GlobalRegistrator } from '@happy-dom/global-registrator'
import { afterAll, beforeAll, expect, test } from 'bun:test'

beforeAll(() => GlobalRegistrator.register())
afterAll(() => GlobalRegistrator.unregister())

// happy-dom has no layout: the box is 300px tall and its content `height`.
function box(height: number) {
  const el = document.createElement('div')
  const content = document.createElement('div')
  el.append(content)
  let top = 0
  const size = { height, view: 300 }
  Object.defineProperty(el, 'clientHeight', { get: () => size.view })
  Object.defineProperty(el, 'scrollHeight', { get: () => Math.max(size.height, size.view) })
  Object.defineProperty(el, 'scrollTop', {
    get: () => top,
    set: (v: number) => void (top = Math.max(0, Math.min(v, Math.max(size.height, size.view) - size.view))),
  })
  // The reader scrolling: the position moves, then the scroll event lands.
  const scroll = (to: number) => {
    el.scrollTop = to
    el.dispatchEvent(new Event('scroll'))
  }
  return { el, content, size, scroll }
}

test('it follows new content while at the bottom', async () => {
  const { followBottom } = await import('./follow.ts')
  const b = box(1000)
  const f = followBottom(b.el, b.content)
  f.resized()
  expect(b.el.scrollTop).toBe(700)
  b.size.height = 1400
  f.resized()
  expect(b.el.scrollTop).toBe(1100)
  f.dispose()
})

// The input line growing shrinks the scroller (#742): the newest line stays above it.
test('the scroller shrinking under a growing input line keeps the bottom pinned', async () => {
  const { followBottom } = await import('./follow.ts')
  const b = box(1000)
  const f = followBottom(b.el, b.content)
  f.resized()
  expect(b.el.scrollTop).toBe(700)
  b.size.view = 240
  f.resized()
  expect(b.el.scrollTop).toBe(760)
  f.dispose()
})

test('scrolling up holds the view while updates arrive, until you reach the bottom again', async () => {
  const { followBottom } = await import('./follow.ts')
  const b = box(1000)
  const f = followBottom(b.el, b.content)
  f.resized()
  b.el.dispatchEvent(new WheelEvent('wheel', { deltaY: -40 }))
  b.scroll(400)
  expect(f.on).toBe(false)
  // Scroll anchoring stays off: the virtualizer keeps the place.
  expect(b.el.style.overflowAnchor).toBe('none')
  // A status note, tool steps, a new message: the content grows, the view stays.
  for (const h of [1100, 1300, 1600]) {
    b.size.height = h
    f.resized()
    expect(b.el.scrollTop).toBe(400)
  }
  // Back down to the bottom: it sticks again.
  b.scroll(1300)
  expect(f.on).toBe(true)
  b.size.height = 1800
  f.resized()
  expect(b.el.scrollTop).toBe(1500)
  f.dispose()
})

test('a wheel or key up lets go before its scroll event lands', async () => {
  const { followBottom } = await import('./follow.ts')
  const b = box(1000)
  const f = followBottom(b.el, b.content)
  f.resized()
  b.el.dispatchEvent(new WheelEvent('wheel', { deltaY: -40 }))
  expect(f.on).toBe(false)
  // An update between the wheel and its scroll doesn't snap back down.
  b.size.height = 1200
  f.resized()
  expect(b.el.scrollTop).toBe(700)
  f.follow()
  expect(b.el.scrollTop).toBe(900)
  b.el.dispatchEvent(new KeyboardEvent('keydown', { key: 'PageUp' }))
  expect(f.on).toBe(false)
  f.follow()
  // Down keys and wheels never let go.
  b.el.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown' }))
  b.el.dispatchEvent(new WheelEvent('wheel', { deltaY: 40 }))
  expect(f.on).toBe(true)
  f.dispose()
})

test('sending a message follows again; jumping back releases', async () => {
  const { followBottom } = await import('./follow.ts')
  const b = box(1000)
  const f = followBottom(b.el, b.content)
  f.resized()
  b.el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Home' }))
  b.scroll(100)
  expect(f.on).toBe(false)
  b.size.height = 1100
  f.follow()
  expect(f.on).toBe(true)
  expect(b.el.scrollTop).toBe(800)
  f.release()
  b.size.height = 1300
  f.resized()
  expect(b.el.scrollTop).toBe(800)
  f.dispose()
})

test('a box too short to scroll stays following on a wheel up', async () => {
  const { followBottom } = await import('./follow.ts')
  const b = box(200)
  const f = followBottom(b.el, b.content)
  b.el.dispatchEvent(new WheelEvent('wheel', { deltaY: -40 }))
  expect(f.on).toBe(true)
  f.dispose()
})

test('a reply that streamed in the draft is known, one that did not is not', async () => {
  const { streamedLive, sentByYou } = await import('./follow.ts')
  expect(streamedLive('Fixed the  scroll.\nNext', 'Fixed the scroll. Next, the rail.')).toBe(true)
  expect(streamedLive('Let me look at the code first.', 'Fixed the scroll.')).toBe(false)
  expect(streamedLive(undefined, 'Fixed.')).toBe(false)
  expect(streamedLive('   ', 'Fixed.')).toBe(false)
  expect(sentByYou({ role: 'user' })).toBe(true)
  expect(sentByYou({ role: 'user', from: '#3' })).toBe(false)
  expect(sentByYou({ role: 'user', routine: 'r1' })).toBe(false)
  expect(sentByYou({ role: 'mate' })).toBe(false)
})

test("a reply's turn is the one running when it landed, or the one that just ended", async () => {
  const { replyTurn } = await import('./follow.ts')
  const turns = [
    { turn: 'u1', started_at: 100 },
    { turn: 'u3', started_at: 500 },
  ]
  // Through the reply tool, while u1 runs; sent for u1 once it ended, before u3.
  expect(replyTurn(turns, { created_at: 300 })?.turn).toBe('u1')
  expect(replyTurn(turns, { created_at: 499 })?.turn).toBe('u1')
  expect(replyTurn(turns, { created_at: 800 })?.turn).toBe('u3')
  // Older than every turn the box knows.
  expect(replyTurn(turns, { created_at: 50 })).toBeUndefined()
})

test('rows measuring above the view move the position without letting go', async () => {
  const { followBottom } = await import('./follow.ts')
  const b = box(1000)
  const f = followBottom(b.el, b.content)
  f.resized()
  // A row above shrank by 120px; the virtualizer moves the position to match.
  b.size.height = 880
  b.scroll(560)
  b.scroll(450)
  expect(f.on).toBe(true)
  f.resized()
  expect(b.el.scrollTop).toBe(580)
  f.dispose()
})

test('a selection dragged upward lets go', async () => {
  const { followBottom } = await import('./follow.ts')
  const b = box(1000)
  const f = followBottom(b.el, b.content)
  f.resized()
  b.el.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }))
  b.scroll(600)
  expect(f.on).toBe(false)
  window.dispatchEvent(new PointerEvent('pointerup'))
  b.scroll(700)
  expect(f.on).toBe(true)
  f.dispose()
})

test('a small trackpad tick up lets go, even inside the slack', async () => {
  const { followBottom } = await import('./follow.ts')
  const b = box(1000)
  const f = followBottom(b.el, b.content)
  f.resized()
  b.el.dispatchEvent(new WheelEvent('wheel', { deltaY: -6 }))
  b.scroll(694)
  expect(f.on).toBe(false)
  b.size.height = 1100
  f.resized()
  expect(b.el.scrollTop).toBe(694)
  f.dispose()
})

test('a released box stays released through a small step up', async () => {
  const { followBottom } = await import('./follow.ts')
  const b = box(1000)
  const f = followBottom(b.el, b.content)
  f.resized()
  f.release()
  // The first frame of a smooth scrollIntoView, still inside the slack.
  b.scroll(690)
  expect(f.on).toBe(false)
  b.size.height = 1100
  f.resized()
  expect(b.el.scrollTop).toBe(690)
  // Scrolling back down to the bottom pins it again.
  b.scroll(800)
  expect(f.on).toBe(true)
  f.dispose()
})

test('a row above growing while you read just inside the slack does not pin', async () => {
  const { followBottom } = await import('./follow.ts')
  const b = box(1000)
  const f = followBottom(b.el, b.content)
  f.resized()
  b.el.dispatchEvent(new WheelEvent('wheel', { deltaY: -10 }))
  b.scroll(690)
  expect(f.on).toBe(false)
  // The virtualizer adds the row's growth to the position: same distance.
  b.size.height = 1040
  b.scroll(730)
  expect(f.on).toBe(false)
  f.dispose()
})

test('a wheel down at the very bottom pins again', async () => {
  const { followBottom } = await import('./follow.ts')
  const b = box(1000)
  const f = followBottom(b.el, b.content)
  f.resized()
  b.el.dispatchEvent(new WheelEvent('wheel', { deltaY: -4 }))
  b.scroll(696)
  b.scroll(700)
  expect(f.on).toBe(true)
  b.el.dispatchEvent(new WheelEvent('wheel', { deltaY: -4 }))
  expect(f.on).toBe(false)
  // No room left to scroll: no scroll event, the wheel itself pins.
  b.el.dispatchEvent(new WheelEvent('wheel', { deltaY: 30 }))
  expect(f.on).toBe(true)
  f.dispose()
})

test('a pointer held when the window loses focus stops counting as held', async () => {
  const { followBottom } = await import('./follow.ts')
  const b = box(1000)
  const f = followBottom(b.el, b.content)
  f.resized()
  b.el.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }))
  window.dispatchEvent(new Event('blur'))
  // The virtualizer moving the position up isn't the reader.
  b.scroll(650)
  expect(f.on).toBe(true)
  f.dispose()
})

test('it says when it lets go of the bottom and when it sticks again (#685)', async () => {
  const { followBottom } = await import('./follow.ts')
  const b = box(1000)
  const heard: boolean[] = []
  const f = followBottom(b.el, b.content, (on) => heard.push(on))
  f.resized()
  b.el.dispatchEvent(new WheelEvent('wheel', { deltaY: -40 }))
  b.el.dispatchEvent(new WheelEvent('wheel', { deltaY: -40 }))
  f.follow()
  expect(heard).toEqual([false, true])
  f.dispose()
})

test('"N new below" counts what came in after the last line you saw (#685)', async () => {
  const { newBelow } = await import('./follow.ts')
  const ms = ['a', 'b', 'c', 'd'].map((id) => ({ id }))
  expect(newBelow(ms, 'b')).toBe(2)
  expect(newBelow(ms, 'd')).toBe(0)
  // Following (nothing seen) or another session (not in the list): no pill.
  expect(newBelow(ms, null)).toBe(0)
  expect(newBelow(ms, 'zz')).toBe(0)
})
