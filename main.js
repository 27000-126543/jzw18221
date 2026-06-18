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

function sendAppLog(level, message) {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('app-log', {
      level,
      message,
      timestamp: new Date().toISOString()
    });
  }
}

ipcMain.handle('connect', async (event, config) => {
  try {
    sendAppLog('info', `Connecting to ${config.protocol.toUpperCase()}://${config.username}@${config.host}:${config.port}...`);
    const result = await connectionManager.connect(config);
    sendAppLog('info', `Connected to ${config.host} successfully`);
    return { success: true, data: result };
  } catch (err) {
    sendAppLog('error', `Connection failed: ${err.message}`);
    return { success: false, error: err.message };
  }
});

ipcMain.handle('disconnect', async (event, connectionId) => {
  try {
    sendAppLog('info', 'Disconnecting from server...');
    await connectionManager.disconnect(connectionId);
    sendAppLog('info', 'Disconnected');
    return { success: true };
  } catch (err) {
    sendAppLog('error', `Disconnect error: ${err.message}`);
    return { success: false, error: err.message };
  }
});

ipcMain.handle('list-remote', async (event, connectionId, remotePath) => {
  try {
    sendAppLog('info', `Listing remote directory: ${remotePath}`);
    const files = await connectionManager.listDirectory(connectionId, remotePath);
    sendAppLog('info', `Listed ${files.length} items in ${remotePath}`);
    return { success: true, data: files };
  } catch (err) {
    sendAppLog('error', `Failed to list ${remotePath}: ${err.message}`);
    return { success: false, error: err.message };
  }
});

ipcMain.handle('list-local', async (event, localPath) => {
  try {
    sendAppLog('info', `Listing local directory: ${localPath}`);
    const files = await listLocalDirectory(localPath);
    sendAppLog('info', `Listed ${files.length} items in ${localPath}`);
    return { success: true, data: files };
  } catch (err) {
    sendAppLog('error', `Failed to list ${localPath}: ${err.message}`);
    return { success: false, error: err.message };
  }
});

ipcMain.handle('create-remote-dir', async (event, connectionId, remotePath) => {
  try {
    sendAppLog('info', `Creating remote directory: ${remotePath}`);
    await connectionManager.createDir(connectionId, remotePath);
    sendAppLog('info', `Created directory: ${remotePath}`);
    return { success: true };
  } catch (err) {
    sendAppLog('error', `Failed to create directory ${remotePath}: ${err.message}`);
    return { success: false, error: err.message };
  }
});

ipcMain.handle('delete-remote', async (event, connectionId, remotePath, isDir) => {
  try {
    sendAppLog('info', `Deleting remote ${isDir ? 'directory' : 'file'}: ${remotePath}`);
    await connectionManager.delete(connectionId, remotePath, isDir);
    sendAppLog('info', `Deleted: ${remotePath}`);
    return { success: true };
  } catch (err) {
    sendAppLog('error', `Failed to delete ${remotePath}: ${err.message}`);
    return { success: false, error: err.message };
  }
});

