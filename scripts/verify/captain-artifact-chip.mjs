// What a click on a Captain artifact chip does (warpy-ai/ttyl#1066, #1071):
// the artifact opens beside the chat at the version the chip names, and the
// click never reaches `artifactFile('open')`, which hands the file to whatever
// app the machine opens its type with.
//
//   PORT=5203 node scripts/verify/captain-artifact-chip.mjs
//
// Env: PORT, OUT (PNGs and captain-artifact-chip.json), HEADLESS=0 to watch.
// Exits non-zero on a failure, so before-after.sh can carry the claim.

import { mkdirSync, writeFileSync } from 'node:fs'
import { captain, open, probe, sleep } from './drive.mjs'

const OUT = process.env.OUT ?? '/tmp/ttyl-captain-artifact-chip'
mkdirSync(OUT, { recursive: true })

const fails = []
const check = (name, ok, detail) => {
  if (!ok) fails.push({ name, detail })
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  ${JSON.stringify(detail)}` : ''}`)
  return ok
}

/**
 * Count every call the chip must not make. `artifactFile` is the Tauri "open in
 * the default app" path; `window.open` is the browser's version of it. The demo
 * shell is reached through the same module the app imports, so the spy sits on
 * the real object the chip calls.
 */
const spy = (page) =>
  page.evaluate(() => {
    globalThis.__chipSpy = { artifactFile: [], windowOpen: [], openArtifact: [] }
    const nativeOpen = window.open
    window.open = (...args) => {
      globalThis.__chipSpy.windowOpen.push(args)
      return nativeOpen?.apply(window, args)
    }
    // The demo bridge is a module-scope object the app passes down as a prop;
    // nothing puts it on `window`, so a sweep of globals wraps nothing and
    // every "it was not called" check passes even on a broken build. The chip's
    // own React fiber holds the object the click will use — wrap that one.
    const chip = document.querySelector('.captain-artifact .inline-chip-open')
    const fiberKey = chip && Object.keys(chip).find((k) => k.startsWith('__reactFiber$'))
    let fiber = fiberKey ? chip[fiberKey] : null
    let bridge = null
    while (fiber && !bridge) {
      const b = fiber.memoizedProps?.bridge
      if (b && typeof b.artifactFile === 'function') bridge = b
      fiber = fiber.return
    }
    if (!bridge) throw new Error('no bridge on the chip fiber: the spy would pass without watching anything')
    for (const k of ['artifactFile', 'openArtifact']) {
      const inner = bridge[k].bind(bridge)
      bridge[k] = (...args) => {
        globalThis.__chipSpy[k].push(args)
        return inner(...args)
      }
    }
    return { watching: Object.keys(globalThis.__chipSpy) }
  })

const run = async () => {
  const { browser, page } = await open({ q: process.env.Q ?? '?crew&team&seed=captain-refs' })
  try {
    await captain(page)

    // Probe before you drive: the composer has to be on screen to type into.
    const before = await probe(page, ['.inline-composer textarea', '.captain-artifact'])
    check('composer is on screen', before['.inline-composer textarea'].count > 0, before['.inline-composer textarea'].nodes[0]?.rect)

    // A chip the way the owner makes one: `#` in the Captain composer, then the
    // artifact from the reference menu.
    await page.click('.inline-composer textarea')
    await page.keyboard.type('#meal')
    // Not any row: a cold baseline shows "Loading artifacts…" first, and
    // clicking that picks nothing and fails the run for the wrong reason.
    await page.waitForFunction(
      () => [...document.querySelectorAll('.captain-reference-menu .row')].some((r) => r.querySelector('.reference-title')),
      { timeout: 20_000 },
    )
    const rows = await probe(page, ['.captain-reference-menu .row'])
    check('reference menu offers the artifact', rows['.captain-reference-menu .row'].count > 0, rows['.captain-reference-menu .row'].nodes.map((n) => n.text))
    await page.click('.captain-reference-menu .row')
    await page.waitForSelector('.captain-artifact .inline-chip-open', { timeout: 10_000 })

    const chip = await page.evaluate(() => {
      const el = document.querySelector('.captain-artifact .inline-chip-open')
      return { title: el?.getAttribute('title'), text: (el?.textContent || '').trim() }
    })
    // The tooltip is the cheap marker of which build is on screen: before the
    // fix it was the raw `/v1/artifacts/…/raw` URL.
    check('chip tooltip says what the click does', !!chip.title && !chip.title.includes('/raw'), chip)

    await spy(page)
    await page.screenshot({ path: `${OUT}/before-click.png` })
    await page.click('.captain-artifact .inline-chip-open')
    await sleep(1500)
    await page.screenshot({ path: `${OUT}/after-click.png` })

    const calls = await page.evaluate(() => globalThis.__chipSpy)
    // The positive half is also the spy's own proof of life: a spy that sees
    // nothing at all would pass the two "was not called" checks for free.
    check('the click went through openArtifact', calls.openArtifact.length === 1, calls.openArtifact)
    check('no artifactFile call', calls.artifactFile.length === 0, calls.artifactFile)
    check('no window.open call', calls.windowOpen.length === 0, calls.windowOpen)

    // The artifact's own tab, beside the chat, at the version the chip names.
    const side = await page.evaluate(() => {
      const body = document.querySelector('.art-body')
      // The version is what the version picker shows: "v2 (latest) · 8 min".
      const picked = [...document.querySelectorAll('select')]
        .map((s) => (s.selectedOptions[0]?.textContent || '').trim())
        .find((s) => /^v\d+\b/.test(s))
      return {
        tab: [...document.querySelectorAll('.sub-tabs .tab, .sub-tab')].map((el) => (el.textContent || '').trim()).join(' | ').slice(0, 80),
        hasBody: !!body,
        version: picked?.match(/^v\d+/)?.[0] ?? null,
        error: (document.querySelector('.inline-error')?.textContent || '').trim() || null,
      }
    })
    check('an artifact tab is open beside the chat', side.hasBody, side)
    check('no "Could not open artifact"', !side.error, side)
    const wants = chip.text.match(/v(\d+)/)?.[0]
    if (wants) check('the tab shows the version the chip names', side.version === wants, { wants, got: side.version })

    writeFileSync(`${OUT}/captain-artifact-chip.json`, JSON.stringify({ tag: process.env.TAG ?? null, chip, calls, side, fails }, null, 2))
  } finally {
    await browser.close()
  }
}

await run()
console.log(fails.length ? `\n${fails.length} failed` : '\nall passed')
process.exit(fails.length ? 1 : 0)
