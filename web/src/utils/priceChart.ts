import type { HourlyEnergy, Rate, Schedule, ScheduleOverride } from '../types';
import { covers, overlaps } from './schedule.ts';

export interface ChartMarker {
  time: string; // ISO timestamp
  type: 'start' | 'stop' | 'plug' | 'unplug';
}

// dayKey "YYYY-MM-DD" and hour 0-23 in the display timezone.
export interface Hour { startMs: number; endMs: number; price: number; dayKey: string; hour: number }
// Integer slots: 1 <= span <= N, 0 <= start <= N - span.
export interface Win { start: number; span: number }
export type PresetId = 'next24' | 'today' | 'tomorrow' | 'recent' | 'all';
export type View = { kind: 'preset'; id: PresetId } | { kind: 'custom'; startMs: number; endMs: number };
export interface Rect { x: number; y: number; w: number; h: number }
export interface Bands { price: Rect; events: Rect; usage: Rect | null; axis: Rect; plot: Rect }
export interface Range { startMs: number; endMs: number }

const HOUR_MS = 3_600_000;

export const PLOT_MARGIN = { left: 44, right: 8, top: 8 } as const;
export const EVENT_LANE_H = 14;
export const USAGE_H = 56;
export const USAGE_H_COMPACT = 46;
export const AXIS_H = 30;
export const MIN_LABEL_GAP_PX = 26;
export const EVENT_MIN_GAP_PX = 8;

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

const formatters = new Map<string, Intl.DateTimeFormat>();

function zoneFormatter(tz: string): Intl.DateTimeFormat {
  let f = formatters.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat('en-CA', {
      timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit',
    });
    formatters.set(tz, f);
  }
  return f;
}

function zonedParts(ms: number, tz: string): { dayKey: string; hour: number } {
  const parts = zoneFormatter(tz).formatToParts(ms);
  const part = (type: string) => parts.find((p) => p.type === type)?.value ?? '';
  return { dayKey: `${part('year')}-${part('month')}-${part('day')}`, hour: Number(part('hour')) % 24 };
}

function shiftDayKey(key: string, days: number): string {
  const [y, m, d] = key.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10);
}
const nextDayKey = (key: string) => shiftDayKey(key, 1);

export function buildHours(rates: Rate[], tz: string): Hour[] {
  return rates
    .map((r) => {
      const startMs = Date.parse(r.start);
      return { startMs, endMs: Date.parse(r.end), price: r.price, ...zonedParts(startMs, tz) };
    })
    .sort((a, b) => a.startMs - b.startMs);
}

// Index of the last hour whose start is at or before ms (-1 when none).
function lastStartingBefore(hours: Hour[], ms: number): number {
  let lo = 0;
  let hi = hours.length - 1;
  let found = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (hours[mid].startMs <= ms) { found = mid; lo = mid + 1; } else hi = mid - 1;
  }
  return found;
}

export function slotAtTime(hours: Hour[], ms: number): number | null {
  if (!hours.length || ms < hours[0].startMs || ms > hours[hours.length - 1].endMs) return null;
  const i = lastStartingBefore(hours, ms);
  const h = hours[i];
  if (ms >= h.endMs) return i + 1; // in a missing-hour gap or at the data end
  return i + (ms - h.startMs) / (h.endMs - h.startMs);
}

function allWin(hours: Hour[]): Win {
  return { start: 0, span: hours.length };
}

function runWhere(hours: Hour[], pred: (h: Hour) => boolean): Win | null {
  let start = -1;
  let end = -1;
  hours.forEach((h, i) => {
    if (!pred(h)) return;
    if (start < 0) start = i;
    end = i;
  });
  return start < 0 ? null : { start, span: end - start + 1 };
}

export function presetWindow(id: PresetId, hours: Hour[], nowMs: number, tz: string): Win | null {
  const n = hours.length;
  if (!n) return null;
  switch (id) {
    case 'all':
      return allWin(hours);
    case 'today': {
      const key = zonedParts(nowMs, tz).dayKey;
      return runWhere(hours, (h) => h.dayKey === key);
    }
    case 'tomorrow': {
      const key = nextDayKey(zonedParts(nowMs, tz).dayKey);
      return runWhere(hours, (h) => h.dayKey === key);
    }
    // Yesterday onwards: what the chart showed before it kept two weeks of history.
    case 'recent': {
      const key = shiftDayKey(zonedParts(nowMs, tz).dayKey, -1);
      return runWhere(hours, (h) => h.dayKey >= key);
    }
    case 'next24': {
      const span = Math.min(24, n);
      const slot = slotAtTime(hours, nowMs);
      const nowIdx = slot === null ? n : Math.min(n - 1, Math.floor(slot));
      const start = slot === null ? n - span : nowIdx - 2;
      return { start: clamp(start, 0, n - span), span };
    }
  }
}

