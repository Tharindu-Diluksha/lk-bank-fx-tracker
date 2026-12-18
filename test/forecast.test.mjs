import { test } from 'node:test';
import assert from 'node:assert/strict';
import { colomboDate, closedReason, forecastSeries, observations, addDays, recordDate } from '../scraper/forecast.mjs';
import { parseSampathTimestamp, parseNumber, parseHnbDate } from '../scraper/scrape.mjs';

const holidays = { '2026-12-23': 'Unduvap Full Moon Poya', '2026-12-25': 'Christmas Day' };

test('Colombo date rolls over at 18:30 UTC', () => {
  assert.equal(colomboDate(new Date('2026-12-11T18:29:00Z')), '2026-12-11');
  assert.equal(colomboDate(new Date('2026-12-11T18:30:00Z')), '2026-12-12');
});

test('a run before 9 AM Colombo saves the previous day unless a bank shows today', () => {
  // 23:06 UTC on 14 Dec is 4:36 AM on 15 Dec in Colombo: the banks still show Monday's rates.
  assert.equal(recordDate(new Date('2026-12-14T23:06:00Z'), ['2026-12-14', '2026-12-14T08:14:24']), '2026-12-14');
  assert.equal(recordDate(new Date('2026-12-14T23:06:00Z'), []), '2026-12-14');
  // 8:50 AM Colombo, Sampath already published today's rate.
  assert.equal(recordDate(new Date('2026-12-15T03:20:00Z'), ['2026-12-14', '2026-12-15T08:10:34']), '2026-12-15');
  // 10:27 AM Colombo is today whatever the pages show.
  assert.equal(recordDate(new Date('2026-12-15T04:57:00Z'), ['2026-12-14']), '2026-12-15');
  // Monday 2 AM belongs to Sunday.
  assert.equal(recordDate(new Date('2026-12-13T20:30:00Z'), ['2026-12-11']), '2026-12-13');
});

test('weekends and holidays are closed', () => {
  assert.equal(closedReason('2026-12-12', holidays), 'Saturday');
  assert.equal(closedReason('2026-12-13', holidays), 'Sunday');
  assert.equal(closedReason('2026-12-23', holidays), 'Unduvap Full Moon Poya');
  assert.equal(closedReason('2026-12-14', holidays), null);
});

test('Sampath timestamp parsing', () => {
  assert.equal(parseSampathTimestamp('Friday, 11th December 2026 08:24:50 AM'), '2026-12-11T08:24:50');
  assert.equal(parseSampathTimestamp('Monday, 1st March 2027 12:05:00 PM'), '2027-03-01T12:05:00');
  assert.equal(parseSampathTimestamp('Monday, 1st March 2027 12:05:00 AM'), '2027-03-01T00:05:00');
  assert.equal(parseNumber('1,329.50'), 1329.5);
  assert.equal(parseHnbDate('Exchange Rates Last updated : 2026-12-11 Rates are given'), '2026-12-11');
  assert.equal(parseHnbDate('Last updated: 11/12/2026'), '2026-12-11');
});

test('observations keep one value per bank publication date', () => {
  const recs = [
    { date: '2026-12-11', hnb_eur_tt_buy: 350, hnb_published: '2026-12-11' },
    { date: '2026-12-12', hnb_eur_tt_buy: 350, hnb_published: '2026-12-11' },
    { date: '2026-12-14', hnb_eur_tt_buy: 352, hnb_published: '2026-12-14' },
  ];
  assert.deepEqual(observations(recs, 'hnb_eur_tt_buy'), [
    { date: '2026-12-11', value: 350 },
    { date: '2026-12-14', value: 352 },
  ]);
});

test('forecast covers 7 calendar days and carries values over closed days', () => {
  // Steady upward trend on business days.
  const recs = [];
  let v = 330;
  for (let d = '2026-11-02'; d <= '2026-12-18'; d = addDays(d, 1)) {
    if (closedReason(d, holidays)) continue;
    recs.push({ date: d, sampath_usd_tt_buy: v, sampath_published: `${d}T08:00:00` });
    v += 0.25;
  }
  const f = forecastSeries(recs, 'sampath_usd_tt_buy', '2026-12-18', holidays, 7);
  assert.equal(f.points.length, 7);
  assert.deepEqual(f.points.map((p) => p.date), ['2026-12-19', '2026-12-20', '2026-12-21', '2026-12-22', '2026-12-23', '2026-12-24', '2026-12-25']);
  const [sat, sun, mon, tue, poya, thu, xmas] = f.points;
  assert.equal(sat.closed, 'Saturday');
  assert.equal(sat.value, recs.at(-1).sampath_usd_tt_buy); // carries Friday's actual
  assert.equal(sun.value, sat.value);
  assert.equal(mon.closed, null);
  assert.ok(mon.value > sat.value, 'trend continues on Monday');
  assert.ok(tue.value > mon.value);
  assert.equal(poya.value, tue.value);
  assert.ok(thu.value > poya.value);
  assert.equal(xmas.value, thu.value);
});

test('with little history the forecast is the last value', () => {
  const recs = [{ date: '2026-12-11', hnb_eur_tt_buy: 352.8304, hnb_published: '2026-12-11' }];
  const f = forecastSeries(recs, 'hnb_eur_tt_buy', '2026-12-11', holidays, 7);
  assert.ok(f.points.every((p) => p.value === 352.8304));
});

import { dayIsDone } from '../scraper/should-run.mjs';

test('a day counts as saved once every active bank shows that day', () => {
  const banks = { hnb: { enabled: true }, sampath: { enabled: false } };
  const fri = { date: '2026-12-18', hnb_eur_tt_buy: 351.6, hnb_usd_tt_buy: 329.4, hnb_published: '2026-12-18' };
  assert.equal(dayIsDone([fri], '2026-12-18', holidays, banks), true);
  // HNB still showed Thursday's rates: try again later.
  assert.equal(dayIsDone([{ ...fri, hnb_published: '2026-12-17' }], '2026-12-18', holidays, banks), false);
  // One currency missing.
  assert.equal(dayIsDone([{ ...fri, hnb_usd_tt_buy: undefined }], '2026-12-18', holidays, banks), false);
  // No record yet.
  assert.equal(dayIsDone([], '2026-12-18', holidays, banks), false);
  // Saturday: banks closed, so Friday's carried rate is enough.
  assert.equal(dayIsDone([{ ...fri, date: '2026-12-19' }], '2026-12-19', holidays, banks), true);
  // With Sampath switched on, its missing rate keeps the day open.
  assert.equal(dayIsDone([fri], '2026-12-18', holidays, { hnb: { enabled: true } }), false);
});
