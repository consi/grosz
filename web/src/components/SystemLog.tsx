import { memo, useEffect, useState } from 'react';
import { useTranslation } from '../i18n';
import { JsonView, StatusLabel } from '../ui';
import type { Tone } from '../ui';
import { apiFetch } from '../utils/api';
import { DASH, isEmptyJson, prettyJson } from '../utils/format';
import { fmtDayTime } from '../utils/time';
import { LogView } from './LogView';

interface SystemEvent {
  id: number;
  timestamp: string;
  source: string;
  action: string;
  level: string;
  input: unknown;
  result: unknown;
}

const PAGE_SIZE = 100;

function levelTone(level: string): Tone | undefined {
  if (level === 'warn') return 'warning';
  if (level === 'error') return 'danger';
  return undefined;
}

// Input and result may arrive as JSON text; "{}" and "null" count as empty too.
function isEmptyValue(value: unknown): boolean {
  if (typeof value === 'string') {
    try { return isEmptyJson(JSON.parse(value)); } catch { return isEmptyJson(value); }
  }
  return isEmptyJson(value);
}

function Json({ value }: { value: unknown }) {
  if (isEmptyValue(value)) return <p className="muted">{DASH}</p>;
  return <JsonView value={value} text={prettyJson(value)} />;
}

export const SystemLog = memo(function SystemLog({ refreshKey, timezone }: { refreshKey?: number; timezone: string }) {
  const { t, locale } = useTranslation();
  const [events, setEvents] = useState<SystemEvent[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(0);
  const [filter, setFilter] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);
  const [tick, setTick] = useState(0);
  // The server lists every distinct source, but a filtered query only returns
  // the filtered one, so the list only ever grows.
  const [sources, setSources] = useState<string[]>([]);

  useEffect(() => {
    let cancelled = false;
    const timer = window.setTimeout(async () => {
      setLoading(true);
      try {
        const params = new URLSearchParams({ n: String(PAGE_SIZE), offset: String(page * PAGE_SIZE) });
        if (filter) params.set('source', filter);
        const resp = await apiFetch(`/api/system-events?${params}`);
        if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
        const data = await resp.json();
        if (cancelled) return;
        setEvents(data.events || []);
        setTotal(data.total || 0);
        setError(false);
        const incoming: string[] = Array.isArray(data.sources) ? data.sources : [];
        if (incoming.length > 0) {
          setSources((prev) => Array.from(new Set([...prev, ...incoming])).sort());
        }
      } catch {
        if (!cancelled) setError(true);
      }
      if (!cancelled) setLoading(false);
    }, 0);
    return () => { cancelled = true; window.clearTimeout(timer); };
  }, [page, filter, refreshKey, tick]);

  const renderRow = (ev: SystemEvent) => {
    const tone = levelTone(ev.level);
    return <>
      <span className="lg-time num">{fmtDayTime(ev.timestamp, locale, timezone)}</span>
      <span className="lg-src muted">{ev.source}</span>
      <span className="lg-action">{ev.action}</span>
      <span className="lg-level">
        <StatusLabel size="sm" tone={tone ?? 'neutral'} icon={tone ? undefined : false}>{ev.level}</StatusLabel>
      </span>
    </>;
  };

  const renderDetail = (ev: SystemEvent) => <div className="lg-sections">
    <section className="lg-section">
      <h3 className="lg-section__label">{t('sysLog.input')}</h3>
      <Json value={ev.input} />
    </section>
    <section className="lg-section">
      <h3 className="lg-section__label">{t('sysLog.result')}</h3>
      <Json value={ev.result} />
    </section>
  </div>;

  return (
    <LogView
      variant="sys"
      rows={events}
      total={total}
      page={page}
      pages={Math.max(1, Math.ceil(total / PAGE_SIZE))}
      onPage={setPage}
      loading={loading}
      error={error}
      onRefresh={() => setTick((n) => n + 1)}
      emptyTitle={t('sysLog.noEvents')}
      emptyHint={t('sysLog.noEventsHint')}
      rowKey={(ev) => ev.id}
      rowClassName={(ev) => {
        const tone = levelTone(ev.level);
        return tone ? `lg-row--flag tone-${tone}` : undefined;
      }}
      renderRow={renderRow}
      renderDetail={renderDetail}
      toolbar={
        <select className="lg-filter" aria-label={t('console.filter')} value={filter}
          onChange={(e) => { setFilter(e.target.value); setPage(0); }}>
          <option value="">{t('sysLog.allSources')}</option>
          {sources.map((s) => <option key={s} value={s}>{s}</option>)}
        </select>
      }
    />
  );
});
