import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  barGeometry, barPath, buildHours, chartReducer, eventGlyphs, eventsInHour, hourActions, niceTicks, panBy,
  percentile, plotBands, presetLabel, presetWindow, priceMix, priceMixCss, resolveView, scheduledBands,
  scheduledRanges, slotAtTime, slotAtX, stickyRound, twoFingerWindow, usageBars, usageByHour, visibleStats,
  windowRange, xLabels, zoomAround,
  type ChartState, type Hour, type Rect,
} from '../src/utils/priceChart.ts';

const TZ = 'Europe/Warsaw';
const H = 3_600_000;

function ratesFrom(startIso: string, count: number, price = (i: number) => i / 10) {
  const t0 = Date.parse(startIso);
  return Array.from({ length: count }, (_, i) => ({
    start: new Date(t0 + i * H).toISOString(),
    end: new Date(t0 + (i + 1) * H).toISOString(),
    price: price(i),
  }));
}

// 2026-12-16 00:00 Warsaw is 2026-12-15T23:00Z; 48 hours covers 16 and 17 Dec.
const twoDays = () => buildHours(ratesFrom('2026-12-15T23:00:00Z', 48), TZ);

test('percentile interpolates between sorted values', () => {
  const v = [1, 2, 3, 4, 5];
  assert.equal(percentile(v, 0), 1);
  assert.equal(percentile(v, 1), 5);
  assert.equal(percentile(v, 0.5), 3);
  assert.equal(percentile(v, 0.125), 1.5);
  assert.equal(percentile([7], 0.3), 7);
});

test('priceMix follows the position maths of the old priceColor', () => {
  assert.deepEqual(priceMix(1, 1, 1, 1), { side: 'high', t: 0 });
  assert.deepEqual(priceMix(0.5, 1, 1, 1), { side: 'low', t: 0 });
  assert.deepEqual(priceMix(2, 1, 1, 1), { side: 'high', t: 1 });
  assert.deepEqual(priceMix(-1, 0, 1, 2), { side: 'low', t: 0 });
  assert.deepEqual(priceMix(9, 0, 1, 2), { side: 'high', t: 1 });
  assert.deepEqual(priceMix(1, 0, 1, 2), { side: 'high', t: 0 });
  assert.deepEqual(priceMix(0.25, 0, 1, 2), { side: 'low', t: 0.25 });
  assert.deepEqual(priceMix(1.5, 0, 1, 2), { side: 'high', t: 0.5 });
  assert.equal(priceMixCss({ side: 'low', t: 0.37 }), 'color-mix(in oklch, var(--price-mid) 37%, var(--price-low))');
  assert.equal(priceMixCss({ side: 'high', t: 1 }), 'color-mix(in oklch, var(--price-high) 100%, var(--price-mid))');
});

test('buildHours gives 23 and 25 slots on Warsaw DST days', () => {
  const spring = buildHours(ratesFrom('2026-03-28T23:00:00Z', 23), TZ);
  assert.equal(spring.length, 23);
  assert.ok(spring.every((h) => h.dayKey === '2026-03-29'));
  assert.deepEqual(spring.slice(0, 4).map((h) => h.hour), [0, 1, 3, 4]);

  const autumn = buildHours(ratesFrom('2026-10-24T22:00:00Z', 25), TZ);
  assert.equal(autumn.length, 25);
  assert.ok(autumn.every((h) => h.dayKey === '2026-10-25'));
  assert.deepEqual(autumn.slice(0, 5).map((h) => h.hour), [0, 1, 2, 2, 3]);
});

test('buildHours sorts and keeps gaps of missing hours', () => {
  const rates = ratesFrom('2026-12-15T23:00:00Z', 6);
  const hours = buildHours([rates[5], rates[0], rates[1], rates[3], rates[4]], TZ);
  assert.deepEqual(hours.map((h) => h.hour), [0, 1, 3, 4, 5]);
  assert.equal(hours[0].dayKey, '2026-12-16');
});

