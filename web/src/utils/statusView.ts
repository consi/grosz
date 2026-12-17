import type { ChargePointInfo, Measurement, ProfileStatus, StatusResponse } from '../types';
import type { TranslationKey } from '../i18n';
import { chargePointState, formatPower, type ChargerState } from './chargerState.ts';
import { validIso } from './time.ts';

export type Tone = 'neutral' | 'info' | 'success' | 'warning' | 'danger';
export type StateIcon = 'plug' | 'plug-in' | 'bolt' | 'clock' | 'pause' | 'alert' | 'unlink';
export type Mode = 'off' | 'schedule' | 'force';
export type Translate = (key: TranslationKey, vars?: Record<string, string | number>) => string;
export interface StatusFormatters { when: (iso: string) => string }
export interface StatusViewOptions { chargerName?: string; primaryId?: string; loading?: boolean }

export interface MetricView { id: 'meter' | 'voltage' | 'current' | 'offered'; label: string; value: string | null }
export interface ChargerView {
  id: string; showId: boolean; hardware: string;
  state: ChargerState | 'none' | 'loading';
  tone: Tone; icon: StateIcon; label: string;
  power: string | null;
  metrics: MetricView[];
}
export interface LineView { text: string; tone: Tone }
export interface ApplyView { text: string; tone: Tone; intent: string; sync: string }
export interface ModeView { value: Mode; pending: Mode | null; applyAt: string | null }
export interface StatusView {
  title: string;
  tone: Tone;
  primary: ChargerView; others: ChargerView[];
  plan: LineView | null; apply: ApplyView | null; budget: LineView | null; mode: ModeView;
}

type ViewState = ChargerView['state'];

const STATE_LOOK: Record<ViewState, { tone: Tone; icon: StateIcon; label: TranslationKey }> = {
  unplugged: { tone: 'neutral', icon: 'plug', label: 'charger.stateUnplugged' },
  plugged: { tone: 'info', icon: 'plug-in', label: 'charger.statePlugged' },
  charging: { tone: 'success', icon: 'bolt', label: 'charger.stateCharging' },
  pausedGap: { tone: 'info', icon: 'clock', label: 'charger.statePausedGap' },
  pausedEV: { tone: 'info', icon: 'pause', label: 'charger.statePaused' },
  error: { tone: 'danger', icon: 'alert', label: 'charger.stateFault' },
  offline: { tone: 'warning', icon: 'unlink', label: 'charger.stateUnavailable' },
  none: { tone: 'neutral', icon: 'unlink', label: 'charger.noChargers' },
  loading: { tone: 'neutral', icon: 'clock', label: 'common.loading' },
};

// Same window chargerState.ts uses for a "recent" meter reading.
const FRESH_MS = 60_000;

const METRIC_LABELS: Record<MetricView['id'], TranslationKey> = {
  meter: 'charger.meter',
  voltage: 'charger.voltage',
  current: 'charger.current',
  offered: 'charger.offered',
};

interface MetricValues { power: string | null; meter: string | null; voltage: string | null; current: string | null; offered: string | null }

const NO_VALUES: MetricValues = { power: null, meter: null, voltage: null, current: null, offered: null };

function chargerView(
  cp: ChargePointInfo | null, state: ViewState, values: MetricValues, showId: boolean, mode: Mode, t: Translate,
): ChargerView {
  const look = STATE_LOOK[state];
  const label = state === 'pausedGap' && mode !== 'schedule' ? 'charger.statePaused' : look.label;
  return {
    id: cp?.id ?? '',
    showId,
    hardware: cp ? [cp.vendor, cp.model].filter(Boolean).join(' ') : '',
    state,
    tone: look.tone,
    icon: look.icon,
    label: t(label),
    power: values.power,
    metrics: (['meter', 'voltage', 'current', 'offered'] as const).map((id) => ({
      id, label: t(METRIC_LABELS[id]), value: values[id],
    })),
  };
}

