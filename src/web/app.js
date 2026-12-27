const $ = (s) => document.querySelector(s);
const el = (tag, props = {}, ...kids) => {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...kids.filter(Boolean));
  return node;
};
const api = async (path, body) => {
  const res = await fetch(path, body === undefined ? { cache: 'no-store' } : { method: 'POST', headers: { 'X-Portal': '1' }, body: JSON.stringify(body) });
  const data = await res.json().catch(() => ({}));
  return { ok: res.ok, status: res.status, ...data };
};

const touch = matchMedia('(pointer: coarse)').matches;
const store = (key, value) => {
  try {
    if (value === undefined) return localStorage.getItem(key);
    localStorage.setItem(key, value);
  } catch { /* private browsing */ }
  return null;
};
const options = { trackpad: store('trackpad') === '1', game: false };
let mouseButtons = touch && store('buttons') !== '0';

// Picture and sound, remembered on this device.
const PRESETS = { sharp: { height: 0, mbps: 20 }, balanced: { height: 0, mbps: 15 }, smooth: { height: 1080, mbps: 15 } };
const quality = { preset: 'sharp', height: 0, fps: 60, mbps: 20, sound: true, speakers: true, sharpen: true };
try { Object.assign(quality, JSON.parse(store('quality') || '{}')); } catch { /* start fresh */ }
// The speeds the modes used to start with were high enough to make the picture fall behind on wifi.
if (!store('speeds') && quality.mbps === { sharp: 40, balanced: 25, smooth: 20 }[quality.preset]) quality.mbps = PRESETS[quality.preset].mbps;
store('speeds', '2');
let muted = store('muted') === '1', ownPointer = store('pointer') === '1', stretch = store('stretch') === '1', cleaner = store('cleaner') !== '0', showStats = store('stats') === '1', panel = '', noSound = false;

let state = {}, built = '', heard = 0, ws = null, pc = null, offer = 0, queued = [], monitors = [], monitor = 0, retries = 0, watchdog = 0, poll = 0;
const send = (m) => { if (ws?.readyState === 1) ws.send(JSON.stringify(m)); };
let enlarger = null;
const exact = stills($('#sharp'), () => { fitVideo(); }, () => send({ t: 'sharp-ok' }), (rect) => enlarger?.redraw(rect));
enlarger = upscale($('#upscale'), $('#video'), $('#sharp'));
const controls = control({ stage: $('#stage'), video: $('#video'), over: $('#sharp'), also: $('#upscale'), onPoint: (p) => exact.point(p), typing: $('#typing'), send, options });

// --- signing in ---
let view = 'form';
// Keeps a phone or laptop from dimming and locking while the PC's screen is being watched.
let awake = null, asking = false;
async function stayAwake() {
  if (view !== 'session') { awake?.release().catch(() => {}); awake = null; return; }
  if (asking || (awake && !awake.released) || document.hidden) return;
  asking = true;
  awake = await navigator.wakeLock?.request('screen').catch(() => null);
  asking = false;
  if (view !== 'session') stayAwake();
}
// The browser lets go of it whenever the page is out of sight.
document.addEventListener('visibilitychange', () => stayAwake());

