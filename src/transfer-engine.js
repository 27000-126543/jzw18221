const { EventEmitter } = require('events');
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
    this._log(id, 'info', `Task queued: ${taskConfig.direction} ${taskConfig.sourcePath} -> ${taskConfig.targetPath}`);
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
      retryCount: task.retryCount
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
      const { direction, sourcePath, targetPath, connectionId, fileSize } = task.config;
      task.totalBytes = fileSize || 0;

      if (direction === 'upload') {
        await this._upload(task, connectionManager);
      } else {
        await this._download(task, connectionManager);
      }

      if (task.status === 'cancelled') return;

      task.status = 'completed';
      task.progress = 100;
      task.bytesTransferred = task.totalBytes;
      this._log(task.id, 'info', `Transfer complete: ${sourcePath} -> ${targetPath}`);
      this.emit('task-complete', this._getTaskInfo(task.id));
      this.emit('progress', this._getTaskInfo(task.id));
    } catch (err) {
      if (task.status === 'cancelled') return;
      task.status = 'failed';
      task.error = err.message;
      this._log(task.id, 'error', `Transfer failed: ${err.message}`);
      this.emit('task-error', this._getTaskInfo(task.id));
      this.emit('progress', this._getTaskInfo(task.id));
    } finally {
      this.activeCount--;
      this._processQueue(connectionManager);
    }
  }

  async _upload(task, connectionManager) {
    const { sourcePath, targetPath, connectionId } = task.config;
    const connType = connectionManager.getConnectionType(connectionId);
    const stat = await fs.promises.stat(sourcePath);
    task.totalBytes = stat.size;

    if (connType === 'ftp' || connType === 'ftps') {
      const client = connectionManager.getFtpClient(connectionId);
      await client.uploadFrom(sourcePath, targetPath);
      task.bytesTransferred = task.totalBytes;
      task.progress = 100;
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
    const { sourcePath, targetPath, connectionId } = task.config;
    const connType = connectionManager.getConnectionType(connectionId);

    await fs.promises.mkdir(path.dirname(targetPath), { recursive: true });

    if (connType === 'ftp' || connType === 'ftps') {
      const client = connectionManager.getFtpClient(connectionId);
      await client.downloadTo(targetPath, sourcePath);
      const stat = await fs.promises.stat(targetPath);
      task.bytesTransferred = stat.size;
      task.totalBytes = stat.size;
      task.progress = 100;
    } else if (connType === 'sftp') {
      const { sftp } = connectionManager.getSftpClient(connectionId);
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

module.exports = TransferEngine;
