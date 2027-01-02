// Hosted workspace: no public setup, demo sign-in or database-import routes.
import { Buffer } from 'node:buffer';
import { randomBytes, scrypt as derive, timingSafeEqual, createHash } from 'node:crypto';
import { promisify } from 'node:util';
import { extname } from 'node:path';
import { createEngine, canSeeFile } from '../frontend/public/core/engine.mjs';
import { clip, need, Refused } from '../frontend/public/core/util.mjs';
import { json, problem, readBody } from '../cloud/http.mjs';
import { MAX_FILE } from '../cloud/sqlite.mjs';
const scrypt = promisify(derive);
const UPLOADS = {
  pdf: 'application/pdf',
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
  csv: 'text/csv',
  txt: 'text/plain',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  step: 'application/octet-stream',
  stp: 'application/octet-stream',
  stl: 'application/octet-stream',
  zip: 'application/zip',
};
const hashOf = (t) => createHash('sha256').update(t).digest('hex'),
  WEEK = 7 * 864e5;
export async function hashPassword(p) {
  const salt = randomBytes(16);
  return `${salt.toString('hex')}:${(await scrypt(p, salt, 64)).toString('hex')}`;
}
async function checkPassword(p, stored) {
  const [s, h] = String(stored).split(':');
  const a = await scrypt(p, Buffer.from(s, 'hex'), 64);
  return timingSafeEqual(a, Buffer.from(h, 'hex'));
}
const goodPassword = (p) =>
  need(
    typeof p === 'string' && p.length >= 10 && p.length <= 200,
    'Use a password of at least 10 characters.',
  );

const cookie = (value, seconds) =>
  `__Host-reude=${value}; Path=/; HttpOnly; SameSite=Lax; Secure; Max-Age=${seconds}`;

// Send the cookie only after the enclosing transaction commits.
export function startSession(t, id) {
  const token = randomBytes(32).toString('base64url');
  t.addSession(hashOf(token), id, Date.now() + WEEK);
  return cookie(token, WEEK / 1000);
}

async function readJson(request) {
  need(/^application\/json(?:;|$)/i.test(request.headers.get('content-type') || ''), 'Send JSON.', 415);
  const body = await readBody(request, 2_000_000);
  try {
    const result = JSON.parse(body.toString() || '{}');
    if (!result || typeof result !== 'object' || Array.isArray(result)) throw new Error();
    return result;
  } catch {
    throw new Refused('The request could not be read.');
  }
}

