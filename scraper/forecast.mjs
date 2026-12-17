// Pure helpers for dates, bank-closed days and the 7-day forecast.
// No network or file access here, so it is easy to unit test.

export const SERIES = {
  hnb_eur_tt_buy: { label: 'HNB EUR T/T buying', publishedKey: 'hnb_published', bank: 'hnb', ccy: 'EUR' },
  hnb_usd_tt_buy: { label: 'HNB USD T/T buying', publishedKey: 'hnb_published', bank: 'hnb', ccy: 'USD' },
  sampath_usd_tt_buy: { label: 'Sampath USD T/T buying', publishedKey: 'sampath_published', bank: 'sampath', ccy: 'USD' },
};

/** Today's date in Asia/Colombo as YYYY-MM-DD. */
export function colomboDate(now = new Date()) {
  // Colombo is UTC+05:30 all year (no daylight saving).
  return new Date(now.getTime() + 330 * 60 * 1000).toISOString().slice(0, 10);
}

/** The banks publish the day's rates by about 8:30 AM Sri Lanka time. */
export const PUBLISH_CUTOFF_HOUR = 9;

/**
 * The calendar day a scrape belongs to. GitHub can start scheduled runs many hours
 * late, so a run in the small hours still sees yesterday's rates: before 9 AM Colombo
 * it counts as the day before, unless a bank already shows today's date.
 */
export function recordDate(now = new Date(), publishedDates = []) {
  const today = colomboDate(now);
  const colomboHour = new Date(now.getTime() + 330 * 60 * 1000).getUTCHours();
  if (colomboHour >= PUBLISH_CUTOFF_HOUR) return today;
  if (publishedDates.some((p) => typeof p === 'string' && p.slice(0, 10) >= today)) return today;
  return addDays(today, -1);
}

export function addDays(isoDate, n) {
  const d = new Date(`${isoDate}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

export function weekday(isoDate) {
  return new Date(`${isoDate}T00:00:00Z`).getUTCDay(); // 0 = Sunday
}

/** Returns a reason string if banks are closed on that day, otherwise null. */
export function closedReason(isoDate, holidays = {}) {
  if (holidays[isoDate]) return holidays[isoDate];
  const wd = weekday(isoDate);
  if (wd === 0) return 'Sunday';
  if (wd === 6) return 'Saturday';
  return null;
}

/**
 * The business-day observations for one series: one value per bank publication
 * date, oldest first. A day only counts once, even if several scrapes saw it.
 */
export function observations(records, key) {
  const { publishedKey } = SERIES[key];
  const byPub = new Map();
  for (const r of records) {
    const v = r[key];
    if (typeof v !== 'number' || !Number.isFinite(v)) continue;
    const pub = (r[publishedKey] || r.date).slice(0, 10);
    byPub.set(pub, v); // later records win
  }
  return [...byPub.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([date, value]) => ({ date, value }));
}

/** Damped Holt linear trend. Returns final level, trend and one-step errors. */
function holt(values, alpha, beta, phi) {
  let level = values[0];
  let trend = values.length > 1 ? values[1] - values[0] : 0;
  const errors = [];
  for (let i = 1; i < values.length; i++) {
    const pred = level + phi * trend;
    errors.push(values[i] - pred);
    const newLevel = alpha * values[i] + (1 - alpha) * pred;
    trend = beta * (newLevel - level) + (1 - beta) * phi * trend;
    level = newLevel;
  }
  return { level, trend, errors };
}

/** Chooses smoothing parameters by one-step-ahead squared error on recent history. */
export function fitModel(values) {
  const n = values.length;
  if (n < 5) {
    const diffs = values.slice(1).map((v, i) => v - values[i]);
    return { method: 'last value (not enough history yet)', level: values[n - 1], trend: 0, phi: 0, errors: diffs };
  }
  let best = null;
  for (const alpha of [0.2, 0.35, 0.5, 0.65, 0.8, 0.95]) {
    for (const beta of [0, 0.05, 0.1, 0.2, 0.3]) {
      for (const phi of [0.8, 0.9, 0.98]) {
        const r = holt(values, alpha, beta, phi);
        const sse = r.errors.slice(1).reduce((s, e) => s + e * e, 0);
        if (!best || sse < best.sse) best = { ...r, alpha, beta, phi, sse };
      }
    }
  }
  return {
    method: `damped trend (alpha ${best.alpha}, beta ${best.beta}, phi ${best.phi})`,
    level: best.level,
    trend: best.trend,
    phi: best.phi,
    errors: best.errors,
  };
}

function round4(x) {
  return Math.round(x * 10000) / 10000;
}

/**
 * Forecast the next `days` calendar days after `fromDate`.
 * Bank-closed days carry the previous day's value, as banks do not publish then.
 */
export function forecastSeries(records, key, fromDate, holidays, days = 7, window = 90) {
  const obs = observations(records, key).filter((o) => o.date <= fromDate).slice(-window);
  if (obs.length === 0) return null;
  const values = obs.map((o) => o.value);
  const model = fitModel(values);
  const errs = model.errors.slice(-30);
  const sd = errs.length >= 3 ? Math.sqrt(errs.reduce((s, e) => s + e * e, 0) / errs.length) : null;

  const out = [];
  // Count open days between the last observation and fromDate (e.g. the bank has not
  // updated yet today) so the trend is projected the right number of steps.
  let h = 0;
  for (let d = addDays(obs[obs.length - 1].date, 1); d <= fromDate; d = addDays(d, 1)) {
    if (!closedReason(d, holidays)) h += 1;
  }
  let prev = h === 0 ? values[values.length - 1] : null;
  if (prev == null) {
    let damp = 0;
    for (let j = 1; j <= h; j++) damp += model.phi ** j;
    prev = model.level + damp * model.trend;
  }
  for (let i = 1; i <= days; i++) {
    const date = addDays(fromDate, i);
    const reason = closedReason(date, holidays);
    let value;
    if (reason) {
      value = prev;
    } else {
      h += 1;
      let damp = 0;
      for (let j = 1; j <= h; j++) damp += model.phi ** j;
      value = model.level + damp * model.trend;
    }
    const spread = sd == null ? null : 1.96 * sd * Math.sqrt(Math.max(h, 1));
    out.push({
      date,
      value: round4(value),
      lo: spread == null ? null : round4(value - spread),
      hi: spread == null ? null : round4(value + spread),
      closed: reason,
    });
    prev = value;
  }
  return { method: model.method, based_on: obs.length, last_observed: obs[obs.length - 1], points: out };
}
