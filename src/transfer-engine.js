const { EventEmitter } = require('events');
const { PassThrough } = require('stream');
const fs = require('fs');
const path = require('path');

class TransferEngine extends EventEmitter {
  constructor() {
    super();
    this.tasks = new Map();
    this.maxConcurrency = 3;
    this.activeCount = 0;
    this.queue = [];
    this.taskIdCounter = 0;
  }

  addTask(taskConfig, connectionManager) {
    const id = `task_${++this.taskIdCounter}`;
    const task = {
      id,
      config: taskConfig,
      status: 'queued',
      progress: 0,
      bytesTransferred: 0,
      totalBytes: 0,
      speed: 0,
      eta: 0,
      error: null,
      startTime: null,
      lastProgressTime: null,
      lastBytesTransferred: 0,
      abortController: null,
      retryCount: 0
    };

    this.tasks.set(id, task);
    this.queue.push(id);

    if (taskConfig.operation === 'mkdir-remote') {
      this._log(id, 'info', `Task queued: create remote directory ${taskConfig.targetPath}`);
    } else if (taskConfig.operation === 'mkdir-local') {
      this._log(id, 'info', `Task queued: create local directory ${taskConfig.targetPath}`);
    } else {
      this._log(id, 'info', `Task queued: ${taskConfig.direction} ${taskConfig.sourcePath} -> ${taskConfig.targetPath}`);
    }

    this._processQueue(connectionManager);
    return id;
  }

  setMaxConcurrency(max) {
    this.maxConcurrency = max;
  }

  pauseTask(taskId) {
    const task = this.tasks.get(taskId);
    if (task && (task.status === 'transferring' || task.status === 'queued')) {
      task.status = 'paused';
      this.queue = this.queue.filter(id => id !== taskId);
      this._log(taskId, 'info', 'Task paused');
    }
  }

  resumeTask(taskId) {
    const task = this.tasks.get(taskId);
    if (task && task.status === 'paused') {
      task.status = 'queued';
      this.queue.push(taskId);
      this._log(taskId, 'info', 'Task resumed');
    }
  }

  cancelTask(taskId) {
    const task = this.tasks.get(taskId);
    if (!task) return;
    task.status = 'cancelled';
    if (task.abortController) {
      task.abortController.abort();
    }
    this.queue = this.queue.filter(id => id !== taskId);
    this._log(taskId, 'info', 'Task cancelled');
    this.emit('progress', this._getTaskInfo(taskId));
  }

  retryTask(taskId, connectionManager) {
    const task = this.tasks.get(taskId);
    if (!task || (task.status !== 'failed' && task.status !== 'cancelled')) return;

    task.status = 'queued';
    task.progress = 0;
    task.bytesTransferred = 0;
    task.speed = 0;
    task.eta = 0;
    task.error = null;
    task.retryCount++;
    this.queue.push(taskId);
    this._log(taskId, 'info', `Task retry #${task.retryCount}`);
    this._processQueue(connectionManager);
  }

  clearCompleted() {
    for (const [id, task] of this.tasks) {
      if (task.status === 'completed' || task.status === 'cancelled') {
        this.tasks.delete(id);
      }
    }
  }

  getTaskInfo(taskId) {
    return this._getTaskInfo(taskId);
  }

  getAllTasks() {
    const result = [];
    for (const [id] of this.tasks) {
      result.push(this._getTaskInfo(id));
    }
    return result;
  }

  _getTaskInfo(taskId) {
    const task = this.tasks.get(taskId);
    if (!task) return null;
    return {
      id: task.id,
      config: task.config,
      status: task.status,
      progress: task.progress,
      bytesTransferred: task.bytesTransferred,
      totalBytes: task.totalBytes,
      speed: task.speed,
      eta: task.eta,
      error: task.error,
      retryCount: task.retryCount,
      operation: task.config.operation
    };
  }

  async _processQueue(connectionManager) {
    while (this.activeCount < this.maxConcurrency && this.queue.length > 0) {
      const taskId = this.queue.shift();
      const task = this.tasks.get(taskId);
      if (!task || task.status !== 'queued') continue;

      this.activeCount++;
      task.status = 'transferring';
      task.startTime = Date.now();
      task.lastProgressTime = Date.now();
      task.lastBytesTransferred = 0;

      this.emit('progress', this._getTaskInfo(taskId));
      this._executeTask(task, connectionManager);
    }
  }

