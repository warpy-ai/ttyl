import { expect, test } from 'bun:test'
import { addAll, fromPath, MAX_ATTACHMENTS, pastedName, sizeLabel } from './attach.ts'

test('a dropped path is guessed as image, file or folder', () => {
  expect(fromPath('/Users/me/Desktop/Shot.PNG')).toMatchObject({ name: 'Shot.PNG', kind: 'image' })
  expect(fromPath('/Users/me/notes.md')).toMatchObject({ kind: 'file' })
  expect(fromPath('/Users/me/code/ttyl/')).toMatchObject({ name: 'ttyl', path: '/Users/me/code/ttyl', kind: 'folder' })
})

test('the same path is attached once, up to the limit', () => {
  const a = fromPath('/a.txt')
  expect(addAll([a], [fromPath('/a.txt'), fromPath('/b.txt')]).map((x) => x.name)).toEqual(['a.txt', 'b.txt'])
  const many = Array.from({ length: 30 }, (_, i) => fromPath(`/f${i}.txt`))
  expect(addAll([], many)).toHaveLength(MAX_ATTACHMENTS)
})

test('pasted screenshots get a readable name', () => {
  const at = new Date(2026, 10, 26, 9, 5, 7)
  expect(pastedName({ name: 'image.png', type: 'image/png' }, at)).toBe('Pasted 2026-11-26 at 09.05.07.png')
  expect(pastedName({ name: '', type: 'image/jpeg' }, at)).toBe('Pasted 2026-11-26 at 09.05.07.jpg')
  expect(pastedName({ name: 'diagram.webp', type: 'image/webp' }, at)).toBe('diagram.webp')
})

test('sizes read like Finder', () => {
  expect(sizeLabel({ name: 'a', path: '/a', kind: 'image', size: 2_500_000 })).toBe('2.4 MB')
  expect(sizeLabel({ name: 'a', path: '/a', kind: 'file', size: 300 })).toBe('1 KB')
  expect(sizeLabel({ name: 'a', path: '/a', kind: 'folder', size: 0 })).toBe('')
})

test('long pastes and quotes', async () => {
  const { isLongPaste, pasteFile, quoteBlock } = await import('./attach.ts')
  expect(isLongPaste('short')).toBe(false)
  expect(isLongPaste('x'.repeat(16_001))).toBe(true)
  expect(isLongPaste('a\n'.repeat(300))).toBe(true)
  expect(isLongPaste('a\n'.repeat(298))).toBe(false)
  const f = pasteFile('log', new Date(2026, 10, 26, 9, 5, 7))
  expect(f.name).toBe('Pasted text 2026-11-26 at 09.05.07.txt')
  expect(f.type).toStartWith('text/plain')
  expect(quoteBlock('one\n\ntwo', 'pam')).toBe('pam said:\n> one\n>\n> two\n\n')
})
