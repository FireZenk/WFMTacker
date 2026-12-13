/* WFM Tracker — two-item comparison (panel chart and stats).
   Uses esc() and fmt() from shared.js. */

const priceOf = p => p.avg_price ?? p.wa_price;

/* Points that can be plotted: a valid date and a positive price, oldest first. */
function comparablePoints(points) {
  return (points ?? [])
    .map(p => ({ t: Date.parse(p.datetime), price: priceOf(p), volume: p.volume ?? 0 }))
    .filter(p => Number.isFinite(p.t) && p.price > 0)
    .sort((a, b) => a.t - b.t);
}

/* Both items on one chart: a shared price axis (both are in platinum) and a
   shared time axis, so each point sits at its own date even when one item has
   gaps or a shorter history. `a` and `b` are { name, points }. */
function buildCompareChart(a, b, W, H) {
  const series = [a, b].map(s => ({ name: s.name, pts: comparablePoints(s.points) }));
  const all    = series.flatMap(s => s.pts);
  const times  = all.map(p => p.t);
  const tMin   = Math.min(...times);
  const tMax   = Math.max(...times);
  if (!(tMax > tMin)) return '<div class="wfm-ph-empty">Not enough data to display the chart.</div>';

  const padL = 46, padR = 16, padT = 14, padB = 32;
  const cW = W - padL - padR;
  const cH = H - padT - padB;

  const prices = all.map(p => p.price);
  const yMin   = Math.floor(Math.min(...prices) * 0.93);
  const yMax   = Math.ceil(Math.max(...prices)  * 1.07);
  const yRange = yMax - yMin || 1;

  const sx = t => padL + ((t - tMin) / (tMax - tMin)) * cW;
  const sy = v => padT + cH - ((v - yMin) / yRange) * cH;

  const hourly    = tMax - tMin <= 3 * 86400000;
  const dateLabel = t => new Date(t).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
  const tipLabel  = t => hourly
    ? `${dateLabel(t)}, ${String(new Date(t).getHours()).padStart(2, '0')}:00`
    : dateLabel(t);

  let grid = '', yLabels = '';
  for (let i = 0; i <= 5; i++) {
    const val = yMin + (i / 5) * yRange;
    const y   = sy(val).toFixed(1);
    grid    += `<line x1="${padL}" y1="${y}" x2="${padL + cW}" y2="${y}" class="wfm-ph-grid"/>`;
    yLabels += `<text x="${padL - 6}" y="${(+y + 4).toFixed(1)}" class="wfm-ph-lbl" text-anchor="end">${Math.round(val)}</text>`;
  }

  let xLabels = '';
  for (let i = 0; i < 4; i++) {
    const t = tMin + (i / 3) * (tMax - tMin);
    const d = new Date(t);
    const text   = hourly ? `${String(d.getHours()).padStart(2, '0')}:00` : `${d.getDate()}/${d.getMonth() + 1}`;
    const anchor = i === 3 ? 'end' : 'middle';
    xLabels += `<text x="${sx(t).toFixed(1)}" y="${padT + cH + 18}" class="wfm-ph-lbl" text-anchor="${anchor}">${text}</text>`;
  }

  const lines = series.map((s, n) => s.pts.length < 2 ? '' :
    `<path d="${s.pts.map((p, i) => `${i ? 'L' : 'M'}${sx(p.t).toFixed(1)},${sy(p.price).toFixed(1)}`).join(' ')}" class="wfm-ph-line${n ? ' wfm-ph-line-compare' : ''}"/>`
  ).join('');

  // A series with a single point has no line, so its dot is made visible.
  const first = new Map(series[0].pts.map(p => [p.t, p.price]));
  const under = (p, n) => {
    const price = n ? first.get(p.t) : undefined;
    return price !== undefined && Math.abs(sy(price) - sy(p.price)) < 16
      ? ` data-other="${esc(`${series[0].name}: ${Math.round(price)}p`)}"` : '';
  };
  const dots = series.map((s, n) => s.pts.map(p =>
    `<circle cx="${sx(p.t).toFixed(1)}" cy="${sy(p.price).toFixed(1)}" r="${s.pts.length === 1 ? 3 : 8}" class="${s.pts.length === 1 ? `wfm-ph-dot-single${n ? ' compare' : ''} ` : ''}wfm-ph-dot-hit" data-name="${esc(s.name)}" data-price="${Math.round(p.price)}" data-date="${tipLabel(p.t)}" data-vol="${p.volume}"${under(p, n)}/>`
  ).join('')).join('');

  return `
    <svg viewBox="0 0 ${W} ${H}" class="wfm-ph-svg wfm-ph-svg-compare" preserveAspectRatio="none" role="img">
      ${grid}
      ${lines}
      ${dots}
      <line x1="${padL}" y1="${padT}" x2="${padL}" y2="${padT + cH}" class="wfm-ph-axis"/>
      <line x1="${padL}" y1="${padT + cH}" x2="${padL + cW}" y2="${padT + cH}" class="wfm-ph-axis"/>
      ${yLabels}
      ${xLabels}
    </svg>`;
}

/* Min / average / max / median of each item's latest closed period, one row
   per item. `a` and `b` are { name, latest, hourly }; `hourly` marks figures
   taken from the 48-hour data because the item has no daily data. */
function buildCompareStats(a, b) {
  const row = ({ name, latest, hourly }, n) => `
    <tr>
      <th scope="row" class="wfm-panel-compare-name${n ? ' compare' : ''}">${esc(name)}${hourly ? ' <small class="wfm-panel-compare-period">48h data</small>' : ''}</th>
      <td>${fmt(latest?.min_price)}</td>
      <td>${fmt(latest?.avg_price ?? latest?.wa_price)}</td>
      <td>${fmt(latest?.max_price)}</td>
      <td>${fmt(latest?.median)}</td>
    </tr>`;
  return `
    <table class="wfm-panel-compare-stats">
      <thead><tr><th scope="col">Item</th><th scope="col">Min</th><th scope="col">Average</th><th scope="col">Max</th><th scope="col">Median</th></tr></thead>
      <tbody>${row(a, 0)}${row(b, 1)}</tbody>
    </table>`;
}

if (typeof module !== 'undefined') {
  module.exports = { comparablePoints, buildCompareChart, buildCompareStats };
}
