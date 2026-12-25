// Who is allowed in. A new device needs the password, a code from the authenticator app and a yes at the PC,
// once. After that it is remembered and needs the password.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { promisify } = require('util');
const { EventEmitter } = require('events');
const totp = require('./totp');

const scrypt = promisify(crypto.scrypt);
const STRONG = 12;
const SESSION = 12 * 3600000;
const WAIT = 120000;
const LINK = 60000;
const random = (bytes = 32) => crypto.randomBytes(bytes).toString('hex');
const sha = (text) => crypto.createHash('sha256').update(text).digest('hex');
const hashOf = async (password, salt) => (await scrypt(password, salt, 64, { N: 32768, maxmem: 96 * 1024 * 1024 })).toString('hex');
const same = (a, b) => a.length === b.length && crypto.timingSafeEqual(Buffer.from(a), Buffer.from(b));

class Auth extends EventEmitter {
  // `vault` encrypts the authenticator secret with the Windows account, where the PC can do that.
  constructor(dataDir, { vault = { seal: (s) => s, open: (s) => s }, isHome = () => true, now = Date.now } = {}) {
    super();
    this.file = path.join(dataDir, 'auth.json');
    this.vault = vault;
    this.isHome = isHome;
    this.now = now;
    this.data = { devices: [], signins: [] };
    try { this.data = { ...this.data, ...JSON.parse(fs.readFileSync(this.file, 'utf8')) }; } catch (err) { if (err.code !== 'ENOENT') throw new Error('The sign-in file is damaged: ' + this.file); }
    this.sessions = new Map(); // hash of token -> { device, until }
    this.pending = new Map(); // hash of secret -> request
    this.links = new Map(); // hash of one-time token -> { device, until }
    this.fails = new Map();
    this.outsideFails = [];
    this.newSecret = null;
  }
  save() {
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    fs.writeFileSync(this.file + '.tmp', JSON.stringify(this.data, null, 1), { mode: 0o600 });
    fs.renameSync(this.file + '.tmp', this.file);
  }
  isSetUp() { return !!(this.data.hash && this.data.totp); }

  // --- only ever called from the PC itself ---
  async setPassword(password) {
    if (typeof password !== 'string' || password.length < STRONG) throw new Error(`Use at least ${STRONG} characters`);
    if (password.length > 200) throw new Error('Password is too long');
    const salt = random(16);
    this.data.hash = await hashOf(password, salt);
    this.data.salt = salt;
    this.save();
    this.endAllSessions();
  }
  // A new authenticator secret only replaces the old one once a code from it has been typed in.
  startAuthenticator(account = 'PC') {
    this.newSecret = totp.newSecret();
    return { secret: this.newSecret, uri: totp.uri(this.newSecret, account) };
  }
  confirmAuthenticator(code) {
    const step = this.newSecret && totp.verify(this.newSecret, code, { time: this.now() });
    if (!step) throw new Error('Wrong code');
    this.data.totp = this.vault.seal(this.newSecret);
    this.data.step = step;
    this.newSecret = null;
    this.save();
  }
  devices() {
    return this.data.devices.map(({ id, name, added, seen, ip }) => ({ id, name, added, seen, ip }));
  }
  removeDevice(id) {
    this.data.devices = this.data.devices.filter((d) => d.id !== id);
    this.save();
    for (const [key, s] of this.sessions) if (s.device === id) this.sessions.delete(key);
    for (const [key, l] of this.links) if (l.device === id) this.links.delete(key);
    this.emit('revoked', id);
  }
  endSession(token) { this.sessions.delete(sha(token || '')); }
  endAllSessions() {
    this.sessions.clear();
    this.links.clear();
    this.pending.clear();
    this.emit('pending');
    this.emit('revoked', null);
  }
  answer(id, allow) {
    this.sweep();
    for (const p of this.pending.values()) {
      if (p.id !== id || p.status !== 'waiting') continue;
      p.status = allow ? 'approved' : 'denied';
      this.note(p.ip, p.name, allow ? 'approved' : 'denied');
      this.emit('pending');
      return true;
    }
    return false;
  }
  waiting() {
    this.sweep();
    return [...this.pending.values()].filter((p) => p.status === 'waiting').map(({ id, name, ip, number }) => ({ id, name, ip, number }));
  }

