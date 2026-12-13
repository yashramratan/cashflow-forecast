import {
  centsToInput,
  escapeHtml,
  eurosToCents,
  formatEur,
  formatFullDate,
  formatMonthOption,
  formatShortDate,
  formatSignedEur,
  formatTimestamp,
  frequencyLabel,
  todayPlainDate
} from './format.js';
import { renderCashflowChart } from './chart.js';
import {
  ensureTemporal,
  initDialogLightDismissFallback,
  initFormValidationAccessibility
} from './ui-enhancements.js';

const state = {
  authenticated: false,
  needsSetup: false,
  username: null,
  view: 'dashboard',
  horizon: 30,
  showSettled: true,
  search: '',
  typeFilter: 'all',
  monthFilter: 'all',
  itemsFilter: 'all',
  itemsSearch: '',
  iousFilter: 'active',
  iousSearch: '',
  dashboard: null,
  items: [],
  ious: [],
  iouGroups: []
};

let pendingConfirmResolve = null;

function showAuthScreen({ needsSetup }) {
  state.authenticated = false;
  state.needsSetup = Boolean(needsSetup);
  state.username = null;

  document.getElementById('app-shell').hidden = true;
  const authScreen = document.getElementById('auth-screen');
  authScreen.hidden = false;

  const title = document.getElementById('auth-title');
  const subtitle = document.getElementById('auth-subtitle');
  const confirmField = document.getElementById('auth-confirm-field');
  const confirmInput = document.getElementById('auth-password-confirm');
  const passwordInput = document.getElementById('auth-password');
  const submitBtn = document.getElementById('auth-submit-btn');
  const errEl = document.getElementById('auth-error');

  errEl.hidden = true;
  errEl.textContent = '';
  document.getElementById('auth-form').reset();
  document.getElementById('auth-remember').checked = true;
  passwordInput.type = 'password';
  const toggleBtn = document.getElementById('btn-toggle-password');
  toggleBtn.textContent = 'Show';
  toggleBtn.setAttribute('aria-pressed', 'false');

  if (state.needsSetup) {
    title.textContent = 'Create Owner Account';
    subtitle.textContent = 'Set up your personal login to protect your EuroFlow cashflow data.';
    confirmField.hidden = false;
    confirmInput.required = true;
    passwordInput.setAttribute('autocomplete', 'new-password');
    submitBtn.textContent = 'Create Account & Sign In';
  } else {
    title.textContent = 'Sign in to EuroFlow';
    subtitle.textContent = 'Personal finance & EUR cashflow forecasting';
    confirmField.hidden = true;
    confirmInput.required = false;
    passwordInput.setAttribute('autocomplete', 'current-password');
    submitBtn.textContent = 'Sign In';
  }

  document.getElementById('auth-username').focus();
}

function showAppShell(username) {
  state.authenticated = true;
  state.needsSetup = false;
  state.username = username || null;
  document.getElementById('auth-screen').hidden = true;
  document.getElementById('app-shell').hidden = false;
  const accountLabel = document.getElementById('settings-account-label');
  if (accountLabel) {
    accountLabel.textContent = username ? `Signed in as ${username}` : 'Signed in';
  }
}

async function api(path, options = {}) {
  const res = await fetch(path, {
    headers: { 'Content-Type': 'application/json', ...(options.headers || {}) },
    ...options
  });
  const text = await res.text();
  let data = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = null;
  }
  if (!res.ok) {
    if (res.status === 401 && !path.startsWith('/api/auth/')) {
      showAuthScreen({ needsSetup: Boolean(data?.needs_setup) });
    }
    throw new Error(data?.error || `Request failed (${res.status})`);
  }
  return data;
}

function showToast(message, isError = false) {
  const region = document.getElementById('toast-region');
  const el = document.createElement('div');
  el.className = `toast${isError ? ' is-error' : ''}`;
  el.textContent = message;
  region.appendChild(el);
  setTimeout(() => {
    el.remove();
  }, 3600);
}

function openDialog(id) {
  const dialog = document.getElementById(id);
  dialog.returnValue = '';
  dialog.showModal();
  const focusTarget = dialog.querySelector('[autofocus]');
  if (focusTarget) focusTarget.focus();
}

function closeDialog(id) {
  const dialog = document.getElementById(id);
  if (dialog.open) {
    dialog.close();
  }
}

function confirmAction(title, message, confirmLabel = 'Confirm') {
  return new Promise((resolve) => {
    const dialog = document.getElementById('dialog-confirm');
    document.getElementById('dialog-confirm-title').textContent = title;
    document.getElementById('dialog-confirm-message').textContent = message;
    document.getElementById('dialog-confirm-btn').textContent = confirmLabel;
    pendingConfirmResolve = resolve;
    dialog.returnValue = '';
    dialog.showModal();
    dialog.querySelector('[autofocus]')?.focus();
  });
}

async function refreshAll() {
  const today = todayPlainDate();
  const [dashboard, itemsData, iousData] = await Promise.all([
    api(`/api/dashboard?horizon=${state.horizon}&today=${today}`),
    api(`/api/items?today=${today}`),
    api('/api/ious')
  ]);

  state.dashboard = dashboard;
  state.items = itemsData.items || [];
  state.ious = iousData.ious || [];
  state.iouGroups = iousData.grouped || [];

  renderDashboard();
  renderItemsView();
  renderIousView();
  renderSettingsView();
}

function switchView(viewName) {
  state.view = viewName;
  for (const tab of document.querySelectorAll('.nav-tab')) {
    const active = tab.dataset.view === viewName;
    tab.classList.toggle('is-active', active);
    if (active) tab.setAttribute('aria-current', 'page');
    else tab.removeAttribute('aria-current');
  }

  for (const panel of document.querySelectorAll('.view-panel')) {
    panel.hidden = panel.id !== `view-${viewName}`;
  }
}

