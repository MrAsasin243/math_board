(() => {
  'use strict';

  const app = window.MathBoard;
  const api = window.MathBoardProjectAPI;
  const root = document.querySelector('.topbar');
  if (!app || !api || !root) return;

  const LAST_WORKSPACE_KEY = 'math-board-active-workspace-v1';
  const PRE_WORKSPACE_BACKUP_KEY = 'math-board-pre-workspace-board-v1';
  const clone = value => JSON.parse(JSON.stringify(value));
  const escapeHtml = value => String(value ?? '').replace(/[&<>"']/g, char => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  })[char]);
  const blankBoard = () => ({
    version: 3, nodes: [], edges: [], nextId: 1, nextEdgeId: 1,
    view: { panX: 0, panY: 0, zoom: 1 }
  });

  let workspaces = [];
  let legacyProjects = [];
  let selectedWorkspace = null;
  let boards = [];
  let currentBoard = null;
  let currentLinks = [];
  let legacyBoardBackup = null;
  let suspended = false;
  let pendingSnapshot = null;
  let saveTimer = null;
  let savePromise = null;
  let targetBoards = [];

  const style = document.createElement('style');
  style.textContent = `
    #workspaceControl{position:relative;display:flex;align-items:center;flex-shrink:0;margin-left:5px}
    #workspaceMenuButton{height:30px;padding:5px 9px}
    #workspacePanel{display:none;position:absolute;z-index:42;top:36px;left:0;width:min(470px,calc(100vw - 22px));max-height:min(78vh,700px);overflow:auto;background:#1a1f23;border:1px solid #59636b;box-shadow:0 14px 36px rgba(0,0,0,.36);padding:11px;color:#e4e8eb}
    #workspacePanel.open{display:block}
    .wm-head,.wm-row,.wm-section-head{display:flex;align-items:center;justify-content:space-between;gap:7px}
    .wm-head{margin-bottom:8px}.wm-head strong{font:600 12px var(--ui)}
    .wm-status{font:9px/1.5 var(--mono);color:#9aa3aa;margin:7px 0 10px}.wm-status.error{color:#d0aaaa}
    .wm-actions{display:flex;gap:6px;flex-wrap:wrap;margin:8px 0 10px}.wm-actions button{font-size:10px;padding:6px 8px}
    .wm-section{border-top:1px solid #343c42;padding-top:8px;margin-top:8px}
    .wm-section-head{font:600 10px var(--ui);color:#aab3b9;margin-bottom:5px}
    .wm-row{padding:5px 0;border-bottom:1px solid #2b3237}
    .wm-main{min-width:0;flex:1;text-align:left;background:transparent;border:0;padding:5px 6px;white-space:normal}
    .wm-main:hover{background:#252c31;border:0}.wm-main strong{display:block;font:500 11px/1.4 var(--ui);overflow-wrap:anywhere;color:#e4e8eb}
    .wm-main small{display:block;font:9px/1.45 var(--mono);color:#87939b;margin-top:2px}
    .wm-main.active strong{color:#fff}.wm-tool{min-width:27px;width:27px;height:27px;padding:0;background:transparent}
    .wm-tool.wm-danger{color:#d39a9a}.wm-tool.wm-danger:hover{background:#38282a;border-color:#80565a}
    .wm-empty{font:10px/1.6 var(--ui);color:#87939b;padding:8px 4px}
    .wm-form{display:grid;grid-template-columns:1fr;gap:6px;margin-top:7px}
    .wm-form select{width:100%;min-width:0;background:#14191c;border:1px solid #46515a;color:#e4e8eb;padding:6px;font:10px var(--ui)}
    .wm-form button{justify-self:start;font-size:10px;padding:6px 8px}
    .wm-form small{font:9px/1.5 var(--ui);color:#7f8a92}
    .wm-footer{border-top:1px solid #343c42;margin-top:9px;padding-top:8px;font:9px/1.55 var(--ui);color:#7f8a92}
    .node-action.open-board-link{color:#a9c2d0;font-weight:700}
    @media(max-width:680px){#workspaceMenuButton{font-size:10px;padding:5px 6px}}
  `;
  document.head.appendChild(style);

  const control = document.createElement('div');
  control.id = 'workspaceControl';
  control.innerHTML = `
    <button id="workspaceMenuButton" type="button" title="Многодосочные проекты">Рабочие пространства ▾</button>
    <section id="workspacePanel" aria-label="Рабочие пространства">
      <div class="wm-head"><strong>Рабочие пространства</strong><button type="button" id="wmClose" class="quiet" aria-label="Закрыть">×</button></div>
      <div id="wmStatus" class="wm-status">Подключение к локальному серверу…</div>
      <div class="wm-actions">
        <button type="button" id="wmRefresh">Обновить</button>
        <button type="button" id="wmCreateWorkspace">Новый проект</button>
        <button type="button" id="wmCreateBoard" disabled>Новая доска</button>
        <button type="button" id="wmExport" disabled>Экспорт JSON</button>
        <button type="button" id="wmCloseWorkspace" disabled>Закрыть проект</button>
      </div>
      <div class="wm-section"><div class="wm-section-head">Проекты</div><div id="wmWorkspaceList"></div></div>
      <div class="wm-section"><div class="wm-section-head" id="wmBoardHeading">Доски</div><div id="wmBoardList" class="wm-empty">Выберите проект.</div></div>
      <div class="wm-section">
        <div class="wm-section-head">Добавить существующую доску</div>
        <div class="wm-form">
          <select id="wmExistingProject" aria-label="Сохранённая одиночная доска"><option value="">Сохранённые доски из меню «Проекты»</option></select>
          <button type="button" id="wmImportExisting" disabled>Добавить копию в проект</button>
          <button type="button" id="wmImportCurrent" disabled>Скопировать текущую доску</button>
          <button type="button" id="wmImportJson">Импортировать JSON-файл</button>
          <input id="wmImportFile" type="file" accept="application/json,.json" hidden>
          <small>Исходные доски не перемещаются и не удаляются. В проект добавляется независимая копия.</small>
        </div>
      </div>
      <div class="wm-section">
        <div class="wm-section-head">Связать выбранную карточку</div>
        <div class="wm-form">
          <select id="wmTargetWorkspace" aria-label="Проект назначения"><option value="">Проект назначения</option></select>
          <select id="wmTargetBoard" aria-label="Доска назначения" disabled><option value="">Доска назначения</option></select>
          <select id="wmTargetCard" aria-label="Карточка назначения" disabled><option value="">Вся доска</option></select>
          <button type="button" id="wmCreateLink" disabled>Создать ссылку из выбранной карточки</button>
        </div>
      </div>
      <div class="wm-footer">Доски и связи хранятся отдельными файлами вне репозитория. Удалённые доски и затронутые связи сохраняются во внутреннем архиве. Исходные старые проекты и импортированные JSON-файлы не изменяются.</div>
    </section>`;
  const spacer = root.querySelector('.top-spacer');
  root.insertBefore(control, spacer || null);

  const button = control.querySelector('#workspaceMenuButton');
  const panel = control.querySelector('#workspacePanel');
  const statusEl = control.querySelector('#wmStatus');
  const workspaceListEl = control.querySelector('#wmWorkspaceList');
  const boardListEl = control.querySelector('#wmBoardList');
  const targetWorkspaceEl = control.querySelector('#wmTargetWorkspace');
  const targetBoardEl = control.querySelector('#wmTargetBoard');
  const existingProjectEl = control.querySelector('#wmExistingProject');
  const importFileEl = control.querySelector('#wmImportFile');
  const targetCardEl = control.querySelector('#wmTargetCard');

  function setStatus(message, error = false) {
    statusEl.textContent = message;
    statusEl.classList.toggle('error', error);
  }
  function closePanel() { panel.classList.remove('open'); }
  function request(path, options = {}) { return api.request(path, options); }
  function makeId() {
    if (window.crypto?.randomUUID) return window.crypto.randomUUID();
    const bytes = new Uint8Array(16);
    window.crypto.getRandomValues(bytes);
    bytes[6] = (bytes[6] & 0x0f) | 0x40;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    const hex = [...bytes].map(value => value.toString(16).padStart(2, '0')).join('');
    return `${hex.slice(0,8)}-${hex.slice(8,12)}-${hex.slice(12,16)}-${hex.slice(16,20)}-${hex.slice(20)}`;
  }

  function renderWorkspaces() {
    if (!workspaces.length) {
      workspaceListEl.innerHTML = '<div class="wm-empty">Рабочих пространств пока нет.</div>';
      return;
    }
    workspaceListEl.innerHTML = workspaces.map(item => `
      <div class="wm-row" data-workspace-id="${escapeHtml(item.id)}">
        <button type="button" class="wm-main${selectedWorkspace?.id === item.id ? ' active' : ''}" data-action="select-workspace">
          <strong>${selectedWorkspace?.id === item.id ? '● ' : ''}${escapeHtml(item.name)}</strong>
          <small>${(item.board_ids || []).length} досок</small>
        </button>
        <button type="button" class="wm-tool" data-action="rename-workspace" title="Переименовать проект">✎</button>
      </div>`).join('');
  }

  function populateExistingProjects() {
    const importedIds = new Set(boards.map(item => item.source_project_id).filter(Boolean));
    const available = legacyProjects.filter(item => !importedIds.has(item.id));
    const previous = existingProjectEl.value;
    existingProjectEl.innerHTML = '<option value="">Сохранённые доски из меню «Проекты»</option>' +
      available.map(item => `<option value="${escapeHtml(item.id)}">${escapeHtml(item.name)} · ${item.node_count} карточек</option>`).join('');
    if (available.some(item => item.id === previous)) existingProjectEl.value = previous;
    else if (available.length === 1) existingProjectEl.value = available[0].id;
    existingProjectEl.disabled = !selectedWorkspace || !available.length;
    if (!selectedWorkspace) existingProjectEl.options[0].textContent = 'Сначала выберите проект';
    else if (!available.length) existingProjectEl.options[0].textContent = legacyProjects.length
      ? 'Все сохранённые доски уже добавлены'
      : 'Нет сохранённых одиночных досок';
    else existingProjectEl.options[0].textContent = 'Выберите сохранённую доску';
    control.querySelector('#wmImportExisting').disabled = !selectedWorkspace || !available.length || !existingProjectEl.value;
  }

  function renderBoards() {
    control.querySelector('#wmBoardHeading').textContent = selectedWorkspace ? `Доски · ${selectedWorkspace.name}` : 'Доски';
    if (!selectedWorkspace) {
      boardListEl.className = 'wm-empty';
      boardListEl.textContent = 'Выберите проект.';
      populateExistingProjects();
      updateButtons();
      return;
    }
    if (!boards.length) {
      boardListEl.className = 'wm-empty';
      boardListEl.textContent = 'В этом проекте пока нет досок. Создайте новую или добавьте существующую.';
      populateExistingProjects();
      updateButtons();
      return;
    }
    boardListEl.className = '';
    boardListEl.innerHTML = boards.map(item => `
      <div class="wm-row" data-board-id="${escapeHtml(item.id)}">
        <button type="button" class="wm-main${currentBoard?.id === item.id && currentBoard?.workspace_id === selectedWorkspace.id ? ' active' : ''}" data-action="open-board">
          <strong>${currentBoard?.id === item.id && currentBoard?.workspace_id === selectedWorkspace.id ? '● ' : ''}${escapeHtml(item.name)}</strong>
          <small>${item.node_count} карточек · ${item.edge_count} связей${item.source_project_id ? ' · копия старой доски' : ''}</small>
        </button>
        <button type="button" class="wm-tool" data-action="rename-board" title="Переименовать доску" aria-label="Переименовать доску">✎</button>
        <button type="button" class="wm-tool wm-danger" data-action="delete-board" title="Удалить доску из проекта" aria-label="Удалить доску">×</button>
      </div>`).join('');
    populateExistingProjects();
    updateButtons();
  }

  function updateButtons() {
    control.querySelector('#wmCreateBoard').disabled = !selectedWorkspace;
    control.querySelector('#wmExport').disabled = !selectedWorkspace;
    control.querySelector('#wmCloseWorkspace').disabled = !currentBoard;
    control.querySelector('#wmImportCurrent').disabled = !selectedWorkspace || !!currentBoard;
    control.querySelector('#wmImportExisting').disabled = !selectedWorkspace || !existingProjectEl.value;
    control.querySelector('#wmCreateLink').disabled = !currentBoard || app.getSelection().length !== 1 || !targetBoardEl.value;
  }

  async function refreshWorkspaces() {
    const [payload, legacyPayload] = await Promise.all([
      request('/api/workspaces', { method: 'GET' }),
      request('/api/projects', { method: 'GET' })
    ]);
    workspaces = Array.isArray(payload.workspaces) ? payload.workspaces : [];
    legacyProjects = Array.isArray(legacyPayload.projects) ? legacyPayload.projects : [];
    if (selectedWorkspace && !workspaces.some(item => item.id === selectedWorkspace.id)) selectedWorkspace = null;
    renderWorkspaces();
    if (selectedWorkspace) await selectWorkspace(selectedWorkspace.id, false);
    else renderBoards();
    populateTargetWorkspaces();
    setStatus(`Сервер подключён · проектов: ${workspaces.length}`);
  }

  async function selectWorkspace(workspaceId, rerender = true) {
    const [manifest, boardPayload] = await Promise.all([
      request(`/api/workspaces/${encodeURIComponent(workspaceId)}`, { method: 'GET' }),
      request(`/api/workspaces/${encodeURIComponent(workspaceId)}/boards`, { method: 'GET' })
    ]);
    selectedWorkspace = manifest;
    boards = Array.isArray(boardPayload.boards) ? boardPayload.boards : [];
    if (rerender) renderWorkspaces();
    renderBoards();
    setStatus(`Выбран проект: ${manifest.name}`);
  }

  async function renameWorkspace(workspaceId) {
    const item = workspaces.find(entry => entry.id === workspaceId);
    if (!item) return;
    const manifest = selectedWorkspace?.id === workspaceId ? selectedWorkspace : await request(`/api/workspaces/${encodeURIComponent(workspaceId)}`, { method: 'GET' });
    const name = window.prompt('Новое название проекта:', manifest.name);
    if (name === null) return;
    const updated = await request(`/api/workspaces/${encodeURIComponent(workspaceId)}`, {
      method: 'PATCH', body: JSON.stringify({ name, expected_revision: manifest.revision })
    });
    if (selectedWorkspace?.id === workspaceId) selectedWorkspace = updated;
    await refreshWorkspaces();
    setStatus(`Проект переименован: ${updated.name}`);
  }

  async function renameBoard(boardId) {
    if (!selectedWorkspace) return;
    const item = boards.find(entry => entry.id === boardId);
    if (!item) return;
    const name = window.prompt('Новое название доски:', item.name);
    if (name === null) return;
    const updated = await request(`/api/workspaces/${encodeURIComponent(selectedWorkspace.id)}/boards/${encodeURIComponent(boardId)}`, {
      method: 'PATCH', body: JSON.stringify({ name, expected_revision: item.revision })
    });
    if (currentBoard?.id === boardId && currentBoard.workspace_id === selectedWorkspace.id) {
      currentBoard.name = updated.name;
      currentBoard.revision = updated.revision;
    }
    await selectWorkspace(selectedWorkspace.id);
    setStatus(`Доска переименована: ${updated.name}`);
  }

  async function deleteBoard(boardId) {
    if (!selectedWorkspace) return;
    const item = boards.find(entry => entry.id === boardId);
    if (!item) return;
    const workspaceId = selectedWorkspace.id;
    const isOpen = currentBoard?.id === boardId && currentBoard?.workspace_id === workspaceId;
    if (isOpen && !(await flushBoard())) {
      throw new Error('Удаление остановлено: сначала сохраните текущую доску.');
    }
    const accepted = window.confirm(
      `Убрать доску «${item.name}» из проекта «${selectedWorkspace.name}»?\n\n` +
      'Доска и связанные с ней ссылки будут убраны из активных списков. Их копии сохранятся во внутреннем архиве Math Board.\n' +
      'Исходная доска в старом меню «Проекты» или исходный JSON-файл не удаляются.'
    );
    if (!accepted) return;

    // Leave the active workspace before deleting its open board. This flushes
    // pending edits and restores the user's pre-workspace local board.
    if (isOpen) await closeWorkspace();
    const result = await request(
      `/api/workspaces/${encodeURIComponent(workspaceId)}/boards/${encodeURIComponent(boardId)}`,
      { method: 'DELETE' }
    );
    await selectWorkspace(workspaceId);
    if (currentBoard) {
      const linksPayload = await request(`/api/workspaces/${encodeURIComponent(currentBoard.workspace_id)}/links`, { method: 'GET' });
      currentLinks = Array.isArray(linksPayload.links) ? linksPayload.links : [];
      app.setWorkspaceLinks(currentLinks.filter(link => link.source?.board_id === currentBoard.id));
    }
    setStatus(`Доска убрана из проекта. В архиве сохранена копия; удалено связей: ${result.removed_links}.`);
  }

  async function createWorkspace() {
    const name = window.prompt('Название нового проекта:', 'Новый проект');
    if (name === null) return;
    const created = await request('/api/workspaces', { method: 'POST', body: JSON.stringify({ name }) });
    await refreshWorkspaces();
    await selectWorkspace(created.id);
    const boardName = window.prompt('Название первой доски:', 'Общая структура');
    if (boardName !== null) await createBoard(boardName, true);
    setStatus(`Создан проект: ${created.name}`);
  }

  async function createBoard(suppliedName = null, openAfter = true) {
    if (!selectedWorkspace) return;
    const name = suppliedName ?? window.prompt('Название доски:', 'Новая доска');
    if (name === null) return;
    const board = await request(`/api/workspaces/${encodeURIComponent(selectedWorkspace.id)}/boards`, {
      method: 'POST', body: JSON.stringify({ name, data: blankBoard() })
    });
    await selectWorkspace(selectedWorkspace.id);
    if (openAfter) await openBoard(selectedWorkspace.id, board.id);
    setStatus(`Создана доска: ${board.name}`);
  }

  async function importExistingProject() {
    if (!selectedWorkspace) throw new Error('Сначала выберите проект.');
    const sourceId = existingProjectEl.value;
    const source = legacyProjects.find(item => item.id === sourceId);
    if (!sourceId || !source) throw new Error('Выберите существующую доску из списка.');
    const accepted = window.confirm(
      `В проект «${selectedWorkspace.name}» будет добавлена копия доски «${source.name}».\n\n` +
      'Исходная доска и её файл останутся без изменений.'
    );
    if (!accepted) return;
    const imported = await request(
      `/api/workspaces/${encodeURIComponent(selectedWorkspace.id)}/import-projects/${encodeURIComponent(sourceId)}`,
      { method: 'POST' }
    );
    await selectWorkspace(selectedWorkspace.id);
    setStatus(`Добавлена копия доски «${imported.name}». Исходная доска сохранена.`);
  }

  async function importBoardFile(file) {
    if (!selectedWorkspace) throw new Error('Сначала выберите проект.');
    if (!file) return;
    if (file.size > 10 * 1024 * 1024) throw new Error('JSON-файл превышает лимит 10 МБ.');
    const payload = JSON.parse(await file.text());
    if (payload?.format === 'math-board-workspace') {
      throw new Error('Это экспорт целого проекта. Импорт отдельных досок из архива пока не поддерживается.');
    }
    const data = payload && typeof payload === 'object' && payload.data && typeof payload.data === 'object'
      ? payload.data : payload;
    if (!data || !Array.isArray(data.nodes) || !Array.isArray(data.edges)) {
      throw new Error('Файл не содержит данных доски Math Board.');
    }
    const fallbackName = file.name.replace(/\.json$/i, '').slice(0, 100) || 'Импортированная доска';
    const name = typeof payload.name === 'string' && payload.name.trim() ? payload.name : fallbackName;
    const imported = await request(`/api/workspaces/${encodeURIComponent(selectedWorkspace.id)}/boards`, {
      method: 'POST', body: JSON.stringify({ name, data })
    });
    await selectWorkspace(selectedWorkspace.id);
    setStatus(`Добавлена доска из файла: ${imported.name}. Исходный файл не изменён.`);
  }

  async function importCurrentLocalBoard() {
    if (!selectedWorkspace) throw new Error('Сначала выберите проект.');
    if (currentBoard) throw new Error('Сначала закройте текущую доску проекта.');
    const data = clone(app.getBoard());
    const name = window.prompt('Название копии текущей локальной доски:', 'Локальная доска');
    if (name === null) return;
    const imported = await request(`/api/workspaces/${encodeURIComponent(selectedWorkspace.id)}/boards`, {
      method: 'POST', body: JSON.stringify({ name, data })
    });
    await selectWorkspace(selectedWorkspace.id);
    setStatus(`Текущая доска скопирована в проект: ${imported.name}. Локальная версия сохранена.`);
  }

  async function flushBoard() {
    if (saveTimer) { clearTimeout(saveTimer); saveTimer = null; }
    if (savePromise) return savePromise;
    if (!pendingSnapshot || !currentBoard) return true;
    savePromise = (async () => {
      while (pendingSnapshot && currentBoard) {
        const snapshot = pendingSnapshot;
        pendingSnapshot = null;
        try {
          const saved = await request(`/api/workspaces/${encodeURIComponent(currentBoard.workspace_id)}/boards/${encodeURIComponent(currentBoard.id)}`, {
            method: 'PUT', body: JSON.stringify({ data: snapshot, expected_revision: currentBoard.revision })
          });
          currentBoard.revision = saved.revision;
          currentBoard.updated_at = saved.updated_at;
          if (selectedWorkspace?.id === currentBoard.workspace_id) {
            boards = boards.map(item => item.id === saved.id ? { ...item, updated_at: saved.updated_at, revision: saved.revision, node_count: saved.data.nodes.length, edge_count: saved.data.edges.length } : item);
            renderBoards();
          }
          setStatus(`Сохранено · ${currentBoard.name}`);
        } catch (error) {
          if (!pendingSnapshot) pendingSnapshot = snapshot;
          setStatus(`Ошибка сохранения доски: ${error.message}`, true);
          return false;
        }
      }
      return true;
    })().finally(() => { savePromise = null; });
    return savePromise;
  }

  function queueBoardSave(snapshot) {
    if (suspended || !currentBoard) return;
    pendingSnapshot = clone(snapshot);
    setStatus(`Сохранение · ${currentBoard.name}`);
    clearTimeout(saveTimer);
    saveTimer = window.setTimeout(() => {
      saveTimer = null;
      flushBoard().catch(error => setStatus(error.message, true));
    }, 500);
  }

  async function ensureWorkspaceMode() {
    if (legacyBoardBackup) return;
    const currentSnapshot = await api.enterWorkspaceMode();
    try {
      const previous = localStorage.getItem(PRE_WORKSPACE_BACKUP_KEY);
      legacyBoardBackup = previous ? JSON.parse(previous) : currentSnapshot;
    } catch (_) { legacyBoardBackup = currentSnapshot; }
    try { localStorage.setItem(PRE_WORKSPACE_BACKUP_KEY, JSON.stringify(legacyBoardBackup)); } catch (_) { /* optional browser backup */ }
  }

  async function loadLinksForBoard(workspaceId, boardId) {
    const payload = await request(`/api/workspaces/${encodeURIComponent(workspaceId)}/links`, { method: 'GET' });
    currentLinks = Array.isArray(payload.links) ? payload.links : [];
    app.setWorkspaceLinks(currentLinks.filter(link => link.source?.board_id === boardId));
  }

  async function openBoard(workspaceId, boardId, focusCardId = null, restoringSession = false) {
    if (!currentBoard && !restoringSession) {
      try {
        const last = JSON.parse(localStorage.getItem(LAST_WORKSPACE_KEY) || 'null');
        restoringSession = last?.workspace_id === workspaceId && last?.board_id === boardId;
      } catch (_) { /* optional browser storage */ }
    }
    if (currentBoard && !(await flushBoard())) {
      setStatus('Переключение остановлено: текущая доска не сохранена. Исправьте ошибку синхронизации и повторите.', true);
      return;
    }
    // Fetch everything before replacing the visible board. A failed request must
    // never leave the user looking at a half-open workspace.
    const [board, linksPayload] = await Promise.all([
      request(`/api/workspaces/${encodeURIComponent(workspaceId)}/boards/${encodeURIComponent(boardId)}`, { method: 'GET' }),
      request(`/api/workspaces/${encodeURIComponent(workspaceId)}/links`, { method: 'GET' })
    ]);
    const localSnapshot = clone(app.getBoard());
    await ensureWorkspaceMode();
    if (restoringSession && JSON.stringify(localSnapshot) !== JSON.stringify(board.data)) {
      const keepLocal = window.confirm(
        `Локальная копия доски «${board.name}» отличается от серверной.\n\n` +
        'Да — сохранить локальную версию на сервер.\nНет — загрузить серверную версию.'
      );
      if (keepLocal) {
        const saved = await request(`/api/workspaces/${encodeURIComponent(workspaceId)}/boards/${encodeURIComponent(boardId)}`, {
          method: 'PUT', body: JSON.stringify({ data: localSnapshot, expected_revision: board.revision })
        });
        board.data = saved.data;
        board.revision = saved.revision;
        board.updated_at = saved.updated_at;
      }
    }
    suspended = true;
    try {
      pendingSnapshot = null;
      currentBoard = { id: board.id, workspace_id: board.workspace_id, name: board.name, revision: board.revision, updated_at: board.updated_at };
      currentLinks = Array.isArray(linksPayload.links) ? linksPayload.links : [];
      app.loadBoard(board.data);
      app.setWorkspaceLinks(currentLinks.filter(link => link.source?.board_id === boardId));
    } finally { suspended = false; }
    try { localStorage.setItem(LAST_WORKSPACE_KEY, JSON.stringify({ workspace_id: workspaceId, board_id: boardId })); } catch (_) { /* optional */ }
    if (focusCardId !== null) app.focusNode(focusCardId);
    if (selectedWorkspace?.id !== workspaceId) await selectWorkspace(workspaceId);
    renderBoards();
    updateButtons();
    setStatus(`Открыта доска: ${board.name}`);
    closePanel();
  }

  async function closeWorkspace() {
    if (!currentBoard) return;
    if (!(await flushBoard())) {
      setStatus('Проект не закрыт: сначала устраните ошибку сохранения, чтобы не потерять изменения.', true);
      return;
    }
    suspended = true;
    try {
      if (legacyBoardBackup) app.loadBoard(clone(legacyBoardBackup));
      app.setWorkspaceLinks([]);
      currentBoard = null;
      pendingSnapshot = null;
      clearTimeout(saveTimer);
      try {
        localStorage.removeItem(LAST_WORKSPACE_KEY);
        localStorage.removeItem(PRE_WORKSPACE_BACKUP_KEY);
      } catch (_) { /* optional */ }
    } finally { suspended = false; }
    api.leaveWorkspaceMode();
    legacyBoardBackup = null;
    renderBoards();
    updateButtons();
    setStatus('Рабочее пространство закрыто · прежняя локальная доска восстановлена');
    closePanel();
  }

  async function exportWorkspace() {
    if (!selectedWorkspace) return;
    if (currentBoard?.workspace_id === selectedWorkspace.id && !(await flushBoard())) {
      throw new Error('Экспорт остановлен: сначала сохраните текущую доску.');
    }
    const bundle = await request(`/api/workspaces/${encodeURIComponent(selectedWorkspace.id)}/export`, { method: 'GET' });
    const blob = new Blob([JSON.stringify(bundle, null, 2)], { type: 'application/json;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = `${selectedWorkspace.name.replace(/[^\p{L}\p{N}_-]+/gu, '_') || 'math-board-workspace'}.math-board.json`;
    document.body.appendChild(anchor); anchor.click(); anchor.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    setStatus(`Подготовлен экспорт проекта «${selectedWorkspace.name}»`);
  }

  function populateTargetWorkspaces() {
    const previous = targetWorkspaceEl.value;
    targetWorkspaceEl.innerHTML = '<option value="">Проект назначения</option>' + workspaces.map(item => `<option value="${escapeHtml(item.id)}">${escapeHtml(item.name)}</option>`).join('');
    if (workspaces.some(item => item.id === previous)) targetWorkspaceEl.value = previous;
  }

  async function populateTargetBoards() {
    targetBoards = [];
    targetBoardEl.innerHTML = '<option value="">Доска назначения</option>';
    targetCardEl.innerHTML = '<option value="">Вся доска</option>';
    targetBoardEl.disabled = true; targetCardEl.disabled = true;
    const workspaceId = targetWorkspaceEl.value;
    if (!workspaceId) { updateButtons(); return; }
    const result = await request(`/api/workspaces/${encodeURIComponent(workspaceId)}/boards`, { method: 'GET' });
    targetBoards = result.boards || [];
    targetBoardEl.innerHTML = '<option value="">Доска назначения</option>' + targetBoards.map(item => `<option value="${escapeHtml(item.id)}">${escapeHtml(item.name)}</option>`).join('');
    targetBoardEl.disabled = !targetBoards.length;
    updateButtons();
  }

  async function populateTargetCards() {
    targetCardEl.innerHTML = '<option value="">Вся доска</option>';
    targetCardEl.disabled = true;
    const workspaceId = targetWorkspaceEl.value;
    const boardId = targetBoardEl.value;
    if (!workspaceId || !boardId) { updateButtons(); return; }
    const board = await request(`/api/workspaces/${encodeURIComponent(workspaceId)}/boards/${encodeURIComponent(boardId)}`, { method: 'GET' });
    targetCardEl.innerHTML = '<option value="">Вся доска</option>' + board.data.nodes.map(node => `<option value="${node.id}">${escapeHtml(node.title || `Карточка ${node.id}`)}</option>`).join('');
    targetCardEl.disabled = false;
    updateButtons();
  }

  async function createCardLink() {
    if (!currentBoard) return;
    const selection = app.getSelection();
    if (selection.length !== 1) throw new Error('Выберите ровно одну карточку на текущей доске.');
    const workspaceId = targetWorkspaceEl.value;
    const boardId = targetBoardEl.value;
    if (!workspaceId || !boardId) throw new Error('Выберите проект и доску назначения.');
    const targetCard = targetCardEl.value ? Number(targetCardEl.value) : null;
    const sourceCard = selection[0];
    if (workspaceId === currentBoard.workspace_id && boardId === currentBoard.id && targetCard === sourceCard) {
      throw new Error('Карточка не может ссылаться сама на себя.');
    }
    const existing = currentLinks.filter(link => !(link.source?.board_id === currentBoard.id && link.source?.card_id === sourceCard));
    existing.push({
      id: makeId(), kind: targetCard === null ? 'board' : 'card',
      source: { workspace_id: currentBoard.workspace_id, board_id: currentBoard.id, card_id: sourceCard },
      target: { workspace_id: workspaceId, board_id: boardId, card_id: targetCard },
      label: targetBoards.find(item => item.id === boardId)?.name || 'Связанная доска'
    });
    const saved = await request(`/api/workspaces/${encodeURIComponent(currentBoard.workspace_id)}/links`, {
      method: 'PUT', body: JSON.stringify({ links: existing })
    });
    currentLinks = saved.links || [];
    app.setWorkspaceLinks(currentLinks.filter(link => link.source?.board_id === currentBoard.id));
    updateButtons();
    setStatus('Ссылка сохранена отдельно от файла доски.');
  }

  async function followCardLink(link) {
    const target = link?.target;
    if (!target?.workspace_id || !target?.board_id) return;
    await openBoard(target.workspace_id, target.board_id, target.card_id ?? null);
    if (target.card_id !== null && target.card_id !== undefined) app.notify('Открыта связанная карточка.');
  }

  async function resumeLastWorkspace() {
    const ready = await api.ready();
    if (!ready) return;
    let last = null;
    try { last = JSON.parse(localStorage.getItem(LAST_WORKSPACE_KEY) || 'null'); } catch (_) { return; }
    if (!last?.workspace_id || !last?.board_id) return;
    try {
      await refreshWorkspaces();
      await selectWorkspace(last.workspace_id);
      await openBoard(last.workspace_id, last.board_id, null, true);
      setStatus(`Восстановлена рабочая сессия · ${currentBoard?.name || 'доска'}`);
    } catch (error) {
      setStatus(`Не удалось восстановить рабочую сессию: ${error.message}`, true);
    }
  }

  button.addEventListener('click', () => {
    panel.classList.toggle('open');
    if (panel.classList.contains('open')) refreshWorkspaces().catch(error => setStatus(error.message, true));
  });
  control.querySelector('#wmClose').addEventListener('click', closePanel);
  control.querySelector('#wmRefresh').addEventListener('click', () => refreshWorkspaces().catch(error => setStatus(error.message, true)));
  control.querySelector('#wmCreateWorkspace').addEventListener('click', () => createWorkspace().catch(error => setStatus(error.message, true)));
  control.querySelector('#wmCreateBoard').addEventListener('click', () => createBoard().catch(error => setStatus(error.message, true)));
  control.querySelector('#wmImportExisting').addEventListener('click', () => importExistingProject().catch(error => setStatus(error.message, true)));
  control.querySelector('#wmImportCurrent').addEventListener('click', () => importCurrentLocalBoard().catch(error => setStatus(error.message, true)));
  control.querySelector('#wmImportJson').addEventListener('click', () => importFileEl.click());
  importFileEl.addEventListener('change', event => {
    const file = event.target.files?.[0];
    importBoardFile(file).catch(error => setStatus(`Ошибка импорта: ${error.message}`, true)).finally(() => { importFileEl.value = ''; });
  });
  existingProjectEl.addEventListener('change', updateButtons);
  control.querySelector('#wmExport').addEventListener('click', () => exportWorkspace().catch(error => setStatus(error.message, true)));
  control.querySelector('#wmCloseWorkspace').addEventListener('click', () => closeWorkspace().catch(error => setStatus(error.message, true)));
  control.querySelector('#wmCreateLink').addEventListener('click', () => createCardLink().catch(error => setStatus(error.message, true)));
  targetWorkspaceEl.addEventListener('change', () => populateTargetBoards().catch(error => setStatus(error.message, true)));
  targetBoardEl.addEventListener('change', () => populateTargetCards().catch(error => setStatus(error.message, true)));
  workspaceListEl.addEventListener('click', event => {
    const row = event.target.closest('[data-workspace-id]');
    const action = event.target.closest('[data-action]')?.dataset.action;
    if (!row || !action) return;
    const operation = action === 'select-workspace' ? selectWorkspace(row.dataset.workspaceId) : renameWorkspace(row.dataset.workspaceId);
    operation.catch(error => setStatus(error.message, true));
  });
  boardListEl.addEventListener('click', event => {
    const row = event.target.closest('[data-board-id]');
    const action = event.target.closest('[data-action]')?.dataset.action;
    if (!row || !action || !selectedWorkspace) return;
    const operation = action === 'open-board'
      ? openBoard(selectedWorkspace.id, row.dataset.boardId)
      : action === 'rename-board'
        ? renameBoard(row.dataset.boardId)
        : action === 'delete-board'
          ? deleteBoard(row.dataset.boardId)
          : Promise.resolve();
    operation.catch(error => setStatus(error.message, true));
  });
  app.subscribe(queueBoardSave);
  app.setWorkspaceLinkHandler(followCardLink);
  document.addEventListener('pointerdown', event => { if (!control.contains(event.target)) closePanel(); });
  document.addEventListener('change', () => updateButtons());

  if (typeof app.getSelection === 'function') {
    const observer = new MutationObserver(() => updateButtons());
    observer.observe(document.querySelector('#nodesLayer'), { childList: true, subtree: true, attributes: true, attributeFilter: ['class'] });
  }
  updateButtons();
  resumeLastWorkspace();
})();
