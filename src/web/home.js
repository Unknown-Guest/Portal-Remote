// The home page: what the PC is doing, and what can be done with it without watching its screen.
const size = (n) => {
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let i = 0;
  while (n >= 1024 && i < units.length - 1) { n /= 1024; i++; }
  return `${n < 10 && i ? n.toFixed(1) : Math.round(n)} ${units[i]}`;
};
const span = (seconds) => {
  const d = Math.floor(seconds / 86400), h = Math.floor(seconds / 3600) % 24, m = Math.floor(seconds / 60) % 60;
  return d ? `${d}d ${h}h` : h ? `${h}h ${m}m` : `${m}m`;
};
const label = (button, name, text) => button.replaceChildren(icon(name), el('span', { textContent: text }));
const online = () => ws?.readyState === 1;

function meter(name, percent, text) {
  const fill = el('div');
  fill.style.width = `${Math.min(100, Math.max(0, percent))}%`;
  return el('div', { className: `meter${percent >= 90 ? ' high' : ''}` },
    el('div', { className: 'between label-small' }, el('span', { textContent: name }), el('span', { textContent: text })),
    el('div', { className: 'track' }, fill));
}
function drawInfo(m) {
  $('#pcname').textContent = m.name;
  $('#pcinfo').textContent = `${m.system} \u00b7 On for ${span(m.uptime)}`;
  const used = m.memory.total - m.memory.free;
  $('#meters').replaceChildren(...[
    meter('Processor', m.cpu, `${m.cpu}%`),
    meter('Memory', (100 * used) / m.memory.total, `${size(used)} of ${size(m.memory.total)}`),
    m.disk && meter('Disk', (100 * (m.disk.total - m.disk.free)) / m.disk.total, `${size(m.disk.free)} free`),
  ].filter(Boolean));
}
function drawFiles(list) {
  $('#files').replaceChildren(...list.map((f) => el('a', { className: 'file', href: `/api/file?name=${encodeURIComponent(f.name)}`, download: f.name },
    el('span', { className: 'grow', textContent: f.name }), el('span', { className: 'label-small', textContent: size(f.size) }), icon('download'))));
}

// Sends files one after another, showing how far along each is.
let sending = false;
function upload(file, onprogress) {
  return new Promise((resolve) => {
    const req = new XMLHttpRequest();
    req.open('POST', `/api/upload?name=${encodeURIComponent(file.name)}`);
    req.setRequestHeader('X-Portal', '1');
    req.upload.onprogress = (e) => onprogress(e.total ? e.loaded / e.total : 0);
    req.onload = () => {
      let error = '';
      try { error = req.status === 200 ? '' : JSON.parse(req.responseText).error || 'FAILED'; } catch { error = 'FAILED'; }
      resolve(error);
    };
    req.onerror = req.onabort = () => resolve('FAILED');
    req.send(file);
  });
}
async function sendFiles(list) {
  if (sending || !list.length) return;
  sending = true;
  $('#send').disabled = true;
  // Shown on the home page and over the PC's screen, whichever is being looked at.
  const bars = [$('#progress'), $('#sending')];
  const show_ = (text, width) => { for (const bar of bars) { bar.lastElementChild.textContent = text; bar.firstElementChild.style.width = width; } };
  for (const bar of bars) bar.hidden = false;
  let failed = '';
  for (const file of list) {
    show_(file.name, '0');
    failed = (await upload(file, (done) => show_(file.name, `${done * 100}%`))) || failed;
  }
  show_(failed || 'SENT', failed ? '0' : '100%');
  setTimeout(() => { if (!sending) for (const bar of bars) bar.hidden = true; }, 4000);
  sending = false;
  $('#send').disabled = false;
  send({ t: 'files' });
}

