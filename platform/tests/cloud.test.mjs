import test from 'node:test';
import assert from 'node:assert/strict';
import { fakeSource, owner, password, previousFile } from './fixtures.mjs';
import { sandbox, staff } from './runtime.mjs';
import { inventory, extract } from '../tools/source.mjs';
import { move } from '../tools/copy.mjs';
import { snapshot, validate } from '../cloud/snapshot.mjs';

const fixture = await fakeSource();
const local = await sandbox();
test.after(async () => {
  await local.close();
  await fixture.db.close();
});
const { db, read } = fixture;
const { client, target, send, api } = local;

test('read-only PostgreSQL snapshot covers records, all accounts, counters, history and file bytes', async () => {
  const counts = await inventory(read);
  assert.equal(counts.users, 1);
  assert.equal(counts.files, 1);
  const data = snapshot(await extract(read));
  const report = await validate(data);
  assert.equal(report.records, counts.records);
  assert.ok(!JSON.stringify(data).includes('not-portable'));
});

test('receiver refuses unsigned calls, damaged files, bad history and no remaining owner', async () => {
  await local.use('receive');
  assert.equal((await send(api + '/transfer/check')).status, 404);
  for (const change of [
    (data) => (data.blobs[0].base64 = 'AAAA'),
    (data) => (data.activity[0].data.text = 'unverified'),
    (data) => (data.logins = []),
  ]) {
    const data = snapshot(await extract(read));
    change(data);
    await assert.rejects(target('stage', JSON.stringify(data)), /422/);
    assert.equal((await target('check')).phase, 'empty');
  }
});

test('a failed write rolls back all records; a successful transfer never overwrites', async () => {
  const broken = snapshot(await extract(read));
  broken.counters.push({ ...broken.counters.at(-1) });
  await assert.rejects(target('stage', JSON.stringify(broken)), /500/);
  assert.equal((await target('check')).phase, 'empty');
  const receipt = await move(read, target, 'stage');
  assert.equal(receipt.logins, 1);
  assert.equal(receipt.events, 1);
  await assert.rejects(move(read, target, 'stage'), /not empty/);
  await assert.rejects(target('activate', 'wrong'), /409/);
  assert.equal((await target('check')).phase, 'staged');
});

test('staff cannot see staged data; source changes stop activation', async () => {
  await local.use('site');
  assert.equal((await client()('GET', '/api/state')).status, 503);
  await local.use('receive');
  await db.query("UPDATE reude.counters SET n=n+1 WHERE k='_seq'");
  await assert.rejects(move(read, target, 'activate'), /do not agree/);
  assert.equal((await target('check')).phase, 'staged');
  await db.query("UPDATE reude.counters SET n=n-1 WHERE k='_seq'");
  await move(read, target, 'activate');
  assert.equal((await move(read, target, 'verify')).files, 1);
  await assert.rejects(move(read, target, 'stage'), /not empty/);
});

for (const split of [true, false]) {
  const mode = split ? 'Vercel gateway + Cloudflare' : 'Cloudflare only';
  test(`${mode}: current login, private files and audit history survive restart`, async () => {
    await local.use(split ? 'worker' : 'site');
    if (split) assert.equal((await send(api + '/api/state')).status, 404);
    const user = client(split);
    const state = await user('GET', '/api/state');
    assert.equal(state.status, 200);
    assert.equal(state.data.storage, 'Cloudflare SQLite');
    assert.equal(state.data.needsSetup, false);
    assert.equal(state.data.demo, false);
    assert.equal((await user('POST', '/api/setup', {})).status, 404);
    assert.equal((await user('POST', '/api/import', {})).status, 404);
    assert.equal((await user('POST', '/api/demo-login', {})).status, 404);
    assert.equal((await user('GET', '/api/export')).status, 401);
    assert.equal(
      (await user('POST', '/api/login', {}, { origin: 'https://other.example.invalid' })).status,
      403,
    );
    assert.equal((await user.login(owner.email, 'incorrect')).status, 401);
    const signed = await user.login(owner.email, password);
    assert.equal(signed.status, 200);
    assert.match(signed.headers.get('set-cookie'), /^__Host-reude=.+; HttpOnly; SameSite=Lax; Secure;/);
    assert.equal((await user.sync()).data.me, owner.id);
    const prior = await user('GET', '/api/file/F-abc123');
    assert.ok(prior.data.equals(previousFile));
    assert.equal((await user('GET', '/api/verify')).data.ok, true);
    assert.equal((await user('POST', '/api/logout', {})).status, 200);
    assert.equal((await user.sync()).status, 401);
  });
}

