// Browser-only work queues. The workspace holds all evidence; these views do
// not keep a second order list, manually editable scan state or progress cache.
import { production, taskBlocker } from './prototype.js';

export const stageNames = [
  'PO received',
  'Procurement',
  'Task assignment',
  'Components',
  'Assembly',
  'Testing / QA',
  'Delivery',
];
export const stageOwners = [
  'Admin / Management',
  'Procurement',
  'Admin / Management / Procurement',
  'Procurement / Stores',
  'Engineer',
  'QC / Management',
  'Admin / Management',
];
export const stageTitle = (order) =>
  order.cancelled
    ? 'Cancelled'
    : order.closed
      ? 'Closed'
      : order.delivered
        ? 'Delivered'
        : stageNames[order.stage - 1];

const link = (order, tab) => `#/orders/${encodeURIComponent(order.id)}/${tab}`;
const trackLink = (order) => `#/track/${encodeURIComponent(order.id)}`;
const countText = (n, label) => `${n} ${label}${n === 1 ? '' : 's'}`;
const tabNames = {
  overview: 'Overview',
  tasks: 'Tasks',
  procurement: 'Procurement',
  build: 'Build',
  test: 'Test & QC',
  dispatch: 'Dispatch',
  cost: 'Cost',
  workers: 'Worker tasks',
  activity: 'Activity',
};

// A purchase may still need a supplier PO while the supervisor assigns work.
// Keep parallel actions; the first one is the current production handoff.
export function nextActions(order, state, coverage, today, incompleteTests) {
  const actions = [];
  const add = (tab, role, permission, title, detail, urgent = false) => {
    actions.push({ order, tab, role, permission, title, detail, urgent, href: link(order, tab) });
  };
  if (order.cancelled || order.closed) return actions;
  const units = state.units.filter((item) => item.orderId === order.id);
  const delivery = production(order, units);
  if (delivery.confirmed) {
    add(
      'cost',
      'Admin / Management',
      'accounts',
      'Close the cost report',
      'Compare actual cost with the estimate.'
    );
    return actions;
  }
  const tasks = state.tasks.filter((task) => task.orderId === order.id);
  const open = state.lines.filter(
    (line) =>
      !line.cancelled &&
      (line.costCentre === order.id ||
        line.alloc?.some((row) => row.orderId === order.id && row.qty > (row.done || 0)))
  );
  const matching = (status) => open.filter((line) => line.status === status);
  if (order.stage <= 1)
    add(
      'overview',
      'Admin / Management',
      'createOrder',
      'Check the order details',
      'Confirm customer, product and dates.'
    );
  if (order.stage === 3) {
    const unassigned = tasks.filter((task) => !task.assigneeId).length;
    const undated = tasks.filter((task) => !task.due).length;
    add(
      'tasks',
      'Task lead',
      'assignTasks',
      unassigned ? 'Assign production tasks' : 'Check task dates',
      tasks.length
        ? `${unassigned} unassigned · ${undated} without a due date. Kit issue waits for both.`
        : 'Add a task and choose an owner and a due date.'
    );
  }
  if (order.stage <= 4) {
    const needsApproval = matching('Quoted');
    const aboveLimit = needsApproval.filter((line) => line.total > state.settings.approvalLimit);
    if (aboveLimit.length)
      add(
        'procurement',
        'Management',
        'approveAbove',
        'Review high-value purchases',
        `${countText(aboveLimit.length, 'line')} above the approval limit.`,
        true
      );
    const short = coverage.filter((entry) => entry.short > 0);
    if (short.length)
      add(
        'procurement',
        'Procurement',
        'manageProcurement',
        'Draft missing requests',
        `${countText(short.length, 'part')} without enough stock or requests.`,
        true
      );
    const requested = matching('Requested');
    if (requested.length)
      add(
        'procurement',
        'Procurement',
        'manageProcurement',
        'Compare supplier quotes',
        `${requested[0].ref} · ${requested[0].desc}${requested.length > 1 ? ` and ${requested.length - 1} more` : ''}`
      );
    const withinLimit = needsApproval.length - aboveLimit.length;
    if (withinLimit)
      add(
        'procurement',
        'Procurement',
        'approve',
        'Review selected quotes',
        `${countText(withinLimit, 'line')} within the approval limit.`
      );
    const approved = matching('Approved').length;
    if (approved)
      add(
        'procurement',
        'Procurement',
        'manageProcurement',
        'Raise the purchase order',
        `${countText(approved, 'approved line')} waiting for a PO.`
      );
    const expected = open.filter((line) => ['Ordered', 'Shipped'].includes(line.status));
    const late = expected.filter((line) => line.expectedDate && line.expectedDate < today);
    if (expected.length)
      add(
        'procurement',
        'Procurement',
        'stores',
        late.length ? 'Follow up overdue parts' : 'Receive and inspect goods',
        late.length
          ? `${countText(late.length, 'late shipment')} · update the ETA or record receipt.`
          : `${countText(expected.length, 'line')} in transit or on order. Only accepted parts enter stock.`,
        !!late.length
      );
    if (!actions.length)
      add(
        'procurement',
        'Procurement',
        'stores',
        'Review material coverage',
        'Check purchase lines and stock reservations.'
      );
  }
  if (order.stage === 5) {
    const unresolved = units.flatMap((unit) => unit.ncrs || []).filter((ncr) => ncr.status === 'Open');
    if (!order.kitIssued)
      add(
        'build',
        'Procurement / Stores',
        'stores',
        'Issue the kit by pick list',
        'All materials are reserved and tasks assigned.'
      );
    else if (unresolved.length)
      add(
        'build',
        'Engineer',
        'assembly',
        'Rework and sign the traveller',
        `${unresolved[0].id} · ${unresolved[0].step}. Retest after sign-off.`,
        true
      );
    else
      add(
        'build',
        'Engineer',
        'assembly',
        'Complete the assembly traveller',
        `${units.filter((unit) => unit.travellerSigned).length} of ${order.qty} signed. Record serial numbers and any deviations.`
      );
  }
  if (order.stage === 6) {
    const pending = units.filter(
      (unit) => !unit.cert || unit.qc?.decision !== 'pass' || incompleteTests(unit).length
    );
    const missing = pending.filter((unit) => incompleteTests(unit).length);
    const failed = pending.find((unit) =>
      Object.values(unit.test?.checks || {}).some((test) => test.result === 'fail')
    );
    if (failed)
      add(
        'test',
        'QC / Management',
        'qc',
        'Review failed checks',
        `${failed.serial} · open a non-conformance report for rework.`,
        true
      );
    if (missing.length && !failed)
      add(
        'test',
        'Engineer / QC',
        'assembly',
        delivery.rework ? 'Retest after rework' : 'Record test evidence',
        `${missing[0].serial} · ${incompleteTests(missing[0]).join('; ')}.`,
        delivery.rework
      );
    if (missing.length < pending.length)
      add(
        'test',
        'QC / Management',
        'qc',
        'Review results and decide QC',
        `${countText(pending.length - missing.length, 'unit')} ready for a quality decision.`
      );
  }
  if (order.stage >= 7) {
    if (!delivery.shipped)
      add(
        'dispatch',
        'Admin / Management',
        'dispatch',
        'Complete the checklist and dispatch',
        `${delivery.dispatched} of ${order.qty} dispatched. Verify each packing list and handover pack.`
      );
    else
      add(
        'dispatch',
        'Admin / Management',
        'dispatch',
        delivery.reported ? 'Verify the delivery report' : 'Record delivery',
        `${delivery.received} of ${order.qty} confirmed. Record proof and installation sign-off for each unit.`,
        delivery.reported
      );
  }
  return actions;
}

