// Run on a Windows test machine, as an administrator: installs the lock screen add-on, connects to it the way
// the app does, and reports what it can see. Saves the pictures it gets to the folder given.
const { execFileSync } = require('child_process');
const crypto = require('crypto');
const fs = require('fs');
const net = require('net');
const path = require('path');
const assert = require('assert');

const out = process.argv[2] || 'unlock-screens';
const exe = path.resolve(process.argv[3] || 'dist-unlock/PortalRemoteUnlock.exe');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const run = (file, args) => execFileSync(file, args, { encoding: 'utf8' });
const ps = (command) => run('powershell', ['-NoProfile', '-Command', command]).trim();

function code(secret) {
  let bits = '';
  for (const c of secret) bits += 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'.indexOf(c).toString(2).padStart(5, '0');
  const key = Buffer.from(bits.match(/.{8}/g).map((b) => parseInt(b, 2)));
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30000)));
  const h = crypto.createHmac('sha1', key).update(counter).digest();
  const at = h[19] & 15;
  return String((h.readUInt32BE(at) & 0x7fffffff) % 1e6).padStart(6, '0');
}

(async () => {
  fs.mkdirSync(out, { recursive: true });
  console.log(ps('"this session " + (Get-Process -Id $PID).SessionId; "user " + [Security.Principal.WindowsIdentity]::GetCurrent().Name; quser 2>&1 | Out-String'));
  const sid = ps('[Security.Principal.WindowsIdentity]::GetCurrent().User.Value');
  const installed = 'C:\\Program Files\\Portal Remote Unlock';
  // It is a windowed program, so its output is read through a pipe by name.
  const secret = run(exe, ['--install-quiet', sid]).trim();
  assert.match(secret, /^[A-Z2-7]{32}$/, 'no key was made');
  const rights = run('icacls', [`${installed}\\settings`]);
  console.log(rights.trim());
  assert.ok(!/Users:|Everyone|Authenticated/.test(rights), 'ordinary users can read the key');
  console.log(run('sc', ['qc', 'PortalRemoteUnlock']).trim());

  const socket = net.connect('\\\\.\\pipe\\PortalRemoteUnlock');
  await new Promise((resolve, reject) => { socket.once('connect', resolve); socket.once('error', reject); });
  const got = [];
  let rest = '', frames = 0;
  socket.setEncoding('utf8');
  socket.on('data', (text) => {
    rest += text;
    const lines = rest.split('\n');
    rest = lines.pop();
    for (const line of lines) {
      const m = JSON.parse(line);
      got.push(m);
      if (m.t === 'frame') frames++;
      else console.log('<', line);
    }
  });
  const send = (m) => socket.write(JSON.stringify(m) + '\n');
  const last = (t) => got.filter((m) => m.t === t).pop();
  const picture = (name) => { const f = last('frame'); if (!f) return;
    fs.writeFileSync(path.join(out, `${name}.jpg`), Buffer.from(f.jpg, 'base64'));
    // Also into the log, for reading where the saved files cannot be fetched. It is a throwaway test machine.
    console.log(`PICTURE ${name} ${f.jpg}`);
  };

  send({ t: 'status' });
  await sleep(4000);
  // The ordinary desktop is out of bounds, even with the right code.
  assert.strictEqual(last('state')?.secure, false, 'an ordinary desktop was taken for a lock screen');
  send({ t: 'unlock', code: code(secret), name: 'Test' });
  await sleep(1000);
  assert.strictEqual(last('denied')?.reason, 'not-locked', 'it allowed control of an ordinary desktop');
  assert.strictEqual(frames, 0, 'it pictured an ordinary desktop');

  // A password for this throwaway machine's account, to unlock it with.
  const password = `Pr-${crypto.randomBytes(12).toString('hex')}!`;
  run('net', ['user', process.env.USERNAME, password]);

  // Lock this machine. (A server asks for Ctrl+Alt+Del first, which a PC does not.)
  ps("Set-ItemProperty 'HKLM:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Policies\\System' DisableCAD 1");
  run('rundll32.exe', ['user32.dll,LockWorkStation']);
  await sleep(5000);
  send({ t: 'status' });
  await sleep(500);
  assert.strictEqual(last('state')?.secure, true, 'the lock screen was not noticed');
  {
    send({ t: 'unlock', code: '000000', name: 'Test' });
    await sleep(1000);
    assert.strictEqual(last('denied')?.reason, 'code', 'a wrong code was not refused');
    assert.strictEqual(frames, 0, 'pictures were sent without a code');
    // A used period is not accepted twice, so wait for the next code.
    await sleep(30000 - (Date.now() % 30000) + 500);
    send({ t: 'unlock', code: code(secret), name: 'Test phone' });
    await sleep(5000);
    assert.ok(frames > 0, 'no picture of the screen');
    picture('1-lock-screen');
    console.log(`picture: ${last('frame').w}x${last('frame').h}`);
    send({ t: 'key', scan: 0x39, down: true });
    send({ t: 'key', scan: 0x39, down: false });
    await sleep(3000);
    picture('2-after-space');
    send({ t: 'text', s: password });
    await sleep(2000);
    picture('3-after-typing');
    // Stops reading, as a misbehaving program might, and unlocks. The permission must still end.
    socket.pause();
    send({ t: 'key', scan: 0x1c, down: true });
    send({ t: 'key', scan: 0x1c, down: false });
    await sleep(10000);
    assert.match(fs.readFileSync(`${installed}\\log.txt`, 'utf8'), /control ended: unlocked/, 'the permission outlived the lock screen');
    socket.resume();
    await sleep(2000);
    assert.strictEqual(last('ended')?.reason, 'unlocked', 'the password did not unlock the machine');
    assert.strictEqual(last('state')?.secure, false);
    console.log('unlocked with the password');
    const before = frames;
    await sleep(2000);
    assert.strictEqual(frames, before, 'pictures carried on after it ended');
  }
  socket.destroy();
  await sleep(1000);
  if (fs.existsSync(`${installed}\\log.txt`)) console.log(fs.readFileSync(`${installed}\\log.txt`, 'utf8'));
  run(exe, ['--remove-quiet']);
  assert.ok(!fs.existsSync(installed), 'not removed');
  console.log('unlock add-on works');
})().catch((err) => {
  console.error(err);
  try { console.error(fs.readFileSync('C:\\Program Files\\Portal Remote Unlock\\log.txt', 'utf8')); } catch { /* none */ }
  process.exit(1);
});