test('Cloudflare and Vercel share one office; server rules protect all eleven roles', async () => {
  const admin = client();
  assert.equal((await admin.login(owner.email, password)).status, 200);
  const techEmail = 'tech@example.invalid';
  const roles = [
    'CTO',
    'CPO',
    'CMO',
    'Finance',
    'Manager',
    'Admin',
    'Project Lead',
    'IT Support',
    'Engineer',
    'Technician',
  ];
  const team = [];
  for (const [n, role] of roles.entries()) {
    const email = role === 'Technician' ? techEmail : `role${n}@example.invalid`;
    const created = await admin.act('user.save', { name: `QA ${role}`, role, email });
    assert.equal(created.status, 200, `creating ${role}`);
    assert.ok(created.data.tempPassword);
    team.push({ role, email, temp: created.data.tempPassword });
  }
  const staffCount = (await admin.sync()).data.data.user.length;
  assert.equal(staffCount, 11);
  const customer = await admin.act('customer.save', { name: 'QA Lab' });
  assert.equal(customer.status, 200);
  await local.use('worker');
  for (const member of team) {
    const c = client(true);
    const signed = await c.login(member.email, member.temp);
    assert.equal(signed.status, 200, `sign-in for ${member.role}`);
    assert.equal((await c.sync()).status, 403);
    assert.equal(
      (await c('POST', '/api/password', { old: member.temp, password: password + member.role })).status,
      200,
    );
    const result = await c.sync();
    assert.equal(result.status, 200);
    const { data, me } = result.data;
    assert.equal(data.user.find((u) => u.id === me).role, member.role);
    const maySee = ['Technician', 'IT Support'].includes(member.role) ? 0 : 1;
    assert.equal(data.customer.length, maySee);
    const exported = await c('GET', '/api/export');
    assert.equal(exported.status, member.role === 'Admin' ? 200 : 403);
    if (member.role === 'Technician') {
      assert.equal((await c('GET', '/api/file/F-abc123')).status, 404);
      assert.equal(
        (await c.act('user.save', { name: 'QA', email: 'other@example.invalid', role: 'Admin' }))
          .status,
        403,
      );
    }
    assert.equal((await c('POST', '/api/logout', {})).status, 200);
  }
  const restored = client(true);
  assert.equal((await restored.login(techEmail, password + 'Technician')).status, 200);
  assert.equal((await restored.sync()).status, 200);
});

test('concurrent creates agree, refused actions do not advance the sequence, unchanged refresh is small', async () => {
  const a = client(true);
  assert.equal((await a.login(owner.email, password)).status, 200);
  const attempts = await Promise.all(
    [1, 2, 3].map(() => a.act('customer.save', { name: 'Only One Lab' })),
  );
  assert.deepEqual(attempts.map((r) => r.status).sort(), [200, 409, 409]);
  const { seq, me } = (await a.sync()).data;
  assert.equal(
    (await a.act('project.create', { customerId: 'missing', productId: 'missing', qty: 1 })).status,
    404,
  );
  const unchanged = await a('GET', `/api/sync?seq=${seq}&user=${me}`);
  assert.deepEqual(unchanged.data, { seq, same: true });
  const checked = await a('GET', '/api/verify');
  assert.equal(checked.data.ok, true);
});

test('largest allowed upload persists across restarts without exposing another role’s invoice', async () => {
  const uploader = client(true);
  assert.equal((await uploader.login(owner.email, password)).status, 200);
  const url = '/api/file?name=fixture.pdf&kind=Vendor%20invoice';
  const bytes = Buffer.alloc(4_000_000, 53);
  bytes.write('%PDF-1.4 fictional');
  const uploaded = await uploader('PUT', url, bytes);
  assert.equal(uploaded.status, 200);
  assert.equal((await uploader('PUT', url, Buffer.alloc(4_000_001))).status, 413);
  await local.use('worker');
  const url2 = '/api/file/' + uploaded.data.id;
  const file = await uploader('GET', url2);
  assert.equal(file.status, 200);
  assert.ok(file.data.equals(bytes));
  const tech = client(true);
  assert.equal((await tech.login('tech@example.invalid', password + 'Technician')).status, 200);
  assert.equal((await tech('GET', url2)).status, 404);
  assert.equal((await uploader('GET', '/api/verify')).data.ok, true);
});
