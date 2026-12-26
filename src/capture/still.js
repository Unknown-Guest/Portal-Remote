// Finds the parts of the screen that have stopped moving. Video throws away colour detail and blurs when the
// connection is slow, so those parts are sent again as exact pictures, and taken back the moment they change.
const TILE = 128;
const WAIT = 350; // how long a part must hold still
const BATCH = 24; // tiles asked for at once
// Exact pictures share the line with the video. Sent all at once they queue in front of it, and the picture falls
// behind, so they are spread out: bytes a second, at home and away.
const PACE = { home: 1.5e6, away: 2.5e5 };

// Where each plane of a frame keeps its bytes: [bytes per pixel across, pixels per row of bytes]
const PLANES = {
  I420: [[1, 1], [0.5, 2], [0.5, 2]], I420A: [[1, 1], [0.5, 2], [0.5, 2], [1, 1]], NV12: [[1, 1], [1, 2]],
  I444: [[1, 1], [1, 1], [1, 1]], RGBA: [[4, 1]], RGBX: [[4, 1]], BGRA: [[4, 1]], BGRX: [[4, 1]],
};

// A number that changes when any byte of the tile does.
function mark(words, bytes, planes, layout, x, y, width, height) {
  let h = 0x811c9dc5;
  for (let p = 0; p < planes.length; p++) {
    const [across, down] = planes[p];
    const { offset, stride } = layout[p];
    const from = Math.floor(x * across);
    const to = Math.floor(Math.min(x + TILE, width) * across);
    for (let row = Math.floor(y / down), end = Math.ceil(Math.min(y + TILE, height) / down); row < end; row++) {
      let i = offset + row * stride + from;
      const stop = offset + row * stride + to;
      while (i < stop && i & 3) h = Math.imul(h ^ bytes[i++], 16777619);
      for (; i + 4 <= stop; i += 4) h = Math.imul(h ^ words[i >> 2], 16777619);
      while (i < stop) h = Math.imul(h ^ bytes[i++], 16777619);
    }
  }
  return h | 0;
}

// Keeps count of which tiles have changed, and which are ready to be sent.
class Tiles {
  constructor(width, height) {
    Object.assign(this, { width, height, across: Math.ceil(width / TILE), down: Math.ceil(height / TILE) });
    this.all = Array.from({ length: this.across * this.down }, () => ({ mark: null, since: 0, sent: false }));
  }
  // Neighbours in a row are joined, so there are fewer pieces to send.
  rects(picked) {
    const out = [];
    for (const i of picked) {
      const x = (i % this.across) * TILE, y = Math.floor(i / this.across) * TILE;
      const w = Math.min(TILE, this.width - x), h = Math.min(TILE, this.height - y);
      const last = out[out.length - 1];
      if (last && last[1] === y && last[0] + last[2] === x && last[2] < TILE * 4) last[2] += w;
      else out.push([x, y, w, h]);
    }
    return out;
  }
  // Of the parts asked for, those that changed while their picture was on its way.
  changed(rects) {
    const out = [];
    for (const [x, y, w] of rects) {
      for (let i = 0; i < Math.ceil(w / TILE); i++) {
        const at = (y / TILE) * this.across + x / TILE + i;
        if (this.all[at] && !this.all[at].sent) out.push(at);
      }
    }
    return this.rects(out);
  }
  // Takes the marks of a new frame; answers with the parts that were sent and have now changed.
  update(marks, now) {
    const gone = [];
    this.all.forEach((tile, i) => {
      if (tile.mark === marks[i]) return;
      tile.mark = marks[i];
      tile.since = now;
      if (tile.sent) { tile.sent = false; gone.push(i); }
    });
    return this.rects(gone);
  }
  // Parts that could not be sent after all are asked for again later.
  later(rects, now) {
    for (const [x, y, w] of rects) {
      for (let i = 0; i < Math.ceil(w / TILE); i++) {
        const tile = this.all[(y / TILE) * this.across + x / TILE + i];
        if (tile) Object.assign(tile, { sent: false, since: now });
      }
    }
  }
  // The parts that have held still long enough and have not been sent.
  ready(now, most = Infinity) {
    const picked = [];
    this.all.forEach((tile, i) => {
      if (picked.length >= most || tile.sent || tile.mark === null || now - tile.since < WAIT) return;
      tile.sent = true;
      picked.push(i);
    });
    return this.rects(picked);
  }
}

