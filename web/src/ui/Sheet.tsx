import { useEffect, useId, useRef, type ReactNode } from 'react';
import { useTranslation } from '../i18n';
import { IconButton } from './IconButton';
import { cx } from './tone';

export interface SheetProps {
  open: boolean;
  onClose: () => void;
  title: string;
  size?: 'auto' | 'full' | 'wide';
  dismissible?: boolean;
  footer?: ReactNode;
  className?: string;
  children?: ReactNode;
}

export function Sheet({ open, onClose, title, size = 'auto', dismissible = true, footer, className, children }: SheetProps) {
  const { t } = useTranslation();
  const ref = useRef<HTMLDialogElement>(null);
  const downOnBackdrop = useRef(false);
  const titleId = useId();

  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open) {
      if (!d.open) d.showModal();
      // Coarse pointers focus the dialog itself so the on-screen keyboard stays down.
      const coarse = window.matchMedia('(pointer: coarse)').matches;
      const target = coarse ? null : d.querySelector<HTMLElement>('[data-autofocus]');
      (target ?? d).focus();
      return () => { if (d.open) d.close(); };
    }
  }, [open]);

  // Full-height sheets track the visual viewport so the footer sits above the keyboard.
  useEffect(() => {
    const d = ref.current;
    const vv = window.visualViewport;
    if (!open || size === 'auto' || !d || !vv) return;
    const update = () => d.style.setProperty('--vvh', `${vv.height}px`);
    update();
    vv.addEventListener('resize', update);
    vv.addEventListener('scroll', update);
    return () => {
      vv.removeEventListener('resize', update);
      vv.removeEventListener('scroll', update);
      d.style.removeProperty('--vvh');
    };
  }, [open, size]);

  return <dialog ref={ref} className={cx('sheet', `sheet--${size}`, className)} aria-labelledby={titleId} tabIndex={-1}
    onCancel={(e) => { e.preventDefault(); onClose(); }}
    onClose={() => { if (open && !ref.current?.open) onClose(); }}
    onPointerDown={(e) => { downOnBackdrop.current = e.target === e.currentTarget; }}
    onClick={(e) => {
      const onBackdrop = downOnBackdrop.current && e.target === e.currentTarget;
      downOnBackdrop.current = false;
      if (dismissible && onBackdrop) onClose();
    }}
    onTouchMove={(e) => e.stopPropagation()}>
    {open && <div className="sheet__frame">
      <header className="sheet__head">
        <h2 className="sheet__title" id={titleId}>{title}</h2>
        <IconButton icon="x" label={t('common.close')} onClick={onClose} />
      </header>
      <div className="sheet__body">{children}</div>
      {footer != null && <footer className="sheet__foot">{footer}</footer>}
    </div>}
  </dialog>;
}
