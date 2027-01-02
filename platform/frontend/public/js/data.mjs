// Talks to the server. In the browser demo the same engine runs inside the page instead.
import { h } from './ui.mjs';
export const S = { me: null, d: {}, seq: -1, demo: false, state: null }; let local;
export const all = (type) => S.d[type] || [], one = (type, id) => all(type).find((x) => x.id === id), of = (type, projectId) => all(type).filter((x) => x.projectId === projectId);
export const who = (id) => (id === 'import' ? 'Imported' : id === 'system' ? 'Automation' : one('user', id)?.name || (id ? 'Former user' : '')), nameOf = (type, id) => one(type, id)?.name || '';
async function http(method, path, body, raw) { let r; try { r = await fetch(`/api/${path}`, { method, headers: body && !raw ? { 'Content-Type': 'application/json' } : {}, body: raw ? body : body ? JSON.stringify(body) : undefined }); } catch { throw new Error('The server cannot be reached. Check the connection and try again.'); } const j = await r.json().catch(() => ({ error: 'The server gave an unreadable answer.' })); if (!r.ok || j?.error) { const e = new Error(j?.error || 'The request failed.'); e.status = r.status; throw e; } return j; }
export const inPage = () => document.documentElement.hasAttribute('data-inpage');
// A private launch passes a short-lived signature in the fragment, not a query.
// Immediately remove it from the current history entry. Never persist it in web storage.
let invitation = '';
if (!inPage() && location.hash.startsWith('#first-admin=')) {
  invitation = location.hash.slice('#first-admin='.length, 200);
  history.replaceState(null, '', location.pathname);
}
window.addEventListener('pagehide', () => { invitation = ''; });
async function staffState() {
  const state = await http('GET', 'state');
  if (!state.needsSetup || !state.privateSetup) invitation = '';
  if (!invitation) return state;
  try {
    const reply = await http('POST', 'setup', { intent: 'check', grant: invitation });
    if (reply.ready && Number.isSafeInteger(reply.expires)) state.setupEnds = reply.expires * 1000;
  } catch (error) {
    invitation = '';
    if (error.status === 404 || error.status === 409) return http('GET', 'state');
    state.setupProblem = error.message;
  }
  return state;
}
async function createFirstAdmin({ name, email, password }) {
  if (!invitation) throw new Error('Reopen your private Admin launcher to continue.');
  const result = await http('POST', 'setup', { intent: 'create', grant: invitation, name, email, password });
  invitation = '';
  return result;
}
async function boot() { if (local) return local; const [{ createEngine }, { memoryStore }, { loadSample }] = await Promise.all([import('../core/engine.mjs'), import('../core/store-memory.mjs'), import('../core/sample.mjs')]); const KEY = 'reude-demo-31'; let saved = null; try { saved = JSON.parse(localStorage.getItem(KEY)); } catch { /* start fresh */ } const store = memoryStore(saved || undefined), engine = createEngine(store); if (!saved) await loadSample(store); const files = new Map(); local = { store, engine, files, uid: null, save: () => { try { localStorage.setItem(KEY, JSON.stringify(store.state)); } catch { /* storage full or off: keeps working until the tab closes */ } }, reset: () => { try { localStorage.removeItem(KEY); } catch { /* nothing stored */ } } }; local.save(); return local; }
const LU = async () => { const L = await boot(); return (await L.store.read((t) => t.all('user'))).find((u) => u.id === L.uid); };
export const api = {
  async state() { if (!inPage()) { S.state = await staffState(); } else { const L = await boot(), u = await LU(); S.state = { demo: true, needsSetup: false, user: u ? { id: u.id, role: u.role } : null, sample: (await L.store.read((t) => t.all('user'))).map((x) => ({ id: x.id, name: x.name, role: x.role })), storage: 'this browser', maxFile: 4e6 }; } S.demo = S.state.demo; return S.state; },
  async sync(force) { if (inPage()) { const L = await boot(), u = await LU(); if (!u) return false; if (!force && L.store.state.seq === S.seq) return false; S.seq = L.store.state.seq; S.d = await L.engine.snapshot(u); S.me = one('user', u.id); return true; } const current = S.me?.id;
    const r = await http('GET', `sync?seq=${force ? -1 : S.seq}&user=${encodeURIComponent(current || '')}`);
    if (current !== S.me?.id || r.same || (!force && r.seq < S.seq)) return false;
    if (!force && current && r.me !== current) {
      location.reload();
      return false;
    }
    S.seq = r.seq; S.d = r.data; S.me = one('user', r.me); return true; },
  async act(action, args) { let r; if (inPage()) { const L = await boot(); r = await L.engine.act(await LU(), action, args); if (r.newUser || r.resetUser) r.tempPassword = 'not used in the demo'; L.save(); } else r = await http('POST', 'act', { action, args });
    try {
      await api.sync();
    } catch {
      // The write already committed. Preserve the result, especially one-time passwords.
      const badge = document.getElementById('sync-health');
      if (badge) {
        badge.textContent = 'Saved · refresh pending';
        badge.hidden = false;
      }
    }
    return r; },
  async log(project, limit = 300) { if (inPage()) { const L = await boot(); return L.engine.log(await LU(), { projectId: project, limit }); } return http('GET', `log?limit=${limit}${project ? `&project=${encodeURIComponent(project)}` : ''}`); },
  async verify() { return inPage() ? (await boot()).engine.verifyLog() : http('GET', 'verify'); },
  async upload(file, kind, project) { if (!file) throw new Error('Choose a file first.'); if (file.size > S.state.maxFile) throw new Error(`Files can be up to ${Math.round(S.state.maxFile / 1e6)} MB.`); if (inPage()) { const L = await boot(), id = `F-${crypto.randomUUID()}`; L.files.set(id, URL.createObjectURL(file)); const r = await L.engine.act(await LU(), 'file.add', { id, name: file.name, mime: file.type, size: file.size, sha: '', projectId: project, kind }); L.save(); await api.sync(); return r.record; } const r = await http('PUT', `file?name=${encodeURIComponent(file.name)}&kind=${encodeURIComponent(kind)}${project ? `&project=${encodeURIComponent(project)}` : ''}`, file, true); await api.sync(); return r; },
  fileLink(f) { if (!f) return ''; if (inPage()) { const u = local?.files.get(f.id); return u ? `<a href="${h(u)}" target="_blank" rel="noopener">${h(f.name)}</a>` : `${h(f.name)} <span class="small mute">(kept only while the demo tab is open)</span>`; } return `<a href="/api/file/${h(f.id)}" target="_blank" rel="noopener">${h(f.name)}</a>`; },
  async demoLogin(id) { if (inPage()) (await boot()).uid = id; else await http('POST', 'demo-login', { id }); S.seq = -1; }, async reset() { (await boot()).reset(); location.reload(); },
  login: (b) => http('POST', 'login', b), setup: createFirstAdmin, expireSetup: () => { invitation = ''; }, password: (b) => http('POST', 'password', b), backup: () => http('POST', 'backup', {}),
  async logout() { if (inPage()) local.uid = null; else await http('POST', 'logout', {}); S.me = null; S.d = {}; S.seq = -1; },
  async track(key) { return inPage() ? (await boot()).engine.track(key) : http('GET', `track/${encodeURIComponent(key)}`); }, async trackTicket(key, b) { if (inPage()) { const L = await boot(), r = await L.engine.trackTicket(key, b); L.save(); return r; } return http('POST', `track/${encodeURIComponent(key)}`, b); },
};
