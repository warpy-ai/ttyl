import { GlobalRegistrator } from '@happy-dom/global-registrator'
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import { MAX_VOICES, play, setSoundOn, soundOn, steerSound, steerSounds, type Voice } from './sound.ts'

/** A stand-in AudioContext: counts contexts and the sources started on them, and ends them on demand. */
const made: Stub[] = []
const started: { onended: null | (() => void) }[] = []
const param = () => ({ value: 0, setValueAtTime() {}, linearRampToValueAtTime() {}, exponentialRampToValueAtTime() {} })
const node = () => ({ connect: (n: unknown) => n, disconnect() {}, gain: param(), frequency: param(), Q: param(), pan: param() })
const source = () => {
  const s = { ...node(), onended: null as null | (() => void), buffer: null, type: '', start: () => void started.push(s), stop() {} }
  return s
}
class Stub {
  state = 'running'
  currentTime = 0
  sampleRate = 8000
  destination = node()
  constructor() {
    made.push(this)
  }
  resume = async () => {}
  suspend = async () => {}
  createGain = node
  createBiquadFilter = node
  createStereoPanner = node
  createConvolver = node
  createDynamicsCompressor = () => ({ ...node(), threshold: param(), knee: param(), ratio: param(), attack: param(), release: param() })
  createOscillator = source
  createBufferSource = source
  createBuffer = (_: number, length: number) => ({ getChannelData: () => new Float32Array(length) })
}

beforeAll(() => GlobalRegistrator.register({ url: 'http://localhost:5173/', width: 1000, height: 800 }))
afterAll(() => (setSoundOn(false), GlobalRegistrator.unregister()))
beforeEach(() => {
  ;(globalThis as { AudioContext?: unknown }).AudioContext = Stub
  for (const s of started.splice(0)) s.onended?.()
})

const click: Voice = { filter: 'bandpass', f: 2000, decay: 0.005, gain: 0.2 }

describe('interface sounds', () => {
  test('are off by default: play does nothing and makes no AudioContext', () => {
    localStorage.clear()
    expect(soundOn()).toBe(false)
    play([click])
    for (const name of Object.keys(steerSounds) as (keyof typeof steerSounds)[]) steerSound(name, 500, 1, 2)
    expect(made).toHaveLength(0)
    expect(started).toHaveLength(0)
  })

  test('on, a sound builds its voices on one context', () => {
    setSoundOn(true)
    steerSound('take', 500)
    steerSound('cross', 100, 2)
    expect(made).toHaveLength(1)
    // take: two clicks and two tones; cross: a click and a tone.
    expect(started).toHaveLength(6)
    // An FM voice starts its modulator too.
    steerSound('handOff', 900)
    expect(started).toHaveLength(10)
  })

  test('drops voices past the cap, and has room again once they end', () => {
    setSoundOn(true)
    play(Array.from({ length: MAX_VOICES + 20 }, () => click))
    expect(started).toHaveLength(MAX_VOICES)
    for (const s of started.splice(0)) s.onended?.()
    play([click])
    expect(started).toHaveLength(1)
  })

  test('a failing voice is logged and the rest still play', () => {
    setSoundOn(true)
    const ctx = made[0]!
    const was = ctx.createBufferSource
    let calls = 0
    ctx.createBufferSource = () => {
      if (calls++ === 0) throw new Error('no buffer')
      return source()
    }
    const error = console.error
    console.error = () => {}
    expect(() => play([click, click])).not.toThrow()
    console.error = error
    ctx.createBufferSource = was
    expect(started).toHaveLength(1)
  })

  test('turned off again, nothing plays', () => {
    setSoundOn(false)
    steerSound('take', 500)
    expect(started).toHaveLength(0)
  })
})
