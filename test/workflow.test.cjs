// The browser simulation must be testable without a login, cloud store or network.
const { test, before } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');

// Use the same in-memory ES module loader as the API tests on Node 20 and 24.
const source = (name) => readFileSync(join(__dirname, '..', 'lib', name), 'utf8');
const moduleUrl = (js) => 'data:text/javascript;base64,' + Buffer.from(js).toString('base64');
let demo;
let workflow;
before(async () => {
  const prototype = moduleUrl(source('prototype.js'));
  demo = await import(prototype);
  workflow = await import(moduleUrl(source('workflow.js').replace('./prototype.js', prototype)));
});

const date = '2026-12-26';
function fixture(qty = 1) {
  const order = {
    id: 'ORD-0001',
    qty,
    stage: 7,
    customer: 'Sample',
    committedDate: date,
    productId: 'DX-SAMPLE',
    driverKey: 'driver',
    customerKey: 'customer',
  };
  const units = Array.from({ length: qty }, (_, i) => ({
    serial: `DX-${i + 1}`,
    orderId: order.id,
    travellerSigned: true,
    steps: [{ by: 'engineer' }],
    cert: `CERT-${i + 1}`,
    qc: { decision: 'pass' },
    test: {
      checks: { Visual: { result: 'pass' } },
      calibration: { thrustFactor: 1, torqueFactor: 1 },
      versions: { firmware: 'demo', rotrix: 'demo' },
    },
    dispatch: { dispatched: date },
    ncrs: [],
  }));
  return { ...demo.sample(), settings: { approvalLimit: 10000 }, orders: [order], units, tasks: [] };
}
const signature = () => ({ delivered: date, dispatched: date, pod: 'P-1', signoffBy: 'Receiving lab' });
function previewSession(t, state) {
  let saved = JSON.stringify(state);
  const workspace = 'reude-prototype:workspace-v1';
  const mocks = {
    document: { getElementById: () => ({}) },
    location: { origin: 'https://local.test' },
    localStorage: {
      getItem: (key) => (key === workspace ? saved : null),
      setItem(key, value) {
        assert.equal(key, workspace);
        saved = value;
      },
    },
  };
  for (const [key, value] of Object.entries(mocks)) {
    const old = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { value, configurable: true });
    t.after(() => {
      if (old) Object.defineProperty(globalThis, key, old);
      else delete globalThis[key];
    });
  }
  const helpers = { totals: () => ({ sub: 100 }), progress: () => ({ total: 0 }), workerId: (value) => value };
  const id = state.orders[0].id;
  return {
    read: () => JSON.parse(saved),
    save: (next) => {
      saved = JSON.stringify(next);
    },
    post: (key, a, data = {}) => demo.preview('/api/public', { id, a, ...data }, key, helpers),
    customer: () => demo.preview(`/api/public?t=track&id=${id}`, null, 'customer', helpers),
  };
}

test('no trip before every unit has a signed traveller, QC clearance, certificate and dispatch', () => {
  const state = fixture(2);
  const [order] = state.orders;
  const ready = () => demo.production(order, state.units).canStart;
  assert.equal(ready(), true);
  order.stage = 6;
  assert.equal(ready(), false);
  order.stage = 7;
  for (const patch of [
    { travellerSigned: false },
    { cert: null },
    { qc: { decision: 'fail' } },
    { dispatch: {} },
    { ncrs: [{ status: 'Open' }] },
    { test: { checks: { Visual: { result: 'fail' } } } },
  ]) {
    const unit = state.units[1];
    state.units[1] = { ...unit, ...patch };
    assert.equal(ready(), false, JSON.stringify(patch));
    state.units[1] = unit;
  }
  state.units.pop();
  assert.equal(ready(), false);
  state.units.push({ ...state.units[0], orderId: 'OTHER' });
  assert.equal(ready(), false);
});

