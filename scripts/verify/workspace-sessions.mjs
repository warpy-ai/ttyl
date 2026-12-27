// Workspace Settings → Sessions in the real app (warpy-ai/ttyl#1081): the
// fourth tab, its two groups, and the resume badges under them. One script,
// probe first, PNGs in both themes for the PR body.
//
//   scripts/demo.sh &
//   OUT=/tmp/... node scripts/verify/workspace-sessions.mjs
//
// Env: OUT (where the PNGs go, default $TMPDIR), PORT, HEADLESS=0 to watch.
// Exits non-zero on the first claim that does not hold.

import { mkdirSync } from 'node:fs'
import { open, probe, sleep } from './drive.mjs'

const OUT = process.env.OUT ?? `${process.env.TMPDIR ?? '/tmp'}/ttyl-workspace-sessions`
mkdirSync(OUT, { recursive: true })

const fails = []
const check = (ok, what, detail) => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${what}${detail === undefined ? '' : `  ${detail}`}`)
  if (!ok) fails.push(what)
}
const shot = async (page, name) => {
  const path = `${OUT}/${name}.png`
  await page.screenshot({ path })
  console.log(`      ${path}`)
}

/** The texts the tab put on the page, as one read. */
const read = (page) =>
  page.evaluate(() => {
    const texts = (sel) => [...document.querySelectorAll(sel)].map((n) => n.textContent.trim())
    return {
      tabs: texts('.set-ws-tabs [role="tab"]'),
      groups: texts('.import-group b'),
      notes: texts('.import-group small'),
      rows: [...document.querySelectorAll('.import-row')].map((r) => ({
        name: r.querySelector('b')?.textContent,
        meta: r.querySelector('.sub-line')?.textContent,
        state: r.querySelector('.state')?.textContent ?? null,
        ticked: r.classList.contains('on'),
      })),
      button: document.querySelector('.import-foot .btn')?.textContent.trim(),
      imported: [...document.querySelectorAll('.set-ws-imported-rows li')].map((li) => ({
        title: li.querySelector('b')?.textContent,
        badge: li.querySelector('.resume')?.textContent ?? null,
        native: !!li.querySelector('.resume.native'),
      })),
    }
  })

/** Click the tab whose label is `label`. */
async function tab(page, label) {
  const picked = await page.evaluate((want) => {
    const b = [...document.querySelectorAll('.set-ws-tabs [role="tab"]')].find((x) => x.textContent.trim() === want)
    b?.click()
    return !!b
  }, label)
  if (!picked) throw new Error(`no ${label} tab`)
  await sleep(900)
}

const theme = async (page, scheme) => {
  await page.evaluate((s) => {
    for (const k of ['ttyl.demo.appearance', 'ttyl.appearance']) localStorage.setItem(k, JSON.stringify({ scheme: s }))
  }, scheme)
  await page.reload({ waitUntil: 'networkidle2' })
  await page.waitForFunction(() => document.querySelector('#root')?.children.length > 0, { timeout: 60_000 })
  await sleep(1200)
}

const main = async () => {
  // Project 1 is the demo's `ttyl`, whose folders `?import=project` puts in
  // the scan: the checkout it covers, and `ios` under it that no project does.
  const { browser, page } = await open({ q: '?window=settings&tab=workspaces&import=project', width: 1280, height: 900 })
  try {
    // Probe before driving: the tab has to be on screen to be clicked.
    const tabs = await probe(page, ['.set-ws-tabs [role="tab"]'])
    const row = tabs['.set-ws-tabs [role="tab"]']
    console.log(JSON.stringify(row.nodes.map((n) => [n.text, n.onScreen]), null, 0))
    check(row.count === 4, 'the saved project has four tabs', row.count)
    check(
      row.nodes.at(-1)?.text === 'Sessions' && row.nodes.at(-1)?.onScreen,
      'Sessions is the fourth and on screen',
      row.nodes.at(-1)?.text,
    )

    // The demo opens dark; this shot is the light one, so say so rather than
    // trusting the default.
    await theme(page, 'light')
    await tab(page, 'Sessions')
    // The scan's ACP agents fold in after 4 s; wait them out so the list settles.
    await sleep(4500)
    const seen = await read(page)
    console.log(JSON.stringify(seen, null, 1))

    check(seen.groups[0] === 'In this project’s folders', 'its own folders head the list', seen.groups[0])
    check(seen.groups[1] === 'Folders around it that no project covers', 'then the folders around it', seen.groups[1])
    check(
      seen.rows.map((r) => r.name).join(',') === 'ttyl,ios',
      'the project’s own checkout, then ios under it — no other project’s folder',
      seen.rows.map((r) => r.name).join(','),
    )
    check(
      seen.rows[0]?.state === 'already in this project — ticking it brings in anything new',
      'a covered row says what ticking it does, not that it becomes a project',
      seen.rows[0]?.state,
    )
    check(/^Bring in \d+ folder/.test(seen.button ?? ''), 'the button brings folders in', seen.button)
    const badges = seen.imported.map((i) => i.badge)
    check(
      badges.includes('can carry on where it left off') && badges.some((b) => b?.startsWith('history only')),
      'what came in is marked resumable or history-only',
      badges.join(' | '),
    )
    check(seen.imported.some((i) => i.native), 'at least one row carries the native badge')
    await shot(page, 'sessions-tab-light')

    await theme(page, 'dark')
    await tab(page, 'Sessions')
    await sleep(4500)
    const dark = await read(page)
    check(dark.rows.length === seen.rows.length, 'the dark theme lists the same rows', dark.rows.length)
    check(dark.imported.length === seen.imported.length, 'and the same imported sessions', dark.imported.length)
    await shot(page, 'sessions-tab-dark')
  } finally {
    await browser.close()
  }
  console.log(fails.length ? `\n${fails.length} failed: ${fails.join(', ')}` : '\nall claims hold')
  process.exit(fails.length ? 1 : 0)
}

await main()
