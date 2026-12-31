import test from 'node:test';
import assert from 'node:assert/strict';
import { memoryStore } from './store-memory.mjs';
import { createEngine } from '../frontend/public/core/engine.mjs';
import { loadSample, seedPeople, driver } from './sample.mjs';
import { FLOWS, LIB, stagesOf } from '../frontend/public/core/flows.mjs';
import { today, addDays, clock, DAY } from '../frontend/public/core/util.mjs';
const store = memoryStore(),
  U = await loadSample(store),
  e = createEngine(store),
  all = (t) => store.read((x) => x.all(t)),
  pick = async (id, stage) => (await all('project')).find((p) => p.flow.id === id && p.stage === stage);
const refuse = (p, re) =>
    assert.rejects(p, (x) => {
      assert.match(x.message, re);
      return true;
    }),
  rec = async (u, a, b) => (await e.act(u, a, b)).record;
const fresh = async () => {
  const s = memoryStore(),
    { U: u, ids } = await seedPeople(s),
    x = driver(s, u);
  const open = async (type, more = {}) => {
    const cu =
      type === 'internal'
        ? null
        : await x.go('CMO', 'customer.save', {
            name: `C-${type}-${Math.random()}`,
            contact: 'A',
            phone: '1',
            billing: 'x',
          });
    return x.go('CMO', 'project.create', {
      customerId: cu?.id,
      productId: ids[type],
      qty: 1,
      requirement: 'x',
      leadId: u['Project Lead'].id,
      requiredDate: addDays(today(), 60),
      ...more,
    });
  };
  return { s, u, ids, x, open };
};

for (const f of FLOWS)
  test(`${f.name}: runs from first contact to support through its own stages`, async () => {
    const { x, open } = await fresh(),
      p = await open(f.id, { qty: 3 }),
      end = f.off.includes('service') ? 'support' : 'service',
      q = await x.to(p.id, end);
    assert.equal(q.stage, end);
    assert.equal(q.progress, 100);
    const used = stagesOf(f).map((s) => s.key);
    assert.deepEqual(
      q.track.map((t) => t.key),
      used,
    );
    for (const k of used.slice(0, used.indexOf(end))) assert.ok(q.stageAt[k], k);
    assert.equal(
      (await x.of('unit', p.id)).length,
      f.off.includes('assembly') && f.off.includes('testing') && f.off.includes('qc')
        ? 0
        : f.perUnit
          ? 3
          : 1,
    );
    assert.equal((await x.of('purchase', p.id)).length > 0, f.id === 'hardware');
    assert.equal((await x.e.verifyLog()).ok, true);
  });
