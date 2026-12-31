// Who works here and what each role may see and do. The stages live in flows.mjs.
// Change permissions here; the server and the screens both read this file.

export const ROLES = {
  CEO:            { level: 1, reportsTo: null,           blurb: 'Company position, large approvals, projects at risk' },
  CTO:            { level: 2, reportsTo: 'CEO',          blurb: 'Technical delivery, design decisions, quality' },
  CPO:            { level: 2, reportsTo: 'CEO',          blurb: 'Product range, project delivery and closed-project archives' },
  CMO:            { level: 2, reportsTo: 'CEO',          blurb: 'Customers, enquiries and proposals' },
  Finance:        { level: 3, reportsTo: 'CEO',          blurb: 'Money in, money out, invoices' },
  Manager:        { level: 3, reportsTo: 'CTO',          blurb: 'People, workload, purchasing and dates' },
  Admin:          { level: 3, reportsTo: 'CEO',          blurb: 'Onboarding, orders, purchase orders and dispatch' },
  'Project Lead': { level: 4, reportsTo: 'Manager',      blurb: 'Own projects from design to delivery' },
  'IT Support':   { level: 4, reportsTo: 'Admin',        blurb: 'Accounts, access, backups and the activity log' },
  Engineer:       { level: 5, reportsTo: 'Project Lead', blurb: 'Design, build, test and customer issues' },
  Technician:     { level: 6, reportsTo: 'Engineer',     blurb: 'Build steps and assigned tasks' },
};
export const ROLE_NAMES = Object.keys(ROLES);
const all = ROLE_NAMES;
const but = (...x) => all.filter((r) => !x.includes(r));
const top = ['CEO', 'CTO'];

// These customer fields must not be delivered to roles that only need a name and status.
export const CUSTOMER_CONTACT_ROLES = ['CEO', 'CTO', 'CPO', 'CMO', 'Admin', 'Finance'];
export const CUSTOMER_PRIVATE_FIELDS = ['contact', 'phone', 'email', 'billing', 'shipping', 'gstin', 'remarks'];
export const seesContacts = user => CUSTOMER_CONTACT_ROLES.includes(user?.role);
export const CORRECTION_ROLES = ['CEO', 'Finance'];
export const VENDOR_BILL_STATES = ['Matched', 'Mismatch', 'Checked'];
export const canCheckBill = (user, bill) => can(user, 'invoice.approve')
  && bill.direction === 'Purchase' && VENDOR_BILL_STATES.includes(bill.status)
  && user.id !== bill.createdBy && user.id !== bill.editedBy
  && !(bill.edits || []).some(edit => edit.by === user.id);

export function mayDecide(user, request) {
  if (!can(user, 'approval.decide') || request.status !== 'Waiting') return false;
  if (request.kind === 'receipt') {
    return CORRECTION_ROLES.includes(user.role) && user.role === request.role
      && request.askedBy !== user.id;
  }
  if (!['purchase', 'proposal'].includes(request.kind) || user.role === 'Finance') return false;
  const ranked = user.role === request.role || user.role === 'CEO'
    || (user.role === 'CTO' && request.role === 'Manager');
  return ranked && (request.askedBy !== user.id || user.role === 'CEO');
}


// Prices to customers, and what we pay. Everyone else gets the record without these fields.
export const SEES_SELL = ['CEO', 'CTO', 'CMO', 'Manager', 'Admin', 'Finance'];
export const SEES_COST = ['CEO', 'CTO', 'Manager', 'Admin', 'Finance', 'Project Lead'];
export const MONEY_FIELDS = {
  sell: { project: ['value', 'gstPct'], contract: ['amount'], product: ['listPrice', 'recurring'] },
  cost: { component: ['price'], purchase: ['amount', 'quotes', 'lines.price'], plan: ['materialCost', 'lines.price'], product: ['bom.cost', 'price'] },
};

// Record types: who can read them at all.
export const READ = {
  user: all, setting: all, note: all, project: but('IT Support'), customer: but('IT Support', 'Technician'),
  proposal: SEES_SELL, receivable: SEES_SELL, approval: [...top, 'CMO', 'Manager', 'Admin', 'Finance', 'Project Lead', 'Engineer'],
  design: but('IT Support', 'Finance'), plan: but('IT Support', 'CMO'), task: but('IT Support', 'CMO', 'Finance'),
  product: but('IT Support'), component: but('IT Support', 'CMO'), reservation: but('IT Support', 'CMO'), move: ['CEO', 'CTO', 'Manager', 'Admin', 'Finance', 'Project Lead', 'Engineer'],
  vendor: [...top, 'Manager', 'Admin', 'Finance', 'Project Lead'], purchase: [...top, 'Manager', 'Admin', 'Finance', 'Project Lead', 'Engineer'],
  invoice: ['CEO', 'CTO', 'Manager', 'Admin', 'Finance'], unit: but('IT Support', 'Finance'), test: but('IT Support', 'Finance', 'CMO'), ncr: but('IT Support', 'Finance', 'CMO'),
  shipment: but('IT Support'), flow: all, contract: but('IT Support', 'Technician'), visit: but('IT Support'), ticket: all, file: all,
};