test('a previously simulated trip and manual override cannot report a procuring order as delivered', (t) => {
  const state = fixture();
  const [order] = state.orders;
  Object.assign(order, {
    stage: 2,
    override: { 2: { by: 'demo-engineer' } },
    trip: { status: 'Delivered' },
    rating: { stars: 5 },
  });
  state.units = [];
  const session = previewSession(t, state);
  assert.throws(() => session.post('driver', 'trip-start', { driverName: 'Demo' }), /dispatched/);
  assert.throws(() => session.post('driver', 'trip-delivered'), /eligible/);
  assert.throws(() => session.post('customer', 'rate', { stars: 5 }), /not available/);
  const info = session.customer();
  assert.equal(info.order.milestone, 2);
  assert.equal(info.order.status, 'Procuring');
  assert.equal(info.rating, null);
  demo.reconcile(order, []);
  assert.equal(order.trip, undefined);
  assert.equal(order.priorTrip.status, 'Delivered');
  assert.ok(order.priorOverrides);
  assert.equal(order.rating, undefined);
});

test('driver report is not proof; every unit needs a receipt, and only then can the customer rate once', (t) => {
  const session = previewSession(t, fixture(2));
  assert.throws(() => session.post('customer', 'trip-start', { driverName: 'Demo' }), /preview/);
  assert.throws(() => session.post('driver', 'trip-delivered'), /eligible/);
  session.post('driver', 'trip-start', { driverName: 'Sample Driver' });
  assert.equal(session.customer().order.status, 'On the way');
  assert.throws(() => session.post('driver', 'trip-start', { driverName: 'Demo' }), /dispatched/);
  session.post('driver', 'trip-delivered');
  assert.equal(session.customer().order.status, 'Awaiting receipt');
  assert.equal(session.customer().order.milestone, 7);
  assert.equal(session.read().orders[0].delivered, undefined);
  assert.equal(session.read().notifications[0].link, '#/orders/ORD-0001/dispatch');
  const updated = session.read();
  updated.orders[0].delivered = date;
  updated.units[0].dispatch = signature();
  for (const missing of ['delivered', 'signoffBy', 'pod', 'dispatched']) {
    updated.units[1].dispatch = { ...signature(), [missing]: '' };
    session.save(updated);
    assert.equal(session.customer().order.milestone, 7, missing);
    assert.throws(() => session.post('customer', 'rate', { stars: 4 }), /not available/);
  }
  updated.units[1].dispatch = signature();
  session.save(updated);
  assert.equal(session.customer().order.milestone, 8);
  assert.equal(session.customer().order.status, 'Delivered');
  assert.throws(() => session.post('driver', 'trip-delivered'), /eligible/);
  session.post('customer', 'rate', { stars: 4 });
  assert.equal(session.customer().rating.stars, 4);
  assert.throws(() => session.post('customer', 'rate', { stars: 3 }), /not available/);
});

test('worker completion records a job and an alert, not a production approval', (t) => {
  const state = fixture();
  state.units = [];
  state.orders[0].stage = 2;
  state.wtasks = [
    { id: 'W-1', orderId: state.orders[0].id, name: 'Check parts', worker: 'Demo', workerKey: 'worker' },
  ];
  const session = previewSession(t, state);
  const task = { taskId: 'W-1', worker: 'Demo' };
  session.post('worker', 'task-start', task);
  session.post('worker', 'task-done', task);
  const saved = session.read();
  assert.equal(saved.orders[0].stage, 2);
  assert.equal(saved.wtasks[0].status, 'Done');
  assert.equal(saved.notifications[0].link, '#/orders/ORD-0001/workers');
  assert.equal(saved.orders[0].override, undefined);
  assert.equal(saved.orders[0].log.at(-1).actor, 'Demo');
  assert.equal(saved.tasks.length, 0);
});

