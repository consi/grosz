import { memo, useEffect, useMemo, useState } from 'react';
import { useTranslation } from '../i18n';
import { Button, Icon, JsonView } from '../ui';
import { apiFetch } from '../utils/api';
import { DASH, prettyJson } from '../utils/format';
import { fmtDayTime } from '../utils/time';
import { LogView } from './LogView';

interface OcppEvent {
  id: number;
  timestamp: string;
  direction: string;
  chargeBox: string;
  action: string;
  payload: unknown;
}

const PAGE_SIZE = 100;

export const OcppLog = memo(function OcppLog({ refreshKey, timezone, onOpenConsole }: {
  refreshKey?: number;
  timezone: string;
  onOpenConsole: () => void;
}) {
  const { t, locale } = useTranslation();
  const [events, setEvents] = useState<OcppEvent[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(0);
  const [filter, setFilter] = useState('');
  const [actions, setActions] = useState<string[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);
  const [tick, setTick] = useState(0);

  // The filter lists the actions seen in the most recent 500 events, fetched once.
  useEffect(() => {
    let cancelled = false;
    apiFetch('/api/events?n=500')
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (cancelled || !data) return;
        const evts: OcppEvent[] = data.events || [];
        setActions([...new Set(evts.map((e) => e.action))].sort());
      })
      .catch(() => {});
    return () => { cancelled = true; };
  }, []);

  useEffect(() => {
    let cancelled = false;
    const timer = window.setTimeout(async () => {
      setLoading(true);
      try {
        const params = new URLSearchParams({ n: String(PAGE_SIZE), offset: String(page * PAGE_SIZE) });
        if (filter) params.set('action', filter);
        const resp = await apiFetch(`/api/events?${params}`);
        if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
        const data = await resp.json();
        if (!cancelled) {
          setEvents(data.events || []);
          setTotal(data.total || 0);
          setError(false);
        }
      } catch {
        if (!cancelled) setError(true);
      }
      if (!cancelled) setLoading(false);
    }, 0);
    return () => { cancelled = true; window.clearTimeout(timer); };
  }, [page, filter, refreshKey, tick]);

  const manyBoxes = useMemo(() => new Set(events.map((e) => e.chargeBox)).size > 1, [events]);

  const renderRow = (ev: OcppEvent) => <>
    <span className="lg-time num">{fmtDayTime(ev.timestamp, locale, timezone)}</span>
    <span className="lg-dir">
      {ev.direction === 'recv'
        ? <Icon name="arrow-down" size={16} label={t('console.received')} />
        : <Icon name="arrow-up" size={16} label={t('console.sent')} />}
    </span>
    <span className="lg-action">{ev.action}</span>
    {manyBoxes && <span className="lg-cp muted">{ev.chargeBox}</span>}
  </>;

  const renderDetail = (ev: OcppEvent) => {
    const text = prettyJson(ev.payload);
    return text ? <JsonView value={ev.payload} text={text} /> : <p className="muted">{DASH}</p>;
  };

  return (
    <LogView
      variant="ocpp"
      rows={events}
      total={total}
      page={page}
      pages={Math.max(1, Math.ceil(total / PAGE_SIZE))}
      onPage={setPage}
      loading={loading}
      error={error}
      onRefresh={() => setTick((n) => n + 1)}
      emptyTitle={t('ocppLog.noEvents')}
      emptyHint={t('ocppLog.noEventsHint')}
      rowKey={(ev) => ev.id}
      renderRow={renderRow}
      renderDetail={renderDetail}
      toolbar={
        <select className="lg-filter" aria-label={t('console.filter')} value={filter}
          onChange={(e) => { setFilter(e.target.value); setPage(0); }}>
          <option value="">{t('ocppLog.allActions')}</option>
          {actions.map((a) => <option key={a} value={a}>{a}</option>)}
        </select>
      }
      actions={<Button icon="terminal" onClick={onOpenConsole}>{t('console.open')}</Button>}
    />
  );
});
