// A different first screen for every role. HOME sets the default order; each person can hide or move blocks.
import { S, all, one, of, who } from './data.mjs'; import { h, inr, inr2, inrShort, day, when, tag, btn, blk, bars, qty } from './ui.mjs'; import { ROLES, can, canRead, mayDecide, canCheckBill } from '../core/config.mjs'; import { LIB, stageOf } from '../core/flows.mjs'; import { today, addDays, sum } from '../core/util.mjs'; import { isLate, reservedFor, paymentSummary, outstanding, activeReceipts, ongoing } from '../core/rules.mjs';
const activeProject = row => ongoing(one('project', row.projectId));
export const live = () => all('project').filter(ongoing); const link = (p, tab) => `#project-${p.id}${tab ? `--${tab}` : ''}`;
export const payments = () => paymentSummary(all('receivable'), all('project'));
const money = amount => Number.isInteger(amount) ? inr(amount) : inr2(amount);
export const canDecide = q => mayDecide(S.me, q);

// Everything waiting on this person, most urgent first
export function myQueue() {
  const me = S.me, d = today(), out = [], add = (rank, title, sub, href, extra) => out.push({ rank, title, sub, href, extra });
  if (!me.profileDone) add(-1, 'Fill in your details', 'Name, phone and skills', '#profile');
  for (const q of all('approval').filter((q) => canDecide(q) && q.role === me.role)) add(0, `Approve ${q.title}`, `${q.amount != null ? inr(q.amount) + ', ' : ''}asked by ${who(q.askedBy)}`, '#approvals');
  for (const t of all('task').filter(activeProject).filter((t) => t.assigneeId === me.id && t.status !== 'Done')) { const wait = t.after.some((id) => one('task', id)?.status !== 'Done'); if (wait && t.due >= d) continue; add(t.due < d ? 0.5 : t.status === 'Blocked' ? 1 : 2, t.title, `${t.projectId}, due ${day(t.due)}${t.blocked ? `, blocked: ${t.blocked}` : ''}`, `#project-${t.projectId}--tasks`, t.due < d ? tag('Overdue', 'bad') : tag(t.status === 'To do' ? '' : t.status)); }
  for (const p of live()) { const s = stageOf(p); if (p.stage === 'support' || p.stage === 'service' || p.status === 'On hold' || (me.role === 'Finance' && ['balance', 'advance'].includes(p.stage))) continue; const mine = p.leadId === me.id && s.owner.includes('Project Lead'), role = s.owner.includes(me.role) && me.role !== 'Project Lead'; if (mine || role) { const tr = p.track?.find((x) => x.key === s.key); add(p.atRisk ? 1 : 3, (tr?.todo?.[0] || s.name), `${p.id} ${p.title}`, link(p, s.tab), p.atRisk ? tag('At risk', 'bad') : ''); } }
  for (const v of all('visit').filter((v) => v.assigneeId === me.id && v.status === 'Planned' && v.date <= addDays(d, 14))) add(v.date < d ? 0.5 : 2, v.title, `${one('project', v.projectId)?.title || v.projectId}, ${day(v.date)}`, `#project-${v.projectId}--contract`, v.date < d ? tag('Overdue', 'bad') : tag('Visit', 'warn'));
  if (['CMO', 'Admin'].includes(me.role)) for (const c of all('contract').filter((c) => c.status === 'Running' && c.end <= addDays(d, 60))) add(1, `Renew ${one('project', c.projectId)?.title}`, `Contract ends ${day(c.end)}`, `#project-${c.projectId}--contract`, tag('Renewal', 'warn'));
  if (me.role === 'Finance') {
    const cash = payments();
    for (const line of cash.unbilled) {
      const label = line.trigger === 'period' ? `period from ${day(line.due)}` : line.label.toLowerCase();
      const customer = one('customer', line.customerId)?.name || line.projectId;
      add(1.5, `Raise invoice: ${label}`, `${customer}, ${money(outstanding(line))}`, `#project-${line.projectId}--commercial`);
    }
    for (const line of cash.invoiced.filter(r => r.due && r.due <= addDays(d, 3))) {
      const overdue = line.due < d;
      const customer = one('customer', line.customerId)?.name || line.projectId;
      add(overdue ? 0.5 : 2, `Follow up: invoice ${line.invoiceNo}`,
        `${customer}, ${money(outstanding(line))} due ${day(line.due)}`,
        `#project-${line.projectId}--commercial`, overdue ? tag('Overdue', 'bad') : '');
    }
    for (const bill of all('invoice').filter(i => i.direction === 'Purchase' && i.status === 'Approved')) {
      add(bill.due < d ? 0.5 : 2, `Pay ${one('vendor', bill.vendorId)?.name || bill.number}`,
        `${money(bill.total)} by ${day(bill.due)}`, '#invoices', bill.due < d ? tag('Overdue', 'bad') : '');
    }
  }
  if (can(me, 'invoice.approve') && me.role !== 'CEO') for (const i of all('invoice').filter((i) => canCheckBill(me, i) && (me.role === 'Manager' || i.status === 'Mismatch' || i.editedBy))) add(1.5, `Check vendor invoice ${i.number}`, `${inr(i.total)}, ${i.status.toLowerCase()}`, '#invoices', tag(i.status));
  if (['Admin', 'Manager'].includes(me.role)) { for (const x of all('purchase').filter((x) => x.status === 'Approved')) add(1, `Place order ${x.id}`, one('vendor', x.vendorId)?.name || '', '#purchases'); for (const x of all('purchase').filter((x) => isLate(x))) add(0.6, `${x.id} is late`, `${one('vendor', x.vendorId)?.name || ''}, expected ${day(x.expected)}`, '#purchases', tag('Late')); }
  for (const t of all('ticket').filter((t) => t.status !== 'Resolved' && (t.assigneeId === me.id || (!t.assigneeId && (t.internal ? me.role === 'IT Support' : ['Engineer', 'Project Lead'].includes(me.role)))))) add(t.severity === 'Critical' ? 0 : 1.2, `${t.assigneeId ? 'Fix' : 'Pick up'}: ${t.subject}`, `${t.id}, fix by ${when(t.fixBy)}`, `#ticket-${t.id}`, tag(t.severity));
  for (const n of all('ncr').filter((n) => n.status !== 'Closed' && ['CTO', 'Engineer'].includes(me.role))) add(1.4, `Quality issue on ${n.unitId}`, n.problem, `#project-${n.projectId}--test`, tag(n.severity));
  return out.sort((a, b) => a.rank - b.rank);
}
const li = (href, a, b, x = '') => `<li><div><a href="${href}"><strong>${h(a)}</strong><span class="small mute">${h(b)}</span></a></div>${x}</li>`, figs = (list) => `<div class="figs">${list.map(([v, t, hot, href]) => `<${href ? `a href="${href}"` : 'div'} class="${hot ? 'hot' : ''}"><b>${h(v)}</b><span>${h(t)}</span></${href ? 'a' : 'div'}>`).join('')}</div>`, list = (rows, empty) => (rows.length ? `<ul class="list">${rows.join('')}</ul>` : `<p class="empty">${h(empty)}</p>`);
const more = (n, href) => `<a href="${href}">See all${n ? ` ${n}` : ''}</a>`;
const month = () => today().slice(0, 7);

