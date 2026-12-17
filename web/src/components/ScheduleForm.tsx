import { memo, useId, useMemo, useState } from 'react';
import type { PeriodReason, PlanMode, Schedule, ScheduleOverride, SchedulePeriod } from '../types';
import { useTranslation, type TranslationKey } from '../i18n';
import { Button, Field, Icon, IconButton, Notice, Panel, Sheet, StatusLabel } from '../ui';
import { PeriodSheet } from './PeriodSheet';
import { useNow } from '../hooks/useNow';
import { fmtDay, fmtTime, makeWhen, validIso } from '../utils/time';
import {
  fromZonedInput, minuteNow, nextDeparture, toZonedInput,
  type ChargingWindow, type SaveOverride, type DeleteOverride, type MutationResult,
} from '../utils/schedule';

export interface PlanState {
  mode?: PlanMode;
  soc: number;
  safeSoc: number;
  minSoc: number;
  normalTarget: number;
  socTarget: number;
  tripReadyBy?: string;
  departureTime: string;
  tripActive?: boolean;
  fillActive?: boolean;
}

interface Props {
  schedule?: Schedule;
  overrides: ScheduleOverride[];
  plan: PlanState;
  skipReason?: string;
  skipReasonKey?: string;
  skipReasonParams?: Record<string, string>;
  onApply: () => Promise<MutationResult>;
  onCancel: () => Promise<MutationResult>;
  onCreateOverride: SaveOverride;
  onDeleteOverride: DeleteOverride;
  onTripStart: (target: number, readyBy: string) => Promise<MutationResult>;
  onTripCancel: () => Promise<MutationResult>;
  timezone: string;
  refreshing: boolean;
}

type WindowRow = {
  key: string;
  window: ChargingWindow;
  override?: ScheduleOverride;
  period?: SchedulePeriod;
  cancelledDate?: string;
};

type Editing = { window: ChargingWindow; id?: number; original?: ChargingWindow; add: boolean };

const REASON_KEYS: Record<Exclude<PeriodReason, 'manual'>, TranslationKey> = {
  needed: 'schedule.reason.needed',
  cheapest: 'schedule.reason.cheapest',
  trip: 'schedule.reason.trip',
  floor: 'schedule.reason.floor',
  negative: 'schedule.reason.negative',
  cheapFill: 'schedule.reason.cheapFill',
};

const HOUR = 3600000;
const NO_WINDOW: ChargingWindow = { start: '', end: '' };

const sameWindow = (a: ChargingWindow, b: ChargingWindow) =>
  Date.parse(a.start) === Date.parse(b.start) && Date.parse(a.end) === Date.parse(b.end);

// Saved manual windows live in the same list as automatic periods, including
// during the debounce. Their stable IDs remain the source of edit/delete actions.
function buildRows(schedule: Schedule | undefined, overrides: ScheduleOverride[]): WindowRow[] {
  const slots = schedule?.slots || [];
  const rows: WindowRow[] = overrides.filter((o) => o.kind === 'force').map((override) => {
    const slot = slots.find((s) => (s.periods || []).some((p) => p.source === 'user_force' && sameWindow(p, override)));
    return { key: `override-${override.id}`, window: override, override,
      cancelledDate: slot?.cancelled ? slot.date : undefined };
  });
  for (const slot of slots) {
    for (const period of slot.periods || []) {
      // Zero-power entries (if the backend ever reports gaps) are not charging windows.
      if (typeof period.power === 'number' && period.power <= 0) continue;
      // Manual windows are listed from their overrides (stable IDs) above.
      if (period.source === 'user_force') continue;
      rows.push({ key: `${slot.date}-${period.start}`, window: period, period,
        cancelledDate: slot.cancelled ? slot.date : undefined });
    }
  }
  return rows.sort((a, b) => Date.parse(a.window.start) - Date.parse(b.window.start));
}

function dayAndRange(w: ChargingWindow, locale: string, tz: string): { day: string; range: string } {
  const day = fmtDay(w.start, locale, tz, { weekday: true });
  const endDay = fmtDay(w.end, locale, tz, { weekday: true });
  return { day, range: `${fmtTime(w.start, locale, tz)}–${day !== endDay ? `${endDay} ` : ''}${fmtTime(w.end, locale, tz)}` };
}