export function createApp(store) {
  const engine = createEngine(store);
  let swept = 0;
  const limited = (key, max, ms) => store.rateLimited(hashOf(key), max, ms);
  const temp = () => randomBytes(15).toString('base64url');
  function whoami(request) {
    const raw = /(?:^|;\s*)__Host-reude=([\w-]+)/.exec(request.headers.get('cookie') || '')?.[1];
    if (!raw) return null;
    const key = hashOf(raw);
    const principal = store.getPrincipal(key);
    return principal && principal.active !== false ? { ...principal, _t: key } : null;
  }

  async function api(request) {
    const url = new URL(request.url);
    const path = url.pathname.slice(5);
    const post = request.method === 'POST';
    const ip = request.headers.get('x-office-ip') || 'unknown';
    if (path === 'state') {
      const user = whoami(request);
      return {
        demo: false,
        needsSetup: false,
        canImport: false,
        backups: false,
        user: user ? { id: user.id, role: user.role, mustChange: user.mustChange } : null,
        storage: store.kind,
        maxFile: MAX_FILE,
      };
    }
    if (path.startsWith('track/')) {
      need(!limited('t' + ip, 60, 6e4), 'Too many requests. Wait a minute.', 429);
      const key = path.slice(6);
      if (post) {
        need(!limited('tk' + ip, 5, 36e5), 'Too many tickets from here. Please call us.', 429);
        return engine.trackTicket(key, await readJson(request));
      }
      return engine.track(key);
    }
    if (path === 'login' && post) {
      const b = await readJson(request);
      const email = clip(b.email, 120).toLowerCase();
      const refused = 'That email and password do not match.';
      need(
        !limited('l' + ip, 20, 9e5) && !limited('e' + email, 8, 9e5),
        'Too many attempts. Wait 15 minutes.',
        429,
      );
      need(typeof b.password === 'string' && b.password.length <= 200, refused, 401);
      const find = async (t) =>
        (await t.all('user')).find((u) => u.email === email && u.active !== false);
      const user = await store.read(find);
      const login = user && store.login(user.id);
      const ok = await checkPassword(
        b.password,
        login?.hash || '00'.repeat(16) + ':' + '00'.repeat(64),
      );
      need(ok && login, refused, 401);
      const session = await store.tx(async (t) => {
        const current = await find(t);
        need(current && current.id === user.id && t.login(user.id)?.hash === login.hash, refused, 401);
        await engine.record(current, 'login', 'Signed in', t);
        return startSession(t, current.id);
      });
      return json({ ok: true }, 200, { 'Set-Cookie': session });
    }
    const me = whoami(request);
    need(me, 'Please sign in.', 401);
    if (path === 'logout' && post) {
      store.dropSession(me._t);
      return json({ ok: true }, 200, { 'Set-Cookie': cookie('', 0) });
    }
    if (path === 'password' && post) {
      need(!limited('p' + me.id, 8, 9e5), 'Too many attempts. Wait 15 minutes.', 429);
      const b = await readJson(request);
      const login = store.login(me.id);
      need(
        typeof b.old === 'string' && b.old.length <= 200 && (await checkPassword(b.old, login.hash)),
        'Your current password is not right.',
        403,
      );
      goodPassword(b.password);
      need(b.password !== b.old, 'Choose a different password.');
      const hash = await hashPassword(b.password);
      await store.tx(async (t) => {
        need(t.login(me.id)?.hash === login.hash && whoami(request), 'Sign in again.', 401);
        t.setLogin(me.id, hash, false);
        t.dropSessions(me.id, me._t);
        await engine.record(me, 'password', 'Changed their password', t);
      });
      return { ok: true };
    }
    need(!me.mustChange, 'Choose a new password first.', 403);
    if (path === 'sync') {
      if (Date.now() - swept > 36e5) {
        await engine.sweep();
        swept = Date.now();
      }
      const seq = await store.seq();
      if (url.searchParams.get('seq') === String(seq) && url.searchParams.get('user') === me.id) {
        return { same: true, seq };
      }
      return { seq, me: me.id, data: await engine.snapshot(me) };
    }
    if (path === 'act' && post) {
      const b = await readJson(request);
      need(typeof b.action === 'string' && b.action !== 'file.add', 'Unknown action.');
      const args = b.args || {};
      const credential =
        (b.action === 'user.save' && !args.id) || (b.action === 'user.state' && args.reset);
      const temporary = credential ? temp() : null;
      const hashed = temporary ? await hashPassword(temporary) : null;
      need(whoami(request)?.role === me.role, 'Sign in again.', 401);
      const result = await engine.act(me, b.action, args, async (t, change) => {
        const id = change.newUser || change.resetUser;
        if (id) await t.setLogin(id, hashed, true);
        if (change.resetUser || change.closedUser)
          await t.dropSessions(change.resetUser || change.closedUser);
      });
      if (result.newUser || result.resetUser) result.tempPassword = temporary;
      return result;
    }
    if (path === 'log')
      return engine.log(me, {
        projectId: url.searchParams.get('project') || null,
        limit: Number(url.searchParams.get('limit')) || 300,
      });
    if (path === 'verify') {
      need(['CEO', 'CTO', 'Admin', 'IT Support'].includes(me.role), 'Your role cannot do this.', 403);
      return engine.verifyLog();
    }

    if (path === 'export') {
      need(['CEO', 'Admin'].includes(me.role), 'Your role cannot do this.', 403);
      const types = [
        'setting',
        'user',
        'customer',
        'project',
        'proposal',
        'receivable',
        'approval',
        'design',
        'plan',
        'task',
        'product',
        'component',
        'reservation',
        'move',
        'vendor',
        'purchase',
        'invoice',
        'unit',
        'test',
        'ncr',
        'shipment',
        'flow',
        'contract',
        'visit',
        'ticket',
        'file',
      ];
      const out = await store.read((t) => ({
        ...t.readMany(types),
        activity: t.logs({ limit: 1e9 }).reverse(),
      }));
      await engine.record(me, 'export', 'Exported all records');
      return json(out, 200, { 'Content-Disposition': 'attachment; filename="reude-export.json"' });
    }
    if (path === 'file' && request.method === 'PUT') {
      const name = clip(url.searchParams.get('name'), 160).replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_');
      const ext = extname(name).slice(1).toLowerCase();
      const projectId = url.searchParams.get('project') || null;
      const kind = clip(url.searchParams.get('kind'), 40);
      need(
        Object.hasOwn(UPLOADS, ext),
        `That file type is not accepted. Use ${Object.keys(UPLOADS).join(', ')}.`,
      );
      if (projectId)
        need(
          (await engine.snapshot(me)).project.some((p) => p.id === projectId),
          'Project not found.',
          404,
        );
      const buf = await readBody(request, MAX_FILE);
      need(buf.length, 'The file is empty.');
      const id = `F-${randomBytes(9).toString('hex')}`;
      const metadata = {
        id,
        name,
        mime: UPLOADS[ext],
        size: buf.length,
        sha: hashOf(buf),
        projectId,
        kind,
      };
      need(whoami(request)?.role === me.role, 'Sign in again.', 401);
      return (await engine.act(me, 'file.add', metadata, (t) => t.blobPut(id, buf))).record;
    }
    if (path.startsWith('file/')) {
      const f = (await engine.snapshot(me)).file.find((x) => x.id === path.slice(5));
      need(f && canSeeFile(me, f), 'File not found.', 404);
      const buf = store.blobGet(f.id);
      need(buf, 'File not found.', 404);
      need(buf.length === f.size && hashOf(buf) === f.sha, 'The stored file failed verification.', 503);
      const show = /^(image\/|application\/pdf)/.test(f.mime);
      return new Response(buf, {
        headers: {
          'Content-Type': f.mime,
          'Content-Disposition': `${show ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(f.name)}`,
          'X-Content-Type-Options': 'nosniff',
          'Cache-Control': 'private, no-store',
          'Content-Security-Policy': "default-src 'none'; sandbox",
        },
      });
    }
    throw new Refused('Not found.', 404);
  }
  return async (request) => {
    try {
      const out = await api(request);
      return out instanceof Response ? out : json(out);
    } catch (error) {
      return problem(error);
    }
  };
}
