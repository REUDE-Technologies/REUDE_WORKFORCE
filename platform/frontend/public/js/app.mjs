// Starts the app, draws the frame, and routes on the address (#home, #projects, #project-P26-001--tasks ...).
import { S, api, all, one, of, inPage } from './data.mjs'; import { h, toast, btn, info, form, when, day, tag, lineChart } from './ui.mjs'; import { LIB, stageOf, flowOf } from '../core/flows.mjs'; import { ROLES, ROLE_NAMES, canRead, can } from '../core/config.mjs'; import { homePage, live, myQueue, layout, canDecide } from './home.mjs'; import { projectPage, trackHref } from './project.mjs'; import { PAGES, ticketPage, logTable } from './pages.mjs'; import { DO } from './actions.mjs';
const root = document.getElementById('root'), st = {}; let views = [], T3 = null, timer; const pref = { get: (k) => { try { return localStorage.getItem(k); } catch { return null; } }, set: (k, v) => { try { localStorage.setItem(k, v); } catch { /* private window */ } } };
if (pref.get('reude-3d') === 'off') document.documentElement.classList.add('off3d');
const logo = '<img src="assets/reude-logo.png" alt="REUDE Technologies" width="1000" height="364">';
const NAV = [['home', 'Home'], ['projects', 'Projects', 'project'], ['approvals', 'Approvals', 'approval', () => all('approval').filter(canDecide).length], ['tasks', 'Tasks', 'task'], ['', 'Customers and money'], ['customers', 'Customers', 'customer'], ['payments', 'Payments', 'receivable'], ['invoices', 'Invoices', 'invoice'], ['', 'What we deliver'], ['products', 'Offerings', 'product'], ['types', 'Project types'], ['', 'Buying and stock'], ['purchases', 'Purchasing', 'purchase'], ['stock', 'Stock', 'component'], ['vendors', 'Vendors', 'vendor'] , ['', 'After delivery and company'], ['support', 'Support', 'ticket', () => all('ticket').filter((t) => t.status !== 'Resolved').length], ['people', 'People'], ['rules', 'Company rules', null, null, ['CEO', 'CTO', 'CMO', 'Manager', 'Admin', 'Finance']], ['activity', 'Activity log', null, null, ['CEO', 'CTO', 'Admin', 'IT Support', 'Finance']]];
const navFor = () => NAV.filter(([k, , t, , roles]) => !k || ((!t || canRead(S.me, t)) && (!roles || roles.includes(S.me.role)))).filter((n, i, a) => n[0] || (a[i + 1] && a[i + 1][0]));
const loose = () => { views.forEach((v) => v?.free()); views = []; clearInterval(timer); };

async function load3d(el, make) { if (!el || document.documentElement.classList.contains('off3d')) return null; try { T3 ||= await import('./three3d.mjs'); } catch { el.classList.add('no3d'); return null; } if (!el.isConnected) return null; const v = T3.start(el, () => make(T3)); if (v) { views.push(v); el.querySelectorAll('[data-cam]').forEach((b) => { b.onclick = () => v.zoom(b.dataset.cam === 'in' ? 0.84 : 1.19); }); } return v; }