export const ScheduleForm = memo(function ScheduleForm({ schedule, overrides, plan, skipReason, skipReasonKey,
  skipReasonParams, onApply, onCancel, onCreateOverride, onDeleteOverride, onTripStart, onTripCancel,
  timezone, refreshing }: Props) {
  const { t, locale } = useTranslation();
  const [editing, setEditing] = useState<Editing | null>(null);
  const [tripOpen, setTripOpen] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const now = useNow();
  const when = useMemo(() => makeWhen(locale, timezone, now), [locale, timezone, now]);
  const rows = useMemo(() => buildRows(schedule, overrides), [schedule, overrides]);
  const activeOverrides = useMemo(() => overrides
    .filter((o) => Date.parse(o.end) > now)
    .sort((a, b) => Date.parse(a.start) - Date.parse(b.start)), [overrides, now]);
  // Formatting builds Intl formatters per call; do it once per data change, not on every live update.
  const rowText = useMemo(() => rows.map((r) => dayAndRange(r.window, locale, timezone)), [rows, locale, timezone]);
  const overrideText = useMemo(() => activeOverrides.map((o) => dayAndRange(o, locale, timezone)),
    [activeOverrides, locale, timezone]);
  const departure = useMemo(() => nextDeparture(plan.departureTime || '07:00', timezone, new Date(now)),
    [plan.departureTime, timezone, now]);

  const act = async (action: () => Promise<MutationResult>) => {
    setBusy(true);
    setError('');
    try {
      const result = await action();
      if (!result.ok) setError(result.error || t('schedule.overrideError'));
      return result.ok;
    } catch {
      setError(t('schedule.overrideError'));
      return false;
    } finally { setBusy(false); }
  };
  const remove = (row: WindowRow) => {
    void act(() => onCreateOverride({ kind: 'block', start: row.window.start, end: row.window.end }, row.override?.id));
  };
  const add = () => {
    const start = Math.ceil(Date.now() / HOUR) * HOUR;
    setTripOpen(false);
    setEditing({ window: { start: new Date(start).toISOString(), end: new Date(start + HOUR).toISOString() }, add: true });
  };
  const edit = (row: WindowRow) => {
    setTripOpen(false);
    setEditing({
      window: row.window, id: row.override?.id, add: false,
      original: row.override ? undefined : { start: row.window.start, end: row.window.end },
    });
  };
  const chargeNow = (hours: number) => {
    const start = minuteNow();
    void act(() => onCreateOverride({
      kind: 'force', start: new Date(start).toISOString(), end: new Date(start + hours * HOUR).toISOString(),
    }));
  };
  const skipTonight = () => {
    const start = minuteNow();
    // `departure` follows a once-a-minute clock; recompute so the block never ends before it starts.
    const end = nextDeparture(plan.departureTime || '07:00', timezone, new Date(start));
    void act(() => onCreateOverride({ kind: 'block', start: new Date(start).toISOString(), end }));
  };
  const tripActive = !!plan.tripActive || validIso(plan.tripReadyBy);
  // A trip started elsewhere unmounts the trip sheet; forget it so it does not pop up when the trip ends.
  if (tripOpen && tripActive) setTripOpen(false);

  const mode = plan.mode ?? schedule?.mode;
  const skipMessage = skipReasonKey
    ? t(`schedule.skip.${skipReasonKey}` as TranslationKey, skipReasonParams)
    : skipReason || '';
  const paused = skipReasonKey === 'user_cancelled' || mode === 'paused';
  const reasonLabel = (row: WindowRow) => {
    if (row.override) return t('schedule.manual');
    const reason = row.period?.reason;
    if (!reason || reason === 'manual') return t('schedule.automatic');
    return t(REASON_KEYS[reason], { soc: Math.round(row.period?.fillSoc ?? 0) });
  };

  const updating = <span className="sched-updating">
    <span className="sched-updating__size" aria-hidden="true">{t('schedule.updating')}</span>
    <span className="sched-updating__live" role="status">{refreshing ? t('schedule.updating') : ''}</span>
  </span>;

  return <Panel className="sched" title={t('schedule.heading')} aside={updating}>
    {schedule && <div className="sched-totals" aria-busy={refreshing}>
      <p className="sched-totals__energy">{schedule.energy} <span className="sched-totals__unit">kWh</span></p>
      <p className="sched-totals__cost num">{t('schedule.estCost', { cost: (schedule.cost ?? 0).toFixed(2) })}</p>
    </div>}

    <div className="sched-quick" role="group" aria-label={t('schedule.quickActions')}>
      <Button disabled={busy} onClick={() => chargeNow(1)}>{t('schedule.chargeNow', { hours: 1 })}</Button>
      <Button disabled={busy} onClick={() => chargeNow(2)}>{t('schedule.chargeNow', { hours: 2 })}</Button>
      <Button className="sched-quick__two" disabled={busy} onClick={skipTonight}>
        <span>{t('schedule.skipTonight')}</span>
        <span className="sched-quick__sub">{t('schedule.skipTonightHint', { time: when(departure) })}</span>
      </Button>
      {tripActive
        ? <Button variant="danger" disabled={busy} onClick={() => void act(onTripCancel)}>{t('trip.cancel')}</Button>
        : <Button disabled={busy} aria-haspopup="dialog"
          onClick={() => { setEditing(null); setTripOpen(true); }}>{t('trip.button')}</Button>}
    </div>

    {error && <p className="sched-error" role="alert"><Icon name="alert" size={16} /><span>{error}</span></p>}

    {skipReason && <Notice tone="neutral">
      {t('schedule.automaticSkipped', { reason: skipMessage })}
    </Notice>}

    {tripActive && <p className="sched-line">
      <StatusLabel tone="info" icon="calendar-bolt" size="sm">{validIso(plan.tripReadyBy)
        ? t('trip.active', { target: Math.round(plan.socTarget), time: when(plan.tripReadyBy) })
        : t('trip.activeNoTime', { target: Math.round(plan.socTarget) })}</StatusLabel>
    </p>}
    {plan.fillActive && !tripActive && <p className="sched-line">
      <StatusLabel tone="success" icon="bolt" size="sm">{t('plan.fillActive', { target: Math.round(plan.socTarget) })}</StatusLabel>
    </p>}

    <div className="sched-scroll">
      {rows.length > 0 && <ul className="sched-list">
        {rows.map((row, i) => {
          const { override } = row;
          const floor = !override && row.period?.reason === 'floor';
          return <li key={row.key} className={`sched-row${row.cancelledDate ? ' is-cancelled' : ''}`}>
            <div className="sched-row__info">
              <div className="sched-row__meta">
                <span className="sched-row__date">{rowText[i].day}</span>
                {floor
                  ? <StatusLabel tone="danger" size="sm">{reasonLabel(row)}</StatusLabel>
                  : <span className="sched-row__reason">{reasonLabel(row)}</span>}
              </div>
              <div className="sched-row__range num">{rowText[i].range}</div>
            </div>
            <div className="sched-row__actions">
              {row.cancelledDate
                ? <Button size="sm" disabled={busy} onClick={() => void act(() => onCreateOverride(
                  { kind: 'force', start: row.window.start, end: row.window.end }, row.override?.id))}>{t('schedule.restore')}</Button>
                : <>
                  <IconButton icon="edit" size="sm" label={t('schedule.edit')} disabled={busy}
                    aria-haspopup="dialog" onClick={() => edit(row)} />
                  <IconButton icon="trash" size="sm" variant="danger" label={t('schedule.delete')} disabled={busy}
                    onClick={() => remove(row)} />
                  {override && <IconButton icon="pin-off" size="sm" label={t('schedule.unpin')} disabled={busy}
                    onClick={() => void act(() => onDeleteOverride(override.id))} />}
                </>}
            </div>
          </li>;
        })}
      </ul>}

      {activeOverrides.length > 0 && <>
        <h3 className="sched-sub">{t('schedule.overrides')} <span className="sched-sub__count num">{activeOverrides.length}</span></h3>
        <ul className="sched-list">
          {activeOverrides.map((o, i) => <li className="sched-row sched-row--override" key={o.id}>
            <div className="sched-row__info">
              <StatusLabel tone={o.kind === 'force' ? 'success' : 'danger'} icon={o.kind === 'force' ? 'bolt' : 'pause'} size="sm">
                {t(o.kind === 'force' ? 'schedule.forced' : 'schedule.blocked')}
              </StatusLabel>
              <div className="sched-row__range num">{overrideText[i].day} · {overrideText[i].range}</div>
            </div>
            <div className="sched-row__actions">
              {o.kind === 'block' && <Button size="sm" disabled={busy}
                onClick={() => void act(() => onCreateOverride({ kind: 'force', start: o.start, end: o.end }, o.id))}>{t('schedule.restore')}</Button>}
              <IconButton icon="x" size="sm" variant="danger" label={t('schedule.removeOverride')} disabled={busy}
                onClick={() => void act(() => onDeleteOverride(o.id))} />
            </div>
          </li>)}
        </ul>
      </>}
    </div>

    <div className="sched-foot">
      <Button icon="plus" disabled={busy} aria-haspopup="dialog" onClick={add}>{t('schedule.addCustom')}</Button>
      {(rows.length > 0 || activeOverrides.length > 0) && <Button variant="quiet" disabled={busy || refreshing}
        onClick={() => void act(onCancel)}>{t('schedule.cancelAll')}</Button>}
      {(paused || (rows.length === 0 && !skipReason)) && <Button variant="primary" className="sched-foot__main"
        disabled={busy || refreshing} onClick={() => void act(onApply)}>
        {t(paused ? 'schedule.resumeAutomatic' : 'schedule.optimizeApply')}
      </Button>}
    </div>

    <PeriodSheet open={editing !== null} title={t(editing?.add === false ? 'schedule.edit' : 'schedule.addCustom')}
      initial={editing?.window ?? NO_WINDOW} timezone={timezone} onClose={() => setEditing(null)}
      onSave={(window) => onCreateOverride({ kind: 'force', ...window, original: editing?.original }, editing?.id)} />

    {tripOpen && !tripActive && <TripSheet timezone={timezone} departure={departure}
      onClose={() => setTripOpen(false)}
      onSave={async (target, by) => {
        const result = await onTripStart(target, by);
        if (result.ok) setTripOpen(false);
        return result;
      }} />}
  </Panel>;
});

