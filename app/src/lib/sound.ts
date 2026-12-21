// Interface sounds (Settings › General, off by default): short synthesized
// voices on Web Audio nodes, and the steering wheel's table of them. Sound is
// feedback, never control: while it is off no AudioContext is made, and a
// failure is logged while the action that played it carries on.
//
// The voice engine and the sounds are adapted from code under this licence:
//
// MIT License
//
// Copyright (c) 2026 Sun
//
// Permission is hereby granted, free of charge, to any person obtaining a copy
// of this software and associated documentation files (the "Software"), to deal
// in the Software without restriction, including without limitation the rights
// to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
// copies of the Software, and to permit persons to whom the Software is
// furnished to do so, subject to the following conditions:
//
// The above copyright notice and this permission notice shall be included in all
// copies or substantial portions of the Software.
//
// THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
// IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
// FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
// AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
// LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
// OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
// SOFTWARE.

const SOUND_KEY = 'ttyl.sound.interface'
const MASTER_VOLUME = 0.7
/** Beyond this many sounding voices new ones are dropped, so a burst of events cannot pile up work. */
export const MAX_VOICES = 48
/** Pan never reaches a hard side. */
const PAN_WIDTH = 0.85
/** A small dark room: decaying noise whose highs die faster than its lows. */
const REVERB_SECONDS = 0.9
const NOISE_SECONDS = 2
const SILENCE = 1e-4

/**
 * One sound: a tone (FM when `index` is set), or filtered white noise when
 * `filter` is set. Times are in seconds from now. The level rises linearly
 * over `attack`, then falls exponentially to silence over `decay`.
 */
export type Voice = {
  /** The oscillator's frequency, or the noise filter's. */
  f: number
  wave?: 'sine' | 'square'
  filter?: 'bandpass' | 'highpass'
  q?: number
  /** FM: a modulator at `f * 3.01` with a peak deviation of `index * f * 3.01`, decaying to a tenth. */
  index?: number
  delay?: number
  attack?: number
  decay: number
  gain: number
  /** -1 left to 1 right. */
  pan?: number
  /** Share sent to the room, 0 to 1. */
  wet?: number
}

export function soundOn(): boolean {
  try {
    return localStorage.getItem(SOUND_KEY) === 'on'
  } catch {
    return false
  }
}

/** Call from the switch's gesture, so turning sound on may start audio. */
export function setSoundOn(on: boolean) {
  try {
    localStorage.setItem(SOUND_KEY, on ? 'on' : 'off')
  } catch {
    // No storage: sound stays off.
  }
  if (!on) void graph?.context.suspend().catch(() => {})
}

type Graph = { context: AudioContext; master: GainNode; room: ConvolverNode; noise: AudioBuffer }

let graph: Graph | undefined
/** Set from a gesture until the context resumes, so the sound that gesture plays is not lost. */
let unlocking = false
let voices = 0

/** Window x mapped to stereo position. */
export const panAt = (x: number) => (x / Math.max(1, window.innerWidth)) * 2 - 1

export function play(list: readonly Voice[]) {
  if (!soundOn() || typeof AudioContext === 'undefined') return
  graph ??= safely(build)
  if (!graph) return
  // Away from a gesture a suspended context stays so: drop the sound rather than queue it for later.
  if (graph.context.state !== 'running' && navigator.userActivation?.isActive !== false) unlock()
  if (graph.context.state !== 'running' && !unlocking) return
  for (const v of list) safely(() => start(graph!, v))
}

/** Sound is feedback, never control: a failure is logged and the interaction carries on. */
function safely<T>(run: () => T): T | undefined {
  try {
    return run()
  } catch (error) {
    console.error(error)
  }
}

/** Browsers start audio only from a gesture: the graph is made suspended and resumes on the next press. */
function unlock() {
  if (!graph || unlocking || graph.context.state === 'running') return
  unlocking = true
  void graph.context
    .resume()
    .catch(() => {})
    .finally(() => (unlocking = false))
}

