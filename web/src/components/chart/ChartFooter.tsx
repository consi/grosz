import { memo, type CSSProperties, type Dispatch, type SetStateAction } from 'react';
import { useTranslation } from '../../i18n';
import { Icon } from '../../ui';
import { fmtPrice } from '../../utils/format';
import { LOWER_PERCENTILE_KEY, UPPER_PERCENTILE_KEY, percentile, savePercentile } from '../../utils/priceChart';
import { EventGlyph } from './EventGlyph';
import { MARKER_KEYS, MARKER_TYPES } from './model';

interface Percentiles { lower: number; upper: number }

interface ScaleProps extends Percentiles {
  sortedPrices: number[];
  onChange: Dispatch<SetStateAction<Percentiles>>;
}

// Gradient legend of the price colours; its two handles are the percentile bounds.
function ColorScale({ lower, upper, sortedPrices, onChange }: ScaleProps) {
  const { t } = useTranslation();
  const style = {
    '--lo': `${lower}%`, '--mid': `${(lower + upper) / 2}%`, '--hi': `${upper}%`,
  } as CSSProperties;
  return <div className="pc-scale">
    <div className="pc-scale__rail" style={style}>
      <div className="pc-scale__track" aria-hidden="true" />
      <input className="pc-scale__input" type="range" min="0" max="100" step="0.5" value={lower}
        aria-label={t('price.percentileLower')} aria-valuemax={upper - 0.5} aria-valuetext={`${lower}%`}
        onChange={(e) => {
          const value = Math.min(upper - 0.5, Number(e.target.value));
          onChange({ lower: value, upper });
          savePercentile(LOWER_PERCENTILE_KEY, value);
        }} />
      <input className="pc-scale__input" type="range" min="0" max="100" step="0.5" value={upper}
        aria-label={t('price.percentileUpper')} aria-valuemin={lower + 0.5} aria-valuetext={`${upper}%`}
        onChange={(e) => {
          const value = Math.max(lower + 0.5, Number(e.target.value));
          onChange({ lower, upper: value });
          savePercentile(UPPER_PERCENTILE_KEY, value);
        }} />
    </div>
    <div className="pc-scale__vals num">
      <span>≤ {fmtPrice(percentile(sortedPrices, lower / 100))} <span className="pc-scale__pct">{lower}%</span></span>
      <span><span className="pc-scale__pct">{upper}%</span> ≥ {fmtPrice(percentile(sortedPrices, upper / 100))}</span>
    </div>
  </div>;
}

function Legend() {
  const { t } = useTranslation();
  return <ul className="pc-legend">
    <li className="pc-legend__item"><span className="pc-swatch pc-swatch--band" aria-hidden="true" />{t('price.scheduled')}</li>
    <li className="pc-legend__item"><span className="pc-swatch pc-swatch--past" aria-hidden="true" />{t('price.scheduledPast')}</li>
    <li className="pc-legend__item"><span className="pc-swatch pc-swatch--usage" aria-hidden="true" />{t('price.usage')}</li>
    {MARKER_TYPES.map((type) => <li key={type} className="pc-legend__item">
      <svg className="pc-legend__mark" width="12" height="12" viewBox="0 0 12 12" aria-hidden="true">
        <EventGlyph type={type} x={6} y={6} />
      </svg>
      {t(MARKER_KEYS[type])}
    </li>)}
  </ul>;
}

interface FooterProps extends ScaleProps { narrow: boolean }

export const ChartFooter = memo(function ChartFooter({ narrow, ...scale }: FooterProps) {
  const { t } = useTranslation();
  const body = <div className="pc-foot__body"><ColorScale {...scale} /><Legend /></div>;
  if (!narrow) return <div className="pc-foot">{body}</div>;
  return <details className="pc-foot pc-details">
    <summary className="pc-details__summary">
      <Icon className="pc-details__icon" name="chevron-down" size={16} />{t('price.legend')}
    </summary>
    {body}
  </details>;
});
