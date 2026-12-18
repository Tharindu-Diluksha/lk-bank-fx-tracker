// Decides whether a scheduled run still needs to scrape. Runs start every hour,
// but once today's rates are saved the rest of the day's runs skip.
// Prints "skip=true" or "skip=false" (and appends it to $GITHUB_OUTPUT when set).
import fs from 'node:fs/promises';
import path from 'node:path';
import { SERIES, recordDate, closedReason } from './forecast.mjs';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const readJson = async (f, fallback) => {
  try {
    return JSON.parse(await fs.readFile(path.join(ROOT, f), 'utf8'));
  } catch {
    return fallback;
  }
};

/**
 * Today's rates count as saved when every active series has a value for the day and,
 * on a day the banks are open, the bank's page showed that day's date (so a run that
 * only saw yesterday's rate, because the bank hadn't updated yet, is tried again).
 */
export function dayIsDone(records, day, holidays, banks) {
  const rec = records.find((r) => r.date === day);
  if (!rec) return false;
  const closed = closedReason(day, holidays);
  return Object.entries(SERIES)
    .filter(([, s]) => banks[s.bank]?.enabled !== false)
    .every(([key, s]) => {
      if (typeof rec[key] !== 'number') return false;
      if (closed) return true;
      const pub = rec[s.publishedKey];
      return typeof pub === 'string' && pub.slice(0, 10) >= day;
    });
}

async function main() {
  const rates = await readJson('docs/data/rates.json', { records: [] });
  const holidays = (await readJson('docs/data/holidays-lk.json', { holidays: {} })).holidays || {};
  const banks = await readJson('config/banks.json', {});
  const day = recordDate(new Date(), []);
  const skip = dayIsDone(rates.records || [], day, holidays, banks);
  console.log(skip ? `Rates for ${day} are already saved; skipping this run.` : `Rates for ${day} not saved yet; running.`);
  console.log(`skip=${skip}`);
  if (process.env.GITHUB_OUTPUT) await fs.appendFile(process.env.GITHUB_OUTPUT, `skip=${skip}\n`);
}

if (import.meta.url === `file://${process.argv[1]}`) main();
