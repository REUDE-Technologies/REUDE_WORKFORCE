// Hosted walkthrough. Everything here belongs to one browser profile, never a staff account.
// The imported workbook and all connected services are intentionally absent.
const prefix = 'reude-prototype:';
const workspaceKey = prefix + 'workspace-v1';
const storageMessage = 'This browser could not save the prototype. Allow site storage or free up space and try again.';

export function sample() {
  const today = new Date().toISOString().slice(0, 10);
  const users = [
    { id: 'u-admin', name: 'Admin', role: 'Admin', title: 'Administrator' },
    { id: 'demo-engineer', name: 'Asha', role: 'Engineer', title: 'Assembly' },
    { id: 'demo-qc', name: 'Jay', role: 'QC', title: 'Quality control' },
    { id: 'demo-buyer', name: 'Neha', role: 'Procurement', title: 'Purchasing' },
    { id: 'demo-manager', name: 'Sam', role: 'Management', title: 'Approvals' },
  ];
  const vendor = (id, name) => ({ id, name, type: 'Local shop', gstin: '', terms: '', notes: '', overseas: false });
  const vendors = [vendor('V-DEMO1', 'Sample Components'), vendor('V-DEMO2', 'Example Instruments')];
  const components = [
    ['MECH-101', 'Bench frame', 'Mechanical hardware', 1650, 0],
    ['MECH-102', 'Mounting kit', 'Mechanical hardware', 350, 0],
    ['SEN-101', 'Sensor module', 'Sensors', 1200, 1],
    ['CON-101', 'Interface cable', 'DAQ connectors', 180, 1],
  ].map(([id, desc, category, lastPrice, supplier]) => ({
    id, desc, category, lastPrice, vendorId: vendors[supplier].id, uom: 'pcs', leadDays: 3,
    purchased: true, stockable: true, serialised: false, minStock: 0, reorderQty: 0, spec: {}, notes: '',
  }));
  const bom = components.map(({ id, category, lastPrice }) => ({
    componentId: id, qty: 1, costCat: category, sub: category, lineCost: lastPrice, estCost: 0,
  }));
  const template = [
    ['prepare', 'Procurement', 'Verify incoming components', 4, 'demo-buyer'],
    ['build', 'Mechanical', 'Assemble the bench', 5, 'demo-engineer'],
    ['verify', 'Sensor validation', 'Record the inspection results', 6, 'demo-qc'],
    ['pack', 'Documentation', 'Prepare the handover pack', 7, 'demo-engineer'],
  ].map(([key, wp, title, stage, owner], i, rows) => ({
    key, wp, title, stage, ownerHints: [owner], kind: 'production', dur: 1,
    preds: i ? [rows[i - 1][0]] : [], needsKit: stage > 4,
  }));
  const product = {
    id: 'DX-SAMPLE', code: 'DNX20', name: 'DynoX 20 thrust stand', revision: 'R1', serialPrefix: 'DX',
    desc: 'A demonstration of the bench assembly, inspection and delivery workflow.',
    notes: 'Fictional example. The parts, costs and checks are for the walkthrough only.', bom, template,
    traveller: ['Verify the sample kit', 'Check the assembly', 'Record the serial number'],
    tests: [{ param: 'Visual inspection', criteria: 'Complete', range: 'Pass' }],
  };
  const pilot = {
    id: 'HIST-DEMO', kind: 'historical', fixed: true, name: 'DynoX 20 — pilot build (sample)',
    customer: 'Example Lab', productId: product.id, qty: 1, stage: 6, status: 'In test',
    createdAt: today, createdBy: 'u-admin', notes: 'Sample project history', atRisk: false,
  };
  const tasks = template.slice(0, 3).map((step, i) => ({
    id: `T-000${i + 1}`, orderId: pilot.id, title: step.title, wp: step.wp, wbs: `${i + 1}.1`,
    kind: 'engineering', assigneeId: step.ownerHints[0], status: i === 2 ? 'In progress' : 'Done',
    preds: [], remarks: '', source: 'import', dur: 1, createdAt: today,
  }));
  return {
    version: 1, prototypeId: crypto.randomUUID(), startWithExample: true, importedAt: today,
    source: 'sample data', settings: { companyName: 'REUDE Technologies', gstPct: 18 },
    counters: { task: tasks.length }, orders: [pilot], products: [product], users, vendors, components,
    tasks, lines: [], stock: {
      'MECH-101': { onHand: 1, location: 'Rack A' },
      'MECH-102': { onHand: 2, location: 'Rack A' },
      'CON-101': { onHand: 1, location: 'Rack B' },
    },
    enquiries: [], notifications: [], wtasks: [],
    quality: {
      tasks: tasks.length, lines: 0, spendRecorded: 0, vendors: vendors.length, inventoryItems: 3,
      bomLines: bom.length, bomTotal: bom.reduce((sum, row) => sum + row.lineCost, 0), issueTotal: 0,
      blanks: {}, spendCheck: {}, issueGroups: [], vendorVariants: {}, tasksUnowned: [],
      staleSensorStatus: [], inventoryUnmatched: [],
    },
  };
}

