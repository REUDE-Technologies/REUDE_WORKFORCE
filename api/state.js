// Shared workspace endpoint (GET: load, PUT: save with an ETag check). All callers are staff.
'use strict';
const L = require('./_lib.js');
const access = require('./_access.js');
const { processNotifications } = require('./_mail.js');
const MAX = 3.8 * 1024 * 1024;
const COLLECTIONS = ['orders', 'tasks', 'lines', 'users', 'components', 'vendors', 'products'];

async function backup(current) {
  try {
    const stamp = new Date().toISOString().slice(0, 16).replace(/[-:T]/g, '');
    const slot = stamp.slice(0, 10) + String(Math.floor(+stamp.slice(10, 12) / 20));
    await L.putBlob(`backup/state-${slot}.json`, JSON.stringify(current), 'application/json', { overwrite: false, suffix: false });
  } catch { /* A backup must never block a save. */ }
}

function validateShape(state) {
  if (!state || state.version !== 1 || !state.settings || typeof state.settings !== 'object' ||
      COLLECTIONS.some((key) => !Array.isArray(state[key]) || state[key].some((item) => !item || typeof item.id !== 'string'))) {
    throw new L.HttpError(400, 'This is not a REUDE workspace.');
  }
  const ids = new Set(state.orders.map((order) => order.id));
  if (ids.size !== state.orders.length) throw new L.HttpError(400, 'Duplicate order IDs cannot be saved.');
  if (!state.users.some((user) => user.id === 'u-admin' && user.role === 'Admin')) throw new L.HttpError(400, 'The main administrator account must remain an Admin.');
  if (JSON.stringify(state).length > MAX) throw new L.HttpError(413, 'Workspace is too large to save. Export a backup and archive old data.');
}

function validateAgainst(state, current, actor) {
  const ids = new Set(state.orders.map((order) => order.id));
  if (current) {
    const removed = current.orders.filter((order) => !ids.has(order.id));
    if (removed.length) throw new L.HttpError(400, `Refusing to save: it would delete ${removed.map((o) => o.id).join(', ')}. Reload and try again.`);
    if (actor && actor.role !== 'Admin') {
      const same = (key) => JSON.stringify(state[key] ?? null) === JSON.stringify(current[key] ?? null);
      if (!same('users') || !same('settings')) throw new L.HttpError(403, 'Only an administrator can change users or settings.');
    }
  }
}

module.exports = async (req, res) => {
  try {
    const account = await access.staff(req);
    if (req.method === 'GET') {
      const etag = req.query && req.query.etag ? String(req.query.etag) : undefined;
      if (req.query?.seed === '1') {
        // Never publish the team's imported workbook as a static asset.
        const actor = access.actorFor(account, (await L.readState()).state);
        if (actor && actor.role !== 'Admin') throw new L.HttpError(403, 'Only an administrator can initialise the workspace.');
        return L.send(res, 200, require('../seed.json'));
      }
      const current = await L.readState({ ifNoneMatch: etag });
      if (current.unchanged) return L.send(res, 200, { unchanged: true, etag: current.etag });
      const actor = access.actorFor(account, current.state);
      return L.send(res, 200, { etag: current.etag, state: current.state, actor });
    }
    if (req.method !== 'PUT') return L.send(res, 405, { error: 'Use GET or PUT' });
    if (!L.sameOrigin(req)) return L.send(res, 403, { error: 'Cross-origin requests are not allowed' });
    if (L.limited('state:' + L.ip(req), 90, 60000)) return L.send(res, 429, { error: 'Too many saves, slow down a little.' });
    const body = L.body(req);
    const current = await L.readState();
    const actor = access.actorFor(account, current.state);
    validateShape(body.state);
    if ((current.etag || null) !== (body.etag || null)) return L.send(res, 409, { conflict: true, etag: current.etag, state: current.state, actor });
    validateAgainst(body.state, current.state, actor);
    const state = body.state;
    await processNotifications(state);
    if (current.state) await backup(current.state);
    let etag;
    try {
      etag = await L.writeState(state, current.etag);
    } catch (error) {
      if (!(error instanceof L.Conflict)) throw error;
      const fresh = await L.readState();
      return L.send(res, 409, { conflict: true, etag: fresh.etag, state: fresh.state, actor });
    }
    const patch = {};
    const wpatch = {};
    for (const order of state.orders) {
      if (order.notifiedMilestone != null) patch[order.id] = { notifiedMilestone: order.notifiedMilestone, notifiedDispatch: order.notifiedDispatch, notifiedPaid: order.notifiedPaid, emailLog: order.emailLog || [], waLog: order.waLog || [] };
    }
    for (const task of state.wtasks || []) {
      if (task.notified != null) wpatch[task.id] = { notified: task.notified, notifyLog: task.notifyLog || [] };
    }
    return L.send(res, 200, { etag, patch, wpatch, actor });
  } catch (error) {
    if (!error.status) console.error('state', error && error.message);
    return L.send(res, error.status || 500, { error: error.status ? error.message : 'The shared database is not reachable right now.' });
  }
};
