// Correction commands run in the same transaction as the underlying activity log.
// Never copy a client object into a stored record. Re-read links, prices and authority here.
import { VENDOR_BILL_STATES, mayDecide } from './config.mjs';
import { clip, date, addDays, nowISO, need, num, r2, sum } from './util.mjs';
import { canSchedule, canSplit, mayArchive, received, openPurchase } from './rules.mjs';

const changed = 'This record has changed. Refresh and review it again.';
const money = n => '₹' + n.toLocaleString('en-IN', { maximumFractionDigits: 2 });
const fields = (obj, keys) => Object.fromEntries(keys.map(key => [key, obj[key] ?? null]));
function sameVersion(record, args) {
  if (args.expectedUpdatedAt != null) need(record.updatedAt === args.expectedUpdatedAt, changed, 409);
  if (args.expectedRevision != null) need((record.revision || 0) === args.expectedRevision, changed, 409);
}
function reason(args) {
  const why = clip(args.reason, 300);
  need(why.length >= 5, 'Give a short reason for the change (at least 5 characters).');
  return why;
}
function correct(c, record, values, why) {
  const before = fields(record, Object.keys(values));
  need(Object.keys(values).some(key => before[key] !== values[key]), 'Nothing has changed.');
  const edit = { at: nowISO(), by: c.user.id, reason: why, before, after: { ...values } };
  (record.edits ||= []).push(edit);
  record.revision = (record.revision || 0) + 1;
  Object.assign(record, values);
}
function amount(value, label, min = 0.01) {
  need(['number', 'string'].includes(typeof value), `Enter ${label.toLowerCase()}.`);
  const n = num(value, label, { min });
  need(r2(n) === n, `${label} can have at most two decimal places.`);
  return n;
}

export function ticketTeam(user, ticket) {
  return ticket.internal ? ['IT Support', 'Admin'].includes(user.role) : user.role !== 'IT Support';
}
async function editTicket(c, args) {
  const ticket = await c.get('ticket', args.id, 'Ticket');
  need(ticketTeam(c.user, ticket), 'Use the team responsible for this ticket.', 403);
  need(ticket.status !== 'Resolved', 'Reopen the ticket before editing it.', 409);
  sameVersion(ticket, args);
  const why = reason(args);
  const subject = clip(args.subject ?? ticket.subject, 160);
  need(subject, 'Say what the problem is.');
  const severity = args.severity ?? ticket.severity;
  const { sla } = await c.settings();
  need(typeof severity === 'string' && Object.hasOwn(sla, severity), 'Choose a listed severity.');
  const values = { subject, severity };
  const prior = ticket.severity;
  if (prior !== severity) {
    // Editing a ticket never restarts its SLA. Recover priority cover on pre-3.2 tickets
    // from the original fix window, not the contract's possibly renewed terms today.
    const opened = Date.parse(ticket.createdAt);
    const previousHours = (Date.parse(ticket.fixBy) - opened) / 36e5;
    const legacyPriority = ticket.cover === 'Contract'
      && Math.abs(previousHours - sla[prior]?.fix / 2) < 0.02;
    const factor = ticket.slaFactor ?? (legacyPriority ? 0.5 : 1);
    const deadline = hours => new Date(opened + hours * factor * 36e5).toISOString();
    Object.assign(values, {
      slaFactor: factor,
      replyBy: deadline(sla[severity].reply),
      fixBy: deadline(sla[severity].fix),
    });
  }
  correct(c, ticket, values, why);
  await c.put('ticket', ticket);
  const notify = ticket.internal ? ['role:IT Support'] : ['role:Manager', ...(severity === 'Critical' ? ['role:CTO', 'role:CMO'] : [])];
  await c.note([...notify, ticket.assigneeId], `${ticket.id} updated: ${severity} · ${subject}`, 'support');
  c.say(`Corrected ticket ${ticket.id} (${prior} → ${severity}) — ${why}`, ticket.projectId);
  return ticket;
}

