// Puts the Portal icon and name on the app itself, so its shortcuts and taskbar entry look right.
const path = require('path');

exports.default = async ({ appOutDir, packager, electronPlatformName }) => {
  if (electronPlatformName !== 'win32' || process.platform !== 'win32') return;
  const { rcedit } = await import('rcedit');
  const name = packager.appInfo.productFilename;
  await rcedit(path.join(appOutDir, `${name}.exe`), {
    icon: path.join(packager.projectDir, 'build', 'icon.ico'),
    'version-string': { ProductName: name, FileDescription: name },
    'file-version': packager.appInfo.version,
    'product-version': packager.appInfo.version,
  });
};