test('slotAtTime: inside a slot, inside a gap, outside the data', () => {
  const rates = ratesFrom('2026-12-15T23:00:00Z', 4);
  const hours = buildHours([rates[0], rates[1], rates[3]], TZ);
  assert.equal(slotAtTime(hours, hours[0].startMs + H / 4), 0.25);
  assert.equal(slotAtTime(hours, hours[1].startMs + H / 2), 1.5);
  assert.equal(slotAtTime(hours, hours[1].endMs + H / 2), 2);
  assert.equal(slotAtTime(hours, hours[2].endMs), 3);
  assert.equal(slotAtTime(hours, hours[0].startMs - 1), null);
  assert.equal(slotAtTime(hours, hours[2].endMs + 1), null);
  assert.equal(slotAtTime([], 0), null);
});

test('next24 starts two slots before now and clamps at the data end', () => {
  const hours = twoDays();
  const now = hours[10].startMs + 600_000;
  assert.deepEqual(presetWindow('next24', hours, now, TZ), { start: 8, span: 24 });
  assert.deepEqual(presetWindow('next24', hours, hours[40].startMs, TZ), { start: 24, span: 24 });
  assert.deepEqual(presetWindow('next24', hours, hours[1].startMs, TZ), { start: 0, span: 24 });
  assert.deepEqual(presetWindow('next24', hours, hours[47].endMs + 5 * H, TZ), { start: 24, span: 24 });
  const short = hours.slice(0, 10);
  assert.deepEqual(presetWindow('next24', short, hours[5].startMs, TZ), { start: 0, span: 10 });
});

test('today and tomorrow presets follow the local day', () => {
  const hours = twoDays();
  const now = hours[10].startMs;
  assert.deepEqual(presetWindow('today', hours, now, TZ), { start: 0, span: 24 });
  assert.deepEqual(presetWindow('tomorrow', hours, now, TZ), { start: 24, span: 24 });
  assert.equal(presetWindow('tomorrow', hours.slice(0, 24), now, TZ), null);
  assert.deepEqual(resolveView({ kind: 'preset', id: 'tomorrow' }, hours.slice(0, 24), now, TZ), { start: 0, span: 24 });
  assert.deepEqual(presetWindow('all', hours, now, TZ), { start: 0, span: 48 });
});

test('custom views resolve to overlapping slots, or all when aged out', () => {
  const hours = twoDays();
  const now = hours[0].startMs;
  const custom = { kind: 'custom' as const, startMs: hours[5].startMs + 1, endMs: hours[9].startMs };
  assert.deepEqual(resolveView(custom, hours, now, TZ), { start: 5, span: 4 });
  const aged = { kind: 'custom' as const, startMs: hours[0].startMs - 10 * H, endMs: hours[0].startMs - 5 * H };
  assert.deepEqual(resolveView(aged, hours, now, TZ), { start: 0, span: 48 });
  assert.deepEqual(windowRange(hours, { start: 5, span: 4 }), { startMs: hours[5].startMs, endMs: hours[8].endMs });
});

test('zoomAround keeps the anchor slot under the cursor and clamps', () => {
  let seed = 12345;
  const rnd = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
  let checkedAnchor = 0;
  for (let i = 0; i < 5000; i++) {
    const total = 1 + Math.floor(rnd() * 96);
    const anchor = rnd() * total;
    const frac = rnd() * 0.9999;
    const spanF = rnd() * total * 1.5;
    const minSpan = rnd() < 0.5 ? 1 : 6;
    const w = zoomAround(total, anchor, frac, spanF, minSpan);
    assert.ok(Number.isInteger(w.start) && Number.isInteger(w.span));
    assert.ok(w.span >= Math.min(minSpan, total) && w.span <= total);
    assert.ok(w.start >= 0 && w.start + w.span <= total);
    const unclamped = anchor - frac * w.span >= 1 && anchor + (1 - frac) * w.span <= total - 1;
    if (unclamped) {
      checkedAnchor++;
      assert.equal(w.start + Math.floor(frac * w.span), Math.floor(anchor), `case ${i}`);
    }
  }
  assert.ok(checkedAnchor > 1000);
});

