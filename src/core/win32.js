// Real mouse and keyboard input on Windows, through SendInput in user32.dll.
const koffi = require('koffi');

const MOUSE = { move: 0x0001, left: [0x0002, 0x0004, 0], right: [0x0008, 0x0010, 0], middle: [0x0020, 0x0040, 0], back: [0x0080, 0x0100, 1], forward: [0x0080, 0x0100, 2], wheel: 0x0800, hwheel: 0x1000, virtualDesk: 0x4000, absolute: 0x8000 };
const KEY = { extended: 0x1, up: 0x2, unicode: 0x4, scancode: 0x8 };

function win32() {
  const user32 = koffi.load('user32.dll');
  const MOUSEINPUT = koffi.struct('MOUSEINPUT', { dx: 'int32', dy: 'int32', mouseData: 'uint32', dwFlags: 'uint32', time: 'uint32', dwExtraInfo: 'uintptr_t' });
  const KEYBDINPUT = koffi.struct('KEYBDINPUT', { wVk: 'uint16', wScan: 'uint16', dwFlags: 'uint32', time: 'uint32', dwExtraInfo: 'uintptr_t' });
  const INPUTUNION = koffi.union('INPUTUNION', { mi: MOUSEINPUT, ki: KEYBDINPUT });
  const INPUT = koffi.struct('INPUT', { type: 'uint32', u: INPUTUNION });
  const SendInput = user32.func('uint32 __stdcall SendInput(uint32 count, INPUT *inputs, int size)');
  const GetSystemMetrics = user32.func('int __stdcall GetSystemMetrics(int index)');
  const size = koffi.sizeof(INPUT);

  const mouse = (dwFlags, { dx = 0, dy = 0, data = 0 } = {}) => SendInput(1, [{ type: 0, u: { mi: { dx, dy, mouseData: data >>> 0, dwFlags, time: 0, dwExtraInfo: 0 } } }], size);
  const keyboard = (wScan, dwFlags) => SendInput(1, [{ type: 1, u: { ki: { wVk: 0, wScan, dwFlags, time: 0, dwExtraInfo: 0 } } }], size);

  return {
    // x and y are real pixels on the Windows desktop, which spans every monitor.
    move(x, y) {
      const left = GetSystemMetrics(76), top = GetSystemMetrics(77), width = GetSystemMetrics(78), height = GetSystemMetrics(79);
      const scale = (v, from, span) => Math.round(((v - from) * 65535) / Math.max(1, span - 1));
      return mouse(MOUSE.move | MOUSE.absolute | MOUSE.virtualDesk, { dx: scale(x, left, width), dy: scale(y, top, height) });
    },
    moveBy: (dx, dy) => mouse(MOUSE.move, { dx, dy }),
    button: (name, down) => mouse(MOUSE[name][down ? 0 : 1], { data: MOUSE[name][2] }),
    wheel(x, y) {
      if (y) mouse(MOUSE.wheel, { data: -y });
      if (x) mouse(MOUSE.hwheel, { data: x });
    },
    key: (scan, down) => keyboard(scan & 0xff, KEY.scancode | (scan > 0xff ? KEY.extended : 0) | (down ? 0 : KEY.up)),
    virtualKey: (vk, down) => SendInput(1, [{ type: 1, u: { ki: { wVk: vk, wScan: 0, dwFlags: KEY.extended | (down ? 0 : KEY.up), time: 0, dwExtraInfo: 0 } } }], size),
    text(ch) {
      for (let i = 0; i < ch.length; i++) {
        keyboard(ch.charCodeAt(i), KEY.unicode);
        keyboard(ch.charCodeAt(i), KEY.unicode | KEY.up);
      }
    },
  };
}
module.exports = { win32 };