test('a company can invent its own project type', async () => {
  const { x, u, open, s } = await fresh();
  const f = await x.go('CTO', 'flow.save', {
    name: 'Equipment rental',
    item: 'Machine',
    look: 'blocks',
    mode: 'ship',
    on: LIB.map((l) => l.key).filter(
      (k) => !['design', 'procure', 'assembly', 'testing', 'qc', 'advance', 'balance'].includes(k),
    ),
    names: { service: 'Rental running' },
    checks: 'Machine cleaned\nDeposit noted',
  });
  const o = await x.go('CTO', 'product.save', {
    flowId: f.id,
    name: 'Rental',
    listPrice: 5000,
    recurring: 9000,
    every: 1,
    template: [{ title: 'Prepare', wp: 'Mechanical', days: 1 }],
  });
  const p = await open('amc', { productId: o.id });
  await x.to(p.id, 'service');
  const q = await x.get(p.id);
  assert.equal(q.track.find((t) => t.key === 'service').state, 'now');
  await refuse(
    x.go('CTO', 'flow.save', { name: 'Bad', mode: 'ship', on: ['service'] }),
    /need the proposal/,
  );
});
test('changing a project type leaves running projects alone', async () => {
  const { x, open } = await fresh(),
    p = await open('software'),
    f = (await x.all('flow')).find((y) => y.id === 'software');
  await x.go('CTO', 'flow.save', { ...f, on: ['proposal', 'onboard'] });
  assert.ok(stagesOf((await x.get(p.id)).flow).some((s) => s.key === 'testing'));
});
test('contracts: periods, visits, renewal and end', async () => {
  const { x, open, s } = await fresh(),
    p = await open('amc');
  await x.to(p.id, 'service');
  await x.step.service(await x.get(p.id));
  let c = (await x.of('contract', p.id))[0],
    r = (await x.of('receivable', p.id)).filter((q) => q.trigger === 'period');
  assert.equal(r.length, 4);
  assert.equal(r[0].amount, 35400);
  assert.equal((await x.of('visit', p.id)).length, 4);
  assert.ok((await x.of('visit', p.id)).every((v) => v.date > c.start && v.date < c.end));
  const old = c.end;
  await refuse(
    x.go('CMO', 'contract.renew', { id: c.id, months: 12, amount: 20000, ref: 'mail' }),
    /needs the CEO/,
  );
  c = await x.go('CMO', 'contract.renew', { id: c.id, months: 12, amount: 33000, ref: 'Email' });
  assert.equal(c.end.slice(0, 4), String(+old.slice(0, 4) + 1));
  r = (await x.of('receivable', p.id)).filter((q) => q.trigger === 'period');
  assert.equal(r.length, 8);
  assert.equal(r[4].due, addDays(old, 1));
  assert.equal((await x.of('visit', p.id)).length, 8);
  await x.go('CMO', 'contract.end', { id: c.id, date: addDays(today(), 100), reason: 'Closed site' });
  r = (await x.of('receivable', p.id)).filter((q) => q.trigger === 'period' && !q.cancelled);
  assert.equal(r.length, 2);
  assert.equal((await x.get(p.id)).stage, 'support');
});
test('contracts end by themselves after renewal reminders', async () => {
  const { x, open } = await fresh(),
    p = await open('saas');
  await x.to(p.id, 'service');
  await x.step.service(await x.get(p.id));
  const was = clock.shift;
  try {
    clock.shift = was + 340 * DAY;
    await x.e.sweep();
    assert.ok((await x.all('note')).some((n) => /Offer the renewal/.test(n.title)));
    clock.shift = was + 380 * DAY;
    await x.e.sweep();
    assert.equal((await x.of('contract', p.id))[0].status, 'Ended');
  } finally {
    clock.shift = was;
  }
});
test('milestone payments open only when their stage closes', async () => {
  const { x, open } = await fresh(),
    p = await open('software');
  await x.to(p.id, 'testing');
  const r = (await x.of('receivable', p.id)).find((q) => q.trigger === 'qc');
  await refuse(
    x.go('Finance', 'receivable.invoice', { id: r.id, invoiceNo: 'S-9', date: today(), due: today() }),
    /after “User acceptance”/,
  );
  await x.to(p.id, 'delivery');
  await x.go('Finance', 'receivable.invoice', {
    id: r.id,
    invoiceNo: 'S-9',
    date: today(),
    due: today(),
  });
});
test('a failed check blocks acceptance; the latest answer counts', async () => {
  const p = await pick('software', 'testing'),
    u = (await all('unit')).find((q) => q.projectId === p.id),
    run = (ok) =>
      e.act(U.Engineer, 'test.save', {
        unitId: u.id,
        points: [{ param: 'Page response', ref: 800, meas: 820 }],
        checks: [
          'All agreed user stories work',
          'Role permissions are enforced',
          'Backup can be restored',
        ].map((param) => ({ param, ok })),
      });
  await run('no');
  await refuse(e.act(U.CTO, 'qc.decide', { id: u.id, pass: true }), /Not passed: All agreed/);
  await run('yes');
  await refuse(e.act(U.CTO, 'qc.decide', { id: u.id, pass: true }), /Record first: Release version/);
  await e.act(U.Engineer, 'unit.serial', {
    id: u.id,
    info: { 'Release version': '1', Repository: 'r' },
  });
  await refuse(e.act(U.Engineer, 'qc.decide', { id: u.id, pass: true }), /role cannot/);
  await e.act(U.CTO, 'qc.decide', { id: u.id, pass: true });
});
test('tickets show what covers them and priority contracts halve the time', async () => {
  const p = await pick('saas', 'service'),
    t = await rec(U.Admin, 'ticket.create', { projectId: p.id, subject: 'x', severity: 'High' });
  assert.equal(t.cover, 'Contract');
  assert.equal(Math.round((Date.parse(t.replyBy) - Date.parse(t.createdAt)) / 36e5), 4);
});
test('the activity log chain is intact, and an edit is noticed', async () => {
  assert.equal((await e.verifyLog()).ok, true);
  const l = store.state.logs[40],
    was = l.text;
  l.text = 'changed';
  assert.equal((await e.verifyLog()).at, l.seq);
  l.text = was;
});
test('every action is refused to roles outside its list', async () => {
  const { CAN, ROLE_NAMES } = await import('../frontend/public/core/config.mjs');
  for (const a of Object.keys(CAN))
    for (const r of ROLE_NAMES.filter((r) => !CAN[a].includes(r)))
      await refuse(e.act(U[r], a, {}), /role cannot/);
});
test('money never reaches roles that should not see it', async () => {
  for (const r of ['Engineer', 'Technician', 'IT Support']) {
    const s = await e.snapshot(U[r]);
    for (const k of [
      'project',
      'component',
      'purchase',
      'plan',
      'product',
      'contract',
      'unit',
      'visit',
    ])
      for (const x of s[k])
        for (const m of [
          'value',
          'price',
          'amount',
          'materialCost',
          'listPrice',
          'recurring',
          'quotes',
        ]) {
          assert.ok(!(m in x), `${r} sees ${k}.${m}`);
          assert.ok(!(x.lines || x.bom || []).some((l) => m in l), `${r} sees ${k} line ${m}`);
        }
    assert.equal(s.receivable.length + s.proposal.length + s.invoice.length, 0);
  }
});
test('nobody approves their own request, and size decides who does', async () => {
  const x = await rec(U.Manager, 'purchase.save', {
    costCentre: 'R&D',
    vendorId: 'V1',
    lines: [{ componentId: 'X-03', qty: 5, price: 14 }],
  });
  await e.act(U.Manager, 'purchase.submit', { id: x.id });
  const a = (await all('approval')).find((q) => q.refId === x.id);
  assert.equal(a.role, 'CTO');
  await refuse(e.act(U.Manager, 'approval.decide', { id: a.id, approve: true }), /needs the CTO/);
  const y = await rec(U.Admin, 'purchase.save', {
    costCentre: 'R&D',
    vendorId: 'V2',
    lines: [{ componentId: 'X-04', qty: 40, price: 5200 }],
  });
  await e.act(U.Admin, 'purchase.submit', { id: y.id });
  assert.equal((await all('approval')).find((q) => q.refId === y.id).role, 'CEO');
});
test('work cannot run ahead without a logged reason', async () => {
  const { x, open, s } = await fresh(),
    p = await open('hardware');
  await x.to(p.id, 'design');
  const pl = await x.go('Project Lead', 'plan.build', { projectId: p.id });
  await refuse(x.go('Manager', 'plan.approve', { id: pl.id }), /Requirements and design/);
  await x.go('CTO', 'plan.approve', { id: pl.id, overrideReason: 'Long-lead parts needed now' });
  assert.match(s.state.logs.at(-1).text, /went ahead early/);
});
test('stock adds up and vendor invoices are matched', async () => {
  const mv = await all('move');
  for (const k of await all('component')) {
    const m = mv.filter((x) => x.componentId === k.id);
    if (m.length) assert.ok(Math.abs(m.at(-1).balance - k.onHand) < 1e-6);
  }
  const b = (await all('purchase')).find((x) => x.status === 'Received'),
    i = await rec(U.Finance, 'invoice.save', {
      vendorId: b.vendorId,
      purchaseId: b.id,
      number: 'EXTRA-1',
      date: '2026-12-01',
      taxable: 999,
    });
  assert.equal(i.status, 'Mismatch');
  await refuse(
    e.act(U.Finance, 'invoice.pay', { id: i.id, date: '2026-12-02', ref: 'x' }),
    /approved before/,
  );
});
test('customer page shows progress and hides money', async () => {
  for (const p of await all('project'))
    assert.ok(!/"(value|amount|price)"/.test(JSON.stringify(await e.track(p.trackKey))));
  await refuse(e.track('guess'), /not valid/);
});

