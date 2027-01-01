// The side panel docked to the side and to the bottom, the Captain's and a
// mate's, wide and narrow, light and dark (#1089): the conversation keeps its
// share, the input stays inside it, and the panel never lies over either.
//
//   PORT=<the demo's port> OUT=<dir for screenshots> node scripts/verify/panel-dock.mjs

import { mkdirSync } from 'node:fs'
import { captain, open, sleep } from './drive.mjs'

const OUT = process.env.OUT ?? '/tmp/panel-dock'
mkdirSync(OUT, { recursive: true })
const fails = []
const check = (ok, what, detail = '') => {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}${detail === '' ? '' : ` (${detail})`}`)
  if (!ok) fails.push(what)
}

const measure = (page, host, main) =>
  page.evaluate(
    ([host, main]) => {
      const el = document.querySelector(host)
      const r = (e) => e.getBoundingClientRect().toJSON()
      return {
        host: r(el).height,
        main: r(el.querySelector(main)),
        panel: r(el.querySelector('.sub-panel')),
        input: r(el.querySelector(`${main} textarea`)),
        text: el.querySelector('.messages > *') && r(el.querySelector('.messages > *')),
        rail: el.querySelector('.messages') && el.querySelector('[class*=rail]') && r(el.querySelector('[class*=rail]')),
      }
    },
    [host, main],
  )

const chord = async (page, mods, key) => {
  for (const m of mods) await page.keyboard.down(m)
  await page.keyboard.press(key)
  for (const m of [...mods].reverse()) await page.keyboard.up(m)
}

async function run(scheme, width, height) {
  const { browser, page } = await open({ q: '?crew&team', width, height })
  const name = `${scheme} ${width}`
  page.on('pageerror', (e) => check(false, `${name}: no page error`, e.message))
  try {
    await page.emulateMediaFeatures([{ name: 'prefers-color-scheme', value: scheme }])
    await sleep(200)
    check((await page.evaluate(() => document.documentElement.classList.contains('light'))) === (scheme === 'light'), `${name}: the window is ${scheme}`)
    await captain(page)
    const hosts = [['the Captain', '.router-panel', '.router-main'], ['a mate', '.box.pane', '.box-main']]
    for (const [who, host, main] of hosts) {
      if (who === 'a mate') {
        await chord(page, ['Meta'], '1')
        await sleep(600)
      }
      if (!(await page.$(`${host} .sub-panel`))) await page.click(`${host} .side-btn`)
      await sleep(600)
      const at = `${name}, ${who}`
      for (const dock of ['side', 'bottom']) {
        if (dock === 'bottom') await page.click(`${host} [aria-label="Dock to the bottom"]`)
        await sleep(600)
        const m = await measure(page, host, main)
        if (dock === 'bottom') {
          check(Math.abs(m.main.bottom - m.panel.top) <= 2, `${at}: docked below, the conversation ends where the panel starts`, `${Math.round(m.main.bottom)} / ${Math.round(m.panel.top)}`)
          check(m.main.height > m.host * 0.5, `${at}: and keeps over half the height`, `${Math.round(m.main.height)} of ${Math.round(m.host)}`)
          check(m.input.bottom <= m.panel.top + 1 && m.input.top > m.panel.top - 140, `${at}: its input sits just above the panel`, `${Math.round(m.input.top)}-${Math.round(m.input.bottom)}`)
        } else if (!(await page.$(`${host}.panel-sheet`))) {
          check(m.main.right <= m.panel.left + 2, `${at}: docked beside, the two do not overlap`, `${Math.round(m.main.right)} / ${Math.round(m.panel.left)}`)
        }
        if (m.text && !(await page.$(`${host}.panel-sheet`))) {
          check(Math.abs(m.text.left - m.input.left) <= 1, `${at}: docked ${dock}, messages and input share an edge`, `${Math.round(m.text.left)} / ${Math.round(m.input.left)}`)
          if (m.rail) check(m.rail.right <= m.text.left + 1, `${at}: docked ${dock}, the rail stays clear of the text`, `${Math.round(m.rail.right)} / ${Math.round(m.text.left)}`)
        }
        await page.screenshot({ path: `${OUT}/${scheme}-${width}-${who === 'a mate' ? 'mate' : 'captain'}-${dock}.png` })
      }
      await page.click(`${host} [aria-label="Dock to the side"]`)
      await sleep(300)
      await chord(page, ['Alt', 'Meta'], 'KeyB')
      await sleep(300)
    }
  } finally {
    await browser.close()
  }
}

await Promise.all([run('light', 1700, 950), run('dark', 1700, 950), run('dark', 1000, 800)])
console.log(fails.length ? `\n${fails.length} FAILED` : '\nall claims hold')
process.exit(fails.length ? 1 : 0)