// A trip is an order-level report, not proof of delivery. Only Dispatch can
// record a proof and an installation signature against each individual serial.
export function certified(unit) {
  return !!(unit.travellerSigned && unit.qc?.decision === 'pass' && unit.cert &&
    !unit.ncrs?.some(ncr => ncr.status === 'Open') &&
    !Object.values(unit.test?.checks || {}).some(check => check.result !== 'pass'));
}

export function receiptRecorded(unit) {
  const record = unit.dispatch;
  return !!(record?.dispatched && record.delivered && record.pod?.trim() && record.signoffBy?.trim());
}

export function production(order, allUnits) {
  const units = allUnits.filter(unit => unit.orderId === order.id);
  const dispatched = units.filter(unit => unit.dispatch?.dispatched).length;
  const received = units.filter(receiptRecorded).length;
  const released = !order.cancelled && order.stage >= 7 && order.qty > 0 &&
    units.length === order.qty && units.every(certified);
  const shipped = released && dispatched === order.qty;
  const confirmed = shipped && received === order.qty && !!order.delivered;
  const travelling = shipped && !confirmed && order.trip?.status === 'On the way';
  // A pre-upgrade driver-only "Delivered" has no authority to close an order.
  const reported = shipped && !confirmed && ['Reported', 'Delivered'].includes(order.trip?.status);
  const canStart = shipped && !confirmed && !travelling && !reported && !order.closed;
  const rework = units.some(unit => unit.ncrs?.some(ncr => ncr.status === 'Open'));
  let status;
  if (order.cancelled) status = 'Cancelled';
  else if (confirmed) status = 'Delivered';
  else if (reported) status = 'Awaiting receipt';
  else if (travelling) status = 'On the way';
  else if (shipped) status = received ? 'Part delivered' : 'Dispatched';
  else if (dispatched) status = 'Part dispatched';
  else if (released) status = 'Ready to ship';
  else if (rework) status = order.stage === 5 ? 'Rework required' : 'Retest required';
  else if (order.stage <= 1) status = 'Received';
  else if (order.stage === 2) status = 'Procuring';
  else if (order.stage === 3) status = 'Assigning tasks';
  else if (order.stage === 4) status = 'Awaiting parts';
  else if (order.stage === 5) status = order.kitIssued ? 'In build' : 'Kit ready';
  else status = 'In test';
  const milestone = confirmed ? 8 : Math.min(7, Math.max(1, order.stage || 1));
  return { status, milestone, dispatched, received, released, shipped, confirmed, canStart, travelling, reported, rework };
}

// Only the sample product's four built-in steps have matching production records.
// Manual tasks, explicit blocks and completions entered by a person are not ours to undo.
export function syncProductionTasks(order, tasks, delivery, today, record) {
  if (order.kind !== 'order' || order.productId !== 'DX-SAMPLE' || order.cancelled) return;
  const checks = [
    ['prepare', order.stage >= 5, 'Full kit verified'],
    ['build', order.stage >= 6, 'All unit travellers signed'],
    ['verify', delivery.released, 'All units certified by QC'],
    ['pack', delivery.shipped, 'All units dispatched'],
  ];
  const linked = tasks.filter(task => task.orderId === order.id && task.source === 'template');
  for (const [key, complete, evidence] of checks) {
    const task = linked.find(row => row.key === key);
    if (!task) continue;
    if (!complete && task.productionEvidence) {
      delete task.productionEvidence;
      if (task.status === 'Done') {
        task.status = 'Not started';
        task.doneAt = null;
        record(task, `Reopened for review: ${evidence} no longer applies`);
      }
    } else if (complete && task.assigneeId && !['Done', 'Blocked'].includes(task.status) &&
      !taskBlocker(task, tasks)) {
      task.productionEvidence = evidence;
      task.status = 'Done';
      task.start ||= today;
      task.doneAt = today;
      task.escalatedOn = null;
      record(task, evidence);
    }
  }
}

