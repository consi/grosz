import { lazy, Suspense, useState, useEffect, useCallback, useRef } from 'react';
import { Login } from './components/Login';
import { Dashboard } from './components/Dashboard';
import type { ChartMarker } from './components/PriceChart';
import { useSSE } from './hooks/useSSE';
import { usePullToRefresh } from './hooks/usePullToRefresh';
import { useRoute } from './hooks/useRoute';
import { I18nProvider, useTranslation, browserLocale } from './i18n';
import type { Locale, TranslationKey } from './i18n';
import type { StatusResponse, Rate, HourlyEnergy, MeterLive, PlannedWindow } from './types';
import type { SaveOverride, DeleteOverride, MutationResult } from './utils/schedule';
import type { LogKind, Page, Route } from './utils/route';
import { formatRoute } from './utils/route';
import { setUnauthorizedHandler } from './utils/api';
import { publishOcpp } from './utils/ocppBus';
import { Button, Icon, Notice, type IconName } from './ui';
import './styles/index.css';

// Secondary screens load on demand: the dashboard is what opens every time.
const Sessions = lazy(() => import('./components/Sessions').then((m) => ({ default: m.Sessions })));
const Logs = lazy(() => import('./components/Logs').then((m) => ({ default: m.Logs })));
const Settings = lazy(() => import('./components/Settings').then((m) => ({ default: m.Settings })));

type Mode = 'off' | 'schedule' | 'force';
// The price chart browses two weeks back.
const HISTORY_DAYS = 14;
const RATES_URL = `/api/tariff/rates?days=${HISTORY_DAYS}`;
const HOURLY_URL = `/api/meter/hourly?hours=${(HISTORY_DAYS + 1) * 24}`;
const MARKERS_URL = `/api/chart-markers?hours=${(HISTORY_DAYS + 1) * 24}`;
const PLAN_HISTORY_URL = `/api/schedule/history?days=${HISTORY_DAYS}`;
const NAV_COLLAPSED_KEY = 'grosz.navCollapsed';
interface VersionInfo { version: string; commit: string; bootId: string }

const DESTINATIONS: { page: Page; labelKey: TranslationKey; icon: IconName; route: Route }[] = [
  { page: 'dashboard', labelKey: 'nav.dashboard', icon: 'dashboard', route: { page: 'dashboard' } },
  { page: 'reporting', labelKey: 'nav.reporting', icon: 'reports', route: { page: 'reporting' } },
  { page: 'logs', labelKey: 'nav.logs', icon: 'logs', route: { page: 'logs', log: 'system' } },
  { page: 'settings', labelKey: 'nav.settings', icon: 'settings', route: { page: 'settings', pane: null } },
];

const INITIAL_STATUS: StatusResponse = {
  chargePoints: [], charging: false, mode: 'schedule', soc: 0, minSoc: 0, safeSoc: 0, socTarget: 0, normalTarget: 0,
  departureTime: '07:00', batteryAutonomy: 0, chargingStatus: 0, plugStatus: 0, chargingRemainingTime: 0,
};

