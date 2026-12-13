import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { advanceRecurrence } from '../src/dates.js';
import { buildForecast, groupIousByPerson } from '../src/engine.js';

function makeSettings(overrides = {}) {
  return {
    id: 1,
    current_balance_cents: 100000,
    balance_updated_at: '2026-12-13T10:00:00Z',
    safety_threshold_cents: 20000,
    include_ious_in_forecast: 0,
    default_horizon_days: 30,
    seeded: 1,
    ...overrides
  };
}

describe('dates.advanceRecurrence', () => {
  it('clamps month-end dates without losing the original anchor day', () => {
    assert.equal(advanceRecurrence('2024-01-31', 'monthly', 0), '2024-01-31');
    assert.equal(advanceRecurrence('2024-01-31', 'monthly', 1), '2024-02-29');
    assert.equal(advanceRecurrence('2024-01-31', 'monthly', 2), '2024-03-31');
    assert.equal(advanceRecurrence('2025-01-31', 'monthly', 1), '2025-02-28');
  });

  it('handles once, weekly, biweekly, quarterly, and yearly recurrences', () => {
    assert.equal(advanceRecurrence('2026-12-13', 'once', 0), '2026-12-13');
    assert.equal(advanceRecurrence('2026-12-13', 'once', 1), null);
    assert.equal(advanceRecurrence('2026-12-13', 'weekly', 2), '2026-12-27');
    assert.equal(advanceRecurrence('2026-12-13', 'biweekly', 1), '2026-12-27');
    assert.equal(advanceRecurrence('2026-12-13', 'quarterly', 1), '2027-03-13');
    assert.equal(advanceRecurrence('2026-12-13', 'yearly', 1), '2027-12-13');
  });
});