test('panBy clamps to the data', () => {
  assert.deepEqual(panBy({ start: 10, span: 6 }, 3, 48), { start: 13, span: 6 });
  assert.deepEqual(panBy({ start: 10, span: 6 }, -30, 48), { start: 0, span: 6 });
  assert.deepEqual(panBy({ start: 40, span: 6 }, 30, 48), { start: 42, span: 6 });
});

test('stickyRound has hysteresis', () => {
  assert.equal(stickyRound(10.6, 10), 10);
  assert.equal(stickyRound(10.74, 10), 10);
  assert.equal(stickyRound(10.76, 10), 11);
  assert.equal(stickyRound(9.3, 10), 10);
  assert.equal(stickyRound(9.2, 10), 9);
  assert.equal(stickyRound(10.6, 10, 0), 11);
});

test('twoFingerWindow: pure pan versus pure pinch', () => {
  const current = { start: 10, span: 12 };
  const plotW = 240;
  const anchor = current.start + (120 / plotW) * current.span; // centroid at 120
  const start = { anchor, span0: 12, d0: 100 };
  // Pan: distance unchanged, centroid moves left by two slots worth (40 px).
  assert.deepEqual(twoFingerWindow(start, 80, 100, plotW, 48, current), { start: 12, span: 12 });
  // Pinch: centroid unchanged, fingers twice as far apart.
  const zoomed = twoFingerWindow(start, 120, 200, plotW, 48, current);
  assert.equal(zoomed.span, 6);
  assert.equal(zoomed.start + Math.floor(0.5 * zoomed.span), Math.floor(anchor));
  // Pinch in: clamped to the data.
  assert.deepEqual(twoFingerWindow(start, 120, 10, plotW, 48, current), { start: 0, span: 48 });
});

test('niceTicks: 3 to 6 nice ticks including 0', () => {
  const cases: [number, number][] = [[0.906, 1.897], [-0.3, 1.2], [-2, -0.5], [0.5, 0.5], [0, 0], [0.01, 0.013], [-120, 900], [1.3, 1.3]];
  for (const [lo, hi] of cases) {
    const r = niceTicks(lo, hi);
    assert.ok(r.ticks.length >= 3 && r.ticks.length <= 6, `${lo}..${hi}: ${r.ticks}`);
    assert.ok(r.ticks.includes(0), `${lo}..${hi}: ${r.ticks}`);
    assert.ok(r.min <= Math.min(lo, 0) && r.max >= Math.max(hi, 0), `${lo}..${hi}: ${r.ticks}`);
    const step = r.ticks[1] - r.ticks[0];
    const mant = step / 10 ** Math.floor(Math.log10(step));
    assert.ok([1, 2, 2.5, 5].some((m) => Math.abs(m - mant) < 1e-9), `${lo}..${hi}: step ${step}`);
  }
  assert.deepEqual(niceTicks(0.906, 1.897).ticks, [0, 0.5, 1, 1.5, 2]);
  assert.deepEqual(niceTicks(0, 0).ticks, [0, 0.25, 0.5, 0.75, 1]);
});

test('plotBands: heights sum to h, no overlap, only the price band flexes', () => {
  for (const [h, usage, compact] of [[360, true, false], [300, true, true], [360, false, false], [500, true, false]] as const) {
    const b = plotBands(400, h, { usage, compact });
    const parts = [b.price, b.events, ...(b.usage ? [b.usage] : []), b.axis];
    assert.equal(8 + parts.reduce((s, r) => s + r.h, 0), h);
    for (let i = 1; i < parts.length; i++) assert.equal(parts[i].y, parts[i - 1].y + parts[i - 1].h);
    assert.equal(b.events.h, 14);
    assert.equal(b.axis.h, 30);
    assert.equal(b.usage?.h ?? null, usage ? (compact ? 46 : 56) : null);
    assert.equal(b.price.x, 44);
    assert.equal(b.price.w, 400 - 52);
    assert.equal(b.plot.y, b.price.y);
    assert.equal(b.plot.y + b.plot.h, b.axis.y);
  }
  assert.equal(plotBands(400, 360, { usage: false, compact: false }).price.h, 360 - 8 - 14 - 30);
});