function show(which, message = '') {
  clearTimeout(poll);
  view = which;
  stayAwake();
  $('#session').hidden = which !== 'session';
  $('#home').hidden = which !== 'home';
  $('#signin').hidden = which !== 'form' && which !== 'waiting';
  $('#form').hidden = which !== 'form';
  $('#waiting').hidden = which !== 'waiting';
  $('#message').textContent = message;
}
// Shows the sign-in page, or the home page when this browser is already signed in.
async function start(message) {
  state = await api('/api/state');
  if (state.signedIn) return enter();
  $('#code').hidden = $('#name').hidden = state.known;
  $('#code').required = !state.known;
  return show('form', message || (state.ready === false ? 'NOT SET UP' : ''));
}
function deviceName() {
  const ua = navigator.userAgent;
  return [['iPhone', /iPhone/], ['iPad', /iPad/], ['Android', /Android/], ['Windows PC', /Windows/], ['Mac', /Mac/], ['Linux PC', /Linux/]].find((d) => d[1].test(ua))?.[0] || 'Device';
}
$('#name').value = deviceName();
$('#form').onsubmit = async (e) => {
  e.preventDefault();
  const button = e.submitter || $('#form button');
  button.disabled = true;
  $('#message').textContent = '';
  try {
    const out = await api('/api/login', { password: $('#password').value, code: $('#code').value, name: $('#name').value });
    if (!out.ok) { $('#code').value = ''; $('#message').textContent = out.error || 'NOT ACCEPTED'; return; }
    $('#password').value = $('#code').value = '';
    if (out.signedIn) { await start(); return; }
    $('#number').textContent = out.number;
    show('waiting');
    waitFor(out.pending);
  } catch {
    $('#message').textContent = 'CANNOT REACH THE PC';
  } finally {
    button.disabled = false;
  }
};
function waitFor(pending) {
  poll = setTimeout(async () => {
    const out = await api('/api/pending', { pending }).catch(() => ({ status: 'waiting' }));
    if ($('#waiting').hidden) return;
    if (out.status === 'waiting') return waitFor(pending);
    return start(out.status === 'approved' ? '' : out.status === 'denied' ? 'DENIED' : 'TIMED OUT');
  }, 1500);
}
$('#cancel').onclick = () => start();

