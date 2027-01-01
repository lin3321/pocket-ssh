(() => {
  'use strict';

  // Extract and hide access token from URL
  const urlParams = new URLSearchParams(window.location.search);
  let appToken = urlParams.get('token') || sessionStorage.getItem('pocket_ssh_token') || '';
  if (appToken) {
    sessionStorage.setItem('pocket_ssh_token', appToken);
    if (urlParams.has('token')) {
      window.history.replaceState({}, document.title, window.location.pathname);
    }
  }

  // Persistent WebSocket lifecycle channel (immune to background tab JS timer throttling!)
  let isShuttingDown = false;
  let lifecycleWS = null;
  let lifecycleReconnectTimer = null;

  function connectLifecycleWS() {
    if (!appToken || isShuttingDown) return;
    if (lifecycleWS && (lifecycleWS.readyState === WebSocket.OPEN || lifecycleWS.readyState === WebSocket.CONNECTING)) {
      return;
    }
    const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const url = `${proto}//${window.location.host}/ws/lifecycle?token=${encodeURIComponent(appToken)}`;
    try {
      const sock = new WebSocket(url);
      lifecycleWS = sock;
      sock.onclose = () => {
        if (lifecycleWS === sock) lifecycleWS = null;
        if (!isShuttingDown) {
          clearTimeout(lifecycleReconnectTimer);
          lifecycleReconnectTimer = setTimeout(connectLifecycleWS, 2000);
        }
      };
      sock.onerror = () => {
        try { sock.close(); } catch {}
      };
    } catch {}
  }

  function sendHeartbeat() {
    if (!appToken || isShuttingDown) return;
    fetch('/api/heartbeat', {
      method: 'POST',
      headers: { 'X-App-Token': appToken },
    }).catch(() => {});
  }
  connectLifecycleWS();
  sendHeartbeat();
  const heartbeatTimer = setInterval(() => {
    connectLifecycleWS();
    sendHeartbeat();
  }, 15000);
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) {
      connectLifecycleWS();
      sendHeartbeat();
    }
  });
  window.addEventListener('online', () => {
    connectLifecycleWS();
    sendHeartbeat();
  });
  window.addEventListener('beforeunload', () => {
    if (!appToken || isShuttingDown) return;
    try {
      navigator.sendBeacon(`/api/page-unload?token=${encodeURIComponent(appToken)}`);
    } catch {}
  });

  // DOM Elements
  const loginModal = document.getElementById('loginModal');
  const closeLoginModalBtn = document.getElementById('closeLoginModalBtn');
  const shutdownOverlay = document.getElementById('shutdownOverlay');
  const connectForm = document.getElementById('connectForm');
  const hostInput = document.getElementById('hostInput');
  const portInput = document.getElementById('portInput');
  const userInput = document.getElementById('userInput');
  const passphraseInput = document.getElementById('passphraseInput');
  const passwordInput = document.getElementById('passwordInput');
  const pemFileInput = document.getElementById('pemFileInput');
  const pemTextInput = document.getElementById('pemTextInput');
  const dropZone = document.getElementById('dropZone');
  const dropTitle = document.getElementById('dropTitle');
  const dropSub = document.getElementById('dropSub');
  const togglePasteBtn = document.getElementById('togglePasteBtn');
  const clearPemBtn = document.getElementById('clearPemBtn');
  const togglePwdBtn = document.getElementById('togglePwdBtn');
  const saveBookmarkCheck = document.getElementById('saveBookmarkCheck');
  const errorBox = document.getElementById('errorBox');
  const connectBtn = document.getElementById('connectBtn');
  const connectBtnText = document.getElementById('connectBtnText');
  const bookmarkSection = document.getElementById('bookmarkSection');
  const bookmarkList = document.getElementById('bookmarkList');

  const tabBar = document.getElementById('tabBar');
  const addConnBtn = document.getElementById('addConnBtn');
  const emptyAddBtn = document.getElementById('emptyAddBtn');
  const splitModeBtn = document.getElementById('splitModeBtn');
  const panesGrid = document.getElementById('panesGrid');
  const emptyWorkspace = document.getElementById('emptyWorkspace');

  const screenshotBtn = document.getElementById('screenshotBtn');
  const screenshotDelayBtn = document.getElementById('screenshotDelayBtn');
  const quickUploadBtn = document.getElementById('quickUploadBtn');
  const quickUploadInput = document.getElementById('quickUploadInput');
  const autoInsertPathCheck = document.getElementById('autoInsertPathCheck');
  const unfreezeBtn = document.getElementById('unfreezeBtn');
  const tmuxBtn = document.getElementById('tmuxBtn');
  const sftpBtn = document.getElementById('sftpBtn');
  const fontDecBtn = document.getElementById('fontDecBtn');
  const fontIncBtn = document.getElementById('fontIncBtn');
  const shutdownBtn = document.getElementById('shutdownBtn');

  const uploadResultBar = document.getElementById('uploadResultBar');
  const uploadResultText = document.getElementById('uploadResultText');
  const uploadCopyBtn = document.getElementById('uploadCopyBtn');
  const uploadInsertBtn = document.getElementById('uploadInsertBtn');
  const uploadCloseBtn = document.getElementById('uploadCloseBtn');

  const sftpDrawer = document.getElementById('sftpDrawer');
  const sftpTitle = document.getElementById('sftpTitle');
  const closeSftpBtn = document.getElementById('closeSftpBtn');
  const sftpUpBtn = document.getElementById('sftpUpBtn');
  const sftpPathInput = document.getElementById('sftpPathInput');
  const sftpGoBtn = document.getElementById('sftpGoBtn');
  const sftpDropUpload = document.getElementById('sftpDropUpload');
  const sftpFileInput = document.getElementById('sftpFileInput');
  const sftpStatus = document.getElementById('sftpStatus');
  const sftpList = document.getElementById('sftpList');
  const toastEl = document.getElementById('toast');

  // State
  let authType = 'pem';
  let loadedPemContent = '';
  let loadedPemName = '';
  let fontSize = parseInt(localStorage.getItem('pocket_ssh_font_size') || '14', 10);
  let splitMode = false; // false = tabs, true = simultaneous multi-VPS split grid
  let activeKey = ''; // local key of focused SessionObj
  let keySeq = 0;
  let toastTimer = null;
  let uploadBarTimer = null;
  let lastUploadedInfo = { sessionKey: '', paths: [] };
  let quickUploadTargetKey = '';

  /** @type {Map<string, any>} */
  const sessions = new Map();
  const textEncoder = new TextEncoder();

  // Persist auto-insert preference
  const savedAutoInsert = localStorage.getItem('pocket_ssh_auto_insert');
  if (savedAutoInsert !== null) {
    autoInsertPathCheck.checked = savedAutoInsert === '1';
  }
  autoInsertPathCheck.addEventListener('change', () => {
    localStorage.setItem('pocket_ssh_auto_insert', autoInsertPathCheck.checked ? '1' : '0');
  });

  function showToast(msg, duration = 2600) {
    toastEl.textContent = msg;
    toastEl.classList.remove('hidden');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => toastEl.classList.add('hidden'), duration);
  }

  function showError(msg) {
    errorBox.textContent = msg;
    errorBox.classList.remove('hidden');
  }

  function clearError() {
    errorBox.classList.add('hidden');
  }

  function shellEscapePath(p) {
    if (!/[\s'"\\$`!*?()&;|<>]/.test(p)) {
      return p;
    }
    return "'" + p.replace(/'/g, "'\\''") + "'";
  }

  function getUploadTargetDirForSession(s) {
    if (!sftpDrawer.classList.contains('hidden') && s && s.key === activeKey && s.sftpCwd && s.sftpCwd !== '~') {
      return s.sftpCwd;
    }
    return '~/uploads';
  }

  function showUploadResult(s, paths, autoInserted) {
    lastUploadedInfo = { sessionKey: s.key, paths };
    const display = paths.length === 1 ? paths[0] : `已上传 ${paths.length} 个文件 (${paths[paths.length - 1]})`;
    uploadResultText.textContent = autoInserted
      ? `✅ [${s.host}] 已上传并填入路径: ${display}`
      : `✅ [${s.host}] 已上传: ${display}`;
    uploadResultText.title = paths.join('\n');
    uploadResultBar.classList.remove('hidden');
    clearTimeout(uploadBarTimer);
    uploadBarTimer = setTimeout(() => uploadResultBar.classList.add('hidden'), 12000);
  }

  uploadCopyBtn.addEventListener('click', () => {
    if (!lastUploadedInfo.paths.length) return;
    const txt = lastUploadedInfo.paths.map(shellEscapePath).join(' ');
    navigator.clipboard.writeText(txt).then(() => showToast('已复制远程路径'));
  });

  uploadInsertBtn.addEventListener('click', () => {
    if (!lastUploadedInfo.paths.length) return;
    const target = sessions.get(lastUploadedInfo.sessionKey) || getActiveSession();
    if (!target) return;
    const txt = lastUploadedInfo.paths.map(shellEscapePath).join(' ') + ' ';
    sendSessionInput(target, txt);
    if (target.term) target.term.focus();
    showToast(`已填入 ${target.host} 终端`);
  });

  uploadCloseBtn.addEventListener('click', () => {
    uploadResultBar.classList.add('hidden');
  });

  function makeClipboardImageFile(blob) {
    const now = new Date();
    const pad = (n) => String(n).padStart(2, '0');
    const ts = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
    const extMap = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp', 'image/gif': 'gif' };
    const ext = extMap[blob.type] || 'png';
    return new File([blob], `screenshot-${ts}.${ext}`, { type: blob.type || 'image/png' });
  }

  async function uploadFilesToSession(s, files, targetDir, allowAutoInsert = true) {
    if (!s || !s.sessionId || !files || files.length === 0) return;
    const dir = targetDir || getUploadTargetDirForSession(s);
    const uploadedPaths = [];
    const fileArr = Array.from(files);

    showToast(`正在上传 ${fileArr.length} 个文件到 ${s.host}:${dir} ...`, 12000);
    const refreshSftpAfter = !sftpDrawer.classList.contains('hidden') && s.key === activeKey;
    if (refreshSftpAfter) {
      sftpStatus.classList.remove('hidden');
    }

    for (let i = 0; i < fileArr.length; i++) {
      const f = fileArr[i];
      if (refreshSftpAfter) {
        sftpStatus.textContent = `正在上传 (${i + 1}/${fileArr.length}): ${f.name} ...`;
      }
      const fd = new FormData();
      fd.append('file', f, f.name);
      try {
        const resp = await fetch(
          `/api/sftp/upload?sessionId=${encodeURIComponent(s.sessionId)}&path=${encodeURIComponent(dir)}`,
          {
            method: 'POST',
            headers: { 'X-App-Token': appToken },
            body: fd,
          }
        );
        const data = await resp.json();
        if (!resp.ok) throw new Error(data.error || '上传失败');
        uploadedPaths.push(data.remotePath);
      } catch (err) {
        showToast(`上传失败: ${err.message}`, 4500);
        if (refreshSftpAfter) {
          sftpStatus.textContent = `上传失败: ${err.message}`;
        }
        return;
      }
    }

    let inserted = false;
    if (allowAutoInsert && autoInsertPathCheck.checked && uploadedPaths.length > 0 && s.ws && s.ws.readyState === WebSocket.OPEN) {
      const escaped = uploadedPaths.map(shellEscapePath).join(' ') + ' ';
      sendSessionInput(s, escaped);
      inserted = true;
    }

    showToast(inserted ? `已上传到 ${s.host} 并自动填入路径` : `已上传 ${uploadedPaths.length} 个文件到 ${s.host}`, 2800);
    showUploadResult(s, uploadedPaths, inserted);

    if (refreshSftpAfter) {
      loadSftpDir(s.sftpCwd || dir);
    }
    if (s.term) s.term.focus();
  }

  async function tryPasteClipboardWithImageFallback(s) {
    if (!s) return false;
    if (navigator.clipboard && navigator.clipboard.read) {
      try {
        const clipItems = await navigator.clipboard.read();
        const imgFiles = [];
        for (const ci of clipItems) {
          const imgType = ci.types.find((t) => t.startsWith('image/'));
          if (imgType) {
            const blob = await ci.getType(imgType);
            imgFiles.push(makeClipboardImageFile(blob));
          }
        }
        if (imgFiles.length > 0) {
          await uploadFilesToSession(s, imgFiles, getUploadTargetDirForSession(s), true);
          return true;
        }
      } catch {
        // Fallback to plain text
      }
    }
    if (navigator.clipboard && navigator.clipboard.readText) {
      try {
        const txt = await navigator.clipboard.readText();
        if (txt) {
          sendSessionInput(s, txt);
          return true;
        }
      } catch {}
    }
    return false;
  }

  // Global paste handler for screenshots / images while terminal is active
  window.addEventListener('paste', (e) => {
    if (!loginModal.classList.contains('hidden')) return;
    const s = getActiveSession();
    if (!s || !s.sessionId) return;
    const ae = document.activeElement;
    if (ae && (ae.tagName === 'INPUT' || ae.tagName === 'TEXTAREA') && !panesGrid.contains(ae)) {
      return;
    }
    const items = e.clipboardData && e.clipboardData.items;
    if (!items) return;

    const imageFiles = [];
    for (let i = 0; i < items.length; i++) {
      const item = items[i];
      if (item.kind === 'file' && item.type && item.type.startsWith('image/')) {
        const blob = item.getAsFile();
        if (blob) imageFiles.push(makeClipboardImageFile(blob));
      }
    }
    if (imageFiles.length > 0) {
      e.preventDefault();
      e.stopPropagation();
      uploadFilesToSession(s, imageFiles, getUploadTargetDirForSession(s), true);
    }
  }, true);

  function openLoginModal() {
    clearError();
    closeLoginModalBtn.classList.toggle('hidden', sessions.size === 0);
    loginModal.classList.remove('hidden');
    hostInput.focus();
  }

  function closeLoginModal() {
    if (sessions.size === 0) return;
    loginModal.classList.add('hidden');
    const act = getActiveSession();
    if (act && act.term) act.term.focus();
  }

  closeLoginModalBtn.addEventListener('click', closeLoginModal);
  loginModal.addEventListener('mousedown', (e) => {
    if (e.target === loginModal && sessions.size > 0) closeLoginModal();
  });

  // Bookmarks (host/port/user/authType ONLY - never secrets)
  const BOOKMARKS_KEY = 'pocket_ssh_bookmarks_v1';
  function getBookmarks() {
    try {
      return JSON.parse(localStorage.getItem(BOOKMARKS_KEY) || '[]');
    } catch {
      return [];
    }
  }
  function saveBookmark(item) {
    const list = getBookmarks().filter(
      (b) => !(b.host === item.host && b.port === item.port && b.user === item.user)
    );
    list.unshift({ host: item.host, port: item.port, user: item.user, authType: item.authType });
    localStorage.setItem(BOOKMARKS_KEY, JSON.stringify(list.slice(0, 12)));
    renderBookmarks();
  }
  function deleteBookmark(index) {
    const list = getBookmarks();
    list.splice(index, 1);
    localStorage.setItem(BOOKMARKS_KEY, JSON.stringify(list));
    renderBookmarks();
  }
  function renderBookmarks() {
    const list = getBookmarks();
    bookmarkList.innerHTML = '';
    if (list.length === 0) {
      bookmarkSection.classList.add('hidden');
      return;
    }
    bookmarkSection.classList.remove('hidden');
    list.forEach((b, idx) => {
      const chip = document.createElement('div');
      chip.className = 'bookmark-chip';
      const label = document.createElement('span');
      label.textContent = `${b.user}@${b.host}:${b.port}`;
      label.onclick = () => {
        hostInput.value = b.host;
        portInput.value = b.port;
        userInput.value = b.user;
        switchAuthTab(b.authType || 'pem');
      };
      const del = document.createElement('span');
      del.className = 'bookmark-del';
      del.textContent = '×';
      del.title = '删除书签';
      del.onclick = (e) => {
        e.stopPropagation();
        deleteBookmark(idx);
      };
      chip.appendChild(label);
      chip.appendChild(del);
      bookmarkList.appendChild(chip);
    });
  }
  renderBookmarks();

  document.querySelectorAll('.pill-btn[data-user]').forEach((btn) => {
    btn.addEventListener('click', () => {
      userInput.value = btn.dataset.user;
    });
  });

  function switchAuthTab(type) {
    authType = type;
    document.querySelectorAll('.auth-tab').forEach((t) => {
      t.classList.toggle('active', t.dataset.auth === type);
    });
    document.getElementById('pemPanel').classList.toggle('hidden', type !== 'pem');
    document.getElementById('passwordPanel').classList.toggle('hidden', type !== 'password');
    clearError();
  }
  document.querySelectorAll('.auth-tab').forEach((tab) => {
    tab.addEventListener('click', () => switchAuthTab(tab.dataset.auth));
  });

  // PEM file upload & drag-drop
  function handlePemFile(file) {
    if (!file) return;
    if (file.size > 256 * 1024) {
      showError('私钥文件过大（超过 256KB），请确认选择的是 .pem / .key 私钥文件');
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      loadedPemContent = String(reader.result || '').trim();
      loadedPemName = file.name;
      pemTextInput.value = loadedPemContent;
      dropZone.classList.add('loaded');
      dropTitle.textContent = `已加载私钥：${file.name}`;
      dropSub.textContent = `${file.size} 字节 · 连接多台同密钥 VPS 可直接复用`;
      clearPemBtn.classList.remove('hidden');
      clearError();
    };
    reader.readAsText(file);
  }

  dropZone.addEventListener('click', () => pemFileInput.click());
  pemFileInput.addEventListener('change', (e) => {
    if (e.target.files && e.target.files[0]) handlePemFile(e.target.files[0]);
  });
  dropZone.addEventListener('dragover', (e) => {
    e.preventDefault();
    dropZone.classList.add('dragover');
  });
  dropZone.addEventListener('dragleave', () => dropZone.classList.remove('dragover'));
  dropZone.addEventListener('drop', (e) => {
    e.preventDefault();
    dropZone.classList.remove('dragover');
    if (e.dataTransfer.files && e.dataTransfer.files[0]) handlePemFile(e.dataTransfer.files[0]);
  });
  togglePasteBtn.addEventListener('click', () => pemTextInput.classList.toggle('hidden'));
  clearPemBtn.addEventListener('click', () => {
    loadedPemContent = '';
    loadedPemName = '';
    pemTextInput.value = '';
    pemFileInput.value = '';
    dropZone.classList.remove('loaded');
    dropTitle.textContent = '点击选择或拖拽 AWS .pem 私钥文件到这里';
    dropSub.textContent = '仅在内存中使用，绝不写入本机硬盘';
    clearPemBtn.classList.add('hidden');
  });
  togglePwdBtn.addEventListener('click', () => {
    passwordInput.type = passwordInput.type === 'password' ? 'text' : 'password';
  });

  // ==================== MULTI-SESSION WORKSPACE ENGINE ====================

  function getActiveSession() {
    return sessions.get(activeKey) || null;
  }

  function updateLayoutClasses() {
    const count = sessions.size;
    emptyWorkspace.classList.toggle('hidden', count > 0);
    panesGrid.classList.toggle('mode-split', splitMode);
    panesGrid.classList.toggle('mode-tabs', !splitMode);
    panesGrid.classList.remove('count-1', 'count-2', 'count-3', 'count-4', 'count-many');
    if (count <= 1) panesGrid.classList.add('count-1');
    else if (count === 2) panesGrid.classList.add('count-2');
    else if (count === 3) panesGrid.classList.add('count-3');
    else if (count === 4) panesGrid.classList.add('count-4');
    else panesGrid.classList.add('count-many');

    splitModeBtn.classList.toggle('active-mode', splitMode);
    splitModeBtn.textContent = splitMode ? '📑 切回单屏' : `⊞ 同屏分屏${count > 1 ? ` (${count})` : ''}`;

    sessions.forEach((s) => {
      s.paneEl.classList.toggle('is-active', s.key === activeKey);
    });

    renderTabBar();
    refitAllVisible();
  }

  function renderTabBar() {
    tabBar.innerHTML = '';
    sessions.forEach((s) => {
      const tab = document.createElement('div');
      tab.className = `session-tab ${s.key === activeKey ? 'active' : ''}`;
      tab.onclick = () => focusSession(s.key);

      const dot = document.createElement('span');
      dot.className = `status-dot ${s.connected ? '' : 'disconnected'}`;
      const label = document.createElement('span');
      label.textContent = `${s.user}@${s.host}`;
      const rtt = document.createElement('span');
      rtt.className = `tab-rtt ${s.rttWarn ? 'warn' : ''}`;
      rtt.textContent = s.rttText;
      const closeBtn = document.createElement('button');
      closeBtn.className = 'tab-close';
      closeBtn.textContent = '×';
      closeBtn.title = '断开并关闭此 VPS';
      closeBtn.onclick = (e) => {
        e.stopPropagation();
        closeSession(s.key);
      };

      tab.appendChild(dot);
      tab.appendChild(label);
      tab.appendChild(rtt);
      tab.appendChild(closeBtn);
      tabBar.appendChild(tab);
    });
  }

  function focusSession(key) {
    if (!sessions.has(key)) return;
    const prevKey = activeKey;
    activeKey = key;
    updateLayoutClasses();
    const s = sessions.get(key);
    if (s && s.term) {
      setTimeout(() => {
        fitSession(s);
        s.term.focus();
      }, 30);
    }
    if (!sftpDrawer.classList.contains('hidden') && prevKey !== key) {
      loadSftpDir(s.sftpCwd || '~');
    }
  }

  function fitSession(s) {
    if (!s || !s.term || !s.fitAddon) return;
    if (!splitMode && s.key !== activeKey) return;
    try {
      s.fitAddon.fit();
      if (s.ws && s.ws.readyState === WebSocket.OPEN) {
        s.ws.send(JSON.stringify({ type: 'resize', cols: s.term.cols, rows: s.term.rows }));
      }
    } catch {}
  }

  function refitAllVisible() {
    setTimeout(() => {
      sessions.forEach((s) => fitSession(s));
    }, 60);
  }

  function sendSessionInput(s, str) {
    if (!s || !s.ws || s.ws.readyState !== WebSocket.OPEN) return;
    s.ws.send(textEncoder.encode(str));
  }

  function createSessionPane(s) {
    const pane = document.createElement('div');
    pane.className = 'term-pane';
    pane.onmousedown = () => {
      if (activeKey !== s.key) focusSession(s.key);
    };

    const header = document.createElement('div');
    header.className = 'pane-header';
    header.innerHTML = `
      <div class="pane-header-left">
        <span class="status-dot"></span>
        <span class="pane-title">${s.user}@${s.host}:${s.port}</span>
        <span class="rtt-badge">连接中...</span>
      </div>
      <div class="pane-header-right">
        <button class="pane-btn shot" data-act="screenshot" title="截图并上传到此 VPS">📷</button>
        <button class="pane-btn upload" data-act="upload" title="上传文件/图片到此 VPS">⬆</button>
        <button class="pane-btn" data-act="unfreeze" title="解冻并重绘">🔄</button>
        <button class="pane-btn" data-act="sftp" title="打开此机 SFTP 文件">📁</button>
        <button class="pane-btn" data-act="reconnect" title="重连">🔌</button>
        <button class="pane-btn danger" data-act="close" title="断开并关闭">✕</button>
      </div>
    `;

    const body = document.createElement('div');
    body.className = 'pane-body';
    const termEl = document.createElement('div');
    termEl.className = 'pane-term-el';

    const dropOverlay = document.createElement('div');
    dropOverlay.className = 'pane-drop-overlay hidden';
    dropOverlay.innerHTML = `
      <div class="pane-drop-box">
        <div class="pane-drop-icon">📤</div>
        <div class="pane-drop-title">松开鼠标，立即上传到 ${s.host}</div>
        <div class="pane-drop-sub">目标目录：~/uploads（上传后自动填入路径）</div>
      </div>
    `;

    const banner = document.createElement('div');
    banner.className = 'disconnect-banner hidden';
    banner.innerHTML = `
      <span class="dc-reason">连接已断开</span>
      <button class="banner-btn" data-act="reconnect">立即重连</button>
      <button class="banner-btn secondary" data-act="close">关闭标签</button>
    `;

    body.appendChild(termEl);
    body.appendChild(dropOverlay);
    body.appendChild(banner);
    pane.appendChild(header);
    pane.appendChild(body);
    panesGrid.appendChild(pane);

    s.paneEl = pane;
    s.termEl = termEl;
    s.paneDot = header.querySelector('.status-dot');
    s.paneRtt = header.querySelector('.rtt-badge');
    s.bannerEl = banner;
    s.bannerReason = banner.querySelector('.dc-reason');

    // Per-pane drag-and-drop file/image upload
    let dragDepth = 0;
    const dropSubEl = dropOverlay.querySelector('.pane-drop-sub');
    body.addEventListener('dragenter', (e) => {
      if (!s.sessionId) return;
      if (e.dataTransfer && Array.from(e.dataTransfer.types || []).includes('Files')) {
        e.preventDefault();
        dragDepth++;
        const dir = getUploadTargetDirForSession(s);
        dropSubEl.textContent = `目标目录：${dir}${autoInsertPathCheck.checked ? '（上传后自动填入远程路径）' : ''}`;
        dropOverlay.classList.remove('hidden');
      }
    });
    body.addEventListener('dragover', (e) => {
      if (!s.sessionId) return;
      if (e.dataTransfer && Array.from(e.dataTransfer.types || []).includes('Files')) {
        e.preventDefault();
      }
    });
    body.addEventListener('dragleave', () => {
      dragDepth = Math.max(0, dragDepth - 1);
      if (dragDepth === 0) dropOverlay.classList.add('hidden');
    });
    body.addEventListener('drop', (e) => {
      dragDepth = 0;
      dropOverlay.classList.add('hidden');
      if (!s.sessionId) return;
      if (e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files.length > 0) {
        e.preventDefault();
        focusSession(s.key);
        uploadFilesToSession(s, e.dataTransfer.files, getUploadTargetDirForSession(s), true);
      }
    });

    const handleAction = (act) => {
      if (act === 'screenshot') {
        focusSession(s.key);
        triggerScreenshot(s, 0);
      } else if (act === 'upload') {
        focusSession(s.key);
        quickUploadTargetKey = s.key;
        quickUploadInput.click();
      } else if (act === 'unfreeze') {
        unfreezeSession(s);
      } else if (act === 'sftp') {
        focusSession(s.key);
        sftpDrawer.classList.remove('hidden');
        refitAllVisible();
        loadSftpDir(s.sftpCwd || '~');
      } else if (act === 'reconnect') {
        reconnectSession(s);
      } else if (act === 'close') {
        closeSession(s.key);
      }
    };

    header.querySelectorAll('[data-act]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        handleAction(btn.dataset.act);
      });
    });
    banner.querySelectorAll('[data-act]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        handleAction(btn.dataset.act);
      });
    });

    // Init xterm.js instance dedicated to this VPS
    const term = new window.Terminal({
      allowProposedApi: true,
      cursorBlink: true,
      cursorStyle: 'block',
      fontSize: fontSize,
      fontFamily: '"Cascadia Mono", "Cascadia Code", "JetBrains Mono", "Fira Code", Menlo, Consolas, "PingFang SC", "Microsoft YaHei", monospace',
      lineHeight: 1.15,
      scrollback: 8000,
      fastScrollModifier: 'alt',
      theme: {
        background: '#0b0f14',
        foreground: '#e6edf3',
        cursor: '#58a6ff',
        selectionBackground: 'rgba(56, 139, 253, 0.35)',
        black: '#484f58',
        red: '#ff7b72',
        green: '#3fb950',
        yellow: '#d29922',
        blue: '#58a6ff',
        magenta: '#bc8cff',
        cyan: '#39c5cf',
        white: '#b1bac4',
        brightBlack: '#6e7681',
        brightRed: '#ffa198',
        brightGreen: '#56d364',
        brightYellow: '#e3b341',
        brightBlue: '#79c0ff',
        brightMagenta: '#d2a8ff',
        brightCyan: '#56d4dd',
        brightWhite: '#f0f6fc',
      },
    });

    const fitAddon = new window.FitAddon.FitAddon();
    term.loadAddon(fitAddon);
    if (window.WebLinksAddon && window.WebLinksAddon.WebLinksAddon) {
      term.loadAddon(new window.WebLinksAddon.WebLinksAddon());
    }
    if (window.Unicode11Addon && window.Unicode11Addon.Unicode11Addon) {
      const unicode11 = new window.Unicode11Addon.Unicode11Addon();
      term.loadAddon(unicode11);
      term.unicode.activeVersion = '11';
    }

    term.open(termEl);

    term.attachCustomKeyEventHandler((ev) => {
      if (ev.type !== 'keydown') return true;
      const isSmartCtrlC = ev.ctrlKey && !ev.shiftKey && !ev.altKey && !ev.metaKey && ev.code === 'KeyC';
      const isCopy = (ev.ctrlKey && ev.shiftKey && ev.code === 'KeyC') || (ev.metaKey && ev.code === 'KeyC');
      const isShiftPaste = (ev.ctrlKey && ev.shiftKey && ev.code === 'KeyV') || (ev.metaKey && ev.code === 'KeyV');
      const isCtrlV = ev.ctrlKey && !ev.shiftKey && !ev.altKey && !ev.metaKey && ev.code === 'KeyV';

      if ((isCopy || isSmartCtrlC) && term.hasSelection()) {
        navigator.clipboard
          .writeText(term.getSelection())
          .then(() => {
            term.clearSelection();
            showToast('已复制选中内容');
          })
          .catch(() => {});
        return false;
      }
      if (isShiftPaste) {
        tryPasteClipboardWithImageFallback(s);
        return false;
      }
      if (isCtrlV) {
        // Let browser fire native paste event so screenshot image upload + text paste both work
        return false;
      }
      return true;
    });

    termEl.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      if (term.hasSelection()) {
        navigator.clipboard.writeText(term.getSelection()).then(() => {
          term.clearSelection();
          showToast('已复制');
        });
      } else {
        tryPasteClipboardWithImageFallback(s);
      }
    });

    term.onData((data) => sendSessionInput(s, data));
    term.onBinary((data) => {
      if (!s.ws || s.ws.readyState !== WebSocket.OPEN) return;
      const arr = new Uint8Array(data.length);
      for (let i = 0; i < data.length; i++) arr[i] = data.charCodeAt(i) & 0xff;
      s.ws.send(arr);
    });

    let rTimer = null;
    const ro = new ResizeObserver(() => {
      clearTimeout(rTimer);
      rTimer = setTimeout(() => fitSession(s), 75);
    });
    ro.observe(termEl);

    s.term = term;
    s.fitAddon = fitAddon;
    s.resizeObserver = ro;
  }

  function attachSessionWebSocket(s) {
    if (s.ws) {
      try { s.ws.close(); } catch {}
      s.ws = null;
    }
    const sid = s.sessionId;
    const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const wsURL = `${proto}//${window.location.host}/ws/terminal?token=${encodeURIComponent(appToken)}&sessionId=${encodeURIComponent(sid)}`;
    const sock = new WebSocket(wsURL);
    sock.binaryType = 'arraybuffer';
    s.ws = sock;

    let pendingChunks = [];
    let isWriting = false;
    function pumpWrites() {
      if (isWriting || !s.term || pendingChunks.length === 0) return;
      isWriting = true;
      let total = 0;
      let count = 0;
      while (count < pendingChunks.length && total < 65536) {
        total += pendingChunks[count].byteLength;
        count++;
      }
      const batch = pendingChunks.splice(0, count);
      let merged;
      if (batch.length === 1) {
        merged = batch[0];
      } else {
        merged = new Uint8Array(total);
        let offset = 0;
        for (const c of batch) {
          merged.set(c, offset);
          offset += c.byteLength;
        }
      }
      s.term.write(merged, () => {
        isWriting = false;
        if (pendingChunks.length > 0) requestAnimationFrame(pumpWrites);
      });
    }

    sock.onopen = () => {
      s.connected = true;
      s.rttText = '...';
      s.rttWarn = false;
      s.paneDot.classList.remove('disconnected');
      s.paneRtt.textContent = '已连接';
      s.paneRtt.classList.remove('warn');
      s.bannerEl.classList.add('hidden');
      fitSession(s);
      if (s.key === activeKey) s.term.focus();
      renderTabBar();
    };

    sock.onmessage = (ev) => {
      if (ev.data instanceof ArrayBuffer) {
        pendingChunks.push(new Uint8Array(ev.data));
        pumpWrites();
        return;
      }
      try {
        const msg = JSON.parse(ev.data);
        if (msg.type === 'rtt') {
          s.rttText = `${msg.ms}ms`;
          s.rttWarn = msg.ms > 250;
          s.paneRtt.textContent = `${msg.ms} ms`;
          s.paneRtt.classList.toggle('warn', s.rttWarn);
          renderTabBar();
        } else if (msg.type === 'status' && msg.state === 'closed') {
          markSessionDisconnected(s, msg.reason || '远程终端会话已结束');
        }
      } catch {}
    };

    sock.onclose = () => {
      if (s.sessionId === sid && sessions.has(s.key)) {
        markSessionDisconnected(s, '与服务器的连接已断开');
      }
    };

    sock.onerror = () => {
      if (s.sessionId === sid && sessions.has(s.key)) {
        markSessionDisconnected(s, '连接发生网络异常');
      }
    };
  }

  function markSessionDisconnected(s, reason) {
    s.connected = false;
    s.rttText = '断开';
    s.rttWarn = true;
    s.paneDot.classList.add('disconnected');
    s.paneRtt.textContent = '已断开';
    s.paneRtt.classList.add('warn');
    s.bannerReason.textContent = reason;
    s.bannerEl.classList.remove('hidden');
    renderTabBar();
  }

  function unfreezeSession(s) {
    if (!s || !s.ws || s.ws.readyState !== WebSocket.OPEN) {
      showToast('当前会话未连接，请先重连');
      return;
    }
    s.ws.send(JSON.stringify({ type: 'unfreeze' }));
    fitSession(s);
    if (s.term) s.term.focus();
    showToast(`已向 ${s.host} 发送解冻与重绘信号`);
  }

  async function reconnectSession(s) {
    if (!s || !s.payload || s.reconnecting) return;
    s.reconnecting = true;

    const bannerBtn = s.bannerEl ? s.bannerEl.querySelector('[data-act="reconnect"]') : null;
    if (bannerBtn) {
      bannerBtn.disabled = true;
      bannerBtn.textContent = '重连中...';
    }
    if (s.bannerReason) {
      s.bannerReason.textContent = `正在重新连接 ${s.host}...`;
    }
    showToast(`正在重连 ${s.host}...`);

    const oldSid = s.sessionId;
    s.sessionId = '';
    if (s.ws) {
      try { s.ws.close(); } catch {}
      s.ws = null;
    }
    if (oldSid) {
      fetch(`/api/disconnect?sessionId=${encodeURIComponent(oldSid)}`, {
        method: 'POST',
        headers: { 'X-App-Token': appToken },
      }).catch(() => {});
    }
    try {
      connectLifecycleWS();
      const payload = {
        ...s.payload,
        cols: s.term ? s.term.cols : 100,
        rows: s.term ? s.term.rows : 32,
      };
      const resp = await fetch('/api/connect', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-App-Token': appToken },
        body: JSON.stringify(payload),
      });
      const data = await resp.json();
      if (!resp.ok) throw new Error(data.error || `重连失败 (${resp.status})`);
      s.sessionId = data.sessionId;
      s.term.writeln('\r\n\x1b[32m--- 已重新连接 ---\x1b[0m\r\n');
      attachSessionWebSocket(s);
      showToast(`已成功重连 ${s.host}`);
    } catch (err) {
      let msg = err && err.message ? err.message : '重连失败';
      if (msg.includes('Failed to fetch') || msg.includes('NetworkError') || msg.includes('Load failed')) {
        msg = '本地 Pocket SSH 后台程序已停止，请重新双击 pocket-ssh-windows-amd64.exe 启动';
      }
      markSessionDisconnected(s, msg);
      showToast(msg, 4500);
    } finally {
      s.reconnecting = false;
      if (bannerBtn) {
        bannerBtn.disabled = false;
        bannerBtn.textContent = '立即重连';
      }
    }
  }

  function closeSession(key) {
    const s = sessions.get(key);
    if (!s) return;
    sessions.delete(key);

    const sid = s.sessionId;
    s.sessionId = '';
    if (s.ws) {
      try { s.ws.close(); } catch {}
    }
    if (s.resizeObserver) s.resizeObserver.disconnect();
    if (s.term) s.term.dispose();
    if (s.paneEl) s.paneEl.remove();

    if (sid) {
      fetch(`/api/disconnect?sessionId=${encodeURIComponent(sid)}`, {
        method: 'POST',
        headers: { 'X-App-Token': appToken },
      }).catch(() => {});
    }

    if (activeKey === key) {
      const next = sessions.keys().next().value || '';
      activeKey = next;
    }
    if (sessions.size === 0) {
      splitMode = false;
      sftpDrawer.classList.add('hidden');
      uploadResultBar.classList.add('hidden');
      openLoginModal();
    }
    updateLayoutClasses();
  }

  async function connectNewVPS(payload) {
    clearError();
    connectBtn.disabled = true;
    connectBtnText.textContent = '正在连接并握手...';

    const approxCols = Math.max(70, Math.floor((window.innerWidth / (splitMode ? 2 : 1) - 24) / (fontSize * 0.62)));
    const approxRows = Math.max(22, Math.floor((window.innerHeight - 80) / (fontSize * 1.35)));
    payload.cols = approxCols;
    payload.rows = approxRows;

    try {
      const resp = await fetch('/api/connect', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-App-Token': appToken,
        },
        body: JSON.stringify(payload),
      });
      const data = await resp.json();
      if (!resp.ok) throw new Error(data.error || `连接失败 (${resp.status})`);

      if (saveBookmarkCheck.checked) saveBookmark(payload);

      const key = `vps-${++keySeq}`;
      const sessionObj = {
        key,
        sessionId: data.sessionId,
        host: data.host,
        port: data.port,
        user: data.user,
        payload: { ...payload },
        connected: true,
        rttText: '...',
        rttWarn: false,
        sftpCwd: '~',
        sftpParent: '/',
        ws: null,
        term: null,
        fitAddon: null,
        resizeObserver: null,
        paneEl: null,
      };
      sessions.set(key, sessionObj);
      createSessionPane(sessionObj);

      activeKey = key;
      loginModal.classList.add('hidden');
      updateLayoutClasses();
      attachSessionWebSocket(sessionObj);

      if (sessions.size === 2 && !splitMode) {
        showToast('已连上第 2 台 VPS！点击顶部「⊞ 同屏分屏」可同时并排操作', 3500);
      } else {
        showToast(`已连接 ${data.user}@${data.host} · 支持拖拽文件或 Ctrl+V 粘贴截图上传`, 3200);
      }
    } catch (err) {
      showError(err.message);
    } finally {
      connectBtn.disabled = false;
      connectBtnText.textContent = '连接服务器';
    }
  }

  connectForm.addEventListener('submit', (e) => {
    e.preventDefault();
    const host = hostInput.value.trim();
    const port = parseInt(portInput.value, 10) || 22;
    const user = userInput.value.trim();
    if (!host || !user) {
      showError('请填写主机地址和用户名');
      return;
    }
    const payload = { host, port, user, authType };
    if (authType === 'pem') {
      const pem = (pemTextInput.value || loadedPemContent || '').trim();
      if (!pem) {
        showError('请先上传 .pem 私钥文件或粘贴私钥内容');
        return;
      }
      payload.pemContent = pem;
      payload.passphrase = passphraseInput.value;
    } else {
      if (!passwordInput.value) {
        showError('请输入登录密码');
        return;
      }
      payload.password = passwordInput.value;
    }
    connectNewVPS(payload);
  });

  // Topbar Global Controls
  addConnBtn.addEventListener('click', openLoginModal);
  emptyAddBtn.addEventListener('click', openLoginModal);

  function triggerScreenshot(targetSession, delaySec = 0) {
    const s = targetSession || getActiveSession();
    if (!s || !s.sessionId) {
      showToast('请先连接至少一台 VPS');
      return;
    }
    if (!window.PocketScreenshot) {
      showToast('截图模块未加载');
      return;
    }
    window.PocketScreenshot.capture({
      delaySec,
      targetHost: s.host,
      onToast: (msg) => showToast(msg, 3500),
      onUpload: (file) => {
        uploadFilesToSession(s, [file], getUploadTargetDirForSession(s), true);
      },
    });
  }

  screenshotBtn.addEventListener('click', () => triggerScreenshot(null, 0));
  screenshotDelayBtn.addEventListener('click', () => triggerScreenshot(null, 3));

  // Global shortcut Alt+Shift+S to launch screenshot tool
  window.addEventListener('keydown', (e) => {
    if (e.altKey && e.shiftKey && e.code === 'KeyS') {
      if (!loginModal.classList.contains('hidden')) return;
      e.preventDefault();
      triggerScreenshot(null, 0);
    }
  });

  quickUploadBtn.addEventListener('click', () => {
    const s = getActiveSession();
    if (!s || !s.sessionId) {
      showToast('请先连接至少一台 VPS');
      return;
    }
    quickUploadTargetKey = s.key;
    quickUploadInput.click();
  });
  quickUploadInput.addEventListener('change', (e) => {
    if (e.target.files && e.target.files.length > 0) {
      const s = sessions.get(quickUploadTargetKey) || getActiveSession();
      if (s) {
        uploadFilesToSession(s, e.target.files, getUploadTargetDirForSession(s), true);
      }
      quickUploadInput.value = '';
    }
  });

  splitModeBtn.addEventListener('click', () => {
    if (sessions.size < 2 && !splitMode) {
      showToast('先点「＋ 连接 VPS」连上 2 台及以上服务器即可同屏分屏');
      openLoginModal();
      return;
    }
    splitMode = !splitMode;
    updateLayoutClasses();
  });

  unfreezeBtn.addEventListener('click', () => {
    const s = getActiveSession();
    if (s) unfreezeSession(s);
  });

  tmuxBtn.addEventListener('click', () => {
    const s = getActiveSession();
    if (!s || !s.ws || s.ws.readyState !== WebSocket.OPEN) return;
    sendSessionInput(s, 'command -v tmux >/dev/null 2>&1 && tmux new -As agy || echo "远程未安装 tmux，可运行 sudo apt install -y tmux 安装"\r');
    showToast('已启动/恢复 tmux（在 tmux/TUI 中按住 Shift+鼠标拖动即可选中并用 Ctrl+C 复制）');
    if (s.term) s.term.focus();
  });

  function applyFontSizeToAll() {
    localStorage.setItem('pocket_ssh_font_size', String(fontSize));
    sessions.forEach((s) => {
      if (s.term) {
        s.term.options.fontSize = fontSize;
        fitSession(s);
      }
    });
  }
  fontDecBtn.addEventListener('click', () => {
    fontSize = Math.max(11, fontSize - 1);
    applyFontSizeToAll();
  });
  fontIncBtn.addEventListener('click', () => {
    fontSize = Math.min(22, fontSize + 1);
    applyFontSizeToAll();
  });

  shutdownBtn.addEventListener('click', async () => {
    const msg =
      sessions.size > 0
        ? `当前有 ${sessions.size} 台 VPS 处于连接状态，确认断开全部连接并安全退出 Pocket SSH 后台程序？`
        : '确认安全退出 Pocket SSH 后台程序？';
    if (!window.confirm(msg)) return;
    isShuttingDown = true;
    clearInterval(heartbeatTimer);
    try {
      await fetch('/api/shutdown', {
        method: 'POST',
        headers: { 'X-App-Token': appToken },
      });
    } catch {}
    shutdownOverlay.classList.remove('hidden');
    window.close();
  });

  // ==================== SFTP FILE MANAGER (Tracks Active VPS) ====================
  function formatBytes(bytes) {
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  }

  async function loadSftpDir(targetPath) {
    const s = getActiveSession();
    if (!s || !s.sessionId) return;
    sftpTitle.textContent = `📁 ${s.host}`;
    sftpStatus.textContent = '加载目录中...';
    sftpStatus.classList.remove('hidden');
    try {
      const resp = await fetch(
        `/api/sftp/list?sessionId=${encodeURIComponent(s.sessionId)}&path=${encodeURIComponent(targetPath || '~')}`,
        { headers: { 'X-App-Token': appToken } }
      );
      const data = await resp.json();
      if (!resp.ok) throw new Error(data.error || '加载失败');

      s.sftpCwd = data.cwd;
      s.sftpParent = data.parent;
      sftpPathInput.value = s.sftpCwd;
      sftpStatus.classList.add('hidden');
      sftpList.innerHTML = '';

      if (!data.entries || data.entries.length === 0) {
        sftpList.innerHTML = '<div style="padding:14px;color:#8b949e;text-align:center;font-size:12px;">空目录</div>';
        return;
      }

      data.entries.forEach((entry) => {
        const row = document.createElement('div');
        row.className = 'sftp-item';
        const nameEl = document.createElement('span');
        nameEl.className = 'sftp-name';
        nameEl.textContent = `${entry.isDir ? '📁' : '📄'} ${entry.name}`;
        nameEl.title = entry.path;

        const metaEl = document.createElement('span');
        metaEl.className = 'sftp-meta';
        metaEl.textContent = entry.isDir ? '目录' : formatBytes(entry.size);

        row.appendChild(nameEl);
        row.appendChild(metaEl);

        if (entry.isDir) {
          row.onclick = () => loadSftpDir(entry.path);
        } else {
          row.title = '点击下载该文件';
          row.onclick = () => {
            const dlUrl = `/api/sftp/download?token=${encodeURIComponent(appToken)}&sessionId=${encodeURIComponent(s.sessionId)}&path=${encodeURIComponent(entry.path)}`;
            window.open(dlUrl, '_blank');
          };
        }
        sftpList.appendChild(row);
      });
    } catch (err) {
      sftpStatus.textContent = err.message;
      sftpStatus.classList.remove('hidden');
    }
  }

  sftpBtn.addEventListener('click', () => {
    const s = getActiveSession();
    if (!s) {
      showToast('请先连接至少一台 VPS');
      return;
    }
    const isHidden = sftpDrawer.classList.toggle('hidden');
    refitAllVisible();
    if (!isHidden) loadSftpDir(s.sftpCwd || '~');
  });
  closeSftpBtn.addEventListener('click', () => {
    sftpDrawer.classList.add('hidden');
    refitAllVisible();
  });
  sftpUpBtn.addEventListener('click', () => {
    const s = getActiveSession();
    if (s) loadSftpDir(s.sftpParent || '/');
  });
  sftpGoBtn.addEventListener('click', () => loadSftpDir(sftpPathInput.value.trim()));
  sftpPathInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') loadSftpDir(sftpPathInput.value.trim());
  });
  sftpDropUpload.addEventListener('click', () => sftpFileInput.click());
  sftpFileInput.addEventListener('change', (e) => {
    const s = getActiveSession();
    if (s && e.target.files && e.target.files.length > 0) {
      uploadFilesToSession(s, e.target.files, s.sftpCwd || '~', false);
      sftpFileInput.value = '';
    }
  });
  sftpDropUpload.addEventListener('dragover', (e) => {
    e.preventDefault();
    sftpDropUpload.classList.add('dragover');
  });
  sftpDropUpload.addEventListener('dragleave', () => sftpDropUpload.classList.remove('dragover'));
  sftpDropUpload.addEventListener('drop', (e) => {
    e.preventDefault();
    sftpDropUpload.classList.remove('dragover');
    const s = getActiveSession();
    if (s && e.dataTransfer.files && e.dataTransfer.files.length > 0) {
      uploadFilesToSession(s, e.dataTransfer.files, s.sftpCwd || '~', false);
    }
  });

  // Initial state: show login modal cleanly
  updateLayoutClasses();
})();
