const { app } = require('electron');
const { writeFile } = require('node:fs/promises');
const { join } = require('node:path');

app.once('browser-window-created', (_event, window) => {
  window.webContents.once('did-finish-load', async () => {
    try {
      const proof = await window.webContents.executeJavaScript(
        "Promise.all([window.cogseed.ping(), window.cogseed.invoke('user.init', {})])");
      await writeFile(join(__dirname, 'observed.json'), JSON.stringify({
        proof, data: process.env.COGSEED_WORKSPACE_ROOT, profile: app.getPath('userData'), name: app.getName(),
      }));
      app.quit();
    } catch (err) {
      process.stderr.write(err.stack + '\n');
      app.exit(1);
    }
  });
});
require('./dist/main/index.js');
