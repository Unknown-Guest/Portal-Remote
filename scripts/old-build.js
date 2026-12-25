// For the automated update check: writes settings for an "old" copy that looks for updates on this machine.
const fs = require('fs');
const config = require('../package.json').build;

fs.writeFileSync('old-build.json', JSON.stringify({
  ...config,
  directories: { ...config.directories, output: 'dist-old' },
  extraMetadata: { version: '0.0.1' },
  publish: { provider: 'generic', url: 'http://127.0.0.1:8123' },
}));
