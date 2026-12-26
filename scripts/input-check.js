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

  // A real window: it is listed, can be brought forward, and closes when asked.
  const { spawn } = require('child_process');
  const { windows } = require('../src/core/windows');
  const open = windows();
  const form = spawn('powershell.exe', ['-NoProfile', '-STA', '-Command',
    "Add-Type -AssemblyName System.Windows.Forms; $f = New-Object Windows.Forms.Form; $f.Text = 'Portal Remote test window'; [void]$f.ShowDialog()"]);
  let found = null;
  for (let i = 0; i < 100 && !found; i++) { await sleep(200); found = open.list().find((w) => w.title === 'Portal Remote test window'); }
  assert.ok(found, 'the test window was not listed');
  assert.ok(/powershell\.exe$/i.test(found.path), `wrong program: ${found.path}`);
  assert.strictEqual(open.focus('1'), false);
  input.virtualKey(0x12, true);
  input.virtualKey(0x12, false);
  console.log(`bringing it forward: ${open.focus(found.id)}`);
  assert.ok(open.close(found.id), 'it could not be asked to close');
  await new Promise((resolve, reject) => { form.on('exit', resolve); setTimeout(() => reject(new Error('the window did not close')), 15000); });
  const { scan, places } = require('../src/core/apps');
  console.log(`windows work, ${scan(places()).length} programs found`);
})().catch((err) => { console.error(err.message); process.exit(1); });
