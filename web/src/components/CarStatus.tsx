import { memo, useEffect, useRef, useState } from 'react';
import { useTranslation } from '../i18n';
import { IconButton, Panel, Stat, StatGroup, StatusLabel, type Tone } from '../ui';
import { CameraPreview } from './CameraPreview';

const SOC_MIN = 30;
const SOC_MAX = 100;
const SOC_STEP = 5;
const SOC_DEBOUNCE_MS = 2500;
const SOC_DEFAULT = 80;

interface Props {
  soc: number;
  minSoc: number;
  safeSoc: number;
  socTarget: number;
  batteryAutonomy: number;
  chargingStatus: number;
  plugStatus: number;
  chargingRemainingTime: number;
  batteryTimestamp?: string;
  vehicleModel?: string;
  vehiclePicture?: string;
  mileage?: number;
  // A camera stream is configured: show it live inside the card.
  cameraEnabled?: boolean;
  onSocTargetChange: (target: number) => Promise<boolean>;
}

// clampLimit normalises the car's reported/fallback target into the editable
// range. An unknown/0 value defaults to a sensible 80%; out-of-range values are
// pinned to [SOC_MIN, SOC_MAX].
function clampLimit(v: number): number {
  const n = Math.round(v);
  if (!n || n <= 0) return SOC_DEFAULT;
  return Math.min(SOC_MAX, Math.max(SOC_MIN, n));
}

function socTone(soc: number, minSoc: number, safeSoc: number): Tone {
  if (minSoc > 0 && soc < minSoc) return 'danger';
  if (safeSoc > 0 && soc >= safeSoc) return 'success';
  return 'warning';
}

function near(a: number, b: number): boolean {
  return Math.abs(a - b) < 0.01;
}

const pct = (v: number) => `${Math.min(100, Math.max(0, v))}%`;

export const CarStatus = memo(function CarStatus({ soc, minSoc, safeSoc, socTarget, batteryAutonomy, chargingStatus, plugStatus, chargingRemainingTime, vehicleModel, vehiclePicture, mileage, cameraEnabled, onSocTargetChange }: Props) {
  const { t, locale } = useTranslation();
  // Remember which picture failed, so a new picture URL gets its own chance.
  const [failedPicture, setFailedPicture] = useState<string | null>(null);
  const hasData = soc > 0 || batteryAutonomy > 0;
  const showImage = hasData && !!vehiclePicture && failedPicture !== vehiclePicture;
  const isCharging = near(chargingStatus, 1.0);

  const charging = ((): { label: string; tone: Tone } => {
    if (isCharging) return { label: t('car.chargingStatusCharging'), tone: 'success' };
    if (near(chargingStatus, 0.2)) return { label: t('car.chargingStatusComplete'), tone: 'success' };
    if (near(chargingStatus, 0.1)) return { label: t('car.chargingStatusScheduled'), tone: 'neutral' };
    if (near(chargingStatus, 0.3)) return { label: t('car.chargingStatusWaiting'), tone: 'warning' };
    if (near(chargingStatus, -1.0)) return { label: t('car.chargingStatusError'), tone: 'danger' };
    if (near(chargingStatus, -1.1)) return { label: t('car.chargingStatusUnavailable'), tone: 'neutral' };
    return { label: t('car.chargingStatusNotCharging'), tone: 'neutral' };
  })();

  const plug = ((): { label: string; tone: Tone } => {
    if (plugStatus === 1) return { label: t('car.plugStatusPluggedIn'), tone: 'success' };
    if (plugStatus === -1) return { label: t('car.plugStatusError'), tone: 'danger' };
    return { label: t('car.plugStatusUnplugged'), tone: 'neutral' };
  })();

  const remaining = (() => {
    if (chargingRemainingTime <= 0) return '';
    const h = Math.floor(chargingRemainingTime / 60);
    const m = chargingRemainingTime % 60;
    if (h === 0) return t('car.remainingMin', { m });
    return m > 0 ? t('car.remainingHourMin', { h, m }) : t('car.remainingHour', { h });
  })();

  const socText = soc.toFixed(0);
  const title = (
    <span className="veh-title">
      {showImage && (
        <img className="veh-thumb" src={vehiclePicture} alt="" onError={() => setFailedPicture(vehiclePicture ?? null)} />
      )}
      <span className="veh-title__text">{(hasData && vehicleModel) || t('car.heading')}</span>
    </span>
  );
  const aside = hasData
    ? <span className="veh-soc">{socText}<span className="veh-soc__unit">%</span></span>
    : undefined;

  return (
    <Panel className="veh-panel" title={title} aside={aside}>
      {hasData && (
        <div className="veh-gauge">
          <div
            className="veh-meter"
            role="meter"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={Math.round(soc)}
            aria-valuetext={`${socText}%`}
            aria-label="SoC"
          >
            <div className={`veh-meter__fill tone-${socTone(soc, minSoc, safeSoc)}`} style={{ width: pct(soc) }} />
            {minSoc > 0 && <span className="veh-meter__tick veh-meter__tick--min" style={{ left: pct(minSoc) }} />}
            {safeSoc > 0 && <span className="veh-meter__tick veh-meter__tick--safe" style={{ left: pct(safeSoc) }} />}
          </div>
          {(minSoc > 0 || safeSoc > 0) && (
            <ul className="veh-legend">
              {minSoc > 0 && (
                <li className="veh-legend__item">
                  <span className="veh-legend__swatch veh-legend__swatch--min" aria-hidden="true" />
                  {t('car.minSoc', { value: minSoc })}
                </li>
              )}
              {safeSoc > 0 && (
                <li className="veh-legend__item">
                  <span className="veh-legend__swatch veh-legend__swatch--safe" aria-hidden="true" />
                  {t('car.safeSoc', { value: safeSoc })}
                </li>
              )}
            </ul>
          )}
        </div>
      )}

      <div className="veh-body">
        <div className="veh-info">
          {hasData ? (
            <StatGroup className="veh-stats">
              <Stat label={t('car.range')} value={batteryAutonomy} unit="km" />
              {mileage != null && mileage > 0 && (
                <Stat label={t('car.mileage')} value={Math.round(mileage).toLocaleString(locale)} unit="km" />
              )}
              <Stat label={t('car.charging')} value={<StatusLabel tone={charging.tone} size="sm">{charging.label}</StatusLabel>} />
              <Stat label={t('car.plug')} value={<StatusLabel tone={plug.tone} size="sm">{plug.label}</StatusLabel>} />
              {isCharging && remaining && <Stat label={t('car.remaining')} value={remaining} />}
            </StatGroup>
          ) : (
            <p className="veh-empty">{t('car.noData')}</p>
          )}

          {hasData && <SocLimitControl socTarget={socTarget} onChange={onSocTargetChange} />}
        </div>
        {cameraEnabled && <CameraPreview />}
      </div>
    </Panel>
  );
});

