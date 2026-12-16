
// Exercises the workspace and public APIs with an in-memory Blob store and a fake Appwrite: no network, no secrets.
const test = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');
const fs = require('node:fs');
const path = require('node:path');
delete process.env.WORKFORCE_PROTOTYPE;
process.env.VERCEL = '1';
process.env.VERCEL_ENV = 'production';
process.env.VERCEL_PROJECT_PRODUCTION_URL = 'workforce.example.com';
process.env.VITE_APPWRITE_PROJECT_ID = 'project123';
process.env.APPWRITE_TEAM_ID = 'team1';
process.env.APPWRITE_ADMIN_USER_ID = 'admin-user';
process.env.BLOB_READ_WRITE_TOKEN = 'blob';
process.env.SITE_ORIGIN = 'https://workforce.example.com';
const root = path.join(__dirname, '..');
const seed = JSON.parse(fs.readFileSync(path.join(root, 'seed.json'), 'utf8'));
let stored = null;
let etag = null;
let writes = 0;
const blobStub = {
  async get(name, options) {
    if (name !== 'state.json') return null;
    if (!stored) return null;
    if (options.ifNoneMatch && options.ifNoneMatch === etag) return { statusCode: 304, blob: { etag } };
    return { statusCode: 200, blob: { etag }, stream: new Blob([JSON.stringify(stored)]).stream() };
  },
  async put(name, body, options) {
    if (name === 'state.json') {
      if (options.ifMatch && options.ifMatch !== etag) throw new Error('precondition failed');
      stored = JSON.parse(body);
      etag = 'v' + (++writes);
      return { etag };
    }
    return { etag: 'x', pathname: name };
  },
  BlobPreconditionFailedError: class extends Error {},
};
const originalLoad = Module._load;
Module._load = function (request, ...rest) {
  if (request === '@vercel/blob') return blobStub;
  return originalLoad.call(this, request, ...rest);
};
const lib = require(path.join(root, 'api', '_lib.js'));
lib.readState = async ({ ifNoneMatch } = {}) => {
  const r = await blobStub.get('state.json', { ifNoneMatch });
  if (!r) return { etag: null, state: null };
  if (r.statusCode === 304) return { etag: r.blob.etag, state: null, unchanged: true };
  return { etag: r.blob.etag, state: JSON.parse(await new Response(r.stream).text()) };
};
lib.writeState = async (state, ifMatch) => {
  try { return (await blobStub.put('state.json', JSON.stringify(state), { ifMatch })).etag; }
  catch (e) { throw new lib.Conflict(); }
};
lib.putBlob = async () => ({ pathname: 'x' });
lib.mutate = async (fn) => {
  const cur = await lib.readState();
  if (!cur.state) throw new lib.HttpError(404, 'No data has been saved yet.');
  const out = await fn(cur.state);
  await lib.writeState(cur.state, cur.etag);
  return out;
};
lib.getBlob = async () => null;
const accounts = { good: { $id: 'admin-user', status: true, email: 'admin@example.com', emailVerification: true }, member: { $id: 'u2', status: true, email: 'deepak@example.com', emailVerification: true } };
global.fetch = async (url, options) => {
  const token = options.headers['X-Appwrite-JWT'];
  const account = accounts[token];
  if (url.endsWith('/account')) return account ? Response.json(account) : new Response('{}', { status: 401 });
  if (url.endsWith('/teams/team1')) return account ? Response.json({ $id: 'team1' }) : new Response('{}', { status: 404 });
  throw new Error('unexpected ' + url);
};
function call(handler, { method = 'GET', query = {}, body, headers = {} } = {}) {
  return new Promise((resolve) => {
    const res = {
      headers: {},
      setHeader(k, v) { this.headers[k] = v; },
      status(code) { this.statusCode = code; return this; },
      json(obj) { this.end(JSON.stringify(obj)); },
      end(payload) { resolve({ status: this.statusCode, body: payload ? JSON.parse(payload) : null }); },
    };
    handler({ method, query, body, headers: { host: 'workforce.example.com', ...headers }, socket: {} }, res);
  });
}
test('staff workspace and public access links', async () => {
  const state = require(path.join(root, 'api', 'state'));
  const pub = require(path.join(root, 'api', 'public.js'));
  const notify = require(path.join(root, 'api', 'notify.js'));
  let r = await call(state);
  assert.equal(r.status, 401, 'anonymous blocked');
  r = await call(state, { headers: { authorization: 'Bearer bad' } });
  assert.equal(r.status, 401);
  r = await call(state, { headers: { authorization: 'Bearer good' } });
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.actor, { id: 'u-admin', name: 'Admin', role: 'Admin' });
  assert.equal(r.body.state, null);
  const workspace = { ...seed, orders: [], tasks: [], lines: [], users: seed.users.map((u) => ({ ...u })), components: [], vendors: [], products: [{ id: 'p', name: 'Stand', bom: [] }], wtasks: [], stock: {}, counters: {} };
  workspace.users.find((u) => u.id === 'u-deepak').email = 'deepak@example.com';
  r = await call(state, { method: 'PUT', headers: { authorization: 'Bearer good', origin: 'https://workforce.example.com' }, body: { etag: null, state: workspace } });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const saved = r.body.etag;
  r = await call(state, { method: 'PUT', headers: { authorization: 'Bearer good', origin: 'https://evil.example' }, body: { etag: saved, state: workspace } });
  assert.equal(r.status, 403);
  const engineer = await call(state, { headers: { authorization: 'Bearer member' } });
  assert.equal(engineer.status, 200);
  assert.equal(engineer.body.actor.role, 'Engineer');
  const tampered = JSON.parse(JSON.stringify(workspace));
  tampered.users[0].role = 'Admin';
  r = await call(state, { method: 'PUT', headers: { authorization: 'Bearer member', origin: 'https://workforce.example.com' }, body: { etag: saved, state: tampered } });
  assert.equal(r.status, 403, 'non admin cannot change users');
  const withOrder = JSON.parse(JSON.stringify(workspace));
  withOrder.orders.push({ id: 'ORD-0001', kind: 'order', customer: 'A', productId: 'p', qty: 1, stage: 1, status: 'Received', customerKey: 'ckey', driverKey: 'dkey', requiredDate: '2026-12-30', createdAt: '2026-12-16', stageTimes: {}, notifiedMilestone: 0, email: '', phone: '9876543210' });
  withOrder.wtasks.push({ id: 'WT-0001', orderId: 'ORD-0001', name: 'Weld', worker: 'Ravi', workerKey: 'wkey', status: 'Pending' });
  r = await call(state, { method: 'PUT', headers: { authorization: 'Bearer member', origin: 'https://workforce.example.com' }, body: { etag: saved, state: withOrder } });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  r = await call(state, { method: 'PUT', headers: { authorization: 'Bearer good', origin: 'https://workforce.example.com' }, body: { etag: saved, state: workspace } });
  assert.equal(r.status, 409, 'stale etag conflicts');
  assert.equal(r.body.state.orders.length, 1);
  r = await call(state, { method: 'PUT', headers: { authorization: 'Bearer good', origin: 'https://workforce.example.com' }, body: { etag: r.body.etag, state: workspace } });
  assert.equal(r.status, 400, 'cannot delete orders');
  r = await call(pub, { query: { t: 'track', id: 'ORD-0001' } });
  assert.equal(r.status, 404, 'tracking requires the key');
  r = await call(pub, { query: { t: 'track', id: 'ORD-0001' }, headers: { 'x-reude-access': 'ckey' } });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.order.customer, 'A');
  r = await call(pub, { query: { t: 'worker', id: 'ORD-0001', w: 'Ravi' }, headers: { 'x-reude-access': 'ckey' } });
  assert.equal(r.status, 404, 'customer key cannot open worker tasks');
  r = await call(pub, { query: { t: 'worker', id: 'ORD-0001', w: 'Ravi' }, headers: { 'x-reude-access': 'wkey' } });
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.workers, ['Ravi']);
  r = await call(pub, { method: 'POST', headers: { origin: 'https://workforce.example.com', 'x-reude-access': 'wkey' }, body: { a: 'task-start', id: 'ORD-0001', taskId: 'WT-0001', worker: 'Ravi' } });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.task.status, 'Working');
  r = await call(pub, { method: 'POST', headers: { origin: 'https://workforce.example.com', 'x-reude-access': 'ckey' }, body: { a: 'trip-gps', id: 'ORD-0001', lat: 1, lng: 2 } });
  assert.equal(r.status, 404, 'customer cannot post gps');
  r = await call(pub, { method: 'POST', headers: { origin: 'https://workforce.example.com', 'x-reude-access': 'dkey' }, body: { a: 'trip-delivered', id: 'ORD-0001' } });
  assert.equal(r.status, 409, 'delivered requires a started trip');
  r = await call(notify, { method: 'POST', headers: { origin: 'https://workforce.example.com', authorization: 'Bearer member' }, body: { orderId: 'ORD-0001' } });
  assert.equal(r.status, 403, 'engineer cannot resend email');
});