// --- connected ---
// The connection is open from the home page on, so the PC shows who is there the whole time.
function enter() {
  show('home');
  open();
}
function open() {
  if (ws) return;
  const socket = new WebSocket(`wss://${location.host}/ws`);
  ws = socket;
  heard = Date.now();
  let ended = '';
  socket.onopen = () => {
    send({ t: 'ping' });
    if (view === 'session') watch(); else fromHome.ready();
  };
  socket.onmessage = async (e) => {
    retries = 0;
    heard = Date.now();
    const m = JSON.parse(e.data);
    if (m.t === 'offer') { if (view === 'session') await answer(m); }
    else if (m.t === 'ice' && m.n === offer) {
      if (pc?.remoteDescription) pc.addIceCandidate(m.candidate).catch(() => {});
      else queued.push(m.candidate);
    } else if (m.t === 'monitors') { monitors = m.list; if (m.current !== monitor) controls.fit(); monitor = m.current; controls.release(); drawBar(); fromHome.monitors(); }
    else if (m.t === 'pc-stats') pcStats = m;
    else if (m.t === 'sharp') { if (view === 'session') exact.draw(m); }
    else if (m.t === 'sharp-gone') exact.gone(m);
    else if (m.t === 'sharp-reset') exact.reset();
    else if (m.t === 'error') $('#status').textContent = m.message;
    else if (m.t === 'bye') ended = m.reason;
    else if (m.t === 'home') { if (view === 'session') back(); }
    else if (m.t === 'clip') { const box = $(view === 'session' ? '#clip' : '#homeclip textarea'); if (box) { box.value = m.s; box.select(); navigator.clipboard?.writeText(m.s).catch(() => {}); note('RECEIVED'); } }
    else if (m.t === 'clip-done') note('SENT');
    else if (m.t === 'nosound') { noSound = true; drawBar(); }
    else if (m.t === 'pong') {
      // There and back through the same path the mouse and keyboard take.
      if (m.at) controlsMs = Math.round(performance.now() - m.at);
      // The PC has been updated since this page was opened, so the page is fetched again.
      if (built && m.version && m.version !== built) location.reload();
      built = built || m.version || '';
    } else fromHome.message(m);
  };
  socket.onclose = () => {
    if (ws !== socket) return;
    ws = null;
    closeScreen();
    fromHome.lost();
    if (ended) start(ended === 'replaced' ? 'ANOTHER DEVICE CONNECTED' : 'DISCONNECTED').then(() => ended === 'replaced' && stayOut());
    else reconnect();
  };
}
// Keeps trying while the PC cannot be reached, and only asks to sign in again when the PC says so.
async function reconnect() {
  if (view !== 'home' && view !== 'session') return;
  if (view === 'session') $('#status').textContent = 'RECONNECTING';
  const now = await api('/api/state').catch(() => null);
  if (ws || (view !== 'home' && view !== 'session')) return;
  if (now?.ok && !now.signedIn) { start('SIGNED OUT'); return; }
  if (now?.ok) { state = now; open(); return; }
  if (retries++ < 40) setTimeout(reconnect, Math.min(5000, 1000 * retries));
  else show('form', 'CANNOT REACH THE PC');
}
// A connection can die without either end being told, mostly over mobile and away from home.
setInterval(() => {
  if (!ws || ws.readyState !== 1 || (view !== 'home' && view !== 'session')) return;
  if (!document.hidden && Date.now() - heard > 20000) {
    const socket = ws;
    ws = null;
    socket.close();
    closeScreen();
    fromHome.lost();
    reconnect();
  } else send({ t: 'ping' });
}, 4000);
// The same for the picture: when nothing has arrived for a while it is set up again.
let flow = { bytes: 0, at: 0 };
function restart() {
  flow = { bytes: 0, at: Date.now() };
  $('#status').textContent = 'RECONNECTING';
  send({ t: 'ready', quality });
}
setInterval(async () => {
  if (view !== 'session' || !pc || document.hidden || ws?.readyState !== 1) { flow.at = Date.now(); return; }
  const peer = pc;
  const report = await peer.getStats().catch(() => null);
  if (pc !== peer || !report) return;
  let bytes = 0;
  for (const r of report.values()) if (r.type === 'inbound-rtp' && r.kind === 'video') bytes = r.bytesReceived;
  if (bytes > flow.bytes || bytes < flow.bytes) {
    flow = { bytes, at: Date.now() };
    if ($('#status').textContent) $('#status').textContent = '';
  } else if (Date.now() - flow.at > (peer.connectionState === 'failed' ? 2000 : 9000)) restart();
}, 2000);
// Another device took over: taking it straight back would leave the two fighting over the PC.
function stayOut() {
  const socket = ws;
  ws = null;
  socket?.close();
  show('form', 'ANOTHER DEVICE CONNECTED');
}