export function taskBlocker(task, tasks) {
  if (task.held) return 'Waiting for the component kit.';
  const predecessor = (task.preds || []).map(id => tasks.find(row => row.id === id))
    .find(row => row && row.status !== 'Done');
  return predecessor ? `Waiting for ${predecessor.title}.` : '';
}

// Re-evaluate old browser snapshots without destroying the original reports.
// A previously simulated trip must not silently become valid on a later dispatch.
export function reconcile(order, units) {
  const state = production(order, units);
  if (!state.shipped && order.trip) {
    order.priorTrip = order.trip;
    delete order.trip;
  }
  if (!state.confirmed && order.rating) {
    order.priorRating = order.rating;
    delete order.rating;
  }
  if (state.confirmed && order.trip && order.trip.status !== 'Delivered') {
    Object.assign(order.trip, { status: 'Delivered', deliveredAt: order.deliveredAt || order.delivered });
  }
  if (order.override) {
    order.priorOverrides = order.override;
    delete order.override;
  }
  order.status = state.confirmed && order.closed ? 'Closed' : state.status;
  return state;
}

function readSnapshot() {
  const raw = localStorage.getItem(workspaceKey);
  return raw ? JSON.parse(raw) : null;
}

function saveSnapshot(state) {
  try { localStorage.setItem(workspaceKey, JSON.stringify(state)); }
  catch { throw new Error(storageMessage); }
}

function reset() {
  if (!confirm('Clear prototype edits and sample files in this browser and start again?')) return;
  try {
    for (const key of Object.keys(localStorage)) {
      if (key.startsWith(prefix)) localStorage.removeItem(key);
    }
    indexedDB.deleteDatabase(prefix + 'reude-files');
    location.assign('/');
  } catch { alert(storageMessage); }
}

export function notice(publicPage = false) {
  if (document.getElementById('prototypeNotice')) return;
  const bar = document.createElement('div');
  bar.id = 'prototypeNotice';
  bar.className = 'banner-mem row wrap no-print pub-noprint';
  const text = document.createElement('span');
  text.className = 'grow';
  text.textContent = 'Prototype · Use sample data only. Changes and links stay in this browser.';
  const link = document.createElement('a');
  link.className = 'btn sm';
  link.href = publicPage ? '/#/orders' : '/shop';
  link.textContent = publicPage ? 'Open workspace' : 'View shop';
  bar.append(text, link);
  if (publicPage) {
    document.getElementById('pubroot').before(bar);
  } else {
    const button = document.createElement('button');
    button.className = 'btn sm';
    button.textContent = 'Start over';
    button.onclick = reset;
    bar.append(button);
    document.getElementById('syncwarn').before(bar);
  }
}

