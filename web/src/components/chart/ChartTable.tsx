import { memo } from 'react';
import { useTranslation } from '../../i18n';
import { DASH } from '../../utils/format';
import type { Hour, Win } from '../../utils/priceChart';
import { describeHour, type HourContext } from './model';

interface Props extends Omit<HourContext, 't' | 'locale'> {
  hours: Hour[];
  win: Win;
}

// The visible hours as a table for screen readers.
export const ChartTable = memo(function ChartTable({ hours, win, ...ctx }: Props) {
  const { t, locale } = useTranslation();
  const rows = hours.slice(win.start, win.start + win.span).map((h) => ({ h, info: describeHour(h, { ...ctx, locale, t }) }));
  return <table className="sr-only">
    <caption>{t('price.heading')}</caption>
    <thead>
      <tr>
        <th scope="col">{t('costLog.date')}</th>
        <th scope="col">PLN/kWh</th>
        <th scope="col">{t('price.usage')}</th>
        <th scope="col">{t('costLog.cost')}</th>
        <th scope="col">{t('price.scheduled')}</th>
      </tr>
    </thead>
    <tbody>
      {rows.map(({ h, info }) => <tr key={h.startMs}>
        <th scope="row">{info.date} {info.range}</th>
        <td>{info.price}</td>
        <td>{info.usage ?? DASH}</td>
        <td>{info.cost ?? DASH}</td>
        <td>{info.scheduled === null ? DASH : info.scheduled || t('price.scheduled')}</td>
      </tr>)}
    </tbody>
  </table>;
});
