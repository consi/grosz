import { memo, useEffect, useMemo, useState, type PointerEvent } from 'react';
import type { MeterLive } from '../types';
import { useTranslation } from '../i18n';
import { Panel, StatusLabel } from '../ui';
import { apiFetch } from '../utils/api';
import { DASH, fmtAmps, fmtPower, fmtVolts } from '../utils/format';
import { fmtTime } from '../utils/time';

interface PhaseReading {
  timestamp: string;
  phase1W: number;
  phase2W: number;
  phase3W: number;
  volts?: number[];
  amps?: number[];
  frequency?: number;
}

interface Props {
  data: MeterLive | null;
  // Display timezone for the scrubbed reading's time; the browser's when absent.
  timezone?: string;
}

const HISTORY_MS = 30000;
const LOCAL_TZ = Intl.DateTimeFormat().resolvedOptions().timeZone;
const NO_POINTS: number[] = [];

const watts = (w: number) => `${w.toFixed(0)} W`;

export const GridStatus = memo(function GridStatus({ data, timezone }: Props) {
  const { t, locale } = useTranslation();
  const [history, setHistory] = useState<PhaseReading[]>([]);
  const [scrubIdx, setScrubIdx] = useState<number | null>(null);

  useEffect(() => {
    let alive = true;
    const load = () => {
      apiFetch('/api/meter/phases?minutes=60')
        .then((r) => (r.ok ? r.json() : null))
        .then((d) => { if (alive && Array.isArray(d)) setHistory(d); })
        .catch(() => {});
    };
    load();
    const interval = setInterval(load, HISTORY_MS);
    return () => { alive = false; clearInterval(interval); };
  }, []);

  const series = useMemo(() => [
    history.map((r) => r.phase1W),
    history.map((r) => r.phase2W),
    history.map((r) => r.phase3W),
  ], [history]);

  if (!data || !data.phases?.length) {
    return (
      <Panel className="mains-panel" title={t('grid.heading')}>
        <p className="mains-empty">{t('grid.noData')}</p>
      </Panel>
    );
  }

  const reading = scrubIdx != null && scrubIdx < history.length ? history[scrubIdx] : null;
  const scrubbed = reading ? [reading.phase1W, reading.phase2W, reading.phase3W] : null;
  // Readings stored before volts, amps and frequency were recorded lack them.
  const scrubFreq = reading?.frequency ? `${reading.frequency.toFixed(2)} Hz · ` : '';
  const total = scrubbed ? scrubbed.reduce((a, b) => a + b, 0) : data.totalPower;

  const aside = (
    <span className="mains-head">
      <span className="mains-total">
        <span className="mains-total__value num">{fmtPower(Math.abs(total))}</span>
        {total >= 0
          ? <span className="mains-total__dir">{t('grid.import')}</span>
          : <StatusLabel tone="success" size="sm">{t('grid.export')}</StatusLabel>}
      </span>
      <span className="mains-freq num">
        {reading ? `${scrubFreq}${fmtTime(reading.timestamp, locale, timezone || LOCAL_TZ)}` : `${data.frequency.toFixed(2)} Hz`}
      </span>
    </span>
  );

  return (
    <Panel className="mains-panel" title={t('grid.heading')} aside={aside}>
      <ul className="mains-phases">
        {data.phases.map((phase, i) => {
          const power = scrubbed ? scrubbed[i] ?? 0 : phase.power;
          return (
            <li key={i} className="mains-phase">
              <span className="mains-phase__name">{t('grid.phase', { n: i + 1 })}</span>
              <span className="mains-phase__power num">{watts(power)}</span>
              <span className="mains-phase__vi num">
                {reading ? (reading.volts?.[i] != null ? fmtVolts(reading.volts[i]) : DASH) : fmtVolts(phase.voltage)}
                {' · '}
                {reading ? (reading.amps?.[i] != null ? fmtAmps(reading.amps[i], 2) : DASH) : fmtAmps(phase.current, 2)}
              </span>
              <Sparkline data={series[i] ?? NO_POINTS} index={scrubIdx} onScrub={setScrubIdx} />
            </li>
          );
        })}
      </ul>
    </Panel>
  );
});

const W = 100;
const H = 28;
const PAD = 2;

interface SparkGeometry { line: string; area: string; zeroY: number | null; y: (v: number) => number }

// sparkGeometry draws on a signed scale: the domain always includes 0, so
// export (negative power) is shown below a faint zero line instead of clipped.
function sparkGeometry(data: number[]): SparkGeometry | null {
  if (data.length < 2) return null;
  let lo = 0;
  let hi = 0;
  for (const v of data) {
    if (v < lo) lo = v;
    if (v > hi) hi = v;
  }
  if (hi - lo < 1) hi = lo + 1;
  const y = (v: number) => PAD + ((hi - v) / (hi - lo)) * (H - 2 * PAD);
  const step = W / (data.length - 1);
  const pts = data.map((v, i) => `${(i * step).toFixed(2)},${y(v).toFixed(2)}`);
  const base = y(0).toFixed(2);
  return {
    line: `M${pts.join('L')}`,
    area: `M0,${base}L${pts.join('L')}L${W},${base}Z`,
    zeroY: lo < 0 ? y(0) : null,
    y,
  };
}

interface SparklineProps {
  data: number[];
  index: number | null;
  onScrub: (idx: number | null) => void;
}

// memo: live meter updates re-render the panel every few seconds, but a
// sparkline only changes with its history or the scrub position.
const Sparkline = memo(function Sparkline({ data, index, onScrub }: SparklineProps) {
  const geo = useMemo(() => sparkGeometry(data), [data]);
  if (!geo) return <span className="mains-spark" aria-hidden="true" />;

  const scrubAt = (e: PointerEvent<HTMLSpanElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    if (rect.width <= 0) return;
    const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
    onScrub(Math.round(ratio * (data.length - 1)));
  };
  const onDown = (e: PointerEvent<HTMLSpanElement>) => {
    try { e.currentTarget.setPointerCapture(e.pointerId); } catch { /* ignore */ }
    scrubAt(e);
  };
  const onUp = (e: PointerEvent<HTMLSpanElement>) => {
    try { e.currentTarget.releasePointerCapture(e.pointerId); } catch { /* ignore */ }
    if (e.pointerType !== 'mouse') onScrub(null);
  };
  const clear = () => onScrub(null);

  const at = index != null && index >= 0 && index < data.length ? index : null;
  const cursorLeft = at != null ? `${(at / (data.length - 1)) * 100}%` : undefined;
  const cursorTop = at != null ? `${(geo.y(data[at]) / H) * 100}%` : undefined;

  return (
    <span
      className="mains-spark"
      aria-hidden="true"
      onPointerMove={scrubAt}
      onPointerDown={onDown}
      onPointerUp={onUp}
      onPointerLeave={clear}
      onPointerCancel={clear}
    >
      <svg className="mains-spark__svg" viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none">
        {geo.zeroY != null && (
          <line className="mains-spark__zero" x1={0} x2={W} y1={geo.zeroY} y2={geo.zeroY} vectorEffect="non-scaling-stroke" />
        )}
        <path className="mains-spark__area" d={geo.area} />
        <path className="mains-spark__line" d={geo.line} vectorEffect="non-scaling-stroke" />
      </svg>
      {at != null && (
        <>
          <span className="mains-spark__cursor" style={{ left: cursorLeft }} />
          <span className="mains-spark__dot" style={{ left: cursorLeft, top: cursorTop }} />
        </>
      )}
    </span>
  );
});
