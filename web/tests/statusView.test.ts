import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { ChargePointInfo, ProfileStatus, StatusResponse } from '../src/types';
import { applyLine, buildStatusView, pendingRemainingMs, planLine, type Translate } from '../src/utils/statusView.ts';

const now = Date.parse('2026-12-17T04:30:00Z');
const ZERO = '0001-01-01T00:00:00Z';
const ago = (ms: number) => new Date(now - ms).toISOString();

const t: Translate = (key, vars) => {
  if (!vars) return key;
  const params = Object.keys(vars).sort().map((k) => `${k}=${vars[k]}`).join(',');
  return `${key}{${params}}`;
};
const fmt = { when: (iso: string) => `W(${iso.slice(11, 16)})` };

const measurements = (seenAgoMs: number, power = 10830) => {
  const m = (value: number, unit: string) => ({ value, unit, timestamp: '', seenAt: ago(seenAgoMs) });
  return {
    'Power.Active.Import': m(power, 'W'),
    'Energy.Active.Import.Register': m(2310, 'Wh'),
    'Voltage': m(237.4, 'V'),
    'Current.Import': m(45.83, 'A'),
    'Current.Offered': m(32, 'A'),
  };
};

const cp = (status: string | null, opts: { id?: string; tx?: number; seenAgoMs?: number; power?: number; bare?: boolean } = {}): ChargePointInfo => ({
  id: opts.id ?? 'CP1', connected: true, vendor: 'myenergi', model: 'Zappi',
  connectors: status === null ? [] : [{
    id: 1, status, transactionId: opts.tx ?? 0,
    measurements: opts.bare ? undefined : measurements(opts.seenAgoMs ?? 5_000, opts.power),
  }],
});

const status = (over: Partial<StatusResponse> = {}): StatusResponse => ({
  chargePoints: [cp('Available')], charging: false, mode: 'schedule',
  soc: 55, minSoc: 20, safeSoc: 40, socTarget: 80, normalTarget: 80,
  departureTime: '07:00', batteryAutonomy: 0, chargingStatus: 0, plugStatus: 0, chargingRemainingTime: 0,
  ...over,
});

const control = (over: Partial<ProfileStatus> = {}): ProfileStatus => ({
  inSync: true, writesLastHour: 1, writeBudget: 6, paused: false,
  desired: { allow: false, source: 'schedule' }, ...over,
});

const view = (s: Partial<StatusResponse> = {}, opts = {}) => buildStatusView(status(s), t, fmt, now, opts);

test('tone, icon and label per state', () => {
  const rows: [string | null, string, string, string, string][] = [
    ['Available', 'unplugged', 'neutral', 'plug', 'charger.stateUnplugged'],
    ['Preparing', 'plugged', 'info', 'plug-in', 'charger.statePlugged'],
    ['Charging', 'charging', 'success', 'bolt', 'charger.stateCharging'],
    ['SuspendedEVSE', 'pausedGap', 'info', 'clock', 'charger.statePausedGap'],
    ['SuspendedEV', 'pausedEV', 'info', 'pause', 'charger.statePaused'],
    ['Faulted', 'error', 'danger', 'alert', 'charger.stateFault'],
    ['Unavailable', 'offline', 'warning', 'unlink', 'charger.stateUnavailable'],
  ];
  for (const [connStatus, state, tone, icon, label] of rows) {
    // tx 0 keeps the meter from overriding the status string.
    const p = view({ chargePoints: [cp(connStatus, { power: connStatus === 'Charging' ? 10830 : 0 })] }).primary;
    assert.deepEqual([p.state, p.tone, p.icon, p.label], [state, tone, icon, label], String(connStatus));
  }
  const none = view({ chargePoints: [] }).primary;
  assert.deepEqual([none.state, none.tone, none.icon, none.label, none.id], ['none', 'neutral', 'unlink', 'charger.noChargers', '']);
  const loading = view({}, { loading: true }).primary;
  assert.deepEqual([loading.state, loading.tone, loading.icon, loading.label], ['loading', 'neutral', 'clock', 'common.loading']);
});

