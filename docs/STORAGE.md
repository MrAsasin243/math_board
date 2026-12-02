# Хранение данных Math Board

## Где находятся данные

Серверные проекты не хранятся в Git-репозитории. Используется пользовательский каталог операционной системы:

```text
Windows: %LOCALAPPDATA%\MathBoard\
Linux:   $XDG_DATA_HOME/math_board/ (по умолчанию ~/.local/share/math_board/)
macOS:   ~/Library/Application Support/MathBoard/
```

Структура каталога:

```text
MathBoard/
├── projects/   # отдельные JSON-файлы серверных проектов
├── backups/    # место для резервных копий
├── settings/   # место для пользовательских настроек
└── logs/       # место для локальных журналов
```

В текущей версии активное серверное хранилище — `projects/`. Остальные каталоги зарезервированы под соответствующие функции.

## Совместимость и сохранность

На Windows каталог `%LOCALAPPDATA%\MathBoard\projects` уже использовался предыдущими версиями. Он намеренно оставлен на прежнем пути, поэтому существующие проекты не требуют перемещения.

Дополнительно при стандартном запуске сервер ищет серверные проекты в старых каталогах репозитория: `projects/`, `data/projects/` и `data/`. В новую папку копируются только файлы, которые:

- имеют имя в формате UUID с расширением `.json`;
- содержат корректный объект проекта Math Board;
- проходят ту же проверку целостности, что и обычная загрузка проекта.

Миграция не удаляет исходные файлы, не заменяет файлы назначения и пропускает обычные JSON-экспорты досок, например `физика.json`. Если проект с таким ID уже есть в новом хранилище, он остаётся без изменений. Повторный запуск не приводит к перезаписи данных.

Локальная рабочая доска отдельно сохраняется браузером в `localStorage`. Серверная миграция и обновление исходников не очищают это хранилище.

## Пользовательский путь

Каталог серверных проектов можно переопределить переменной окружения `MATH_BOARD_DATA_DIR` или параметром запуска `--data-dir`. При явном переопределении сервер использует указанный путь и не выполняет автоматическое копирование из старых каталогов репозитория.

## Важное ограничение

Каталоги `backups/`, `settings/` и `logs/` создаются заранее как отдельные места хранения, но само автоматическое резервное копирование и файловые настройки ещё не реализованы. До появления этой функциональности резервные копии проектов следует делать через экспорт JSON или копирование каталога `projects/` при остановленном сервере.

## Workspace storage (multi-board projects)

The multi-board workspace model is introduced alongside the legacy single-board
project store. It is stored under the private application data root in
`workspaces/<workspace-uuid>/`, never inside the repository:

```text
workspaces/
  <workspace-id>/
    manifest.json       # workspace metadata and custom card types/statuses
    boards/
      <board-id>.json   # one independent board per file
    links.json          # links between boards/cards; may target another workspace
    assets/             # reserved for card assets and custom code bundles
```

A board save updates only that board's file. Workspace links are not embedded in
board JSON. References use stable workspace, board, and optional card IDs, so
renaming a board does not invalidate a link. Cross-workspace targets are supported.

The authenticated local API exposes `/api/workspaces`, per-workspace
`/boards`, `/links`, and an explicit `/export` JSON bundle endpoint. The browser
interface now lists workspaces and their boards, supports creation, opening,
renaming and switching, autosaves the active board, and provides an explicit
JSON export action. Cross-workspace links may target either a board or a card.
The old `/api/projects` API and its files remain untouched for compatibility.
No automatic migration or deletion of old projects is performed.

The interface keeps a browser-local snapshot of the board that was open before
entering workspace mode. The legacy single-board project manager is suspended
while a multi-board board is active, preventing it from accidentally saving the
new board into an old single-board project. The last active workspace and board
are restored on the next launch; if the browser-local copy differs from the
server copy, the user chooses which version to keep.

Custom card HTML/CSS/JS fields are accepted as data by the board validator, but
this stage does not execute them. Rendering must be implemented later in a
sandboxed frame with a strict capability boundary; do not inject custom code into
the application document.