function matching(order, invoices, taxable, tolerance, excludeId) {
  if (!order) return { status: 'Checked', check: 'No purchase order linked. Approver must confirm the spend.' };
  const arrived = r2(sum(order.lines, line => line.got * line.price));
  const others = invoices.filter(i => i.direction === 'Purchase' && i.purchaseId === order.id
    && i.status !== 'Rejected' && i.id !== excludeId);
  const total = r2(taxable + sum(others, i => i.taxable));
  const ok = Math.abs(r2(total - arrived)) <= Math.max(1, arrived * tolerance / 100);
  return {
    status: ok ? 'Matched' : 'Mismatch',
    check: ok ? `Order, goods received and invoice agree (${money(arrived)}).`
      : `Goods received are worth ${money(arrived)}; invoices so far add up to ${money(total)}.`,
  };
}
async function vendorBill(c, args, edit) {
  const existing = edit ? await c.get('invoice', args.id, 'Invoice') : null;
  const why = edit ? reason(args) : '';
  if (edit) {
    need(existing.direction === 'Purchase' && VENDOR_BILL_STATES.includes(existing.status)
      && !existing.history && !existing.approvedBy && !existing.paidOn,
      'Only a pending vendor invoice can be corrected.', 409);
    sameVersion(existing, args);
    for (const key of ['vendorId', 'purchaseId', 'projectId', 'direction', 'fileId', 'staffPaid']) {
      need(!(key in args) || args[key] === existing[key], 'The party, order and evidence cannot be changed.');
    }
  }
  const data = { ...existing, ...args };
  const vendor = await c.get('vendor', data.vendorId, 'Vendor');
  const number = clip(data.number, 60);
  need(number, 'Enter the invoice number.');
  const invoices = await c.all('invoice');
  need(!invoices.some(i => i.direction === 'Purchase' && i.vendorId === vendor.id
      && i.id !== existing?.id && i.number.toLowerCase() === number.toLowerCase()),
    `Invoice ${number} from ${vendor.name} is already stored.`, 409);
  const taxable = amount(data.taxable, 'Taxable value');
  const gst = amount(data.gst || 0, 'GST', 0);
  const invoiceDate = date(data.date, 'Invoice date');
  const due = date(data.due, 'Due date', true) || addDays(invoiceDate, vendor.termsDays || 0);
  need(due >= invoiceDate, 'The due date cannot be before the invoice date.');
  const order = data.purchaseId ? await c.get('purchase', data.purchaseId, 'Purchase') : null;
  need(!order || order.vendorId === vendor.id, 'That purchase order is for a different vendor.');
  const match = matching(order, invoices, taxable, (await c.settings()).matchTolerance, existing?.id);
  const values = { number, date: invoiceDate, due, taxable, gst, total: r2(taxable + gst), ...match };
  const bill = existing || {
    id: await c.id('IN'), direction: 'Purchase', vendorId: vendor.id,
    purchaseId: order?.id || null, projectId: order?.projectId || null,
    fileId: args.fileId || null, staffPaid: args.staffPaid || null, ...values,
  };
  if (edit) {
    correct(c, bill, values, why);
    bill.editedBy = c.user.id;
  } else if (bill.fileId) {
    const file = await c.get('file', bill.fileId, 'File');
    need(file.kind === 'Vendor invoice' && file.createdBy === c.user.id && !file.ref
      && (!file.projectId || file.projectId === bill.projectId), 'Choose a new vendor invoice file.', 409);
    await c.put('file', { ...file, ref: bill.id, projectId: bill.projectId });
  }
  await c.put('invoice', bill);
  const action = edit ? 'Corrected' : 'Stored';
  await c.note(c.user.role === 'Manager' ? 'role:CTO' : 'role:Manager',
    `${action} vendor invoice ${number} from ${vendor.name}: ${match.status === 'Matched' ? 'matches the order' : 'needs a check'}`, 'invoices');
  c.say(`${action} invoice ${number} from ${vendor.name} (${bill.status.toLowerCase()})${why ? ` — ${why}` : ''}`, bill.projectId, bill.total);
  return bill;
}

