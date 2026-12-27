// Everything that runs on the PC while it can be reached: the address, the router, the screen capture, the
// mouse, the keyboard and the clipboard.
const fs = require('fs');
const os = require('os');
const path = require('path');
const dgram = require('dgram');
const { EventEmitter } = require('events');
const { Auth } = require('./auth');
const { Server, isHome } = require('./server');
const { Input } = require('./input');
const upnp = require('./upnp');
const { certificate } = require('./certificate');
const trusted = require('./trusted');
const system = require('./system');
const { Files } = require('./files');
const { clean, restarts } = require('./quality');
const { cut } = require('./sharp');

const SRC = path.join(__dirname, '..');
const MEDIA_PORTS = 8; // UDP ports above the web port, for the picture

// The address of the network card that leads to the internet. Nothing is sent to find it.
function lanAddress() {
  return new Promise((resolve) => {
    const fallback = () => Object.values(os.networkInterfaces()).flat().find((a) => a && a.family === 'IPv4' && !a.internal)?.address || '127.0.0.1';
    const sock = dgram.createSocket('udp4');
    const done = (ip) => { try { sock.close(); } catch { /* closed */ } resolve(ip || fallback()); };
    sock.on('error', () => done());
    sock.connect(53, '1.1.1.1', (err) => done(err ? null : sock.address().address));
  });
}

// A copy of a home-network candidate that points at the router's public address instead.
function publicCandidate(candidate, lanIp, publicIp) {
  const p = String(candidate).split(' ');
  if (p.length < 8 || p[2].toLowerCase() !== 'udp' || p[7] !== 'host' || p[4] !== lanIp) return null;
  p[0] += '9';
  p[3] = String(Math.max(1, Number(p[3]) - 1000));
  p[4] = publicIp;
  return p.join(' ');
}

const { version } = require('../../package.json');

class Host extends EventEmitter {
  constructor({ electron, dataDir, backend, filesDir, router = upnp, authority = trusted, power = system.power, apps = null, lookup = upnp.publicAddress }) {
    super();
    this.electron = electron;
    this.dataDir = dataDir;
    this.router = router;
    this.power = power;
    this.apps = apps;
    this.lookup = lookup;
    this.files = new Files(filesDir || path.join(electron.app.getPath('downloads'), 'Portal Remote'));
    this.watching = false; // whether the other device is looking at the screen, or only at its home page
    this.clickedAt = 0; // when the other device last pressed a mouse button
    this.sentHome = null;
    this.previewing = false;
    this.authority = authority;
    this.file = path.join(dataDir, 'settings.json');
    this.cfg = { enabled: true, outside: false, trusted: false, port: 8443 };
    try { this.cfg = { ...this.cfg, ...JSON.parse(fs.readFileSync(this.file, 'utf8')) }; } catch { /* first run */ }
    const { safeStorage } = electron;
    const sealed = () => safeStorage.isEncryptionAvailable();
    this.auth = new Auth(dataDir, {
      isHome,
      vault: {
        seal: (s) => (sealed() ? 'enc:' + safeStorage.encryptString(s).toString('base64') : s),
        open: (s) => (s.startsWith('enc:') ? safeStorage.decryptString(Buffer.from(s.slice(4), 'base64')) : s),
      },
    });
    this.server = new Server(this.auth, { outside: () => this.cfg.outside, publicOrigin: () => this.publicUrl(), files: this.files });
    this.input = new Input(backend, () => this.screenBounds());
    this.lanIp = '127.0.0.1';
    this.mapping = null;
    this.error = this.routerError = this.fingerprint = '';
    this.monitor = 0;
    this.quality = clean();
    this.generation = 0;
    this.capture = this.blocker = this.publicTls = this.localTls = null;
    this.trustedError = this.soundError = '';
    this.issuing = false;
    this.failedAt = 0;
    this.wireUp();
  }

  wireUp() {
    this.auth.on('pending', (request) => this.emit('pending', request));
    this.auth.on('log', () => this.emit('change'));
    this.server.on('connected', (live) => {
      this.input.release();
      this.watching = false;
      this.stopCapture();
      this.quality = clean();
      this.monitor = this.primaryIndex();
      this.stayAwake();
      this.emit('connected', live);
      this.emit('change');
    });
    this.server.on('disconnected', () => {
      this.input.release();
      if (this.server.live) return;
      this.watching = false;
      this.stopCapture();
      this.stayAwake();
      this.emit('disconnected');
      this.emit('change');
    });
    this.server.on('message', (m) => this.fromViewer(m));
    this.server.on('received', (name) => {
      this.emit('received', name);
      this.sendFiles();
    });
    this.electron.ipcMain.on('capture', (e, m) => {
      if (e.sender === this.capture?.webContents && m.n === this.generation) this.fromCapture(m);
    });
  }

