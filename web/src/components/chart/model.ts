import type { I18nContextValue, TranslationKey } from '../../i18n/context';
import type { PeriodReason, Schedule, SchedulePeriod } from '../../types';
import { fmtEnergyWh, fmtMoney, fmtPrice } from '../../utils/format.ts';
import { eventsInHour, type ChartMarker, type Hour } from '../../utils/priceChart.ts';
import { dayKey, fmtDay, fmtTime } from '../../utils/time.ts';

export type Translate = I18nContextValue['t'];

export const NARROW_PX = 520;
export const HOUR_MS = 3_600_000;

export const REASON_KEYS: Record<PeriodReason, TranslationKey> = {
  needed: 'schedule.reason.needed',
  cheapest: 'schedule.reason.cheapest',
  trip: 'schedule.reason.trip',
  floor: 'schedule.reason.floor',
  negative: 'schedule.reason.negative',
  cheapFill: 'schedule.reason.cheapFill',
  manual: 'schedule.manual',
};

export const MARKER_TYPES: ChartMarker['type'][] = ['start', 'stop', 'plug', 'unplug'];

export const MARKER_KEYS: Record<ChartMarker['type'], TranslationKey> = {
  start: 'price.chargeStart',
  stop: 'price.chargeStop',
  plug: 'price.pluggedIn',
  unplug: 'price.unplugged',
};

export interface Stats { min: number; avg: number; max: number }

export interface HourInfo {
  date: string;
  range: string;
  price: string;
  usage: string | null;
  cost: string | null;
  // null: not scheduled; '' scheduled without a reason; otherwise the reason text.
  scheduled: string | null;
  events: { key: string; label: string; time: string }[];
}

export type Readout =
  | { kind: 'hour'; info: HourInfo }
  | { kind: 'range'; label: string; stats: Stats }
  | { kind: 'idle'; stats: Stats };

export interface HourContext {
  locale: string;
  tz: string;
  usage: Map<number, number>;
  periods: SchedulePeriod[];
  markers: ChartMarker[];
  t: Translate;
}

// Planned periods that actually charge (cancelled slots and zero power left out).
export function activePeriods(schedule?: Schedule): SchedulePeriod[] {
  return (schedule?.slots ?? [])
    .filter((s) => !s.cancelled)
    .flatMap((s) => s.periods ?? [])
    .filter((p) => p.power > 0);
}

export function iso(ms: number): string {
  return new Date(ms).toISOString();
}

export function timeRange(startMs: number, endMs: number, locale: string, tz: string): string {
  return `${fmtTime(startMs, locale, tz)}–${fmtTime(endMs, locale, tz)}`;
}

// "Thu 17 Dec 13:00–17:00", with the end date when the span crosses midnight.
export function spanLabel(startMs: number, endMs: number, locale: string, tz: string): string {
  const day = fmtDay(startMs, locale, tz, { weekday: true });
  if (dayKey(startMs, tz) === dayKey(endMs - 1, tz)) return `${day} ${timeRange(startMs, endMs, locale, tz)}`;
  return `${day} ${fmtTime(startMs, locale, tz)}–${fmtDay(endMs - 1, locale, tz)} ${fmtTime(endMs, locale, tz)}`;
}

export function describeHour(hour: Hour, c: HourContext): HourInfo {
  const wh = c.usage.get(Math.floor(hour.startMs / HOUR_MS) * HOUR_MS);
  const period = c.periods.find((p) => Date.parse(p.start) < hour.endMs && Date.parse(p.end) > hour.startMs);
  const events = eventsInHour(c.markers, hour)
    .slice()
    .sort((a, b) => Date.parse(a.time) - Date.parse(b.time))
    .map((m, i) => ({ key: `${m.type}${i}`, label: c.t(MARKER_KEYS[m.type]), time: fmtTime(m.time, c.locale, c.tz) }));
  return {
    date: fmtDay(hour.startMs, c.locale, c.tz, { weekday: true }),
    range: timeRange(hour.startMs, hour.endMs, c.locale, c.tz),
    price: fmtPrice(hour.price),
    usage: wh === undefined ? null : fmtEnergyWh(wh),
    cost: wh === undefined ? null : fmtMoney((hour.price * wh) / 1000),
    scheduled: period
      ? (period.reason ? c.t(REASON_KEYS[period.reason], { soc: Math.round(period.fillSoc ?? 0) }) : '')
      : null,
    events,
  };
}

// The readout of one hour as a single line, for aria-valuetext.
export function hourSentence(info: HourInfo, t: Translate): string {
  const parts = [`${info.date} ${info.range}`, `${info.price} PLN/kWh`];
  if (info.usage !== null) parts.push(`${t('price.usage')} ${info.usage}`);
  if (info.cost !== null) parts.push(`${t('costLog.cost')} ${info.cost}`);
  if (info.scheduled !== null) parts.push(info.scheduled ? `${t('price.scheduled')} · ${info.scheduled}` : t('price.scheduled'));
  for (const e of info.events) parts.push(`${e.label} ${e.time}`);
  return parts.join(', ');
}

// Enough decimals to tell every tick apart (at most 3).
export function tickDecimals(ticks: number[]): number {
  let d = 0;
  for (const v of ticks) {
    const frac = String(v).split('.')[1];
    if (frac) d = Math.max(d, frac.length);
  }
  return Math.min(3, d);
}

export function usageLabel(maxWh: number): { value: string; unit: string } {
  return maxWh >= 1000
    ? { value: (maxWh / 1000).toFixed(maxWh >= 10_000 ? 0 : 1), unit: 'kWh' }
    : { value: maxWh.toFixed(0), unit: 'Wh' };
}
