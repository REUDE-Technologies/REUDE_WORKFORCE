// No connection to a real site. Independent temporary SQLite stores and signing keys.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, randomBytes, sign } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { resolve, extname, sep } from 'node:path';
import { Miniflare, convertV4MiniflareOptions } from 'miniflare';
import { build } from 'esbuild';
import { chromium } from 'playwright-core';
import { STAFF_HOST as origin, STAFF_ROOM as room } from '../frontend/lib/policy.mjs';
import { FLOWS } from '../frontend/public/core/flows.mjs';

const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
const { x, y } = publicKey.export({ format: 'jwk' });
const key = Buffer.concat([Buffer.of(4), Buffer.from(x,'base64url'), Buffer.from(y,'base64url')]).toString('base64url');
function invite(offset = 0, workspace = room) {
  const part = `${Math.floor(Date.now()/1000) + offset}.${randomBytes(24).toString('base64url')}`;
  const message = `REUDE first Admin v1\n${origin}\n${workspace}\n${part}`;
  const signature = sign('sha256', Buffer.from(message), { key: privateKey, dsaEncoding:'ieee-p1363' });
  return part + '.' + signature.toString('base64url');
}
function form() {
  return { intent:'create', grant:invite(), name:'Test Admin', email:'starter@example.invalid',
    password:randomBytes(24).toString('base64url') };
}
const script = (await build({
  stdin:{ resolveDir:process.cwd(), contents:`
    import site, { Workspace } from './cloud/site.mjs';
    import { office } from './cloud/http.mjs';
    export { Workspace };
    export default {
      fetch(request, env) {
        const u = new URL(request.url);
        if (u.pathname === '/old-release') {
          return office(env).fetch(new Request(u.origin + '/api/state'));
        }
        return site.fetch(request, env);
      }
    };` },
  write:false, bundle:true, target:'es2022', format:'esm', platform:'neutral',
  external:['node:*', 'cloudflare:workers'],
})).outputFiles[0].text;
async function fresh(t, verificationKey = key) {
  const dir = await mkdtemp(resolve('.reude-test-'));
  let mf;
  const start = async () => {
    if (mf) await mf.dispose();
    mf = new Miniflare(convertV4MiniflareOptions({
      name:'test-staff', modules:true, cf:false, script, host:'127.0.0.1',
      compatibilityDate:'2026-12-01', compatibilityFlags:['nodejs_compat'],
      durableObjects:{ OFFICE:{className:'Workspace', useSQLite:true} },
      resourcePersistencePath:dir,
      bindings:{ STAFF_ORIGIN:origin, FIRST_ADMIN_P256:verificationKey },
    }));
    await mf.ready;
  };
  t.after(async () => {
    if (mf) await mf.dispose();
    await rm(dir, { recursive:true, force:true, maxRetries:5, retryDelay:130 });
  });
  await start();
  async function request(path, data, auth = '', from = origin) {
    const headers = auth ? { cookie:auth } : {};
    if (data) Object.assign(headers,{ 'content-type':'application/json', origin:from, 'sec-fetch-site':'same-origin' });
    const r = await mf.dispatchFetch(origin + path, {
      method:data ? 'POST':'GET', headers, body:data ? JSON.stringify(data) : undefined,
    });
    const cookie = r.headers.get('set-cookie')?.split(';')[0];
    const body = await r.json().catch(() => null);
    return {status:r.status, cookie, body};
  }
  return { request, start, send:(url, opts) => mf.dispatchFetch(url,opts) };
}
test('pending office stays closed without a deployment key', async t => {
  const { request } = await fresh(t,'');
  assert.equal((await request('/api/state')).status,503);
  assert.equal((await request('/api/setup',form())).status,503);
});
test('only setup with valid, recent Windows authorization can create the first account', async t => {
  const { request, send } = await fresh(t);
  const status = await request('/api/state');
  assert.equal(status.status,200);
  assert.equal(status.body.privateSetup,true);
  assert.equal(status.body.user,null);
  assert.equal((await request('/old-release')).status,403);
  assert.equal((await send('https://old.example.invalid/api/state')).status,403);
  assert.equal((await request('/api/sync')).status,403);
  assert.equal((await request('/api/export')).status,403);
  assert.equal((await request('/api/login',{})).status,403);
  assert.equal((await request('/api/setup',form(),'', 'https://other.example.invalid')).status,403);
  for (const grant of ['', 'REUDE-DEMO', invite(-910), invite(90), invite(0,'other-room')]) {
    assert.equal((await request('/api/setup',{ ...form(), grant })).status,403);
  }
  assert.equal((await request('/api/setup',{ ...form(), role:'CEO' })).status,400);
  assert.equal((await request('/api/setup',{ ...form(), password:'too short' })).status,400);
  assert.equal((await request('/api/setup',{ ...form(), email:'no email' })).status,400);
  assert.equal((await request('/api/setup',{ ...form(), intent:'check' })).body.ready,true);
  assert.equal((await request('/api/state')).body.needsSetup,true);
});
test('simultaneous submissions create exactly one Admin; restart, login, CEO and audit work', async t => {
  const {request,start} = await fresh(t);
  const body = form();
  const competing = await Promise.all([request('/api/setup',body),request('/api/setup',body)]);
  assert.equal(competing.filter(r => r.status === 201).length,1);
  assert.ok(competing.some(r => [404,409].includes(r.status)));
  const { cookie } = competing.find(r => r.status === 201);
  assert.ok(cookie?.startsWith('__Host-reude='));
  const current = await request('/api/state',null,cookie);
  assert.equal(current.body.user.role,'Admin');
  assert.equal(current.body.user.mustChange,false);
  const saved = await request('/api/sync',null,cookie);
  assert.equal(saved.body.data.user.length,1);
  assert.equal(saved.body.data.user[0].setupOwner,true);
  assert.equal(saved.body.data.project.length,0);
  assert.equal(saved.body.data.flow.length,FLOWS.length);
  assert.equal(saved.body.data.setting.length,1);
  assert.ok(!JSON.stringify(saved.body).includes(body.password));
  assert.equal((await request('/api/setup',form())).status,404);
  assert.equal((await request('/api/logout',{},cookie)).status,200);
  await start();
  assert.equal((await request('/api/state')).body.needsSetup,false);
  assert.equal((await request('/api/setup',body)).status,404);
  assert.equal((await request('/old-release')).status,403);
  const signed = await request('/api/login',{email:body.email,password:body.password});
  assert.equal(signed.status,200);
  const other = await request('/api/act',{
    action:'user.save',args:{name:'Example CEO', email:'ceo@example.invalid', role:'CEO'},
  },signed.cookie);
  assert.equal(other.status,200);
  const team = await request('/api/sync',null,signed.cookie);
  assert.equal(new Set(team.body.data.user.map(u=>u.id)).size,2);
  assert.equal((await request('/api/verify',null,signed.cookie)).body.ok,true);
});