// Actions: who may run each one. The server refuses anything not listed.
export const CAN = {
  'customer.save': ['CEO', 'CMO', 'Admin'], 'customer.activate': ['CEO', 'CMO', 'Admin'],
  'project.create': ['CEO', 'CMO', 'Admin', 'Manager'], 'project.update': ['CEO', 'CTO', 'CPO', 'CMO', 'Manager', 'Admin', 'Project Lead'], 'project.state': ['CEO', 'CTO', 'Manager'],
  'proposal.save': ['CEO', 'CMO', 'Admin'], 'proposal.submit': ['CEO', 'CMO', 'Admin'], 'proposal.sent': ['CEO', 'CMO', 'Admin'], 'proposal.outcome': ['CEO', 'CMO', 'Admin'],
  'order.confirm': ['CEO', 'CMO', 'Admin'],
  'receivable.invoice': ['Finance', 'CEO'], 'receivable.receive': ['Finance', 'CEO'],
  'design.save': ['CTO', 'Manager', 'Project Lead', 'Engineer'], 'design.point': ['CPO', 'CTO', 'CMO', 'Manager', 'Project Lead', 'Engineer'], 'design.decide': ['CTO', 'Manager', 'Project Lead'],
  'plan.build': ['CTO', 'Manager', 'Project Lead'], 'plan.approve': ['CTO', 'Manager'],
  'task.save': ['CPO', 'CTO', 'Manager', 'Project Lead', 'Engineer'], 'task.status': but('IT Support', 'CMO', 'Finance'), 'task.autoassign': ['CTO', 'Manager', 'Project Lead'],
  'purchase.save': ['CTO', 'Manager', 'Admin', 'Project Lead'], 'purchase.quote': ['CTO', 'Manager', 'Admin', 'Project Lead'], 'purchase.submit': ['CTO', 'Manager', 'Admin', 'Project Lead'],
  'purchase.order': ['Manager', 'Admin'], 'purchase.eta': ['Manager', 'Admin', 'Project Lead'], 'purchase.receive': ['Manager', 'Admin', 'Project Lead', 'Engineer'], 'purchase.cancel': ['CTO', 'Manager', 'Admin'],
  'approval.decide': ['CEO', 'CTO', 'CMO', 'Manager', 'Finance'],
  'stock.adjust': ['CTO', 'Manager', 'Admin'], 'component.save': ['CTO', 'Manager', 'Admin', 'Project Lead', 'Engineer'], 'product.save': ['CPO', 'CTO', 'Manager', 'Project Lead'],
  'vendor.save': ['CTO', 'Manager', 'Admin', 'Finance'],
  'invoice.save': ['Finance', 'Admin', 'Manager'], 'invoice.approve': ['CEO', 'CTO', 'Manager'], 'invoice.pay': ['Finance'],
  'kit.issue': ['Manager', 'Admin', 'Project Lead', 'Engineer'], 'unit.step': ['CTO', 'Manager', 'Project Lead', 'Engineer', 'Technician'], 'unit.serial': ['CTO', 'Manager', 'Project Lead', 'Engineer', 'Technician'],
  'ncr.raise': but('IT Support', 'CMO', 'Finance', 'CEO'), 'ncr.close': ['CTO', 'Manager', 'Project Lead', 'Engineer'],
  'test.save': ['CTO', 'Project Lead', 'Engineer'], 'qc.decide': ['CTO', 'Manager', 'Project Lead'],
  'ship.check': ['Manager', 'Admin', 'Project Lead'], 'ship.dispatch': ['Manager', 'Admin'], 'ship.deliver': ['Manager', 'Admin', 'Project Lead', 'Engineer'],
  'flow.save': ['CEO', 'CTO', 'Manager'], 'contract.start': ['CEO', 'CMO', 'Manager', 'Admin'], 'contract.renew': ['CEO', 'CMO', 'Admin'], 'contract.end': ['CEO', 'CMO'],
  'visit.save': ['CTO', 'Manager', 'Admin', 'Project Lead'], 'visit.done': ['Manager', 'Project Lead', 'Engineer', 'Technician'],
  'ticket.create': all, 'ticket.reply': all, 'ticket.update': ['CTO', 'CPO', 'CMO', 'Manager', 'Admin', 'Project Lead', 'Engineer', 'IT Support'],
  'ticket.edit': ['CTO', 'CPO', 'CMO', 'Manager', 'Admin', 'Project Lead', 'Engineer', 'IT Support'],
  'invoice.edit': ['Finance', 'Admin', 'Manager'],
  'receivable.add': CORRECTION_ROLES, 'receivable.edit': CORRECTION_ROLES,
  'receipt.reverse': CORRECTION_ROLES,
  'project.archive': ['CEO', 'CPO'], 'project.restore': ['CEO', 'CPO'],
  'comment.add': all, 'note.read': all, 'profile.save': all, 'home.save': all,
  'user.save': ['CEO', 'Admin'], 'user.state': ['CEO', 'Admin', 'IT Support'], 'setting.save': ['CEO', 'Admin'],
};
export const can = (user, action) => !!(user && user.active !== false && CAN[action]?.includes(user.role));
export const canRead = (user, type) => !!READ[type]?.includes(user?.role);

export const SETTINGS = {
  id: 'company', name: 'REUDE Technologies Private Limited', renewDays: 60,
  skills: ['Requirements and design', 'Mechanical', 'Electrical and wiring', 'Electronics', 'Software development', 'Cloud and infrastructure', 'Testing', 'Installation and site service', 'Customer training', 'Procurement', 'Documentation'], gstin: '', gstPct: 18,
  managerLimit: 10000, ctoLimit: 100000, discountLimit: 10, matchTolerance: 2,
  workdays: [1, 2, 3, 4, 5, 6], bufferDays: 2, warrantyMonths: 12, autoAssign: true,
  terms: [{ label: 'Advance', pct: 50, trigger: 'advance' }, { label: 'Balance', pct: 50, trigger: 'delivery' }],
  sla: { Critical: { reply: 4, fix: 48 }, High: { reply: 8, fix: 96 }, Normal: { reply: 24, fix: 240 } },
};
export const ONBOARD_CHECKS = [['contact', 'Contact person and phone confirmed'], ['address', 'Billing and delivery address recorded'], ['gst', 'GSTIN checked, or customer marked unregistered'], ['terms', 'Payment terms explained and accepted']];
