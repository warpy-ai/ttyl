import { expect, test } from 'bun:test'
import { split } from './Markdown.tsx'

test('keeps the fence language and the prose around it', () => {
  expect(split('Fixed:\n```ts\nconst a = 1\n```\nDone.')).toEqual([
    { kind: 'text', text: 'Fixed:\n' },
    { kind: 'code', lang: 'ts', code: 'const a = 1' },
    { kind: 'text', text: '\nDone.' },
  ])
})

test('an unclosed fence while streaming is still code', () => {
  expect(split('```\nls -la')).toEqual([{ kind: 'code', lang: '', code: 'ls -la' }])
})

test('plain text', () => {
  expect(split('hi')).toEqual([{ kind: 'text', text: 'hi' }])
})