function App() {
  const [authed, setAuthed] = useState<boolean | null>(null);
  const [passkeysAvailable, setPasskeysAvailable] = useState(false);
  const { route, navigate } = useRoute();
  const [clock, setClock] = useState(() => Date.now());
  useEffect(() => {
    const id = window.setInterval(() => setClock(Date.now()), 30000);
    return () => window.clearInterval(id);
  }, []);
  const [status, setStatus] = useState<StatusResponse>(INITIAL_STATUS);
  const [statusLoaded, setStatusLoaded] = useState(false);
  const [rates, setRates] = useState<Rate[]>([]);
  const [consumption, setConsumption] = useState<HourlyEnergy[]>([]);
  const [meterLive, setMeterLive] = useState<MeterLive | null>(null);
  const [chartMarkers, setChartMarkers] = useState<ChartMarker[]>([]);
  const [planHistory, setPlanHistory] = useState<PlannedWindow[]>([]);
  const [timezone, setTimezone] = useState<string>(Intl.DateTimeFormat().resolvedOptions().timeZone);
  const [locale, setLocale] = useState<Locale>(browserLocale);
  const [chargerName, setChargerName] = useState('');
  const initialBootIdRef = useRef<string | null>(null);
  const [newVersionAvailable, setNewVersionAvailable] = useState(false);
  const [versionInfo, setVersionInfo] = useState<VersionInfo | null>(null);
  const [renaultTfaAutoStart, setRenaultTfaAutoStart] = useState(false);
  // Remembers which log was open last, so the Logs destination returns to it.
  const lastLog = useRef<LogKind>('system');
  const [navCollapsed, setNavCollapsed] = useState(() => {
    try { return localStorage.getItem(NAV_COLLAPSED_KEY) === '1'; } catch { return false; }
  });
  const toggleNav = useCallback(() => setNavCollapsed((c) => {
    try { localStorage.setItem(NAV_COLLAPSED_KEY, c ? '0' : '1'); } catch { /* storage unavailable */ }
    return !c;
  }), []);

  useEffect(() => {
    setUnauthorizedHandler(() => setAuthed(false));
    return () => setUnauthorizedHandler(null);
  }, []);

  useEffect(() => {
    document.documentElement.lang = locale;
  }, [locale]);

  const handleRenaultReauth = useCallback(() => {
    navigate({ page: 'settings', pane: 'vehicle' });
    setRenaultTfaAutoStart(true);
  }, [navigate]);
  const consumeRenaultAutoStart = useCallback(() => setRenaultTfaAutoStart(false), []);

  // Auth-aware fetch: redirects to login on 401
  const apiFetch = useCallback((url: string, options?: RequestInit) => {
    return fetch(url, options).then((r) => {
      if (r.status === 401) {
        setAuthed(false);
        return Promise.reject(new Error('unauthorized'));
      }
      return r;
    });
  }, []);

  const applySettings = useCallback((s: Record<string, string>) => {
    if (s['display.timezone']) setTimezone(s['display.timezone']);
    if (s['display.language']) setLocale(s['display.language'] as Locale);
    setChargerName(s['zappi.charger_name'] ?? '');
  }, []);

  const statusRequest = useRef(0);
  const scheduleRefreshTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [scheduleRefreshing, setScheduleRefreshing] = useState(false);
  const refreshStatus = useCallback(async () => {
    const request = ++statusRequest.current;
    try {
      const response = await apiFetch('/api/status');
      if (!response.ok) return;
      const next = await response.json();
      if (request === statusRequest.current) {
        setStatus(next);
        setStatusLoaded(true);
      }
    } catch { /* Auth errors are handled by apiFetch; polling retries transient failures. */ }
  }, [apiFetch]);

  // Recover missed SSE events and refresh immediately when returning to the app.
  useEffect(() => {
    if (!authed) return;
    const refresh = () => { if (document.visibilityState === 'visible') void refreshStatus(); };
    const interval = window.setInterval(refresh, 20000);
    window.addEventListener('focus', refresh);
    document.addEventListener('visibilitychange', refresh);
    return () => {
      window.clearInterval(interval);
      window.removeEventListener('focus', refresh);
      document.removeEventListener('visibilitychange', refresh);
      if (scheduleRefreshTimer.current) clearTimeout(scheduleRefreshTimer.current);
    };
  }, [authed, refreshStatus]);

  // Check auth on mount. Only treat 401 as "not authenticated"; transient
  // proxy errors (502/503 during a deploy) and network errors must not kick
  // the user; keep retrying until we get a definitive answer.
  useEffect(() => {
    let cancelled = false;
    const check = async (): Promise<void> => {
      try {
        const r = await fetch('/api/auth/check');
        if (cancelled) return;
        if (r.status === 401) {
          setAuthed(false);
          try { const data = await r.json(); setPasskeysAvailable(data.passkeys === true); } catch { /* ignore */ }
          return;
        }
        if (r.ok) {
          const data = await r.json();
          setAuthed(data.authenticated === true);
          setPasskeysAvailable(data.passkeys === true);
          return;
        }
        // 5xx / non-2xx-non-401: backend restarting, retry shortly.
        setTimeout(check, 2000);
      } catch {
        if (cancelled) return;
        setTimeout(check, 2000);
      }
    };
    check();
    return () => { cancelled = true; };
  }, []);

  // Record the boot ID this client saw at load time; later mismatches trigger the
  // "new version landed" notice.
  useEffect(() => {
    fetch('/api/version')
      .then((r) => r.json())
      .then((d) => {
        if (typeof d?.bootId === 'string' && d.bootId) {
          initialBootIdRef.current = d.bootId;
        }
        if (d && typeof d.version === 'string') {
          setVersionInfo({ version: d.version, commit: d.commit ?? '', bootId: d.bootId ?? '' });
        }
      })
      .catch(() => {});
  }, []);

  const loadDashboardData = useCallback(() => {
    apiFetch(RATES_URL).then((r) => r.json()).then((d) => setRates(d.rates || [])).catch(() => {});
    apiFetch(HOURLY_URL).then((r) => r.json()).then(setConsumption).catch(() => {});
    apiFetch('/api/meter/live').then((r) => r.json()).then((d) => { if (d.timestamp) setMeterLive(d); }).catch(() => {});
    apiFetch(MARKERS_URL).then((r) => r.json()).then((d) => {
      if (Array.isArray(d)) setChartMarkers(d);
    }).catch(() => {});
    apiFetch(PLAN_HISTORY_URL).then((r) => r.json()).then((d) => {
      if (Array.isArray(d)) setPlanHistory(d);
    }).catch(() => {});
  }, [apiFetch]);

  // Initial data fetch
  useEffect(() => {
    if (!authed) return;
    void Promise.resolve().then(refreshStatus);
    loadDashboardData();
    apiFetch('/api/settings').then((r) => r.json()).then(applySettings).catch(() => {});
  }, [authed, apiFetch, refreshStatus, loadDashboardData, applySettings]);

  // Refresh consumption data periodically (DB aggregation, not real-time)
  useEffect(() => {
    if (!authed) return;
    const interval = setInterval(() => {
      apiFetch(HOURLY_URL).then((r) => r.json()).then(setConsumption).catch(() => {});
    }, 60000);
    return () => clearInterval(interval);
  }, [authed, apiFetch]);

  // Refresh rates every 5 minutes (changes at most once a day)
  useEffect(() => {
    if (!authed) return;
    const interval = setInterval(() => {
      apiFetch(RATES_URL).then((r) => r.json()).then((d) => setRates(d.rates || [])).catch(() => {});
      apiFetch(PLAN_HISTORY_URL).then((r) => r.json()).then((d) => { if (Array.isArray(d)) setPlanHistory(d); }).catch(() => {});
    }, 300000);
    return () => clearInterval(interval);
  }, [authed, apiFetch]);

  // SSE for real-time updates
  useSSE(
    authed ? '/api/events/stream' : null,
    useCallback((event: string, data: string) => {
      if (event === 'bootid') {
        // Boot ID is a plain string, not JSON. If it differs from the one we saw
        // at first page load, the server was redeployed: offer a reload.
        if (initialBootIdRef.current && data && data !== initialBootIdRef.current) {
          setNewVersionAvailable(true);
        } else if (!initialBootIdRef.current && data) {
          initialBootIdRef.current = data;
        }
        return;
      }
      try {
        const parsed = JSON.parse(data);
        if (event === 'status') { statusRequest.current++; setStatus(parsed); setStatusLoaded(true); }
        if (event === 'rates') setRates(parsed.rates || []);
        if (event === 'meter') setMeterLive(parsed);
        if (event === 'ocpp') publishOcpp(parsed);
      } catch { /* ignore */ }
    }, []),
    useCallback(() => setAuthed(false), []),
  );

  // Pull-to-refresh
  const [refreshKey, setRefreshKey] = useState(0);
  const page = route.page;
  const handlePullRefresh = useCallback(() => {
    if (page === 'dashboard') {
      void refreshStatus();
      loadDashboardData();
    } else {
      setRefreshKey((k) => k + 1);
    }
  }, [page, refreshStatus, loadDashboardData]);

  const { pulling, pullDistance, refreshing } = usePullToRefresh({
    onRefresh: handlePullRefresh,
    enabled: authed === true,
  });

  const [modeError, setModeError] = useState<string | null>(null);

  // Safety net: while a mode change is pending, schedule one refetch at
  // (apply-time + 200ms grace). The SSE broadcast fired by applyPendingMode
  // is the normal path; this guarantees the UI catches up even if SSE
  // drops mid-window.
  useEffect(() => {
    if (!status.pendingMode || !status.pendingModeApplyAt) return;
    const applyAt = Date.parse(status.pendingModeApplyAt);
    if (Number.isNaN(applyAt)) return;
    const delay = Math.max(0, applyAt - Date.now()) + 200;
    const id = window.setTimeout(() => {
      void refreshStatus();
    }, delay);
    return () => window.clearTimeout(id);
  }, [status.pendingMode, status.pendingModeApplyAt, refreshStatus]);

  const handleModeChange = useCallback(async (mode: Mode) => {
    // The server debounces before applying. Mark the click as pending right
    // away; the applied mode stays selected until the status refetch / SSE
    // confirms the server has applied the change.
    setStatus((s) => ({ ...s, pendingMode: mode }));
    setModeError(null);
    try {
      const resp = await apiFetch('/api/charger/mode', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ mode }),
      });
      if (!resp.ok) {
        let reason = `HTTP ${resp.status}`;
        try { reason = (await resp.json()).error || reason; } catch { /* not JSON */ }
        setModeError(reason);
        setStatus((s) => ({ ...s, pendingMode: undefined }));
        setTimeout(() => setModeError(null), 8000);
      }
    } catch { /* handled by apiFetch */ }
    void refreshStatus();
  }, [apiFetch, refreshStatus]);

  // Writes the car's charge limit to the Renault API. The stepper owns the
  // +/- UI and debounce; this performs the PUT and refetches status.
  const handleSocTargetChange = useCallback(async (target: number): Promise<boolean> => {
    try {
      const resp = await apiFetch('/api/car/soc-target', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ target }),
      });
      if (!resp.ok) return false;
      void refreshStatus();
      return true;
    } catch {
      return false;
    }
  }, [apiFetch, refreshStatus]);

  const mutateSchedule = useCallback(async (url: string, method: string, payload?: unknown): Promise<MutationResult> => {
    try {
      const r = await apiFetch(url, {
        method,
        headers: payload ? { 'Content-Type': 'application/json' } : undefined,
        body: payload ? JSON.stringify(payload) : undefined,
      });
      if (!r.ok) {
        const message = await r.text();
        try { return { ok: false, error: JSON.parse(message).error }; }
        catch { return { ok: false, error: message || `HTTP ${r.status}` }; }
      }
      // The immediate snapshot contains saved overrides, but the computed
      // schedule changes only after the debounce. Recover even if SSE is lost.
      await refreshStatus();
      setScheduleRefreshing(true);
      if (scheduleRefreshTimer.current) clearTimeout(scheduleRefreshTimer.current);
      scheduleRefreshTimer.current = setTimeout(async () => {
        await refreshStatus();
        setScheduleRefreshing(false);
      }, 5500);
      return { ok: true };
    } catch (e) { return { ok: false, error: String(e) }; }
  }, [apiFetch, refreshStatus]);
  const handleScheduleApply = useCallback(() => mutateSchedule('/api/schedule', 'POST'), [mutateSchedule]);
  const handleScheduleCancel = useCallback(() => mutateSchedule('/api/schedule', 'DELETE'), [mutateSchedule]);
  const handleCreateOverride = useCallback<SaveOverride>((payload, id) => mutateSchedule(
    `/api/schedule/overrides${id === undefined ? '' : `/${id}`}`, id === undefined ? 'POST' : 'PUT', payload,
  ), [mutateSchedule]);
  const handleDeleteOverride = useCallback<DeleteOverride>((id) => mutateSchedule(`/api/schedule/overrides/${id}`, 'DELETE'), [mutateSchedule]);
  const handleTripStart = useCallback((target: number, readyBy: string) => mutateSchedule('/api/trip', 'POST', { target, readyBy }), [mutateSchedule]);
  const handleTripCancel = useCallback(() => mutateSchedule('/api/trip', 'DELETE'), [mutateSchedule]);

  const handleLogout = useCallback(async () => {
    await fetch('/api/logout', { method: 'POST' });
    setAuthed(false);
  }, []);

  const handleLogKind = useCallback((log: LogKind) => {
    lastLog.current = log;
    navigate({ page: 'logs', log }, { replace: true });
  }, [navigate]);
  const handlePane = useCallback((pane: string | null, options?: { replace?: boolean }) => {
    navigate({ page: 'settings', pane }, options);
  }, [navigate]);

  // Loading state
  if (authed === null) return null;

  const versionText = versionInfo
    ? `${versionInfo.version} (${versionInfo.commit}${versionInfo.bootId ? `/${versionInfo.bootId.slice(0, 8)}` : ''})`
    : '';

  // Login screen
  if (!authed) return (
    <I18nProvider locale={locale}>
      <DocumentTitle />
      {newVersionAvailable && <div className="notices"><VersionNotice /></div>}
      <Login onLogin={() => setAuthed(true)} passkeysAvailable={passkeysAvailable} />
      <PageFoot versionText={versionText} />
    </I18nProvider>
  );

  const goTo = (target: Route) => {
    const next: Route = target.page === 'logs' ? { page: 'logs', log: lastLog.current } : target;
    if (next.page === page) {
      window.scrollTo({ top: 0, behavior: 'smooth' });
      if (next.page === 'settings') navigate(next, { replace: true });
      return;
    }
    navigate(next);
    window.scrollTo({ top: 0 });
  };

  return (
    <I18nProvider locale={locale}>
      <DocumentTitle />
      <div className={`app${navCollapsed ? ' is-nav-collapsed' : ''}`}>
        <div className="statusbar" aria-hidden="true" />
        <Nav page={page} onNavigate={goTo} onLogout={handleLogout} versionInfo={versionInfo} collapsed={navCollapsed} onToggle={toggleNav} />
        {(pulling || refreshing) && (
          <div
            className={`ptr${refreshing ? ' is-refreshing' : ''}`}
            style={{ opacity: refreshing ? 1 : Math.min(1, pullDistance / 80), transform: refreshing ? undefined : `translateY(${pullDistance * 0.4}px) rotate(${pullDistance * 3}deg)` }}
            aria-hidden="true"
          >
            <Icon name="refresh" size={16} />
          </div>
        )}
        <main className="main" id="main">
          <div className={`main__inner${page === 'dashboard' ? ' main__inner--wide' : ''}`}>
            {(newVersionAvailable || status.renaultTfaRequired) && (
              <div className="notices">
                {newVersionAvailable && <VersionNotice />}
                {status.renaultTfaRequired && <RenaultNotice onFix={handleRenaultReauth} />}
              </div>
            )}
            <div className="page">
              {page === 'dashboard' && (
                <Dashboard
                  status={status}
                  locale={locale}
                  now={clock}
                  statusLoaded={statusLoaded}
                  chargerName={chargerName}
                  rates={rates}
                  consumption={consumption}
                  meterLive={meterLive}
                  chartMarkers={chartMarkers}
                  planHistory={planHistory}
                  timezone={timezone}
                  scheduleRefreshing={scheduleRefreshing}
                  modeError={modeError}
                  onModeChange={handleModeChange}
                  onSocTargetChange={handleSocTargetChange}
                  onScheduleApply={handleScheduleApply}
                  onScheduleCancel={handleScheduleCancel}
                  onCreateOverride={handleCreateOverride}
                  onDeleteOverride={handleDeleteOverride}
                  onTripStart={handleTripStart}
                  onTripCancel={handleTripCancel}
                />
              )}
              <Suspense fallback={null}>
                {route.page === 'reporting' && <Sessions refreshKey={refreshKey} timezone={timezone} />}
                {route.page === 'logs' && (
                  <Logs kind={route.log} onKindChange={handleLogKind} refreshKey={refreshKey} timezone={timezone} chargePoints={status.chargePoints} />
                )}
                {route.page === 'settings' && (
                  <Settings
                    refreshKey={refreshKey}
                    chargePoints={status.chargePoints}
                    timezone={timezone}
                    locale={locale}
                    onLocaleChange={setLocale}
                    renaultTfaAutoStart={renaultTfaAutoStart}
                    onRenaultTfaAutoStartConsumed={consumeRenaultAutoStart}
                    pane={route.pane}
                    onPaneChange={handlePane}
                    onLogout={handleLogout}
                    onSaved={applySettings}
                    versionText={versionText}
                  />
                )}
              </Suspense>
            </div>
            <PageFoot versionText={versionText} />
          </div>
        </main>
      </div>
    </I18nProvider>
  );
}