export function resolveView(view: View, hours: Hour[], nowMs: number, tz: string): Win {
  if (view.kind === 'preset') return presetWindow(view.id, hours, nowMs, tz) ?? allWin(hours);
  return runWhere(hours, (h) => h.endMs > view.startMs && h.startMs < view.endMs) ?? allWin(hours);
}

export function windowRange(hours: Hour[], win: Win): Range {
  if (!hours.length || win.span < 1) return { startMs: 0, endMs: 0 };
  const first = hours[clamp(win.start, 0, hours.length - 1)];
  const last = hours[clamp(win.start + win.span - 1, 0, hours.length - 1)];
  return { startMs: first.startMs, endMs: last.endMs };
}

export function zoomAround(total: number, anchorSlot: number, frac: number, spanF: number, minSpan: number): Win {
  if (total < 1) return { start: 0, span: 0 };
  const span = clamp(Math.round(spanF), Math.min(minSpan, total), total);
  let start = Math.round(anchorSlot - frac * span);
  const under = Math.floor(start + frac * span);
  const want = Math.floor(anchorSlot);
  if (under < want) start += 1;
  else if (under > want) start -= 1;
  return { start: clamp(start, 0, total - span), span };
}

export function panBy(win: Win, slots: number, total: number): Win {
  const span = clamp(win.span, Math.min(1, total), total);
  return { start: clamp(win.start + Math.trunc(slots), 0, total - span), span };
}

// Rounds value but keeps current until value is more than 0.5 + hysteresis away from it.
export function stickyRound(value: number, current: number, hysteresis = 0.25): number {
  if (Math.abs(value - current) < 0.5 + hysteresis) return current;
  return Math.round(value);
}

export function twoFingerWindow(
  start: { anchor: number; span0: number; d0: number },
  cx: number, d: number, plotW: number, total: number, current: Win,
): Win {
  if (total < 1) return { start: 0, span: 0 };
  const spanF = start.span0 * start.d0 / Math.max(24, d);
  const span = clamp(stickyRound(spanF, current.span), Math.min(6, total), total);
  const frac = plotW > 0 ? cx / plotW : 0;
  return { start: clamp(Math.round(start.anchor - frac * span), 0, total - span), span };
}

const TICK_STEPS = [1, 2, 2.5, 5];

function tidy(v: number): number {
  return Number(v.toPrecision(12)) + 0; // + 0 turns -0 into 0
}

export function niceTicks(min: number, max: number, target = 5): { min: number; max: number; ticks: number[] } {
  let lo = Math.min(min, max, 0);
  let hi = Math.max(min, max, 0);
  if (!Number.isFinite(lo) || !Number.isFinite(hi)) { lo = 0; hi = 1; }
  if (hi - lo <= 0) hi = lo + 1;
  const raw = (hi - lo) / Math.max(1, target - 1);
  const mag = Math.floor(Math.log10(raw));
  let best: { step: number; nmin: number; count: number; score: number } | null = null;
  for (let k = mag - 2; k <= mag + 2; k++) {
    for (const m of TICK_STEPS) {
      const step = m * 10 ** k;
      const first = Math.floor(tidy(lo / step));
      const last = Math.ceil(tidy(hi / step));
      const count = last - first + 1;
      const inRange = count >= 3 && count <= 6;
      const waste = ((last - first) * step) / (hi - lo);
      const score = (inRange ? 0 : 1000) + Math.abs(count - target) * 10 + waste;
      if (!best || score < best.score) best = { step, nmin: first, count, score };
    }
  }
  const { step, nmin, count } = best!;
  const ticks = Array.from({ length: count }, (_, i) => tidy((nmin + i) * step));
  return { min: ticks[0], max: ticks[ticks.length - 1], ticks };
}

