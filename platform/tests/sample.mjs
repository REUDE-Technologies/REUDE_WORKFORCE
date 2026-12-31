// Made-up customers, prices and results across every project type, so each screen can be tried first.
import { createEngine } from '../frontend/public/core/engine.mjs';
import { ROLE_NAMES, ROLES } from '../frontend/public/core/config.mjs';
import { FLOWS, KEYS } from '../frontend/public/core/flows.mjs';
import { clock, today, addDays, DAY, r2 } from '../frontend/public/core/util.mjs';
const C = [
  ['X-01', 'Steel enclosure', 'Mechanical', 'nos', 1900, 5, 'V1'],
  ['X-02', 'Mounting frame', 'Mechanical', 'nos', 1400, 4, 'V1'],
  ['X-03', 'Fastener kit', 'Mechanical', 'set', 160, 2, 'V1'],
  ['X-04', 'Controller board', 'Electronics', 'nos', 5200, 9, 'V2'],
  ['X-05', 'Sensor module', 'Electronics', 'nos', 1650, 6, 'V2'],
  ['X-06', 'Power supply', 'Electronics', 'nos', 1250, 4, 'V2'],
  ['X-07', 'Cable set', 'Electronics', 'set', 480, 3, 'V2'],
  ['X-08', 'Touch display', 'Electronics', 'nos', 3600, 7, 'V3'],
];
const task = (wp, title, days, after = '', needsKit = false) => ({ wp, title, days, after, needsKit }),
  chk = (param) => ({ kind: 'check', param }),
  rd = (param, unit, fullScale, tolPct) => ({ kind: 'reading', param, unit, fullScale, tolPct });
export const OFFERINGS = [
  {
    flowId: 'hardware',
    name: 'Monitoring station',
    code: 'MS',
    serialPrefix: 'MS',
    listPrice: 185000,
    bom: C.map((c, i) => ({ componentId: c[0], qty: i === 4 ? 3 : 1 })),
    steps: [
      'Check the parts kit',
      'Assemble the frame',
      'Fit the enclosure',
      'Mount the controller',
      'Fit the sensors',
      'Route the cables',
      'Fit the display',
      'Final inspection',
    ],
    tests: [
      rd('Temperature', '°C', 100, 1),
      rd('Supply voltage', 'V', 24, 2),
      chk('Display and alarms work'),
      chk('Earth continuity is good'),
    ],
    info: ['Firmware version'],
    template: [
      task('Mechanical', 'Assemble frame and enclosure', 2, '', true),
      task('Electronics', 'Mount and wire the electronics', 3, '1', true),
      task('Testing', 'Run the acceptance tests', 1, '2', true),
      task('Documentation', 'Prepare the handover pack', 1, '3'),
    ],
  },
  {
    flowId: 'software',
    name: 'Custom software build',
    code: 'SW',
    serialPrefix: 'REL',
    listPrice: 600000,
    steps: [
      'Set up repository and environments',
      'Database and API',
      'User screens',
      'Integrations',
      'Code review',
      'Deploy to staging',
    ],
    tests: [
      rd('Page response', 'ms', 2000, 40),
      chk('All agreed user stories work'),
      chk('Role permissions are enforced'),
      chk('Backup can be restored'),
    ],
    info: ['Release version', 'Repository'],
    template: [
      task('Requirements and design', 'Confirm screens and data model', 4),
      task('Software development', 'Build the first iteration', 10, '1'),
      task('Software development', 'Build the second iteration', 10, '2'),
      task('Testing', 'Run system tests', 4, '3'),
      task('Documentation', 'Write the user guide', 3, '3'),
    ],
  },
  {
    flowId: 'saas',
    name: 'Cloud platform subscription',
    code: 'SAAS',
    serialPrefix: 'WS',
    listPrice: 25000,
    recurring: 18000,
    every: 1,
    steps: [
      'Create the workspace',
      'Configure roles and rules',
      'Import customer data',
      'Connect sign-in and email',
      'Train the admin user',
    ],
    tests: [],
    info: ['Workspace address'],
    template: [
      task('Cloud and infrastructure', 'Set up the workspace', 1),
      task('Software development', 'Import and check data', 3, '1'),
      task('Customer training', 'Train users', 1, '2'),
    ],
  },
  {
    flowId: 'licence',
    name: 'Desktop software licence',
    code: 'LIC',
    serialPrefix: 'LIC',
    listPrice: 45000,
    steps: [],
    tests: [],
    template: [task('Installation and site service', 'Issue and activate licences', 1)],
  },
  {
    flowId: 'amc',
    name: 'Annual maintenance contract',
    code: 'AMC',
    serialPrefix: 'AMC',
    listPrice: 0,
    recurring: 30000,
    every: 3,
    steps: [],
    tests: [],
    template: [
      task('Installation and site service', 'Agree visit dates and contacts', 2),
      task('Documentation', 'List the equipment or software covered', 2),
    ],
  },
  {
    flowId: 'service',
    name: 'Consulting and testing service',
    code: 'SV',
    serialPrefix: 'JOB',
    listPrice: 90000,
    steps: ['Kick-off meeting', 'Do the work', 'Draft the report', 'Internal review'],
    tests: [],
    template: [
      task('Requirements and design', 'Agree scope and inputs', 2),
      task('Testing', 'Carry out the work', 5, '1'),
      task('Documentation', 'Write the report', 3, '2'),
    ],
  },
  {
    flowId: 'internal',
    name: 'Internal improvement',
    code: 'INT',
    serialPrefix: 'INT',
    listPrice: 0,
    steps: ['Define the result', 'Build it', 'Try it with users'],
    tests: [chk('Result is in use')],
    template: [
      task('Requirements and design', 'Write the one-page brief', 2),
      task('Documentation', 'Record how it works', 2, '1'),
    ],
  },
];
export const COLS = ['Time s', 'Load %', 'Temperature °C', 'Voltage V', 'Current A'];
export const wave = (seed = 1) =>
  Array.from({ length: 121 }, (_, i) => {
    const l = Math.min(100, Math.floor(i / 20) * 20),
      n = Math.sin(i * 1.3 + seed) * 0.4;
    return [
      i,
      l,
      r2(27 + 0.31 * l * (1 - Math.exp(-((i % 20) + 6) / 12)) + n),
      r2(24.1 - l * 0.006 + n * 0.05),
      r2(0.6 + l * 0.034 + n * 0.05),
    ];
  });

