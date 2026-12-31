// Reads the records and works out where a project stands. Nobody ticks a stage by hand.
import { stagesOf, flowOf, has } from './flows.mjs';
import { r2, sum, today, addDays } from './util.mjs';

const n_ = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
// Parts matter only when the project type buys parts and the plan really lists some
export const usesParts = (p, plan) => has(p, 'procure') && !(plan?.status === 'Approved' && !plan.lines.some((l) => !l.service));
export const openPurchase = (p) => !['Received', 'Cancelled'].includes(p.status);
export const isLate = (p, t = today()) => ['Ordered', 'Part received'].includes(p.status) && p.expected && p.expected < t;
export const activeReceipts = r => (r.receipts || []).filter(item => !item.reversedAt);
export const received = r => r2(sum(activeReceipts(r), item => item.amount));
export const canSplit = r => !r.cancelled && !r.contractId && r.trigger !== 'period'
  && !r.invoiceNo && !r.receipts?.length && r.amount > 0.01;
export const canSchedule = p => !!p?.confirmedAt && !p.archivedAt
  && !['On hold', 'Cancelled', 'Lost'].includes(p.status);
export const ongoing = p => !!p && !p.archivedAt && !['Lost', 'Cancelled'].includes(p.status);
export const mayArchive = p => !p?.archivedAt && ['Cancelled', 'Lost'].includes(p?.status);
export const openForBilling = (p, line) => line.trigger === 'advance' || !!p.stageAt?.[line.trigger];
// Receipts are booked against raised invoices, not against future or cancelled instalments.
export const outstanding = (line) => r2(Math.max(0, line.amount - received(line)));
export function paymentGroup(line, project, asOf = today()) {
  if (line.cancelled || outstanding(line) <= 0) return 'settled';
  // An invoiced balance still needs reconciliation if the project is later cancelled.
  if (line.invoiceNo) return 'invoiced';
  if (!project || ['Lost', 'Cancelled'].includes(project.status)) return 'inactive';
  if (line.trigger === 'period') return line.due && line.due <= addDays(asOf, 7) ? 'unbilled' : 'scheduled';
  return openForBilling(project, line) ? 'unbilled' : 'scheduled';
}

export function paymentSummary(lines, projects, asOf = today()) {
  const index = new Map(projects.map(project => [project.id, project]));
  const groups = { invoiced: [], unbilled: [], scheduled: [] };
  for (const row of lines) {
    const group = paymentGroup(row, index.get(row.projectId), asOf);
    if (groups[group]) groups[group].push(row);
  }
  for (const group of Object.values(groups)) {
    group.sort((a, b) => (a.due || '9999-12-31').localeCompare(b.due || '9999-12-31'));
  }
  const late = groups.invoiced.filter(row => row.due && row.due < asOf);
  const total = rows => r2(sum(rows, outstanding));
  return {
    ...groups, late,
    balance: total(groups.invoiced), overdue: total(late),
    unbilledAmount: total(groups.unbilled), scheduledAmount: total(groups.scheduled),
  };
}

export const reservedFor = (reservations, componentId, exceptProject) => sum(reservations.filter((r) => r.componentId === componentId && r.projectId !== exceptProject), (r) => r.qty - (r.issued || 0));

// Is every line of the plan either in stock for this project or already issued?
export function coverage(project, plan, reservations) {
  if (!plan) return { lines: [], short: [] };
  const lines = plan.lines.filter((l) => !l.service).map((l) => {
    const r = reservations.find((x) => x.projectId === project.id && x.componentId === l.componentId);
    return { ...l, reserved: r?.qty || 0, issued: r?.issued || 0, missing: r2(Math.max(0, l.required - (r?.qty || 0))) };
  });
  return { lines, short: lines.filter((l) => l.missing > 0) };
}

export function testResult(product, unit, tests) {
  const mine = tests.filter((t) => t.unitId === unit.id && t.round === (unit.round || 1)).sort((a, b) => (a.id > b.id ? 1 : -1));
  const rows = (product?.tests || []).map((spec) => {
    const pts = mine.flatMap((t) => (t.points || []).filter((p) => p.param === spec.param));
    if (spec.kind === 'check') return { ...spec, count: pts.length, worst: null, pass: pts.length ? !!pts.at(-1).ok : null }; // the latest answer counts
    const worst = pts.length ? Math.max(...pts.map((p) => Math.abs(p.meas - p.ref) / spec.fullScale * 100)) : null;
    return { ...spec, count: pts.length, worst: worst == null ? null : r2(worst), pass: worst == null ? null : worst <= spec.tolPct };
  });
  return {
    rows,
    recorded: rows.length > 0 && rows.every(r => r.count > 0),
    pass: rows.length > 0 && rows.every(r => r.pass),
  };
}