test('slotAtX inverts barGeometry and clamps', () => {
  const band: Rect = { x: 44, y: 8, w: 348, h: 200 };
  for (const win of [{ start: 0, span: 48 }, { start: 7, span: 13 }, { start: 3, span: 1 }, { start: 0, span: 200 }]) {
    const g = barGeometry(win, band);
    assert.ok(g.barW >= 1 && g.barW <= 24);
    for (let s = win.start; s < win.start + win.span; s++) {
      assert.equal(slotAtX(g.x(s) + g.barW / 2, band, win), s);
    }
    assert.equal(slotAtX(0, band, win), win.start);
    assert.equal(slotAtX(1000, band, win), win.start + win.span - 1);
  }
});

test('barPath closes for positive and negative bars', () => {
  const up = barPath(10, 8, 100, 40, 3);
  const down = barPath(10, 8, 100, 140, 3);
  for (const p of [up, down, barPath(10, 8, 100, 100, 3), barPath(10, 8, 100, 99, 3)]) {
    assert.match(p, /^M.*Z$/);
    assert.ok(!p.includes('NaN'));
  }
  assert.ok(up.startsWith('M10,100V43A'));
  assert.ok(down.startsWith('M10,100V137A'));
});

test('xLabels: clock-aligned steps and date flags at day changes', () => {
  const hours = twoDays();
  const wide = xLabels(hours, { start: 0, span: 48 }, 30);
  assert.equal(wide.length, 48);
  const narrow = xLabels(hours, { start: 0, span: 48 }, 7);
  const hoursOnly = narrow.filter((l) => !l.date).map((l) => hours[l.slot].hour);
  assert.ok(hoursOnly.every((h) => h % 4 === 0));
  assert.deepEqual(narrow.filter((l) => l.date).map((l) => l.slot), [0, 24]);
  const mid = xLabels(hours, { start: 13, span: 20 }, 14);
  assert.deepEqual(mid.filter((l) => l.date).map((l) => l.slot), [13, 24]);
  assert.equal(mid[0].text, '13');
  assert.ok(mid.filter((l) => !l.date).every((l) => hours[l.slot].hour % 2 === 0));
  assert.ok(!mid.some((l) => l.slot === 14));
});

test('scheduledBands: cancelled and zero power ignored, sub-hour marks, runs merge', () => {
  const hours = twoDays();
  const at = (i: number, offMin = 0) => new Date(hours[i].startMs + offMin * 60_000).toISOString();
  const period = (s: string, e: string, power = 7000) => ({ start: s, end: e, power, price: 1 });
  const schedule = {
    cost: 0, energy: 0, deadline: '',
    slots: [
      { date: '', deadline: '', cost: 0, energy: 0, cancelled: false,
        periods: [period(at(2), at(5)), period(at(5), at(6)), period(at(8, 15), at(8, 30)), period(at(10), at(12), 0)] },
      { date: '', deadline: '', cost: 0, energy: 0, cancelled: true, periods: [period(at(20), at(22))] },
    ],
  };
  const ranges = scheduledRanges(schedule);
  assert.equal(ranges.length, 3);
  assert.deepEqual(scheduledBands(hours, { start: 0, span: 48 }, ranges), [{ from: 2, to: 5 }, { from: 8, to: 8 }]);
  assert.deepEqual(scheduledBands(hours, { start: 4, span: 3 }, ranges), [{ from: 4, to: 5 }]);
  assert.deepEqual(scheduledRanges(undefined), []);
});

