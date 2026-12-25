// What the home page shows about the PC, and the power buttons.
const os = require('os');
const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');

let before = null;
function cpu() {
  let idle = 0, total = 0;
  for (const c of os.cpus()) {
    idle += c.times.idle;
    total += Object.values(c.times).reduce((a, b) => a + b, 0);
  }
  const last = before || { idle: 0, total: 0 };
  before = { idle, total };
  return total > last.total ? Math.round(100 * (1 - (idle - last.idle) / (total - last.total))) : 0;
}
function info(folder) {
  let disk = null;
  try {
    const s = fs.statfsSync(fs.existsSync(folder) ? folder : os.homedir());
    disk = { free: s.bavail * s.bsize, total: s.blocks * s.bsize };
  } catch { /* not every drive can say */ }
  const release = os.release().split('.');
  const system = process.platform === 'win32' ? `Windows ${Number(release[2]) >= 22000 ? 11 : 10}` : os.type();
  return { name: os.hostname(), system, cpu: cpu(), memory: { free: os.freemem(), total: os.totalmem() }, disk, uptime: Math.round(os.uptime()) };
}

const windows = (...parts) => path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', ...parts);
const POWER = {
  lock: () => [windows('rundll32.exe'), ['user32.dll,LockWorkStation']],
  sleep: () => [windows('WindowsPowerShell', 'v1.0', 'powershell.exe'), ['-NoProfile', '-NonInteractive', '-Command',
    "Add-Type -AssemblyName System.Windows.Forms; [void][System.Windows.Forms.Application]::SetSuspendState('Suspend', $false, $false)"]],
  restart: () => [windows('shutdown.exe'), ['/r', '/t', '5']],
  shutdown: () => [windows('shutdown.exe'), ['/s', '/t', '5']],
};
// Only these four, with nothing from the other device in the command.
function power(action) {
  if (!Object.hasOwn(POWER, action) || process.platform !== 'win32') return Promise.resolve(false);
  const [file, args] = POWER[action]();
  return new Promise((resolve) => execFile(file, args, { windowsHide: true }, (err) => resolve(!err)));
}
module.exports = { info, power, POWER };
