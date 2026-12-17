import { GlobalRegistrator } from '@happy-dom/global-registrator'
import { afterAll, beforeAll, expect, test } from 'bun:test'
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'

// The "+" menu's issue or pull request picker (#850).

beforeAll(() => {
  GlobalRegistrator.register({ url: 'http://localhost:5173/' })
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
})
afterAll(() => GlobalRegistrator.unregister())

function type(input: HTMLInputElement, value: string) {
  const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
  set.call(input, value)
  input.dispatchEvent(new Event('input', { bubbles: true }))
  input.dispatchEvent(new Event('change', { bubbles: true }))
}

test('a number opens in the conversation\'s repository, owner/name#N and a link in their own, and nonsense says so', async () => {
  const { PullPicker } = await import('./PullPicker.tsx')
  const opened: string[] = []
  const host = document.body.appendChild(document.createElement('div'))
  const root = createRoot(host)
  await act(async () => root.render(createElement(PullPicker, { repo: 'warpy-ai/ttyl', onOpen: (r, n) => opened.push(`${r}#${n}`) })))
  const input = host.querySelector('input')!
  const open = host.querySelector('.pr-btn') as HTMLButtonElement
  for (const [text, want] of [
    ['12', 'warpy-ai/ttyl#12'],
    ['#13', 'warpy-ai/ttyl#13'],
    ['o/r#14', 'o/r#14'],
    ['https://github.com/o/r/issues/15', 'o/r#15'],
  ] as const) {
    await act(async () => type(input, text))
    await act(async () => void open.click())
    expect(opened.at(-1)).toBe(want)
  }
  const before = opened.length
  await act(async () => type(input, 'soon'))
  await act(async () => void open.click())
  expect(opened.length).toBe(before)
  expect(host.querySelector('.sub-error')).not.toBeNull()
  await act(async () => root.unmount())
})

test('a bare number needs a repository to be in, and owner/name requires # and valid segments', async () => {
  const { parseRefInput } = await import('../lib/pulls.ts')
  expect(parseRefInput('7', null)).toBeNull()
  expect(parseRefInput('o/r#7', null)).toEqual({ repo: 'o/r', n: 7 })
  expect(parseRefInput('0', 'o/r')).toBeNull()
  expect(parseRefInput('warpy-ai/ttyl2', 'o/r')).toBeNull()
  expect(parseRefInput('warpy-ai/ttyl2', null)).toBeNull()
  expect(parseRefInput('./r#1', null)).toBeNull()
  expect(parseRefInput('o/..#1', null)).toBeNull()
  expect(parseRefInput('https://github.com/o/r/issues/0', null)).toBeNull()
  expect(parseRefInput('https://github.com/../r/pull/5', null)).toBeNull()
})
