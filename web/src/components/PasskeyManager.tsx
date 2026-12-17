import { memo, useCallback, useEffect, useMemo, useState } from 'react';
import { prepareCreationOptions, encodeRegistrationResponse } from '../utils/webauthn';
import { useTranslation } from '../i18n';
import { Button, ConfirmButton, Field } from '../ui';
import { apiFetch, jsonInit } from '../utils/api';

interface Credential {
  id: string;
  name: string;
  createdAt: string;
}

const isCancelled = (err: unknown) => err instanceof DOMException && (err.name === 'NotAllowedError' || err.name === 'AbortError');

export const PasskeyManager = memo(function PasskeyManager() {
  const { t, locale } = useTranslation();
  const [credentials, setCredentials] = useState<Credential[]>([]);
  const [showRegister, setShowRegister] = useState(false);
  const [newName, setNewName] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  const fetchCredentials = useCallback(() => {
    apiFetch('/api/webauthn/credentials')
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => { if (d) setCredentials(d.credentials || []); })
      .catch(() => {});
  }, []);

  useEffect(fetchCredentials, [fetchCredentials]);

  const handleRegister = async () => {
    if (!newName.trim() || loading) return;
    setLoading(true);
    setError('');
    try {
      const beginResp = await apiFetch('/api/webauthn/register/begin', { method: 'POST' });
      if (!beginResp.ok) throw new Error('begin');
      const beginData = await beginResp.json();

      const creationOptions = prepareCreationOptions(beginData.options);
      const credential = await navigator.credentials.create({ publicKey: creationOptions });
      if (!credential) throw new Error('no credential');

      const completeResp = await apiFetch('/api/webauthn/register/complete', jsonInit('POST', {
        challengeKey: beginData.challengeKey,
        name: newName.trim(),
        ...encodeRegistrationResponse(credential as PublicKeyCredential),
      }));
      if (!completeResp.ok) {
        // The server explains a refused registration in plain text.
        const text = await completeResp.text().catch(() => '');
        setError(text.trim() || t('passkey.failed'));
        return;
      }

      setNewName('');
      setShowRegister(false);
      fetchCredentials();
    } catch (err) {
      setError(isCancelled(err) ? t('passkey.cancelled') : t('passkey.failed'));
    } finally {
      setLoading(false);
    }
  };

  const handleDelete = async (id: string) => {
    setError('');
    try {
      const resp = await apiFetch(`/api/webauthn/credentials/${encodeURIComponent(id)}`, { method: 'DELETE' });
      if (!resp.ok) setError(t('passkey.failed'));
    } catch {
      setError(t('passkey.failed'));
    }
    fetchCredentials();
  };

  const dateFmt = useMemo(() => new Intl.DateTimeFormat(locale, { day: 'numeric', month: 'short', year: 'numeric' }), [locale]);
  const fmtDate = (iso: string) => {
    const d = new Date(iso);
    return Number.isNaN(d.getTime()) ? '' : dateFmt.format(d);
  };

  return (
    <div className="pk">
      {credentials.length > 0 && (
        <ul className="pk-list">
          {credentials.map((c) => (
            <li key={c.id} className="pk-row">
              <span className="pk-row__name">{c.name}</span>
              <span className="pk-row__date muted num">{fmtDate(c.createdAt)}</span>
              <ConfirmButton
                size="sm"
                variant="quiet"
                icon="trash"
                label={t('common.delete')}
                announce={t('passkey.deleteConfirm', { name: c.name })}
                onConfirm={() => handleDelete(c.id)}
              />
            </li>
          ))}
        </ul>
      )}

      <p className="pk-error" role="alert">{error}</p>

      {showRegister ? (
        <form className="pk-add" onSubmit={(e) => { e.preventDefault(); void handleRegister(); }}>
          <Field label={t('passkey.name')} layout="stack">
            {(a11y) => (
              <input
                {...a11y}
                type="text"
                value={newName}
                onChange={(e) => setNewName(e.target.value)}
                autoFocus
              />
            )}
          </Field>
          <div className="pk-add__actions">
            <Button type="submit" size="sm" variant="primary" busy={loading} disabled={!newName.trim()}>
              {loading ? t('passkey.registering') : t('passkey.register')}
            </Button>
            <Button size="sm" disabled={loading} onClick={() => { setShowRegister(false); setError(''); }}>
              {t('common.cancel')}
            </Button>
          </div>
        </form>
      ) : (
        <Button size="sm" icon="key" onClick={() => setShowRegister(true)}>{t('passkey.addPasskey')}</Button>
      )}

      <p className="pk-note">{t('passkey.hostNote', { hostname: window.location.hostname })}</p>
    </div>
  );
});
