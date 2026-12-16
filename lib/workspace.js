// The shared workspace is authoritative. Only an explicit local demo uses the old browser cache.
import * as aw from '/lib/appwrite.js';
import * as demo from '/lib/prototype.js';

const byId = (id) => document.getElementById(id);
const clone = (value) => JSON.parse(JSON.stringify(value));
const equal = (left, right) => left === right || JSON.stringify(left) === JSON.stringify(right);
const record = (item) => item !== null && typeof item === 'object' && !Array.isArray(item);
const identity = (item) => record(item) ? item.id ?? item.serial : null;
let config;
let actor = null;
let sync;
export const signedIn = () => !!actor;
export const currentUser = () => actor;
export const isStaffSite = () => !!config?.staffRequired;

class EditConflict extends Error {}

// Reconcile only independent changes. A counter is not a record identifier: for example, two
// different new orders with the same number must never be merged into a single order.
export function merge(base, local, remote, path = 'workspace') {
  if (equal(local, remote) || equal(base, remote)) return local;
  if (equal(base, local)) return remote;
  if (path.startsWith('workspace.counters.') && Number.isInteger(local) && Number.isInteger(remote)) {
    return Math.max(local, remote);
  }
  if (record(base) && record(local) && record(remote)) {
    const result = {};
    for (const key of new Set([...Object.keys(remote), ...Object.keys(local)])) {
      const value = merge(base[key], local[key], remote[key], path + '.' + key);
      if (value !== undefined) Object.defineProperty(result, key, { value, enumerable: true, writable: true, configurable: true });
    }
    return result;
  }
  if (Array.isArray(base) && Array.isArray(local) && Array.isArray(remote)) {
    const lists = [base, local, remote];
    if (lists.every((rows) => rows.every((row) => identity(row) != null))) {
      const [old, left, right] = lists.map((rows) => new Map(rows.map((item) => [identity(item), item])));
      if ([old, left, right].every((map, i) => map.size === lists[i].length)) {
        const result = [];
        for (const id of new Set([...right.keys(), ...left.keys()])) {
          const value = merge(old.get(id), left.get(id), right.get(id), path + '.' + id);
          if (value !== undefined) result.push(value);
        }
        return result;
      }
    }
    // Append-only logs and read receipts can be unioned. Ordered checklists cannot.
    if (/\.(audit|readBy|log|events|emailLog|waLog|notifyLog)$/.test(path)) {
      const seen = new Set(remote.map((item) => JSON.stringify(item)));
      return remote.concat(local.filter((item) => !seen.has(JSON.stringify(item))));
    }
  }
  throw new EditConflict(`Conflicting edits at ${path}. Export your edits before reloading the shared version.`);
}

export function validateBackup(next, current) {
  const collections = ['orders', 'users', 'tasks', 'lines', 'components', 'vendors', 'products'];
  if (next?.version !== 1 || !record(next.settings) || !record(next.counters) || !record(next.stock) ||
      !Array.isArray(next.settings.workdays) || !next.settings.workdays.length ||
      !next.settings.workdays.every((day) => Number.isInteger(day) && day >= 0 && day <= 6) ||
      collections.some((key) => !Array.isArray(next[key]) || next[key].some((item) => !item?.id)) ||
      !next.users.some((user) => user.id === 'u-admin' && user.role === 'Admin') ||
      !next.products.length || next.products.some((product) => !Array.isArray(product.bom))) {
    throw new Error('This is not a complete REUDE workspace backup. No data changed.');
  }
  const ids = new Set(next.orders.map((order) => order.id));
  if (ids.size !== next.orders.length || current.orders.some((order) => !ids.has(order.id))) {
    throw new Error('This backup would duplicate or remove existing orders. No data changed.');
  }
}

const newKey = () => crypto.randomUUID().replaceAll('-', '');
export const workerId = (name) => String(name || '').trim().normalize('NFKC').toLowerCase();
export function prepareLinks(state) {
  for (const order of state.orders) {
    if (order.kind === 'historical' || order.cancelled) continue;
    order.customerKey ||= newKey();
    order.driverKey ||= newKey();
  }
  const workers = new Map();
  for (const task of state.wtasks || []) {
    const scope = JSON.stringify([task.orderId, workerId(task.worker)]);
    const key = workers.get(scope) || task.workerKey || newKey();
    task.workerKey = key;
    workers.set(scope, key);
  }
}

