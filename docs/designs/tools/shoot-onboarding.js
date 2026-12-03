// Copy of shoot.js for the onboarding prototype only (tabs.html is another worker's).
const { chromium } = require('playwright-core');
const path = require('path');
const DIR = path.resolve(process.argv[2]), OUT = path.join(DIR, 'shots');
(async () => {
  const b = await chromium.launch({ executablePath: process.env.CHROME || undefined, headless: true });
  const ctx = await b.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 });
  const p = await ctx.newPage();
  const errs = []; p.on('pageerror', e => errs.push(e.message)); p.on('console', m => { if (m.type() === 'error') errs.push(m.text()); });
  const hideProto = () => p.addStyleTag({ content: '.proto{display:none!important}' });
  const snap = async (name, wait = 1400) => { await p.waitForTimeout(wait); await p.screenshot({ path: path.join(OUT, name + '.png') }); console.log(name); };

  await p.goto('file://' + DIR + '/index.html'); await p.evaluate(() => localStorage.clear()); await p.reload(); await hideProto();
  const ob = (code) => p.evaluate(code);
  const steps = ['welcome', 'look', 'agents', 'permissions', 'phone', 'apps', 'projects'];
  for (let i = 0; i < steps.length; i++) { await ob(`act('reset'); act('jump:${i}')`); await snap(`onboarding-${i + 1}-${steps[i]}-dark`); }
  await ob(`act('jump:1'); act('theme:ember'); act('set:scheme:light')`); await snap('onboarding-2-look-ember-light');
  await ob(`act('set:scheme:dark'); act('theme:moss'); act('set:density:compact')`); await snap('onboarding-2-look-moss-compact');
  await ob(`act('set:style:glass'); act('theme:plum'); act('set:density:comfortable')`); await snap('onboarding-2-look-plum-glass');
  await ob(`act('reset'); act('jump:2'); act('more')`); await snap('onboarding-3-agents-more');
  await ob(`act('reset'); act('jump:3'); act('model')`); await snap('onboarding-4-this-mac-model', 700);
  await ob(`act('jump:3'); act('manage')`); await snap('onboarding-4-permissions-manage');
  await ob(`act('grant:term')`); await snap('onboarding-4-permissions-system-alert');
  await ob(`act('alert-no')`); await snap('onboarding-4-permissions-refused');
  await ob(`act('open:term')`); await snap('onboarding-4-permissions-open-settings');
  await ob(`act('sys-toggle'); act('done-grant'); act('grant:notif')`); await snap('onboarding-4-permissions-settings-notif');
  await ob(`act('sys-toggle'); act('done-grant'); act('test')`); await snap('onboarding-4-permissions-test-sent', 600);
  await ob(`act('grant:screen')`); await snap('onboarding-4-permissions-settings-snap');
  await ob(`act('done-grant'); act('close-manage')`); await snap('onboarding-4-ready-after');
  // The import: scan (timed) -> ask -> import -> team -> done -> finish.
  await ob(`act('reset'); act('jump:6'); act('start')`); await snap('onboarding-7-projects-scan', 1300);
  await p.waitForTimeout(1500); await snap('onboarding-7-projects-sort', 400);
  await p.waitForTimeout(800); await snap('onboarding-7-projects-ask', 600);
  await ob(`act('answer:0')`); await snap('onboarding-7-projects-importing', 900);
  await p.waitForTimeout(1600); await snap('onboarding-7-projects-team', 400);
  await ob(`act('team:0')`); await snap('onboarding-7-projects-done');
  await ob(`act('finish')`); await snap('onboarding-8-finished');
  await ob(`act('reset'); act('jump:6'); act('phase:3'); act('answer:2')`); await snap('onboarding-7-projects-not-now');
  await ob(`act('reset'); act('set:scheme:light'); act('theme:ember'); act('phase:3')`); await snap('onboarding-7-projects-ask-light');
  console.log('errors:', errs.length ? errs : 'none');
  await b.close();
})();
