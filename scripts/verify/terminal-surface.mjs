// The Terminal surface in a box's side panel (#1086), in the real app: the
// tab, its foot row, and the one claim that ships — switching tabs keeps the
// shell's screen and scrollback, because the body stays mounted.
//
//   scripts/demo.sh &
//   OUT=/tmp/x PORT=5199 node scripts/verify/terminal-surface.mjs
//
// Writes terminal-{dark,light,bottom}.png and terminal-surface.json to $OUT,
// and exits non-zero if the keep-mounted claim fails.

import { mkdirSync, writeFileSync } from 'node:fs'
import { open, probe, sleep } from './drive.mjs'

const OUT = process.env.OUT ?? '/tmp/ttyl-verify'
mkdirSync(OUT, { recursive: true })

const scheme = (page, name) =>
  page.evaluate((s) => {
    for (const k of ['ttyl.demo.appearance', 'ttyl.appearance']) localStorage.setItem(k, JSON.stringify({ scheme: s }))
  }, name)

/** The box's own window, as Mod+1 opens it. */
const openBox = async (page) => {
  await page.evaluate(() =>
    document.body.dispatchEvent(new KeyboardEvent('keydown', { key: '1', code: 'Digit1', metaKey: true, bubbles: true })),
  )
  await page.waitForSelector('.box.pane', { timeout: 20_000 })
  await sleep(800)
}

/** A real mouse click at a node's centre: an icon button's SVG defeats page.click. */
const tap = async (page, sel) => {
  const r = await page.evaluate((q) => {
    const el = document.querySelector(q)
    if (!el) return null
    const b = el.getBoundingClientRect()
    return { x: b.left + b.width / 2, y: b.top + b.height / 2 }
  }, sel)
  if (!r) throw new Error(`no ${sel} to click`)
  await page.mouse.click(r.x, r.y)
  await sleep(250)
}

/** A surface by its name, from the panel's "+" menu, or from the launcher an empty panel shows. */
const plus = async (page, name) => {
  await page.waitForSelector('.sub-plus > button, .sub-launch', { timeout: 20_000 })
  if (!(await page.$('.sub-launch'))) await tap(page, '.sub-plus > button')
  await page.evaluate((n) => {
    const b = [...document.querySelectorAll('.sub-row')].find((x) => x.querySelector('.sub-row-name')?.textContent === n)
    if (!b) throw new Error(`no "${n}" to open`)
    b.click()
  }, name)
  await sleep(900)
}

/** The surface in front: with two Terminal tabs open, the hidden one is a trap. */
const LIVE = '.sub-surface.on .tsurf'

const screen = (page) => page.evaluate((q) => document.querySelector(`${q} .xterm-rows`)?.textContent?.replace(/\s+/g, ' ').trim() ?? null, LIVE)

