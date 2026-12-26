// Fetches the lock screen add-on from this version's release, so nobody has to go looking for it.
// It is saved in a new folder of its own and checked against the fingerprint GitHub lists for it.
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');

const REPO = 'Unknown-Guest/Portal-Remote';
const NAME = 'PortalRemoteUnlock.exe';

async function download(version, { get = fetch, dir = os.tmpdir() } = {}) {
  const ask = (url) => get(url, { headers: { 'User-Agent': 'PortalRemote' }, signal: AbortSignal.timeout(60000) });
  let res = await ask(`https://api.github.com/repos/${REPO}/releases/tags/v${version}`);
  if (res.status === 404) res = await ask(`https://api.github.com/repos/${REPO}/releases/latest`);
  if (!res.ok) throw new Error('The download failed. Try again.');
  const asset = (await res.json()).assets?.find((a) => a.name === NAME);
  if (!asset || !/^sha256:[0-9a-f]{64}$/.test(asset.digest || '')) throw new Error('The download is not available yet. Try again shortly.');
  const file = await ask(asset.browser_download_url);
  if (!file.ok) throw new Error('The download failed. Try again.');
  const bytes = Buffer.from(await file.arrayBuffer());
  if (`sha256:${crypto.createHash('sha256').update(bytes).digest('hex')}` !== asset.digest) throw new Error('The download was damaged. Try again.');
  const to = path.join(fs.mkdtempSync(path.join(dir, 'portal-unlock-')), NAME);
  fs.writeFileSync(to, bytes);
  return to;
}

module.exports = { download };