export function publicKey() {
  return new URLSearchParams(location.hash.slice(1)).get('access') || '';
}
export function shareUrl(page, id, state, worker) {
  const base = config?.siteOrigin || location.origin;
  const url = new URL('/' + page + '/' + encodeURIComponent(id), base);
  let key;
  if (worker && !config?.prototype) url.searchParams.set('w', worker);
  if (!state) key = publicKey();
  else if (page === 'task') {
    key = state.wtasks?.find((task) => task.orderId === id && workerId(task.worker) === workerId(worker))?.workerKey;
  } else {
    const order = state.orders.find((item) => item.id === id);
    key = page === 'driver' ? order?.driverKey : order?.customerKey;
  }
  if (key) {
    const fragment = new URLSearchParams({ access: key });
    if (worker && config?.prototype) fragment.set('w', worker);
    url.hash = fragment.toString();
  }
  return url.href;
}
export function openTracking(value) {
  const raw = value.trim();
  if (!raw) return;
  try {
    const url = new URL(raw, location.origin);
    if (url.origin === location.origin && /^\/track\/[\w-]+\/?$/.test(url.pathname)) {
      location.assign(url.href);
      return;
    }
  } catch { /* Try a plain ID in a local demo. */ }
  if (/^[a-z0-9-]{3,40}$/i.test(raw)) location.assign('/track/' + encodeURIComponent(raw.toUpperCase()));
  else throw new Error('Paste the tracking link you received from REUDE.');
}

async function stateRequest(method, etag, state) {
  const options = { method, signal: AbortSignal.timeout(method === 'PUT' ? 28000 : 12000) };
  if (state) {
    options.body = JSON.stringify({ etag, state });
    options.headers = { 'Content-Type': 'application/json' };
  }
  const query = method === 'GET' && etag ? '?etag=' + encodeURIComponent(etag) : '';
  const response = await aw.staffFetch('/api/state' + query, options);
  const data = await response.json().catch(() => null);
  if (response.status === 409 && data?.state && data?.conflict) return data;
  if (!response.ok || !data || data.error) {
    throw new aw.AppwriteException(data?.error || `Workspace unavailable (${response.status}).`, response.status);
  }
  if (method === 'GET' && !data.unchanged && !Object.hasOwn(data, 'state')) throw new Error('Incomplete workspace response.');
  if (method === 'PUT' && !data.etag) throw new Error('The save has not been confirmed.');
  return data;
}

function entryError(error) {
  const login = error.code === 401 && config?.staffRequired;
  byId('boot').classList.add('hide');
  byId('entry').classList.remove('hide');
  byId('entryMessage').textContent = login ? 'Sign in with your Workforce team account.' : error.message;
  byId('staffLogin').classList.toggle('hide', !login);
  byId('switchLogin').classList.toggle('hide', !config?.staffRequired || login || !!config?.setupError);
  byId('retryEntry').classList.toggle('hide', !!login);
  byId('retryEntry').onclick = () => location.reload();
  byId('switchLogin').onclick = logout;
  byId('staffLogin').onsubmit = async (event) => {
    event.preventDefault();
    const form = event.currentTarget;
    const button = form.querySelector('button');
    button.disabled = true;
    try {
      await aw.signIn(form.elements.email.value, form.elements.password.value);
      location.reload();
    } catch (failure) {
      byId('entryMessage').textContent = failure.code === 401 ? 'Check your email and password and try again.' : failure.message;
      form.elements.password.value = '';
      button.disabled = false;
    }
  };
}

async function logout() {
  if (sync?.dirty()) {
    await sync.run();
    if (sync.dirty()) return alert('Your edits are not synced. Retry or export a backup before signing out.');
  }
  try {
    await aw.signOut();
    location.reload();
  } catch {
    alert('Sign-out failed. Please check the connection and retry.');
  }
}

function status(message, warning = '', blocked = false) {
  const banner = byId('syncwarn');
  byId('saveState').textContent = message;
  banner.classList.toggle('hide', !warning);
  banner.replaceChildren(warning);
  if (!warning) return;
  function button(label, action) {
    const control = document.createElement('button');
    control.type = 'button';
    control.className = 'btn sm';
    control.textContent = label;
    control.onclick = action;
    banner.append(control);
  }
  if (!blocked) button('Retry', () => sync.run());
  if (sync?.dirty()) button('Export my edits', sync.exportBackup);
  if (blocked) button(config.prototype ? 'Reload example' : 'Reload shared version', sync.discard);
}