  async _executeTask(task, connectionManager) {
    try {
      const { direction, sourcePath, targetPath, connectionId, fileSize, operation } = task.config;
      task.totalBytes = fileSize || 0;

      if (operation === 'mkdir-remote') {
        this._log(task.id, 'info', `Step 1/1: creating remote directory ${targetPath}`);
        await this._mkdirRemote(task, connectionManager);
      } else if (operation === 'mkdir-local') {
        this._log(task.id, 'info', `Step 1/1: creating local directory ${targetPath}`);
        await this._mkdirLocal(task);
      } else if (direction === 'upload') {
        this._log(task.id, 'info', `Step 1/3: preparing local file ${sourcePath}`);
        const stat = await fs.promises.stat(sourcePath);
        task.totalBytes = stat.size;
        this._log(task.id, 'info', `Step 2/3: ensuring target directory exists`);
        await this._ensureTargetDir(task, connectionManager);
        this._log(task.id, 'info', `Step 3/3: uploading ${formatSize(stat.size)}`);
        await this._upload(task, connectionManager);
      } else {
        this._log(task.id, 'info', `Step 1/3: checking remote file ${sourcePath}`);
        this._log(task.id, 'info', `Step 2/3: ensuring local directory exists`);
        await this._ensureLocalDir(task);
        this._log(task.id, 'info', `Step 3/3: downloading from remote`);
        await this._download(task, connectionManager);
      }

      if (task.status === 'cancelled') return;

      task.status = 'completed';
      task.progress = 100;
      task.bytesTransferred = task.totalBytes;
      if (operation && operation.startsWith('mkdir')) {
        this._log(task.id, 'info', `Directory created: ${targetPath}`);
      } else {
        this._log(task.id, 'info', `Transfer complete: ${sourcePath} -> ${targetPath} (${formatSize(task.totalBytes)})`);
      }
      this.emit('task-complete', this._getTaskInfo(task.id));
      this.emit('progress', this._getTaskInfo(task.id));
    } catch (err) {
      if (task.status === 'cancelled') return;
      task.status = 'failed';
      task.error = err.message;
      const opName = task.config.operation || task.config.direction;
      this._log(task.id, 'error', `${opName} failed: ${err.message}`);
      this.emit('task-error', this._getTaskInfo(task.id));
      this.emit('progress', this._getTaskInfo(task.id));
    } finally {
      this.activeCount--;
      this._processQueue(connectionManager);
    }
  }

  async _mkdirRemote(task, connectionManager) {
    const { targetPath, connectionId } = task.config;
    await connectionManager.createDir(connectionId, targetPath);
    task.bytesTransferred = 1;
    task.totalBytes = 1;
    task.progress = 100;
    this._updateProgress(task);
  }

  async _mkdirLocal(task) {
    const { targetPath } = task.config;
    await fs.promises.mkdir(targetPath, { recursive: true });
    task.bytesTransferred = 1;
    task.totalBytes = 1;
    task.progress = 100;
    this._updateProgress(task);
  }

  async _ensureTargetDir(task, connectionManager) {
    const { targetPath, connectionId } = task.config;
    const connType = connectionManager.getConnectionType(connectionId);
    const targetDir = this._ftpDirname(targetPath);
    if (targetDir) {
      await connectionManager.createDir(connectionId, targetDir);
    }
  }

  async _ensureLocalDir(task) {
    const { targetPath } = task.config;
    await fs.promises.mkdir(path.dirname(targetPath), { recursive: true });
  }

