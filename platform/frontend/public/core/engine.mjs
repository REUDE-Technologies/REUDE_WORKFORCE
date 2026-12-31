// Every change goes through act(). It checks the role, runs the action inside one transaction,
// runs the automation, and writes the activity log. Nothing else may change a record.
import { operations, decideReversal, ticketTeam } from './operations.mjs';
import { canCheckBill, mayDecide, seesContacts, CUSTOMER_PRIVATE_FIELDS, CORRECTION_ROLES } from './config.mjs';
import { FLOWS, KEYS, LIB, MODES, stagesOf, flowOf, has, stageOf } from './flows.mjs';
import { ROLES, CAN, SETTINGS, ONBOARD_CHECKS, can, canRead, SEES_SELL, SEES_COST, MONEY_FIELDS } from './config.mjs';
import { ongoing, usesParts, evaluate, coverage, testResult, received, reservedFor, isLate, openPurchase } from './rules.mjs';
import { clock, nowISO, today, addDays, addWorkdays, r2, sum, maxDate, clip, need, num, date, gstinStatus, Refused } from './util.mjs';

const pad = (n, w = 4) => String(n).padStart(w, '0');
const isDue = (p, r) => r.trigger === 'advance' || !!p.stageAt?.[r.trigger];
// Task template lines from the form: `after` holds the line numbers a task waits for
function tasksFrom(rows) { const l = rows.filter((t) => clip(t.title)); return l.map((t, i) => { const after = String(t.after || '').split(/[ ,]+/).filter(Boolean).map((n) => { const k = Number(n); need(Number.isInteger(k) && k >= 1 && k <= i, `Task ${i + 1} can only wait for an earlier line.`); return `t${k}`; }); return { key: `t${i + 1}`, title: clip(t.title, 200), wp: clip(t.wp, 60), days: num(t.days, `Days for “${clip(t.title, 40)}”`, { max: 365 }), after, needsKit: t.needsKit === true || t.needsKit === 'yes', ...(t.onlyIfShort ? { onlyIfShort: t.onlyIfShort } : {}) }; }); }
const addMonths = (d, n) => { const x = new Date(d + 'T00:00:00Z'), day = x.getUTCDate(); x.setUTCDate(1); x.setUTCMonth(x.getUTCMonth() + n); x.setUTCDate(Math.min(day, new Date(Date.UTC(x.getUTCFullYear(), x.getUTCMonth() + 1, 0)).getUTCDate())); return x.toISOString().slice(0, 10); };
const inr = (n) => '₹' + Number(n || 0).toLocaleString('en-IN', { maximumFractionDigits: 2 });
const token = () => [...crypto.getRandomValues(new Uint8Array(18))].map((b) => b.toString(36).padStart(2, '0')).join('').slice(0, 28);
export async function sha(s) { const b = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s)); return [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, '0')).join(''); }

