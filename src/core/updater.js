// Keeps the installed app up to date from its GitHub releases. New versions download by themselves and
// are installed when the app closes, so a running server is never interrupted.
function updater({ app, autoUpdater, onReady = () => {} }) {
  let status = '', ready = '';
  const check = async () => {
    if (!autoUpdater || ready) return;
    try { await autoUpdater.checkForUpdates(); } catch { status = 'Could not check'; }
  };
  if (autoUpdater) {
    autoUpdater.autoDownload = true;
    autoUpdater.autoInstallOnAppQuit = true;
    autoUpdater.on('checking-for-update', () => { status = 'Checking'; });
    autoUpdater.on('update-not-available', () => { status = 'Up to date'; });
    autoUpdater.on('update-available', (i) => { status = `Downloading ${i.version}`; });
    autoUpdater.on('update-downloaded', (i) => { ready = i.version; status = `${i.version} ready`; onReady(i.version); });
    autoUpdater.on('error', () => { status = 'Could not check'; });
    setTimeout(check, 10000).unref?.();
    setInterval(check, 6 * 3600000).unref?.();
  }
  return { check, get: () => ({ version: app.getVersion(), status, ready }) };
}
module.exports = { updater };
