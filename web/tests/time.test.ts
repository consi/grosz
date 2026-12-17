import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DASH } from '../src/utils/format.ts';
import {
  addDays, dayKey, fmtDay, fmtDayTime, fmtTime, fmtTimeSec, makeWhen, monthBefore, validIso,
} from '../src/utils/time.ts';

const tz = 'Europe/Warsaw';

test('validIso rejects the Go zero time and garbage', () => {
  assert.equal(validIso('0001-01-01T00:00:00Z'), false);
  assert.equal(validIso(''), false);
  assert.equal(validIso(undefined), false);
  assert.equal(validIso(null), false);
  assert.equal(validIso('not a date'), false);
  assert.equal(validIso('2026-12-17T06:40:00Z'), true);
});

test('times are 24 h in the given zone', () => {
  const at = '2026-12-17T21:40:59Z';
  assert.equal(fmtTime(at, 'en-US', tz), '22:40');
  assert.equal(fmtTimeSec(at, 'en-GB', tz), '22:40:59');
  assert.equal(fmtTime(Date.parse('2026-12-17T23:05:00Z'), 'en-GB', tz), '00:05');
});

test('fmtDay options and fmtDayTime', () => {
  const at = '2026-12-17T06:40:59Z';
  assert.equal(fmtDay(at, 'en-GB', tz), '17 Dec');
  assert.equal(fmtDay(at, 'en-GB', tz, { weekday: true }), 'Thu 17 Dec');
  assert.equal(fmtDay(at, 'en-GB', tz, { year: true }), '17 Dec 2026');
  assert.equal(fmtDayTime(at, 'en-GB', tz), '17 Dec 07:40:59');
});

test('dayKey follows the zone across midnight', () => {
  assert.equal(dayKey('2026-12-17T23:30:00Z', tz), '2026-12-18');
  assert.equal(dayKey('2026-12-17T23:30:00Z', 'UTC'), '2026-12-17');
  assert.equal(dayKey(Date.parse('2026-06-30T22:30:00Z'), tz), '2026-07-01');
});

test('addDays over month ends, year ends and DST days', () => {
  assert.equal(addDays('2026-01-31', 1), '2026-02-01');
  assert.equal(addDays('2026-03-01', -1), '2026-02-28');
  assert.equal(addDays('2026-12-31', 1), '2027-01-01');
  assert.equal(addDays('2026-03-28', 1), '2026-03-29');
  assert.equal(addDays('2026-03-29', 1), '2026-03-30');
  assert.equal(addDays('2026-10-24', 2), '2026-10-26');
});

test('monthBefore clamps to the month length', () => {
  assert.equal(monthBefore('2026-03-31'), '2026-02-28');
  assert.equal(monthBefore('2028-03-31'), '2028-02-29');
  assert.equal(monthBefore('2026-01-15'), '2025-12-15');
  assert.equal(monthBefore('2026-12-17'), '2026-11-17');
});

test('makeWhen shows only the time today, weekday and time otherwise', () => {
  const now = Date.parse('2026-12-17T10:00:00Z');
  const when = makeWhen('en-GB', tz, now);
  assert.equal(when('2026-12-17T20:15:00Z'), '21:15');
  assert.equal(when('2026-12-18T06:40:00Z'), 'Fri 07:40');
  // 23:30 UTC is already tomorrow in Warsaw.
  assert.equal(when('2026-12-17T23:30:00Z'), 'Fri 00:30');
});

test('invalid input renders a dash instead of throwing', () => {
  for (const bad of ['', 'not a date', Number.NaN]) {
    assert.equal(fmtTime(bad, 'en-GB', tz), DASH);
    assert.equal(fmtTimeSec(bad, 'en-GB', tz), DASH);
    assert.equal(fmtDay(bad, 'en-GB', tz), DASH);
    assert.equal(fmtDayTime(bad, 'en-GB', tz), DASH);
    assert.equal(dayKey(bad, tz), '');
  }
  assert.equal(makeWhen('en-GB', tz, Date.parse('2026-12-17T10:00:00Z'))('garbage'), DASH);
});

test('makeWhen takes today from the zone, not UTC', () => {
  // 23:30 UTC on the 17th is already the 18th in Warsaw.
  const when = makeWhen('en-GB', tz, Date.parse('2026-12-17T23:30:00Z'));
  assert.equal(when('2026-12-18T06:00:00Z'), '07:00');
  assert.equal(when('2026-12-17T22:00:00Z'), 'Thu 23:00');
});

test('times around the DST switches and midnight stay 24 h', () => {
  // 2026-03-29 01:00 UTC is 03:00 CEST; 2026-10-25 01:00 UTC is 02:00 CET.
  assert.equal(fmtTime('2026-03-29T01:00:00Z', 'en-GB', tz), '03:00');
  assert.equal(fmtTime('2026-10-25T01:00:00Z', 'en-GB', tz), '02:00');
  assert.equal(fmtTime('2026-12-17T23:00:00Z', 'en-US', tz), '00:00');
  assert.equal(fmtTimeSec('2026-12-17T23:00:00Z', 'pl-PL', tz), '00:00:00');
  assert.equal(dayKey('2026-03-28T23:30:00Z', tz), '2026-03-29');
});

test('addDays and monthBefore over leap days and year starts', () => {
  assert.equal(addDays('2028-02-28', 1), '2028-02-29');
  assert.equal(addDays('2026-01-01', -1), '2025-12-31');
  assert.equal(addDays('2026-12-17', 0), '2026-12-17');
  assert.equal(addDays('2026-12-17', 30), '2027-01-16');
  assert.equal(monthBefore('2026-05-31'), '2026-04-30');
  assert.equal(monthBefore('2026-01-31'), '2025-12-31');
  assert.equal(monthBefore('2028-02-29'), '2028-01-29');
});