export function createEngine(store) {
  // ---- helpers bound to one transaction
  function context(t, user) {
    const cache = {};
    const c = {
      t, user, touched: new Set(), summary: '', project: null, amount: null,
      all: async (type) => (cache[type] ||= await t.all(type)),
      get: async (type, id, label) => { const r = (await c.all(type)).find((x) => x.id === id); need(r, `${label || type} not found.`, 404); return r; },
      put: async (type, rec) => {
        const list = await c.all(type), i = list.findIndex((x) => x.id === rec.id), now = nowISO();
        // This check is shared by uploads, support, finance, automation and staff actions.
        // Throwing inside the transaction also undoes writes to related items and counters.
        const projectId = type === 'project' ? rec.id : rec.projectId;
        if (projectId && !c.archiving) {
          const owner = (await c.all('project')).find(p => p.id === projectId);
          need(!owner?.archivedAt, 'Archived projects are read-only. Restore the project first.', 409);
        }
        rec.updatedAt = now; rec.createdAt ||= now; rec.createdBy ||= user.id;
        i < 0 ? list.push(rec) : (list[i] = rec);
        if (rec.projectId) c.touched.add(rec.projectId); if (type === 'project') c.touched.add(rec.id);
        await t.put(type, rec); return rec;
      },
      id: async (prefix, w) => `${prefix}-${pad(await t.next(prefix), w)}`,
      settings: async () => ({ ...SETTINGS, ...((await c.all('setting')).find((s) => s.id === 'company') || {}) }),
      say: (text, projectId, amount) => { c.summary = text; c.project = projectId ?? c.project; c.amount = amount ?? null; },
      // to: a user id, or role:Name. `key` stops the same message being sent twice.
      note: async (to, title, link, key) => {
        const list = await c.all('note'); if (key && list.some((n) => n.key === key)) return;
        await c.put('note', { id: await c.id('N', 6), to: [].concat(to).filter(Boolean), title, link: link || '', key: key || null, readBy: [], ts: nowISO() });
      },
    };
    return c;
  }
  const bundle = async (c, p) => {
    const f = async (type) => (await c.all(type)).filter((x) => x.projectId === p.id);
    return {
      customer: (await c.all('customer')).find((x) => x.id === p.customerId), product: (await c.all('product')).find((x) => x.id === p.productId),
      proposals: await f('proposal'), receivables: await f('receivable'), designs: await f('design'), plan: (await f('plan')).at(-1), tasks: await f('task'),
      purchases: await f('purchase'), reservations: await f('reservation'), units: await f('unit'), tests: await f('test'), ncrs: await f('ncr'), shipment: (await f('shipment')).at(-1), contract: (await f('contract')).at(-1), visits: await f('visit'), tickets: await f('ticket'),
    };
  };
  // Stop work running ahead of the stage it depends on. CEO or CTO can allow it, and the reason is logged.
  async function gate(c, p, keys, a) {
    const ev = evaluate(p, await bundle(c, p));
    const missing = ev.rows.filter((s) => keys.includes(s.key) && !s.done);
    if (!missing.length) return;
    if (a.overrideReason && ['CEO', 'CTO'].includes(c.user.role)) { need(clip(a.overrideReason).length > 7, 'Give a reason for going ahead early.'); c.override = `${missing.map((s) => s.name).join(', ')} not finished. Reason: ${clip(a.overrideReason, 200)}`; return; }
    throw new Refused(`Finish “${missing[0].name}” first: ${missing[0].todo[0] || 'still open'}. The CEO or CTO can allow this early with a reason.`, 409);
  }
  const working = (p) => { need(!p.archivedAt, 'Archived projects are read-only.', 409); need(p.status !== 'Cancelled' && p.status !== 'Lost', 'This project is closed.'); need(p.status !== 'On hold', 'This project is on hold.'); return p; };
  const proj = async (c, id) => working(await c.get('project', id, 'Project'));

  // ---- approvals: go up one level when the person asking would be approving their own request
  async function askApproval(c, { kind, refId, projectId, title, amount, role }) {
    const chain = ['Manager', 'CTO', 'CEO'];
    if (c.user.role === role) role = kind === 'proposal' ? 'CEO' : chain[Math.min(2, chain.indexOf(role) + 1)] || 'CEO';
    const active = (await c.all('user')).filter((u) => u.active !== false);
    if (!active.some((u) => u.role === role && u.id !== c.user.id)) role = 'CEO';
    const a = await c.put('approval', { id: await c.id('AP'), kind, refId, projectId: projectId || null, title, amount: amount ?? null, role, status: 'Waiting', askedBy: c.user.id });
    await c.note(`role:${role}`, `Approval needed: ${title}`, 'approvals', a.id); return a;
  }


  async function newReceivables(c, p, terms, value) {
    const total = r2(value * (1 + p.gstPct / 100)); let left = total; if (!total) return;
    for (const [i, m] of terms.entries()) {
      const amount = i === terms.length - 1 ? r2(left) : r2(total * m.pct / 100); left = r2(left - amount);
      await c.put('receivable', { id: await c.id('RC'), projectId: p.id, customerId: p.customerId, label: m.label, pct: m.pct, trigger: m.trigger, amount, invoiceNo: null, receipts: [] });
    }
  }
  async function stockMove(c, componentId, qty, why, projectId) {
    const comp = await c.get('component', componentId, 'Component');
    comp.onHand = r2((comp.onHand || 0) + qty); need(comp.onHand >= 0, `Not enough stock of ${comp.name}.`, 409);
    await c.put('component', comp);
    await c.put('move', { id: await c.id('MV', 6), componentId, qty, balance: comp.onHand, why, projectId: projectId || null, by: c.user.id });
    return comp;
  }
  async function reserve(c, projectId, componentId, qty) {
    if (qty <= 0) return;
    const rs = await c.all('reservation'); const cur = rs.find((r) => r.projectId === projectId && r.componentId === componentId);
    await c.put('reservation', cur ? { ...cur, qty: r2(cur.qty + qty) } : { id: await c.id('RS', 6), projectId, componentId, qty: r2(qty), issued: 0 });
  }
  // Bills and visits for one contract term
  async function fillTerm(c, p, ct, start, months) {
    const n = Math.round(months / ct.every), end = addDays(addMonths(start, months), -1), all = r2(ct.amount * (1 + p.gstPct / 100));
    for (let i = 0; i < n; i++) { const from = addMonths(start, i * ct.every), to = addDays(addMonths(start, (i + 1) * ct.every), -1); await c.put('receivable', { id: await c.id('RC'), projectId: p.id, customerId: p.customerId, contractId: ct.id, label: `${from} to ${to}`, pct: null, trigger: 'period', due: from, amount: all, invoiceNo: null, receipts: [] }); }
    const total = Math.round(ct.visits * months / 12), span = Math.round((Date.parse(end) - Date.parse(start)) / 864e5), s = await c.settings(); for (let i = 0; i < total; i++) await c.put('visit', { id: await c.id('VS'), projectId: p.id, contractId: ct.id, title: `Planned visit ${i + 1} of ${total}`, date: addWorkdays(addDays(start, Math.round(span * (i + 1) / (total + 1))), 0, s.workdays), assigneeId: p.leadId, status: 'Planned' });
    return end;
  }
  async function autoAssign(c, tasks) {
    const users = (await c.all('user')).filter((u) => u.active !== false && ['Engineer', 'Technician', 'Project Lead', 'Admin'].includes(u.role));
    const load = Object.fromEntries(users.map((u) => [u.id, 0]));
    const activeIds = new Set((await c.all('project')).filter(ongoing).map(project => project.id));
    for (const task of await c.all('task')) {
      if (activeIds.has(task.projectId) && task.assigneeId in load && task.status !== 'Done') {
        load[task.assigneeId]++;
      }
    }
    let n = 0;
    for (const t of tasks.filter((x) => !x.assigneeId && x.status !== 'Done')) {
      const fit = users.filter((u) => (u.skills || []).includes(t.wp)).sort((a, b) => load[a.id] - load[b.id])[0];
      if (!fit) continue;
      t.assigneeId = fit.id; load[fit.id]++; n++; await c.put('task', t); await c.note(fit.id, `New task: ${t.title}`, `project-${t.projectId}`, `asg-${t.id}-${fit.id}`);
    }
    return n;
  }

  // ================= actions =================
  const A = {
    ...operations,
    // --- customers
    async 'customer.save'(c, a) {
      const old = a.id ? await c.get('customer', a.id, 'Customer') : null;
      need(clip(a.name), 'Customer name is needed.');
      need(old || !(await c.all('customer')).some((x) => x.name.toLowerCase() === clip(a.name).toLowerCase()), 'A customer with this name already exists.', 409);
      const g = clip(a.gstin, 15).toUpperCase(); if (g) need(gstinStatus(g) === 'ok', 'That GSTIN is not valid. Check all 15 characters.');
      const cu = await c.put('customer', { status: 'Onboarding', checks: {}, ...old, id: old?.id || await c.id('CU'), name: clip(a.name, 120), kind: clip(a.kind, 40), contact: clip(a.contact, 80), phone: clip(a.phone, 30), email: clip(a.email, 120), gstin: g, billing: clip(a.billing), shipping: clip(a.shipping) || clip(a.billing), source: clip(a.source, 60), remarks: clip(a.remarks) });
      c.say(`${old ? 'Updated' : 'Added'} customer ${cu.name}`); return cu;
    },
    async 'customer.activate'(c, a) {
      const cu = await c.get('customer', a.id, 'Customer'); cu.checks = Object.fromEntries(ONBOARD_CHECKS.map(([k]) => [k, !!a.checks?.[k]]));
      if (cu.checks.contact) need(cu.contact && cu.phone, 'Add the contact person and phone first.'); if (cu.checks.address) need(cu.billing, 'Add the billing address first.');
      cu.status = Object.values(cu.checks).every(Boolean) ? 'Active' : 'Onboarding'; await c.put('customer', cu);
      for (const p of (await c.all('project')).filter((p) => p.customerId === cu.id)) c.touched.add(p.id);
      c.say(cu.status === 'Active' ? `Onboarded ${cu.name}` : `Updated onboarding checks for ${cu.name}`); return cu;
    },
    // --- projects
    async 'project.create'(c, a) {
      const pr = await c.get('product', a.productId, 'Offering'), fl = await c.get('flow', pr.flowId, 'Project type'), outside = !fl.off.includes('proposal') || !fl.off.includes('onboard'), cu = outside || a.customerId ? await c.get('customer', a.customerId, 'Customer') : null; need(clip(a.requirement), 'Describe what is needed.');
      const lead = a.leadId ? await c.get('user', a.leadId, 'Project lead') : null; if (lead) need(['Project Lead', 'Manager', 'CTO'].includes(lead.role), 'The lead must be a Project Lead, Manager or CTO.');
      need(Number.isInteger(Number(a.qty)), 'Quantity must be a whole number.');
      const p = await c.put('project', { id: await c.id(`P${today().slice(2, 4)}`, 3), customerId: cu?.id || null, productId: pr.id, flowId: fl.id, flow: { id: fl.id, name: fl.name, item: fl.item, look: fl.look, mode: fl.mode, perUnit: !!fl.perUnit, off: fl.off, names: fl.names, checks: fl.checks }, title: clip(a.title, 120) || (cu ? `${pr.name} for ${cu.name}` : pr.name), qty: Math.floor(num(a.qty, 'Quantity', { min: 1, max: 100000 })), requirement: clip(a.requirement, 2000), leadId: lead?.id || null, requiredDate: date(a.requiredDate, 'Required date', true), status: 'Enquiry', stage: stagesOf(fl)[0].key, progress: 0, stageAt: {}, value: 0, gstPct: (await c.settings()).gstPct, trackKey: token() });
      if (lead) await c.note(lead.id, `You lead ${p.id}: ${p.title}`, `project-${p.id}`); need(!fl.perUnit || p.qty <= 500, 'Split orders above 500 units.'); c.say(`Opened ${p.id}, ${fl.name}${cu ? ` for ${cu.name}` : ''}`, p.id); return p;
    },
    async 'project.update'(c, a) {
      const p = await proj(c, a.id); const was = p.leadId;
      if ('title' in a) p.title = clip(a.title, 120) || p.title; if ('requirement' in a) p.requirement = clip(a.requirement, 2000);
      if ('leadId' in a) { if (a.leadId) need(['Project Lead', 'Manager', 'CTO'].includes((await c.get('user', a.leadId, 'Person')).role), 'The lead must be a Project Lead, Manager or CTO.'); p.leadId = a.leadId || null; }
      if ('committedDate' in a && a.committedDate !== p.committedDate) { need(['CEO', 'CTO', 'CMO', 'Manager'].includes(c.user.role), 'Only the CEO, CTO, CMO or Manager can change the date promised to the customer.', 403); (p.dateHistory ||= []).push({ from: p.committedDate, to: a.committedDate, by: c.user.id, ts: nowISO(), why: clip(a.why, 200) }); p.committedDate = date(a.committedDate, 'Delivery date', true); }
      await c.put('project', p); if (p.leadId && p.leadId !== was) await c.note(p.leadId, `You lead ${p.id}: ${p.title}`, `project-${p.id}`); c.say(`Updated project details`, p.id); return p;
    },
    async 'project.state'(c, a) {
      const p = await c.get('project', a.id, 'Project'); need(['On hold', 'Resume', 'Cancelled'].includes(a.state), 'Unknown state.'); need(clip(a.reason).length > 4, 'Give a reason.'); need(p.status !== 'Cancelled', 'This project is already cancelled.');
      if (a.state === 'Resume') { p.status = p.heldFrom || 'Enquiry'; delete p.heldFrom; } else { if (p.status !== 'On hold') p.heldFrom = p.status; p.status = a.state; }
      if (a.state === 'Cancelled') for (const r of (await c.all('reservation')).filter((r) => r.projectId === p.id)) await c.put('reservation', { ...r, qty: r.issued });
      await c.put('project', p); c.say(`${a.state === 'Resume' ? 'Resumed' : a.state} — ${clip(a.reason, 200)}`, p.id); return p;
    },
    // --- proposal
    async 'proposal.save'(c, a) {
      const p = await proj(c, a.projectId); need(!p.confirmedAt, 'The order is already confirmed.');
      const mine = (await c.all('proposal')).filter((x) => x.projectId === p.id); const old = a.id ? await c.get('proposal', a.id, 'Proposal') : null;
      if (old) need(old.projectId === p.id && old.status === 'Draft', 'Only a draft for this project can be edited. Write a new revision.'); else need(!mine.some((x) => x.status === 'Draft'), 'There is already a draft for this project.');
      const items = (a.items || []).filter((i) => clip(i.desc)).map((i) => ({ desc: clip(i.desc, 200), qty: num(i.qty, 'Quantity', { min: 0.01 }), price: num(i.price, 'Price') })); const rc = a.recurring && Number(a.recurring.amount) > 0 ? { amount: num(a.recurring.amount, 'Recurring price'), every: num(a.recurring.every, 'Billing period', { min: 1, max: 60 }), months: num(a.recurring.months, 'Contract length', { min: 1, max: 120 }), visits: Math.floor(num(a.recurring.visits || 0, 'Planned visits', { max: 365 })), sla: a.recurring.sla === 'Priority' ? 'Priority' : 'Standard' } : null; if (rc) need(rc.months % rc.every === 0, 'The contract length must be a whole number of billing periods.'); need(!rc || has(p, 'service'), 'This project type has no contract stage, so it cannot bill by period.'); need(rc || !has(p, 'service'), 'Enter the recurring price and contract length.'); need(items.length || rc, 'Add at least one line to the proposal.');
      const terms = (a.terms || []).map((m) => ({ label: clip(m.label, 40), pct: num(m.pct, 'Payment share', { min: 0, max: 100 }), trigger: KEYS.includes(m.trigger) ? m.trigger : 'delivery' })).filter((m) => m.pct > 0); need(!items.length || r2(sum(terms, (m) => m.pct)) === 100, 'Payment shares must add up to 100%.'); for (const m of terms) need(m.trigger === 'advance' || has(p, m.trigger), `This project type has no “${LIB.find((s) => s.key === m.trigger).name}” stage to tie a payment to.`);
      const discountPct = num(a.discountPct || 0, 'Discount', { max: 100 }), sub = r2(sum(items, (i) => i.qty * i.price)), value = r2(sub * (1 - discountPct / 100));
      const x = await c.put('proposal', { ...old, id: old?.id || await c.id('PR'), projectId: p.id, rev: old?.rev || mine.length + 1, status: 'Draft', items, terms, discountPct, gstPct: p.gstPct, sub, value, recurring: rc && { ...rc, amount: r2(rc.amount * (1 - discountPct / 100)) }, termValue: rc ? r2(rc.amount * (1 - discountPct / 100) * rc.months / rc.every) : 0, total: r2((value + (rc ? r2(rc.amount * (1 - discountPct / 100) * rc.months / rc.every) : 0)) * (1 + p.gstPct / 100)), leadWeeks: num(a.leadWeeks || 0, 'Lead time', { max: 200 }), validUntil: date(a.validUntil, 'Valid until'), scope: clip(a.scope, 3000) });
      c.say(`${old ? 'Edited' : 'Wrote'} proposal ${x.id} revision ${x.rev}`, p.id, x.total); return x;
    },
    async 'proposal.submit'(c, a) {
      const x = await c.get('proposal', a.id, 'Proposal'); need(x.status === 'Draft', 'Only a draft can be submitted.'); const s = await c.settings(); x.status = 'Awaiting approval'; await c.put('proposal', x);
      await askApproval(c, { kind: 'proposal', refId: x.id, projectId: x.projectId, title: `Proposal ${x.id} rev ${x.rev}${x.discountPct ? `, ${x.discountPct}% discount` : ''}`, amount: x.total, role: x.discountPct > s.discountLimit ? 'CEO' : 'CMO' }); c.say(`Sent proposal ${x.id} for approval`, x.projectId, x.total); return x;
    },
    async 'proposal.sent'(c, a) { const x = await c.get('proposal', a.id, 'Proposal'); need(x.status === 'Approved', 'The proposal must be approved before it goes out.', 409); x.status = 'Sent'; x.sentOn = date(a.date || today(), 'Sent date'); await c.put('proposal', x); c.say(`Sent proposal ${x.id} rev ${x.rev} to the customer`, x.projectId); return x; },
    async 'proposal.outcome'(c, a) {
      const x = await c.get('proposal', a.id, 'Proposal'); need(x.status === 'Sent', 'Record the answer after the proposal has been sent.'); need(['Accepted', 'Revise', 'Lost'].includes(a.outcome), 'Choose the customer’s answer.');
      x.status = a.outcome === 'Accepted' ? 'Accepted' : a.outcome === 'Revise' ? 'Revision asked' : 'Lost'; x.answer = clip(a.remarks); await c.put('proposal', x);
      const p = await c.get('project', x.projectId, 'Project'); if (a.outcome === 'Accepted') p.value = r2(x.value + (x.termValue || 0)); if (a.outcome === 'Lost') p.status = 'Lost'; await c.put('project', p); c.say(`Customer answer: ${x.status}${x.answer ? ` — ${x.answer}` : ''}`, p.id); return x;
    },
    async 'order.confirm'(c, a) {
      const p = await proj(c, a.projectId); need(!p.confirmedAt, 'This order is already confirmed.'); await gate(c, p, ['onboard', 'proposal'], {}); const sold = has(p, 'proposal');
      need(clip(a.poNo), sold ? 'Enter the customer’s order number, or how they confirmed.' : 'Say who approved the start.'); if (!sold) need(['CEO', 'CTO', 'CMO'].includes(c.user.role) || p.customerId, 'The CEO, CTO or CMO approves work without a customer order.', 403); const x = (await c.all('proposal')).filter((x) => x.projectId === p.id && x.status === 'Accepted').at(-1);
      need(date(a.committedDate, 'Delivery date') >= date(a.poDate, 'Order date'), 'The promised delivery cannot be before the order date.');
      Object.assign(p, { customerPo: clip(a.poNo, 60), customerPoDate: date(a.poDate, 'Order date'), committedDate: date(a.committedDate, 'Delivery date'), confirmedAt: nowISO(), status: 'Active', value: x ? r2(x.value + (x.termValue || 0)) : 0, gstPct: x?.gstPct ?? p.gstPct }); await c.put('project', p);
      if (x) await newReceivables(c, p, x.terms, x.value); if (x?.value && x.terms.some((t) => t.trigger === 'advance')) await c.note(['role:Finance'], `Raise the first invoice for ${p.id}`, `project-${p.id}`); await c.note([p.leadId, 'role:CTO'], `Order confirmed: ${p.id} ${p.title}`, `project-${p.id}`); c.say(`${sold ? 'Order confirmed' : 'Start approved'}: ${p.customerPo}`, p.id, x?.total); return p;
    },
    // --- money in
    async 'receivable.invoice'(c, a) {
      const r = await c.get('receivable', a.id, 'Payment'); need(!r.cancelled && r.amount > 0, 'This instalment is cancelled or has no amount due.', 409);
      need(!r.invoiceNo, 'An invoice is already recorded.'); const no = clip(a.invoiceNo, 40); need(/^[A-Za-z0-9/-]{1,16}$/.test(no), 'GST invoice numbers use letters, digits, “/” and “-”, up to 16 characters.');
      need(!(await c.all('invoice')).some((i) => i.direction === 'Sales' && i.number.toLowerCase() === no.toLowerCase()), 'That invoice number is already used.', 409); const p = await c.get('project', r.projectId, 'Project');
      need(!['Cancelled','Lost'].includes(p.status), 'Closed projects cannot be invoiced.', 409);
      need(r.trigger === 'period' || isDue(p, r), `This payment is due after “${stageOf(p, r.trigger).name}”.`, 409);
      const invoiceDate = date(a.date, 'Invoice date'), due = date(a.due, 'Due date');
      need(due >= invoiceDate, 'The due date cannot be before the invoice date.');
      if (r.trigger === 'period') r.periodStart ||= r.due;
      Object.assign(r, { invoiceNo: no, invoiceDate, due });
      await c.put('receivable', r); const taxable = r2(r.amount / (1 + p.gstPct / 100));
      await c.put('invoice', { id: await c.id('IN'), direction: 'Sales', number: no, date: r.invoiceDate, due: r.due, customerId: p.customerId, projectId: p.id, receivableId: r.id, taxable, gst: r2(r.amount - taxable), total: r.amount, status: 'Raised' }); c.say(`Raised invoice ${no} for ${r.label.toLowerCase()}`, p.id, r.amount); return r;
    },
    async 'receivable.receive'(c, a) {
      const r = await c.get('receivable', a.id, 'Payment'); need(!r.cancelled && r.invoiceNo, 'Record an active invoice first.'); const amount = r2(num(a.amount, 'Amount', { min: 0.01 })); need(amount <= r2(r.amount - received(r)), `Only ${inr(r.amount - received(r))} is still due.`); need(clip(a.ref), 'Enter the bank reference.');
      need(!(await c.all('receivable')).some((x) => x.receipts.some((y) => y.ref?.toUpperCase() === clip(a.ref, 80).toUpperCase())), 'That bank reference is already recorded.', 409);
      const receivedOn = date(a.date, 'Received on');
      need(receivedOn <= today(), 'A receipt cannot be recorded in the future.');
      r.receipts.push({ amount, date: receivedOn, ref: clip(a.ref, 80), mode: clip(a.mode, 20), by: c.user.id }); await c.put('receivable', r); const full = received(r) >= r.amount;
      for (const i of (await c.all('invoice')).filter((i) => i.receivableId === r.id)) await c.put('invoice', { ...i, status: full ? 'Paid' : 'Part paid' }); const p = await c.get('project', r.projectId, 'Project');
      if (full && r.trigger === 'advance') await c.note([p.leadId, 'role:Manager', 'role:CTO'], `Advance received for ${p.id}. Purchasing can start once the plan is approved.`, `project-${p.id}`, `adv-${r.id}`); c.say(`Received ${full ? 'full' : 'part'} ${r.label.toLowerCase()} payment`, p.id, amount); return r;
    },
    // --- design discussion
    async 'design.save'(c, a) {
      const p = await proj(c, a.projectId); const old = a.id ? await c.get('design', a.id, 'Design review') : null; if (old) need(old.status !== 'Approved', 'This review is already approved. Open a new one for changes.'); need(clip(a.title), 'Give the review a title.');
      const x = await c.put('design', { status: 'Open', points: [], ...old, id: old?.id || await c.id('DR'), projectId: p.id, title: clip(a.title, 120), date: date(a.date, 'Meeting date', true), people: clip(a.people, 300), brief: clip(a.brief, 3000), change: !!a.change });
      if (!old) await c.note([p.leadId, 'role:CTO'], `Design discussion opened: ${x.title}`, `project-${p.id}`); c.say(`${old ? 'Updated' : 'Opened'} design discussion “${x.title}”`, p.id); return x;
    },
    async 'design.point'(c, a) {
      const x = await c.get('design', a.id, 'Design review'); need(x.status !== 'Approved', 'This review is already approved.');
      if (a.settle) { const pt = x.points.find((q) => q.id === a.settle); need(pt, 'Point not found.'); need(clip(a.answer), 'Write the decision.'); Object.assign(pt, { answer: clip(a.answer, 1000), by2: c.user.id, at2: nowISO() }); c.say(`Decided: ${pt.text.slice(0, 80)}`, x.projectId); }
      else { need(clip(a.text), 'Write the point.'); x.points.push({ id: `q${x.points.length + 1}`, text: clip(a.text, 1000), by: c.user.id, at: nowISO() }); if (x.status === 'Changes asked') x.status = 'Open'; c.say(`Raised design point: ${clip(a.text, 80)}`, x.projectId); }
      return c.put('design', x);
    },
    async 'design.decide'(c, a) {
      const x = await c.get('design', a.id, 'Design review'); need(x.status !== 'Approved', 'Already approved.'); const open = x.points.filter((q) => !q.answer).length;
      if (a.approve) { need(!open, `${open} open; every point needs a decision.`, 409); need(clip(a.customerSignoff), 'Record how the customer agreed (email, meeting or drawing sign-off).'); Object.assign(x, { status: 'Approved', customerSignoff: clip(a.customerSignoff, 300), approvedBy: c.user.id, approvedAt: nowISO() }); } else { need(clip(a.remarks), 'Say what must change.'); x.status = 'Changes asked'; x.points.push({ id: `q${x.points.length + 1}`, text: clip(a.remarks, 1000), by: c.user.id, at: nowISO() }); }
      await c.put('design', x); c.say(a.approve ? `Approved design “${x.title}”` : `Asked for design changes on “${x.title}”`, x.projectId); return x;
    },
    // --- production plan: explode the BOM, reserve stock, list what is short
    async 'plan.build'(c, a) {
      const p = await proj(c, a.projectId); await gate(c, p, ['order'], {}); const old = (await c.all('plan')).find((x) => x.projectId === p.id); need(old?.status !== 'Approved', 'The plan is already approved.');
      const product = await c.get('product', p.productId, 'Product'), comps = await c.all('component'), rs = await c.all('reservation'), s = await c.settings();
      const lines = [], add = (componentId, required, extra) => { const k = comps.find((x) => x.id === componentId); need(k, `Component ${componentId} is missing from the component list.`); const has = lines.find((l) => l.componentId === componentId); if (has) { has.required = r2(has.required + required); return; } lines.push({ componentId, name: k.name, category: k.category, uom: k.uom || 'nos', required: r2(required), price: k.price || 0, service: !!k.service, ...extra }); };
      for (const b of product.bom || []) add(b.componentId, b.qty * p.qty); for (const e of a.extra || []) if (e.componentId) add(e.componentId, num(e.qty, 'Extra quantity', { min: 0.001 }), { extra: true }); need(lines.length || !has(p, 'procure') || !flowOf(p).perUnit, 'This offering has no parts list yet. Add it under Offerings, or add parts to this plan.');
      let lead = 0; for (const l of lines) { if (l.service) { l.inStock = l.required; l.short = 0; continue; } const k = comps.find((x) => x.id === l.componentId); l.inStock = Math.max(0, r2(Math.min(l.required, (k.onHand || 0) - reservedFor(rs, l.componentId, p.id)))); l.short = r2(l.required - l.inStock); if (l.short > 0) lead = Math.max(lead, k.leadDays ?? 7); }
      const start = maxDate(date(a.start, 'Start date', true), today()), kitDate = lead ? addWorkdays(start, lead + s.bufferDays, s.workdays) : start;
      const x = await c.put('plan', { id: old?.id || await c.id('PL'), projectId: p.id, status: 'Draft', start, kitDate, lines, extra: a.extra || [], materialCost: r2(sum(lines, (l) => l.required * l.price)) }); c.say(`Built the plan${lines.length ? `: ${lines.length} parts, ${lines.filter((l) => l.short > 0).length} short` : ''}`, p.id); return x;
    },
    async 'plan.approve'(c, a) {
      const x = await c.get('plan', a.id, 'Plan'), p = await proj(c, x.projectId); need(x.status === 'Draft', 'Already approved.'); await gate(c, p, ['advance', 'design'], a);
      const s = await c.settings(), comps = await c.all('component'), rs = await c.all('reservation'), product = await c.get('product', p.productId, 'Product');
      need(!has(p, 'testing') || product.tests?.length,
        'Define checks in Offerings before approving a plan that requires testing.', 409);
      need(!has(p, 'assembly') || product.steps?.length,
        'Define the build steps in Offerings before approving this plan.', 409);
      // stock may have moved since the draft: check again, then reserve
      for (const l of x.lines.filter((l) => !l.service)) { const k = comps.find((y) => y.id === l.componentId); l.inStock = Math.max(0, r2(Math.min(l.required, (k.onHand || 0) - reservedFor(rs, l.componentId, p.id)))); l.short = r2(l.required - l.inStock); await reserve(c, p.id, l.componentId, l.inStock); }
      Object.assign(x, { status: 'Approved', approvedBy: c.user.id, approvedAt: nowISO() }); await c.put('plan', x);
      // one draft purchase per vendor for everything short
      const short = x.lines.filter((l) => l.short > 0), byVendor = {}; for (const l of short) (byVendor[comps.find((k) => k.id === l.componentId).vendorId || 'none'] ||= []).push(l);
      for (const [v, ls] of Object.entries(byVendor)) { const lines = ls.map((l) => ({ componentId: l.componentId, name: l.name, qty: l.short, uom: l.uom, price: l.price, got: 0, rejected: 0 })); await c.put('purchase', { id: await c.id('PO'), projectId: p.id, costCentre: p.id, vendorId: v === 'none' ? null : v, status: 'Draft', lines, amount: r2(sum(lines, (l) => l.qty * l.price)), quotes: [], needBy: x.kitDate, auto: true }); }
      // tasks from the product's template, with dates that follow their order
      const made = {}, shortCats = new Set(short.map((l) => l.category)); for (const t of product.template || []) { if (t.onlyIfShort && !t.onlyIfShort.some((k) => shortCats.has(k))) continue; const preds = (t.after || []).map((k) => made[k]).filter(Boolean); const start = maxDate(t.needsKit ? x.kitDate : x.start, ...preds.map((q) => q.due)); made[t.key] = await c.put('task', { id: await c.id('T'), projectId: p.id, title: t.title, wp: t.wp, stage: t.stage, start, due: addWorkdays(start, t.days, s.workdays), after: preds.map((q) => q.id), assigneeId: null, status: 'To do' }); }
      const n = s.autoAssign ? await autoAssign(c, Object.values(made)) : 0;
      // one build record per unit
      const no = await c.all('unit'), want = !['assembly', 'testing', 'qc'].some((k) => has(p, k)) ? 0 : flowOf(p).perUnit ? p.qty : 1; for (let i = 0; i < want; i++) if (no.filter((u) => u.projectId === p.id).length < want) await c.put('unit', { id: await c.id(product.serialPrefix || 'UNIT'), projectId: p.id, productId: product.id, round: 1, steps: (product.steps || []).map((title) => ({ title })), serials: [], info: {} });
      if (short.length) await c.note(['role:Admin', 'role:Manager'], `Draft purchases are ready for ${p.id}`, `project-${p.id}`); c.say(`Approved the plan: ${Object.keys(byVendor).length} purchases drafted, ${Object.keys(made).length} tasks created, ${n} assigned`, p.id); return x;
    },
    // --- tasks
    async 'task.save'(c, a) {
      const old = a.id ? await c.get('task', a.id, 'Task') : null, p = await proj(c, old?.projectId || a.projectId); need(clip(a.title), 'Give the task a title.'); const start = date(a.start, 'Start date'), due = date(a.due, 'Due date'); need(due >= start, 'The due date is before the start date.');
      if (a.assigneeId) need((await c.get('user', a.assigneeId, 'Person')).active !== false, 'That person’s account is closed.'); if (c.user.role === 'Engineer') need(!a.assigneeId || a.assigneeId === c.user.id || old?.assigneeId === a.assigneeId, 'Engineers can take tasks themselves. Ask the project lead to assign other people.', 403);
      const t = await c.put('task', { status: 'To do', after: [], ...old, id: old?.id || await c.id('T'), projectId: p.id, title: clip(a.title, 200), wp: (await c.settings()).skills.includes(a.wp) ? a.wp : old?.wp || (await c.settings()).skills[0], details: clip(a.details, 2000), start, due, assigneeId: a.assigneeId || null }); if (t.assigneeId && t.assigneeId !== old?.assigneeId) await c.note(t.assigneeId, `New task: ${t.title}`, `project-${p.id}`); c.say(`${old ? 'Updated' : 'Added'} task “${t.title}”`, p.id); return t;
    },
    async 'task.autoassign'(c, a) { await proj(c, a.projectId); const n = await autoAssign(c, (await c.all('task')).filter((t) => t.projectId === a.projectId)); need(n, 'No open task matches anyone’s skills. Add skills under People, or assign by hand.'); c.say(`Assigned ${n} tasks by skill and workload`, a.projectId); return { n }; },
    async 'task.status'(c, a) {
      const t = await c.get('task', a.id, 'Task'); await proj(c, t.projectId); need(['To do', 'Doing', 'Blocked', 'Done'].includes(a.status), 'Unknown status.'); if (['Engineer', 'Technician', 'Admin'].includes(c.user.role)) need(t.assigneeId === c.user.id, 'This task belongs to someone else.', 403);
      if (a.status === 'Done' || a.status === 'Doing') { const wait = (await c.all('task')).filter((x) => t.after.includes(x.id) && x.status !== 'Done'); need(!wait.length, `“${wait[0]?.title}” has to finish first.`, 409); } if (a.status === 'Blocked') need(clip(a.reason), 'Say what is blocking the task.');
      t.status = a.status; t.blocked = a.status === 'Blocked' ? clip(a.reason, 300) : null; if (a.status === 'Doing') t.startedAt ||= nowISO(); t.doneAt = a.status === 'Done' ? nowISO() : null; await c.put('task', t); const p = await c.get('project', t.projectId, 'Project');
      if (t.blocked) await c.note([p.leadId, 'role:Manager'], `Blocked: ${t.title} — ${t.blocked}`, `project-${p.id}`); if (a.status === 'Done') for (const n of (await c.all('task')).filter((x) => x.after.includes(t.id) && x.assigneeId && x.status === 'To do')) if ((await c.all('task')).filter((x) => n.after.includes(x.id)).every((x) => x.status === 'Done')) await c.note(n.assigneeId, `You can start: ${n.title}`, `project-${p.id}`, `go-${n.id}`);
      c.say(`${{ 'To do': 'Reopened', Doing: 'Started', Blocked: 'Blocked', Done: 'Finished' }[a.status]} “${t.title}”${t.blocked ? ` — ${t.blocked}` : ''}`, p.id); return t;
    },
    // --- purchasing
    async 'purchase.save'(c, a) {
      const old = a.id ? await c.get('purchase', a.id, 'Purchase') : null; if (old) need(old.status === 'Draft', 'Only a draft can be edited.'); if (a.projectId) await proj(c, a.projectId); const comps = await c.all('component');
      const lines = (a.lines || []).filter((l) => l.componentId).map((l) => { const k = comps.find((x) => x.id === l.componentId); need(k, 'Pick each part from the component list.'); return { componentId: k.id, name: k.name, uom: k.uom || 'nos', qty: num(l.qty, 'Quantity', { min: 0.001 }), price: num(l.price, 'Price'), got: 0, rejected: 0 }; }); need(lines.length, 'Add at least one part.'); if (a.vendorId) await c.get('vendor', a.vendorId, 'Vendor');
      const x = await c.put('purchase', { quotes: [], ...old, id: old?.id || await c.id('PO'), projectId: old?.projectId ?? (a.projectId || null), costCentre: old?.projectId || a.projectId || clip(a.costCentre, 40) || 'R&D', vendorId: a.vendorId || null, status: 'Draft', lines, amount: r2(sum(lines, (l) => l.qty * l.price)), needBy: date(a.needBy, 'Needed by', true) }); c.say(`${old ? 'Edited' : 'Drafted'} purchase ${x.id}`, x.projectId, x.amount); return x;
    },
    async 'purchase.quote'(c, a) { const x = await c.get('purchase', a.id, 'Purchase'); need(x.status === 'Draft', 'Quotes can be added while the purchase is a draft.'); const v = await c.get('vendor', a.vendorId, 'Vendor'); x.quotes = x.quotes.filter((q) => q.vendorId !== v.id).concat({ vendorId: v.id, amount: num(a.amount, 'Quoted amount', { min: 0.01 }), leadDays: num(a.leadDays, 'Lead time', { max: 365 }), date: today() }); await c.put('purchase', x); c.say(`Recorded a quote from ${v.name} for ${x.id}`, x.projectId, a.amount); return x; },
    async 'purchase.submit'(c, a) {
      const x = await c.get('purchase', a.id, 'Purchase'); need(x.status === 'Draft', 'Already submitted.'); need(x.vendorId, 'Choose a vendor first.'); need(x.amount > 0, 'Enter prices before asking for approval.'); if (x.projectId) await gate(c, await proj(c, x.projectId), ['advance'], a); const s = await c.settings(), v = await c.get('vendor', x.vendorId, 'Vendor'); x.status = 'Awaiting approval'; await c.put('purchase', x);
      await askApproval(c, { kind: 'purchase', refId: x.id, projectId: x.projectId, title: `${x.id} to ${v.name}`, amount: x.amount, role: x.amount <= s.managerLimit ? 'Manager' : x.amount <= s.ctoLimit ? 'CTO' : 'CEO' }); c.say(`Sent ${x.id} for approval`, x.projectId, x.amount); return x;
    },
    async 'purchase.order'(c, a) { const x = await c.get('purchase', a.id, 'Purchase'); need(x.status === 'Approved', 'The purchase must be approved before ordering.', 409); Object.assign(x, { status: 'Ordered', vendorRef: clip(a.vendorRef, 60), orderedOn: date(a.orderedOn, 'Order date'), expected: date(a.expected, 'Expected date') }); need(x.expected >= x.orderedOn, 'The expected date is before the order date.'); await c.put('purchase', x); c.say(`Ordered ${x.id}, expected ${x.expected}`, x.projectId); return x; },
    async 'purchase.eta'(c, a) { const x = await c.get('purchase', a.id, 'Purchase'); need(['Ordered', 'Part received'].includes(x.status), 'This purchase is not on order.'); const was = x.expected; x.expected = date(a.expected, 'Expected date'); x.tracking = clip(a.tracking, 120) || x.tracking; await c.put('purchase', x); c.say(`${x.id} now expected ${x.expected} (was ${was})`, x.projectId); return x; },
    async 'purchase.receive'(c, a) {
      const x = await c.get('purchase', a.id, 'Purchase'); need(['Ordered', 'Part received'].includes(x.status), 'This purchase is not on order.'); let n = 0;
      for (const [i, l] of x.lines.entries()) { const ok = num(a.lines?.[i]?.ok || 0, 'Accepted quantity'), bad = num(a.lines?.[i]?.bad || 0, 'Rejected quantity'); if (!ok && !bad) continue; need(r2(l.got + ok + bad) <= l.qty, `More ${l.name} received than ordered.`); l.got = r2(l.got + ok); l.rejected = r2(l.rejected + bad); n++; if (ok) { const k = await stockMove(c, l.componentId, ok, `Received on ${x.id}`, x.projectId); k.price = l.price || k.price; k.vendorId ||= x.vendorId; await c.put('component', k); if (x.projectId && (await c.get('project', x.projectId)).status !== 'Cancelled') await reserve(c, x.projectId, l.componentId, ok); } }
      need(n, 'Enter what arrived.'); x.status = x.lines.every((l) => l.got >= l.qty) ? 'Received' : 'Part received'; if (x.status === 'Received') x.receivedOn = today(); await c.put('purchase', x); const rej = sum(x.lines, (l) => l.rejected); if (rej) await c.note(['role:Admin'], `${rej} rejected on ${x.id}. Ask the vendor for replacements.`, 'purchases'); c.say(`${x.status === 'Received' ? 'Received all of' : 'Received part of'} ${x.id}${a.remarks ? ` — ${clip(a.remarks, 120)}` : ''}`, x.projectId); return x;
    },
    async 'purchase.cancel'(c, a) { const x = await c.get('purchase', a.id, 'Purchase'); need(!['Received', 'Part received', 'Cancelled'].includes(x.status), 'Parts have already arrived, so this cannot be cancelled.'); need(clip(a.reason), 'Give a reason.'); x.status = 'Cancelled'; await c.put('purchase', x); for (const q of (await c.all('approval')).filter((q) => q.refId === x.id && q.status === 'Waiting')) await c.put('approval', { ...q, status: 'Withdrawn' }); c.say(`Cancelled ${x.id} — ${clip(a.reason, 120)}`, x.projectId); return x; },
    // --- approvals
    async 'approval.decide'(c, a) {
      const q = await c.get('approval', a.id, 'Approval'); need(q.status === 'Waiting', 'This has already been decided.');
      if (q.kind === 'receipt') return decideReversal(c, q, a);
      need(mayDecide(c.user, q), `This needs the ${q.role}.`, 403);
      need(a.approve == null || typeof a.approve === 'boolean', 'Choose Approve or Reject.'); if (!a.approve) need(clip(a.remarks), 'Say why it is rejected.');
      Object.assign(q, { status: a.approve ? 'Approved' : 'Rejected', decidedBy: c.user.id, decidedAt: nowISO(), remarks: clip(a.remarks, 300) }); await c.put('approval', q); const x = await c.get(q.kind, q.refId, 'Record'); x.status = a.approve ? 'Approved' : 'Draft'; if (!a.approve) x.sentBack = q.remarks; else delete x.sentBack; await c.put(q.kind, x); await c.note(q.askedBy, `${q.status}: ${q.title}${q.remarks ? ` — ${q.remarks}` : ''}`, q.projectId ? `project-${q.projectId}` : 'purchases'); if (a.approve && q.kind === 'purchase') await c.note('role:Admin', `Place the order: ${q.title}`, 'purchases'); c.say(`${q.status} ${q.title}${q.askedBy === c.user.id ? ' (own request, no higher level)' : ''}${q.remarks ? ` — ${q.remarks}` : ''}`, q.projectId, q.amount); return q;
    },
    // --- stock, parts, products, vendors
    async 'component.save'(c, a) { const old = (await c.all('component')).find((x) => x.id === a.id); need(clip(a.name), 'Name the component.'); const cost = SEES_COST.includes(c.user.role); const x = await c.put('component', { onHand: 0, price: 0, ...old, id: old?.id || await c.id('CMP'), name: clip(a.name, 200), category: clip(a.category, 60) || 'Miscellaneous', uom: clip(a.uom, 12) || 'nos', mpn: clip(a.mpn, 80), minStock: num(a.minStock || 0, 'Minimum stock'), leadDays: num(a.leadDays || 0, 'Lead time', { max: 365 }), location: clip(a.location, 60), vendorId: 'vendorId' in a ? a.vendorId || null : old?.vendorId || null, service: !!a.service, ...(cost && a.price !== undefined && a.price !== '' ? { price: num(a.price, 'Price') } : {}) }); c.say(`${old ? 'Updated' : 'Added'} component ${x.name}`); return x; },
    async 'stock.adjust'(c, a) { const k = await c.get('component', a.id, 'Component'); const to = num(a.counted, 'Counted quantity');
      need(to >= r2(reservedFor(await c.all('reservation'), k.id)), 'The count is below reserved stock. Resolve the reservations first.', 409);
      need(clip(a.reason), 'Give a reason.'); const diff = r2(to - (k.onHand || 0)); need(diff, 'The count matches the record already.'); await stockMove(c, k.id, diff, `Count: ${clip(a.reason, 100)}`); c.say(`Corrected stock of ${k.name} by ${diff > 0 ? '+' : ''}${diff} — ${clip(a.reason, 100)}`); return k; },
    async 'product.save'(c, a) { const old = a.id ? await c.get('product', a.id, 'Product') : null; need(clip(a.name), 'Name the offering.'); const fl = await c.get('flow', a.flowId || old?.flowId, 'Project type'); const comps = await c.all('component'); const bom = a.bom ? a.bom.filter((b) => b.componentId).map((b) => { need(comps.some((k) => k.id === b.componentId), 'Pick each part from the component list.'); return { componentId: b.componentId, qty: num(b.qty, 'Quantity', { min: 0.001 }) }; }) : old?.bom || []; const base = old || (await c.all('product')).find((x) => x.id === a.copyFrom); const x = await c.put('product', { template: base?.template || [], tests: base?.tests || [], info: base?.info || [], ...old, flowId: fl.id, ...(a.listPrice !== undefined && SEES_SELL.includes(c.user.role) ? { listPrice: num(a.listPrice || 0, 'List price'), recurring: { every: num(a.every || 12, 'Billing period', { min: 1, max: 60 }), amount: num(a.recurring || 0, 'Recurring price') } } : {}), ...(a.info !== undefined ? { info: String(a.info).split('\n').map((s) => clip(s, 40)).filter(Boolean).slice(0, 12) } : {}), ...(a.template ? { template: tasksFrom(a.template) } : {}), id: old?.id || await c.id('PD'), name: clip(a.name, 120), code: clip(a.code, 20), revision: clip(a.revision, 10) || 'R1', serialPrefix: clip(a.serialPrefix, 12).replace(/[^A-Za-z0-9]/g, '') || old?.serialPrefix || 'ITEM', bom, steps: a.steps ? a.steps.map((s) => clip(s, 200)).filter(Boolean) : old?.steps || base?.steps || [], ...(a.tests ? { tests: a.tests.filter((t) => clip(t.param)).map((t) => (t.kind === 'check' ? { kind: 'check', param: clip(t.param, 120) } : { kind: 'reading', param: clip(t.param, 60), unit: clip(t.unit, 12), fullScale: num(t.fullScale, `Full scale of ${clip(t.param, 40)}`, { min: 0.001 }), tolPct: num(t.tolPct, `Allowed error of ${clip(t.param, 40)}`, { min: 0.001, max: 100 }) })) } : {}) }); c.say(`${old ? 'Updated' : 'Added'} offering ${x.name}`); return x; },
    async 'vendor.save'(c, a) { const old = a.id ? await c.get('vendor', a.id, 'Vendor') : null; need(clip(a.name), 'Vendor name is needed.'); const key = (s) => s.toLowerCase().replace(/[^a-z0-9]/g, ''); need(!(await c.all('vendor')).some((v) => v.id !== old?.id && key(v.name) === key(a.name)), 'A vendor with this name already exists.', 409); const g = clip(a.gstin, 15).toUpperCase(); if (g) need(gstinStatus(g) === 'ok', 'That GSTIN is not valid. Check all 15 characters.'); const v = await c.put('vendor', { ...old, id: old?.id || await c.id('VN'), name: clip(a.name, 120), kind: clip(a.kind, 40), overseas: !!a.overseas, contact: clip(a.contact, 80), phone: clip(a.phone, 30), email: clip(a.email, 120), gstin: g, address: clip(a.address), termsDays: num(a.termsDays || 0, 'Payment days', { max: 365 }), rating: a.rating ? num(a.rating, 'Rating', { min: 1, max: 5 }) : old?.rating || null, remarks: clip(a.remarks) }); c.say(`${old ? 'Updated' : 'Added'} vendor ${v.name}`); return v; },
    // --- vendor invoices: matched against the order and what actually arrived
    async 'invoice.approve'(c, a) { const i = await c.get('invoice', a.id, 'Invoice'); need(i.direction === 'Purchase' && ['Matched', 'Mismatch', 'Checked'].includes(i.status), 'This invoice is not waiting for approval.');
      need(canCheckBill(c.user, i), 'The person who entered or corrected an invoice cannot approve it.', 403);
      need(a.expectedRevision == null || (i.revision || 0) === a.expectedRevision,
        'This bill has changed. Refresh before approving it.', 409);
      need(a.approve == null || typeof a.approve === 'boolean', 'Choose Approve or Reject.'); if (!a.approve || i.status !== 'Matched') need(clip(a.remarks), 'Add a remark explaining your decision.'); Object.assign(i, { status: a.approve ? 'Approved' : 'Rejected', approvedBy: c.user.id, remarks: clip(a.remarks, 300) }); await c.put('invoice', i); if (a.approve) await c.note('role:Finance', `Pay invoice ${i.number} by ${i.due}`, 'invoices'); c.say(`${i.status} vendor invoice ${i.number}${i.remarks ? ` — ${i.remarks}` : ''}`, i.projectId, i.total); return i; },
    async 'invoice.pay'(c, a) { const i = await c.get('invoice', a.id, 'Invoice'); need(i.status === 'Approved', 'The invoice must be approved before payment.', 409); need(i.approvedBy !== c.user.id, 'The approver cannot also make the payment.', 403); need(clip(a.ref), 'Enter the bank reference.');
      need(date(a.date, 'Paid on') <= today(), 'A payment cannot be recorded in the future.');
      need(!(await c.all('invoice')).some(previous => previous.payRef?.toUpperCase() === clip(a.ref, 80).toUpperCase()), 'That payment reference is already recorded.', 409);
      Object.assign(i, { status: 'Paid', paidOn: date(a.date, 'Paid on'), payRef: clip(a.ref, 80) }); await c.put('invoice', i); c.say(`Paid vendor invoice ${i.number}`, i.projectId, i.total); return i; },
    // --- assembly
    async 'kit.issue'(c, a) {
      const p = await proj(c, a.projectId); need(!p.kitIssuedAt, 'The kit has already been issued.'); need(has(p, 'procure'), 'This project type uses no parts.'); await gate(c, p, ['plan', 'procure'], {}); for (const r of (await c.all('reservation')).filter((r) => r.projectId === p.id && r.qty > r.issued)) { const q = r2(r.qty - r.issued); await stockMove(c, r.componentId, -q, `Issued to ${p.id}`, p.id); await c.put('reservation', { ...r, issued: r.qty }); }
      p.kitIssuedAt = nowISO(); await c.put('project', p); await c.note(['role:Technician', 'role:Engineer'], `Parts kit ready: start building ${p.id}`, `project-${p.id}`, `kit-${p.id}`); c.say('Issued the full parts kit to assembly', p.id); return p;
    },
    async 'unit.step'(c, a) {
      const u = await c.get('unit', a.id, 'Unit'), p = await proj(c, u.projectId); need(p.kitIssuedAt || !usesParts(p, (await c.all('plan')).find((x) => x.projectId === p.id)), 'Issue the parts kit first.', 409); await gate(c, p, ['plan', 'design'], {}); const i = Number(a.step), s = u.steps[i]; need(s, 'Step not found.');
      if (a.undo) { need(s.at, 'This step is not done.'); need(!u.steps.slice(i + 1).some((x) => x.at), 'Undo the later steps first.'); need(!u.qc, 'QC has already looked at this unit.'); u.steps[i] = { title: s.title }; } else { need(!s.at, 'This step is already done.'); need(u.steps.slice(0, i).every((x) => x.at), 'Finish the earlier steps first.', 409); Object.assign(s, { at: nowISO(), by: c.user.id, remark: clip(a.remark, 300) }); }
      await c.put('unit', u); const done = u.steps.every((x) => x.at); if (done && !a.undo) await c.note([p.leadId, 'role:Engineer'], `${u.id}: all steps are done`, `project-${p.id}`, `built-${u.id}-${u.round}`); c.say(`${u.id}: ${a.undo ? 'reopened' : 'finished'} step ${i + 1}, ${s.title}`, p.id); return u;
    },
    async 'unit.serial'(c, a) { const u = await c.get('unit', a.id, 'Unit'); await proj(c, u.projectId); need(!u.qc, 'Accepted units cannot be edited.', 409); if (a.info) { const pr = await c.get('product', u.productId, 'Offering'); u.info ||= {}; for (const k of pr.info || []) if (a.info[k] !== undefined) u.info[k] = clip(a.info[k], 120); } if (clip(a.part)) { need(clip(a.serial), 'Enter the serial number.'); need(!(await c.all('unit')).some((x) => x.serials.some((s) => s.serial === clip(a.serial, 60) && s.part === clip(a.part, 60))), 'That serial is already fitted to a unit.', 409); u.serials.push({ part: clip(a.part, 60), serial: clip(a.serial, 60), by: c.user.id, at: nowISO() }); } await c.put('unit', u); c.say(`${u.id}: recorded ${a.part ? `${clip(a.part, 60)} serial ${clip(a.serial, 60)}` : 'required details'}`, u.projectId); return u; },
    async 'ncr.raise'(c, a) { const u = await c.get('unit', a.unitId, 'Unit'); need(clip(a.problem), 'Describe the problem.'); const p = await c.get('project', u.projectId, 'Project'); const n = await c.put('ncr', { id: await c.id('NCR'), projectId: u.projectId, unitId: u.id, problem: clip(a.problem, 1000), severity: a.severity === 'Major' ? 'Major' : 'Minor', status: 'Open' }); await c.note([p.leadId, 'role:Manager', ...(n.severity === 'Major' ? ['role:CTO'] : [])], `Quality issue on ${u.id}: ${n.problem.slice(0, 80)}`, `project-${p.id}`); c.say(`Raised ${n.id} on ${u.id}: ${n.problem.slice(0, 100)}`, p.id); return n; },
    async 'ncr.close'(c, a) { const n = await c.get('ncr', a.id, 'Issue'); need(n.status === 'Open', 'Already closed.'); need(clip(a.cause) && clip(a.fix), 'Record the cause and the fix.'); Object.assign(n, { status: 'Closed', cause: clip(a.cause, 1000), fix: clip(a.fix, 1000), closedBy: c.user.id, closedAt: nowISO() }); await c.put('ncr', n); c.say(`Closed ${n.id}: ${n.fix.slice(0, 100)}`, n.projectId); return n; },
    // --- test data, validation, QC
    async 'test.save'(c, a) {
      const u = await c.get('unit', a.unitId, 'Unit'), p = await proj(c, u.projectId), pr = await c.get('product', p.productId, 'Product'); need(u.steps.every((s) => s.at), 'Finish the build steps before testing.', 409); need(u.qc?.result !== 'Pass', 'This unit has already passed QC.');
      const checks = (a.checks || []).filter((q) => q.ok === 'yes' || q.ok === 'no' || typeof q.ok === 'boolean').map((q) => { need((pr.tests || []).some((t) => t.param === q.param && t.kind === 'check'), `Unknown check ${q.param}.`); return { param: q.param, ok: q.ok === true || q.ok === 'yes', note: clip(q.note, 300) }; });
      const points = checks.concat((a.points || []).filter((q) => q.ref !== '' && q.meas !== '' && q.ref != null && q.meas != null).map((q) => { need((pr.tests || []).some((t) => t.param === q.param && t.kind === 'reading'), `Unknown measurement ${q.param}.`); return { param: q.param, ref: num(q.ref, 'Reference value', { min: -1e9 }), meas: num(q.meas, 'Measured value', { min: -1e9 }) }; }));
      const rows = (a.rows || []).slice(0, 1200).map((r) => r.slice(0, 8).map((v) => (Number.isFinite(+v) ? +v : 0))); need(points.length || rows.length, 'Record at least one result, or add a data file.'); const x = await c.put('test', { id: await c.id('TS'), projectId: p.id, unitId: u.id, round: u.round, title: clip(a.title, 120) || 'Test run', points, cols: rows.length ? (a.cols || []).slice(0, 8).map((k) => clip(k, 20)) : [], rows, fileId: a.fileId || null }); c.say(`Recorded test data for ${u.id}: ${points.length} results${rows.length ? `, ${rows.length} samples` : ''}`, p.id); return x;
    },
    async 'qc.decide'(c, a) {
      const u = await c.get('unit', a.id, 'Unit'), p = await proj(c, u.projectId), pr = await c.get('product', p.productId, 'Product'), tests = (await c.all('test')).filter((t) => t.unitId === u.id && t.round === u.round); const res = testResult(pr, u, tests);
      const manualAcceptance = !has(p, 'testing') && !pr.tests?.length;
      need(!u.qc, 'This unit was already accepted.', 409);
      need(res.recorded || manualAcceptance, 'Some checks have no result yet.', 409); need(!tests.some((t) => t.createdBy === c.user.id), 'The person who tested a unit cannot also pass it.', 403);
      if (a.pass) { need(res.pass || manualAcceptance, `Not passed: ${res.rows.filter((r) => !r.pass).map((r) => r.param).join(', ')}.`, 409); need(!(await c.all('ncr')).some((n) => n.unitId === u.id && n.status !== 'Closed'), 'Close the open quality issues first.', 409); need((pr.info || []).every((k) => u.info?.[k]), `Record first: ${(pr.info || []).filter((k) => !u.info?.[k]).join(', ')}.`, 409); need(u.steps.every((s) => s.at), 'Finish the build steps first.', 409); await gate(c, p, ['testing'], {}); u.qc = { result: 'Pass', by: c.user.id, at: nowISO(), certificate: await c.id('CERT'), remarks: clip(a.remarks, 300) }; await c.put('unit', u); await c.note(['role:Admin', 'role:Manager', 'role:Finance'], `${u.id} was accepted`, `project-${p.id}`); }
      else { need(clip(a.remarks), 'Say what failed.'); (u.history ||= []).push({ round: u.round, result: 'Fail', by: c.user.id, at: nowISO(), remarks: clip(a.remarks, 300) }); u.round += 1; u.qc = null; await c.put('unit', u); await A['ncr.raise'](c, { unitId: u.id, problem: `QC failed: ${clip(a.remarks, 300)}`, severity: 'Major' }); } c.say(`QC ${a.pass ? `passed ${u.id}, certificate ${u.qc.certificate}` : `failed ${u.id}: ${clip(a.remarks, 120)}`}`, p.id); return u;
    },
    // --- delivery
    async 'ship.check'(c, a) { const p = await proj(c, a.projectId); const cur = (await c.all('shipment')).find((s) => s.projectId === p.id); need(!cur?.dispatchedAt, 'Already dispatched.'); const list = flowOf(p).checks; const s = await c.put('shipment', { ...cur, id: cur?.id || await c.id('SH'), projectId: p.id, checks: Object.fromEntries(list.map((k, i) => [i, !!a.checks?.[i]])), ref: clip(a.ref, 200) || cur?.ref || '' }); c.say('Updated delivery checks', p.id); return s; },
    async 'ship.dispatch'(c, a) { const p = await proj(c, a.projectId); let s = (await c.all('shipment')).find((s) => s.projectId === p.id); const m = MODES[flowOf(p).mode] || MODES.ship; need(!s?.dispatchedAt, 'Already sent.'); need(flowOf(p).checks.every((k, i) => s?.checks[i]), 'Finish every delivery check first.', 409); s ||= { id: await c.id('SH'), projectId: p.id, checks: {}, ref: '' }; await gate(c, p, ['advance', 'plan', 'tasks', 'procure', 'assembly', 'testing', 'qc'], a); need(clip(a.carrier), `Enter the ${m.who.toLowerCase()}.`); need(date(a.date, 'Dispatch date') <= today(), 'Dispatch cannot be in the future.'); need(!a.eta || date(a.eta, 'Expected arrival') >= a.date, 'Expected arrival is before dispatch.'); Object.assign(s, { carrier: clip(a.carrier, 80), docket: clip(a.docket, 200), dispatchedAt: date(a.date, 'Date'), eta: date(a.eta, 'Expected arrival', true) }); await c.put('shipment', s); await c.note([p.leadId, 'role:CMO'], `${m.label}: ${p.id}, ${s.carrier}`, `project-${p.id}`); c.say(`${m.label}: ${s.carrier}${s.docket ? `, ${s.docket}` : ''}`, p.id); return s; },
    async 'ship.deliver'(c, a) { const p = await proj(c, a.projectId), s = (await c.all('shipment')).find((s) => s.projectId === p.id); need(s?.dispatchedAt, 'Send or release it first.', 409); need(!s.deliveredAt, 'Already delivered.'); need(clip(a.receivedBy), 'Who received it?'); const d = date(a.date, 'Delivery date'); need(d >= s.dispatchedAt, 'The delivery date is before it was sent.'); need(d <= today(), 'Do not confirm a future delivery.'); Object.assign(s, { deliveredAt: d, receivedBy: clip(a.receivedBy, 80), installed: !!a.installed }); await c.put('shipment', s); const warrantyTill = addMonths(d, Number((await c.settings()).warrantyMonths)); for (const u of (await c.all('unit')).filter((u) => u.projectId === p.id)) await c.put('unit', { ...u, warrantyTill }); p.deliveredAt = d; p.status = 'Delivered'; await c.put('project', p); c.say(`Delivered, accepted by ${s.receivedBy}`, p.id); return s; },
    // --- recurring contracts: SaaS, AMC, rentals, retainers
    async 'contract.start'(c, a) {
      const p = await proj(c, a.projectId); need(has(p, 'service'), 'This project type has no contract stage.'); need(!(await c.all('contract')).some((x) => x.projectId === p.id && x.status === 'Running'), 'A contract is already running.'); const before = stagesOf(flowOf(p)).map((s) => s.key); await gate(c, p, before.slice(0, before.indexOf('service')).filter((k) => k !== 'balance'), a);
      const rc = (await c.all('proposal')).filter((x) => x.projectId === p.id && x.status === 'Accepted').at(-1)?.recurring; need(rc, 'The accepted proposal has no recurring price.'); const start = date(a.start, 'Start date');
      const ct = await c.put('contract', { id: await c.id('CT'), projectId: p.id, customerId: p.customerId, status: 'Running', start, first: start, end: start, every: rc.every, months: rc.months, amount: rc.amount, visits: rc.visits, sla: rc.sla, renewals: [] }); ct.end = await fillTerm(c, p, ct, start, rc.months); await c.put('contract', ct); if (!p.deliveredAt) { p.deliveredAt = start; p.status = 'Delivered'; await c.put('project', p); }
      await c.note(['role:Finance', p.leadId], `Contract ${ct.id} runs until ${ct.end}`, `project-${p.id}`); c.say(`Started contract ${ct.id}, ${ct.start} to ${ct.end}`, p.id, r2(rc.amount * rc.months / rc.every)); return ct;
    },
    async 'contract.renew'(c, a) {
      const ct = await c.get('contract', a.id, 'Contract'), p = await proj(c, ct.projectId); need(ct.status === 'Running', 'This contract has ended. Open a new project for a new contract.'); const months = num(a.months, 'Contract length', { min: 1, max: 120 }), amount = num(a.amount, 'Recurring price', { min: 0.01 }), s = await c.settings(); need(months % ct.every === 0, 'The contract length must be a whole number of billing periods.'); need(clip(a.ref), 'Record how the customer agreed.');
      need(amount >= ct.amount * (1 - s.discountLimit / 100) || c.user.role === 'CEO', `Lowering the price by more than ${s.discountLimit}% needs the CEO.`, 403); const from = addDays(ct.end, 1); ct.renewals.push({ from, months, was: ct.amount, amount, ref: clip(a.ref, 200), by: c.user.id, at: nowISO() }); ct.amount = amount; ct.end = await fillTerm(c, p, ct, from, months); await c.put('contract', ct); p.value = r2(p.value + amount * months / ct.every); await c.put('project', p); c.say(`Renewed contract ${ct.id} until ${ct.end}`, p.id, r2(amount * months / ct.every)); return ct;
    },
    async 'contract.end'(c, a) { const ct = await c.get('contract', a.id, 'Contract'); need(ct.status === 'Running', 'Already ended.'); need(clip(a.reason), 'Give a reason.'); const d = date(a.date, 'Last day'); Object.assign(ct, { status: 'Ended', endedOn: d, reason: clip(a.reason, 300) }); await c.put('contract', ct); for (const r of (await c.all('receivable')).filter((r) => r.contractId === ct.id && !r.invoiceNo && r.due > d)) await c.put('receivable', { ...r, amount: 0, cancelled: true }); for (const v of (await c.all('visit')).filter((v) => v.contractId === ct.id && v.status === 'Planned' && v.date > d)) await c.put('visit', { ...v, status: 'Cancelled' }); c.say(`Ended contract ${ct.id} — ${ct.reason}`, ct.projectId); return ct; },
    async 'visit.save'(c, a) { const old = a.id ? await c.get('visit', a.id, 'Visit') : null, p = await proj(c, old?.projectId || a.projectId), ct = (await c.all('contract')).find((x) => x.projectId === p.id && x.status === 'Running'); need(old || ct, 'There is no running contract.'); need(!old || old.status === 'Planned', 'This visit is already closed.'); if (a.assigneeId) await c.get('user', a.assigneeId, 'Person'); const v = await c.put('visit', { status: 'Planned', contractId: ct?.id, ...old, id: old?.id || await c.id('VS'), projectId: p.id, title: clip(a.title, 120) || old?.title || 'Visit', date: date(a.date, 'Date'), assigneeId: a.assigneeId || null }); if (v.assigneeId && v.assigneeId !== old?.assigneeId) await c.note(v.assigneeId, `Visit on ${v.date}: ${p.title}`, `project-${p.id}--contract`); c.say(`${old ? 'Changed' : 'Planned'} visit on ${v.date}`, p.id); return v; },
    async 'visit.done'(c, a) { const v = await c.get('visit', a.id, 'Visit'); need(v.status === 'Planned', 'This visit is already closed.'); if (['Engineer', 'Technician'].includes(c.user.role)) need(v.assigneeId === c.user.id, 'This visit belongs to someone else.', 403); need(clip(a.report), 'Write what was done.'); need(clip(a.signedBy), 'Who signed for the customer?'); Object.assign(v, { status: 'Done', doneOn: date(a.date, 'Date'), report: clip(a.report, 3000), signedBy: clip(a.signedBy, 80), doneBy: c.user.id }); await c.put('visit', v); c.say(`Finished ${v.title.toLowerCase()}: ${v.report.slice(0, 100)}`, v.projectId); return v; },
    // --- project types
    async 'flow.save'(c, a) {
      const old = a.id ? await c.get('flow', a.id, 'Project type') : null; need(clip(a.name), 'Name the project type.'); need(!(await c.all('flow')).some((x) => x.id !== old?.id && x.name.toLowerCase() === clip(a.name).toLowerCase()), 'That name is already used.', 409); need(MODES[a.mode], 'Choose how it is delivered.');
      const off = LIB.filter((s) => !s.fixed && !a.on?.includes(s.key)).map((s) => s.key), on = (k) => !off.includes(k); need(on('proposal') || (!on('advance') && !on('balance') && !on('service')), 'Payments and contracts need the proposal stage.'); need(!on('testing') || on('assembly') || on('qc'), 'Testing needs a build or an acceptance stage.');
      const x = await c.put('flow', { ...old, id: old?.id || await c.id('FT', 3), name: clip(a.name, 60), blurb: clip(a.blurb, 160), item: clip(a.item, 30) || 'Deliverable', look: clip(a.look, 12), mode: a.mode, perUnit: !!a.perUnit, off, names: Object.fromEntries(LIB.map((s) => [s.key, clip(a.names?.[s.key], 40)]).filter(([k, v]) => v && v !== LIB.find((s) => s.key === k).name)), checks: (Array.isArray(a.checks) ? a.checks : String(a.checks || '').split('\n')).map((s) => clip(s, 160)).filter(Boolean).slice(0, 20) }); c.say(`${old ? 'Changed' : 'Added'} project type ${x.name}`); return x;
    },
    // --- support
    async 'ticket.create'(c, a) {
      const internal = !a.projectId, p = a.projectId ? await c.get('project', a.projectId, 'Project') : null; need(clip(a.subject), 'Say what the problem is.'); const s = await c.settings(), sev = typeof a.severity === 'string' && Object.hasOwn(s.sla, a.severity) ? a.severity : 'Normal', t0 = clock.now(), units = p ? (await c.all('unit')).filter((u) => u.projectId === p.id) : [], unit = units.find((u) => u.id === a.unitId) || units[0], ct = p && (await c.all('contract')).find((x) => x.projectId === p.id && x.status === 'Running'), k = ct?.sla === 'Priority' ? 0.5 : 1, cover = ct ? 'Contract' : unit?.warrantyTill && unit.warrantyTill >= today() ? 'Warranty' : 'Chargeable';
      const t = await c.put('ticket', { id: await c.id('TK'), projectId: p?.id || null, customerId: p?.customerId || null, unitId: unit?.id || null, internal, subject: clip(a.subject, 160), severity: sev, area: internal ? 'IT' : clip(a.area, 30) || 'Other', status: 'Open', assigneeId: null, cover, slaFactor: k, replyBy: new Date(t0 + s.sla[sev].reply * k * 36e5).toISOString(), fixBy: new Date(t0 + s.sla[sev].fix * k * 36e5).toISOString(), messages: [{ by: a.fromCustomer ? null : c.user.id, name: a.fromCustomer ? clip(a.fromCustomer, 80) : null, at: nowISO(), text: clip(a.details, 3000) || clip(a.subject, 160) }] });
      await c.note(internal ? ['role:IT Support'] : [p.leadId, 'role:Engineer', ...(sev === 'Critical' ? ['role:CTO', 'role:CMO'] : [])], `${sev} ticket ${t.id}: ${t.subject}`, 'support'); c.say(`Opened ${t.id}: ${t.subject}`, p?.id); return t;
    },
    async 'ticket.reply'(c, a) { const t = await c.get('ticket', a.id, 'Ticket'); need(clip(a.text), 'Write a message.'); need(t.internal || !['IT Support', 'Finance'].includes(c.user.role), 'This is a customer support ticket.', 403); if (t.internal) need(t.createdBy === c.user.id || ['IT Support', 'Admin', 'CEO'].includes(c.user.role), 'This ticket is not yours.', 403); t.messages.push({ by: c.user.id, at: nowISO(), text: clip(a.text, 3000), hidden: !!a.hidden }); if (!a.hidden) t.firstReplyAt ||= nowISO(); if (t.status === 'Open') t.status = 'Working'; await c.put('ticket', t); c.say(`Replied on ${t.id}`, t.projectId); return t; },
    async 'ticket.update'(c, a) { const t = await c.get('ticket', a.id, 'Ticket');
      need(ticketTeam(c.user, t), 'Use the team responsible for this ticket.', 403);
      if (a.assigneeId) need((await c.get('user', a.assigneeId, 'Assignee')).active !== false, 'This account is closed.');
      if (a.assigneeId !== undefined) { t.assigneeId = a.assigneeId || null; if (t.assigneeId) await c.note(t.assigneeId, `Ticket ${t.id} is yours: ${t.subject}`, 'support'); c.say(`Assigned ${t.id}`, t.projectId); } if (a.status) { need(['Working', 'Waiting for customer', 'Resolved', 'Open'].includes(a.status), 'Unknown status.'); if (a.status === 'Resolved') { need(clip(a.cause) && clip(a.fix), 'Record the cause and the fix.'); Object.assign(t, { cause: clip(a.cause, 1000), fix: clip(a.fix, 1000), resolvedAt: nowISO() }); } t.status = a.status; c.say(`${t.id} is now ${a.status.toLowerCase()}`, t.projectId); } await c.put('ticket', t); return t; },
    // --- shared
    async 'comment.add'(c, a) { const p = await c.get('project', a.projectId, 'Project'); need(clip(a.text), 'Write a comment.'); (p.comments ||= []).push({ by: c.user.id, at: nowISO(), text: clip(a.text, 2000), tab: clip(a.tab, 20) }); await c.put('project', p); if (p.leadId !== c.user.id) await c.note(p.leadId, `${c.user.name} commented on ${p.id}`, `project-${p.id}`); c.say(`Commented: ${clip(a.text, 100)}`, p.id); return p; },
    async 'note.read'(c, a) { for (const n of (await c.all('note')).filter((n) => (a.all || n.id === a.id) && mine(c.user, n) && !n.readBy.includes(c.user.id))) await c.put('note', { ...n, readBy: [...n.readBy, c.user.id] }); c.silent = true; return {}; },
    async 'profile.save'(c, a) { const u = await c.get('user', c.user.id, 'Account'); need(clip(a.name), 'Enter your name.'); need(clip(a.phone), 'Enter your phone number.'); Object.assign(u, { name: clip(a.name, 80), phone: clip(a.phone, 30), department: clip(a.department, 60), location: clip(a.location, 60), emergency: clip(a.emergency, 120), skills: (a.skills || []).map((s) => clip(s, 60)).slice(0, 30), profileDone: true }); await c.put('user', u); c.say(`Completed profile details`); return u; },
    async 'home.save'(c, a) { const u = await c.get('user', c.user.id, 'Account'); u.home = { hide: (a.hide || []).slice(0, 30).map((x) => clip(x, 30)), first: (a.first || []).slice(0, 30).map((x) => clip(x, 30)) }; await c.put('user', u); c.silent = true; return u; },
    async 'user.save'(c, a) { const old = a.id ? await c.get('user', a.id, 'Account') : null, email = clip(a.email, 120).toLowerCase(); need(Object.hasOwn(ROLES, a.role), 'Choose a role.'); need(/^\S+@\S+\.\S+$/.test(email), 'Enter a valid email address.'); need(clip(a.name), 'Enter a name.'); need(!(await c.all('user')).some((u) => u.id !== old?.id && u.email === email), 'That email already has an account.', 409); if (a.role === 'CEO' || old?.role === 'CEO') need(c.user.role === 'CEO' || !(await c.all('user')).some((u) => u.role === 'CEO' && u.active !== false), 'Only the CEO can change a CEO account.', 403); if (old?.setupOwner && old.id !== c.user.id) need(c.user.role === 'CEO', 'Only the CEO can edit the owner account.', 403); if (old?.id === c.user.id) need(old.role === a.role, 'You cannot change your own role.', 403); if (a.managerId) {
        const seen = new Set(old ? [old.id] : []);
        let manager = a.managerId;
        while (manager) {
          need(!seen.has(manager), 'This reporting line creates a cycle. Choose another manager.', 409);
          seen.add(manager);
          const parent = await c.get('user', manager, 'Manager');
          need(parent.active !== false || manager !== a.managerId, 'That manager has a closed account.');
          manager = parent.managerId;
        }
      } const u = await c.put('user', { active: true, skills: [], profileDone: false, ...old, id: old?.id || await c.id('U', 3), name: clip(a.name, 80), email, role: a.role, managerId: a.managerId || null, title: clip(a.title, 60) || a.role }); if (!old) c.newUser = u.id; c.say(`${old ? 'Updated' : 'Added'} account ${u.email} as ${u.role}${old && old.role !== a.role ? ` (was ${old.role})` : ''}`); return u; },
    async 'user.state'(c, a) { const u = await c.get('user', a.id, 'Account'); need(u.id !== c.user.id, 'You cannot close your own account.'); need(u.role !== 'CEO' || c.user.role === 'CEO', 'Only the CEO can change a CEO account.', 403); need(!u.setupOwner || c.user.role === 'CEO', 'Only a CEO can change the original owner account.', 403);
      if (c.user.role === 'IT Support') need(u.role !== 'Admin', 'Ask the CEO to manage admin accounts.', 403);
      if (a.reset) { c.resetUser = u.id; c.say(`Reset the password for ${u.email}`); return u; } u.active = !!a.active; await c.put('user', u); if (!u.active) { c.closedUser = u.id; } c.say(`${u.active ? 'Reopened' : 'Closed'} account ${u.email}`); return u; },
    async 'setting.save'(c, a) { const s = await c.settings(), before = JSON.stringify(s); for (const k of ['gstPct', 'managerLimit', 'ctoLimit', 'discountLimit', 'matchTolerance', 'bufferDays', 'warrantyMonths', 'renewDays']) if (a[k] !== undefined) s[k] = num(a[k], 'Setting'); need(s.ctoLimit >= s.managerLimit, 'The CTO limit must be at least the Manager limit.'); if (a.gstin !== undefined) { const g = clip(a.gstin, 15).toUpperCase(); if (g) need(gstinStatus(g) === 'ok', 'That GSTIN is not valid.'); s.gstin = g; } if (a.name) s.name = clip(a.name, 120); if (a.skills !== undefined) { s.skills = String(a.skills).split('\n').map((x) => clip(x, 60)).filter(Boolean); need(s.skills.length, 'Keep at least one kind of work.'); } if (a.autoAssign !== undefined) s.autoAssign = !!a.autoAssign; if (a.advancePct !== undefined) { const p = num(a.advancePct, 'Advance share', { max: 100 }); s.terms = [{ label: 'Advance', pct: p, trigger: 'advance' }, { label: 'Balance', pct: 100 - p, trigger: 'delivery' }]; } const now = JSON.parse(JSON.stringify(s)); const old = JSON.parse(before); await c.put('setting', s); c.say(`Changed settings: ${Object.keys(now).filter((k) => JSON.stringify(now[k]) !== JSON.stringify(old[k]) && k !== 'updatedAt').map((k) => `${k} ${JSON.stringify(old[k])} → ${JSON.stringify(now[k])}`).join(', ').slice(0, 400) || 'no change'}`); return s; },
    // used by file upload; bytes are already stored
    async 'file.add'(c, a) { const f = await c.put('file', { id: a.id, name: clip(a.name, 160), mime: clip(a.mime, 100), size: a.size, sha: a.sha, projectId: a.projectId || null, kind: clip(a.kind, 40) || 'General', ref: null }); c.say(`Uploaded ${f.kind.toLowerCase()} file ${f.name}`, f.projectId); return f; },
  };
  const mine = (u, n) => n.to.includes(u.id) || n.to.includes(`role:${u.role}`);

  // ---- what runs by itself after every change
  async function automate(c) {
    for (const id of c.touched) {
      const p = (await c.all('project')).find((x) => x.id === id); if (!p || p.archivedAt) continue;
      const ev = evaluate(p, await bundle(c, p)), key = ev.current?.key || 'support', before = JSON.stringify([p.stage, p.track, p.forecast, p.atRisk]); p.track = ev.rows.map((r) => ({ key: r.key, pct: r.pct, state: r.state, todo: r.todo }));
      const tasks = (await c.all('task')).filter((t) => t.projectId === id && t.status !== 'Done'), buys = (await c.all('purchase')).filter((x) => x.projectId === id && openPurchase(x)), s = await c.settings(), plan = (await c.all('plan')).find((x) => x.projectId === id);
      if (p.confirmedAt && !p.deliveredAt && plan) { const slip = maxDate(today(), ...buys.map((b) => b.expected || b.needBy)); const lastTask = maxDate(...tasks.map((t) => t.due)); const lag = plan.kitDate && slip > plan.kitDate && buys.length ? Math.round((Date.parse(slip) - Date.parse(plan.kitDate)) / 864e5) : 0; p.forecast = addWorkdays(maxDate(addDays(lastTask || slip, lag), today()), s.bufferDays, s.workdays); } else if (p.deliveredAt) p.forecast = p.deliveredAt;
      if (key === 'support' && !p.deliveredAt && p.confirmedAt) { p.deliveredAt = today(); p.status = 'Delivered'; }
      p.atRisk = !!(p.committedDate && p.forecast && !p.deliveredAt && p.forecast > p.committedDate); p.progress = ev.progress; p.stageAt ||= {}; for (const r of ev.rows) if (r.done) p.stageAt[r.key] ||= nowISO(); else delete p.stageAt[r.key];
      for (const r of (await c.all('receivable')).filter((r) => r.projectId === id && !r.invoiceNo && r.trigger !== 'period' && r.trigger !== 'advance' && p.stageAt[r.trigger])) await c.note('role:Finance', `Raise the ${r.label.toLowerCase()} invoice for ${id}`, `project-${id}--commercial`, `due-${r.id}`);
      if (p.stage !== key && p.status !== 'Lost' && p.status !== 'Cancelled') { p.stage = key; if (ev.current) await c.note([...ev.current.owner.map((r) => `role:${r}`), p.leadId], `${p.id} moved to ${ev.current.name}`, `project-${id}`, `st-${id}-${key}-${Object.keys(p.stageAt).length}`); }
      if (p.atRisk) await c.note(['role:CEO', 'role:Manager', p.leadId], `${p.id} is forecast for ${p.forecast}, after the promised ${p.committedDate}`, `project-${id}`, `risk-${id}-${p.forecast}`);
      if (JSON.stringify([p.stage, p.track, p.forecast, p.atRisk]) !== before) await c.put('project', p);
    }
  }
  // Time-based checks: late parts, overdue tasks, low stock, support deadlines. Run daily and when people open the app.
  async function sweep() {
    return store.tx(async (t) => {
      const c = context(t, { id: 'system', name: 'Automation', role: 'CEO' }), d = today(), live = (await c.all('project')).filter((p) => ['Active', 'Delivered'].includes(p.status)); for (const p of live) if (p.status === 'Active') c.touched.add(p.id);
      for (const x of await c.all('purchase')) if (isLate(x)) await c.note(['role:Admin', 'role:Manager'], `${x.id} was expected on ${x.expected} and has not arrived`, 'purchases', `late-${x.id}-${x.expected}`);
      for (const k of await c.all('task')) if (k.due < d && k.status !== 'Done' && live.some((p) => p.id === k.projectId)) { await c.note(k.assigneeId ? [k.assigneeId] : ['role:Manager'], `Overdue: ${k.title}`, `project-${k.projectId}`, `od-${k.id}-${k.due}`); if (k.due < addDays(d, -2)) await c.note(['role:Manager'], `Two days overdue: ${k.title}`, `project-${k.projectId}`, `od2-${k.id}-${k.due}`); }
      const rs = await c.all('reservation'), low = (await c.all('component')).filter((k) => !k.service && k.minStock > 0 && (k.onHand || 0) - reservedFor(rs, k.id) < k.minStock); if (low.length) await c.note(['role:Admin'], `${low.length} parts below minimum stock`, 'stock', `low-${d}`);
      for (const k of await c.all('ticket')) if (k.status !== 'Resolved') { if (!k.firstReplyAt && k.replyBy < nowISO()) await c.note([k.internal ? 'role:IT Support' : 'role:Manager'], `${k.id} is past its reply time`, 'support', `sr-${k.id}`); if (k.fixBy < nowISO()) await c.note([k.internal ? 'role:IT Support' : 'role:CTO'], `${k.id} is past its fix time`, 'support', `sf-${k.id}`); }
      const st = await c.settings(); for (const x of await c.all('contract')) if (x.status === 'Running') { const p = (await c.all('project')).find((q) => q.id === x.projectId); c.touched.add(x.projectId); if (x.end < d) { await c.put('contract', { ...x, status: 'Ended', endedOn: x.end, reason: 'Not renewed' }); await c.note(['role:CMO', 'role:CEO', p.leadId], `Contract ${x.id} ended without renewal: ${p.title}`, `project-${p.id}--contract`, `ce-${x.id}`); } else for (const n of [st.renewDays, 30, 7]) if (x.end <= addDays(d, n)) await c.note(['role:CMO', 'role:Admin', p.leadId], `Contract ${x.id} ends on ${x.end}. Offer the renewal.`, `project-${p.id}--contract`, `cr-${x.id}-${x.end}-${n}`); }
      for (const v of await c.all('visit')) if (v.status === 'Planned' && v.date <= addDays(d, 3)) await c.note(v.assigneeId ? [v.assigneeId] : ['role:Manager'], `${v.date < d ? 'Overdue visit' : 'Visit coming up'} on ${v.date}`, `project-${v.projectId}--contract`, `vs-${v.id}-${v.date}-${v.date < d}`);
      for (const r of await c.all('receivable')) if (r.trigger === 'period' && !r.invoiceNo && !r.cancelled && r.due <= addDays(d, 7)) await c.note('role:Finance', `Raise the contract invoice for ${r.projectId}, ${r.label}`, `project-${r.projectId}--commercial`, `per-${r.id}`);
      for (const i of await c.all('invoice')) if (i.direction === 'Purchase' && i.status === 'Approved' && i.due < d) await c.note(['role:Finance'], `Vendor invoice ${i.number} is past due`, 'invoices', `ip-${i.id}`); for (const r of await c.all('receivable')) if (!r.cancelled && r.invoiceNo && r.due < d && received(r) < r.amount) await c.note(['role:Finance', 'role:CMO'], `${r.label} payment for ${r.projectId} is past due`, `project-${r.projectId}`, `ro-${r.id}-${r.due}`);
      await automate(c);
    });
  }
  async function writeLog(t, user, action, c, args) {
    const last = await t.lastLog(), e = { seq: (last?.seq || 0) + 1, ts: nowISO(), userId: user.id, userName: user.name, role: user.role, action, projectId: c.project || null, text: c.summary + (c.override ? ` (went ahead early: ${c.override})` : ''), amount: c.amount };
    e.prev = last?.hash || ''; e.hash = await sha(JSON.stringify([e.seq, e.ts, e.userId, e.role, e.action, e.projectId, e.text, e.amount, e.prev])); await t.log(e);
  }

  return {
    async act(user, action, args = {}, beforeCommit = null) {
      need(Object.hasOwn(A, action), 'Unknown action.', 404); need(action === 'file.add' || can(user, action), 'Your role cannot do this.', 403);
      return store.tx(async (t) => {
        const c = context(t, user); const r = await A[action](c, args); if (action !== 'note.read' && !c.archiving) await automate(c); if (beforeCommit) await beforeCommit(t, c);
        if (!c.silent) await writeLog(t, user, action, c, args);
        return { record: r ? strip(user, typeOf(action), r) : null, newUser: c.newUser, resetUser: c.resetUser, closedUser: c.closedUser };
      });
    },
    // Everything this person is allowed to see, with money removed where the role does not need it
    async snapshot(user) {
      return store.read(async (t) => {
        const types = ['user', 'setting', 'flow', 'note', 'customer', 'project', 'proposal', 'receivable', 'approval', 'design', 'plan', 'task', 'product', 'component', 'reservation', 'move', 'vendor', 'purchase', 'invoice', 'unit', 'test', 'ncr', 'shipment', 'contract', 'visit', 'ticket', 'file'];
        const out = {};
        const rows = t.readMany ? await t.readMany(types.filter(type => canRead(user, type))) : null;
        const listFor = type => rows ? rows[type] || [] : t.all(type);
        const tasks = await listFor('task');
        let ids = null;
        if (user.role === 'Technician') { ids = new Set(tasks.filter((x) => x.assigneeId === user.id).map((x) => x.projectId)); for (const p of await listFor('project')) if (p.stage === 'assembly') ids.add(p.id); for (const v of await listFor('visit')) if (v.assigneeId === user.id) ids.add(v.projectId); }
        for (const type of types) {
          if (!canRead(user, type)) { out[type] = []; continue; } let list = await listFor(type);
          if (type === 'note') list = list.filter((n) => mine(user, n)).slice(-120); if (type === 'move') list = list.slice(-400); if (type === 'user') list = list.map((u) => (u.id === user.id || ['CEO', 'Admin', 'IT Support'].includes(user.role) ? u : { id: u.id, name: u.name, role: u.role, title: u.title, managerId: u.managerId, department: u.department, skills: u.skills, active: u.active, phone: u.phone, email: u.email }));
          if (type === 'ticket') list = list.filter((x) => (x.internal ? x.createdBy === user.id || ['IT Support', 'Admin', 'CEO'].includes(user.role) : user.role !== 'IT Support' && user.role !== 'Finance')); if (type === 'file') list = list.filter((f) => canSeeFile(user, f)); if (type === 'approval' && user.role === 'Engineer') list = list.filter((x) => x.askedBy === user.id);
          if (ids) { if (type === 'project') list = list.filter((p) => ids.has(p.id)); else if (['plan', 'task', 'unit', 'design', 'test', 'ncr', 'shipment', 'reservation', 'file', 'ticket', 'visit'].includes(type)) list = list.filter((x) => (type === 'ticket' && x.internal) || ids.has(x.projectId)); }
          if (type === 'approval' && !CORRECTION_ROLES.includes(user.role)) {
            list = list.filter(q => q.kind !== 'receipt');
          }
          out[type] = list.map((x) => strip(user, type, x));
        }
        return out;
      });
    },
    async log(user, { projectId, limit = 300 } = {}) {
      const full = ['CEO', 'CTO', 'Admin', 'IT Support', 'Finance'].includes(user.role); need(full || projectId, 'Your role can see the history of a project, not the full log.', 403); need(user.role !== 'IT Support' || !projectId, 'Not available.', 403);
      return store.read(async (t) => { if (projectId && user.role === 'Technician') { const ok = (await t.all('task')).some((x) => x.projectId === projectId && x.assigneeId === user.id) || (await t.all('project')).some(x => x.id === projectId && x.stage === 'assembly') || (await t.all('visit')).some((x) => x.projectId === projectId && x.assigneeId === user.id); need(ok, 'Not available.', 403); } return (await t.logs({ projectId, limit: Math.min(1000, limit) })).map(e => {
        const sensitive = ['receipt.reverse', 'receivable.add', 'receivable.edit'].includes(e.action)
          || (e.action === 'approval.decide' && e.text.includes('receipt reversal'));
        if (sensitive && !CORRECTION_ROLES.includes(user.role)) {
          return { ...e, amount: null, text: 'Customer payment record reviewed' };
        }
        if (e.action === 'invoice.edit' && !canRead(user, 'invoice')) {
          return { ...e, amount: null, text: 'Vendor invoice corrected' };
        }
        if (['project.archive', 'project.restore'].includes(e.action) && !can(user, 'project.archive')) {
          return { ...e, text: e.action === 'project.archive' ? 'Project archived' : 'Project restored' };
        }
        if (e.action === 'ticket.edit' && !can(user, 'ticket.edit')) {
          return { ...e, text: 'Ticket corrected' };
        }
        return SEES_SELL.includes(user.role) ? e : { ...e, amount: null };
      }); });
    },
    async verifyLog() { return store.read(async (t) => { let prev = '', n = 0; for (const e of (await t.logs({ limit: 1e9 })).reverse()) { const h = await sha(JSON.stringify([e.seq, e.ts, e.userId, e.role, e.action, e.projectId, e.text, e.amount, e.prev])); if (e.prev !== prev || h !== e.hash || e.seq !== n + 1) return { ok: false, at: e.seq, n }; prev = e.hash; n++; } return { ok: true, n }; }); },
    // Customer page: opened with a secret key, shows progress only
    async track(key) {
      return store.read(async (t) => { const p = (await t.all('project')).find((x) => !x.archivedAt && x.trackKey === key && key?.length > 20); need(p, 'This tracking link is not valid.', 404); const f = async (type) => (await t.all(type)).filter((x) => x.projectId === p.id); const pr = (await t.all('product')).find((x) => x.id === p.productId), sh = (await f('shipment')).at(-1); const ct = (await f('contract')).at(-1); return { id: p.id, title: p.title, stages: stagesOf(flowOf(p)).map((s) => ({ key: s.key, name: s.name })), mode: flowOf(p).mode, contract: ct ? { start: ct.start, end: ct.end, status: ct.status, visits: (await f('visit')).filter((v) => v.contractId === ct.id).map((v) => ({ date: v.date, title: v.title, status: v.status })) } : null, product: pr?.name, qty: p.qty, status: p.status, stage: p.stage, stageAt: p.stageAt, progress: p.progress, promised: p.committedDate, delivered: p.deliveredAt || null, shipment: sh?.dispatchedAt ? { carrier: sh.carrier, docket: sh.docket, on: sh.dispatchedAt, eta: sh.eta } : null, units: (await f('unit')).map((u) => ({ id: u.id, certificate: u.qc?.certificate || null, warrantyTill: u.warrantyTill || null })), tickets: (await f('ticket')).map((k) => ({ id: k.id, subject: k.subject, status: k.status, at: k.createdAt, messages: k.messages.filter((m) => !m.hidden).map((m) => ({ from: m.by ? 'Us' : 'You', at: m.at, text: m.text })) })) }; });
    },
    async trackTicket(key, a) { const p = await store.read(async (t) => (await t.all('project')).find((x) => !x.archivedAt && x.trackKey === key && key?.length > 20)); need(p, 'This tracking link is not valid.', 404); need(p.deliveredAt, 'Support opens after delivery. Please call your usual contact.'); need(clip(a.name), 'Enter your name.'); return store.tx(async (t) => { const user = { id: 'customer', name: `${clip(a.name, 60)} (customer)`, role: 'Customer' }, c = context(t, user); const k = await A['ticket.create'](c, { projectId: p.id, subject: a.subject, details: a.details, severity: a.severity, fromCustomer: a.name }); await automate(c); await writeLog(t, user, 'ticket.create', c); return { id: k.id }; }); },
    sweep,
    record(user, action, text, transaction) {
      const append = t => writeLog(t, user, action, { summary: text });
      return transaction ? append(transaction) : store.tx(append);
    },
  };
}
export function canSeeFile(user, f) { if (f.kind === 'Vendor invoice') return canRead(user, 'invoice') || f.createdBy === user.id; if (['Customer PO', 'Proposal', 'Payment proof'].includes(f.kind)) return SEES_SELL.includes(user.role); return user.role !== 'IT Support' || f.createdBy === user.id; }
const typeOf = (a) => ({ receipt: 'approval', order: 'project', kit: 'project', stock: 'component', ship: 'shipment', qc: 'unit',  home: 'user', profile: 'user', comment: 'project' }[a.split('.')[0]] || a.split('.')[0]);
export function strip(user, type, rec) {
  const drop = [...(SEES_SELL.includes(user.role) ? [] : MONEY_FIELDS.sell[type] || []), ...(SEES_COST.includes(user.role) ? [] : MONEY_FIELDS.cost[type] || []), ...(type === 'project' && !['CEO', 'CTO', 'CMO', 'Manager', 'Admin', 'Project Lead'].includes(user.role) ? ['trackKey'] : [])];
  if (type === 'customer' && !seesContacts(user)) drop.push(...CUSTOMER_PRIVATE_FIELDS);
  if (type === 'project' && !can(user, 'project.archive')) drop.push('archiveHistory');
  if (type === 'ticket' && !can(user, 'ticket.edit')) drop.push('edits');
  if (!CORRECTION_ROLES.includes(user.role) && type === 'receivable') {
    drop.push('edits', 'splitReason', 'receipts.reversalReason');
  }
  if (type === 'approval' && rec.kind === 'proposal' && !SEES_SELL.includes(user.role)) return { ...rec, amount: null }; if (!drop.length) return rec; const o = { ...rec };
  for (const k of drop) { const [a, b] = k.split('.'); if (b) { if (o[a]) o[a] = o[a].map((x) => { const y = { ...x }; delete y[b]; return y; }); } else delete o[a]; } return o;
}
