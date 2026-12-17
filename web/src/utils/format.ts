export { formatPower as fmtPower } from './chargerState.ts';

// En dash: the "no value" placeholder.
export const DASH = '–';

export function fmtEnergyWh(wh: number): string {
  if (Math.abs(wh) >= 1000) return `${(wh / 1000).toFixed(2)} kWh`;
  return `${wh.toFixed(0)} Wh`;
}

export function fmtKwh(kwh: number, digits = 1): string {
  return `${kwh.toFixed(digits)} kWh`;
}

export function fmtMoney(value: number, digits = 2): string {
  return `${value.toFixed(digits)} PLN`;
}

export function fmtPrice(value: number): string {
  return value.toFixed(3);
}

export function fmtVolts(v: number): string {
  return `${v.toFixed(0)} V`;
}

export function fmtAmps(a: number, digits = 1): string {
  return `${a.toFixed(digits)} A`;
}

export function prettyJson(value: unknown): string {
  if (value === undefined) return '';
  let v = value;
  if (typeof value === 'string') {
    try { v = JSON.parse(value); } catch { return value; }
  }
  try {
    return JSON.stringify(v, null, 2) ?? '';
  } catch {
    // Circular structures and BigInt cannot be stringified.
    return String(v);
  }
}

export function isEmptyJson(value: unknown): boolean {
  if (value === null || value === undefined || value === '') return true;
  if (Array.isArray(value)) return value.length === 0;
  if (typeof value === 'object') return Object.keys(value).length === 0;
  return false;
}
