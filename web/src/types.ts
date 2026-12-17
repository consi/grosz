export interface Measurement {
  value: number;
  unit: string;
  timestamp: string; // charger clock
  seenAt?: string; // when the server received it
}

export interface ConnectorInfo {
  id: number;
  status: string;
  transactionId?: number;
  measurements?: Record<string, Measurement>;
}

export interface ChargePointInfo {
  id: string;
  connected: boolean;
  connectedAt?: string;
  vendor?: string;
  model?: string;
  serial?: string;
  firmware?: string;
  connectors: ConnectorInfo[];
}

export interface SchedulePeriod {
  start: string;
  end: string;
  power: number;
  price: number;
  source?: 'auto' | 'user_force';
  // Why the planner picked this period; fillSoc is the raised car limit for cheapFill.
  reason?: PeriodReason;
  fillSoc?: number;
}

export type PeriodReason = 'needed' | 'cheapest' | 'trip' | 'floor' | 'negative' | 'cheapFill' | 'manual';
export type PlanMode = 'charge' | 'wait' | 'trip' | 'floor' | 'full' | 'paused' | 'noRates';

export interface ScheduleSlot {
  date: string;
  deadline: string;
  periods: SchedulePeriod[];
  cost: number;
  energy: number;
  cancelled: boolean;
}

export interface Schedule {
  slots: ScheduleSlot[];
  cost: number;
  energy: number;
  deadline: string;
  mode?: PlanMode;
  target?: number;
  readyBy?: string;
  needKwh?: number;
}

// A window that was planned when it started (GET /api/schedule/history).
export interface PlannedWindow {
  start: string;
  end: string;
  power: number;
  source?: string;
  reason?: PeriodReason;
}

export interface ScheduleOverride {
  id: number;
  kind: 'force' | 'block';
  start: string;
  end: string;
  powerW: number;
  createdAt: string;
}

export interface StatusResponse {
  chargePoints: ChargePointInfo[];
  schedule?: Schedule;
  overrides?: ScheduleOverride[];
  charging: boolean;
  mode: 'off' | 'schedule' | 'force';
  pendingMode?: 'off' | 'schedule' | 'force';
  pendingModeApplyAt?: string;
  soc: number;
  minSoc: number;
  safeSoc: number;
  socTarget: number;
  normalTarget: number;
  planMode?: PlanMode;
  tripReadyBy?: string;
  tripActive?: boolean; // car limit raised by the user (not by a cheap fill)
  fillActive?: boolean; // grosz raised the limit for a cheap fill
  skipReason?: string;
  skipReasonKey?: string;
  skipReasonParams?: Record<string, string>;
  departureTime: string;
  batteryAutonomy: number;
  chargingStatus: number;
  plugStatus: number;
  chargingRemainingTime: number;
  batteryTimestamp?: string;
  vehicleModel?: string;
  vehiclePicture?: string;
  mileage?: number;
  renaultTfaRequired?: boolean;
  // An RTSP camera is configured; the stream is at /api/camera/hls/index.m3u8.
  cameraEnabled?: boolean;
  control?: ProfileStatus;
}

// What grosz wants from the charger, what it believes the charger holds,
// and how the last profile write went (status.control).
export interface ProfileStatus {
  inSync: boolean;
  writesLastHour: number;
  writeBudget: number;
  backoffUntil?: string;
  paused: boolean;
  desired: { allow: boolean; allowEnd?: string; nextStart?: string; powerW?: number; source: 'schedule' | 'force' | 'off' };
  divergesAt?: string;
  nextAllowedAt?: string;
  deferredWhy?: 'not_needed_yet' | 'budget' | 'backoff' | 'spacing';
  lastOp?: { kind: 'hold' | 'window'; source: string; user: boolean; at: string;
    outcome: 'sending' | 'accepted' | 'refused' | 'noReply' | 'notSent'; error?: string; periods: number; validTo: string };
  noCar?: boolean;
  waitingForCar?: 'unplugged' | 'unconfirmed' | 'no_data';
  offeredA?: number;
  powerW?: number;
  attention?: string;
}

export interface RenaultTfaStatus {
  configured: boolean;
  required: boolean;
  pending: boolean;
  obfuscatedEmail?: string;
  completedAt?: string;
}

export interface MeterLive {
  totalPower: number;
  frequency: number;
  phases: { power: number; current: number; voltage: number }[];
  timestamp: string;
}

export interface Rate {
  start: string;
  end: string;
  price: number;
}

export interface OcppEvent {
  id: number;
  timestamp: string;
  direction: string;
  chargeBox: string;
  action: string;
  payload: unknown;
}

export interface HourlyEnergy {
  hour: string;
  energyWh: number;
  powerW: number;
}

export interface Session {
  id: number;
  chargeBox: string;
  connectorId: number;
  transactionId: number;
  idTag?: string;
  startTime: string;
  stopTime?: string;
  meterStart: number;
  meterStop?: number;
  energy: number;
  cost?: number;
  status: string;
}
