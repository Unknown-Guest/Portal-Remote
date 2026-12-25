// What the window on the PC may ask for. While another device is connected it can only be looked at and
// disconnected, so whoever is connected cannot let more devices in or change how the PC is protected.
const ALWAYS = new Set(['state', 'disconnect', 'copy']);

module.exports = ({ host, updates, QRCode, copy, startup, install }) => {
  const actions = {
    state: () => ({ ...host.state(), startup: startup.get(), update: updates.get() }),
    disconnect: () => host.server.disconnect(),
    copy: (text) => copy(String(text).slice(0, 300)),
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
    updateCheck: () => updates.check(),
    updateInstall: () => { if (updates.get().ready) install(); },
  };
  return async (name, args = []) => {
    if (!Object.hasOwn(actions, name)) throw new Error('Unknown action');
    if (host.server.live && !ALWAYS.has(name)) throw new Error('Disconnect first');
    return actions[name](...args);
  };
};