// Watches a copy of the picture being sent. say() reports what changed and what is ready.
function watchStill(track, say, away) {
  const copy = track.clone();
  const reader = new MediaStreamTrackProcessor({ track: copy }).readable.getReader();
  let tiles = null, latest = null, busy = false, stopped = false, compared = 0, waiting = 0, quiet = 0, flying = [];
  const bytes = { buffer: null };
  // While much of the screen is moving there is nothing to send, so it is looked at less often.
  let pace = 50;

  async function compare() {
    if (busy || !latest) return;
    busy = true;
    const frame = latest;
    latest = null;
    compared = performance.now();
    try {
      const planes = PLANES[frame.format];
      if (planes) {
        const { width, height } = frame.visibleRect;
        const size = frame.allocationSize();
        if (!bytes.buffer || bytes.buffer.byteLength !== Math.ceil(size / 4) * 4) bytes.buffer = new ArrayBuffer(Math.ceil(size / 4) * 4);
        const view = new Uint8Array(bytes.buffer);
        const layout = await frame.copyTo(view);
        const words = new Uint32Array(bytes.buffer);
        if (!tiles || tiles.width !== width || tiles.height !== height) {
          tiles = new Tiles(width, height);
          say({ t: 'still-reset' });
        }
        const marks = tiles.all.map((_, i) => mark(words, view, planes, layout, (i % tiles.across) * TILE, Math.floor(i / tiles.across) * TILE, width, height));
        const gone = tiles.update(marks, performance.now());
        const moving = tiles.all.filter((t) => performance.now() - t.since < WAIT).length;
        pace = moving > tiles.all.length / 3 ? 200 : 50;
        if (gone.length) say({ t: 'still-gone', width, height, rects: gone });
      }
    } catch { /* a frame that cannot be read is skipped */ }
    frame.close();
    busy = false;
  }
  (async () => {
    for (;;) {
      const { value, done } = await reader.read().catch(() => ({ done: true }));
      if (done || stopped) { value?.close(); break; }
      latest?.close();
      latest = value;
      if (performance.now() - compared >= pace) compare();
    }
  })();
  const timer = setInterval(async () => {
    if (performance.now() - compared >= pace) await compare();
    // One batch at a time, so pictures never pile up on a slow line.
    if (!tiles || busy || performance.now() < Math.max(waiting, quiet)) return;
    const rects = tiles.ready(performance.now(), BATCH);
    if (!rects.length) return;
    waiting = performance.now() + 4000;
    flying = rects;
    say({ t: 'still', width: tiles.width, height: tiles.height, rects });
  }, 50);

  return {
    // The other device has drawn them. Anything that moved in the meantime is taken back again.
    received() {
      waiting = 0;
      const gone = tiles ? tiles.changed(flying) : [];
      flying = [];
      if (gone.length) say({ t: 'still-gone', width: tiles.width, height: tiles.height, rects: gone });
    },
    sent(bytes) { quiet = performance.now() + (bytes / (away ? PACE.away : PACE.home)) * 1000; },
    later(rects) { tiles?.later(rects, performance.now()); waiting = 0; flying = []; },
    stop() {
      stopped = true;
      clearInterval(timer);
      reader.cancel().catch(() => {});
      latest?.close();
      latest = null;
      copy.stop();
    },
  };
}

if (typeof module !== 'undefined') module.exports = { Tiles, mark, TILE, WAIT };
