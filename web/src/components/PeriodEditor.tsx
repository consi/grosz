import { useState } from 'react';
import { useTranslation } from '../i18n';
import { Field } from '../ui';
import { fromZonedInput, toZonedInput, type ChargingWindow, type MutationResult } from '../utils/schedule';

export interface PeriodEditorProps {
  initial: ChargingWindow;
  timezone: string;
  onSave: (window: ChargingWindow) => Promise<MutationResult>;
  formId: string;
}

// Form body only: the caller renders the Save / Cancel buttons (Save is a
// submit button bound to `formId`).
export function PeriodEditor({ initial, timezone, onSave, formId }: PeriodEditorProps) {
  const { t } = useTranslation();
  const [start, setStart] = useState(() => toZonedInput(initial.start, timezone));
  const [end, setEnd] = useState(() => toZonedInput(initial.end, timezone));
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const submit = async () => {
    if (saving) return;
    setError('');
    let window: ChargingWindow;
    try {
      window = { start: fromZonedInput(start, timezone, initial.start), end: fromZonedInput(end, timezone, initial.end) };
      if (Date.parse(window.end) <= Date.parse(window.start) || Date.parse(window.end) <= Date.now()) throw new Error();
    } catch { setError(t('schedule.invalidRange')); return; }
    setSaving(true);
    try {
      const result = await onSave(window);
      if (!result.ok) setError(result.error || t('schedule.overrideError'));
    } catch { setError(t('schedule.overrideError')); }
    finally { setSaving(false); }
  };
  return <form id={formId} className="sched-form" noValidate
    onSubmit={(e) => { e.preventDefault(); void submit(); }}>
    <Field label={`${t('schedule.start')} (${timezone})`} layout="stack">
      {(a11y) => <input {...a11y} type="datetime-local" step={60} value={start} data-autofocus
        onChange={(e) => setStart(e.target.value)} disabled={saving} required />}
    </Field>
    <Field label={`${t('schedule.end')} (${timezone})`} layout="stack">
      {(a11y) => <input {...a11y} type="datetime-local" step={60} value={end}
        onChange={(e) => setEnd(e.target.value)} disabled={saving} required />}
    </Field>
    <p className="sched-form__help">{t('schedule.maxPower')} {t('schedule.debounce')}</p>
    <p className="sched-form__error" role="alert">{error}</p>
  </form>;
}