ipcMain.handle('rename-remote', async (event, connectionId, oldPath, newPath) => {
  try {
    sendAppLog('info', `Renaming ${oldPath} -> ${newPath}`);
    await connectionManager.rename(connectionId, oldPath, newPath);
    sendAppLog('info', `Renamed to: ${newPath}`);
    return { success: true };
  } catch (err) {
    sendAppLog('error', `Failed to rename ${oldPath}: ${err.message}`);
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

ipcMain.handle('start-batch-transfer', async (event, items) => {
  try {
    const taskIds = [];
    let totalFiles = 0;
    let totalDirs = 0;

    for (const item of items) {
      if (item.isDir) {
        const expanded = await expandFolderTransfer(item);
        for (const fileTask of expanded) {
          const taskId = transferEngine.addTask(fileTask, connectionManager);
          taskIds.push(taskId);
          if (fileTask.operation && fileTask.operation.startsWith('mkdir')) {
            totalDirs++;
          } else {
            totalFiles++;
          }
        }
      } else {
        const taskId = transferEngine.addTask(item, connectionManager);
        taskIds.push(taskId);
        totalFiles++;
      }
    }

    sendAppLog('info', `Batch transfer started: ${totalDirs} directories, ${totalFiles} files queued`);
    return { success: true, data: taskIds, count: totalFiles + totalDirs, fileCount: totalFiles, dirCount: totalDirs };
  } catch (err) {
    sendAppLog('error', `Batch transfer failed to start: ${err.message}`);
    return { success: false, error: err.message };
  }
});

async function expandFolderTransfer(item) {
  const { direction, sourcePath, targetPath, connectionId } = item;
  const results = [];
  const dirTasks = [];
  const fileTasks = [];

  if (direction === 'upload') {
    const localFiles = await walkLocalDir(sourcePath);

    for (const f of localFiles) {
      if (f.isDirectory) {
        const relPath = f.relativePath;
        const remoteTarget = targetPath === '/'
          ? '/' + relPath.replace(/\\/g, '/')
          : targetPath + '/' + relPath.replace(/\\/g, '/');
        dirTasks.push({
          operation: 'mkdir-remote',
          direction: 'upload',
          sourcePath: f.path,
          targetPath: remoteTarget,
          connectionId,
          fileSize: 0,
          isDir: true
        });
      } else {
        const relPath = f.relativePath;
        const remoteTarget = targetPath === '/'
          ? '/' + relPath.replace(/\\/g, '/')
          : targetPath + '/' + relPath.replace(/\\/g, '/');
        fileTasks.push({
          direction: 'upload',
          sourcePath: f.path,
          targetPath: remoteTarget,
          connectionId,
          fileSize: f.size,
          isDir: false
        });
      }
    }
  } else {
    const remoteFiles = await connectionManager.listDirectoryRecursive(connectionId, sourcePath);

    for (const f of remoteFiles) {
      if (f.isDirectory) {
        const relPath = f.relativePath;
        const localTarget = path.join(targetPath, relPath);
        dirTasks.push({
          operation: 'mkdir-local',
          direction: 'download',
          sourcePath: f.path,
          targetPath: localTarget,
          connectionId,
          fileSize: 0,
          isDir: true
        });
      } else {
        const relPath = f.relativePath;
        const localTarget = path.join(targetPath, relPath);
        fileTasks.push({
          direction: 'download',
          sourcePath: f.path,
          targetPath: localTarget,
          connectionId,
          fileSize: f.size,
          isDir: false
        });
      }
    }
  }

  for (const t of dirTasks) results.push(t);
  for (const t of fileTasks) results.push(t);
  return results;
}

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
  sendAppLog('info', `Concurrency set to ${max}`);
  return { success: true };
});

ipcMain.handle('compare-directories', async (event, connectionId, remotePath, localPath) => {
  try {
    sendAppLog('info', `Comparing directories: local ${localPath} <-> remote ${remotePath}`);
    const localFiles = await listLocalDirectory(localPath);
    const remoteFiles = await connectionManager.listDirectory(connectionId, remotePath);
    const comparison = compareFileLists(localFiles, remoteFiles);
    const totalDiffs = comparison.onlyLocal.length + comparison.onlyRemote.length + comparison.different.length;
    sendAppLog('info', `Comparison complete: ${comparison.onlyLocal.length} only local, ${comparison.onlyRemote.length} only remote, ${comparison.different.length} different`);
    return { success: true, data: comparison };
  } catch (err) {
    sendAppLog('error', `Directory comparison failed: ${err.message}`);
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
  sendAppLog('info', `Favorite saved: ${favorite.name || favorite.host}`);
  return { success: true };
});

ipcMain.handle('favorites-delete', (event, id) => {
  favoritesStore.remove(id);
  sendAppLog('info', 'Favorite deleted');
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

async function walkLocalDir(dirPath) {
  const results = [];
  const basePath = dirPath;

  async function walk(currentPath, relativePrefix) {
    const entries = await fs.promises.readdir(currentPath, { withFileTypes: true });
    for (const entry of entries) {
      const fullPath = path.join(currentPath, entry.name);
      const relPath = relativePrefix ? path.join(relativePrefix, entry.name) : entry.name;
      try {
        const stat = await fs.promises.stat(fullPath);
        if (entry.isDirectory()) {
          results.push({
            name: entry.name,
            path: fullPath,
            relativePath: relPath,
            isDirectory: true,
            size: 0,
            modifiedTime: stat.mtime.toISOString()
          });
          await walk(fullPath, relPath);
        } else {
          results.push({
            name: entry.name,
            path: fullPath,
            relativePath: relPath,
            isDirectory: false,
            size: stat.size,
            modifiedTime: stat.mtime.toISOString()
          });
        }
      } catch {
        // skip
      }
    }
  }

  await walk(basePath, '');
  return results;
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
