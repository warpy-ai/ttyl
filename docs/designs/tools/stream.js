const { chromium } = require('playwright-core'); const path = require('path');
const DIR = path.resolve(process.argv[2]), OUT = path.join(DIR, 'shots');
(async () => {
  const b = await chromium.launch({ executablePath: process.env.CHROME || undefined, headless: true });
  const p = await (await b.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 })).newPage();
  const errs = []; p.on('pageerror', e => errs.push(e.message));
  await p.goto('file://' + DIR + '/tabs.html'); await p.addStyleTag({ content: '.proto{display:none!important}' });
  // one wide pane: only eng in ttyl
  await p.evaluate(`S.col='column'; S.ps='line'; S.ws[0].mates=S.ws[0].mates.slice(0,1).concat(S.ws[0].mates.slice(1)); render()`);
  await p.waitForFunction(() => document.querySelectorAll('.md.live .w.on').length > 56, null, { timeout: 20000 });
  await p.waitForTimeout(120);
  await p.screenshot({ path: path.join(OUT, 'panes-stream-midway-2x2.png') }); console.log('2x2');
  const box = await p.locator('.pane[data-pane="eng"]').boundingBox();
  await p.waitForFunction(() => { const n = document.querySelectorAll('.md.live .w.on').length; return n > 30 && n < 44; }, null, { timeout: 20000, polling: 30 });
  await p.waitForTimeout(100);
  await p.screenshot({ path: path.join(OUT, 'panes-stream-closeup.png'), clip: box }); console.log('closeup');
  console.log('errors:', errs.length ? errs : 'none'); await b.close();
})();