// 3.1.1: day-first entry, consistent outstanding balances, and production gates.
test('Current, past and next year display the full year; timestamps use India time', async () => {
  const { day, when } = await import('../frontend/public/js/ui.mjs');
  for (const year of ['2025', today().slice(0, 4), '2027', '2030']) {
    assert.equal(day(`${year}-12-30`), `30 Dec ${year}`);
  }
  assert.match(when('2026-12-31T20:00:00Z'), /^1 Jan 2027,/);
  assert.equal(day(''), '');
  assert.equal(day('2026-02-29'), '');
});

test('Day-first input permits unambiguous ISO paste and rejects impossible dates on both sides', async () => {
  const { parseDayFirst } = await import('../frontend/public/js/ui.mjs');
  const { date } = await import('../frontend/public/core/util.mjs');
  for (const input of ['04/02/2027', '04022027', '4 Feb 2027', '2027-02-04']) {
    assert.equal(parseDayFirst(input), '2027-02-04');
  }
  assert.equal(parseDayFirst('29/02/2024'), '2024-02-29');
  assert.equal(parseDayFirst(''), '');
  for (const value of ['29/02/2026', '31/04/2027', '11/13/2027', '12/31/2026', '2025-02-29']) {
    assert.equal(parseDayFirst(value), null);
  }
  assert.throws(() => date('2026-02-31', 'Required date'), /valid calendar/);
});