test('no charge points and a connector-less charge point have empty metrics', () => {
  for (const chargePoints of [[], [cp(null)]]) {
    const p = view({ chargePoints }).primary;
    assert.equal(p.power, null);
    assert.deepEqual(p.metrics.map((m) => m.id), ['meter', 'voltage', 'current', 'offered']);
    assert.deepEqual(p.metrics.map((m) => m.value), [null, null, null, null]);
    assert.deepEqual(p.metrics.map((m) => m.label), ['charger.meter', 'charger.voltage', 'charger.current', 'charger.offered']);
  }
  assert.equal(view({ chargePoints: [cp(null)] }).primary.state, 'unplugged');
});

test('charging row formats every value', () => {
  const p = view({ chargePoints: [cp('Charging', { tx: 7 })] }).primary;
  assert.equal(p.power, '10.83 kW');
  assert.deepEqual(p.metrics.map((m) => m.value), ['2.31 kWh', '237 V', '45.8 A', '32.0 A']);
  assert.equal(p.hardware, 'myenergi Zappi');
  assert.equal(p.showId, false);
});

test('Go zero times never render as times in the apply line', () => {
  const paused = applyLine(control({ desired: { allow: false, nextStart: ZERO, source: 'schedule' } }), t, fmt);
  assert.equal(paused?.intent, 'apply.paused');
  const charging = applyLine(control({ desired: { allow: true, allowEnd: ZERO, source: 'schedule' } }), t, fmt);
  assert.equal(charging?.intent, 'apply.chargingNow');
  const until = applyLine(control({ desired: { allow: false, nextStart: '2026-12-17T22:00:00Z', source: 'schedule' } }), t, fmt);
  assert.equal(until?.intent, 'apply.pausedUntil{time=W(22:00)}');
  const allowUntil = applyLine(control({ desired: { allow: true, allowEnd: '2026-12-17T05:00:00Z', source: 'schedule' } }), t, fmt);
  assert.equal(allowUntil?.intent, 'apply.chargingUntil{time=W(05:00)}');
  const forced = applyLine(control({ desired: { allow: true, allowEnd: '2026-12-17T05:00:00Z', source: 'force' } }), t, fmt);
  assert.equal(forced?.intent, 'apply.chargingNow');
  assert.equal(applyLine(undefined, t, fmt), null);
});

test('plan line shows the override sentence outside schedule mode', () => {
  assert.deepEqual(planLine(status({ mode: 'off', planMode: 'charge' }), t, fmt), { text: 'plan.modeOff', tone: 'warning' });
  assert.deepEqual(planLine(status({ mode: 'force', planMode: 'wait' }), t, fmt), { text: 'plan.modeForce', tone: 'warning' });
  assert.equal(planLine(status(), t, fmt), null);
});

test('plan line sentences in schedule mode', () => {
  const s = (over: Partial<StatusResponse>) => planLine(status(over), t, fmt);
  assert.deepEqual(s({ planMode: 'charge', schedule: { slots: [], cost: 0, energy: 0, deadline: '', target: 90, readyBy: '2026-12-17T06:00:00Z' } }),
    { text: 'plan.charge{target=90,time=W(06:00)}', tone: 'neutral' });
  assert.deepEqual(s({ planMode: 'charge', schedule: { slots: [], cost: 0, energy: 0, deadline: '', readyBy: ZERO } }),
    { text: 'plan.charge{target=80,time=07:00}', tone: 'neutral' });
  assert.deepEqual(s({ planMode: 'wait' }), { text: 'plan.wait{safe=40,soc=55}', tone: 'neutral' });
  assert.deepEqual(s({ planMode: 'trip', tripReadyBy: '2026-12-18T05:00:00Z', socTarget: 100 }),
    { text: 'plan.trip{target=100,time=W(05:00)}', tone: 'neutral' });
  assert.deepEqual(s({ planMode: 'floor' }), { text: 'plan.floor{min=20}', tone: 'warning' });
  assert.deepEqual(s({ planMode: 'full' }), { text: 'plan.full', tone: 'neutral' });
  assert.deepEqual(s({ planMode: 'paused' }), { text: 'plan.paused', tone: 'warning' });
  assert.deepEqual(s({ planMode: 'noRates' }), { text: 'plan.noRates', tone: 'warning' });
  assert.deepEqual(s({ schedule: { slots: [], cost: 0, energy: 0, deadline: '', mode: 'wait' } }),
    { text: 'plan.wait{safe=40,soc=55}', tone: 'neutral' });
});

