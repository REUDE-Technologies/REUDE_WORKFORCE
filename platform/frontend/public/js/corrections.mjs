// Use the same date inputs, error handling and dialog behavior as all other actions.
import { S, one, of, all, who } from './data.mjs';
import { form, day, when, inr2, h, tag, btn, blk, table } from './ui.mjs';
import { can, VENDOR_BILL_STATES } from '../core/config.mjs';
import { canSchedule, canSplit, mayArchive, received } from '../core/rules.mjs';

const why = {
  k: 'reason', t: 'Reason for the change', type: 'area', full: true, req: true,
  help: 'At least 5 characters. Kept in the activity history.',
};
const version = row => ({
  id: row.id, expectedUpdatedAt: row.updatedAt, expectedRevision: row.revision || 0,
});
const may = action => can(S.me, action);
const amountField = value => ({
  k: 'amount', t: 'Amount incl. GST, ₹', type: 'number', min: 0.01, req: true, v: value,
});

export function correctionForms(send) {
  return {
    editTicket({ id }) {
      const row = one('ticket', id);
      form({
        title: `Edit ticket ${id}`,
        intro: `Opened ${when(row.createdAt)}. A severity change recalculates deadlines from that time, not from now.`,
        fields: [
          { k: 'subject', t: 'Subject', v: row.subject, req: true, full: true },
          { k: 'severity', t: 'Severity', type: 'select', v: row.severity,
            opts: ['Critical', 'High', 'Normal'], req: true, full: true },
          why,
        ],
        label: 'Update ticket',
        submit: values => send('ticket.edit', { ...version(row), ...values }, 'Ticket corrected'),
      });
    },
    editBill({ id }) {
      const bill = one('invoice', id);
      const party = one('vendor', bill.vendorId)?.name;
      form({
        title: `Correct invoice ${bill.number}`,
        intro: `${party} · ${bill.purchaseId || 'No linked order'}. The bill will be checked again. Its attachment and links stay in place.`,
        fields: [
          { k: 'number', t: 'Invoice number', v: bill.number, req: true },
          { k: 'date', t: 'Invoice date', v: bill.date, type: 'date', req: true },
          { k: 'taxable', t: 'Before GST, ₹', type: 'number', min: 0.01, v: bill.taxable, req: true },
          { k: 'gst', t: 'GST, ₹', type: 'number', v: bill.gst, req: true },
          { k: 'due', t: 'Pay by', v: bill.due, type: 'date', req: true, full: true },
          why,
        ],
        label: 'Correct and recheck',
        submit: values => send('invoice.edit', { ...version(bill), ...values }, 'Invoice corrected and checked'),
      });
    },
    splitPayment({ id }) {
      const row = one('receivable', id);
      form({
        title: 'Add a payment milestone',
        intro: `Split part of ${row.label} (${inr2(row.amount)}) into a new instalment. The total and billing stage will not change.`,
        fields: [
          { k: 'label', t: 'New milestone name', req: true },
          amountField(), why,
        ],
        label: 'Split milestone',
        submit: values => send('receivable.add', { ...version(row), ...values }, 'Payment schedule updated'),
      });
    },
    editPayment({ id }) {
      const row = one('receivable', id);
      const offsets = of('receivable', row.projectId)
        .filter(other => other.id !== id && other.trigger === row.trigger && canSplit(other));
      const adjustable = !row.invoiceNo && !row.contractId && offsets.length > 0;
      const title = row.invoiceNo ? `Edit terms · ${row.invoiceNo}` : 'Edit milestone';
      const intro = row.invoiceNo ? `${inr2(row.amount)} invoiced. The issued amount cannot change.`
        : adjustable ? 'A change in amount is balanced by another unbilled instalment at the same stage.'
          : 'To divide this amount, choose Split on the unbilled milestone.';
      const fields = [];
      if (!row.contractId && row.trigger !== 'period') {
        fields.push({ k: 'label', t: 'Milestone name', v: row.label, full: true, req: true });
      }
      if (row.invoiceNo) fields.push({ k: 'due', t: 'Due date', type: 'date', v: row.due, req: true, full: true });
      if (adjustable) {
        fields.push(amountField(row.amount), {
          k: 'offsetId', t: 'Balance against', type: 'select',
          opts: offsets.map(other => [other.id, `${other.label} · ${inr2(other.amount)}`]),
          v: offsets[0].id,
        });
      }
      form({
        title, intro, fields: [...fields, why], label: 'Update schedule',
        submit(values) {
          const other = offsets.find(item => item.id === values.offsetId);
          return send('receivable.edit', {
            ...version(row), ...values, offsetRevision: other?.revision || 0,
          }, 'Payment schedule updated');
        },
      });
    },
    reverseReceipt({ id, ref }) {
      const row = one('receivable', id);
      const item = row.receipts.find(entry => entry.ref === ref);
      const reviewer = S.me.role === 'CEO' ? 'Finance' : 'CEO';
      form({
        title: `Reverse receipt · ${row.invoiceNo}`,
        intro: `${inr2(item.amount)} · ${day(item.date)} · ${item.ref}. ${reviewer} approval is required. No balance changes until approval. This does not move money at the bank.`,
        fields: [why], label: 'Request reversal',
        submit: values => send('receipt.reverse', { id, ref, ...values }, `Sent to ${reviewer} for review`),
      });
    },
    archiveProject({ id }) {
      const row = one('project', id);
      const restore = !!row.archivedAt;
      form({
        title: `${restore ? 'Restore' : 'Archive'} ${id}?`,
        intro: restore ? `Return “${row.title}” to the closed-project list. Its existing status will not change.`
          : `Keep “${row.title}” and its history read-only. Customer tracking will be unavailable until restored. No records will be deleted.`,
        fields: [why], label: restore ? 'Restore project' : 'Archive project',
        submit: values => send(restore ? 'project.restore' : 'project.archive', {
          ...version(row), ...values,
        }, restore ? 'Project restored to closed projects' : 'Project archived'),
      });
    },
  };
}

