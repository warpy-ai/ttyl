// The first call of any browser verification: what is on the page, where, and
// what `user-select` it computed. Never write a driver before this prints.
//
//   scripts/demo.sh &
//   node scripts/verify/probe.mjs '.router-lines .router-text' '.inline-composer textarea'
//   Q='?crew&team' CAPTAIN=0 node scripts/verify/probe.mjs '.home-captain-text'

import { open, captain, probe } from './drive.mjs'

const selectors = process.argv.slice(2)
if (!selectors.length) {
  console.error('usage: node scripts/verify/probe.mjs <selector> [selector...]')
  process.exit(2)
}
const { browser, page } = await open()
if (process.env.CAPTAIN !== '0') await captain(page)
console.log(JSON.stringify({ q: process.env.Q ?? '?crew&team&seed=prose', ...(await probe(page, selectors)) }, null, 1))
await browser.close()
