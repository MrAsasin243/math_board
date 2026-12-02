#!/usr/bin/env python3
"""Local-first server for Math Board project management.

Uses only the Python standard library. The server binds to loopback by default.
For network exposure, configure MATH_BOARD_TOKEN and MATH_BOARD_ALLOWED_ORIGINS.
"""
from __future__ import annotations

import argparse
import json
import math
import os
import re
import secrets
import sys
import tempfile
import threading
import uuid
from datetime import datetime, timezone
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any
from urllib.parse import unquote, urlsplit

APP_ROOT = Path(__file__).resolve().parent
API_VERSION = 1
MAX_BODY_BYTES = 10 * 1024 * 1024
MAX_NODES = 5_000
MAX_EDGES = 10_000
MAX_COORDINATE = 10_000_000
PROJECT_NAME_LIMIT = 100


def utc_now() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds").replace("+00:00", "Z")


def default_storage_root() -> Path:
    """Return the per-user storage root, always outside the repository."""
    if os.name == "nt":
        base = Path(os.environ.get("LOCALAPPDATA", Path.home() / "AppData" / "Local"))
        return base / "MathBoard"
    if sys.platform == "darwin":
        return Path.home() / "Library" / "Application Support" / "MathBoard"
    return Path(os.environ.get("XDG_DATA_HOME", Path.home() / ".local" / "share")) / "math_board"


def default_data_dir() -> Path:
    # Keep this exact path stable: previous Math Board versions already stored
    # their server projects here. Do not rename or move this directory.
    return default_storage_root() / "projects"


def ensure_storage_layout(root: Path) -> dict[str, Path]:
    """Create the standard private storage folders without touching contents."""
    root = root.expanduser().resolve()
    folders = {name: root / name for name in ("projects", "workspaces", "backups", "settings", "logs")}
    root.mkdir(parents=True, exist_ok=True)
    for directory in folders.values():
        directory.mkdir(parents=True, exist_ok=True)
    return folders


def _is_int(value: Any) -> bool:
    return isinstance(value, int) and not isinstance(value, bool) and 0 < value <= 9_007_199_254_740_991


def _finite_number(value: Any, label: str, *, minimum: float, maximum: float) -> float:
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        raise ValueError(f"{label}: expected a number")
    try:
        number = float(value)
    except (OverflowError, ValueError) as exc:
        raise ValueError(f"{label}: expected a finite number") from exc
    if not math.isfinite(number) or not minimum <= number <= maximum:
        raise ValueError(f"{label}: value is outside the allowed range")
    return number


def validate_board(data: Any) -> dict[str, Any]:
    """Validate the application's v3 board payload before it reaches disk."""
    if not isinstance(data, dict):
        raise ValueError("Board must be a JSON object")
    nodes = data.get("nodes")
    edges = data.get("edges")
    if not isinstance(nodes, list) or not isinstance(edges, list):
        raise ValueError("Board must contain nodes and edges arrays")
    if len(nodes) > MAX_NODES:
        raise ValueError(f"Too many nodes (maximum {MAX_NODES})")
    if len(edges) > MAX_EDGES:
        raise ValueError(f"Too many edges (maximum {MAX_EDGES})")

    node_ids: set[int] = set()
    for index, node in enumerate(nodes):
        if not isinstance(node, dict):
            raise ValueError(f"nodes[{index}] must be an object")
        node_id = node.get("id")
        if not _is_int(node_id):
            raise ValueError(f"nodes[{index}].id must be a positive safe integer")
        if node_id in node_ids:
            raise ValueError(f"Duplicate node id: {node_id}")
        node_ids.add(node_id)
        _finite_number(node.get("x", 0), f"nodes[{index}].x", minimum=-MAX_COORDINATE, maximum=MAX_COORDINATE)
        _finite_number(node.get("y", 0), f"nodes[{index}].y", minimum=-MAX_COORDINATE, maximum=MAX_COORDINATE)
        for field, limit in (("title", 2_000), ("content", 500_000), ("url", 4_096)):
            value = node.get(field, "")
            if not isinstance(value, str) or len(value) > limit:
                raise ValueError(f"nodes[{index}].{field} must be a string of at most {limit} characters")
        tags = node.get("tags", [])
        if not isinstance(tags, list) or len(tags) > 100 or any(not isinstance(tag, str) or len(tag) > 200 for tag in tags):
            raise ValueError(f"nodes[{index}].tags must be an array of short strings")
        for field, limit in (("type_id", 64), ("status_id", 64), ("custom_html", 500_000), ("custom_css", 500_000), ("custom_js", 500_000)):
            value = node.get(field)
            if value is not None and (not isinstance(value, str) or len(value) > limit):
                raise ValueError(f"nodes[{index}].{field} must be a string of at most {limit} characters")
        for size_field in ("width", "height"):
            if node.get(size_field) is not None:
                _finite_number(node[size_field], f"nodes[{index}].{size_field}", minimum=1, maximum=5_000)

    edge_ids: set[int] = set()
    for index, edge in enumerate(edges):
        if not isinstance(edge, dict):
            raise ValueError(f"edges[{index}] must be an object")
        edge_id = edge.get("id")
        source = edge.get("from")
        target = edge.get("to")
        if not _is_int(edge_id) or edge_id in edge_ids:
            raise ValueError(f"edges[{index}].id must be unique and positive")
        edge_ids.add(edge_id)
        if not _is_int(source) or not _is_int(target) or source == target:
            raise ValueError(f"edges[{index}] has invalid endpoints")
        if source not in node_ids or target not in node_ids:
            raise ValueError(f"edges[{index}] refers to a missing node")
        for field, limit in (("relation", 100), ("label", 500), ("note", 100_000)):
            value = edge.get(field, "")
            if not isinstance(value, str) or len(value) > limit:
                raise ValueError(f"edges[{index}].{field} is invalid")
        for anchor_field in ("fromAnchor", "toAnchor"):
            anchor = edge.get(anchor_field)
            if anchor is None:
                continue
            if not isinstance(anchor, dict) or anchor.get("side") not in {"top", "right", "bottom", "left"}:
                raise ValueError(f"edges[{index}].{anchor_field} is invalid")
            _finite_number(anchor.get("offset", 0.5), f"edges[{index}].{anchor_field}.offset", minimum=0, maximum=1)

    for field, minimum in (("nextId", max(node_ids, default=0) + 1), ("nextEdgeId", max(edge_ids, default=0) + 1)):
        value = data.get(field, minimum)
        if not _is_int(value) or value < minimum:
            raise ValueError(f"{field} must be a positive safe integer greater than existing IDs")

    view = data.get("view", {})
    if view is not None:
        if not isinstance(view, dict):
            raise ValueError("view must be an object")
        if "panX" in view:
            _finite_number(view["panX"], "view.panX", minimum=-MAX_COORDINATE, maximum=MAX_COORDINATE)
        if "panY" in view:
            _finite_number(view["panY"], "view.panY", minimum=-MAX_COORDINATE, maximum=MAX_COORDINATE)
        if "zoom" in view:
            _finite_number(view["zoom"], "view.zoom", minimum=0.1, maximum=5)

    # Enforce the on-disk/request limit even when fields are individually valid.
    try:
        encoded = json.dumps(data, ensure_ascii=False, separators=(",", ":"), allow_nan=False).encode("utf-8")
    except (TypeError, ValueError, OverflowError) as exc:
        raise ValueError("Board contains values that are not valid JSON") from exc
    if len(encoded) > MAX_BODY_BYTES:
        raise ValueError(f"Board exceeds the {MAX_BODY_BYTES // (1024 * 1024)} MB limit")
    return data


