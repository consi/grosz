import { useId, type ComponentPropsWithRef } from 'react';
import { useTranslation } from '../i18n';
import { Button } from './Button';
import { cx } from './tone';

export type PagerProps = Omit<ComponentPropsWithRef<'nav'>, 'children'> & {
  page: number;
  pages: number;
  onPage: (p: number) => void;
};

export function Pager({ page, pages, onPage, className, ...rest }: PagerProps) {
  const { t } = useTranslation();
  const labelId = useId();
  if (pages <= 1) return null;
  return <nav {...rest} className={cx('pager', className)} aria-labelledby={labelId}>
    <Button size="sm" icon="chevron-left" disabled={page <= 0} onClick={() => onPage(page - 1)}>
      {t('common.previous')}
    </Button>
    <span className="pager__label muted num" id={labelId}>{t('common.page', { page: page + 1, total: pages })}</span>
    <Button size="sm" icon="chevron-right" disabled={page >= pages - 1} onClick={() => onPage(page + 1)}>
      {t('common.next')}
    </Button>
  </nav>;
}
