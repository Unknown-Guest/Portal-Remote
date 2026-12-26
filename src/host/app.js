const $ = (s) => document.querySelector(s);
const call = (name, ...args) => window.host.call(name, ...args);
let state = null, tab = 'overview', enrol = null, shown = '';

// Text is always added as text, never as HTML: device names come from other machines.
function el(tag, props = {}, ...kids) {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...kids.flat().filter((k) => k !== null && k !== false && k !== undefined));
  return node;
}
function toast(message) {
  const t = $('#toast');
  t.textContent = message;
  t.hidden = false;
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => (t.hidden = true), 6000);
}
const safely = (fn) => async (e) => {
  e?.preventDefault?.();
  try { await fn(e); } catch (err) { toast(err.message); }
};
const btn = (name, label, onclick, props = {}) => el('button', { type: 'button', ...props, onclick: safely(onclick) }, icon(name), el('span', {}, label));
const card = (name, title, ...kids) => el('section', { className: 'card' }, el('h2', {}, icon(name), title), ...kids);
const item = (main, small, ...side) => el('div', { className: 'item' }, el('div', { className: 'grow' }, main, small ? el('small', {}, small) : null), ...side);
const when = (t) => new Date(t).toLocaleString([], { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
function toggle(checked, onchange, label, disabled = false) {
  const input = el('input', { type: 'checkbox', checked, disabled, ariaLabel: label });
  input.onchange = safely(async () => { try { await onchange(input.checked); } finally { await draw(true); } });
  return el('span', { className: 'toggle-switch' }, input, el('span', { className: 'toggle-slider' }));
}
function modal(...kids) {
  $('#modal').replaceChildren(el('div', { className: 'box' }, ...kids));
  $('#modal').hidden = false;
}
const closeModal = () => { $('#modal').hidden = true; shown = ''; };

// --- first run, and changing the password or authenticator later ---
function passwordForm(title, done) {
  const first = el('input', { type: 'password', placeholder: 'PASSWORD', ariaLabel: 'Password', autocomplete: 'new-password' });
  const again = el('input', { type: 'password', placeholder: 'REPEAT PASSWORD', ariaLabel: 'Repeat password', autocomplete: 'new-password' });
  const form = el('form', { className: 'panel' }, el('h2', {}, title), first, again, el('button', { type: 'submit', className: 'primary' }, 'Save'));
  form.onsubmit = safely(async () => {
    if (first.value !== again.value) throw new Error('The passwords do not match');
    await call('password', first.value);
    await done();
  });
  return form;
}
function authenticatorForm(done) {
  const code = el('input', { inputMode: 'numeric', maxLength: 7, placeholder: 'CODE', ariaLabel: 'Code' });
  const qr = el('div', { className: 'qr' });
  qr.innerHTML = enrol.svg; // drawn by this app from its own secret
  const form = el('form', { className: 'panel' }, el('h2', {}, 'Authenticator'), el('div', { className: 'row', style: 'justify-content:center' }, qr),
    el('div', { className: 'value', style: 'text-align:center' }, enrol.secret.match(/.{1,4}/g).join(' ')), code, el('button', { type: 'submit', className: 'primary' }, 'Confirm'));
  form.onsubmit = safely(async () => {
    await call('authenticatorConfirm', code.value);
    enrol = null;
    await done();
  });
  return form;
}
async function setup() {
  const main = $('#main');
  if (!state.hasPassword) {
    main.replaceChildren(el('div', { className: 'setup' }, passwordForm('New password', () => draw(true))));
    return;
  }
  enrol ||= await call('authenticatorStart');
  main.replaceChildren(el('div', { className: 'setup' }, authenticatorForm(() => { tab = 'guide'; return draw(true); })));
}

// --- the normal pages ---
const save = (change) => call('settings', { enabled: state.enabled, outside: state.outside, trusted: state.trusted, port: state.port, ...change });
const portal = (...kids) => el('div', { className: 'gate' }, el('div', { className: 'portal', ariaHidden: 'true' }, ...[1, 2, 3, 4, 5].map(() => el('i'))), el('div', { className: 'inside' }, ...kids));

// The top of the first page: whether the PC can be reached, or who is using it.
function status() {
  const s = state;
  if (s.connected) {
    return el('section', { className: 'hero alert' }, portal(el('strong', {}, 'Live')),
      el('div', { className: 'grow' }, el('h2', {}, 'Connected'), el('div', { className: 'who' }, s.connected.name), el('small', {}, `${s.connected.ip} \u00b7 since ${when(s.connected.since)}`),
        btn('close', 'Disconnect', async () => { await call('disconnect'); }, { className: 'danger big' })));
  }
  return el('section', { className: `hero${s.on ? '' : ' dim'}` }, portal(el('strong', {}, s.on ? 'On' : 'Off')),
    el('div', { className: 'grow' }, el('h2', {}, 'Remote access'), el('div', { className: 'who' }, s.on ? 'Ready' : 'Off'),
      item('Reachable', null, toggle(s.enabled, (enabled) => save({ enabled }), 'Remote access')),
      item('Outside your network', null, toggle(s.outside, (outside) => save({ outside }), 'Outside your network')),
      s.error ? el('div', { className: 'error' }, s.error) : null));
}
function address(label, url, code, ...below) {
  const qr = el('div', { className: 'code' });
  qr.innerHTML = code || ''; // drawn by this app from its own address
  return el('section', { className: 'card address' }, el('h2', {}, icon('link'), label),
    url ? el('div', { className: 'row' }, qr, el('div', { className: 'grow stack' }, el('div', { className: 'value' }, url), btn('link', 'Copy', () => call('copy', url))))
      : el('div', { className: 'empty' }, 'Off'),
    ...below);
}
// One step of a guide. A finished one shows a tick in place of its number.
function step(n, text, done, ...side) {
  return el('div', { className: `item step${done ? ' done' : ''}` }, el('span', { className: 'num' }, done ? icon('check') : String(n)), el('div', { className: 'grow' }, ...[text].flat()), ...side);
}
const value = (text) => el('div', { className: 'value' }, text);

const PAGES = {
  overview() {
    const s = state;
    // When the router will not open the ports itself, these are what to forward, and where to.
    const byHand = s.outside && s.routerError ? [el('div', { className: 'error' }, s.routerError),
      ...s.forward.map((port) => el('div', { className: 'forward' }, el('span', {}, port), el('span', {}, s.lanIp))),
      btn('refresh', 'Try again', async () => { await call('retry'); await draw(true); }, { disabled: !!s.connected })] : [];
    return [status(), el('div', { className: 'grid' }, address('Home', s.home, s.qr.home), address('Away', s.away, s.qr.away, ...byHand))];
  },
  guide() {
    const s = state;
    const busy = !!s.connected;
    const paired = s.devices.length > 0;
    const copy = (url) => (url ? btn('link', 'Copy', () => call('copy', url)) : null);
    return [
      card('devices', 'Connect a device',
        step(1, ['Open on your phone or other computer', s.home ? value(s.home) : value('Turn on Reachable first')], paired, copy(s.home)),
        step(2, 'Browser warning: Advanced, then Continue', paired),
        step(3, 'Sign in with your password and authenticator code', paired),
        step(4, 'Press Allow on this PC', paired)),
      card('link', 'Away from home',
        step(1, 'Turn on Outside your network', !!s.away, toggle(s.outside, (outside) => save({ outside }), 'Outside your network', busy)),
        step(2, s.routerError ? ['In your router, turn on UPnP or forward to this PC', value(s.lanIp), ...s.forward.map(value)] : 'Router opens the ports', !!s.away && !s.routerError,
          s.outside && s.routerError ? btn('refresh', 'Try again', async () => { await call('retry'); await draw(true); }, { disabled: busy }) : null),
        step(3, ['On mobile data, open', value(s.away || 'Shown after step 1')], false, copy(s.away))),
      card('lock', 'Lock screen and admin pop-ups',
        step(1, 'Download PortalRemoteUnlock.exe', s.addon, btn(s.addon ? 'sliders' : 'download', s.addon ? 'Manage' : 'Download', () => call('addon'), { disabled: busy })),
        step(2, 'Open it and choose Yes. If Windows blocks it: More info, then Run anyway', s.addon),
        step(3, 'Press Install', s.addon),
        step(4, 'In your authenticator app, add a new entry with the setup key', s.addon),
        step(5, 'Type the new code and press Confirm', s.addon),
        step(6, 'When the PC is locked, type that code on your device and press Unlock', false)),
    ];
  },
  devices() {
    const busy = !!state.connected;
    return [card('devices', 'Devices', state.devices.length
      ? state.devices.map((d) => item(el('span', {}, d.name), `${d.ip} \u00b7 ${when(d.seen)}`, btn('trash', 'Remove', () => confirmRemove(d), { className: 'danger', disabled: busy })))
      : el('div', { className: 'empty' }, 'None'))];
  },
  activity() {
    return [card('activity', 'Sign-ins', state.signins.length
      ? state.signins.slice(0, 30).map((x) => item(el('span', { className: x.result === 'wrong' || x.result === 'denied' ? 'bad' : '' }, `${x.name} \u00b7 ${x.result.toUpperCase()}`), `${x.ip} \u00b7 ${when(x.time)}`))
      : el('div', { className: 'empty' }, 'None'))];
  },
  settings() {
    const s = state;
    const busy = !!s.connected;
    const port = el('input', { type: 'number', className: 'short', value: s.port, ariaLabel: 'Port', disabled: busy });
    port.onchange = safely(async () => { await save({ port: port.value }); await draw(true); });
    return [
      card('sliders', 'Access',
        item('Start with Windows', null, toggle(s.startup, (on) => call('startup', on), 'Start with Windows', busy)),
        item('Trusted certificate', s.trust === 'GETTING' ? 'Getting' : s.trustedUntil ? `Until ${when(s.trustedUntil)}` : null, toggle(s.trusted, (trusted) => save({ trusted }), 'Trusted certificate', busy || !s.outside)),
        s.trusted && s.trustedError ? el('div', { className: 'error' }, s.trustedError) : null,
        item('Port', null, port),
        item('Files', null, btn('folder', 'Open', () => call('folder'))),
        s.fingerprint && s.on ? item(el('span', { className: 'print' }, s.fingerprint), 'Certificate') : null),
      card('key', 'Security',
        item('Password', null, btn('key', 'Change', () => changePassword(), { disabled: busy })),
        item('Authenticator', null, btn('refresh', 'Replace', () => changeAuthenticator(), { disabled: busy })),
        item('Lock screen', s.addon ? 'On' : 'Off', btn(s.addon ? 'sliders' : 'download', s.addon ? 'Manage' : 'Add', () => call('addon'), { disabled: busy })),
        item('Version', `${s.update.version}${s.update.status ? ` \u00b7 ${s.update.status}` : ''}`,
          s.update.ready ? btn('refresh', 'Restart and update', () => call('updateInstall'), { disabled: busy }) : btn('refresh', 'Check', async () => { await call('updateCheck'); await draw(true); }))),
    ];
  },
};
const TABS = [['overview', 'Overview', 'overview'], ['guide', 'Guide', 'guide'], ['devices', 'Devices', 'devices'], ['activity', 'Activity', 'activity'], ['settings', 'Settings', 'sliders']];
function home() {
  const nav = $('#nav');
  nav.hidden = false;
  nav.replaceChildren(...TABS.map(([id, label, name]) => btn(name, label, async () => { tab = id; await draw(true); $('#main').scrollTop = 0; }, { className: tab === id ? 'on' : '', ariaLabel: label })));
  // Who is connected, and the way to end it, show on every page.
  const banner = state.connected && tab !== 'overview'
    ? el('div', { className: 'banner' }, el('span', { className: 'dot live' }), el('span', { className: 'grow' }, `${state.connected.name} \u00b7 ${state.connected.ip}`),
      btn('close', 'Disconnect', async () => { await call('disconnect'); }, { className: 'danger' })) : null;
  $('#main').replaceChildren(...[banner, ...PAGES[tab]()].filter(Boolean));
}
function confirmRemove(device) {
  modal(el('h2', {}, `Remove ${device.name}?`), el('div', { className: 'row' }, btn('close', 'Cancel', closeModal),
    btn('trash', 'Remove', async () => { await call('removeDevice', device.id); closeModal(); await draw(true); }, { className: 'danger' })));
}
function changePassword() {
  modal(passwordForm('New password', async () => { closeModal(); await draw(true); }), btn('close', 'Cancel', closeModal));
}
async function changeAuthenticator() {
  enrol = await call('authenticatorStart');
  modal(authenticatorForm(async () => { closeModal(); await draw(true); }), btn('close', 'Cancel', () => { enrol = null; closeModal(); }));
}
// A new device asking to be let in.
function request(p) {
  shown = p.id;
  const answer = (allow) => async () => { await call('answer', p.id, allow); closeModal(); await draw(true); };
  modal(el('h2', {}, 'New device'), el('div', { className: 'number' }, p.number), item(el('span', {}, p.name), p.ip),
    el('div', { className: 'row' }, btn('close', 'Deny', answer(false), { className: 'danger' }), btn('check', 'Allow', answer(true), { disabled: !!state.connected })),
    state.connected ? btn('power', 'Disconnect', async () => { await call('disconnect'); shown = ''; await draw(true); }, { className: 'danger' }) : null);
}

let last = '';
async function draw(force = false) {
  state = await call('state');
  $('#sub').textContent = state.connected ? 'Connected' : state.on ? 'Ready' : state.setUp ? 'Off' : 'Setup';
  const waiting = state.pending[0];
  if (waiting && (shown !== waiting.id || force)) request(waiting);
  else if (!waiting && shown) closeModal();
  const next = JSON.stringify({ ...state, pending: null });
  // Redrawing clears what is being typed, so it only happens when something changed.
  if (!force && next === last) return;
  if (!force && !state.setUp && $('#main').firstChild) return;
  last = next;
  if (state.setUp) home();
  else await setup();
}
if (window.host.titlebar) document.body.classList.add('framed');
window.host.on(safely(() => draw()));
setInterval(safely(() => draw()), 5000);
safely(() => draw(true))();
