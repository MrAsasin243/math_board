from __future__ import annotations

import json
import shutil
import subprocess
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
MODEL = ROOT / "src" / "data" / "board-model.js"


@unittest.skipUnless(shutil.which("node"), "Node.js is required to exercise the JavaScript data model")
class BoardModelTests(unittest.TestCase):
    def run_js(self, expression: str):
        config = """{
          kindInfo: { concept: {}, dataset: {}, note: {} },
          relations: [['related', 'связано с'], ['equivalent', 'равносильно'], ['depends', 'зависит от'], ['supports', 'подтверждает']],
          relationLabel: key => ({ related: 'связано с', equivalent: 'равносильно', depends: 'зависит от', supports: 'подтверждает' }[key] || 'связано с'),
          clamp: (value, min, max) => Math.max(min, Math.min(max, value))
        }"""
        script = (
            f"const api = require({json.dumps(str(MODEL))});\n"
            f"const model = api.createBoardModel({config});\n"
            f"const value = {expression};\n"
            "process.stdout.write(JSON.stringify(value));"
        )
        result = subprocess.run(
            [shutil.which("node"), "-e", script],
            capture_output=True,
            text=True,
            encoding="utf-8",
        )
        self.assertEqual(result.returncode, 0, result.stderr or result.stdout)
        return json.loads(result.stdout)

    def test_normalizes_current_version_three_board(self):
        board = self.run_js("model.normalizeBoard({version:3,nodes:[{id:2,x:12,y:24,title:' B ',kind:'concept',content:'x',tags:['a'],status:'active'}],edges:[],nextId:1,nextEdgeId:1,view:{panX:4,panY:5,zoom:9}})")
        self.assertEqual(board["nodes"][0]["title"], "B")
        self.assertEqual(board["nodes"][0]["id"], 2)
        self.assertEqual(board["nextId"], 3)
        self.assertEqual(board["nextEdgeId"], 1)
        self.assertEqual(board["view"], {"panX": 4, "panY": 5, "zoom": 2.5})

    def test_converts_legacy_math_parts(self):
        node = self.run_js("model.normalizeNode({id:1,parts:['frac{alpha}{beta}']})")
        self.assertIn(r"\frac{\alpha}{\beta}", node["content"])
        self.assertTrue(node["content"].startswith(r"\["))

    def test_maps_legacy_iff_relation_to_equivalent(self):
        edge = self.run_js("model.normalizeEdge({id:1,from:1,to:2,type:'iff'})")
        self.assertEqual(edge["relation"], "equivalent")
        self.assertEqual(edge["label"], "равносильно")

    def test_clamps_anchor_offsets_and_dimensions(self):
        edge = self.run_js("model.normalizeEdge({id:1,from:1,to:2,fromAnchor:{side:'right',offset:5},toAnchor:{side:'bad',offset:0}})")
        self.assertEqual(edge["fromAnchor"], {"side": "right", "offset": 0.92})
        self.assertIsNone(edge["toAnchor"])
        node = self.run_js("model.normalizeNode({id:1,width:900,height:10})")
        self.assertEqual(node["width"], 820)
        self.assertEqual(node["height"], 132)

    def test_rejects_duplicate_node_ids(self):
        self.assertTrue(self.run_js("(() => { try { model.normalizeBoard({nodes:[{id:1},{id:1}],edges:[]}); return false; } catch (_) { return true; } })()"))

    def test_rejects_duplicate_edge_ids(self):
        self.assertTrue(self.run_js("(() => { try { model.normalizeBoard({nodes:[{id:1},{id:2}],edges:[{id:1,from:1,to:2},{id:1,from:2,to:1}]}); return false; } catch (_) { return true; } })()"))

    def test_rejects_missing_edge_endpoint(self):
        self.assertTrue(self.run_js("(() => { try { model.normalizeBoard({nodes:[{id:1}],edges:[{id:1,from:1,to:2}]}); return false; } catch (_) { return true; } })()"))

    def test_rejects_non_finite_and_extreme_coordinates(self):
        self.assertTrue(self.run_js("(() => { try { model.normalizeNode({id:1,x:Infinity}); return false; } catch (_) { return true; } })()"))
        self.assertTrue(self.run_js("(() => { try { model.normalizeNode({id:1,y:10000001}); return false; } catch (_) { return true; } })()"))

    def test_rejects_alias_conflicts(self):
        self.assertTrue(self.run_js("(() => { try { model.normalizeBoard({nodes:[{id:1,aliases:[2]},{id:2}],edges:[]}); return false; } catch (_) { return true; } })()"))

    def test_rejects_invalid_view_state(self):
        self.assertTrue(self.run_js("(() => { try { model.normalizeBoard({nodes:[],edges:[],view:{zoom:NaN}}); return false; } catch (_) { return true; } })()"))

    def test_rejects_exhausted_node_id_range(self):
        self.assertTrue(self.run_js("(() => { try { model.normalizeBoard({nodes:[{id:Number.MAX_SAFE_INTEGER}],edges:[]}); return false; } catch (_) { return true; } })()"))

    def test_rejects_exhausted_edge_id_range(self):
        self.assertTrue(self.run_js("(() => { try { model.normalizeBoard({nodes:[{id:1},{id:2}],edges:[{id:Number.MAX_SAFE_INTEGER,from:1,to:2}]}); return false; } catch (_) { return true; } })()"))

    def test_rejects_unsafe_ids(self):
        self.assertTrue(self.run_js("(() => { try { model.normalizeNode({id:Number.MAX_SAFE_INTEGER+1}); return false; } catch (_) { return true; } })()"))


if __name__ == "__main__":
    unittest.main()