// Moves one project forward until it reaches `target`, using whatever stages its type has. The tests use it too.
export function driver(store, U) {
  const e = createEngine(store),
    go = async (who, action, args) => (await e.act(U[who], action, args)).record,
    all = (t) => store.read((x) => x.all(t)),
    of = async (t, p) => (await all(t)).filter((x) => x.projectId === p),
    D = (n) => addDays(today(), n),
    get = async (id) => (await all('project')).find((p) => p.id === id);
  let ref = 0;
  const pay = async (id, when) => {
    for (const r of await of('receivable', id)) {
      const p = await get(id);
      if (
        r.trigger === 'period' ||
        !(r.trigger === 'advance' || (when !== 'advance' && p.stageAt?.[r.trigger])) ||
        r.receipts.length
      )
        continue;
      if (!r.invoiceNo)
        await go('Finance', 'receivable.invoice', {
          id: r.id,
          invoiceNo: `S-${r.id}`,
          date: today(),
          due: D(10),
        });
      await go('Finance', 'receivable.receive', {
        id: r.id,
        amount: r.amount,
        date: today(),
        ref: `UTR-${r.id}`,
        mode: 'NEFT',
      });
    }
  };
  const step = {
    onboard: async (p) =>
      go('Admin', 'customer.activate', {
        id: p.customerId,
        checks: { contact: 1, address: 1, gst: 1, terms: 1 },
      }),
    proposal: async (p) => {
      const o = (await all('product')).find((x) => x.id === p.productId),
        rec = !p.flow.off.includes('service'),
        on = (k) => !p.flow.off.includes(k),
        terms = on('advance')
          ? [
              { label: 'Advance', pct: 40, trigger: 'advance' },
              ...(on('qc')
                ? [
                    { label: 'Acceptance', pct: 30, trigger: 'qc' },
                    { label: 'Final', pct: 30, trigger: 'delivery' },
                  ]
                : [{ label: 'Balance', pct: 60, trigger: 'delivery' }]),
            ]
          : [{ label: 'Set-up fee', pct: 100, trigger: on('delivery') ? 'delivery' : 'advance' }];
      const x = await go('CMO', 'proposal.save', {
        projectId: p.id,
        items: o.listPrice ? [{ desc: o.name, qty: p.qty, price: o.listPrice }] : [],
        terms,
        recurring: rec
          ? {
              amount: o.recurring.amount * p.qty,
              every: o.recurring.every,
              months: 12,
              visits: p.flow.id === 'amc' ? 4 : 0,
              sla: 'Priority',
            }
          : null,
        discountPct: 0,
        leadWeeks: 6,
        validUntil: D(30),
        scope: 'Scope as discussed, including support during the first month.',
      });
      await go('CMO', 'proposal.submit', { id: x.id });
      return 'half';
    },
    order: async (p) =>
      go('CTO' in U && p.flow.off.includes('proposal') ? 'CEO' : 'Admin', 'order.confirm', {
        projectId: p.id,
        poNo: p.flow.off.includes('proposal') ? 'Agreed at the monthly review' : `PO/${p.id}`,
        poDate: today(),
        committedDate: p.requiredDate,
      }),
    advance: async (p) => pay(p.id, 'advance'),
    design: async (p) => {
      const d = await go('Project Lead', 'design.save', {
        projectId: p.id,
        title: 'Scope and acceptance',
        date: today(),
        people: 'Customer, CTO, project lead',
        brief: 'Agree what is included and how it will be accepted.',
      });
      await go('Engineer', 'design.point', { id: d.id, text: 'Who signs the acceptance?' });
      await go('CTO', 'design.point', {
        id: d.id,
        settle: 'q1',
        answer: 'The customer’s project owner.',
      });
      await go('CTO', 'design.decide', { id: d.id, approve: true, customerSignoff: 'Agreed by email' });
    },
    plan: async (p) => {
      const x = await go('Project Lead', 'plan.build', { projectId: p.id });
      await go('Manager', 'plan.approve', { id: x.id });
    },
    tasks: async (p) => {
      for (const t of (await of('task', p.id)).filter((t) => !t.assigneeId))
        await go('Manager', 'task.save', { ...t, assigneeId: U.Engineer.id });
    },
    procure: async (p) => {
      for (const b of (await of('purchase', p.id)).filter((b) => b.status !== 'Received')) {
        if (b.status === 'Draft') {
          await go('Admin', 'purchase.submit', { id: b.id });
          const q = (await all('approval')).find((x) => x.refId === b.id);
          await go(q.role, 'approval.decide', { id: q.id, approve: true });
          await go('Admin', 'purchase.order', {
            id: b.id,
            vendorRef: `Q-${b.id}`,
            orderedOn: today(),
            expected: D(6),
          });
        }
        await go('Engineer', 'purchase.receive', {
          id: b.id,
          lines: b.lines.map((l) => ({ ok: l.qty })),
        });
        await go('Finance', 'invoice.save', {
          vendorId: b.vendorId,
          purchaseId: b.id,
          number: `B-${b.id}`,
          date: today(),
          taxable: b.amount,
          gst: r2(b.amount * 0.18),
        });
      }
    },
    assembly: async (p, part) => {
      if (!p.flow.off.includes('procure') && !p.kitIssuedAt)
        await go('Admin', 'kit.issue', { projectId: p.id });
      for (const u of await of('unit', p.id))
        for (const [i, s] of u.steps.entries())
          if (!s.at) {
            if (part && i >= Math.ceil(u.steps.length / 2)) break;
            await go(i % 2 ? 'Technician' : 'Engineer 2', 'unit.step', { id: u.id, step: i });
          }
    },
    testing: async (p) => {
      const o = (await all('product')).find((x) => x.id === p.productId);
      for (const u of await of('unit', p.id))
        await go('Engineer', 'test.save', {
          unitId: u.id,
          title: 'Acceptance run',
          points: o.tests
            .filter((t) => t.kind === 'reading')
            .flatMap((t) =>
              [0.3, 0.8].map((k) => ({
                param: t.param,
                ref: r2(t.fullScale * k),
                meas: r2(t.fullScale * (k + 0.004)),
              })),
            ),
          checks: o.tests.filter((t) => t.kind === 'check').map((t) => ({ param: t.param, ok: true })),
          ...(p.flow.id === 'hardware' ? { cols: COLS, rows: wave() } : {}),
        });
    },
    qc: async (p) => {
      const o = (await all('product')).find((x) => x.id === p.productId);
      for (const u of (await of('unit', p.id)).filter((u) => !u.qc)) {
        if (o.info?.length)
          await go('Engineer', 'unit.serial', {
            id: u.id,
            info: Object.fromEntries(
              o.info.map((k) => [k, /version/i.test(k) ? '1.0.0' : `sample/${p.id.toLowerCase()}`]),
            ),
          });
        await go('CTO', 'qc.decide', { id: u.id, pass: true });
      }
    },
    delivery: async (p) => {
      await go('Admin', 'ship.check', {
        projectId: p.id,
        checks: Object.fromEntries(p.flow.checks.map((_, i) => [i, 1])),
        ref: 'Sample reference',
      });
      await go('Admin', 'ship.dispatch', {
        projectId: p.id,
        carrier: { ship: 'Sample Roadways', digital: '1.0.0', onsite: 'Project team' }[p.flow.mode],
        docket: 'Sample note',
        date: today(),
      });
      await go('Project Lead', 'ship.deliver', {
        projectId: p.id,
        receivedBy: 'Customer’s project owner',
        date: today(),
        installed: true,
      });
    },
    balance: async (p) => pay(p.id, 'all'),
    service: async (p) => {
      if (!(await of('contract', p.id)).length)
        await go('Admin', 'contract.start', { projectId: p.id, start: today() });
      return 'half';
    },
  };
  const answer = async (p) => {
    const x = (await of('proposal', p.id)).at(-1),
      q = (await all('approval')).find((a) => a.refId === x.id && a.status === 'Waiting');
    if (q) await go(q.role, 'approval.decide', { id: q.id, approve: true });
    await go('CMO', 'proposal.sent', { id: x.id });
    await go('CMO', 'proposal.outcome', { id: x.id, outcome: 'Accepted' });
  };
  return {
    e,
    go,
    all,
    of,
    get,
    async to(id, target, { pace } = {}) {
      for (let n = 0; n < 40; n++) {
        const p = await get(id);
        if (p.stage === target) return p;
        if (p.stage === 'proposal' && (await of('proposal', id)).at(-1)?.status === 'Awaiting approval')
          await answer(p);
        else if ((await step[p.stage](p)) === 'half' && p.stage === 'service') return get(id);
        pace?.();
        const q = await get(id);
        if (q.stage === p.stage && p.stage !== 'proposal')
          throw new Error(
            `${p.flow.name} is stuck at ${p.stage}: ${JSON.stringify(q.track.find((t) => t.key === q.stage))}`,
          );
      }
      throw new Error('did not get there');
    },
    step,
  };
}
export async function seedPeople(store) {
  const U = {},
    now = new Date(clock.now()).toISOString(),
    skills = {
      Engineer: ['Requirements and design', 'Electronics', 'Testing'],
      Technician: ['Mechanical', 'Electrical and wiring', 'Installation and site service'],
      'Project Lead': ['Documentation', 'Customer training'],
      Admin: ['Procurement'],
    };
  await store.tx(async (t) => {
    for (const [role, name] of [
      ...ROLE_NAMES.map((r) => [r, r]),
      ['Engineer', 'Engineer 2'],
      ['Technician', 'Technician 2'],
    ]) {
      const id = `U-${String(await t.next('U')).padStart(3, '0')}`;
      U[name] = {
        id,
        name: `${name} (sample)`,
        email: `${name.toLowerCase().replace(/ /g, '.')}@example.com`,
        role,
        title: role,
        active: true,
        skills:
          name === 'Engineer 2'
            ? ['Software development', 'Cloud and infrastructure']
            : skills[role] || [],
        profileDone: true,
        phone: '555 0100',
        createdAt: now,
      };
    }
    for (const u of Object.values(U)) {
      u.managerId = U[ROLES[u.role].reportsTo]?.id || null;
      await t.put('user', u);
    }
    for (const x of FLOWS)
      if (!(await t.all('flow')).some((y) => y.id === x.id))
        await t.put('flow', { ...x, createdAt: now });
    for (const [id, name, kind] of [
      ['V1', 'Sample Metal Works', 'Fabricator'],
      ['V2', 'Sample Electronics', 'Distributor'],
      ['V3', 'Sample Displays', 'Distributor'],
    ])
      await t.put('vendor', {
        id,
        name,
        kind,
        contact: 'Sales desk',
        phone: '555 0111',
        email: '',
        gstin: '',
        address: '',
        termsDays: 30,
        rating: 4,
        createdAt: now,
      });
    for (const [id, name, category, uom, price, leadDays, vendorId] of C)
      await t.put('component', {
        id,
        name,
        category,
        uom,
        price,
        leadDays,
        vendorId,
        onHand: { 'X-03': 14, 'X-07': 3 }[id] || 0,
        minStock: { 'X-03': 5, 'X-07': 4 }[id] || 0,
        location: `Rack ${id.slice(-1)}`,
        createdAt: now,
      });
  });
  const e = createEngine(store),
    ids = {};
  for (const o of OFFERINGS)
    ids[o.flowId] = (
      await e.act(U.CTO, 'product.save', {
        ...o,
        every: o.every || 12,
        recurring: o.recurring || 0,
        info: (o.info || []).join('\n'),
      })
    ).record.id;
  return { U, ids };
}
export async function loadSample(store) {
  const start = clock.shift,
    at = (d) => {
      clock.shift = start - d * DAY;
    };
  at(80);
  const { U, ids } = await seedPeople(store),
    x = driver(store, U);
  const run = async (type, customer, target, age, { qty = 1, due = 50, half, title } = {}) => {
    at(age);
    const cu =
      customer &&
      (await x.go('CMO', 'customer.save', {
        name: customer,
        kind: 'Company',
        contact: 'Purchase head',
        phone: '555 0123',
        email: 'buyer@example.com',
        billing: 'Sample address, Chennai',
        source: 'Referral',
      }));
    const p = await x.go('CMO', 'project.create', {
      customerId: cu?.id,
      productId: ids[type],
      qty,
      title,
      requirement: 'Sample requirement: agreed in the first call and to be detailed in the proposal.',
      leadId: U['Project Lead'].id,
      requiredDate: addDays(today(), due),
    });
    let left = age;
    await x.to(p.id, target, {
      pace: () => {
        left = Math.max(1, left - Math.max(1, age / 14));
        at(left);
      },
    });
    if (half === 'build') await x.step.assembly(await x.get(p.id), true);
    if (half === 'proposal') await x.step.proposal(await x.get(p.id));
    return p.id;
  };
  const hw = await run('hardware', 'Sample Foods', 'support', 70, { qty: 2 });
  const amc = await run('amc', 'Sample Hospitals', 'support', 62, {
    title: 'Yearly maintenance for lab equipment',
  });
  await run('saas', 'Sample Retail', 'support', 48, { qty: 2 });
  await run('software', 'Sample Logistics', 'assembly', 30, { half: 'build', due: 75 });
  await run('hardware', 'Sample Dairy', 'procure', 12, { qty: 3, due: 16 });
  await run('licence', 'Sample Architects', 'balance', 15, { qty: 5 });
  await run('service', 'Sample Motors', 'qc', 20, { title: 'Vibration study and report' });
  await run('internal', null, 'design', 8, { title: 'New employee onboarding guide' });
  await run('software', 'Sample Clinic', 'testing', 40, { due: 60 });
  await run('amc', 'Sample Schools', 'proposal', 4, { half: 'proposal' });
  await run('saas', 'Sample Studio', 'onboard', 1);
  at(0.1);
  const tk = await x.go('Admin', 'ticket.create', {
    projectId: hw,
    subject: 'Display goes blank after a power cut',
    details: 'Comes back after a restart.',
    severity: 'High',
    area: 'Hardware',
  });
  await x.go('Project Lead', 'ticket.update', { id: tk.id, assigneeId: U.Engineer.id });
  await x.go('Engineer', 'ticket.reply', {
    id: tk.id,
    text: 'Please note the firmware version shown at start-up. We will send an update.',
  });
  const v = (await x.of('visit', amc))
    .filter((q) => q.status === 'Planned')
    .sort((a, b) => (a.date > b.date ? 1 : -1))[0];
  await x.go('Manager', 'visit.save', {
    id: v.id,
    title: v.title,
    date: v.date,
    assigneeId: U.Technician.id,
  });
  clock.shift = start;
  await x.e.sweep();
  return U;
}
