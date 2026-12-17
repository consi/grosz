import { memo, useCallback, useEffect, useEffectEvent, useMemo, useRef, useState, type ReactNode } from 'react';
import { PasskeyManager } from './PasskeyManager';
import { OcppConsole } from './OcppConsole';
import { useTranslation, locales } from '../i18n';
import type { Locale } from '../i18n';
import type { ChargePointInfo, RenaultTfaStatus } from '../types';
import { Button, ConfirmButton, Field, Icon, PageHeader, StatusLabel, cx } from '../ui';
import { apiFetch, jsonInit } from '../utils/api';
import { fmtDayTime } from '../utils/time';
import { dirtyPanes, findPane, isTranslationKey, PANES, type SettingField } from './settings/schema';

const NO_CHARGE_POINTS: ChargePointInfo[] = [];

type Message = { kind: 'ok' | 'err'; text: string };

export interface SettingsProps {
  refreshKey?: number;
  locale: Locale;
  onLocaleChange: (l: Locale) => void;
  renaultTfaAutoStart?: boolean;
  onRenaultTfaAutoStartConsumed?: () => void;
  chargePoints?: ChargePointInfo[];
  timezone: string;
  pane: string | null;
  onPaneChange: (pane: string | null, options?: { replace?: boolean }) => void;
  onLogout: () => void;
  onSaved?: (settings: Record<string, string>) => void;
  versionText: string;
}

const isLocale = (value: string | undefined): value is Locale => locales.some((l) => l.code === value);

async function fetchSettings(): Promise<Record<string, string>> {
  const r = await apiFetch('/api/settings');
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  return r.json();
}

function MessageLine({ msg, className }: { msg: Message | null; className: string }) {
  return <p className={cx(className, msg && (msg.kind === 'err' ? 'tone-danger' : 'tone-success'))} role="status">
    {msg && <>
      <Icon name={msg.kind === 'err' ? 'alert' : 'check'} size={16} />
      <span>{msg.text}</span>
    </>}
  </p>;
}