class WorkspaceStore:
    """Stores workspace metadata, boards, and inter-board links as separate files.

    This store is intentionally independent from the legacy single-board ProjectStore.
    It never reads from or writes to the repository tree.
    """

    def __init__(self, directory: Path):
        self.directory = directory.expanduser().resolve()
        self.directory.mkdir(parents=True, exist_ok=True)
        self._lock = threading.RLock()

    @staticmethod
    def _uuid(value: Any, label: str) -> str:
        try:
            return str(uuid.UUID(str(value)))
        except (ValueError, AttributeError, TypeError) as exc:
            raise ValueError(f"Invalid {label}") from exc

    @staticmethod
    def _safe_name(value: Any, label: str = "Name") -> str:
        if not isinstance(value, str):
            raise ValueError(f"{label} must be a string")
        result = " ".join(value.split())
        if not result or len(result) > PROJECT_NAME_LIMIT:
            raise ValueError(f"{label} must contain 1–{PROJECT_NAME_LIMIT} characters")
        return result

    def _workspace_dir(self, workspace_id: str) -> Path:
        safe_id = self._uuid(workspace_id, "workspace id")
        path = self.directory / safe_id
        if path.is_symlink() or path.parent != self.directory:
            raise KeyError("Workspace not found")
        if not path.is_dir():
            raise KeyError("Workspace not found")
        return path

    @staticmethod
    def _boards_dir(directory: Path) -> Path:
        boards = directory / "boards"
        if boards.is_symlink() or not boards.is_dir() or boards.resolve().parent != directory.resolve():
            raise ValueError("Unsafe workspace boards directory")
        return boards

    @staticmethod
    def _atomic_json(path: Path, payload: Any) -> None:
        raw = json.dumps(payload, ensure_ascii=False, indent=2, allow_nan=False).encode("utf-8")
        if len(raw) > MAX_BODY_BYTES:
            raise ValueError("JSON document exceeds the size limit")
        temp_name = None
        try:
            with tempfile.NamedTemporaryFile("wb", dir=path.parent, prefix=".tmp-", delete=False) as handle:
                temp_name = handle.name
                handle.write(raw)
                handle.flush()
                os.fsync(handle.fileno())
            try:
                os.chmod(temp_name, 0o600)
            except OSError:
                pass
            os.replace(temp_name, path)
        finally:
            if temp_name and os.path.exists(temp_name):
                os.unlink(temp_name)

    @staticmethod
    def _read_json(path: Path) -> Any:
        if path.is_symlink() or path.parent.is_symlink() or path.resolve().parent != path.parent.resolve():
            raise ValueError("Unsafe workspace file")
        try:
            if path.stat().st_size > MAX_BODY_BYTES:
                raise ValueError("Workspace file exceeds the size limit")
            return json.loads(path.read_text(encoding="utf-8"))
        except FileNotFoundError as exc:
            raise KeyError("Workspace resource not found") from exc
        except json.JSONDecodeError as exc:
            raise ValueError("Workspace file is damaged") from exc

    def create(self, name: Any) -> dict[str, Any]:
        title = self._safe_name(name, "Workspace name")
        with self._lock:
            workspace_id = str(uuid.uuid4())
            directory = self.directory / workspace_id
            directory.mkdir(mode=0o700)
            (directory / "boards").mkdir(mode=0o700)
            (directory / "assets").mkdir(mode=0o700)
            now = utc_now()
            manifest = {
                "schema_version": 1, "id": workspace_id, "name": title,
                "created_at": now, "updated_at": now, "revision": 1,
                "board_ids": [],
                "card_types": [{"id": "concept", "name": "Понятие"}, {"id": "task", "name": "Задача"}, {"id": "resource", "name": "Ресурс"}],
                "statuses": [{"id": "draft", "name": "Не начато"}, {"id": "active", "name": "В работе"}, {"id": "done", "name": "Завершено"}],
            }
            self._atomic_json(directory / "manifest.json", manifest)
            self._atomic_json(directory / "links.json", {"schema_version": 1, "links": []})
            return manifest

    def list(self) -> list[dict[str, Any]]:
        items = []
        with self._lock:
            for directory in self.directory.iterdir():
                if directory.is_symlink() or not directory.is_dir():
                    continue
                try:
                    manifest = self._read_json(directory / "manifest.json")
                    if self._uuid(manifest.get("id"), "workspace id") != directory.name:
                        continue
                    items.append({key: manifest[key] for key in ("id", "name", "created_at", "updated_at", "revision", "board_ids")})
                except (OSError, ValueError, KeyError, TypeError):
                    continue
        return sorted(items, key=lambda item: item["updated_at"], reverse=True)

    def get(self, workspace_id: str) -> dict[str, Any]:
        with self._lock:
            directory = self._workspace_dir(workspace_id)
            manifest = self._read_json(directory / "manifest.json")
            if manifest.get("id") != self._uuid(workspace_id, "workspace id"):
                raise ValueError("Workspace identity mismatch")
            return manifest

    def update_manifest(self, workspace_id: str, payload: dict[str, Any]) -> dict[str, Any]:
        with self._lock:
            directory = self._workspace_dir(workspace_id)
            manifest = self.get(workspace_id)
            expected = payload.get("expected_revision")
            if not _is_int(expected) or expected != manifest.get("revision"):
                raise ProjectConflictError("Workspace was changed elsewhere. Reload it before saving.")
            if "name" in payload:
                manifest["name"] = self._safe_name(payload["name"], "Workspace name")
            for field in ("card_types", "statuses"):
                if field in payload:
                    values = payload[field]
                    if not isinstance(values, list) or len(values) > 200:
                        raise ValueError(f"{field} must be an array with at most 200 entries")
                    seen = set()
                    normalized = []
                    for item in values:
                        if not isinstance(item, dict):
                            raise ValueError(f"Invalid {field} entry")
                        item_id = item.get("id")
                        if not isinstance(item_id, str) or not re.fullmatch(r"[a-zA-Z0-9_-]{1,64}", item_id) or item_id in seen:
                            raise ValueError(f"Invalid or duplicate {field} id")
                        seen.add(item_id)
                        normalized.append({"id": item_id, "name": self._safe_name(item.get("name"), f"{field} name")})
                    manifest[field] = normalized
            if not any(key in payload for key in ("name", "card_types", "statuses")):
                raise ValueError("No workspace settings supplied")
            manifest["revision"] += 1
            manifest["updated_at"] = utc_now()
            self._atomic_json(directory / "manifest.json", manifest)
            return manifest

    def list_boards(self, workspace_id: str) -> list[dict[str, Any]]:
        with self._lock:
            directory = self._workspace_dir(workspace_id)
            manifest = self.get(workspace_id)
            result = []
            for board_id in manifest.get("board_ids", []):
                try:
                    board = self._read_json(self._boards_dir(directory) / f"{self._uuid(board_id, 'board id')}.json")
                    summary = {"id": board["id"], "name": board["name"], "updated_at": board["updated_at"], "revision": board["revision"], "node_count": len(board["data"]["nodes"]), "edge_count": len(board["data"]["edges"])}
                    if isinstance(board.get("source_project_id"), str):
                        summary["source_project_id"] = board["source_project_id"]
                        summary["source_project_name"] = board.get("source_project_name", "")
                    result.append(summary)
                except (OSError, ValueError, KeyError, TypeError):
                    continue
            return result

    def create_board(
        self,
        workspace_id: str,
        name: Any,
        data: Any | None = None,
        *,
        source_project_id: str | None = None,
        source_project_name: str | None = None,
    ) -> dict[str, Any]:
        title = self._safe_name(name, "Board name")
        board_data = validate_board(data if data is not None else {"version": 3, "nodes": [], "edges": [], "nextId": 1, "nextEdgeId": 1, "view": {"panX": 0, "panY": 0, "zoom": 1}})
        source_metadata: dict[str, str] = {}
        if source_project_id is not None:
            source_metadata = {
                "source_project_id": self._uuid(source_project_id, "source project id"),
                "source_project_name": self._safe_name(source_project_name, "Source project name"),
            }
        elif source_project_name is not None:
            raise ValueError("Source project id is required when a source project name is supplied")
        with self._lock:
            directory = self._workspace_dir(workspace_id)
            manifest = self.get(workspace_id)
            board_id = str(uuid.uuid4())
            now = utc_now()
            board = {
                "schema_version": 1, "id": board_id, "workspace_id": manifest["id"],
                "name": title, "created_at": now, "updated_at": now,
                "revision": 1, "data": board_data, **source_metadata,
            }
            self._atomic_json(self._boards_dir(directory) / f"{board_id}.json", board)
            manifest["board_ids"].append(board_id)
            manifest["revision"] += 1
            manifest["updated_at"] = now
            self._atomic_json(directory / "manifest.json", manifest)
            return board

    def import_project(self, workspace_id: str, project_store: ProjectStore, project_id: str) -> dict[str, Any]:
        """Copy a legacy single-board project into a workspace without changing its source."""
        source = project_store.get(project_id)
        source_id = self._uuid(source.get("id"), "source project id")
        source_name = self._safe_name(source.get("name"), "Source project name")
        with self._lock:
            manifest = self.get(workspace_id)
            for board_id in manifest.get("board_ids", []):
                try:
                    existing = self.get_board(workspace_id, board_id)
                except (KeyError, ValueError):
                    continue
                if existing.get("source_project_id") == source_id:
                    raise ValueError("This existing project has already been added to the workspace")
            # create_board validates and copies the source data into a new independent file.
            return self.create_board(
                workspace_id, source_name, source.get("data"),
                source_project_id=source_id, source_project_name=source_name,
            )

    def get_board(self, workspace_id: str, board_id: str) -> dict[str, Any]:
        with self._lock:
            directory = self._workspace_dir(workspace_id)
            safe_board_id = self._uuid(board_id, "board id")
            manifest = self.get(workspace_id)
            if safe_board_id not in manifest.get("board_ids", []):
                raise KeyError("Board not found")
            board = self._read_json(self._boards_dir(directory) / f"{safe_board_id}.json")
            validate_board(board.get("data"))
            if board.get("workspace_id") != manifest["id"] or board.get("id") != safe_board_id:
                raise ValueError("Board identity mismatch")
            return board

    def update_board(self, workspace_id: str, board_id: str, payload: dict[str, Any]) -> dict[str, Any]:
        with self._lock:
            directory = self._workspace_dir(workspace_id)
            board = self.get_board(workspace_id, board_id)
            expected = payload.get("expected_revision")
            if not _is_int(expected) or expected != board["revision"]:
                raise ProjectConflictError("Board was changed elsewhere. Reload it before saving.")
            if "name" in payload:
                board["name"] = self._safe_name(payload["name"], "Board name")
            if "data" in payload:
                board["data"] = validate_board(payload["data"])
            if not any(key in payload for key in ("name", "data")):
                raise ValueError("No board changes supplied")
            board["revision"] += 1
            board["updated_at"] = utc_now()
            self._atomic_json(self._boards_dir(directory) / f"{board['id']}.json", board)
            return board

    def delete_board(self, workspace_id: str, board_id: str) -> dict[str, Any]:
        """Remove a board from the active workspace and archive its data and affected links.

        Links pointing to or from the deleted board are removed from every workspace.
        Before changing anything, a recovery package is written into the owning
        workspace's private ``trash`` directory. Legacy source projects are never
        touched: imported boards are independent copies.
        """
        with self._lock:
            directory = self._workspace_dir(workspace_id)
            manifest = self.get(workspace_id)
            board = self.get_board(workspace_id, board_id)
            safe_board_id = self._uuid(board_id, "board id")
            board_path = self._boards_dir(directory) / f"{safe_board_id}.json"

            link_updates: list[tuple[Path, dict[str, Any], dict[str, Any]]] = []
            removed_links = 0
            # Inspect all private workspace link files first. If one is damaged,
            # abort before making changes rather than leaving partially dangling refs.
            for other_dir in self.directory.iterdir():
                if other_dir.is_symlink() or not other_dir.is_dir():
                    continue
                manifest_path = other_dir / "manifest.json"
                links_path = other_dir / "links.json"
                if not manifest_path.is_file() or manifest_path.is_symlink():
                    continue
                other_manifest = self._read_json(manifest_path)
                other_id = self._uuid(other_manifest.get("id"), "workspace id")
                if other_id != other_dir.name:
                    continue
                if not links_path.is_file() or links_path.is_symlink():
                    raise ValueError(f"Cannot safely delete board: links file is missing in workspace {other_id}")
                try:
                    payload = self._read_json(links_path)
                except (KeyError, ValueError) as exc:
                    raise ValueError(f"Cannot safely delete board: links file is damaged in workspace {other_id}") from exc
                if not isinstance(payload, dict) or not isinstance(payload.get("links"), list):
                    raise ValueError(f"Cannot safely delete board: links file is invalid in workspace {other_id}")
                kept = []
                removed_here = 0
                for link in payload["links"]:
                    if not isinstance(link, dict) or not isinstance(link.get("source"), dict) or not isinstance(link.get("target"), dict):
                        raise ValueError(f"Cannot safely delete board: malformed link in workspace {other_id}")
                    matches = any(
                        ref.get("workspace_id") == manifest["id"] and ref.get("board_id") == safe_board_id
                        for ref in (link["source"], link["target"])
                    )
                    if matches:
                        removed_here += 1
                    else:
                        kept.append(link)
                if removed_here:
                    updated = {**payload, "links": kept, "updated_at": utc_now()}
                    link_updates.append((links_path, payload, updated))
                    removed_links += removed_here

            # Create an internal recovery package before changing active data.
            trash_root = directory / "trash"
            if trash_root.is_symlink():
                raise ValueError("Unsafe workspace trash directory")
            trash_root.mkdir(mode=0o700, exist_ok=True)
            if trash_root.resolve().parent != directory.resolve():
                raise ValueError("Unsafe workspace trash directory")
            deletion_id = str(uuid.uuid4())
            recovery_dir = trash_root / deletion_id
            recovery_dir.mkdir(mode=0o700)
            self._atomic_json(recovery_dir / "board.json", board)
            self._atomic_json(recovery_dir / "manifest-before.json", manifest)
            link_backup_dir = recovery_dir / "links-before"
            if link_updates:
                link_backup_dir.mkdir(mode=0o700)
                for path, original, _updated in link_updates:
                    workspace_name = path.parent.name
                    self._atomic_json(link_backup_dir / f"{workspace_name}.json", original)
            self._atomic_json(recovery_dir / "recovery.json", {
                "schema_version": 1,
                "workspace_id": manifest["id"],
                "board_id": safe_board_id,
                "board_name": board["name"],
                "removed_links": removed_links,
                "created_at": utc_now(),
            })

            original_manifest = dict(manifest)
            original_manifest["board_ids"] = list(manifest.get("board_ids", []))
            changed_paths: list[tuple[Path, dict[str, Any]]] = []
            manifest_path = directory / "manifest.json"
            manifest_changed = False
            try:
                for path, original, updated in link_updates:
                    self._atomic_json(path, updated)
                    changed_paths.append((path, original))
                manifest["board_ids"] = [item for item in manifest.get("board_ids", []) if item != safe_board_id]
                manifest["revision"] = int(manifest.get("revision", 0)) + 1
                manifest["updated_at"] = utc_now()
                self._atomic_json(manifest_path, manifest)
                manifest_changed = True
                board_path.unlink()
            except Exception:
                # Best-effort rollback from in-memory originals. The recovery
                # package remains available even if the filesystem blocks rollback.
                for path, original in reversed(changed_paths):
                    try:
                        self._atomic_json(path, original)
                    except OSError:
                        pass
                if manifest_changed:
                    try:
                        self._atomic_json(manifest_path, original_manifest)
                    except OSError:
                        pass
                if not board_path.exists():
                    try:
                        self._atomic_json(board_path, board)
                    except OSError:
                        pass
                raise

            return {
                "deleted": True,
                "workspace_id": manifest["id"],
                "board_id": safe_board_id,
                "board_name": board["name"],
                "removed_links": removed_links,
                "recovery_id": deletion_id,
            }

    def get_links(self, workspace_id: str) -> dict[str, Any]:
        with self._lock:
            directory = self._workspace_dir(workspace_id)
            return self._read_json(directory / "links.json")

    def set_links(self, workspace_id: str, payload: Any) -> dict[str, Any]:
        if not isinstance(payload, dict) or not isinstance(payload.get("links"), list) or len(payload["links"]) > 50_000:
            raise ValueError("Links must be an array")
        normalized = []
        ids = set()
        for item in payload["links"]:
            if not isinstance(item, dict):
                raise ValueError("Invalid link entry")
            link_id = self._uuid(item.get("id"), "link id")
            if link_id in ids:
                raise ValueError("Duplicate link id")
            ids.add(link_id)
            source = item.get("source")
            target = item.get("target")
            if not isinstance(source, dict) or not isinstance(target, dict):
                raise ValueError("Each link requires source and target references")
            source_ref = {"workspace_id": self._uuid(source.get("workspace_id"), "source workspace id"), "board_id": self._uuid(source.get("board_id"), "source board id"), "card_id": source.get("card_id")}
            target_ref = {"workspace_id": self._uuid(target.get("workspace_id"), "target workspace id"), "board_id": self._uuid(target.get("board_id"), "target board id"), "card_id": target.get("card_id")}
            for ref in (source_ref, target_ref):
                if ref["card_id"] is not None and not _is_int(ref["card_id"]):
                    raise ValueError("card_id must be a positive safe integer or null")
            if source_ref["workspace_id"] != self._uuid(workspace_id, "workspace id"):
                raise ValueError("A workspace link source must belong to the current workspace")
            for ref in (source_ref, target_ref):
                linked_board = self.get_board(ref["workspace_id"], ref["board_id"])
                if ref["card_id"] is not None:
                    node_ids = {node["id"] for node in linked_board["data"]["nodes"]}
                    if ref["card_id"] not in node_ids:
                        raise ValueError("Link refers to a card that does not exist")
            normalized.append({"id": link_id, "kind": str(item.get("kind", "board"))[:32], "source": source_ref, "target": target_ref, "label": str(item.get("label", ""))[:500]})
        with self._lock:
            directory = self._workspace_dir(workspace_id)
            result = {"schema_version": 1, "links": normalized, "updated_at": utc_now()}
            self._atomic_json(directory / "links.json", result)
            return result

    def export_workspace(self, workspace_id: str) -> dict[str, Any]:
        with self._lock:
            directory = self._workspace_dir(workspace_id)
            manifest = self.get(workspace_id)
            boards = [self.get_board(workspace_id, board_id) for board_id in manifest["board_ids"]]
            return {"format": "math-board-workspace", "format_version": 1, "manifest": manifest, "boards": boards, "links": self.get_links(workspace_id)}


