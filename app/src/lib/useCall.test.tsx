import { GlobalRegistrator } from '@happy-dom/global-registrator'
import { afterAll, beforeAll, expect, jest, test } from 'bun:test'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import type { Bridge } from './bridge.ts'
import type { CallView } from './types.ts'
import { MAX_ATTACHMENTS } from './attach.ts'
import { callFrames, FRAME_MS, useFeedFrames } from './useCall.ts'

beforeAll(() => {
  GlobalRegistrator.register()
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  // The page's video has a picture and its canvas a frame, as a real one would.
  Object.defineProperty(HTMLVideoElement.prototype, 'videoWidth', { configurable: true, get: () => 640 })
  Object.defineProperty(HTMLVideoElement.prototype, 'videoHeight', { configurable: true, get: () => 480 })
  HTMLCanvasElement.prototype.toDataURL = () => 'data:image/jpeg;base64,/9j/2Q=='
})
afterAll(() => GlobalRegistrator.unregister())

test('a frame still on its way when sharing stops lands before the feed is stopped', async () => {
  jest.useFakeTimers()
  const sent: string[] = []
  const frames: (() => void)[] = []
  const room: CallView = { workspace: 2, started_at: 0, marks: [], pointers: [], feeds: [] }
  const bridge = {
    api: (method: string, path: string) => {
      sent.push(`${method} ${path}`)
      return method === 'PUT' ? new Promise((done) => frames.push(() => done(room))) : Promise.resolve(room)
    },
  } as unknown as Bridge
  const stream = Object.create(MediaStream.prototype) as MediaStream
  function Feed({ on }: { on: boolean }) {
    useFeedFrames(bridge, 2, 'screen', on ? stream : null, 1280, () => {})
    return null
  }
  const root = createRoot(document.createElement('div'))
  await act(async () => root.render(<Feed on />))
  act(() => void jest.advanceTimersByTime(FRAME_MS))
  expect(sent).toEqual(['PUT /v1/workspaces/2/call/feeds/screen'])

  await act(async () => root.render(<Feed on={false} />))
  expect(sent).toEqual(['PUT /v1/workspaces/2/call/feeds/screen'])
  await act(async () => frames.shift()!())
  expect(sent).toEqual(['PUT /v1/workspaces/2/call/feeds/screen', 'DELETE /v1/workspaces/2/call/feeds/screen'])

  act(() => void jest.advanceTimersByTime(FRAME_MS * 2))
  expect(sent).toHaveLength(2)
  act(() => root.unmount())
  jest.useRealTimers()
})

test("a call's frames fill only the room a message has left", async () => {
  const asked: string[] = []
  const bridge = { api: async (method: string, path: string) => (asked.push(`${method} ${path}`), { paths: ['/f/screen.jpg', '/f/camera.jpg'] }) } as unknown as Bridge
  expect(await callFrames(bridge, 2, 0)).toEqual(['/f/screen.jpg', '/f/camera.jpg'])
  expect(await callFrames(bridge, 2, MAX_ATTACHMENTS - 1)).toEqual(['/f/screen.jpg'])
  expect(await callFrames(bridge, 2, MAX_ATTACHMENTS)).toEqual([])
  expect(asked).toHaveLength(2)
})
