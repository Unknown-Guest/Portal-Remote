// While someone is connected the PC says so: the app stays on the taskbar with a red dot and their name, and the
// tray icon turns red. It cannot be hidden until they are gone.
const path = require('path');
const WEB = path.join(__dirname, '..', 'web');

function presence({ win, tray, nativeImage }) {
  const icon = (name) => nativeImage.createFromPath(path.join(WEB, name));
  let live = null, wasHidden = false;
  win.on('page-title-updated', (e) => e.preventDefault());
  return {
    connected(now) {
      live = now;
      const who = `CONNECTED: ${live.device.name} (${live.ip})`;
      wasHidden = !win.isVisible();
      if (wasHidden) { win.showInactive(); win.minimize(); }
      win.setTitle(`Portal Remote - ${who}`);
      win.setOverlayIcon?.(icon('dot.png'), who);
      tray.setImage(icon('icon-live.png'));
    },
    disconnected() {
      live = null;
      win.setTitle('Portal Remote');
      win.setOverlayIcon?.(null, '');
      tray.setImage(icon('icon.png'));
      if (wasHidden) win.hide();
      wasHidden = false;
    },
    // Closing the window only minimises it while someone is connected. True when it did that.
    holds(event) {
      if (!live) return false;
      event.preventDefault();
      win.minimize();
      return true;
    },
  };
}
module.exports = { presence };
