// Selection, Copy and paste over the Captain's reading surfaces, in Chromium.
// Blink is the cross-check; WKWebView (wk.swift) carries the claim on macOS.
//
//   scripts/demo.sh &
//   node scripts/verify/select.mjs            # the Captain panel over the project
//   SURFACE=home node scripts/verify/select.mjs   # Project Home's answer block
//
// Exits non-zero if any check fails, so before-after.sh can read the result.

import { open, captain, probe, reveal, charRect, dragCopy, sleep } from './drive.mjs'

const SURFACE = process.env.SURFACE ?? 'captain'
const TEXT = SURFACE === 'home' ? '.home-captain .home-captain-text' : '.router-lines .router-text'
const COMPOSER = SURFACE === 'home' ? '.home-ask textarea' : '.inline-composer textarea'

const { browser, page } = await open()
const out = { tag: process.env.TAG ?? '', surface: SURFACE, checks: {} }

if (SURFACE === 'home') {
  // Mod+P opens Project Home; the seed's prose is already its answer.
  await page.evaluate(() =>
    document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'p', code: 'KeyP', metaKey: true, bubbles: true })),
  )
  await sleep(1500)
} else {
  await captain(page)
}

out.probe = await probe(page, [TEXT, COMPOSER])
const n = out.probe[TEXT].count
if (n < 2) {
  console.error(`probe found ${n} prose paragraphs at ${TEXT}; the fixture is wrong, not the code. Use ?seed=prose.`)
  console.log(JSON.stringify(out, null, 1))
  await browser.close()
  process.exit(2)
}

// The computed value is the claim for a `user-select` fix on its own.
out.computed = { text: out.probe[TEXT].nodes[0].userSelect, composer: out.probe[COMPOSER].nodes[0]?.userSelect ?? null }

const at = async (i, from, to) => {
  await reveal(page, TEXT, i)
  return charRect(page, TEXT, i, from, to)
}

// 1. Part of one message: the first 24 characters of one paragraph.
out.checks.partOfOne = await dragCopy(page, await at(n - 2, 0, 1), await at(n - 2, 0, 24))

// 2. Across two adjacent messages: into the last paragraph.
out.checks.acrossTwo = await dragCopy(page, await at(n - 2, 0, 1), await at(n - 1, 0, 400))
out.checks.acrossTwo.spansTwo = out.checks.acrossTwo.selected.includes('\n') || out.checks.acrossTwo.selected.length > 200

// 3. Paste into a plain field, so the clipboard is proved by a consumer.
await page.evaluate(() => {
  const t = document.createElement('textarea')
  t.id = 'verify-sink'
  t.style.cssText = 'position:fixed;left:20px;top:20px;width:600px;height:120px;z-index:99999'
  document.body.appendChild(t)
  t.focus()
})
await page.keyboard.press('v', { commands: ['Paste'] })
await sleep(400)
out.checks.pasted = await page.evaluate(() => {
  const t = document.getElementById('verify-sink')
  // Drop the stray `v` the command press types into the focused field.
  const v = t.value.replace(/v$/, '')
  t.remove()
  return { value: v.slice(0, 160), ok: v.length > 10 }
})

// 4. The composer still selects its own text, and is not dragged over as prose.
await page.click(COMPOSER)
await page.keyboard.type('a draft the owner is editing')
await sleep(250)
const f = await page.evaluate((s) => {
  const b = document.querySelector(s).getBoundingClientRect()
  return { x: b.x, y: b.y, w: b.width, h: b.height }
}, COMPOSER)
await page.mouse.move(f.x + 4, f.y + f.h / 2)
await page.mouse.down()
await page.mouse.move(f.x + 90, f.y + f.h / 2, { steps: 15 })
await page.mouse.up()
await sleep(250)
out.checks.composerDrag = await page.evaluate((s) => {
  const t = document.querySelector(s)
  const picked = t.value.slice(t.selectionStart, t.selectionEnd)
  t.value = ''
  return { picked, ok: picked.length > 0 }
}, COMPOSER)

// 5. Controls stay unselectable, so a drag over a chip does not highlight it.
out.checks.controls = await page.evaluate(() =>
  [...document.querySelectorAll('.router-line .btn, .home-captain-links .btn, .router-ref, .router-artifact')]
    .slice(0, 6)
    .map((el) => ({ label: (el.textContent || '').trim().slice(0, 24), userSelect: getComputedStyle(el).webkitUserSelect })),
)

const failed = Object.entries({
  partOfOne: out.checks.partOfOne.copied,
  acrossTwo: out.checks.acrossTwo.copied && out.checks.acrossTwo.spansTwo,
  pasted: out.checks.pasted.ok,
  composerDrag: out.checks.composerDrag.ok,
})
  .filter(([, ok]) => !ok)
  .map(([k]) => k)
out.failed = failed
out.pass = failed.length === 0

console.log(JSON.stringify(out, null, 1))
await browser.close()
process.exit(out.pass ? 0 : 1)
