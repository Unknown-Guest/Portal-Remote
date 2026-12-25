const test = require('node:test');
const assert = require('assert');
const { EventEmitter } = require('events');
const { updater } = require('../src/core/updater');

test('reports what an update is doing and stops checking once one is ready', async () => {
  const auto = Object.assign(new EventEmitter(), { checks: 0, checkForUpdates: async () => { auto.checks++; } });
  let told = '';
  const u = updater({ app: { getVersion: () => '0.3.1' }, autoUpdater: auto, onReady: (v) => { told = v; } });
  assert.strictEqual(auto.autoInstallOnAppQuit, true);
  await u.check();
  auto.emit('update-available', { version: '0.3.2' });
  assert.strictEqual(u.get().status, 'Downloading 0.3.2');
  auto.emit('update-downloaded', { version: '0.3.2' });
  assert.deepStrictEqual(u.get(), { version: '0.3.1', status: '0.3.2 ready', ready: '0.3.2' });
  assert.strictEqual(told, '0.3.2');
  await u.check();
  assert.strictEqual(auto.checks, 1);
});

test('a copy that is not installed does not check', async () => {
  const u = updater({ app: { getVersion: () => '0.3.0' }, autoUpdater: null });
  await u.check();
  assert.strictEqual(u.get().status, '');
});
