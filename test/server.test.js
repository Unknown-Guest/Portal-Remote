const test = require('node:test');
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const https = require('https');
const WebSocket = require('ws');
const { Auth } = require('../src/core/auth');
const { Server } = require('../src/core/server');
const { certificate } = require('../src/core/certificate');
const totp = require('../src/core/totp');

test('the address is https, and only a signed-in device gets the live connection', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pr-'));
  const auth = new Auth(dir);
  await auth.setPassword('correct horse battery');
  const { secret } = auth.startAuthenticator();
  auth.confirmAuthenticator(totp.codeAt(secret, totp.stepOf(Date.now()) - 1));
  const server = new Server(auth);
  await server.listen(0, await certificate(dir, '127.0.0.1'));
  t.after(() => server.close());
  const origin = `https://127.0.0.1:${server.port}`;
  const request = (p, { body, headers = {} } = {}) => new Promise((resolve, reject) => {
    const req = https.request(origin + p, { method: body ? 'POST' : 'GET', rejectUnauthorized: false, headers }, (res) => {
      let data = '';
      res.on('data', (d) => (data += d));
      res.on('end', () => resolve({ status: res.statusCode, data, headers: res.headers }));
    });
    req.on('error', reject);
    req.end(body ? JSON.stringify(body) : undefined);
  });
  const post = (p, body, cookie = '') => request(p, { body, headers: { 'X-Portal': '1', Cookie: cookie } });

  assert.match((await request('/')).data, /Portal Remote/);
  assert.strictEqual((await request('/../core/auth.js')).status, 404);
  assert.strictEqual((await request('/%2e%2e/core/auth.js')).status, 404);
  const served = () => new Promise((r) => {
    const s = require('tls').connect({ port: server.port, host: '127.0.0.1', rejectUnauthorized: false }, () => { r(s.getPeerCertificate().fingerprint256); s.destroy(); });
  });
  const other = await certificate(fs.mkdtempSync(path.join(os.tmpdir(), 'pr-')), '127.0.0.1');
  assert.notStrictEqual(await served(), other.fingerprint);
  server.setCertificate(other);
  assert.strictEqual(await served(), other.fingerprint, 'the new certificate is served without restarting');
  const redirect = await new Promise((r) => http.get(`http://127.0.0.1:${server.port}/x`, r));
  assert.strictEqual(redirect.headers.location, `${origin}/x`);
  assert.strictEqual((await request('/api/login', { body: {} })).status, 404, 'no header, no sign-in');
  assert.strictEqual((await post('/api/link', {})).status, 401);

  const first = await post('/api/login', { password: 'correct horse battery', code: totp.codeAt(secret, totp.stepOf(Date.now())), name: 'Test' });
  const { pending } = JSON.parse(first.data);
  auth.answer(auth.waiting()[0].id, true);
  const approved = await post('/api/pending', { pending });
  const set = approved.headers['set-cookie'];
  assert.ok(set.every((c) => /HttpOnly; Secure; SameSite=Strict/.test(c)));
  const cookie = set.map((c) => c.split(';')[0]).join('; ');

  const socket = (headers) => new Promise((resolve) => {
    const ws = new WebSocket(`wss://127.0.0.1:${server.port}/ws`, { rejectUnauthorized: false, headers });
    ws.on('open', () => resolve(ws));
    ws.on('error', () => resolve(null));
  });
  assert.strictEqual(await socket({ Origin: origin }), null, 'not signed in');
  assert.strictEqual(await socket({ Origin: 'https://evil.example', Cookie: cookie }), null, 'another website');

  const one = await socket({ Origin: origin, Cookie: cookie });
  const bye = new Promise((r) => one.on('message', (m) => r(JSON.parse(m))));
  const two = await socket({ Origin: origin, Cookie: cookie });
  assert.deepStrictEqual(await bye, { t: 'bye', reason: 'replaced' });
  const closed = new Promise((r) => two.on('close', r));
  auth.removeDevice(auth.devices()[0].id);
  await closed;
  assert.strictEqual(server.live, null);
  assert.strictEqual(await socket({ Origin: origin, Cookie: cookie }), null);
});
