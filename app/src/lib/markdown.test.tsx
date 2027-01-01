import { GlobalRegistrator } from '@happy-dom/global-registrator'
import { afterAll, beforeAll, expect, test } from 'bun:test'
import { renderToStaticMarkup } from 'react-dom/server'
import { closeDangling, fenceInfo, fileHtml, guessLanguage, numericColumns, parseHtml, prismLanguage, takeAlert, streamBlocks, toHtml } from './markdown.ts'
import { StreamingResponse } from '../components/rare/streaming-response.tsx'
import type { Refs } from './refs.ts'

// The walk parses HTML with the browser's DOMParser.
beforeAll(() => GlobalRegistrator.register())
afterAll(() => GlobalRegistrator.unregister())

const refs: Refs = {
  hash: (n) => ({ title: `#${n}`, open: () => {} }),
  url: (u) => ({ title: u, open: () => {} }),
}

/** What the reader sees, as HTML, without the word-by-word spans. */
function render(text: string, opts: { html?: string; refs?: Refs; autoCode?: boolean } = {}): string {
  const out = renderToStaticMarkup(<StreamingResponse text={text} actions={false} {...opts} />)
  return out.replace(/<span>([^<]*)<\/span>/g, '$1').replace(/<div[^>]*data-slot="streaming-response"[^>]*><div[^>]*>/, '').replace(/<\/div><\/div>$/, '')
}

test('a GFM table is a table, and an escaped pipe in code is a pipe', () => {
  const out = render('| Fix | Files |\n|---|:-:|\n| `a \\| b` | `x.ts` |')
  expect(out).toContain('<table>')
  expect(out).toContain('<th>Fix</th>')
  expect(out).toContain('<td style="text-align:center">')
  expect(out).toContain('a | b</code>')
  expect(out).not.toContain('\\|')
})

test('task lists show the task list tiles, done ones ticked', () => {
  const out = render('- [x] done\n- [ ] open')
  expect(out).toContain('class="md-tasks"')
  expect(out).toMatch(/role="checkbox" aria-checked="true"[^>]*class="task-tile md-task-box" data-state="done"><svg/)
  expect(out).toMatch(/role="checkbox" aria-checked="false"[^>]*class="task-tile md-task-box" data-state="open"><\/span>/)
})

test('a column of figures reads right-aligned; words and mixed columns stay left', () => {
  const out = render('| Check | Result | Time |\n|---|---|---|\n| `cargo clippy` | Clean | 41s |\n| `bun test src` | 558 of 558 | 1m 03s |')
  expect(out).toContain('<th>Check</th><th>Result</th><th class="num">Time</th>')
  expect(out).toContain('<td>Clean</td><td class="num">41s</td>')
  expect(out).toContain('<td class="num">1m 03s</td>')
  expect(numericColumns([['a', '12', '3.4 MB', '-5%'], ['b', '1,204', '', '$20']])).toEqual(new Set([1, 2, 3]))
  expect(numericColumns([['x', '12'], ['y', 'n/a']])).toEqual(new Set())
})

test('an ordered list that starts later counts from there', () => {
  expect(render('3. three\n4. four')).toContain('<ol start="3" style="counter-reset:md-n 2">')
  expect(render('1. one')).toContain('<ol>')
})

test('strikethrough, nested lists, quotes and headings', () => {
  const out = render('# One\n###### Six\n\n~~old~~\n\n- a\n  - b\n    1. c\n\n> quoted\n> > deeper')
  expect(out).toContain('<h1>One</h1>')
  expect(out).toContain('<h6>Six</h6>')
  expect(out).toContain('<del>old</del>')
  expect(out).toMatch(/<ul><li>a<ul><li>b<ol><li>c<\/li><\/ol>/)
  expect(out).toMatch(/<blockquote><p>quoted<\/p><blockquote>/)
})

test('a line break in the text is a line break, as in GitHub comments', () => {
  expect(render('one\ntwo')).toBe('<p>one<br/>two</p>')
})

test('alerts are callouts with a status tile and a title that leads the text', () => {
  const out = render('> [!WARNING]\n> Mind the branch.')
  expect(out).toContain('md-alert md-alert-warning')
  expect(out).toContain('<span class="task-tile md-alert-tile" aria-hidden="true"><b>!</b></span>')
  expect(out).toContain('<b class="md-alert-title">Heads up.</b><p>Mind the branch.</p>')
  expect(out).not.toContain('[!WARNING]')
})

test('an alert walked twice is still an alert', () => {
  const quote = parseHtml(toHtml('> [!TIP]\n> Hold the key.')).querySelector('blockquote')!
  expect(takeAlert(quote)).toBe('tip')
  expect(takeAlert(quote)).toBe('tip')
  expect(quote.textContent).not.toContain('[!TIP]')
})