// SocLimitControl is the +/- charge-limit stepper of the Car panel. It edits
// locally for instant feedback and debounces the write to the car (via
// onChange) so rapid taps coalesce into a single API call.
function SocLimitControl({ socTarget, onChange }: { socTarget: number; onChange: (target: number) => Promise<boolean> }) {
  const { t } = useTranslation();
  const [text, setText] = useState<string>(() => String(clampLimit(socTarget)));
  const [saveState, setSaveState] = useState<'idle' | 'saving' | 'saved' | 'error'>('idle');
  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const hintRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const dirtyRef = useRef(false); // user is mid-edit; don't clobber with prop syncs
  const lastSentRef = useRef<number>(clampLimit(socTarget));

  // Reflect the live car value when it changes, but only while the user isn't
  // actively editing, so a background status refresh can't yank the input.
  useEffect(() => {
    if (!dirtyRef.current) {
      const next = clampLimit(socTarget);
      setText(String(next));
      lastSentRef.current = next;
    }
  }, [socTarget]);

  // Clear timers on unmount.
  useEffect(() => () => {
    if (debounceRef.current) clearTimeout(debounceRef.current);
    if (hintRef.current) clearTimeout(hintRef.current);
  }, []);

  const scheduleSave = (clamped: number) => {
    if (debounceRef.current) clearTimeout(debounceRef.current);
    if (hintRef.current) clearTimeout(hintRef.current);
    dirtyRef.current = true;
    setSaveState('idle');
    debounceRef.current = setTimeout(() => {
      if (clamped === lastSentRef.current) {
        dirtyRef.current = false;
        return;
      }
      lastSentRef.current = clamped;
      setSaveState('saving');
      onChange(clamped).then((ok) => {
        setSaveState(ok ? 'saved' : 'error');
        dirtyRef.current = !ok; // keep the user's value visible if it failed
        hintRef.current = setTimeout(() => setSaveState('idle'), ok ? 2000 : 8000);
      });
    }, SOC_DEBOUNCE_MS);
  };

  const step = (delta: number) => {
    const base = parseInt(text, 10);
    const current = isNaN(base) ? lastSentRef.current : base;
    const next = Math.min(SOC_MAX, Math.max(SOC_MIN, current + delta));
    setText(String(next));
    scheduleSave(next);
  };

  const onInput = (raw: string) => {
    setText(raw);
    const n = parseInt(raw, 10);
    if (!isNaN(n) && n >= SOC_MIN && n <= SOC_MAX) scheduleSave(n);
  };

  const onBlur = () => {
    const n = parseInt(text, 10);
    const clamped = isNaN(n) ? lastSentRef.current : Math.min(SOC_MAX, Math.max(SOC_MIN, n));
    setText(String(clamped));
    scheduleSave(clamped);
  };

  const hint = (() => {
    if (saveState === 'saving') return t('car.chargeLimitSaving');
    if (saveState === 'saved') return t('car.chargeLimitSaved');
    if (saveState === 'error') return t('car.chargeLimitError');
    return '';
  })();
  const value = parseInt(text, 10);

  return (
    <div className="veh-limit">
      <span className="veh-limit__label">{t('car.chargeLimit')}</span>
      <div className="veh-limit__stepper">
        <IconButton
          icon="minus"
          variant="default"
          label={`-${SOC_STEP}%`}
          onClick={() => step(-SOC_STEP)}
          disabled={value <= SOC_MIN}
        />
        <span className="veh-limit__value">
          <input
            className="veh-limit__input"
            type="number"
            inputMode="numeric"
            aria-label={t('car.chargeLimit')}
            value={text}
            min={SOC_MIN}
            max={SOC_MAX}
            step={SOC_STEP}
            onChange={(e) => onInput(e.target.value)}
            onBlur={onBlur}
          />
          <span className="veh-limit__unit" aria-hidden="true">%</span>
        </span>
        <IconButton
          icon="plus"
          variant="default"
          label={`+${SOC_STEP}%`}
          onClick={() => step(SOC_STEP)}
          disabled={value >= SOC_MAX}
        />
      </div>
      <p className={saveState === 'error' ? 'veh-limit__hint is-error' : 'veh-limit__hint'} role="status">{hint}</p>
    </div>
  );
}