test('Due, unbilled and future payments use separate buckets including partial receipts', async () => {
  const { paymentSummary } = await import('../frontend/public/core/rules.mjs');
  const at = '2026-12-28';
  const projects = [
    { id: 'P', stageAt: { qc: at } },
    { id: 'C', status: 'Cancelled' },
  ];
  const base = { projectId: 'P', amount: 35400, trigger: 'period', due: at, receipts: [] };
  const rows = [
    base,
    { ...base, trigger: 'advance', amount: 42480 },
    { ...base, trigger: 'qc', amount: 150.25 },
    { ...base, due: '2027-01-06' },
    { ...base, trigger: 'delivery' },
    { ...base, cancelled: true },
    { ...base, projectId: 'C' },
    { ...base, invoiceNo: 'PAID', receipts: [{ amount: 35400 }] },
    { ...base, invoiceNo: 'PART', due: '2026-12-27', receipts: [{ amount: 250.25 }] },
    { ...base, invoiceNo: 'LATER', due: '2027-01-15' },
  ];
  const cash = paymentSummary(rows, projects, at);
  assert.equal(cash.invoiced.length, 2);
  assert.equal(cash.balance, 70549.75);
  assert.equal(cash.overdue, 35149.75);
  assert.equal(cash.unbilled.length, 3);
  assert.equal(cash.unbilledAmount, 78030.25);
  assert.equal(cash.scheduled.length, 2);
  assert.equal(cash.scheduledAmount, 70800);
});

test('Partial payments use paise and cannot be duplicated, overpaid or dated in the future', async () => {
  const { x, open } = await fresh();
  const project = await open('hardware');
  await x.to(project.id, 'advance');
  const advance = (await x.of('receivable', project.id)).find((r) => r.trigger === 'advance');
  const invoice = { id: advance.id, date: today(), due: today(), invoiceNo: 'REL-001' };
  await refuse(
    x.go('Finance', 'receivable.invoice', { ...invoice, due: addDays(today(), -1) }),
    /due date/,
  );
  await x.go('Finance', 'receivable.invoice', invoice);
  const pay = (args) =>
    x.go('Finance', 'receivable.receive', {
      id: advance.id,
      date: today(),
      ref: 'QA-TXN',
      amount: 34.51,
      ...args,
    });
  await refuse(pay({ date: addDays(today(), 1) }), /future/);
  await pay({});
  await refuse(pay({ ref: 'qa-txn' }), /already recorded/);
  await refuse(pay({ amount: advance.amount - 34.5, ref: 'QA-TXN2' }), /still due/);
  const cleared = await pay({ amount: advance.amount - 34.51, ref: 'QA-TXN2' });
  assert.equal(cleared.receipts.length, 2);
  assert.notEqual((await x.get(project.id)).stage, 'advance');
});

test('Hardware cannot pass a missing list of checks, even with a signed assembly', async () => {
  const { testResult } = await import('../frontend/public/core/rules.mjs');
  const result = testResult({ tests: [] }, { id: 'SAMPLE', round: 1, steps: [{ at: today() }] }, []);
  assert.equal(result.recorded, false);
  assert.equal(result.pass, false);
  const { x, open, s, ids } = await fresh();
  const p = await open('hardware');
  await x.to(p.id, 'plan');
  const plan = await x.go('Project Lead', 'plan.build', { projectId: p.id });
  const product = (await x.all('product')).find((row) => row.id === ids.hardware);
  await s.tx((t) => t.put('product', { ...product, tests: [] }));
  await refuse(x.go('Manager', 'plan.approve', { id: plan.id }), /Define checks/);
  assert.equal((await x.of('reservation', p.id)).length, 0);
});

test('Reporting lines cannot form a cycle', async () => {
  const { x, u } = await fresh();
  await x.go('CEO', 'user.save', { ...u.Engineer, managerId: u.Manager.id });
  await refuse(x.go('CEO', 'user.save', { ...u.Manager, managerId: u.Engineer.id }), /cycle/);
});


// 3.2: run each workflow through the same command and role checks as the Worker.
import { received, paymentSummary, activeReceipts } from '../frontend/public/core/rules.mjs';
import { mayDecide, canCheckBill, ROLE_NAMES, CUSTOMER_PRIVATE_FIELDS } from '../frontend/public/core/config.mjs';

const reason = 'Confirmed correction with the client';
const scheduledOrder = async () => {
  const fixture = await fresh();
  const { x, open } = fixture;
  const project = await open('hardware');
  await x.to(project.id, 'advance');
  const lines = () => x.of('receivable', project.id);
  const advance = (await lines()).find(row => row.trigger === 'advance');
  const issue = () => x.go('Finance', 'receivable.invoice', {
    id: advance.id, date: today(), due: addDays(today(), 5), invoiceNo: 'QA-S-001',
  });
  const payment = (amount, ref) => x.go('Finance', 'receivable.receive', {
    id: advance.id, amount, ref, mode: 'NEFT', date: today(),
  });
  return { ...fixture, project, lines, advance, issue, payment };
};