// Files dragged anywhere onto the home page or the PC's screen are sent to the PC.
const carriesFiles = (e) => [...(e.dataTransfer?.types || [])].includes('Files');
let leaving = 0;
window.addEventListener('dragover', (e) => {
  if (!carriesFiles(e)) return;
  // Without this the browser would open a dropped file in place of the page.
  e.preventDefault();
  const welcome = view === 'home' || view === 'session';
  e.dataTransfer.dropEffect = welcome ? 'copy' : 'none';
  clearTimeout(leaving);
  $('#drop').hidden = !welcome;
  // Comes again and again while something is held over the page, and stops when it is taken away.
  leaving = setTimeout(() => { $('#drop').hidden = true; }, 200);
});
window.addEventListener('drop', (e) => {
  if (!carriesFiles(e)) return;
  e.preventDefault();
  $('#drop').hidden = true;
  if (view === 'home' || view === 'session') sendFiles([...e.dataTransfer.files]);
});

// Power buttons ask to be pressed twice.
const POWER = [['lock', 'Lock', 'lock'], ['sleep', 'Sleep', 'sleep'], ['restart', 'Restart', 'refresh'], ['shutdown', 'Shut down', 'power']];
$('#power').replaceChildren(...POWER.map(([action, text, name]) => {
  const button = el('button', { type: 'button', className: 'danger' });
  let armed = 0;
  const rest = () => { clearTimeout(armed); armed = 0; button.classList.remove('armed'); label(button, name, text); };
  button.onclick = () => {
    if (!armed) {
      button.classList.add('armed');
      label(button, 'check', 'Confirm');
      armed = setTimeout(rest, 3000);
      return;
    }
    rest();
    send({ t: 'power', action });
  };
  rest();
  return button;
}));

// --- programs ---
let running = [], installed = [], everything = false;
let pinned = [];
try { pinned = JSON.parse(store('pinned') || '[]'); } catch { /* start with none */ }
const picture_ = (data) => (data ? el('img', { src: data, alt: '' }) : icon('screen'));
// One row for each open window: press it to go to it, or close it with two presses.
function runningRow(w) {
  const close = el('button', { type: 'button', className: 'danger', ariaLabel: `Close ${w.title}`, title: 'Close' }, icon('close'));
  let armed = 0;
  close.onclick = () => {
    if (!armed) {
      close.classList.add('armed');
      close.replaceChildren(icon('check'));
      armed = setTimeout(() => { armed = 0; close.classList.remove('armed'); close.replaceChildren(icon('close')); }, 3000);
      return;
    }
    clearTimeout(armed);
    send({ t: 'app', act: 'close', id: w.id });
  };
  const show = el('button', { type: 'button', className: 'open' }, picture_(w.icon), el('span', { textContent: w.title }));
  show.onclick = () => {
    send({ t: 'app', act: 'focus', id: w.id });
    if (view === 'home') goToScreen();
  };
  return el('div', { className: 'window' }, show, close);
}
function program(a) {
  const pin = el('button', { type: 'button', className: `pin${pinned.includes(a.name) ? ' on' : ''}`, ariaLabel: `Pin ${a.name}`, title: 'Pin' }, icon('pin'));
  pin.onclick = () => {
    pinned = pinned.includes(a.name) ? pinned.filter((n) => n !== a.name) : [...pinned, a.name];
    store('pinned', JSON.stringify(pinned));
    drawPrograms();
  };
  const name = el('span', { textContent: a.name });
  const start = el('button', { type: 'button', className: 'open' }, picture_(a.icon), name);
  start.onclick = () => {
    send({ t: 'app', act: 'start', id: a.id });
    name.textContent = 'STARTING';
    setTimeout(() => { name.textContent = a.name; }, 2500);
  };
  return el('div', { className: 'program' }, start, pin);
}
function drawPrograms() {
  const text = $('#find').value.trim().toLowerCase();
  // Pinned ones first. Without a search only a screenful is shown until asked for the rest.
  const sorted = [...installed].sort((a, b) => pinned.includes(b.name) - pinned.includes(a.name));
  const match = text ? sorted.filter((a) => a.name.toLowerCase().includes(text)) : sorted;
  const shown = text || everything ? match : match.slice(0, Math.max(8, pinned.length));
  $('#programs').replaceChildren(...shown.map(program));
  $('#all').hidden = !!text || installed.length <= 8;
  label($('#all'), 'more', everything ? 'Fewer' : `All ${installed.length}`);
}
function drawRunning() {
  $('#running').replaceChildren(...running.map(runningRow));
  if (panel === 'apps') drawPanel();
}

