const test = require('node:test');
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { Auth } = require('../src/core/auth');
const totp = require('../src/core/totp');

const PASSWORD = 'correct horse battery';
async function ready({ home = true } = {}) {
  const clock = { t: 1_700_000_000_000 };
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pr-'));
  const auth = new Auth(dir, { now: () => clock.t, isHome: () => home });
  await auth.setPassword(PASSWORD);
  const { secret } = auth.startAuthenticator();
  auth.confirmAuthenticator(totp.codeAt(secret, totp.stepOf(clock.t)));
  clock.t += 60000;
  const code = () => totp.codeAt(secret, totp.stepOf(clock.t));
  return { auth, clock, code, dir };
}
const enrol = async ({ auth, code }, ip = '192.168.1.5') => {
  const out = await auth.login({ ip, password: PASSWORD, code: code(), name: 'Phone' });
  auth.answer(auth.waiting()[0].id, true);
  return auth.check(out.pending);
};

test('matches the published authenticator test values', () => {
  const secret = totp.base32(Buffer.from('12345678901234567890'));
  assert.strictEqual(totp.codeAt(secret, totp.stepOf(59000)), '287082');
  assert.strictEqual(totp.codeAt(secret, totp.stepOf(1111111109000)), '081804');
});

test('a new device needs password, code and a yes at the PC', async () => {
  const s = await ready();
  assert.deepStrictEqual(await s.auth.login({ ip: '192.168.1.5', password: PASSWORD }), { wrong: true });
  assert.deepStrictEqual(await s.auth.login({ ip: '192.168.1.5', password: 'wrong password!', code: s.code() }), { wrong: true });
  const out = await s.auth.login({ ip: '192.168.1.5', password: PASSWORD, code: s.code(), name: '<b>Phone</b>' });
  assert.match(out.number, /^\d{4}$/);
  assert.strictEqual(s.auth.check(out.pending).status, 'waiting');
  assert.strictEqual(s.auth.devices().length, 0);
  assert.strictEqual(s.auth.waiting()[0].name, 'bPhoneb');
  s.auth.answer(s.auth.waiting()[0].id, true);
  const done = s.auth.check(out.pending);
  assert.strictEqual(done.status, 'approved');
  assert.ok(s.auth.sessionFor(done.session));
  assert.strictEqual(s.auth.check(out.pending).status, 'expired', 'the request works once');
});

test('a denied or old request lets nothing in', async () => {
  const s = await ready();
  const a = await s.auth.login({ ip: '10.0.0.2', password: PASSWORD, code: s.code() });
  s.auth.answer(s.auth.waiting()[0].id, false);
  assert.strictEqual(s.auth.check(a.pending).status, 'denied');
  s.clock.t += 60000;
  const b = await s.auth.login({ ip: '10.0.0.2', password: PASSWORD, code: s.code() });
  s.clock.t += 121000;
  assert.strictEqual(s.auth.check(b.pending).status, 'expired');
  assert.strictEqual(s.auth.devices().length, 0);
});

test('a code works only once', async () => {
  const s = await ready();
  const code = s.code();
  assert.ok((await s.auth.login({ ip: '10.0.0.2', password: PASSWORD, code })).pending);
  assert.ok((await s.auth.login({ ip: '10.0.0.3', password: PASSWORD, code })).wrong);
});

test('a remembered device needs only the password, and removing it ends that', async () => {
  const s = await ready();
  const { deviceToken, session } = await enrol(s);
  const again = await s.auth.login({ ip: '192.168.1.5', password: PASSWORD, deviceToken });
  assert.ok(again.session);
  let revoked;
  s.auth.on('revoked', (id) => { revoked = id; });
  const [device] = s.auth.devices();
  s.auth.removeDevice(device.id);
  assert.strictEqual(revoked, device.id);
  assert.strictEqual(s.auth.sessionFor(session), null);
  assert.strictEqual(s.auth.sessionFor(again.session), null);
  assert.ok((await s.auth.login({ ip: '192.168.1.5', password: PASSWORD, deviceToken })).wrong);
});

test('five wrong tries lock the address, longer each time', async () => {
  const s = await ready();
  const attempt = () => s.auth.login({ ip: '10.0.0.9', password: 'nope' });
  for (let i = 0; i < 5; i++) assert.ok((await attempt()).wrong);
  assert.ok((await attempt()).locked);
  s.clock.t += 61000;
  for (let i = 0; i < 5; i++) assert.ok((await attempt()).wrong);
  s.clock.t += 61000;
  assert.ok((await attempt()).locked);
});

test('strangers outside cannot lock out a remembered device', async () => {
  const s = await ready({ home: false });
  const { deviceToken } = await enrol(s, '203.0.113.1');
  for (let i = 0; i < 30; i++) await s.auth.login({ ip: `198.51.100.${i}`, password: 'nope' });
  assert.ok((await s.auth.login({ ip: '198.51.100.99', password: PASSWORD, code: s.code() })).locked);
  assert.ok((await s.auth.login({ ip: '203.0.113.1', password: PASSWORD, deviceToken })).session);
});

test('the away link moves a remembered device once', async () => {
  const s = await ready();
  const { session } = await enrol(s);
  const link = s.auth.makeLink(session);
  const token = s.auth.useLink(link);
  assert.ok(s.auth.deviceFor(token));
  assert.strictEqual(s.auth.useLink(link), null);
  const late = s.auth.makeLink(session);
  s.clock.t += 61000;
  assert.strictEqual(s.auth.useLink(late), null);
});

test('nothing readable is saved, and it survives a restart', async () => {
  const s = await ready();
  const { deviceToken } = await enrol(s);
  const saved = fs.readFileSync(path.join(s.dir, 'auth.json'), 'utf8');
  assert.ok(!saved.includes(PASSWORD) && !saved.includes(deviceToken));
  assert.ok(new Auth(s.dir).deviceFor(deviceToken));
});

test('a short password is refused', async () => {
  const auth = new Auth(fs.mkdtempSync(path.join(os.tmpdir(), 'pr-')));
  await assert.rejects(auth.setPassword('short'), /at least 12/);
});