function renderDashboard() {
  const data = state.dashboard;
  if (!data) return;
  const { kpis, alerts, timeline, daily_series: dailySeries, settings } = data;

  // KPI 1: Current Balance
  const balEl = document.getElementById('kpi-current-balance');
  balEl.textContent = formatEur(kpis.current_balance_cents);
  balEl.className = `kpi-value ${kpis.current_balance_cents < 0 ? 'text-danger' : ''}`;
  document.getElementById('kpi-balance-updated').textContent =
    `Updated ${formatTimestamp(kpis.balance_updated_at)}`;

  // KPI 2: Upcoming Bills this month
  document.getElementById('kpi-upcoming-bills').textContent = formatEur(kpis.upcoming_bills_month_cents);
  document.getElementById('kpi-upcoming-count').textContent =
    `${kpis.upcoming_bills_month_count} remaining this month`;

  // KPI 3: Projected Month-End & Safe to Spend
  const projCard = document.getElementById('kpi-projected-card');
  const projEl = document.getElementById('kpi-projected-balance');
  const projBad = kpis.projected_month_end_cents < 0 || kpis.projected_month_end_cents < kpis.safety_threshold_cents;
  projCard.classList.toggle('is-danger', projBad);
  projEl.textContent = formatEur(kpis.projected_month_end_cents);
  projEl.className = `kpi-value ${projBad ? 'text-danger' : 'text-income'}`;

  const safeSpendEl = document.getElementById('kpi-safe-spend');
  safeSpendEl.textContent = `Safe to spend: ${formatEur(kpis.safe_to_spend_cents)}`;
  safeSpendEl.className = `kpi-meta ${kpis.safe_to_spend_cents < 0 ? 'text-danger' : ''}`;

  // KPI 4: Total Owed to Me
  document.getElementById('kpi-total-owed').textContent = formatEur(kpis.total_owed_cents);
  document.getElementById('kpi-owed-people').textContent =
    `${kpis.owed_people_count} ${kpis.owed_people_count === 1 ? 'person' : 'people'} · ${kpis.active_iou_count} open`;

  // Alert Banner
  const alertEl = document.getElementById('forecast-alert');
  const alertText = document.getElementById('forecast-alert-text');
  if (alerts.first_negative_date) {
    alertEl.hidden = false;
    alertText.textContent = `Projected balance drops below €0.00 on ${formatFullDate(alerts.first_negative_date)} (lowest: ${formatEur(alerts.lowest_balance_cents)} on ${formatShortDate(alerts.lowest_balance_date)}).`;
  } else if (alerts.first_below_threshold_date) {
    alertEl.hidden = false;
    alertText.textContent = `Projected balance drops below your ${formatEur(kpis.safety_threshold_cents)} safety threshold on ${formatFullDate(alerts.first_below_threshold_date)} (lowest: ${formatEur(alerts.lowest_balance_cents)}).`;
  } else {
    alertEl.hidden = true;
  }

  // Horizon Buttons & Toggles
  for (const btn of document.querySelectorAll('[data-horizon]')) {
    btn.classList.toggle('is-active', Number(btn.dataset.horizon) === state.horizon);
  }
  document.getElementById('toggle-include-ious').checked = Boolean(settings.include_ious_in_forecast);
  document.getElementById('toggle-show-settled').checked = state.showSettled;

  // Populate Month dropdown dynamically from timeline
  const monthSelect = document.getElementById('filter-month');
  const months = Array.from(new Set(timeline.map((ev) => ev.month))).sort();
  const prevMonth = state.monthFilter;
  monthSelect.innerHTML = '<option value="all">All Months</option>' +
    months.map((m) => `<option value="${escapeHtml(m)}">${escapeHtml(formatMonthOption(m))}</option>`).join('');
  if (prevMonth !== 'all' && months.includes(prevMonth)) {
    monthSelect.value = prevMonth;
  } else {
    state.monthFilter = 'all';
    monthSelect.value = 'all';
  }

  // Chart
  document.getElementById('chart-subtitle').textContent =
    `Next ${state.horizon} days (${formatShortDate(data.today)} – ${formatShortDate(data.horizon_end)})`;
  renderCashflowChart(
    document.getElementById('cashflow-chart'),
    dailySeries,
    kpis.safety_threshold_cents
  );

  // Filter Timeline rows (filters affect visibility; projected balance stays accurate)
  const search = state.search.trim().toLowerCase();
  const filtered = timeline.filter((ev) => {
    if (!state.showSettled && (ev.status === 'settled' || ev.status === 'paused')) return false;
    if (state.monthFilter !== 'all' && ev.month !== state.monthFilter) return false;
    if (state.typeFilter === 'bills' && ev.kind !== 'expense') return false;
    if (state.typeFilter === 'once' && ev.source_type !== 'once') return false;
    if (state.typeFilter === 'income' && ev.kind !== 'income') return false;
    if (state.typeFilter === 'ious' && ev.kind !== 'iou') return false;
    if (search) {
      const hay = `${ev.name} ${ev.category} ${ev.notes}`.toLowerCase();
      if (!hay.includes(search)) return false;
    }
    return true;
  });

  const tbody = document.getElementById('timeline-tbody');
  const emptyEl = document.getElementById('timeline-empty');

  if (filtered.length === 0) {
    tbody.innerHTML = '';
    emptyEl.hidden = false;
    return;
  }
  emptyEl.hidden = true;

  tbody.innerHTML = filtered.map((ev) => {
    const isDanger = ev.is_below_threshold && ev.status === 'pending';
    const isSettled = ev.status === 'settled' || ev.status === 'paused';
    const rowClasses = [
      isDanger ? 'is-danger-row' : '',
      isSettled ? 'is-settled-row' : ''
    ].filter(Boolean).join(' ');

    const typeBadge = ev.kind === 'income'
      ? '<span class="badge badge-income">Income</span>'
      : ev.kind === 'iou'
        ? '<span class="badge badge-iou">IOU Payback</span>'
        : '<span class="badge badge-expense">Expense</span>';

    const freqText = ev.kind === 'iou'
      ? (ev.iou_timing === 'overdue' ? 'Overdue' : ev.iou_timing === 'undated' ? 'No date set' : 'Expected')
      : frequencyLabel(ev.frequency);

    const installmentBadge = ev.installment
      ? `<span class="badge badge-progress">${ev.installment.index}/${ev.installment.total} · ${ev.installment.paid_count}/${ev.installment.total} paid</span>`
      : '';

    const statusBadge = ev.status === 'settled'
      ? '<span class="badge badge-settled">Paid / Settled</span>'
      : ev.status === 'paused'
        ? '<span class="badge badge-settled">Paused</span>'
        : '';

    const overrideBadge = ev.has_override
      ? '<span class="badge badge-progress">Edited</span>'
      : '';

    const amountClass = ev.kind === 'expense' ? 'text-expense' : 'text-income';
    const balClass = ev.is_negative
      ? 'text-danger'
      : ev.is_below_threshold
        ? 'text-danger'
        : '';

    const alertChip = ev.is_negative
      ? ' <span class="badge badge-danger">Below €0</span>'
      : ev.is_below_threshold && ev.status === 'pending'
        ? ' <span class="badge badge-danger">Low</span>'
        : '';

    let actionButtons = '';
    if (ev.kind === 'iou') {
      actionButtons = `
        <button type="button" class="btn btn-success btn-xs" data-action="iou-pay" data-iou-id="${ev.iou_id}">Record Pay</button>
      `;
    } else {
      const toggleLabel = ev.status === 'settled' ? 'Undo Paid' : 'Mark Paid';
      const toggleClass = ev.status === 'settled' ? 'btn-ghost' : 'btn-success';
      const nextStatus = ev.status === 'settled' ? 'pending' : 'settled';
      actionButtons = `
        <button type="button" class="btn ${toggleClass} btn-xs"
          data-action="toggle-occ"
          data-item-id="${ev.item_id}"
          data-occ-index="${ev.occurrence_index}"
          data-next-status="${nextStatus}">${toggleLabel}</button>
        <button type="button" class="btn btn-secondary btn-xs"
          data-action="edit-occ"
          data-item-id="${ev.item_id}"
          data-occ-index="${ev.occurrence_index}">Edit</button>
      `;
    }

    return `
      <tr class="${rowClasses}">
        <td data-label="Date">${escapeHtml(formatShortDate(ev.date))}</td>
        <td data-label="Item">
          <div class="item-cell-title">${escapeHtml(ev.name)}</div>
          <div class="item-cell-meta">
            <span>${escapeHtml(ev.category)}</span>
            ${installmentBadge}
            ${statusBadge}
            ${overrideBadge}
          </div>
        </td>
        <td data-label="Type">${typeBadge} <span class="text-muted">${escapeHtml(freqText)}</span></td>
        <td data-label="Amount" class="num-col ${amountClass}">${escapeHtml(formatSignedEur(ev.signed_cents))}</td>
        <td data-label="Projected Balance" class="num-col ${balClass}">
          <strong>${escapeHtml(formatEur(ev.projected_balance_cents))}</strong>${alertChip}
        </td>
        <td data-label="Actions" class="actions-col">
          <div class="row-actions">${actionButtons}</div>
        </td>
      </tr>
    `;
  }).join('');
}