class ProjectConflictError(Exception):
    """Raised when a stale client attempts to overwrite a newer project revision."""


class ProjectStore:
    def __init__(self, directory: Path):
        self.directory = directory.expanduser().resolve()
        self.directory.mkdir(parents=True, exist_ok=True)
        self._lock = threading.RLock()

    def _path(self, project_id: str) -> Path:
        try:
            safe_id = str(uuid.UUID(project_id))
        except (ValueError, AttributeError, TypeError) as exc:
            raise KeyError("Project not found") from exc
        # Build a canonical filename without resolving symlinks. Resolving a
        # symlink to another file inside the data directory could otherwise
        # make DELETE or UPDATE operate on a different project's file.
        path = self.directory / f"{safe_id}.json"
        if path.parent != self.directory or path.is_symlink():
            raise KeyError("Project not found")
        return path

    @staticmethod
    def _name(value: Any) -> str:
        if not isinstance(value, str):
            raise ValueError("Project name must be a string")
        name = " ".join(value.split())
        if not name or len(name) > PROJECT_NAME_LIMIT:
            raise ValueError(f"Project name must contain 1–{PROJECT_NAME_LIMIT} characters")
        return name

    @staticmethod
    def _metadata(project: dict[str, Any]) -> dict[str, Any]:
        if not isinstance(project, dict):
            raise ValueError("Project file must contain an object")
        board = validate_board(project.get("data"))
        project_id = project.get("id")
        try:
            canonical_id = str(uuid.UUID(project_id))
        except (ValueError, AttributeError, TypeError) as exc:
            raise ValueError("Project id is invalid") from exc
        name = ProjectStore._name(project.get("name"))
        created_at = project.get("created_at")
        updated_at = project.get("updated_at")
        revision = project.get("revision", 1)
        if not isinstance(created_at, str) or not isinstance(updated_at, str) or not _is_int(revision):
            raise ValueError("Project metadata is invalid")
        return {
            "id": canonical_id,
            "name": name,
            "created_at": created_at,
            "updated_at": updated_at,
            "revision": revision,
            "node_count": len(board["nodes"]),
            "edge_count": len(board["edges"]),
        }

    def _write(self, path: Path, payload: dict[str, Any]) -> None:
        raw = json.dumps(payload, ensure_ascii=False, indent=2).encode("utf-8")
        temp_name: str | None = None
        try:
            with tempfile.NamedTemporaryFile("wb", dir=self.directory, prefix=".tmp-", delete=False) as handle:
                temp_name = handle.name
                handle.write(raw)
                handle.flush()
                os.fsync(handle.fileno())
            try:
                os.chmod(temp_name, 0o600)
            except OSError:
                pass
            os.replace(temp_name, path)
        finally:
            if temp_name and os.path.exists(temp_name):
                os.unlink(temp_name)

    def list(self) -> list[dict[str, Any]]:
        with self._lock:
            projects: list[dict[str, Any]] = []
            for path in self.directory.glob("*.json"):
                try:
                    if path.is_symlink() or path.resolve().parent != self.directory:
                        continue
                    payload = json.loads(path.read_text(encoding="utf-8"))
                    metadata = self._metadata(payload)
                    if path.stem != metadata["id"]:
                        continue
                    projects.append(metadata)
                except (OSError, ValueError, KeyError, TypeError, json.JSONDecodeError):
                    # A damaged project must not prevent the rest of the catalog opening.
                    continue
            return sorted(projects, key=lambda item: item["updated_at"], reverse=True)

    def get(self, project_id: str) -> dict[str, Any]:
        path = self._path(project_id)
        with self._lock:
            try:
                payload = json.loads(path.read_text(encoding="utf-8"))
            except FileNotFoundError as exc:
                raise KeyError("Project not found") from exc
            except (OSError, json.JSONDecodeError) as exc:
                raise ValueError("Project file is damaged or unreadable") from exc
            self._metadata(payload)
            if payload.get("id") != str(uuid.UUID(project_id)):
                raise ValueError("Project file identity does not match its filename")
            return payload

    def create(self, name: Any, data: Any) -> dict[str, Any]:
        project_name = self._name(name)
        board = validate_board(data)
        with self._lock:
            project_id = str(uuid.uuid4())
            now = utc_now()
            payload = {"id": project_id, "name": project_name, "created_at": now, "updated_at": now, "revision": 1, "data": board}
            self._write(self._path(project_id), payload)
            return payload

    def update(self, project_id: str, *, name: Any | None = None, data: Any | None = None, expected_revision: Any | None = None) -> dict[str, Any]:
        path = self._path(project_id)
        with self._lock:
            try:
                payload = json.loads(path.read_text(encoding="utf-8"))
            except FileNotFoundError as exc:
                raise KeyError("Project not found") from exc
            except (OSError, json.JSONDecodeError) as exc:
                raise ValueError("Project file is damaged or unreadable") from exc
            self._metadata(payload)
            if payload.get("id") != str(uuid.UUID(project_id)):
                raise ValueError("Project file identity does not match its filename")
            current_revision = payload.get("revision", 1)
            if not _is_int(current_revision):
                raise ValueError("Project revision is invalid")
            if expected_revision is not None:
                if not _is_int(expected_revision):
                    raise ValueError("expected_revision must be a positive safe integer")
                if expected_revision != current_revision:
                    raise ProjectConflictError("Project was changed elsewhere. Reload it before saving.")
            if name is not None:
                payload["name"] = self._name(name)
            if data is not None:
                payload["data"] = validate_board(data)
            if name is None and data is None:
                raise ValueError("An update must include a name or board data")
            if current_revision >= 9_007_199_254_740_991:
                raise ValueError("Project revision limit reached")
            payload["revision"] = current_revision + 1
            payload["updated_at"] = utc_now()
            self._write(path, payload)
            return payload

    def delete(self, project_id: str, *, expected_revision: Any | None = None) -> None:
        path = self._path(project_id)
        with self._lock:
            try:
                payload = json.loads(path.read_text(encoding="utf-8"))
            except FileNotFoundError as exc:
                raise KeyError("Project not found") from exc
            except (OSError, json.JSONDecodeError) as exc:
                raise ValueError("Project file is damaged or unreadable") from exc
            self._metadata(payload)
            if payload.get("id") != str(uuid.UUID(project_id)):
                raise ValueError("Project file identity does not match its filename")
            current_revision = payload.get("revision", 1)
            if not _is_int(current_revision):
                raise ValueError("Project revision is invalid")
            if expected_revision is not None:
                if not _is_int(expected_revision):
                    raise ValueError("expected_revision must be a positive safe integer")
                if expected_revision != current_revision:
                    raise ProjectConflictError("Project was changed elsewhere. Refresh the catalog before deleting.")
            path.unlink()


