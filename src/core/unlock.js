// Talks to the lock screen add-on (unlock/), a separate Windows service the PC's owner installs. Without it,
// nothing here can see or touch the lock screen. The add-on decides what is allowed; this only passes things on.
const { execFile } = require('child_process');
const fs = require('fs');
const net = require('net');
const path = require('path');
const { EventEmitter } = require('events');
const { KEYS } = require('./keys');

const PIPE = '\\\\.\\pipe\\PortalRemoteUnlock';
const PROGRAM = path.join(process.env.ProgramFiles || 'C:\\Program Files', 'Portal Remote Unlock', 'PortalRemoteUnlock.exe');
const INPUT = new Set(['mm', 'mr', 'md', 'mu', 'wh', 'kd', 'ku', 'text', 'release']);

// The service takes its pipe's name when it starts and keeps it, so while it is running no other program
// can be listening under that name.
const running = () => new Promise((resolve) => {
  execFile(path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'sc.exe'), ['query', 'PortalRemoteUnlock'], { windowsHide: true },
    (err, out) => resolve(!err && /STATE\s*:\s*4\b/.test(out)));
});

// A message from the other device, in the add-on's words.
function translate(m) {
  if (!INPUT.has(m.t)) return [];
  if (m.t === 'kd' || m.t === 'ku') return Object.hasOwn(KEYS, m.code) ? [{ t: 'key', scan: KEYS[m.code], down: m.t === 'kd' }] : [];
  if (m.t === 'text') {
    if (typeof m.s !== 'string') return [];
    const out = [];
    for (const part of m.s.slice(0, 500).split(/(\n|\t)/)) {
      const code = part === '\n' ? 'Enter' : part === '\t' ? 'Tab' : null;
      if (code) out.push({ t: 'key', scan: KEYS[code], down: true }, { t: 'key', scan: KEYS[code], down: false });
      else if (part) out.push({ t: 'text', s: part });
    }
    return out;
  }
  const { t, x, y, dx, dy, b } = m;
  return [{ t, x, y, dx, dy, b }];
}

class Unlock extends EventEmitter {
  constructor({ connect = () => net.connect(PIPE), installed = () => fs.existsSync(PROGRAM), serving = running } = {}) {
    super();
    this.serving = serving;
    this.connect = connect;
    this.installed = installed;
    this.socket = null;
    this.again = 0;
  }
  start() {
    this.stop();
    if (!this.installed()) return;
    const socket = this.connect();
    this.socket = socket;
    let rest = '';
    socket.setEncoding('utf8');
    socket.on('connect', () => this.send({ t: 'status' }));
    socket.on('data', (text) => {
      rest += text;
      const lines = rest.split('\n');
      rest = lines.pop();
      if (rest.length > 8e6) rest = '';
      for (const line of lines) {
        let m = null;
        try { m = JSON.parse(line); } catch { continue; }
        if (this.socket === socket) this.emit('message', m);
      }
    });
    socket.on('error', () => {});
    socket.on('close', () => {
      if (this.socket !== socket) return;
      this.socket = null;
      this.emit('gone');
      this.again = setTimeout(() => this.start(), 5000);
    });
  }
  // Closing the connection also ends anything the add-on had allowed.
  stop() {
    clearTimeout(this.again);
    const { socket } = this;
    this.socket = null;
    socket?.destroy();
  }
  send(m) { if (this.socket?.writable) this.socket.write(`${JSON.stringify(m)}\n`); }
  async unlock(code, name) {
    const { socket } = this;
    if ((await this.serving()) && this.socket === socket) this.send({ t: 'unlock', code, name });
  }
  input(m) { for (const out of translate(m)) this.send(out); }
}

module.exports = { Unlock, translate, PROGRAM };
