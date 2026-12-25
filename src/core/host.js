// Everything that runs on the PC while it can be reached: the address, the router, the screen capture, the
// mouse and keyboard, and the bar that shows someone is connected.
const fs = require('fs');
const os = require('os');
const path = require('path');
const dgram = require('dgram');
const { EventEmitter } = require('events');
const { Auth } = require('./auth');
const { Server } = require('./server');
const { Input } = require('./input');
const upnp = require('./upnp');
const { certificate } = require('./certificate');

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

class Host extends EventEmitter {
  constructor({ electron, dataDir, backend, router = upnp }) {
    super();
    this.electron = electron;
    this.dataDir = dataDir;
    this.router = router;
    this.file = path.join(dataDir, 'settings.json');
    this.cfg = { enabled: true, outside: false, port: 8443 };
    try { this.cfg = { ...this.cfg, ...JSON.parse(fs.readFileSync(this.file, 'utf8')) }; } catch { /* first run */ }
    const { safeStorage } = electron;
    const sealed = () => safeStorage.isEncryptionAvailable();
    this.auth = new Auth(dataDir, {
      isHome: require('./server').isHome,
      vault: {
        seal: (s) => (sealed() ? 'enc:' + safeStorage.encryptString(s).toString('base64') : s),
        open: (s) => (s.startsWith('enc:') ? safeStorage.decryptString(Buffer.from(s.slice(4), 'base64')) : s),
      },
    });
    this.server = new Server(this.auth, { outside: () => this.cfg.outside, publicOrigin: () => this.publicUrl() });
    this.input = new Input(backend, () => this.screenBounds());
    this.lanIp = '127.0.0.1';
    this.mapping = null;
    this.error = this.routerError = this.fingerprint = '';
    this.monitor = 0;
    this.mode = 'sharp';
    this.generation = 0;
    this.capture = this.overlay = this.blocker = null;
    this.wireUp();
  }

