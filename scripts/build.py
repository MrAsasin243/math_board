#!/usr/bin/env python3
"""Build and validate the standalone Math Board HTML application."""
from __future__ import annotations

import argparse
import os
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
APP_MODULES = (
    "00-runtime.js",
    "10-data-model.js",
    "20-board-view.js",
    "30-graph-geometry.js",
    "40-graph-interactions.js",
    "50-editors.js",
    "60-templates-export.js",
    "70-events.js",
)
ASSETS = (
    ("<!-- MATH_BOARD_APP_CSS_START -->", "<!-- MATH_BOARD_APP_CSS_END -->", "src/styles/app.css", "style", ""),
    ("<!-- MATH_BOARD_KATEX_CSS_START -->", "<!-- MATH_BOARD_KATEX_CSS_END -->", "src/styles/katex.css", "style", ' id="katex-offline-style"'),
    ("<!-- MATH_BOARD_KATEX_JS_START -->", "<!-- MATH_BOARD_KATEX_JS_END -->", "src/vendor/katex.js", "script", ' id="katex-offline-engine"'),
)
GEOMETRY_START = "<!-- MATH_BOARD_GEOMETRY_CORE_START -->"
GEOMETRY_END = "<!-- MATH_BOARD_GEOMETRY_CORE_END -->"
DATA_MODEL_START = "<!-- MATH_BOARD_DATA_MODEL_START -->"
DATA_MODEL_END = "<!-- MATH_BOARD_DATA_MODEL_END -->"
APP_START = "<!-- MATH_BOARD_APP_JS_START -->"
APP_END = "<!-- MATH_BOARD_APP_JS_END -->"
MANAGER_START = "<!-- MATH_BOARD_PROJECT_MANAGER_START -->"
MANAGER_END = "<!-- MATH_BOARD_PROJECT_MANAGER_END -->"


def replace_marked_region(html: str, start: str, end: str, replacement: str) -> str:
    if html.count(start) != 1 or html.count(end) != 1:
        raise RuntimeError(f"Expected exactly one pair of markers: {start} / {end}")
    start_at = html.index(start)
    end_at = html.index(end)
    if end_at < start_at:
        raise RuntimeError(f"Markers are out of order: {start} / {end}")
    end_after = end_at + len(end)
    return html[:start_at] + start + "\n" + replacement + "\n" + end + html[end_after:]


def ensure_marked_region(html: str, start: str, end: str, before: str, label: str) -> str:
    has_start = start in html
    has_end = end in html
    if has_start != has_end:
        raise RuntimeError(f"Incomplete {label} marker pair.")
    if has_start:
        if html.count(start) != 1 or html.count(end) != 1 or html.index(end) < html.index(start):
            raise RuntimeError(f"Ambiguous or out-of-order {label} markers.")
        return html
    if html.count(before) != 1:
        raise RuntimeError(f"Cannot insert {label}: application JavaScript marker is missing or ambiguous.")
    return html.replace(before, start + "\n" + end + "\n" + before, 1)


def render_asset(tag: str, attrs: str, content: str) -> str:
    return f"<{tag}{attrs}>\n{content.rstrip()}\n</{tag}>"


def load_app_source(root: Path) -> str:
    modules_dir = root / "src" / "modules"
    module_paths = [modules_dir / name for name in APP_MODULES]
    missing = [path.name for path in module_paths if not path.is_file()]
    if missing:
        raise SystemExit("Incomplete application source. Missing modules: " + ", ".join(missing))

    source = "".join(path.read_text(encoding="utf-8") for path in module_paths)
    if not source.lstrip().startswith("(() => {") or not source.rstrip().endswith("})();"):
        raise SystemExit("Invalid application wrapper in src/modules/. Refusing to build.")
    if "window.MathBoard = Object.freeze({" not in source:
        raise SystemExit("Application bridge not found in src/modules/. Refusing to build.")
    return source


def render_html(root: Path = ROOT) -> str:
    root = Path(root).resolve()
    index = root / "index.html"
    if not index.is_file():
        raise SystemExit("index.html not found.")
    html = index.read_text(encoding="utf-8")

    for start, end, relative_path, tag, attrs in ASSETS:
        source_path = root / relative_path
        if not source_path.is_file():
            raise SystemExit(f"Missing editable source: {relative_path}.")
        source = source_path.read_text(encoding="utf-8").rstrip()
        html = replace_marked_region(html, start, end, render_asset(tag, attrs, source))

    geometry_source = root / "src" / "graph" / "geometry-core.js"
    if not geometry_source.is_file():
        raise SystemExit("Missing required source: src/graph/geometry-core.js.")
    html = ensure_marked_region(html, GEOMETRY_START, GEOMETRY_END, APP_START, "geometry core")
    geometry = geometry_source.read_text(encoding="utf-8").rstrip()
    html = replace_marked_region(
        html, GEOMETRY_START, GEOMETRY_END,
        render_asset("script", ' id="math-board-geometry-core"', geometry),
    )

    model_source = root / "src" / "data" / "board-model.js"
    if not model_source.is_file():
        raise SystemExit("Missing required source: src/data/board-model.js.")
    html = ensure_marked_region(html, DATA_MODEL_START, DATA_MODEL_END, APP_START, "data model")
    model = model_source.read_text(encoding="utf-8").rstrip()
    html = replace_marked_region(
        html, DATA_MODEL_START, DATA_MODEL_END,
        render_asset("script", ' id="math-board-data-model"', model),
    )

    app_source = load_app_source(root)
    html = replace_marked_region(html, APP_START, APP_END, render_asset("script", "", app_source))

    manager_source = root / "src" / "project-manager.js"
    workspace_source = root / "src" / "workspace-manager.js"
    if not manager_source.is_file():
        raise SystemExit("Missing required source: src/project-manager.js.")
    if not workspace_source.is_file():
        raise SystemExit("Missing required source: src/workspace-manager.js.")
    manager = manager_source.read_text(encoding="utf-8").rstrip()
    workspace_manager = workspace_source.read_text(encoding="utf-8").rstrip()
    manager_bundle = "\n".join((
        render_asset("script", ' id="math-board-project-manager"', manager),
        render_asset("script", ' id="math-board-workspace-manager"', workspace_manager),
    ))
    html = replace_marked_region(html, MANAGER_START, MANAGER_END, manager_bundle)
    return html


def _atomic_write(path: Path, content: str) -> None:
    temp_name: str | None = None
    try:
        with tempfile.NamedTemporaryFile(
            "w", encoding="utf-8", newline="\n", dir=path.parent,
            prefix=f".{path.name}.", suffix=".tmp", delete=False,
        ) as handle:
            temp_name = handle.name
            handle.write(content)
            handle.flush()
            os.fsync(handle.fileno())
        os.replace(temp_name, path)
        temp_name = None
    finally:
        if temp_name and os.path.exists(temp_name):
            os.unlink(temp_name)


def build(root: Path = ROOT, *, check: bool = False) -> bool:
    root = Path(root).resolve()
    index = root / "index.html"
    rendered = render_html(root)
    if check:
        current = index.read_text(encoding="utf-8")
        if current != rendered:
            raise SystemExit("index.html is stale. Run: python scripts/build.py")
        print("Standalone index.html is up to date.")
        return False
    _atomic_write(index, rendered)
    print("Built standalone index.html from editable sources (offline assets embedded).")
    return True


def main() -> int:
    parser = argparse.ArgumentParser(description="Build the standalone Math Board HTML application")
    parser.add_argument("--check", action="store_true", help="verify index.html matches sources without writing files")
    args = parser.parse_args()
    build(ROOT, check=args.check)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
