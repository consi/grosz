import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  DASH, fmtAmps, fmtEnergyWh, fmtKwh, fmtMoney, fmtPower, fmtPrice, fmtVolts, isEmptyJson, prettyJson,
} from '../src/utils/format.ts';

test('DASH is an en dash', () => {
  assert.equal(DASH, '–');
});

test('energy switches to kWh from 1000 Wh', () => {
  assert.equal(fmtEnergyWh(310), '310 Wh');
  assert.equal(fmtEnergyWh(999.4), '999 Wh');
  assert.equal(fmtEnergyWh(1000), '1.00 kWh');
  assert.equal(fmtEnergyWh(2310), '2.31 kWh');
});

test('units and digits', () => {
  assert.equal(fmtKwh(10.84), '10.8 kWh');
  assert.equal(fmtKwh(10.84, 2), '10.84 kWh');
  assert.equal(fmtMoney(10.666), '10.67 PLN');
  assert.equal(fmtMoney(10.666, 1), '10.7 PLN');
  assert.equal(fmtPrice(1.1491), '1.149');
  assert.equal(fmtVolts(237.4), '237 V');
  assert.equal(fmtAmps(45.83), '45.8 A');
  assert.equal(fmtAmps(16, 0), '16 A');
  assert.equal(fmtPower(10830), '10.83 kW');
  assert.equal(fmtPower(310), '310 W');
});

test('prettyJson re-parses JSON strings', () => {
  assert.equal(prettyJson(undefined), '');
  assert.equal(prettyJson({ a: 1 }), '{\n  "a": 1\n}');
  assert.equal(prettyJson('{"a":[1]}'), '{\n  "a": [\n    1\n  ]\n}');
  // A string that is not JSON is shown as is, like the log views always did.
  assert.equal(prettyJson('plain'), 'plain');
  assert.equal(prettyJson('"quoted"'), '"quoted"');
  assert.equal(prettyJson('[]'), '[]');
  assert.equal(prettyJson(null), 'null');
});

test('isEmptyJson', () => {
  for (const v of [null, undefined, '', {}, []]) assert.equal(isEmptyJson(v), true, JSON.stringify(v));
  for (const v of [0, false, 'x', { a: 1 }, [0]]) assert.equal(isEmptyJson(v), false, JSON.stringify(v));
});

test('prettyJson never throws', () => {
  const circular: Record<string, unknown> = {};
  circular.self = circular;
  assert.equal(prettyJson(circular), '[object Object]');
  assert.equal(prettyJson(10n), '10');
  assert.equal(prettyJson(() => 1), '');
});

test('negative and zero values keep their unit', () => {
  assert.equal(fmtEnergyWh(-1500), '-1.50 kWh');
  assert.equal(fmtEnergyWh(0), '0 Wh');
  assert.equal(fmtPower(-2500), '-2.50 kW');
});
