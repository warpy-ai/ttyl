import { GlobalRegistrator } from '@happy-dom/global-registrator'
import { afterAll, afterEach, beforeAll, describe, expect, jest, test } from 'bun:test'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import type { Bridge } from '../lib/bridge.ts'
import type { CallMode } from '../lib/call.ts'
import type { SpeechEvent } from '../lib/speech.ts'
import type { CallView, MateView, MessageView, StreamEvent } from '../lib/types.ts'
import type { VoiceEvent, VoiceMode } from '../lib/voice.ts'
import { Call, TALK_HOLD_MS } from './Call.tsx'

// The call in a browser-like page, against a stand-in for the shell's mic
// and speech queue and for ttyld's message stream.

beforeAll(() => {
  GlobalRegistrator.register()
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
})
afterAll(() => GlobalRegistrator.unregister())

const mate = (number: number, name: string) =>
  ({ id: `c_${number}`, number, name, status: 'waiting', slot: number, workspace: 2, created_at: 0 }) as unknown as MateView
const MATES = [mate(7, 'eng'), mate(4, 'pm'), mate(12, 'review')]

/**
 * The shell's mic, ttyld's stream and the stage, faked. `modes` is each mode
 * the mic took, in order; with `slow`, a mode lands only when `land()` says.
 */
function fakeShell(mode: VoiceMode, slow = false) {
  const voice = new Set<(ev: VoiceEvent) => void>()
  const speech = new Set<(ev: SpeechEvent) => void>()
  const stream = new Set<(ev: StreamEvent) => void>()
  const modes: VoiceMode[] = []
  const calls: string[] = []
  /** Each set of mates the shell was told are in the call, for "Speak replies: In a call". */
  const inCall: string[][] = []
  const waiting: (() => void)[] = []
  /** ttyld's call room: what the app asked of it, and the view it answers with. */
  const requests: string[] = []
  let room: CallView = { workspace: 2, started_at: 0, marks: [], pointers: [], feeds: [] }
  const hear = (ev: VoiceEvent) => voice.forEach((cb) => cb(ev))
  const take = (m: VoiceMode) => {
    modes.push(m)
    hear({ kind: 'state', mode: m, live: m === 'open_mic' })
  }
  const bridge = {
    voiceState: async () => ({ mode, live: mode === 'open_mic' }),
    voiceSetMode: (m: VoiceMode) => (slow ? new Promise<void>((done) => waiting.push(() => (take(m), done()))) : (take(m), Promise.resolve())),
    onVoice: (cb: (ev: VoiceEvent) => void) => (voice.add(cb), () => void voice.delete(cb)),
    onSpeech: (cb: (ev: SpeechEvent) => void) => (speech.add(cb), () => void speech.delete(cb)),
    speechSetCall: async (ids: string[]) => void inCall.push(ids),
    onEvent: (cb: (ev: StreamEvent) => void) => (stream.add(cb), () => void stream.delete(cb)),
    hideCall: async () => void calls.push('hideCall'),
    focusBar: async () => void calls.push('focusBar'),
    openBox: async (id: string) => void calls.push(`openBox:${id}`),
    api: async (method: string, path: string, body?: unknown) => {
      if (!path.startsWith('/v1/workspaces/2/call')) return { login: 'lucas' }
      requests.push(`${method} ${path} ${body ? JSON.stringify(body) : ''}`.trim())
      if (path.includes('/lines/')) room = { ...room, saved: '/m/projects/2/calls/2026-12-06-181200.md' }
      return room
    },
  } as unknown as Bridge
  return {
    bridge,
    modes,
    calls,
    inCall,
    land: () => act(async () => void waiting.splice(0).forEach((f) => f())),
    voice: (ev: VoiceEvent) => act(() => hear(ev)),
    speech: (ev: SpeechEvent) => act(() => speech.forEach((cb) => cb(ev))),
    requests,
    room: (v: Partial<CallView>) => act(() => stream.forEach((cb) => cb({ type: 'call', call: (room = { ...room, ...v }) }))),
    message: (m: Partial<MessageView>) =>
      act(() => stream.forEach((cb) => cb({ type: 'message', message: { role: 'mate', created_at: Date.now(), ...m } as MessageView }))),
  }
}

