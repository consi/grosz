import { memo, useEffect, useRef, useState } from 'react';
import { useTranslation } from '../i18n';
import {
  Button, ConfirmButton, Field, IconButton, Notice, PageHeader, Pager, Panel, Sheet, Stat, StatGroup, StatusLabel,
} from '../ui';
import type { IconName, Tone } from '../ui';
import { apiFetch, jsonInit } from '../utils/api';
import { DASH, fmtKwh, fmtMoney } from '../utils/format';
import { dayKey, fmtDay, fmtTime, monthBefore } from '../utils/time';

interface CostLogItem {
  type: 'charging' | 'idle' | 'external';
  date: string;
  description: string;
  energyKwh?: number;
  cost: number;
  sourceId?: number;
  startTime?: string;
  stopTime?: string;
  distance?: number;
  kwhPer100km?: number;
}

interface SessionReport {
  totalSessions: number;
  totalEnergy: number;
  totalCost: number;
  avgCostPerKwh: number;
  totalDuration: number;
  idleEnergy: number;
  idleCost: number;
  externalCosts: number;
  grandTotalCost: number;
  distance: number;
  costPer100km: number;
  kwhPer100km: number;
}

const PAGE_SIZE = 50;

const TYPE_STYLE: Record<CostLogItem['type'], { tone: Tone; icon: IconName }> = {
  charging: { tone: 'success', icon: 'bolt' },
  idle: { tone: 'neutral', icon: 'pause' },
  external: { tone: 'info', icon: 'info' },
};

const today = (tz: string) => dayKey(Date.now(), tz);