export const Settings = memo(function Settings({
  refreshKey, locale, onLocaleChange, renaultTfaAutoStart, onRenaultTfaAutoStartConsumed,
  chargePoints = NO_CHARGE_POINTS, timezone, pane, onPaneChange, onLogout, onSaved, versionText,
}: SettingsProps) {
  const { t } = useTranslation();
  const [settings, setSettings] = useState<Record<string, string>>({});
  const [dirty, setDirty] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState(false);
  const [msg, setMsg] = useState<Message | null>(null);
  const [localeBefore, setLocaleBefore] = useState<Locale | null>(null);

  useEffect(() => {
    let cancelled = false;
    fetchSettings().then((s) => { if (!cancelled) setSettings(s); }).catch(() => {});
    return () => { cancelled = true; };
  }, [refreshKey]);

  // The re-verification notice lands here: the code entry lives on the vehicle pane.
  // Open it once per request; the flag can stay set (status still loading or
  // failed), and the user must stay free to switch panes meanwhile.
  const tfaPaneOpened = useRef(false);
  useEffect(() => {
    if (!renaultTfaAutoStart) { tfaPaneOpened.current = false; return; }
    if (tfaPaneOpened.current) return;
    tfaPaneOpened.current = true;
    if (pane !== 'vehicle') onPaneChange('vehicle', { replace: true });
  }, [renaultTfaAutoStart, pane, onPaneChange]);

  // On narrow pages the list and the pane replace each other, which would drop
  // keyboard focus on the hidden button: move it to what is now shown.
  const focusAfterNav = useRef<string | null>(null);
  useEffect(() => {
    const target = focusAfterNav.current;
    focusAfterNav.current = null;
    if (!target) return;
    const active = document.activeElement as HTMLElement | null;
    if (active && active !== document.body && active.getClientRects().length > 0) return;
    document.getElementById(target)?.focus();
  }, [pane]);
  const openFromList = (id: string) => {
    focusAfterNav.current = `set-pane-title-${id}`;
    onPaneChange(id);
  };
  const backToList = () => {
    focusAfterNav.current = `set-nav-${activeId}`;
    onPaneChange(null);
  };

  useEffect(() => {
    if (msg?.kind !== 'ok') return;
    const id = window.setTimeout(() => setMsg(null), 4000);
    return () => window.clearTimeout(id);
  }, [msg]);

  const openPane = findPane(pane);
  const activeId = openPane?.id ?? PANES[0].id;
  const dirtyKeys = useMemo(() => Object.keys(dirty), [dirty]);
  const dirtySet = useMemo(() => dirtyPanes(dirtyKeys), [dirtyKeys]);
  const hasDirty = dirtyKeys.length > 0;

  const handleChange = useCallback((key: string, value: string) => {
    setDirty((d) => ({ ...d, [key]: value }));
    setMsg(null);
  }, []);

  const handleLocaleChange = useCallback((_key: string, value: string) => {
    if (!isLocale(value)) return;
    setLocaleBefore((prev) => prev ?? locale);
    onLocaleChange(value);
    handleChange('display.language', value);
  }, [locale, onLocaleChange, handleChange]);

  const getValue = (key: string) => dirty[key] ?? settings[key] ?? '';

  const handleCancel = () => {
    if ('display.language' in dirty) {
      const saved = settings['display.language'];
      const back = isLocale(saved) ? saved : localeBefore;
      if (back) onLocaleChange(back);
    }
    setDirty({});
    setLocaleBefore(null);
    setMsg(null);
  };

  const handleSave = async () => {
    const changes = dirty;
    if (!Object.keys(changes).length) return;
    setSaving(true);
    setMsg(null);
    try {
      const resp = await apiFetch('/api/settings', jsonInit('PUT', changes));
      if (resp.ok) {
        const merged = { ...settings, ...changes };
        setSettings(merged);
        // Keep edits made while the request was in flight.
        setDirty((d) => {
          const next = { ...d };
          for (const [k, v] of Object.entries(changes)) if (next[k] === v) delete next[k];
          return next;
        });
        setLocaleBefore(null);
        setMsg({ kind: 'ok', text: t('settings.saved') });
        onSaved?.(merged);
        // The server may normalise what it stores (for example it moves
        // credentials out of the camera URL), so show its version.
        fetchSettings().then(setSettings).catch(() => {});
      } else {
        // Validation errors name a translation key for their message.
        const body = await resp.json().catch(() => null) as { errorKey?: unknown } | null;
        const errorKey = body?.errorKey;
        setMsg({ kind: 'err', text: isTranslationKey(errorKey) ? t(errorKey) : t('settings.saveFailed') });
      }
    } catch {
      setMsg({ kind: 'err', text: t('settings.saveFailed') });
    } finally {
      setSaving(false);
    }
  };

  const chargeBoxId = getValue('zappi.charge_box_id');
  const maintenanceMode = getValue('zappi.maintenance_mode') === 'true';
  const onMaintenanceModeChange = useCallback((enabled: boolean) => {
    setSettings((s) => ({ ...s, 'zappi.maintenance_mode': enabled ? 'true' : 'false' }));
  }, []);

  const renderPaneBody = (paneId: string): ReactNode => {
    const p = PANES.find((x) => x.id === paneId);
    if (!p) return null;
    return <>
      {p.groups.map((g) => (
        <div key={g.titleKey} className="set-group">
          {g.titleKey !== p.titleKey && <h3 className="set-group__title">{t(g.titleKey)}</h3>}
          <div className="set-rows">
            {g.keys.map((field) => (
              <SettingRow
                key={field.key}
                field={field}
                value={field.type === 'language' ? locale : getValue(field.key)}
                onChange={field.type === 'language' ? handleLocaleChange : handleChange}
              />
            ))}
          </div>
          {g.titleKey === 'settings.vehicle' && (
            <RenaultTfaSection
              refreshKey={refreshKey}
              autoStart={renaultTfaAutoStart}
              onAutoStartConsumed={onRenaultTfaAutoStartConsumed}
              visible={pane === 'vehicle'}
              timezone={timezone}
            />
          )}
        </div>
      ))}
      {p.extra === 'maintenance' && (
        <MaintenanceSection
          visible={pane === 'charger'}
          cpID={chargeBoxId}
          maintenanceMode={maintenanceMode}
          onMaintenanceModeChange={onMaintenanceModeChange}
          chargePoints={chargePoints}
          timezone={timezone}
        />
      )}
      {p.extra === 'passkeys' && (
        <div className="set-group">
          <h3 className="set-group__title">{t('passkey.heading')}</h3>
          <PasskeyManager />
        </div>
      )}
    </>;
  };

  return (
    <div className={cx('set', openPane ? 'set--detail' : 'set--list')}>
      <PageHeader title={t('settings.heading')} />
      <div className="set-layout">
        <div className="set-side">
          <nav className="set-nav" aria-label={t('settings.heading')}>
            <ul className="set-nav__list">
              {PANES.map((p) => (
                <li key={p.id}>
                  <button
                    type="button"
                    id={`set-nav-${p.id}`}
                    className="set-nav__item"
                    aria-current={p.id === activeId ? 'true' : undefined}
                    aria-controls={`set-pane-${p.id}`}
                    onClick={() => openFromList(p.id)}
                  >
                    <span className="set-nav__label">{t(p.titleKey)}</span>
                    {dirtySet.has(p.id) && <>
                      <span className="set-nav__dot" aria-hidden="true" />
                      <span className="sr-only">{t('settings.unsaved')}</span>
                    </>}
                    <span className="set-nav__chev"><Icon name="chevron-right" size={16} /></span>
                  </button>
                </li>
              ))}
            </ul>
          </nav>
          <div className="set-foot">
            <button type="button" className="set-nav__item set-logout" onClick={onLogout}>
              <Icon name="logout" size={20} />
              <span className="set-nav__label">{t('nav.logout')}</span>
            </button>
            {versionText && <p className="set-version">{versionText}</p>}
          </div>
        </div>
        <div className="set-detail">
          <Button variant="quiet" icon="chevron-left" className="set-back" onClick={backToList}>
            {t('settings.heading')}
          </Button>
          {PANES.map((p) => (
            <section
              key={p.id}
              id={`set-pane-${p.id}`}
              className="set-pane"
              hidden={p.id !== activeId}
              aria-labelledby={`set-pane-title-${p.id}`}
            >
              <h2 className="set-pane__title" id={`set-pane-title-${p.id}`} tabIndex={-1}>{t(p.titleKey)}</h2>
              {renderPaneBody(p.id)}
            </section>
          ))}
        </div>
      </div>
      <span className="sr-only" role="status">{msg?.text ?? ''}</span>
      {(hasDirty || msg) && (
        <div className="set-bar">
          <p className={cx('set-bar__msg', msg && (msg.kind === 'err' ? 'tone-danger' : 'tone-success'))} aria-hidden="true">
            {msg && <Icon name={msg.kind === 'err' ? 'alert' : 'check'} size={16} />}
            <span>{msg ? msg.text : t('settings.unsaved')}</span>
          </p>
          {hasDirty && (
            <div className="set-bar__actions">
              <Button onClick={handleCancel} disabled={saving}>{t('common.cancel')}</Button>
              <Button variant="primary" busy={saving} onClick={() => void handleSave()}>
                {saving ? t('settings.saving') : t('settings.saveChanges')}
              </Button>
            </div>
          )}
        </div>
      )}
    </div>
  );
});

