// This public demo has no network client, account table, shared passwords or data binding.
// The workspace is created in memory and disposed when the page is closed or reloaded.
import { createEngine } from '../frontend/public/core/engine.mjs';
import { ROLE_NAMES, SETTINGS } from '../frontend/public/core/config.mjs';
import { h } from '../frontend/public/js/ui.mjs';
import { memoryStore } from '../tests/store-memory.mjs';
import { loadSample } from '../tests/sample.mjs';

export const S = { me:null, d:{}, seq:-1, demo:true, state:null };
export const inPage = () => true;
export const all = type => S.d[type] || [];
export const one = (type, id) => all(type).find(row => row.id === id);
export const of = (type, id) => all(type).filter(row => row.projectId === id);
export const nameOf = (type,id) => one(type,id)?.name || '';
export const who = id => {
  if (id === 'import') return 'Imported';
  if (id === 'system') return 'Automation';
  return nameOf('user',id) || (id ? 'Former user' : '');
};

let store, engine, selected, initialising;
const attachments = new Map();
async function prepare() {
  const practice = memoryStore();
  await practice.tx(t => t.put('setting', structuredClone(SETTINGS)));
  await loadSample(practice);
  engine = createEngine(practice);
  store = practice;
}
function actor() {
  const user = store?.state.recs.user?.[selected];
  if (!user || user.active === false) throw new Error('Select an active demo role.');
  return structuredClone(user);
}
function available() {
  return Object.values(store.state.recs.user).filter(user => user.active !== false)
    .map(({id, name, role}) => ({id, name, role}));
}
function noLiveAccounts() {
  throw new Error('There are no real staff accounts in this demo.');
}
export const api = {
  async state() {
    initialising ||= prepare();
    await initialising;
    const user = selected ? actor() : null;
    S.state = {
      demo:true, needsSetup:false, backups:false, canImport:false,
      user:user && {id:user.id, role:user.role}, sample:available(),
      storage:'this tab', maxFile:4000000
    };
    return S.state;
  },
  async demoLogin(id) {
    if (!available().some(person => person.id === id)) throw new Error('Choose a sample role.');
    selected = id;
    S.seq = -1;
  },
  async sync(force) {
    const user = actor();
    const sequence = store.state.seq;
    if (!force && S.seq === sequence) return false;
    const data = await engine.snapshot(user);
    if (selected !== user.id) return false;
    S.d = data;
    S.seq = sequence;
    S.me = one('user', user.id);
    S.state.sample = available();
    return true;
  },
  async act(action, args) {
    const result = await engine.act(actor(), action, args);
    await api.sync(true);
    return result;
  },
  async log(projectId, limit = 300) {
    return engine.log(actor(), {projectId, limit});
  },
  async verify() { return engine.verifyLog(); },
  async upload(file, kind, projectId) {
    if (!file || file.size > S.state.maxFile) throw new Error('Choose a sample file of up to 4 MB.');
    const id = 'F-' + crypto.randomUUID();
    const result = await api.act('file.add', {
      id,name:file.name,mime:file.type,size:file.size,sha:'',projectId,kind
    });
    attachments.set(id, URL.createObjectURL(file));
    return result.record;
  },
  fileLink(file) {
    if (!file) return '';
    const link = attachments.get(file.id);
    if (!link) return h(file.name);
    return `<a href="${h(link)}" download="${h(file.name)}">${h(file.name)}</a>`;
  },
  async track(key) { return engine.track(key); },
  async trackTicket(key, data) {
    const result = await engine.trackTicket(key, data);
    await api.sync(true);
    return result;
  },
  login:noLiveAccounts, password:noLiveAccounts, backup:noLiveAccounts, setup:noLiveAccounts
};

const form = document.querySelector('#guest');
const field = document.querySelector('#sampleID');
const role = document.querySelector('#startRole');
const submit = document.querySelector('#enter');
const message = document.querySelector('#issue');
const label = submit.querySelector('span');
const sampleId = 'REUDE-DEMO';
for (const name of ROLE_NAMES) {
  role.add(new Option(name, name));
}
role.value = 'CEO';
submit.disabled = false;

function leaveDemo() {
  history.replaceState(null, '', '/');
  location.reload();
}
api.logout = () => new Promise(() => leaveDemo());
api.reset = async () => {
  if (confirm('Discard your practice changes and return to the demo start page?')) {
    leaveDemo();
  }
};

window.addEventListener('pageshow', event => {
  if (event.persisted) leaveDemo();
});
form.addEventListener('submit', async (event) => {
  event.preventDefault();
  if (submit.disabled) return;
  if (field.value.trim().toUpperCase() !== sampleId) {
    message.textContent = 'This is the practice site. Enter REUDE-DEMO, not a staff email.';
    field.focus();
    field.select();
    return;
  }
  submit.disabled = true;
  message.textContent = '';
  label.textContent = 'Preparing sample projects…';
  try {
    await api.state();
    const first = S.state.sample.find(person => person.role === role.value);
    if (!first || !S.demo) throw new Error('Sample role unavailable');
    await api.demoLogin(first.id);
    history.replaceState(null, '', '/#home');
    await import('../frontend/public/js/app.mjs');
  } catch {
    message.textContent = 'The practice workspace could not open. Refresh and try again.';
    label.textContent = 'Open demo';
    submit.disabled = false;
  }
});