test('full with a cheap fill uses plan.fillActive unless a trip is active', () => {
  assert.deepEqual(planLine(status({ planMode: 'full', fillActive: true, socTarget: 92.4 }), t, fmt),
    { text: 'plan.fillActive{target=92}', tone: 'neutral' });
  assert.equal(planLine(status({ planMode: 'full', fillActive: true, tripActive: true }), t, fmt)?.text, 'plan.full');
});

test('pausedGap reads as plain paused outside schedule mode', () => {
  const gap = [cp('SuspendedEVSE')];
  assert.equal(view({ chargePoints: gap }).primary.label, 'charger.statePausedGap');
  assert.equal(view({ chargePoints: gap, mode: 'off' }).primary.label, 'charger.statePaused');
  assert.equal(view({ chargePoints: gap, mode: 'force' }).primary.label, 'charger.statePaused');
});

test('attention raises the block tone to warning but keeps danger', () => {
  const attention = control({ attention: 'stuck' });
  assert.equal(view({ chargePoints: [cp('Preparing')] }).tone, 'info');
  assert.equal(view({ chargePoints: [cp('Preparing')], control: attention }).tone, 'warning');
  assert.equal(view({ chargePoints: [cp('Faulted')], control: attention }).tone, 'danger');
  assert.deepEqual(applyLine(attention, t, fmt), { text: 'apply.attention', tone: 'warning', intent: '', sync: '' });
});

test('waitingForCar values and noCar', () => {
  assert.deepEqual(applyLine(control({ waitingForCar: 'unplugged' }), t, fmt),
    { text: 'apply.carUnplugged', tone: 'warning', intent: '', sync: '' });
  for (const w of ['unconfirmed', 'no_data'] as const) {
    assert.deepEqual(applyLine(control({ waitingForCar: w }), t, fmt),
      { text: 'apply.waitingCar', tone: 'info', intent: '', sync: '' }, w);
  }
  const noCar = applyLine(control({ noCar: true, inSync: false }), t, fmt);
  assert.deepEqual(noCar, { text: 'apply.paused', tone: 'neutral', intent: 'apply.paused', sync: '' });
});

test('sync branches', () => {
  const retry = '2026-12-17T05:10:00Z';
  const backoff = '2026-12-17T05:20:00Z';
  const op = (outcome: NonNullable<ProfileStatus['lastOp']>['outcome'], at = '2026-12-17T04:29:00Z') =>
    ({ kind: 'window' as const, source: 'schedule', user: false, at, outcome, periods: 1, validTo: '' });
  const a = (over: Partial<ProfileStatus>) => applyLine(control(over), t, fmt);

  assert.deepEqual(a({ inSync: false, lastOp: op('refused'), nextAllowedAt: retry, backoffUntil: backoff }), {
    text: 'apply.paused · apply.refused{time=W(05:10)}', tone: 'warning',
    intent: 'apply.paused', sync: 'apply.refused{time=W(05:10)}',
  });
  assert.equal(a({ inSync: false, lastOp: op('refused'), nextAllowedAt: ZERO, backoffUntil: backoff })?.sync,
    'apply.refused{time=W(05:20)}');
  assert.deepEqual(a({ inSync: false, lastOp: op('noReply'), backoffUntil: backoff }),
    { text: 'apply.paused · apply.timeout{time=W(05:20)}', tone: 'warning', intent: 'apply.paused', sync: 'apply.timeout{time=W(05:20)}' });
  assert.deepEqual(a({ inSync: false, deferredWhy: 'budget', nextAllowedAt: retry }),
    { text: 'apply.paused · apply.rateLimited{time=W(05:10)}', tone: 'warning', intent: 'apply.paused', sync: 'apply.rateLimited{time=W(05:10)}' });
  // Without a valid retry time every branch falls back to sending.
  assert.deepEqual(a({ inSync: false, lastOp: op('refused'), nextAllowedAt: ZERO }),
    { text: 'apply.paused · apply.sending', tone: 'neutral', intent: 'apply.paused', sync: 'apply.sending' });
  assert.equal(a({ inSync: false })?.sync, 'apply.sending');
  assert.deepEqual(a({ lastOp: op('accepted') }),
    { text: 'apply.paused · apply.applied{time=W(04:29)}', tone: 'neutral', intent: 'apply.paused', sync: 'apply.applied{time=W(04:29)}' });
  assert.equal(a({ lastOp: op('accepted', ZERO) })?.sync, '');
  assert.equal(a({ lastOp: op('refused') })?.text, 'apply.paused');
});