test('usageBars: missing hours give no bar, the scale is global', () => {
  const hours = twoDays();
  const { map, maxWh } = usageByHour([
    { hour: new Date(hours[1].startMs + 60_000).toISOString(), energyWh: 500, powerW: 0 },
    { hour: new Date(hours[3].startMs).toISOString(), energyWh: 2000, powerW: 0 },
    { hour: new Date(hours[4].startMs).toISOString(), energyWh: -5, powerW: 0 },
  ]);
  assert.equal(maxWh, 2000);
  assert.equal(map.get(hours[4].startMs), 0);
  const band: Rect = { x: 0, y: 100, w: 100, h: 40 };
  const bars = usageBars(hours, { start: 0, span: 2 }, map, maxWh, band);
  assert.deepEqual(bars, [{ slot: 1, y: 130, h: 10, wh: 500 }]);
  const all = usageBars(hours, { start: 0, span: 48 }, map, maxWh, band);
  assert.deepEqual(all.map((b) => b.slot), [1, 3, 4]);
  assert.equal(all[1].h, 40);
  assert.deepEqual(usageByHour(undefined).maxWh, 0);
});

test('eventGlyphs clip to the window and keep a minimum gap', () => {
  const hours = twoDays();
  const band: Rect = { x: 44, y: 0, w: 240, h: 14 };
  const t = (i: number, min = 0) => new Date(hours[i].startMs + min * 60_000).toISOString();
  const markers = [
    { time: t(1), type: 'plug' as const },
    { time: t(5, 30), type: 'start' as const },
    { time: t(5, 31), type: 'stop' as const },
    { time: t(5, 32), type: 'unplug' as const },
    { time: t(20), type: 'start' as const },
  ];
  const win = { start: 4, span: 12 };
  const g = eventGlyphs(markers, hours, win, band);
  assert.deepEqual(g.map((e) => e.type), ['start', 'stop', 'unplug']);
  assert.equal(g[0].x, 44 + 1.5 * 20);
  for (let i = 1; i < g.length; i++) assert.ok(g[i].x - g[i - 1].x >= 8 - 1e-9);
  const atEdge = eventGlyphs([{ time: t(15, 59), type: 'stop' }, { time: t(15, 59), type: 'unplug' }], hours, win, band);
  assert.ok(atEdge.every((e) => e.x <= band.x + band.w));
  assert.ok(atEdge[1].x - atEdge[0].x >= 8 - 1e-9);
  assert.deepEqual(eventsInHour(markers, hours[5]).map((m) => m.type), ['start', 'stop', 'unplug']);
});

test('hourActions: past, force and block cover, partial overlap', () => {
  const hour = { start: '2026-12-17T10:00:00Z', end: '2026-12-17T11:00:00Z' };
  const o = (id: number, kind: 'force' | 'block', start: string, end: string) =>
    ({ id, kind, start, end, powerW: 7000, createdAt: '' });
  const now = Date.parse('2026-12-17T09:00:00Z');
  assert.equal(hourActions(hour, [], Date.parse('2026-12-17T11:00:00Z')).past, true);
  assert.equal(hourActions(hour, [], now).past, false);
  const force = o(1, 'force', '2026-12-17T09:00:00Z', '2026-12-17T12:00:00Z');
  const block = o(2, 'block', '2026-12-17T10:00:00Z', '2026-12-17T11:00:00Z');
  const partial = o(3, 'block', '2026-12-17T10:30:00Z', '2026-12-17T12:00:00Z');
  const away = o(4, 'force', '2026-12-17T12:00:00Z', '2026-12-17T13:00:00Z');
  const r1 = hourActions(hour, [force, away], now);
  assert.deepEqual([r1.forceCovered, r1.blockCovered, r1.removable.map((x) => x.id)], [true, false, [1]]);
  const r2 = hourActions(hour, [block], now);
  assert.deepEqual([r2.forceCovered, r2.blockCovered], [false, true]);
  const r3 = hourActions(hour, [partial], now);
  assert.deepEqual([r3.forceCovered, r3.blockCovered, r3.removable.map((x) => x.id)], [false, false, [3]]);
});

