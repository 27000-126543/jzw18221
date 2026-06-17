const { app, BrowserWindow, ipcMain, dialog } = require('electron');
const path = require('path');
const fs = require('fs');
const ConnectionManager = require('./src/connection-manager');
const TransferEngine = require('./src/transfer-engine');
const FavoritesStore = require('./src/favorites-store');

let mainWindow;
let connectionManager = new ConnectionManager();
let transferEngine = new TransferEngine();
let favoritesStore = new FavoritesStore();

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1400,
    height: 900,
    minWidth: 1000,
    minHeight: 600,
    title: 'FTP/SFTP File Transfer Client',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false
    }
  });

  mainWindow.loadFile(path.join(__dirname, 'renderer', 'index.html'));
}

app.whenReady().then(createWindow);

app.on('window-all-closed', () => {
  connectionManager.disconnectAll();
  app.quit();
});

ipcMain.handle('connect', async (event, config) => {
  try {
    const result = await connectionManager.connect(config);
    return { success: true, data: result };
  } catch (err) {
    return { success: false, error: err.message };
  }
});

ipcMain.handle('disconnect', async (event, connectionId) => {
  try {
    await connectionManager.disconnect(connectionId);
    return { success: true };
  } catch (err) {
    return { success: false, error: err.message };
  }
});

ipcMain.handle('list-remote', async (event, connectionId, remotePath) => {
  try {
    const files = await connectionManager.listDirectory(connectionId, remotePath);
    return { success: true, data: files };
  } catch (err) {
    return { success: false, error: err.message };
  }
});

ipcMain.handle('list-local', async (event, localPath) => {
  try {
    const files = await listLocalDirectory(localPath);
    return { success: true, data: files };
  } catch (err) {
    return { success: false, error: err.message };
  }
});

ipcMain.handle('create-remote-dir', async (event, connectionId, remotePath) => {
  try {
    await connectionManager.createDir(connectionId, remotePath);
    return { success: true };
  } catch (err) {
    return { success: false, error: err.message };
  }
});

ipcMain.handle('delete-remote', async (event, connectionId, remotePath, isDir) => {
  try {
    await connectionManager.delete(connectionId, remotePath, isDir);
    return { success: true };
  } catch (err) {
    return { success: false, error: err.message };
  }
});

ipcMain.handle('rename-remote', async (event, connectionId, oldPath, newPath) => {
  try {
    await connectionManager.rename(connectionId, oldPath, newPath);
    return { success: true };
  } catch (err) {
    return { success: false, error: err.message };
  }
});

ipcMain.handle('start-transfer', async (event, taskConfig) => {
  try {
    const taskId = transferEngine.addTask(taskConfig, connectionManager);
    return { success: true, data: taskId };
  } catch (err) {
    return { success: false, error: err.message };
  }
});

ipcMain.handle('pause-transfer', async (event, taskId) => {
  transferEngine.pauseTask(taskId);
  return { success: true };
});

ipcMain.handle('resume-transfer', async (event, taskId) => {
  transferEngine.resumeTask(taskId);
  return { success: true };
});

ipcMain.handle('cancel-transfer', async (event, taskId) => {
  transferEngine.cancelTask(taskId);
  return { success: true };
});

ipcMain.handle('retry-transfer', async (event, taskId) => {
  try {
    transferEngine.retryTask(taskId, connectionManager);
    return { success: true };
  } catch (err) {
    return { success: false, error: err.message };
  }
});

ipcMain.handle('clear-completed-transfers', () => {
  transferEngine.clearCompleted();
  return { success: true };
});

ipcMain.handle('set-concurrency', (event, max) => {
  transferEngine.setMaxConcurrency(max);
  return { success: true };
});

ipcMain.handle('compare-directories', async (event, connectionId, remotePath, localPath) => {
  try {
    const localFiles = await listLocalDirectory(localPath);
    const remoteFiles = await connectionManager.listDirectory(connectionId, remotePath);
    const comparison = compareFileLists(localFiles, remoteFiles);
    return { success: true, data: comparison };
  } catch (err) {
    return { success: false, error: err.message };
  }
});

ipcMain.handle('select-local-directory', async () => {
  const result = await dialog.showOpenDialog(mainWindow, {
    properties: ['openDirectory']
  });
  if (!result.canceled && result.filePaths.length > 0) {
    return { success: true, data: result.filePaths[0] };
  }
  return { success: false };
});

ipcMain.handle('favorites-get-all', () => {
  return favoritesStore.getAll();
});

ipcMain.handle('favorites-save', (event, favorite) => {
  favoritesStore.save(favorite);
  return { success: true };
});

ipcMain.handle('favorites-delete', (event, id) => {
  favoritesStore.remove(id);
  return { success: true };
});

ipcMain.handle('get-home-dir', () => {
  return app.getPath('home');
});

transferEngine.on('progress', (data) => {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('transfer-progress', data);
  }
});

transferEngine.on('task-complete', (data) => {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('transfer-complete', data);
  }
});

transferEngine.on('task-error', (data) => {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('transfer-error', data);
  }
});

transferEngine.on('log', (data) => {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('transfer-log', data);
  }
});

async function listLocalDirectory(dirPath) {
  const entries = await fs.promises.readdir(dirPath, { withFileTypes: true });
  const files = [];
  for (const entry of entries) {
    const fullPath = path.join(dirPath, entry.name);
    try {
      const stat = await fs.promises.stat(fullPath);
      files.push({
        name: entry.name,
        path: fullPath,
        isDirectory: entry.isDirectory(),
        size: entry.isDirectory() ? 0 : stat.size,
        modifiedTime: stat.mtime.toISOString()
      });
    } catch (err) {
      // skip inaccessible files
    }
  }
  return files;
}

function compareFileLists(localFiles, remoteFiles) {
  const localMap = new Map();
  const remoteMap = new Map();

  for (const f of localFiles) {
    localMap.set(f.name, f);
  }
  for (const f of remoteFiles) {
    remoteMap.set(f.name, f);
  }

  const onlyLocal = [];
  const onlyRemote = [];
  const different = [];
  const same = [];

  for (const [name, lf] of localMap) {
    if (!remoteMap.has(name)) {
      onlyLocal.push(lf);
    } else {
      const rf = remoteMap.get(name);
      if (lf.isDirectory && rf.isDirectory) {
        same.push({ local: lf, remote: rf, status: 'same' });
      } else if (lf.isDirectory !== rf.isDirectory) {
        different.push({ local: lf, remote: rf, status: 'type-diff' });
      } else {
        const lTime = new Date(lf.modifiedTime).getTime();
        const rTime = new Date(rf.modifiedTime).getTime();
        if (lf.size !== rf.size || Math.abs(lTime - rTime) > 2000) {
          different.push({ local: lf, remote: rf, status: lTime > rTime ? 'local-newer' : 'remote-newer' });
        } else {
          same.push({ local: lf, remote: rf, status: 'same' });
        }
      }
    }
  }

  for (const [name, rf] of remoteMap) {
    if (!localMap.has(name)) {
      onlyRemote.push(rf);
    }
  }

  return { onlyLocal, onlyRemote, different, same };
}
