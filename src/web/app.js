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
const options = { trackpad: store('trackpad') === '1', game: false, smooth: store('smooth') === '1' };

let state = {}, ws = null, pc = null, offer = 0, queued = [], monitors = [], monitor = 0, retries = 0, watchdog = 0, poll = 0;
const send = (m) => { if (ws?.readyState === 1) ws.send(JSON.stringify(m)); };
const controls = control({ stage: $('#stage'), video: $('#video'), typing: $('#typing'), send, options });

// --- signing in ---
function show(which, message = '') {
  clearTimeout(poll);
  $('#session').hidden = which !== 'session';
  $('#signin').hidden = which === 'session';
  $('#form').hidden = which !== 'form';
  $('#resume').hidden = which !== 'resume';
  $('#waiting').hidden = which !== 'waiting';
  $('#message').textContent = message;
}
async function home(message) {
  state = await api('/api/state');
  $('#code').hidden = $('#name').hidden = state.known;
  $('#code').required = !state.known;
  show(state.signedIn ? 'resume' : 'form', message || (state.ready === false ? 'NOT SET UP' : ''));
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
    if (out.signedIn) { state = await api('/api/state'); connect(); return; }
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
    if (out.status !== 'approved') return home(out.status === 'denied' ? 'DENIED' : 'TIMED OUT');
    state = await api('/api/state');
    return connect();
  }, 1500);
}
$('#cancel').onclick = () => home();
$('#connect').onclick = () => connect();
$('#signout').onclick = async () => { await api('/api/logout', {}); home(); };

// --- connected ---
function connect() {
  show('session');
  $('#status').textContent = 'CONNECTING';
  clearTimeout(tuck);
  $('#bar').hidden = false;
  drawBar();
  const socket = new WebSocket(`wss://${location.host}/ws`);
  ws = socket;
  let ended = '';
  socket.onopen = () => { send({ t: 'ready' }); if (options.smooth) send({ t: 'mode', mode: 'smooth' }); };
  socket.onmessage = async (e) => {
    const m = JSON.parse(e.data);
    if (m.t === 'offer') await answer(m);
    else if (m.t === 'ice' && m.n === offer) {
      if (pc?.remoteDescription) pc.addIceCandidate(m.candidate).catch(() => {});
      else queued.push(m.candidate);
    } else if (m.t === 'monitors') { monitors = m.list; monitor = m.current; controls.reset(); drawBar(); }
    else if (m.t === 'error') $('#status').textContent = m.message;
    else if (m.t === 'bye') ended = m.reason;
  };
  socket.onclose = async () => {
    if (ws !== socket) return;
    stop();
    if (ended) return home(ended === 'replaced' ? 'ANOTHER DEVICE CONNECTED' : 'DISCONNECTED');
    state = await api('/api/state').catch(() => ({}));
    if (state.signedIn && retries++ < 5) { show('session'); $('#status').textContent = 'RECONNECTING'; setTimeout(connect, 1000); return undefined; }
    return home('CONNECTION LOST').catch(() => show('resume', 'CANNOT REACH THE PC'));
  };
}
async function answer(m) {
  pc?.close();
  offer = m.n;
  queued = [];
  const peer = new RTCPeerConnection();
  pc = peer;
  peer.onicecandidate = (e) => { if (e.candidate) send({ t: 'ice', candidate: e.candidate.toJSON(), n: m.n }); };
  peer.ontrack = (e) => {
    // No buffering: the newest picture matters more than a perfectly even one.
    try { e.receiver.jitterBufferTarget = 0; } catch { /* not supported */ }
    $('#video').srcObject = e.streams[0];
    $('#video').play().catch(() => {});
  };
  await peer.setRemoteDescription({ type: 'offer', sdp: m.sdp });
  if (pc !== peer) return;
  await peer.setLocalDescription(await peer.createAnswer());
  send({ t: 'answer', sdp: peer.localDescription.sdp, n: m.n });
  for (const c of queued.splice(0)) peer.addIceCandidate(c).catch(() => {});
  clearTimeout(watchdog);
  watchdog = setTimeout(() => { if (pc === peer && !['connected', 'completed'].includes(peer.iceConnectionState)) $('#status').textContent = 'NO VIDEO'; }, 12000);
}
// On a wide screen the bar would cover part of the PC, so it tucks away by itself; the handle brings it back.
let tuck = 0;
$('#video').onplaying = () => {
  $('#status').textContent = '';
  retries = 0;
  clearTimeout(tuck);
  if (innerWidth > innerHeight) tuck = setTimeout(() => { $('#bar').hidden = true; }, 5000);
};
$('#bar').addEventListener('pointerdown', () => clearTimeout(tuck));
function stop() {
  clearTimeout(watchdog);
  ws = null;
  pc?.close();
  pc = null;
  $('#video').srcObject = null;
  $('#keys').hidden = true;
  $('#typing').blur();
  if (document.pointerLockElement) document.exitPointerLock();
  if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
  controls.reset();
}
function leave() {
  const socket = ws;
  stop();
  socket?.close();
  home();
}