test('visibleStats and presetLabel', () => {
  const hours: Hour[] = twoDays();
  const stats = visibleStats(hours, { start: 2, span: 3 });
  assert.equal(stats.min, 0.2);
  assert.equal(stats.max, 0.4);
  assert.ok(Math.abs(stats.avg - 0.3) < 1e-12);
  assert.equal(presetLabel('today', 'en'), 'Today');
  assert.equal(presetLabel('tomorrow', 'pl'), 'Jutro');
  assert.match(presetLabel('next24', 'pl'), /^24\sh$/);
});

test('chartReducer: pin survives or clears on a view change, toggle, reset', () => {
  let s: ChartState = { view: null, pinStart: null };
  s = chartReducer(s, { type: 'pin', startMs: 1000 });
  assert.equal(s.pinStart, 1000);
  s = chartReducer(s, { type: 'view', view: { kind: 'preset', id: 'today' }, range: { startMs: 0, endMs: 2000 } });
  assert.equal(s.pinStart, 1000);
  assert.deepEqual(s.view, { kind: 'preset', id: 'today' });
  s = chartReducer(s, { type: 'view', view: { kind: 'custom', startMs: 2000, endMs: 5000 }, range: { startMs: 2000, endMs: 5000 } });
  assert.equal(s.pinStart, null);
  s = chartReducer(s, { type: 'pin', startMs: 3000 });
  s = chartReducer(s, { type: 'pin', startMs: 3000 });
  assert.equal(s.pinStart, null);
  s = chartReducer(s, { type: 'pin', startMs: 3000 });
  s = chartReducer(s, { type: 'unpin' });
  assert.equal(s.pinStart, null);
  s = chartReducer(s, { type: 'pin', startMs: 3000 });
  s = chartReducer(s, { type: 'reset' });
  assert.deepEqual(s, { view: { kind: 'preset', id: 'all' }, pinStart: null });
});

// Deterministic generator for the property loops below.
function lcg(seed: number) {
  return () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
}

test('priceMix gives the same colour as the old priceColor for any input', () => {
  type RGB = readonly [number, number, number];
  const G: RGB = [48, 209, 88];
  const Y: RGB = [255, 214, 10];
  const R: RGB = [255, 69, 58];
  const mix = (a: RGB, b: RGB, t: number) => a.map((c, i) => Math.round(c + (b[i] - c) * t)).join(',');
  const priceColor = (price: number, low: number, mid: number, high: number) => {
    if (price === mid) return Y.join(',');
    if (price < mid) {
      const range = mid - low;
      if (!Number.isFinite(range) || range <= 0) return mix(G, Y, 0);
      return mix(G, Y, Math.max(0, Math.min(1, (price - low) / range)));
    }
    const range = high - mid;
    if (!Number.isFinite(range) || range <= 0) return mix(Y, R, 1);
    return mix(Y, R, Math.max(0, Math.min(1, (price - mid) / range)));
  };
  const rnd = lcg(99);
  const pick = () => Math.round((rnd() * 4 - 1) * 4) / 4; // coarse values so ties happen
  for (let i = 0; i < 5000; i++) {
    const [low, mid, high] = [pick(), pick(), pick()].sort((a, b) => a - b);
    const price = rnd() < 0.2 ? mid : pick();
    const m = priceMix(price, low, mid, high);
    assert.ok(m.t >= 0 && m.t <= 1);
    const got = m.side === 'low' ? mix(G, Y, m.t) : mix(Y, R, m.t);
    assert.equal(got, priceColor(price, low, mid, high), `${price} in ${low}/${mid}/${high}`);
  }
});