const SettingRow = memo(function SettingRow({ field, value, onChange }: {
  field: SettingField;
  value: string;
  onChange: (key: string, value: string) => void;
}) {
  const { t } = useTranslation();
  const { key, labelKey, type, options, helpKey, placeholder, min, max, step } = field;
  const help = helpKey ? t(helpKey) : undefined;
  const set = (v: string) => onChange(key, v);

  return (
    <Field label={t(labelKey)} help={help} layout="auto" className={cx('set-field', type === 'toggle' && 'set-check')}>
      {(a11y) => {
        if (type === 'toggle') {
          return <input {...a11y} type="checkbox" checked={value === 'true'}
            onChange={(e) => set(e.target.checked ? 'true' : 'false')} />;
        }
        if (type === 'language') {
          return <select {...a11y} value={value} onChange={(e) => onChange(key, e.target.value)}>
            {locales.map((l) => <option key={l.code} value={l.code}>{l.name}</option>)}
          </select>;
        }
        if (type === 'select') {
          return <>
            <select {...a11y} value={value} onChange={(e) => set(e.target.value)}>
              {options?.map((o) => <option key={o} value={o}>{o}</option>)}
            </select>
            {key === 'display.timezone' && (
              <Button size="sm" onClick={() => set(Intl.DateTimeFormat().resolvedOptions().timeZone)}>
                {t('settings.autoDetect')}
              </Button>
            )}
          </>;
        }
        return <input
          {...a11y}
          type={type}
          min={min}
          max={max}
          step={step}
          inputMode={type === 'number' ? 'decimal' : undefined}
          value={value}
          onChange={(e) => set(e.target.value)}
          autoComplete={type === 'password' ? 'off' : undefined}
          placeholder={type === 'password' ? t('settings.unchanged') : placeholder}
          autoCapitalize={placeholder ? 'none' : undefined}
          spellCheck={placeholder ? false : undefined}
        />;
      }}
    </Field>
  );
});

function SettingAction({ label, children }: { label: string; children: ReactNode }) {
  return <div className="set-action">
    <span className="set-action__label">{label}</span>
    <div className="set-action__control">{children}</div>
  </div>;
}