function renderItemsView() {
  const container = document.getElementById('items-list');
  const emptyEl = document.getElementById('items-empty');
  const q = state.itemsSearch.trim().toLowerCase();

  const filtered = state.items.filter((item) => {
    if (state.itemsFilter === 'expense' && item.type !== 'expense') return false;
    if (state.itemsFilter === 'income' && item.type !== 'income') return false;
    if (state.itemsFilter === 'paused' && !item.is_paused) return false;
    if (q) {
      const hay = `${item.name} ${item.category} ${item.notes}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });

  if (filtered.length === 0) {
    container.innerHTML = '';
    emptyEl.hidden = false;
    return;
  }
  emptyEl.hidden = true;

  container.innerHTML = filtered.map((item) => {
    const isIncome = item.type === 'income';
    const amountStr = formatSignedEur(isIncome ? item.amount_cents : -item.amount_cents);
    const amountCls = isIncome ? 'text-income' : 'text-expense';

    let durationText = 'Ongoing';
    if (item.frequency === 'once') {
      durationText = 'Single payment';
    } else if (item.end_mode === 'until_date' && item.end_date) {
      durationText = `Until ${formatFullDate(item.end_date)}`;
    } else if (item.end_mode === 'occurrences' && item.max_occurrences) {
      durationText = `${item.paid_count}/${item.max_occurrences} paid`;
    }

    const progressHtml = item.end_mode === 'occurrences' && item.max_occurrences
      ? `
        <div class="progress-wrap">
          <div class="progress-labels">
            <span>Installment Progress</span>
            <strong>${item.paid_count}/${item.max_occurrences} paid</strong>
          </div>
          <progress max="${item.max_occurrences}" value="${Math.min(item.paid_count, item.max_occurrences)}"></progress>
        </div>
      `
      : '';

    return `
      <article class="entity-card ${item.is_paused ? 'is-paused' : ''}">
        <div class="entity-card-top">
          <div>
            <h3 class="entity-title">${escapeHtml(item.name)}</h3>
            <span class="badge ${isIncome ? 'badge-income' : 'badge-expense'}">${isIncome ? 'Income' : 'Expense'}</span>
            ${item.is_paused ? '<span class="badge badge-settled">Paused</span>' : ''}
          </div>
          <div class="entity-amount ${amountCls}">${escapeHtml(amountStr)}</div>
        </div>

        <div class="entity-meta">
          <span>Category: ${escapeHtml(item.category)}</span>
          <span>· ${escapeHtml(frequencyLabel(item.frequency))}</span>
          <span>· ${escapeHtml(durationText)}</span>
        </div>

        <div class="entity-meta">
          <span>Start: ${escapeHtml(formatFullDate(item.start_date))}</span>
          <span>· Next due: ${escapeHtml(item.next_due_date ? formatFullDate(item.next_due_date) : 'None')}</span>
        </div>

        ${progressHtml}

        <div class="entity-actions">
          <button type="button" class="btn btn-secondary btn-xs" data-action="edit-item" data-id="${item.id}">Edit Series</button>
          <button type="button" class="btn btn-ghost btn-xs" data-action="pause-item" data-id="${item.id}">
            ${item.is_paused ? 'Resume' : 'Pause'}
          </button>
          <button type="button" class="btn btn-danger btn-xs" data-action="delete-item" data-id="${item.id}">Delete</button>
        </div>
      </article>
    `;
  }).join('');
}

function renderIousView() {
  const container = document.getElementById('ious-grouped-list');
  const emptyEl = document.getElementById('ious-empty');
  const q = state.iousSearch.trim().toLowerCase();

  const filteredGroups = state.iouGroups
    .map((group) => {
      const items = group.items.filter((iou) => {
        if (state.iousFilter === 'active' && iou.status === 'paid') return false;
        if (state.iousFilter === 'paid' && iou.status !== 'paid') return false;
        if (q) {
          const hay = `${iou.person_name} ${iou.description}`.toLowerCase();
          if (!hay.includes(q)) return false;
        }
        return true;
      });
      return { ...group, items };
    })
    .filter((group) => group.items.length > 0);

  if (filteredGroups.length === 0) {
    container.innerHTML = '';
    emptyEl.hidden = false;
    return;
  }
  emptyEl.hidden = true;

  container.innerHTML = filteredGroups.map((group) => {
    const rowsHtml = group.items.map((iou) => {
      const statusBadge = iou.status === 'paid'
        ? '<span class="badge badge-income">Paid</span>'
        : iou.status === 'partial'
          ? '<span class="badge badge-iou">Partially Paid</span>'
          : '<span class="badge badge-expense">Unpaid</span>';

      const paybackMeta = iou.expected_payback_date
        ? `Expected payback: ${formatFullDate(iou.expected_payback_date)}`
        : 'No payback date set';

      return `
        <div class="iou-row">
          <div class="iou-row-main">
            <div>
              <strong>${escapeHtml(iou.description || 'Loan / IOU')}</strong>
              ${statusBadge}
            </div>
            <div class="text-muted" style="font-size: 0.8rem;">
              Lent ${escapeHtml(formatFullDate(iou.date_lent))} · ${escapeHtml(paybackMeta)}
            </div>
          </div>

          <div class="iou-row-amounts">
            <div><strong>${escapeHtml(formatEur(iou.remaining_cents))}</strong> <span class="text-muted">left</span></div>
            <div class="text-muted" style="font-size: 0.78rem;">
              ${escapeHtml(formatEur(iou.paid_cents))} of ${escapeHtml(formatEur(iou.amount_cents))} paid
            </div>
          </div>

          <div class="row-actions">
            ${iou.status !== 'paid' ? `
              <button type="button" class="btn btn-success btn-xs" data-action="iou-pay" data-iou-id="${iou.id}">Record Payment</button>
            ` : ''}
            <button type="button" class="btn btn-secondary btn-xs" data-action="edit-iou" data-iou-id="${iou.id}">Edit</button>
            <button type="button" class="btn btn-danger btn-xs" data-action="delete-iou" data-iou-id="${iou.id}">Delete</button>
          </div>
        </div>
      `;
    }).join('');

    return `
      <article class="iou-group-card">
        <div class="iou-group-header">
          <div>
            <span class="iou-group-person">${escapeHtml(group.person_name)}</span>
            <span class="text-muted" style="font-size: 0.82rem; margin-left: 8px;">
              ${group.items.length} ${group.items.length === 1 ? 'entry' : 'entries'}
            </span>
          </div>
          <div class="iou-group-total">
            Owed: ${escapeHtml(formatEur(group.total_remaining_cents))}
          </div>
        </div>
        <div class="iou-list">${rowsHtml}</div>
      </article>
    `;
  }).join('');
}

function renderSettingsView() {
  const settings = state.dashboard?.settings;
  if (!settings) return;
  document.getElementById('setting-threshold').value = centsToInput(settings.safety_threshold_cents);
  document.getElementById('setting-horizon').value = String(settings.default_horizon_days || 30);
}

/* Modal Openers */
function openBalanceDialog() {
  const form = document.getElementById('balance-form');
  form.reset();
  const current = state.dashboard?.kpis?.current_balance_cents ?? 0;
  document.getElementById('balance-input').value = centsToInput(current);
  openDialog('dialog-balance');
}

function syncItemFormRecurrenceVisibility() {
  const freq = document.getElementById('item-frequency').value;
  const endMode = document.getElementById('item-end-mode').value;
  const isRecurring = freq !== 'once';

  document.getElementById('item-recurrence-options').hidden = !isRecurring;
  document.getElementById('field-end-date').hidden = !(isRecurring && endMode === 'until_date');
  document.getElementById('field-max-occurrences').hidden = !(isRecurring && endMode === 'occurrences');

  document.getElementById('item-end-date').required = isRecurring && endMode === 'until_date';
  document.getElementById('item-max-occurrences').required = isRecurring && endMode === 'occurrences';
}

function openItemDialog(item = null) {
  const form = document.getElementById('item-form');
  form.reset();

  document.getElementById('dialog-item-title').textContent = item ? 'Edit Recurring / One-time Item' : 'Add Payment or Income';
  document.getElementById('item-id').value = item ? String(item.id) : '';
  document.getElementById('item-type').value = item ? item.type : 'expense';
  document.getElementById('item-amount').value = item ? centsToInput(item.amount_cents) : '';
  document.getElementById('item-name').value = item ? item.name : '';
  document.getElementById('item-category').value = item ? item.category : '';
  document.getElementById('item-start-date').value = item ? item.start_date : todayPlainDate();
  document.getElementById('item-frequency').value = item ? item.frequency : 'monthly';
  document.getElementById('item-end-mode').value = item ? item.end_mode : 'indefinite';
  document.getElementById('item-end-date').value = item?.end_date || '';
  document.getElementById('item-max-occurrences').value = item?.max_occurrences ? String(item.max_occurrences) : '';
  document.getElementById('item-notes').value = item?.notes || '';
  document.getElementById('field-mark-past-settled').hidden = Boolean(item);
  document.getElementById('item-mark-past-settled').checked = false;

  syncItemFormRecurrenceVisibility();
  openDialog('dialog-item');
}

function openOccurrenceDialog(itemId, occIndex) {
  const ev = state.dashboard?.timeline?.find(
    (row) => row.item_id === itemId && row.occurrence_index === occIndex
  );
  if (!ev) return;

  const form = document.getElementById('occurrence-form');
  form.reset();
  document.getElementById('occ-item-id').value = String(itemId);
  document.getElementById('occ-index').value = String(occIndex);
  document.getElementById('occ-context').textContent =
    `Scheduled: ${formatFullDate(ev.scheduled_date)} (${frequencyLabel(ev.frequency)} series)`;
  document.getElementById('occ-name').value = ev.name;
  document.getElementById('occ-date').value = ev.date;
  document.getElementById('occ-amount').value = centsToInput(ev.amount_cents);
  document.getElementById('btn-occ-pause').textContent =
    ev.status === 'paused' ? 'Resume This Occurrence' : 'Pause This Occurrence';
  document.getElementById('btn-occ-pause').dataset.targetStatus =
    ev.status === 'paused' ? 'pending' : 'paused';

  openDialog('dialog-occurrence');
}

function openIouDialog(iou = null) {
  const form = document.getElementById('iou-form');
  form.reset();
  document.getElementById('dialog-iou-title').textContent = iou ? 'Edit IOU' : 'Add Money Owed to Me';
  document.getElementById('iou-id').value = iou ? String(iou.id) : '';
  document.getElementById('iou-person').value = iou ? iou.person_name : '';
  document.getElementById('iou-amount').value = iou ? centsToInput(iou.amount_cents) : '';
  document.getElementById('iou-paid').value = iou ? centsToInput(iou.paid_cents) : '0.00';
  document.getElementById('iou-description').value = iou ? iou.description : '';
  document.getElementById('iou-date-lent').value = iou ? iou.date_lent : todayPlainDate();
  document.getElementById('iou-payback-date').value = iou?.expected_payback_date || '';
  openDialog('dialog-iou');
}

function openIouPaymentDialog(iouId) {
  const iou = state.ious.find((x) => x.id === iouId);
  if (!iou) return;
  const remaining = Math.max(0, iou.amount_cents - iou.paid_cents);
  const form = document.getElementById('iou-payment-form');
  form.reset();
  document.getElementById('iou-pay-id').value = String(iou.id);
  document.getElementById('iou-pay-summary').textContent =
    `${iou.person_name} owes ${formatEur(remaining)} remaining (of ${formatEur(iou.amount_cents)}).`;
  document.getElementById('iou-pay-amount').value = centsToInput(remaining);
  openDialog('dialog-iou-payment');
}

/* Event Binding */
function bindEvents() {
  // Dialog close buttons + reset returnValue on close
  document.addEventListener('click', (e) => {
    const closeBtn = e.target.closest('[data-close-dialog]');
    if (closeBtn) {
      closeDialog(closeBtn.dataset.closeDialog);
    }
  });

  for (const dialog of document.querySelectorAll('dialog')) {
    dialog.addEventListener('close', () => {
      if (dialog.id === 'dialog-confirm' && pendingConfirmResolve) {
        const confirmed = dialog.returnValue === 'confirm';
        const resolve = pendingConfirmResolve;
        pendingConfirmResolve = null;
        resolve(confirmed);
      }
      dialog.returnValue = '';
    });
  }

  // Navigation tabs
  for (const tab of document.querySelectorAll('.nav-tab')) {
    tab.addEventListener('click', () => switchView(tab.dataset.view));
  }
  document.getElementById('btn-kpi-ious').addEventListener('click', () => switchView('ious'));

  // Quick balance triggers
  document.getElementById('btn-quick-balance').addEventListener('click', openBalanceDialog);
  document.getElementById('btn-kpi-balance').addEventListener('click', openBalanceDialog);

  // Add item triggers
  document.getElementById('btn-add-item-top').addEventListener('click', () => openItemDialog(null));
  document.getElementById('btn-add-item-timeline').addEventListener('click', () => openItemDialog(null));
  document.getElementById('btn-add-item-view').addEventListener('click', () => openItemDialog(null));

  // Add IOU trigger
  document.getElementById('btn-add-iou').addEventListener('click', () => openIouDialog(null));

  // Horizon selector
  for (const btn of document.querySelectorAll('[data-horizon]')) {
    btn.addEventListener('click', async () => {
      state.horizon = Number(btn.dataset.horizon);
      await refreshAll();
    });
  }

  // Include IOUs toggle
  document.getElementById('toggle-include-ious').addEventListener('change', async (e) => {
    try {
      await api('/api/settings', {
        method: 'PATCH',
        body: JSON.stringify({ include_ious_in_forecast: e.target.checked })
      });
      await refreshAll();
      showToast(e.target.checked
        ? 'Unpaid IOUs included in cashflow forecast'
        : 'IOUs excluded from cashflow forecast');
    } catch (err) {
      showToast(err.message, true);
    }
  });

  // Show settled toggle
  document.getElementById('toggle-show-settled').addEventListener('change', (e) => {
    state.showSettled = e.target.checked;
    renderDashboard();
  });

  // Dashboard filters
  document.getElementById('timeline-search').addEventListener('input', (e) => {
    state.search = e.target.value;
    renderDashboard();
  });
  for (const btn of document.querySelectorAll('[data-type]')) {
    btn.addEventListener('click', () => {
      state.typeFilter = btn.dataset.type;
      for (const b of document.querySelectorAll('[data-type]')) {
        b.classList.toggle('is-active', b === btn);
      }
      renderDashboard();
    });
  }
  document.getElementById('filter-month').addEventListener('change', (e) => {
    state.monthFilter = e.target.value;
    renderDashboard();
  });

  // Items view filters
  for (const btn of document.querySelectorAll('[data-items-filter]')) {
    btn.addEventListener('click', () => {
      state.itemsFilter = btn.dataset.itemsFilter;
      for (const b of document.querySelectorAll('[data-items-filter]')) {
        b.classList.toggle('is-active', b === btn);
      }
      renderItemsView();
    });
  }
  document.getElementById('items-search').addEventListener('input', (e) => {
    state.itemsSearch = e.target.value;
    renderItemsView();
  });

  // IOUs view filters
  for (const btn of document.querySelectorAll('[data-ious-filter]')) {
    btn.addEventListener('click', () => {
      state.iousFilter = btn.dataset.iousFilter;
      for (const b of document.querySelectorAll('[data-ious-filter]')) {
        b.classList.toggle('is-active', b === btn);
      }
      renderIousView();
    });
  }
  document.getElementById('ious-search').addEventListener('input', (e) => {
    state.iousSearch = e.target.value;
    renderIousView();
  });

  // Item form conditional recurrence fields
  document.getElementById('item-frequency').addEventListener('change', syncItemFormRecurrenceVisibility);
  document.getElementById('item-end-mode').addEventListener('change', syncItemFormRecurrenceVisibility);

  // Submit Balance Form
  document.getElementById('balance-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!e.target.reportValidity()) return;
    const cents = eurosToCents(document.getElementById('balance-input').value);
    if (cents === null) return;
    try {
      await api('/api/settings/balance', {
        method: 'PUT',
        body: JSON.stringify({ balance_cents: cents })
      });
      closeDialog('dialog-balance');
      await refreshAll();
      showToast(`Live balance updated to ${formatEur(cents)}`);
    } catch (err) {
      showToast(err.message, true);
    }
  });

  // Submit Add/Edit Item Form
  document.getElementById('item-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!e.target.reportValidity()) return;
    const id = document.getElementById('item-id').value;
    const amountCents = eurosToCents(document.getElementById('item-amount').value);
    const freq = document.getElementById('item-frequency').value;
    const endMode = freq === 'once' ? 'indefinite' : document.getElementById('item-end-mode').value;
    const maxOccVal = document.getElementById('item-max-occurrences').value;

    const payload = {
      type: document.getElementById('item-type').value,
      name: document.getElementById('item-name').value.trim(),
      amount_cents: amountCents,
      category: document.getElementById('item-category').value.trim() || 'General',
      start_date: document.getElementById('item-start-date').value,
      frequency: freq,
      end_mode: endMode,
      end_date: endMode === 'until_date' ? document.getElementById('item-end-date').value : null,
      max_occurrences: endMode === 'occurrences' ? Number(maxOccVal) : null,
      notes: document.getElementById('item-notes').value.trim(),
      mark_past_settled: !id && document.getElementById('item-mark-past-settled').checked,
      today: todayPlainDate()
    };

    try {
      if (id) {
        await api(`/api/items/${id}`, { method: 'PUT', body: JSON.stringify(payload) });
        showToast('Series updated');
      } else {
        await api('/api/items', { method: 'POST', body: JSON.stringify(payload) });
        showToast('Item added to forecast');
      }
      closeDialog('dialog-item');
      await refreshAll();
    } catch (err) {
      showToast(err.message, true);
    }
  });

  // Submit Single Occurrence Form
  document.getElementById('occurrence-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!e.target.reportValidity()) return;
    const itemId = Number(document.getElementById('occ-item-id').value);
    const occIndex = Number(document.getElementById('occ-index').value);
    const amountCents = eurosToCents(document.getElementById('occ-amount').value);
    try {
      await api(`/api/items/${itemId}/occurrences/${occIndex}`, {
        method: 'PUT',
        body: JSON.stringify({
          override_name: document.getElementById('occ-name').value.trim(),
          override_date: document.getElementById('occ-date').value,
          override_amount_cents: amountCents
        })
      });
      closeDialog('dialog-occurrence');
      await refreshAll();
      showToast('Occurrence updated');
    } catch (err) {
      showToast(err.message, true);
    }
  });

  document.getElementById('btn-occ-pause').addEventListener('click', async (e) => {
    const itemId = Number(document.getElementById('occ-item-id').value);
    const occIndex = Number(document.getElementById('occ-index').value);
    const targetStatus = e.currentTarget.dataset.targetStatus || 'paused';
    try {
      await api(`/api/items/${itemId}/occurrences/${occIndex}`, {
        method: 'PUT',
        body: JSON.stringify({ status: targetStatus })
      });
      closeDialog('dialog-occurrence');
      await refreshAll();
      showToast(targetStatus === 'paused' ? 'Occurrence paused' : 'Occurrence resumed');
    } catch (err) {
      showToast(err.message, true);
    }
  });

  document.getElementById('btn-occ-delete').addEventListener('click', async () => {
    const itemId = Number(document.getElementById('occ-item-id').value);
    const occIndex = Number(document.getElementById('occ-index').value);
    closeDialog('dialog-occurrence');
    const ok = await confirmAction(
      'Delete Occurrence',
      'Remove only this single occurrence from the timeline? Other occurrences in the series stay intact.',
      'Delete Occurrence'
    );
    if (!ok) return;
    try {
      await api(`/api/items/${itemId}/occurrences/${occIndex}`, {
        method: 'PUT',
        body: JSON.stringify({ status: 'deleted' })
      });
      await refreshAll();
      showToast('Single occurrence deleted');
    } catch (err) {
      showToast(err.message, true);
    }
  });

  document.getElementById('btn-occ-edit-series').addEventListener('click', () => {
    const itemId = Number(document.getElementById('occ-item-id').value);
    const item = state.items.find((x) => x.id === itemId);
    closeDialog('dialog-occurrence');
    if (item) openItemDialog(item);
  });

  // Submit IOU Form
  document.getElementById('iou-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!e.target.reportValidity()) return;
    const id = document.getElementById('iou-id').value;
    const amountCents = eurosToCents(document.getElementById('iou-amount').value);
    const paidCents = eurosToCents(document.getElementById('iou-paid').value || '0') ?? 0;

    const payload = {
      person_name: document.getElementById('iou-person').value.trim(),
      amount_cents: amountCents,
      paid_cents: paidCents,
      description: document.getElementById('iou-description').value.trim(),
      date_lent: document.getElementById('iou-date-lent').value,
      expected_payback_date: document.getElementById('iou-payback-date').value || null
    };

    try {
      if (id) {
        await api(`/api/ious/${id}`, { method: 'PUT', body: JSON.stringify(payload) });
        showToast('IOU updated');
      } else {
        await api('/api/ious', { method: 'POST', body: JSON.stringify(payload) });
        showToast('IOU added');
      }
      closeDialog('dialog-iou');
      await refreshAll();
    } catch (err) {
      showToast(err.message, true);
    }
  });

  // Submit IOU Payment Form
  document.getElementById('iou-payment-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!e.target.reportValidity()) return;
    const iouId = Number(document.getElementById('iou-pay-id').value);
    const addCents = eurosToCents(document.getElementById('iou-pay-amount').value);
    try {
      await api(`/api/ious/${iouId}/payment`, {
        method: 'POST',
        body: JSON.stringify({ add_paid_cents: addCents })
      });
      closeDialog('dialog-iou-payment');
      await refreshAll();
      showToast('Repayment recorded');
    } catch (err) {
      showToast(err.message, true);
    }
  });

  document.getElementById('btn-iou-mark-full').addEventListener('click', async () => {
    const iouId = Number(document.getElementById('iou-pay-id').value);
    try {
      await api(`/api/ious/${iouId}/payment`, {
        method: 'POST',
        body: JSON.stringify({ mark_paid: true })
      });
      closeDialog('dialog-iou-payment');
      await refreshAll();
      showToast('IOU marked fully paid');
    } catch (err) {
      showToast(err.message, true);
    }
  });

  // Delegated row/card actions
  document.getElementById('main-content').addEventListener('click', async (e) => {
    const btn = e.target.closest('[data-action]');
    if (!btn) return;
    const action = btn.dataset.action;

    if (action === 'toggle-occ') {
      const itemId = Number(btn.dataset.itemId);
      const occIndex = Number(btn.dataset.occIndex);
      const nextStatus = btn.dataset.nextStatus;
      try {
        await api(`/api/items/${itemId}/occurrences/${occIndex}`, {
          method: 'PUT',
          body: JSON.stringify({ status: nextStatus })
        });
        await refreshAll();
        showToast(nextStatus === 'settled' ? 'Marked Paid / Settled' : 'Reverted to pending');
      } catch (err) {
        showToast(err.message, true);
      }
    } else if (action === 'edit-occ') {
      openOccurrenceDialog(Number(btn.dataset.itemId), Number(btn.dataset.occIndex));
    } else if (action === 'edit-item') {
      const item = state.items.find((x) => x.id === Number(btn.dataset.id));
      if (item) openItemDialog(item);
    } else if (action === 'pause-item') {
      const item = state.items.find((x) => x.id === Number(btn.dataset.id));
      if (!item) return;
      try {
        await api(`/api/items/${item.id}/pause`, {
          method: 'PATCH',
          body: JSON.stringify({ is_paused: !item.is_paused })
        });
        await refreshAll();
        showToast(item.is_paused ? 'Series resumed' : 'Series paused');
      } catch (err) {
        showToast(err.message, true);
      }
    } else if (action === 'delete-item') {
      const id = Number(btn.dataset.id);
      const ok = await confirmAction(
        'Delete Series',
        'Delete this entire recurring or one-time item and all its occurrences?',
        'Delete Series'
      );
      if (!ok) return;
      try {
        await api(`/api/items/${id}`, { method: 'DELETE' });
        await refreshAll();
        showToast('Series deleted');
      } catch (err) {
        showToast(err.message, true);
      }
    } else if (action === 'iou-pay') {
      openIouPaymentDialog(Number(btn.dataset.iouId));
    } else if (action === 'edit-iou') {
      const iou = state.ious.find((x) => x.id === Number(btn.dataset.iouId));
      if (iou) openIouDialog(iou);
    } else if (action === 'delete-iou') {
      const id = Number(btn.dataset.iouId);
      const ok = await confirmAction('Delete IOU', 'Delete this IOU record permanently?', 'Delete IOU');
      if (!ok) return;
      try {
        await api(`/api/ious/${id}`, { method: 'DELETE' });
        await refreshAll();
        showToast('IOU deleted');
      } catch (err) {
        showToast(err.message, true);
      }
    }
  });

  // Settings form
  document.getElementById('settings-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!e.target.reportValidity()) return;
    const thresholdCents = eurosToCents(document.getElementById('setting-threshold').value);
    const defaultHorizon = Number(document.getElementById('setting-horizon').value);
    try {
      await api('/api/settings', {
        method: 'PATCH',
        body: JSON.stringify({
          safety_threshold_cents: thresholdCents,
          default_horizon_days: defaultHorizon
        })
      });
      state.horizon = defaultHorizon;
      await refreshAll();
      showToast('Preferences saved');
    } catch (err) {
      showToast(err.message, true);
    }
  });

  // Export JSON
  document.getElementById('btn-export-json').addEventListener('click', () => {
    window.location.href = '/api/backup/export';
  });

  // Import JSON
  document.getElementById('import-json-input').addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    try {
      const text = await file.text();
      const json = JSON.parse(text);
      const ok = await confirmAction(
        'Restore Backup',
        'Importing this JSON backup will replace your current balance, bills, and IOUs. Continue?',
        'Import Backup'
      );
      if (!ok) return;
      await api('/api/backup/import', {
        method: 'POST',
        body: JSON.stringify(json)
      });
      await refreshAll();
      showToast('Backup imported successfully');
    } catch (err) {
      showToast(`Import failed: ${err.message}`, true);
    }
  });

  // Load Demo Data
  document.getElementById('btn-load-demo').addEventListener('click', async () => {
    const ok = await confirmAction(
      'Load Demo Data',
      'Replace current entries with realistic EUR sample bills, installments, and IOUs?',
      'Load Demo Data'
    );
    if (!ok) return;
    try {
      await api('/api/backup/reset', {
        method: 'POST',
        body: JSON.stringify({ mode: 'demo', today: todayPlainDate() })
      });
      await refreshAll();
      showToast('Demo data loaded');
    } catch (err) {
      showToast(err.message, true);
    }
  });

  // Clear All Data
  document.getElementById('btn-clear-data').addEventListener('click', async () => {
    const ok = await confirmAction(
      'Clear All Data',
      'Delete all bills, income, IOUs, and reset your balance to €0.00? This cannot be undone unless you exported a backup.',
      'Clear Everything'
    );
    if (!ok) return;
    try {
      await api('/api/backup/reset', {
        method: 'POST',
        body: JSON.stringify({ mode: 'clear' })
      });
      await refreshAll();
      showToast('All data cleared');
    } catch (err) {
      showToast(err.message, true);
    }
  });

  // Auth: show/hide password
  document.getElementById('btn-toggle-password').addEventListener('click', (e) => {
    const btn = e.currentTarget;
    const input = document.getElementById('auth-password');
    const showing = input.type === 'text';
    input.type = showing ? 'password' : 'text';
    btn.textContent = showing ? 'Show' : 'Hide';
    btn.setAttribute('aria-pressed', showing ? 'false' : 'true');
  });

  // Auth: login or first-run setup submit
  document.getElementById('auth-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const errEl = document.getElementById('auth-error');
    errEl.hidden = true;
    errEl.textContent = '';

    if (!e.target.reportValidity()) return;

    const username = document.getElementById('auth-username').value.trim();
    const password = document.getElementById('auth-password').value;
    const confirm = document.getElementById('auth-password-confirm').value;
    const remember = document.getElementById('auth-remember').checked;

    if (state.needsSetup && password !== confirm) {
      errEl.textContent = 'Passwords do not match.';
      errEl.hidden = false;
      document.getElementById('auth-password-confirm').focus();
      return;
    }

    try {
      const endpoint = state.needsSetup ? '/api/auth/setup' : '/api/auth/login';
      const result = await api(endpoint, {
        method: 'POST',
        body: JSON.stringify({ username, password, remember })
      });
      showAppShell(result.username);
      const initialDash = await api(`/api/dashboard?today=${todayPlainDate()}`);
      state.horizon = initialDash.settings?.default_horizon_days || 30;
      await refreshAll();
      switchView('dashboard');
    } catch (err) {
      errEl.textContent = err.message;
      errEl.hidden = false;
    }
  });

  // Auth: sign out
  const handleLogout = async () => {
    try {
      await api('/api/auth/logout', { method: 'POST' });
    } catch {
      // proceed to auth screen even if session already expired
    }
    showAuthScreen({ needsSetup: false });
  };
  document.getElementById('btn-logout').addEventListener('click', handleLogout);
  document.getElementById('btn-settings-logout').addEventListener('click', handleLogout);

  // Auth: change password in Settings
  document.getElementById('change-password-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!e.target.reportValidity()) return;
    const currentPassword = document.getElementById('cp-current').value;
    const newPassword = document.getElementById('cp-new').value;
    const confirmPassword = document.getElementById('cp-confirm').value;

    if (newPassword !== confirmPassword) {
      showToast('New passwords do not match.', true);
      document.getElementById('cp-confirm').focus();
      return;
    }

    try {
      await api('/api/auth/change-password', {
        method: 'POST',
        body: JSON.stringify({
          current_password: currentPassword,
          new_password: newPassword
        })
      });
      e.target.reset();
      showToast('Password updated successfully');
    } catch (err) {
      showToast(err.message, true);
    }
  });
}

async function init() {
  await ensureTemporal();
  initDialogLightDismissFallback();
  initFormValidationAccessibility();
  bindEvents();

  const authStatus = await api('/api/auth/status');
  if (!authStatus.authenticated) {
    showAuthScreen({ needsSetup: authStatus.needs_setup });
    return;
  }

  showAppShell(authStatus.username);
  const initialDash = await api(`/api/dashboard?today=${todayPlainDate()}`);
  state.horizon = initialDash.settings?.default_horizon_days || 30;
  await refreshAll();
}

init().catch((err) => {
  console.error(err);
  showToast(`Startup error: ${err.message}`, true);
});
