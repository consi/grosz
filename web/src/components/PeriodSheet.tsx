import { useId, useState } from 'react';
import { useTranslation } from '../i18n';
import { Button, Sheet } from '../ui';
import type { ChargingWindow, MutationResult } from '../utils/schedule';
import { PeriodEditor } from './PeriodEditor';

export interface PeriodSheetProps {
  open: boolean;
  title: string;
  initial: ChargingWindow;
  timezone: string;
  onSave: (w: ChargingWindow) => Promise<MutationResult>;
  onClose: () => void;
}

// The period editor in a sheet; closes itself once the save succeeds.
export function PeriodSheet({ open, title, initial, timezone, onSave, onClose }: PeriodSheetProps) {
  const { t } = useTranslation();
  const formId = useId();
  const [saving, setSaving] = useState(false);
  const save = async (window: ChargingWindow) => {
    setSaving(true);
    try {
      const result = await onSave(window);
      if (result.ok) onClose();
      return result;
    } finally { setSaving(false); }
  };
  // Closing mid-save would hide a failure, so Esc and the close button wait for the result.
  const close = () => { if (!saving) onClose(); };
  return <Sheet open={open} onClose={close} title={title} size="auto" dismissible={!saving}
    footer={<>
      <Button onClick={onClose} disabled={saving}>{t('common.cancel')}</Button>
      <Button variant="primary" type="submit" form={formId} busy={saving}>{t('schedule.save')}</Button>
    </>}>
    <PeriodEditor key={`${initial.start}|${initial.end}`} initial={initial} timezone={timezone} onSave={save} formId={formId} />
  </Sheet>;
}