function MaintenanceSection({ visible, cpID, maintenanceMode, onMaintenanceModeChange, chargePoints, timezone }: {
  visible: boolean;
  cpID: string;
  maintenanceMode: boolean;
  onMaintenanceModeChange: (enabled: boolean) => void;
  chargePoints: ChargePointInfo[];
  timezone: string;
}) {
  const { t } = useTranslation();
  const [consoleOpen, setConsoleOpen] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [msg, setMsg] = useState<Message | null>(null);
  // The console's dialog lives in this pane: once the pane is hidden (browser
  // back, route change) a still-open modal would be invisible yet block the page.
  if (!visible && consoleOpen) setConsoleOpen(false);

  const disabled = !cpID;
  const closeConsole = useCallback(() => setConsoleOpen(false), []);

  const post = async (path: string, body?: unknown): Promise<boolean> => {
    if (!cpID || busy) return false;
    setBusy(path);
    setMsg(null);
    try {
      const resp = await apiFetch(`/api/charger/${encodeURIComponent(cpID)}${path}`, body
        ? jsonInit('POST', body)
        : { method: 'POST' });
      if (resp.ok) {
        setMsg({ kind: 'ok', text: t('settings.maintenanceSent') });
        return true;
      }
      const text = await resp.text().catch(() => '');
      setMsg({ kind: 'err', text: text.trim() || t('settings.maintenanceFailed') });
      return false;
    } catch (e) {
      setMsg({ kind: 'err', text: (e as Error).message || t('settings.maintenanceFailed') });
      return false;
    } finally {
      setBusy(null);
    }
  };

  const toggleMaintenanceMode = async () => {
    const enabled = !maintenanceMode;
    if (await post('/maintenance-mode', { enabled })) onMaintenanceModeChange(enabled);
  };

  const locked = disabled || busy !== null;
  const sendingLabel = (path: string, label: string) => (busy === path ? t('settings.maintenanceSending') : label);

  return (
    <div className="set-group">
      <h3 className="set-group__title">{t('settings.maintenance')}</h3>
      {disabled && <p className="set-note">{t('settings.maintenanceNoCharger')}</p>}
      <div className="set-rows">
        <SettingAction label={t('settings.maintenanceMode')}>
          <Button size="sm" variant={maintenanceMode ? 'danger' : 'default'} busy={busy === '/maintenance-mode'}
            disabled={locked} onClick={() => void toggleMaintenanceMode()}>
            {sendingLabel('/maintenance-mode', maintenanceMode
              ? t('settings.disableMaintenanceMode')
              : t('settings.enableMaintenanceMode'))}
          </Button>
        </SettingAction>
        <SettingAction label={t('console.open')}>
          <Button size="sm" icon="terminal" aria-haspopup="dialog" onClick={() => setConsoleOpen(true)}>
            {t('console.openButton')}
          </Button>
        </SettingAction>
        <SettingAction label={t('settings.updateFirmware')}>
          <ConfirmButton size="sm" label={t('settings.updateFirmware')} disabled={locked}
            onConfirm={() => post('/update-firmware')} />
        </SettingAction>
        <SettingAction label={t('settings.clearCache')}>
          <Button size="sm" busy={busy === '/clear-cache'} disabled={locked} onClick={() => void post('/clear-cache')}>
            {sendingLabel('/clear-cache', t('settings.clearCache'))}
          </Button>
        </SettingAction>
        <SettingAction label={t('settings.softReset')}>
          <ConfirmButton size="sm" label={t('settings.softReset')} disabled={locked}
            onConfirm={() => post('/reset', { type: 'Soft' })} />
        </SettingAction>
        <SettingAction label={t('settings.hardReset')}>
          <ConfirmButton size="sm" label={t('settings.hardReset')} disabled={locked}
            onConfirm={() => post('/reset', { type: 'Hard' })} />
        </SettingAction>
      </div>
      <MessageLine msg={msg} className="set-msg" />
      <OcppConsole open={consoleOpen && visible} onClose={closeConsole} timezone={timezone}
        chargePoints={chargePoints} defaultCpId={cpID || undefined} />
    </div>
  );
}