const run = async () => {
  const { browser, page } = await open({ q: process.env.Q ?? '?crew&team' })
  const out = { probes: {}, checks: {} }
  try {
    // A stale tab binding from an earlier run would open a second Terminal.
    await page.evaluate(() => localStorage.clear())
    await scheme(page, 'dark')
    await page.reload({ waitUntil: 'networkidle2' })
    await page.waitForFunction(() => document.querySelector('#root')?.children.length > 0, { timeout: 60_000 })
    await sleep(1200)
    await openBox(page)
    // Probe first: the panel's own button, then what the + menu offers.
    out.probes.before = await probe(page, ['.box.pane .side-btn', '.sub-plus > button'])
    out.probes.cover = await page.evaluate(() => {
      const el = document.querySelector('.box.pane .side-btn')
      const r = el.getBoundingClientRect()
      const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)
      return { over: hit?.className ?? null, inside: el.contains(hit) }
    })
    await page.evaluate(() => document.querySelector('.box.pane .side-btn').click())
    await sleep(800)
    out.probes.panel = await probe(page, ['.sub-panel', '.sub-tab .sub-name', '.sub-launch .sub-row'])
    await plus(page, 'Terminal')

    out.probes.tab = await probe(page, ['.sub-tab .sub-name', LIVE, `${LIVE} .tsurf-foot`, `${LIVE} .term-host .xterm`])
    out.checks.tabOpened = await page.evaluate(() => document.querySelector('.sub-tab.on .sub-name')?.textContent)
    out.checks.foot = await page.evaluate((q) => [...document.querySelectorAll(`${q} .tsurf-foot span`)].map((s) => s.textContent), LIVE)

    // Type into the shell, so the screen holds something only this run put there.
    await tap(page, `${LIVE} .term-host`)
    await page.keyboard.type('echo keep-mounted')
    await page.keyboard.press('Enter')
    await sleep(600)
    const typed = await screen(page)
    out.checks.echoed = typed?.includes('keep-mounted') ?? false

    // The claim: another tab in front, then back, with no remount between.
    await page.evaluate((q) => {
      const el = document.querySelector(`${q} .term-host .xterm`)
      window.__xterm = el
      el.setAttribute('data-run', 'kept')
    }, LIVE)
    await plus(page, 'Browser')
    out.checks.hiddenNotUnmounted = await page.evaluate(() => {
      const el = document.querySelector('.sub-surface:not(.on) .tsurf .term-host .xterm')
      return {
        present: !!el,
        same: el === window.__xterm,
        marked: el?.getAttribute('data-run'),
        display: el && getComputedStyle(el.closest('.sub-surface')).display,
      }
    })
    await page.evaluate(() => document.querySelector('.sub-tab-x[aria-label="Close Browser"]')?.click())
    await sleep(700)
    out.checks.backOnTop = {
      ...(await page.evaluate((q) => ({ same: document.querySelector(`${q} .term-host .xterm`) === window.__xterm }), LIVE)),
      screen: await screen(page),
    }
    out.checks.scrollbackKept = out.checks.backOnTop.screen?.includes('keep-mounted') ?? false

    await page.screenshot({ path: `${OUT}/terminal-dark.png` })
    // Docked to the bottom, from the panel's own control.
    await page.evaluate(() => document.querySelector('.sub-tabs .icon-btn[aria-label^="Dock to the bottom"]')?.click())
    await sleep(900)
    await page.screenshot({ path: `${OUT}/terminal-bottom.png` })
    await page.evaluate(() => document.querySelector('.sub-tabs .icon-btn[aria-label^="Dock to the side"]')?.click())
    await sleep(600)

    await scheme(page, 'light')
    await page.reload({ waitUntil: 'networkidle2' })
    await page.waitForFunction(() => document.querySelector('#root')?.children.length > 0, { timeout: 60_000 })
    await sleep(1500)
    await openBox(page)
    // It was open when the page went away, so it comes back open, on its tabs.
    if (!(await page.$('.sub-panel'))) await page.evaluate(() => document.querySelector('.box.pane .side-btn').click())
    await sleep(1500)
    // The demo starts a new daemon on reload, so the term the tab held is
    // gone and the tab closes with it: open one in this run to shoot.
    out.checks.afterReload = await page.evaluate(() => document.querySelector('.sub-tab.on .sub-name')?.textContent)
    await plus(page, 'Terminal')
    await tap(page, `${LIVE} .term-host`)
    await page.keyboard.type('ls')
    await page.keyboard.press('Enter')
    await sleep(600)
    await page.screenshot({ path: `${OUT}/terminal-light.png` })
  } finally {
    writeFileSync(`${OUT}/terminal-surface.json`, JSON.stringify(out, null, 2))
    await browser.close()
  }
  const ok =
    out.checks.tabOpened === 'Terminal' &&
    out.checks.echoed &&
    out.checks.hiddenNotUnmounted?.same === true &&
    out.checks.hiddenNotUnmounted?.display === 'none' &&
    out.checks.backOnTop?.same === true &&
    out.checks.scrollbackKept
  console.log(JSON.stringify(out.checks, null, 2))
  console.log(ok ? 'PASS' : 'FAIL')
  if (!ok) process.exit(1)
}

await run()
