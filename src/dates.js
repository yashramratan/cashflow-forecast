let temporalInstance = globalThis.Temporal;

if (!temporalInstance) {
  const polyfill = await import('temporal-polyfill');
  temporalInstance = polyfill.Temporal;
}

export const Temporal = temporalInstance;

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Returns today's calendar date as YYYY-MM-DD in the given IANA time zone (or local system zone).
 */
export function todayIso(timeZone) {
  return Temporal.Now.plainDateISO(timeZone).toString();
}

/**
 * Validates that a value is a strict YYYY-MM-DD calendar date.
 */
export function isValidIsoDate(value) {
  if (typeof value !== 'string' || !ISO_DATE_RE.test(value)) {
    return false;
  }
  try {
    Temporal.PlainDate.from(value, { overflow: 'reject' });
    return true;
  } catch {
    return false;
  }
}

/**
 * Parses a YYYY-MM-DD string into a Temporal.PlainDate.
 */
export function parsePlainDate(value) {
  if (!isValidIsoDate(value)) {
    throw new RangeError(`Invalid ISO date: ${value}`);
  }
  return Temporal.PlainDate.from(value, { overflow: 'reject' });
}

/**
 * Compares two YYYY-MM-DD strings chronologically (-1, 0, 1).
 */
export function compareDates(a, b) {
  return Temporal.PlainDate.compare(parsePlainDate(a), parsePlainDate(b));
}

/**
 * Adds a signed number of days to an ISO calendar date.
 */
export function addDays(isoDate, days) {
  return parsePlainDate(isoDate).add({ days }).toString();
}

/**
 * Returns the last calendar date of the month containing isoDate.
 */
export function endOfMonth(isoDate) {
  const plain = parsePlainDate(isoDate);
  return plain.with({ day: plain.daysInMonth }).toString();
}

/**
 * Returns the YYYY-MM month key for an ISO date.
 */
export function yearMonthKey(isoDate) {
  const plain = parsePlainDate(isoDate);
  return plain.toPlainYearMonth().toString();
}

/**
 * Computes the k-th occurrence (0-based) from startIso for the given frequency.
 * Clamps month-end overflow (e.g. Jan 31 + 1 month -> Feb 28/29) consistently from startIso.
 */
export function advanceRecurrence(startIso, frequency, index) {
  if (!Number.isInteger(index) || index < 0) {
    throw new RangeError(`Invalid recurrence index: ${index}`);
  }
  const start = parsePlainDate(startIso);
  switch (frequency) {
    case 'once':
      return index === 0 ? start.toString() : null;
    case 'weekly':
      return start.add({ weeks: index }).toString();
    case 'biweekly':
      return start.add({ weeks: index * 2 }).toString();
    case 'monthly':
      return start.add({ months: index }, { overflow: 'constrain' }).toString();
    case 'quarterly':
      return start.add({ months: index * 3 }, { overflow: 'constrain' }).toString();
    case 'yearly':
      return start.add({ years: index }, { overflow: 'constrain' }).toString();
    default:
      throw new RangeError(`Unsupported frequency: ${frequency}`);
  }
}