test('percentile matches the old chart on the default 2.5 / 75 band', () => {
  const sorted = [-0.1, 0.2, 0.3, 0.5, 0.8, 1.1, 1.4, 2];
  assert.ok(Math.abs(percentile(sorted, 0.025) - (-0.1 + 0.3 * 0.175)) < 1e-12);
  assert.ok(Math.abs(percentile(sorted, 0.75) - (1.1 + 0.3 * 0.25)) < 1e-12);
  assert.ok(Number.isNaN(percentile([], 0.5)));
});

test('DST days: presets, slot lookup and labels on 23 and 25 hour days', () => {
  const autumn = buildHours(ratesFrom('2026-10-23T22:00:00Z', 49), TZ); // 24 Oct (24 h) then 25 Oct (25 h)
  assert.equal(autumn.filter((h) => h.dayKey === '2026-10-25').length, 25);
  const evening = Date.parse('2026-10-24T18:00:00Z');
  assert.deepEqual(presetWindow('today', autumn, evening, TZ), { start: 0, span: 24 });
  assert.deepEqual(presetWindow('tomorrow', autumn, evening, TZ), { start: 24, span: 25 });
  // The repeated 02 hour: the second one is its own slot.
  const second02 = autumn[24 + 3];
  assert.equal(second02.hour, 2);
  assert.equal(slotAtTime(autumn, second02.startMs + H / 2), 27.5);

  const spring = buildHours(ratesFrom('2026-03-27T23:00:00Z', 47), TZ); // 28 Mar (24 h) then 29 Mar (23 h)
  assert.deepEqual(presetWindow('tomorrow', spring, Date.parse('2026-03-28T12:00:00Z'), TZ), { start: 24, span: 23 });
  assert.deepEqual(presetWindow('today', spring, Date.parse('2026-03-29T12:00:00Z'), TZ), { start: 24, span: 23 });

  for (const hours of [autumn, spring]) {
    for (const slotW of [6, 8, 9, 10, 13, 14, 17, 20, 26, 30]) {
      const labels = xLabels(hours, { start: 0, span: hours.length }, slotW);
      for (let i = 1; i < labels.length; i++) {
        if (labels[i].date || labels[i - 1].date) continue;
        assert.ok((labels[i].slot - labels[i - 1].slot) * slotW >= 26, `slotW ${slotW}: ${labels.map((l) => l.text)}`);
      }
      assert.deepEqual(labels.filter((l) => l.date).map((l) => l.slot), [0, 24]);
    }
  }
});

test('missing hours: slot gaps, next24 inside a gap, labels never crowd', () => {
  const all = buildHours(ratesFrom('2026-12-15T23:00:00Z', 24), TZ);
  const hours = [...all.slice(0, 6), ...all.slice(12)]; // 06..11 missing
  assert.equal(slotAtTime(hours, all[8].startMs), 6);
  // now inside the gap: the next published slot counts as now.
  assert.deepEqual(presetWindow('next24', hours, all[8].startMs, TZ), { start: 0, span: 18 });
  const labels = xLabels(hours, { start: 0, span: hours.length }, 14);
  const hourLabels = labels.filter((l) => !l.date);
  for (let i = 1; i < hourLabels.length; i++) assert.ok((hourLabels[i].slot - hourLabels[i - 1].slot) * 14 >= 26);
  assert.ok(hourLabels.every((l) => hours[l.slot].hour % 2 === 0));
  // Before the data: the last 24 slots.
  assert.deepEqual(presetWindow('next24', twoDays(), Date.parse('2026-12-01T00:00:00Z'), TZ), { start: 24, span: 24 });
});

