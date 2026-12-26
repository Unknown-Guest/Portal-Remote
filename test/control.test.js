const test = require('node:test');
const assert = require('assert');
const { Input } = require('../src/core/input');
const { publicCandidate } = require('../src/core/host');
const upnp = require('../src/core/upnp');
const makeApi = require('../src/api');

const recorder = () => {
  const log = [];
  const rec = (name) => (...args) => log.push([name, ...args]);
  return { log, backend: { move: rec('move'), moveBy: rec('moveBy'), button: rec('button'), wheel: rec('wheel'), key: rec('key'), text: rec('text') } };
};

test('positions land on the watched screen, never outside it', () => {
  const { log, backend } = recorder();
  const input = new Input(backend, () => ({ x: 1920, y: 0, width: 1001, height: 501 }));
  input.handle({ t: 'mm', x: 0.5, y: 1 });
  input.handle({ t: 'mm', x: -3, y: 9 });
  input.handle({ t: 'mm', x: 'a', y: null });
  assert.deepStrictEqual(log, [['move', 2420, 500], ['move', 1920, 500]]);
});

test('held keys and buttons are let go, and unknown ones ignored', () => {
  const { log, backend } = recorder();
  const input = new Input(backend);
  input.handle({ t: 'kd', code: 'ShiftLeft' });
  input.handle({ t: 'kd', code: '__proto__' });
  input.handle({ t: 'md', b: 0 });
  input.handle({ t: 'md', b: 9 });
  input.handle({ t: 'mu', b: 2 });
  input.release();
  assert.deepStrictEqual(log, [['key', 0x2a, true], ['button', 'left', true], ['button', 'left', false], ['key', 0x2a, false]]);
});

test('small movements add up, and text becomes typing', () => {
  const { log, backend } = recorder();
  const input = new Input(backend);
  for (let i = 0; i < 4; i++) input.handle({ t: 'mr', dx: 0.3, dy: 0 });
  input.handle({ t: 'text', s: 'a\n\u0007' });
  assert.deepStrictEqual(log, [['moveBy', 1, 0], ['text', 'a'], ['key', 0x1c, true], ['key', 0x1c, false]]);
});

test('the public address is offered only for this PC\u2019s own network candidate', () => {
  const c = 'candidate:1 1 udp 2122260223 192.168.1.10 8444 typ host generation 0';
  assert.strictEqual(publicCandidate(c, '192.168.1.10', '203.0.113.7'), 'candidate:19 1 udp 2122259223 203.0.113.7 8444 typ host generation 0');
  assert.strictEqual(publicCandidate(c, '192.168.1.99', '203.0.113.7'), null);
  assert.strictEqual(publicCandidate('', '192.168.1.10', '203.0.113.7'), null);
});

test('while a device is connected the PC window can only look and disconnect', async () => {
  let dropped = 0;
  const host = { server: { live: {} }, disconnect: () => dropped++, state: () => ({}), auth: { answer: () => true, removeDevice() {} }, emit() {}, set() {} };
  const api = makeApi({ host, updates: { get: () => ({}) }, startup: { get: () => false, set() {} } });
  for (const name of ['password', 'answer', 'removeDevice', 'settings', 'authenticatorStart', 'startup']) await assert.rejects(api(name, []), /Disconnect first/);
  await api('disconnect');
  assert.strictEqual(dropped, 1);
  await assert.rejects(api('constructor'), /Unknown/);
});

test('a router that refuses one port gets the others closed again', async () => {
  const http = require('http');
  const calls = [];
  const router = http.createServer((req, res) => {
    if (req.method === 'GET') return res.end('<service><serviceType>urn:x:service:WANIPConnection:1</serviceType><controlURL>/c</controlURL></service>');
    const action = req.headers.soapaction.split('#')[1].replace('"', '');
    calls.push(action);
    res.writeHead(action === 'AddPortMapping' && calls.length === 2 ? 500 : 200).end('');
  });
  await new Promise((r) => router.listen(0, '127.0.0.1', r));
  await assert.rejects(upnp.open([{ port: 8443, protocol: 'TCP' }, { port: 8444, protocol: 'UDP' }], '192.168.1.10', async () => `http://127.0.0.1:${router.address().port}/`), /refused/);
  router.close();
  assert.deepStrictEqual(calls, ['AddPortMapping', 'AddPortMapping', 'DeletePortMapping']);
});