function frame(body) {
  const cur = location.hash.slice(1).split('-')[0] || 'home', unread = all('note').filter((n) => !n.readBy.includes(S.me.id)).length;
  return `${S.demo ? `<div class="demo"><span>Demo with made-up data. See it as</span><select id="as" aria-label="See it as">${S.state.sample.map((u) => `<option value="${u.id}" ${u.id === S.me.id ? 'selected' : ''}>${h(u.name.replace(' (sample)', ''))}</option>`).join('')}</select>${inPage() ? '<button class="link" data-do="resetDemo">Start over</button>' : ''}</div>` : ''}<div id="app"><aside id="side">${logo}<nav aria-label="Main">${navFor().map(([k, t, , n]) => { if (!k) return `<p>${t}</p>`; const c = n?.(); return `<a href="#${k}" class="${cur === k || (cur === 'project' && k === 'projects') || (cur === 'ticket' && k === 'support') ? 'on' : ''}">${t}${c ? `<b>${c}</b>` : ''}</a>`; }).join('')}</nav></aside><div id="main"><header id="top"><button class="btn" id="menu" data-do="menu" aria-label="Open menu">Menu</button><input type="search" id="jump" list="jumpl" placeholder="Go to a project, customer or ticket" aria-label="Go to" autocomplete="off"><datalist id="jumpl">${all('project').map((p) => `<option value="${h(`${p.id} ${p.title}`)}">`).join('')}${all('ticket').map((t) => `<option value="${h(`${t.id} ${t.subject}`)}">`).join('')}</datalist><div class="me">${!S.demo ? '<span id="sync-health" role="status" hidden></span>' : ''}<a class="btn bell" href="#alerts" title="${unread} unread alerts" aria-label="Alerts, ${unread} unread">Alerts${unread ? `<b>${unread > 99 ? '99+' : unread}</b>` : ''}</a><a class="btn" href="#profile"><span class="nm">${h(S.me.name.replace(' (sample)', ''))}</span><span class="ns">Me</span>${S.me.name.startsWith(S.me.role) ? '' : `<span class="mute small">${h(S.me.title || S.me.role)}</span>`}</a></div></header><main id="page">${body}</main></div></div>`;
}
function route() { const x = decodeURIComponent(location.hash.slice(1)) || 'home'; let m; if ((m = /^project-(.+?)(?:--(\w+))?$/.exec(x))) return ['project', m[1], m[2]]; if ((m = /^ticket-(.+)$/.exec(x))) return ['ticket', m[1]]; if ((m = /^track-(.+)$/.exec(x))) return ['track', m[1]]; return [x]; }
let lastKey = '';
export async function draw() {
  // A URL change can arrive before the first session request has returned.
  // begin() will draw the latest route as soon as the session and data are ready.
  if (!S.state || (S.state.user && !S.state.user.mustChange && !S.me)) return;
  draw.seq = S.seq; const [k, id, tab] = route(); if (k === 'track') return trackPage(id); if (!S.me) return gate(); loose(); const key = `${k}${id || ''}`; if (key !== lastKey) { delete st.q; delete st.more; delete st.unit; lastKey = key; } const y = scrollY, foc = document.activeElement?.id, pos = document.activeElement?.selectionStart;
  let body; try { body = k === 'project' ? projectPage(id, tab, st) : k === 'ticket' ? ticketPage(id) : k === 'home' ? homePage() : navFor().some((n) => n[0] === k) || ['alerts', 'profile'].includes(k) ? PAGES[k](st) : '<h1>Page not found</h1><p class="mute">Your role may not include it.</p>'; } catch (e) { console.error(e); body = `<h1>This page could not be drawn</h1><p class="mute">${h(e.message)}</p>`; }
  root.innerHTML = frame(body); document.title = `${root.querySelector('#page h1')?.textContent || 'REUDE'} · REUDE platform`; scrollTo(0, y); if (foc) { const f = document.getElementById(foc); f?.focus({ preventScroll: true }); if (f && pos != null && /search|text/.test(f.type)) try { f.setSelectionRange(pos, pos); } catch { /* not a text field */ } }
  const tb = root.querySelector('.tabs .on'); if (tb) tb.parentElement.scrollLeft = tb.offsetLeft - 90; const now = root.querySelector('.rail .now'); if (now) now.parentElement.scrollLeft = now.offsetLeft - 120; if (document.getElementById('log')) api.log(k === 'project' ? id : null).then((l) => { const e = document.getElementById('log'); if (e) e.innerHTML = logTable(l); }).catch((e) => { const x = document.getElementById('log'); if (x) x.innerHTML = `<p class="err">${h(e.message)}</p>`; });
  floor(); build(); replay(id); return undefined;
}
async function floor() { const el = document.getElementById('floor'); if (!el) return; const cap = document.getElementById('floorcap'), base = cap.textContent, ps = live().filter((p) => p.status !== 'On hold').map((p) => ({ id: p.id, i: LIB.findIndex((s) => s.key === p.stage), risk: p.atRisk, look: flowOf(p).look, pct: p.progress })); const v = await load3d(el, (t) => new t.FloorView(el, { stages: LIB, onOpen: (id) => { location.hash = `project-${id}`; }, onHover: (id) => { const p = id && one('project', id); cap.textContent = p ? `${p.title}: ${stageOf(p).name}, ${p.progress}%` : base; } })); if (!v) return; let was = {}; try { was = JSON.parse(pref.get('reude-floor') || '{}'); } catch { /* first time */ } v.set(ps, was); pref.set('reude-floor', JSON.stringify(Object.fromEntries(ps.map((p) => [p.id, p.i])))); }
let explode = 0, unitWas = {};
async function build() { const el = document.getElementById('buildv'); if (!el) return; const cap = document.getElementById('partcap'), done = +el.dataset.done, total = +el.dataset.total, key = el.querySelector('strong').textContent; const v = await load3d(el, (t) => new t.BuildView(el, { look: el.dataset.look, total, onPart: (p) => { v.set(done, total, p?.step ?? null); if (p) cap.textContent = `Step ${p.step + 1}: ${document.querySelector(`.steps [data-step="${p.step}"] span:nth-child(2)`)?.firstChild?.textContent || ''}`; document.querySelectorAll('.steps li').forEach((l) => { l.style.outline = p && +l.dataset.step === p.step ? '2px solid var(--blue)' : ''; }); } })); if (!v) return; if (unitWas[key] != null && unitWas[key] < done) v.doneBefore = unitWas[key]; else v.doneBefore = done; unitWas[key] = done; v.set(done, total); const r = document.getElementById('explode'); r.value = explode; v.setExplode(explode / 100); r.oninput = () => { explode = +r.value; v.setExplode(explode / 100); }; document.querySelectorAll('.steps li').forEach((l) => { l.onpointerenter = () => v.set(done, total, +l.dataset.step); l.onpointerleave = () => v.set(done, total); }); }
async function replay() {
  const el = document.getElementById('testv'); if (!el) return; const t = one('test', el.dataset.test), ti = Math.max(0, t.cols.findIndex((c) => /time|^t\b/i.test(c))), sig_ = t.cols.map((_, i) => i).filter((i) => i !== ti).slice(0, 7), tops = sig_.map((i) => Math.max(...t.rows.map((r) => Math.abs(r[i])), 1e-9)), sc = document.getElementById('scrub'), sig = document.getElementById('sig'), box = document.getElementById('sigc'), rd = document.getElementById('tread'), sub = document.getElementById('tsub'), play = document.querySelector('[data-do=play]'); let v = null;
  const at = () => { const r = t.rows[+sc.value], k = +sig.value; rd.textContent = `${t.cols[k]}: ${r[k].toLocaleString('en-IN')}`; sub.textContent = `${t.cols[ti]} ${r[ti]}`; v?.set(sig_.map((i, n) => Math.abs(r[i]) / tops[n]), sig_.indexOf(k)); const c = box.querySelector('.cur'); if (c) { const x0 = t.rows[0][ti], x1 = t.rows.at(-1)[ti], x = +c.dataset.l + (r[ti] - x0) / ((x1 - x0) || 1) * +c.dataset.w; c.setAttribute('x1', x); c.setAttribute('x2', x); } }, chart = () => { box.innerHTML = lineChart(t.rows, ti, +sig.value, { unit: t.cols[ti].replace(/time\s*/i, ''), at: t.rows[+sc.value][ti] }); at(); }; sc.value = Math.floor(t.rows.length * 0.7); chart(); sig.onchange = chart; sc.oninput = at;
  const stop = () => { clearInterval(timer); timer = 0; play.textContent = 'Play'; }; play.onclick = (e) => { e.stopPropagation(); if (timer) return stop(); if (+sc.value >= t.rows.length - 1) sc.value = 0; play.textContent = 'Pause'; timer = setInterval(() => { if (+sc.value >= t.rows.length - 1 || document.hidden) return stop(); sc.value = +sc.value + Math.max(1, Math.round(t.rows.length / 240)); at(); return undefined; }, 90); return undefined; }; v = await load3d(el, (x) => new x.SignalView(el, sig_.map((i) => t.cols[i]))); at();
}

