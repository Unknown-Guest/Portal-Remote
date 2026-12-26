// The programs that can be started, and the ones that are open. The other device only ever names
// something from these lists by an id, so it cannot ask for a file or command of its own.
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');

const SHORTCUT = /\.(lnk|url|appref-ms)$/i;
const DULL = /uninstall|read ?me|release notes|\bhelp\b|licen[cs]e|documentation|website|\bmanual\b|on the web/i;

// The Start menu and the desktop, for this person and for everyone.
function places(env = process.env) {
  const start = ['Microsoft', 'Windows', 'Start Menu', 'Programs'];
  return [
    env.APPDATA && path.join(env.APPDATA, ...start),
    env.ProgramData && path.join(env.ProgramData, ...start),
    path.join(os.homedir(), 'Desktop'),
    env.PUBLIC && path.join(env.PUBLIC, 'Desktop'),
  ].filter(Boolean);
}
function scan(roots) {
  const found = new Map();
  const walk = (dir, depth) => {
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) { if (depth < 3) walk(full, depth + 1); continue; }
      if (!SHORTCUT.test(entry.name)) continue;
      const name = entry.name.replace(SHORTCUT, '');
      if (DULL.test(name) || found.has(name.toLowerCase())) continue;
      found.set(name.toLowerCase(), { id: crypto.createHash('sha1').update(full).digest('hex').slice(0, 12), name, path: full });
    }
  };
  for (const root of roots) walk(root, 0);
  return [...found.values()].sort((a, b) => a.name.localeCompare(b.name)).slice(0, 400);
}

class Apps {
  // windows: the open ones (core/windows.js). open: starts a shortcut. icon: a picture for a file.
  constructor({ windows, open, icon, roots = places(), own = process.pid }) {
    Object.assign(this, { windows, open, icon, roots, own });
    this.installed = [];
    this.icons = new Map();
  }
  async picture(file) {
    if (!file) return '';
    if (!this.icons.has(file)) this.icons.set(file, await this.icon(file).catch(() => ''));
    return this.icons.get(file);
  }
  async running() {
    const list = this.windows.list().filter((w) => w.pid !== this.own).slice(0, 60);
    return Promise.all(list.map(async (w) => ({ id: w.id, title: w.title, icon: await this.picture(w.path) })));
  }
  async startable() {
    this.installed = scan(this.roots);
    return Promise.all(this.installed.map(async (a) => ({ id: a.id, name: a.name, icon: await this.picture(a.path) })));
  }
  async start(id) {
    const app = this.installed.find((a) => a.id === id);
    return !!app && !(await this.open(app.path)); // opening answers with what went wrong, or nothing
  }
  focus(id) { return this.windows.focus(id); }
  close(id) { return this.windows.close(id); }
}
module.exports = { Apps, scan, places };
