import type { IconName } from './icons';

export type Tone = 'neutral' | 'info' | 'success' | 'warning' | 'danger';

// Default icon per tone, so a status is never conveyed by colour alone.
export const TONE_ICON: Record<Tone, IconName> = {
  neutral: 'info',
  info: 'info',
  success: 'check',
  warning: 'alert',
  danger: 'alert',
};

// cx joins class names, skipping empty and falsy parts.
export function cx(...parts: (string | false | null | undefined)[]): string {
  return parts.filter(Boolean).join(' ');
}
