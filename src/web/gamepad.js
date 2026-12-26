// A controller plugged into the other device, turned into the mouse and keyboard the PC already accepts.
// Nothing is installed on the PC, so games see keys and a mouse rather than a controller.
const BUTTONS = ['a', 'b', 'x', 'y', 'lb', 'rb', 'lt', 'rt', 'back', 'start', 'ls', 'rs', 'up', 'down', 'left', 'right'];
const click = (b) => ({ mouse: b });
const MAPS = {
  desktop: {
    a: click(0), b: click(2), x: 'Enter', y: 'Escape', lb: 'AltLeft', rb: 'Tab', lt: click(2), rt: click(0),
    back: 'Escape', start: 'MetaLeft', ls: click(1), up: 'ArrowUp', down: 'ArrowDown', left: 'ArrowLeft', right: 'ArrowRight',
  },
  game: {
    a: 'Space', b: 'ControlLeft', x: 'KeyR', y: 'KeyE', lb: 'KeyQ', rb: 'KeyF', lt: click(2), rt: click(0),
    back: 'Tab', start: 'Escape', ls: 'ShiftLeft', rs: 'KeyV', up: 'Digit1', right: 'Digit2', down: 'Digit3', left: 'Digit4',
  },
};
// Small movements of a resting stick are nothing; past that, gentle near the middle and quick at the edge.
function stick(x, y) {
  const length = Math.hypot(x, y);
  if (length < 0.18) return [0, 0];
  const reach = Math.min(1, (length - 0.18) / 0.8) ** 2;
  return [(x / length) * reach, (y / length) * reach];
}

// Turns one reading of the controller into messages. keep holds what is down between readings.
function readPad(pad, mode, keep, seconds) {
  const out = [];
  const map = MAPS[mode];
  const down = new Set(BUTTONS.filter((_, i) => pad.buttons[i] && (pad.buttons[i].pressed || pad.buttons[i].value > 0.4)).map((name) => map[name]).filter(Boolean).map((to) => JSON.stringify(to)));
  const [lx, ly] = stick(pad.axes[0] || 0, pad.axes[1] || 0);
  const [rx, ry] = stick(pad.axes[2] || 0, pad.axes[3] || 0);
  if (mode === 'game') {
    for (const [held, code] of [[ly < -0.1, 'KeyW'], [ly > 0.1, 'KeyS'], [lx < -0.1, 'KeyA'], [lx > 0.1, 'KeyD']]) if (held) down.add(JSON.stringify(code));
  }
  const message = (to, pressed) => (to.mouse === undefined ? { t: pressed ? 'kd' : 'ku', code: to } : { t: pressed ? 'md' : 'mu', b: to.mouse });
  for (const id of down) if (!keep.down.has(id)) out.push(message(JSON.parse(id), true));
  for (const id of keep.down) if (!down.has(id)) out.push(message(JSON.parse(id), false));
  keep.down = down;
  const [px, py] = mode === 'game' ? [rx, ry] : [lx, ly];
  // Parts of a step are carried over, so slow movements are not lost.
  keep.x += px * 1400 * seconds;
  keep.y += py * 1400 * seconds;
  const dx = Math.trunc(keep.x), dy = Math.trunc(keep.y);
  if (dx || dy) out.push({ t: 'mr', dx, dy });
  keep.x -= dx;
  keep.y -= dy;
  if (mode === 'desktop' && (rx || ry)) out.push({ t: 'wh', dx: rx * 1600 * seconds, dy: ry * 1600 * seconds });
  return out;
}

// Reads the controller while the screen is being controlled.
function gamepad({ send, active, mode, found, read = () => navigator.getGamepads?.() || [] }) {
  const keep = { down: new Set(), x: 0, y: 0 };
  let last = 0, seen = false;
  function release() {
    for (const m of readPad({ buttons: [], axes: [] }, mode(), keep, 0)) send(m);
  }
  setInterval(() => {
    const pad = [...read()].find((p) => p?.connected && p.mapping === 'standard');
    if (!!pad !== seen) { seen = !!pad; found(seen); }
    const now = performance.now();
    const seconds = Math.min(0.05, (now - last) / 1000);
    last = now;
    if (!pad || !active()) { if (keep.down.size) release(); return; }
    for (const m of readPad(pad, mode(), keep, seconds)) send(m);
  }, 8);
  return { release };
}
if (typeof module !== 'undefined') module.exports = { readPad, stick };
