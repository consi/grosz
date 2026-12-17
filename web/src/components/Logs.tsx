import { memo, useCallback, useState } from 'react';
import { OcppConsole } from './OcppConsole';
import { OcppLog } from './OcppLog';
import { SystemLog } from './SystemLog';
import { useTranslation } from '../i18n';
import { PageHeader, Segmented } from '../ui';
import type { ChargePointInfo } from '../types';
import type { LogKind } from '../utils/route';

export const Logs = memo(function Logs({ kind, onKindChange, refreshKey, timezone, chargePoints }: {
  kind: LogKind;
  onKindChange: (kind: LogKind) => void;
  refreshKey?: number;
  timezone: string;
  chargePoints: ChargePointInfo[];
}) {
  const { t } = useTranslation();
  const [consoleOpen, setConsoleOpen] = useState(false);
  const openConsole = useCallback(() => setConsoleOpen(true), []);
  const closeConsole = useCallback(() => setConsoleOpen(false), []);
  return (
    <>
      <PageHeader title={t('nav.logs')}>
        <Segmented
          label={t('nav.logs')}
          value={kind}
          onChange={onKindChange}
          options={[{ value: 'system', label: t('nav.systemLog') }, { value: 'ocpp', label: t('nav.ocppLog') }]}
        />
      </PageHeader>
      {kind === 'ocpp'
        ? <OcppLog refreshKey={refreshKey} timezone={timezone} onOpenConsole={openConsole} />
        : <SystemLog refreshKey={refreshKey} timezone={timezone} />}
      {kind === 'ocpp' && (
        <OcppConsole open={consoleOpen} onClose={closeConsole} timezone={timezone}
          chargePoints={chargePoints} defaultCpId={chargePoints[0]?.id} />
      )}
    </>
  );
});
