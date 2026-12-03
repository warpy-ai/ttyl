const { chromium } = require('playwright-core'); const path = require('path');
const DIR = path.resolve(process.argv[2]), OUT = path.join(DIR, 'shots');
(async () => {
  const b = await chromium.launch({ executablePath: process.env.CHROME || undefined, headless: true });
  const p = await (await b.newContext({ viewport: { width: 1840, height: 1000 }, deviceScaleFactor: 2 })).newPage();
  const errs = []; p.on('pageerror', e => errs.push(e.message)); p.on('console', m => { if (m.type() === 'error') errs.push(m.text()); });
  await p.goto('file://' + DIR + '/ios.html');
  // The proto bar drives the page: click one button of each control and check the stage follows.
  const bar = [];
  for (const [set, want] of [['lang:pt', 'pt-BR'], ['dark:0', 'light'], ['theme:ember', 'Ember'], ['today:1', 'Today'], ['density:compact', null]]) {
    await p.click(`[data-set="${set}"]`);
    const on = await p.$eval(`[data-set="${set}"]`, (e) => e.classList.contains('on'));
    const ok = want ? await p.$eval('#stage', (s, w) => s.textContent.includes(w), want) : true;
    bar.push(`${set}:${on && ok ? 'ok' : 'FAIL'}`);
  }
  await p.evaluate(`S.lang='en'; S.dark=1; S.theme='default'; S.today=0; S.density='comfortable'; render()`);
  await p.addStyleTag({ content: '.proto{display:none!important}' });
  const T = async (code, name) => { await p.evaluate(`${code}; render()`); await p.waitForTimeout(900); await p.screenshot({ path: path.join(OUT, name + '.png'), fullPage: true }); console.log(name); };
  await T(`S.today=1; S.theme='default'; S.dark=1`, 'ios-today-vs-new-default-dark');
  await T(`S.today=0; S.theme='default'; S.dark=1`, 'ios-new-default-dark');
  await T(`S.dark=0`, 'ios-new-default-light');
  await T(`S.theme='ember'; S.dark=1`, 'ios-new-ember-dark');
  await T(`S.theme='moss'; S.dark=0`, 'ios-new-moss-light');
  await T(`S.theme='plum'; S.dark=1; S.density='compact'`, 'ios-new-plum-dark-compact');
  await T(`S.theme='graphite'; S.dark=1; S.density='comfortable'`, 'ios-new-graphite-dark');
  await T(`S.theme='default'; S.dark=1; S.lang='pt'`, 'ios-new-default-dark-pt');
  // One PNG per screen, so each phone can be read at full size.
  const each = async (code, suffix) => {
    await p.evaluate(`${code}; render()`); await p.waitForTimeout(900);
    for (const el of await p.$$('.phone')) { const k = await el.getAttribute('data-screen'); await el.screenshot({ path: path.join(OUT, `ios-screen-${k}${suffix}.png`) }); }
    console.log('ios-screen-*' + suffix);
  };
  await each(`S.today=0; S.theme='default'; S.dark=1; S.lang='en'`, '');
  await each(`S.lang='pt'`, '-pt');
  await each(`S.lang='en'; S.dark=0`, '-light');
  console.log('proto bar:', bar.join(' '));
  console.log('errors:', errs.length ? errs : 'none'); await b.close();
})();
