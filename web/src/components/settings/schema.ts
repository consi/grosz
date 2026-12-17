// Settings fields and how they are grouped into panes. Pure so it can be unit tested.
import type { TranslationKey } from '../../i18n';
import en from '../../i18n/en.ts';

export interface SettingField {
  key: string;
  labelKey: TranslationKey;
  type: 'text' | 'number' | 'toggle' | 'select' | 'password' | 'time' | 'language';
  options?: string[];
  helpKey?: TranslationKey;
  placeholder?: string;
  min?: number;
  max?: number;
  step?: number;
}

export interface SettingGroup {
  titleKey: TranslationKey;
  keys: SettingField[];
}

export type PaneExtra = 'maintenance' | 'passkeys';

export interface SettingsPane {
  id: string;
  titleKey: TranslationKey;
  groups: SettingGroup[];
  extra?: PaneExtra;
}

const FALLBACK_TIMEZONES = [
  'UTC', 'Europe/Warsaw', 'Europe/London', 'Europe/Berlin', 'Europe/Paris',
  'Europe/Rome', 'Europe/Madrid', 'Europe/Amsterdam', 'Europe/Prague',
  'Europe/Stockholm', 'Europe/Helsinki', 'Europe/Bucharest', 'Europe/Athens',
  'America/New_York', 'America/Chicago', 'America/Denver', 'America/Los_Angeles',
  'Asia/Tokyo', 'Asia/Shanghai', 'Australia/Sydney',
];

export const TIMEZONES: string[] = (() => {
  try {
    return Intl.supportedValuesOf('timeZone');
  } catch {
    return FALLBACK_TIMEZONES;
  }
})();

const display: SettingGroup = {
  titleKey: 'settings.display',
  keys: [
    { key: 'display.language', labelKey: 'settings.language', type: 'language' },
    { key: 'display.timezone', labelKey: 'settings.timezone', type: 'select', options: TIMEZONES },
  ],
};

const userManagement: SettingGroup = {
  titleKey: 'settings.userManagement',
  keys: [
    { key: 'auth.username', labelKey: 'settings.username', type: 'text' },
    { key: 'auth.password', labelKey: 'settings.password', type: 'password' },
    { key: 'auth.session_lifetime_days', labelKey: 'settings.sessionLifetimeDays', type: 'number' },
  ],
};

const ocppServer: SettingGroup = {
  titleKey: 'settings.ocppServer',
  keys: [
    { key: 'ocpp.auth_key', labelKey: 'settings.authKey', type: 'password' },
  ],
};

const charger: SettingGroup = {
  titleKey: 'settings.charger',
  keys: [
    { key: 'zappi.charge_box_id', labelKey: 'settings.chargeBoxId', type: 'text' },
    { key: 'zappi.charger_name', labelKey: 'settings.displayName', type: 'text' },
    { key: 'zappi.qr_url', labelKey: 'settings.qrCodeUrl', type: 'text' },
    { key: 'charger.max_power', labelKey: 'settings.maxPower', type: 'number' },
    { key: 'charger.min_power', labelKey: 'settings.minPower', type: 'number' },
    { key: 'charger.phases', labelKey: 'settings.phases', type: 'select', options: ['1', '3'] },
    { key: 'zappi.id_tag', labelKey: 'settings.idTag', type: 'text' },
    { key: 'zappi.meter_interval', labelKey: 'settings.meterInterval', type: 'number' },
    { key: 'charger.status_check_minutes', labelKey: 'settings.statusCheckMinutes', type: 'number' },
  ],
};

const tariff: SettingGroup = {
  titleKey: 'settings.tariff',
  keys: [
    { key: 'tariff.pstryk_token', labelKey: 'settings.pstrykToken', type: 'password' },
  ],
};

const abrp: SettingGroup = {
  titleKey: 'settings.abrp',
  keys: [
    { key: 'abrp.token', labelKey: 'settings.abrpToken', type: 'password' },
  ],
};

const energyMeter: SettingGroup = {
  titleKey: 'settings.energyMeter',
  keys: [
    { key: 'meter.url', labelKey: 'settings.meterUrl', type: 'text' },
    { key: 'meter.interval', labelKey: 'settings.pollInterval', type: 'number' },
  ],
};