let root: Root | null = null
let host: HTMLElement
afterEach(() => {
  act(() => root?.unmount())
  root = null
  host?.remove()
})

async function call(mode: VoiceMode = 'push_to_talk', slow = false, callMode: CallMode = 'call') {
  const shell = fakeShell(mode, slow)
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  await act(async () => root!.render(<Call bridge={shell.bridge} mates={MATES} workspace={2} name="shop" mode={callMode} style={{}} />))
  return shell
}

/** The call goes away (Leave, Esc, another workspace), and whatever it does on its way out lands. */
async function hangUp() {
  await act(async () => root!.unmount())
  root = null
}

/** The seats showing the wave, by `data-seat`. */
const waving = () => [...host.querySelectorAll('.call-seat')].filter((s) => s.querySelector('.call-wave')).map((s) => s.getAttribute('data-seat'))
const button = (text: string) => [...host.querySelectorAll('button')].find((b) => b.textContent === text || b.getAttribute('aria-label') === text)!
const transcript = () => [...host.querySelectorAll('.call-line')].map((l) => `${l.querySelector('b')!.textContent}: ${l.querySelector('.call-text')!.textContent}`)

describe('the call', () => {
  test('one seat for you and one per mate, in roster order, and the mic goes on', async () => {
    const shell = await call()
    expect([...host.querySelectorAll('.call-seat')].map((s) => s.getAttribute('data-seat'))).toEqual(['you', 'c_7', 'c_4', 'c_12', 'invite'])
    expect(host.querySelector('.call-head')!.textContent).toContain('shop · you and 3 mates')
    expect(shell.modes).toEqual(['open_mic'])
    expect(host.querySelector('[aria-label="Muted"]')).toBeNull()
  })

  test("the shell knows the call's mates while it is open, so In a call speaks only for them", async () => {
    const shell = await call()
    expect(shell.inCall).toEqual([['c_7', 'c_4', 'c_12']])
    await hangUp()
    expect(shell.inCall.at(-1)).toEqual([])
  })

  test('the wave shows only on the seat that is talking', async () => {
    const shell = await call()
    expect(waving()).toEqual([])
    shell.speech({ kind: 'speaking', mate_id: 'c_4' })
    expect(waving()).toEqual(['c_4'])
    shell.speech({ kind: 'idle' })
    expect(waving()).toEqual([])
    // The room is not you talking; your voice is.
    shell.voice({ kind: 'level', level: 0.002 })
    expect(waving()).toEqual([])
    shell.voice({ kind: 'level', level: 0.05 })
    expect(waving()).toEqual(['you'])
    // A mate reading aloud has the wave, one seat at a time.
    shell.speech({ kind: 'speaking', mate_id: 'c_7' })
    expect(waving()).toEqual(['c_7'])
  })

  test('mute stops your mic: a crossed microphone and never a wave', async () => {
    const shell = await call()
    await act(async () => button('Microphone, on').click())
    expect(shell.modes).toEqual(['open_mic', 'push_to_talk'])
    expect(host.querySelector('.call-seat[data-seat="you"] [aria-label="Muted"]')).not.toBeNull()
    shell.voice({ kind: 'level', level: 0.2 })
    expect(waving()).toEqual([])
    await act(async () => button('Microphone, off').click())
    expect(shell.modes.at(-1)).toBe('open_mic')
    expect(host.querySelector('[aria-label="Muted"]')).toBeNull()
  })

  test("the transcript has what you say and each mate's reply, in its spoken words", async () => {
    const shell = await call()
    shell.voice({ kind: 'partial', text: 'eng, how many' })
    expect(host.querySelector('.call-line.dim')!.textContent).toContain('eng, how many')
    shell.voice({ kind: 'final', text: 'eng, how many tests are left?', mode: 'open_mic' })
    shell.message({ id: 'm1', mate_id: 'c_7', text: 'Two of them: `login` and `cart`.', speak: 'Two tests left.' })
    // Not a reply in the call: yours, another workspace's mate, from before the call.
    shell.message({ id: 'm2', mate_id: 'c_7', role: 'user', text: 'eng, how many tests are left?' })
    shell.message({ id: 'm3', mate_id: 'c_99', text: 'Elsewhere.' })
    shell.message({ id: 'm4', mate_id: 'c_4', text: 'Old news.', created_at: 0 })
    // A reply that comes again changes in place.
    shell.message({ id: 'm1', mate_id: 'c_7', text: 'One left.' })
    expect(transcript()).toEqual(['You: eng, how many tests are left?', 'eng: One left.'])
    expect(host.querySelector('.call-line.dim')).toBeNull()
  })

  test('each seat says what its mate is doing, and an ask can be opened from the transcript', async () => {
    MATES[1]!.status = 'running'
    Object.assign(MATES[2]!, { status: 'ask', status_note: 'Asks to run git push' })
    try {
      const shell = await call()
      const say = (id: string) => host.querySelector(`.call-seat[data-seat="${id}"] .call-say`)!.textContent
      expect([say('you'), say('c_7'), say('c_4'), say('c_12')]).toEqual(['Mic on', 'Listening', 'Working · listening', 'Asks to run git push'])
      expect(host.querySelector('.call-seat[data-seat="you"] .call-you')!.textContent).toBe('L')
      const mood = (id: string) => host.querySelector(`.call-seat[data-seat="${id}"] .call-face`)!.getAttribute('data-mood')
      expect([mood('c_7'), mood('c_4'), mood('c_12')]).toEqual(['listening', 'working', 'asking'])
      shell.speech({ kind: 'speaking', mate_id: 'c_7' })
      expect(say('c_7')).toBe('Speaking')
      expect(mood('c_7')).toBe('talking')
      // Faces are the call's alone: the transcript's tiles have none.
      expect(host.querySelector('.call-transcript .call-face')).toBeNull()
      await act(async () => button('Review the ask').click())
      expect(shell.calls).toEqual(['openBox:c_12'])
    } finally {
      MATES[1]!.status = 'waiting'
      Object.assign(MATES[2]!, { status: 'waiting', status_note: null })
    }
  })

  test('the whiteboard takes the stage, with everyone in a strip below, and gives it back', async () => {
    await call()
    const label = () => host.querySelector('.call-stage-label')!.textContent
    expect(label()).toBe('Everyone')
    await act(async () => button('Whiteboard').click())
    expect(label()).toBe('Whiteboard')
    expect(host.querySelector('.call-board')).not.toBeNull()
    expect([...host.querySelectorAll('.call-strip')].map((s) => s.getAttribute('data-seat'))).toEqual(['you', 'c_7', 'c_4', 'c_12'])
    await act(async () => button('Whiteboard').click())
    expect(label()).toBe('Everyone')
    expect(host.querySelector('.call-board')).toBeNull()
  })

  test('the call joins its room in ttyld, which saves the transcript, and says so once it has', async () => {
    const shell = await call()
    expect(shell.requests[0]).toBe('POST /v1/workspaces/2/call')
    expect(host.querySelector('.call-saved')).toBeNull()
    shell.message({ id: 'm_1', mate_id: 'c_7', text: 'Looking at the bar now.' })
    await act(async () => {})
    expect(shell.requests).toContain('PUT /v1/workspaces/2/call/lines/m_1 {"mate_id":"c_7","text":"Looking at the bar now."}')
    expect(host.querySelector('.call-saved')!.textContent).toBe('Saved to the workspace')
  })

  test("mates' notes, arrows and cursors show on the whiteboard in each one's colour", async () => {
    const shell = await call()
    await act(async () => button('Whiteboard').click())
    await shell.room({
      marks: [
        { id: 'a', by: 'c_7', kind: 'note', at: { x: 0.4, y: 0.22 }, title: 'lib/linkables.ts', text: 'mates, PRs, issues' },
        { id: 'b', by: 'c_12', kind: 'note', at: { x: 0.38, y: 0.56 }, text: 'Escaped labels break here.' },
        { id: 'c', by: 'c_12', kind: 'arrow', from: { x: 0.5, y: 0.38 }, to: { x: 0.5, y: 0.56 } },
      ],
      pointers: [{ mate_id: 'c_4', on: 'board', at: { x: 0.3, y: 0.4 }, since: 0 }],
    })
    const notes = [...host.querySelectorAll<HTMLElement>('.call-note')]
    expect(notes.map((n) => [n.className, n.querySelector('b')!.textContent])).toEqual([
      ['call-note mate titled', 'lib/linkables.ts'],
      ['call-note mate', 'review'],
    ])
    expect(notes[1]!.style.getPropertyValue('--t')).toBe('var(--tint-4)')
    expect(host.querySelector('.call-board-ink .by-mate')).not.toBeNull()
    const cursor = host.querySelector<HTMLElement>('.call-cursor')!
    expect(cursor.textContent).toBe('pm')
    expect(cursor.style.left).toBe('30%')
  })

  test('no screen to share, no share button', async () => {
    await call()
    expect(typeof navigator.mediaDevices?.getDisplayMedia).not.toBe('function')
    expect(button('Share screen')).toBeUndefined()
  })

  test('@unhinged: its tag, every mate roasting, and the way back', async () => {
    await call('push_to_talk', false, 'unhinged')
    expect(host.querySelector('.call-mode-tag')!.textContent).toBe('@unhinged')
    expect([...host.querySelectorAll('.call-face')].map((f) => f.getAttribute('data-mood'))).toEqual(['roasting', 'roasting', 'roasting'])
    expect(host.querySelector('.call-roast-note')!.textContent).toContain('Type @call')
  })

  test('switching to @unhinged mid-call shows as your line', async () => {
    const shell = await call()
    await act(async () => root!.render(<Call bridge={shell.bridge} mates={MATES} workspace={2} name="shop" mode="unhinged" style={{}} />))
    expect(transcript()).toEqual(['You: @unhinged'])
    expect(host.querySelector('.call-mode-tag')!.textContent).toBe('@unhinged')
  })

  test('@call keeps its faces and has no roast note', async () => {
    await call()
    expect(host.querySelector('.call-mode-tag')!.textContent).toBe('@call')
    expect(host.querySelector('.call-roast-note')).toBeNull()
  })

  test('Leave ends the call, and the mic goes back as it was', async () => {
    const shell = await call('push_to_talk')
    await act(async () => button('Leave').click())
    expect(shell.calls).toEqual(['hideCall', 'focusBar'])
    await hangUp()
    expect(shell.modes).toEqual(['open_mic', 'push_to_talk'])
  })

  test('a call joined on open mic leaves it on', async () => {
    const shell = await call('open_mic')
    await hangUp()
    expect(shell.modes).toEqual([])
  })

  test('leaving before the mic has come on still puts it back once it does', async () => {
    const shell = await call('push_to_talk', true)
    await hangUp()
    await shell.land()
    await shell.land()
    expect(shell.modes).toEqual(['open_mic', 'push_to_talk'])
  })

  test('a mic you muted in a call joined on open mic stays muted after Leave', async () => {
    const shell = await call('open_mic')
    await act(async () => button('Microphone, on').click())
    await hangUp()
    expect(shell.modes).toEqual(['push_to_talk'])
  })

  test('Esc leaves the call', async () => {
    const shell = await call()
    await act(async () => button('Leave').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })))
    expect(shell.calls).toEqual(['hideCall', 'focusBar'])
  })
})