  // --- screens ---
  displays() { return this.electron.screen.getAllDisplays(); }
  primaryIndex() {
    const id = this.electron.screen.getPrimaryDisplay().id;
    return Math.max(0, this.displays().findIndex((d) => d.id === id));
  }
  screenBounds() {
    const d = this.displays()[this.monitor] || this.electron.screen.getPrimaryDisplay();
    const { screen } = this.electron;
    return process.platform === 'win32' ? screen.dipToScreenRect(null, d.bounds) : d.bounds;
  }
  sendMonitors() {
    this.server.send({ t: 'monitors', current: this.monitor, list: this.displays().map((d, i) => `${i + 1} \u00b7 ${Math.round(d.size.width * d.scaleFactor)}\u00d7${Math.round(d.size.height * d.scaleFactor)}`) });
  }

  // --- the other device ---
  fromViewer(m) {
    if (m.t === 'ready') {
      this.quality = clean(m.quality);
      this.watching = true;
      this.stayAwake();
      this.sendMonitors();
      return this.startCapture();
    }
    if (m.t === 'ping') return this.server.send({ t: 'pong', version, at: Number(m.at) || 0 });
    if (m.t === 'stop') {
      this.watching = false;
      this.input.release();
      this.stopCapture();
      return this.stayAwake();
    }
    if (m.t === 'info') return this.server.send({ t: 'info', ...system.info(this.files.dir) });
    if (m.t === 'preview') return this.preview();
    if (m.t === 'files') return this.sendFiles();
    if (m.t === 'power') return this.doPower(m.action);
    if (m.t === 'apps') return this.sendApps(true);
    if (m.t === 'app') return this.doApp(m.act, String(m.id));
    if (m.t === 'clip-set') {
      if (typeof m.s !== 'string') return undefined;
      return this.clipboard(m.s.slice(0, 100000));
    }
    if (m.t === 'clip-get') return this.clipboard();
    if (m.t === 'monitor') {
      if (!Number.isInteger(m.i) || !this.displays()[m.i] || m.i === this.monitor) return undefined;
      this.input.release();
      this.monitor = m.i;
      this.sendMonitors();
      return this.watching ? this.startCapture() : this.preview();
    }
    if (m.t === 'quality') {
      const before = this.quality;
      this.quality = clean(m.quality);
      // Some changes need the capture started again; the rest apply to the running one.
      if (!this.watching) return undefined;
      return restarts(before, this.quality) ? this.startCapture() : this.toCapture({ t: 'quality', quality: this.quality });
    }
    if (m.t === 'answer' || m.t === 'ice') {
      if (m.n !== this.generation) return undefined;
      return this.toCapture(m.t === 'answer' ? { t: 'answer', sdp: String(m.sdp) } : { t: 'ice', candidate: m.candidate });
    }
    if (m.t === 'sharp-ok') return this.toCapture({ t: 'still-ok' });
    this.typedAt = Date.now();
    if (m.t === 'md' && this.watching) this.clickedAt = Date.now();
    return this.input.handle(m);
  }