  // --- called for people on other devices ---
  deviceFor(token) {
    if (!token) return null;
    const hash = sha(token);
    return this.data.devices.find((d) => d.tokens.includes(hash)) || null;
  }
  sessionFor(token) {
    const s = token && this.sessions.get(sha(token));
    if (!s || s.until < this.now()) return null;
    const device = this.data.devices.find((d) => d.id === s.device);
    return device ? { id: device.id, name: device.name } : null;
  }
  note(ip, name, result) {
    this.data.signins.unshift({ time: this.now(), ip, name, result });
    this.data.signins.length = Math.min(this.data.signins.length, 30);
    try { this.save(); } catch { /* the log is not worth failing a sign-in for */ }
    this.emit('log');
  }
  newSession(device, ip) {
    const token = random();
    for (const [key, s] of this.sessions) if (s.until < this.now()) this.sessions.delete(key);
    this.sessions.set(sha(token), { device: device.id, until: this.now() + SESSION });
    device.seen = this.now();
    device.ip = ip;
    this.note(ip, device.name, 'signed in');
    return token;
  }
  sweep() {
    for (const [key, p] of this.pending) if (p.until < this.now()) { this.pending.delete(key); }
    for (const [key, l] of this.links) if (l.until < this.now()) this.links.delete(key);
  }
  // Five wrong tries lock that address out, for longer each time. Many from outside pause sign-ins from
  // outside for devices that are not remembered, so a stranger cannot lock the owner's own devices out.
  async login({ ip, password, code, name, deviceToken }) {
    const now = this.now(), home = this.isHome(ip);
    const device = this.deviceFor(deviceToken);
    const counted = !home && !device;
    this.outsideFails = this.outsideFails.filter((t) => now - t < 900000);
    const f = this.fails.get(ip) || { n: 0, locks: 0, until: 0 };
    if (!this.isSetUp() || now < f.until || (counted && this.outsideFails.length >= 30)) return { locked: true };
    // Counted before anything is checked, so many tries at once cannot get past the limit.
    f.n++;
    if (f.n >= 5) { f.until = now + Math.min(3600000, 60000 * 2 ** f.locks); f.locks++; f.n = 0; }
    if (this.fails.size > 1000) this.fails.clear();
    this.fails.set(ip, f);
    if (counted) this.outsideFails.push(now);

    const passwordOk = same(await hashOf(String(password || '').slice(0, 200), this.data.salt), this.data.hash);
    let step = null;
    if (!device && passwordOk) step = totp.verify(this.vault.open(this.data.totp), code || '', { time: now, after: this.data.step });
    const label = String(name || '').replace(/[^\p{L}\p{N} ._()-]/gu, '').trim().slice(0, 40) || 'Device';
    if (!passwordOk || (!device && !step)) {
      this.note(ip, device ? device.name : label, 'wrong');
      return { wrong: true };
    }
    this.fails.delete(ip);
    if (counted) this.outsideFails.pop();
    if (device) return { session: this.newSession(device, ip) };

    this.data.step = step; // a code works once
    this.save();
    this.sweep();
    if (this.waiting().length >= 3) return { locked: true };
    const secret = random();
    const request = { id: random(8), name: label, ip, number: String(crypto.randomInt(10000)).padStart(4, '0'), until: now + WAIT, status: 'waiting' };
    this.pending.set(sha(secret), request);
    this.emit('pending', request);
    return { pending: secret, number: request.number };
  }
  // The waiting device asks how its request went.
  check(secret) {
    this.sweep();
    const key = sha(secret || '');
    const p = this.pending.get(key);
    if (!p) return { status: 'expired' };
    if (p.status === 'waiting') return { status: 'waiting' };
    this.pending.delete(key);
    if (p.status !== 'approved') return { status: 'denied' };
    const deviceToken = random();
    const device = { id: random(8), name: p.name, ip: p.ip, added: this.now(), seen: this.now(), tokens: [sha(deviceToken)] };
    this.data.devices.push(device);
    return { status: 'approved', deviceToken, session: this.newSession(device, p.ip) };
  }
  // A browser keeps what it remembers per address. A signed-in device can carry itself over to the address
  // used away from home, with a token that works once, for a minute.
  makeLink(sessionToken) {
    const session = this.sessionFor(sessionToken);
    if (!session) return null;
    this.sweep();
    const token = random();
    this.links.set(sha(token), { device: session.id, until: this.now() + LINK });
    return token;
  }
  useLink(token) {
    this.sweep();
    const key = sha(token || '');
    const link = this.links.get(key);
    this.links.delete(key);
    const device = link && this.data.devices.find((d) => d.id === link.device);
    if (!device) return null;
    const deviceToken = random();
    device.tokens = [...device.tokens, sha(deviceToken)].slice(-4);
    this.save();
    return deviceToken;
  }
}
module.exports = { Auth, STRONG };