test('11 roles: contact data is omitted by the server, not hidden with CSS', async () => {
  const { x, s, u } = await fresh();
  assert.equal(ROLE_NAMES.length, 11);
  await x.go('Admin', 'customer.save', {
    name: 'QA Test Lab', contact: 'QA Contact', phone: '555 0153',
    email: 'lab@example.invalid', billing: 'Billing address', remarks: 'Private information',
  });
  const engine = createEngine(s);
  for (const role of ROLE_NAMES) {
    const rows = (await engine.snapshot(u[role])).customer;
    if (['IT Support', 'Technician'].includes(role)) {
      assert.equal(rows.length, 0);
    } else if (['CEO', 'CTO', 'CPO', 'CMO', 'Admin', 'Finance'].includes(role)) {
      assert.equal(rows[0].phone, '555 0153', role);
      assert.equal(rows[0].email, 'lab@example.invalid');
    } else {
      assert.equal(rows[0].name, 'QA Test Lab');
      for (const key of CUSTOMER_PRIVATE_FIELDS) assert.equal(key in rows[0], false, `${role}.${key}`);
    }
  }
  await refuse(x.go('Engineer', 'customer.save', { id: 'CU-0001', name: 'Changed' }), /role cannot/);
});

test('CPO can maintain products, manage work and cannot see or alter payments or staff access', async () => {
  const { x, u, s, open } = await fresh();
  const product = await x.go('CPO', 'product.save', { name: 'QA offering', flowId: 'software' });
  const project = await open('software', { productId: product.id });
  const edited = await x.go('CPO', 'project.update', { id: project.id, title: 'Updated title' });
  assert.equal(edited.title, 'Updated title');
  assert.ok(!('value' in edited));
  const task = await x.go('CPO', 'task.save', {
    projectId: project.id, title: 'QA task', start: today(), due: today(), assigneeId: u.Engineer.id,
  });
  assert.equal(task.assigneeId, u.Engineer.id);
  assert.deepEqual((await createEngine(s).snapshot(u.CPO)).invoice, []);
  for (const key of ['receivable.add', 'receipt.reverse', 'invoice.edit', 'user.save', 'setting.save']) {
    await refuse(x.go('CPO', key, {}), /role cannot/);
  }
});

test('Archiving freezes records and tracking; restoration retains closed status, log and ID', async () => {
  const { x, u, s, open } = await fresh();
  const engine = createEngine(s);
  const project = await open('software');
  const id = project.id;
  await refuse(x.go('CPO', 'project.archive', { id, reason }), /lost or cancelled/);
  await x.go('Manager', 'project.state', { id, state: 'Cancelled', reason });
  await refuse(x.go('CPO', 'project.archive', { id }), /reason/);
  await refuse(x.go('Admin', 'project.archive', { id, reason }), /role cannot/);
  const archived = await x.go('CPO', 'project.archive', { id, reason });
  assert.ok(archived.archivedAt);
  assert.equal(archived.status, 'Cancelled');
  assert.equal(archived.archivedBy, u.CPO.id);
  const seq = s.state.seq;
  await refuse(x.go('CEO', 'comment.add', { projectId: id, text: 'Ignored' }), /read-only/);
  await refuse(x.go('Admin', 'ticket.create', { projectId: id, subject: 'Ignored' }), /read-only/);
  await refuse(engine.act(u.CEO, 'file.add', { id: 'F-qa', projectId: id, name: 'f.pdf' }), /read-only/);
  await refuse(engine.track(project.trackKey), /not valid/);
  await refuse(engine.trackTicket(project.trackKey, { name: 'QA', subject: 'Test' }), /not valid/);
  assert.equal(s.state.seq, seq);
  assert.equal((await engine.snapshot(u.Engineer)).project[0].archiveHistory, undefined);
  assert.ok(!(await engine.log(u.Engineer, { projectId: id }))[0].text.includes(reason));
  const restored = await x.go('CEO', 'project.restore', { id, reason });
  assert.equal(restored.archivedAt, undefined);
  assert.equal(restored.archiveHistory.length, 2);
  assert.equal(restored.status, 'Cancelled');
  assert.equal((await engine.track(project.trackKey)).id, id);
  assert.equal((await engine.verifyLog()).ok, true);
});

test('A closed project with an outstanding invoice or open ticket cannot be hidden', async () => {
  const { x, project, issue, payment, advance } = await scheduledOrder();
  await issue();
  const id = project.id;
  await x.go('Manager', 'project.state', { id, state: 'Cancelled', reason });
  await refuse(x.go('CPO', 'project.archive', { id, reason }), /unpaid customer/);
  await payment(advance.amount, 'QA-AR');
  await x.go('Admin', 'ticket.create', { projectId: id, subject: 'Resolve before archive' });
  await refuse(x.go('CEO', 'project.archive', { id, reason }), /open tickets/);
});