// --- watching the screen ---
function watch() {
  noSound = false;
  flow = { bytes: 0, at: Date.now() };
  $('#status').textContent = 'CONNECTING';
  clearTimeout(tuck);
  $('#bar').hidden = false;
  drawBar();
  send({ t: 'ready', quality });
}
function goToScreen() {
  show('session');
  if (ws?.readyState === 1) watch(); else open();
}
function back() {
  send({ t: 'stop' });
  closeScreen();
  show('home');
  fromHome.ready();
}
async function signOut() {
  const socket = ws;
  ws = null;
  closeScreen();
  socket?.close();
  await api('/api/logout', {}).catch(() => {});
  await start().catch(() => show('form', 'CANNOT REACH THE PC'));
}
async function answer(m) {
  pc?.close();
  exact.reset();
  offer = m.n;
  queued = [];
  const peer = new RTCPeerConnection();
  pc = peer;
  peer.onicecandidate = (e) => { if (e.candidate) send({ t: 'ice', candidate: e.candidate.toJSON(), n: m.n }); };
  const inbound = new MediaStream();
  peer.ontrack = (e) => {
    // No buffering: the newest picture matters more than a perfectly even one.
    try { e.receiver.jitterBufferTarget = 0; } catch { /* not supported */ }
    try { e.receiver.playoutDelayHint = 0; } catch { /* not supported */ }
    inbound.addTrack(e.track);
    $('#video').srcObject = inbound;
    play();
  };
  await peer.setRemoteDescription({ type: 'offer', sdp: m.sdp });
  if (pc !== peer) return;
  const made = await peer.createAnswer();
  // Asks for the sound in stereo.
  made.sdp = made.sdp.replace(/(a=fmtp:\d+ minptime=[^\r\n]*)/g, '$1;stereo=1');
  await peer.setLocalDescription(made);
  send({ t: 'answer', sdp: peer.localDescription.sdp, n: m.n });
  for (const c of queued.splice(0)) peer.addIceCandidate(c).catch(() => {});
  clearTimeout(watchdog);
  watchdog = setTimeout(() => { if (pc === peer && !['connected', 'completed'].includes(peer.iceConnectionState)) $('#status').textContent = 'NO VIDEO'; }, 12000);
}
// On a wide screen the bar would cover part of the PC, so it tucks away by itself; the handle brings it back.
let tuck = 0;
// Browsers may refuse to play sound until the page has been pressed; the picture starts muted then.
function play() {
  const video = $('#video');
  video.muted = muted;
  video.play().catch(() => {
    video.muted = true;
    video.play().catch(() => {});
    drawBar();
  });
}
$('#video').addEventListener('playing', () => fitVideo());
$('#video').onplaying = () => {
  $('#status').textContent = '';
  retries = 0;
  clearTimeout(tuck);
  if (innerWidth > innerHeight) tuck = setTimeout(() => { $('#bar').hidden = true; }, 5000);
};
$('#top').addEventListener('pointerdown', () => clearTimeout(tuck));
function closeScreen() {
  clearTimeout(watchdog);
  clearTimeout(tuck);
  pc?.close();
  pc = null;
  $('#video').srcObject = null;
  enlarger.wanted(false);
  exact.reset();
  $('#keys').hidden = true;
  panel = '';
  drawPanel();
  $('#stats').hidden = true;
  $('#typing').blur();
  if (document.pointerLockElement) document.exitPointerLock();
  if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
  controls.release();
}
// --- a game controller ---
let padMode = store('pad') === 'game' ? 'game' : 'desktop', padFound = false;
const pads = gamepad({ send, mode: () => padMode, active: () => view === 'session' && !document.hidden && document.hasFocus(), found: (yes) => { padFound = yes; drawBar(); } });

// --- the bar ---
function item(name, label, onclick, props = {}) {
  return el('button', { type: 'button', ...props, onclick, onmousedown: (e) => e.preventDefault() }, icon(name), el('span', { textContent: label }));
}
function drawBar() {
  const silent = muted || $('#video').muted;
  const opens = (name, id, label) => item(name, label, () => { panel = panel === id ? '' : id; clearTimeout(tuck); drawPanel(); drawBar(); }, { className: panel === id ? 'on' : '' });
  $('#bar').replaceChildren(...[
    opens('picture', 'picture', 'Picture'),
    item(silent || noSound ? 'muted' : 'sound', noSound ? 'No sound' : silent ? 'Muted' : 'Sound', () => {
      muted = !silent;
      store('muted', muted ? '1' : '0');
      play();
      drawBar();
    }),
    touch
      ? item(options.trackpad ? 'pad' : 'touch', options.trackpad ? 'Trackpad' : 'Touch', () => { options.trackpad = !options.trackpad; store('trackpad', options.trackpad ? '1' : '0'); drawBar(); })
      : item(options.game ? 'game' : 'mouse', options.game ? 'Game mouse' : 'Mouse', () => {
        options.game = !options.game;
        if (!options.game && document.pointerLockElement) document.exitPointerLock();
        drawBar();
      }, { className: options.game ? 'on' : '' }),
    touch && item('mouse', 'Buttons', () => { mouseButtons = !mouseButtons; store('buttons', mouseButtons ? '1' : '0'); drawMouse(); drawBar(); }, { className: mouseButtons ? 'on' : '' }),
    padFound && item('game', padMode === 'game' ? 'Pad: game' : 'Pad: desktop', () => { pads.release(); padMode = padMode === 'game' ? 'desktop' : 'game'; store('pad', padMode); drawBar(); }),
    item('keyboard', 'Keyboard', () => { const t = $('#typing'); if (document.activeElement === t) t.blur(); else t.focus(); }),
    item('keys', 'Keys', () => { $('#keys').hidden = !$('#keys').hidden; drawBar(); }, { className: $('#keys').hidden ? '' : 'on' }),
    item('apps', 'Apps', () => { panel = panel === 'apps' ? '' : 'apps'; clearTimeout(tuck); if (panel) send({ t: 'apps' }); drawPanel(); drawBar(); }, { className: panel === 'apps' ? 'on' : '' }),
    opens('bolt', 'shortcuts', 'Shortcuts'),
    opens('clip', 'clipboard', 'Clipboard'),
    monitors.length > 1 && item('screen', `Screen ${monitor + 1}`, () => send({ t: 'monitor', i: (monitor + 1) % monitors.length })),
    document.fullscreenEnabled && item('full', 'Full screen', fullscreen),
    item('camera', 'Screenshot', screenshot),
    item('close', 'Disconnect', back, { className: 'danger' }),
  ].filter(Boolean));
}