// d = { customers, proposals, ... } arrays already limited to this project (customer & product are single records)
export function evaluate(p, d) {
  const plan = d.plan, units = d.units, tests = d.tests;
  const cov = coverage(p, plan, d.reservations);
  const once = d.receivables.filter((r) => !r.cancelled && r.trigger !== 'period'), adv = once.filter((r) => r.trigger === 'advance'), openPay = once.filter((r) => received(r) < r.amount), mat = usesParts(p, plan), ct = d.contract, visits = (d.visits || []).filter((v) => !['Done', 'Cancelled'].includes(v.status)), late = visits.filter((v) => v.date < today()), bills = d.receivables.filter((r) => !r.cancelled && r.trigger === 'period' && received(r) < r.amount && r.due <= today());
  const tr = units.map((u) => ({ u, ...testResult(d.product, u, tests) }));
  const ncr = d.ncrs.filter((n) => n.status !== 'Closed'), tickets = d.tickets.filter((t) => t.status !== 'Resolved');
  const steps = units.flatMap((u) => u.steps), pc = (a, b) => (b ? Math.round(a / b * 100) : 0);
  const res = {
    onboard: [d.customer?.status === 'Active', d.customer?.status === 'Active' ? 100 : pc(Object.values(d.customer?.checks || {}).filter(Boolean).length, 4), ['Finish the onboarding checks for this customer']],
    proposal: [d.proposals.some((x) => x.status === 'Accepted'), { Draft: 20, 'Awaiting approval': 40, Approved: 60, Sent: 80 }[d.proposals.at(-1)?.status] || 0,
      [{ undefined: 'Write a proposal', Draft: 'Submit the proposal for approval', 'Awaiting approval': 'Proposal is waiting for approval', Approved: 'Send the approved proposal to the customer', Sent: 'Record the customer’s answer' }[d.proposals.at(-1)?.status] || 'Write a revised proposal']],
    order: [!!p.confirmedAt, 0, [has(p, 'proposal') ? 'Record the customer’s order' : 'Approve the start']],
    advance: [!!p.confirmedAt && adv.every((r) => received(r) >= r.amount), pc(sum(adv, received), sum(adv, (r) => r.amount)), adv.filter((r) => received(r) < r.amount).map((r) => (r.invoiceNo ? `Waiting for ${r.label.toLowerCase()} payment` : `Raise the invoice for ${r.label.toLowerCase()}`))],
    design: [d.designs.some((x) => x.status === 'Approved') && !d.designs.some((x) => x.status !== 'Approved'), pc(d.designs.filter((x) => x.status === 'Approved').length, d.designs.length), [!d.designs.length ? 'Open the design discussion' : 'Settle the open design points and approve']],
    plan: [plan?.status === 'Approved', plan ? 60 : 0, [plan ? 'Approve the plan' : 'Build the plan']],
    tasks: [d.tasks.length > 0 && d.tasks.every((t) => t.assigneeId), pc(d.tasks.filter((t) => t.assigneeId).length, d.tasks.length), [d.tasks.length ? `${n_(d.tasks.filter((t) => !t.assigneeId).length, 'task')} without an owner` : 'Tasks are created when the plan is approved']],
    procure: [plan?.status === 'Approved' && !cov.short.length, pc(cov.lines.length - cov.short.length, cov.lines.length), [`${n_(cov.short.length, 'part')} still to arrive`, ...d.purchases.filter((x) => isLate(x)).map((x) => `${x.id} is late`)]],
    assembly: [(!mat || !!p.kitIssuedAt) && units.length > 0 && units.every((u) => u.steps.every((s) => s.at)), pc(steps.filter((s) => s.at).length, steps.length), [!mat || p.kitIssuedAt ? `${n_(steps.filter((s) => !s.at).length, 'step')} left` : 'Issue the parts kit']],
    testing: [units.length > 0 && units.every((u) => u.steps.every((s) => s.at)) && tr.every((x) => x.recorded), pc(sum(tr, (x) => x.rows.filter((r) => r.count).length), sum(tr, (x) => x.rows.length)), [d.product?.tests?.length ? 'Record a result for every check' : 'Add test criteria under Offerings first']],
    qc: [units.length > 0 && units.every((u) => u.qc?.result === 'Pass') && !ncr.length, pc(units.filter((u) => u.qc?.result === 'Pass').length, units.length), [...(ncr.length ? [`${n_(ncr.length, 'quality issue')} open`] : []), 'Review the results and accept or send back each item']],
    delivery: [!!d.shipment?.deliveredAt, d.shipment?.dispatchedAt ? 80 : pc(Object.values(d.shipment?.checks || {}).filter(Boolean).length, flowOf(p).checks.length || 1) * 0.6, [d.shipment?.dispatchedAt ? 'Record the customer’s sign-off' : 'Finish the delivery checks and hand over']],
    balance: [!!p.confirmedAt && !openPay.length, pc(sum(once, received), sum(once, (r) => r.amount)), openPay.map((r) => (r.invoiceNo ? `Waiting for ${r.label.toLowerCase()} payment` : `Raise the invoice for ${r.label.toLowerCase()}`))],
    service: [ct?.status === 'Ended', ct ? 50 : 0, !ct ? ['Start the contract'] : [...(late.length ? [`${n_(late.length, 'planned visit')} overdue`] : []), ...(bills.length ? [`${n_(bills.length, 'period')} to invoice or collect`] : []), ...(!late.length && visits.length ? [`Next visit ${visits.map((v) => v.date).sort()[0]}`] : []), `Renewal due ${ct.end}`]],
    support: [false, 0, [tickets.length ? `${n_(tickets.length, 'support ticket')} open` : 'No open issues']],
  };
  const stages = stagesOf(flowOf(p)), rows = stages.map((s, i) => { const [done, pct, todo] = res[s.key]; return { n: i + 1, ...s, done, pct: done ? 100 : Math.min(99, Math.round(pct)), todo: done ? [] : todo.filter(Boolean) }; });
  const cur = rows.find((s) => !s.done);
  rows.forEach((s) => { s.state = s.done ? 'done' : s === cur ? 'now' : 'wait'; });
  // The pace of the job: last planned task, parts still on the way, or the dispatch buffer
  return { rows, current: cur, progress: Math.round(sum(rows.filter((s) => !['service', 'support'].includes(s.key)), (s) => s.pct) / rows.filter((s) => !['service', 'support'].includes(s.key)).length), cov, tests: tr };
}
