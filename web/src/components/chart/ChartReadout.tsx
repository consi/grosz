import { memo } from 'react';
import { useTranslation } from '../../i18n';
import { fmtPrice } from '../../utils/format';
import type { Readout, Stats } from './model';

function StatsLine({ stats }: { stats: Stats }) {
  const { t } = useTranslation();
  return <>
    <span className="pc-ro__stat num">{t('price.min', { value: fmtPrice(stats.min) })}</span>
    <span className="pc-ro__stat num">{t('price.avg', { value: fmtPrice(stats.avg) })}</span>
    <span className="pc-ro__stat num">{t('price.max', { value: fmtPrice(stats.max) })}</span>
    <span className="pc-ro__unit">PLN/kWh</span>
  </>;
}

// Fixed-height line above the plot: selection, previewed hour, pinned hour or the visible summary.
export const ChartReadout = memo(function ChartReadout({ data }: { data: Readout }) {
  const { t } = useTranslation();
  let body;
  if (data.kind === 'idle') body = <StatsLine stats={data.stats} />;
  else if (data.kind === 'range') body = <><span className="pc-ro__span num">{data.label}</span><StatsLine stats={data.stats} /></>;
  else {
    const h = data.info;
    body = <>
      <span className="pc-ro__date">{h.date}</span>
      <span className="pc-ro__time num">{h.range}</span>
      <span className="pc-ro__price num"><strong>{h.price}</strong> <span className="pc-ro__unit">PLN/kWh</span></span>
      {h.usage !== null && <span className="pc-ro__item">
        <span className="pc-ro__label">{t('price.usage')}</span> <span className="num">{h.usage}</span>
      </span>}
      {h.cost !== null && <span className="pc-ro__item">
        <span className="pc-ro__label">{t('costLog.cost')}</span> <span className="num">{h.cost}</span>
      </span>}
      {h.scheduled !== null && <span className="pc-ro__item">
        {t('price.scheduled')}{h.scheduled && <span className="pc-ro__label"> · {h.scheduled}</span>}
      </span>}
      {h.events.map((e) => <span key={e.key} className="pc-ro__item">
        <span className="pc-ro__label">{e.label}</span> <span className="num">{e.time}</span>
      </span>)}
    </>;
  }
  return <div className="pc-ro" aria-live="off">{body}</div>;
});
