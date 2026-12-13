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
      name: 'Maandsalaris',
      type: 'income',
      amount_cents: 310000,
      category: 'Salaris',
      start_date: salaryStart,
      frequency: 'monthly',
      end_mode: 'indefinite',
      notes: 'Netto maandsalaris'
    });

    createItem(db, {
      name: 'Freelance opdracht',
      type: 'income',
      amount_cents: 45000,
      category: 'Freelance',
      start_date: addDays(today, 12),
      frequency: 'monthly',
      end_mode: 'until_date',
      end_date: base.add({ months: 6 }).toString(),
      notes: 'Maandelijkse adviesvergoeding'
    });

    // Huur appartement: 1e van volgende maand
    const nextMonthFirst = base.add({ months: 1 }).with({ day: 1 }).toString();
    createItem(db, {
      name: 'Huur appartement',
      type: 'expense',
      amount_cents: 115000,
      category: 'Wonen',
      start_date: nextMonthFirst,
      frequency: 'monthly',
      end_mode: 'indefinite',
      notes: 'Maandelijkse huur'
    });

    createItem(db, {
      name: 'Zorgverzekering',
      type: 'expense',
      amount_cents: 14850,
      category: 'Verzekeringen',
      start_date: addDays(today, 4),
      frequency: 'monthly',
      end_mode: 'indefinite'
    });

    createItem(db, {
      name: 'Energie & internet',
      type: 'expense',
      amount_cents: 18500,
      category: 'Nutsvoorzieningen',
      start_date: addDays(today, 7),
      frequency: 'monthly',
      end_mode: 'indefinite'
    });

    // Laptop afbetaling: 12 maandelijkse termijnen, 3 reeds betaald ("3/12 betaald")
    const laptopStart = base.subtract({ months: 3 }).add({ days: 5 }).toString();
    const laptopItem = createItem(db, {
      name: 'Laptop afbetaling',
      type: 'expense',
      amount_cents: 12500,
      category: 'Elektronica',
      start_date: laptopStart,
      frequency: 'monthly',
      end_mode: 'occurrences',
      max_occurrences: 12,
      notes: '0% rente afbetalingsplan'
    });

    for (let idx = 0; idx < 3; idx++) {
      const occDate = advanceRecurrence(laptopStart, 'monthly', idx);
      upsertOccurrence(db, laptopItem.id, idx, {
        scheduled_date: occDate,
        status: 'settled'
      });
    }

    createItem(db, {
      name: 'Wekelijkse boodschappen',
      type: 'expense',
      amount_cents: 9500,
      category: 'Boodschappen',
      start_date: addDays(today, 2),
      frequency: 'weekly',
      end_mode: 'indefinite'
    });

    createItem(db, {
      name: 'Sportschool',
      type: 'expense',
      amount_cents: 3990,
      category: 'Gezondheid',
      start_date: addDays(today, 14),
      frequency: 'monthly',
      end_mode: 'indefinite'
    });

    createItem(db, {
      name: 'Autoverzekering',
      type: 'expense',
      amount_cents: 24000,
      category: 'Vervoer',
      start_date: addDays(today, 22),
      frequency: 'quarterly',
      end_mode: 'indefinite'
    });

    // Eenmalige garagebeurt binnen 9 dagen zodat rode waarschuwing direct zichtbaar is
    createItem(db, {
      name: 'Grote beurt & winterbanden',
      type: 'expense',
      amount_cents: 155000,
      category: 'Vervoer',
      start_date: addDays(today, 9),
      frequency: 'once',
      end_mode: 'indefinite',
      notes: 'Jaarlijks onderhoud + bandenwissel'
    });

    // Tegoeden: twee posten voor Alex de Vries om groepering per persoon te testen
    createIou(db, {
      person_name: 'Alex de Vries',
      amount_cents: 12000,
      paid_cents: 0,
      description: 'Concertkaarten',
      date_lent: addDays(today, -14),
      expected_payback_date: addDays(today, 10)
    });

    createIou(db, {
      person_name: 'Alex de Vries',
      direction: 'owed_to_me',
      amount_cents: 6500,
      paid_cents: 2500,
      description: 'Etentje gedeeld',
      date_lent: addDays(today, -6),
      expected_payback_date: null
    });

    createIou(db, {
      person_name: 'Alex de Vries',
      direction: 'i_owe',
      amount_cents: 4500,
      paid_cents: 0,
      description: 'Benzine roadtrip',
      date_lent: addDays(today, -4),
      expected_payback_date: addDays(today, 12)
    });

    createIou(db, {
      person_name: 'Maya Lindqvist',
      amount_cents: 25000,
      paid_cents: 0,
      description: 'Treinabonnement voorgeschoten',
      date_lent: addDays(today, -20),
      expected_payback_date: addDays(today, 18)
    });

    createIou(db, {
      person_name: 'Samira Bakker',
      amount_cents: 4500,
      paid_cents: 4500,
      description: 'Koffie & boodschappen',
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
