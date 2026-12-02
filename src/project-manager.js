(() => {
  'use strict';

  const API_VERSION = 1;
  const DEFAULT_SERVER = 'http://127.0.0.1:8766';
  const LAST_PROJECT_KEY = 'math-board-last-server-project-v1';
  const LOCAL_BOARD_BACKUP_KEY = 'math-board-local-board-backup-v1';
  const root = document.querySelector('.topbar');
  const app = window.MathBoard;
  if (!root || !app || typeof app.getBoard !== 'function' || typeof app.loadBoard !== 'function') {
    console.error('Math Board project manager: application bridge is unavailable.');
    return;
  }

  const params = new URLSearchParams(window.location.search);
  const configuredServer = params.get('server');
  let apiBase = configuredServer || (window.location.protocol === 'file:' ? DEFAULT_SERVER : window.location.origin);
  apiBase = apiBase.replace(/\/+$/, '');
  let serverAvailable = false;
  let authRequired = false;
  let authToken = '';
  let currentProject = null;
  let localBoardBackup = null;
  let projects = [];
  let suspended = false;
  let queuedSave = null;
  let saveTimer = null;
  let flushPromise = null;
  let revision = 0;
  let savedRevision = 0;
  let resumeAttempted = false;
  let workspaceMode = false;
  let initialProbePromise = null;

  const escapeHtml = value => String(value ?? '').replace(/[&<>"']/g, char => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  })[char]);

  const style = document.createElement('style');
  style.textContent = `
    #projectControl{position:relative;display:flex;align-items:center;flex-shrink:0}
    #projectMenuButton{height:30px;padding:5px 9px}
    .pm-inline-status{display:inline-block;max-width:min(170px,14vw);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;margin-left:6px;color:#87939b;font:8px/1.35 var(--mono);vertical-align:middle}
    #projectMenuButton[disabled]{opacity:.55;cursor:not-allowed}
    #projectMenuPanel{display:none;position:absolute;z-index:40;top:36px;left:0;width:min(430px,calc(100vw - 22px));max-height:min(72vh,620px);overflow:auto;background:#1a1f23;border:1px solid #59636b;box-shadow:0 14px 36px rgba(0,0,0,.36);padding:11px;color:#e4e8eb}
    #projectMenuPanel.open{display:block}
    .pm-head{display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:9px}
    .pm-head strong{font:600 12px var(--ui)}
    .pm-status{font:9px/1.5 var(--mono);color:#9aa3aa;margin:7px 0 10px}
    .pm-status.error{color:#d0aaaa}
    .pm-actions{display:flex;gap:6px;flex-wrap:wrap;margin-bottom:10px}
    .pm-actions button{font-size:10px;padding:6px 8px}
    .pm-project{display:flex;align-items:center;gap:5px;border-top:1px solid #343c42;padding:7px 0}
    .pm-project-main{min-width:0;flex:1;text-align:left;white-space:normal;background:transparent;border:0;padding:5px 6px}
    .pm-project-main:hover{background:#252c31;border:0}
    .pm-project-main strong{display:block;font:500 11px/1.45 var(--ui);overflow-wrap:anywhere;color:#e4e8eb}
    .pm-project-main small{display:block;font:9px/1.5 var(--mono);color:#87939b;margin-top:2px}
    .pm-project-main.active strong{color:#fff}
    .pm-project-tool{min-width:27px;width:27px;height:27px;padding:0;font-size:12px;background:transparent}
    .pm-empty{font:10px/1.6 var(--ui);color:#87939b;padding:12px 4px;border-top:1px solid #343c42}
    .pm-footer{border-top:1px solid #343c42;margin-top:8px;padding-top:8px;font:9px/1.55 var(--ui);color:#7f8a92}
    @media(max-width:680px){#projectMenuButton{font-size:10px;padding:5px 6px}.pm-inline-status{max-width:84px}.pm-project-tool{min-width:25px;width:25px}}
  `;
  document.head.appendChild(style);

  const control = document.createElement('div');
  control.id = 'projectControl';
  control.innerHTML = `
    <button id="projectMenuButton" type="button" title="Список проектов на сервере">Проекты ▾</button>
    <span id="pmInlineStatus" class="pm-inline-status">Проверка сервера…</span>
    <section id="projectMenuPanel" aria-label="Управление проектами">
      <div class="pm-head"><strong>Проекты</strong><button type="button" id="pmClose" class="quiet" aria-label="Закрыть">×</button></div>
      <div id="pmStatus" class="pm-status">Проверка сервера…</div>
      <div class="pm-actions">
        <button type="button" id="pmSaveCurrent">Сохранить текущую доску</button>
        <button type="button" id="pmCreateBlank">Новый пустой проект</button>
        <button type="button" id="pmRestoreLocal" disabled>Вернуть локальную доску</button>
        <button type="button" id="pmRefresh">Обновить</button>
      </div>
      <div id="pmProjectList"></div>
      <div class="pm-footer">Локальная доска продолжает работать независимо от сервера. Серверные проекты хранятся отдельно и не заменяют локальную копию до явного открытия.</div>
    </section>`;
  const spacer = root.querySelector('.top-spacer');
  root.insertBefore(control, spacer || null);

  const button = control.querySelector('#projectMenuButton');
  const panel = control.querySelector('#projectMenuPanel');
  const statusEl = control.querySelector('#pmStatus');
  const listEl = control.querySelector('#pmProjectList');
  const inlineStatus = control.querySelector('#pmInlineStatus');

  function setStatus(message, isError = false) {
    statusEl.textContent = message;
    statusEl.classList.toggle('error', isError);
    inlineStatus.textContent = message;
    inlineStatus.title = message;
  }

  function closeMenu() { panel.classList.remove('open'); }

  function request(path, options = {}, retryAuth = true) {
    const headers = { Accept: 'application/json', ...(options.headers || {}) };
    if (options.body !== undefined) headers['Content-Type'] = 'application/json';
    if (authToken) headers.Authorization = `Bearer ${authToken}`;
    return fetch(`${apiBase}${path}`, { ...options, headers }).then(async response => {
      if (response.status === 401 && retryAuth && authRequired) {
        const supplied = window.prompt('Введите токен подключения из окна сервера (или MATH_BOARD_TOKEN для внешнего сервера):');
        if (supplied) {
          authToken = supplied.trim();
          return request(path, options, false);
        }
      }
      const payload = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(payload.error || `HTTP ${response.status}`);
      return payload;
    });
  }

  function clone(value) { return JSON.parse(JSON.stringify(value)); }

  function setServerAvailability(available, message = '') {
    serverAvailable = available;
    button.disabled = workspaceMode;
    button.textContent = available ? 'Проекты ▾' : 'Проекты · офлайн';
    button.title = available
      ? 'Открыть список серверных проектов'
      : 'Сервер недоступен. Откройте меню, чтобы увидеть инструкцию запуска.';
    control.querySelector('#pmSaveCurrent').disabled = !available;
    control.querySelector('#pmCreateBlank').disabled = !available;
    control.querySelector('#pmRefresh').disabled = !available;
    updateRestoreButton();
    const footerState = document.querySelector('.statusbar .right');
    if (footerState) footerState.textContent = available ? 'SERVER + LOCAL BACKUP · LATEX · AUTOSAVE' : 'LOCAL ONLY · LATEX · AUTOSAVE';
    if (!available) {
      setStatus(message || 'Сервер недоступен · работает локальный режим', true);
      listEl.innerHTML = '<div class="pm-empty">Серверные проекты недоступны. Локальная доска, автосохранение и импорт/экспорт продолжают работать. Запустите <code>python server.py</code>, затем обновите страницу. При открытии HTML-файла введите токен из окна сервера.</div>';
    } else {
      setStatus(currentProject ? `Открыт проект: ${currentProject.name}` : 'Сервер подключён · выберите или создайте проект');
    }
  }

  async function probeServer() {
    try {
      const health = await request('/api/health', { method: 'GET' }, false);
      if (health.api_version !== API_VERSION) throw new Error(`Несовместимая версия API: ${health.api_version}`);
      authRequired = !!health.auth_required;
      setServerAvailability(true);
      await refreshProjects();
      if (!resumeAttempted) {
        try {
          await resumeLastProject();
          resumeAttempted = true;
        } catch (error) {
          resumeAttempted = false;
          throw error;
        }
      }
      if (queuedSave && currentProject) flushQueuedSave().catch(error => setStatus(error.message, true));
      return true;
    } catch (error) {
      if (/401|authorization required/i.test(String(error.message))) {
        // The API is reachable; only the file-origin/external-access token is
        // missing or incorrect. Keep project controls enabled so the user can
        // retry from the menu instead of being told that the server is offline.
        setServerAvailability(true);
        setStatus('Сервер доступен, но нужен корректный токен. Нажмите «Обновить», чтобы повторить подключение.', true);
      } else {
        setServerAvailability(false, `Сервер недоступен · ${error.message}`);
      }
      return false;
    }
  }

  function renderProjects() {
    if (!projects.length) {
      listEl.innerHTML = '<div class="pm-empty">Серверных проектов пока нет. Сохраните текущую доску или создайте пустой проект.</div>';
      return;
    }
    listEl.innerHTML = projects.map(project => {
      const active = currentProject?.id === project.id;
      const updated = project.updated_at ? new Date(project.updated_at).toLocaleString() : '';
      const meta = `${project.node_count} блоков · ${project.edge_count} связей · ${updated}`;
      return `<div class="pm-project" data-project-id="${escapeHtml(project.id)}">
        <button type="button" class="pm-project-main${active ? ' active' : ''}" data-action="open" title="Открыть проект">
          <strong>${active ? '● ' : ''}${escapeHtml(project.name)}</strong><small>${escapeHtml(meta)}</small>
        </button>
        <button type="button" class="pm-project-tool" data-action="rename" title="Переименовать">✎</button>
        <button type="button" class="pm-project-tool" data-action="delete" title="Удалить">×</button>
      </div>`;
    }).join('');
  }

  async function refreshProjects() {
    if (!serverAvailable) return;
    const payload = await request('/api/projects', { method: 'GET' });
    projects = Array.isArray(payload.projects) ? payload.projects : [];
    renderProjects();
  }

  function queueServerSave(snapshot) {
    if (suspended || workspaceMode || !currentProject) return;
    revision += 1;
    queuedSave = { revision, data: clone(snapshot) };
    clearTimeout(saveTimer);
    if (!serverAvailable) {
      setStatus(`● сервер отключён · изменения ожидают синхронизации · ${currentProject.name}`, true);
      return;
    }
    saveTimer = setTimeout(() => {
      saveTimer = null;
      flushQueuedSave().catch(error => setStatus(error.message, true));
    }, 450);
    setStatus(`● изменения не сохранены · ${currentProject.name}`);
  }

  async function flushQueuedSave() {
    if (saveTimer) {
      clearTimeout(saveTimer);
      saveTimer = null;
    }
    if (flushPromise) return flushPromise;
    flushPromise = (async () => {
      while (queuedSave && currentProject && serverAvailable) {
        const item = queuedSave;
        queuedSave = null;
        try {
          const saved = await request(`/api/projects/${encodeURIComponent(currentProject.id)}`, {
            method: 'PUT',
            body: JSON.stringify({ name: currentProject.name, data: item.data, expected_revision: currentProject.revision })
          });
          currentProject.revision = saved.revision;
          savedRevision = item.revision;
          projects = projects.map(project => project.id === saved.id ? metadataFrom(saved) : project);
          if (!projects.some(project => project.id === saved.id)) projects.unshift(metadataFrom(saved));
          setStatus(`● сохранено на сервере · ${currentProject.name}`);
        } catch (error) {
          // A newer edit may have arrived while this request was in flight.
          // Never replace that newer snapshot with the older failed request.
          if (!queuedSave || queuedSave.revision < item.revision) queuedSave = item;
          setStatus(`Ошибка сохранения на сервере: ${error.message}`, true);
          renderProjects();
          return false;
        }
      }
      renderProjects();
      return savedRevision >= revision;
    })().finally(() => { flushPromise = null; });
    return flushPromise;
  }

  function metadataFrom(project) {
    return {
      id: project.id,
      name: project.name,
      created_at: project.created_at,
      updated_at: project.updated_at,
      node_count: project.data?.nodes?.length ?? 0,
      edge_count: project.data?.edges?.length ?? 0,
      revision: project.revision ?? 1
    };
  }

  function hasBoardContent(board) {
    return !!(board && ((Array.isArray(board.nodes) && board.nodes.length) || (Array.isArray(board.edges) && board.edges.length)));
  }

  function updateRestoreButton() {
    const restoreButton = control.querySelector('#pmRestoreLocal');
    if (!restoreButton) return;
    if (!localBoardBackup) {
      try {
        const raw = localStorage.getItem(LOCAL_BOARD_BACKUP_KEY);
        if (raw) localBoardBackup = JSON.parse(raw);
      } catch (_) { /* local storage is optional */ }
    }
    restoreButton.disabled = !hasBoardContent(localBoardBackup);
  }

  function preserveLocalBoardBeforeOpeningProject() {
    if (currentProject) return;
    updateRestoreButton();
    if (hasBoardContent(localBoardBackup)) return;
    const snapshot = clone(app.getBoard());
    if (!hasBoardContent(snapshot)) return;
    localBoardBackup = snapshot;
    try {
      localStorage.setItem(LOCAL_BOARD_BACKUP_KEY, JSON.stringify(snapshot));
      setStatus('Локальная доска сохранена как резервная копия');
    } catch (error) {
      app.notify('Резервная копия доступна только до закрытия этой вкладки: localStorage недоступен');
    }
    updateRestoreButton();
  }

  async function resumeLastProject() {
    // A saved multi-board session takes precedence over the legacy single-board
    // resume marker. The workspace manager restores it after this probe finishes.
    try { if (localStorage.getItem('math-board-active-workspace-v1')) return; } catch (_) { /* optional */ }
    let projectId = null;
    try { projectId = localStorage.getItem(LAST_PROJECT_KEY); } catch (_) { return; }
    if (!projectId) return;
    let remote;
    try {
      remote = await request(`/api/projects/${encodeURIComponent(projectId)}`, { method: 'GET' });
    } catch (error) {
      if (/404|not found/i.test(String(error.message))) {
        try { localStorage.removeItem(LAST_PROJECT_KEY); } catch (_) { /* optional */ }
        return;
      }
      throw error;
    }
    const local = clone(app.getBoard());
    currentProject = { id: remote.id, name: remote.name, revision: remote.revision ?? 1 };
    if (JSON.stringify(local) === JSON.stringify(remote.data)) {
      renderProjects();
      setStatus(`● продолжен серверный проект · ${remote.name}`);
      return;
    }
    const keepLocal = window.confirm(
      `Найдена локальная копия проекта «${remote.name}», отличающаяся от серверной.\n\n` +
      'Да — сохранить локальную версию на сервер.\nНет — загрузить серверную версию; локальная копия будет сохранена отдельно.'
    );
    if (keepLocal) {
      revision = 0;
      savedRevision = 0;
      queueServerSave(local);
      await flushQueuedSave();
    } else {
      localBoardBackup = local;
      try {
        localStorage.setItem(`math-board-conflict-backup-${remote.id}`, JSON.stringify(local));
        localStorage.setItem(LOCAL_BOARD_BACKUP_KEY, JSON.stringify(local));
      } catch (_) { /* optional */ }
      suspended = true;
      try { app.loadBoard(remote.data); } finally { suspended = false; }
      setStatus(`● загружена серверная версия · ${remote.name}`);
    }
    renderProjects();
    updateRestoreButton();
  }

  async function restoreLocalBoard() {
    updateRestoreButton();
    if (!hasBoardContent(localBoardBackup)) return;
    if (currentProject) {
      const saved = await flushQueuedSave();
      if (!saved && !window.confirm('Серверный проект содержит несохранённые изменения. Вернуть локальную доску всё равно? Аварийная копия серверного проекта будет сохранена отдельно.')) return;
      try { localStorage.setItem(`math-board-conflict-backup-${currentProject.id}`, JSON.stringify(app.getBoard())); } catch (_) { /* local storage is optional */ }
    }
    suspended = true;
    try {
      app.loadBoard(clone(localBoardBackup));
      currentProject = null;
      queuedSave = null;
      revision = 0;
      savedRevision = 0;
      clearTimeout(saveTimer);
      try { localStorage.removeItem(LAST_PROJECT_KEY); } catch (_) { /* local storage is optional */ }
    } finally {
      suspended = false;
    }
    renderProjects();
    setStatus('● восстановлена локальная доска · серверный проект закрыт');
    closeMenu();
  }

  async function switchToProject(projectId) {
    if (!serverAvailable) return;
    let keepConflictBackup = false;
    if (currentProject) {
      const saved = await flushQueuedSave();
      if (!saved) {
        if (!window.confirm('Не удалось синхронизировать текущий проект. Перед открытием другого проекта будет создана локальная аварийная копия. Продолжить?')) return;
        keepConflictBackup = true;
      }
    }
    if (keepConflictBackup && currentProject) {
      const conflictSnapshot = clone(app.getBoard());
      localBoardBackup = conflictSnapshot;
      try {
        localStorage.setItem(`math-board-conflict-backup-${currentProject.id}`, JSON.stringify(conflictSnapshot));
        localStorage.setItem(LOCAL_BOARD_BACKUP_KEY, JSON.stringify(conflictSnapshot));
        updateRestoreButton();
        app.notify(`Создана локальная аварийная копия проекта «${currentProject.name}»`);
      } catch (error) {
        updateRestoreButton();
        if (!window.confirm('Не удалось создать аварийную копию в localStorage. Продолжить и заменить текущую доску?')) return;
      }
    }
    preserveLocalBoardBeforeOpeningProject();
    const payload = await request(`/api/projects/${encodeURIComponent(projectId)}`, { method: 'GET' });
    if (!payload || !payload.data) throw new Error('Сервер вернул проект без карты данных');
    suspended = true;
    try {
      try { localStorage.removeItem(LAST_PROJECT_KEY); } catch (_) { /* local storage is optional */ }
      app.loadBoard(payload.data);
      currentProject = { id: payload.id, name: payload.name, revision: payload.revision ?? 1 };
      queuedSave = null;
      revision = 0;
      savedRevision = 0;
    } finally {
      suspended = false;
    }
    // The base application writes its local mirror on a short debounce.
    // Set the resume marker only after that write has had time to complete.
    await new Promise(resolve => window.setTimeout(resolve, 320));
    try { localStorage.setItem(LAST_PROJECT_KEY, payload.id); } catch (_) { /* local storage is optional */ }
    projects = projects.map(project => project.id === payload.id ? metadataFrom(payload) : project);
    renderProjects();
    setStatus(`● открыт серверный проект · ${payload.name}`);
    closeMenu();
  }

  async function createProject(copyCurrent) {
    if (!serverAvailable) return;
    const proposedName = copyCurrent ? 'Новая карта' : 'Новый проект';
    const name = window.prompt('Название проекта:', proposedName);
    if (name === null) return;
    const data = clone(app.getBoard());
    if (!copyCurrent) {
      data.nodes = [];
      data.edges = [];
      data.nextId = 1;
      data.nextEdgeId = 1;
    }
    const project = await request('/api/projects', {
      method: 'POST',
      body: JSON.stringify({ name, data })
    });
    projects.unshift(metadataFrom(project));
    await switchToProject(project.id);
    app.notify(copyCurrent ? 'Текущая доска сохранена как серверный проект' : 'Создан новый пустой проект');
  }

  async function renameProject(projectId) {
    const item = projects.find(project => project.id === projectId);
    if (!item) return;
    if (currentProject?.id === projectId) {
      const saved = await flushQueuedSave();
      if (!saved && !window.confirm('Есть несохранённые изменения. Переименовать проект несмотря на ошибку синхронизации?')) return;
    }
    const name = window.prompt('Новое название проекта:', item.name);
    if (name === null) return;
    const updated = await request(`/api/projects/${encodeURIComponent(projectId)}`, {
      method: 'PATCH',
      body: JSON.stringify({ name, expected_revision: currentProject?.id === projectId ? currentProject.revision : item.revision })
    });
    if (currentProject?.id === projectId) {
      currentProject.name = updated.name;
      currentProject.revision = updated.revision;
    }
    projects = projects.map(project => project.id === projectId ? metadataFrom(updated) : project);
    renderProjects();
    setStatus(currentProject ? `Открыт проект: ${currentProject.name}` : 'Название проекта изменено');
  }

  async function deleteProject(projectId) {
    const item = projects.find(project => project.id === projectId);
    if (!item) return;
    if (currentProject?.id === projectId) {
      const saved = await flushQueuedSave();
      if (!saved && !window.confirm('Есть несохранённые изменения. Удалить серверный проект всё равно? Локальная копия останется в браузере.')) return;
    }
    if (!window.confirm(`Удалить проект «${item.name}» с сервера?\n\nЭто не удалит локальную доску в браузере.`)) return;
    const expectedRevision = currentProject?.id === projectId
      ? currentProject.revision
      : projects.find(project => project.id === projectId)?.revision ?? item.revision;
    await request(`/api/projects/${encodeURIComponent(projectId)}`, {
      method: 'DELETE',
      body: JSON.stringify({ expected_revision: expectedRevision })
    });
    projects = projects.filter(project => project.id !== projectId);
    if (currentProject?.id === projectId) {
      currentProject = null;
      queuedSave = null;
      revision = 0;
      savedRevision = 0;
      clearTimeout(saveTimer);
      try { localStorage.removeItem(LAST_PROJECT_KEY); } catch (_) { /* optional */ }
      setStatus('Проект удалён на сервере · текущая доска оставлена локально');
    }
    renderProjects();
  }

  button.addEventListener('click', () => {
    panel.classList.toggle('open');
    if (panel.classList.contains('open') && serverAvailable) refreshProjects().catch(error => setStatus(error.message, true));
  });
  control.querySelector('#pmClose').addEventListener('click', closeMenu);
  control.querySelector('#pmRefresh').addEventListener('click', () => probeServer());
  control.querySelector('#pmSaveCurrent').addEventListener('click', () => createProject(true).catch(error => setStatus(error.message, true)));
  control.querySelector('#pmCreateBlank').addEventListener('click', () => createProject(false).catch(error => setStatus(error.message, true)));
  control.querySelector('#pmRestoreLocal').addEventListener('click', () => restoreLocalBoard().catch(error => setStatus(error.message, true)));
  listEl.addEventListener('click', event => {
    const row = event.target.closest('[data-project-id]');
    const action = event.target.closest('[data-action]')?.dataset.action;
    if (!row || !action) return;
    const id = row.dataset.projectId;
    const operation = action === 'open' ? switchToProject(id) : action === 'rename' ? renameProject(id) : deleteProject(id);
    operation.catch(error => setStatus(error.message, true));
  });
  document.addEventListener('pointerdown', event => {
    if (!control.contains(event.target)) closeMenu();
  });

  // Shared authenticated request bridge for the multi-board workspace manager.
  // The token remains private to this page session and is never persisted.
  window.MathBoardProjectAPI = Object.freeze({
    request,
    get apiBase() { return apiBase; },
    isServerAvailable: () => serverAvailable,
    ready: () => initialProbePromise || Promise.resolve(false),
    enterWorkspaceMode: async () => {
      if (!workspaceMode) {
        const flushed = await flushQueuedSave();
        if (!flushed) throw new Error('Сначала необходимо сохранить текущий одиночный проект.');
        workspaceMode = true;
        button.disabled = true;
        button.title = 'Отключено на время работы с многодосочным проектом';
      }
      return clone(app.getBoard());
    },
    leaveWorkspaceMode: () => {
      workspaceMode = false;
      button.disabled = !serverAvailable;
      button.title = serverAvailable ? 'Открыть список серверных проектов' : 'Сервер недоступен';
    }
  });

  app.subscribe(queueServerSave);
  setServerAvailability(false, 'Проверка сервера…');
  initialProbePromise = probeServer();
  window.addEventListener('online', probeServer);
  window.setInterval(() => {
    if (!serverAvailable) probeServer();
  }, 15_000);
})();
