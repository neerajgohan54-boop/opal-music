const { app, BrowserWindow, shell } = require('electron');

const OPAL_URL = 'https://opal-music-664763866138.asia-south1.run.app';

function createWindow() {
  const win = new BrowserWindow({
    width: 1320,
    height: 860,
    minWidth: 420,
    minHeight: 620,
    backgroundColor: '#061014',
    title: 'Opal Music',
    autoHideMenuBar: true,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  win.loadURL(OPAL_URL);

  // Open external links outside the app window cleanly while keeping auth/YouTube embeds inside.
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (
      url.startsWith(OPAL_URL) ||
      url.includes('accounts.google.com') ||
      url.includes('firebaseapp.com') ||
      url.includes('youtube.com')
    ) {
      return { action: 'allow' };
    }
    shell.openExternal(url);
    return { action: 'deny' };
  });
}

app.whenReady().then(() => {
  createWindow();
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