function Nav({ page, onNavigate, onLogout, versionInfo, collapsed, onToggle }: {
  collapsed: boolean;
  onToggle: () => void;
  page: Page;
  onNavigate: (route: Route) => void;
  onLogout: () => void;
  versionInfo: VersionInfo | null;
}) {
  const { t } = useTranslation();
  return (
    <nav className="nav" aria-label={t('nav.menu')}>
      <a className="nav__brand" href="#dashboard" aria-label="grosz" onClick={(e) => { e.preventDefault(); onNavigate({ page: 'dashboard' }); }}>
        gr<span className="nav__brand-rest">osz</span>
      </a>
      <button type="button" className="nav-toggle" aria-expanded={!collapsed} aria-label={t('nav.menu')} title={t('nav.menu')} onClick={onToggle}>
        <Icon name={collapsed ? 'chevron-right' : 'chevron-left'} size={16} />
      </button>
      <div className="nav__items">
        {DESTINATIONS.map((d) => (
          <a
            key={d.page}
            className="nav__item"
            href={formatRoute(d.route)}
            title={collapsed ? t(d.labelKey) : undefined}
            aria-current={page === d.page ? 'page' : undefined}
            onClick={(e) => { e.preventDefault(); onNavigate(d.route); }}
          >
            <Icon name={d.icon} size={20} />
            <span className="nav__label">{t(d.labelKey)}</span>
          </a>
        ))}
      </div>
      <div className="nav__foot">
        {versionInfo && (
          <div className="app-version">
            <div>{versionInfo.version}</div>
            <div>{versionInfo.commit}{versionInfo.bootId ? ` · ${versionInfo.bootId.slice(0, 8)}` : ''}</div>
          </div>
        )}
        <button type="button" className="nav__item" title={collapsed ? t('nav.logout') : undefined} onClick={onLogout}>
          <Icon name="logout" size={20} />
          <span className="nav__label">{t('nav.logout')}</span>
        </button>
      </div>
    </nav>
  );
}

function VersionNotice() {
  const { t } = useTranslation();
  return (
    <Notice tone="info" action={<Button size="sm" variant="primary" onClick={() => window.location.reload()}>{t('version.reload')}</Button>}>
      {t('version.newVersion')}
    </Notice>
  );
}

function RenaultNotice({ onFix }: { onFix: () => void }) {
  const { t } = useTranslation();
  return (
    <Notice tone="warning" action={<Button size="sm" variant="primary" onClick={onFix}>{t('renault.reauthFix')}</Button>}>
      {t('renault.reauthBanner')}
    </Notice>
  );
}

function PageFoot({ versionText }: { versionText: string }) {
  const { t } = useTranslation();
  if (!versionText) return null;
  return (
    <footer className="page-foot app-version">
      grosz · {t('login.subtitle')} {versionText}
    </footer>
  );
}

function DocumentTitle() {
  const { t } = useTranslation();
  useEffect(() => {
    document.title = `grosz · ${t('login.subtitle')}`;
  }, [t]);
  return null;
}

export default App;
