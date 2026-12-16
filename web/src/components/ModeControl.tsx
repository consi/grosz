import { useTranslation } from '../i18n';

type Mode = 'off' | 'schedule' | 'force';

// Segmented Off / Schedule / Force control. Rendered in the sticky top bar on
// wide screens and at the top of the dashboard on narrower ones.
export function ModeControl({ mode, pendingMode, onModeChange, className = '' }: {
  mode: Mode;
  pendingMode?: Mode;
  onModeChange: (mode: Mode) => void;
  className?: string;
}) {
  const { t } = useTranslation();
  const modes: { value: Mode; label: string }[] = [
    { value: 'off', label: t('charger.modeOff') },
    { value: 'schedule', label: t('charger.modeSchedule') },
    { value: 'force', label: t('charger.modeForce') },
  ];
  return (
    <div className={`mode-toggle ${className}`} role="group" aria-label={t('charger.mode')}>
      {modes.map((m) => {
        const isActive = mode === m.value;
        const isPending = pendingMode != null && pendingMode === m.value && pendingMode !== mode;
        return (
          <button
            key={m.value}
            type="button"
            className={`mode-btn ${m.value} ${isActive ? 'active' : ''} ${isPending ? 'pending' : ''}`}
            aria-pressed={isActive}
            onClick={() => onModeChange(m.value)}
          >
            {m.label}
          </button>
        );
      })}
    </div>
  );
}