export const Sessions = memo(function Sessions({ refreshKey, timezone }: { refreshKey?: number; timezone: string }) {
  const { t, locale } = useTranslation();
  const [fromDate, setFromDate] = useState(() => monthBefore(today(timezone)));
  const [toDate, setToDate] = useState(() => today(timezone));
  // Until the user picks dates, the default range follows the display timezone,
  // which arrives with the settings after the first render.
  const rangeTouched = useRef(false);
  // Bumped by Refresh, Retry and after a write: refetches report and log.
  const [tick, setTick] = useState(0);

  const [report, setReport] = useState<SessionReport | null>(null);
  const [reportLoading, setReportLoading] = useState(true);
  const [reportError, setReportError] = useState(false);

  const [items, setItems] = useState<CostLogItem[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(0);
  const [loading, setLoading] = useState(true);
  const [logError, setLogError] = useState(false);
  const [deleteError, setDeleteError] = useState(false);

  const [adding, setAdding] = useState(false);
  const [newCostDate, setNewCostDate] = useState(() => today(timezone));
  const [newCostDesc, setNewCostDesc] = useState('');
  const [newCostAmount, setNewCostAmount] = useState('');
  const [costSaving, setCostSaving] = useState(false);
  const [costError, setCostError] = useState(false);

  useEffect(() => {
    if (rangeTouched.current) return;
    const timer = window.setTimeout(() => {
      const end = today(timezone);
      setToDate(end);
      setFromDate(monthBefore(end));
    }, 0);
    return () => window.clearTimeout(timer);
  }, [timezone]);

  useEffect(() => {
    let cancelled = false;
    const timer = window.setTimeout(async () => {
      setReportLoading(true);
      try {
        const resp = await apiFetch(`/api/sessions/report?${new URLSearchParams({ from: fromDate, to: toDate })}`);
        if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
        const data: SessionReport = await resp.json();
        if (!cancelled) { setReport(data); setReportError(false); }
      } catch {
        if (!cancelled) setReportError(true);
      }
      if (!cancelled) setReportLoading(false);
    }, 0);
    return () => { cancelled = true; window.clearTimeout(timer); };
  }, [fromDate, toDate, refreshKey, tick]);

  useEffect(() => {
    let cancelled = false;
    const timer = window.setTimeout(async () => {
      setLoading(true);
      try {
        const params = new URLSearchParams({
          limit: String(PAGE_SIZE),
          offset: String(page * PAGE_SIZE),
          from: fromDate,
          to: toDate,
        });
        const resp = await apiFetch(`/api/costlog?${params}`);
        if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
        const data = await resp.json();
        if (!cancelled) {
          const rows: CostLogItem[] = data.items || [];
          const count: number = data.total || 0;
          // Deleting the last entry of the last page leaves it empty: step back to the new last page.
          if (!rows.length && page > 0 && count > 0) {
            setPage(Math.ceil(count / PAGE_SIZE) - 1);
            return;
          }
          setItems(rows);
          setTotal(count);
          setLogError(false);
        }
      } catch {
        if (!cancelled) setLogError(true);
      }
      if (!cancelled) setLoading(false);
    }, 0);
    return () => { cancelled = true; window.clearTimeout(timer); };
  }, [page, fromDate, toDate, refreshKey, tick]);

  const refetch = () => setTick((n) => n + 1);
  const refresh = () => {
    setDeleteError(false);
    refetch();
  };

  const openAdd = () => {
    setNewCostDate(today(timezone));
    setCostError(false);
    setAdding(true);
  };

  const addCost = async () => {
    const amount = parseFloat(newCostAmount);
    if (!newCostDesc || !amount) return;
    setCostSaving(true);
    setCostError(false);
    try {
      const resp = await apiFetch('/api/costs', jsonInit('POST', { date: newCostDate, description: newCostDesc, amount }));
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      setNewCostDesc('');
      setNewCostAmount('');
      setAdding(false);
      refetch();
    } catch {
      setCostError(true);
    }
    setCostSaving(false);
  };

  const deleteCost = async (id: number) => {
    setDeleteError(false);
    try {
      const resp = await apiFetch(`/api/costs/${id}`, { method: 'DELETE' });
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      refetch();
    } catch {
      setDeleteError(true);
    }
  };

  const typeLabels: Record<CostLogItem['type'], string> = {
    charging: t('costLog.typeCharging'),
    idle: t('costLog.typeIdle'),
    external: t('costLog.typeExternal'),
  };

  const itemDescription = (item: CostLogItem): string => {
    if (item.type === 'charging' && item.startTime) {
      const start = fmtTime(item.startTime, locale, timezone);
      const end = item.stopTime ? fmtTime(item.stopTime, locale, timezone) : '…';
      return t('costLog.charging', { start, end });
    }
    if (item.type === 'idle' && item.description === 'Idle consumption') {
      return t('costLog.idleConsumption');
    }
    return item.description;
  };

  const changeRange = (setter: (v: string) => void) => (value: string) => {
    rangeTouched.current = true;
    setPage(0);
    setter(value);
  };
  const onFrom = changeRange(setFromDate);
  const onTo = changeRange(setToDate);

  const r = report;
  const hasKm = !!r && r.distance > 0;
  const v = (fn: (rep: SessionReport) => string) => (r ? fn(r) : DASH);
  const km = (fn: (rep: SessionReport) => string) => (r && hasKm ? fn(r) : DASH);
  const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const canAdd = !costSaving && !!newCostDesc && !!newCostAmount;
  const dirty = !!newCostDesc || !!newCostAmount;

  return (
    <div className="rep">
      <PageHeader title={t('report.heading')}>
        <div className="rep-range">
          <label className="rep-range__field">
            <span className="rep-range__label">{t('report.from')}</span>
            <input type="date" value={fromDate} onChange={(e) => onFrom(e.target.value)} />
          </label>
          <label className="rep-range__field">
            <span className="rep-range__label">{t('report.to')}</span>
            <input type="date" value={toDate} onChange={(e) => onTo(e.target.value)} />
          </label>
        </div>
        <IconButton icon="refresh" label={t('common.refresh')} onClick={refresh} />
        <Button icon="external" title={t('report.printReportTitle')}
          onClick={() => window.open(`/api/sessions/report/html?from=${fromDate}&to=${toDate}`, '_blank')}>
          {t('report.printReport')}
        </Button>
      </PageHeader>

      {(reportError || logError) && (
        <Notice tone="danger" role="alert"
          action={<Button size="sm" onClick={refresh}>{t('camera.retry')}</Button>}>
          {t('login.errorConnection')}
        </Notice>
      )}

      <Panel aria-busy={reportLoading || undefined} aria-label={t('report.heading')}>
        <p className="sr-only" role="status">{reportLoading && !r ? t('report.loadingReport') : ''}</p>
        <div className={reportLoading ? 'rep-figures__body is-busy' : 'rep-figures__body'}>
          <StatGroup className="rep-cluster">
            <Stat label={t('report.sessions')} value={v((x) => String(x.totalSessions))} />
            <Stat label={t('report.kwhCharged')} value={v((x) => x.totalEnergy.toFixed(1))} />
            <Stat label={t('report.plnCharging')} value={v((x) => x.totalCost.toFixed(2))} />
            <Stat label={t('report.plnKwhAvg')} value={v((x) => x.avgCostPerKwh.toFixed(3))} />
            <Stat label={t('report.hoursCharging')} value={v((x) => x.totalDuration.toFixed(1))} />
          </StatGroup>
          <StatGroup className="rep-cluster">
            <Stat label={t('report.kwhIdle')} value={v((x) => x.idleEnergy.toFixed(2))} />
            <Stat label={t('report.plnIdle')} value={v((x) => x.idleCost.toFixed(2))} />
            <Stat label={t('report.plnExternal')} value={v((x) => x.externalCosts.toFixed(2))} />
          </StatGroup>
          <StatGroup className="rep-cluster">
            <Stat emphasis label={t('report.plnTotal')} value={v((x) => x.grandTotalCost.toFixed(2))} />
            <Stat label={t('report.kmDriven')} value={km((x) => x.distance.toFixed(0))} />
            <Stat emphasis label={t('report.plnPer100km')} value={km((x) => x.costPer100km.toFixed(2))} />
            <Stat label={t('report.kwhPer100km')} value={km((x) => x.kwhPer100km.toFixed(1))} />
          </StatGroup>
        </div>
      </Panel>

      <Panel title={t('costLog.heading')} aside={
        <div className="rep-log__aside">
          <span className="muted num">{t('common.items', { count: total })}</span>
          <Button size="sm" icon="plus" onClick={openAdd}>{t('cost.heading')}</Button>
        </div>
      }>
        <p className="rep-log__error" role="alert">{deleteError ? t('settings.saveFailed') : ''}</p>
        {!items.length ? (
          <p className="rep-empty muted">
            {loading ? t('common.loading') : logError ? '' : t('costLog.noEntries')}
          </p>
        ) : (
          // Explicit roles: the narrow layout changes display, which drops table semantics in WebKit.
          <table role="table" className={loading ? 'table rep-table is-busy' : 'table rep-table'} aria-busy={loading || undefined}>
            <thead role="rowgroup">
              <tr role="row">
                <th role="columnheader" scope="col">{t('costLog.date')}</th>
                <th role="columnheader" scope="col">{t('costLog.type')}</th>
                <th role="columnheader" scope="col">{t('costLog.description')}</th>
                <th role="columnheader" scope="col" className="t-num">{t('costLog.energy')}</th>
                <th role="columnheader" scope="col" className="t-num">{t('costLog.cost')}</th>
                <td role="cell" />
                <td role="cell" />
              </tr>
            </thead>
            <tbody role="rowgroup">
              {items.map((item, i) => {
                const style = TYPE_STYLE[item.type] ?? TYPE_STYLE.external;
                const description = itemDescription(item);
                return (
                  <tr key={`${item.type}-${item.sourceId}-${i}`} role="row" className="rep-row">
                    <td role="cell" className="rep-c-date num">{fmtDay(`${item.date}T00:00:00Z`, locale, 'UTC', { year: true })}</td>
                    <td role="cell" className="rep-c-type">
                      <StatusLabel size="sm" tone={style.tone} icon={style.icon}>{typeLabels[item.type] ?? item.type}</StatusLabel>
                    </td>
                    <td role="cell" className="rep-c-desc">{description}</td>
                    <td role="cell" className="rep-c-energy t-num">
                      {item.energyKwh && item.energyKwh > 0 ? fmtKwh(item.energyKwh, 2) : DASH}
                    </td>
                    <td role="cell" className="rep-c-cost t-num">{fmtMoney(item.cost)}</td>
                    <td role="cell" className="rep-c-details muted num">
                      {item.type === 'charging' && item.distance
                        ? `${item.distance.toFixed(0)} km · ${item.kwhPer100km != null ? item.kwhPer100km.toFixed(1) : DASH} kWh/100km`
                        : null}
                    </td>
                    <td role="cell" className="rep-c-act">
                      {item.type === 'external' && item.sourceId ? (
                        <ConfirmButton icon="trash" iconOnly variant="quiet" size="sm" label={t('common.delete')}
                          announce={description} onConfirm={() => deleteCost(item.sourceId!)} />
                      ) : null}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
        <Pager page={page} pages={totalPages} onPage={setPage} />
      </Panel>

      <Sheet open={adding} onClose={() => setAdding(false)} title={t('cost.heading')} size="full"
        dismissible={!costSaving && !dirty}
        footer={<>
          <Button onClick={() => setAdding(false)}>{t('common.cancel')}</Button>
          <Button variant="primary" busy={costSaving} disabled={!canAdd} onClick={addCost}>{t('common.add')}</Button>
        </>}>
        <div className="rep-form">
          <Field label={t('cost.date')} layout="stack">
            {(a11y) => <input {...a11y} type="date" value={newCostDate} onChange={(e) => setNewCostDate(e.target.value)} />}
          </Field>
          <Field label={t('cost.description')} layout="stack">
            {(a11y) => <input {...a11y} type="text" data-autofocus value={newCostDesc}
              onChange={(e) => setNewCostDesc(e.target.value)} placeholder={t('cost.placeholder')} />}
          </Field>
          <Field label={t('cost.amount')} layout="stack">
            {(a11y) => <input {...a11y} type="number" step="0.01" inputMode="decimal" value={newCostAmount}
              onChange={(e) => setNewCostAmount(e.target.value)} placeholder="0.00" />}
          </Field>
          <p className="rep-form__error" role="alert">{costError ? t('settings.saveFailed') : ''}</p>
        </div>
      </Sheet>
    </div>
  );
});
