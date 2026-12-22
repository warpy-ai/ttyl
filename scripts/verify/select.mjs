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
// On Project Home the two paragraphs are the owner's ask and the Captain's
// answer, which is the cross-element drag that block has.
const TEXT = SURFACE === 'home' ? '.home-captain-owner, .home-captain-text' : '.router-lines .router-text'
const COMPOSER = SURFACE === 'home' ? '.home-ask textarea' : '.inline-composer textarea'

const { browser, page } = await open()
const out = { tag: process.env.TAG ?? '', surface: SURFACE, checks: {} }

if (SURFACE === 'home') {
  // Mod+P opens Project Home. Its answer block only mounts for a say made in
  // this session (it filters on `worked`), so the seed cannot put it there:
  // ask once through the real composer, which is also the fixture.
  await page.evaluate(() =>
    document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'p', code: 'KeyP', metaKey: true, bubbles: true })),
  )
  await page.waitForSelector(COMPOSER, { timeout: 20_000 })
  await page.click(COMPOSER)
  await page.keyboard.type('Is the queued writes fix in the Friday build, and does it change what the share endpoint returns on a slow disk?')
  await page.keyboard.press('Enter')
  await page.waitForSelector('.home-captain', { timeout: 20_000 })
  await sleep(1500)
} else {
  await captain(page)
}

out.probe = await probe(page, [TEXT, COMPOSER])
const n = out.probe[TEXT].count
if (n < 2) {
  console.error(
    `probe found ${n} prose paragraphs at ${TEXT}; the fixture is wrong, not the code. ` +
      (SURFACE === 'home' ? 'Project Home needs its ask to have gone through.' : 'Use ?seed=prose.'),
  )
  console.log(JSON.stringify(out, null, 1))
  await browser.close()
  process.exit(2)
}

// The computed value is the claim for a `user-select` fix on its own.
out.computed = { text: out.probe[TEXT].nodes[0].userSelect, composer: out.probe[COMPOSER].nodes[0]?.userSelect ?? null }

// Rects for one drag, taken together: scroll once, then measure both. Revealing
// the second node between the two measurements scrolls the first one's rect out
// from under the pointer, and the drag then selects only the second paragraph.
const span = async (ia, fa, ta, ib, fb, tb) => {
  await reveal(page, TEXT, ia)
  const a = await charRect(page, TEXT, ia, fa, ta)
  const b = await charRect(page, TEXT, ib, fb, tb)
  return { a, b }
}

// 1. Part of one message: the first 24 characters of one paragraph.
{
  const { a, b } = await span(n - 2, 0, 1, n - 2, 0, 24)
  out.checks.partOfOne = { want: b.text, ...(await dragCopy(page, a, b)) }
  out.checks.partOfOne.exact = out.checks.partOfOne.clip === b.text
}

// 2. Across two adjacent messages: from the second-last into the last.
{
  const { a, b } = await span(n - 2, 0, 1, n - 1, 0, 400)
  out.checks.acrossTwo = await dragCopy(page, a, b)
  const tails = await page.evaluate(
    (s, i) => [...document.querySelectorAll(s)].slice(i).map((el) => (el.textContent || '').trim().slice(0, 30)),
    TEXT,
    n - 2,
  )
  // Both paragraphs' opening words have to be in what came off the clipboard.
  out.checks.acrossTwo.spansTwo = tails.every((t) => out.checks.acrossTwo.clip.includes(t))
  out.checks.acrossTwo.wanted = tails
}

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
// Clear it first: the `commands: ['Copy']` presses above also type a literal `c`
// into whatever field has focus, which is the harness, not a product bug.
await page.evaluate((s) => {
  const t = document.querySelector(s)
  const set = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value').set
  t.focus()
  set.call(t, '')
  t.dispatchEvent(new Event('input', { bubbles: true }))
}, COMPOSER)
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

// 5. Controls stay unselectable, so a drag over two messages copies what they
// say and not a button's label. The prose fixture has no controls by design;
// run with Q='?crew&captain' for a transcript that has run tags, asks and refs.
out.checks.controls = await page.evaluate(() => {
  const nodes = [...document.querySelectorAll('.router-lines button, .router-lines kbd, .home-captain button, .home-captain kbd')]
  return {
    count: nodes.length,
    selectable: nodes
      .filter((el) => getComputedStyle(el).webkitUserSelect !== 'none')
      .map((el) => (el.textContent || '').trim().slice(0, 24)),
    sample: nodes.slice(0, 6).map((el) => ({ label: (el.textContent || '').trim().slice(0, 24), userSelect: getComputedStyle(el).webkitUserSelect })),
  }
})

const failed = Object.entries({
  partOfOne: out.checks.partOfOne.copied && out.checks.partOfOne.exact,
  acrossTwo: out.checks.acrossTwo.copied && out.checks.acrossTwo.spansTwo,
  pasted: out.checks.pasted.ok,
  composerDrag: out.checks.composerDrag.ok,
  // No control anywhere in a reading surface may be selectable.
  controls: out.checks.controls.selectable.length === 0,
})
  .filter(([, ok]) => !ok)
  .map(([k]) => k)
out.failed = failed
out.pass = failed.length === 0

console.log(JSON.stringify(out, null, 1))
await browser.close()
process.exit(out.pass ? 0 : 1)
