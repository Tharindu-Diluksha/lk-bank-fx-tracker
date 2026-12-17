// Reads the two rates from the banks' own websites with a headless browser.
// Both pages build their rate tables with JavaScript, so a plain HTTP fetch sees nothing.
import { chromium } from 'playwright';
import fs from 'node:fs/promises';

const HNB_URL = 'https://www.hnb.lk/exchange-rates';
const SAMPATH_URL = 'https://www.sampath.lk/rates-and-charges?activeTab=exchange-rates';
const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36';

const MONTHS = {
  january: 1, february: 2, march: 3, april: 4, may: 5, june: 6,
  july: 7, august: 8, september: 9, october: 10, november: 11, december: 12,
};

export function parseNumber(text) {
  const n = Number(String(text).replace(/[,\s]/g, ''));
  return Number.isFinite(n) ? n : null;
}

/** "Friday, 11th December 2026 08:24:50 AM" -> "2026-12-11T08:24:50" */
export function parseSampathTimestamp(text) {
  const m = /(\d{1,2})(?:st|nd|rd|th)?\s+([A-Za-z]+)\s+(\d{4})(?:\s+(\d{1,2}):(\d{2})(?::(\d{2}))?\s*([AP]M)?)?/i.exec(text || '');
  if (!m) return null;
  const month = MONTHS[m[2].toLowerCase()];
  if (!month) return null;
  const pad = (x) => String(x).padStart(2, '0');
  let out = `${m[3]}-${pad(month)}-${pad(m[1])}`;
  if (m[4]) {
    let hh = Number(m[4]);
    if (m[7]) {
      const pm = m[7].toUpperCase() === 'PM';
      if (pm && hh < 12) hh += 12;
      if (!pm && hh === 12) hh = 0;
    }
    out += `T${pad(hh)}:${m[5]}:${m[6] || '00'}`;
  }
  return out;
}

/** Reads HNB's "Last updated : 2026-12-11" (also accepts 11/12/2026 or 11 December 2026). */
export function parseHnbDate(text) {
  const after = /Last updated\s*:?\s*([^|]{0,40})/i.exec(text || '');
  if (!after) return null;
  const t = after[1];
  let m = /(\d{4})-(\d{1,2})-(\d{1,2})/.exec(t);
  const pad = (x) => String(x).padStart(2, '0');
  if (m) return `${m[1]}-${pad(m[2])}-${pad(m[3])}`;
  m = /(\d{1,2})[/.](\d{1,2})[/.](\d{4})/.exec(t);
  if (m) return `${m[3]}-${pad(m[2])}-${pad(m[1])}`;
  const d = parseSampathTimestamp(t);
  return d ? d.slice(0, 10) : null;
}

/** Finds a value in an HTML table: row whose cells include `code`, column whose header matches `headerRe`. */
async function readTableCell(page, code, headerRe) {
  return page.evaluate(
    ({ code, headerSrc, headerFlags }) => {
      const headerRe = new RegExp(headerSrc, headerFlags);
      for (const table of document.querySelectorAll('table')) {
        const headerCells = [...table.querySelectorAll('thead th, thead td')];
        const headRow = headerCells.length ? headerCells : [...(table.querySelector('tr')?.children || [])];
        const headers = headRow.map((c) => c.textContent.replace(/\s+/g, ' ').trim());
        const col = headers.findIndex((h) => headerRe.test(h));
        if (col < 0) continue;
        for (const tr of table.querySelectorAll('tr')) {
          const cells = [...tr.children].map((c) => c.textContent.replace(/\s+/g, ' ').trim());
          if (cells.some((c) => c.toUpperCase() === code) && cells[col] !== undefined) {
            return { raw: cells[col], headers, row: cells };
          }
        }
      }
      return null;
    },
    { code, headerSrc: headerRe.source, headerFlags: headerRe.flags },
  );
}

async function debugDump(page, name) {
  try {
    const info = await page.evaluate(() => ({
      url: location.href,
      title: document.title,
      text: (document.body?.innerText || '').replace(/\s+/g, ' ').slice(0, 400),
      tables: document.querySelectorAll('table').length,
      tds: document.querySelectorAll('td').length,
    }));
    console.error(`${name} page state: ${JSON.stringify(info)}`);
  } catch (err) {
    console.error(`${name} page state unavailable: ${err.message}`);
  }
  if (!process.env.DEBUG_DIR) return;
  try {
    await fs.mkdir(process.env.DEBUG_DIR, { recursive: true });
    await page.screenshot({ path: `${process.env.DEBUG_DIR}/${name}.png`, fullPage: true });
    await fs.writeFile(`${process.env.DEBUG_DIR}/${name}.html`, await page.content());
  } catch {
    /* best effort */
  }
}