// A new collection milestone divides an unbilled line. It never increases the
// order total or lets an advance be postponed by switching its stage.
async function schedule(c, args, split) {
  const line = await c.get('receivable', args.id, 'Payment');
  const project = await c.get('project', line.projectId, 'Project');
  need(canSchedule(project), 'Use a confirmed, open project.', 409);
  need(!line.cancelled && line.amount > 0, 'This instalment is inactive.', 409);
  sameVersion(line, args);
  const why = reason(args);
  const label = clip(args.label ?? (split ? '' : line.label), 80);
  if (line.contractId || line.trigger === 'period') {
    need(label === line.label, 'Contract period names are fixed.', 409);
  }
  need(label, 'Name the instalment.');
  const lines = await c.all('receivable');
  const unique = !lines.some(other => other.projectId === project.id && !other.cancelled
    && (split || other.id !== line.id) && other.label.toLowerCase() === label.toLowerCase());
  need(unique || (!split && label === line.label), 'Choose a distinct instalment name.', 409);
  const value = amount(args.amount ?? (split ? null : line.amount), 'Amount');
  need(!args.trigger || args.trigger === line.trigger, 'The agreed billing stage cannot be changed.', 409);
  const fixed = line.invoiceNo || line.contractId || line.trigger === 'period' || line.receipts?.length;
  need(!fixed || (!split && value === line.amount),
    'An issued invoice or contract amount cannot be altered.', 409);
  need(value >= received(line) || split, 'The amount is below the receipts already posted.');
  let saved;
  if (split) {
    need(canSplit(line) && value < line.amount, 'Leave a positive balance on the original instalment.');
    const share = line.pct == null ? null : r2(line.pct * value / line.amount);
    correct(c, line, {
      amount: r2(line.amount - value), pct: share == null ? null : r2(line.pct - share),
    }, why);
    await c.put('receivable', line);
    saved = await c.put('receivable', {
      id: await c.id('RC'), projectId: line.projectId, customerId: line.customerId,
      label, pct: share, trigger: line.trigger, amount: value, invoiceNo: null,
      receipts: [], splitFrom: line.id, splitReason: why,
    });
  } else {
    const values = { label };
    if (value !== line.amount) {
      const other = lines.find(row => row.id === args.offsetId);
      need(other && other.id !== line.id && other.projectId === line.projectId
        && other.trigger === line.trigger && canSplit(other),
        'Select another unbilled instalment at the same stage to balance the change.', 409);
      need(args.offsetRevision == null || args.offsetRevision === (other.revision || 0), changed, 409);
      const total = r2(line.amount + other.amount);
      need(value < total, 'Leave a positive balance on the other instalment.');
      const pct = line.pct == null || other.pct == null ? null : r2(line.pct + other.pct);
      values.amount = value;
      values.pct = pct == null ? null : r2(pct * value / total);
      correct(c, other, {
        amount: r2(total - value), pct: pct == null ? null : r2(pct - values.pct),
      }, why);
      await c.put('receivable', other);
    }
    if (args.due !== undefined && args.due !== line.due) {
      need(line.invoiceNo && received(line) < line.amount,
        'Only an outstanding invoice can have its due date revised.', 409);
      const invoice = await salesInvoice(c, line);
      const due = date(args.due, 'Due date');
      need(due >= line.invoiceDate, 'The due date cannot be before the invoice date.');
      values.due = due;
      correct(c, invoice, { due }, why);
      await c.put('invoice', invoice);
    }
    need(!line.invoiceNo || received(line) < line.amount, 'A settled invoice is locked.', 409);
    correct(c, line, values, why);
    saved = await c.put('receivable', line);
  }
  const action = split ? `Split ${line.id} to create ${saved.id}` : `Revised ${line.id}`;
  await c.note(c.user.role === 'CEO' ? 'role:Finance' : 'role:CEO',
    `${project.id}: ${action} · ${label}`, `project-${project.id}--commercial`);
  c.say(`${action}: ${label} — ${why}`, project.id, value);
  return saved;
}

async function salesInvoice(c, line) {
  const matches = (await c.all('invoice')).filter(invoice => invoice.direction === 'Sales'
    && invoice.receivableId === line.id && invoice.projectId === line.projectId);
  need(matches.length === 1 && matches[0].number === line.invoiceNo && matches[0].total === line.amount,
    'Reconcile this line with its sales invoice before making a correction.', 409);
  return matches[0];
}

async function requestReversal(c, args) {
  const line = await c.get('receivable', args.id, 'Payment');
  const why = reason(args);
  need(line.invoiceNo && !line.cancelled, 'An active invoice is required.');
  const receipt = line.receipts.find(item => item.ref === args.ref);
  need(receipt && !receipt.reversedAt, 'This receipt is missing or already reversed.', 409);
  await salesInvoice(c, line);
  need(!(await c.all('approval')).some(q => q.kind === 'receipt' && q.status === 'Waiting'
    && q.refId === line.id && q.receiptRef === receipt.ref), 'A reversal is already waiting.', 409);
  const role = c.user.role === 'CEO' ? 'Finance' : 'CEO';
  need((await c.all('user')).some(u => u.id !== c.user.id && u.active !== false && u.role === role),
    `An independent ${role} user is needed to review this request.`, 409);
  const request = await c.put('approval', {
    id: await c.id('AP'), kind: 'receipt', refId: line.id, projectId: line.projectId,
    title: `Reverse receipt on invoice ${line.invoiceNo}`, amount: receipt.amount,
    receiptRef: receipt.ref, receiptDate: receipt.date, reason: why, role,
    status: 'Waiting', askedBy: c.user.id,
  });
  await c.note(`role:${role}`, `Review ${request.id}: ${request.title}`, 'approvals');
  c.say(`Requested reversal ${request.id} on ${line.id} — ${why}`, line.projectId, receipt.amount);
  return request;
}

