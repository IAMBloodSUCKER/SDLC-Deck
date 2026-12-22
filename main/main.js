'use strict';

const fs = require('fs');
const path = require('path');
const { pathToFileURL } = require('url');
const { app, BrowserWindow, ipcMain, dialog, session, shell } = require('electron');
const { createCore } = require('./core');
const { registerIpc } = require('./ipc');

app.setName('sdlc-deck');

const INDEX_HTML = path.join(__dirname, '..', 'renderer', 'index.html');
const LOCAL_URL = pathToFileURL(INDEX_HTML).toString();
const CSP = "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self'; connect-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

let mainWindow = null;
let core = null;
let shutdownPromise = null;

function isAllowedUrl(url) {
  if (typeof url !== 'string') return false;
  return url === LOCAL_URL || url.startsWith(`${LOCAL_URL}#`);
}

function getSearchDirs() {
  const candidates = [];
  try {
    candidates.push(app.getAppPath());
    candidates.push(path.dirname(app.getAppPath()));
  } catch {
    // app paths unavailable before ready in some environments
  }
  candidates.push(path.dirname(process.execPath));
  candidates.push(process.cwd());
  const out = [];
  for (const dir of candidates) {
    if (typeof dir !== 'string' || !dir.trim()) continue;
    let resolved;
    try {
      resolved = path.resolve(dir.trim());
    } catch {
      continue;
    }
    if (!out.includes(resolved)) out.push(resolved);
  }
  return out;
}

function buildWindow() {
  const win = new BrowserWindow({
    width: 1100,
    height: 750,
    minWidth: 900,
    minHeight: 600,
    title: 'SDLC Deck',
    autoHideMenuBar: true,
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
    },
  });

  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));

  win.webContents.on('will-navigate', (event, url) => {
    if (!isAllowedUrl(url)) event.preventDefault();
  });

  win.once('ready-to-show', () => {
    if (!win.isDestroyed()) win.show();
  });

  win.on('closed', () => {
    if (mainWindow === win) mainWindow = null;
  });

  win.loadFile(INDEX_HTML);
  return win;
}

app.on('web-contents-created', (_event, contents) => {
  contents.setWindowOpenHandler(() => ({ action: 'deny' }));
  contents.on('will-attach-webview', (event) => {
    event.preventDefault();
  });
  contents.on('will-navigate', (event, url) => {
    if (!isAllowedUrl(url)) event.preventDefault();
  });
});

function installCsp() {
  try {
    session.defaultSession.webRequest.onHeadersReceived((details, callback) => {
      const headers = { ...(details.responseHeaders || {}) };
      for (const key of Object.keys(headers)) {
        if (key.toLowerCase() === 'content-security-policy') delete headers[key];
      }
      headers['Content-Security-Policy'] = [CSP];
      callback({ responseHeaders: headers });
    });
  } catch {
    // The meta CSP in index.html remains as the fallback.
  }
}

app.whenReady().then(() => {
  const dataDir = app.getPath('userData');
  const envConfig = typeof process.env.SDLC_DECK_CONFIG === 'string' && process.env.SDLC_DECK_CONFIG.trim()
    ? path.resolve(process.env.SDLC_DECK_CONFIG.trim())
    : '';
  const configPath = envConfig || path.join(dataDir, 'config.json');
  const searchDirs = getSearchDirs();

  const selectDirectory = async ({ title } = {}) => {
    const options = {
      properties: ['openDirectory'],
      title: typeof title === 'string' && title ? title : 'Выберите папку',
    };
    const result = mainWindow && !mainWindow.isDestroyed()
      ? await dialog.showOpenDialog(mainWindow, options)
      : await dialog.showOpenDialog(options);
    if (result && !result.canceled && Array.isArray(result.filePaths) && result.filePaths[0]) {
      return result.filePaths[0];
    }
    return null;
  };

  const selectFiles = async ({ title } = {}) => {
    const options = {
      properties: ['openFile', 'multiSelections'],
      filters: [{ name: 'Markdown', extensions: ['md'] }],
      title: typeof title === 'string' && title ? title : 'Выберите файлы шаблонов',
    };
    const result = mainWindow && !mainWindow.isDestroyed()
      ? await dialog.showOpenDialog(mainWindow, options)
      : await dialog.showOpenDialog(options);
    if (result && !result.canceled && Array.isArray(result.filePaths)) {
      return result.filePaths.filter((p) => typeof p === 'string' && p);
    }
    return [];
  };

  const renderPdf = async (html) => {
    const tmpDir = path.join(dataDir, 'tmp');
    fs.mkdirSync(tmpDir, { recursive: true });
    const tmpHtml = path.join(tmpDir, `report-${Date.now()}-${Math.floor(Math.random() * 1e6)}.html`);
    fs.writeFileSync(tmpHtml, html, 'utf8');
    const win = new BrowserWindow({
      show: false,
      webPreferences: {
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        webSecurity: true,
      },
    });
    try {
      win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
      await win.loadFile(tmpHtml);
      return await win.webContents.printToPDF({
        printBackground: true,
        pageSize: 'A4',
        preferCSSPageSize: true,
      });
    } finally {
      try {
        if (!win.isDestroyed()) win.destroy();
      } catch {
        // ignore
      }
      try {
        fs.unlinkSync(tmpHtml);
      } catch {
        // ignore
      }
    }
  };

  core = createCore({
    configPath,
    dataDir,
    tmpDir: path.join(dataDir, 'tmp'),
    searchDirs,
    watch: true,
    selectDirectory,
    selectFiles,
    renderPdf,
    openPath: (target) => shell.openPath(target),
    revealPath: (target) => {
      shell.showItemInFolder(target);
    },
  });

  installCsp();

  const win = buildWindow();
  mainWindow = win;

  core.onEvent((payload) => {
    if (win && !win.isDestroyed()) {
      win.webContents.send('events', payload);
    }
  });

  registerIpc(ipcMain, core);

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      mainWindow = buildWindow();
    }
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

app.on('before-quit', () => {
  if (!core || shutdownPromise) return;
  try {
    shutdownPromise = core.shutdown().catch(() => {});
  } catch {
    shutdownPromise = Promise.resolve();
  }
});
