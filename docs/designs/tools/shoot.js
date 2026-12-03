const { chromium } = require('playwright-core');
const path = require('path');
const DIR = path.resolve(process.argv[2]), OUT = path.join(DIR, 'shots');
(async () => {
  const b = await chromium.launch({ executablePath: process.env.CHROME || undefined, headless: true });
  const ctx = await b.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 });
  const p = await ctx.newPage();
  const errs = []; p.on('pageerror', e => errs.push(e.message));
  const hideProto = () => p.addStyleTag({ content: '.proto{display:none!important}' });
  const snap = async (name, clip) => { await p.waitForTimeout(1400); await p.screenshot({ path: path.join(OUT, name + '.png'), clip }); console.log(name); };

  // Onboarding
  await p.goto('file://' + DIR + '/index.html'); await p.evaluate(() => localStorage.clear()); await p.reload(); await hideProto();
  const ob = (code) => p.evaluate(code);
  const steps = ['welcome', 'look', 'agents', 'permissions', 'phone', 'apps', 'projects'];
  for (let i = 0; i < steps.length; i++) { await ob(`act('reset'); act('jump:${i}')`); await snap(`onboarding-${i + 1}-${steps[i]}-dark`); }
  await ob(`act('jump:1'); act('theme:ember'); act('set:scheme:light')`); await snap('onboarding-2-look-ember-light');
  await ob(`act('set:scheme:dark'); act('theme:moss'); act('set:density:compact')`); await snap('onboarding-2-look-moss-compact');
  await ob(`act('set:style:glass'); act('theme:plum'); act('set:density:comfortable')`); await snap('onboarding-2-look-plum-glass');
  await ob(`act('reset'); act('jump:3'); act('manage')`); await snap('onboarding-4-permissions-manage');
  await ob(`act('grant:term')`); await snap('onboarding-4-permissions-system-alert');
  await ob(`act('alert-yes'); act('grant:screen')`); await snap('onboarding-4-permissions-settings-snap');
  await ob(`act('reset'); act('jump:6'); act('start')`); await p.waitForTimeout(3600); await snap('onboarding-7-projects-scout-asks');
  await ob(`act('answer:0')`); await snap('onboarding-7-projects-done');

  // Tabs + panes
  await p.goto('file://' + DIR + '/tabs.html'); await hideProto();
  const T = (code) => p.evaluate(`${code}; render()`);
  // R resets the window to its default: ttyl current, eng targeted, nothing open over the boxes.
  const R = `S.menu=null; S.panel=null; S.mode=null; S.details={}; S.tab={}; S.grey=0; S.few=0; S.active=1; S.focus=S.target='eng'; S.v='stack'; S.ps='outline'; S.theme='warm'`;
  const hover = async (sel) => { const bx = await p.locator(sel).boundingBox(); await p.mouse.move(bx.x + bx.width - 8, bx.y + bx.height / 2); };
  for (const [v, l] of [['stack', 'A-stack'], ['pips', 'B-pips'], ['focus', 'C-focus']]) {
    for (const [ps, pl] of [['outline', 'outline'], ['line', 'headerline']]) {
      await T(`${R}; S.v='${v}'; S.ps='${ps}'`); await snap(`tabs-${l}-panes-${pl}`);
    }
    await T(`S.v='${v}'`); await snap(`tabs-${l}-closeup`, { x: 0, y: 0, width: 900, height: 50 });
  }
  await T(`${R}; S.ps='line'; S.theme='cool'`); await snap('tabs-A-stack-cool');
  await T(`${R}; S.grey=1`); await snap('tabs-greyscale');
  await T(`${R}; S.few=1`); await snap('tabs-three-projects', { x: 0, y: 0, width: 760, height: 50 });
  await T(`${R}; S.active=2; S.focus=S.target='pages'`); await snap('tabs-workspace-site-error-guest');
  await T(`${R}; S.active=5; S.focus=S.target=null`); await snap('tabs-workspace-backlog-no-mates');
  await T(R);
  await hover('.tab[data-ws="1"]'); await snap('tabs-hover-card-ttyl', { x: 0, y: 0, width: 760, height: 420 });
  await hover('.tab[data-ws="2"]'); await snap('tabs-hover-card-site-guest', { x: 0, y: 0, width: 760, height: 260 });
  await hover('.tab[data-ws="5"]'); await snap('tabs-hover-card-backlog', { x: 300, y: 0, width: 700, height: 200 });
  await p.mouse.move(700, 880);
  await T(`${R}`); await snap('panes-input-bar-queue-strip');
  await T(`${R}; S.focus=S.target='code'`); await snap('panes-input-bar-ask-strip');
  await T(`${R}; S.focus=S.target='code'; S.details.code=1`); await snap('panes-approval-card-details', { x: 480, y: 40, width: 480, height: 740 });
  await T(`${R}; S.focus=S.target='docs'; S.panel='docs'`); await snap('panes-artifact-side-panel');
  await T(`S.pview='changes'`); await snap('panes-artifact-side-panel-changes', { x: 720, y: 40, width: 720, height: 600 });
  await T(`${R}; S.pview='preview'; S.menu='sess:code'`); await snap('panes-session-menu', { x: 480, y: 40, width: 520, height: 360 });
  await T(`${R}; S.menu='add:eng'`); await snap('panes-strip-plus-menu', { x: 0, y: 40, width: 760, height: 200 });
  await T(`${R}; S.tab.code='dev'`); await snap('panes-strip-terminal-tab');
  await T(`${R}; S.mode='focus'; S.modeId='eng'`); await snap('panes-focus-mode');
  await T(`${R}; answer('code', false)`); await snap('panes-after-deny', { x: 480, y: 700, width: 960, height: 200 });
  await p.setViewportSize({ width: 1000, height: 760 });
  await T(`${R}; S.menu='fold'`); await snap('tabs-narrow-fold-and-stacked-column');
  await p.setViewportSize({ width: 1440, height: 900 });
  console.log('errors:', errs.length ? errs : 'none');
  await b.close();
})();
