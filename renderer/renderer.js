(() => {
  const api = window.api;

  let state = {
    connectionId: null,
    connected: false,
    localPath: '',
    remotePath: '/',
    localFiles: [],
    remoteFiles: [],
    localSelected: new Set(),
    remoteSelected: new Set(),
    transfers: new Map(),
    logs: [],
    dragData: null,
    comparing: false,
    diffMarkers: { local: new Map(), remote: new Map() }
  };

  const $ = (sel) => document.querySelector(sel);
  const $$ = (sel) => document.querySelectorAll(sel);

  function init() {
    bindToolbar();
    bindModals();
    bindLocalPanel();
    bindRemotePanel();
    bindTransferQueue();
    bindDragDrop();
    bindIPC();
    loadHomeDir();
  }

  function bindToolbar() {
    $('#btn-connect').addEventListener('click', () => showModal('connect-modal'));
    $('#btn-disconnect').addEventListener('click', disconnect);
    $('#btn-favorites').addEventListener('click', openFavorites);
    $('#btn-upload').addEventListener('click', uploadSelected);
    $('#btn-download').addEventListener('click', downloadSelected);
    $('#btn-compare').addEventListener('click', compareDirectories);
    $('#btn-sync').addEventListener('click', syncDirectories);
    $('#concurrency-input').addEventListener('change', (e) => {
      api.setConcurrency(parseInt(e.target.value) || 3);
    });
  }

  function bindModals() {
    $('#btn-close-connect').addEventListener('click', () => hideModal('connect-modal'));
    $('#btn-cancel-connect').addEventListener('click', () => hideModal('connect-modal'));
    $('#btn-do-connect').addEventListener('click', doConnect);
    $('#btn-close-favorites').addEventListener('click', () => hideModal('favorites-modal'));
    $('#btn-close-compare').addEventListener('click', () => hideModal('compare-modal'));
    $('#btn-close-compare-result').addEventListener('click', () => hideModal('compare-modal'));
    $('#btn-do-sync').addEventListener('click', syncFromCompare);
    $('#btn-clear-log').addEventListener('click', () => {
      state.logs = [];
      renderLog();
    });

    $('#conn-protocol').addEventListener('change', (e) => {
      const protocol = e.target.value;
      const defaultPorts = { ftp: 21, ftps: 990, sftp: 22 };
      $('#conn-port').value = defaultPorts[protocol] || 22;
      const isSftp = protocol === 'sftp';
      $('#private-key-group').style.display = isSftp ? '' : 'none';
      $('#passphrase-group').style.display = isSftp ? '' : 'none';
    });

    $$('.modal-backdrop').forEach(el => {
      el.addEventListener('click', () => {
        el.parentElement.classList.add('hidden');
      });
    });
  }

  function bindLocalPanel() {
    $('#btn-local-up').addEventListener('click', () => navigateLocal('..'));
    $('#btn-local-home').addEventListener('click', loadHomeDir);
    $('#btn-local-browse').addEventListener('click', browseLocalDir);
    $('#btn-local-refresh').addEventListener('click', () => refreshLocal());
    $('#local-file-list').addEventListener('dblclick', (e) => {
      const item = e.target.closest('.file-item');
      if (!item) return;
      const name = item.dataset.name;
      const isDir = item.dataset.isdir === 'true';
      if (isDir) navigateLocal(name);
    });
    $('#local-file-list').addEventListener('click', (e) => {
      const item = e.target.closest('.file-item');
      if (!item) return;
      toggleSelect('local', item.dataset.name, e.ctrlKey || e.metaKey, e.shiftKey);
    });
  }

  function bindRemotePanel() {
    $('#btn-remote-up').addEventListener('click', () => navigateRemote('..'));
    $('#btn-remote-refresh').addEventListener('click', () => refreshRemote());
    $('#remote-file-list').addEventListener('dblclick', (e) => {
      const item = e.target.closest('.file-item');
      if (!item) return;
      const name = item.dataset.name;
      const isDir = item.dataset.isdir === 'true';
      if (isDir) navigateRemote(name);
    });
    $('#remote-file-list').addEventListener('click', (e) => {
      const item = e.target.closest('.file-item');
      if (!item) return;
      toggleSelect('remote', item.dataset.name, e.ctrlKey || e.metaKey, e.shiftKey);
    });
  }

  function bindTransferQueue() {
    $('#btn-clear-completed').addEventListener('click', async () => {
      await api.clearCompletedTransfers();
      for (const [id, t] of state.transfers) {
        if (t.status === 'completed' || t.status === 'cancelled') {
          state.transfers.delete(id);
        }
      }
      renderTransfers();
    });
  }

  function bindDragDrop() {
    const localList = $('#local-file-list');
    const remoteList = $('#remote-file-list');

    localList.addEventListener('dragstart', (e) => {
      const item = e.target.closest('.file-item');
      if (!item) return;
      state.dragData = { side: 'local', names: getSelectedNames('local') };
      e.dataTransfer.effectAllowed = 'move';
      e.dataTransfer.setData('text/plain', 'local-files');
    });

    remoteList.addEventListener('dragstart', (e) => {
      const item = e.target.closest('.file-item');
      if (!item) return;
      state.dragData = { side: 'remote', names: getSelectedNames('remote') };
      e.dataTransfer.effectAllowed = 'move';
      e.dataTransfer.setData('text/plain', 'remote-files');
    });

    localList.addEventListener('dragover', (e) => {
      e.preventDefault();
      e.dataTransfer.dropEffect = 'move';
      localList.classList.add('drag-over');
    });

    localList.addEventListener('dragleave', () => {
      localList.classList.remove('drag-over');
    });

    localList.addEventListener('drop', (e) => {
      e.preventDefault();
      localList.classList.remove('drag-over');
      if (state.dragData && state.dragData.side === 'remote') {
        downloadFiles(state.dragData.names);
      }
    });

    remoteList.addEventListener('dragover', (e) => {
      e.preventDefault();
      e.dataTransfer.dropEffect = 'move';
      if (!state.connected) {
        e.dataTransfer.dropEffect = 'none';
        return;
      }
      remoteList.classList.add('drag-over');
    });

    remoteList.addEventListener('dragleave', () => {
      remoteList.classList.remove('drag-over');
    });

    remoteList.addEventListener('drop', (e) => {
      e.preventDefault();
      remoteList.classList.remove('drag-over');
      if (state.dragData && state.dragData.side === 'local') {
        uploadFiles(state.dragData.names);
      }
    });

    localList.addEventListener('dragend', () => { state.dragData = null; });
    remoteList.addEventListener('dragend', () => { state.dragData = null; });
  }

  function bindIPC() {
    api.onTransferProgress((data) => {
      state.transfers.set(data.id, data);
      renderTransfers();
    });

    api.onTransferComplete((data) => {
      state.transfers.set(data.id, data);
      renderTransfers();
      refreshBoth();
    });

    api.onTransferError((data) => {
      state.transfers.set(data.id, data);
      renderTransfers();
    });

    api.onTransferLog((data) => {
      state.logs.push({ ...data, type: 'transfer' });
      renderLog();
    });

    api.onAppLog((data) => {
      state.logs.push({ ...data, type: 'app' });
      renderLog();
    });
  }

  async function loadHomeDir() {
    const home = await api.getHomeDir();
    state.localPath = home;
    await refreshLocal();
  }

  async function browseLocalDir() {
    const result = await api.selectLocalDirectory();
    if (result.success) {
      state.localPath = result.data;
      await refreshLocal();
    }
  }

  async function refreshLocal() {
    const result = await api.listLocal(state.localPath);
    if (result.success) {
      state.localFiles = result.data;
      state.localSelected.clear();
      renderLocalFiles();
    }
    $('#local-path').value = state.localPath;
  }

  async function refreshRemote() {
    if (!state.connected) return;
    const result = await api.listRemote(state.connectionId, state.remotePath);
    if (result.success) {
      state.remoteFiles = result.data;
      state.remoteSelected.clear();
      renderRemoteFiles();
    }
    $('#remote-path').value = state.remotePath;
  }

  async function refreshBoth() {
    await refreshLocal();
    if (state.connected) await refreshRemote();
  }

  function navigateLocal(name) {
    if (name === '..') {
      const parts = state.localPath.replace(/\\/g, '/').split('/');
      parts.pop();
      state.localPath = parts.join('/') || '/';
    } else {
      const file = state.localFiles.find(f => f.name === name);
      if (file) {
        state.localPath = file.path;
      }
    }
    refreshLocal();
  }

  function navigateRemote(name) {
    if (!state.connected) return;
    if (name === '..') {
      const parts = state.remotePath.split('/').filter(Boolean);
      parts.pop();
      state.remotePath = '/' + parts.join('/');
    } else {
      const file = state.remoteFiles.find(f => f.name === name);
      if (file) {
        state.remotePath = file.path;
      }
    }
    refreshRemote();
  }

  function toggleSelect(side, name, multi, shift) {
    const selected = side === 'local' ? state.localSelected : state.remoteSelected;
    const files = side === 'local' ? state.localFiles : state.remoteFiles;

    if (multi) {
      if (selected.has(name)) selected.delete(name);
      else selected.add(name);
    } else if (shift && selected.size > 0) {
      const lastSelected = Array.from(selected).pop();
      const filesList = files.map(f => f.name);
      const startIdx = filesList.indexOf(lastSelected);
      const endIdx = filesList.indexOf(name);
      if (startIdx >= 0 && endIdx >= 0) {
        const [lo, hi] = startIdx < endIdx ? [startIdx, endIdx] : [endIdx, startIdx];
        for (let i = lo; i <= hi; i++) {
          selected.add(filesList[i]);
        }
      }
    } else {
      selected.clear();
      selected.add(name);
    }

    if (side === 'local') renderLocalFiles();
    else renderRemoteFiles();
    updateButtonStates();
  }

  function getSelectedNames(side) {
    return side === 'local' ? Array.from(state.localSelected) : Array.from(state.remoteSelected);
  }

  function updateButtonStates() {
    const hasLocalSel = state.localSelected.size > 0;
    const hasRemoteSel = state.remoteSelected.size > 0;
    $('#btn-upload').disabled = !hasLocalSel || !state.connected;
    $('#btn-download').disabled = !hasRemoteSel || !state.connected;
    $('#btn-compare').disabled = !state.connected;
    $('#btn-sync').disabled = !state.connected;
  }

  async function doConnect() {
    const config = {
      protocol: $('#conn-protocol').value,
      host: $('#conn-host').value.trim(),
      port: parseInt($('#conn-port').value) || 22,
      username: $('#conn-username').value.trim(),
      password: $('#conn-password').value
    };

    if (config.protocol === 'sftp') {
      const keyPath = $('#conn-private-key').value.trim();
      if (keyPath) config.privateKey = keyPath;
      const passphrase = $('#conn-passphrase').value;
      if (passphrase) config.passphrase = passphrase;
    }

    if (!config.host) {
      alert('Please enter a host address');
      return;
    }

    setConnectionStatus('connecting');
    const result = await api.connect(config);

    if (result.success) {
      state.connectionId = result.data;
      state.connected = true;
      setConnectionStatus('connected');
      hideModal('connect-modal');

      const favName = $('#conn-fav-name').value.trim();
      if (favName) {
        await api.favoritesSave({ name: favName, ...config });
      }

      await refreshRemote();
      updateButtonStates();
    } else {
      setConnectionStatus('disconnected');
      alert('Connection failed: ' + result.error);
    }
  }

  async function disconnect() {
    if (state.connectionId) {
      await api.disconnect(state.connectionId);
    }
    state.connectionId = null;
    state.connected = false;
    state.remoteFiles = [];
    state.remoteSelected.clear();
    setConnectionStatus('disconnected');
    renderRemoteFiles();
    updateButtonStates();
  }

  function setConnectionStatus(status) {
    const el = $('#connection-status');
    el.className = '';
    if (status === 'connected') {
      el.className = 'status-connected';
      el.textContent = '● Connected';
      $('#btn-connect').disabled = true;
      $('#btn-disconnect').disabled = false;
    } else if (status === 'connecting') {
      el.className = 'status-connecting';
      el.textContent = '● Connecting...';
      $('#btn-connect').disabled = true;
      $('#btn-disconnect').disabled = true;
    } else {
      el.className = 'status-disconnected';
      el.textContent = '● Disconnected';
      $('#btn-connect').disabled = false;
      $('#btn-disconnect').disabled = true;
    }
  }

  function uploadSelected() {
    const names = getSelectedNames('local');
    uploadFiles(names);
  }

  function downloadSelected() {
    const names = getSelectedNames('remote');
    downloadFiles(names);
  }

  async function uploadFiles(names) {
    if (!state.connected) return;
    const items = [];
    for (const name of names) {
      const file = state.localFiles.find(f => f.name === name);
      if (!file) continue;

      const sourcePath = file.path;
      const targetPath = state.remotePath === '/'
        ? `/${file.name}`
        : `${state.remotePath}/${file.name}`;

      items.push({
        direction: 'upload',
        sourcePath,
        targetPath,
        connectionId: state.connectionId,
        fileSize: file.size,
        isDir: file.isDirectory
      });
    }

    if (items.length > 0) {
      await api.startBatchTransfer(items);
    }
  }

  async function downloadFiles(names) {
    if (!state.connected) return;
    const items = [];
    for (const name of names) {
      const file = state.remoteFiles.find(f => f.name === name);
      if (!file) continue;

      const sourcePath = file.path;
      const targetPath = state.localPath.replace(/\//g, '\\') + '\\' + file.name;

      items.push({
        direction: 'download',
        sourcePath,
        targetPath,
        connectionId: state.connectionId,
        fileSize: file.size,
        isDir: file.isDirectory
      });
    }

    if (items.length > 0) {
      await api.startBatchTransfer(items);
    }
  }

  async function compareDirectories() {
    if (!state.connected) return;
    const result = await api.compareDirectories(state.connectionId, state.remotePath, state.localPath);
    if (result.success) {
      renderCompareResult(result.data);
      showModal('compare-modal');
    }
  }

  function renderCompareResult(comparison) {
    const container = $('#compare-result');
    let html = '';

    if (comparison.onlyLocal.length > 0) {
      html += `<div class="compare-group">
        <div class="compare-group-title only-local">Only in Local (${comparison.onlyLocal.length})</div>`;
      for (const f of comparison.onlyLocal) {
        html += `<div class="compare-item">
          <span class="file-icon">${f.isDirectory ? '📁' : '📄'}</span>
          <span class="file-name">${escapeHtml(f.name)}</span>
          <span class="file-size">${formatSize(f.size)}</span>
          <span class="diff-badge local-newer">Local only</span>
        </div>`;
      }
      html += '</div>';
    }

    if (comparison.onlyRemote.length > 0) {
      html += `<div class="compare-group">
        <div class="compare-group-title only-remote">Only in Remote (${comparison.onlyRemote.length})</div>`;
      for (const f of comparison.onlyRemote) {
        html += `<div class="compare-item">
          <span class="file-icon">${f.isDirectory ? '📁' : '📄'}</span>
          <span class="file-name">${escapeHtml(f.name)}</span>
          <span class="file-size">${formatSize(f.size)}</span>
          <span class="diff-badge remote-newer">Remote only</span>
        </div>`;
      }
      html += '</div>';
    }

    if (comparison.different.length > 0) {
      html += `<div class="compare-group">
        <div class="compare-group-title different">Different (${comparison.different.length})</div>`;
      for (const item of comparison.different) {
        const badge = item.status === 'local-newer' ? '<span class="diff-badge local-newer">Local newer</span>' :
                      item.status === 'remote-newer' ? '<span class="diff-badge remote-newer">Remote newer</span>' :
                      '<span class="diff-badge" style="background:rgba(244,67,54,0.2);color:#f44336">Type differs</span>';
        html += `<div class="compare-item">
          <span class="file-icon">${item.local.isDirectory ? '📁' : '📄'}</span>
          <span class="file-name">${escapeHtml(item.local.name)}</span>
          <span class="file-size">${formatSize(item.local.size)} / ${formatSize(item.remote.size)}</span>
          ${badge}
        </div>`;
      }
      html += '</div>';
    }

    if (comparison.onlyLocal.length === 0 && comparison.onlyRemote.length === 0 && comparison.different.length === 0) {
      html = '<div class="empty-state">Directories are in sync</div>';
    }

    container.innerHTML = html;

    applyDiffMarkers(comparison);
  }

  function applyDiffMarkers(comparison) {
    state.diffMarkers.local.clear();
    state.diffMarkers.remote.clear();

    for (const f of comparison.onlyLocal) {
      state.diffMarkers.local.set(f.name, 'local-only');
    }
    for (const f of comparison.onlyRemote) {
      state.diffMarkers.remote.set(f.name, 'remote-only');
    }
    for (const item of comparison.different) {
      state.diffMarkers.local.set(item.local.name, 'different');
      state.diffMarkers.remote.set(item.remote.name, 'different');
    }

    state.comparing = true;
    renderLocalFiles();
    renderRemoteFiles();
  }

  async function syncFromCompare() {
    hideModal('compare-modal');
    await syncDirectories();
  }

  async function syncDirectories() {
    if (!state.connected) return;
    const result = await api.compareDirectories(state.connectionId, state.remotePath, state.localPath);
    if (!result.success) return;

    const comparison = result.data;
    const items = [];

    for (const f of comparison.onlyLocal) {
      if (f.isDirectory) continue;
      const sourcePath = f.path;
      const targetPath = state.remotePath === '/' ? `/${f.name}` : `${state.remotePath}/${f.name}`;
      items.push({
        direction: 'upload',
        sourcePath,
        targetPath,
        connectionId: state.connectionId,
        fileSize: f.size,
        isDir: false
      });
    }

    for (const f of comparison.onlyRemote) {
      if (f.isDirectory) continue;
      const sourcePath = f.path;
      const targetPath = state.localPath.replace(/\//g, '\\') + '\\' + f.name;
      items.push({
        direction: 'download',
        sourcePath,
        targetPath,
        connectionId: state.connectionId,
        fileSize: f.size,
        isDir: false
      });
    }

    for (const item of comparison.different) {
      if (item.status === 'local-newer' && !item.local.isDirectory) {
        const sourcePath = item.local.path;
        const targetPath = state.remotePath === '/' ? `/${item.local.name}` : `${state.remotePath}/${item.local.name}`;
        items.push({
          direction: 'upload',
          sourcePath,
          targetPath,
          connectionId: state.connectionId,
          fileSize: item.local.size,
          isDir: false
        });
      } else if (item.status === 'remote-newer' && !item.remote.isDirectory) {
        const sourcePath = item.remote.path;
        const targetPath = state.localPath.replace(/\//g, '\\') + '\\' + item.remote.name;
        items.push({
          direction: 'download',
          sourcePath,
          targetPath,
          connectionId: state.connectionId,
          fileSize: item.remote.size,
          isDir: false
        });
      }
    }

    if (items.length > 0) {
      await api.startBatchTransfer(items);
    }
  }

  async function openFavorites() {
    const favorites = await api.favoritesGetAll();
    renderFavorites(favorites);
    showModal('favorites-modal');
  }

  function renderFavorites(favorites) {
    const container = $('#favorites-list');
    if (favorites.length === 0) {
      container.innerHTML = '<div class="empty-state">No saved favorites yet</div>';
      return;
    }
    container.innerHTML = favorites.map(fav => `
      <div class="favorite-item" data-id="${fav.id}">
        <div class="favorite-info">
          <div class="favorite-name">${escapeHtml(fav.name || fav.host)}</div>
          <div class="favorite-detail">${fav.protocol.toUpperCase()}://${fav.username}@${fav.host}:${fav.port}</div>
        </div>
        <div class="favorite-actions">
          <button class="btn btn-sm fav-connect" data-id="${fav.id}">Connect</button>
          <button class="btn btn-sm btn-danger fav-delete" data-id="${fav.id}">Delete</button>
        </div>
      </div>
    `).join('');

    container.querySelectorAll('.fav-connect').forEach(btn => {
      btn.addEventListener('click', async (e) => {
        e.stopPropagation();
        const fav = favorites.find(f => f.id === btn.dataset.id);
        if (fav) {
          $('#conn-protocol').value = fav.protocol;
          $('#conn-host').value = fav.host;
          $('#conn-port').value = fav.port;
          $('#conn-username').value = fav.username;
          $('#conn-password').value = fav.password || '';
          if (fav.privateKey) $('#conn-private-key').value = fav.privateKey;
          if (fav.passphrase) $('#conn-passphrase').value = fav.passphrase;
          $('#conn-protocol').dispatchEvent(new Event('change'));
          hideModal('favorites-modal');
          doConnect();
        }
      });
    });

    container.querySelectorAll('.fav-delete').forEach(btn => {
      btn.addEventListener('click', async (e) => {
        e.stopPropagation();
        await api.favoritesDelete(btn.dataset.id);
        openFavorites();
      });
    });
  }

  function renderLocalFiles() {
    const container = $('#local-file-list');
    const sorted = [...state.localFiles].sort((a, b) => {
      if (a.isDirectory !== b.isDirectory) return a.isDirectory ? -1 : 1;
      return a.name.localeCompare(b.name);
    });

    container.innerHTML = sorted.map(file => {
      const selected = state.localSelected.has(file.name);
      const diffClass = state.comparing && state.diffMarkers.local.has(file.name)
        ? `diff-${state.diffMarkers.local.get(file.name) === 'local-only' ? 'local' : 'different'}`
        : '';
      return `<div class="file-item ${selected ? 'selected' : ''} ${diffClass}"
        data-name="${escapeAttr(file.name)}" data-isdir="${file.isDirectory}" draggable="true">
        <span class="file-icon">${file.isDirectory ? '📁' : '📄'}</span>
        <span class="file-name" title="${escapeAttr(file.name)}">${escapeHtml(file.name)}</span>
        <span class="file-size">${file.isDirectory ? '' : formatSize(file.size)}</span>
        <span class="file-time">${formatTime(file.modifiedTime)}</span>
      </div>`;
    }).join('');
  }

  function renderRemoteFiles() {
    const container = $('#remote-file-list');
    if (!state.connected) {
      container.innerHTML = '<div class="empty-state">Not connected</div>';
      return;
    }

    const sorted = [...state.remoteFiles].sort((a, b) => {
      if (a.isDirectory !== b.isDirectory) return a.isDirectory ? -1 : 1;
      return a.name.localeCompare(b.name);
    });

    container.innerHTML = sorted.map(file => {
      const selected = state.remoteSelected.has(file.name);
      const diffClass = state.comparing && state.diffMarkers.remote.has(file.name)
        ? `diff-${state.diffMarkers.remote.get(file.name) === 'remote-only' ? 'remote' : 'different'}`
        : '';
      return `<div class="file-item ${selected ? 'selected' : ''} ${diffClass}"
        data-name="${escapeAttr(file.name)}" data-isdir="${file.isDirectory}" draggable="true">
        <span class="file-icon">${file.isDirectory ? '📁' : '📄'}</span>
        <span class="file-name" title="${escapeAttr(file.name)}">${escapeHtml(file.name)}</span>
        <span class="file-size">${file.isDirectory ? '' : formatSize(file.size)}</span>
        <span class="file-time">${formatTime(file.modifiedTime)}</span>
      </div>`;
    }).join('');
  }

  function renderTransfers() {
    const container = $('#transfer-list');
    const items = Array.from(state.transfers.values()).reverse();

    container.innerHTML = items.map(t => {
      const progressClass = t.status === 'completed' ? 'completed' :
                            t.status === 'failed' ? 'failed' :
                            t.status === 'paused' ? 'paused' : '';

      let dirIcon, sourceShort, targetShort, progressText, speedText, etaText;

      if (t.operation === 'mkdir-remote') {
        dirIcon = '📁';
        sourceShort = '[Create Dir]';
        targetShort = t.config.targetPath.split('/').pop() || t.config.targetPath;
        progressText = t.status === 'queued' ? '...' : 'OK';
        speedText = '';
        etaText = '';
      } else if (t.operation === 'mkdir-local') {
        dirIcon = '📁';
        sourceShort = '[Create Dir]';
        targetShort = t.config.targetPath.split(/[\\/]/).pop() || t.config.targetPath;
        progressText = t.status === 'queued' ? '...' : 'OK';
        speedText = '';
        etaText = '';
      } else {
        dirIcon = t.config.direction === 'upload' ? '⬆' : '⬇';
        sourceShort = t.config.sourcePath.split(/[\\/]/).pop() || t.config.sourcePath;
        targetShort = t.config.targetPath.split(/[\\/]/).pop() || t.config.targetPath;
        progressText = Math.round(t.progress || 0) + '%';
        speedText = t.status === 'transferring' ? formatSpeed(t.speed) : '';
        etaText = t.status === 'transferring' && t.eta > 0 ? formatEta(t.eta) : '';
      }

      const progress = Math.round(t.progress || 0);
      const showProgressBar = !t.operation || !t.operation.startsWith('mkdir');

      let actions = '';
      if (t.status === 'transferring') {
        actions = `<button class="btn-icon" data-action="pause" data-id="${t.id}" title="Pause">⏸</button>
                   <button class="btn-icon" data-action="cancel" data-id="${t.id}" title="Cancel">✕</button>`;
      } else if (t.status === 'paused') {
        actions = `<button class="btn-icon" data-action="resume" data-id="${t.id}" title="Resume">▶</button>
                   <button class="btn-icon" data-action="cancel" data-id="${t.id}" title="Cancel">✕</button>`;
      } else if (t.status === 'failed') {
        actions = `<button class="btn-icon" data-action="retry" data-id="${t.id}" title="Retry">🔄</button>
                   <button class="btn-icon" data-action="cancel" data-id="${t.id}" title="Remove">✕</button>`;
      } else if (t.status === 'queued') {
        actions = `<button class="btn-icon" data-action="cancel" data-id="${t.id}" title="Cancel">✕</button>`;
      }

      const progressBarHtml = showProgressBar
        ? `<div class="progress-bar">
            <div class="progress-fill ${progressClass}" style="width:${progress}%"></div>
            <span class="progress-text">${progressText}</span>
          </div>`
        : `<div class="progress-bar">
            <div class="progress-fill ${progressClass}" style="width:${t.status === 'completed' ? 100 : 0}%"></div>
            <span class="progress-text">${progressText}</span>
          </div>`;

      return `<div class="transfer-item">
        <span class="col-direction">${dirIcon}</span>
        <span class="col-source" title="${escapeAttr(t.config.sourcePath)}">${escapeHtml(sourceShort)}</span>
        <span class="col-target" title="${escapeAttr(t.config.targetPath)}">${escapeHtml(targetShort)}</span>
        <span class="col-progress">${progressBarHtml}</span>
        <span class="col-speed">${speedText}</span>
        <span class="col-eta">${etaText}</span>
        <span class="col-status"><span class="status-badge status-${t.status}">${t.status}</span></span>
        <span class="col-actions"><div class="transfer-actions">${actions}</div></span>
      </div>`;
    }).join('');

    container.querySelectorAll('.btn-icon[data-action]').forEach(btn => {
      btn.addEventListener('click', async () => {
        const action = btn.dataset.action;
        const id = btn.dataset.id;
        if (action === 'pause') await api.pauseTransfer(id);
        else if (action === 'resume') await api.resumeTransfer(id);
        else if (action === 'cancel') await api.cancelTransfer(id);
        else if (action === 'retry') await api.retryTransfer(id);
      });
    });
  }

  function renderLog() {
    const container = $('#log-list');
    const last200 = state.logs.slice(-200);
    container.innerHTML = last200.map(log => {
      const time = new Date(log.timestamp).toLocaleTimeString();
      const levelClass = `log-level-${log.level}`;
      const typeIcon = log.type === 'app' ? '📌' : '📦';
      return `<div class="log-entry">
        <span class="log-time">${time}</span>
        <span class="log-level ${levelClass}">[${log.level.toUpperCase()}]</span>
        <span class="log-message">${typeIcon} ${escapeHtml(log.message)}</span>
      </div>`;
    }).join('');
    container.scrollTop = container.scrollHeight;
  }

  function showModal(id) {
    $(`#${id}`).classList.remove('hidden');
  }

  function hideModal(id) {
    $(`#${id}`).classList.add('hidden');
  }

  function formatSize(bytes) {
    if (!bytes || bytes === 0) return '';
    const units = ['B', 'KB', 'MB', 'GB', 'TB'];
    let i = 0;
    let size = bytes;
    while (size >= 1024 && i < units.length - 1) {
      size /= 1024;
      i++;
    }
    return size.toFixed(i === 0 ? 0 : 1) + ' ' + units[i];
  }

  function formatTime(isoString) {
    if (!isoString) return '';
    try {
      const d = new Date(isoString);
      const pad = (n) => String(n).padStart(2, '0');
      return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
    } catch {
      return '';
    }
  }

  function formatSpeed(bytesPerSec) {
    if (!bytesPerSec || bytesPerSec <= 0) return '';
    return formatSize(bytesPerSec) + '/s';
  }

  function formatEta(seconds) {
    if (!seconds || seconds <= 0) return '';
    if (seconds < 60) return Math.round(seconds) + 's';
    if (seconds < 3600) return Math.round(seconds / 60) + 'm ' + Math.round(seconds % 60) + 's';
    return Math.round(seconds / 3600) + 'h ' + Math.round((seconds % 3600) / 60) + 'm';
  }

  function escapeHtml(str) {
    if (!str) return '';
    return str.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }

  function escapeAttr(str) {
    if (!str) return '';
    return str.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/'/g, '&#39;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  }

  init();
})();
