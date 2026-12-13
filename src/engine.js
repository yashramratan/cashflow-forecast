import {
  addDays,
  advanceRecurrence,
  compareDates,
  endOfMonth,
  yearMonthKey
} from './dates.js';

const MAX_OCCURRENCE_ITERATIONS = 5000;

/**
 * Groups IOUs by normalized person name (case-insensitive trimmed).
 */
export function groupIousByPerson(ious) {
  const groups = new Map();

  for (const iou of ious) {
    const cleanName = String(iou.person_name || '').trim();
    const key = cleanName.toLowerCase();
    const direction = iou.direction === 'i_owe' ? 'i_owe' : 'owed_to_me';
    const remainingCents = Math.max(0, iou.amount_cents - iou.paid_cents);

    if (!groups.has(key)) {
      groups.set(key, {
        person_name: cleanName,
        total_lent_cents: 0,
        total_paid_cents: 0,
        total_remaining_cents: 0,
        owed_to_me_remaining_cents: 0,
        i_owe_remaining_cents: 0,
        net_balance_cents: 0,
        can_settle: false,
        active_count: 0,
        items: []
      });
    }

    const group = groups.get(key);
    group.total_lent_cents += iou.amount_cents;
    group.total_paid_cents += iou.paid_cents;
    if (direction === 'i_owe') {
      group.i_owe_remaining_cents += remainingCents;
    } else {
      group.owed_to_me_remaining_cents += remainingCents;
      group.total_remaining_cents += remainingCents;
    }
    if (iou.status !== 'paid' && remainingCents > 0) {
      group.active_count += 1;
    }
    group.items.push({
      ...iou,
      direction,
      remaining_cents: remainingCents
    });
  }

  for (const group of groups.values()) {
    group.net_balance_cents = group.owed_to_me_remaining_cents - group.i_owe_remaining_cents;
    group.can_settle = group.owed_to_me_remaining_cents > 0 && group.i_owe_remaining_cents > 0;
  }

  return Array.from(groups.values()).sort((a, b) => {
    const absDiff = Math.abs(b.net_balance_cents) - Math.abs(a.net_balance_cents);
    if (absDiff !== 0) return absDiff;
    const totalDiff = (b.owed_to_me_remaining_cents + b.i_owe_remaining_cents) -
      (a.owed_to_me_remaining_cents + a.i_owe_remaining_cents);
    if (totalDiff !== 0) return totalDiff;
    return a.person_name.localeCompare(b.person_name);
  });
}

/**
 * Enriches items with paid_count and next_due_date for the Bills & Income management view.
 */
export function enrichItemsWithProgress(items, occurrences, today) {
  const occByItem = indexOccurrences(occurrences);

  return items.map((item) => {
    const itemOccs = occByItem.get(item.id) || new Map();
    let paidCount = 0;
    for (const occ of itemOccs.values()) {
      if (occ.status === 'settled') paidCount += 1;
    }

    let nextDueDate = null;
    if (!item.is_paused) {
      const limit = item.end_mode === 'occurrences' && item.max_occurrences
        ? item.max_occurrences
        : MAX_OCCURRENCE_ITERATIONS;
      const horizonLimit = addDays(today, 366 * 3);

      for (let k = 0; k < limit; k++) {
        const scheduledDate = advanceRecurrence(item.start_date, item.frequency, k);
        if (!scheduledDate) break;
        if (item.end_mode === 'until_date' && item.end_date && compareDates(scheduledDate, item.end_date) > 0) {
          break;
        }
        if (compareDates(scheduledDate, horizonLimit) > 0) break;

        const override = itemOccs.get(k);
        const status = override?.status || 'pending';
        const effectiveDate = override?.override_date || scheduledDate;

        if (status === 'pending' && compareDates(effectiveDate, today) >= 0) {
          if (nextDueDate === null || compareDates(effectiveDate, nextDueDate) < 0) {
            nextDueDate = effectiveDate;
          }
          if (item.frequency === 'once' || !override?.override_date) {
            break;
          }
        }
      }
    }

    return {
      ...item,
      paid_count: paidCount,
      next_due_date: nextDueDate
    };
  });
}

function indexOccurrences(occurrences) {
  const map = new Map();
  for (const occ of occurrences) {
    if (!map.has(occ.item_id)) {
      map.set(occ.item_id, new Map());
    }
    map.get(occ.item_id).set(occ.occurrence_index, occ);
  }
  return map;
}

/**
 * Pure cashflow forecasting calculation engine.
 * All monetary amounts are integer euro cents.
 */
