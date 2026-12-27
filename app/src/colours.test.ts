// Quiet (canvas frames E3 and E6): every colour comes from a theme token, so
// light, dark and an imported theme repaint the whole window. A fixed colour
// is allowed only where it is the thing drawn, not the theme.

import { expect, test } from 'bun:test'
import { readdirSync, readFileSync } from 'node:fs'
import { join, relative } from 'node:path'

import { THEMES, tokens } from './lib/theme.ts'

/** Selectors whose colour is part of what they picture, whatever the theme. */
const DRAWN = [
  '.phone-qr', // a QR code needs a white ground to scan
  '.mwin', '.lay', '.panes-thumb', // the light and dark window thumbnails in onboarding
  '.sim-demo-bar .island', // the phone's camera island
  '.mp-dot[data-family', // each agent family's own colour
  '.ob-duo .ic', '.crew-edit-toggle .sw::after', // white on a fixed gradient, a switch knob
  '.viewer', '.msg .attachments span.image-more', // the image viewer is always on a dark scrim
  '.ob-hero', // white light on each step's hero gradient
  '.app-tile', // an app's icon tile, its own hue (views/Apps.tsx)
]

/** Whether every selector in the list is a drawn thing or a part of one (`.mwin .tl`), never a name that only starts alike. */
const onlyDrawn = (sel: string) =>
  sel.split(',').every((x) => DRAWN.some((d) => x.trim() === d || (x.trim().startsWith(d) && /^[\s.:[>(=]/.test(x.trim().slice(d.length)))))

/**
 * Source files whose colours are the thing drawn. Anything else takes its
 * colours from theme tokens, so a new leak fails here.
 */
const DRAWN_FILES: Record<string, string> = {
  'lib/theme.ts': 'the theme engine: it makes the tokens',
  'lib/theme-files.ts': 'reads and writes theme files',
  'lib/app-icons.ts': 'each app’s own logo',
  'lib/agent-icons.ts': 'each agent’s own logo',
  'lib/glyphs.tsx': 'the mate tints, written out to match --tint-1..9 and the site',
  'components/Mark.tsx': 'ttyl’s own mark',
  'lib/demo-browser.ts': 'the demo’s web page, a picture of someone else’s site',
  'lib/demo.ts': 'demo fixtures: a drawn artifact, and run tags like #613',
  'lib/demo-crewfeed.ts': 'the demo Feed: PR tags like #614',
  'lib/demo-prototypes.ts': 'the demo’s prototypes, pages with looks of their own',
  'onboarding/steps.ts': 'each step’s hero gradient',
  'views/Onboarding.tsx': 'white glyphs on the hero and icon gradients',
  'views/LookAndFeel.tsx': 'the accent swatches offered',
  'views/BrowserPanel.tsx': 'your pencil marks over a web page, white as its hint says',
  'views/Apps.tsx': 'an app’s icon tile, its own hue',
  'views/Skills.tsx': 'a skill’s icon tile, its own hue',
}

const SKIP = (name: string) => name.startsWith('._') || name === 'node_modules'

function files(dir: string, ext: RegExp): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    if (SKIP(e.name)) return []
    const p = join(dir, e.name)
    return e.isDirectory() ? files(p, ext) : ext.test(e.name) && !/\.test\.tsx?$/.test(e.name) ? [p] : []
  })
}
const sheets = (dir: string) => files(dir, /\.css$/)

/** Black at some opacity, or a mix toward it: a shade, which reads in every theme. */
const SHADE = /(\d+%,\s*)?(#000|black)\)|rgba?\(\s*0,\s*0,\s*0,\s*[\d.]+\s*\)|rgba?\(\s*0 0 0 \/ [\d.]+\s*\)/g

/** A hex, rgb() or hsl() colour, or the keyword white, but not a mask's alpha or a shade. */
function fixedColour(decl: string): boolean {
  if (/^(-webkit-)?mask/.test(decl)) return false
  decl = decl.replace(SHADE, ')')
  return /#[0-9a-fA-F]{3,8}\b|\b(rgba?|hsla?|oklch|oklab|lab|lch|hwb)\(\s*[\d.]|:\s*white\b|\swhite\s*[,;)]?$/.test(decl)
}

/** A block that only sets variables on the page or a Look & feel tile. */
const isRoot = (sel: string) => sel.split(',').every((x) => /^(:root(\.(dark|light))?|\.look-(light|dark))$/.test(x.trim()))

const blocks = (css: string) =>
  [...css.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/([^{}]+)\{([^{}]*)\}/g)].map(([, sel, body]) => ({
    selector: sel!.trim().replace(/^@[^;]*;\s*/, ''),
    decls: body!.split(';').map((d) => d.trim()).filter(Boolean),
  }))