test('zoomAround and panBy on tiny datasets and full spans', () => {
  const rnd = lcg(4242);
  for (let total = 1; total <= 6; total++) {
    for (let i = 0; i < 500; i++) {
      const minSpan = rnd() < 0.5 ? 1 : 6;
      const w = zoomAround(total, rnd() * total, rnd() * 0.9999, rnd() * 12, minSpan);
      assert.ok(Number.isInteger(w.start) && Number.isInteger(w.span));
      assert.ok(w.span >= Math.min(minSpan, total) && w.span <= total);
      assert.ok(w.start >= 0 && w.start + w.span <= total);
      if (minSpan === 6) assert.deepEqual(w, { start: 0, span: total });
    }
    assert.deepEqual(panBy({ start: 0, span: total }, 5, total), { start: 0, span: total });
  }
  for (let total = 1; total < 100; total++) {
    assert.deepEqual(zoomAround(total, rnd() * total, rnd(), total, 6), { start: 0, span: total });
    assert.deepEqual(zoomAround(total, rnd() * total, rnd(), total * 3, 6), { start: 0, span: total });
  }
  // With the span fixed, repeated zoom steps never drift the anchor away from the cursor.
  for (let i = 0; i < 3000; i++) {
    const total = 48;
    const span = 6 + Math.floor(rnd() * 12);
    const anchor = 18 + rnd() * 12;
    const frac = rnd() * 0.999;
    const w = zoomAround(total, anchor, frac, span + (rnd() - 0.5) * 0.98, 6);
    assert.equal(w.span, span);
    assert.equal(w.start + Math.floor(frac * span), Math.floor(anchor));
  }
});

test('twoFingerWindow always returns a valid integer window', () => {
  const rnd = lcg(77);
  for (let i = 0; i < 5000; i++) {
    const total = 1 + Math.floor(rnd() * 60);
    const current = { start: 0, span: total };
    const w = twoFingerWindow({ anchor: rnd() * total, span0: total, d0: 24 + rnd() * 200 }, rnd() * 400 - 50, rnd() * 400, 300, total, current);
    assert.ok(Number.isInteger(w.start) && Number.isInteger(w.span));
    assert.ok(w.span >= Math.min(6, total) && w.span <= total);
    assert.ok(w.start >= 0 && w.start + w.span <= total);
  }
});

test('niceTicks property loop: 3 to 6 ticks, nice step, covers the data and 0', () => {
  const rnd = lcg(5);
  for (let i = 0; i < 5000; i++) {
    const mag = 10 ** Math.floor(rnd() * 8 - 4);
    const a = (rnd() * 4 - 2) * mag;
    const b = rnd() < 0.1 ? a : a + rnd() * 3 * mag;
    const r = niceTicks(a, b);
    assert.ok(r.ticks.length >= 3 && r.ticks.length <= 6, `${a}..${b}: ${r.ticks}`);
    assert.ok(r.ticks.includes(0), `${a}..${b}: ${r.ticks}`);
    assert.ok(r.min <= Math.min(a, 0) && r.max >= Math.max(b, 0), `${a}..${b}: ${r.ticks}`);
    assert.equal(r.min, r.ticks[0]);
    assert.equal(r.max, r.ticks.at(-1));
  }
  assert.ok(niceTicks(-1000, 1).ticks.includes(0));
  assert.ok(niceTicks(-0.001, 0).ticks.length >= 3);
});

test('recent preset starts at yesterday and runs to the end of the data', () => {
  const start = Date.parse('2026-12-10T23:00:00Z'); // 11 Dec 00:00 in Warsaw
  const rates = Array.from({ length: 7 * 24 }, (_, i) => ({
    start: new Date(start + i * 3_600_000).toISOString(), end: new Date(start + (i + 1) * 3_600_000).toISOString(), price: 1,
  }));
  const hours = buildHours(rates, 'Europe/Warsaw');
  const now = Date.parse('2026-12-16T09:30:00Z'); // 16 Dec: yesterday is day index 4
  assert.deepEqual(presetWindow('recent', hours, now, 'Europe/Warsaw'), { start: 4 * 24, span: 3 * 24 });
  assert.equal(presetWindow('recent', hours.slice(0, 24), now, 'Europe/Warsaw'), null);
});
