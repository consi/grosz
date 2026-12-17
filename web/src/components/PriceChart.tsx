import { memo } from 'react';
import { useTranslation } from '../i18n';
import { Panel } from '../ui';
import { ChartView, type ChartViewProps } from './chart/ChartView';

export type { ChartMarker } from '../utils/priceChart';

// Electricity prices: empty state here, the interactive chart in ChartView
// (its gesture hook only mounts when there is data).
export const PriceChart = memo(function PriceChart(props: ChartViewProps) {
  const { t } = useTranslation();
  if (!props.rates?.length) {
    return <Panel className="pc" title={t('price.heading')}>
      <p className="pc-empty">{t('price.noData')}</p>
    </Panel>;
  }
  return <ChartView {...props} />;
});
