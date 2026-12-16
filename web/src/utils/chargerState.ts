import type { ChargePointInfo } from '../types';
import type { TranslationKey } from '../i18n';

// Presentation-level state of a connector. SuspendedEVSE is the charger
// holding power back (e.g. a gap between scheduled windows), which is a normal
// paused state rather than a fault; SuspendedEV is the car pausing itself.
export type ChargerState =
  | 'unplugged' | 'plugged' | 'charging' | 'pausedGap' | 'pausedEV' | 'error' | 'offline';

// Tone drives the shared status colour tokens (--st-*) in App.css.
export type StatusTone = 'charging' | 'ready' | 'paused' | 'idle' | 'error' | 'offline';

export function deriveChargerState(status: string | undefined): ChargerState {
  switch (status) {
    case 'Charging': return 'charging';
    case 'Preparing':
    case 'Finishing': return 'plugged';
    case 'SuspendedEVSE': return 'pausedGap';
    case 'SuspendedEV': return 'pausedEV';
    case 'Faulted': return 'error';
    case 'Unavailable': return 'offline';
    default: return 'unplugged';
  }
}

export const chargerStateTone: Record<ChargerState, StatusTone> = {
  unplugged: 'idle',
  plugged: 'ready',
  charging: 'charging',
  pausedGap: 'paused',
  pausedEV: 'paused',
  error: 'error',
  offline: 'offline',
};

export const chargerStateLabelKey: Record<ChargerState, TranslationKey> = {
  unplugged: 'charger.stateUnplugged',
  plugged: 'charger.statePlugged',
  charging: 'charger.stateCharging',
  pausedGap: 'charger.statePausedGap',
  pausedEV: 'charger.statePaused',
  error: 'charger.stateFault',
  offline: 'charger.stateUnavailable',
};

// Metered power at or above this (W), received recently, means charging.
const CHARGING_W = 500;
const FRESH_MS = 60_000;

// meteredCharging reports whether the meter shows real charging power. The
// Zappi's status can stay on Preparing for over an hour while charging, so
// the meter wins over the status string when it is fresh.
export function meteredCharging(conn: ChargePointInfo['connectors'][number] | undefined, now = Date.now()): boolean | undefined {
  const p = conn?.measurements?.['Power.Active.Import'];
  if (!p?.seenAt || (conn?.transactionId || 0) <= 0) return undefined;
  if (now - Date.parse(p.seenAt) > FRESH_MS) return undefined;
  return p.value >= CHARGING_W;
}

export function chargePointState(cp: ChargePointInfo, now = Date.now()): ChargerState {
  const conn = cp.connectors?.[0];
  if (!conn) return cp.connected ? 'unplugged' : 'offline';
  const state = deriveChargerState(conn.status);
  const metered = meteredCharging(conn, now);
  if (metered === true && state !== 'error' && state !== 'offline') return 'charging';
  if (metered === false && state === 'charging') return 'pausedGap';
  return state;
}

export function formatPower(watts: number): string {
  if (Math.abs(watts) >= 1000) return `${(watts / 1000).toFixed(2)} kW`;
  return `${watts.toFixed(0)} W`;
}