describe('engine.buildForecast', () => {
  it('recalculates running balances immediately when manual balance changes', () => {
    const items = [
      {
        id: 1, name: 'Rent', type: 'expense', amount_cents: 90000, category: 'Housing',
        start_date: '2026-12-15', frequency: 'monthly', end_mode: 'indefinite',
        end_date: null, max_occurrences: null, is_paused: 0, notes: ''
      },
      {
        id: 2, name: 'Salary', type: 'income', amount_cents: 250000, category: 'Salary',
        start_date: '2026-12-20', frequency: 'monthly', end_mode: 'indefinite',
        end_date: null, max_occurrences: null, is_paused: 0, notes: ''
      }
    ];

    const f1 = buildForecast({
      settings: makeSettings({ current_balance_cents: 100000 }),
      items, occurrences: [], ious: [], today: '2026-12-13', horizonDays: 30
    });
    assert.equal(f1.timeline[0].projected_balance_cents, 10000);
    assert.equal(f1.timeline[0].is_below_threshold, true);
    assert.equal(f1.timeline[0].is_negative, false);
    assert.equal(f1.timeline[1].projected_balance_cents, 260000);

    const f2 = buildForecast({
      settings: makeSettings({ current_balance_cents: 150000 }),
      items, occurrences: [], ious: [], today: '2026-12-13', horizonDays: 30
    });
    assert.equal(f2.timeline[0].projected_balance_cents, 60000);
    assert.equal(f2.timeline[0].is_below_threshold, false);
    assert.equal(f2.timeline[1].projected_balance_cents, 310000);
  });

  it('prevents double-counting when an occurrence is marked settled and tracks installment progress', () => {
    const items = [
      {
        id: 10, name: 'Laptop Installment', type: 'expense', amount_cents: 12500, category: 'Tech',
        start_date: '2026-09-18', frequency: 'monthly', end_mode: 'occurrences',
        end_date: null, max_occurrences: 12, is_paused: 0, notes: ''
      }
    ];
    const occurrences = [
      { item_id: 10, occurrence_index: 0, scheduled_date: '2026-09-18', status: 'settled' },
      { item_id: 10, occurrence_index: 1, scheduled_date: '2026-10-18', status: 'settled' },
      { item_id: 10, occurrence_index: 2, scheduled_date: '2026-11-18', status: 'settled' },
      { item_id: 10, occurrence_index: 3, scheduled_date: '2026-12-18', status: 'settled' }
    ];

    const forecast = buildForecast({
      settings: makeSettings({ current_balance_cents: 100000 }),
      items, occurrences, ious: [], today: '2026-12-13', horizonDays: 30
    });

    assert.equal(forecast.timeline.length, 1);
    assert.equal(forecast.timeline[0].status, 'settled');
    assert.equal(forecast.timeline[0].impact_cents, 0);
    assert.equal(forecast.timeline[0].projected_balance_cents, 100000);
    assert.deepEqual(forecast.timeline[0].installment, { index: 4, total: 12, paid_count: 4 });
    assert.equal(forecast.kpis.upcoming_bills_month_cents, 0);
  });

  it('applies single-occurrence edits, pauses, and deletes without affecting siblings', () => {
    const items = [
      {
        id: 3, name: 'Groceries', type: 'expense', amount_cents: 10000, category: 'Food',
        start_date: '2026-12-14', frequency: 'weekly', end_mode: 'indefinite',
        end_date: null, max_occurrences: null, is_paused: 0, notes: ''
      }
    ];
    const occurrences = [
      {
        item_id: 3, occurrence_index: 0, scheduled_date: '2026-12-14',
        override_amount_cents: 15000, override_date: '2026-12-15', override_name: 'Holiday Groceries',
        status: 'pending'
      },
      {
        item_id: 3, occurrence_index: 1, scheduled_date: '2026-12-21', status: 'deleted'
      },
      {
        item_id: 3, occurrence_index: 2, scheduled_date: '2026-12-28', status: 'paused'
      }
    ];

    const forecast = buildForecast({
      settings: makeSettings({ current_balance_cents: 100000 }),
      items, occurrences, ious: [], today: '2026-12-13', horizonDays: 30
    });

    // index 0 (edited), index 2 (paused, 0 impact), index 3 (normal 2027-01-04), index 4 (normal 2027-01-11)
    assert.equal(forecast.timeline[0].name, 'Holiday Groceries');
    assert.equal(forecast.timeline[0].date, '2026-12-15');
    assert.equal(forecast.timeline[0].amount_cents, 15000);
    assert.equal(forecast.timeline[0].projected_balance_cents, 85000);

    // index 1 deleted -> absent
    assert.equal(forecast.timeline.some((e) => e.occurrence_index === 1), false);

    // index 2 paused -> 0 impact
    const occ2 = forecast.timeline.find((e) => e.occurrence_index === 2);
    assert.equal(occ2.status, 'paused');
    assert.equal(occ2.projected_balance_cents, 85000);

    // index 3 unaffected
    const occ3 = forecast.timeline.find((e) => e.occurrence_index === 3);
    assert.equal(occ3.name, 'Groceries');
    assert.equal(occ3.amount_cents, 10000);
    assert.equal(occ3.projected_balance_cents, 75000);
  });

  it('flags negative balance in red and toggles IOU inclusion cleanly', () => {
    const items = [
      {
        id: 4, name: 'Big Repair', type: 'expense', amount_cents: 120000, category: 'Auto',
        start_date: '2026-12-18', frequency: 'once', end_mode: 'indefinite',
        end_date: null, max_occurrences: null, is_paused: 0, notes: ''
      }
    ];
    const ious = [
      {
        id: 1, person_name: 'Alex', amount_cents: 30000, paid_cents: 5000,
        description: 'Loan', date_lent: '2026-12-01', expected_payback_date: '2026-12-16', status: 'partial'
      },
      {
        id: 2, person_name: 'alex ', amount_cents: 10000, paid_cents: 0,
        description: 'Lunch', date_lent: '2026-12-05', expected_payback_date: null, status: 'unpaid'
      }
    ];

    const grouped = groupIousByPerson(ious);
    assert.equal(grouped.length, 1);
    assert.equal(grouped[0].total_remaining_cents, 35000);

    const off = buildForecast({
      settings: makeSettings({ current_balance_cents: 100000, include_ious_in_forecast: 0 }),
      items, occurrences: [], ious, today: '2026-12-13', horizonDays: 30
    });
    assert.equal(off.kpis.total_owed_cents, 35000);
    assert.equal(off.kpis.owed_people_count, 1);
    assert.equal(off.timeline.length, 1);
    assert.equal(off.timeline[0].projected_balance_cents, -20000);
    assert.equal(off.timeline[0].is_negative, true);
    assert.equal(off.alerts.first_negative_date, '2026-12-18');

    const on = buildForecast({
      settings: makeSettings({ current_balance_cents: 100000, include_ious_in_forecast: 1 }),
      items, occurrences: [], ious, today: '2026-12-13', horizonDays: 30
    });
    assert.equal(on.timeline.length, 3);
    assert.equal(on.kpis.projected_month_end_cents, 15000);
    assert.equal(on.alerts.first_negative_date, null);
  });

  it('tracks two-way owed_to_me and i_owe balances per person and in forecast', () => {
    const ious = [
      {
        id: 1, person_name: 'Alex', direction: 'owed_to_me', amount_cents: 10000, paid_cents: 0,
        description: 'Tickets', date_lent: '2026-12-01', expected_payback_date: '2026-12-15', status: 'unpaid'
      },
      {
        id: 2, person_name: 'Alex', direction: 'i_owe', amount_cents: 3500, paid_cents: 0,
        description: 'Dinner', date_lent: '2026-12-02', expected_payback_date: '2026-12-16', status: 'unpaid'
      }
    ];

    const grouped = groupIousByPerson(ious);
    assert.equal(grouped.length, 1);
    assert.equal(grouped[0].owed_to_me_remaining_cents, 10000);
    assert.equal(grouped[0].i_owe_remaining_cents, 3500);
    assert.equal(grouped[0].net_balance_cents, 6500);
    assert.equal(grouped[0].can_settle, true);

    const forecast = buildForecast({
      settings: makeSettings({ current_balance_cents: 50000, include_ious_in_forecast: 1 }),
      items: [], occurrences: [], ious, today: '2026-12-13', horizonDays: 30
    });
    assert.equal(forecast.kpis.total_owed_cents, 10000);
    assert.equal(forecast.kpis.total_i_owe_cents, 3500);
    assert.equal(forecast.kpis.net_iou_cents, 6500);
    assert.equal(forecast.kpis.projected_month_end_cents, 56500);
    assert.equal(forecast.timeline[0].iou_direction, 'owed_to_me');
    assert.equal(forecast.timeline[1].iou_direction, 'i_owe');
    assert.equal(forecast.timeline[1].signed_cents, -3500);
  });
});