function start(g: Graph, v: Voice) {
  if (voices >= MAX_VOICES) return
  const { context, master, room, noise } = g
  const { f, filter, delay = 0, attack = filter ? 0.001 : 0.002, decay, gain, pan = 0, wet = 0 } = v
  const t0 = context.currentTime + delay
  const end = t0 + attack + decay
  const nodes: AudioNode[] = []
  const sources: AudioScheduledSourceNode[] = []
  const add = <T extends AudioNode>(node: T) => (nodes.push(node), node)

  let head: AudioNode
  if (filter) {
    const source = add(context.createBufferSource())
    source.buffer = noise
    const shaper = add(context.createBiquadFilter())
    shaper.type = filter
    shaper.Q.value = v.q ?? 2
    shaper.frequency.setValueAtTime(f, t0)
    source.connect(shaper)
    sources.push(source)
    head = shaper
  } else {
    const carrier = add(context.createOscillator())
    carrier.type = v.wave ?? 'sine'
    carrier.frequency.setValueAtTime(f, t0)
    if (v.index) {
      const deviation = v.index * f * 3.01
      const modulator = add(context.createOscillator())
      modulator.frequency.setValueAtTime(f * 3.01, t0)
      const depth = add(context.createGain())
      depth.gain.setValueAtTime(deviation, t0)
      depth.gain.exponentialRampToValueAtTime(deviation * 0.1 + 1, end)
      modulator.connect(depth).connect(carrier.frequency)
      sources.push(modulator)
    }
    sources.push(carrier)
    head = carrier
  }

  const level = add(context.createGain())
  level.gain.setValueAtTime(0, t0)
  level.gain.linearRampToValueAtTime(gain, t0 + attack)
  level.gain.exponentialRampToValueAtTime(SILENCE, end)
  const panner = add(context.createStereoPanner())
  panner.pan.value = Math.max(-1, Math.min(1, pan)) * PAN_WIDTH
  head.connect(level).connect(panner).connect(master)
  if (wet > 0) {
    const send = add(context.createGain())
    send.gain.value = wet
    panner.connect(send).connect(room)
  }

  // Each noise voice reads the shared buffer from its own place, so repeated clicks don't sound identical.
  const offset = Math.random() * (NOISE_SECONDS - 0.5)
  for (const s of sources) {
    if (s === sources[0] && filter) (s as AudioBufferSourceNode).start(t0, offset)
    else s.start(t0)
    s.stop(end + 0.02)
  }
  voices++
  sources.at(-1)!.onended = () => {
    voices--
    for (const node of nodes) node.disconnect()
  }
}

function build(): Graph {
  const context = new AudioContext({ latencyHint: 'interactive' })
  const master = context.createGain()
  master.gain.value = MASTER_VOLUME
  const limiter = context.createDynamicsCompressor()
  limiter.threshold.value = -14
  limiter.knee.value = 6
  limiter.ratio.value = 6
  limiter.attack.value = 0.001
  limiter.release.value = 0.08
  const room = context.createConvolver()
  room.buffer = roomOf(context)
  master.connect(limiter).connect(context.destination)
  room.connect(master)
  for (const type of ['pointerdown', 'keydown']) window.addEventListener(type, unlock, { capture: true })
  return { context, master, room, noise: noiseOf(context) }
}

function noiseOf(context: AudioContext) {
  const buffer = context.createBuffer(1, context.sampleRate * NOISE_SECONDS, context.sampleRate)
  const samples = buffer.getChannelData(0)
  for (let i = 0; i < samples.length; i++) samples[i] = Math.random() * 2 - 1
  return buffer
}

function roomOf(context: AudioContext) {
  const length = Math.floor(context.sampleRate * REVERB_SECONDS)
  const buffer = context.createBuffer(2, length, context.sampleRate)
  for (let channel = 0; channel < 2; channel++) {
    const samples = buffer.getChannelData(channel)
    let smoothed = 0
    for (let i = 0; i < length; i++) {
      const progress = i / length
      smoothed += (Math.random() * 2 - 1 - smoothed) * (0.9 - 0.75 * progress)
      samples[i] = smoothed * (1 - progress) ** 3
    }
  }
  return buffer
}