export function openBrowser({ read, replace, hydrate, prepareLinks, merge, redraw, mirror, exportBackup, status }) {
  notice();
  let base = null;
  let failed = false;
  let refreshPending = false;
  try { base = readSnapshot(); }
  catch {
    const resetButton = document.createElement('button');
    resetButton.className = 'btn sm';
    resetButton.textContent = 'Start over';
    resetButton.onclick = reset;
    document.getElementById('retryEntry').after(resetButton);
    throw new Error('Cannot open the prototype. Allow browser storage, then retry or use Start over.');
  }
  replace(hydrate(structuredClone(base) || sample()));
  const dirty = () => failed;
  function reload() {
    if (!failed || confirm('Discard unsaved changes and reload the last saved example?')) location.reload();
  }
  function save() {
    try {
      const incoming = readSnapshot();
      if (base && base.prototypeId !== incoming?.prototypeId) {
        throw new Error('This prototype was reset in another tab. Reload to start again.');
      }
      if (incoming && JSON.stringify(base) !== JSON.stringify(incoming)) {
        const result = merge(base, read(), incoming);
        replace(hydrate(result));
        refreshPending = true;
      }
      prepareLinks(read());
      saveSnapshot(read());
      base = structuredClone(read());
      failed = false;
      status('Saved in this browser');
      mirror(true);
    } catch (error) {
      failed = true;
      status('Not saved', error.message, error.message !== storageMessage);
    }
  }
  // A customer, worker or driver preview can change the same order in another tab.
  function receive() {
    if (failed) return;
    if (document.querySelector('.overlay,.drawer-wrap,.inv-ov') || document.activeElement?.matches('input,select,textarea')) {
      refreshPending = true;
      return;
    }
    const incoming = readSnapshot();
    if (!incoming || base?.prototypeId !== incoming.prototypeId) return location.reload();
    refreshPending = false;
    base = incoming;
    replace(hydrate(structuredClone(incoming)));
    redraw();
  }
  window.addEventListener('storage', (event) => {
    if (event.key === workspaceKey) receive();
  });
  setInterval(() => {
    if (refreshPending && !document.hidden) receive();
  }, 800);
  return { changed: save, dirty, run: () => failed ? save() : receive(), exportBackup, discard: reload };
}

// Mirror the public view contract using the sample workspace. No API or external sharing.
function alertUser(state, title, body, link = '#/alerts', to = ['all']) {
  state.notifications.unshift({
    id: crypto.randomUUID(), ts: new Date().toISOString(), to, sev: 'info',
    title, body, link, readBy: [],
  });
}

function site(state, company) {
  const products = state.products.map(({ name, revision, desc }) => ({ name, revision, desc }));
  const reviews = state.orders.filter(o => o.rating && production(o, state.units || []).confirmed).map((o) => ({
    ...o.rating, product: state.products.find((p) => p.id === o.productId)?.name,
  }));
  const count = reviews.length;
  const avg = count ? (reviews.reduce((s, review) => s + review.stars, 0) / count).toFixed(1) : 0;
  return { company, products, reviews, stats: { count, avg } };
}

function viewOrder(order, tasks, company, { totals, progress }, delivery) {
  const work = progress(tasks);
  const date = (delivery.confirmed && order.delivered) || order.forecastDate || order.committedDate;
  const days = Math.round((Date.parse(date) - Date.parse(order.committedDate)) / 86400000) || 0;
  const sum = totals(order, company.gstPct);
  return {
    order: {
      ...order, status: delivery.status, milestone: delivery.milestone,
      delivered: delivery.confirmed ? order.delivered : null,
      deliveredAt: delivery.confirmed ? order.deliveredAt : null,
    }, company, work,
    trip: delivery.travelling ? order.trip : null, rating: delivery.confirmed ? order.rating : null,
    photos: tasks.filter((t) => t.photo).map((t) => ({ url: t.photo, task: t.name, at: t.doneAt })),
    prediction: {
      date, daysVsCommitted: days, label: days > 0 ? `${days} day(s) late` : 'On time',
      basis: work.total ? `${work.done} of ${work.total} workshop tasks done` : 'the current plan',
    },
    payment: { enabled: !!order.unitPrice, status: order.payment?.status || 'Unpaid', ...sum, subtotal: sum.sub },
  };
}