test('Ticket changes use original priority deadlines, retain messages and enforce ticket teams', async () => {
  const project = await pick('saas', 'service');
  const ticket = await rec(U.Admin, 'ticket.create', {
    projectId: project.id, subject: 'Original subject', severity: 'High',
  });
  const id = ticket.id;
  await refuse(rec(U['IT Support'], 'ticket.edit', { id, reason, subject: 'Wrong team' }), /team/);
  await refuse(rec(U.CPO, 'ticket.edit', { id, severity: 'Other', reason }), /severity/);
  await refuse(rec(U.CPO, 'ticket.edit', { id, severity: 'Normal' }), /reason/);
  const shift = clock.shift;
  let corrected;
  try {
    clock.shift += 2 * DAY;
    corrected = await rec(U.CPO, 'ticket.edit', { id, subject: 'Updated', severity: 'Critical', reason });
  } finally {
    clock.shift = shift;
  }
  assert.equal(Date.parse(corrected.replyBy) - Date.parse(ticket.createdAt), 2 * 36e5);
  assert.equal(Date.parse(corrected.fixBy) - Date.parse(ticket.createdAt), DAY);
  assert.deepEqual(corrected.messages, ticket.messages);
  assert.equal(corrected.edits[0].before.subject, 'Original subject');
  await refuse(rec(U.CPO, 'ticket.edit', { id, reason, severity: 'High', expectedRevision: 0 }), /changed/);
  const internal = await rec(U.Engineer, 'ticket.create', { subject: 'IT request' });
  await refuse(rec(U.Engineer, 'ticket.edit', { id: internal.id, reason, subject: 'Blocked' }), /team/);
  await rec(U['IT Support'], 'ticket.edit', { id: internal.id, reason, subject: 'Printer' });
  await rec(U['IT Support'], 'ticket.update', { id: internal.id, status: 'Resolved', cause: 'Paper', fix: 'Refill' });
  await refuse(rec(U.Admin, 'ticket.edit', { id: internal.id, reason, subject: 'Closed' }), /Reopen/);
});

test('Vendor bill correction rechecks the same ID against goods and other bills; editors cannot approve', async () => {
  const isolated = memoryStore();
  const U = await loadSample(isolated);
  const engine = createEngine(isolated);
  const all = type => isolated.read(t => t.all(type));
  const rec = async (actor, action, args) => (await engine.act(actor, action, args)).record;
  const order = (await all('purchase')).find(b => b.status === 'Received');
  const bill = (await all('invoice')).find(i => i.purchaseId === order.id);
  const id = bill.id;
  assert.equal(bill.status, 'Matched');
  const duplicate = await rec(U.Admin, 'invoice.save', {
    vendorId: bill.vendorId, number: 'QA-OTHER', date: today(), taxable: 50,
  });
  await refuse(rec(U.Admin, 'invoice.edit', { id, reason, number: duplicate.number.toLowerCase() }), /already stored/);
  await refuse(rec(U.Finance, 'invoice.edit', { id, reason, purchaseId: null, number: 'New' }), /cannot be changed/);
  await refuse(rec(U.Admin, 'invoice.edit', { id, reason, due: addDays(bill.date, -1) }), /due date/);
  const revision = await rec(U.Manager, 'invoice.edit', { id, taxable: 1, reason });
  assert.equal(revision.status, 'Mismatch');
  assert.equal(revision.approvedBy, undefined);
  assert.equal(revision.createdBy, bill.createdBy);
  assert.equal(revision.purchaseId, bill.purchaseId);
  assert.equal(revision.createdAt, bill.createdAt);
  await refuse(rec(U.Manager, 'invoice.approve', { id, approve: true, remarks: 'Accept' }), /corrected/);
  const restored = await rec(U.Finance, 'invoice.edit', { id, number: 'QA-CORRECTED', taxable: bill.taxable, reason });
  assert.equal(restored.status, 'Matched');
  assert.equal(restored.edits[0].by, U.Manager.id);
  assert.equal(canCheckBill(U.Manager, restored), false);
  assert.equal(restored.id, bill.id);
  await refuse(rec(U.CTO, 'invoice.approve', { id, approve: true, expectedRevision: 0 }), /changed/);
  await rec(U.CTO, 'invoice.approve', { id, approve: true, expectedRevision: 2 });
  await refuse(rec(U.Admin, 'invoice.edit', { id, reason, taxable: 10 }), /pending vendor invoice/);
  await rec(U.Finance, 'invoice.pay', { id, date: today(), ref: 'QA-VENDOR-1' });
  await refuse(rec(U.Admin, 'invoice.edit', { id, reason, taxable: 100 }), /pending vendor invoice/);
  const second = await rec(U.Admin, 'invoice.save', {
    vendorId: bill.vendorId, purchaseId: order.id,
    number: 'QA-ADDITIONAL', taxable: bill.taxable, date: today(),
  });
  assert.equal(second.status, 'Mismatch');
  const checked = await rec(U.Admin, 'invoice.edit', { id: second.id, reason, gst: 20 });
  assert.equal(checked.status, 'Mismatch');
});

