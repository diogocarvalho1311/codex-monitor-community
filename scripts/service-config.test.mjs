import assert from 'node:assert/strict';
import test from 'node:test';
import { startupConfiguration } from './service-config.mjs';

test('Windows startup quotes spaces, escapes percent expansion and disables delayed expansion', () => {
  const value = startupConfiguration(
    'win32',
    'C:\\Program Files\\nodejs\\node.exe',
    'C:\\synthetic 100% & tool!',
  );
  assert(value.includes('DisableDelayedExpansion'));
  assert(value.includes('"C:\\Program Files\\nodejs\\node.exe"'));
  assert(
    value.includes('"C:\\synthetic 100%% & tool!\\scripts\\supervise.mjs"'),
  );
  assert.throws(() => startupConfiguration('win32', 'bad"path', 'synthetic'));
  assert.throws(() => startupConfiguration('win32', 'node.exe', 'bad\npath'));
});

test('macOS startup XML escapes configured paths and keeps conservative lifecycle settings', () => {
  const value = startupConfiguration(
    'darwin',
    '/synthetic/node&tool',
    '/synthetic/<project>/',
  );
  assert(value.includes('/synthetic/node&amp;tool'));
  assert(
    value.includes('/synthetic/&lt;project&gt;/apps/server/dist/index.js'),
  );
  assert(value.includes('<key>KeepAlive</key><true/>'));
  assert(value.includes('<key>ThrottleInterval</key><integer>30</integer>'));
  assert(!value.includes('Background'));
  assert.throws(() => startupConfiguration('other', 'node', 'synthetic'));
});