function changeOrder(state, order, tasks, input, now, delivery) {
  const supervisors = ['role:Admin', 'role:Management'];
  function log(actor, text) {
    (order.log ||= []).push({ ts: now, actor, text });
  }
  const link = '#/orders/' + order.id;
  if (input.a === 'task-start' || input.a === 'task-done') {
    const task = tasks.find((t) => t.id === input.taskId);
    if (order.closed || delivery.confirmed || !task || task.status === 'Done') throw new Error('Task not available. Refresh this page.');
    const done = input.a === 'task-done';
    task.startedAt ||= now;
    task.status = done ? 'Done' : 'Working';
    if (done) {
      task.doneBy = task.worker;
      task.doneAt = now;
      task.photo = input.photo || null;
      task.photoSkipped = !input.photo;
    }
    (task.events ||= []).push({ ts: now, type: done ? 'done' : 'start', by: task.worker });
    const activity = `${done ? 'Finished' : 'Started'} workshop task: ${task.name}`;
    log(task.worker, activity);
    alertUser(state, `${order.id}: ${activity}`, `${task.worker} · Production checks still apply.`,
      link + '/workers', [...supervisors, 'role:Engineer']);
  } else if (input.a === 'trip-start') {
    if (!delivery.canStart) throw new Error('Start once all units have passed QC and been dispatched.');
    const driverName = input.driverName?.trim();
    if (!driverName) throw new Error('Enter a sample driver name.');
    order.trip = { status: 'On the way', startedAt: now, driverName, vehicle: input.vehicle?.trim() || '' };
    log(driverName, 'Started the delivery trip.');
    alertUser(state, `${order.id}: out for delivery`, 'Simulated trip started.', link + '/dispatch', supervisors);
  } else if (input.a === 'trip-delivered') {
    if (!delivery.travelling) throw new Error('Start an eligible trip before reporting delivery.');
    Object.assign(order.trip, { status: 'Reported', reportedAt: now });
    log(order.trip.driverName, 'Reported delivery. Proof and installation sign-off are still required.');
    alertUser(state, `${order.id}: delivery reported`, 'Verify proof and sign-off for each unit in Dispatch.',
      link + '/dispatch', supervisors);
  } else if (input.a === 'rate' && delivery.confirmed && !order.rating && [1, 2, 3, 4, 5].includes(input.stars)) {
    order.rating = { stars: input.stars, comment: input.comment, name: input.name || order.customer, ts: now };
    alertUser(state, `${order.id}: rated ${input.stars} stars`, input.comment, link);
  } else {
    throw new Error('This action is not available on the sample order.');
  }
  reconcile(order, state.units || []);
  saveSnapshot(state);
  return { ok: true, now };
}

export function preview(path, input, key, helpers) {
  notice(true);
  const query = new URL(path, location.origin).searchParams;
  const state = readSnapshot() || sample();
  const now = new Date().toISOString();
  const company = { name: state.settings.companyName || 'REUDE Technologies', gstPct: state.settings.gstPct ?? 18 };
  if (input?.a === 'enquiry') {
    const { name, phone, email, product, message } = input;
    if (!name.trim() || !helpers.validPhone(phone)) throw new Error('Enter a name and a valid sample phone number.');
    state.enquiries.push({ id: `Q-${state.enquiries.length + 1}`, ts: now, name, phone, email, product, message });
    alertUser(state, `New enquiry from ${name}`, product || 'General');
    saveSnapshot(state);
    return { ok: true };
  }
  if (!input && query.get('t') === 'site') return site(state, company);
  const id = input?.id || query.get('id');
  const type = input ? input.a.startsWith('task-') ? 'worker' : input.a.startsWith('trip-') ? 'driver' : 'track' : query.get('t');
  const order = state.orders.find((o) => o.id === id && o.kind !== 'historical' && !o.cancelled);
  const worker = input?.worker || query.get('w');
  const tasks = state.wtasks.filter((t) => t.orderId === id && (type !== 'worker' ||
    (helpers.workerId(t.worker) === helpers.workerId(worker) && t.workerKey === key)));
  const expected = type === 'worker' ? tasks[0]?.workerKey : type === 'driver' ? order?.driverKey : order?.customerKey;
  if (!order || !key || key !== expected) {
    throw new Error('Open this preview from the order in the same browser where it was created.');
  }
  const delivery = reconcile(order, state.units || []);
  if (input) return changeOrder(state, order, tasks, input, now, delivery);
  const product = state.products.find((p) => p.id === order.productId)?.name;
  const info = { id, qty: order.qty, product };
  if (type === 'worker') return { now, order: info, me: worker, workers: [worker], tasks };
  if (type === 'driver') {
    return {
      now, order: { ...info, customer: order.customer, milestone: delivery.milestone },
      trip: delivery.travelling ? order.trip : null, delivery,
    };
  }
  return viewOrder({ ...order, product }, tasks, company, helpers, delivery);
}
