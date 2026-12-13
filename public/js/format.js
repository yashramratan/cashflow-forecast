const eurFormatter = new Intl.NumberFormat('nl-NL', {
  style: 'currency',
  currency: 'EUR',
  minimumFractionDigits: 2,
  maximumFractionDigits: 2
});

const dateTimeFormatter = new Intl.DateTimeFormat('nl-NL', {
  day: '2-digit',
  month: 'short',
  hour: '2-digit',
  minute: '2-digit'
});

export function formatEur(cents) {
  const value = Number(cents || 0) / 100;
  return eurFormatter.format(value);
}

export function formatSignedEur(cents) {
  const num = Number(cents || 0);
  if (num > 0) return `+${formatEur(num)}`;
  if (num < 0) return `-${formatEur(Math.abs(num))}`;
  return formatEur(0);
}

export function eurosToCents(raw) {
  const n = Number.parseFloat(String(raw).replace(',', '.'));
  if (!Number.isFinite(n)) return null;
  return Math.round(n * 100);
}

export function centsToInput(cents) {
  return (Number(cents || 0) / 100).toFixed(2);
}

export function todayPlainDate() {
  return Temporal.Now.plainDateISO().toString();
}

export function formatShortDate(isoDate) {
  if (!isoDate) return '—';
  const plain = Temporal.PlainDate.from(isoDate);
  return plain.toLocaleString('nl-NL', { day: '2-digit', month: 'short' });
}

export function formatFullDate(isoDate) {
  if (!isoDate) return '—';
  const plain = Temporal.PlainDate.from(isoDate);
  return plain.toLocaleString('nl-NL', { day: '2-digit', month: 'short', year: 'numeric' });
}

export function formatMonthOption(ym) {
  const [year, month] = ym.split('-').map(Number);
  const plain = Temporal.PlainDate.from({ year, month, day: 1 });
  return plain.toLocaleString('nl-NL', { month: 'long', year: 'numeric' });
}

export function formatTimestamp(isoTimestamp) {
  if (!isoTimestamp) return 'Nooit';
  const d = new Date(isoTimestamp);
  if (Number.isNaN(d.getTime())) return 'Recent';
  return dateTimeFormatter.format(d);
}

export function escapeHtml(str) {
  return String(str ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

export function frequencyLabel(freq) {
  switch (freq) {
    case 'once': return 'Eenmalig';
    case 'weekly': return 'Wekelijks';
    case 'biweekly': return 'Tweewekelijks';
    case 'monthly': return 'Maandelijks';
    case 'quarterly': return 'Per kwartaal';
    case 'yearly': return 'Jaarlijks';
    default: return freq;
  }
}
