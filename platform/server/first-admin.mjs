// Initial provisioning only. The deployment carries a public verification key.
// The signing key is protected by Windows on the owner's PC, never sent here.
import { Buffer } from 'node:buffer';
import { createHash } from 'node:crypto';
import { json, readBody, problem } from '../cloud/http.mjs';
import { STAFF_HOST, STAFF_ROOM } from '../frontend/lib/policy.mjs';
import { SETTINGS } from '../frontend/public/core/config.mjs';
import { FLOWS } from '../frontend/public/core/flows.mjs';
import { createEngine } from '../frontend/public/core/engine.mjs';
import { need } from '../frontend/public/core/util.mjs';
import { hashPassword, startSession } from './app.mjs';

const retry = 'Open the private Admin launcher on the setup PC to start again.';
const closed = 'Setup is closed. Sign in with your work email instead.';
const windowSeconds = 15 * 60;
const publicKey = /^[a-zA-Z0-9_-]{87}$/;
const proof = /^(\d{10})\.([a-zA-Z0-9_-]{32})\.([a-zA-Z0-9_-]{86})$/;

async function verifyGrant(grant, key) {
  const match = typeof grant === 'string' && proof.exec(grant);
  need(match, retry, 403);
  const [, issued, nonce, signature] = match;
  const now = Math.floor(Date.now() / 1000);
  const expires = Number(issued) + windowSeconds;
  need(now >= Number(issued) - 30 && now < expires, retry, 403);
  const payload = `REUDE first Admin v1\n${STAFF_HOST}\n${STAFF_ROOM}\n${issued}.${nonce}`;
  const algorithm = { name: 'ECDSA', namedCurve: 'P-256' };
  const signer = await crypto.subtle.importKey('raw', Buffer.from(key, 'base64url'), algorithm, false, ['verify']);
  const ok = await crypto.subtle.verify(
    { name: 'ECDSA', hash: 'SHA-256' }, signer,
    Buffer.from(signature, 'base64url'), new TextEncoder().encode(payload),
  );
  need(ok, retry, 403);
  return expires;
}

export async function firstAdmin(request, store, key) {
  try {
    const url = new URL(request.url);
    if (url.origin !== STAFF_HOST) return json({ error: 'Workspace offline.' }, 403);
    if (request.method === 'GET' && url.pathname === '/api/state') {
      const ready = typeof key === 'string' && publicKey.test(key) && await store.read(t => t.pristine());
      need(ready, 'Setup is unavailable. Contact your deployment administrator.', 503);
      return json({
        storage: store.kind, demo: false, user: null, needsSetup: true,
        canImport: false, backups: false, privateSetup: true,
      });
    }
    if (url.pathname !== '/api/setup' || request.method !== 'POST' || url.search) {
      return json({ error: 'The workspace is not open yet.' }, 403);
    }
    need(typeof key === 'string' && publicKey.test(key), 'Setup is unavailable.', 503);
    need(/^application\/json(?:;|$)/i.test(request.headers.get('content-type') || ''), 'Send JSON.', 415);
    const ip = request.headers.get('x-office-ip') || 'unknown';
    const bucket = createHash('sha256').update('setup:' + ip).digest('hex');
    need(!store.rateLimited(bucket, 24, 60000), 'Wait one minute, then try again.', 429);
    const body = await readBody(request, 4096);
    let data;
    try {
      data = JSON.parse(body.toString());
    } catch {
      return json({ error: 'Unreadable setup request.' }, 400);
    }
    need(data && typeof data === 'object' && !Array.isArray(data), retry, 403);
    const expires = await verifyGrant(data.grant, key);
    need(await store.read(t => t.pristine()), closed, 409);
    if (data.intent === 'check') return json({ ready: true, expires });
    need(data.intent === 'create' && Object.keys(data).every(k =>
      ['intent', 'grant', 'name', 'email', 'password'].includes(k)), 'Unexpected setup fields.');
    const name = typeof data.name === 'string' ? data.name.trim() : '';
    const email = typeof data.email === 'string' ? data.email.trim().toLowerCase() : '';
    const password = data.password;
    need(name.length >= 1 && name.length <= 80 && !/[\u0000-\u001f\u007f]/.test(name), 'Enter your name.');
    need(email.length <= 120 && /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(email), 'Enter a valid work email.');
    need(typeof password === 'string' && [...password].length >= 15 && password.length <= 200 &&
      password.trim() && password.toLowerCase() !== email, 'Choose a password of 15 to 200 characters.');
    const hash = await hashPassword(password);
    const engine = createEngine(store);
    // Recheck under the same transaction as every write. Two tabs can race; only one wins.
    const session = await store.tx(async t => {
      need(t.pristine(), closed, 409);
      need(Date.now() < expires * 1000, retry, 403);
      const admin = {
        id: `U-${String(t.next('U')).padStart(3, '0')}`, name, email,
        role: 'Admin', title: 'Admin', active: true, setupOwner: true,
        managerId: null, skills: [], profileDone: false,
      };
      t.put('setting', SETTINGS);
      for (const flow of FLOWS) t.put('flow', flow);
      t.put('user', admin);
      t.setLogin(admin.id, hash, false);
      await engine.record(admin, 'setup', 'Created the first Admin of the new staff workspace', t);
      t.activateFresh(STAFF_ROOM);
      return startSession(t, admin.id);
    });
    return json({ ok: true }, 201, { 'Set-Cookie': session });
  } catch (error) {
    return problem(error);
  }
}
