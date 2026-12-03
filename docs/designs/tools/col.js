const { chromium } = require('playwright-core'); const path = require('path');
const DIR = path.resolve(process.argv[2]), OUT = path.join(DIR, 'shots');
(async () => {
  const b = await chromium.launch({ executablePath: process.env.CHROME || undefined, headless: true });
  const p = await (await b.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 })).newPage();
  const errs = []; p.on('pageerror', e => errs.push(e.message));
  await p.goto('file://' + DIR + '/tabs.html'); await p.addStyleTag({ content: '.proto{display:none!important}' });
  const T = async (code, name) => { await p.evaluate(`${code}; render()`); await p.waitForTimeout(1400); await p.screenshot({ path: path.join(OUT, name + '.png') }); console.log(name); };
  await T(`S.col='column'; S.ps='line'`, 'panes-text-centred-column');
  await T(`S.col='full'`, 'panes-text-full-width');
  await T(`S.col='column'; S.active=3; S.focus='levels'`, 'panes-text-centred-single-pane');
  console.log('errors:', errs.length ? errs : 'none'); await b.close();
})();
