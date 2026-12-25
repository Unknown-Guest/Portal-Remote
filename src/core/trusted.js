// A certificate browsers trust, for the PC's public address. Let's Encrypt issues these for a bare IP address;
// they last about six days, so they are replaced while there are still three left.
const fs = require('fs');
const path = require('path');
const http = require('http');
const { X509Certificate } = require('crypto');
const acme = require('acme-client');

const DIRECTORY = 'https://acme-v02.api.letsencrypt.org/directory';
const DAY = 86400000;
const PREFIX = '/.well-known/acme-challenge/';

const describe = (key, cert) => {
  const x = new X509Certificate(cert);
  return { key, cert, fingerprint: x.fingerprint256, until: new Date(x.validTo).getTime() };
};

// The saved certificate, if it is for this address and still valid.
function saved(dataDir, ip) {
  try {
    const key = fs.readFileSync(path.join(dataDir, 'tls', 'public-key.pem'), 'utf8');
    const cert = fs.readFileSync(path.join(dataDir, 'tls', 'public-cert.pem'), 'utf8');
    const made = describe(key, cert);
    return new X509Certificate(cert).checkIP(ip) && made.until > Date.now() + 3600000 ? made : null;
  } catch { return null; }
}
const due = (made) => !made || made.until < Date.now() + 3 * DAY;

// Proving the address is yours means answering on port 80, so the router sends that port here for the few
// seconds it takes and it is closed again straight after.
async function issue({ dataDir, ip, lanIp, router, directoryUrl = DIRECTORY, listenPort = 0 }) {
  const dir = path.join(dataDir, 'tls');
  fs.mkdirSync(dir, { recursive: true });
  const accountFile = path.join(dir, 'account.pem');
  let accountKey;
  try { accountKey = fs.readFileSync(accountFile); } catch {
    accountKey = await acme.crypto.createPrivateEcdsaKey();
    fs.writeFileSync(accountFile, accountKey, { mode: 0o600 });
  }
  const answers = new Map();
  const server = http.createServer((req, res) => {
    const answer = req.url.startsWith(PREFIX) && answers.get(req.url.slice(PREFIX.length));
    res.writeHead(answer ? 200 : 404, { 'Content-Type': 'application/octet-stream' }).end(answer || '');
  });
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(listenPort, resolve); });
  let mapping;
  try {
    mapping = await router.open([{ port: 80, internal: server.address().port, protocol: 'TCP' }], lanIp);
    const client = new acme.Client({ directoryUrl, accountKey });
    await client.createAccount({ termsOfServiceAgreed: true });
    const order = await client.createOrder({ identifiers: [{ type: 'ip', value: ip }], profile: 'shortlived' });
    for (const authz of await client.getAuthorizations(order)) {
      if (authz.status === 'valid') continue;
      const challenge = authz.challenges.find((c) => c.type === 'http-01');
      if (!challenge) throw new Error('No way offered to prove the address');
      answers.set(challenge.token, await client.getChallengeKeyAuthorization(challenge));
      await client.completeChallenge(challenge);
      await client.waitForValidStatus(challenge);
    }
    const [key, csr] = await acme.crypto.createCsr({ altNames: [ip] }, await acme.crypto.createPrivateRsaKey(2048));
    const done = await client.finalizeOrder(order, csr);
    const cert = await client.getCertificate(done);
    fs.writeFileSync(path.join(dir, 'public-key.pem'), key, { mode: 0o600 });
    fs.writeFileSync(path.join(dir, 'public-cert.pem'), cert);
    return describe(key.toString(), cert.toString());
  } finally {
    if (mapping) await mapping.close().catch(() => {});
    server.closeAllConnections();
    server.close();
  }
}
module.exports = { issue, saved, due };