test('Vendor invoice edits retain the original file; duplicate and stale corrections roll back', async () => {
  const { x, u, s } = await fresh();
  const file = await x.go('Admin', 'file.add', { id: 'F-qa', kind: 'Vendor invoice', name: 'source.pdf' });
  const bill = await x.go('Admin', 'invoice.save', {
    number: 'QA-01', vendorId: 'V1', taxable: 100, gst: 18, date: today(), fileId: file.id,
  });
  const id = bill.id;
  const results = await Promise.allSettled(['QA-02', 'QA-03'].map(number =>
    x.go('Admin', 'invoice.edit', { id, reason, expectedRevision: 0, number })));
  assert.equal(results.filter(result => result.status === 'rejected').length, 1);
  const data = await createEngine(s).snapshot(u.Admin);
  assert.equal(data.invoice.length, 1);
  assert.equal(data.invoice[0].fileId, file.id);
  assert.equal(data.file[0].ref, id);
  assert.equal(data.invoice[0].edits.length, 1);
  await refuse(x.go('Finance', 'invoice.edit', { id, reason, fileId: 'another' }), /evidence/);
});


test('A split conserves the agreed total, GST and billing stage; a conflicting split rolls back', async () => {
  const { x, lines, advance } = await scheduledOrder();
  const total = async () => (await lines()).reduce((sum, line) => sum + Math.round(line.amount * 100), 0);
  const before = await total();
  const split = { id: advance.id, amount: 245.17, label: 'Second advance', reason };
  await refuse(x.go('Finance', 'receivable.add', { ...split, amount: advance.amount }), /positive balance/);
  await refuse(x.go('CEO', 'receivable.add', { ...split, amount: 0.005 }), /at least/);
  await refuse(x.go('CEO', 'receivable.add', { ...split, trigger: 'delivery' }), /billing stage/);
  const line = await x.go('Finance', 'receivable.add', { ...split, expectedRevision: 0 });
  assert.equal(line.trigger, 'advance');
  assert.equal(line.splitFrom, advance.id);
  assert.equal(line.amount, 245.17);
  assert.equal(await total(), before);
  await refuse(x.go('CEO', 'receivable.add', { ...split, expectedRevision: 0 }), /changed/);
  await refuse(x.go('CEO', 'receivable.add', split), /distinct/);
  await refuse(x.go('Finance', 'receivable.edit', { id: line.id, amount: 300, reason }), /another unbilled/);
  const other = (await lines()).find(item => item.trigger !== 'advance');
  await refuse(x.go('Finance', 'receivable.edit', {
    id: line.id, amount: 300, offsetId: other.id, reason,
  }), /another unbilled/);
  const edited = await x.go('Finance', 'receivable.edit', {
    id: line.id, amount: 300, offsetId: advance.id, label: 'Second payment', reason,
  });
  assert.equal(edited.amount, 300);
  assert.equal(edited.edits[0].before.amount, 245.17);
  assert.equal(await total(), before);
  const splitRows = (await lines()).filter(r => r.trigger === 'advance');
  assert.equal(splitRows.reduce((total, r) => total + r.pct, 0), advance.pct);
});

test('Changing terms updates both due dates; an issued amount and a paid invoice stay locked', async () => {
  const { x, project, advance, issue, payment } = await scheduledOrder();
  const id = advance.id;
  await issue();
  await refuse(x.go('Finance', 'receivable.edit', { id, reason, due: addDays(today(), -1) }), /due date/);
  await refuse(x.go('Finance', 'receivable.add', { id, label: 'Extra', amount: 2, reason }), /issued invoice/);
  await refuse(x.go('Finance', 'receivable.edit', { id, reason, amount: 3 }), /issued invoice/);
  const due = addDays(today(), 18);
  const line = await x.go('Finance', 'receivable.edit', { id, due, reason });
  const bill = (await x.of('invoice', project.id)).find(i => i.receivableId === id);
  assert.equal(bill.due, line.due);
  assert.equal(bill.total, line.amount);
  assert.equal(line.due, due);
  assert.equal(bill.edits[0].before.due, addDays(today(), 5));
  await refuse(x.go('Finance', 'invoice.edit', { id: bill.id, reason, number: 'QA-02' }), /pending vendor/);
  await payment(advance.amount, 'QA-TERMS');
  await refuse(x.go('CEO', 'receivable.edit', { id, reason, label: 'Second' }), /settled invoice/);
});