// --- the panels under the bar ---
const note = (text) => { for (const n of document.querySelectorAll('.note')) n.textContent = text; };
// Saves the picture on this device as it is right now.
function screenshot() {
  const video = $('#video');
  if (!video.videoWidth) return;
  const canvas = el('canvas', { width: video.videoWidth, height: video.videoHeight });
  canvas.getContext('2d').drawImage(video, 0, 0);
  canvas.toBlob((blob) => {
    const link = el('a', { href: URL.createObjectURL(blob), download: `PC ${new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')}.png` });
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 10000);
  });
}
function change(next) {
  Object.assign(quality, next);
  store('quality', JSON.stringify(quality));
  send({ t: 'quality', quality });
  drawPanel();
  fromHome.settings();
}
const choices = (label, list, current, pick) => el('div', { className: 'choice' }, el('span', { className: 'label-small', textContent: label }),
  el('div', { className: 'row' }, ...list.map(([value, text]) => el('button', { type: 'button', textContent: text, className: value === current ? 'on' : '', onclick: () => pick(value) }))));
function flip(label, checked, onchange) {
  const input = el('input', { type: 'checkbox', checked, ariaLabel: label });
  input.onchange = () => onchange(input.checked);
  return el('div', { className: 'switch' }, el('span', { className: 'label-small', textContent: label }), el('span', { className: 'toggle-switch' }, input, el('span', { className: 'toggle-slider' })));
}
// The PC's pointer is part of the picture and trails a little, so this device's own is hidden over it.
function pointer() { $('#stage').classList.toggle('solo', !ownPointer); }
pointer();
// Stretching the PC's picture to fill a bigger window blurs it, so by default it is never shown larger than it is.
function fitVideo() {
  const video = $('#video');
  // The PC's own size, so the picture does not shrink when a slow line lowers the video's.
  const sharp = $('#sharp');
  const width = Math.max(video.videoWidth, sharp.width), height = width === sharp.width ? sharp.height : video.videoHeight;
  const unstretched = !stretch && !touch && width;
  for (const node of [video, sharp, $('#upscale')]) {
    node.style.maxWidth = unstretched ? `${width / devicePixelRatio}px` : '';
    node.style.maxHeight = unstretched ? `${height / devicePixelRatio}px` : '';
  }
  // Only when it is really being enlarged, and somebody has not turned it off.
  const stage = $('#stage');
  const times = video.videoWidth && !unstretched ? Math.min(stage.clientWidth / width, stage.clientHeight / height) * devicePixelRatio : 1;
  enlarger?.wanted(cleaner && times > 1.08);
}
$('#video').addEventListener('resize', fitVideo);
window.addEventListener('resize', fitVideo);
function picture() {
  const speed = el('input', { type: 'range', min: 3, max: 80, value: quality.mbps, ariaLabel: 'Speed limit' });
  const shown = el('span', { className: 'label-small', textContent: `Speed limit \u00b7 ${quality.mbps} Mbps` });
  speed.oninput = () => { shown.textContent = `Speed limit \u00b7 ${speed.value} Mbps`; };
  speed.onchange = () => change({ mbps: Number(speed.value) });
  return [
    choices('Mode', [['sharp', 'Sharp'], ['balanced', 'Balanced'], ['smooth', 'Smooth']], quality.preset, (preset) => change({ preset, ...PRESETS[preset] })),
    choices('Resolution', [[0, 'Full'], [1440, '1440p'], [1080, '1080p'], [720, '720p']], quality.height, (height) => change({ height })),
    choices('Frames a second', [[30, '30'], [60, '60']], quality.fps, (fps) => change({ fps })),
    el('div', { className: 'choice' }, shown, speed),
    quality.preset !== 'smooth' && !quality.height && flip('Sharp when still', quality.sharpen, (sharpen) => change({ sharpen })),
    flip('Sound', quality.sound, (sound) => change({ sound })),
    flip('PC speakers', quality.speakers, (speakers) => change({ speakers })),
    !touch && flip('Stretch to fit', stretch, (on) => { stretch = on; store('stretch', on ? '1' : '0'); fitVideo(); }),
    !touch && flip('Cleaner enlarging', cleaner, (on) => { cleaner = on; store('cleaner', on ? '1' : '0'); fitVideo(); }),
    !touch && flip('Second pointer', ownPointer, (on) => { ownPointer = on; store('pointer', on ? '1' : '0'); pointer(); }),
    flip('Stats', showStats, (on) => { showStats = on; store('stats', on ? '1' : '0'); $('#stats').hidden = !on; }),
  ].filter(Boolean);
}
const SHORTCUTS = [['Desktop', 'MetaLeft', 'KeyD'], ['Switch window', 'AltLeft', 'Tab'], ['Close window', 'AltLeft', 'F4'], ['Task Manager', 'ControlLeft', 'ShiftLeft', 'Escape'],
  ['File Explorer', 'MetaLeft', 'KeyE'], ['All windows', 'MetaLeft', 'Tab'], ['Copy', 'ControlLeft', 'KeyC'], ['Paste', 'ControlLeft', 'KeyV'], ['Undo', 'ControlLeft', 'KeyZ'], ['Save', 'ControlLeft', 'KeyS']];