  // The Disconnect button on the PC. Pressed by somebody at the PC, it ends the connection and the sign-in.
  // Pressed with the other device's own mouse, it only takes that device back to its home page, still signed in.
  // A second press always ends it, so a device that keeps clicking cannot hold on to the PC.
  disconnect() {
    const { live } = this.server;
    if (!live) return;
    const own = this.watching && Date.now() - this.clickedAt < 1500;
    const again = this.sentHome?.token === live.token && Date.now() - this.sentHome.at < 60000;
    if (!own || again) { this.server.disconnect(); return; }
    this.sentHome = { token: live.token, at: Date.now() };
    this.watching = false;
    this.input.release();
    this.stopCapture();
    this.stayAwake();
    this.server.send({ t: 'home' });
  }
  // What is open, and on asking, everything that can be started.
  async sendApps(all) {
    if (!this.apps) return;
    const { live } = this.server;
    try {
      const out = { t: 'apps', running: await this.apps.running() };
      if (all) out.installed = await this.apps.startable();
      if (this.server.live === live) this.server.send(out);
    } catch { /* the list cannot be read right now */ }
  }
  async doApp(act, id) {
    if (!this.apps || !['start', 'focus', 'close'].includes(act)) return;
    if (act === 'focus') {
      // Windows lets the program that last sent a key bring a window forward.
      this.input.backend.virtualKey(0x12, true);
      this.input.backend.virtualKey(0x12, false);
    }
    if (!(await this.apps[act](id))) this.server.send({ t: 'app-failed' });
    setTimeout(() => this.sendApps(false), act === 'start' ? 2500 : 600);
  }
  sendFiles() { this.server.send({ t: 'files', list: this.files.list() }); }
  // One still picture of the screen, for the home page.
  async preview() {
    if (this.previewing) return;
    this.previewing = true;
    const { live } = this.server;
    try {
      const sources = await this.electron.desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: 960, height: 600 } });
      const display = this.displays()[this.monitor];
      const source = sources.find((s) => s.display_id === String(display?.id)) || sources[this.monitor] || sources[0];
      this.sendMonitors();
      if (source && this.server.live === live) this.server.send({ t: 'preview', data: source.thumbnail.toJPEG(70).toString('base64') });
    } catch { /* the screen cannot be pictured right now */ }
    this.previewing = false;
  }
  async doPower(action) {
    this.input.release();
    if (!(await this.power(action))) this.server.send({ t: 'power-failed' });
  }

  // Puts text on the PC's clipboard, or sends back what is on it.
  async clipboard(text) {
    const { live } = this.server;
    try {
      let reply = { t: 'clip-done' };
      if (text === undefined) reply = { t: 'clip', s: String(await this.electron.clipboard.readText()).slice(0, 100000) };
      else await this.electron.clipboard.writeText(text);
      // Only the device that asked gets the answer.
      if (this.server.live === live) this.server.send(reply);
    } catch { /* another program is holding the clipboard */ }
  }

  // --- screen capture, in a window nobody sees ---
  async createCapture() {
    const { BrowserWindow, session, desktopCapturer } = this.electron;
    const ses = session.fromPartition('capture');
    // The PC's sound can only be captured this way on Windows.
    const audio = this.quality.sound && process.platform === 'win32' ? (this.quality.speakers ? 'loopback' : 'loopbackWithMute') : null;
    ses.setDisplayMediaRequestHandler(async (_request, callback) => {
      try {
        const sources = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: 0, height: 0 } });
        const display = this.displays()[this.monitor];
        const video = sources.find((s) => s.display_id === String(display?.id)) || sources[this.monitor] || sources[0];
        callback(video ? { video, ...(audio && { audio }) } : {});
      } catch { callback({}); }
    });
    const win = new BrowserWindow({ show: false, webPreferences: { session: ses, preload: path.join(SRC, 'capture', 'preload.js'), contextIsolation: true, sandbox: true, backgroundThrottling: false } });
    win.webContents.setWebRTCUDPPortRange({ min: this.cfg.port + 1, max: this.cfg.port + MEDIA_PORTS });
    await win.loadFile(path.join(SRC, 'capture', 'capture.html'));
    win.webContents.on('render-process-gone', () => { if (this.capture === win) { this.capture = null; this.server.disconnect(); } });
    return win;
  }
  // The capture is told to let go of the screen and sound before its window goes, so that nothing it changed,
  // such as muting the PC's speakers, is left behind.
  endCapture() {
    const win = this.capture;
    this.capture = null;
    if (!win) return this.ending;
    const done = Promise.race([win.webContents.executeJavaScript('finish()').catch(() => {}), new Promise((resolve) => setTimeout(resolve, 500))]);
    this.ending = done.then(() => win.destroy()).catch(() => {});
    return this.ending;
  }
  // While somebody is watching, this app goes ahead of ordinary programs, or a busy game can starve the picture.
  hurry(yes) {
    if (process.platform !== 'win32') return;
    const level = yes ? os.constants.priority.PRIORITY_ABOVE_NORMAL : os.constants.priority.PRIORITY_NORMAL;
    for (const { pid } of this.electron.app.getAppMetrics()) {
      try { os.setPriority(pid, level); } catch { /* one that has just closed */ }
    }
  }
  async startCapture() {
    const n = ++this.generation;
    await this.endCapture();
    if (n !== this.generation) return undefined;
    let win;
    try { win = await this.createCapture(); } catch { return this.server.send({ t: 'error', message: 'SCREEN NOT AVAILABLE' }); }
    if (n !== this.generation || !this.server.live) return win.destroy();
    this.capture = win;
    this.hurry(true);
    // Capturing needs to look like it was asked for by a click.
    return win.webContents.executeJavaScript(`start(${n}, ${JSON.stringify({ ...this.quality, sound: this.quality.sound && process.platform === 'win32', away: !this.atHome() })})`, true).catch(() => {});
  }
  atHome() { return !this.server.live || isHome(this.server.live.ip); }
  stopCapture() {
    this.generation++;
    this.grab = null;
    this.endCapture();
    this.hurry(false);
  }
  toCapture(m) { this.capture?.webContents.send('capture', m); }
  // Sends the still parts of the screen as exact pictures.
  async sharpen({ width, height, rects }) {
    const n = this.generation;
    let tiles = [];
    // Cutting the pictures takes a moment of the same process that moves the mouse, so it waits its turn.
    const busy = () => Date.now() - this.typedAt < 400;
    if (busy()) return this.toCapture({ t: 'still-later', rects });
    try {
      const display = this.displays()[this.monitor];
      // Grabbing the screen is slow, so batches close together share one grab. Every part asked for has held still
      // for longer than a grab is kept.
      const key = `${n} ${width} ${height}`;
      if (this.grab?.key !== key || Date.now() - this.grab.at > 250) {
        const at = Date.now();
        const sources = await this.electron.desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width, height } });
        this.grab = { key, at, image: (sources.find((s) => s.display_id === String(display?.id)) || sources[this.monitor] || sources[0])?.thumbnail };
      }
      const { image } = this.grab;
      if (n !== this.generation) return;
      const size = image.getSize();
      // A grab of another size would not line up with the video.
      if (size.width === width && size.height === height) {
        const at = this.electron.screen.getCursorScreenPoint();
        const b = display.bounds;
        const pointer = at.x >= b.x && at.y >= b.y && at.x < b.x + b.width && at.y < b.y + b.height
          ? { x: ((at.x - b.x) / b.width) * width, y: ((at.y - b.y) / b.height) * height } : null;
        for (const rect of rects) {
          tiles.push(...cut(image, [rect], pointer));
          // Lets anything typed or clicked in the meantime go first.
          await new Promise((resolve) => setImmediate(resolve));
        }
      }
    } catch { /* the video alone carries on */ }
    if (n !== this.generation) return;
    if (tiles.length) {
      this.server.send({ t: 'sharp', width, height, tiles });
      this.toCapture({ t: 'still-sent', bytes: tiles.reduce((sum, t) => sum + t.src.length, 0) });
    } else this.toCapture({ t: 'still-ok' });
  }
  fromCapture(m) {
    if (m.t === 'still') return this.sharpen(m);
    if (m.t === 'still-gone') return this.server.send({ t: 'sharp-gone', width: m.width, height: m.height, rects: m.rects });
    if (m.t === 'still-reset') return this.server.send({ t: 'sharp-reset' });
    if (m.t === 'pc-stats') return this.server.send({ t: 'pc-stats', encoder: m.encoder, encode: m.encode, queue: m.queue, held: m.held });
    if (m.t === 'offer') return this.server.send({ t: 'offer', sdp: m.sdp, n: m.n });
    if (m.t === 'ice') {
      this.server.send({ t: 'ice', candidate: m.candidate, n: m.n });
      const copy = this.mapping && publicCandidate(m.candidate?.candidate, this.lanIp, this.mapping.ip);
      if (copy) this.server.send({ t: 'ice', candidate: { ...m.candidate, candidate: copy }, n: m.n });
      return undefined;
    }
    if (m.t === 'nosound') {
      this.soundError = String(m.message).slice(0, 200);
      return this.server.send({ t: 'nosound' });
    }
    if (m.t === 'error') return this.server.send({ t: 'error', message: 'SCREEN NOT AVAILABLE' });
    return undefined;
  }

  // The screen must not sleep while someone is watching it, or the PC while it is meant to be reachable.
  stayAwake() {
    const { powerSaveBlocker } = this.electron;
    const want = this.watching ? 'prevent-display-sleep' : (this.server.live || (this.server.server && this.cfg.outside) ? 'prevent-app-suspension' : null);
    if (this.blocker?.type === want) return;
    if (this.blocker) powerSaveBlocker.stop(this.blocker.id);
    this.blocker = want ? { type: want, id: powerSaveBlocker.start(want) } : null;
  }

  // --- turning it on and off ---
  async apply() {
    await this.close();
    this.error = this.routerError = this.trustedError = '';
    this.publicTls = null;
    this.failedAt = 0;
    this.lanIp = await lanAddress();
    if (this.cfg.enabled && this.auth.isSetUp()) {
      try {
        const tls = await certificate(this.dataDir, this.lanIp);
        this.localTls = tls;
        this.fingerprint = tls.fingerprint;
        await this.server.listen(this.cfg.port, tls);
        if (this.cfg.outside) await this.openRouter();
        this.trust(); // not waited for: the PC can be reached while the certificate is fetched
        this.refresh = setInterval(() => this.check(), 10 * 60000);
      } catch (err) {
        this.error = err.message;
      }
    }
    this.stayAwake();
    this.emit('change');
  }
  async openRouter() {
    const { port } = this.cfg;
    const ports = [{ port, protocol: 'TCP' }];
    for (let i = 1; i <= MEDIA_PORTS; i++) ports.push({ port: port + i, protocol: 'UDP' });
    try {
      this.mapping = await this.router.open(ports, this.lanIp);
      this.routerError = '';
    } catch (err) {
      this.routerError = err.message;
      // The address is still worked out, so the ports can be forwarded in the router by hand.
      const ip = await this.lookup();
      this.mapping = ip ? { ip, manual: true, close: async () => {} } : null;
    }
  }
  // Routers forget open ports when they restart, and the PC's address can change.
  async check() {
    const ip = await lanAddress();
    if (ip !== this.lanIp && !this.server.live) return this.apply();
    if (this.cfg.outside && this.server.server) await this.openRouter();
    await this.trust();
    return this.emit('change');
  }
  // Uses a certificate browsers trust for the public address, fetching or replacing it when needed.
  async trust() {
    const { mapping } = this;
    if (!this.cfg.trusted || !mapping || !this.server.server || this.issuing) return;
    const { ip } = mapping;
    const use = (tls) => {
      this.publicTls = tls;
      this.fingerprint = tls.fingerprint;
      this.server.setCertificate(tls);
    };
    const have = this.authority.saved(this.dataDir, ip);
    if (have) use(have);
    // Failures are not retried for an hour, so the certificate service is not flooded.
    if (!this.authority.due(have) || Date.now() - this.failedAt < 3600000) return;
    this.issuing = true;
    this.emit('change');
    try {
      // With ports forwarded by hand, port 80 already leads here.
      const byHand = mapping.manual ? { router: { open: async () => ({ close: async () => {} }) }, listenPort: 80 } : { router: this.router };
      const made = await this.authority.issue({ dataDir: this.dataDir, ip, lanIp: this.lanIp, ...byHand });
      if (this.mapping?.ip === ip && this.server.server && this.cfg.trusted) use(made);
      this.trustedError = '';
    } catch (err) {
      this.failedAt = Date.now();
      this.trustedError = String(err.message || err).slice(0, 160);
    }
    this.issuing = false;
    this.emit('change');
  }
  async set({ enabled, outside, trusted: wantTrusted = this.cfg.trusted, port }) {
    const next = { enabled: !!enabled, outside: !!outside, trusted: !!wantTrusted, port: Math.round(Number(port)) || 8443 };
    if (next.port < 1024 || next.port > 65535 - MEDIA_PORTS) throw new Error('Choose a port from 1024 to 65527');
    this.cfg = next;
    fs.mkdirSync(this.dataDir, { recursive: true });
    fs.writeFileSync(this.file, JSON.stringify(next));
    await this.apply();
  }
  publicUrl() { return this.cfg.outside && this.mapping ? `https://${this.mapping.ip}:${this.cfg.port}` : ''; }
  async close() {
    clearInterval(this.refresh);
    const { mapping } = this;
    this.mapping = null;
    await this.server.close();
    this.stopCapture();
    if (mapping) await mapping.close().catch(() => {});
  }
  state() {
    const { live } = this.server;
    const on = !!this.server.server;
    return {
      setUp: this.auth.isSetUp(), hasPassword: !!this.auth.data.hash, ...this.cfg, on, error: this.error, routerError: this.routerError, fingerprint: this.fingerprint,
      home: on ? `https://${this.lanIp}:${this.cfg.port}` : '', away: this.publicUrl(), lanIp: this.lanIp,
      forward: this.mapping?.manual ? [`TCP ${this.cfg.port}`, `UDP ${this.cfg.port + 1}\u2013${this.cfg.port + MEDIA_PORTS}`, ...(this.cfg.trusted ? ['TCP 80'] : [])] : [],
      connected: live ? { name: live.device.name, ip: live.ip, since: live.since } : null,
      trust: this.issuing ? 'GETTING' : this.publicTls ? 'ON' : '', trustedUntil: this.publicTls?.until || 0, trustedError: this.trustedError,
      devices: this.auth.devices(), pending: this.auth.waiting(), signins: this.auth.data.signins,
    };
  }
}
module.exports = { Host, publicCandidate, lanAddress };