export const VEHICLE_GROUP: SettingGroup = {
  titleKey: 'settings.vehicle',
  keys: [
    { key: 'vehicle.renault_user', labelKey: 'settings.renaultEmail', type: 'text' },
    { key: 'vehicle.renault_password', labelKey: 'settings.renaultPassword', type: 'password' },
    { key: 'vehicle.vin', labelKey: 'settings.vin', type: 'text' },
    { key: 'vehicle.poll_interval', labelKey: 'settings.socPollInterval', type: 'number' },
    { key: 'vehicle.require_plug_check', labelKey: 'settings.requirePlugCheck', helpKey: 'settings.requirePlugCheckHelp', type: 'toggle' },
  ],
};

const camera: SettingGroup = {
  titleKey: 'settings.camera',
  keys: [
    { key: 'camera.rtsp_url', labelKey: 'settings.cameraUrl', helpKey: 'settings.cameraUrlHelp', type: 'text', placeholder: 'rtsp://192.168.1.50:554/stream1' },
    { key: 'camera.rtsp_username', labelKey: 'settings.cameraUsername', type: 'text' },
    { key: 'camera.rtsp_password', labelKey: 'settings.cameraPassword', helpKey: 'settings.cameraPasswordHelp', type: 'password' },
  ],
};

const planning: SettingGroup = {
  titleKey: 'settings.planning',
  keys: [
    { key: 'scheduler.enabled', labelKey: 'settings.enabled', type: 'toggle' },
    { key: 'scheduler.target_soc', labelKey: 'settings.targetSoc', helpKey: 'settings.targetSocHelp', type: 'number', min: 50, max: 100, step: 5 },
    { key: 'scheduler.departure_time', labelKey: 'settings.departureTime', helpKey: 'settings.departureTimeHelp', type: 'time' },
    { key: 'scheduler.safe_soc', labelKey: 'settings.safeSoc', helpKey: 'settings.safeSocHelp', type: 'number', min: 0, max: 100, step: 5 },
    { key: 'scheduler.min_soc', labelKey: 'settings.minSoc', helpKey: 'settings.minSocHelp', type: 'number', min: 0, max: 100, step: 5 },
    { key: 'scheduler.max_price', labelKey: 'settings.maxPrice', helpKey: 'settings.maxPriceHelp', type: 'number', min: 0, step: 0.01 },
    { key: 'scheduler.cheap_fill_price', labelKey: 'settings.cheapFillPrice', helpKey: 'settings.cheapFillPriceHelp', type: 'number', min: 0, step: 0.01 },
    { key: 'scheduler.cheap_fill_soc', labelKey: 'settings.cheapFillSoc', helpKey: 'settings.cheapFillSocHelp', type: 'number', min: 50, max: 100, step: 5 },
    { key: 'scheduler.battery_capacity', labelKey: 'settings.batteryCapacity', helpKey: 'settings.batteryCapacityHelp', type: 'number', min: 1, step: 0.1 },
    { key: 'scheduler.eager_session', labelKey: 'settings.eagerSession', helpKey: 'settings.eagerSessionHelp', type: 'toggle' },
  ],
};

const logging: SettingGroup = {
  titleKey: 'settings.logging',
  keys: [
    { key: 'log.level', labelKey: 'settings.logLevel', type: 'select', options: ['debug', 'info', 'warn', 'error'] },
  ],
};

export const PANES: SettingsPane[] = [
  { id: 'planning', titleKey: 'settings.planning', groups: [planning] },
  { id: 'charger', titleKey: 'settings.charger', groups: [charger, ocppServer], extra: 'maintenance' },
  { id: 'vehicle', titleKey: 'settings.vehicle', groups: [VEHICLE_GROUP, abrp] },
  { id: 'tariff', titleKey: 'settings.tariff', groups: [tariff, energyMeter] },
  { id: 'camera', titleKey: 'settings.camera', groups: [camera] },
  { id: 'display', titleKey: 'settings.display', groups: [display, logging] },
  { id: 'users', titleKey: 'settings.userManagement', groups: [userManagement], extra: 'passkeys' },
];

export function paneKeys(pane: SettingsPane): string[] {
  return pane.groups.flatMap((g) => g.keys.map((f) => f.key));
}

export function findPane(id: string | null | undefined): SettingsPane | undefined {
  return id ? PANES.find((p) => p.id === id) : undefined;
}

// Ids of panes holding at least one of the given (unsaved) keys.
export function dirtyPanes(dirtyKeys: string[]): Set<string> {
  const out = new Set<string>();
  if (!dirtyKeys.length) return out;
  for (const pane of PANES) {
    if (paneKeys(pane).some((k) => dirtyKeys.includes(k))) out.add(pane.id);
  }
  return out;
}

export function isTranslationKey(key: unknown): key is TranslationKey {
  return typeof key === 'string' && Object.prototype.hasOwnProperty.call(en, key);
}