function chord(codes) {
  for (const code of codes) send({ t: 'kd', code });
  for (const code of [...codes].reverse()) send({ t: 'ku', code });
}
const MEDIA = [['previous', 'Previous'], ['play', 'Play or pause'], ['next', 'Next'], ['quieter', 'Quieter'], ['muted', 'Mute', 'mute'], ['louder', 'Louder']];
const mediaButtons = () => MEDIA.map(([name, label, key = name]) => el('button', { type: 'button', ariaLabel: label, title: label, onmousedown: (e) => e.preventDefault(), onclick: () => send({ t: 'media', key }) }, icon(name)));
const shortcuts = () => [el('div', { className: 'media' }, ...mediaButtons()),
  el('div', { className: 'tiles' }, ...SHORTCUTS.map(([label, ...codes]) => el('button', { type: 'button', textContent: label, onmousedown: (e) => e.preventDefault(), onclick: () => chord(codes) })))];
function clipboard(id = 'clip') {
  const box = el('textarea', { id, rows: 4, placeholder: 'TEXT', ariaLabel: 'Clipboard text', maxLength: 100000 });
  return [box, el('div', { className: 'row' },
    el('button', { type: 'button', textContent: 'Send to PC', onclick: () => send({ t: 'clip-set', s: box.value }) }),
    el('button', { type: 'button', textContent: 'Get from PC', onclick: () => send({ t: 'clip-get' }) }),
    el('span', { className: 'note label-small' }))];
}
function drawPanel() {
  // The open windows, to switch between without hunting for the taskbar.
  const make = { picture, shortcuts, clipboard, apps: () => [el('div', { className: 'running' }, ...running.map(runningRow))] }[panel];
  $('#panel').hidden = !make;
  $('#panel').replaceChildren(...(make ? make() : []));
}