def _write_new_file_without_overwrite(destination: Path, raw: bytes) -> bool:
    """Install bytes atomically where possible; never replace an existing path."""
    temporary_name: str | None = None
    try:
        with tempfile.NamedTemporaryFile("wb", dir=destination.parent, prefix=".migration-", delete=False) as handle:
            temporary_name = handle.name
            handle.write(raw)
            handle.flush()
            os.fsync(handle.fileno())
        try:
            os.chmod(temporary_name, 0o600)
        except OSError:
            pass
        try:
            # Hard-link creation is atomic and fails rather than replacing an
            # existing file (including a file created by another process).
            os.link(temporary_name, destination)
            return True
        except FileExistsError:
            return False
        except OSError:
            # Some filesystems disallow hard links. O_EXCL still guarantees
            # that an existing destination is never overwritten.
            try:
                descriptor = os.open(destination, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
            except FileExistsError:
                return False
            try:
                with os.fdopen(descriptor, "wb") as handle:
                    handle.write(raw)
                    handle.flush()
                    os.fsync(handle.fileno())
                return True
            except Exception:
                try:
                    destination.unlink(missing_ok=True)
                except OSError:
                    pass
                raise
    finally:
        if temporary_name and os.path.exists(temporary_name):
            os.unlink(temporary_name)


def legacy_project_directories(app_root: Path = APP_ROOT) -> list[Path]:
    """Known in-repository locations used by early/local development setups."""
    return [app_root / "projects", app_root / "data" / "projects", app_root / "data"]


def migrate_legacy_projects(destination: Path, sources: list[Path] | None = None) -> dict[str, int]:
    """Copy valid legacy project files into private storage without deleting or overwriting.

    Only UUID-named Math Board server-project JSON files are eligible. Standalone
    board exports (for example ``физика.json``), settings, and unrelated files are
    deliberately left where they are.
    """
    target = destination.expanduser().resolve()
    target.mkdir(parents=True, exist_ok=True)
    stats = {"copied": 0, "conflicts": 0, "invalid": 0, "errors": 0}
    seen_sources: set[Path] = set()

    for source_dir in (sources if sources is not None else legacy_project_directories()):
        try:
            if source_dir.is_symlink() or not source_dir.is_dir():
                continue
            source_root = source_dir.resolve()
            if source_root == target or source_root in seen_sources:
                continue
            seen_sources.add(source_root)
        except OSError:
            stats["errors"] += 1
            continue

        try:
            candidates = sorted(source_root.glob("*.json"))
        except OSError:
            stats["errors"] += 1
            continue

        for source in candidates:
            try:
                if source.is_symlink() or not source.is_file():
                    stats["invalid"] += 1
                    continue
                try:
                    project_id = str(uuid.UUID(source.stem))
                except (ValueError, AttributeError, TypeError):
                    # Do not treat arbitrary JSON exports as server projects.
                    continue
                if source.stem != project_id:
                    stats["invalid"] += 1
                    continue
                if source.stat().st_size > MAX_BODY_BYTES + 64_000:
                    stats["invalid"] += 1
                    continue
                raw = source.read_bytes()
                payload = json.loads(raw.decode("utf-8"))
                metadata = ProjectStore._metadata(payload)
                if metadata["id"] != project_id:
                    stats["invalid"] += 1
                    continue
                destination_file = target / f"{project_id}.json"
                if _write_new_file_without_overwrite(destination_file, raw):
                    stats["copied"] += 1
                else:
                    stats["conflicts"] += 1
            except (OSError, UnicodeDecodeError, json.JSONDecodeError, ValueError, TypeError, KeyError):
                stats["invalid"] += 1
            except Exception:
                stats["errors"] += 1

    return stats


class MathBoardHandler(SimpleHTTPRequestHandler):
    server_version = "MathBoard/1.0"

    def __init__(self, *args: Any, directory: str | None = None, **kwargs: Any):
        super().__init__(*args, directory=directory or str(APP_ROOT), **kwargs)

    @property
    def store(self) -> ProjectStore:
        return self.server.store  # type: ignore[attr-defined]

    @property
    def workspace_store(self) -> WorkspaceStore:
        return self.server.workspace_store  # type: ignore[attr-defined]

    @property
    def token(self) -> str:
        return self.server.auth_token  # type: ignore[attr-defined]

    @property
    def allowed_origins(self) -> set[str]:
        return self.server.allowed_origins  # type: ignore[attr-defined]

    def log_message(self, fmt: str, *args: Any) -> None:
        sys.stderr.write("[%s] %s\n" % (self.log_date_time_string(), fmt % args))

    def _origin_allowed(self, origin: str | None) -> bool:
        if not origin:
            return True
        if origin in self.allowed_origins:
            return True
        port = self.server.server_port
        loopback_origins = {f"http://127.0.0.1:{port}", f"http://localhost:{port}"}
        return origin in loopback_origins

    def _cors_headers(self) -> dict[str, str]:
        origin = self.headers.get("Origin")
        result: dict[str, str] = {}
        if origin and self._origin_allowed(origin):
            result["Access-Control-Allow-Origin"] = origin
            result["Vary"] = "Origin"
        return result

    def _send_json(self, status: int, payload: Any) -> None:
        raw = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(raw)))
        self.send_header("Cache-Control", "no-store")
        for key, value in self._cors_headers().items():
            self.send_header(key, value)
        self.end_headers()
        self.wfile.write(raw)

    def _error(self, status: int, message: str) -> None:
        self._send_json(status, {"error": message})

    def _authorized(self) -> bool:
        # A `file://` document has the opaque Origin `null`. Allowing that
        # origin through CORS without a secret would let arbitrary sandboxed
        # pages read or modify the local project catalog. Same-origin access
        # from the server-hosted UI remains frictionless on loopback.
        requires_token = self.server.require_token_for_all or self.headers.get("Origin") == "null"  # type: ignore[attr-defined]
        if not requires_token:
            return True
        supplied = self.headers.get("Authorization", "")
        expected = f"Bearer {self.token}"
        return bool(self.token) and secrets.compare_digest(supplied, expected)

    def _read_json(self) -> Any:
        length_header = self.headers.get("Content-Length")
        if not length_header:
            raise ValueError("Content-Length is required")
        try:
            length = int(length_header)
        except ValueError as exc:
            raise ValueError("Invalid Content-Length") from exc
        if length < 0 or length > MAX_BODY_BYTES:
            raise ValueError("Request body is too large")
        raw = self.rfile.read(length)
        try:
            return json.loads(raw.decode("utf-8"))
        except (UnicodeDecodeError, json.JSONDecodeError, RecursionError) as exc:
            raise ValueError("Request body must be valid UTF-8 JSON") from exc

    def do_OPTIONS(self) -> None:
        origin = self.headers.get("Origin")
        if not self._origin_allowed(origin):
            self._error(403, "Origin is not allowed")
            return
        self.send_response(204)
        self.send_header("Access-Control-Allow-Methods", "GET, POST, PUT, PATCH, DELETE, OPTIONS")
        self.send_header("Access-Control-Allow-Headers", "Authorization, Content-Type")
        self.send_header("Access-Control-Max-Age", "600")
        for key, value in self._cors_headers().items():
            self.send_header(key, value)
        self.end_headers()

    def _api(self, method: str) -> bool:
        path = unquote(urlsplit(self.path).path)
        if not path.startswith("/api/") and path != "/api":
            return False
        if not self._origin_allowed(self.headers.get("Origin")):
            self._error(403, "Origin is not allowed")
            return True
        if path == "/api/health" and method == "GET":
            needs_token = self.server.require_token_for_all or self.headers.get("Origin") == "null"  # type: ignore[attr-defined]
            self._send_json(200, {"name": "Math Board", "api_version": API_VERSION, "auth_required": bool(needs_token)})
            return True
        if not self._authorized():
            self._error(401, "Authorization required")
            return True
        if path == "/api/workspaces" and method == "GET":
            self._send_json(200, {"workspaces": self.workspace_store.list()})
            return True
        if path == "/api/workspaces" and method == "POST":
            try:
                payload = self._read_json()
                if not isinstance(payload, dict): raise ValueError("Request body must be an object")
                self._send_json(201, self.workspace_store.create(payload.get("name")))
            except ValueError as exc: self._error(400, str(exc))
            return True
        workspace_match = re.fullmatch(r"/api/workspaces/([0-9a-fA-F-]{36})(?:/(boards|links|export|import-projects)(?:/([0-9a-fA-F-]{36}))?)?", path)
        if workspace_match:
            workspace_id, resource, child_id = workspace_match.groups()
            try:
                if resource is None and method == "GET":
                    self._send_json(200, self.workspace_store.get(workspace_id))
                elif resource is None and method == "PATCH":
                    payload = self._read_json()
                    if not isinstance(payload, dict): raise ValueError("Request body must be an object")
                    self._send_json(200, self.workspace_store.update_manifest(workspace_id, payload))
                elif resource == "boards" and child_id is None and method == "GET":
                    self._send_json(200, {"boards": self.workspace_store.list_boards(workspace_id)})
                elif resource == "boards" and child_id is None and method == "POST":
                    payload = self._read_json()
                    if not isinstance(payload, dict): raise ValueError("Request body must be an object")
                    self._send_json(201, self.workspace_store.create_board(workspace_id, payload.get("name"), payload.get("data")))
                elif resource == "boards" and child_id is not None and method == "GET":
                    self._send_json(200, self.workspace_store.get_board(workspace_id, child_id))
                elif resource == "boards" and child_id is not None and method == "PUT":
                    payload = self._read_json()
                    if not isinstance(payload, dict): raise ValueError("Request body must be an object")
                    self._send_json(200, self.workspace_store.update_board(workspace_id, child_id, payload))
                elif resource == "boards" and child_id is not None and method == "PATCH":
                    payload = self._read_json()
                    if not isinstance(payload, dict): raise ValueError("Request body must be an object")
                    if set(payload) - {"name", "expected_revision"}:
                        raise ValueError("Only the board name can be changed with PATCH")
                    self._send_json(200, self.workspace_store.update_board(workspace_id, child_id, payload))
                elif resource == "boards" and child_id is not None and method == "DELETE":
                    self._send_json(200, self.workspace_store.delete_board(workspace_id, child_id))
                elif resource == "links" and method == "GET":
                    self._send_json(200, self.workspace_store.get_links(workspace_id))
                elif resource == "links" and method == "PUT":
                    self._send_json(200, self.workspace_store.set_links(workspace_id, self._read_json()))
                elif resource == "export" and method == "GET":
                    self._send_json(200, self.workspace_store.export_workspace(workspace_id))
                elif resource == "import-projects" and child_id is not None and method == "POST":
                    imported = self.workspace_store.import_project(workspace_id, self.store, child_id)
                    self._send_json(201, imported)
                else:
                    self._error(405, "Method not allowed")
            except KeyError as exc: self._error(404, str(exc) or "Workspace resource not found")
            except ProjectConflictError as exc: self._error(409, str(exc))
            except ValueError as exc: self._error(400, str(exc))
            return True

        if path == "/api/projects" and method == "GET":
            self._send_json(200, {"projects": self.store.list()})
            return True
        if path == "/api/projects" and method == "POST":
            try:
                payload = self._read_json()
                if not isinstance(payload, dict):
                    raise ValueError("Request body must be an object")
                project = self.store.create(payload.get("name"), payload.get("data"))
                self._send_json(201, project)
            except ValueError as exc:
                self._error(400, str(exc))
            return True

        match = re.fullmatch(r"/api/projects/([0-9a-fA-F-]{36})", path)
        if not match:
            self._error(404, "API endpoint not found")
            return True
        project_id = match.group(1)
        try:
            if method == "GET":
                self._send_json(200, self.store.get(project_id))
            elif method in {"PUT", "PATCH"}:
                payload = self._read_json()
                if not isinstance(payload, dict):
                    raise ValueError("Request body must be an object")
                if not _is_int(payload.get("expected_revision")):
                    raise ValueError("expected_revision is required and must be a positive safe integer")
                if method == "PUT" and ("name" not in payload or "data" not in payload):
                    raise ValueError("PUT requires both name and data")
                if method == "PATCH" and "name" not in payload:
                    raise ValueError("PATCH requires name")
                project = self.store.update(
                    project_id,
                    name=payload.get("name"),
                    data=payload.get("data"),
                    expected_revision=payload.get("expected_revision"),
                )
                self._send_json(200, project)
            elif method == "DELETE":
                payload = self._read_json()
                if not isinstance(payload, dict) or not _is_int(payload.get("expected_revision")):
                    raise ValueError("DELETE requires expected_revision as a positive safe integer")
                self.store.delete(project_id, expected_revision=payload["expected_revision"])
                self._send_json(200, {"deleted": True, "id": project_id})
            else:
                self._error(405, "Method not allowed")
        except KeyError:
            self._error(404, "Project not found")
        except ProjectConflictError as exc:
            self._error(409, str(exc))
        except ValueError as exc:
            self._error(400, str(exc))
        return True

    def do_GET(self) -> None:
        if self._api("GET"):
            return
        path = unquote(urlsplit(self.path).path)
        # Expose only the application entry point; never serve the repository tree.
        if path not in {"/", "", "/index.html"}:
            self.send_error(404, "Not found")
            return
        self.path = "/index.html"
        super().do_GET()

    def do_HEAD(self) -> None:
        # SimpleHTTPRequestHandler implements HEAD independently of do_GET;
        # keep the same allow-list so source and data files cannot be fetched.
        path = unquote(urlsplit(self.path).path)
        if path not in {"/", "", "/index.html"}:
            self.send_error(404, "Not found")
            return
        self.path = "/index.html"
        super().do_HEAD()

    def do_POST(self) -> None:
        if not self._api("POST"):
            self._error(404, "Endpoint not found")

    def do_PUT(self) -> None:
        if not self._api("PUT"):
            self._error(404, "Endpoint not found")

    def do_PATCH(self) -> None:
        if not self._api("PATCH"):
            self._error(404, "Endpoint not found")

    def do_DELETE(self) -> None:
        if not self._api("DELETE"):
            self._error(404, "Endpoint not found")