// Mounted only while open, so every opening starts from fresh values.
function TripSheet({ timezone, departure, onSave, onClose }: {
  timezone: string;
  departure: string;
  onSave: (target: number, readyBy: string) => Promise<MutationResult>;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const formId = useId();
  const [target, setTarget] = useState('100');
  const [readyBy, setReadyBy] = useState(() => toZonedInput(departure, timezone));
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const submit = async () => {
    if (saving) return;
    setError('');
    const pct = Number(target);
    if (!Number.isFinite(pct) || pct < 50 || pct > 100) { setError(t('trip.invalidTarget')); return; }
    let iso: string;
    try {
      iso = fromZonedInput(readyBy, timezone);
      if (Date.parse(iso) <= Date.now()) throw new Error();
    } catch { setError(t('trip.invalidTime')); return; }
    setSaving(true);
    try {
      const result = await onSave(Math.round(pct), iso);
      if (!result.ok) setError(result.error || t('trip.error'));
    } catch { setError(t('trip.error')); }
    finally { setSaving(false); }
  };
  // Closing mid-save would hide a failure, so Esc and the close button wait for the result.
  const close = () => { if (!saving) onClose(); };
  return <Sheet open onClose={close} title={t('trip.button')} size="full" dismissible={!saving}
    footer={<>
      <Button onClick={onClose} disabled={saving}>{t('common.cancel')}</Button>
      <Button variant="primary" type="submit" form={formId} busy={saving} disabled={!readyBy}>{t('trip.start')}</Button>
    </>}>
    <form id={formId} className="sched-form" noValidate onSubmit={(e) => { e.preventDefault(); void submit(); }}>
      <p className="sched-form__help">{t('trip.hint')}</p>
      <Field label={t('trip.target')} layout="stack">
        {(a11y) => <input {...a11y} type="number" inputMode="numeric" min={50} max={100} step={5} data-autofocus
          value={target} onChange={(e) => setTarget(e.target.value)} disabled={saving} />}
      </Field>
      <Field label={`${t('trip.readyBy')} (${timezone})`} layout="stack">
        {(a11y) => <input {...a11y} type="datetime-local" step={60}
          value={readyBy} onChange={(e) => setReadyBy(e.target.value)} disabled={saving} />}
      </Field>
      <p className="sched-form__error" role="alert">{error}</p>
    </form>
  </Sheet>;
}
