import { memo, useMemo } from 'react';
import { buildStatusView } from '../utils/statusView';
import { makeWhen } from '../utils/time';
import { useTranslation } from '../i18n';
import { ChargerStatus } from './ChargerStatus';
import { CarStatus } from './CarStatus';
import { GridStatus } from './GridStatus';
import { PriceChart, type ChartMarker } from './PriceChart';
import { ScheduleForm } from './ScheduleForm';
import type { HourlyEnergy, MeterLive, PlannedWindow, Rate, StatusResponse } from '../types';
import type { DeleteOverride, MutationResult, SaveOverride } from '../utils/schedule';

export interface DashboardProps {
  status: StatusResponse;
  locale: string;
  now: number;
  modeError: string | null; // raw server reason; formatted here, inside the provider
  statusLoaded: boolean;
  chargerName: string;
  rates: Rate[];
  consumption: HourlyEnergy[];
  meterLive: MeterLive | null;
  chartMarkers: ChartMarker[];
  planHistory: PlannedWindow[];
  timezone: string;
  scheduleRefreshing: boolean;
  onModeChange: (mode: 'off' | 'schedule' | 'force') => void;
  onSocTargetChange: (target: number) => Promise<boolean>;
  onScheduleApply: () => Promise<MutationResult>;
  onScheduleCancel: () => Promise<MutationResult>;
  onCreateOverride: SaveOverride;
  onDeleteOverride: DeleteOverride;
  onTripStart: (target: number, readyBy: string) => Promise<MutationResult>;
  onTripCancel: () => Promise<MutationResult>;
}

const NO_OVERRIDES: never[] = [];
const FORMATTERS = (locale: string, tz: string) => ({ when: makeWhen(locale, tz, Date.now()) });

// The dashboard: status over schedule, prices wide, car and grid below.
// Order here is the desktop reading order; the grid places panels per width.
export const Dashboard = memo(function Dashboard(props: DashboardProps) {
  const { status } = props;
  const { t } = useTranslation();
  const overrides = status.overrides ?? NO_OVERRIDES;
  const chargerView = useMemo(
    () => buildStatusView(status, t, FORMATTERS(props.locale, props.timezone), props.now, { chargerName: props.chargerName }),
    [status, t, props.locale, props.timezone, props.now, props.chargerName],
  );
  return (
    <div className="board">
      <div className="board__status">
        <ChargerStatus view={chargerView} onModeChange={props.onModeChange} modeError={props.modeError ? t('mode.error', { error: props.modeError }) : null} />
      </div>
      <div className="board__schedule">
        <ScheduleForm
          schedule={status.schedule}
          refreshing={props.scheduleRefreshing}
          overrides={overrides}
          plan={{
            mode: status.planMode, soc: status.soc, safeSoc: status.safeSoc, minSoc: status.minSoc,
            normalTarget: status.normalTarget, socTarget: status.socTarget,
            tripReadyBy: status.tripReadyBy, departureTime: status.departureTime,
            tripActive: status.tripActive, fillActive: status.fillActive,
          }}
          skipReason={status.skipReason}
          skipReasonKey={status.skipReasonKey}
          skipReasonParams={status.skipReasonParams}
          onApply={props.onScheduleApply}
          onCancel={props.onScheduleCancel}
          onCreateOverride={props.onCreateOverride}
          onDeleteOverride={props.onDeleteOverride}
          onTripStart={props.onTripStart}
          onTripCancel={props.onTripCancel}
          timezone={props.timezone}
        />
      </div>
      <div className="board__prices">
        <PriceChart
          rates={props.rates}
          schedule={status.schedule}
          consumption={props.consumption}
          markers={props.chartMarkers}
          history={props.planHistory}
          timezone={props.timezone}
          overrides={overrides}
          onCreateOverride={props.onCreateOverride}
          onDeleteOverride={props.onDeleteOverride}
        />
      </div>
      <div className="board__car">
        <CarStatus
          soc={status.soc}
          minSoc={status.minSoc}
          safeSoc={status.safeSoc}
          socTarget={status.socTarget}
          batteryAutonomy={status.batteryAutonomy}
          chargingStatus={status.chargingStatus}
          plugStatus={status.plugStatus}
          chargingRemainingTime={status.chargingRemainingTime}
          batteryTimestamp={status.batteryTimestamp}
          vehicleModel={status.vehicleModel}
          vehiclePicture={status.vehiclePicture}
          mileage={status.mileage}
          cameraEnabled={status.cameraEnabled}
          onSocTargetChange={props.onSocTargetChange}
        />
      </div>
      <div className="board__grid">
        <GridStatus data={props.meterLive} />
      </div>
    </div>
  );
});