test('a kit hold and incomplete dependencies remain visible until resolved', () => {
  const upstream = { id: 'first', title: 'Verify incoming parts', status: 'Not started' };
  const next = { preds: ['first'], held: true };
  assert.match(demo.taskBlocker(next, [upstream]), /kit/);
  next.held = false;
  assert.match(demo.taskBlocker(next, [upstream]), /Verify incoming parts/);
  upstream.status = 'Done';
  assert.equal(demo.taskBlocker(next, [upstream]), '');
});

test('queues separate high-value approvals, assignment and delayed receipt without losing parallel work', () => {
  const state = fixture();
  const [order] = state.orders;
  order.stage = 3;
  state.units = [];
  state.tasks = [{ orderId: order.id }, { orderId: order.id, assigneeId: 'a', due: date }];
  state.lines = [
    { status: 'Approved' },
    { status: 'Ordered', expectedDate: '2026-12-24' },
    { status: 'Quoted', total: 10001 },
    { status: 'Quoted', total: 10000 },
    { status: 'Requested', cancelled: true },
  ].map((row) => ({ ...row, costCentre: order.id }));
  const actions = () => workflow.nextActions(order, state, [], date, () => []);
  assert.deepEqual(
    actions().map((item) => item.permission),
    ['assignTasks', 'approveAbove', 'approve', 'manageProcurement', 'stores']
  );
  assert.match(actions()[0].detail, /1 unassigned/);
  assert.equal(actions().at(-1).urgent, true);
  order.cancelled = true;
  assert.deepEqual(actions(), []);
});

test('rework, retest, quality decision, verified receipt and cost closure route to the responsible role', () => {
  const state = fixture();
  const [order] = state.orders;
  const [unit] = state.units;
  const action = () => workflow.nextActions(order, state, [], date, (row) => row.missing || [])[0];
  order.stage = 5;
  order.kitIssued = true;
  unit.ncrs = [{ id: 'NCR-1', status: 'Open', step: 'Secure connector' }];
  unit.cert = null;
  unit.qc.decision = 'fail';
  assert.match(action().title, /Rework/);
  order.stage = 6;
  unit.missing = ['calibration'];
  assert.match(action().title, /Retest/);
  unit.missing = [];
  assert.equal(action().permission, 'qc');
  unit.ncrs[0].status = 'Closed';
  unit.cert = 'Pass';
  unit.qc.decision = 'pass';
  order.stage = 7;
  assert.equal(action().permission, 'dispatch');
  order.delivered = date;
  unit.dispatch = signature();
  assert.equal(action().permission, 'accounts');
  order.closed = date;
  assert.equal(action(), undefined);
});

test('sample task progress follows production evidence without overriding blocked or unrelated work', () => {
  const state = fixture();
  const [order] = state.orders;
  order.kind = 'order';
  const linked = state.products[0].template.map(({ key, preds }) => ({
    orderId: order.id,
    id: key,
    key,
    preds,
    source: 'template',
    assigneeId: 'owner',
    status: 'Not started',
  }));
  const extra = { ...linked[0], id: 'manual', source: 'manual' };
  const events = [];
  const sync = () =>
    demo.syncProductionTasks(
      order,
      [...linked, extra],
      demo.production(order, state.units),
      date,
      (task, reason) => events.push([task.id, reason])
    );
  const done = () => linked.filter((row) => row.status === 'Done').map((row) => row.key);
  linked[1].status = 'Blocked';
  sync();
  assert.deepEqual(done(), ['prepare']);
  assert.equal(linked[1].status, 'Blocked');
  linked[1].status = 'In progress';
  sync();
  sync();
  assert.deepEqual(done(), ['prepare', 'build', 'verify', 'pack']);
  assert.equal(events.length, 4);
  assert.equal(extra.status, 'Not started');
  order.stage = 5;
  sync();
  assert.deepEqual(done(), ['prepare']);
  assert.equal(linked[1].doneAt, null);
  linked[1].status = 'Done';
  sync();
  assert.deepEqual(done(), ['prepare', 'build']);
});
