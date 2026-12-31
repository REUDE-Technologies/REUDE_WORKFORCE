// Optional browser check. Uses a fresh temporary browser context and a local SQLite
// object, never deployed credentials, an existing browser profile or a live endpoint.
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { resolve, sep, extname } from 'node:path';
import { readFile } from 'node:fs/promises';
import { chromium } from 'playwright-core';
import { sandbox, staff } from './runtime.mjs';
import { loadSample, driver } from './sample.mjs';
import { memoryStore } from './store-memory.mjs';
import { snapshot } from '../cloud/snapshot.mjs';
import { hashPassword } from '../server/app.mjs';
import { ROLE_NAMES, SETTINGS } from '../frontend/public/core/config.mjs';
import { today, addDays } from '../frontend/public/core/util.mjs';

const local = await sandbox();
const store = memoryStore();
const reason = 'Verified with accounts team';
const password = randomBytes(24).toString('base64url');
const errors = [];
const desktop = { width: 1440, height: 950 };
const mobile = { width: 390, height: 844 };
const assets = resolve('frontend/public');
const types = {
  '.html': 'text/html; charset=utf-8', '.mjs': 'text/javascript', '.js': 'text/javascript',
  '.css': 'text/css', '.png': 'image/png',
};
let browser;

async function prepare() {
  await store.tx(t => t.put('setting', SETTINGS));
  const team = await loadSample(store);
  const tasks = driver(store, team);
  const project = Object.values(store.state.recs.project).find(p => !p.confirmedAt && p.stage === 'onboard');
  await tasks.go('Manager', 'project.state', { id: project.id, reason, state: 'Cancelled' });
  const initial = store.state;
  const records = [];
  for (const [type, rows] of Object.entries(initial.recs)) {
    for (const [id, data] of Object.entries(rows)) records.push({ type, id, n: records.length + 1, data });
  }
  const hash = await hashPassword(password);
  const source = snapshot({
    records,
    counters: Object.entries({ ...initial.counters, _seq: initial.seq }).map(([k, n]) => ({ k, n })),
    activity: initial.logs.map(data => ({ seq: data.seq, project: data.projectId, data })),
    logins: Object.values(team).map(user => ({ user_id: user.id, hash, must_change: 0 })),
    blobs: [],
  });
  await local.use('receive');
  const receipt = await local.target('stage', JSON.stringify(source));
  await local.target('activate', receipt.snapshot);
  await local.use('site');
  return { team, project, ticket: Object.values(initial.recs.ticket)[0] };
}

async function routeLocal(route) {
  const request = route.request();
  const url = new URL(request.url());
  if (url.origin !== staff) return route.abort();
  if (url.pathname.startsWith('/api/')) {
    const response = await local.send(url, {
      method: request.method(), headers: await request.allHeaders(),
      body: request.postDataBuffer() || undefined,
    });
    return route.fulfill({
      status: response.status, headers: Object.fromEntries(response.headers),
      body: Buffer.from(await response.arrayBuffer()),
    });
  }
  const file = resolve(assets, '.' + (url.pathname === '/' ? '/index.html' : url.pathname));
  assert.ok(file.startsWith(assets + sep));
  return route.fulfill({ contentType: types[extname(file)], body: await readFile(file) });
}

async function signIn(staffMember) {
  const page = await browser.newPage({ viewport: desktop, serviceWorkers: 'block' });
  page.setDefaultTimeout(6000);
  await page.route('**/*', routeLocal);
  page.on('pageerror', error => errors.push(error.stack || error.message));
  page.on('console', message => {
    if (message.type() === 'error') errors.push(message.text().slice(0, 140));
  });
  await page.addInitScript(() => localStorage.setItem('reude-3d', 'off'));
  await page.goto(staff);
  await page.locator('#gf input[name=email]').fill(staffMember.email);
  await page.locator('#gf input[name=password]').fill(password);
  await page.locator('#gf button[type=submit]').click();
  await page.locator('#page h1').waitFor();
  assert.match(await page.locator('#page h1').first().innerText(), /Good/);
  assert.equal(await page.locator('#as').count(), 0);
  return page;
}

