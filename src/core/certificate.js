// The certificate behind https for remote access. Made on this PC the first time and reused after that.
const fs = require('fs');
const path = require('path');
const { X509Certificate } = require('crypto');
const selfsigned = require('selfsigned');

async function certificate(dataDir, ip) {
  const dir = path.join(dataDir, 'tls');
  const keyFile = path.join(dir, 'key.pem'), certFile = path.join(dir, 'cert.pem');
  try {
    const key = fs.readFileSync(keyFile, 'utf8'), cert = fs.readFileSync(certFile, 'utf8');
    if (new Date(new X509Certificate(cert).validTo) > Date.now() + 7 * 86400000) return describe(key, cert);
  } catch { /* none yet, or damaged */ }
  const altNames = [{ type: 2, value: 'localhost' }, { type: 7, ip: '127.0.0.1' }];
  if (ip && ip !== '127.0.0.1') altNames.push({ type: 7, ip });
  const made = await selfsigned.generate([{ name: 'commonName', value: 'Portal Remote' }], {
    keySize: 2048, algorithm: 'sha256',
    notAfterDate: new Date(Date.now() + 820 * 86400000),
    extensions: [
      { name: 'basicConstraints', cA: false },
      { name: 'keyUsage', digitalSignature: true, keyEncipherment: true },
      { name: 'extKeyUsage', serverAuth: true },
      { name: 'subjectAltName', altNames },
    ],
  });
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(keyFile, made.private, { mode: 0o600 });
  fs.writeFileSync(certFile, made.cert);
  return describe(made.private, made.cert);
}
const describe = (key, cert) => ({ key, cert, fingerprint: new X509Certificate(cert).fingerprint256 });
module.exports = { certificate };
