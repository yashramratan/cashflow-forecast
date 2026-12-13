import { addDays, advanceRecurrence, parsePlainDate, todayIso } from './dates.js';
import { createIou, createItem, getSettings, upsertOccurrence } from './db.js';

/**
 * Populates realistic EUR personal finance demo data anchored relative to `today`.
 */
export function loadDemoData(db, today = todayIso()) {
  const base = parsePlainDate(today);
  const now = new Date().toISOString();

  db.exec('BEGIN');
  try {
    db.exec('DELETE FROM item_occurrences; DELETE FROM items; DELETE FROM ious;');

    db.prepare(`
      UPDATE settings
      SET current_balance_cents = 185000,
          balance_updated_at = ?,
          safety_threshold_cents = 20000,
          include_ious_in_forecast = 0,
          default_horizon_days = 30,
          seeded = 1
      WHERE id = 1
    `).run(now);

    // Monthly Salary: starts on the 25th of this month (or next month if today > 25th)
    const salaryDayThisMonth = base.with({ day: Math.min(25, base.daysInMonth) });
    const salaryStart = salaryDayThisMonth.toString() >= today
      ? salaryDayThisMonth.toString()
      : base.add({ months: 1 }).with({ day: 25 }).toString();

    createItem(db, {
      name: 'Monthly Salary',
      type: 'income',
      amount_cents: 310000,
      category: 'Salary',
      start_date: salaryStart,
      frequency: 'monthly',
      end_mode: 'indefinite',
      notes: 'Primary net monthly salary'
    });

    createItem(db, {
      name: 'Freelance Retainer',
      type: 'income',
      amount_cents: 45000,
      category: 'Freelance',
      start_date: addDays(today, 12),
      frequency: 'monthly',
      end_mode: 'until_date',
      end_date: base.add({ months: 6 }).toString(),
      notes: 'Monthly advisory retainer'
    });

    // Apartment Rent: 1st of next month
    const nextMonthFirst = base.add({ months: 1 }).with({ day: 1 }).toString();
    createItem(db, {
      name: 'Apartment Rent',
      type: 'expense',
      amount_cents: 115000,
      category: 'Housing',
      start_date: nextMonthFirst,
      frequency: 'monthly',
      end_mode: 'indefinite',
      notes: 'Monthly apartment lease'
    });

    createItem(db, {
      name: 'Health Insurance',
      type: 'expense',
      amount_cents: 14850,
      category: 'Insurance',
      start_date: addDays(today, 4),
      frequency: 'monthly',
      end_mode: 'indefinite'
    });

    createItem(db, {
      name: 'Energy & Internet',
      type: 'expense',
      amount_cents: 18500,
      category: 'Utilities',
      start_date: addDays(today, 7),
      frequency: 'monthly',
      end_mode: 'indefinite'
    });

    // Laptop Installment: 12 monthly payments starting 3 months ago, 3 already settled ("3/12 paid")
    const laptopStart = base.subtract({ months: 3 }).add({ days: 5 }).toString();
    const laptopItem = createItem(db, {
      name: 'Laptop Installment',
      type: 'expense',
      amount_cents: 12500,
      category: 'Tech',
      start_date: laptopStart,
      frequency: 'monthly',
      end_mode: 'occurrences',
      max_occurrences: 12,
      notes: '0% APR hardware financing'
    });

    for (let idx = 0; idx < 3; idx++) {
      const occDate = advanceRecurrence(laptopStart, 'monthly', idx);
      upsertOccurrence(db, laptopItem.id, idx, {
        scheduled_date: occDate,
        status: 'settled'
      });
    }

    createItem(db, {
      name: 'Weekly Groceries',
      type: 'expense',
      amount_cents: 9500,
      category: 'Food',
      start_date: addDays(today, 2),
      frequency: 'weekly',
      end_mode: 'indefinite'
    });

    createItem(db, {
      name: 'Gym Membership',
      type: 'expense',
      amount_cents: 3990,
      category: 'Health',
      start_date: addDays(today, 14),
      frequency: 'monthly',
      end_mode: 'indefinite'
    });

    createItem(db, {
      name: 'Car Insurance',
      type: 'expense',
      amount_cents: 24000,
      category: 'Transport',
      start_date: addDays(today, 22),
      frequency: 'quarterly',
      end_mode: 'indefinite'
    });

    // One-time Car Service within 9 days so timeline displays a dip below €200 / €0 for clear visual alerting
    createItem(db, {
      name: 'Car Service & Tires',
      type: 'expense',
      amount_cents: 155000,
      category: 'Transport',
      start_date: addDays(today, 9),
      frequency: 'once',
      end_mode: 'indefinite',
      notes: 'Annual garage service + winter tires'
    });

    // IOUs: two entries for Alex de Vries to exercise per-person grouping
    createIou(db, {
      person_name: 'Alex de Vries',
      amount_cents: 12000,
      paid_cents: 0,
      description: 'Concert tickets',
      date_lent: addDays(today, -14),
      expected_payback_date: addDays(today, 10)
    });

    createIou(db, {
      person_name: 'Alex de Vries',
      amount_cents: 6500,
      paid_cents: 2500,
      description: 'Shared dinner split',
      date_lent: addDays(today, -6),
      expected_payback_date: null
    });

    createIou(db, {
      person_name: 'Maya Lindqvist',
      amount_cents: 25000,
      paid_cents: 0,
      description: 'Train pass advance',
      date_lent: addDays(today, -20),
      expected_payback_date: addDays(today, 18)
    });

    createIou(db, {
      person_name: 'Samira Bakker',
      amount_cents: 4500,
      paid_cents: 4500,
      description: 'Coffee & supplies',
      date_lent: addDays(today, -28),
      expected_payback_date: addDays(today, -5)
    });

    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

/**
 * Seeds demo data on first boot when settings.seeded === 0.
 */
export function ensureSeeded(db, today = todayIso()) {
  const settings = getSettings(db);
  if (!settings || settings.seeded === 0) {
    loadDemoData(db, today);
  }
}
