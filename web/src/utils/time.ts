import { DASH } from './format.ts';

// Go encodes an unset time.Time as year 1; treat that (and anything unparsable) as missing.
export function validIso(iso?: string | null): iso is string {
  return !!iso && Date.parse(iso) > 0;
}

const toDate = (at: string | number) => new Date(at);
const invalid = (at: string | number) => Number.isNaN(toDate(at).getTime());

// Intl throws a RangeError on an invalid date; render the "no value" dash instead.
export function fmtTime(at: string | number, locale: string, tz: string): string {
  if (invalid(at)) return DASH;
  return new Intl.DateTimeFormat(locale, {
    timeZone: tz, hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).format(toDate(at));
}

export function fmtTimeSec(at: string | number, locale: string, tz: string): string {
  if (invalid(at)) return DASH;
  return new Intl.DateTimeFormat(locale, {
    timeZone: tz, hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
  }).format(toDate(at));
}

export function fmtDay(
  at: string | number, locale: string, tz: string, opts: { weekday?: boolean; year?: boolean } = {},
): string {
  if (invalid(at)) return DASH;
  return new Intl.DateTimeFormat(locale, {
    timeZone: tz, day: 'numeric', month: 'short',
    ...(opts.weekday ? { weekday: 'short' as const } : {}),
    ...(opts.year ? { year: 'numeric' as const } : {}),
  }).format(toDate(at));
}

export function fmtDayTime(at: string | number, locale: string, tz: string): string {
  if (invalid(at)) return DASH;
  return `${fmtDay(at, locale, tz)} ${fmtTimeSec(at, locale, tz)}`;
}

export function dayKey(at: string | number, tz: string): string {
  if (invalid(at)) return '';
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit',
  }).formatToParts(toDate(at));
  const part = (type: string) => parts.find((p) => p.type === type)?.value ?? '';
  return `${part('year')}-${part('month')}-${part('day')}`;
}

const parseKey = (key: string) => key.split('-').map(Number) as [number, number, number];
const utcKey = (ms: number) => new Date(ms).toISOString().slice(0, 10);

export function addDays(key: string, days: number): string {
  const [y, m, d] = parseKey(key);
  return utcKey(Date.UTC(y, m - 1, d + days));
}

export function monthBefore(key: string): string {
  const [y, m, d] = parseKey(key);
  // Day 0 of this month is the last day of the previous one.
  const lastDay = new Date(Date.UTC(y, m - 1, 0)).getUTCDate();
  return utcKey(Date.UTC(y, m - 2, Math.min(d, lastDay)));
}

// Short "when": only the time if `at` is on the same local day as `now`, else weekday + time ("Mon 07:40").
export function makeWhen(locale: string, tz: string, now: number): (iso: string) => string {
  const today = dayKey(now, tz);
  const weekday = new Intl.DateTimeFormat(locale, { timeZone: tz, weekday: 'short' });
  return (iso: string) => {
    if (invalid(iso)) return DASH;
    const time = fmtTime(iso, locale, tz);
    if (dayKey(iso, tz) === today) return time;
    return `${weekday.format(new Date(iso))} ${time}`;
  };
}
