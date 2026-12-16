import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chargePointState } from '../src/utils/chargerState.ts';

const now = Date.parse('2026-12-01T04:30:00Z');
const cp = (status: string, powerW?: number, seenAgoMs = 5_000) => ({
  id: 'CP', connected: true,
  connectors: [{ id: 1, status, transactionId: 104,
    measurements: powerW === undefined ? {} : { 'Power.Active.Import': {
      value: powerW, unit: 'W', timestamp: '', seenAt: new Date(now - seenAgoMs).toISOString() } } }],
}) as never;

test('stale Preparing status while the meter shows power reads as charging', () => {
  assert.equal(chargePointState(cp('Preparing', 10800), now), 'charging');
});

test('Charging status with no power reads as paused', () => {
  assert.equal(chargePointState(cp('Charging', 0), now), 'pausedGap');
});

test('old meter data falls back to the status', () => {
  assert.equal(chargePointState(cp('Preparing', 10800, 5 * 60_000), now), 'plugged');
  assert.equal(chargePointState(cp('SuspendedEVSE'), now), 'pausedGap');
});