test('stale readings are hidden in a paused state, the meter stays', () => {
  const p = view({ chargePoints: [cp('SuspendedEV', { tx: 7, seenAgoMs: 120_000, power: 0 })] }).primary;
  assert.equal(p.power, null);
  assert.deepEqual(p.metrics.map((m) => m.value), ['2.31 kWh', null, null, null]);
  const fresh = view({ chargePoints: [cp('SuspendedEV', { tx: 7, power: 0 })] }).primary;
  assert.equal(fresh.power, '0 W');
  assert.deepEqual(fresh.metrics.map((m) => m.value), ['2.31 kWh', '237 V', '45.8 A', '32.0 A']);
});

test('plugged shows the meter only with a transaction or while Finishing', () => {
  assert.equal(view({ chargePoints: [cp('Preparing', { power: 0 })] }).primary.metrics[0].value, null);
  assert.equal(view({ chargePoints: [cp('Preparing', { tx: 7, power: 0 })] }).primary.metrics[0].value, '2.31 kWh');
  assert.equal(view({ chargePoints: [cp('Finishing', { power: 0 })] }).primary.metrics[0].value, '2.31 kWh');
});

test('charging primary falls back to control power and offered current', () => {
  const stale = cp('Charging', { tx: 7, seenAgoMs: 120_000 });
  const p = view({ chargePoints: [stale], control: control({ powerW: 7200, offeredA: 16 }) }).primary;
  assert.equal(p.power, '7.20 kW');
  assert.deepEqual(p.metrics.map((m) => m.value), ['2.31 kWh', '237 V', '45.8 A', '16.0 A']);
  const noControl = view({ chargePoints: [stale] }).primary;
  assert.equal(noControl.power, '10.83 kW');
  const fresh = view({ chargePoints: [cp('Charging', { tx: 7 })], control: control({ powerW: 7200 }) }).primary;
  assert.equal(fresh.power, '10.83 kW');
});

test('two charge points: ids shown, primary chosen by primaryId', () => {
  const v = view({ chargePoints: [cp('Available', { id: 'A' }), cp('Charging', { id: 'B', tx: 3 })] }, { primaryId: 'B' });
  assert.equal(v.primary.id, 'B');
  assert.deepEqual(v.others.map((o) => o.id), ['A']);
  assert.equal(v.primary.showId, true);
  assert.equal(v.others[0].showId, true);
  const first = view({ chargePoints: [cp('Available', { id: 'A' }), cp('Charging', { id: 'B' })] }, { primaryId: 'X' });
  assert.equal(first.primary.id, 'A');
});