export function plotBands(w: number, h: number, opts: { usage: boolean; compact: boolean }): Bands {
  const x = PLOT_MARGIN.left;
  const bw = Math.max(0, w - PLOT_MARGIN.left - PLOT_MARGIN.right);
  const usageH = opts.usage ? (opts.compact ? USAGE_H_COMPACT : USAGE_H) : 0;
  const priceH = Math.max(0, h - PLOT_MARGIN.top - EVENT_LANE_H - usageH - AXIS_H);
  const price: Rect = { x, y: PLOT_MARGIN.top, w: bw, h: priceH };
  const events: Rect = { x, y: price.y + priceH, w: bw, h: EVENT_LANE_H };
  const usage: Rect | null = opts.usage ? { x, y: events.y + EVENT_LANE_H, w: bw, h: usageH } : null;
  const axisY = usage ? usage.y + usage.h : events.y + events.h;
  const axis: Rect = { x, y: axisY, w: bw, h: AXIS_H };
  const plot: Rect = { x, y: price.y, w: bw, h: axisY - price.y };
  return { price, events, usage, axis, plot };
}

export function slotAtX(x: number, band: Rect, win: Win): number {
  if (win.span < 1) return win.start;
  const slotW = band.w / win.span;
  const i = slotW > 0 ? Math.floor((x - band.x) / slotW) : 0;
  return win.start + clamp(i, 0, win.span - 1);
}

export function barGeometry(win: Win, band: Rect): { slotW: number; barW: number; x: (slot: number) => number } {
  const slotW = win.span > 0 ? band.w / win.span : band.w;
  const gap = slotW >= 6 ? 2 : 1;
  const barW = Math.min(24, Math.max(1, Math.round(slotW) - gap));
  const x = (slot: number) => Math.round(band.x + (slot - win.start + 0.5) * slotW - barW / 2);
  return { slotW, barW, x };
}

function n2(v: number): string {
  return String(Math.round(v * 100) / 100 + 0);
}

export function barPath(x: number, w: number, y0: number, y1: number, r: number): string {
  const h = Math.abs(y1 - y0);
  if (h === 0 || w <= 0) return `M${n2(x)},${n2(y0)}H${n2(x + w)}Z`;
  const rr = Math.max(0, Math.min(r, w / 2, h));
  const up = y1 < y0;
  const dir = up ? 1 : -1; // towards the baseline
  const sweep = up ? 1 : 0;
  return [
    `M${n2(x)},${n2(y0)}`,
    `V${n2(y1 + dir * rr)}`,
    `A${n2(rr)},${n2(rr)} 0 0 ${sweep} ${n2(x + rr)},${n2(y1)}`,
    `H${n2(x + w - rr)}`,
    `A${n2(rr)},${n2(rr)} 0 0 ${sweep} ${n2(x + w)},${n2(y1 + dir * rr)}`,
    `V${n2(y0)}`,
    'Z',
  ].join('');
}

const LABEL_STEPS = [1, 2, 3, 4, 6, 12];

export function xLabels(hours: Hour[], win: Win, slotW: number): { slot: number; text: string; date: boolean }[] {
  const step = LABEL_STEPS.find((s) => s * slotW >= MIN_LABEL_GAP_PX) ?? LABEL_STEPS[LABEL_STEPS.length - 1];
  const end = Math.min(hours.length, win.start + win.span);
  const dates: number[] = [];
  for (let i = win.start; i < end; i++) {
    if (i === win.start || hours[i].dayKey !== hours[i - 1].dayKey) dates.push(i);
  }
  const out: { slot: number; text: string; date: boolean }[] = [];
  let last = -Infinity;
  for (let i = win.start; i < end; i++) {
    const date = dates.includes(i);
    if (!date) {
      if (hours[i].hour % step !== 0) continue;
      // An hour label too close to a date label would collide with it.
      if (dates.some((d) => Math.abs(d - i) * slotW < MIN_LABEL_GAP_PX)) continue;
      // Slots are not uniform in time: a repeated DST hour or a missing hour can put two aligned hours side by side.
      if ((i - last) * slotW < MIN_LABEL_GAP_PX) continue;
    }
    last = i;
    out.push({ slot: i, text: String(hours[i].hour).padStart(2, '0'), date });
  }
  return out;
}

export function percentile(sortedValues: number[], position: number): number {
  const index = (sortedValues.length - 1) * position;
  const lowerIndex = Math.floor(index);
  const upperIndex = Math.ceil(index);
  const amount = index - lowerIndex;
  return sortedValues[lowerIndex] +
    (sortedValues[upperIndex] - sortedValues[lowerIndex]) * amount;
}

