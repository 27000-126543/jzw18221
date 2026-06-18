const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('api', {
  connect: (config) => ipcRenderer.invoke('connect', config),
  disconnect: (connectionId) => ipcRenderer.invoke('disconnect', connectionId),
  listRemote: (connectionId, remotePath) => ipcRenderer.invoke('list-remote', connectionId, remotePath),
  listLocal: (localPath) => ipcRenderer.invoke('list-local', localPath),
  createRemoteDir: (connectionId, remotePath) => ipcRenderer.invoke('create-remote-dir', connectionId, remotePath),
  deleteRemote: (connectionId, remotePath, isDir) => ipcRenderer.invoke('delete-remote', connectionId, remotePath, isDir),
  renameRemote: (connectionId, oldPath, newPath) => ipcRenderer.invoke('rename-remote', connectionId, oldPath, newPath),
  startTransfer: (taskConfig) => ipcRenderer.invoke('start-transfer', taskConfig),
  startBatchTransfer: (items) => ipcRenderer.invoke('start-batch-transfer', items),
  expandFolders: (items) => ipcRenderer.invoke('expand-folders', items),
  enqueueExpanded: (expanded) => ipcRenderer.invoke('enqueue-expanded', expanded),
  pauseTransfer: (taskId) => ipcRenderer.invoke('pause-transfer', taskId),
  resumeTransfer: (taskId) => ipcRenderer.invoke('resume-transfer', taskId),
  cancelTransfer: (taskId) => ipcRenderer.invoke('cancel-transfer', taskId),
  retryTransfer: (taskId) => ipcRenderer.invoke('retry-transfer', taskId),
  clearCompletedTransfers: () => ipcRenderer.invoke('clear-completed-transfers'),
  setConcurrency: (max) => ipcRenderer.invoke('set-concurrency', max),
  compareDirectories: (connectionId, remotePath, localPath) => ipcRenderer.invoke('compare-directories', connectionId, remotePath, localPath),
  selectLocalDirectory: () => ipcRenderer.invoke('select-local-directory'),
  favoritesGetAll: () => ipcRenderer.invoke('favorites-get-all'),
  favoritesSave: (favorite) => ipcRenderer.invoke('favorites-save', favorite),
  favoritesDelete: (id) => ipcRenderer.invoke('favorites-delete', id),
  getHomeDir: () => ipcRenderer.invoke('get-home-dir'),
  checkTargetExists: (items) => ipcRenderer.invoke('check-target-exists', items),
  getTransferHistory: (filter) => ipcRenderer.invoke('get-transfer-history', filter),
  exportHistory: () => ipcRenderer.invoke('export-history'),

  onTransferProgress: (callback) => {
    ipcRenderer.on('transfer-progress', (event, data) => callback(data));
  },
  onTransferComplete: (callback) => {
    ipcRenderer.on('transfer-complete', (event, data) => callback(data));
  },
  onTransferError: (callback) => {
    ipcRenderer.on('transfer-error', (event, data) => callback(data));
  },
  onTransferLog: (callback) => {
    ipcRenderer.on('transfer-log', (event, data) => callback(data));
  },
  onAppLog: (callback) => {
    ipcRenderer.on('app-log', (event, data) => callback(data));
  }
});
