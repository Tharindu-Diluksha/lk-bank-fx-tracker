# LK bank FX tracker

Tracks three Sri Lankan bank rates every day, straight from the banks' own websites (not CBSL):

- **HNB** euro (EUR) telegraphic transfer (T/T) buying rate, from <https://www.hnb.lk/exchange-rates>
- **HNB** US dollar (USD) T/T buying rate, from the same HNB page (tracked from 17 Dec 2026)
- **Sampath Bank** US dollar (USD) T/T buying rate, from <https://www.sampath.lk/rates-and-charges?activeTab=exchange-rates>

It keeps the history, makes a 7-day forecast, and charts the forecast against what actually happened, to help pick a good day to convert foreign currency to rupees.

**Dashboard:** <https://tharindu-diluksha.github.io/lk-bank-fx-tracker/>

Everything runs on free GitHub features: Actions for the daily job, the repo itself for storage, Pages for the website, and Issues for email alerts.

## How it works

| Part | Where |
|---|---|
| Daily job (hourly from about 11:07 AM to 6:07 PM Sri Lanka time, skipping once the day is saved) | `.github/workflows/daily.yml`, `scraper/should-run.mjs` |
| Scraper (headless Chromium via Playwright, as the pages render with JavaScript) | `scraper/scrape.mjs` |
| Save the day, forecast, write alert summary | `scraper/update.mjs` |
| Forecast and bank-holiday logic | `scraper/forecast.mjs` |
| Email alerts via GitHub issues | `scraper/notify.mjs` |
| Data (one record per calendar day) | `docs/data/rates.json` |
| Every forecast ever made, keyed by the day it was made | `docs/data/forecasts.json` |
| Bank holidays | `docs/data/holidays-lk.json` |
| Dashboard | `docs/index.html`, `docs/app.js` |

GitHub often starts scheduled runs late, so there is one slot every hour from about 11 AM to 6 PM. Once a run has saved the day's rates with the bank's page showing that day's date, the rest of the day's scheduled runs stop after a quick check. A run that only saw yesterday's rate (the bank hadn't updated yet) doesn't count, so a later slot tries again. Manual runs always scrape. GitHub often starts scheduled runs hours late, so a run that starts before 9 AM Sri Lanka time saves the previous day's rates (unless a bank already shows today's date). If a later run can't read a bank but an earlier run already saved that day's rate, the saved rate is kept and it doesn't count as a failure.

### Data

Each record in `rates.json` is one calendar day (Sri Lanka time). On weekends and bank holidays the banks don't publish, so the record holds the last published rate and `closed` names the reason. `hnb_published` / `sampath_published` show the date the bank's page gave for the rate (both HNB rates share `hnb_published`). Each rate is saved on its own, so if one bank or one currency can't be read, the others are still saved.

### Forecast

7 calendar days ahead. Open days use a damped-trend model (Holt's method, parameters re-fitted each day on up to 90 business days of history). Weekends and bank holidays carry the previous day's value, as that is what the banks do. Until there are 5 business days of history, the forecast is simply the last rate. The "likely range" is about a 95% band based on recent one-day errors. It is a statistical guess, not advice.

Each day's forecast is stored, so the chart can show what was predicted the day before against the actual rate, with the average error.

### Bank holidays

`docs/data/holidays-lk.json` lists 2026 and 2027 holidays. Add next year's dates once the government gazettes them (the Central Bank's "Bank Holidays" page lists them), usually around mid-year.

## Switching a bank off

`config/banks.json` turns a bank's daily check on or off. A switched-off bank isn't scraped, forecast or alerted on, and its saved history stays on the dashboard, marked as paused. Sampath is switched off since 17 Dec 2026, when its site started blocking automated browsers; set `"enabled": true` to try it again.

## Alerts

Both alerts arrive as GitHub issues that @mention you, which GitHub emails to you (check *Settings → Notifications → Email* if they don't arrive).

- **Scrape failed:** if a run can't read a rate, the next run tries again. If the last run of the day (6:07 PM slot) still has no rate for the day (or a manual run fails), an issue labelled `scrape-failure` opens. It gets a comment on each further failure, and closes itself after the next good run. A screenshot of the page is saved as a run artifact to help debugging.
- **Rate target reached:** set your targets in `config/alerts.json`, for example `"notify_at_or_above": 360`. When the day's rate is at or above it, an issue opens. Close the issue to be alerted again next time.

A sanity check rejects a value that moves more than 5% from the previous day, treating it as a misread page; that counts as a failure.

## Run it yourself

```bash
npm ci
npx playwright install chromium
npm test
npm run update            # scrapes and updates docs/data
node scraper/scrape.mjs   # only prints what the banks show now
```

To run the job on demand: **Actions → Daily exchange rates → Run workflow**.
