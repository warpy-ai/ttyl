import { GlobalRegistrator } from '@happy-dom/global-registrator'
import { afterAll, beforeAll, expect, test } from 'bun:test'
import { renderToStaticMarkup } from 'react-dom/server'
import { Reply } from './Reply.tsx'
import { StreamingResponse } from './rare/streaming-response.tsx'

beforeAll(() => GlobalRegistrator.register())
afterAll(() => GlobalRegistrator.unregister())

const frame = (html: string) => html.match(/<div class="md-cb">.*?<\/code><\/pre><\/div>/)?.[0]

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
