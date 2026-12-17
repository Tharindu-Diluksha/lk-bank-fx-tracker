/* global Chart */
const SERIES = [
  { key: 'hnb_eur_tt_buy', pub: 'hnb_published', id: 'hnb', bank: 'HNB', ccy: 'EUR', name: 'HNB EUR T/T buying' },
  { key: 'hnb_usd_tt_buy', pub: 'hnb_published', id: 'hnbusd', bank: 'HNB', ccy: 'USD', name: 'HNB USD T/T buying' },
  { key: 'sampath_usd_tt_buy', pub: 'sampath_published', id: 'sampath', bank: 'Sampath', ccy: 'USD', name: 'Sampath USD T/T buying' },
];

// Series switched off in config/banks.json (written to rates.json as "paused" by the daily job).
let PAUSED = {};
const isPaused = (s) => Boolean(PAUSED[s.key]);

const fmt = (v, d = 4) => (typeof v === 'number' ? v.toFixed(d) : '–');
const dayName = (iso) => new Date(`${iso}T00:00:00Z`).toLocaleDateString('en-GB', { weekday: 'short', timeZone: 'UTC' });
const niceDate = (iso) =>
  new Date(`${iso}T00:00:00Z`).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' });
const css = (name) => getComputedStyle(document.querySelector('.viz-root')).getPropertyValue(name).trim();
const el = (html) => {
  const t = document.createElement('template');
  t.innerHTML = html.trim();
  return t.content.firstChild;
};
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);

async function load(path, fallback) {
  try {
    const r = await fetch(`${path}?v=${Date.now()}`);
    if (!r.ok) return fallback;
    return await r.json();
  } catch {
    return fallback;
  }
}

/** One value per bank publication date (what the bank actually published), oldest first. */
function observations(records, s) {
  const m = new Map();
  for (const r of records) {
    if (typeof r[s.key] !== 'number') continue;
    m.set((r[s.pub] || r.date).slice(0, 10), r[s.key]);
  }
  return [...m.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([date, value]) => ({ date, value }));
}

/** For each date, the value predicted for it by the latest forecast made before that date. */
function dayBeforePredictions(forecasts, key) {
  // Forecasts are applied oldest first, so a later forecast overwrites an earlier one.
  const out = new Map();
  for (const made of Object.keys(forecasts).sort()) {
    for (const p of forecasts[made].series?.[key]?.points || []) out.set(p.date, p.value);
  }
  return out;
}