test("a fence names the code's file, which the code block's header shows", () => {
  expect(fenceInfo('ts app/src/lib/merge.ts')).toEqual({ lang: 'ts', file: 'app/src/lib/merge.ts' })
  expect(fenceInfo('ts title="merge.ts"')).toEqual({ lang: 'ts', file: 'merge.ts' })
  expect(fenceInfo('rust:crates/ttyld/src/main.rs')).toEqual({ lang: 'rust', file: 'crates/ttyld/src/main.rs' })
  expect(fenceInfo('app/src/views/Bar.tsx')).toEqual({ lang: 'tsx', file: 'app/src/views/Bar.tsx' })
  expect(fenceInfo('Cargo.toml')).toEqual({ lang: 'toml', file: 'Cargo.toml' })
  expect(fenceInfo('rust {.numberLines}')).toEqual({ lang: 'rust', file: null })
  expect(fenceInfo('')).toEqual({ lang: '', file: null })
  const out = render('```ts app/src/lib/merge.ts\nreturn pick\n```')
  expect(out).toMatch(/<div class="md-cb-head"><span class="md-cb-lang">ts<\/span><span class="md-cb-file">app\/src\/lib\/merge.ts<\/span>/)
  expect(out).toContain('<div class="md-cb-line">return pick</div>')
  // a finished block goes to the app's code block with its file
  const seen: [string, string, string | null][] = []
  renderToStaticMarkup(<StreamingResponse text={'```ts app/x.ts\na\n```\n\n```\nb\n```'} actions={false} renderCode={(...a) => (seen.push(a), null)} />)
  expect(seen).toEqual([
    ['ts', 'a', 'app/x.ts'],
    ['', 'b', null],
  ])
})

test("a diff's added and removed lines tint whole, with the sign apart", () => {
  const out = render('```diff\n-  const gap = 8\n+  const gap = 10\n   const lead = 22\n```')
  expect(out).toContain('<div class="md-cb-line del"><i>-</i>  const gap = 8</div>')
  expect(out).toContain('<div class="md-cb-line add"><i>+</i>  const gap = 10</div>')
  expect(out).toContain('<div class="md-cb-line">   const lead = 22</div>')
})

test('#N reads as a chip; a link reads as a link', () => {
  const out = render('See #352 and https://ok.dev/a', { refs })
  expect(out).toContain('class="ref-link ref-chip" title="#352"')
  expect(out).toContain('class="ref-link" title="https://ok.dev/a"')
})

test('HTML GitHub allows renders; anything else shows as typed', () => {
  const out = render('<details><summary>More</summary>\n\nHidden **bold**\n\n</details>\n\nPress <kbd>⌘</kbd>, H<sub>2</sub>O, the <Box> view')
  expect(out).toMatch(/<details><summary><svg[^>]*class="lucide lucide-chevron-right md-fold-chev"[^>]*>.*?<\/svg>More<\/summary><p>Hidden <strong>bold<\/strong><\/p><\/details>/)
  expect(out).toContain('<kbd>⌘</kbd>')
  expect(out).toContain('<sub>2</sub>')
  expect(out).toContain('the &lt;Box&gt; view')
})