function metricValues(cp: ChargePointInfo, state: ChargerState, now: number, control?: ProfileStatus): MetricValues {
  const conn = cp.connectors?.[0];
  if (!conn) return NO_VALUES;
  // No readings yet must still let a charging primary fall back to control.powerW / offeredA.
  const m = conn.measurements ?? {};
  const fresh = (x?: Measurement) => !!x && validIso(x.seenAt) && now - Date.parse(x.seenAt) <= FRESH_MS;
  // `anyAge` accepts a reading whatever its age; otherwise only a fresh one counts.
  const pick = (name: string, anyAge: boolean, fallback?: number): number | null => {
    const x = m[name];
    if (x && fresh(x)) return x.value;
    if (typeof fallback === 'number') return fallback;
    return x && anyAge ? x.value : null;
  };
  const fmt = (v: number | null, f: (v: number) => string) => (v === null ? null : f(v));
  const kwh = (wh: number) => `${(wh / 1000).toFixed(2)} kWh`;
  const volts = (v: number) => `${v.toFixed(0)} V`;
  const amps = (a: number) => `${a.toFixed(1)} A`;

  switch (state) {
    case 'charging': return {
      power: fmt(pick('Power.Active.Import', true, control?.powerW), formatPower),
      meter: fmt(pick('Energy.Active.Import.Register', true), kwh),
      voltage: fmt(pick('Voltage', true), volts),
      current: fmt(pick('Current.Import', true), amps),
      offered: fmt(pick('Current.Offered', true, control?.offeredA), amps),
    };
    case 'plugged':
    case 'pausedGap':
    case 'pausedEV': {
      const meterShown = state !== 'plugged' || (conn.transactionId ?? 0) > 0 || conn.status === 'Finishing';
      return {
        power: fmt(pick('Power.Active.Import', false), formatPower),
        meter: meterShown ? fmt(pick('Energy.Active.Import.Register', true), kwh) : null,
        voltage: fmt(pick('Voltage', false), volts),
        current: fmt(pick('Current.Import', false), amps),
        offered: fmt(pick('Current.Offered', false), amps),
      };
    }
    default: return NO_VALUES;
  }
}

export function buildStatusView(
  status: StatusResponse, t: Translate, fmt: StatusFormatters, now: number, opts: StatusViewOptions = {},
): StatusView {
  const mode: Mode = status.mode || 'schedule';
  const cps = status.chargePoints ?? [];
  const showId = cps.length > 1;
  let primary: ChargerView;
  let others: ChargerView[] = [];
  if (opts.loading) {
    primary = chargerView(null, 'loading', NO_VALUES, false, mode, t);
  } else if (cps.length === 0) {
    primary = chargerView(null, 'none', NO_VALUES, false, mode, t);
  } else {
    const primaryCp = cps.find((cp) => cp.id === opts.primaryId) ?? cps[0];
    const row = (cp: ChargePointInfo, control?: ProfileStatus) => {
      const state = chargePointState(cp, now);
      return chargerView(cp, state, metricValues(cp, state, now, control), showId, mode, t);
    };
    primary = row(primaryCp, status.control);
    others = cps.filter((cp) => cp !== primaryCp).map((cp) => row(cp));
  }

  const control = status.control;
  const tone: Tone = control?.attention && primary.tone !== 'danger' ? 'warning' : primary.tone;
  const pending = status.pendingMode && status.pendingMode !== status.mode ? status.pendingMode : null;

  return {
    title: opts.chargerName?.trim() || t('charger.heading'),
    tone,
    primary,
    others,
    plan: planLine(status, t, fmt),
    apply: applyLine(control, t, fmt),
    budget: control
      ? {
        text: t('apply.writes', { writes: control.writesLastHour, budget: control.writeBudget }),
        tone: control.writesLastHour >= control.writeBudget ? 'warning' : 'neutral',
      }
      : null,
    mode: {
      value: mode,
      pending,
      applyAt: validIso(status.pendingModeApplyAt) ? status.pendingModeApplyAt : null,
    },
  };
}

