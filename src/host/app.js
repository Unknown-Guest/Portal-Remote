const $ = (s) => document.querySelector(s);
const call = (name, ...args) => window.host.call(name, ...args);
let state = null, view = 'home', enrol = null, shown = '';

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
const card = (title, ...kids) => el('section', { className: 'card' }, el('h2', {}, title), ...kids);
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
  main.replaceChildren(el('div', { className: 'setup' }, authenticatorForm(() => draw(true))));
}

// --- the normal page ---
function home() {
  const s = state;
  const busy = !!s.connected;
  const port = el('input', { type: 'number', className: 'short', value: s.port, ariaLabel: 'Port', disabled: busy });
  const save = (change) => call('settings', { enabled: s.enabled, outside: s.outside, trusted: s.trusted, port: s.port, ...change });
  port.onchange = safely(async () => { await save({ port: port.value }); await draw(true); });
  const address = (label, url) => (url ? item(el('span', { className: 'value' }, url), label, btn('link', 'Copy', () => call('copy', url))) : null);

  const connected = busy && el('section', { className: 'card wide alert' }, el('h2', {}, 'Connected'),
    item(el('span', {}, `${s.connected.name} \u00b7 ${s.connected.ip}`), `since ${when(s.connected.since)}`, btn('close', 'Disconnect', async () => { await call('disconnect'); }, { className: 'danger' })));

  const access = card('Remote access',
    item(el('span', {}, el('span', { className: `dot${s.on ? ' on' : ''}` }), ` ${s.on ? 'ON' : 'OFF'}`), null, toggle(s.enabled, (enabled) => save({ enabled }), 'Remote access', busy)),
    item('Outside your network', null, toggle(s.outside, (outside) => save({ outside }), 'Outside your network', busy)),
    item('Trusted certificate', s.trust === 'GETTING' ? 'Getting' : s.trustedUntil ? `Until ${when(s.trustedUntil)}` : null, toggle(s.trusted, (trusted) => save({ trusted }), 'Trusted certificate', busy || !s.outside)),
    s.trusted && s.trustedError ? el('div', { className: 'error' }, s.trustedError) : null,
    item('Port', null, port),
    item('Start with Windows', null, toggle(s.startup, (on) => call('startup', on), 'Start with Windows', busy)),
    s.error ? el('div', { className: 'error' }, s.error) : null);

  const addresses = card('Address',
    address('Home', s.home), address('Away', s.away),
    s.outside && s.routerError ? item(el('span', { className: 'bad' }, s.routerError), 'Away') : null,
    !s.home ? el('div', { className: 'empty' }, 'Off') : null,
    s.fingerprint && s.on ? item(el('span', { className: 'print' }, s.fingerprint), 'Certificate') : null);

  const devices = card('Devices', s.devices.length
    ? s.devices.map((d) => item(el('span', {}, d.name), `${d.ip} \u00b7 ${when(d.seen)}`, btn('trash', 'Remove', () => confirmRemove(d), { className: 'danger', disabled: busy })))
    : el('div', { className: 'empty' }, 'None'));

  const security = card('Security',
    item('Password', null, btn('key', 'Change', () => changePassword(), { disabled: busy })),
    item('Authenticator', null, btn('refresh', 'Replace', () => changeAuthenticator(), { disabled: busy })),
    item('Version', `${s.update.version}${s.update.status ? ` \u00b7 ${s.update.status}` : ''}`,
      s.update.ready ? btn('refresh', 'Restart and update', () => call('updateInstall'), { disabled: busy }) : btn('refresh', 'Check', async () => { await call('updateCheck'); await draw(true); })));

  const log = el('section', { className: 'card wide' }, el('h2', {}, 'Sign-ins'), s.signins.length
    ? s.signins.slice(0, 10).map((x) => item(el('span', { className: x.result === 'wrong' || x.result === 'denied' ? 'bad' : '' }, `${x.name} \u00b7 ${x.result.toUpperCase()}`), `${x.ip} \u00b7 ${when(x.time)}`))
    : el('div', { className: 'empty' }, 'None'));

  $('#main').replaceChildren(el('div', { className: 'grid' }, connected, access, addresses, devices, security, log));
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
