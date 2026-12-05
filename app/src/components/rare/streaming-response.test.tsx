import { GlobalRegistrator } from '@happy-dom/global-registrator'
import { afterAll, afterEach, beforeAll, beforeEach, expect, test } from 'bun:test'
import { act, type ReactElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { StreamingResponse } from './streaming-response.tsx'

// A reply as it streams in: what develops in word by word, and what stays put.

// The words that developed in (a Word's blur-in), in order. A code line can
// mount half shown and fill in, so each is read once the reply is done.
let developing: Element[] = []
const developed = () => developing.map((el) => el.textContent ?? '')

beforeAll(() => {
  GlobalRegistrator.register()
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  Element.prototype.animate = function (this: Element, keyframes: Keyframe[]) {
    if (keyframes?.[0] && 'filter' in keyframes[0]) developing.push(this)
    return { cancel() {}, effect: null } as unknown as Animation
  } as Element['animate']
})
afterAll(() => GlobalRegistrator.unregister())

let host: HTMLElement
let root: Root
beforeEach(() => {
  developing = []
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})
afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
})

const show = (el: ReactElement) => act(async () => root.render(el))
/** Until every word is on screen: the caret goes once it is. */
async function drain() {
  for (let n = 0; n < 200; n++) {
    await act(async () => void (await new Promise((r) => setTimeout(r, 20))))
    if (!host.querySelector('[data-slot=streaming-response-caret]')) return
  }
  throw new Error('the reply never finished')
}
// A live draft renders "done" and grows, as TurnSteps does.
const reply = (text: string) => <StreamingResponse text={text} status="done" actions={false} speed={1000} />

const HISTORY = '## Step 1\n\nThe resolver waits for workspaces.\n\n- first point\n- second point\n\n```ts\nconst a = 1\n```\n\n'

test('history shows at once', async () => {
  await show(reply(HISTORY + 'Closing words.'))
  await drain()
  expect(developed()).toEqual([])
  expect(host.querySelector('h2')?.textContent).toBe('Step 1')
})

test('only the words that arrive develop in', async () => {
  await show(reply(HISTORY + 'Closing words.'))
  await drain()
  await show(reply(HISTORY + 'Closing words. Three more here.'))
  await drain()
  expect(developed()).toEqual(['Three', 'more', 'here.'])
})

test('finished pieces keep their nodes as the reply grows', async () => {
  await show(reply(HISTORY))
  await drain()
  const heading = host.querySelector('h2')!
  const item = host.querySelector('li')!
  let text = HISTORY
  for (const more of ['A new paragraph.\n\n', '## Step 2\n\n', '- another list\n\n', '```sh\nbun test\n```\n\nEnd.']) {
    text += more
    await show(reply(text))
    await drain()
  }
  expect(heading.isConnected && host.querySelector('h2') === heading).toBe(true)
  expect(item.isConnected && host.querySelector('li') === item).toBe(true)
  expect(host.querySelectorAll('h2').length).toBe(2)
  // nothing that was there developed in again
  expect(developed()).toEqual(['A', 'new', 'paragraph.', 'Step', '2', 'another', 'list', 'bun test', 'End.'])
})

test('a link definition that arrives late links the pieces above without replaying them', async () => {
  await show(reply('Text [a] here\n\nmore words\n\n'))
  await drain()
  expect(host.querySelector('.md-link')).toBeNull()
  await show(reply('Text [a] here\n\nmore words\n\n[a]: https://x.dev'))
  await drain()
  expect(host.querySelector('.md-link')?.textContent).toBe('a')
  for (const w of ['Text', 'here', 'more', 'words']) expect(developed()).not.toContain(w)
})

test('raw HTML that arrives keeps the pieces above', async () => {
  await show(reply('First part.\n\nSecond part.\n\n'))
  await drain()
  const first = host.querySelector('p')!
  await show(reply('First part.\n\nSecond part.\n\n<details>\n<summary>More</summary>\n\nHidden text.\n\n</details>'))
  await drain()
  expect(host.querySelector('p')).toBe(first)
  expect(host.querySelector('details summary')?.textContent).toBe('More')
  for (const w of ['First', 'part.', 'Second']) expect(developed()).not.toContain(w)
})

test('a footnote streamed in shows once, like any paragraph', async () => {
  let text = 'Intro [1].\n\n'
  await show(reply(text))
  await drain()
  for (const more of ['Middle part.\n\n', 'More here.\n\n', '[^1]: Source: the docs.']) {
    text += more
    await show(reply(text))
    await drain()
  }
  expect(host.textContent?.match(/Source:/g)?.length).toBe(1)
})
