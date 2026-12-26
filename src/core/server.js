// The https address other devices open: the sign-in page, the sign-in itself and the live connection.
const fs = require('fs');
const path = require('path');
const net = require('net');
const http = require('http');
const https = require('https');
const { EventEmitter } = require('events');
const { WebSocketServer } = require('ws');
const { isPrivate } = require('./upnp');
const { pipeline } = require('stream/promises');

const WEB = path.join(__dirname, '..', 'web');
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.png': 'image/png' };
const YEAR = 365 * 86400;
const cleanIp = (ip = '') => ip.replace(/^::ffff:/, '');
const isHome = (ip) => ip === '::1' || /^(fe80|f[cd][0-9a-f]{2}):/i.test(ip) || (net.isIPv4(ip) && isPrivate(ip));
const cookies = (req) => Object.fromEntries(String(req.headers.cookie || '').split(';').map((c) => c.trim().split('=')).filter((c) => c.length === 2));
const cookie = (name, value, age) => `${name}=${value}; Path=/; HttpOnly; Secure; SameSite=Strict${age === undefined ? '' : `; Max-Age=${age}`}`;

class Server extends EventEmitter {
  constructor(auth, { outside = () => false, publicOrigin = () => '', files = null } = {}) {
    super();
    this.auth = auth;
    this.outside = outside;
    this.publicOrigin = publicOrigin;
    this.files = files;
    this.transfers = new Set();
    this.sockets = new Set();
    this.live = null; // the one device that is connected
    this.wss = new WebSocketServer({ noServer: true, maxPayload: 256 * 1024, perMessageDeflate: false });
    auth.on('revoked', (id) => { if (this.live && (id === null || this.live.device.id === id)) this.disconnect(); });
  }
  allowed(ip) { return isHome(ip) || this.outside(); }

  async listen(port, tls) {
    const secure = https.createServer({ key: tls.key, cert: tls.cert, minVersion: 'TLSv1.2' }, (req, res) => this.handle(req, res).catch(() => res.destroy()));
    secure.on('upgrade', (req, socket, head) => this.upgrade(req, socket, head));
    // Someone who types the address without https is sent to it.
    const plain = http.createServer((req, res) => {
      const host = /^[\w.\-:[\]]+$/.test(req.headers.host || '') ? req.headers.host : null;
      if (!host) return res.writeHead(400).end();
      res.writeHead(301, { Location: `https://${host}${req.url.startsWith('/') ? req.url : '/'}` }).end();
    });
    // One port for both: the first byte says whether the browser is speaking https.
    const server = net.createServer((socket) => {
      if (!this.allowed(cleanIp(socket.remoteAddress)) || this.sockets.size >= 200) return socket.destroy();
      this.sockets.add(socket);
      socket.on('close', () => this.sockets.delete(socket));
      socket.on('error', () => socket.destroy());
      const idle = setTimeout(() => socket.destroy(), 10000);
      socket.once('data', (first) => {
        clearTimeout(idle);
        socket.pause();
        socket.unshift(first);
        (first[0] === 22 ? secure : plain).emit('connection', socket);
        process.nextTick(() => socket.resume());
      });
    });
    await new Promise((resolve, reject) => {
      server.once('error', () => reject(new Error(`Port ${port} is already in use`)));
      server.listen(port, resolve);
    });
    this.server = server;
    this.secure = secure;
    this.port = server.address().port;
  }
  // Swaps the certificate for new connections; people already connected stay connected.
  setCertificate({ key, cert }) {
    this.secure?.setSecureContext({ key, cert, minVersion: 'TLSv1.2' });
  }
  async close() {
    const { server } = this;
    this.server = null;
    this.disconnect();
    if (!server) return;
    for (const s of this.sockets) s.destroy();
    await new Promise((r) => server.close(r));
  }

