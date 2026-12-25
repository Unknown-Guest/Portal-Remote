const test = require('node:test');
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { Readable } = require('stream');
const { Files, safeName } = require('../src/core/files');
const upnp = require('../src/core/upnp');

test('a file name cannot leave the folder or replace a file', async () => {
  assert.strictEqual(safeName('..\\..\\Windows\\evil.exe'), 'Windowsevil.exe');
  assert.strictEqual(safeName('../.ssh'), 'ssh');
  assert.strictEqual(safeName('CON.txt'), '_CON.txt');
  assert.strictEqual(safeName('..'), 'file');
  const files = new Files(path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'pr-')), 'shared'), 10);
  assert.strictEqual(await files.save('a.txt', Readable.from(['one'])), 'a.txt');
  assert.strictEqual(await files.save('a.txt', Readable.from(['two'])), 'a (2).txt');
  await assert.rejects(files.save('big', Readable.from(['far too much to keep'])), /TOO LARGE/);
  assert.deepStrictEqual(files.list().map((f) => f.name).sort(), ['a (2).txt', 'a.txt']);
  assert.deepStrictEqual(fs.readdirSync(files.dir).length, 2, 'half-arrived files are removed');
  assert.strictEqual(files.find('../shared/a.txt'), null);
});

test('ports are opened on whichever device that answers is the router', async (t) => {
  const asked = [];
  const router = http.createServer((req, res) => {
    let body = '';
    req.on('data', (d) => (body += d));
    req.on('end', () => {
      if (req.url === '/tv.xml') return res.end('<root><service><serviceType>urn:x:service:Screen:1</serviceType><controlURL>/tv</controlURL></service></root>');
      if (req.url === '/router.xml') return res.end('<root><service><serviceType>urn:schemas-upnp-org:service:WANIPConnection:1</serviceType><controlURL>/ctl</controlURL></service></root>');
      asked.push(/#(\w+)/.exec(req.headers.soapaction)[1]);
      return res.end('<NewExternalIPAddress>203.0.113.9</NewExternalIPAddress>');
    });
  });
  await new Promise((r) => router.listen(0, '127.0.0.1', r));
  t.after(() => router.close());
  const at = `http://127.0.0.1:${router.address().port}`;
  const mapping = await upnp.open([{ port: 8443, protocol: 'TCP' }], '127.0.0.1', async () => [`${at}/tv.xml`, `${at}/router.xml`]);
  assert.strictEqual(mapping.ip, '203.0.113.9');
  await mapping.close();
  assert.deepStrictEqual(asked, ['AddPortMapping', 'GetExternalIPAddress', 'DeletePortMapping']);
  // A service that hands back a home address is no use as an away address.
  assert.strictEqual(await upnp.publicAddress([`data:,192.168.1.4`]), null);
  assert.strictEqual(await upnp.publicAddress([`data:,203.0.113.9%0A`]), '203.0.113.9');
});
