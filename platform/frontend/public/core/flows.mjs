// Project types. Each one switches stages on or off, names them in its own words, and says how the work is
// delivered. These are only starting points: people change them, or add new ones, under "Project types".
export const LIB = [
  { key: 'onboard',  name: 'Customer onboarding',      owner: ['CMO', 'Admin'],              tab: 'overview',   does: 'Four checks before work starts' },
  { key: 'proposal', name: 'Proposal',                 owner: ['CMO', 'Admin'],              tab: 'commercial', does: 'Price, approval and the customer’s answer' },
  { key: 'order',    name: 'Order confirmation',       owner: ['CMO', 'Admin'],              tab: 'commercial', does: 'The go-ahead', fixed: true },
  { key: 'advance',  name: 'Advance payment',          owner: ['Finance'],                   tab: 'commercial', does: 'Money that must arrive before spending' },
  { key: 'design',   name: 'Requirements and design',  owner: ['Project Lead', 'CTO'],       tab: 'design',     does: 'Points discussed, decided and signed off' },
  { key: 'plan',     name: 'Work plan',                owner: ['Project Lead', 'Manager'],   tab: 'materials',  does: 'Dates, tasks and parts', fixed: true },
  { key: 'tasks',    name: 'Task assignment',          owner: ['Manager', 'Project Lead'],   tab: 'tasks',      does: 'Every task gets an owner', fixed: true },
  { key: 'procure',  name: 'Procurement',              owner: ['Admin', 'Manager'],          tab: 'materials',  does: 'Parts reserved, bought and received' },
  { key: 'assembly', name: 'Build',                    owner: ['Technician', 'Engineer'],    tab: 'build',      does: 'Step-by-step work on each deliverable' },
  { key: 'testing',  name: 'Testing',                  owner: ['Engineer'],                  tab: 'test',       does: 'Readings, pass or fail checks, data files' },
  { key: 'qc',       name: 'Quality and acceptance',   owner: ['Project Lead', 'CTO'],       tab: 'test',       does: 'Someone else passes or fails the work' },
  { key: 'delivery', name: 'Delivery',                 owner: ['Admin', 'Manager'],          tab: 'delivery',   does: 'Checks, hand-over and customer sign-off' },
  { key: 'balance',  name: 'Balance payment',          owner: ['Finance'],                   tab: 'commercial', does: 'Everything invoiced is received' },
  { key: 'service',  name: 'Contract running',         owner: ['Project Lead', 'Admin'],     tab: 'contract',   does: 'Recurring billing, planned visits, renewal' },
  { key: 'support',  name: 'Customer support',         owner: ['Engineer', 'Project Lead'],  tab: 'support',    does: 'Tickets and problem history', fixed: true },
];
export const KEYS = LIB.map((s) => s.key);
export const TRIGGERS = [['advance', 'With the order'], ['design', 'After design sign-off'], ['assembly', 'After the build'], ['qc', 'After acceptance'], ['delivery', 'After delivery']];
export const MODES = { ship: { label: 'Shipped', who: 'Transporter', ref: 'Docket number', act: 'Dispatch' }, digital: { label: 'Released online', who: 'Version or edition', ref: 'Link or release note', act: 'Release' }, onsite: { label: 'Handed over on site', who: 'Person or team', ref: 'Visit reference', act: 'Start hand-over' } };
export const LOOKS = [['blocks', 'Blocks'], ['screens', 'Screens'], ['stack', 'Server stack'], ['ring', 'Ring'], ['pages', 'Pages']];
const f = (id, name, blurb, item, look, mode, off, names, checks, more = {}) => ({ id, name, blurb, item, look, mode, perUnit: false, off, names, checks, ...more });
export const FLOWS = [
  f('hardware', 'Hardware product', 'Equipment that is bought in, built, tested and shipped', 'Unit', 'blocks', 'ship', ['service'], { assembly: 'Assembly', plan: 'Production plan' }, ['Customer site is ready', 'Contents checked against the packing list', 'Manuals, certificate and warranty card packed'], { perUnit: true }),
  f('software', 'Software project', 'Custom software, from requirements to release', 'Module', 'screens', 'digital', ['procure', 'service'], { assembly: 'Development', qc: 'User acceptance', delivery: 'Release', plan: 'Sprint plan' }, ['Release notes written', 'Backup and rollback tested', 'Source code and access handed over', 'Users trained']),
  f('saas', 'SaaS subscription', 'Set-up, go-live, then recurring billing and renewal', 'Workspace', 'stack', 'digital', ['advance', 'design', 'procure', 'testing'], { order: 'Subscription agreed', plan: 'Onboarding plan', assembly: 'Set-up', qc: 'Customer acceptance', delivery: 'Go-live', balance: 'Set-up fee', service: 'Subscription running' }, ['User accounts created', 'Data imported and checked', 'Admin user trained']),
  f('licence', 'Software licence sale', 'Licences sold and activated', 'Licence', 'pages', 'digital', ['design', 'procure', 'assembly', 'testing', 'qc', 'service'], { advance: 'Payment', plan: 'Activation plan', delivery: 'Licence delivery' }, ['Licence keys issued', 'Installation guide sent']),
  f('amc', 'Maintenance contract (AMC)', 'Planned visits, response times and renewal for hardware or software', 'Site', 'ring', 'onsite', ['advance', 'design', 'procure', 'assembly', 'testing', 'qc', 'delivery', 'balance'], { order: 'Contract signed', plan: 'Service plan', tasks: 'Team assigned', service: 'Contract running' }, []),
  f('service', 'Service or consulting', 'Installation, training, testing or advice', 'Deliverable', 'pages', 'onsite', ['procure', 'testing', 'service'], { design: 'Scope agreed', assembly: 'Work', qc: 'Review', delivery: 'Hand-over' }, ['Report or result approved inside', 'Hand-over meeting held']),
  f('internal', 'Internal project', 'Company work with no customer or payment', 'Deliverable', 'blocks', 'onsite', ['onboard', 'proposal', 'advance', 'balance', 'service'], { order: 'Approval to start', delivery: 'Hand-over' }, ['Owner named for after the project']),
];
// The stages one project type uses, in order, with its own names
export const stagesOf = (flow) => LIB.filter((s) => s.fixed || !(flow?.off || []).includes(s.key)).map((s) => ({ ...s, name: flow?.names?.[s.key] || s.name }));
export const flowOf = (p) => p?.flow || FLOWS[0];
export const has = (p, key) => stagesOf(flowOf(p)).some((s) => s.key === key);
export const stageOf = (p, key = p.stage) => stagesOf(flowOf(p)).find((s) => s.key === key) || LIB.at(-1);