// --- the bar ---
function item(name, label, onclick, props = {}) {
  return el('button', { type: 'button', ...props, onclick, onmousedown: (e) => e.preventDefault() }, icon(name), el('span', { textContent: label }));
}
function drawBar() {
  const away = state.away && state.away !== location.origin;
  $('#bar').replaceChildren(...[
    item(options.smooth ? 'smooth' : 'sharp', options.smooth ? 'Smooth' : 'Sharp', () => {
      options.smooth = !options.smooth;
      store('smooth', options.smooth ? '1' : '0');
      send({ t: 'mode', mode: options.smooth ? 'smooth' : 'sharp' });
      drawBar();
    }),
    touch
      ? item(options.trackpad ? 'pad' : 'touch', options.trackpad ? 'Trackpad' : 'Touch', () => { options.trackpad = !options.trackpad; store('trackpad', options.trackpad ? '1' : '0'); drawBar(); })
      : item(options.game ? 'game' : 'mouse', options.game ? 'Game mouse' : 'Mouse', () => {
        options.game = !options.game;
        if (!options.game && document.pointerLockElement) document.exitPointerLock();
        drawBar();
      }, { className: options.game ? 'on' : '' }),
    item('keyboard', 'Keyboard', () => { const t = $('#typing'); if (document.activeElement === t) t.blur(); else t.focus(); }),
    item('keys', 'Keys', () => { $('#keys').hidden = !$('#keys').hidden; drawBar(); }, { className: $('#keys').hidden ? '' : 'on' }),
    monitors.length > 1 && item('screen', `Screen ${monitor + 1}`, () => send({ t: 'monitor', i: (monitor + 1) % monitors.length })),
    document.fullscreenEnabled && item('full', 'Full screen', fullscreen),
    away && item('link', 'Remember for away', async () => {
      const out = await api('/api/link', {});
      if (out.link) location.assign(`${state.away}/#link=${out.link}`);
    }),
    item('power', 'Disconnect', async () => { await api('/api/logout', {}); leave(); }, { className: 'danger' }),
  ].filter(Boolean));
}
async function fullscreen() {
  if (document.fullscreenElement) return document.exitFullscreen();
  await document.documentElement.requestFullscreen();
  // Lets Esc, Alt+Tab and the Windows key reach the PC, where the browser allows it.
  navigator.keyboard?.lock?.().catch(() => {});
  return undefined;
}
$('#handle').append(icon('menu'));
$('#handle').onclick = () => {
  clearTimeout(tuck); $('#bar').hidden = !$('#bar').hidden; };

const KEYS = [['Esc', 'Escape'], ['Tab', 'Tab'], ['Ctrl', 'ControlLeft', true], ['Alt', 'AltLeft', true], ['Shift', 'ShiftLeft', true], ['Win', 'MetaLeft', true], ['Del', 'Delete'], ['Enter', 'Enter'],
  ['F2', 'F2'], ['F5', 'F5'], ['F11', 'F11'], ['Home', 'Home'], ['End', 'End'], ['PgUp', 'PageUp'], ['PgDn', 'PageDown'], ['Bksp', 'Backspace'],
  ['Left', 'ArrowLeft'], ['Up', 'ArrowUp'], ['Down', 'ArrowDown'], ['Right', 'ArrowRight']];
const keyButtons = KEYS.map(([label, code, sticky]) => {
  const arrow = code.startsWith('Arrow');
  return el('button', { type: 'button', ariaLabel: label, onmousedown: (e) => e.preventDefault(), onclick: () => (sticky ? controls.latch(code) : controls.press(code)) },
    arrow ? icon(label.toLowerCase()) : document.createTextNode(label));
});
$('#keys').append(...keyButtons);
controls.onLatch(() => KEYS.forEach(([, code], i) => keyButtons[i].classList.toggle('on', controls.latched.has(code))));

// The on-screen keyboard covers part of the page; the picture shrinks to stay above it.
const fit = () => { const v = window.visualViewport; if (v) Object.assign($('#session').style, { height: `${v.height}px`, top: `${v.offsetTop}px` }); };
window.visualViewport?.addEventListener('resize', fit);
window.visualViewport?.addEventListener('scroll', fit);

(async () => {
  const link = /^#link=([0-9a-f]+)$/.exec(location.hash)?.[1];
  if (link) {
    history.replaceState(null, '', '/');
    await api('/api/link/use', { link });
  }
  await home();
})().catch(() => show('form', 'CANNOT REACH THE PC'));
