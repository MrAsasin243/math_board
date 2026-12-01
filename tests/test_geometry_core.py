from __future__ import annotations

import json
import shutil
import subprocess
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
CORE = ROOT / "src" / "graph" / "geometry-core.js"


@unittest.skipUnless(shutil.which("node"), "Node.js is required to exercise JavaScript geometry primitives")
class GeometryCoreTests(unittest.TestCase):
    def run_js(self, expression: str):
        script = f"const g = require({json.dumps(str(CORE))});\nconst value = {expression};\nprocess.stdout.write(JSON.stringify(value));"
        result = subprocess.run([shutil.which("node"), "-e", script], capture_output=True, text=True)
        self.assertEqual(result.returncode, 0, result.stderr or result.stdout)
        return json.loads(result.stdout)

    def test_clamp(self):
        self.assertEqual(self.run_js("g.clamp(12, 0, 10)"), 10)
        self.assertEqual(self.run_js("g.clamp(-2, 0, 10)"), 0)
        self.assertEqual(self.run_js("g.clamp(4, 0, 10)"), 4)

    def test_point_in_rect_and_padding(self):
        self.assertTrue(self.run_js("g.pointInRect({x: 5, y: 5}, {x: 0, y: 0, w: 10, h: 10})"))
        self.assertFalse(self.run_js("g.pointInRect({x: -1, y: 5}, {x: 0, y: 0, w: 10, h: 10})"))
        self.assertTrue(self.run_js("g.pointInRect({x: -1, y: 5}, {x: 0, y: 0, w: 10, h: 10}, 2)"))

    def test_point_on_cubic_bezier_endpoints(self):
        self.assertEqual(
            self.run_js("g.bezierPoint({x:0,y:0},{x:1,y:0},{x:2,y:0},{x:3,y:0},0)"),
            {"x": 0, "y": 0},
        )
        self.assertEqual(
            self.run_js("g.bezierPoint({x:0,y:0},{x:1,y:0},{x:2,y:0},{x:3,y:0},1)"),
            {"x": 3, "y": 0},
        )

    def test_bezier_length_of_straight_line(self):
        self.assertAlmostEqual(
            self.run_js("g.bezierLength({x:0,y:0},{x:1,y:0},{x:2,y:0},{x:3,y:0})"),
            3,
            places=8,
        )

    def test_segment_crossing_and_non_crossing_rect(self):
        self.assertTrue(
            self.run_js("g.segmentCrossesRect({x:0,y:5},{x:20,y:5},{x:5,y:0,w:10,h:10})")
        )
        self.assertFalse(
            self.run_js("g.segmentCrossesRect({x:0,y:20},{x:20,y:20},{x:5,y:0,w:10,h:10})")
        )

    def test_rounded_polyline_produces_quadratic_corner(self):
        path = self.run_js("g.roundedPolyline([{x:0,y:0},{x:10,y:0},{x:10,y:10}], 2)")
        self.assertIn(" Q 10 0 ", path)
        self.assertTrue(path.startswith("M 0 0"))
        self.assertTrue(path.endswith("L 10 10"))

    def test_polyline_midpoint_uses_arc_length(self):
        self.assertEqual(
            self.run_js("g.polylineMidpoint([{x:0,y:0},{x:10,y:0},{x:10,y:10}])"),
            {"x": 10, "y": 0},
        )

    def test_zero_length_polyline_is_stable(self):
        self.assertEqual(
            self.run_js("g.polylineMidpoint([{x:3,y:4},{x:3,y:4}])"),
            {"x": 3, "y": 4},
        )

    def test_invalid_geometry_is_rejected(self):
        script = (
            f"const g = require({json.dumps(str(CORE))});"
            "let rejected=false; try { g.pointInRect({x:NaN,y:0},{x:0,y:0,w:2,h:2}); }"
            "catch (error) { rejected=true; } process.stdout.write(String(rejected));"
        )
        result = subprocess.run([shutil.which("node"), "-e", script], capture_output=True, text=True)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(result.stdout, "true")


if __name__ == "__main__":
    unittest.main()