test('colours outside theme tokens are only drawn things', () => {
  const fixed = sheets(import.meta.dir).flatMap((file) =>
    blocks(readFileSync(file, 'utf8')).flatMap(({ selector, decls }) => {
      if (isRoot(selector) || onlyDrawn(selector)) return []
      return decls
        .filter((d) => !d.startsWith('white-space') && fixedColour(d))
        .map((d) => `${relative(import.meta.dir, file)}: ${selector.slice(-60)} { ${d.slice(0, 60)} }`)
    }),
  )
  expect(fixed).toEqual([])
})

/**
 * Variables that keep one value in every theme (canvas E3 and E6): the
 * signals, the agent families' dots, the mate tints, the note's paper and
 * the shadow.
 */
const FIXED_BY_DESIGN = new Set([
  'ask', 'on-ask', 'working', 'error', 'done', 'route', 'handoff', 'bounce', 'on-tint', 'note', 'on-note', 'shadow',
  'agent-claude', 'agent-codex', 'agent-acp',
  ...Array.from({ length: 9 }, (_, i) => `tint-${i + 1}`),
])

test('the page sets a colour of its own only for what is the same in every theme', () => {
  const emitted = new Set(Object.keys(tokens(THEMES[0]!.dark!, 'dark')).map((k) => k.slice(2)))
  const own = sheets(import.meta.dir).flatMap((file) =>
    blocks(readFileSync(file, 'utf8'))
      .filter(({ selector }) => isRoot(selector))
      .flatMap(({ decls }) => decls)
      .map((d) => /^--([\w-]+)\s*:\s*([\s\S]*)$/.exec(d))
      .filter((m): m is RegExpExecArray => !!m && fixedColour(`x: ${m[2]}`))
      .map((m) => m[1]!)
      .filter((name) => !emitted.has(name) && !FIXED_BY_DESIGN.has(name))
      .map((name) => `${relative(import.meta.dir, file)}: --${name}`),
  )
  expect(own).toEqual([])
})

/** Code with comments gone, so `#840` in a note isn't a colour. */
const code = (src: string) => src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`\\])\/\/.*$/gm, '$1')

/** A colour written in code: a quoted hex, an rgb() or hsl() call, or a Tailwind white or black. */
const CODE_COLOUR =
  /['"`(\[:=]\s*#[0-9a-fA-F]{3,8}\b|\b(rgba?|hsla?|oklch|oklab|lab|lch|hwb)\(\s*[\d$]|\b(bg|text|border|ring|fill|stroke|from|to|via|shadow|outline|decoration)-(white|black)\b|\b(color|fill|stroke|stopColor)=["']white\b/

test('components and code take colours from theme tokens too', () => {
  const leaks = files(import.meta.dir, /\.tsx?$/).flatMap((file) => {
    const path = relative(import.meta.dir, file)
    if (DRAWN_FILES[path] || path.startsWith('lib/i18n/')) return []
    return code(readFileSync(file, 'utf8'))
      .split('\n')
      .flatMap((line, i) => (CODE_COLOUR.test(line) ? [`${path}:${i + 1}: ${line.trim().slice(0, 80)}`] : []))
  })
  expect(leaks).toEqual([])
})

test('every drawn file is still there and still draws a colour', () => {
  for (const path of Object.keys(DRAWN_FILES)) expect([path, CODE_COLOUR.test(code(readFileSync(join(import.meta.dir, path), 'utf8')))]).toEqual([path, true])
})

test('text on a filled signal or mate tint has its own token in both themes', () => {
  const css = readFileSync(join(import.meta.dir, 'styles.css'), 'utf8')
  expect(css.match(/--on-tint:/g)?.length).toBe(2)
})

test('a drawn thing exempts only itself, not the selectors listed beside it', () => {
  expect(onlyDrawn('.mwin')).toBe(true)
  expect(onlyDrawn(".mwin[data-v='light']")).toBe(true)
  expect(onlyDrawn('.mwin .tl')).toBe(true)
  expect(onlyDrawn(".mp-dot[data-family='claude']")).toBe(true)
  expect(onlyDrawn('.viewer-name')).toBe(false)
  expect(onlyDrawn('.phone-qr, .review-sentence')).toBe(false)
})