export function createWorkflow({
  state,
  user,
  can,
  today,
  coverage,
  incompleteTests,
  reorder,
  claims,
  el,
  card,
  kpi,
  chip,
  badge,
  date,
  timeline,
  alerts,
  taskChart,
  workload,
  openOrder,
}) {
  const orders = state.orders.filter((order) => order.kind !== 'historical' && !order.cancelled);
  const live = orders.filter((order) => !order.closed);
  const activeIds = new Set(live.map((order) => order.id));
  const tasks = state.tasks.filter(
    (task) => (!task.orderId || activeIds.has(task.orderId)) && (can('assignTasks') || task.assigneeId === user.id)
  );
  const openTasks = tasks.filter((task) => task.status !== 'Done');
  const overdue = (task) => !!task.due && task.due < today;
  const actionsFor = (order) => nextActions(order, state, coverage(order), today, incompleteTests);
  const canDo = (action) => (action.permission ? can(action.permission) : action.mine);
  const cta = (label, href, primary = false) =>
    el('a', { class: `btn sm${primary ? ' flow-primary' : ''}`, href }, label);
  const hint = (text) => el('div', { class: 'small muted' }, text);
  const taskUrl = (task) =>
    task.orderId ? `#/tasks?owner=me&order=${encodeURIComponent(task.orderId)}` : '#/tasks?owner=me';

  function handoffCard(order, tab) {
    const actions = actionsFor(order);
    const action = actions.find((item) => item.tab === tab && canDo(item)) || actions.find(canDo) || actions[0];
    if (!action)
      return el(
        'div',
        { class: 'callout good mb' },
        `Order closed · ${date(order.closed)}. `,
        cta('View activity', link(order, 'activity'))
      );
    const mine = canDo(action);
    const who = action.role === 'Task lead' ? stageOwners[2] : action.role;
    return el(
      'section',
      { class: 'flow-next card mb', 'aria-label': 'Next order action' },
      el(
        'div',
        { class: 'grow' },
        el('div', { class: 'flow-label' }, mine ? `Next action · ${who}` : `Waiting on ${who}`),
        el('h3', null, action.title),
        hint(action.detail)
      ),
      action.tab !== tab ? cta(tabNames[action.tab] + ' →', action.href, mine) : null
    );
  }

  function summary() {
    const counts = stageNames.map(
      (_, index) => orders.filter((order) => (order.delivered ? index === 6 : order.stage - 1 === index)).length
    );
    const delivered = orders.filter((order) => order.delivered).length;
    const names = ['Intake', 'Procurement', 'Assignment', 'Parts', 'Assembly', 'Test & QC', 'Delivery'];
    const steps = orders.reduce((sum, order) => sum + (order.delivered ? 7 : Math.min(6, order.stage - 1)), 0);
    const pct = orders.length ? Math.floor((100 * steps) / (orders.length * 7)) : 0;
    return card(
      'Production progress',
      el(
        'div',
        { class: 'col' },
        el(
          'div',
          { class: 'row wrap' },
          el('b', null, `${pct}% of milestones complete`),
          hint(
            `${delivered} of ${orders.length} delivered · ${counts[6] - delivered} awaiting dispatch or receipt`
          )
        ),
        el('div', { class: 'trk-bar' + (pct === 100 ? ' done' : '') }, el('i', { style: { width: `${pct}%` } })),
        el(
          'div',
          { class: 'trk-mini' },
          names.map((name, index) =>
            el(
              'div',
              { class: 'trk-mini-c' },
              el('div', { class: 'v' }, String(counts[index])),
              el('div', { class: 'small muted' }, name)
            )
          )
        )
      ),
      { actions: cta('Live tracking', '#/track') }
    );
  }

  function tracking(route) {
    if (route.a) {
      const order = orders.find((row) => row.id.toLowerCase() === route.a.toLowerCase());
      const back = cta('← All orders', '#/track');
      if (!order)
        return el(
          'div',
          { class: 'col' },
          back,
          el('p', { class: 'callout' }, 'This order is not active. Check the order ID.')
        );
      return el(
        'div',
        { class: 'col' },
        el(
          'div',
          { class: 'row wrap' },
          back,
          el('span', { class: 'grow' }),
          cta('Open order', link(order, 'overview'), true)
        ),
        card(
          `${order.id} · ${order.customer}`,
          el(
            'div',
            { class: 'col' },
            hint(`${order.name} · committed ${date(order.committedDate)}`),
            timeline(order)
          ),
          { actions: badge(order.status) }
        ),
        handoffCard(order, 'track')
      );
    }
    const search = el('input', {
      type: 'search',
      placeholder: 'Order ID, customer or product',
      'aria-label': 'Find an order',
    });
    const results = el('div', { class: 'grid g2 flow-track' });
    const draw = () => {
      const query = search.value.toLowerCase().trim();
      const rows = orders.filter((row) => `${row.id} ${row.name} ${row.customerPO}`.toLowerCase().includes(query));
      results.replaceChildren(
        ...rows
          .slice()
          .reverse()
          .map((order) =>
            el(
              'a',
              { class: 'card kpi', href: trackLink(order) },
              el('div', { class: 'row wrap' }, el('b', { class: 'grow' }, order.id), badge(order.status)),
              el('span', null, order.name),
              hint(
                order.delivered
                  ? `Delivered ${date(order.delivered)}`
                  : `Stage ${order.stage} of 7 · Forecast ${date(order.forecastDate)}`
              )
            )
          )
      );
      if (!rows.length) results.append(hint(orders.length ? 'No matching orders.' : 'No active orders yet.'));
    };
    search.addEventListener('input', draw);
    draw();
    return el(
      'div',
      { class: 'col' },
      el(
        'div',
        { class: 'flow-track-search row wrap' },
        search,
        hint('Progress follows production records. A driver report is not proof of delivery.')
      ),
      results
    );
  }

  function queueRow(item, mine) {
    const order = item.order;
    const context = order ? `${order.id} · ${order.customer}` : item.role;
    return el(
      'li',
      { class: 'flow-item' },
      el(
        'div',
        { class: 'grow' },
        el(
          'div',
          { class: 'row gap-s wrap' },
          el('span', { class: 'flow-label' }, context),
          item.urgent ? chip('Needs attention', 'red') : null
        ),
        el('h3', null, item.title),
        hint(`${mine ? '' : item.role + ' · '}${item.detail}`)
      ),
      cta(item.button || tabNames[item.tab] || 'Open', item.href, mine)
    );
  }

  function queue(items) {
    const mine = items.filter(canDo);
    const waiting = items.filter((item) => !canDo(item));
    const root = el('section', { class: 'card flow-queue', 'aria-label': 'Work queue' });
    const list = el('div', { class: 'flow-list' });
    const controls = el('div', { class: 'flow-switch', role: 'group', 'aria-label': 'Show work' });
    const tabs = [mine, waiting].map((rows, index) =>
      el(
        'button',
        { type: 'button', onclick: () => draw(index) },
        `${index ? 'Waiting on' : 'My actions'} (${rows.length})`
      )
    );
    function draw(index) {
      const rows = index ? waiting : mine;
      tabs.forEach((button, i) => button.setAttribute('aria-pressed', String(index === i)));
      const visible = el(
        'ul',
        { class: 'feed' },
        rows.slice(0, 4).map((item) => queueRow(item, !index))
      );
      list.replaceChildren(visible);
      if (rows.length > 4) {
        const more = el(
          'details',
          null,
          el('summary', null, `Show ${rows.length - 4} more`),
          el(
            'ul',
            { class: 'feed' },
            rows.slice(4).map((item) => queueRow(item, !index))
          )
        );
        list.append(more);
      }
      if (!rows.length) list.append(hint(index ? 'No pending handoffs.' : 'You are up to date.'));
    }
    controls.append(...tabs);
    root.append(
      el('div', { class: 'hd' },
        el('h2', null, user.role === user.name ? 'Work queue' : user.name,
          el('span', {class: 'flow-role'}, ` · ${user.role}`)), controls),
      list
    );
    draw(!mine.length && waiting.length ? 1 : 0);
    return root;
  }

  function dashboard() {
    const items = live.flatMap((order) => {
      const actions = actionsFor(order);
      if (!order.acceptedBy && !order.delivered && can('createOrder')) {
        actions.unshift({
          order,
          role: 'Order desk',
          permission: 'createOrder',
          tab: 'overview',
          title: 'Accept the customer order',
          detail: `PO ${order.customerPO} · Confirm who is responsible for the order.`,
          href: link(order, 'overview'),
        });
      }
      return actions;
    });
    for (const task of openTasks) {
      const mine = task.assigneeId === user.id;
      const blocked = task.status === 'Blocked';
      if (!mine && !blocked && !overdue(task)) continue;
      const order = live.find((row) => row.id === task.orderId);
      const hold = taskBlocker(task, state.tasks);
      const predecessor = (task.preds || [])
        .map((id) => state.tasks.find((row) => row.id === id))
        .find((row) => row && row.status !== 'Done');
      const owner = state.users.find((person) => person.id === (hold ? predecessor?.assigneeId : task.assigneeId));
      items.push({
        order,
        role: task.held ? 'Stores' : owner?.name || 'Task lead',
        mine: (!hold && mine) || (blocked && can('assignTasks')),
        title: blocked ? `Unblock: ${task.title}` : task.title,
        urgent: blocked || overdue(task),
        detail: [
          task.blocked?.reason || hold || task.status,
          task.due ? `Due ${date(task.due)}` : 'No due date',
        ].join(' · '),
        tab: 'tasks',
        href: mine ? taskUrl(task) : order ? `#/tasks?order=${order.id}` : '#/tasks',
      });
    }
    const low = reorder();
    if (can('stores') && low.length)
      items.push({
        role: 'Inventory',
        mine: true,
        urgent: true,
        title: 'Review reorder suggestions',
        detail: `${countText(low.length, 'item')} below minimum stock.`,
        button: 'Inventory',
        href: '#/inventory',
      });
    if (can('accounts')) {
      const approvals = claims().filter(
        (row) => row.status === 'Pending' && row.claimantId !== user.id && row.claimant !== user.name
      );
      if (approvals.length)
        items.push({
          role: 'Accounts',
          mine: true,
          title: 'Review staff claims',
          detail: `${countText(approvals.length, 'claim')} awaiting a separate reviewer.`,
          button: 'Payments',
          href: '#/payments',
        });
    }
    const atRisk = live.filter((order) => order.atRisk);
    for (const order of atRisk) {
      if (can('createOrder'))
        items.push({
          order,
          role: 'Management',
          mine: true,
          urgent: true,
          title: 'Review delivery risk',
          detail: `Forecast ${date(order.forecastDate)} · committed ${date(order.committedDate)}.`,
          href: link(order, 'overview'),
          tab: 'overview',
        });
    }
    items.sort((a, b) => Number(!!b.urgent) - Number(!!a.urgent));
    const personal = openTasks.filter((row) => row.assigneeId === user.id);
    const unassigned = openTasks.filter((row) => !row.assigneeId);
    const blocked = openTasks.filter((row) => row.status === 'Blocked');
    const work = live
      .map((order) => ({ order, jobs: state.wtasks.filter((task) => task.orderId === order.id) }))
      .filter((entry) => entry.jobs.length);
    const rows = live.map((order) => {
      const next = actionsFor(order)[0];
      return el(
        'li',
        { class: 'flow-item' },
        el(
          'div',
          { class: 'grow' },
          el('div', { class: 'row wrap' }, el('b', null, `${order.id} · ${order.customer}`), badge(order.status)),
          hint(`${next?.role || ''} · ${next?.title || 'Review order'}`),
          hint(`${order.delivered ? 'Delivered' : 'Forecast'} ${date(order.delivered || order.forecastDate)}${order.atRisk ? ' · At risk' : ''}`)
        ),
        cta('Track', trackLink(order))
      );
    });
    const statuses = ['Not started', 'In progress', 'Blocked', 'In review', 'Done'].map((label, i) => ({
      label,
      value: tasks.filter((task) => task.status === label).length,
      cls: ['c-nots', 'c-prog', 'c-block', 'c-rev', 'c-done'][i],
    }));
    const report = can('accounts')
      ? card(
          'Team workload',
          el(
            'ul',
            { class: 'feed' },
            [...workload().values()]
              .filter((record) => record.open || record.done)
              .map((record) =>
                el(
                  'li',
                  { class: 'flow-team' },
                  el('div', { class: 'grow' }, el('b', null, record.user.name), hint(record.user.role)),
                  el(
                    'div',
                    { class: 'right' },
                    `${record.open} open · ${record.done} done`,
                    hint(`${record.blocked} blocked · ${record.overdue} overdue`)
                  )
                )
              ),
            tasks.some((task) => task.assigneeId) ? null : hint('No assignments yet.')
          ),
          { actions: cta('Tasks', '#/tasks') }
        )
      : null;
    return el(
      'div',
      { class: 'col flow-home' },
      queue(items),
      el(
        'div',
        { class: 'grid g4' },
        kpi({ label: 'Open orders', value: live.length, href: '#/orders', sub: `${atRisk.length} at risk` }),
        kpi({ label: 'My open tasks', value: personal.length, href: '#/tasks?owner=me' }),
        can('assignTasks')
          ? kpi({
              label: 'Unassigned tasks',
              value: unassigned.length,
              href: '#/tasks?owner=none',
              cls: unassigned.length ? 'warn' : '',
            })
          : kpi({
              label: 'Waiting for parts',
              value: personal.filter((task) => task.held).length,
              href: '#/tasks',
            }),
        kpi({
          label: can('assignTasks') ? 'Overdue / blocked' : 'My overdue / blocked',
          value: `${openTasks.filter(overdue).length} / ${blocked.length}`,
          href: '#/tasks',
          cls: blocked.length ? 'bad' : '',
        })
      ),
      el(
        'div',
        { class: 'grid g-main' },
        el(
          'div',
          { class: 'col' },
          card('Live orders', rows.length ? el('ul', { class: 'feed' }, rows) : hint('No open orders.'), {
            actions: can('createOrder')
              ? el('button', { class: 'btn sm flow-primary', onclick: openOrder }, '+ New order')
              : cta('Orders', '#/orders'),
          }),
          summary(),
          alerts()
        ),
        el(
          'div',
          { class: 'col' },
          card(
            can('assignTasks') ? 'Production tasks' : 'My tasks',
            tasks.length ? taskChart(statuses) : hint('No active tasks.')
          ),
          report,
          work.length
            ? card(
                'Worker progress',
                el(
                  'ul',
                  { class: 'feed' },
                  work.map(({ order, jobs }) => {
                    const done = jobs.filter((task) => task.status === 'Done').length;
                    return el(
                      'li',
                      null,
                      el('a', { class: 'grow', href: link(order, 'workers') }, order.id),
                      `${done} of ${jobs.length} done`
                    );
                  })
                )
              )
            : null,
          card('Previous projects', cta('Open project history', '#/history'))
        )
      )
    );
  }
  return { dashboard, handoffCard, tracking, summary };
}
