// Shared canonical representation of the business tables, never sessions or rate limits.
import { Buffer } from 'node:buffer';
import { createHash } from 'node:crypto';
import { createEngine } from '../frontend/public/core/engine.mjs';
import { ROLES } from '../frontend/public/core/config.mjs';
import { need } from '../frontend/public/core/util.mjs';
import { MAX_FILE } from './sqlite.mjs';

export const MAX_IMPORT = 12_000_000;
export const digest = (bytes) => createHash('sha256').update(bytes).digest('hex');
const compare = (a, b) => (a === b ? 0 : a < b ? -1 : 1);

export function snapshot({ records, counters, logins, activity, blobs }) {
  // SQLite and PostgreSQL use different collations; order explicitly in JS.
  return {
    format: 'reude-office-v1',
    records: records
      .map(({ type, id, n, data }) => ({ type, id, n: Number(n), data }))
      .sort((a, b) => a.n - b.n),
    counters: counters.map(({ k, n }) => ({ k, n: Number(n) })).sort((a, b) => compare(a.k, b.k)),
    logins: logins
      .map(({ user_id, hash, must_change }) => ({ user_id, hash, must_change }))
      .sort((a, b) => compare(a.user_id, b.user_id)),
    activity: activity
      .map(({ seq, project, data }) => ({ seq: Number(seq), project, data }))
      .sort((a, b) => a.seq - b.seq),
    blobs: blobs
      .map(({ id, base64 }) => ({ id, base64: base64.replace(/\s/g, '') }))
      .sort((a, b) => compare(a.id, b.id)),
  };
}

export function summary(data) {
  return {
    records: data.records.length,
    counters: data.counters.length,
    logins: data.logins.length,
    events: data.activity.length,
    files: data.blobs.length,
    snapshot: digest(JSON.stringify(data)),
  };
}

export async function validate(data) {
  const check = (value) => need(value, 'Invalid or inconsistent office snapshot.', 422);
  check(data?.format === 'reude-office-v1');
  for (const key of ['records', 'counters', 'logins', 'activity', 'blobs'])
    check(Array.isArray(data[key]));
  check(JSON.stringify(data) === JSON.stringify(snapshot(data)));
  let sequence = 0;
  const ids = new Set();
  const users = new Map();
  const files = new Map();
  for (const { type, id, n, data: row } of data.records) {
    check(
      typeof type === 'string' && type.length && typeof id === 'string' && id.length && row.id === id,
    );
    check(Number.isSafeInteger(n) && n > sequence);
    sequence = n;
    const key = JSON.stringify([type, id]);
    check(!ids.has(key));
    ids.add(key);
    if (type === 'user') {
      check(Object.hasOwn(ROLES, row.role) && row.email);
      users.set(id, row);
    }
    if (type === 'file') files.set(id, row);
  }
  check(ids.has(JSON.stringify(['setting', 'company'])));
  check(data.records.some((row) => row.type === 'flow'));
  check(data.counters.some((row) => row.k === '_seq' && row.n >= sequence));
  for (const { k, n } of data.counters)
    check(typeof k === 'string' && Number.isSafeInteger(n) && n >= 0);
  const signedIn = new Set();
  let owner = false;
  for (const { user_id, hash, must_change } of data.logins) {
    const u = users.get(user_id);
    check(u && !signedIn.has(user_id) && [0, 1].includes(must_change));
    check(typeof hash === 'string' && /^[a-f0-9]{32}:[a-f0-9]{128}$/.test(hash));
    signedIn.add(user_id);
    if (u.active !== false && ['Admin', 'CEO'].includes(u.role)) owner = true;
  }
  check(owner && [...users.values()].every((u) => u.active === false || signedIn.has(u.id)));
  for (const { id, base64 } of data.blobs) {
    const bytes = Buffer.from(base64, 'base64');
    const file = files.get(id);
    check(file && file.size === bytes.length && bytes.length > 0 && bytes.length <= MAX_FILE);
    check(bytes.toString('base64') === base64 && digest(bytes) === file.sha);
    files.delete(id);
  }
  check(files.size === 0);
  const events = data.activity.map(({ seq, project, data: row }) => {
    check(seq === row.seq && project === (row.projectId ?? null));
    return row;
  });
  const verifier = createEngine({ read: (fn) => fn({ logs: () => events.slice().reverse() }) });
  check((await verifier.verifyLog()).ok);
  return summary(data);
}
