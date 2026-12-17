// Daily job: scrape the banks, save today's record, refresh the forecast,
// and write a summary that the workflow turns into alerts.
import fs from 'node:fs/promises';
import path from 'node:path';
import { scrapeAll } from './scrape.mjs';
import { SERIES, recordDate, closedReason, forecastSeries, observations } from './forecast.mjs';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const DATA = path.join(ROOT, 'docs', 'data');
const FILES = {
  rates: path.join(DATA, 'rates.json'),
  forecasts: path.join(DATA, 'forecasts.json'),
  holidays: path.join(DATA, 'holidays-lk.json'),
  alerts: path.join(ROOT, 'config', 'alerts.json'),
  banks: path.join(ROOT, 'config', 'banks.json'),
  summary: path.join(ROOT, 'run-summary.json'),
};

// A day-to-day move bigger than this is treated as a misread page, not a real rate.
const MAX_DAILY_MOVE = 0.05;
const SANE_RANGE = [50, 2000];

async function readJson(file, fallback) {
  try {
    return JSON.parse(await fs.readFile(file, 'utf8'));
  } catch (err) {
    if (err.code === 'ENOENT') return fallback;
    throw err;
  }
}

async function writeJson(file, data) {
  await fs.writeFile(file, `${JSON.stringify(data, null, 2)}\n`);
}

function validate(key, value, records) {
  if (value < SANE_RANGE[0] || value > SANE_RANGE[1]) return `value ${value} is outside ${SANE_RANGE.join('-')}`;
  const obs = observations(records, key);
  const last = obs[obs.length - 1];
  if (last && Math.abs(value - last.value) / last.value > MAX_DAILY_MOVE) {
    return `value ${value} moved more than ${MAX_DAILY_MOVE * 100}% from ${last.value} (${last.date})`;
  }
  return null;
}

async function main() {
  const now = new Date();
  const holidaysFile = await readJson(FILES.holidays, { holidays: {} });
  const holidays = holidaysFile.holidays || {};
  const ratesFile = await readJson(FILES.rates, { records: [] });
  const records = ratesFile.records;
  const forecasts = await readJson(FILES.forecasts, { forecasts: {} });
  const alerts = await readJson(FILES.alerts, {});
  // Banks switched off in config/banks.json are not scraped, forecast or alerted on.
  const banks = await readJson(FILES.banks, {});
  const isOn = (bank) => banks[bank]?.enabled !== false;
  const activeKeys = Object.keys(SERIES).filter((k) => isOn(SERIES[k].bank));
  const paused = Object.fromEntries(
    Object.keys(SERIES)
      .filter((k) => !isOn(SERIES[k].bank))
      .map((k) => [k, banks[SERIES[k].bank]?.paused_on || true]),
  );

  // MOCK_SCRAPE lets you test the pipeline offline with a JSON result instead of the banks.
  const activeBanks = [...new Set(activeKeys.map((k) => SERIES[k].bank))];
  const scraped = process.env.MOCK_SCRAPE ? JSON.parse(process.env.MOCK_SCRAPE) : await scrapeAll(activeBanks);
  console.log('Scraped:', JSON.stringify(scraped));

  // Which calendar day this run's rates belong to (a late night run saves yesterday's).
  const today = process.env.FORCE_DATE || recordDate(now, activeBanks.map((b) => scraped[b]?.published));
  console.log(`Saving as ${today}`);

  const failures = [];
  const kept = [];
  let scrapedAny = false;
  const existing = records.find((r) => r.date === today);
  const record = existing ? { ...existing } : { date: today };
  const others = records.filter((r) => r.date !== today);

  for (const key of activeKeys) {
    const { bank, ccy, publishedKey: pubKey } = SERIES[key];
    const s = scraped[bank];
    const value = s?.values?.[ccy];
    if (!s || s.error || typeof value !== 'number') {
      const reason = `${SERIES[key].label}: ${s?.error || s?.errors?.[ccy] || 'no result'}`;
      // An earlier run already saved this day's rate, so a later miss loses nothing.
      const pub = existing?.[pubKey];
      const haveDay =
        typeof existing?.[key] === 'number' && (closedReason(today, holidays) || (pub && pub.slice(0, 10) >= today));
      if (haveDay) kept.push(`${reason} (kept the rate an earlier run saved for ${today})`);
      else failures.push(reason);
      continue;
    }
    const problem = validate(key, value, others);
    if (problem) {
      failures.push(`${SERIES[key].label}: rejected, ${problem}`);
      continue;
    }
    record[key] = value;
    scrapedAny = true;
    let published = s.published;
    // If the page date can't be read on a closed day with an unchanged rate, it is the last published rate.
    const prevRec = others.filter((r) => r.date < today && typeof r[key] === 'number').at(-1);
    if (!published && prevRec && prevRec[key] === value && closedReason(today, holidays)) published = prevRec[pubKey];
    record[pubKey] = published;
  }

  if (scrapedAny) {
    record.closed = closedReason(today, holidays);
    record.scraped_at = now.toISOString();
    ratesFile.records = [...others, record].sort((a, b) => a.date.localeCompare(b.date));
    ratesFile.updated_at = now.toISOString();
    ratesFile.paused = paused;
    await writeJson(FILES.rates, ratesFile);
  }

  // Forecast the 7 calendar days after today. Re-running the same day replaces that day's forecast.
  const fc = { made_on: today, made_at: now.toISOString(), series: {} };
  for (const key of activeKeys) {
    const f = forecastSeries(ratesFile.records, key, today, holidays, 7);
    if (f) fc.series[key] = f;
  }
  if (Object.keys(fc.series).length) {
    forecasts.forecasts[today] = fc;
    await writeJson(FILES.forecasts, forecasts);
  }

  // Rate-target alerts: today's value at or above the user's threshold.
  const targetHits = [];
  for (const key of activeKeys) {
    const target = alerts[key]?.notify_at_or_above;
    const value = record[key];
    if (typeof target === 'number' && typeof value === 'number' && value >= target) {
      targetHits.push({ key, label: SERIES[key].label, value, target, published: record[SERIES[key].publishedKey] });
    }
  }

  // A business day where a bank still shows an older date is worth noting (not a failure).
  const stale = [];
  if (!closedReason(today, holidays)) {
    for (const key of activeKeys) {
      const pub = record[SERIES[key].publishedKey];
      if (pub && pub.slice(0, 10) < today) stale.push(`${SERIES[key].label} still shows ${pub.slice(0, 10)}`);
    }
  }

  const summary = { date: today, record, failures, kept, targetHits, stale, forecast: fc.series };
  await writeJson(FILES.summary, summary);
  console.log(JSON.stringify(summary, null, 2));
  if (kept.length) console.error(`Not counted as failures:\n- ${kept.join('\n- ')}`);
  if (failures.length) {
    console.error(`Failures:\n- ${failures.join('\n- ')}`);
    process.exitCode = 1;
  }
}

main().catch(async (err) => {
  console.error(err);
  await writeJson(FILES.summary, { failures: [`Unexpected error: ${err.message}`], targetHits: [], stale: [] }).catch(() => {});
  process.exitCode = 1;
});
