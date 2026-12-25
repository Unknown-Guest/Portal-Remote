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
  const bar = $('#progress'), fill = bar.firstElementChild, text = bar.lastElementChild;
  bar.hidden = false;
  let failed = '';
  for (const file of list) {
    text.textContent = file.name;
    failed = (await upload(file, (done) => { fill.style.width = `${done * 100}%`; })) || failed;
  }
  fill.style.width = failed ? '0' : '100%';
  text.textContent = failed || 'SENT';
  setTimeout(() => { if (!sending) bar.hidden = true; }, 4000);
  sending = false;
  $('#send').disabled = false;
  send({ t: 'files' });
}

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
    else if (m.t === 'power-failed') $('#offline').textContent = 'THAT DID NOT WORK';
  },
};

for (const h of document.querySelectorAll('h2[data-icon]')) h.prepend(icon(h.dataset.icon));
label($('#leave'), 'power', 'Disconnect');
label($('#connect'), 'screen', 'Control screen');
label($('#again'), 'refresh', 'Refresh');
label($('#settings'), 'picture', 'Picture');
label($('#send'), 'upload', 'Send file');
$('#leave').onclick = signOut;
$('#connect').onclick = goToScreen;
$('#preview').onclick = goToScreen;
$('#again').onclick = () => { send({ t: 'preview' }); send({ t: 'info' }); send({ t: 'files' }); };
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
