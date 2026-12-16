// appwrite/check-live.mjs - smoke test of a deployed REUDE Workforce site in a real browser. Changes nothing.
//   SITE=https://your-site.vercel.app node appwrite/check-live.mjs      (needs: npm i playwright-core, and Chrome)
// Staff deployments require sign-in. The explicit browser prototype instead shows an isolated
// sample order and never connects to shared data.
import { chromium } from 'playwright-core';
import { existsSync, mkdirSync } from 'node:fs';
const SITE = (process.env.SITE || '').replace(/\/+$/, '');
if (!SITE) { console.error('Set SITE to the deployed address.'); process.exit(1); }
const exe = process.env.CHROME_PATH || ['/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/usr/bin/chromium', '/usr/bin/chromium-browser', 'C:/Program Files/Google/Chrome/Application/chrome.exe'].find(existsSync);
if (!exe) { console.error('No Chrome found on this machine.'); process.exit(1); }
mkdirSync('live-shots', { recursive: true });
let bad = 0; const check = (ok, msg) => { console.log((ok ? '  PASS  ' : '  FAIL  ') + msg); if (!ok) bad++; };
const json = async (path, init) => { const r = await fetch(SITE + path, init); return { status: r.status, body: await r.json().catch(() => null) }; };

console.log('Server');
const config = await json('/api/config');
const prototype = config.body?.prototype === true;
if (prototype) {
  check(config.status === 200 && config.body.configured === false, 'browser-only prototype');
} else {
  check(config.status === 200 && config.body && config.body.staffRequired === true && !config.body.setupError, 'the site runs in staff mode with complete settings' + (config.body && config.body.setupError ? ' (' + config.body.setupError + ')' : ''));
  check((await json('/api/state')).status === 401, 'workspace API refuses anonymous requests');
  check((await json('/api/public?t=track&id=ORD-0001')).status === 404, 'a tracking page without an access link is refused');
  check((await json('/api/redu', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })).status === 401, 'AI assistant refuses anonymous requests');
}

console.log('Browser');
const browser = await chromium.launch({ executablePath: exe, args: ['--no-sandbox'] });
const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
const page = await ctx.newPage();
const errors = []; page.on('pageerror', (e) => errors.push(String(e)));
await page.goto(SITE + '/#/orders', { waitUntil: 'domcontentloaded' });
await page.waitForSelector('#entry:not(.hide), #app:not(.hide)', { timeout: 30000 }).catch(() => {});
await page.waitForTimeout(1500);
const text = await page.evaluate(() => document.body.innerText);
await page.screenshot({ path: 'live-shots/entry.png' });
if (prototype) {
  check(await page.locator('#prototypeNotice').isVisible(), 'prototype notice visible');
  check(text.includes('Sample Lab') && text.includes('ORD-0001'), 'sample order with no login');
  check(await page.locator('#actas').isEnabled(), 'role selector enabled');
  const requests = await page.evaluate(() => performance.getEntriesByType('resource').map((e) => new URL(e.name).pathname));
  check(!requests.some((p) => p.startsWith('/api/') && p !== '/api/config'), 'no connected services used');
} else {
  check(await page.locator('#staffLogin').isVisible(), 'sign-in screen is shown');
  check(!/Demo Mode/i.test(text), 'no "Demo Mode" box');
  check(!(await page.locator('#app').isVisible()), 'the workspace is not shown before sign-in');
}
await page.goto(SITE + '/shop', { waitUntil: 'domcontentloaded' });
await page.waitForTimeout(1500);
await page.screenshot({ path: 'live-shots/shop.png' });
check(/Track your order/.test(await page.evaluate(() => document.body.innerText)), 'public website opens');
check(!errors.length, 'no JavaScript errors' + (errors.length ? ': ' + errors.slice(0, 2).join(' | ') : ''));
await browser.close();
console.log(bad ? '\nLIVE SITE NOT CLEAN: ' + bad + ' check(s) failed.' : '\nLIVE SITE CLEAN.');
process.exit(bad ? 1 : 0);
