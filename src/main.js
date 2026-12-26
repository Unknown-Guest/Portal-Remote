const path = require('path');
const electron = require('electron');
const QRCode = require('qrcode');
const { Host } = require('./core/host');
const { updater } = require('./core/updater');
const makeApi = require('./api');
const { presence } = require('./core/presence');

const { app, BrowserWindow, ipcMain, Menu, Tray, Notification, clipboard, dialog, nativeImage } = electron;
// Real network addresses are needed to connect to this PC; only this app is affected.
app.commandLine.appendSwitch('disable-features', 'WebRtcHideLocalIpsWithMdns,CalculateNativeWinOcclusion');

let win, host, tray, shown, quitting = false;
const hidden = process.argv.includes('--hidden');
const loginItem = { args: ['--hidden'] };
const show = () => { if (!win || win.isDestroyed()) return; win.show(); win.restore(); win.focus(); };

// Used by the build to prove an installed copy can load mouse and keyboard control, then closes.
if (process.argv.includes('--self-check')) {
  app.whenReady().then(() => {
    try { require('./core/win32').win32(); app.exit(0); } catch { app.exit(2); }
  });
} else if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.on('second-instance', show);
  app.whenReady().then(start);
  // Hidden windows come and go; only Quit ends the app.
  app.on('window-all-closed', () => {});
}

function start() {
  app.setAppUserModelId('app.portal.remote');
  const dataDir = process.env.PORTAL_REMOTE_DATA || app.getPath('userData');
  let backend;
  try { backend = require('./core/win32').win32(); } catch (err) {
    dialog.showErrorBox('Portal Remote', `Mouse and keyboard control could not start: ${err.message}`);
    backend = { move() {}, moveBy() {}, button() {}, wheel() {}, key() {}, virtualKey() {}, text() {} };
  }
  let open = { list: () => [], focus: () => false, close: () => false };
  if (process.platform === 'win32') open = require('./core/windows').windows();
  const apps = new (require('./core/apps').Apps)({
    windows: open,
    open: (file) => electron.shell.openPath(file),
    icon: async (file) => (await app.getFileIcon(file, { size: 'normal' })).toDataURL(),
  });
  const unlock = process.platform === 'win32' ? new (require('./core/unlock').Unlock)() : null;
  host = new Host({ electron, dataDir, backend, apps, unlock });

  Menu.setApplicationMenu(null);
  const icon = path.join(__dirname, 'web', 'icon.png');
  win = new BrowserWindow({
    width: 1040, height: 760, minWidth: 560, minHeight: 480, show: false, backgroundColor: '#000000', icon,
    ...(process.platform === 'win32' ? { titleBarStyle: 'hidden', titleBarOverlay: { color: '#000000', symbolColor: '#ffffff', height: 30 } } : {}),
    webPreferences: { preload: path.join(__dirname, 'host', 'preload.js'), contextIsolation: true, sandbox: true },
  });
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', (e) => e.preventDefault());
  // Closing the window keeps the app in the tray, so the PC can still be reached.
  win.on('close', (e) => { if (!quitting && shown?.holds(e)) return; if (!quitting && host.cfg.enabled && host.auth.isSetUp()) { e.preventDefault(); win.hide(); } else if (!quitting) app.quit(); });
  win.once('ready-to-show', () => { if (!hidden || !host.auth.isSetUp()) win.show(); });

  tray = new Tray(icon);
  const trayMenu = () => {
    const { live } = host.server;
    tray.setToolTip(live ? `Portal Remote \u2013 CONNECTED: ${live.device.name}` : 'Portal Remote');
    tray.setContextMenu(Menu.buildFromTemplate([
      { label: 'Open', click: show },
      ...(live ? [{ label: `Disconnect ${live.device.name}`, click: () => host.disconnect() }] : []),
      { type: 'separator' },
      { label: 'Quit', click: () => app.quit() },
    ]));
  };
  tray.on('click', show);
  shown = presence({ win, tray, nativeImage });

  const updates = updater({
    app,
    autoUpdater: app.isPackaged ? require('electron-updater').autoUpdater : null,
    onReady: () => host.emit('change'),
  });
  const api = makeApi({
    host, updates, QRCode,
    copy: (text) => clipboard.writeText(text),
    openFolder: () => { require('fs').mkdirSync(host.files.dir, { recursive: true }); electron.shell.openPath(host.files.dir); },
    startup: { get: () => app.getLoginItemSettings(loginItem).openAtLogin, set: (openAtLogin) => app.setLoginItemSettings({ ...loginItem, openAtLogin }) },
    addon: () => {
      // Runs it where it is installed, or downloads it. Windows asks for approval either way.
      const { PROGRAM } = require('./core/unlock');
      if (require('fs').existsSync(PROGRAM)) electron.shell.openPath(PROGRAM);
      else electron.shell.openExternal('https://github.com/Unknown-Guest/Portal-Remote/releases/latest/download/PortalRemoteUnlock.exe');
    },
    install: () => { quitting = true; require('electron-updater').autoUpdater.quitAndInstall(true, true); },
  });
  ipcMain.handle('api', async (e, name, args) => {
    if (e.sender !== win.webContents) return { error: 'Not allowed' };
    try { return { value: await api(name, args) }; } catch (err) { return { error: err.message }; }
  });

  host.on('change', () => { trayMenu(); if (!win.isDestroyed()) win.webContents.send('change'); });
  host.on('disconnected', () => shown.disconnected());
  host.on('received', (name) => new Notification({ title: 'Portal Remote', body: `Received ${name}`, icon }).show());
  host.on('connected', (live) => {
    shown.connected(live);
    new Notification({ title: 'Portal Remote', body: `${live.device.name} connected from ${live.ip}`, icon }).show();
  });
  // A new device needs a yes from someone at this PC.
  host.on('pending', (request) => {
    if (!request) return;
    show();
    win.flashFrame(true);
    win.webContents.send('change');
    new Notification({ title: 'Portal Remote', body: `${request.name} wants to connect`, icon }).show();
  });

  // Take the ports back off the router on the way out, without ever holding up quitting for long.
  let closed = false;
  app.on('before-quit', () => { quitting = true; });
  app.on('will-quit', (e) => {
    if (closed) return;
    e.preventDefault();
    closed = true;
    // Asking to quit again straight away would be ignored, so it waits for the next turn.
    Promise.race([host.close(), new Promise((r) => setTimeout(r, 4000))]).finally(() => setImmediate(() => app.quit()));
  });

  trayMenu();
  win.loadFile(path.join(__dirname, 'host', 'index.html'));
  host.apply();
}
