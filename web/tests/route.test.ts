import { test } from 'node:test';
import assert from 'node:assert/strict';
import { formatRoute, parseRoute, sameRoute } from '../src/utils/route.ts';

test('known routes round-trip', () => {
  for (const hash of ['#dashboard', '#reporting', '#logs/system', '#logs/ocpp', '#settings', '#settings/vehicle']) {
    assert.equal(formatRoute(parseRoute(hash)), hash);
  }
});

test('links from before the logs shared a page still work', () => {
  assert.deepEqual(parseRoute('#log'), { page: 'logs', log: 'ocpp' });
  assert.deepEqual(parseRoute('#syslog'), { page: 'logs', log: 'system' });
  assert.deepEqual(parseRoute('#logs'), { page: 'logs', log: 'system' });
});

test('anything unknown is the dashboard', () => {
  assert.deepEqual(parseRoute(''), { page: 'dashboard' });
  assert.deepEqual(parseRoute('#nope/x'), { page: 'dashboard' });
});

test('sameRoute compares canonical forms', () => {
  assert.ok(sameRoute(parseRoute('#log'), parseRoute('#logs/ocpp')));
  assert.ok(!sameRoute(parseRoute('#settings'), parseRoute('#settings/camera')));
});