  async handle(req, res) {
    const send = (code, body, type = 'application/json', extra = {}) => {
      res.writeHead(code, {
        'Content-Type': type, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'DENY', 'Referrer-Policy': 'no-referrer',
        'Content-Security-Policy': "default-src 'self'; img-src 'self' data:; media-src 'self' blob:; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
        ...extra,
      });
      res.end(type === 'application/json' ? JSON.stringify(body) : body);
    };
    const ip = cleanIp(req.socket.remoteAddress);
    if (!this.allowed(ip)) return send(403, {});
    // Nothing but a file transfer has any reason to take long.
    const limit = setTimeout(() => req.socket.destroy(), 30000);
    res.on('close', () => clearTimeout(limit));
    const url = new URL(req.url, 'https://x');
    if (req.method === 'GET' && !url.pathname.startsWith('/api/')) {
      const name = url.pathname === '/' ? 'index.html' : url.pathname.slice(1);
      if (!fs.readdirSync(WEB).includes(name)) return send(404, {});
      return send(200, fs.readFileSync(path.join(WEB, name)), TYPES[path.extname(name)]);
    }
    const jar = cookies(req);
    if (req.method === 'GET' && url.pathname === '/api/state') {
      const session = this.auth.sessionFor(jar.pr_session);
      return send(200, { ready: this.auth.isSetUp(), known: !!this.auth.deviceFor(jar.pr_device), signedIn: !!session, away: this.publicOrigin() });
    }
    // Files only move while this device is the connected one, which the PC is showing.
    const connected = () => this.live && this.live.token === jar.pr_session && this.auth.sessionFor(jar.pr_session);
    if (req.method === 'GET' && url.pathname === '/api/file') {
      const file = this.files && connected() && this.files.find(url.searchParams.get('name'));
      if (!file) return send(404, {});
      clearTimeout(limit);
      res.writeHead(200, {
        'Content-Type': 'application/octet-stream', 'Content-Length': file.size, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff',
        'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(file.name).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16)}`)}`,
      });
      return this.transfer(res, pipeline(fs.createReadStream(file.path), res)).catch(() => {});
    }
    // Every change needs this header, which another website cannot add without being asked first.
    if (req.method !== 'POST' || req.headers['x-portal'] !== '1') return send(404, {});
    if (url.pathname === '/api/upload') {
      if (!this.files || !connected()) return send(401, {});
      if (Number(req.headers['content-length']) > this.files.limit) return send(413, { error: 'TOO LARGE' }, undefined, { Connection: 'close' });
      clearTimeout(limit);
      try {
        const name = await this.transfer(req, this.files.save(url.searchParams.get('name'), req));
        this.emit('received', name);
        return send(200, { name });
      } catch (err) {
        return res.destroyed ? undefined : send(500, { error: err.message === 'TOO LARGE' ? 'TOO LARGE' : 'FAILED' }, undefined, { Connection: 'close' });
      }
    }
    let raw = '';
    for await (const chunk of req) {
      raw += chunk;
      if (raw.length > 4000) return send(413, {});
    }
    let body = {};
    try { body = JSON.parse(raw || '{}') || {}; } catch { return send(400, {}); }

    if (url.pathname === '/api/login') {
      const out = await this.auth.login({ ip, password: body.password, code: body.code, name: body.name, deviceToken: jar.pr_device });
      if (out.locked) return send(429, { error: 'TRY AGAIN LATER' });
      if (out.wrong) return send(401, { error: 'NOT ACCEPTED' });
      if (out.session) return send(200, { signedIn: true }, undefined, { 'Set-Cookie': [cookie('pr_session', out.session)] });
      return send(200, { pending: out.pending, number: out.number });
    }
    if (url.pathname === '/api/pending') {
      const out = this.auth.check(String(body.pending || ''));
      if (out.status !== 'approved') return send(200, { status: out.status });
      return send(200, { status: 'approved' }, undefined, { 'Set-Cookie': [cookie('pr_device', out.deviceToken, YEAR), cookie('pr_session', out.session)] });
    }
    if (url.pathname === '/api/link/use') {
      const token = this.auth.useLink(String(body.link || ''));
      return token ? send(200, {}, undefined, { 'Set-Cookie': [cookie('pr_device', token, YEAR)] }) : send(401, {});
    }
    if (!this.auth.sessionFor(jar.pr_session)) return send(401, {});
    if (url.pathname === '/api/link') return send(200, { link: this.auth.makeLink(jar.pr_session) });
    if (url.pathname === '/api/logout') {
      if (this.live && this.live.token === jar.pr_session) this.disconnect();
      this.auth.endSession(jar.pr_session);
      return send(200, {}, undefined, { 'Set-Cookie': [cookie('pr_session', '', 0)] });
    }
    return send(404, {});
  }

  // Ends a transfer if the device stops being connected part of the way through, or stops moving.
  async transfer(stream, done) {
    const item = { stream };
    this.transfers.add(item);
    stream.socket?.setTimeout(60000, () => stream.destroy());
    try { return await done; } finally { this.transfers.delete(item); }
  }
  cutTransfers() {
    for (const { stream } of this.transfers) stream.destroy(new Error('DISCONNECTED'));
  }

  upgrade(req, socket, head) {
    const ip = cleanIp(req.socket.remoteAddress);
    const token = cookies(req).pr_session;
    const device = this.auth.sessionFor(token);
    // The origin check stops another website from using this browser's sign-in.
    if (req.url !== '/ws' || !this.allowed(ip) || !device || req.headers.origin !== `https://${req.headers.host}`) {
      socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
      return;
    }
    this.wss.handleUpgrade(req, socket, head, (ws) => this.connect(ws, { device, ip, token }));
  }
  connect(ws, { device, ip, token }) {
    // One device at a time: the newest takes over.
    this.drop('replaced');
    const live = { ws, device, ip, token, since: Date.now(), missed: 0 };
    this.live = live;
    const beat = setInterval(() => {
      // A busy connection away from home can be slow to answer, so it gets a few chances.
      if (live.missed >= 3 || !this.auth.sessionFor(token)) return ws.terminate();
      live.missed++;
      ws.ping();
    }, 5000);
    ws.on('pong', () => { live.missed = 0; });
    ws.on('error', () => ws.terminate());
    ws.on('message', (data) => {
      if (this.live !== live) return;
      let msg;
      try { msg = JSON.parse(data); } catch { return; }
      if (msg && typeof msg.t === 'string') this.emit('message', msg);
    });
    ws.on('close', () => {
      clearInterval(beat);
      if (this.live !== live) return;
      this.live = null;
      this.cutTransfers();
      this.emit('disconnected', live);
    });
    this.emit('connected', live);
  }
  // Whether more is already waiting to go out than is worth adding to.
  behind() { return (this.live?.ws.bufferedAmount || 0) > 1e6; }
  send(msg) {
    if (this.live && this.live.ws.readyState === 1) this.live.ws.send(JSON.stringify(msg));
  }
  drop(reason) {
    const { live } = this;
    if (!live) return;
    this.live = null;
    this.cutTransfers();
    try { live.ws.send(JSON.stringify({ t: 'bye', reason })); live.ws.close(); } catch { /* gone already */ }
    setTimeout(() => live.ws.terminate(), 1000).unref?.();
    this.emit('disconnected', live);
  }
  // Ends the connection and the sign-in behind it, so the other device does not simply come back.
  disconnect() {
    if (!this.live) return;
    this.auth.endSession(this.live.token);
    this.drop('ended');
  }
}
module.exports = { Server, isHome, cleanIp };