async function view(page, key, title) {
  await page.evaluate(hash => location.hash = hash, key);
  await page.locator('#page h1').filter({ hasText: title }).first().waitFor();
  assert.doesNotMatch(await page.locator('#page').innerText(), /could not be drawn/);
}
async function layout(page, name) {
  const excess = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
  assert.ok(excess <= 1, `${name}: horizontal page overflow of ${excess} px`);
}
async function submit(page) {
  await page.locator('#dlg .foot button.go').click();
  await page.waitForFunction(() => !document.querySelector('#dlg').open || !!document.querySelector('#dlg .err:not([hidden])'));
  if (await page.locator('#dlg .err').isVisible()) throw Error(await page.locator('#dlg .err').innerText());
}
const action = (page, name) => page.locator(`#page [data-do="${name}"]`).first();
const field = (page, name) => page.locator(`#dlg [name="${name}"]`);

try {
  const { team, project, ticket } = await prepare();
  browser = await chromium.launch({ headless: true,
    ...(process.env.REUDE_TEST_CHROME ? { executablePath: process.env.REUDE_TEST_CHROME } : { channel: 'chrome' }),
  });
  const retained = {};
  for (const role of ROLE_NAMES) {
    const page = await signIn(team[role]);
    await layout(page, `${role} desktop dashboard`);
    await page.setViewportSize(mobile);
    await layout(page, `${role} mobile dashboard`);
    await view(page, 'projects', role === 'IT Support' ? 'Page not found' : 'Projects');
    await layout(page, `${role} mobile projects`);
    await page.setViewportSize(desktop);
    if (['CEO', 'Finance', 'CPO'].includes(role)) retained[role] = page;
    else await page.close();
    console.log(`Sign-in and dashboard: ${role}`);
  }
  const { CEO, Finance, CPO } = retained;
  // Run the real browser timer against a controlled clock, never a production site.
  const sampleClock = await browser.newPage({ viewport: desktop, serviceWorkers: 'block' });
  let syncRequests = 0;
  await sampleClock.route('**/*', routeLocal);
  await sampleClock.addInitScript(() => localStorage.setItem('reude-3d', 'off'));
  await sampleClock.clock.install();
  sampleClock.on('request', request => {
    if (new URL(request.url()).pathname === '/api/sync') syncRequests++;
  });
  await sampleClock.goto(staff);
  await sampleClock.locator('#gf input[name=email]').fill(team.CEO.email);
  await sampleClock.locator('#gf input[name=password]').fill(password);
  await sampleClock.locator('#gf button[type=submit]').click();
  await sampleClock.locator('#page h1').first().waitFor();
  const baseline = syncRequests;
  const nextSync = () => sampleClock.waitForResponse(response =>
    new URL(response.url()).pathname === '/api/sync' && response.status() === 200);
  await sampleClock.clock.fastForward(45_000);
  assert.equal(syncRequests, baseline, 'No 20-second polling');
  await Promise.all([nextSync(), sampleClock.clock.fastForward(15_000)]);
  assert.equal(syncRequests, baseline + 1, 'One active refresh per minute');
  await sampleClock.clock.fastForward(6 * 60_000);
  assert.equal(syncRequests, baseline + 1, 'No requests at an idle desk');
  await Promise.all([nextSync(), sampleClock.keyboard.press('Shift')]);
  assert.equal(syncRequests, baseline + 2, 'One catch-up on activity');
  await sampleClock.close();
  console.log('PASS: one-minute refresh, idle pause and immediate catch-up');

  await action(CEO, 'enquiry').click();
  assert.equal(await field(CEO, 'requiredDate').getAttribute('placeholder'), 'dd/mm/yyyy');
  await CEO.locator('#dlg [data-x]').first().click();
  await view(CPO, 'payments', 'Page not found');
  await view(CPO, 'projects', 'Projects');
  await CPO.locator('#status').selectOption('closed');
  await action(CPO, 'archiveProject').click();
  await field(CPO, 'reason').fill(reason);
  await submit(CPO);
  await CPO.locator('#status').selectOption('archived');
  await CPO.locator(`#page a[href="#project-${project.id}"]`).click();
  await CPO.getByText(/Read-only since/).waitFor();
  await action(CPO, 'archiveProject').click();
  await field(CPO, 'reason').fill('Review archived project');
  await submit(CPO);
  await CPO.getByText(/This project is cancelled/).waitFor();
  await view(CPO, `ticket-${ticket.id}`, ticket.subject);
  await action(CPO, 'editTicket').click();
  await field(CPO, 'subject').fill('QA display issue');
  await field(CPO, 'severity').selectOption('Critical');
  await field(CPO, 'reason').fill(reason);
  await submit(CPO);
  await CPO.locator('h1').filter({ hasText: 'QA display issue' }).waitFor();
  await view(Finance, 'invoices', 'Invoices');
  await action(Finance, 'editBill').click();
  await field(Finance, 'number').fill('QA-BILL-32');
  await field(Finance, 'reason').fill(reason);
  await submit(Finance);
  await Finance.getByText('QA-BILL-32', { exact: true }).first().waitFor();
  const unpaid = Object.values(store.state.recs.receivable).find(r => !r.invoiceNo && !r.contractId && !r.cancelled && r.amount > 100);
  const source = store.state.recs.project[unpaid.projectId];
  await view(Finance, `project-${source.id}--commercial`, source.title);
  await Finance.locator(`[data-do=splitPayment][data-id="${unpaid.id}"]`).click();
  await field(Finance, 'label').fill('Extra instalment');
  await field(Finance, 'amount').fill('45.35');
  await field(Finance, 'reason').fill(reason);
  await submit(Finance);
  const added = Finance.locator('#page tbody tr').filter({ hasText: 'Extra instalment' }).first();
  await added.locator('[data-do=editPayment]').click();
  await field(Finance, 'amount').fill('55.75');
  await field(Finance, 'label').fill('Revised instalment');
  await field(Finance, 'reason').fill(reason);
  await submit(Finance);
  await Finance.locator('#page').getByText('Revised instalment', { exact: true }).waitFor();
  await view(Finance, 'payments', 'Customer payments');
  await Finance.setViewportSize(mobile);
  await layout(Finance, 'mobile payment history');
  await action(Finance, 'reverseReceipt').click();
  await field(Finance, 'reason').fill(reason);
  await submit(Finance);
  await Finance.getByText('Reversal pending').waitFor();
  // Exercise a change of route while the state request is still pending.
  await CEO.route('**/api/state', async route => {
    await new Promise(resolve => setTimeout(resolve, 150));
    await route.fallback();
  });
  await CEO.reload();
  await view(CEO, 'approvals', 'Approvals');
  await CEO.locator('#page tr').filter({ hasText: 'Reverse receipt' }).locator('[data-yes]').click();
  await submit(CEO);
  await Finance.reload();
  await Finance.locator('#page').getByText('Reversed', { exact: true }).waitFor();
  await Finance.locator('#page').getByText('Invoiced, not yet paid', { exact: true }).waitFor();
  await action(Finance, 'editPayment').click();
  const due = addDays(today(), 25).split('-').reverse().join('/');
  await field(Finance, 'due').fill(due);
  await field(Finance, 'reason').fill(reason);
  await submit(Finance);
  await layout(Finance, 'mobile revised payment');
  const review = await CEO.evaluate(async () => (await fetch('/api/verify')).json());
  assert.equal(review.ok, true);
  assert.deepEqual(errors, []);
  console.log('PASS: browser login, roles, mobile views, dates, archive/restore, ticket, bill, milestones, approved reversal, terms and audit chain.');
} finally {
  if (errors.length) console.warn(errors.slice(0, 4));
  if (browser) await browser.close();
  await local.close();
}