function drawSettings() {
  const open = !$('#setup').hidden;
  $('#settings').classList.toggle('on', open);
  if (!open) return;
  // The same controls as while watching, without the ones that only make sense then.
  // Statistics, the last one, only mean something while watching.
  $('#setup').replaceChildren(...picture().slice(0, -1));
}
const away = () => state.away && state.away !== location.origin;

// What app.js tells this page.
const fromHome = {
  ready() {
    if (view !== 'home' || !online()) return;
    $('#offline').textContent = '';
    $('#cards').classList.remove('off');
    send({ t: 'info' });
    send({ t: 'preview' });
    send({ t: 'files' });
    send({ t: 'apps' });
  },
  lost() {
    $('#offline').textContent = 'CONNECTION LOST';
    $('#cards').classList.add('off');
  },
  settings: drawSettings,
  monitors() {
    $('#otherscreen').hidden = monitors.length < 2;
    label($('#otherscreen'), 'screen', `Screen ${monitor + 1}`);
  },
  message(m) {
    if (m.t === 'info') drawInfo(m);
    else if (m.t === 'files') drawFiles(m.list);
    else if (m.t === 'preview') { $('#still').src = `data:image/jpeg;base64,${m.data}`; $('#still').hidden = false; }
    else if (m.t === 'apps') {
      running = m.running;
      if (m.installed) { installed = m.installed; drawPrograms(); }
      drawRunning();
    } else if (m.t === 'power-failed' || m.t === 'app-failed') $('#offline').textContent = 'THAT DID NOT WORK';
  },
};

for (const h of document.querySelectorAll('h2[data-icon]')) h.prepend(icon(h.dataset.icon));
label($('#leave'), 'logout', 'Log out');
$('#drop').append(icon('upload'));
label($('#connect'), 'screen', 'Control screen');
label($('#again'), 'refresh', 'Refresh');
label($('#settings'), 'picture', 'Picture');
label($('#send'), 'upload', 'Send file');
$('#leave').onclick = signOut;
$('#connect').onclick = goToScreen;
$('#preview').onclick = goToScreen;
$('#again').onclick = () => { $('#offline').textContent = ''; send({ t: 'preview' }); send({ t: 'info' }); send({ t: 'files' }); send({ t: 'apps' }); };
$('#find').oninput = drawPrograms;
$('#all').onclick = () => { everything = !everything; drawPrograms(); };
$('#otherscreen').onclick = () => send({ t: 'monitor', i: (monitor + 1) % monitors.length });
$('#settings').onclick = () => { $('#setup').hidden = !$('#setup').hidden; drawSettings(); };
$('#send').onclick = () => $('#pick').click();
$('#pick').onchange = async (e) => { await sendFiles([...e.target.files]); e.target.value = ''; };
$('#media').append(...mediaButtons());
$('#homeclip').append(...clipboard('homeclip-text'));
setInterval(() => { if (view === 'home' && !document.hidden) send({ t: 'info' }); }, 3000);

(async () => {
  const link = /^#link=([0-9a-f]+)$/.exec(location.hash)?.[1];
  if (link) {
    history.replaceState(null, '', '/');
    await api('/api/link/use', { link });
  }
  await start();
  // Offered when this page was opened at home and the PC also has an address for away.
  if (away()) {
    const button = el('button', { type: 'button', onclick: async () => {
      const out = await api('/api/link', {});
      if (out.link) location.assign(`${state.away}/#link=${out.link}`);
    } });
    label(button, 'link', 'Remember for away');
    $('#screen .row').append(button);
  }
})().catch(() => show('form', 'CANNOT REACH THE PC'));
