import { describe, expect, test } from 'bun:test'
import { fileSize, imageUrl, shown, splitRoot, toggleOpen, treeError, viewerFor, EMPTY_FILES, type TreeEntry } from './files.ts'

const f = (path: string, o: Partial<{ binary: boolean; cut: boolean; mime: string | null; text: string | null }> = {}) => ({
  path,
  binary: false,
  cut: false,
  mime: null,
  text: 'x',
  ...o,
})

describe('the Files viewer', () => {
  test('an image picks the image viewer, by its type or its extension', () => {
    expect(viewerFor(f('web/a.png', { binary: true, text: null, mime: 'image/png' }))).toBe('image')
    expect(viewerFor(f('web/logo.svg'))).toBe('image')
  })
  test('Markdown, a page and a diagram pick the preview', () => {
    expect(viewerFor(f('web/README.md'))).toBe('markdown')
    expect(viewerFor(f('web/index.html'))).toBe('html')
    expect(viewerFor(f('web/flow.mmd'))).toBe('diagram')
  })
  test('other text picks the line column', () => {
    expect(viewerFor(f('web/src/export.ts'))).toBe('text')
    expect(viewerFor(f('web/Makefile'))).toBe('text')
  })
  test('a binary, or any file over the cap, shows only its name and size', () => {
    expect(viewerFor(f('web/font.woff2', { binary: true, text: null }))).toBe('info')
    expect(viewerFor(f('web/data.csv', { cut: true }))).toBe('info')
    expect(viewerFor(f('web/huge.png', { cut: true, mime: 'image/png' }))).toBe('info')
  })
  test('an image is a data: URL from its bytes, or from an SVG’s text', () => {
    expect(imageUrl({ path: 'a/b.png', size: 3, binary: true, cut: false, mime: 'image/png', data: 'AAA' })).toBe('data:image/png;base64,AAA')
    expect(imageUrl({ path: 'a/b.svg', size: 3, binary: false, cut: false, text: '<svg/>' })).toBe('data:image/svg+xml;charset=utf-8,%3Csvg%2F%3E')
    expect(imageUrl({ path: 'a/b.png', size: 3, binary: true, cut: false, mime: 'image/png' })).toBeNull()
  })
})

describe('the Files tree', () => {
  const e = (name: string, dir = false): TreeEntry => ({ name, dir, size: 0, link: false })
  test('.git never shows; dotfiles only when asked; folders first', () => {
    const list = [e('b.ts'), e('.git', true), e('.env'), e('src', true), e('a.ts'), e('.github', true)]
    expect(shown(list, false).map((x) => x.name)).toEqual(['src', 'a.ts', 'b.ts'])
    expect(shown(list, true).map((x) => x.name)).toEqual(['.github', 'src', '.env', 'a.ts', 'b.ts'])
  })
  test('names sort the way people count', () => {
    expect(shown([e('f10'), e('f2'), e('F1')], false).map((x) => x.name)).toEqual(['F1', 'f2', 'f10'])
  })
  test('a folder toggles open and closed', () => {
    const s = toggleOpen(EMPTY_FILES, 'web/src')
    expect(s.open).toEqual(['web/src'])
    expect(toggleOpen(s, 'web/src').open).toEqual([])
  })
  test('a path splits at its root', () => {
    expect(splitRoot('web/src/a.ts')).toEqual({ root: 'web', rest: 'src/a.ts' })
    expect(splitRoot('web')).toEqual({ root: 'web', rest: '' })
  })
  test('a refusal from ttyld reads as one', () => {
    expect(treeError(new Error('403 Forbidden'))).toBe('refused')
    expect(treeError(new Error('ttyld is not running'))).toBe('ttyld is not running')
  })
  test('sizes read short', () => {
    expect(fileSize(512)).toBe('512 B')
    expect(fileSize(1536)).toBe('1.5 KB')
    expect(fileSize(3 * 1024 * 1024)).toBe('3.0 MB')
    expect(fileSize(42 * 1024 * 1024)).toBe('42 MB')
  })
})