test('staff form is private, responsive, confirms passwords and lands on Admin profile', {
  skip: !process.env.REUDE_TEST_CHROME,
}, async t => {
  const { send, request } = await fresh(t);
  const browser = await chromium.launch({ headless:true, executablePath:process.env.REUDE_TEST_CHROME });
  t.after(() => browser.close());
  const assets = resolve('frontend/public');
  const types = { '.html':'text/html; charset=utf-8', '.mjs':'text/javascript', '.js':'text/javascript', '.css':'text/css', '.png':'image/png' };
  const errors = [];
  const page = await browser.newPage({viewport:{width:1376,height:828},serviceWorkers:'block'});
  page.on('pageerror',err=>errors.push(err.name + ': ' + err.message.slice(0, 90)));
  page.setDefaultTimeout(7000);
  await page.addInitScript(() => {
    if (location.protocol === 'https:') localStorage.setItem('reude-3d', 'off');
  });
  await page.route('**/*', async route => {
    const req = route.request();
    const url = new URL(req.url());
    if (url.origin !== origin) return route.abort();
    if (url.pathname.startsWith('/api/')) {
      const r = await send(url.href, { method:req.method(),headers:await req.allHeaders(),body:req.postDataBuffer() || undefined });
      return route.fulfill({status:r.status,headers:Object.fromEntries(r.headers),body:Buffer.from(await r.arrayBuffer())});
    }
    const file = resolve(assets, '.' + (url.pathname === '/' ? '/index.html' : url.pathname));
    assert.ok(file.startsWith(assets + sep));
    return route.fulfill({ contentType:types[extname(file)], body:await readFile(file) });
  });
  await page.goto(origin);
  await page.locator('.setup-wait').waitFor();
  assert.equal(await page.locator('input').count(),0);
  assert.equal(await page.locator('.practice-link a').getAttribute('href'),'https://reude-workforce-demo.pages.dev/');
  await page.goto('about:blank');
  await page.goto(origin + '/#first-admin=' + invite());
  await page.locator('#g-confirm').waitFor();
  assert.equal(page.url(),origin + '/');
  assert.equal(await page.evaluate(()=>[...Object.values(localStorage),...Object.values(sessionStorage)].some(v=>v.length>110)),false);
  await page.setViewportSize({width:375,height:750});
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
  const admin = form();
  await page.locator('#g-name').fill(admin.name);
  await page.locator('#g-email').fill(admin.email);
  await page.locator('#g-password').fill(admin.password);
  await page.locator('#g-confirm').fill(randomBytes(20).toString('base64url'));
  await page.locator('#gf button[type=submit]').click();
  await page.locator('#gf .err').filter({hasText:'match'}).waitFor();
  assert.equal((await request('/api/state')).body.needsSetup,true);
  await page.locator('#g-confirm').fill(admin.password);
  await page.locator('#gf button[type=submit]').click();
  await page.locator('#dlg[open]').filter({hasText:'Your details'}).waitFor();
  assert.equal((await request('/api/state')).body.needsSetup,false);
  assert.deepEqual(errors,[]);
});
