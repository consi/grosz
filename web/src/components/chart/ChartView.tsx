import { useCallback, useEffect, useId, useMemo, useReducer, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import { useTranslation } from '../../i18n';
import { useNow } from '../../hooks/useNow';
import { usePriceChartGestures } from '../../hooks/usePriceChartGestures';
import type { HourlyEnergy, PlannedWindow, Rate, Schedule, ScheduleOverride, SchedulePeriod } from '../../types';
import { IconButton, Panel, cx } from '../../ui';
import {
  buildHours, chartReducer, panBy, percentile, plotBands, presetLabel, presetWindow, resolveView,
  slotAtTime, storedPercentiles, usageByHour, visibleStats, windowRange,
  type ChartMarker, type PresetId, type View, type Win,
} from '../../utils/priceChart';
import type { ChargingWindow, DeleteOverride, SaveOverride } from '../../utils/schedule';
import { PeriodSheet } from '../PeriodSheet';
import { ChartActions } from './ChartActions';
import { ChartFooter } from './ChartFooter';
import { ChartOverlay, ChartStatic } from './ChartLayers';
import { ChartReadout } from './ChartReadout';
import { ChartTable } from './ChartTable';
import { NARROW_PX, activePeriods, describeHour, hourSentence, iso, spanLabel, type Readout } from './model';

export interface ChartViewProps {
  rates: Rate[];
  schedule?: Schedule;
  consumption?: HourlyEnergy[];
  markers?: ChartMarker[];
  history?: PlannedWindow[];
  timezone: string;
  overrides: ScheduleOverride[];
  onCreateOverride: SaveOverride;
  onDeleteOverride: DeleteOverride;
}

const NO_MARKERS: ChartMarker[] = [];
const NO_HISTORY: PlannedWindow[] = [];
const PRESETS: PresetId[] = ['next24', 'today', 'tomorrow', 'recent', 'all'];

// The chart with data: owns view, pin, size and gestures.
export function ChartView({
  rates, schedule, consumption, markers = NO_MARKERS, history = NO_HISTORY, timezone, overrides, onCreateOverride, onDeleteOverride,
}: ChartViewProps) {
  const { t, locale } = useTranslation();
  const now = useNow(30_000);
  const panelId = useId();
  const [state, dispatch] = useReducer(chartReducer, { view: null, pinStart: null });
  const [scheduling, setScheduling] = useState<ChargingWindow | null>(null);
  const [percentiles, setPercentiles] = useState(storedPercentiles);
  const [size, setSize] = useState({ w: 0, h: 0 });
  const [plotEl, setPlotEl] = useState<HTMLDivElement | null>(null);

  const plotRef = useCallback((node: HTMLDivElement | null) => {
    if (!node) return;
    setPlotEl(node);
    const measure = () => {
      const w = node.clientWidth;
      const h = node.clientHeight;
      setSize((prev) => (prev.w === w && prev.h === h ? prev : { w, h }));
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(node);
    return () => {
      ro.disconnect();
      setPlotEl(null);
    };
  }, []);

  const narrow = size.w > 0 && size.w < NARROW_PX;
  const hours = useMemo(() => buildHours(rates, timezone), [rates, timezone]);
  const total = hours.length;
  const hourIndex = useMemo(() => new Map(hours.map((h, i) => [h.startMs, i])), [hours]);

  const view: View = state.view ?? { kind: 'preset', id: narrow ? 'next24' : 'recent' };
  const requested = view.kind === 'preset' ? view.id : null;
  // A preset without data (tomorrow before publication, today after a stale refresh) shows everything.
  const activePreset = useMemo(
    () => (requested === null || requested === 'all' || presetWindow(requested, hours, now, timezone) ? requested : 'all'),
    [requested, hours, now, timezone],
  );
  const zoomed = activePreset !== 'all';
  const resolved = useMemo(
    () => resolveView(state.view ?? { kind: 'preset', id: narrow ? 'next24' : 'recent' }, hours, now, timezone),
    [state.view, narrow, hours, now, timezone],
  );
  const win = useMemo<Win>(() => ({ start: resolved.start, span: resolved.span }), [resolved.start, resolved.span]);
  const winEnd = win.start + win.span - 1;
  const range = windowRange(hours, win);

  // The colour bounds describe recent prices (yesterday onwards), as they did
  // before the chart kept two weeks: browsing history must not recolour today.
  const sortedPrices = useMemo(() => {
    const recent = presetWindow('recent', hours, now, timezone);
    const from = recent ? hours.slice(recent.start, recent.start + recent.span) : hours;
    return from.map((h) => h.price).sort((a, b) => a - b);
  }, [hours, now, timezone]);
  const { lower, upper } = percentiles;
  const low = percentile(sortedPrices, lower / 100);
  const mid = percentile(sortedPrices, (lower + upper) / 200);
  const high = percentile(sortedPrices, upper / 100);

  const usage = useMemo(() => usageByHour(consumption), [consumption]);
  // Every live status update brings a new schedule object; key on the content so the
  // static layers, the table and the readout only re-render when the plan really changed.
  const periodsKey = useMemo(() => JSON.stringify(activePeriods(schedule)), [schedule]);
  const periods = useMemo(() => JSON.parse(periodsKey) as SchedulePeriod[], [periodsKey]);
  // The plan covers from now on; what was planned before now comes from history.
  const ranges = useMemo(
    () => periods.map((p) => ({ startMs: Math.max(Date.parse(p.start), now), endMs: Date.parse(p.end) })).filter((r) => r.endMs > r.startMs),
    [periods, now],
  );
  const pastRanges = useMemo(
    () => history.map((w) => ({ startMs: Date.parse(w.start), endMs: Math.min(Date.parse(w.end), now) })).filter((r) => r.endMs > r.startMs),
    [history, now],
  );
  const describedPeriods = useMemo<SchedulePeriod[]>(
    () => [...history.map((w) => ({ start: w.start, end: w.end, power: w.power, price: 0, reason: w.reason })), ...periods],
    [history, periods],
  );
  const bands = useMemo(
    () => plotBands(size.w, size.h, { usage: usage.maxWh > 0, compact: narrow }),
    [size.w, size.h, usage.maxWh, narrow],
  );

  const nowSlot = slotAtTime(hours, now);
  const { currentIdx, pastCount } = useMemo(() => {
    let past = 0;
    let current = -1;
    hours.forEach((h, i) => {
      if (h.endMs <= now) past = i + 1;
      else if (h.startMs <= now && current < 0) current = i;
    });
    return { currentIdx: current, pastCount: past };
  }, [hours, now]);

  const pinIdx = state.pinStart === null ? null : hourIndex.get(state.pinStart) ?? null;

  const setWindow = useCallback((w: Win) => {
    const r = windowRange(hours, w);
    dispatch({ type: 'view', view: { kind: 'custom', startMs: r.startMs, endMs: r.endMs }, range: r });
  }, [hours]);
  const onPin = useCallback((slot: number) => {
    if (hours[slot]) dispatch({ type: 'pin', startMs: hours[slot].startMs });
  }, [hours]);
  const onZoomTo = useCallback((from: number, to: number) => setWindow({ start: from, span: to - from + 1 }), [setWindow]);
  const onReset = useCallback(() => dispatch({ type: 'reset' }), []);
  const ctx = useMemo(() => ({ plot: bands.plot, win, total, zoomed }), [bands.plot, win, total, zoomed]);
  const { preview, selection, handlers, onKeyDown: gestureKey } = usePriceChartGestures({
    el: plotEl, ctx, onPin, onZoomTo, onWindow: setWindow, onReset,
  });

  // Pins a slot (never toggles it off) and pans the window when it would leave it.
  const pinSlot = useCallback((slot: number) => {
    if (slot < 0 || slot >= total || slot === pinIdx) return;
    dispatch({ type: 'pin', startMs: hours[slot].startMs });
    if (slot < win.start) setWindow(panBy(win, slot - win.start, total));
    else if (slot > winEnd) setWindow(panBy(win, slot - winEnd, total));
  }, [total, pinIdx, hours, win, winEnd, setWindow]);
  const onStep = useCallback((dir: -1 | 1) => {
    if (pinIdx !== null) pinSlot(pinIdx + dir);
  }, [pinIdx, pinSlot]);
  const onUnpin = useCallback(() => dispatch({ type: 'unpin' }), []);

  const pinned = state.pinStart !== null;
  useEffect(() => {
    if (!pinned) return;
    const onDown = (e: PointerEvent) => {
      const target = e.target instanceof Element ? e.target : null;
      const root = document.getElementById(panelId);
      if (!target || !root || root.contains(target) || target.closest('dialog')) return;
      dispatch({ type: 'unpin' });
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !document.querySelector('dialog[open]')) dispatch({ type: 'unpin' });
    };
    document.addEventListener('pointerdown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('pointerdown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [pinned, panelId]);

  const onKeyDown = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    gestureKey(e);
    let target: number;
    switch (e.key) {
      case 'ArrowLeft':
      case 'ArrowRight':
        if (pinIdx === null) target = currentIdx >= win.start && currentIdx <= winEnd ? currentIdx : win.start;
        else target = pinIdx + (e.key === 'ArrowLeft' ? -1 : 1);
        break;
      case 'Home':
        target = win.start;
        break;
      case 'End':
        target = winEnd;
        break;
      case 'Escape':
        dispatch({ type: 'unpin' });
        return;
      default:
        return;
    }
    e.preventDefault();
    pinSlot(target);
  };

  const hourCtx = useMemo(
    () => ({ locale, tz: timezone, usage: usage.map, periods: describedPeriods, markers, t }),
    [locale, timezone, usage.map, describedPeriods, markers, t],
  );
  // A hover left over from before a wheel zoom or pan may lie outside the new window.
  const previewIdx = preview !== null && preview >= win.start && preview <= winEnd ? preview : null;
  const sel = selection && selection.to < total ? selection : null;
  const shownIdx = previewIdx ?? pinIdx;
  const selFrom = sel?.from ?? -1;
  const selTo = sel?.to ?? -1;
  const readout = useMemo<Readout>(() => {
    if (selFrom >= 0) {
      const w = { start: selFrom, span: selTo - selFrom + 1 };
      const r = windowRange(hours, w);
      return { kind: 'range', label: spanLabel(r.startMs, r.endMs, locale, timezone), stats: visibleStats(hours, w) };
    }
    if (shownIdx !== null) return { kind: 'hour', info: describeHour(hours[shownIdx], hourCtx) };
    return { kind: 'idle', stats: visibleStats(hours, win) };
  }, [selFrom, selTo, shownIdx, hours, hourCtx, win, locale, timezone]);

  const focusIdx = pinIdx ?? win.start;
  const valueText = useMemo(
    () => (hours[focusIdx] ? hourSentence(describeHour(hours[focusIdx], hourCtx), t) : ''),
    [focusIdx, hours, hourCtx, t],
  );

  const presetLabels = useMemo(() => ({
    next24: presetLabel('next24', locale),
    today: presetLabel('today', locale),
    tomorrow: presetLabel('tomorrow', locale),
    recent: presetLabel('recent', locale),
    all: t('price.rangeAll'),
  }), [locale, t]);
  const hasTomorrow = useMemo(() => presetWindow('tomorrow', hours, now, timezone) !== null, [hours, now, timezone]);
  const choosePreset = (id: PresetId) => {
    const next: View = { kind: 'preset', id };
    dispatch({ type: 'view', view: next, range: windowRange(hours, resolveView(next, hours, now, timezone)) });
  };

  const allPast = range.endMs <= now;
  const openScheduling = () => setScheduling({
    start: iso(Math.max(Date.now(), range.startMs)),
    end: iso(range.endMs),
  });

  const aside = <div className="pc-head">
    <div className="seg pc-range" role="group" aria-label={t('price.resetZoom')}>
      {PRESETS.map((id) => <button key={id} type="button" className={cx('seg__item', activePreset === id && 'is-selected')}
        aria-pressed={activePreset === id} disabled={id === 'tomorrow' && !hasTomorrow} onClick={() => choosePreset(id)}>
        <span className="seg__label">{presetLabels[id]}</span>
      </button>)}
    </div>
    <IconButton icon="chevron-left" label={t('common.previous')} disabled={win.start <= 0}
      onClick={() => setWindow(panBy(win, -win.span, total))} />
    <IconButton icon="chevron-right" label={t('common.next')} disabled={winEnd >= total - 1}
      onClick={() => setWindow(panBy(win, win.span, total))} />
    <IconButton icon="calendar-bolt" label={t('price.scheduleVisible')} disabled={allPast} onClick={openScheduling} />
  </div>;

  return <Panel id={panelId} className="pc"
    title={<>{t('price.heading')} <span className="pc-unit">PLN/kWh</span></>} aside={aside}>
    <ChartReadout data={readout} />
    <div ref={plotRef} className="pc-plot" tabIndex={0} role="slider" aria-orientation="horizontal"
      aria-label={t('price.heading')} aria-valuemin={1} aria-valuemax={total} aria-valuenow={focusIdx + 1}
      aria-valuetext={valueText} {...handlers} onKeyDown={onKeyDown}>
      {size.w > 0 && size.h > 0 && <svg className="pc-svg" width={size.w} height={size.h}
        viewBox={`0 0 ${size.w} ${size.h}`} aria-hidden="true" focusable="false">
        <ChartStatic hours={hours} win={win} bands={bands} low={low} mid={mid} high={high} ranges={ranges} pastRanges={pastRanges}
          usage={usage} markers={markers} currentIdx={currentIdx} pastCount={pastCount} locale={locale} timezone={timezone} />
        <ChartOverlay bands={bands} win={win} nowSlot={nowSlot} preview={previewIdx} pinned={pinIdx} selection={sel} />
      </svg>}
    </div>
    <ChartActions hour={pinIdx === null ? null : hours[pinIdx]} canPrev={pinIdx !== null && pinIdx > 0}
      canNext={pinIdx !== null && pinIdx < total - 1} onStep={onStep} onClear={onUnpin} overrides={overrides} nowMs={now} timezone={timezone}
      onCreateOverride={onCreateOverride} onDeleteOverride={onDeleteOverride} />
    <ChartFooter narrow={narrow} lower={lower} upper={upper} sortedPrices={sortedPrices} onChange={setPercentiles} />
    <ChartTable hours={hours} win={win} tz={timezone} usage={usage.map} periods={describedPeriods} markers={markers} />
    {scheduling && <PeriodSheet open title={t('price.scheduleVisible')} initial={scheduling} timezone={timezone}
      onSave={(w) => onCreateOverride({ kind: 'force', ...w })} onClose={() => setScheduling(null)} />}
  </Panel>;
}
