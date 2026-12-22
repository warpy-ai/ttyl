// The one Chromium driver for the demo app. Import it; don't copy it into
// /tmp and grow a second one (scripts/verify/README.md).
//
//   open()      launch Brave/Chrome/Chromium, grant the clipboard, load a fixture
//   captain()   open the Captain over the project (Mod+0)
//   probe()     what probe.mjs prints: text and on-screen position per candidate
//   sleep()
//
// Env: PORT (5199), Q (query string incl. `?`), BROWSER_BIN, PUPPETEER_CORE,
// HEADLESS=0 to watch it, TAG to label a run in the JSON.

import { existsSync } from 'node:fs'
import { homedir } from 'node:os'

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

const first = (paths, what) => {
  const hit = paths.find((p) => p && existsSync(p))
  if (!hit) throw new Error(`${what} not found. Tried:\n  ${paths.filter(Boolean).join('\n  ')}`)
  return hit
}

const corePath = () =>
  first(
    [
      process.env.PUPPETEER_CORE,
      `${homedir()}/.bun/install/global/node_modules/puppeteer-core/lib/esm/puppeteer/puppeteer-core.js`,
      `${process.cwd()}/node_modules/puppeteer-core/lib/esm/puppeteer/puppeteer-core.js`,
    ],
    'puppeteer-core (bun add -g puppeteer-core, or set PUPPETEER_CORE)',
  )

const browserPath = () =>
  first(
    [
      process.env.BROWSER_BIN,
      '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser',
      '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
      '/Applications/Chromium.app/Contents/MacOS/Chromium',
    ],
    'a Chromium build (set BROWSER_BIN)',
  )

export const PORT = process.env.PORT ?? '5199'

/** Launch, grant the clipboard, load the fixture, and wait for the demo to settle. */
export async function open({ q = process.env.Q ?? '?crew&team&seed=prose', width = 1440, height = 900 } = {}) {
  const puppeteer = (await import(corePath())).default
  const browser = await puppeteer.launch({
    browser: 'chrome',
    executablePath: browserPath(),
    headless: process.env.HEADLESS !== '0',
    args: ['--no-sandbox', `--window-size=${width},${height}`],
    defaultViewport: { width, height },
  })
  const page = await browser.newPage()
  const cdp = await browser.target().createCDPSession()
  // A bare Mod+C chord never reaches the clipboard headless; these grants plus
  // `press('c', { commands: ['Copy'] })` do.
  await cdp.send('Browser.grantPermissions', {
    origin: `http://localhost:${PORT}`,
    permissions: ['clipboardReadWrite', 'clipboardSanitizedWrite'],
  })
  page.on('pageerror', (e) => console.error('PAGEERROR', e.message))
  await page.goto(`http://localhost:${PORT}/${q}`, { waitUntil: 'networkidle2' })
  // A cold Vite compiles the whole app on the first request, so wait for the
  // shell to mount rather than sleeping a guessed amount.
  await page.waitForFunction(() => document.querySelector('#root')?.children.length > 0, { timeout: 60_000 })
  await sleep(1200)
  return { browser, page }
}

/** Open the Captain over the project: the real Mod+0 the shell binds. */
export const captain = async (page) => {
  await page.evaluate(() =>
    document.body.dispatchEvent(new KeyboardEvent('keydown', { key: '0', code: 'Digit0', metaKey: true, bubbles: true })),
  )
  await page.waitForSelector('.router-lines', { timeout: 20_000 })
  await sleep(800)
}

/**
 * Probe before you drive. For each selector: how many matched, and per node its
 * text, its rect, and whether it is on screen — the transcript starts scrolled,
 * and a drag at a negative y selects nothing without erroring. Also the
 * `user-select` the app computed, which is the claim for a CSS fix.
 */
export const probe = (page, selectors) =>
  page.evaluate((sels) => {
    const vh = window.innerHeight
    const vw = window.innerWidth
    return Object.fromEntries(
      sels.map((sel) => {
        const nodes = [...document.querySelectorAll(sel)]
        return [
          sel,
          {
            count: nodes.length,
            nodes: nodes.map((el, i) => {
              const b = el.getBoundingClientRect()
              return {
                i,
                text: (el.textContent || '').trim().slice(0, 80),
                rect: { x: Math.round(b.x), y: Math.round(b.y), w: Math.round(b.width), h: Math.round(b.height) },
                onScreen: b.y >= 0 && b.y + b.height <= vh && b.x >= 0 && b.x + b.width <= vw,
                userSelect: getComputedStyle(el).webkitUserSelect,
                // A drag needs one text node to range over.
                textNode: el.firstChild?.nodeType === 3,
              }
            }),
          },
        ]
      }),
    )
  }, selectors)

/** Scroll a node into view and return its fresh rect, so a drag starts on screen. */
export const reveal = async (page, sel, i = 0) => {
  const r = await page.evaluate(
    (s, n) => {
      const el = document.querySelectorAll(s)[n]
      if (!el) return null
      el.scrollIntoView({ block: 'center' })
      const b = el.getBoundingClientRect()
      return { x: b.x, y: b.y, w: b.width, h: b.height }
    },
    sel,
    i,
  )
  await sleep(300)
  return r
}

/** The rect of characters [from, to) of a node's own text, for an exact drag. */
export const charRect = (page, sel, i, from, to) =>
  page.evaluate(
    (s, n, a, b) => {
      const el = document.querySelectorAll(s)[n]
      const node = el?.firstChild
      if (!node || node.nodeType !== 3) return null
      const r = document.createRange()
      r.setStart(node, Math.min(a, node.textContent.length))
      r.setEnd(node, Math.min(b, node.textContent.length))
      const box = r.getBoundingClientRect()
      return { x: box.x, y: box.y, w: box.width, h: box.height, text: r.toString() }
    },
    sel,
    i,
    from,
    to,
  )

/** Drag from one char rect to another, then Copy as the Edit menu does. */
export const dragCopy = async (page, a, b) => {
  await page.evaluate(() => {
    window.getSelection().removeAllRanges()
    return navigator.clipboard.writeText('<<empty>>')
  })
  await page.mouse.move(a.x + 1, a.y + a.h / 2)
  await page.mouse.down()
  await page.mouse.move(b.x + b.w, b.y + b.h / 2, { steps: 20 })
  await page.mouse.up()
  await sleep(250)
  const selected = await page.evaluate(() => window.getSelection().toString())
  // This press also types a stray `c` into whatever field has focus. Clear the
  // field before reading it; the stray char is not a product bug.
  await page.keyboard.press('c', { commands: ['Copy'] })
  await sleep(300)
  const clip = await page.evaluate(() => navigator.clipboard.readText())
  return { selected, clip, copied: clip !== '<<empty>>' && clip.length > 0 }
}