test('Independent reversal restores invoice, progress and balance without deleting the receipt or reusing its reference', async () => {
  const { x, u, s, project, advance, lines, issue, payment } = await scheduledOrder();
  const { id } = advance;
  await issue();
  const first = await payment(100, 'QA-A');
  await payment(advance.amount - 100, 'QA-B');
  const line = async () => (await lines()).find(r => r.id === id);
  const invoice = async () => (await x.of('invoice', project.id)).find(i => i.receivableId === id);
  assert.equal((await invoice()).status, 'Paid');
  const engine = createEngine(s);
  const request = { id, ref: 'QA-A', reason: 'Correction with private bank details' };
  await refuse(x.go('Finance', 'receipt.reverse', { id, ref: 'QA-A' }), /reason/);
  const q = await x.go('Finance', 'receipt.reverse', request);
  assert.equal(q.status, 'Waiting');
  assert.equal(q.role, 'CEO');
  assert.equal(advance.amount, received(await line()));
  assert.equal(mayDecide(u.CEO, q), true);
  assert.equal(mayDecide(u.Finance, q), false);
  assert.equal((await engine.snapshot(u.Manager)).approval.some(item => item.id === q.id), false);
  await refuse(x.go('CEO', 'receipt.reverse', request), /already waiting/);
  for (const role of ['Finance', 'Manager', 'CTO']) {
    await refuse(x.go(role, 'approval.decide', { id: q.id, approve: true }), /independent/);
  }
  await refuse(x.go('CEO', 'approval.decide', { id: q.id, approve: 'false' }), /Choose/);
  await x.go('CEO', 'approval.decide', { id: q.id, approve: true });
  await refuse(x.go('CEO', 'approval.decide', { id: q.id, approve: true }), /already been decided/);
  const result = await line();
  assert.equal(result.receipts.length, 2);
  assert.equal(activeReceipts(result).length, 1);
  assert.equal(result.receipts[0].ref, first.receipts[0].ref);
  assert.equal(result.receipts[0].reversalId, q.id);
  assert.equal(result.receipts[0].reversedBy, u.CEO.id);
  assert.equal(received(result), advance.amount - 100);
  assert.equal((await invoice()).status, 'Part paid');
  assert.equal(paymentSummary([result], [project]).balance, 100);
  assert.equal((await x.get(project.id)).stage, 'advance');
  await refuse(payment(100, 'qa-a'), /already recorded/);
  await refuse(x.go('Finance', 'receipt.reverse', request), /already reversed/);
  const roles = [u.Engineer, u.Manager, u.CTO];
  for (const actor of roles) {
    const data = await engine.snapshot(actor);
    const log = await engine.log(actor, { projectId: project.id });
    assert.ok(!JSON.stringify({ data, log }).includes(request.reason));
  }
  const second = await x.go('CEO', 'receipt.reverse', { ...request, ref: 'QA-B' });
  await refuse(x.go('CEO', 'approval.decide', { id: second.id, approve: true }), /independent/);
  await x.go('Finance', 'approval.decide', { id: second.id, approve: true });
  assert.equal(received(await line()), 0);
  assert.equal((await invoice()).status, 'Raised');
  assert.equal(paymentSummary([await line()], [project]).balance, advance.amount);
  assert.equal((await engine.verifyLog()).ok, true);
});

test('A rejected reversal stays booked; Finance has no purchase approval authority', async () => {
  const { x, s, u, advance, issue, payment, lines } = await scheduledOrder();
  await issue();
  await payment(75, 'QA-C');
  const q = await x.go('CEO', 'receipt.reverse', { id: advance.id, ref: 'QA-C', reason });
  const ask = { id: q.id, approve: false };
  await refuse(x.go('Finance', 'approval.decide', ask), /why/);
  const done = await x.go('Finance', 'approval.decide', { ...ask, remarks: 'Verified against bank statement' });
  assert.equal(done.status, 'Rejected');
  assert.equal(received((await lines()).find(item => item.id === advance.id)), 75);
  const purchase = await x.go('Admin', 'purchase.save', {
    costCentre: 'QA', vendorId: 'V1', lines: [{ componentId: 'X-03', qty: 5, price: 40 }],
  });
  await x.go('Admin', 'purchase.submit', { id: purchase.id });
  const record = (await createEngine(s).snapshot(u.CEO)).approval.find(r => r.refId === purchase.id);
  assert.equal(mayDecide(u.Finance, record), false);
  await refuse(x.go('Finance', 'approval.decide', { id: record.id, approve: true }), /needs the/);
});