export function buildForecast({ settings, items, occurrences, ious, today, horizonDays = 30 }) {
  const horizonEnd = addDays(today, horizonDays);
  const monthEnd = endOfMonth(today);
  const calcEnd = compareDates(horizonEnd, monthEnd) >= 0 ? horizonEnd : monthEnd;
  const occByItem = indexOccurrences(occurrences);

  const rawEvents = [];

  for (const item of items) {
    if (item.is_paused) continue;

    const itemOccs = occByItem.get(item.id) || new Map();
    let paidCount = 0;
    for (const occ of itemOccs.values()) {
      if (occ.status === 'settled') paidCount += 1;
    }

    const maxIter = item.end_mode === 'occurrences' && item.max_occurrences
      ? Math.min(item.max_occurrences, MAX_OCCURRENCE_ITERATIONS)
      : MAX_OCCURRENCE_ITERATIONS;

    for (let k = 0; k < maxIter; k++) {
      const scheduledDate = advanceRecurrence(item.start_date, item.frequency, k);
      if (!scheduledDate) break;

      if (item.end_mode === 'until_date' && item.end_date && compareDates(scheduledDate, item.end_date) > 0) {
        break;
      }

      const override = itemOccs.get(k);
      const effectiveDate = override?.override_date || scheduledDate;

      // Stop advancing once scheduledDate is safely past calcEnd AND no later override could fall inside
      if (compareDates(scheduledDate, addDays(calcEnd, 45)) > 0) {
        break;
      }

      const status = override?.status || 'pending';
      if (status === 'deleted') continue;

      // Only include occurrences whose effective date is within [today, calcEnd]
      if (compareDates(effectiveDate, today) < 0 || compareDates(effectiveDate, calcEnd) > 0) {
        continue;
      }

      const amountCents = override?.override_amount_cents ?? item.amount_cents;
      const name = override?.override_name || item.name;
      const signedCents = item.type === 'income' ? amountCents : -amountCents;
      const impactCents = status === 'pending' ? signedCents : 0;

      const installment = item.end_mode === 'occurrences' && item.max_occurrences
        ? { index: k + 1, total: item.max_occurrences, paid_count: paidCount }
        : null;

      rawEvents.push({
        event_id: `item:${item.id}:${k}`,
        kind: item.type,
        source_type: item.frequency === 'once' ? 'once' : 'recurring',
        item_id: item.id,
        occurrence_index: k,
        iou_id: null,
        name,
        category: item.category || 'Algemeen',
        frequency: item.frequency,
        date: effectiveDate,
        scheduled_date: scheduledDate,
        month: yearMonthKey(effectiveDate),
        amount_cents: amountCents,
        signed_cents: signedCents,
        impact_cents: impactCents,
        status,
        has_override: Boolean(override && (override.override_date || override.override_amount_cents !== null || override.override_name)),
        installment,
        notes: item.notes || ''
      });
    }
  }

  // Track unpaid/partial IOUs (both owed_to_me and i_owe)
  let totalOwedCents = 0;
  let totalIOweCents = 0;
  let activeIouCount = 0;
  const activePeople = new Set();

  for (const iou of ious) {
    const remainingCents = Math.max(0, iou.amount_cents - iou.paid_cents);
    if (iou.status === 'paid' || remainingCents <= 0) continue;

    const direction = iou.direction === 'i_owe' ? 'i_owe' : 'owed_to_me';
    if (direction === 'i_owe') {
      totalIOweCents += remainingCents;
    } else {
      totalOwedCents += remainingCents;
    }
    activeIouCount += 1;
    activePeople.add(String(iou.person_name || '').trim().toLowerCase());

    if (settings.include_ious_in_forecast) {
      let eventDate = today;
      let iouTiming = 'undated';

      if (iou.expected_payback_date) {
        if (compareDates(iou.expected_payback_date, today) < 0) {
          eventDate = today;
          iouTiming = 'overdue';
        } else {
          eventDate = iou.expected_payback_date;
          iouTiming = 'scheduled';
        }
      }

      if (compareDates(eventDate, calcEnd) <= 0) {
        const signedCents = direction === 'i_owe' ? -remainingCents : remainingCents;
        rawEvents.push({
          event_id: `iou:${iou.id}`,
          kind: 'iou',
          iou_direction: direction,
          source_type: 'iou',
          item_id: null,
          occurrence_index: null,
          iou_id: iou.id,
          name: direction === 'i_owe'
            ? `Verschuldigd aan: ${iou.person_name}`
            : `Tegoed: ${iou.person_name}`,
          category: iou.description || (direction === 'i_owe' ? 'Schuld' : 'Tegoed'),
          frequency: 'once',
          date: eventDate,
          scheduled_date: iou.expected_payback_date || today,
          month: yearMonthKey(eventDate),
          amount_cents: remainingCents,
          signed_cents: signedCents,
          impact_cents: signedCents,
          status: iou.status,
          iou_timing: iouTiming,
          has_override: false,
          installment: null,
          notes: iou.description || ''
        });
      }
    }
  }

  // Chronological sort: date ASC, inflows before outflows on same date, then name ASC, id ASC
  rawEvents.sort((a, b) => {
    const dc = compareDates(a.date, b.date);
    if (dc !== 0) return dc;
    const rankA = a.signed_cents < 0 ? 1 : 0;
    const rankB = b.signed_cents < 0 ? 1 : 0;
    if (rankA !== rankB) return rankA - rankB;
    const nc = a.name.localeCompare(b.name);
    if (nc !== 0) return nc;
    return a.event_id.localeCompare(b.event_id);
  });

  const thresholdCents = settings.safety_threshold_cents || 0;
  let runningBalance = settings.current_balance_cents || 0;

  let upcomingBillsMonthCents = 0;
  let upcomingBillsMonthCount = 0;
  let monthEndBalance = settings.current_balance_cents || 0;
  let monthMinBalance = settings.current_balance_cents || 0;

  let lowestBalanceCents = settings.current_balance_cents || 0;
  let lowestBalanceDate = today;
  let firstNegativeDate = runningBalance < 0 ? today : null;
  let firstBelowThresholdDate = (runningBalance < thresholdCents || runningBalance < 0) ? today : null;
  let dangerCount = 0;

  const horizonTimeline = [];
  const dailyNet = new Map();

  for (const ev of rawEvents) {
    runningBalance += ev.impact_cents;
    const inMonth = compareDates(ev.date, monthEnd) <= 0;
    const inHorizon = compareDates(ev.date, horizonEnd) <= 0;

    if (inMonth) {
      if (ev.kind === 'expense' && ev.status === 'pending') {
        upcomingBillsMonthCents += ev.amount_cents;
        upcomingBillsMonthCount += 1;
      }
      monthEndBalance = runningBalance;
      if (runningBalance < monthMinBalance) {
        monthMinBalance = runningBalance;
      }
    }

    if (inHorizon) {
      const isNegative = runningBalance < 0;
      const isBelowThreshold = runningBalance < thresholdCents || isNegative;

      if (ev.status === 'pending' || ev.kind === 'iou') {
        if (runningBalance < lowestBalanceCents) {
          lowestBalanceCents = runningBalance;
          lowestBalanceDate = ev.date;
        }
        if (isNegative && !firstNegativeDate) {
          firstNegativeDate = ev.date;
        }
        if (isBelowThreshold && !firstBelowThresholdDate) {
          firstBelowThresholdDate = ev.date;
        }
        if (isBelowThreshold && ev.impact_cents !== 0) {
          dangerCount += 1;
        }
      }

      dailyNet.set(ev.date, (dailyNet.get(ev.date) || 0) + ev.impact_cents);

      horizonTimeline.push({
        ...ev,
        projected_balance_cents: runningBalance,
        is_negative: isNegative,
        is_below_threshold: isBelowThreshold
      });
    }
  }

  // Build daily series from today to horizonEnd for SVG chart
  const dailySeries = [];
  let dayBalance = settings.current_balance_cents || 0;
  for (let d = 0; d <= horizonDays; d++) {
    const date = addDays(today, d);
    dayBalance += dailyNet.get(date) || 0;
    dailySeries.push({
      date,
      balance_cents: dayBalance,
      is_negative: dayBalance < 0,
      is_below_threshold: dayBalance < thresholdCents || dayBalance < 0
    });
  }

  const safeToSpendCents = Math.min(settings.current_balance_cents || 0, monthMinBalance) - thresholdCents;

  return {
    today,
    horizon_days: horizonDays,
    horizon_end: horizonEnd,
    month_end: monthEnd,
    settings,
    kpis: {
      current_balance_cents: settings.current_balance_cents || 0,
      balance_updated_at: settings.balance_updated_at,
      safety_threshold_cents: thresholdCents,
      include_ious_in_forecast: Boolean(settings.include_ious_in_forecast),
      upcoming_bills_month_cents: upcomingBillsMonthCents,
      upcoming_bills_month_count: upcomingBillsMonthCount,
      projected_month_end_cents: monthEndBalance,
      safe_to_spend_cents: safeToSpendCents,
      total_owed_cents: totalOwedCents,
      total_i_owe_cents: totalIOweCents,
      net_iou_cents: totalOwedCents - totalIOweCents,
      owed_people_count: activePeople.size,
      active_iou_count: activeIouCount
    },
    alerts: {
      lowest_balance_cents: lowestBalanceCents,
      lowest_balance_date: lowestBalanceDate,
      first_negative_date: firstNegativeDate,
      first_below_threshold_date: firstBelowThresholdDate,
      danger_count: dangerCount
    },
    timeline: horizonTimeline,
    daily_series: dailySeries
  };
}
