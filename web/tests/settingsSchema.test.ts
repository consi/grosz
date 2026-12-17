import { test } from 'node:test';
import assert from 'node:assert/strict';
import { dirtyPanes, findPane, isTranslationKey, PANES, paneKeys } from '../src/components/settings/schema.ts';

const ALL_KEYS = [
  'display.language', 'display.timezone',
  'auth.username', 'auth.password', 'auth.session_lifetime_days',
  'ocpp.auth_key',
  'zappi.charge_box_id', 'zappi.charger_name', 'zappi.qr_url', 'charger.max_power', 'charger.min_power',
  'charger.phases', 'zappi.id_tag', 'zappi.meter_interval', 'charger.status_check_minutes',
  'tariff.pstryk_token',
  'abrp.token',
  'meter.url', 'meter.interval',
  'vehicle.renault_user', 'vehicle.renault_password', 'vehicle.vin', 'vehicle.poll_interval', 'vehicle.require_plug_check',
  'camera.rtsp_url', 'camera.rtsp_username', 'camera.rtsp_password',
  'scheduler.enabled', 'scheduler.target_soc', 'scheduler.departure_time', 'scheduler.safe_soc', 'scheduler.min_soc',
  'scheduler.max_price', 'scheduler.cheap_fill_price', 'scheduler.cheap_fill_soc', 'scheduler.battery_capacity',
  'scheduler.eager_session',
  'log.level',
];

test('the original 38 keys are all there', () => {
  assert.equal(ALL_KEYS.length, 38);
  const keys = PANES.flatMap(paneKeys);
  assert.deepEqual([...keys].sort(), [...ALL_KEYS].sort());
});

test('every setting key appears in exactly one pane', () => {
  for (const key of ALL_KEYS) {
    const owners = PANES.filter((p) => paneKeys(p).includes(key));
    assert.equal(owners.length, 1, key);
    assert.equal(paneKeys(owners[0]).filter((k) => k === key).length, 1, key);
  }
});

test('pane ids are unique and in the agreed order', () => {
  const ids = PANES.map((p) => p.id);
  assert.equal(new Set(ids).size, ids.length);
  assert.deepEqual(ids, ['planning', 'charger', 'vehicle', 'tariff', 'camera', 'display', 'users']);
});

test('maintenance sits with the charger, passkeys with the users', () => {
  assert.equal(findPane('charger')?.extra, 'maintenance');
  assert.equal(findPane('users')?.extra, 'passkeys');
  assert.equal(findPane('nope'), undefined);
  assert.equal(findPane(null), undefined);
});

test('dirty panes follow the unsaved keys', () => {
  assert.deepEqual([...dirtyPanes([])], []);
  assert.deepEqual([...dirtyPanes(['abrp.token', 'log.level'])].sort(), ['display', 'vehicle']);
});

test('only keys of the English dictionary count as translation keys', () => {
  assert.equal(isTranslationKey('settings.saveFailed'), true);
  assert.equal(isTranslationKey('settings.cameraUrlInvalid'), true);
  assert.equal(isTranslationKey('settings.nope'), false);
  assert.equal(isTranslationKey('toString'), false);
  assert.equal(isTranslationKey(undefined), false);
});