export function priceMix(price: number, low: number, mid: number, high: number): { side: 'low' | 'high'; t: number } {
  if (price === mid) return { side: 'high', t: 0 };
  if (price < mid) {
    const range = mid - low;
    if (!Number.isFinite(range) || range <= 0) return { side: 'low', t: 0 };
    return { side: 'low', t: clamp((price - low) / range, 0, 1) };
  }
  const range = high - mid;
  if (!Number.isFinite(range) || range <= 0) return { side: 'high', t: 1 };
  return { side: 'high', t: clamp((price - mid) / range, 0, 1) };
}

export function priceMixCss(mix: { side: 'low' | 'high'; t: number }): string {
  const pct = Math.round(clamp(mix.t, 0, 1) * 100);
  return mix.side === 'low'
    ? `color-mix(in oklch, var(--price-mid) ${pct}%, var(--price-low))`
    : `color-mix(in oklch, var(--price-high) ${pct}%, var(--price-mid))`;
}

export const LOWER_PERCENTILE_KEY = 'grosz.priceChart.lowerPercentile';
export const UPPER_PERCENTILE_KEY = 'grosz.priceChart.upperPercentile';
const DEFAULT_LOWER_PERCENTILE = 2.5;
const DEFAULT_UPPER_PERCENTILE = 75;

function storedPercentile(key: string, fallback: number, min: number, max: number): number {
  try {
    const value = Number.parseFloat(localStorage.getItem(key) ?? '');
    return Number.isFinite(value) && value >= min && value <= max ? value : fallback;
  } catch {
    return fallback;
  }
}

export function savePercentile(key: string, value: number): void {
  try {
    localStorage.setItem(key, String(value));
  } catch {
    // Keep live controls working when browser storage is unavailable.
  }
}

export function storedPercentiles(): { lower: number; upper: number } {
  const lower = storedPercentile(LOWER_PERCENTILE_KEY, DEFAULT_LOWER_PERCENTILE, 0, 99.5);
  const upper = storedPercentile(UPPER_PERCENTILE_KEY, DEFAULT_UPPER_PERCENTILE, 0.5, 100);
  return lower < upper
    ? { lower, upper }
    : { lower: DEFAULT_LOWER_PERCENTILE, upper: DEFAULT_UPPER_PERCENTILE };
}

export function scheduledRanges(schedule?: Schedule): Range[] {
  return (schedule?.slots ?? [])
    .filter((s) => !s.cancelled)
    .flatMap((s) => s.periods ?? [])
    .filter((p) => p.power > 0)
    .map((p) => ({ startMs: Date.parse(p.start), endMs: Date.parse(p.end) }));
}

export function scheduledBands(hours: Hour[], win: Win, ranges: Range[]): { from: number; to: number }[] {
  const out: { from: number; to: number }[] = [];
  const end = Math.min(hours.length, win.start + win.span);
  for (let i = Math.max(0, win.start); i < end; i++) {
    const h = hours[i];
    if (!ranges.some((r) => r.startMs < h.endMs && r.endMs > h.startMs)) continue;
    const prev = out[out.length - 1];
    if (prev && prev.to === i - 1) prev.to = i;
    else out.push({ from: i, to: i });
  }
  return out;
}

function hourKey(ms: number): number {
  return Math.floor(ms / HOUR_MS) * HOUR_MS;
}

export function usageByHour(consumption: HourlyEnergy[] | undefined): { map: Map<number, number>; maxWh: number } {
  const map = new Map<number, number>();
  let maxWh = 0;
  for (const c of consumption ?? []) {
    const ms = Date.parse(c.hour);
    if (!Number.isFinite(ms)) continue;
    const wh = Math.max(0, c.energyWh);
    map.set(hourKey(ms), wh);
    if (wh > maxWh) maxWh = wh;
  }
  return { map, maxWh };
}