function RenaultTfaSection({ refreshKey, autoStart, onAutoStartConsumed, visible, timezone }: {
  refreshKey?: number;
  autoStart?: boolean;
  onAutoStartConsumed?: () => void;
  visible: boolean;
  timezone: string;
}) {
  const { t, locale } = useTranslation();
  const [status, setStatus] = useState<RenaultTfaStatus | null>(null);
  const [phase, setPhase] = useState<'idle' | 'sending' | 'codeSent' | 'verifying'>('idle');
  const [code, setCode] = useState('');
  const [msg, setMsg] = useState<Message | null>(null);
  const autoStartedRef = useRef(false);

  const loadStatus = useCallback(() => {
    apiFetch('/api/renault/tfa/status')
      .then((r) => (r.ok ? r.json() : null))
      .then((s: RenaultTfaStatus | null) => { if (s) setStatus(s); })
      .catch(() => {});
  }, []);

  useEffect(loadStatus, [refreshKey, loadStatus]);

  const sendCode = async () => {
    setPhase('sending');
    setMsg(null);
    try {
      const resp = await apiFetch('/api/renault/tfa/start', { method: 'POST' });
      if (!resp.ok) {
        const text = await resp.text().catch(() => '');
        setMsg({ kind: 'err', text: text.trim() || t('renault.tfaSendCode') });
        setPhase('idle');
        return;
      }
      const data = await resp.json();
      if (data.alreadyAuthenticated) {
        setMsg({ kind: 'ok', text: t('renault.tfaAlreadyAuthed') });
        setPhase('idle');
        loadStatus();
        return;
      }
      setPhase('codeSent');
      setMsg({ kind: 'ok', text: t('renault.tfaCodeSent', { email: data.obfuscatedEmail || '' }) });
    } catch (e) {
      setMsg({ kind: 'err', text: (e as Error).message });
      setPhase('idle');
    }
  };

  const verify = async () => {
    const trimmed = code.trim();
    if (!trimmed) return;
    setPhase('verifying');
    setMsg(null);
    try {
      const resp = await apiFetch('/api/renault/tfa/verify', jsonInit('POST', { code: trimmed }));
      if (!resp.ok) {
        const text = await resp.text().catch(() => '');
        setMsg({ kind: 'err', text: text.trim() || t('renault.tfaVerify') });
        setPhase('codeSent');
        return;
      }
      setMsg({ kind: 'ok', text: t('renault.tfaSuccess') });
      setCode('');
      setPhase('idle');
      loadStatus();
    } catch (e) {
      setMsg({ kind: 'err', text: (e as Error).message });
      setPhase('codeSent');
    }
  };

  // Arriving from the re-verification notice: once the vehicle pane is shown,
  // scroll to the controls and request the code once.
  const runAutoStart = useEffectEvent(() => {
    document.getElementById('renault-verification')?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    if (status == null) return; // wait until we know whether Renault is configured
    if (!autoStartedRef.current && status.configured) {
      autoStartedRef.current = true;
      void sendCode();
    }
    onAutoStartConsumed?.();
  });
  useEffect(() => {
    if (autoStart && visible) runAutoStart();
  }, [autoStart, visible, status]);

  const configured = status?.configured ?? false;
  const busy = phase === 'sending' || phase === 'verifying';
  const codeEntry = phase === 'codeSent' || phase === 'verifying';

  return (
    <div id="renault-verification" className="set-tfa">
      <h4 className="set-tfa__title">{t('renault.tfa')}</h4>
      {!configured ? (
        <p className="set-note">{t('renault.tfaNotConfigured')}</p>
      ) : (
        <div className="set-rows">
          <div className="set-action">
            <span className="set-action__label">
              {status?.required
                ? <StatusLabel tone="warning" size="sm">{t('renault.tfaRequired')}</StatusLabel>
                : <StatusLabel tone="success" size="sm">
                  {status?.completedAt
                    ? t('renault.tfaLastVerified', { date: fmtDayTime(status.completedAt, locale, timezone) })
                    : t('renault.tfaVerified')}
                </StatusLabel>}
            </span>
            <div className="set-action__control">
              <Button size="sm" busy={phase === 'sending'} disabled={busy} onClick={() => void sendCode()}>
                {phase === 'sending'
                  ? t('renault.tfaSending')
                  : codeEntry ? t('renault.tfaResend') : t('renault.tfaSendCode')}
              </Button>
            </div>
          </div>
          {codeEntry && (
            <form className="set-tfa__code" onSubmit={(e) => { e.preventDefault(); void verify(); }}>
              <input
                type="text"
                inputMode="numeric"
                autoComplete="one-time-code"
                maxLength={8}
                aria-label={t('renault.tfaCodePlaceholder')}
                placeholder={t('renault.tfaCodePlaceholder')}
                value={code}
                onChange={(e) => setCode(e.target.value)}
              />
              <Button type="submit" size="sm" variant="primary" busy={phase === 'verifying'} disabled={!code.trim()}>
                {phase === 'verifying' ? t('renault.tfaVerifying') : t('renault.tfaVerify')}
              </Button>
            </form>
          )}
        </div>
      )}
      <MessageLine msg={msg} className="set-msg" />
    </div>
  );
}
