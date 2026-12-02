#!/usr/bin/env python3
"""Check the bundled client scripts with Node.js when available."""
from __future__ import annotations

import shutil
import subprocess
import tempfile
from pathlib import Path

from build import load_app_source

ROOT = Path(__file__).resolve().parents[1]


def main() -> int:
    node = shutil.which("node")
    if not node:
        print("Node.js not found; skipped JavaScript syntax checks.")
        return 0

    sources = [
        ("Math Board application bundle", load_app_source(ROOT)),
        ("Project manager", (ROOT / "src" / "project-manager.js").read_text(encoding="utf-8")),
        ("Workspace manager", (ROOT / "src" / "workspace-manager.js").read_text(encoding="utf-8")),
        ("Graph geometry core", (ROOT / "src" / "graph" / "geometry-core.js").read_text(encoding="utf-8")),
        ("Board data model", (ROOT / "src" / "data" / "board-model.js").read_text(encoding="utf-8")),
    ]
    with tempfile.TemporaryDirectory(prefix="math-board-check-") as temp:
        for index, (label, source) in enumerate(sources):
            path = Path(temp) / f"client-{index}.js"
            path.write_text(source, encoding="utf-8", newline="\n")
            result = subprocess.run([node, "--check", str(path)], capture_output=True, text=True)
            if result.returncode:
                print(f"{label}: FAILED")
                print(result.stderr or result.stdout)
                return result.returncode
            print(f"{label}: OK")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