export function billEditButton(bill) {
  if (!may('invoice.edit') || bill.history || bill.approvedBy || bill.paidOn
    || bill.direction !== 'Purchase' || !VENDOR_BILL_STATES.includes(bill.status)) return '';
  return btn('Correct', 'editBill', { id: bill.id }, 's');
}
export function correctionHistory(row) {
  const edits = row.edits;
  if (!edits?.length) return '';
  return `<details class="changes"><summary>${edits.length === 1 ? '1 correction' : `${edits.length} corrections`}</summary>
    ${[...edits].reverse().map(edit => `<p><strong>${h(who(edit.by))}</strong> · ${when(edit.at)}<br>${h(edit.reason)}</p>`).join('')}
  </details>`;
}
export function scheduleButtons(row) {
  const project = one('project', row.projectId);
  if (!canSchedule(project) || row.cancelled || row.amount <= received(row)) return '';
  const edit = may('receivable.edit') && (row.invoiceNo || (!row.contractId && row.trigger !== 'period'));
  const split = may('receivable.add') && canSplit(row);
  return (edit ? btn('Edit', 'editPayment', { id: row.id }, 's') : '')
    + (split ? btn('Split', 'splitPayment', { id: row.id }, 's') : '');
}
export function receiptState(item, row) {
  if (item.reversedAt) return `${tag('Reversed', 'bad')}<br><span class="small mute">${day(item.reversedAt)} · ${h(item.reversalId)}</span>`;
  if (!may('receipt.reverse') || row.cancelled || one('project', row.projectId)?.archivedAt) return tag('Recorded', 'ok');
  const waiting = all('approval').some(q => q.kind === 'receipt' && q.refId === row.id
    && q.receiptRef === item.ref && q.status === 'Waiting');
  return waiting ? `<a href="#approvals">${tag('Reversal pending', 'warn')}</a>`
    : btn('Reverse', 'reverseReceipt', { id: row.id, ref: item.ref }, 's');
}
export function receiptList(row) {
  return row.receipts.map(item => `<div class="receipt-entry">
    ${receiptAmount(item)} · ${day(item.date)}<br><span class="small mute">${h(item.mode)} ${h(item.ref)}</span>
    <br>${receiptState(item, row)}</div>`).join('');
}
export function receiptAmount(item) {
  return item.reversedAt ? `<del class="mute">${inr2(item.amount)}</del>` : inr2(item.amount);
}
export function approvalDetail(request) {
  if (request.kind !== 'receipt') return '';
  return `<p class="small">${day(request.receiptDate)} · ${h(request.receiptRef)}<br>${h(request.reason)}</p>`;
}
export function archiveButton(project) {
  const restore = !!project.archivedAt;
  if (!may(restore ? 'project.restore' : 'project.archive') || (!restore && !mayArchive(project))) return '';
  return btn(restore ? 'Restore' : 'Archive', 'archiveProject', { id: project.id }, 's');
}
export function archivePage(project) {
  const entry = project.archiveHistory?.at(-1);
  const files = of('file', project.id);
  return `<div class="head"><div><p>${h(project.id)} · ${tag('Archived')}</p><h1>${h(project.title)}</h1></div>
      <div class="row"><a class="btn" href="#projects">Projects</a>${archiveButton(project)}</div></div>
    <div class="now-box"><div><strong>Read-only since ${day(project.archivedAt)}</strong>
      <br>${h(project.status)} · ${h(who(project.archivedBy))}${entry ? ` · ${h(entry.reason)}` : ''}</div></div>
    <div class="grid">
      ${blk('Project record', `<dl class="facts"><dt>Customer</dt><dd>${h(one('customer', project.customerId)?.name || 'Internal')}</dd>
        <dt>Offering</dt><dd>${h(one('product', project.productId)?.name)}</dd>
        <dt>Lead</dt><dd>${h(who(project.leadId) || 'Not assigned')}</dd>
        <dt>Requirement</dt><dd>${h(project.requirement)}</dd></dl>`)}
      ${files.length ? blk('Files', table([
        { t: 'File', f: f => h(f.name) }, { t: 'Type', f: f => h(f.kind) },
        { t: 'Uploaded', f: f => day(f.createdAt) },
      ], files)) : ''}
      ${blk('History', '<div id="log">Loading history…</div>')}
    </div>`;
}