// ---- the steering wheel's sounds ----

const PENTATONIC = [1, 9 / 8, 5 / 4, 3 / 2, 5 / 3]
/** One E-major pentatonic scale: note(0) = E4, note(5) = E5, note(10) = E6. */
const note = (degree: number) => 329.63 * 2 ** Math.floor(degree / 5) * PENTATONIC[((degree % 5) + 5) % 5]!
const click = (f: number, gain: number, more: Partial<Voice> = {}): Voice => ({ filter: 'bandpass', f, q: 3, decay: 0.005, gain, ...more })

/**
 * Each steering event's voices. The hand clicks (filtered noise); a settled
 * state ends on a tone. `n` is the option's index on its ring, or for
 * `ruler` the range end's step of `of`.
 */
export const steerSounds = {
  /** The pointer comes near the knob. */
  near: (): Voice[] => [{ filter: 'highpass', f: 6500, q: 0.7, decay: 0.008, gain: 0.1 }],
  /** A press on the knob, or in the fan. */
  grab: (): Voice[] => [click(2200, 0.35), click(3200, 0.25, { delay: 0.012 })],
  release: (): Voice[] => [click(3200, 0.25), click(2200, 0.3, { delay: 0.012 })],
  /** To another ring. */
  ring: (): Voice[] => [click(2800, 0.18, { decay: 0.004 })],
  /** Across an option; each has its own pitch. */
  cross: (n: number): Voice[] => [click(1800, 0.3), { f: note(5 + n * 3), decay: 0.04, gain: 0.07 }],
  /** Onto an option that can't be chosen. */
  disabled: (): Voice[] => [
    { f: 196, wave: 'square', decay: 0.05, gain: 0.025 },
    { f: 196, wave: 'square', decay: 0.05, gain: 0.025, delay: 0.08 },
  ],
  /** The change is set. */
  take: (): Voice[] => [click(1800, 0.3), click(3000, 0.2, { delay: 0.01 }), { f: note(10), decay: 0.04, gain: 0.08, delay: 0.015 }, { f: note(14), decay: 0.08, gain: 0.07, delay: 0.05 }],
  /** Leaving with nothing changed, or an undo. */
  remove: (): Voice[] => [
    { filter: 'highpass', f: 5000, decay: 0.006, gain: 0.18 },
    { filter: 'highpass', f: 3500, decay: 0.006, gain: 0.12, delay: 0.04 },
  ],
  /** The Captain steers a mate. */
  handOff: (): Voice[] => [click(3000, 0.2), click(2000, 0.25, { delay: 0.012 }), { f: note(10), index: 1.2, decay: 0.04, gain: 0.06, delay: 0.04 }],
  /** The crew's bounds are set: two notes resolving upward. */
  pin: (): Voice[] => [
    { f: note(13), attack: 0.003, decay: 0.1, gain: 0.06, wet: 0.15 },
    { f: note(15), attack: 0.003, decay: 0.3, gain: 0.07, wet: 0.15, delay: 0.07 },
  ],
  /** A range end moves to step `n` of `of`: louder the further, with a body at the top. */
  ruler: (n: number, of: number): Voice[] => [click(2000, 0.06 + (n / Math.max(1, of)) * 0.3, { decay: 0.004 }), ...(n === of ? [{ f: 110, decay: 0.04, gain: 0.25 }] : [])],
  /** A model allowed or dropped. */
  toggle: (): Voice[] => [click(1800, 0.3)],
} satisfies Record<string, (n: number, of: number) => Voice[]>

export type SteerSound = keyof typeof steerSounds

/** Plays a steering sound from window x `x`; nothing while sound is off. */
export function steerSound(name: SteerSound, x: number, n = 0, of = 0) {
  if (!soundOn()) return
  const voices = safely(() => steerSounds[name](n, of))
  if (voices) play(voices.map((v) => ({ pan: panAt(x), ...v })))
}