test('picture settings from the other device stay within limits', () => {
  const { clean, restarts } = require('../src/core/quality');
  assert.deepStrictEqual(clean({ preset: '__proto__', height: 9, fps: 500, mbps: 1e9 }), { preset: 'sharp', height: 0, fps: 60, mbps: 80, sound: true, speakers: true, sharpen: true });
  assert.strictEqual(clean(null).mbps, 20);
  assert.strictEqual(restarts(clean({ preset: 'balanced' }), clean({ preset: 'smooth' })), false);
  assert.strictEqual(restarts(clean({ preset: 'sharp' }), clean({ preset: 'smooth' })), true);
});

test('a certificate is replaced while there are days left on it', () => {
  const { due } = require('../src/core/trusted');
  assert.ok(due(null) && due({ until: Date.now() + 86400000 }));
  assert.ok(!due({ until: Date.now() + 5 * 86400000 }));
});

test('still parts of the screen are sent once, and taken back when they change', () => {
  const { Tiles, mark } = require('../src/capture/still');
  const tiles = new Tiles(300, 200); // 3 by 2
  const marks = [1, 2, 3, 4, 5, 6];
  assert.deepStrictEqual(tiles.update(marks, 0), []);
  assert.deepStrictEqual(tiles.ready(100), []);
  assert.deepStrictEqual(tiles.ready(400), [[0, 0, 300, 128], [0, 128, 300, 72]]);
  assert.deepStrictEqual(tiles.ready(900), []);
  marks[4] = 9;
  assert.deepStrictEqual(tiles.update(marks, 1000), [[128, 128, 128, 72]]);
  assert.deepStrictEqual(tiles.ready(1400), [[128, 128, 128, 72]]);
  // A single changed byte changes the mark, and only of its own tile.
  const bytes = new Uint8Array(256 * 128);
  const read = () => [0, 128].map((x) => mark(new Uint32Array(bytes.buffer), bytes, [[1, 1]], [{ offset: 0, stride: 256 }], x, 0, 256, 128));
  const before = read();
  bytes[127 * 256 + 200] = 1;
  const after = read();
  assert.ok(before[0] === after[0] && before[1] !== after[1]);
});

test('exact pictures leave room for the pointer', () => {
  const { clearOf } = require('../src/core/sharp');
  assert.ok(!clearOf([0, 0, 128, 128], { x: 60, y: 60 }));
  assert.ok(clearOf([512, 0, 128, 128], { x: 60, y: 60 }));
  assert.ok(clearOf([0, 0, 128, 128], null));
});

test('a controller becomes keys and a mouse, and lets go of them', () => {
  const { readPad } = require('../src/web/gamepad');
  const pad = (pressed, axes = [0, 0, 0, 0]) => ({ buttons: Array.from({ length: 16 }, (_, i) => ({ pressed: pressed.includes(i), value: 0 })), axes });
  const keep = { down: new Set(), x: 0, y: 0 };
  assert.deepStrictEqual(readPad(pad([0]), 'desktop', keep, 0.01), [{ t: 'md', b: 0 }]);
  assert.deepStrictEqual(readPad(pad([0]), 'desktop', keep, 0.01), []);
  assert.deepStrictEqual(readPad(pad([], [1, 0, 0, 0]), 'desktop', keep, 0.01), [{ t: 'mu', b: 0 }, { t: 'mr', dx: 14, dy: 0 }]);
  assert.deepStrictEqual(readPad(pad([], [0, -1, 0, 0]), 'game', keep, 0.01), [{ t: 'kd', code: 'KeyW' }]);
  assert.deepStrictEqual(readPad(pad([], [0.1, 0.1, 0, 0]), 'game', keep, 0.01), [{ t: 'ku', code: 'KeyW' }]);
});

test('parts that could not be sent are asked for again', () => {
  const { Tiles } = require('../src/capture/still');
  const tiles = new Tiles(300, 200);
  tiles.update([1, 2, 3, 4, 5, 6], 0);
  const rects = tiles.ready(400);
  tiles.later(rects, 500);
  assert.deepStrictEqual(tiles.ready(600), []);
  assert.deepStrictEqual(tiles.ready(900), rects);
});

test('exact pictures go a few at a time, and ones that moved on the way are taken back', () => {
  const { Tiles } = require('../src/capture/still');
  const tiles = new Tiles(384, 128);
  tiles.update([1, 2, 3], 0);
  const first = tiles.ready(400, 2);
  assert.deepStrictEqual(first, [[0, 0, 256, 128]]);
  assert.deepStrictEqual(tiles.changed(first), []);
  tiles.update([1, 9, 3], 450);
  assert.deepStrictEqual(tiles.changed(first), [[128, 0, 128, 128]]);
  assert.deepStrictEqual(tiles.ready(460, 2), [[256, 0, 128, 128]]);
});
