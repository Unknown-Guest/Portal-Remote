// The one folder on the PC that files can be sent to and fetched from. Nothing outside it can be reached.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { pipeline } = require('stream/promises');
const { Transform } = require('stream');

const LIMIT = 4 * 1024 ** 3;

function safeName(name) {
  let out = String(name || '').replace(/[\u0000-\u001f\u007f\\/:*?"<>|\u202a-\u202e\u2066-\u2069]/g, '').replace(/^[.\s]+|[.\s]+$/g, '');
  if (/^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(out)) out = `_${out}`;
  if (out.length > 120) { const ext = path.extname(out).slice(0, 20); out = out.slice(0, 120 - ext.length) + ext; }
  return out || 'file';
}

class Files {
  constructor(dir, limit = LIMIT) {
    this.dir = dir;
    this.limit = limit;
  }
  // Newest first. Folders, links and half-arrived files are left out.
  list() {
    let names;
    try { names = fs.readdirSync(this.dir); } catch { return []; }
    return names.flatMap((name) => {
      if (name.startsWith('.')) return [];
      try {
        const s = fs.lstatSync(path.join(this.dir, name));
        return s.isFile() ? [{ name, size: s.size, at: Math.round(s.mtimeMs) }] : [];
      } catch { return []; }
    }).sort((a, b) => b.at - a.at).slice(0, 200);
  }
  find(name) {
    const file = this.list().find((f) => f.name === name);
    return file ? { ...file, path: path.join(this.dir, file.name) } : null;
  }
  // Never replaces a file that is already there.
  free(name) {
    const ext = path.extname(name), base = name.slice(0, name.length - ext.length);
    for (let i = 1; ; i++) {
      const next = i === 1 ? name : `${base} (${i})${ext}`;
      if (!fs.existsSync(path.join(this.dir, next))) return next;
    }
  }
  async save(name, stream) {
    fs.mkdirSync(this.dir, { recursive: true });
    const part = path.join(this.dir, `.${crypto.randomBytes(8).toString('hex')}.part`);
    let size = 0;
    const { limit } = this;
    const count = new Transform({
      transform(chunk, _enc, done) {
        size += chunk.length;
        done(size > limit ? new Error('TOO LARGE') : null, chunk);
      },
    });
    try {
      await pipeline(stream, count, fs.createWriteStream(part, { flags: 'wx' }));
      const final = this.free(safeName(name));
      fs.renameSync(part, path.join(this.dir, final));
      return final;
    } catch (err) {
      fs.rmSync(part, { force: true });
      throw err;
    }
  }
}
module.exports = { Files, safeName };
