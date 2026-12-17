import { memo, useLayoutEffect, useMemo, useRef, useState, type RefObject } from 'react';
import { useTranslation } from '../i18n';
import { Icon, Segmented, type SegmentedOption } from '../ui';
import { pendingRemainingMs, type Mode, type ModeView } from '../utils/statusView';

interface Props {
  mode: ModeView;
  onModeChange: (mode: Mode) => void;
  error: string | null;
}

interface SwitchProps {
  mode: ModeView;
  options: SegmentedOption<Mode>[];
  label: string;
  onChange: (mode: Mode) => void;
  wrapRef: RefObject<HTMLDivElement | null>;
  refocusRef: RefObject<number | null>;
}

// Keyed by the pending mode, so the progress duration is measured once per
// pending episode (when it starts) and the progress line runs uninterrupted.
function ModeSwitch({ mode, options, label, onChange, wrapRef, refocusRef }: SwitchProps) {
  const [pendingMs] = useState(() => (mode.pending ? pendingRemainingMs(mode.applyAt, Date.now()) : 3000));

  // Every change of the pending mode remounts the buttons (on start and again
  // when the change is applied). A layout effect cleanup still sees the old
  // buttons in the document, so remember which one had focus and move focus
  // to the same position in the new set.
  useLayoutEffect(() => {
    const wrap = wrapRef.current;
    const want = refocusRef.current;
    refocusRef.current = null;
    if (want != null && wrap) wrap.querySelectorAll<HTMLButtonElement>('.seg__item')[want]?.focus();
    return () => {
      if (!wrap) return;
      const items = Array.from(wrap.querySelectorAll('.seg__item'));
      const index = items.indexOf(document.activeElement as Element);
      refocusRef.current = index >= 0 ? index : null;
    };
  }, [refocusRef, wrapRef]);

  return (
    <Segmented
      value={mode.value}
      onChange={onChange}
      options={options}
      label={label}
      block
      pending={mode.pending}
      pendingMs={pendingMs}
    />
  );
}

// Pause / Schedule / Force. Clicking the selected mode still calls
// onModeChange: the server re-applies it.
export const ModeControl = memo(function ModeControl({ mode, onModeChange, error }: Props) {
  const { t } = useTranslation();
  const wrapRef = useRef<HTMLDivElement>(null);
  const refocusRef = useRef<number | null>(null);

  const options = useMemo<SegmentedOption<Mode>[]>(() => [
    { value: 'off', label: t('charger.modeOff'), tone: 'warning' },
    { value: 'schedule', label: t('charger.modeSchedule') },
    { value: 'force', label: t('charger.modeForce'), tone: 'warning' },
  ], [t]);

  return (
    <div className="chg-mode" ref={wrapRef}>
      <ModeSwitch
        key={mode.pending ?? ''}
        mode={mode}
        options={options}
        label={t('charger.mode')}
        onChange={onModeChange}
        wrapRef={wrapRef}
        refocusRef={refocusRef}
      />
      <span className="sr-only" role="status">{mode.pending ? t('schedule.updating') : ''}</span>
      <p className="chg-mode__error" role="alert">
        {error && <><Icon name="alert" size={16} className="chg-mode__error-icon" />{error}</>}
      </p>
    </div>
  );
});