test('title, mode and pending mode', () => {
  assert.equal(view({}, { chargerName: '  Garage  ' }).title, 'Garage');
  assert.equal(view({}, { chargerName: '   ' }).title, 'charger.heading');
  assert.deepEqual(view({ mode: 'off', pendingMode: 'force', pendingModeApplyAt: '2026-12-17T04:30:03Z' }).mode,
    { value: 'off', pending: 'force', applyAt: '2026-12-17T04:30:03Z' });
  assert.deepEqual(view({ mode: 'off', pendingMode: 'off', pendingModeApplyAt: ZERO }).mode,
    { value: 'off', pending: null, applyAt: null });
});

test('pendingRemainingMs', () => {
  assert.equal(pendingRemainingMs(undefined, now), 3000);
  assert.equal(pendingRemainingMs(null, now), 3000);
  assert.equal(pendingRemainingMs(ZERO, now), 3000);
  assert.equal(pendingRemainingMs('nope', now), 3000);
  assert.equal(pendingRemainingMs(ago(10_000), now), 300);
  assert.equal(pendingRemainingMs(new Date(now + 60_000).toISOString(), now), 3500);
  assert.equal(pendingRemainingMs(new Date(now + 2_000).toISOString(), now), 2000);
});

test('budget tone turns warning at the budget', () => {
  assert.equal(view().budget, null);
  assert.deepEqual(view({ control: control({ writesLastHour: 5, writeBudget: 6 }) }).budget,
    { text: 'apply.writes{budget=6,writes=5}', tone: 'neutral' });
  assert.equal(view({ control: control({ writesLastHour: 6, writeBudget: 6 }) }).budget?.tone, 'warning');
});

test('a charging primary with no readings yet still falls back to control values', () => {
  const bare = cp('Charging', { tx: 7, bare: true });
  const p = view({ chargePoints: [bare], control: control({ powerW: 3600, offeredA: 16 }) }).primary;
  assert.equal(p.power, '3.60 kW');
  assert.deepEqual(p.metrics.map((m) => m.value), [null, null, null, '16.0 A']);
  assert.equal(view({ chargePoints: [bare] }).primary.power, null);
});

test('control values are used only for a charging primary', () => {
  const c = control({ powerW: 7200, offeredA: 16 });
  const paused = view({ chargePoints: [cp('SuspendedEV', { tx: 7, seenAgoMs: 120_000 })], control: c }).primary;
  assert.equal(paused.power, null);
  assert.equal(paused.metrics[3].value, null);
  const v = view({ chargePoints: [cp('Charging', { id: 'A', tx: 1, seenAgoMs: 120_000 }), cp('Charging', { id: 'B', tx: 2, seenAgoMs: 120_000 })], control: c },
    { primaryId: 'A' });
  assert.equal(v.primary.power, '7.20 kW');
  assert.equal(v.others[0].power, '10.83 kW');
  assert.equal(v.others[0].metrics[3].value, '32.0 A');
});

test('unplugged, fault and offline rows never show readings, even fresh ones', () => {
  for (const s of ['Available', 'Faulted', 'Unavailable']) {
    const p = view({ chargePoints: [cp(s, { tx: 7, power: 0 })] }).primary;
    assert.equal(p.power, null, s);
    assert.deepEqual(p.metrics.map((m) => m.value), [null, null, null, null], s);
  }
  const disconnected = view({ chargePoints: [{ ...cp(null), connected: false }] }).primary;
  assert.equal(disconnected.state, 'offline');
  assert.deepEqual(disconnected.metrics.map((m) => m.value), [null, null, null, null]);
});

test('plugged shows fresh readings only; a reading without seenAt is not fresh', () => {
  const fresh = view({ chargePoints: [cp('Preparing', { power: 0 })] }).primary;
  assert.equal(fresh.power, '0 W');
  assert.deepEqual(fresh.metrics.map((m) => m.value), [null, '237 V', '45.8 A', '32.0 A']);
  const stale = view({ chargePoints: [cp('Finishing', { seenAgoMs: 61_000, power: 0 })] }).primary;
  assert.equal(stale.power, null);
  assert.deepEqual(stale.metrics.map((m) => m.value), ['2.31 kWh', null, null, null]);
  const unseen = cp('SuspendedEVSE', { tx: 7, power: 0 });
  for (const x of Object.values(unseen.connectors[0].measurements ?? {})) delete x.seenAt;
  const p = view({ chargePoints: [unseen] }).primary;
  assert.equal(p.power, null);
  assert.deepEqual(p.metrics.map((m) => m.value), ['2.31 kWh', null, null, null]);
});

