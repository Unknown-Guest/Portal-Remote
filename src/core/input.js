// Turns what the other device sends into mouse and keyboard actions, and remembers what is held down so
// that nothing stays stuck when a connection drops.
const { KEYS } = require('./keys');

const BUTTONS = ['left', 'middle', 'right', 'back', 'forward'];
// The keys on a keyboard that play, pause and change the volume, as Windows numbers them.
const MEDIA = { play: 0xb3, next: 0xb0, previous: 0xb1, mute: 0xad, quieter: 0xae, louder: 0xaf };
const num = (n, min, max) => (Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : null);

class Input {
  // `backend` does the real work; `bounds` is the area of the screen being watched, in real pixels.
  constructor(backend, bounds = () => ({ x: 0, y: 0, width: 1, height: 1 })) {
    this.backend = backend;
    this.bounds = bounds;
    this.keys = new Set();
    this.buttons = new Set();
    this.rest = { x: 0, y: 0, wx: 0, wy: 0 };
  }
  // Small movements add up instead of being rounded away.
  whole(key, value) {
    this.rest[key] += value;
    const n = Math.trunc(this.rest[key]);
    this.rest[key] -= n;
    return n;
  }
  moveTo(x, y) {
    const fx = num(x, 0, 1), fy = num(y, 0, 1);
    if (fx === null || fy === null) return;
    const b = this.bounds();
    this.backend.move(Math.round(b.x + fx * (b.width - 1)), Math.round(b.y + fy * (b.height - 1)));
  }
  button(b, down) {
    const name = BUTTONS[b];
    if (!name || (!down && !this.buttons.has(name))) return;
    this.buttons[down ? 'add' : 'delete'](name);
    this.backend.button(name, down);
  }
  key(code, down) {
    if (!Object.hasOwn(KEYS, code) || (!down && !this.keys.has(code))) return;
    this.keys[down ? 'add' : 'delete'](code);
    this.backend.key(KEYS[code], down);
  }
  text(s) {
    if (typeof s !== 'string') return;
    for (const ch of s.slice(0, 500)) {
      if (ch === '\n') this.tap('Enter');
      else if (ch === '\t') this.tap('Tab');
      else if (ch >= ' ') this.backend.text(ch);
    }
  }
  tap(code) {
    this.backend.key(KEYS[code], true);
    this.backend.key(KEYS[code], false);
  }
  media(name) {
    if (!Object.hasOwn(MEDIA, name)) return;
    this.backend.virtualKey(MEDIA[name], true);
    this.backend.virtualKey(MEDIA[name], false);
  }
  release() {
    for (const name of this.buttons) this.backend.button(name, false);
    for (const code of this.keys) this.backend.key(KEYS[code], false);
    this.buttons.clear();
    this.keys.clear();
  }
  handle(m) {
    switch (m.t) {
      case 'mm': return this.moveTo(m.x, m.y);
      case 'mr': {
        const dx = num(m.dx, -4000, 4000), dy = num(m.dy, -4000, 4000);
        if (dx === null || dy === null) return undefined;
        const x = this.whole('x', dx), y = this.whole('y', dy);
        return x || y ? this.backend.moveBy(x, y) : undefined;
      }
      case 'md': case 'mu':
        if (m.x !== undefined) this.moveTo(m.x, m.y);
        return this.button(m.b, m.t === 'md');
      case 'wh': {
        // In wheel units: 120 is one notch. Positive y scrolls down, positive x scrolls right.
        const x = this.whole('wx', num(m.dx, -1200, 1200) || 0), y = this.whole('wy', num(m.dy, -1200, 1200) || 0);
        return x || y ? this.backend.wheel(x, y) : undefined;
      }
      case 'kd': return this.key(m.code, true);
      case 'ku': return this.key(m.code, false);
      case 'text': return this.text(m.s);
      case 'media': return this.media(m.key);
      case 'release': return this.release();
      default: return undefined;
    }
  }
}
module.exports = { Input, MEDIA };
