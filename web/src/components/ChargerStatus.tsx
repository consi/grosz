import { memo } from 'react';
import { useTranslation } from '../i18n';
import { Icon, Panel, Stat, StatGroup, TONE_ICON } from '../ui';
import { DASH } from '../utils/format';
import type { ChargerView, LineView, Mode, StatusView, Tone } from '../utils/statusView';
import { ModeControl } from './ModeControl';

interface Props {
  view: StatusView;
  onModeChange: (mode: Mode) => void;
  modeError: string | null;
}

function Value({ value }: { value: string | null }) {
  return value == null ? <span className="muted">{DASH}</span> : <>{value}</>;
}

function Readings({ row }: { row: ChargerView }) {
  return (
    <StatGroup className="chg-metrics">
      {row.metrics.map((m) => <Stat key={m.id} label={m.label} value={<Value value={m.value} />} />)}
    </StatGroup>
  );
}

function Headline({ row, tone, size }: { row: ChargerView; tone: Tone; size: 20 | 24 }) {
  const { t } = useTranslation();
  return (
    <div className={`chg-head tone-${tone}`}>
      <Icon name={row.icon} size={size} className="chg-head__icon" />
      <span className="chg-head__label">{row.label}</span>
      <span className="chg-head__power">
        <span className="sr-only">{t('charger.power')} </span>
        <Value value={row.power} />
      </span>
    </div>
  );
}

function Line({ line, className }: { line: LineView; className: string }) {
  const marked = line.tone === 'warning' || line.tone === 'info';
  return (
    <p className={`chg-line ${className}`}>
      {marked && <span className={`chg-line__mark tone-${line.tone}`}><Icon name={TONE_ICON[line.tone]} size={16} /></span>}
      <span>{line.text}</span>
    </p>
  );
}

export const ChargerStatus = memo(function ChargerStatus({ view, onModeChange, modeError }: Props) {
  const { primary } = view;
  const meta = [primary.showId && primary.id, primary.hardware].filter(Boolean).join(' · ');

  return (
    <Panel
      className="chg"
      aria-busy={primary.state === 'loading' || undefined}
      title={<>{view.title}{meta && <span className="chg-meta">{meta}</span>}</>}
    >
      <Headline row={primary} tone={view.tone} size={24} />
      <Readings row={primary} />

      <div className="chg-lines" role="status">
        {view.plan && <Line line={view.plan} className="chg-line--plan" />}
        {view.apply && <Line line={view.apply} className="chg-line--apply" />}
        {view.budget && <Line line={view.budget} className="chg-line--budget" />}
      </div>

      {view.others.map((row) => (
        <div key={row.id} className="chg-other">
          <div className="chg-other__id">{[row.id, row.hardware].filter(Boolean).join(' · ')}</div>
          <Headline row={row} tone={row.tone} size={20} />
          <Readings row={row} />
        </div>
      ))}

      <ModeControl mode={view.mode} onModeChange={onModeChange} error={modeError} />
    </Panel>
  );
});