function renderCards(records, latestFc) {
  const cards = document.getElementById('cards');
  cards.innerHTML = '';
  for (const s of SERIES) {
    const obs = observations(records, s);
    const last = obs.at(-1);
    const prev = obs.at(-2);
    const latestRec = [...records].reverse().find((r) => typeof r[s.key] === 'number');
    let change = '';
    if (last && prev) {
      const d = last.value - prev.value;
      const pct = (d / prev.value) * 100;
      const cls = d > 0 ? 'chg-up' : d < 0 ? 'chg-down' : '';
      const arrow = d > 0 ? '▲' : d < 0 ? '▼' : '■';
      change = `<span class="${cls}">${arrow} ${d >= 0 ? '+' : ''}${d.toFixed(4)} (${pct >= 0 ? '+' : ''}${pct.toFixed(2)}%)</span> since ${niceDate(prev.date)}`;
    }
    let best = '';
    const pts = latestFc?.series?.[s.key]?.points;
    if (isPaused(s)) {
      const since = typeof PAUSED[s.key] === 'string' ? ` since ${niceDate(PAUSED[s.key])}` : '';
      best = `Daily check paused${since}. Showing the last saved rate.`;
    } else if (pts?.length && last) {
      const open = pts.filter((p) => !p.closed);
      const top = open.reduce((a, b) => (b.value > a.value ? b : a), open[0] || pts[0]);
      if (top) {
        best =
          top.value > last.value
            ? `Forecast high in the next 7 days: <b>${fmt(top.value)}</b> on ${niceDate(top.date)}.`
            : `The forecast doesn't expect a higher rate than today's in the next 7 days.`;
      }
    }
    cards.appendChild(
      el(`<article class="card">
        <div class="label">${s.bank} · ${s.ccy} T/T buying (LKR)</div>
        <div class="value">${last ? fmt(last.value) : '–'}</div>
        <div class="meta">${last ? `Bank's rate for ${niceDate(last.date)}` : 'No data yet. The first scrape runs at 11 AM.'}${
          latestRec ? `, checked ${new Date(latestRec.scraped_at).toLocaleString('en-GB', { timeZone: 'Asia/Colombo', dateStyle: 'medium', timeStyle: 'short' })} SL time` : ''
        }</div>
        <div class="meta">${change}</div>
        <div class="best">${best}</div>
      </article>`),
    );
  }
}

function renderForecastTable(latestFc) {
  const t = document.getElementById('forecast-table');
  if (!latestFc) {
    t.innerHTML = '<tr><td>No forecast yet.</td></tr>';
    return;
  }
  const shown = SERIES.filter((s) => !isPaused(s));
  const cols = shown.map((s) => latestFc.series[s.key]?.points || []);
  const dates = [...new Set(cols.flat().map((p) => p.date))].sort();
  const find = (pts, d) => pts.find((p) => p.date === d);
  const maxOpen = (pts) => Math.max(...pts.filter((p) => !p.closed).map((p) => p.value));
  const maxes = cols.map(maxOpen);
  let html = `<thead><tr><th>Day</th>${shown.map((s) => `<th>${s.bank} ${s.ccy}</th>`).join('')}<th>Note</th></tr></thead><tbody>`;
  for (const d of dates) {
    const ps = cols.map((pts) => find(pts, d));
    const closed = ps.find((p) => p?.closed)?.closed;
    html += `<tr class="${closed ? 'closed' : ''}">
      <td>${niceDate(d)}</td>
      ${ps
        .map(
          (p, i) =>
            `<td class="${p && !p.closed && p.value === maxes[i] ? 'hl' : ''}" title="${p?.lo != null ? `likely range ${fmt(p.lo)} – ${fmt(p.hi)}` : ''}">${fmt(p?.value)}</td>`,
        )
        .join('')}
      <td>${closed ? `Banks closed (${esc(closed)}), previous rate carries over` : ''}</td>
    </tr>`;
  }
  html += '</tbody>';
  t.innerHTML = html;
  t.closest('section').querySelector('.note').insertAdjacentHTML(
    'beforeend',
    ` Made on ${niceDate(latestFc.made_on)}. Bold marks the highest predicted rate. Hover a rate for its likely range.`,
  );
}

const charts = {};
function renderCharts(records, forecasts, latestFc, rangeDays) {
  for (const s of SERIES) {
    const obs = observations(records, s);
    const actual = new Map(obs.map((o) => [o.date, o.value]));
    const predicted = dayBeforePredictions(forecasts, s.key);
    const future = latestFc?.series?.[s.key]?.points || [];
    const futureMap = new Map(future.map((p) => [p.date, p]));

    const allDates = [...new Set([...actual.keys(), ...future.map((p) => p.date)])].sort();
    let dates = allDates;
    if (rangeDays > 0 && allDates.length) {
      const end = allDates.at(-1);
      const start = new Date(`${end}T00:00:00Z`);
      start.setUTCDate(start.getUTCDate() - rangeDays);
      const s0 = start.toISOString().slice(0, 10);
      dates = allDates.filter((d) => d >= s0);
    }
    const lastActual = obs.at(-1);
    const fcLine = dates.map((d) => (futureMap.has(d) ? futureMap.get(d).value : lastActual && d === lastActual.date ? lastActual.value : null));

    // Accuracy of predictions made the day before, on dates that have actuals.
    const errs = obs.filter((o) => predicted.has(o.date) && futureMap.get(o.date) == null).map((o) => Math.abs(o.value - predicted.get(o.date)));
    document.getElementById(`acc-${s.id}`).textContent = errs.length
      ? `Past predictions were off by ${(errs.reduce((a, b) => a + b, 0) / errs.length).toFixed(2)} LKR on average (${errs.length} days).`
      : 'Prediction accuracy shows here once a few forecast days have passed.';

    const data = {
      labels: dates,
      datasets: [
        {
          label: 'Actual',
          data: dates.map((d) => actual.get(d) ?? null),
          borderColor: css('--series-1'),
          backgroundColor: css('--series-1'),
          borderWidth: 2,
          pointRadius: 3,
          pointHoverRadius: 6,
          spanGaps: true,
          tension: 0,
        },
        {
          label: 'Predicted the day before',
          data: dates.map((d) => (actual.has(d) && predicted.has(d) ? predicted.get(d) : null)),
          borderColor: css('--series-2'),
          backgroundColor: css('--series-2'),
          showLine: false,
          pointRadius: 4,
          pointStyle: 'rectRot',
          pointHoverRadius: 7,
        },
        {
          label: 'Forecast (next 7 days)',
          data: fcLine,
          borderColor: css('--series-2'),
          backgroundColor: css('--series-2'),
          borderDash: [6, 4],
          borderWidth: 2,
          pointRadius: dates.map((d) => (futureMap.has(d) ? 3 : 0)),
          spanGaps: true,
        },
        {
          label: 'Likely range',
          data: dates.map((d) => futureMap.get(d)?.hi ?? null),
          borderWidth: 0,
          pointRadius: 0,
          backgroundColor: css('--band'),
          fill: '+1',
        },
        {
          label: 'range-low',
          data: dates.map((d) => futureMap.get(d)?.lo ?? null),
          borderWidth: 0,
          pointRadius: 0,
        },
      ],
    };
    const options = {
      responsive: true,
      maintainAspectRatio: false,
      interaction: { mode: 'index', intersect: false },
      plugins: {
        legend: {
          labels: { color: css('--text-primary'), usePointStyle: true, filter: (i) => i.text !== 'range-low' },
        },
        tooltip: {
          filter: (i) => i.dataset.label !== 'range-low' && i.raw != null,
          callbacks: {
            title: (items) => {
              const d = items[0].label;
              const c = futureMap.get(d)?.closed;
              return `${niceDate(d)}${c ? ` · banks closed (${c})` : ''}`;
            },
            label: (i) => {
              if (i.dataset.label === 'Likely range') {
                const p = futureMap.get(i.label);
                return p?.lo != null ? `Likely range: ${fmt(p.lo)} – ${fmt(p.hi)}` : null;
              }
              return `${i.dataset.label}: ${fmt(i.raw)}`;
            },
          },
        },
      },
      scales: {
        x: {
          ticks: { color: css('--text-secondary'), maxRotation: 0, autoSkipPadding: 16, callback(v) { const d = this.getLabelForValue(v); return `${d.slice(8)}/${d.slice(5, 7)}`; } },
          grid: { display: false },
        },
        y: { ticks: { color: css('--text-secondary') }, grid: { color: css('--grid') } },
      },
    };
    charts[s.id]?.destroy();
    charts[s.id] = new Chart(document.getElementById(`chart-${s.id}`), { type: 'line', data, options });
  }
}

function renderHistory(records) {
  const t = document.getElementById('history-table');
  const rows = [...records].sort((a, b) => b.date.localeCompare(a.date));
  let html = `<thead><tr><th>Date</th>${SERIES.map((s) => `<th>${s.bank} ${s.ccy}</th>`).join('')}<th>Note</th></tr></thead><tbody>`;
  for (const r of rows) {
    const notes = [];
    if (r.closed) notes.push(`banks closed (${r.closed})`);
    for (const pubKey of new Set(SERIES.map((s) => s.pub))) {
      const pub = r[pubKey]?.slice(0, 10);
      const bank = SERIES.find((s) => s.pub === pubKey).bank;
      if (pub && pub !== r.date) notes.push(`${bank} rate from ${niceDate(pub)}`);
    }
    html += `<tr class="${r.closed ? 'closed' : ''}"><td>${niceDate(r.date)}</td>${SERIES.map((s) => `<td>${fmt(r[s.key])}</td>`).join('')}<td>${esc(notes.join('; '))}</td></tr>`;
  }
  t.innerHTML = rows.length ? `${html}</tbody>` : '<tr><td>History starts with the first daily scrape.</td></tr>';

  const csv = ['date,hnb_eur_tt_buy,hnb_usd_tt_buy,hnb_published,sampath_usd_tt_buy,sampath_published,closed']
    .concat(
      [...records]
        .sort((a, b) => a.date.localeCompare(b.date))
        .map((r) => [r.date, r.hnb_eur_tt_buy ?? '', r.hnb_usd_tt_buy ?? '', r.hnb_published ?? '', r.sampath_usd_tt_buy ?? '', r.sampath_published ?? '', r.closed ?? ''].join(',')),
    )
    .join('\n');
  document.getElementById('csv').href = URL.createObjectURL(new Blob([csv], { type: 'text/csv' }));
}

(async function main() {
  const [rates, fc] = await Promise.all([load('data/rates.json', { records: [] }), load('data/forecasts.json', { forecasts: {} })]);
  const records = rates.records || [];
  PAUSED = rates.paused || {};
  const forecasts = fc.forecasts || {};
  const latestDay = Object.keys(forecasts).sort().at(-1);
  const latestFc = latestDay ? forecasts[latestDay] : null;

  document.getElementById('updated').textContent = rates.updated_at
    ? `Last checked ${new Date(rates.updated_at).toLocaleString('en-GB', { timeZone: 'Asia/Colombo', dateStyle: 'full', timeStyle: 'short' })} (Sri Lanka time).`
    : 'No data yet.';

  renderCards(records, latestFc);
  renderForecastTable(latestFc);
  renderHistory(records);

  let range = 30;
  const draw = () => renderCharts(records, forecasts, latestFc, range);
  draw();
  document.querySelectorAll('.filters button').forEach((b) =>
    b.addEventListener('click', () => {
      document.querySelectorAll('.filters button').forEach((x) => x.classList.toggle('on', x === b));
      range = Number(b.dataset.range);
      draw();
    }),
  );
  window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', draw);
})();