// --- numbers about the connection ---
let last = null, pcStats = null, controlsMs = null, frameMs = null;
// How old each frame is by the time it is on this screen: from being captured where the browser can tell,
// and otherwise only from arriving here.
function timeFrame() {
  $('#video').requestVideoFrameCallback?.((_now, f) => {
    const from = f.captureTime ?? f.receiveTime;
    if (from !== undefined) frameMs = { name: f.captureTime === undefined ? 'Shown in' : 'Delay', value: Math.max(0, Math.round(f.expectedDisplayTime - from)) };
  });
}
setInterval(async () => {
  if (!showStats || !pc) { $('#stats').hidden = true; return; }
  send({ t: 'ping', at: performance.now() });
  timeFrame();
  const report = await pc.getStats().catch(() => null);
  if (!report) return;
  let video = null, pair = null;
  for (const r of report.values()) {
    if (r.type === 'inbound-rtp' && r.kind === 'video') video = r;
    if (r.type === 'candidate-pair' && r.nominated) pair = r;
  }
  if (!video) return;
  const before = last && last.id === video.id ? last : null;
  last = { id: video.id, at: video.timestamp, bytes: video.bytesReceived, frames: video.framesDecoded, waited: video.jitterBufferDelay, out: video.jitterBufferEmittedCount, decoding: video.totalDecodeTime };
  if (!before) return;
  const seconds = (video.timestamp - before.at) / 1000;
  if (seconds <= 0) return;
  $('#stats').hidden = false;
  const each = (total, count) => (count > 0 ? Math.round((total / count) * 1000) : null);
  const buffer = each(video.jitterBufferDelay - before.waited, video.jitterBufferEmittedCount - before.out);
  const decode = each(video.totalDecodeTime - before.decoding, video.framesDecoded - before.frames);
  const ms = (name, value) => (value === null || value === undefined ? '' : `${name} ${value} ms`);
  const pcSide = pcStats ? [ms('Encode', pcStats.encode), ms('Queue', pcStats.queue), pcStats.encoder, pcStats.held && pcStats.held !== 'none' ? `Limited: ${pcStats.held}` : ''] : [];
  const timed = frameMs ? `${frameMs.name} ${frameMs.value} ms` : '';
  $('#stats').textContent = [timed, ms('Controls', controlsMs), `${video.frameWidth || 0}\u00d7${video.frameHeight || 0}`, `${Math.round((video.framesDecoded - before.frames) / seconds)} FPS`,
    `${(((video.bytesReceived - before.bytes) * 8) / seconds / 1e6).toFixed(1)} Mbps`, pair?.currentRoundTripTime !== undefined ? `Network ${Math.round(pair.currentRoundTripTime * 1000)} ms` : '', ms('Buffer', buffer), ms('Decode', decode), ...pcSide].filter(Boolean).join(' \u00b7 ');
}, 1000);
async function fullscreen() {
  if (document.fullscreenElement) return document.exitFullscreen();
  await document.documentElement.requestFullscreen();
  // Lets Esc, Alt+Tab and the Windows key reach the PC, where the browser allows it.
  navigator.keyboard?.lock?.().catch(() => {});
  return undefined;
}
$('#handle').append(icon('menu'));
$('#handle').onclick = () => {
  clearTimeout(tuck); $('#bar').hidden = !$('#bar').hidden;
  if ($('#bar').hidden) { panel = ''; drawPanel(); drawBar(); }
};