  wireUp() {
    this.auth.on('pending', (request) => this.emit('pending', request));
    this.auth.on('log', () => this.emit('change'));
    this.server.on('connected', (live) => {
      this.input.release();
      this.mode = 'sharp';
      this.monitor = this.primaryIndex();
      this.showOverlay(live);
      this.startCapture();
      this.stayAwake();
      this.emit('connected', live);
      this.emit('change');
    });
    this.server.on('disconnected', () => {
      this.input.release();
      if (this.server.live) return;
      this.stopCapture();
      this.hideOverlay();
      this.stayAwake();
      this.emit('change');
    });
    this.server.on('message', (m) => this.fromViewer(m));
    this.electron.ipcMain.on('capture', (e, m) => {
      if (e.sender === this.capture?.webContents && m.n === this.generation) this.fromCapture(m);
    });
    this.electron.ipcMain.on('overlay-disconnect', (e) => {
      if (e.sender === this.overlay?.webContents) this.server.disconnect();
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
    if (m.t === 'ready') return this.sendMonitors();
    if (m.t === 'monitor') {
      if (!Number.isInteger(m.i) || !this.displays()[m.i] || m.i === this.monitor) return undefined;
      this.input.release();
      this.monitor = m.i;
      this.sendMonitors();
      return this.startCapture();
    }
    if (m.t === 'mode') {
      this.mode = m.mode === 'smooth' ? 'smooth' : 'sharp';
      return this.toCapture({ t: 'mode', mode: this.mode });
    }
    if (m.t === 'answer' || m.t === 'ice') {
      if (m.n !== this.generation) return undefined;
      return this.toCapture(m.t === 'answer' ? { t: 'answer', sdp: String(m.sdp) } : { t: 'ice', candidate: m.candidate });
    }
    return this.input.handle(m);
  }

  // --- screen capture, in a window nobody sees ---
  async createCapture() {
    const { BrowserWindow, session, desktopCapturer } = this.electron;
    const ses = session.fromPartition('capture');
    ses.setDisplayMediaRequestHandler(async (_request, callback) => {
      try {
        const sources = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: 0, height: 0 } });
        const display = this.displays()[this.monitor];
        const video = sources.find((s) => s.display_id === String(display?.id)) || sources[this.monitor] || sources[0];
        callback(video ? { video } : {});
      } catch { callback({}); }
    });
    const win = new BrowserWindow({ show: false, webPreferences: { session: ses, preload: path.join(SRC, 'capture', 'preload.js'), contextIsolation: true, sandbox: true, backgroundThrottling: false } });
    win.webContents.setWebRTCUDPPortRange({ min: this.cfg.port + 1, max: this.cfg.port + MEDIA_PORTS });
    await win.loadFile(path.join(SRC, 'capture', 'capture.html'));
    win.webContents.on('render-process-gone', () => { if (this.capture === win) { this.capture = null; this.server.disconnect(); } });
    return win;
  }
  async startCapture() {
    const n = ++this.generation;
    this.capture?.destroy();
    this.capture = null;
    let win;
    try { win = await this.createCapture(); } catch { return this.server.send({ t: 'error', message: 'SCREEN NOT AVAILABLE' }); }
    if (n !== this.generation || !this.server.live) return win.destroy();
    this.capture = win;
    // Capturing needs to look like it was asked for by a click.
    return win.webContents.executeJavaScript(`start(${n}, ${JSON.stringify(this.mode)})`, true).catch(() => {});
  }
  stopCapture() {
    this.generation++;
    this.capture?.destroy();
    this.capture = null;
  }
  toCapture(m) { this.capture?.webContents.send('capture', m); }
  fromCapture(m) {
    if (m.t === 'offer') return this.server.send({ t: 'offer', sdp: m.sdp, n: m.n });
    if (m.t === 'ice') {
      this.server.send({ t: 'ice', candidate: m.candidate, n: m.n });
      const copy = this.mapping && publicCandidate(m.candidate?.candidate, this.lanIp, this.mapping.ip);
      if (copy) this.server.send({ t: 'ice', candidate: { ...m.candidate, candidate: copy }, n: m.n });
      return undefined;
    }
    if (m.t === 'error') return this.server.send({ t: 'error', message: 'SCREEN NOT AVAILABLE' });
    return undefined;
  }

  // --- the bar that says someone is connected ---
  showOverlay(live) {
    this.hideOverlay();
    const { BrowserWindow, screen } = this.electron;
    const area = screen.getPrimaryDisplay().workArea;
    const width = 560, height = 52;
    const win = new BrowserWindow({
      width, height, x: Math.round(area.x + (area.width - width) / 2), y: area.y, frame: false, resizable: false, movable: true,
      minimizable: false, maximizable: false, closable: false, fullscreenable: false, show: false, backgroundColor: '#000000', title: 'Portal Remote',
      webPreferences: { preload: path.join(SRC, 'host', 'overlay-preload.js'), contextIsolation: true, sandbox: true },
    });
    this.overlay = win;
    win.setAlwaysOnTop(true, 'screen-saver');
    win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
    // If the bar cannot be shown, nobody stays connected.
    const failed = () => { if (this.overlay === win) this.server.disconnect(); };
    win.webContents.on('render-process-gone', failed);
    win.loadFile(path.join(SRC, 'host', 'overlay.html'), { query: { name: live.device.name, ip: live.ip } }).then(() => win.showInactive(), failed);
    this.keepOnTop = setInterval(() => {
      if (win.isDestroyed()) return failed();
      if (!win.isVisible()) win.showInactive();
      return win.moveTop();
    }, 2000);
  }
  hideOverlay() {
    clearInterval(this.keepOnTop);
    const win = this.overlay;
    this.overlay = null;
    if (win && !win.isDestroyed()) win.destroy();
  }
  // The screen must not sleep while someone is watching it, or the PC while it is meant to be reachable.
  stayAwake() {
    const { powerSaveBlocker } = this.electron;
    const want = this.server.live ? 'prevent-display-sleep' : (this.server.server && this.cfg.outside ? 'prevent-app-suspension' : null);
    if (this.blocker?.type === want) return;
    if (this.blocker) powerSaveBlocker.stop(this.blocker.id);
    this.blocker = want ? { type: want, id: powerSaveBlocker.start(want) } : null;
  }

  // --- turning it on and off ---
  async apply() {
    await this.close();
    this.error = this.routerError = '';
    this.lanIp = await lanAddress();
    if (this.cfg.enabled && this.auth.isSetUp()) {
      try {
        const tls = await certificate(this.dataDir, this.lanIp);
        this.fingerprint = tls.fingerprint;
        await this.server.listen(this.cfg.port, tls);
        if (this.cfg.outside) await this.openRouter();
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
      this.mapping = null;
      this.routerError = err.message;
    }
  }
  // Routers forget open ports when they restart, and the PC's address can change.
  async check() {
    const ip = await lanAddress();
    if (ip !== this.lanIp && !this.server.live) return this.apply();
    if (this.cfg.outside && this.server.server) await this.openRouter();
    return this.emit('change');
  }
  async set({ enabled, outside, port }) {
    const next = { enabled: !!enabled, outside: !!outside, port: Math.round(Number(port)) || 8443 };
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
    this.hideOverlay();
    if (mapping) await mapping.close().catch(() => {});
  }
  state() {
    const { live } = this.server;
    const on = !!this.server.server;
    return {
      setUp: this.auth.isSetUp(), hasPassword: !!this.auth.data.hash, ...this.cfg, on, error: this.error, routerError: this.routerError, fingerprint: this.fingerprint,
      home: on ? `https://${this.lanIp}:${this.cfg.port}` : '', away: this.publicUrl(),
      connected: live ? { name: live.device.name, ip: live.ip, since: live.since } : null,
      devices: this.auth.devices(), pending: this.auth.waiting(), signins: this.auth.data.signins,
    };
  }
}
module.exports = { Host, publicCandidate, lanAddress };
