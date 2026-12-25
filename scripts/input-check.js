// Run on Windows by the build: does the real mouse and keyboard code move the pointer and press keys?
const assert = require('assert');
const koffi = require('koffi');
const { win32 } = require('../src/core/win32');
const { KEYS } = require('../src/core/keys');

const user32 = koffi.load('user32.dll');
const POINT = koffi.struct('POINT', { x: 'int32', y: 'int32' });
const GetCursorPos = user32.func('bool __stdcall GetCursorPos(_Out_ POINT *point)');
const GetAsyncKeyState = user32.func('int16 __stdcall GetAsyncKeyState(int key)');
const SetProcessDPIAware = user32.func('bool __stdcall SetProcessDPIAware()');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const down = (vk) => (GetAsyncKeyState(vk) & 0x8000) !== 0;
const cursor = () => { const p = {}; GetCursorPos(p); return p; };

(async () => {
  SetProcessDPIAware();
  const input = win32();
  for (const [x, y] of [[300, 200], [10, 10], [640, 480]]) {
    input.move(x, y);
    await sleep(150);
    const p = cursor();
    assert.ok(Math.abs(p.x - x) <= 1 && Math.abs(p.y - y) <= 1, `moved to ${p.x},${p.y}, wanted ${x},${y}`);
  }
  const start = cursor();
  input.moveBy(20, 0);
  await sleep(150);
  assert.ok(cursor().x > start.x, 'relative movement did nothing');
  input.key(KEYS.ShiftLeft, true);
  await sleep(150);
  assert.ok(down(0x10), 'Shift did not go down');
  input.key(KEYS.ShiftLeft, false);
  await sleep(150);
  assert.ok(!down(0x10), 'Shift stayed down');
  input.virtualKey(0xaf, true);
  await sleep(150);
  assert.ok(down(0xaf), 'the volume key did not go down');
  input.virtualKey(0xaf, false);
  input.button('middle', true);
  await sleep(150);
  assert.ok(down(0x04), 'middle button did not go down');
  input.button('middle', false);
  input.wheel(0, 120);
  input.text('a');
  console.log('Windows input works');
})().catch((err) => { console.error(err.message); process.exit(1); });
