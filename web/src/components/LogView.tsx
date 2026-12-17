import { useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { useTranslation } from '../i18n';
import { Button, IconButton, Notice, Pager, cx } from '../ui';

// Page container width from which the list gets a detail inspector beside it.
const SPLIT_MIN = 1040;

type Key = string | number;

export interface LogViewProps<T> {
  rows: T[];
  total: number;
  page: number;
  pages: number;
  onPage: (page: number) => void;
  loading: boolean;
  error: boolean;
  onRefresh: () => void;
  // Filter and extra actions, rendered before the count and Refresh.
  toolbar?: ReactNode;
  actions?: ReactNode;
  emptyTitle: string;
  emptyHint: string;
  variant: 'ocpp' | 'sys';
  rowKey: (row: T) => Key;
  rowClassName?: (row: T) => string | undefined;
  renderRow: (row: T) => ReactNode;
  renderDetail: (row: T) => ReactNode;
}

export function LogView<T>({
  rows, total, page, pages, onPage, loading, error, onRefresh, toolbar, actions,
  emptyTitle, emptyHint, variant, rowKey, rowClassName, renderRow, renderDetail,
}: LogViewProps<T>) {
  const { t } = useTranslation();
  const rootRef = useRef<HTMLDivElement>(null);
  const inspectorId = useId();
  const [split, setSplit] = useState(false);
  const [selected, setSelected] = useState<Key | null>(null);

  useEffect(() => {
    const el = rootRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver((entries) => {
      const width = entries[entries.length - 1]?.contentRect.width ?? 0;
      setSplit(width >= SPLIT_MIN);
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // Wide: one row is always shown in the inspector. Narrow: at most one row is expanded.
  const current = split
    ? (rows.find((r) => rowKey(r) === selected) ?? rows[0])
    : rows.find((r) => rowKey(r) === selected);
  const currentKey = current === undefined ? null : rowKey(current);

  const onRowClick = (key: Key) => {
    if (split) setSelected(key);
    else setSelected(selected === key ? null : key);
  };

  const onRowKeyDown = (e: KeyboardEvent<HTMLButtonElement>, index: number) => {
    if (!split || (e.key !== 'ArrowDown' && e.key !== 'ArrowUp')) return;
    const next = index + (e.key === 'ArrowDown' ? 1 : -1);
    if (next < 0 || next >= rows.length) return;
    e.preventDefault();
    setSelected(rowKey(rows[next]));
    const buttons = e.currentTarget.closest('.lg-list')?.querySelectorAll<HTMLButtonElement>('.lg-row');
    buttons?.[next]?.focus();
  };

  const busy = loading && rows.length > 0;

  return (
    <div ref={rootRef} className={cx('lg', `lg--${variant}`, split && 'is-split')}>
      <section className="panel">
        <div className="lg-toolbar">
          {toolbar}
          <span className="lg-count muted num">{t('common.events', { count: total })}</span>
          <IconButton icon="refresh" label={t('common.refresh')} onClick={onRefresh} />
          {actions}
        </div>

        {error && (
          <Notice tone="danger" role="alert" className="lg-notice"
            action={<Button size="sm" onClick={onRefresh}>{t('camera.retry')}</Button>}>
            {t('login.errorConnection')}
          </Notice>
        )}

        {!rows.length ? (
          <div className="lg-empty">
            {loading ? (
              <p className="muted">{t('common.loading')}</p>
            ) : error ? null : (
              <>
                <p className="muted">{emptyTitle}</p>
                <p className="lg-empty__hint muted">{emptyHint}</p>
              </>
            )}
          </div>
        ) : (
          <div className="lg-body">
            <ul className={cx('lg-list', busy && 'is-busy')} aria-busy={busy || undefined}>
              {rows.map((row, i) => {
                const key = rowKey(row);
                const isCurrent = key === currentKey;
                return (
                  <li key={key} className="lg-item">
                    <button type="button" className={cx('lg-row', rowClassName?.(row), isCurrent && 'is-current')}
                      aria-expanded={split ? undefined : isCurrent}
                      aria-current={split && isCurrent ? 'true' : undefined}
                      aria-controls={split ? inspectorId : undefined}
                      onClick={() => onRowClick(key)}
                      onKeyDown={(e) => onRowKeyDown(e, i)}>
                      {renderRow(row)}
                    </button>
                    {!split && isCurrent && <div className="lg-detail">{renderDetail(row)}</div>}
                  </li>
                );
              })}
            </ul>
            {split && (
              <div id={inspectorId} className={cx('lg-inspector', busy && 'is-busy')}>
                {current !== undefined && <>
                  <div className={cx('lg-inspector__head', rowClassName?.(current))}>{renderRow(current)}</div>
                  <div className="lg-detail">{renderDetail(current)}</div>
                </>}
              </div>
            )}
          </div>
        )}

        <Pager page={page} pages={pages} onPage={onPage} />
      </section>
    </div>
  );
}
