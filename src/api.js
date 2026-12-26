// What the window on the PC may ask for. While another device is connected it can only be looked at and
// disconnected, so whoever is connected cannot let more devices in or change how the PC is protected.
const ALWAYS = new Set(['state', 'disconnect', 'copy', 'folder']);
const codes = new Map(); // the same address is only drawn once

module.exports = ({ host, updates, QRCode, copy, openFolder, startup, install, addon }) => {
  const actions = {
    state: async () => {
      const state = host.state();
      // A picture of each address, for a phone's camera.
      const qr = {};
      for (const name of ['home', 'away']) {
        const url = state[name];
        if (!url) continue;
        if (!codes.has(url)) codes.set(url, await QRCode.toString(url, { type: 'svg', margin: 1 }));
        qr[name] = codes.get(url);
      }
      return { ...state, qr, startup: startup.get(), update: updates.get() };
    },
    retry: () => host.apply(),
    disconnect: () => host.disconnect(),
    copy: (text) => copy(String(text).slice(0, 300)),
    folder: () => openFolder(),
    password: async (password) => {
      const first = !host.auth.isSetUp();
      await host.auth.setPassword(password);
      if (!first) host.emit('change');
    },
    authenticatorStart: async () => {
      const made = host.auth.startAuthenticator(require('os').hostname());
      return { secret: made.secret, svg: await QRCode.toString(made.uri, { type: 'svg', margin: 1 }) };
    },
    authenticatorConfirm: async (code) => {
      const first = !host.auth.isSetUp();
      host.auth.confirmAuthenticator(code);
      if (first) await host.apply();
    },
    answer: (id, allow) => { if (!host.auth.answer(id, allow === true)) throw new Error('That request ran out'); },
    removeDevice: (id) => { host.auth.removeDevice(id); host.emit('change'); },
    settings: (settings) => host.set(settings),
    startup: (on) => startup.set(!!on),
    addon: () => addon(),
    updateCheck: () => updates.check(),
    updateInstall: () => { if (updates.get().ready) install(); },
  };
  return async (name, args = []) => {
    if (!Object.hasOwn(actions, name)) throw new Error('Unknown action');
    if (host.server.live && !ALWAYS.has(name)) throw new Error('Disconnect first');
    return actions[name](...args);
  };
};