export function usageBars(
  hours: Hour[], win: Win, usage: Map<number, number>, maxWh: number, band: Rect,
): { slot: number; y: number; h: number; wh: number }[] {
  const out: { slot: number; y: number; h: number; wh: number }[] = [];
  const end = Math.min(hours.length, win.start + win.span);
  for (let i = Math.max(0, win.start); i < end; i++) {
    const wh = usage.get(hourKey(hours[i].startMs));
    if (wh === undefined) continue;
    const h = maxWh > 0 ? (Math.min(wh, maxWh) / maxWh) * band.h : 0;
    out.push({ slot: i, y: band.y + band.h - h, h, wh });
  }
  return out;
}

export function eventGlyphs(
  markers: ChartMarker[], hours: Hour[], win: Win, band: Rect, minGap = EVENT_MIN_GAP_PX,
): { x: number; type: ChartMarker['type']; time: string }[] {
  if (!hours.length || win.span < 1) return [];
  const range = windowRange(hours, win);
  const slotW = band.w / win.span;
  const out: { x: number; type: ChartMarker['type']; time: string }[] = [];
  for (const m of markers) {
    const ms = Date.parse(m.time);
    if (!(ms >= range.startMs && ms <= range.endMs)) continue;
    const slot = slotAtTime(hours, ms);
    if (slot === null) continue;
    out.push({ x: band.x + (slot - win.start) * slotW, type: m.type, time: m.time });
  }
  out.sort((a, b) => a.x - b.x);
  for (let i = 1; i < out.length; i++) out[i].x = Math.max(out[i].x, out[i - 1].x + minGap);
  const right = band.x + band.w;
  if (out.length && out[out.length - 1].x > right) {
    out[out.length - 1].x = right;
    for (let i = out.length - 2; i >= 0; i--) out[i].x = Math.min(out[i].x, out[i + 1].x - minGap);
  }
  return out;
}

export function eventsInHour(markers: ChartMarker[], hour: Hour): ChartMarker[] {
  return markers.filter((m) => {
    const ms = Date.parse(m.time);
    return ms >= hour.startMs && ms < hour.endMs;
  });
}

export function hourActions(
  hour: { start: string; end: string }, overrides: ScheduleOverride[], nowMs: number,
): { past: boolean; forceCovered: boolean; blockCovered: boolean; removable: ScheduleOverride[] } {
  const removable = overrides.filter((o) => overlaps(o, hour));
  return {
    past: Date.parse(hour.end) <= nowMs,
    forceCovered: removable.some((o) => o.kind === 'force' && covers(o, hour)),
    blockCovered: removable.some((o) => o.kind === 'block' && covers(o, hour)),
    removable,
  };
}

export function visibleStats(hours: Hour[], win: Win): { min: number; avg: number; max: number } {
  const prices = hours.slice(Math.max(0, win.start), win.start + win.span).map((h) => h.price);
  if (!prices.length) return { min: 0, avg: 0, max: 0 };
  return {
    min: Math.min(...prices),
    avg: prices.reduce((a, b) => a + b, 0) / prices.length,
    max: Math.max(...prices),
  };
}

export function presetLabel(id: Exclude<PresetId, 'all'>, locale: string): string {
  if (id === 'next24') {
    return new Intl.NumberFormat(locale, { style: 'unit', unit: 'hour', unitDisplay: 'narrow' }).format(24);
  }
  if (id === 'recent') {
    return new Intl.NumberFormat(locale, { style: 'unit', unit: 'day', unitDisplay: 'narrow' }).format(3);
  }
  const text = new Intl.RelativeTimeFormat(locale, { numeric: 'auto' }).format(id === 'today' ? 0 : 1, 'day');
  const first = String.fromCodePoint(text.codePointAt(0) ?? 32);
  return first.toLocaleUpperCase(locale) + text.slice(first.length);
}

export interface ChartState { view: View | null; pinStart: number | null }
export type ChartAction =
  | { type: 'view'; view: View | null; range: Range }
  | { type: 'pin'; startMs: number }
  | { type: 'unpin' }
  | { type: 'reset' };

export function chartReducer(state: ChartState, action: ChartAction): ChartState {
  switch (action.type) {
    case 'view': {
      const p = state.pinStart;
      const keep = p !== null && p >= action.range.startMs && p < action.range.endMs;
      return { view: action.view, pinStart: keep ? p : null };
    }
    case 'pin':
      return { ...state, pinStart: state.pinStart === action.startMs ? null : action.startMs };
    case 'unpin':
      return state.pinStart === null ? state : { ...state, pinStart: null };
    case 'reset':
      return { view: { kind: 'preset', id: 'all' }, pinStart: null };
  }
}