async function scrapeHnb(context) {
  const page = await context.newPage();
  try {
    const resp = await page.goto(HNB_URL, { waitUntil: 'domcontentloaded', timeout: 60000 });
    console.error(`hnb: HTTP ${resp?.status()}`);
    await page.waitForFunction(
      () => [...document.querySelectorAll('td')].some((td) => td.textContent.trim() === 'EUR'),
      null,
      { timeout: 45000 },
    );
    // One page lists every currency; read each one on its own so a missing row
    // only loses that currency.
    const values = {};
    const errors = {};
    for (const code of ['EUR', 'USD']) {
      const cell = await readTableCell(page, code, /telegraphic transfer buying|t\/?t buying/i);
      const value = cell && parseNumber(cell.raw);
      if (value == null) errors[code] = `HNB: ${code} T/T buying cell not found (${JSON.stringify(cell)})`;
      else values[code] = value;
    }
    if (!Object.keys(values).length) throw new Error(Object.values(errors).join('; '));
    // The "Last updated" date can render a moment after the table.
    await page
      .waitForFunction(() => /Last updated\s*:?\s*\d/i.test(document.body.textContent), null, { timeout: 15000 })
      .catch(() => {});
    const pageText = await page.evaluate(() => document.body.textContent.replace(/\s+/g, ' '));
    const published = parseHnbDate(pageText);
    if (!published) {
      const i = pageText.search(/Last updated/i);
      console.error(`HNB: could not read the page date near: ${JSON.stringify(pageText.slice(Math.max(i, 0), i + 120))}`);
    }
    return { values, errors, published, source: HNB_URL };
  } catch (err) {
    await debugDump(page, 'hnb');
    throw err;
  } finally {
    await page.close();
  }
}

async function scrapeSampath(context) {
  const page = await context.newPage();
  try {
    const resp = await page.goto(SAMPATH_URL, { waitUntil: 'domcontentloaded', timeout: 60000 });
    console.error(`sampath: HTTP ${resp?.status()}`);
    const hasUsdRow = () =>
      page.evaluate(() => [...document.querySelectorAll('td')].some((td) => td.textContent.trim() === 'USD'));
    // The rates sit behind a "Daily Exchange Rates" tab inside the Exchange Rates panel.
    const deadline = Date.now() + 45000;
    while (!(await hasUsdRow())) {
      if (Date.now() > deadline) throw new Error('Sampath: rate table did not appear');
      const tab = page.getByRole('button', { name: /Daily Exchange Rates/i }).first();
      if (await tab.isVisible().catch(() => false)) await tab.click().catch(() => {});
      await page.waitForTimeout(1500);
    }
    const cell = await readTableCell(page, 'USD', /^t\/?t buying/i);
    const value = cell && parseNumber(cell.raw);
    if (value == null) throw new Error(`Sampath: USD T/T buying cell not found (${JSON.stringify(cell)})`);
    const pageText = await page.evaluate(() => document.body.innerText);
    const m = /Daily Exchange rates as at\s*([^\n]+)/i.exec(pageText);
    return { values: { USD: value }, published: m ? parseSampathTimestamp(m[1]) : null, source: SAMPATH_URL };
  } catch (err) {
    await debugDump(page, 'sampath');
    throw err;
  } finally {
    await page.close();
  }
}

async function withRetries(name, fn, attempts = 3) {
  let lastErr;
  for (let i = 1; i <= attempts; i++) {
    try {
      return await fn();
    } catch (err) {
      lastErr = err;
      console.error(`${name}: attempt ${i} failed: ${err.message}`);
      if (i < attempts) await new Promise((r) => setTimeout(r, 5000 * i));
    }
  }
  throw lastErr;
}

/** Returns { hnb: {values: {EUR, USD}, errors, published} | {error}, sampath: {values: {USD}, published} | {error} } */
export async function scrapeAll(banks = ['hnb', 'sampath']) {
  const browser = await chromium.launch();
  const context = await browser.newContext({
    userAgent: UA,
    locale: 'en-US',
    timezoneId: 'Asia/Colombo',
    viewport: { width: 1366, height: 900 },
  });
  const result = {};
  try {
    for (const [name, fn] of [
      ['hnb', scrapeHnb],
      ['sampath', scrapeSampath],
    ]) {
      if (!banks.includes(name)) continue;
      try {
        result[name] = await withRetries(name, () => fn(context));
      } catch (err) {
        result[name] = { error: err.message };
      }
    }
  } finally {
    await browser.close();
  }
  return result;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  scrapeAll().then((r) => console.log(JSON.stringify(r, null, 2)));
}
