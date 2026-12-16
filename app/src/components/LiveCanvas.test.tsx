import { GlobalRegistrator } from '@happy-dom/global-registrator'
import { afterAll, afterEach, beforeAll, describe, expect, test } from 'bun:test'
import { act, type ReactElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { LiveCanvas, LiveChange, PAGE_DEBOUNCE_MS } from './LiveCanvas.tsx'
import type { ArtifactDraft } from '../lib/artifactDraft.ts'

// The live canvas draws what is whole of an artifact being written, by kind.

beforeAll(() => {
  GlobalRegistrator.register()
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  // happy-dom has no layout: scrolling into view is a no-op there.
  ;(Element.prototype as { scrollIntoView?: () => void }).scrollIntoView ??= () => {}
})
afterAll(() => GlobalRegistrator.unregister())

let root: Root | undefined
let host: HTMLElement
async function show(el: ReactElement) {
  if (!root) {
    host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
  }
  await act(async () => root!.render(el))
}
afterEach(async () => {
  await act(async () => root?.unmount())
  host?.remove()
  root = undefined
})

const draft = (over: Partial<ArtifactDraft>): ArtifactDraft => ({ call: 't1', name: 'plan.md', kind: 'doc', content: '', change: '', changeField: '', ...over })

describe('LiveCanvas', () => {
  test('Markdown: whole blocks are drawn, the block still being written shows dim after them', async () => {
    await show(<LiveCanvas draft={draft({ content: '# Plan\n\nFirst para\n\nSecond, still wri' })} />)
    expect(host.querySelector('.live-status')?.textContent).toContain('plan.md')
    expect(host.querySelector('h1')?.textContent).toBe('Plan')
    expect(host.querySelectorAll('.doc-block')).toHaveLength(2)
    expect(host.querySelector('.live-tail')?.textContent).toBe('Second, still wri')
    // More arrives: the block that was whole is still there, and the tail moves on.
    await show(<LiveCanvas draft={draft({ content: '# Plan\n\nFirst para\n\nSecond, still writing\n\nThird' })} />)
    expect(host.querySelectorAll('.doc-block')).toHaveLength(3)
    expect(host.querySelector('.live-tail')?.textContent).toBe('Third')
  })

  test('a table shows its whole lines as rows', async () => {
    await show(<LiveCanvas draft={draft({ name: 'x.csv', kind: 'table', content: 'a,b\n1,2\n3,' })} />)
    expect([...host.querySelectorAll('th')].map((c) => c.textContent)).toEqual(['a', 'b'])
    expect(host.querySelectorAll('tbody tr')).toHaveLength(1)
    expect(host.querySelector('.live-tail')?.textContent).toBe('3,')
  })

  test('a page draws in a frame that runs nothing, again after its words settle', async () => {
    await show(<LiveCanvas draft={draft({ name: 'p.html', kind: 'page', content: '<h1>Hi' })} />)
    const frame = () => host.querySelector('iframe')!
    expect(frame().getAttribute('sandbox')).toBe('')
    // The first words draw at once.
    expect(frame().getAttribute('srcdoc')).toContain('<h1>Hi')
    expect(frame().getAttribute('srcdoc')).toContain("default-src 'none'")
    await show(<LiveCanvas draft={draft({ name: 'p.html', kind: 'page', content: '<h1>Hi</h1><p>more' })} />)
    expect(frame().getAttribute('srcdoc')).not.toContain('<p>more')
    await act(async () => void (await new Promise((r) => setTimeout(r, PAGE_DEBOUNCE_MS + 80))))
    expect(frame().getAttribute('srcdoc')).toContain('<p>more')
  })

  test('a diagram shows its source as it is written, and an image waits', async () => {
    await show(<LiveCanvas draft={draft({ name: 'd.mmd', kind: 'diagram', content: 'graph TD\n  A-->B\n' })} />)
    expect(host.querySelector('pre')?.textContent).toContain('A-->B')
    await show(<LiveCanvas draft={draft({ name: 'i.svg', kind: 'image', content: '<svg' })} />)
    expect(host.querySelector('pre')).toBeNull()
    expect(host.textContent).toContain('when it is finished')
  })

  test('a change to a file shows its text as it is written', async () => {
    await show(<LiveChange draft={draft({ changeField: 'new_string', change: 'two lines' })} />)
    expect(host.querySelector('pre')?.textContent).toBe('two lines')
  })
})