test('browser prototype disables connected services even when staff settings exist', async (t) => {
  const config = require('../api/config');
  const previous = process.env.WORKFORCE_PROTOTYPE;
  t.after(() => {
    if (previous === undefined) delete process.env.WORKFORCE_PROTOTYPE;
    else process.env.WORKFORCE_PROTOTYPE = previous;
  });
  process.env.WORKFORCE_PROTOTYPE = 'browser';
  const settings = await call(config);
  assert.deepEqual(settings.body, { prototype: true, configured: false, staffRequired: false });
  const before = writes;
  const serviceCalls = [
    ['state', 'GET'], ['state', 'GET', { seed: '1' }], ['state', 'PUT'],
    ['public', 'GET', { t: 'site' }], ['public', 'POST'], ['photo', 'GET'],
    ['notify', 'POST'], ['test', 'GET'], ['redu', 'GET'], ['invoice', 'GET'],
  ];
  for (const [name, method, query] of serviceCalls) {
    const result = await call(require('../api/' + name), {
      headers: { authorization: 'Bearer good' }, method, query, body: {},
    });
    assert.equal(result.status, 403, `${name} ${method} is off`);
  }
  assert.equal(writes, before);
  process.env.WORKFORCE_PROTOTYPE = 'false';
  assert.equal((await call(config)).body.staffRequired, true);
});

test('the imported baseline comes only from the administrator service', async () => {
  const state = require('../api/state');
  const query = { seed: '1' };
  assert.equal((await call(state, { query })).status, 401);
  assert.equal((await call(state, { query, headers: { authorization: 'Bearer member' } })).status, 403);
  const admin = await call(state, { query, headers: { authorization: 'Bearer good' } });
  assert.equal(admin.status, 200);
  assert.equal(admin.body.version, 1);
  assert.equal(admin.body.products.length, seed.products.length);
});

test('the sample starts with fictional data independent of the workbook', async () => {
  const source = fs.readFileSync(path.join(root, 'lib', 'prototype.js'));
  const { sample } = await import('data:text/javascript;base64,' + source.toString('base64'));
  const first = sample();
  const second = sample();
  assert.notEqual(first.prototypeId, second.prototypeId);
  assert.deepEqual(first.orders.map((o) => o.kind), ['historical']);
  assert.equal(first.users.find((u) => u.id === 'u-admin').role, 'Admin');
  assert.ok(first.products[0].bom.every((line) => first.components.some((c) => c.id === line.componentId)));
  assert.ok(first.users.every((u) => !u.email && !u.phone));
});