export async function decideReversal(c, request, args) {
  need(mayDecide(c.user, request), `An independent ${request.role} must decide this request.`, 403);
  const remarks = clip(args.remarks, 300);
  need(args.approve === true || args.approve === false || args.approve === undefined,
    'Choose Approve or Reject.');
  const approve = args.approve === true;
  need(approve || remarks, 'Say why it is rejected.');
  const stamp = nowISO();
  if (approve) {
    const line = await c.get('receivable', request.refId, 'Payment');
    const receipt = line.receipts.find(item => item.ref === request.receiptRef);
    need(!line.cancelled && request.projectId === line.projectId && receipt && !receipt.reversedAt
      && receipt.amount === request.amount && receipt.date === request.receiptDate, changed, 409);
    const invoice = await salesInvoice(c, line);
    Object.assign(receipt, {
      reversedAt: stamp, reversedBy: c.user.id, requestedBy: request.askedBy,
      reversalId: request.id, reversalReason: request.reason,
    });
    const net = received(line);
    invoice.status = net >= line.amount ? 'Paid' : net > 0 ? 'Part paid' : 'Raised';
    await c.put('invoice', invoice);
    await c.put('receivable', line);
    if (line.trigger === 'advance') {
      const project = await c.get('project', line.projectId, 'Project');
      await c.note([project.leadId, 'role:Manager', 'role:CTO'],
        `${project.id}: advance no longer settled. Review work before proceeding.`, `project-${project.id}`);
    }
  }
  Object.assign(request, {
    status: approve ? 'Approved' : 'Rejected', decidedBy: c.user.id, decidedAt: stamp, remarks,
  });
  await c.put('approval', request);
  await c.note(request.askedBy, `${request.status}: ${request.title}`, 'payments');
  c.say(`${request.status} receipt reversal ${request.id} on ${request.refId}${remarks ? ` — ${remarks}` : ''}`,
    request.projectId, approve ? -request.amount : 0);
  return request;
}

async function archive(c, args, restore) {
  const project = await c.get('project', args.id, 'Project');
  const why = reason(args);
  sameVersion(project, args);
  if (restore) {
    need(project.archivedAt, 'This project is not archived.', 409);
    delete project.archivedAt;
    delete project.archivedBy;
  } else {
    need(mayArchive(project), 'Only lost or cancelled projects can be archived.', 409);
    const outstanding = [
      ['approval', q => q.status === 'Waiting', 'pending approvals'],
      ['receivable', r => r.invoiceNo && !r.cancelled && received(r) < r.amount, 'unpaid customer invoices'],
      ['purchase', openPurchase, 'open purchases'],
      ['invoice', i => i.direction === 'Purchase' && !['Rejected', 'Paid'].includes(i.status), 'unsettled vendor bills'],
      ['ticket', t => t.status !== 'Resolved', 'open tickets'],
      ['contract', t => t.status === 'Running', 'active contracts'],
      ['visit', v => v.status === 'Planned', 'planned visits'],
      ['reservation', r => r.qty > r.issued, 'stock reservations'],
      ['ncr', n => n.status !== 'Closed', 'open quality issues'],
    ];
    for (const [type, unfinished, label] of outstanding) {
      const blocked = (await c.all(type)).some(row => row.projectId === project.id && unfinished(row));
      need(!blocked, `Resolve ${label} before archiving.`, 409);
    }
    project.archivedAt = nowISO();
    project.archivedBy = c.user.id;
  }
  const verb = restore ? 'Restored' : 'Archived';
  (project.archiveHistory ||= []).push({ at: nowISO(), by: c.user.id, verb, reason: why });
  project.revision = (project.revision || 0) + 1;
  c.archiving = true;
  await c.put('project', project);
  c.say(`${verb} ${project.id} — ${why}`, project.id);
  return project;
}

export const operations = {
  'ticket.edit': editTicket,
  'invoice.save': (c, args) => vendorBill(c, args, false),
  'invoice.edit': (c, args) => vendorBill(c, args, true),
  'receivable.add': (c, args) => schedule(c, args, true),
  'receivable.edit': (c, args) => schedule(c, args, false),
  'receipt.reverse': requestReversal,
  'project.archive': (c, args) => archive(c, args, false),
  'project.restore': (c, args) => archive(c, args, true),
};
