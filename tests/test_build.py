from __future__ import annotations

import tempfile
import unittest
from pathlib import Path

from scripts.build import APP_MODULES, build, load_app_source


FIXTURE_HTML = '''<!doctype html>
<html><head>
<!-- MATH_BOARD_APP_CSS_START --><style></style><!-- MATH_BOARD_APP_CSS_END -->
<!-- MATH_BOARD_KATEX_CSS_START --><style id="katex-offline-style"></style><!-- MATH_BOARD_KATEX_CSS_END -->
</head><body>
<!-- MATH_BOARD_KATEX_JS_START --><script id="katex-offline-engine"></script><!-- MATH_BOARD_KATEX_JS_END -->
<!-- MATH_BOARD_GEOMETRY_CORE_START --><script id="math-board-geometry-core"></script><!-- MATH_BOARD_GEOMETRY_CORE_END -->
<!-- MATH_BOARD_APP_JS_START --><script></script><!-- MATH_BOARD_APP_JS_END -->
<!-- MATH_BOARD_PROJECT_MANAGER_START --><script id="math-board-project-manager"></script><!-- MATH_BOARD_PROJECT_MANAGER_END -->
</body></html>
'''


class BuildTests(unittest.TestCase):
    def setUp(self) -> None:
        self.temp = tempfile.TemporaryDirectory()
        self.root = Path(self.temp.name)
        (self.root / "index.html").write_text(FIXTURE_HTML, encoding="utf-8")
        (self.root / "src" / "styles").mkdir(parents=True)
        (self.root / "src" / "vendor").mkdir(parents=True)
        (self.root / "src" / "graph").mkdir(parents=True)
        (self.root / "src" / "data").mkdir(parents=True)
        (self.root / "src" / "modules").mkdir(parents=True)
        (self.root / "src" / "styles" / "app.css").write_text("body { color: white; }", encoding="utf-8")
        (self.root / "src" / "styles" / "katex.css").write_text("@font-face { font-family: KaTeX; }", encoding="utf-8")
        (self.root / "src" / "vendor" / "katex.js").write_text("window.katex = {};", encoding="utf-8")
        (self.root / "src" / "graph" / "geometry-core.js").write_text("window.MathBoardGeometry = {};", encoding="utf-8")
        (self.root / "src" / "data" / "board-model.js").write_text("window.MathBoardDataModel = {};", encoding="utf-8")
        (self.root / "src" / "project-manager.js").write_text("window.projectManager = true;", encoding="utf-8")
        (self.root / "src" / "workspace-manager.js").write_text("window.workspaceManager = true;", encoding="utf-8")
        for index, name in enumerate(APP_MODULES):
            if index == 0:
                source = "(() => {\n// first module\n"
            elif index == len(APP_MODULES) - 1:
                source = "window.MathBoard = Object.freeze({});\n})();\n"
            else:
                source = f"// module {index}\n"
            (self.root / "src" / "modules" / name).write_text(source, encoding="utf-8")

    def tearDown(self) -> None:
        self.temp.cleanup()

    def test_build_embeds_all_sources_in_dependency_order(self) -> None:
        build(self.root)
        html = (self.root / "index.html").read_text(encoding="utf-8")
        self.assertIn("body { color: white; }", html)
        self.assertIn("@font-face { font-family: KaTeX; }", html)
        self.assertIn("window.katex = {};", html)
        self.assertIn("window.MathBoardGeometry = {};", html)
        self.assertIn("window.MathBoardDataModel = {};", html)
        self.assertIn("window.MathBoard = Object.freeze({});", html)
        self.assertIn("window.projectManager = true;", html)
        self.assertIn("window.workspaceManager = true;", html)
        self.assertLess(html.index("window.katex = {}"), html.index("window.MathBoardGeometry"))
        self.assertLess(html.index("window.MathBoardGeometry"), html.index("window.MathBoardDataModel"))
        self.assertLess(html.index("window.MathBoardDataModel"), html.index("// first module"))
        self.assertLess(html.index("// module 6"), html.index("window.MathBoard = Object.freeze"))

    def test_load_app_source_requires_complete_module_set(self) -> None:
        source = load_app_source(self.root)
        self.assertTrue(source.startswith("(() => {"))
        self.assertTrue(source.rstrip().endswith("})();"))
        self.assertIn("// module 3", source)

    def test_partial_module_set_is_rejected(self) -> None:
        (self.root / "src" / "modules" / APP_MODULES[-1]).unlink()
        with self.assertRaisesRegex(SystemExit, "Incomplete application source"):
            load_app_source(self.root)

    def test_missing_source_aborts_without_modifying_index(self) -> None:
        (self.root / "src" / "styles" / "katex.css").unlink()
        before = (self.root / "index.html").read_text(encoding="utf-8")
        with self.assertRaises(SystemExit):
            build(self.root)
        self.assertEqual((self.root / "index.html").read_text(encoding="utf-8"), before)

    def test_missing_geometry_core_aborts_without_modifying_index(self) -> None:
        (self.root / "src" / "graph" / "geometry-core.js").unlink()
        before = (self.root / "index.html").read_text(encoding="utf-8")
        with self.assertRaisesRegex(SystemExit, "geometry-core.js"):
            build(self.root)
        self.assertEqual((self.root / "index.html").read_text(encoding="utf-8"), before)

    def test_missing_data_model_aborts_without_modifying_index(self) -> None:
        (self.root / "src" / "data" / "board-model.js").unlink()
        before = (self.root / "index.html").read_text(encoding="utf-8")
        with self.assertRaisesRegex(SystemExit, "board-model.js"):
            build(self.root)
        self.assertEqual((self.root / "index.html").read_text(encoding="utf-8"), before)

    def test_check_mode_accepts_fresh_bundle(self) -> None:
        build(self.root)
        self.assertFalse(build(self.root, check=True))

    def test_check_mode_detects_stale_bundle_without_writing(self) -> None:
        before = (self.root / "index.html").read_text(encoding="utf-8")
        with self.assertRaisesRegex(SystemExit, "index.html is stale"):
            build(self.root, check=True)
        self.assertEqual((self.root / "index.html").read_text(encoding="utf-8"), before)


if __name__ == "__main__":
    unittest.main()