describe('who has the wave', () => {
  afterEach(() => jest.useRealTimers())

  test('your seat holds it between words, then lets go when your voice stops', async () => {
    jest.useFakeTimers()
    const shell = await call()
    shell.voice({ kind: 'level', level: 0.05 })
    act(() => void jest.advanceTimersByTime(TALK_HOLD_MS - 100))
    expect(waving()).toEqual(['you'])
    // A quiet level between words is not the end of talking.
    shell.voice({ kind: 'level', level: 0.002 })
    act(() => void jest.advanceTimersByTime(50))
    expect(waving()).toEqual(['you'])
    // No level comes at all: the wave still lets go.
    act(() => void jest.advanceTimersByTime(100))
    expect(waving()).toEqual([])
  })
})

describe('your camera and screen', () => {
  type Track = { stopped: boolean; stop(): void; addEventListener(): void; removeEventListener(): void; getSettings(): { displaySurface: string } }
  const stream = () => {
    const track: Track = { stopped: false, stop: () => void (track.stopped = true), addEventListener() {}, removeEventListener() {}, getSettings: () => ({ displaySurface: 'monitor' }) }
    // A MediaStream to the page's video elements, with this one fake track.
    return Object.assign(Object.create(MediaStream.prototype), { track, getTracks: () => [track], getVideoTracks: () => [track] }) as MediaStream & { track: Track }
  }
  /** The OS's camera prompt and screen picker, each answered when the test says. */
  function fakeDevices() {
    const asks = { camera: [] as ((s: MediaStream) => void)[], screen: [] as ((s: MediaStream) => void)[] }
    const wait = (into: ((s: MediaStream) => void)[]) => () => new Promise<MediaStream>((done) => into.push(done))
    Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: { getUserMedia: wait(asks.camera), getDisplayMedia: wait(asks.screen) } })
    const answer = async (what: keyof typeof asks) => {
      const s = stream()
      await act(async () => asks[what].shift()!(s))
      return s
    }
    return { asks, answer }
  }
  afterEach(() => void delete (navigator as { mediaDevices?: unknown }).mediaDevices)

  test('a camera the OS hands over after you left is turned off', async () => {
    const devices = fakeDevices()
    await call()
    await act(async () => button('Camera, off').click())
    await hangUp()
    const s = await devices.answer('camera')
    expect(s.track.stopped).toBe(true)
  })

  test('a screen picked after you left is not shared', async () => {
    const devices = fakeDevices()
    await call()
    await act(async () => button('Share screen').click())
    await hangUp()
    const s = await devices.answer('screen')
    expect(s.track.stopped).toBe(true)
  })

  test('a second click while the OS asks does not ask again', async () => {
    const devices = fakeDevices()
    await call()
    await act(async () => button('Camera, off').click())
    await act(async () => button('Camera, off').click())
    await act(async () => button('Share screen').click())
    await act(async () => button('Share screen').click())
    expect([devices.asks.camera.length, devices.asks.screen.length]).toEqual([1, 1])
  })

  test('your screen stays marked as shared off its stage, until you stop it', async () => {
    const devices = fakeDevices()
    await call()
    await act(async () => button('Share screen').click())
    const s = await devices.answer('screen')
    expect(host.querySelector('.call-sharing')).toBeNull()
    await act(async () => button('Whiteboard').click())
    expect(host.querySelector('.call-sharing')!.textContent).toBe('You are sharing your screen.')
    expect(button('Stop sharing').getAttribute('aria-pressed')).toBe('true')
    await act(async () => button('Stop sharing').click())
    expect(s.track.stopped).toBe(true)
    expect(host.querySelector('.call-sharing')).toBeNull()
    expect(host.querySelector('.call-stage-label')!.textContent).toBe('Whiteboard')
  })
})
