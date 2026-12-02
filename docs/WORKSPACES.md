# Multi-board workspaces

## Current interface

Open **«Рабочие пространства»** in the top bar. The existing **«Проекты»** menu is the legacy single-board manager and remains separate for compatibility.

- **Новый проект** creates a workspace and offers to create its first board.
- **Новая доска** creates an independent empty board in the selected workspace.
- **Добавить существующую доску** copies a saved single-board project from the legacy **«Проекты»** catalog. The original project file is never moved, overwritten, or deleted; the workspace copy is independent. A source project can be imported only once into the same workspace.
- **Скопировать текущую доску** copies the currently open local/legacy board into the selected workspace when no workspace board is open.
- **Импортировать JSON-файл** copies a standalone Math Board board export or legacy single-board project JSON into the workspace. Whole-workspace bundles are not accepted as a single-board file.
- Select a workspace to list its boards; select a board to open it.
- Board changes are autosaved to that board's own JSON file. Switching is stopped when autosave fails.
- Rename operations update metadata without rewriting board contents.
- Use the **×** control on a board row to remove that board from the active workspace. If it is open, pending edits must save successfully first.
- Deletion removes links to and from the board across workspaces. The board, the previous workspace manifest, and affected link files are archived under `%LOCALAPPDATA%\MathBoard\workspaces\<workspace-id>\trash\<recovery-id>\` on Windows. The old single-board source project and imported JSON file are never modified. There is not yet a restore button; the archive is retained as a recovery copy.
- **Экспорт JSON** downloads the selected workspace bundle explicitly. It does not import, move or upload anything.
- **Закрыть проект** returns to the board that was open before entering workspace mode.

## Links between boards

Select exactly one card on the active board. In the workspace panel choose a destination workspace and board; optionally select a specific card. Create the link. A small arrow appears on the source card. Activating it opens the target board and, when selected, focuses the target card.

The link is stored in the source workspace's `links.json`. Board files remain independent. Stable UUIDs identify workspaces and boards; numeric card IDs identify cards within a board. A link can cross workspace boundaries.

## Storage and privacy

Workspaces are stored beneath the operating-system application data directory, not in the repository. On Windows this is `%LOCALAPPDATA%\MathBoard\workspaces`. The repository `.gitignore` also excludes any accidental root-level `workspaces/` directory, but the runtime does not use it.

Board deletion is an explicit, confirmed operation. It removes the board from the active workspace but first archives its board data, prior manifest, and affected cross-workspace link files under that workspace's private `trash/` directory. This is a recovery copy, not a user-facing restore screen yet. Adding an old single-board project or a JSON board file always creates a new copy. Old single-board project data is not migrated, moved, modified, or removed. The browser retains a local snapshot of the pre-workspace board and the active workspace board. On a subsequent launch, an active workspace session is restored from the private server store. If the browser copy differs from the server version, the application asks which version to use.

## Current boundaries

Custom card types and statuses are already stored in the workspace manifest, but the card editor still uses the built-in type and status lists. HTML/CSS/JS card fields are stored as data only; execution and sandboxed preview are a later stage. Importing an exported workspace bundle is not implemented yet.
