// The Captain panel's inner edge, its markdown and its work strip, in the real
// app (warpy-ai/ttyl#1049). One script, probe first, PNGs for the PR body.
//
//   scripts/demo.sh &
//   OUT=/tmp/... node scripts/verify/captain-panel.mjs
//
// Env: OUT (where the PNGs go, default $TMPDIR), PORT, HEADLESS=0 to watch.
// Exits non-zero on the first claim that does not hold.

import { mkdirSync, writeFileSync } from 'node:fs'
import { captain, open, probe, sleep } from './drive.mjs'

const OUT = process.env.OUT ?? `${process.env.TMPDIR ?? '/tmp'}/ttyl-captain-panel`
mkdirSync(OUT, { recursive: true })

const fails = []
const record = {}
const check = (ok, what, detail) => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${what}${detail === undefined ? '' : `  ${detail}`}`)
  if (!ok) fails.push(what)
}
const shot = async (page, name) => {
  const path = `${OUT}/${name}.png`
  await page.screenshot({ path })
  console.log(`      ${path}`)
}

/** The Captain tile and the boxes beside it, as the window laid them out. */
const layout = (page) =>
  page.evaluate(() => {
    const r = (el) => {
      if (!el) return null
      const b = el.getBoundingClientRect()
      return { x: Math.round(b.x), y: Math.round(b.y), w: Math.round(b.width), h: Math.round(b.height) }
    }
    return {
      tile: r(document.querySelector('.router-tile')),
      split: r(document.querySelector('.router-split')),
      firstBox: r(document.querySelector('.box.pane')),
      saved: Number(localStorage.getItem('ttyl.captain-width')) || null,
    }
  })

/** Drag the divider by `dx`, as a pointer does. */
async function dragSplit(page, dx) {
  const { split } = await layout(page)
  if (!split) throw new Error('no .router-split to drag')
  const x = split.x + split.w / 2
  const y = split.y + split.h / 2
  await page.mouse.move(x, y)
  await page.mouse.down()
  await page.mouse.move(x + dx, y, { steps: 20 })
  await page.mouse.up()
  await sleep(350)
  return layout(page)
}

const main = async () => {
  // The markdown seed, with the team's mates and the crew board behind the strip.
  const { browser, page } = await open({ q: '?crew&team&seed=markdown', width: 1440, height: 900 })
  try {
    await captain(page)
    // The divider is the owner's to drag only while a box shares the window:
    // alone, the panel already takes the free room (views/Window.tsx). Mod+1
    // opens the first mate's box, as the shell binds it.
    await page.evaluate(() =>
      document.body.dispatchEvent(new KeyboardEvent('keydown', { key: '1', code: 'Digit1', metaKey: true, bubbles: true })),
    )
    await page.waitForSelector('.box.pane', { timeout: 20_000 })
    await sleep(600)

    // 1. Probe first: what is on screen, and where.
    const found = await probe(page, ['.router-tile', '.router-split', '.captain-work', '.captain-work-head', '.router-text-md', '.box.pane'])
    console.log(JSON.stringify(found, null, 1))

    // 2. The inner edge: there, and draggable both ways.
    const start = (record.start = await layout(page))
    check(!!start.split, 'the divider is rendered beside the Captain tile', JSON.stringify(start.split))
    check(start.split && Math.abs(start.split.x - (start.tile.x + start.tile.w)) <= 2, 'it sits on the tile’s inner edge', `tile right ${start.tile.x + start.tile.w}, split ${start.split?.x}`)
    await shot(page, '1-captain-default')

    const wider = (record.wider = await dragSplit(page, 260))
    check(wider.tile.w > start.tile.w + 200, 'dragging right widens the Captain over the boxes', `${start.tile.w} -> ${wider.tile.w}`)
    check(wider.firstBox.w < start.firstBox.w, 'the boxes beside it give up that room', `${start.firstBox.w} -> ${wider.firstBox.w}`)
    check(wider.saved === wider.tile.w, 'the width is kept for the next launch', `localStorage ${wider.saved}`)
    await shot(page, '2-captain-wide')

    const narrow = (record.narrow = await dragSplit(page, -520))
    check(narrow.tile.w < start.tile.w - 100, 'dragging left narrows it again', `${wider.tile.w} -> ${narrow.tile.w}`)
    check(narrow.tile.w >= 300, 'it stops at its 300px minimum', narrow.tile.w)
    await shot(page, '3-captain-narrow')

    // Past the far end it stops where a box keeps its 320px.
    const far = await dragSplit(page, 2000)
    check(far.firstBox.w >= 320, 'dragged past the far end, a box still keeps MIN_W', `box ${far.firstBox.w}`)
    await dragSplit(page, -(far.tile.w - start.tile.w))

    // Arrow keys and double-click, as the mate panel's divider takes them.
    // The width the app keeps, not the tile's rect: `.tile` draws a border, so
    // its rect is a couple of pixels past the width the window set.
    await page.focus('.router-split')
    const before = (await layout(page)).saved
    await page.keyboard.press('ArrowRight')
    await sleep(200)
    const stepped = (await layout(page)).saved
    check(stepped === before + 16, 'ArrowRight steps it 16px wider', `${before} -> ${stepped}`)
    await page.keyboard.press('ArrowLeft')
    await page.keyboard.press('ArrowLeft')
    await sleep(200)
    check((await layout(page)).saved === before - 16, 'ArrowLeft steps it back the other way', (await layout(page)).saved)
    await page.evaluate(() => {
      const el = document.querySelector('.router-split')
      el.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, detail: 2 }))
    })
    await sleep(250)
    check((await layout(page)).tile.w === 452, 'double-click puts it back to 452', (await layout(page)).tile.w)

    // 4. The work strip, from the crew board.
    const strip = (record.strip = await page.evaluate(() => ({
      head: document.querySelector('.captain-work-sum')?.textContent ?? null,
      title: document.querySelector('.captain-work-head')?.getAttribute('title') ?? null,
      open: document.querySelector('.captain-work-head')?.getAttribute('aria-expanded'),
      groups: [...document.querySelectorAll('.captain-work-group h4')].map((h) => h.textContent),
      rows: [...document.querySelectorAll('.captain-work-group li')].map((li) => li.textContent.trim()),
      tone: document.querySelector('.captain-work')?.className,
    })))
    console.log(JSON.stringify(strip, null, 1))
    check(!!strip.head && /working|waiting|need/.test(strip.head), 'the strip says what the crew is doing', strip.head)
    check(strip.open === 'false', 'it starts shut, so the chat keeps the panel', strip.open)
    check(/need/.test(strip.head), 'the headline says how many things wait on the owner', strip.head)
    check(/needs/.test(strip.tone ?? ''), 'and the strip goes amber while they do', strip.tone)
    await shot(page, '5-work-strip-shut')

    // Open it: the groups, in the order they matter, each line a sentence.
    await page.click('.captain-work-head')
    await sleep(300)
    const opened = (record.opened = await page.evaluate(() => ({
      open: document.querySelector('.captain-work-head')?.getAttribute('aria-expanded'),
      groups: [...document.querySelectorAll('.captain-work-group h4')].map((h) => h.textContent),
      rows: [...document.querySelectorAll('.captain-work-group li')].map((li) => li.textContent.trim()),
      kept: localStorage.getItem('ttyl.captain-work-open'),
    })))
    console.log(JSON.stringify(opened, null, 1))
    check(opened.open === 'true', 'clicking opens it')
    check(opened.groups[0] === 'Needs you', 'it names what needs the owner first', JSON.stringify(opened.groups))
    check(opened.groups.some((g) => /mates? (is|are) working/.test(g)), 'then who is working', JSON.stringify(opened.groups))
    check(opened.groups.some((g) => /waiting for a free mate/.test(g)), 'then what is waiting', JSON.stringify(opened.groups))
    check(opened.groups.includes('Finished today'), 'and what finished today', JSON.stringify(opened.groups))
    check(opened.rows.length > 0, 'each line is a plain sentence', JSON.stringify(opened.rows.slice(0, 4)))
    // The claims carry how long they have been held, ticking while they run.
    check(opened.rows.some((r) => /\d+m$/.test(r)), 'a working line says how long it has been held', opened.rows.find((r) => /\d+m$/.test(r)))
    check(opened.kept === '1', 'the owner\u2019s choice is kept for the next launch', opened.kept)
    await shot(page, '6-work-strip-open')

  } finally {
    await browser.close()
  }

  // 3. Markdown in the replies, at the panel's own 452px with a box beside it,
  // in a window tall enough to hold the whole transcript: the chat follows its
  // end, so anything taller than the window can't be shot from the top.
  const two = await open({ q: '?crew&team&seed=markdown', width: 1440, height: 1240 })
  let md
  try {
    const page = two.page
    await captain(page)
    await page.evaluate(() =>
      document.body.dispatchEvent(new KeyboardEvent('keydown', { key: '1', code: 'Digit1', metaKey: true, bubbles: true })),
    )
    await page.waitForSelector('.box.pane', { timeout: 20_000 })
    await sleep(600)
    md = record.md = await page.evaluate(() => {
      const el = document.querySelector('.router-text-md')
      const panel = document.querySelector('.router-tile').getBoundingClientRect()
      const scroll = document.querySelector('.router-scroll')
      // A long code line or a wide table scrolls inside its own frame
      // (components/reply.css): what would be wrong is the frame itself
      // sticking out of the panel, or the whole chat scrolling sideways.
      const frames = [...document.querySelectorAll('.router-text-md :is(.md-cb, .md-table)')]
      const over = frames.filter((n) => n.getBoundingClientRect().right > panel.right + 1).length
      return {
        tags: [...new Set([...document.querySelectorAll('.router-text-md *')].map((n) => n.tagName.toLowerCase()))].sort(),
        rows: document.querySelectorAll('.router-text-md table tr').length,
        items: document.querySelectorAll('.router-text-md li').length,
        strong: document.querySelector('.router-text-md strong')?.textContent ?? null,
        code: [...document.querySelectorAll('.router-text-md code')].map((c) => c.textContent).slice(0, 4),
        links: [...document.querySelectorAll('.router-text-md a')].map((a) => a.getAttribute('href')),
        whiteSpace: el && getComputedStyle(el).whiteSpace,
        overflowing: over,
        frames: frames.length,
        sideways: scroll.scrollWidth - scroll.clientWidth,
        // The frame's own scroller, so a line too long to fit is still reachable.
        scrollers: [...document.querySelectorAll('.router-text-md .md-cb pre')].map((p) => ({ scroll: p.scrollWidth, client: p.clientWidth, x: getComputedStyle(p).overflowX })),
      }
    })
    console.log(JSON.stringify(md, null, 1))
    for (const tag of ['h2', 'ul', 'li', 'table', 'strong', 'code', 'blockquote', 'pre']) {
      check(md.tags.includes(tag), `markdown renders <${tag}>`)
    }
    check(md.rows >= 4, 'the table keeps its header and every row', md.rows)
    check(md.whiteSpace === 'normal', 'the plain-text pre-wrap is off inside a markdown reply', md.whiteSpace)
    check(md.frames >= 2, 'the fenced code and the table each get a frame', md.frames)
    check(md.overflowing === 0, 'no frame sticks out of the panel', `${md.overflowing} past the right edge`)
    check(md.sideways === 0, 'the chat never scrolls sideways', `${md.sideways}px`)
    check(md.scrollers.length > 0 && md.scrollers.every((p) => p.x === 'auto'), 'the code frame scrolls its own content', JSON.stringify(md.scrollers))
    check(md.scrollers.some((p) => p.scroll > p.client), 'and a line too long for 452px is reachable by that scroll', JSON.stringify(md.scrollers))
    check(md.links.some((h) => h && h.includes('github.com/warpy-ai/ttyl/pull/1046')), 'a link keeps its address', JSON.stringify(md.links))
    await page.evaluate(() => { document.querySelector('.router-scroll').scrollTop = 0 })
    await sleep(400)
    await shot(page, '4-markdown-top')
    await page.evaluate(() => { const s = document.querySelector('.router-scroll'); s.scrollTop = s.scrollHeight })
    await sleep(400)
    await shot(page, '4b-markdown-code')

    writeFileSync(`${OUT}/captain-panel.json`, JSON.stringify({ tag: process.env.TAG ?? null, ...record, fails }, null, 1))
  } finally {
    await two.browser.close()
  }
  console.log(fails.length ? `\n${fails.length} FAILED: ${fails.join('; ')}` : '\nall claims hold')
  process.exit(fails.length ? 1 : 0)
}

main().catch((e) => {
  console.error(e)
  process.exit(2)
})
