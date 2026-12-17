import { useState, type FormEvent } from 'react';
import { prepareRequestOptions, encodeAuthenticationResponse } from '../utils/webauthn';
import { useTranslation } from '../i18n';
import { Button, Field } from '../ui';

interface Props {
  onLogin: () => void;
  passkeysAvailable?: boolean;
}

const isCancelled = (err: unknown) => err instanceof DOMException && (err.name === 'NotAllowedError' || err.name === 'AbortError');

// Sign-in talks to the server with plain fetch: a 401 here means a wrong
// password, not an expired session.
export function Login({ onLogin, passkeysAvailable }: Props) {
  const { t } = useTranslation();
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState<'password' | 'passkey' | null>(null);
  // Focusing the field on a phone would pop the keyboard over the screen.
  const [autoFocus] = useState(() => typeof window.matchMedia === 'function' && window.matchMedia('(pointer: fine)').matches);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setLoading('password');
    setError('');

    try {
      const resp = await fetch('/api/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username, password }),
      });

      if (resp.ok) {
        onLogin();
      } else {
        setError(t('login.errorInvalid'));
      }
    } catch {
      setError(t('login.errorConnection'));
    } finally {
      setLoading(null);
    }
  };

  const handlePasskeyLogin = async () => {
    setLoading('passkey');
    setError('');
    try {
      const beginResp = await fetch('/api/webauthn/login/begin', { method: 'POST' });
      if (!beginResp.ok) throw new Error('begin');
      const beginData = await beginResp.json();

      const requestOptions = prepareRequestOptions(beginData.options);
      const credential = await navigator.credentials.get({ publicKey: requestOptions });
      if (!credential) throw new Error('no credential');

      const completeResp = await fetch('/api/webauthn/login/complete', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          challengeKey: beginData.challengeKey,
          ...encodeAuthenticationResponse(credential as PublicKeyCredential),
        }),
      });

      if (completeResp.ok) {
        onLogin();
      } else {
        setError(t('login.passkeyFailed'));
      }
    } catch (err) {
      if (!isCancelled(err)) setError(t('login.passkeyFailed'));
    } finally {
      setLoading(null);
    }
  };

  return (
    <div className="login">
      <form className="signin" onSubmit={handleSubmit}>
        <div className="signin-head">
          <h1 className="signin-mark">grosz</h1>
          <p className="signin-sub">{t('login.subtitle')}</p>
        </div>

        <Field label={t('login.username')} layout="stack">
          {(a11y) => (
            <input
              {...a11y}
              type="text"
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              autoFocus={autoFocus}
              autoComplete="username"
              autoCapitalize="none"
              autoCorrect="off"
              spellCheck={false}
            />
          )}
        </Field>

        <Field label={t('login.password')} layout="stack">
          {(a11y) => (
            <input
              {...a11y}
              type="password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              autoComplete="current-password"
            />
          )}
        </Field>

        <p className="signin-error" role="alert">{error}</p>

        <Button type="submit" variant="primary" block busy={loading === 'password'} disabled={loading !== null}>
          {loading === 'password' ? t('login.signingIn') : t('login.signIn')}
        </Button>

        {passkeysAvailable && (
          <>
            <div className="signin-or"><span>{t('common.or')}</span></div>
            <Button icon="key" block busy={loading === 'passkey'} disabled={loading !== null} onClick={() => void handlePasskeyLogin()}>
              {t('login.signInPasskey')}
            </Button>
          </>
        )}
      </form>
    </div>
  );
}