  async _upload(task, connectionManager) {
    const { sourcePath, targetPath, connectionId } = task.config;
    const connType = connectionManager.getConnectionType(connectionId);
    const stat = await fs.promises.stat(sourcePath);
    task.totalBytes = stat.size;

    if (connType === 'ftp' || connType === 'ftps') {
      const client = connectionManager.getFtpClient(connectionId);

      await new Promise((resolve, reject) => {
        const readStream = fs.createReadStream(sourcePath);
        const progressStream = new PassThrough();

        progressStream.on('data', (chunk) => {
          task.bytesTransferred += chunk.length;
          this._updateProgress(task);
        });

        readStream.on('error', reject);
        progressStream.on('error', reject);

        readStream.pipe(progressStream);

        client.uploadFrom(progressStream, targetPath)
          .then(() => {
            task.bytesTransferred = task.totalBytes;
            task.progress = 100;
            this._updateProgress(task);
            resolve();
          })
          .catch(reject);
      });
    } else if (connType === 'sftp') {
      const { sftp } = connectionManager.getSftpClient(connectionId);

      await new Promise((resolve, reject) => {
        const readStream = fs.createReadStream(sourcePath);
        const writeStream = sftp.createWriteStream(targetPath);

        readStream.on('data', (chunk) => {
          task.bytesTransferred += chunk.length;
          this._updateProgress(task);
        });

        writeStream.on('error', reject);
        writeStream.on('close', resolve);
        readStream.on('error', reject);

        readStream.pipe(writeStream);
      });
    }
  }

  async _download(task, connectionManager) {
    const { sourcePath, targetPath, connectionId, fileSize } = task.config;
    const connType = connectionManager.getConnectionType(connectionId);

    if (connType === 'ftp' || connType === 'ftps') {
      const client = connectionManager.getFtpClient(connectionId);
      task.totalBytes = fileSize || 0;

      await new Promise((resolve, reject) => {
        const progressStream = new PassThrough();
        const writeStream = fs.createWriteStream(targetPath);

        progressStream.on('data', (chunk) => {
          task.bytesTransferred += chunk.length;
          this._updateProgress(task);
        });

        progressStream.on('error', reject);
        writeStream.on('error', reject);
        writeStream.on('close', () => {
          if (task.totalBytes === 0) {
            fs.promises.stat(targetPath).then(stat => {
              task.totalBytes = stat.size;
              task.bytesTransferred = stat.size;
              task.progress = 100;
            }).catch(() => {}).finally(() => resolve());
          } else {
            task.bytesTransferred = task.totalBytes;
            task.progress = 100;
            this._updateProgress(task);
            resolve();
          }
        });

        progressStream.pipe(writeStream);

        client.downloadTo(progressStream, sourcePath)
          .catch(reject);
      });
    } else if (connType === 'sftp') {
      const { sftp } = connectionManager.getSftpClient(connectionId);
      task.totalBytes = fileSize || 0;
      await new Promise((resolve, reject) => {
        const readStream = sftp.createReadStream(sourcePath);
        const writeStream = fs.createWriteStream(targetPath);

        readStream.on('data', (chunk) => {
          task.bytesTransferred += chunk.length;
          this._updateProgress(task);
        });

        writeStream.on('error', reject);
        writeStream.on('close', resolve);
        readStream.on('error', reject);

        readStream.pipe(writeStream);
      });
    }
  }

  _ftpDirname(ftpPath) {
    if (!ftpPath || ftpPath === '/') return '';
    const parts = ftpPath.split('/').filter(Boolean);
    parts.pop();
    return '/' + parts.join('/');
  }

  _updateProgress(task) {
    const now = Date.now();
    const elapsed = (now - task.lastProgressTime) / 1000;

    if (elapsed >= 0.5) {
      const bytesDelta = task.bytesTransferred - task.lastBytesTransferred;
      task.speed = bytesDelta / elapsed;

      if (task.speed > 0 && task.totalBytes > 0) {
        const remaining = task.totalBytes - task.bytesTransferred;
        task.eta = remaining / task.speed;
      }

      task.progress = task.totalBytes > 0 ? Math.min((task.bytesTransferred / task.totalBytes) * 100, 100) : 0;

      task.lastProgressTime = now;
      task.lastBytesTransferred = task.bytesTransferred;

      this.emit('progress', this._getTaskInfo(task.id));
    }
  }

  _log(taskId, level, message) {
    this.emit('log', {
      taskId,
      level,
      message,
      timestamp: new Date().toISOString()
    });
  }
}

function formatSize(bytes) {
  if (!bytes || bytes === 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let i = 0;
  let size = bytes;
  while (size >= 1024 && i < units.length - 1) {
    size /= 1024;
    i++;
  }
  return size.toFixed(i === 0 ? 0 : 1) + ' ' + units[i];
}

module.exports = TransferEngine;
