import { escapeHtml, formatEur, formatShortDate } from './format.js';

/**
 * Renders a responsive SVG cashflow balance curve with safety floor line and red danger segments.
 */
export function renderCashflowChart(container, dailySeries, safetyThresholdCents) {
  container.innerHTML = '';

  if (!dailySeries || dailySeries.length === 0) {
    container.innerHTML = '<div class="empty-state">Geen prognosegegevens om weer te geven.</div>';
    return;
  }

  const width = 900;
  const height = 210;
  const padLeft = 64;
  const padRight = 18;
  const padTop = 18;
  const padBottom = 30;
  const plotW = width - padLeft - padRight;
  const plotH = height - padTop - padBottom;

  const balances = dailySeries.map((d) => d.balance_cents);
  let minVal = Math.min(...balances, safetyThresholdCents, 0);
  let maxVal = Math.max(...balances, safetyThresholdCents, 0);
  if (minVal === maxVal) {
    minVal -= 10000;
    maxVal += 10000;
  }
  const margin = Math.round((maxVal - minVal) * 0.12);
  minVal -= margin;
  maxVal += margin;

  const xAt = (idx) => {
    if (dailySeries.length === 1) return padLeft + plotW / 2;
    return padLeft + (idx / (dailySeries.length - 1)) * plotW;
  };

  const yAt = (val) => {
    const ratio = (val - minVal) / (maxVal - minVal);
    return padTop + plotH - ratio * plotH;
  };

  const floorCents = Math.max(0, safetyThresholdCents);
  const yZero = yAt(0);
  const yFloor = yAt(safetyThresholdCents);

  const points = dailySeries.map((pt, i) => ({
    ...pt,
    x: xAt(i),
    y: yAt(pt.balance_cents)
  }));

  const pathD = points
    .map((p, i) => `${i === 0 ? 'M' : 'L'} ${p.x.toFixed(1)} ${p.y.toFixed(1)}`)
    .join(' ');

  const areaD = `${pathD} L ${points[points.length - 1].x.toFixed(1)} ${(padTop + plotH).toFixed(1)} L ${points[0].x.toFixed(1)} ${(padTop + plotH).toFixed(1)} Z`;

  // Horizontal grid ticks (4 ticks)
  const gridLines = [];
  for (let i = 0; i <= 3; i++) {
    const val = Math.round(minVal + ((maxVal - minVal) * i) / 3);
    const y = yAt(val);
    gridLines.push(`
      <line x1="${padLeft}" y1="${y.toFixed(1)}" x2="${width - padRight}" y2="${y.toFixed(1)}" stroke="rgba(148,163,184,0.12)" stroke-width="1" />
      <text x="${padLeft - 8}" y="${(y + 4).toFixed(1)}" text-anchor="end" fill="#76889e" font-size="11">${escapeHtml(formatEur(val))}</text>
    `);
  }

  // X-axis date labels (start, mid, end)
  const labelIndices = new Set([0, Math.floor((points.length - 1) / 2), points.length - 1]);
  const xLabels = Array.from(labelIndices).map((idx) => {
    const pt = points[idx];
    const anchor = idx === 0 ? 'start' : idx === points.length - 1 ? 'end' : 'middle';
    return `<text x="${pt.x.toFixed(1)}" y="${height - 8}" text-anchor="${anchor}" fill="#76889e" font-size="11">${escapeHtml(formatShortDate(pt.date))}</text>`;
  });

  // Danger dots on points dropping below floor or €0
  const dangerMarkers = points
    .filter((p) => p.is_below_threshold)
    .map((p) => `<circle cx="${p.x.toFixed(1)}" cy="${p.y.toFixed(1)}" r="3.2" fill="#f87171" />`)
    .join('');

  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', `0 0 ${width} ${height}`);
  svg.setAttribute('class', 'chart-svg');
  svg.setAttribute('role', 'img');
  svg.setAttribute('aria-label', 'Verwacht dagelijks kasstroomverloop in euro');

  svg.innerHTML = `
    <defs>
      <linearGradient id="cf-area-grad" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0%" stop-color="#38bdf8" stop-opacity="0.28" />
        <stop offset="100%" stop-color="#38bdf8" stop-opacity="0.02" />
      </linearGradient>
      <clipPath id="cf-danger-clip">
        <rect x="${padLeft}" y="${Math.min(yFloor, yZero).toFixed(1)}" width="${plotW}" height="${Math.max(0, padTop + plotH - Math.min(yFloor, yZero)).toFixed(1)}" />
      </clipPath>
    </defs>

    ${gridLines.join('')}

    ${safetyThresholdCents !== 0 ? `
      <line x1="${padLeft}" y1="${yFloor.toFixed(1)}" x2="${width - padRight}" y2="${yFloor.toFixed(1)}"
            stroke="#fbbf24" stroke-dasharray="4 4" stroke-width="1.2" opacity="0.75" />
    ` : ''}

    <line x1="${padLeft}" y1="${yZero.toFixed(1)}" x2="${width - padRight}" y2="${yZero.toFixed(1)}"
          stroke="#f87171" stroke-dasharray="3 3" stroke-width="1.2" opacity="0.7" />

    <path d="${areaD}" fill="url(#cf-area-grad)" />
    <path d="${pathD}" fill="none" stroke="#38bdf8" stroke-width="2.4" stroke-linejoin="round" stroke-linecap="round" />
    <path d="${pathD}" fill="none" stroke="#f87171" stroke-width="2.6" stroke-linejoin="round" stroke-linecap="round" clip-path="url(#cf-danger-clip)" />

    ${dangerMarkers}
    ${xLabels.join('')}

    <g id="cf-hover-group" style="display:none">
      <line id="cf-hover-line" y1="${padTop}" y2="${padTop + plotH}" stroke="#9fb0c4" stroke-dasharray="2 3" stroke-width="1" />
      <circle id="cf-hover-dot" r="4.5" fill="#38bdf8" stroke="#0b0f14" stroke-width="2" />
    </g>

    <rect id="cf-hit-area" x="${padLeft}" y="${padTop}" width="${plotW}" height="${plotH}" fill="transparent" />
  `;

  const tooltip = document.createElement('div');
  tooltip.className = 'chart-tooltip';
  tooltip.hidden = true;

  container.appendChild(svg);
  container.appendChild(tooltip);

  const hitArea = svg.querySelector('#cf-hit-area');
  const hoverGroup = svg.querySelector('#cf-hover-group');
  const hoverLine = svg.querySelector('#cf-hover-line');
  const hoverDot = svg.querySelector('#cf-hover-dot');

  const showPoint = (clientX) => {
    const rect = svg.getBoundingClientRect();
    const relX = ((clientX - rect.left) / rect.width) * width;
    const clamped = Math.max(padLeft, Math.min(width - padRight, relX));
    const ratio = (clamped - padLeft) / plotW;
    const idx = Math.min(points.length - 1, Math.max(0, Math.round(ratio * (points.length - 1))));
    const pt = points[idx];

    hoverGroup.style.display = 'block';
    hoverLine.setAttribute('x1', pt.x.toFixed(1));
    hoverLine.setAttribute('x2', pt.x.toFixed(1));
    hoverDot.setAttribute('cx', pt.x.toFixed(1));
    hoverDot.setAttribute('cy', pt.y.toFixed(1));
    hoverDot.setAttribute('fill', pt.is_below_threshold ? '#f87171' : '#38bdf8');

    const statusNote = pt.is_negative
      ? ' · Negatief!'
      : pt.balance_cents < floorCents
        ? ' · Onder veiligheidsbuffer'
        : '';

    tooltip.hidden = false;
    tooltip.innerHTML = `<strong>${escapeHtml(formatShortDate(pt.date))}</strong>: ${escapeHtml(formatEur(pt.balance_cents))}${escapeHtml(statusNote)}`;

    const pctLeft = (pt.x / width) * 100;
    tooltip.style.left = `clamp(8px, calc(${pctLeft.toFixed(1)}% - 56px), calc(100% - 170px))`;
    tooltip.style.top = '8px';
  };

  hitArea.addEventListener('pointermove', (e) => showPoint(e.clientX));
  hitArea.addEventListener('pointerdown', (e) => showPoint(e.clientX));
  hitArea.addEventListener('pointerleave', () => {
    hoverGroup.style.display = 'none';
    tooltip.hidden = true;
  });
}