function gate() {
  loose();
  const state = S.state;
  const first = state.needsSetup && !state.demo;
  const create = first && state.setupEnds > Date.now();
  const must = state.user?.mustChange;
  const title = create ? 'Create your Admin account' : first ? 'Staff access is not open yet' :
    must ? 'Choose your own password' : 'Sign in';
  const field = (name, label, type, attrs) => `<label class="f" for="g-${name}">${label}
    <input id="g-${name}" name="${name}" type="${type}" required ${attrs}></label>`;
  const email = field('email', 'Work email', 'email', 'maxlength="120" autocomplete="username" autocapitalize="none" spellcheck="false"');
  const hero = first
    ? '<strong>REUDE Workforce</strong><span>One workspace for your people, projects and payments.</span>'
    : '<strong>From first enquiry to long after delivery</strong><span>One place for hardware, software, subscriptions, maintenance contracts, services and internal projects.</span>';
  const waiting = `<section class="setup-wait">${logo}
    <div class="gate-tag">Staff workspace</div><h1>${title}</h1>
    <p class="mute">Your first Admin needs to finish setup. If you’re the owner, open <strong>REUDE Admin Setup</strong> on the setup PC.</p>
    ${state.setupProblem ? `<p class="err" role="alert">${h(state.setupProblem)}</p>` : ''}
    <button type="button" class="btn go" data-do="reload">Check again</button>
    <div class="practice-link"><strong>Just exploring?</strong>
      <span class="mute">Use sample ID <b>REUDE-DEMO</b>. No staff password needed.</span>
      <a href="https://reude-workforce-demo.pages.dev/" target="_blank" rel="noopener noreferrer">Open the separate demo ↗</a>
    </div>
  </section>`;
  const fields = create ? `
    <p class="mute">Use your own work email. This is the first login for the new office.</p>
    ${field('name', 'Your name', 'text', 'maxlength="80" autocomplete="name" pattern=".*\\S.*"')}
    ${email}
    ${field('password', 'New password · at least 15 characters', 'password', 'minlength="15" maxlength="200" autocomplete="new-password"')}
    ${field('confirm', 'Confirm password', 'password', 'minlength="15" maxlength="200" autocomplete="new-password"')}
    <label class="ck"><input type="checkbox" id="show-passwords"><span>Show passwords</span></label>` : must
    ? field('old', 'Temporary password', 'password', 'autocomplete="current-password"') +
      field('password', 'New password, 10 characters or more', 'password', 'minlength="10" maxlength="200" autocomplete="new-password"')
    : email + field('password', 'Password', 'password', 'maxlength="200" autocomplete="current-password"');
  const form = `<form id="gf" method="post" class="${create ? 'setup-form' : ''}">${logo}
    ${create ? '<div class="gate-tag">Private setup · Admin</div>' : ''}
    <h1>${title}</h1><div class="err" hidden role="alert"></div>
    ${fields}
    <button class="btn go" type="submit">${create ? 'Create Admin' : must ? 'Save password' : 'Sign in'}</button>
    ${create ? `<p class="small mute">Finish by <strong>${h(new Date(state.setupEnds).toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit' }))}</strong> on this device. To start again, reopen the private launcher. Setup closes after you save.</p>` :
      must ? '' : '<p class="small mute">Forgotten it? Ask IT Support or Admin for a new one.</p>'}
  </form>`;
  const samples = () => `<section>${logo}<h1>Choose who you are</h1><p class="mute">Each role has its own home page and permissions. This is a demo with made-up customers, prices and test data.</p><div class="who">${ROLE_NAMES.map((r) => {
    const u = state.sample.find((x) => x.role === r);
    return u ? `<button type="button" data-do="as" data-id="${h(u.id)}"><strong>${h(r)}</strong><small>${h(ROLES[r].blurb)}</small></button>` : '';
  }).join('')}</div></section>`;
  root.innerHTML = `<div class="gate"><div class="gate-intro"><div class="gate-copy">${hero}</div><div class="v3" id="gatev"></div></div>${state.demo ? samples() : first && !create ? waiting : form}</div>`;
  load3d(document.getElementById('gatev'), (t) => {
    const v = new t.BuildView(document.getElementById('gatev'), { look: 'blocks', total: 12, dark: true });
    v.set(8, 12);
    v.onsize = (w, hh) => { v.cam.fov = w / hh < 1 ? 58 : 44; };
    v.size();
    return v;
  });
  const g = document.getElementById('gf');
  if (!g) return;
  if (create) {
    const visibility = g.querySelector('#show-passwords');
    visibility.onchange = () => {
      for (const key of ['password', 'confirm']) g.elements[key].type = visibility.checked ? 'text' : 'password';
    };
    const expire = () => {
      if (!g.isConnected) return;
      g.reset();
      api.expireSetup();
      delete state.setupEnds;
      state.setupProblem = 'Your 15-minute setup window ended. Reopen the private launcher to continue.';
      gate();
    };
    timer = setTimeout(expire, Math.max(0, state.setupEnds - Date.now()));
    window.addEventListener('pagehide', () => { g.reset(); }, { once: true });
  }
  g.onsubmit = async e => {
    e.preventDefault();
    const button = g.querySelector('button[type=submit]');
    if (button.disabled) return;
    const entry = Object.fromEntries(new FormData(g));
    const message = g.querySelector('.err');
    button.disabled = true;
    message.hidden = true;
    try {
      if (create) {
        if (entry.password !== entry.confirm) {
          g.elements.confirm.focus();
          throw new Error('The two passwords don’t match. Type the same password twice.');
        }
        await api.setup(entry);
        g.reset();
        clearTimeout(timer);
        history.replaceState(null, '', '/');
      } else if (must) await api.password(entry);
      else await api.login(entry);
      await begin();
    } catch (error) {
      message.textContent = error.message;
      message.hidden = false;
      if (create && [403, 404, 409].includes(error.status)) {
        g.reset();
        api.expireSetup();
        await begin();
      }
    } finally {
      button.disabled = false;
    }
  };
}
async function trackPage(key) {
  loose(); let t; try { t = await api.track(key); } catch (e) { root.innerHTML = `<div class="track">${logo}<h1>${h(e.message)}</h1></div>`; return; } const show = t.stages.filter((s) => !['onboard', 'proposal', 'tasks', 'advance', 'balance', 'service', 'support'].includes(s.key)); document.title = `${t.id} · REUDE`;
  root.innerHTML = `<div class="track">${logo}<div><p class="mute">${h(t.id)}</p><h1>${h(t.product)}${t.qty > 1 ? ` × ${t.qty}` : ''}</h1></div><div class="figs"><div><b>${t.delivered ? (t.contract ? 'Live' : 'Delivered') : `${t.progress}%`}</b><span>${t.delivered ? `since ${day(t.delivered)}` : 'complete'}</span></div>${t.promised && !t.delivered ? `<div><b>${day(t.promised)}</b><span>planned delivery</span></div>` : ''}${t.shipment ? `<div><b>${h(t.shipment.carrier)}</b><span>${h(t.shipment.docket || (t.mode === 'ship' ? 'on its way' : ''))}</span></div>` : ''}</div><section class="blk"><div class="t"><h2>Progress</h2></div><ul class="list">${show.map((s) => { const d = t.stageAt?.[s.key], n = s.key === t.stage; return `<li><div><strong>${h(s.name)}</strong><span class="small mute">${d ? when(d) : ''}</span></div>${d ? tag('Done') : n ? tag('Now', 'warn') : ''}</li>`; }).join('')}</ul></section>${t.contract ? `<section class="blk"><div class="t"><h2>Contract</h2></div><p>${day(t.contract.start)} to ${day(t.contract.end)} ${tag(t.contract.status)}</p><ul class="list">${t.contract.visits.map((v) => `<li><div>${h(v.title)}, ${day(v.date)}</div>${tag(v.status)}</li>`).join('')}</ul></section>` : ''}${t.delivered ? `<section class="blk"><div class="t"><h2>Support</h2>${btn('Report a problem', 'trackTicket', { key }, 's go')}</div>${t.units.map((u) => `<p>${h(u.id)}${u.certificate ? `, certificate ${h(u.certificate)}` : ''}${u.warrantyTill ? `, warranty until ${day(u.warrantyTill)}` : ''}</p>`).join('')}<div style="margin-top:12px">${t.tickets.map((k) => `<div class="msg"><strong>${h(k.subject)}</strong> ${tag(k.status)}<small>${h(k.id)}, ${when(k.at)}</small>${k.messages.map((m) => `<p style="margin-top:6px"><strong>${h(m.from)}:</strong> ${h(m.text)}</p>`).join('')}</div>`).join('')}</div></section>` : ''}${S.me ? '<p><a href="#home">Back to the platform</a></p>' : ''}</div>`;
}
Object.assign(DO, {
  reload: () => location.reload(), menu: () => document.getElementById('side').classList.toggle('open'), tab: ({ tab }) => { const [, id] = route(); location.hash = `project-${id}--${tab}`; }, unit: ({ id }) => { st.unit = id; draw(); }, more: () => { st.more = true; draw(); }, as: async ({ id }) => { await api.demoLogin(id); location.hash = 'home'; await begin(); }, resetDemo: () => api.reset(), logout: async () => { await api.logout(); location.hash = 'home'; await begin(); }, readAll: async () => { await api.act('note.read', { all: true }); draw(); },
  toggle3d: () => { const off = document.documentElement.classList.toggle('off3d'); pref.set('reude-3d', off ? 'off' : 'on'); draw(); }, copyTrack: async ({ id }) => { const p = one('project', id), u = new URL(trackHref(p), location.href).href; try { await navigator.clipboard.writeText(u); toast('Link copied. Anyone with it can see this order’s progress.'); } catch { info('Customer link', `<p style="user-select:all;overflow-wrap:anywhere">${h(u)}</p>`); } },
  arrange: () => { const l = layout(); const d = info('Arrange your home page', `<p class="mute">Tick what you want to see. Use the arrows to change the order.</p><ul class="list" id="arr">${l.map((b) => `<li data-k="${b.k}"><label class="ck" style="flex:1"><input type="checkbox" ${b.on ? 'checked' : ''}><span>${h(b.title)}</span></label><button type="button" class="btn s" data-mv="-1" aria-label="Move ${h(b.title)} up">↑</button><button type="button" class="btn s" data-mv="1" aria-label="Move ${h(b.title)} down">↓</button></li>`).join('')}</ul>`); const ul = d.querySelector('#arr'); ul.onclick = (e) => { const b = e.target.closest('[data-mv]'); if (!b) return; const x = b.closest('li'); if (b.dataset.mv < 0) x.previousElementSibling?.before(x); else x.nextElementSibling?.after(x); b.focus(); }; const go = d.querySelector('.btn.go'); go.textContent = 'Save'; go.onclick = async (e) => { e.preventDefault(); const it = [...ul.children]; await api.act('home.save', { first: it.map((x) => x.dataset.k), hide: it.filter((x) => !x.querySelector('input').checked).map((x) => x.dataset.k) }); d.close(); draw(); }; },
  trackTicket: ({ key }) => form({ title: 'Report a problem', fields: [{ k: 'name', t: 'Your name', req: true }, { k: 'severity', t: 'How serious', type: 'select', v: 'Normal', opts: [['Critical', 'We cannot work'], ['High', 'Partly working'], ['Normal', 'A question or small problem']] }, { k: 'subject', t: 'Problem in one line', req: true, full: true }, { k: 'details', t: 'What happens', type: 'area' }], label: 'Send', submit: async (v) => { const r = await api.trackTicket(key, v); toast(`Thank you. Your ticket is ${r.id}.`); setTimeout(() => trackPage(key), 50); } }),
});
document.addEventListener('click', async (e) => { const b = e.target.closest('[data-do]'), n = e.target.closest('[data-note]'); if (n && !one('note', n.dataset.note)?.readBy.includes(S.me.id)) api.act('note.read', { id: n.dataset.note }).catch(() => {}); if (!b) { if (!e.target.closest('#side')) document.getElementById('side')?.classList.remove('open'); return; } if (b.dataset.do === 'play') return; const seq = S.seq; b.disabled = true; try { await DO[b.dataset.do]?.({ ...b.dataset }); } catch (x) { toast(x.message, 7000); } finally { b.disabled = false; } if (S.seq !== seq) draw(); });
document.getElementById('dlg').addEventListener('close', () => { if (S.me && S.seq !== draw.seq) { draw.seq = S.seq; draw(); } });
let typing; document.addEventListener('input', (e) => { if (e.target.id === 'find') { clearTimeout(typing); typing = setTimeout(() => { st.q = e.target.value; draw(); }, 180); } if (e.target.dataset.filter) { st[e.target.dataset.filter] = e.target.value; draw(); } }); document.addEventListener('change', async (e) => { if (e.target.id === 'as') { await api.demoLogin(e.target.value); location.hash = 'home'; await begin(); } if (e.target.id === 'jump') { const id = e.target.value.trim().split(' ')[0].toUpperCase(), q = e.target.value.trim(); e.target.value = ''; if (one('project', id)) location.hash = `project-${id}`; else if (one('ticket', id)) location.hash = `ticket-${id}`; else if (q) { location.hash = 'projects'; setTimeout(() => { st.q = q; draw(); }, 60); } } });
addEventListener('hashchange', () => { scrollTo(0, 0); document.getElementById('dlg').open && document.getElementById('dlg').close(); draw(); });
// Keep server status visible. Never resubmit a write automatically after a connection loss.
let syncing = false;
async function refresh() {
  if (syncing || !S.me || document.hidden || inPage()) return;
  syncing = true;
  try {
    const changed = await api.sync();
    const badge = document.getElementById('sync-health');
    if (badge) badge.hidden = true;
    const el = document.activeElement;
    const editing = document.getElementById('dlg').open ||
      (el && /INPUT|TEXTAREA|SELECT/.test(el.tagName) && el.type !== 'range');
    if ((changed || draw.seq !== S.seq) && !editing && !timer) await draw();
  } catch (error) {
    if ([401, 403].includes(error.status)) {
      S.me = null;
      S.d = {};
      S.seq = -1;
      document.getElementById('dlg').close();
      root.replaceChildren();
      await begin();
    } else {
      const badge = document.getElementById('sync-health');
      if (badge) {
        badge.textContent = 'Offline · retrying';
        badge.hidden = false;
      }
    }
  } finally {
    syncing = false;
  }
}

// A saved change still syncs immediately via api.act. Background polling is
// only for other people's changes; inactive tabs catch up once when resumed.
const POLL_MS = 60_000;
const IDLE_MS = 5 * POLL_MS;
let lastActivity = Date.now();
let lastCheck = lastActivity;
function poll(now, force = false) {
  if (syncing || !S.me || inPage() || document.hidden || !navigator.onLine) return;
  if (!force && (now - lastActivity >= IDLE_MS || now - lastCheck < POLL_MS)) return;
  lastCheck = now;
  refresh();
}
function resume() {
  const now = Date.now();
  const inactive = now - lastActivity >= IDLE_MS;
  lastActivity = now;
  if (inactive) poll(now, true);
}
for (const event of ['pointerdown', 'keydown', 'wheel', 'touchstart', 'focus']) {
  addEventListener(event, resume, { passive: true });
}
setInterval(() => poll(Date.now()), POLL_MS);
addEventListener('online', () => {
  if (Date.now() - lastActivity < IDLE_MS) poll(Date.now(), true);
});
document.addEventListener('visibilitychange', () => {
  if (document.hidden) return;
  const now = Date.now();
  lastActivity = now;
  // The focus event can fire with visibilitychange. Avoid a second catch-up.
  if (now - lastCheck > 2_000) poll(now, true);
});
async function begin() { try { const tk = /^\/track\/([\w-]+)$/.exec(location.pathname); if (tk) { S.state = { demo: false }; return trackPage(tk[1]); } await api.state(); if (S.state.user && !S.state.user.mustChange) { S.seq = -1; await api.sync(true); draw.seq = S.seq; } else S.me = null; draw(); if (S.me && !S.me.profileDone && !S.demo) DO.profile({}); } catch (e) { root.innerHTML = `<div class="boot"><h1>${h(e.message)}</h1><p><button class="btn" data-do="reload">Try again</button></p></div>`; } return undefined; }
begin();
