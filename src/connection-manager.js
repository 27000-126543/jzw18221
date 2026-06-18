const ftp = require('basic-ftp');
const { Client } = require('ssh2');
const path = require('path');

class ConnectionManager {
  constructor() {
    this.connections = new Map();
  }

  async connect(config) {
    const id = `conn_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`;
    const connection = { id, config, type: config.protocol };

    if (config.protocol === 'ftp' || config.protocol === 'ftps') {
      connection.client = new ftp.Client();
      connection.client.ftp.verbose = false;
      const secure = config.protocol === 'ftps' ? 'implicit' : false;
      await connection.client.access({
        host: config.host,
        port: config.port || (config.protocol === 'ftps' ? 990 : 21),
        user: config.username,
        password: config.password,
        secure: secure === 'implicit' ? 'implicit' : (config.protocol === 'ftps'),
        secureOptions: config.protocol === 'ftps' ? { rejectUnauthorized: false } : undefined
      });
    } else if (config.protocol === 'sftp') {
      connection.client = await this._connectSftp(config);
    }

    this.connections.set(id, connection);
    return id;
  }

  _connectSftp(config) {
    return new Promise((resolve, reject) => {
      const conn = new Client();
      let sftpReady = false;

      conn.on('ready', () => {
        conn.sftp((err, sftp) => {
          if (err) {
            reject(err);
            return;
          }
          sftpReady = true;
          resolve({ sshConn: conn, sftp });
        });
      });

      conn.on('error', (err) => {
        if (!sftpReady) reject(err);
      });

      const connectConfig = {
        host: config.host,
        port: config.port || 22,
        username: config.username,
        password: config.password,
        readyTimeout: 15000
      };

      if (config.privateKey) {
        connectConfig.privateKey = config.privateKey;
        if (config.passphrase) {
          connectConfig.passphrase = config.passphrase;
        }
      }

      conn.connect(connectConfig);
    });
  }

  async disconnect(connectionId) {
    const conn = this.connections.get(connectionId);
    if (!conn) return;

    if (conn.type === 'ftp' || conn.type === 'ftps') {
      conn.client.close();
    } else if (conn.type === 'sftp') {
      conn.client.sftp.end();
      conn.client.sshConn.end();
    }

    this.connections.delete(connectionId);
  }

  disconnectAll() {
    for (const [id] of this.connections) {
      this.disconnect(id).catch(() => {});
    }
  }

  async listDirectory(connectionId, remotePath) {
    const conn = this.connections.get(connectionId);
    if (!conn) throw new Error('Connection not found');

    if (conn.type === 'ftp' || conn.type === 'ftps') {
      const list = await conn.client.list(remotePath);
      return list.map(item => ({
        name: item.name,
        path: remotePath === '/' ? `/${item.name}` : `${remotePath}/${item.name}`,
        isDirectory: item.isDirectory,
        size: item.size,
        modifiedTime: item.modifiedAt ? item.modifiedAt.toISOString() : null
      }));
    } else if (conn.type === 'sftp') {
      return this._sftpListDir(conn.client.sftp, remotePath);
    }
  }

  async _sftpListDir(sftp, dirPath) {
    return new Promise((resolve, reject) => {
      sftp.readdir(dirPath, (err, list) => {
        if (err) { reject(err); return; }
        const files = list.map(item => {
          const isDir = (item.attrs.mode & 0o170000) === 0o040000;
          return {
            name: item.filename,
            path: dirPath === '/' ? `/${item.filename}` : `${dirPath}/${item.filename}`,
            isDirectory: isDir,
            size: isDir ? 0 : item.attrs.size,
            modifiedTime: item.attrs.mtime ? new Date(item.attrs.mtime * 1000).toISOString() : null
          };
        });
        resolve(files);
      });
    });
  }

  async createDir(connectionId, remotePath) {
    const conn = this.connections.get(connectionId);
    if (!conn) throw new Error('Connection not found');

    if (conn.type === 'ftp' || conn.type === 'ftps') {
      await conn.client.ensureDir(remotePath);
    } else if (conn.type === 'sftp') {
      return this._sftpEnsureDir(conn.client.sftp, remotePath);
    }
  }

  async _sftpEnsureDir(sftp, dirPath) {
    const parts = dirPath.split('/').filter(Boolean);
    let current = '';
    for (const part of parts) {
      current += '/' + part;
      try {
        await new Promise((resolve, reject) => {
          sftp.stat(current, (err) => {
            if (err) {
              if (err.code === 2 || err.code === 'ENOENT') {
                sftp.mkdir(current, (mkdirErr) => {
                  if (mkdirErr && mkdirErr.code !== 4) reject(mkdirErr);
                  else resolve();
                });
              } else {
                reject(err);
              }
            } else {
              resolve();
            }
          });
        });
      } catch (err) {
        if (err.code !== 4) throw err;
      }
    }
  }

  async listDirectoryRecursive(connectionId, remotePath) {
    const result = [];
    await this._listRemoteRecursiveInternal(connectionId, remotePath, remotePath, result);
    return result;
  }

  async _listRemoteRecursiveInternal(connectionId, basePath, currentPath, result) {
    const files = await this.listDirectory(connectionId, currentPath);
    for (const file of files) {
      const relativePath = basePath === '/'
        ? file.path.substring(1)
        : file.path.substring(basePath.length + 1);
      result.push({
        ...file,
        relativePath: relativePath || file.name
      });
      if (file.isDirectory) {
        await this._listRemoteRecursiveInternal(connectionId, basePath, file.path, result);
      }
    }
  }

  async delete(connectionId, remotePath, isDir) {
    const conn = this.connections.get(connectionId);
    if (!conn) throw new Error('Connection not found');

    if (conn.type === 'ftp' || conn.type === 'ftps') {
      if (isDir) {
        await conn.client.removeDir(remotePath);
      } else {
        await conn.client.remove(remotePath);
      }
    } else if (conn.type === 'sftp') {
      if (isDir) {
        return new Promise((resolve, reject) => {
          conn.client.sftp.rmdir(remotePath, err => {
            if (err) reject(err);
            else resolve();
          });
        });
      } else {
        return new Promise((resolve, reject) => {
          conn.client.sftp.unlink(remotePath, err => {
            if (err) reject(err);
            else resolve();
          });
        });
      }
    }
  }

  async rename(connectionId, oldPath, newPath) {
    const conn = this.connections.get(connectionId);
    if (!conn) throw new Error('Connection not found');

    if (conn.type === 'ftp' || conn.type === 'ftps') {
      await conn.client.rename(oldPath, newPath);
    } else if (conn.type === 'sftp') {
      return new Promise((resolve, reject) => {
        conn.client.sftp.rename(oldPath, newPath, err => {
          if (err) reject(err);
          else resolve();
        });
      });
    }
  }

  getFtpClient(connectionId) {
    const conn = this.connections.get(connectionId);
    if (!conn) throw new Error('Connection not found');
    return conn.client;
  }

  getSftpClient(connectionId) {
    const conn = this.connections.get(connectionId);
    if (!conn) throw new Error('Connection not found');
    return conn.client;
  }

  getConnectionType(connectionId) {
    const conn = this.connections.get(connectionId);
    return conn ? conn.type : null;
  }
}

module.exports = ConnectionManager;