const KEYS = [['Esc', 'Escape'], ['Tab', 'Tab'], ['Ctrl', 'ControlLeft', true], ['Alt', 'AltLeft', true], ['Shift', 'ShiftLeft', true], ['Win', 'MetaLeft', true], ['Del', 'Delete'], ['Enter', 'Enter'],
  ['F2', 'F2'], ['F5', 'F5'], ['F11', 'F11'], ['Home', 'Home'], ['End', 'End'], ['PgUp', 'PageUp'], ['PgDn', 'PageDown'], ['Bksp', 'Backspace'],
  ['Left', 'ArrowLeft'], ['Up', 'ArrowUp'], ['Down', 'ArrowDown'], ['Right', 'ArrowRight']];
const keyButtons = KEYS.map(([label, code, sticky]) => {
  const arrow = code.startsWith('Arrow');
  return el('button', { type: 'button', ariaLabel: label, onmousedown: (e) => e.preventDefault(), onclick: () => (sticky ? controls.latch(code) : controls.press(code)) },
    arrow ? icon(label.toLowerCase()) : document.createTextNode(label));
});
$('#keys').append(...keyButtons);

// Mouse buttons for fingers. Left and Right stay down for as long as they are touched; Hold keeps the left one down.
function mouseKey(label, content, start, end) {
  const button = el('button', { type: 'button', ariaLabel: label }, content);
  // Keeps the on-screen keyboard open.
  button.addEventListener('touchstart', (e) => e.preventDefault(), { passive: false });
  button.addEventListener('mousedown', (e) => e.preventDefault());
  button.addEventListener('pointerdown', () => { if (!button.disabled) start(); });
  for (const type of ['pointerup', 'pointercancel', 'pointerleave']) button.addEventListener(type, () => end?.());
  button.addEventListener('contextmenu', (e) => e.preventDefault());
  return button;
}
// Held down, scrolling carries on.
let scrolling = 0;
const stopScroll = () => clearTimeout(scrolling);
function scroll(dy, wait = 350) {
  send({ t: 'wh', dx: 0, dy });
  stopScroll();
  scrolling = setTimeout(() => scroll(dy, 90), wait);
}
const leftKey = mouseKey('Left click', document.createTextNode('Left'), () => controls.down(0, 'left'), () => controls.up(0, 'left'));
const holdKey = mouseKey('Hold left button', icon('lock'), () => (controls.held.has('hold') ? controls.up(0, 'hold') : controls.down(0, 'hold')));
const fitKey = mouseKey('Fit screen', icon('full'), () => controls.fit());
const rightKey = mouseKey('Right click', document.createTextNode('Right'), () => controls.down(2, 'right'), () => controls.up(2, 'right'));
$('#mouse').append(leftKey, holdKey, mouseKey('Scroll up', icon('up'), () => scroll(-120), stopScroll),
  mouseKey('Scroll down', icon('down'), () => scroll(120), stopScroll), fitKey, rightKey);
function drawMouse() {
  $('#mouse').hidden = !mouseButtons;
  if (!mouseButtons) { controls.up(0, 'hold'); stopScroll(); }
  leftKey.classList.toggle('on', controls.held.has('left'));
  holdKey.classList.toggle('on', controls.held.has('hold'));
  rightKey.classList.toggle('on', controls.held.has('right'));
  fitKey.disabled = !controls.zoomed();
}
controls.onState(drawMouse);
drawMouse();
controls.onLatch(() => KEYS.forEach(([, code], i) => keyButtons[i].classList.toggle('on', controls.latched.has(code))));

// The on-screen keyboard covers part of the page; the picture shrinks to stay above it.
const fit = () => { const v = window.visualViewport; if (v) Object.assign($('#session').style, { height: `${v.height}px`, top: `${v.offsetTop}px` }); };
window.visualViewport?.addEventListener('resize', fit);
window.visualViewport?.addEventListener('scroll', fit);
