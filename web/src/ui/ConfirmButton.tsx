import { useEffect, useRef, useState, type MouseEvent, type KeyboardEvent } from 'react';
import { useTranslation } from '../i18n';
import { Icon } from './Icon';
import type { IconName } from './icons';
import { cx } from './tone';

const ARM_GUARD_MS = 400;
const DISARM_MS = 5000;

export interface ConfirmButtonProps {
  label: string;
  confirmLabel?: string;
  announce?: string;
  onConfirm: () => void | Promise<unknown>;
  icon?: IconName;
  iconOnly?: boolean;
  variant?: 'default' | 'quiet' | 'danger';
  size?: 'md' | 'sm';
  disabled?: boolean;
  className?: string;
}

export function ConfirmButton({
  label, confirmLabel, announce, onConfirm, icon, iconOnly = false, variant = 'default', size = 'md', disabled = false, className,
}: ConfirmButtonProps) {
  const { t } = useTranslation();
  const [armed, setArmed] = useState(false);
  const [busy, setBusy] = useState(false);
  const armedAt = useRef(0);
  const armedText = confirmLabel ?? t('settings.confirmAction');

  useEffect(() => {
    if (!armed) return;
    const timer = window.setTimeout(() => setArmed(false), DISARM_MS);
    return () => window.clearTimeout(timer);
  }, [armed]);

  const onClick = (e: MouseEvent<HTMLButtonElement>) => {
    if (busy || disabled) return;
    if (!armed) {
      armedAt.current = e.timeStamp;
      setArmed(true);
      return;
    }
    // Ignore a double click landing on the freshly armed button.
    if (e.timeStamp - armedAt.current < ARM_GUARD_MS) return;
    setArmed(false);
    const result = onConfirm();
    if (result instanceof Promise) {
      setBusy(true);
      const done = () => setBusy(false);
      result.then(done, done);
    }
  };

  const onKeyDown = (e: KeyboardEvent<HTMLButtonElement>) => {
    // A held Enter repeats clicks past the arm guard; only a fresh press may confirm.
    if (e.key === 'Enter' && e.repeat) {
      e.preventDefault();
      return;
    }
    if (e.key !== 'Escape' || !armed) return;
    // Keep an enclosing dialog open: Escape only disarms here.
    e.preventDefault();
    e.stopPropagation();
    setArmed(false);
  };

  return <span className={cx('confirm', className)}>
    <button type="button"
      className={cx('btn', `btn--${variant}`, size === 'sm' && 'btn--sm', armed && 'is-armed', iconOnly && 'confirm--icon-only')}
      disabled={disabled} aria-busy={busy || undefined} aria-disabled={busy || undefined}
      title={iconOnly ? (armed ? armedText : label) : undefined}
      onClick={onClick} onKeyDown={onKeyDown} onBlur={() => setArmed(false)}>
      <span className="confirm__label" aria-hidden={armed || undefined}>
        {icon && <Icon name={icon} size={16} />}
        {iconOnly ? <span className="sr-only">{label}</span> : label}
      </span>
      <span className="confirm__label confirm__label--armed" aria-hidden={!armed || undefined}>{armedText}</span>
    </button>
    <span className="sr-only" role="status">{armed ? announce : ''}</span>
  </span>;
}
