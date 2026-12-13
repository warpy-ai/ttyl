import { GlobalRegistrator } from '@happy-dom/global-registrator'
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import { followAppearance, paintedScheme, setAppearance, startAppearance } from './appearance.ts'
import { platform, setPlatformForTests } from './keys.ts'
import { DEFAULT_APPEARANCE, type Appearance, type Hex } from './theme.ts'
import type { StreamEvent } from './types.ts'

beforeAll(() => {
  GlobalRegistrator.register()
  startAppearance()
})
afterAll(() => GlobalRegistrator.unregister())

/** A ttyld whose answers to each PUT come when the test says. */
function slowTtyld() {
  const pending: { body: Appearance; ok: () => void; fail: () => void }[] = []
  const api = <T,>(_method: string, _path: string, body?: unknown) =>
    new Promise<T>((resolve, reject) =>
      pending.push({ body: body as Appearance, ok: () => resolve(body as T), fail: () => reject(new Error('ttyld refused')) }),
    )
  return { api, pending }
}

const withAccent = (accent: string): Appearance => ({ ...DEFAULT_APPEARANCE, accent: accent as Hex })
const painted = () => document.documentElement.style.getPropertyValue('--accent')
const settle = () => new Promise((r) => setTimeout(r, 0))

describe('setAppearance', () => {
  beforeEach(async () => {
    const ttyld = slowTtyld()
    const save = setAppearance(ttyld, withAccent('#111111'))
    ttyld.pending[0]!.ok()
    await save
  })

  test('paints at once, before ttyld answers', () => {
    const ttyld = slowTtyld()
    void setAppearance(ttyld, withAccent('#3d6ef5'))
    expect(painted()).toBe('#3d6ef5')
    ttyld.pending[0]!.ok()
  })

  test('an older save answering last does not paint over the newer one', async () => {
    const ttyld = slowTtyld()
    const first = setAppearance(ttyld, withAccent('#3d6ef5'))
    const second = setAppearance(ttyld, withAccent('#35b27a'))
    ttyld.pending[1]!.ok()
    await second
    ttyld.pending[0]!.ok()
    await first
    expect(painted()).toBe('#35b27a')
  })

  test('an older save failing after the newer one succeeded rolls nothing back', async () => {
    const ttyld = slowTtyld()
    const first = setAppearance(ttyld, withAccent('#3d6ef5'))
    const second = setAppearance(ttyld, withAccent('#35b27a'))
    ttyld.pending[1]!.ok()
    await second
    ttyld.pending[0]!.fail()
    await first
    await settle()
    expect(painted()).toBe('#35b27a')
  })

  test('the newest save failing goes back to what ttyld last saved, not to an unsaved pick', async () => {
    const ttyld = slowTtyld()
    const first = setAppearance(ttyld, withAccent('#3d6ef5'))
    const second = setAppearance(ttyld, withAccent('#35b27a'))
    ttyld.pending[0]!.fail()
    await first
    expect(painted()).toBe('#35b27a')
    ttyld.pending[1]!.fail()
    await expect(second).rejects.toThrow('ttyld refused')
    expect(painted()).toBe('#111111')
  })
})

describe('the translucent window', () => {
  const desktop = platform
  afterAll(() => setPlatformForTests(desktop))
  const save = async (a: Appearance) => {
    const ttyld = slowTtyld()
    const saving = setAppearance(ttyld, a)
    ttyld.pending[0]!.ok()
    await saving
  }
  const seeThrough = () => document.documentElement.classList.contains('translucent')

  test('a Mac window is flat until the owner turns translucency on', async () => {
    setPlatformForTests('mac')
    await save(DEFAULT_APPEARANCE)
    expect(seeThrough()).toBe(false)
    await save({ ...DEFAULT_APPEARANCE, translucent: true })
    expect(seeThrough()).toBe(true)
  })

  test('elsewhere the window stays solid', async () => {
    setPlatformForTests('windows')
    await save({ ...DEFAULT_APPEARANCE, translucent: true })
    expect(seeThrough()).toBe(false)
  })
})

describe('a theme with one scheme', () => {
  const paint = async (a: Partial<Appearance>) => {
    const ttyld = slowTtyld()
    const save = setAppearance(ttyld, { ...DEFAULT_APPEARANCE, ...a })
    ttyld.pending[0]!.ok()
    await save
    const root = document.documentElement
    const classes = ['dark', 'light'].filter((c) => root.classList.contains(c)).join(' ')
    return [classes, root.style.colorScheme, paintedScheme(), root.style.getPropertyValue('--window-bg')]
  }

  test('paints its own scheme whatever scheme is asked for', async () => {
    expect(await paint({ dark_theme: 'sky', scheme: 'dark' })).toEqual(['light', 'light', 'light', '#e9f0f7'])
    expect(await paint({ light_theme: 'ink', scheme: 'light' })).toEqual(['dark', 'dark', 'dark', '#000000'])
  })

  test('hands the asked scheme back to a theme that has it', async () => {
    await paint({ dark_theme: 'sky', scheme: 'dark' })
    expect(await paint({ dark_theme: 'default', scheme: 'dark' })).toEqual(['dark', 'dark', 'dark', '#100e0d'])
  })

  test('each scheme paints its own pick', async () => {
    const both = { dark_theme: 'ink', light_theme: 'sky' }
    expect(await paint({ ...both, scheme: 'dark' })).toEqual(['dark', 'dark', 'dark', '#000000'])
    expect(await paint({ ...both, scheme: 'light' })).toEqual(['light', 'light', 'light', '#e9f0f7'])
  })
})

describe('followAppearance', () => {
  /** A ttyld that answers GETs with `now` and lets the test send stream events. */
  function streaming(now: Appearance) {
    const subs: ((ev: StreamEvent) => void)[] = []
    const shell = {
      api: <T,>() => Promise.resolve(now as T),
      onConnection: () => () => {},
      onEvent: (cb: (ev: StreamEvent) => void) => (subs.push(cb), () => {}),
    }
    return { shell, send: (ev: StreamEvent) => subs.forEach((cb) => cb(ev)) }
  }

  test("a look saved in another window (Settings is its own) paints this one", async () => {
    const ttyld = streaming(withAccent('#111111'))
    followAppearance(ttyld.shell)
    await settle()
    ttyld.send({ type: 'appearance', appearance: withAccent('#e0457b') })
    expect(painted()).toBe('#e0457b')
  })

  test("while this window's own save is out, another window's look waits for its answer", async () => {
    const ttyld = streaming(withAccent('#111111'))
    followAppearance(ttyld.shell)
    await settle()
    const slow = slowTtyld()
    const save = setAppearance(slow, withAccent('#3d6ef5'))
    ttyld.send({ type: 'appearance', appearance: withAccent('#e0457b') })
    expect(painted()).toBe('#3d6ef5')
    slow.pending[0]!.ok()
    await save
    expect(painted()).toBe('#3d6ef5')
  })
})