// Local copies are scoped to the signed-in person. A dirty journal survives reloads in this tab,
// and is reconciled against the actual last acknowledgement, not against an assumed fresh server.
export async function open({ read, replace, hydrate, seed, local, saveLocal, localAvailable, redraw, exportBackup, mirror }) {
  let initial;
  try {
    config = await aw.siteConfig();
    if (config.prototype) {
      sync = demo.openBrowser({ read, replace, hydrate, prepareLinks, merge, redraw, mirror, exportBackup, status });
      return true;
    }
    initial = await stateRequest('GET');
    actor = initial.actor || null;
    if (config.staffRequired && !actor) throw new Error('The server did not confirm a staff identity.');
  } catch (error) {
    entryError(error);
    return false;
  }
  const journalKey = 'reude-edits:' + (actor?.id || 'local');
  const cached = actor ? null : local();
  const restored = initial.state || cached || await seed();
  let etag = initial.etag || null;
  let base = initial.state ? clone(hydrate(initial.state)) : null;
  let blocked = false;
  let running = null;
  let timer;
  let persisted = true;
  let deferredRender = false;
  const dirty = () => !equal(read(), base);
  const snapshot = () => {
    if (!actor) saveLocal();
    try {
      if (dirty()) sessionStorage.setItem(journalKey, JSON.stringify({ base, state: read() }));
      else sessionStorage.removeItem(journalKey);
      persisted = true;
    } catch {
      persisted = false;
    }
    byId('memwarn').classList.toggle('hide', persisted && (actor || localAvailable()));
  };
  const schedule = (delay = 750) => {
    if (blocked) return;
    clearTimeout(timer);
    timer = setTimeout(run, delay);
  };
  const changed = () => {
    prepareLinks(read());
    snapshot();
    if (!blocked && dirty()) {
      byId('saveState').textContent = 'Changes pending';
      schedule();
    }
  };
  function drawWhenIdle() {
    if (document.querySelector('.overlay,.drawer-wrap,.inv-ov') || document.activeElement?.matches('input,select,textarea')) {
      deferredRender = true;
      return;
    }
    deferredRender = false;
    redraw();
  }
  function reconcile(remote) {
    const incoming = hydrate(remote.state);
    const edited = dirty() ? merge(base, read(), incoming) : incoming;
    base = clone(incoming);
    etag = remote.etag;
    replace(hydrate(clone(edited)));
    prepareLinks(read());
    snapshot();
    drawWhenIdle();
  }
  async function request() {
    if (blocked) return;
    try {
      if (!dirty()) {
        const fresh = await stateRequest('GET', etag);
        if (!fresh.unchanged) {
          if (!fresh.state) throw new EditConflict('The workspace is empty on the server. Reload to reconnect.');
          reconcile(fresh);
        }
      } else {
        byId('saveState').textContent = 'Saving…';
        const pending = clone(read());
        const result = await stateRequest('PUT', etag, pending);
        if (result.conflict) reconcile(result);
        else {
          etag = result.etag;
          base = pending;
          let updated = false;
          for (const [key, patch] of [['orders', result.patch], ['wtasks', result.wpatch]]) {
            if (!patch) continue;
            for (const state of [base, read()]) {
              for (const item of state[key] || []) {
                const fields = patch[item.id];
                if (!fields) continue;
                for (const [name, value] of Object.entries(fields)) {
                  if (!equal(item[name], value)) {
                    item[name] = value;
                    updated = true;
                  }
                }
              }
            }
          }
          snapshot();
          if (updated) drawWhenIdle();
        }
      }
      if (dirty()) {
        status('Changes pending');
        schedule(500);
      } else {
        status(config.staffRequired ? 'Workspace synced' : 'Local demo');
        mirror();
      }
    } catch (error) {
      blocked = error instanceof EditConflict || [400, 401, 403, 413, 422].includes(error.code);
      const message = dirty() ? 'Changes not synced' : 'Workspace unavailable';
      status(message, `${message}. ${error.message}`, blocked);
      if (!blocked) schedule(12000);
    }
  }
  function run() {
    if (!running) running = request().finally(() => { running = null; });
    return running;
  }
  function discard() {
    if (dirty() && !confirm('Discard unsynced edits in this tab and reload the shared version?')) return;
    try { sessionStorage.removeItem(journalKey); } catch { /* storage unavailable */ }
    blocked = true;
    base = read();
    location.reload();
  }
  sync = { dirty, run, changed, exportBackup, discard };
  replace(hydrate(restored));
  let journal;
  try { journal = JSON.parse(sessionStorage.getItem(journalKey)); } catch { persisted = false; }
  if (journal?.state) {
    try {
      const edits = base == null && journal.base == null ? journal.state : merge(journal.base, journal.state, base);
      replace(hydrate(clone(edits)));
    } catch (error) {
      replace(hydrate(journal.state));
      base = journal.base;
      blocked = true;
      status('Changes not synced', error.message, true);
    }
  }
  prepareLinks(read());
  if (actor) {
    byId('staffSignOut').classList.remove('hide');
    byId('staffSignOut').onclick = logout;
    document.querySelector('label[for=actas]').textContent = 'Signed in as';
  }
  if (!blocked) status(dirty() ? 'Changes pending' : actor ? 'Workspace synced' : 'Local demo');
  window.addEventListener('online', run);
  window.addEventListener('beforeunload', (event) => {
    if (dirty()) {
      event.preventDefault();
      event.returnValue = true;
    }
  });
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden || dirty()) run();
  });
  window.addEventListener('reude-refresh', run);
  setInterval(() => {
    if (document.hidden) return;
    if (deferredRender) drawWhenIdle();
    if (!blocked) run();
  }, 15000);
  changed();
  return true;
}

export function changed() { sync?.changed(); }
export function refresh() { return sync?.run(); }
export function pending() { return sync?.dirty() || false; }