class MathBoardServer(ThreadingHTTPServer):
    daemon_threads = True
    allow_reuse_address = True

    def __init__(
        self,
        address: tuple[str, int],
        store: ProjectStore,
        auth_token: str,
        allowed_origins: set[str],
        *,
        workspace_store: WorkspaceStore | None = None,
        require_token_for_all: bool | None = None,
    ):
        super().__init__(address, MathBoardHandler)
        self.store = store
        self.workspace_store = workspace_store or WorkspaceStore(store.directory.parent / "workspaces")
        self.auth_token = auth_token
        self.allowed_origins = allowed_origins
        self.require_token_for_all = bool(auth_token) if require_token_for_all is None else require_token_for_all


def is_loopback(host: str) -> bool:
    return host.lower() in {"127.0.0.1", "::1", "localhost"}


def main() -> int:
    parser = argparse.ArgumentParser(description="Run the Math Board project server")
    parser.add_argument("--host", default=os.environ.get("MATH_BOARD_HOST", "127.0.0.1"), help="Bind address (default: 127.0.0.1)")
    parser.add_argument("--port", type=int, default=int(os.environ.get("MATH_BOARD_PORT", "8766")), help="HTTP port (default: 8766)")
    parser.add_argument("--data-dir", type=Path, default=Path(os.environ.get("MATH_BOARD_DATA_DIR", default_data_dir())), help="Directory for project JSON files")
    args = parser.parse_args()

    if not 1 <= args.port <= 65535:
        parser.error("--port must be between 1 and 65535")
    token = os.environ.get("MATH_BOARD_TOKEN", "").strip()
    external_binding = not is_loopback(args.host)
    if external_binding and len(token) < 24:
        parser.error("External binding requires MATH_BOARD_TOKEN with at least 24 characters")

    # The file:// app has Origin: null, which is not a trustworthy CORS origin
    # by itself (sandboxed pages also use it). Generate a one-run pairing token
    # for file:// access; the app served by this server is same-origin and does
    # not need the token on loopback. External binding requires it everywhere.
    if not token:
        token = secrets.token_urlsafe(32)
    origins_text = os.environ.get("MATH_BOARD_ALLOWED_ORIGINS", "null")
    allowed_origins = {origin.strip() for origin in origins_text.split(",") if origin.strip()}
    default_dir = default_data_dir().expanduser().resolve()
    configured_dir = args.data_dir.expanduser().resolve()
    if configured_dir == default_dir:
        # The projects subfolder path is intentionally unchanged from earlier
        # releases. Workspace data is a separate sibling tree, never part of the repository.
        ensure_storage_layout(default_storage_root())
        migration = migrate_legacy_projects(configured_dir)
        if any(migration.values()):
            print(
                "Legacy project import: "
                f"copied={migration['copied']}, conflicts={migration['conflicts']}, "
                f"invalid={migration['invalid']}, errors={migration['errors']}"
            )
    store = ProjectStore(configured_dir)
    # Workspace content always uses the private per-user root, even when the
    # legacy --data-dir override points somewhere else.
    workspace_store = WorkspaceStore(default_storage_root() / "workspaces")
    server = MathBoardServer(
        (args.host, args.port), store, token, allowed_origins,
        workspace_store=workspace_store, require_token_for_all=external_binding,
    )
    print(f"Math Board server: http://{args.host}:{args.port}/")
    print(f"Legacy project storage: {store.directory}")
    print(f"Workspace storage: {workspace_store.directory}")
    if not external_binding:
        print(f"File:// pairing token (enter it in the app when prompted): {token}")
    else:
        print("External access is protected by MATH_BOARD_TOKEN.")
    print("Press Ctrl+C to stop.")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\nStopping Math Board server…")
    finally:
        server.server_close()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