test('metered state wins: low fresh power during a transaction is a gap, high power is charging', () => {
  const gap = view({ chargePoints: [cp('Charging', { tx: 7, power: 100 })] }).primary;
  assert.deepEqual([gap.state, gap.icon, gap.power], ['pausedGap', 'clock', '100 W']);
  const charging = view({ chargePoints: [cp('Preparing', { tx: 7, power: 7200 })] }).primary;
  assert.deepEqual([charging.state, charging.tone, charging.power], ['charging', 'success', '7.20 kW']);
});

test('loading wins over charge points and keeps the panel anatomy', () => {
  const v = view({ chargePoints: [cp('Charging', { tx: 7 })] }, { loading: true });
  assert.equal(v.primary.state, 'loading');
  assert.equal(v.primary.metrics.length, 4);
  assert.deepEqual(v.others, []);
  assert.equal(v.primary.hardware, '');
  assert.equal(view({ chargePoints: [], control: control({ attention: 'x' }) }).tone, 'warning');
  assert.equal(view({ chargePoints: [{ ...cp('Available'), vendor: '', model: 'Zappi' }] }).primary.hardware, 'Zappi');
});

test('apply line precedence: attention, then waiting for the car, then intent', () => {
  assert.equal(applyLine(control({ attention: 'x', waitingForCar: 'unplugged' }), t, fmt)?.text, 'apply.attention');
  assert.equal(applyLine(control({ waitingForCar: 'no_data', inSync: false, desired: { allow: true, source: 'force' } }), t, fmt)?.text,
    'apply.waitingCar');
  assert.equal(applyLine(control({ desired: { allow: true, source: 'schedule' } }), t, fmt)?.intent, 'apply.chargingNow');
  assert.equal(applyLine(control({ desired: { allow: false, nextStart: 'garbage', source: 'off' } }), t, fmt)?.intent, 'apply.paused');
  const op = { kind: 'hold' as const, source: 'off', user: true, at: '', outcome: 'noReply' as const, periods: 0, validTo: '' };
  assert.equal(applyLine(control({ inSync: false, lastOp: op, nextAllowedAt: ZERO, backoffUntil: ZERO }), t, fmt)?.sync, 'apply.sending');
  assert.equal(applyLine(control({ inSync: false, deferredWhy: 'spacing', nextAllowedAt: '2026-12-17T05:10:00Z' }), t, fmt)?.sync,
    'apply.sending');
});

test('plan line fallbacks for times and targets', () => {
  const s = (over: Partial<StatusResponse>) => planLine(status(over), t, fmt);
  const sched = { slots: [], cost: 0, energy: 0, deadline: '', readyBy: '2026-12-18T06:00:00Z', target: 90 };
  assert.equal(s({ planMode: 'trip', tripReadyBy: ZERO, socTarget: 0, schedule: sched })?.text, 'plan.trip{target=90,time=W(06:00)}');
  assert.equal(s({ planMode: 'trip', socTarget: 0 })?.text, 'plan.trip{target=0,time=07:00}');
  assert.equal(s({ planMode: 'full', fillActive: true, tripReadyBy: '2026-12-18T05:00:00Z' })?.text, 'plan.full');
  assert.equal(s({ planMode: 'full', fillActive: false })?.text, 'plan.full');
  // planMode wins over the schedule's mode.
  assert.equal(s({ planMode: 'floor', schedule: { ...sched, mode: 'wait' } })?.text, 'plan.floor{min=20}');
  assert.equal(buildStatusView(status({ mode: 'force', planMode: 'charge' }), t, fmt, now).plan?.text, 'plan.modeForce');
});
