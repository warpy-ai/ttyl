// Renders a landing page at 1440 and 390 wide, in dark and light, and prints its height and where the
// product window first shows. Fails on any page error.
//
//   node landing.js ../landing.html /tmp/landing '#win'     the prototype (adds ?shot=1)
//   node landing.js https://ttyl.sh /tmp/current '#demo'    the live site
//
// Set CHROME to a Chromium binary if Playwright has none installed.
const { chromium } = require('playwright-core');
const fs = require('fs');
const path = require('path');
const [target, out, sel] = process.argv.slice(2);
const url = /^https?:/.test(target) ? target : 'file://' + path.resolve(target) + '?shot=1';
(async () => {
  fs.mkdirSync(out, { recursive: true });
  const b = await chromium.launch({ executablePath: process.env.CHROME || undefined, headless: true });
  const errs = [];
  for (const [w, h, mobile] of [[1440, 900, false], [390, 844, true]]) for (const scheme of ['dark', 'light']) {
    const name = `${mobile ? 'mobile' : 'desktop'}-${scheme}`;
    // Full-page captures stay at 1x: Chromium tiles screenshots taller than 16384 device pixels.
    const p = await (await b.newContext({ viewport: { width: w, height: h }, colorScheme: scheme, isMobile: mobile, hasTouch: mobile })).newPage();
    p.on('pageerror', (e) => errs.push(`${name}: ${e.message}`));
    await p.goto(url, { waitUntil: 'networkidle' });
    await p.waitForTimeout(1500);
    const m = await p.evaluate((s) => {
      const e = s && document.querySelector(s), r = e && e.getBoundingClientRect();
      return { height: document.documentElement.scrollHeight, overflow: document.documentElement.scrollWidth - innerWidth, product: r ? Math.round(r.top + scrollY) : null };
    }, sel);
    if (m.overflow > 0) errs.push(`${name}: ${m.overflow}px of horizontal scroll`);
    await p.screenshot({ path: path.join(out, `${name}-fold.png`) });
    await p.screenshot({ path: path.join(out, `${name}-full.png`), fullPage: true });
    console.log(`${name}: ${m.height} px tall, product window at y=${m.product}`);
    await p.context().close();
  }
  await b.close();
  if (errs.length) { console.error(errs.join('\n')); process.exit(1); }
})();