export function planLine(status: StatusResponse, t: Translate, fmt: StatusFormatters): LineView | null {
  // The server keeps a stale planMode while the charger mode is Pause or Force.
  if (status.mode === 'off') return { text: t('plan.modeOff'), tone: 'warning' };
  if (status.mode === 'force') return { text: t('plan.modeForce'), tone: 'warning' };
  const schedule = status.schedule;
  const readyBy = validIso(schedule?.readyBy) ? schedule.readyBy : undefined;
  const tripActive = !!status.tripActive || validIso(status.tripReadyBy);
  const neutral = (text: string): LineView => ({ text, tone: 'neutral' });
  const warning = (text: string): LineView => ({ text, tone: 'warning' });
  switch (status.planMode ?? schedule?.mode) {
    case 'charge': return neutral(t('plan.charge', {
      target: Math.round(schedule?.target || status.normalTarget),
      time: readyBy ? fmt.when(readyBy) : status.departureTime,
    }));
    case 'wait': return neutral(t('plan.wait', { soc: Math.round(status.soc), safe: Math.round(status.safeSoc) }));
    case 'trip': {
      const by = validIso(status.tripReadyBy) ? status.tripReadyBy : readyBy;
      return neutral(t('plan.trip', {
        target: Math.round(status.socTarget || schedule?.target || 0),
        time: by ? fmt.when(by) : status.departureTime,
      }));
    }
    case 'floor': return warning(t('plan.floor', { min: Math.round(status.minSoc) }));
    case 'full': return status.fillActive && !tripActive
      ? neutral(t('plan.fillActive', { target: Math.round(status.socTarget) }))
      : neutral(t('plan.full'));
    case 'paused': return warning(t('plan.paused'));
    case 'noRates': return warning(t('plan.noRates'));
    default: return null;
  }
}

export function applyLine(control: ProfileStatus | undefined, t: Translate, fmt: StatusFormatters): ApplyView | null {
  if (!control) return null;
  const only = (text: string, tone: Tone): ApplyView => ({ text, tone, intent: '', sync: '' });
  if (control.attention) return only(t('apply.attention'), 'warning');
  if (control.waitingForCar === 'unplugged') return only(t('apply.carUnplugged'), 'warning');
  if (control.waitingForCar) return only(t('apply.waitingCar'), 'info');

  const d = control.desired;
  let intent: string;
  if (d.allow) {
    intent = d.source === 'force' || !validIso(d.allowEnd)
      ? t('apply.chargingNow')
      : t('apply.chargingUntil', { time: fmt.when(d.allowEnd) });
  } else {
    intent = validIso(d.nextStart) ? t('apply.pausedUntil', { time: fmt.when(d.nextStart) }) : t('apply.paused');
  }

  let sync = '';
  let tone: Tone = 'neutral';
  if (!control.noCar) {
    const retry = validIso(control.nextAllowedAt)
      ? control.nextAllowedAt
      : validIso(control.backoffUntil) ? control.backoffUntil : undefined;
    const op = control.lastOp;
    const late = (key: TranslationKey, time: string) => {
      tone = 'warning';
      return t(key, { time: fmt.when(time) });
    };
    if (!control.inSync) {
      if (op?.outcome === 'refused' && retry) sync = late('apply.refused', retry);
      else if (op?.outcome === 'noReply' && retry) sync = late('apply.timeout', retry);
      else if (control.deferredWhy === 'budget' && retry) sync = late('apply.rateLimited', retry);
      else sync = t('apply.sending');
    } else if (op?.outcome === 'accepted' && validIso(op.at)) {
      sync = t('apply.applied', { time: fmt.when(op.at) });
    }
  }
  return { text: sync ? `${intent} · ${sync}` : intent, tone, intent, sync };
}

// The server debounces mode changes for 3 s and its timestamp has second precision.
export function pendingRemainingMs(applyAt: string | null | undefined, now: number): number {
  if (!validIso(applyAt)) return 3000;
  return Math.min(3500, Math.max(300, Date.parse(applyAt) - now));
}
