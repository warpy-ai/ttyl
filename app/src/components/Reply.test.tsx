import { GlobalRegistrator } from '@happy-dom/global-registrator'
import { afterAll, beforeAll, expect, test } from 'bun:test'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { renderToStaticMarkup } from 'react-dom/server'
import { Reply } from './Reply.tsx'
import { StreamingResponse } from './rare/streaming-response.tsx'

beforeAll(() => GlobalRegistrator.register())
afterAll(() => GlobalRegistrator.unregister())

/**
 * The code well as the eye sees its box: header, one row per line, the text.
 * Token colours inside a row are left out, since the grammar may or may not
 * have loaded yet (another test file can load it first).
 */
const frame = (html: string) =>
  html
    .match(/<div class="md-cb">[\s\S]*?<\/code><\/pre><\/div>/)?.[0]
    ?.replace(/<code>([\s\S]*)<\/code>/, (_, code: string) => `<code>${code.replace(/<\/?span[^>]*>/g, '').replace(/ style="[^"]*"/g, '')}</code>`)

test('a code block is the same well before and after it lands, so nothing moves', () => {
  const text = '```ts app/src/lib/merge.ts\nexport function mergeMethod(pick: string) {\n\n  return pick\n}\n```'
  // While it arrives: the walk's own frame, line by line.
  const arriving = frame(renderToStaticMarkup(<StreamingResponse text={text} actions={false} />))
  // Landed: the reply's code block, plain lines until its grammar loads.
  const landed = frame(renderToStaticMarkup(<Reply text={text} fresh={false} />))
  expect(arriving).toBeDefined()
  expect(landed).toBe(arriving)
  expect(landed).toContain('<span class="md-cb-file">app/src/lib/merge.ts</span>')
})

test('once its grammar loads, a code block keeps every row, empty ones included', async () => {
  const text = '```ts app/src/lib/merge.ts\nexport function mergeMethod(pick: string) {\n\n  return pick\n}\n```'
  // Draw it once in a page so the highlighter loads, then compare the lit block with the streaming one.
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  await act(async () => root.render(<Reply text={text} fresh={false} />))
  await act(() => new Promise((r) => setTimeout(r, 300)))
  const lit = renderToStaticMarkup(<Reply text={text} fresh={false} />)
  expect(lit).toContain('class="token')
  expect(lit).not.toMatch(/md-cb-line"><span[^>]*>\n/)
  expect(frame(lit)).toBe(frame(renderToStaticMarkup(<StreamingResponse text={text} actions={false} />)))
  await act(async () => root.unmount())
  host.remove()
})

test('a backticked name inside a link stays plain code, so one click opens one thing', () => {
  // The Captain's chat resolves names in backticks to artifacts. Inside a
  // markdown link that would nest an anchor in an anchor: RefLink stops the
  // default but not the bubble, so a click opened the artifact and the URL.
  const refs = {
    hash: () => null,
    url: (url: string) => ({ kind: 'url' as const, url, title: url }),
    code: (name: string) => ({ kind: 'artifact' as const, id: 'a_1', title: name, version: 1 }),
  }
  const linked = renderToStaticMarkup(
    <Reply text="[the `plan.md` doc](https://example.com)" fresh={false} refs={refs as never} />,
  )
  expect(linked).toContain('<code')
  expect(linked).toContain('plan.md')
  // One anchor, the link's own; the code span inside it carries no target.
  expect(linked.match(/<a /g) ?? []).toHaveLength(1)

  // On its own the same name is still a link, or the Captain loses the feature.
  const alone = renderToStaticMarkup(<Reply text="see `plan.md`" fresh={false} refs={refs as never} />)
  expect(alone.match(/<a /g) ?? []).toHaveLength(1)
  expect(alone).toContain('plan.md')
})