export const BLOCKS = {
  queue: ['What needs you', 'c7', () => { const q = myQueue(); return list(q.slice(0, 9).map((x) => li(x.href, x.title, x.sub, x.extra)), 'Nothing is waiting on you.') + (q.length > 9 ? `<p class="small mute">and ${q.length - 9} more</p>` : ''); }],
  floor: ['Live projects', 'c12', () => `<div class="v3" id="floor"><div class="cap"><strong id="floorcap">${live().length} live projects</strong>Each shape stands at its current stage and fills in as the work is done. Select one to open it.</div><div class="ctl"><button type="button" data-cam="in" aria-label="Zoom in">+</button><button type="button" data-cam="out" aria-label="Zoom out">−</button></div></div>`],
  company: ['', 'c12', () => { const cash = payments(), act = live().filter((p) => p.confirmedAt && !p.deliveredAt), rec = sum(all('receivable').flatMap(activeReceipts), (x) => (x.date.startsWith(month()) ? x.amount : 0)); return figs([[inrShort(sum(act, (p) => p.value)), 'orders in progress'], [money(cash.balance), 'Invoiced, not yet paid', cash.late.length, '#payments'], [inrShort(rec), 'received this month'], [act.filter((p) => p.atRisk).length, act.filter(p => p.atRisk).length === 1 ? 'project at risk' : 'projects at risk', act.some((p) => p.atRisk)], [all('ticket').filter((t) => !t.internal && t.status !== 'Resolved').length, 'customer tickets open', false, '#support']]); }],
  portfolio: ['', 'c12', () => {
    const jobs = live().filter(p => p.confirmedAt && !p.deliveredAt);
    const risk = jobs.filter(p => p.atRisk).length;
    const issues = all('ncr').filter(activeProject).filter(n => n.status !== 'Closed').length;
    const pending = all('ticket').filter(t => !t.internal && t.status !== 'Resolved').length;
    return figs([
      [all('product').length, 'offerings', false, '#products'],
      [jobs.length, 'in delivery', false, '#projects'],
      [risk, 'delivery dates at risk', risk > 0, '#projects'],
      [issues, 'open quality issues', issues > 0],
      [pending, 'customer tickets open', false, '#support'],
    ]);
  }],
  tech: ['', 'c12', () => { const u = all('unit'), done = u.filter((x) => x.qc?.result === 'Pass'), first = done.filter((x) => !x.history?.length).length; return figs([[live().filter((p) => p.confirmedAt && !p.deliveredAt).length, 'projects in delivery', false, '#projects'], [all('design').filter((x) => x.status !== 'Approved').length, 'design discussions open'], [u.filter((x) => x.steps.every((s) => s.at) && !x.qc).length, 'items in testing'], [done.length ? `${Math.round(first / done.length * 100)}%` : '–', 'accepted first time'], [all('ncr').filter((n) => n.status !== 'Closed').length, 'quality issues open', all('ncr').some((n) => n.status !== 'Closed')]]); }],
  sales: ['', 'c12', () => { const pr = all('project'), won = pr.filter((p) => p.confirmedAt).length, lost = pr.filter((p) => p.status === 'Lost').length, last = (p) => of('proposal', p.id).at(-1); return figs([[pr.filter((p) => p.status === 'Enquiry').length, 'open enquiries', false, '#projects'], [inrShort(sum(pr.filter((p) => p.status === 'Enquiry').map(last).filter(Boolean), (x) => x.value)), 'offered, not yet decided'], [inrShort(sum(pr.filter((p) => p.confirmedAt), (p) => p.value)), 'orders won'], [won + lost ? `${Math.round(won / (won + lost) * 100)}%` : '–', 'of decided enquiries won'], [all('customer').filter((c) => c.status !== 'Active').length, 'customers still onboarding', false, '#customers']]); }],
  cash: ['', 'c12', () => {
    const cash = payments();
    const approved = all('invoice').filter(i => i.direction === 'Purchase' && i.status === 'Approved');
    return figs([
      [money(cash.balance), 'Invoiced, not yet paid', false, '#payments'],
      [money(cash.overdue), 'Of which overdue', cash.late.length, '#payments'],
      [money(cash.unbilledAmount), `Awaiting invoice (${cash.unbilled.length})`, false, '#payments'],
      [money(sum(approved, i => i.total)), 'Approved vendor bills to pay', false, '#invoices'],
    ]);
  }],
  ops: ['', 'c12', () => { const t = all('task').filter(activeProject).filter((t) => t.status !== 'Done'), d = today(); return figs([[t.filter((x) => x.due < d).length, 'tasks overdue', t.some((x) => x.due < d), '#tasks'], [t.filter((x) => !x.assigneeId).length, 'tasks with no owner', false, '#tasks'], [t.filter((x) => x.status === 'Blocked').length, 'tasks blocked', false, '#tasks'], [all('purchase').filter((x) => isLate(x)).length, 'purchases late', all('purchase').some((x) => isLate(x)), '#purchases'], [live().filter((p) => p.atRisk).length, 'projects at risk']]); }],
  risk: ['Dates to watch', 'c5', () => list(live().filter((p) => p.committedDate && !p.deliveredAt).sort((a, b) => b.atRisk - a.atRisk || (a.committedDate > b.committedDate ? 1 : -1)).slice(0, 6).map((p) => li(link(p), p.title, `Promised ${day(p.committedDate)}, forecast ${day(p.forecast) || 'after planning'}`, p.atRisk ? tag('At risk', 'bad') : tag('On time', 'ok'))), 'No promised dates yet.')],
  stages: ['Where projects stand', 'c5', () => bars(LIB.map((s) => [s.name, live().filter((p) => p.stage === s.key).length]).filter((x) => x[1]))],
  pipeline: ['Proposals to follow up', 'c5', () => list(all('proposal').filter(activeProject).filter((x) => ['Draft', 'Awaiting approval', 'Approved', 'Sent', 'Revision asked'].includes(x.status) && !one('project', x.projectId)?.confirmedAt).map((x) => li(`#project-${x.projectId}--commercial`, one('project', x.projectId)?.title || x.id, `${inr(x.value)}, valid until ${day(x.validUntil)}`, tag(x.status))), 'No open proposals.')],
  load: ['Workload', 'c5', () => { const t = all('task').filter(activeProject).filter((t) => t.status !== 'Done'), rows = all('user').filter((u) => u.active !== false && ['Project Lead', 'Engineer', 'Technician', 'Admin'].includes(u.role)).map((u) => { const m = t.filter((x) => x.assigneeId === u.id); return [u.name, m.length, m.filter((x) => x.due < today()).length ? `${m.filter((x) => x.due < today()).length} late` : '']; }); return rows.length ? bars(rows) : '<p class="empty">Add people to see their workload.</p>'; }],
  lead: ['Your projects', 'c5', () => list(live().filter((p) => p.leadId === S.me.id).map((p) => li(link(p), p.title, `${stageOf(p).name}, promised ${day(p.committedDate) || 'not set'}`, `<span class="num">${p.progress}%</span>`)), 'You are not leading a project yet.')],
  build: ['Being worked on', 'c5', () => list(all('unit').filter((u) => { const p = one('project', u.projectId); return ongoing(p) && ['assembly', 'testing', 'qc'].includes(p.stage) && !u.qc; }).map((u) => { const n = u.steps.filter((s) => s.at).length; return li(`#project-${u.projectId}--${n === u.steps.length ? 'test' : 'build'}`, `${u.id} ${one('project', u.projectId).title}`, n === u.steps.length ? 'Steps done, ready for checks' : `Next: ${u.steps[n].title}`, `<span class="num nw">${n} of ${u.steps.length}</span>`); }), 'Nothing is being worked on right now.')],
  buying: ['Purchases on the way', 'c5', () => list(all('purchase').filter((x) => ['Ordered', 'Part received', 'Approved', 'Draft'].includes(x.status)).sort((a, b) => ((a.expected || '9') > (b.expected || '9') ? 1 : -1)).slice(0, 7).map((x) => li('#purchases', `${x.id} ${one('vendor', x.vendorId)?.name || 'No vendor yet'}`, x.expected ? `Expected ${day(x.expected)}` : 'Not ordered yet', isLate(x) ? tag('Late') : tag(x.status))), 'Nothing on order.')],
  low: ['Low stock', 'c5', () => { const rs = all('reservation'), l = all('component').filter((c) => !c.service && c.minStock > 0 && c.onHand - reservedFor(rs, c.id) < c.minStock); return list(l.slice(0, 7).map((c) => li('#stock', c.name, `${qty(c.onHand - reservedFor(rs, c.id))} free, minimum ${qty(c.minStock)} ${c.uom}`)), 'Nothing is below its minimum. Set minimum levels under Stock.'); }],
  collect: ['Customer payments', 'c5', () => {
    const cash = payments();
    const section = (rows, label, total, empty) => {
      const entries = rows.slice(0, 6).map(r => {
        const title = r.trigger === 'period' ? 'Contract period' : r.label;
        const customer = one('customer', r.customerId)?.name || r.projectId;
        const detail = r.invoiceNo
          ? `${r.invoiceNo} · ${r.due ? `due ${day(r.due)}` : 'no due date'}`
          : r.trigger === 'period' ? `Period from ${day(r.due)}` : 'Ready to invoice';
        const late = r.invoiceNo && r.due && r.due < today();
        return li(`#project-${r.projectId}--commercial`, `${customer} · ${title}`,
          `${money(outstanding(r))} · ${detail}`, late ? tag('Overdue', 'bad') : '');
      });
      return `<div class="pay-group"><h3>${h(label)} <span class="num">${h(money(total))}</span></h3>${list(entries, empty)}</div>`;
    };
    return section(cash.invoiced, 'Invoiced, not yet paid', cash.balance, 'No unpaid invoices.')
      + section(cash.unbilled, 'Awaiting invoice', cash.unbilledAmount, 'No invoices to raise.')
      + '<a class="link" href="#payments">View all payments →</a>';
  }],
  tickets: ['Customer tickets', 'c5', () => list(all('ticket').filter((t) => !t.internal && t.status !== 'Resolved').map((t) => li(`#ticket-${t.id}`, t.subject, `${one('customer', t.customerId)?.name || t.projectId || ''}, fix by ${when(t.fixBy)}`, tag(t.severity))), 'No open tickets.')],
  contracts: ['Contracts and renewals', 'c5', () => list(all('contract').filter((c) => c.status === 'Running').sort((a, b) => (a.end > b.end ? 1 : -1)).map((c) => li(`#project-${c.projectId}--contract`, one('project', c.projectId)?.title || c.id, `${c.amount != null ? `${inr(c.amount)} every ${c.every === 1 ? 'month' : `${c.every} months`}, ` : ''}ends ${day(c.end)}`, c.end <= addDays(today(), 60) ? tag('Renewal', 'warn') : tag('Running'))), 'No running contracts.')],
  accounts: ['Accounts', 'c5', () => list([li('#people', `${all('user').filter((u) => u.active !== false).length} active accounts`, `${all('user').filter((u) => !u.profileDone && u.active !== false).length} have not filled in their details`), li('#people', `${all('user').filter((u) => u.active === false).length} closed accounts`, 'Closed accounts are signed out at once')], '')],
  system: ['System', 'c5', () => `<p>Records are kept in ${h(S.state.storage)}.</p><p class="row" style="margin-top:12px">${S.state.backups ? btn('Back up now', 'backup', {}, 'go') : S.demo ? '' : '<span class="small mute">Database backups are managed by the hosting provider.</span>'}${btn('Check activity log', 'verify')}<a class="btn" href="#activity">Open activity log</a></p>`],
};
export const HOME = { CEO: ['company', 'queue', 'risk', 'floor', 'stages', 'collect', 'tickets'], CPO: ['portfolio', 'queue', 'risk', 'stages', 'build', 'tickets'], CTO: ['tech', 'floor', 'queue', 'build', 'risk', 'stages'], CMO: ['sales', 'queue', 'pipeline', 'contracts', 'collect', 'tickets', 'risk'], Manager: ['ops', 'queue', 'load', 'floor', 'buying', 'risk'], 'Project Lead': ['queue', 'lead', 'floor', 'build', 'contracts', 'tickets'], Engineer: ['queue', 'build', 'floor', 'tickets', 'low'], Technician: ['build', 'queue'], Admin: ['queue', 'buying', 'contracts', 'low', 'risk', 'tickets'], 'IT Support': ['queue', 'system', 'accounts'], Finance: ['cash', 'queue', 'collect', 'contracts'] };
const EXTRA = { CEO: ['pipeline', 'contracts', 'load', 'buying'], CPO: ['floor', 'load', 'contracts'], CTO: ['load', 'tickets', 'buying'], Manager: ['stages', 'build', 'low', 'tickets'], Admin: ['floor', 'pipeline', 'collect'], Finance: ['buying', 'risk'], 'Project Lead': ['risk'] };
export function layout() { const base = [...HOME[S.me.role], ...(EXTRA[S.me.role] || [])], def = new Set(HOME[S.me.role]), hm = S.me.home; const order = hm?.first?.length ? [...hm.first.filter((k) => base.includes(k)), ...base.filter((k) => !hm.first.includes(k))] : base; return order.map((k) => ({ k, on: hm ? !hm.hide.includes(k) : def.has(k), title: BLOCKS[k][0] || { company: 'Company figures', tech: 'Technical figures', portfolio: 'Product and delivery overview', sales: 'Sales figures', cash: 'Cash figures', ops: 'Operations figures' }[k] })); }
export function homePage() { const hr = Number(new Date().toLocaleString('en-GB', { hour: 'numeric', hour12: false, timeZone: 'Asia/Kolkata' })), first = S.me.name.replace(/ \(sample\)/, ''); const shown = layout().filter((b) => b.on); const spans = shown.map((b) => BLOCKS[b.k][1]); let col = 0; const fit = spans.map((c, i) => { const n = +c.slice(1); if (n === 12) { col = 0; return c; } const next = spans[i + 1], nn = next ? +next.slice(1) : 12; if (col) { const r = 12 - col; col = 0; return `c${r}`; } if (nn === 12) return 'c12'; col = n + nn <= 12 ? n : 6; if (n === 5 && nn === 5) col = 6; return `c${col}`; }); return `<div class="head"><div><h1>Good ${hr < 12 ? 'morning' : hr < 17 ? 'afternoon' : 'evening'}, ${h(first)}</h1><p>${h(ROLES[S.me.role].blurb)}</p></div>${btn('Arrange this page', 'arrange', {}, 's')}</div><div class="grid">${shown.map((b, i) => { const [t, , f] = BLOCKS[b.k]; return t ? blk(t, f(), fit[i]) : `<div class="${fit[i]}">${f()}</div>`; }).join('')}</div>`; }