test('nothing unsafe gets through', () => {
  const out = render(
    '<script>alert(1)</script>\n\n<img src="x" onerror="alert(1)">\n\n[click](javascript:alert(1)) <a href="https://ok.dev" onclick="x()" style="color:red">ok</a>\n\n<iframe src="https://evil"></iframe>',
    { refs },
  )
  expect(out).not.toMatch(/<script|onerror|onclick|<iframe|javascript:|style="color/)
  // a link the app can't open safely is text
  expect(out).toContain('click')
})

test("images load only from GitHub's hosts", () => {
  const out = render('![shot](https://github.com/user-attachments/assets/a.png) ![x](https://evil.example/t.gif)')
  expect(out).toContain('<img class="md-img" src="https://github.com/user-attachments/assets/a.png" alt="shot"')
  expect(out).not.toContain('evil.example/t.gif"')
  expect(out).toContain('md-img-alt')
})

test("GitHub's own HTML loses its chrome and keeps the code's language", () => {
  const html =
    '<div class="markdown-heading"><h2 class="heading-element">What</h2><a id="x" class="anchor" href="#what"><svg></svg></a></div>' +
    '<div class="highlight highlight-source-rust notranslate"><pre>fn main() {}</pre><div class="zeroclipboard-container"><clipboard-copy>copy</clipboard-copy></div></div>' +
    '<p>after <a class="issue-link" href="https://github.com/o/r/pull/81">#81</a> by <a class="user-mention" href="https://github.com/lucas">@lucas</a></p>'
  const langs: string[] = []
  const out = renderToStaticMarkup(
    <StreamingResponse text="" html={html} refs={refs} actions={false} renderCode={(lang, code) => (langs.push(lang), <pre>{code}</pre>)} />,
  )
  expect(langs).toEqual(['rust'])
  expect(out).toContain('fn main() {}')
  expect(out).not.toMatch(/clipboard|copy<|anchor|<svg/)
  expect(out).toContain('<h2>What</h2>')
  expect(out).toContain('>#81</a>')
  expect(out).toContain('>@lucas</a>')
})

test('history is plain text, with no span per word', () => {
  const out = renderToStaticMarkup(<StreamingResponse text={'Two words and `code`'} refs={refs} actions={false} />)
  expect(out).toContain('<p>Two words and <code')
  expect(out).not.toContain('<span>')
})

test('text written on GitHub keeps paths as prose; a mate turns them into code', () => {
  expect(render('see src/lib/a.ts', { refs, autoCode: false })).not.toContain('<code')
  expect(render('see src/lib/a.ts', { refs })).toContain('src/lib/a.ts</code>')
})

test('a bare GitHub link reads short', () => {
  expect(render('https://github.com/o/r/pull/12', { refs })).toContain('>o/r#12</a>')
})

test('while streaming, open emphasis and code close at the end', () => {
  expect(closeDangling('some **bold')).toBe('some **bold**')
  expect(closeDangling('a `co')).toBe('a `co`')
  expect(closeDangling('```ts\nconst a = `x')).toBe('```ts\nconst a = `x')
  expect(closeDangling('done **here**')).toBe('done **here**')
  expect(toHtml('some **bold', true)).toContain('<strong>bold</strong>')
})

test('fence languages map to Prism grammars', () => {
  expect(prismLanguage('sh')).toBe('bash')
  expect(prismLanguage('TypeScript')).toBe('ts')
  expect(prismLanguage('rust {.numberLines}')).toBe('rust')
  expect(prismLanguage('')).toBe('text')
  expect(prismLanguage('diff')).toBe('diff')
})

test('an unlabelled fence is guessed only from clear signs', () => {
  expect(guessLanguage('{"a": 1}')).toBe('json')
  expect(guessLanguage('$ bun test src')).toBe('bash')
  expect(guessLanguage('cargo test -p ttyld')).toBe('bash')
  expect(guessLanguage('fn main() {\n    let mut a = 1;\n}')).toBe('rust')
  expect(guessLanguage('def add(a, b):\n    return a + b')).toBe('python')
  expect(guessLanguage('-old\n+new')).toBe('diff')
  expect(guessLanguage('interface A { b: string }')).toBe('ts')
  expect(guessLanguage('const a = <Box id={1} />\nreturn a')).toBe('tsx')
  expect(guessLanguage('[package]\nname = "ttyl"')).toBe('toml')
  expect(guessLanguage('Just some notes, nothing more.')).toBe('text')
})

test('#N in bold, lists and ranges link; in code it stays code', () => {
  const out = render('- **#880, #881:** ready, see #868–#878 and #887/#888.\n\nRun `gh pr view #882`.\n\n```\n#883\n```', { refs })
  for (const n of [880, 881, 868, 878, 887, 888]) expect(out).toContain(`title="#${n}"`)
  for (const n of [882, 883]) expect(out).not.toContain(`title="#${n}"`)
})

test('a streaming reply splits at blank lines that close every block', () => {
  const cut = (md: string) => streamBlocks(md).pieces
  expect(cut('one\n\ntwo\nmore\n\n# three')).toEqual(['one\n\n', 'two\nmore\n\n', '# three'])
  // a list and an item's indented lines stay together across blank lines
  expect(cut('- a\n\n- b\n\n  b2\n\nafter')).toEqual(['- a\n\n- b\n\n  b2\n\n', 'after'])
  // a fence is one piece, blank lines and all
  expect(cut('x\n\n```ts\na\n\nb\n```\n\ny')).toEqual(['x\n\n', '```ts\na\n\nb\n```\n\n', 'y'])
  // an open fence keeps everything after it
  expect(cut('x\n\n~~~\na\n\n# not a heading')).toEqual(['x\n\n', '~~~\na\n\n# not a heading'])
  // "```a``` b" is a code span, not a fence
  expect(cut('```a``` b\n\nc')).toEqual(['```a``` b\n\n', 'c'])
  // raw HTML can close blocks later, so from it on the rest is one piece
  expect(cut('a\n\n<details>\n\nbody\n\n</details>\n\nafter')).toEqual(['a\n\n', '<details>\n\nbody\n\n</details>\n\nafter'])
  // an autolink at the start of a line is not HTML
  expect(cut('a\n\n<https://x.dev>\n\nb')).toEqual(['a\n\n', '<https://x.dev>\n\n', 'b'])
})

test('link definitions go with every piece, as marked reads them', () => {
  const defs = (md: string) => streamBlocks(md).defs
  expect(defs('see [a]\n\n[a]: https://x.dev')).toBe('[a]: https://x.dev\n\n')
  expect(defs('see [a]\n\n> [a]: http://x.dev')).toBe('[a]: http://x.dev\n\n')
  // the URL on the next line
  expect(defs('see [a]\n\n[a]:\n  https://x.dev')).toBe('[a]:\n  https://x.dev\n\n')
  expect(defs('```\n[a]: not-a-def\n```')).toBe('')
  // what only looks like one: a footnote, prose, a trailing note, a title still streaming
  for (const not of ['[^1]: Source: the docs.', '[Note]: this matters', '[1]: https://x.dev — desc', '[a]: https://x.dev "Some'])
    expect(defs(`text\n\n${not}`)).toBe('')
  // nor where a definition can't be: inside a paragraph, a quote's paragraph, raw HTML
  for (const not of ['para\n[a]: https://x.dev', '> quote\n> [a]: https://x.dev', '<div>\n[a]: https://x.dev\n</div>'])
    expect(defs(`Use [a].\n\n${not}`)).toBe('')
  const { pieces, defs: found } = streamBlocks('Text [a] here\n\nmore words\n\n[a]: https://x.dev')
  expect(toHtml(pieces[0]!, false, found)).toContain('<a href="https://x.dev">a</a>')
  // definitions go first, so an open block can't take them in
  expect(toHtml('<pre>\nstill open', false, found)).not.toContain('x.dev')
  expect(toHtml('```\nstill open', true, found)).not.toContain('x.dev')
})

test('what only looks like a definition renders once, as in the whole', () => {
  const md = 'Intro [1].\n\nMiddle part.\n\nMore here.\n\n[^1]: Source: the docs.'
  const { pieces, defs } = streamBlocks(md)
  const split = pieces.map((p) => toHtml(p, false, defs)).join('')
  expect(split.match(/Source: the docs/g)?.length).toBe(1)
})

test('the pieces render as the whole does', () => {
  const flat = (h: string) => h.replace(/>\s+</g, '><').trim()
  const samples = [
    '## Step 1\n\nThe **resolver** waits.\n\n- one `a`\n- two\n\n```ts\nconst a = 1\n\nconst b = 2\n```\n\nDone.',
    '1. a\n\n2. b\n\n   more of b\n\n3. c\n\ntext',
    '> quote\n\n> another\n\n| a | b |\n|---|---|\n| 1 | 2 |\n\n---\n\nTitle\n===\n\n    indented code\n\n    more',
    '- [x] done\n- [ ] open\n\n> [!NOTE]\n> a note\n\n~~old~~ *new*',
    'Use [the docs][d] here.\n\nAnd [again][d].\n\n[d]: https://x.dev/docs "Docs"',
    'Intro.\n\n<details>\n<summary>More</summary>\n\nHidden **text**.\n\n</details>\n\nAfter.',
    'See [a] and [1] and [Note].\n\n[^1]: Source: the docs.\n\n[Note]: this matters\n\n[1]: https://x.dev — desc',
    'Use [a].\n\npara\n[a]: https://x.dev\n\n> quote\n> [a]: https://y.dev\n\nend',
    'Use [a].\n\nmore\n\n<div>\n[a]: https://x.dev\n</div>',
    'Use [a] and [b].\n\n- item\n\n  [b]: https://b.dev\n\ntext\n\n[a]:\n  https://x.dev "T"',
    // definitions in a list item, after an escaped bracket, or with a label over two lines
    'Use [a], [b] and [c].\n\nmore\n\n- [a]: https://a.dev\n\n1. [b]: https://b.dev\n\n> - [c]: https://c.dev',
    'Use [a\\]b] and [c d].\n\nmore\n\n[a\\]b]: https://x.dev\n\n[c\nd]: https://y.dev',
  ]
  for (const md of samples) {
    const { pieces, defs } = streamBlocks(md)
    expect(pieces.length).toBeGreaterThan(1)
    expect(pieces.join('')).toBe(md)
    expect(flat(pieces.map((p) => toHtml(p, false, defs)).join(''))).toBe(flat(toHtml(md)))
  }
})

test('a streamed reply renders its pieces as the whole', () => {
  const md = 'Intro with #12.\n\n- a\n- b\n\n```ts\nconst a = 1\n```\n\nEnd **bold**.'
  const out = render(md, { refs })
  expect(out).toContain('title="#12"')
  expect(out).toContain('<ul><li>a</li><li>b</li></ul>')
  expect(out).toContain('const a = 1')
  expect(out).toContain('<strong>bold</strong>')
})

test('a file’s wrapped lines flow together, where a message keeps its breaks', () => {
  expect(fileHtml('one\ntwo').trim()).toBe('<p>one\ntwo</p>')
  expect(toHtml('one\ntwo')).toContain('<br')
})
