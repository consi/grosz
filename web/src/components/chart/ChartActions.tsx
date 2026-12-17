import { memo, useState } from 'react';
import { useTranslation } from '../../i18n';
import type { ScheduleOverride } from '../../types';
import { Button, IconButton } from '../../ui';
import { hourActions, type Hour } from '../../utils/priceChart';
import { minuteNow, type DeleteOverride, type MutationResult, type OverridePayload, type SaveOverride } from '../../utils/schedule';
import { iso, spanLabel, timeRange } from './model';

interface HourActionsProps {
  hour: Hour;
  overrides: ScheduleOverride[];
  nowMs: number;
  timezone: string;
  onCreateOverride: SaveOverride;
  onDeleteOverride: DeleteOverride;
}

// Keyed by the pinned hour, so busy and error start fresh for every hour.
function HourActions({ hour, overrides, nowMs, timezone, onCreateOverride, onDeleteOverride }: HourActionsProps) {
  const { t, locale } = useTranslation();
  // The action in flight ('force', 'block' or an override id): that button spins, the others wait.
  const [pending, setPending] = useState<string | null>(null);
  const busy = pending !== null;
  const [error, setError] = useState('');
  const span = { start: iso(hour.startMs), end: iso(hour.endMs) };
  const a = hourActions(span, overrides, nowMs);

  const run = async (id: string, action: () => Promise<MutationResult>) => {
    setPending(id);
    setError('');
    try {
      const result = await action();
      if (!result.ok) setError(result.error || t('schedule.overrideError'));
    } catch {
      setError(t('schedule.overrideError'));
    } finally {
      setPending(null);
    }
  };
  const override = (kind: OverridePayload['kind']) => {
    // An hour already in progress starts now; the backend rejects past windows.
    const start = Math.max(hour.startMs, minuteNow());
    void run(kind, () => onCreateOverride({ kind, start: iso(start), end: span.end }));
  };

  return <>
    {a.past ? <p className="pc-act__note">{t('price.pastHour')}</p> : <>
      <Button size="sm" variant="primary" busy={pending === 'force'} disabled={busy || a.forceCovered}
        onClick={() => override('force')}>
        {t('price.forceHour')}
      </Button>
      <Button size="sm" busy={pending === 'block'} disabled={busy || a.blockCovered} onClick={() => override('block')}>
        {t('price.blockHour')}
      </Button>
      {a.removable.map((o) => (
        <Button key={o.id} size="sm" variant="danger" busy={pending === `del${o.id}`} disabled={busy}
          onClick={() => void run(`del${o.id}`, () => onDeleteOverride(o.id))}>
          {t(o.kind === 'force' ? 'price.removeForce' : 'price.removeBlock', {
            range: timeRange(Date.parse(o.start), Date.parse(o.end), locale, timezone),
          })}
        </Button>
      ))}
    </>}
    <p className="pc-act__error" role="alert">{error}</p>
  </>;
}

interface ChartActionsProps extends Omit<HourActionsProps, 'hour'> {
  hour: Hour | null;
  canPrev: boolean;
  canNext: boolean;
  onStep: (dir: -1 | 1) => void;
  onClear: () => void;
}

// Row under the plot: a hint, or the pinned hour with its override actions.
export const ChartActions = memo(function ChartActions({ hour, canPrev, canNext, onStep, onClear, ...rest }: ChartActionsProps) {
  const { t, locale } = useTranslation();
  if (!hour) return <div className="pc-act"><p className="pc-act__hint">{t('price.selectHint')}</p></div>;
  return <div className="pc-act" role="group" aria-label={t('price.hourActions')}>
    <div className="pc-act__hour">
      <IconButton icon="chevron-left" label={t('common.previous')} size="sm" disabled={!canPrev} onClick={() => onStep(-1)} />
      <span className="pc-act__label num">{spanLabel(hour.startMs, hour.endMs, locale, rest.timezone)}</span>
      <IconButton icon="chevron-right" label={t('common.next')} size="sm" disabled={!canNext} onClick={() => onStep(1)} />
    </div>
    <HourActions key={hour.startMs} hour={hour} {...rest} />
    <IconButton className="pc-act__clear" icon="x" label={t('common.close')} size="sm" onClick={onClear} />
  </div>;
});
