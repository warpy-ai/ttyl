// Quiet (canvas frames E3 and E6): every colour comes from a theme token, so
// light, dark and an imported theme repaint the whole window. A fixed colour
// is allowed only where it is the thing drawn, not the theme.

import { expect, test } from 'bun:test'
import { readdirSync, readFileSync } from 'node:fs'
import { join, relative } from 'node:path'

/** Selectors whose colour is part of what they picture, whatever the theme. */
const DRAWN = [
  '.phone-qr', // a QR code needs a white ground to scan
  '.mwin', '.lay', '.panes-thumb', // the light and dark window thumbnails in onboarding
  '.sim-demo-bar .island', // the phone's camera island
  '.mp-dot[data-family', // each agent family's own colour
  '.ob-duo .ic', '.crew-edit-toggle .sw::after', // white on a fixed gradient, a switch knob
  '.viewer', '.msg .attachments span.image-more', // the image viewer is always on a dark scrim
]

/** Whether every selector in the list is a drawn thing or a part of one (`.mwin .tl`), never a name that only starts alike. */
const onlyDrawn = (sel: string) =>
  sel.split(',').every((x) => DRAWN.some((d) => x.trim() === d || (x.trim().startsWith(d) && /^[\s.:[>(=]/.test(x.trim().slice(d.length)))))

function sheets(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    if (e.name.startsWith('._')) return []
    const p = join(dir, e.name)
    return e.isDirectory() ? sheets(p) : e.name.endsWith('.css') ? [p] : []
  })
}

/** A hex colour or the keyword white, but not a mask's alpha or a shade mixed toward black. */
function fixedColour(decl: string): boolean {
  if (/^(-webkit-)?mask/.test(decl)) return false
  decl = decl.replace(/(\d+%,\s*)?(#000|black)\)/g, ')')
  return /#[0-9a-fA-F]{3,8}\b|:\s*white\b|\swhite\s*[,;)]?$/.test(decl)
}

test('colours outside theme tokens are only drawn things', () => {
  const fixed = sheets(import.meta.dir).flatMap((file) => {
    const css = readFileSync(file, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
    return [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].flatMap(([, sel, body]) => {
      const selector = sel!.trim()
      if (onlyDrawn(selector)) return []
      return body!
        .split(';')
        .map((d) => d.trim())
        .filter((d) => d && !d.startsWith('--') && !d.startsWith('white-space') && fixedColour(d))
        .map((d) => `${relative(import.meta.dir, file)}: ${selector.slice(-60)} { ${d.slice(0, 60)} }`)
    })
  })
  expect(fixed).toEqual([])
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
