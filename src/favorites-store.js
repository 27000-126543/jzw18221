const fs = require('fs');
const path = require('path');
const os = require('os');

class FavoritesStore {
  constructor() {
    this.favoritesDir = path.join(os.homedir(), '.ftp-sftp-client');
    this.favoritesFile = path.join(this.favoritesDir, 'favorites.json');
    this._ensureDir();
  }

  _ensureDir() {
    if (!fs.existsSync(this.favoritesDir)) {
      fs.mkdirSync(this.favoritesDir, { recursive: true });
    }
    if (!fs.existsSync(this.favoritesFile)) {
      fs.writeFileSync(this.favoritesFile, JSON.stringify([], null, 2), 'utf-8');
    }
  }

  _read() {
    try {
      const data = fs.readFileSync(this.favoritesFile, 'utf-8');
      return JSON.parse(data);
    } catch {
      return [];
    }
  }

  _write(favorites) {
    fs.writeFileSync(this.favoritesFile, JSON.stringify(favorites, null, 2), 'utf-8');
  }

  getAll() {
    return this._read();
  }

  save(favorite) {
    const favorites = this._read();
    const existing = favorites.findIndex(f => f.id === favorite.id);
    if (existing >= 0) {
      favorites[existing] = { ...favorite, updatedAt: new Date().toISOString() };
    } else {
      favorite.id = `fav_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`;
      favorite.createdAt = new Date().toISOString();
      favorite.updatedAt = favorite.createdAt;
      favorites.push(favorite);
    }
    this._write(favorites);
    return favorite;
  }

  remove(id) {
    const favorites = this._read();
    const filtered = favorites.filter(f => f.id !== id);
    this._write(filtered);
  }
}

module.exports = FavoritesStore;
