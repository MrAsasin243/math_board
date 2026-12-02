from __future__ import annotations

import json
import tempfile
import threading
import unittest
import urllib.error
import urllib.request
from pathlib import Path

from server import (
    MathBoardServer, ProjectConflictError, ProjectStore, default_data_dir,
    default_storage_root, ensure_storage_layout, migrate_legacy_projects, validate_board,
)


def sample_board() -> dict:
    return {
        "version": 3,
        "nodes": [
            {
                "id": 1,
                "x": 120,
                "y": 240,
                "title": "Основное понятие",
                "kind": "concept",
                "content": "Описание $x^2$",
                "tags": ["test"],
                "status": "draft",
                "url": "",
                "aliases": [],
            }
        ],
        "edges": [],
        "nextId": 2,
        "nextEdgeId": 1,
        "view": {"panX": 0, "panY": 0, "zoom": 1},
    }


class AuthApiTests(unittest.TestCase):
    def setUp(self) -> None:
        self.temp = tempfile.TemporaryDirectory()
        self.token = "test-token-with-more-than-24-characters"
        self.server = MathBoardServer(("127.0.0.1", 0), ProjectStore(Path(self.temp.name)), self.token, {"null"})
        self.thread = threading.Thread(target=self.server.serve_forever, daemon=True)
        self.thread.start()
        self.base = f"http://127.0.0.1:{self.server.server_port}"

    def tearDown(self) -> None:
        self.server.shutdown()
        self.server.server_close()
        self.thread.join(timeout=2)
        self.temp.cleanup()

    def test_api_requires_token_but_health_is_public(self) -> None:
        with urllib.request.urlopen(self.base + "/api/health", timeout=3) as response:
            health = json.loads(response.read().decode("utf-8"))
        self.assertTrue(health["auth_required"])
        request = urllib.request.Request(self.base + "/api/projects")
        with self.assertRaises(urllib.error.HTTPError) as caught:
            urllib.request.urlopen(request, timeout=3)
        self.assertEqual(caught.exception.code, 401)
        request.add_header("Authorization", f"Bearer {self.token}")
        with urllib.request.urlopen(request, timeout=3) as response:
            projects = json.loads(response.read().decode("utf-8"))
        self.assertEqual(projects["projects"], [])


class FileOriginAuthTests(unittest.TestCase):
    def setUp(self) -> None:
        self.temp = tempfile.TemporaryDirectory()
        self.token = "file-pairing-token-for-tests"
        self.server = MathBoardServer(
            ("127.0.0.1", 0), ProjectStore(Path(self.temp.name)), self.token, {"null"},
            require_token_for_all=False,
        )
        self.thread = threading.Thread(target=self.server.serve_forever, daemon=True)
        self.thread.start()
        self.base = f"http://127.0.0.1:{self.server.server_port}"

    def tearDown(self) -> None:
        self.server.shutdown()
        self.server.server_close()
        self.thread.join(timeout=2)
        self.temp.cleanup()

    def test_file_origin_authorization_preflight_is_allowed(self) -> None:
        request = urllib.request.Request(
            self.base + "/api/projects",
            method="OPTIONS",
            headers={
                "Origin": "null",
                "Access-Control-Request-Method": "GET",
                "Access-Control-Request-Headers": "authorization",
            },
        )
        with urllib.request.urlopen(request, timeout=3) as response:
            self.assertEqual(response.status, 204)
            self.assertEqual(response.headers.get("Access-Control-Allow-Origin"), "null")
            self.assertIn("Authorization", response.headers.get("Access-Control-Allow-Headers", ""))

    def test_file_origin_requires_pairing_token(self) -> None:
        health = urllib.request.Request(self.base + "/api/health", headers={"Origin": "null"})
        with urllib.request.urlopen(health, timeout=3) as response:
            self.assertTrue(json.loads(response.read().decode("utf-8"))["auth_required"])

        unpaired = urllib.request.Request(self.base + "/api/projects", headers={"Origin": "null"})
        with self.assertRaises(urllib.error.HTTPError) as caught:
            urllib.request.urlopen(unpaired, timeout=3)
        self.assertEqual(caught.exception.code, 401)

        paired = urllib.request.Request(
            self.base + "/api/projects",
            headers={"Origin": "null", "Authorization": f"Bearer {self.token}"},
        )
        with urllib.request.urlopen(paired, timeout=3) as response:
            self.assertEqual(json.loads(response.read().decode("utf-8"))["projects"], [])

    def test_loopback_same_origin_does_not_need_pairing_token(self) -> None:
        request = urllib.request.Request(self.base + "/api/projects", headers={"Origin": self.base})
        with urllib.request.urlopen(request, timeout=3) as response:
            self.assertEqual(response.status, 200)



class BoardValidationTests(unittest.TestCase):
    def test_accepts_current_board_format(self) -> None:
        self.assertEqual(validate_board(sample_board())["version"], 3)

    def test_rejects_duplicate_node_ids(self) -> None:
        board = sample_board()
        board["nodes"].append(dict(board["nodes"][0]))
        with self.assertRaisesRegex(ValueError, "Duplicate node id"):
            validate_board(board)

    def test_rejects_non_finite_coordinates(self) -> None:
        board = sample_board()
        board["nodes"][0]["x"] = float("nan")
        with self.assertRaisesRegex(ValueError, "outside the allowed range"):
            validate_board(board)

    def test_rejects_huge_numeric_coordinates_without_crashing(self) -> None:
        board = sample_board()
        board["nodes"][0]["x"] = 10 ** 1000
        with self.assertRaisesRegex(ValueError, "finite number"):
            validate_board(board)

    def test_rejects_nonstandard_non_finite_values_in_extensions(self) -> None:
        board = sample_board()
        board["plugin_extension"] = float("nan")
        with self.assertRaisesRegex(ValueError, "not valid JSON"):
            validate_board(board)

    def test_rejects_edges_with_missing_endpoint(self) -> None:
        board = sample_board()
        board["edges"] = [{"id": 1, "from": 1, "to": 99, "relation": "related", "label": "x", "note": ""}]
        board["nextEdgeId"] = 2
        with self.assertRaisesRegex(ValueError, "missing node"):
            validate_board(board)

    def test_rejects_unsafe_identifiers(self) -> None:
        board = sample_board()
        board["nodes"][0]["id"] = 9_007_199_254_740_992
        with self.assertRaisesRegex(ValueError, "safe integer"):
            validate_board(board)


class ProjectStoreTests(unittest.TestCase):
    def setUp(self) -> None:
        self.temp = tempfile.TemporaryDirectory()
        self.store = ProjectStore(Path(self.temp.name))

    def tearDown(self) -> None:
        self.temp.cleanup()

    def test_create_list_update_delete(self) -> None:
        created = self.store.create("  Моя карта  ", sample_board())
        self.assertEqual(created["name"], "Моя карта")
        self.assertEqual(len(self.store.list()), 1)
        changed = sample_board()
        changed["nodes"][0]["title"] = "Изменено"
        updated = self.store.update(created["id"], name="Новая карта", data=changed, expected_revision=created["revision"])
        self.assertEqual(updated["revision"], 2)
        self.assertEqual(updated["name"], "Новая карта")
        self.assertEqual(updated["data"]["nodes"][0]["title"], "Изменено")
        self.store.delete(created["id"], expected_revision=updated["revision"])
        self.assertEqual(self.store.list(), [])

    def test_rejects_path_traversal_identifier(self) -> None:
        with self.assertRaises(KeyError):
            self.store.get("../../outside")

    def test_rejects_project_symlink(self) -> None:
        first = self.store.create("First", sample_board())
        second = self.store.create("Second", sample_board())
        first_path = Path(self.temp.name) / f"{first['id']}.json"
        second_path = Path(self.temp.name) / f"{second['id']}.json"
        first_path.unlink()
        try:
            first_path.symlink_to(second_path)
        except (OSError, NotImplementedError):
            self.skipTest("Symlinks are not available in this environment")
        with self.assertRaises(KeyError):
            self.store.delete(first["id"])
        self.assertEqual(self.store.get(second["id"])["name"], "Second")

    def test_invalid_update_does_not_destroy_existing_project(self) -> None:
        created = self.store.create("Stable", sample_board())
        invalid = sample_board()
        invalid["nodes"][0]["x"] = float("inf")
        with self.assertRaises(ValueError):
            self.store.update(created["id"], data=invalid)
        self.assertEqual(self.store.get(created["id"])["name"], "Stable")

    def test_list_skips_corrupted_project_files(self) -> None:
        created = self.store.create("Healthy", sample_board())
        (Path(self.temp.name) / "broken.json").write_text("{not valid json", encoding="utf-8")
        (Path(self.temp.name) / "null-meta.json").write_text(json.dumps({"id": "not-an-id", "name": "x", "created_at": None, "updated_at": None, "data": sample_board()}), encoding="utf-8")
        items = self.store.list()
        self.assertEqual([item["id"] for item in items], [created["id"]])

    def test_delete_rejects_stale_revision(self) -> None:
        created = self.store.create("Delete safely", sample_board())
        self.store.update(created["id"], name="Changed", expected_revision=1)
        with self.assertRaises(ProjectConflictError):
            self.store.delete(created["id"], expected_revision=1)
        self.assertEqual(self.store.get(created["id"])["name"], "Changed")

    def test_update_requires_actual_changes(self) -> None:
        created = self.store.create("Stable", sample_board())
        with self.assertRaisesRegex(ValueError, "must include"):
            self.store.update(created["id"], expected_revision=created["revision"])
        self.assertEqual(self.store.get(created["id"])["revision"], 1)

    def test_stale_revision_cannot_overwrite_project(self) -> None:
        created = self.store.create("Versioned", sample_board())
        self.store.update(created["id"], name="Changed", expected_revision=1)
        with self.assertRaises(ProjectConflictError):
            self.store.update(created["id"], name="Stale", expected_revision=1)
        self.assertEqual(self.store.get(created["id"])["name"], "Changed")


class StorageMigrationTests(unittest.TestCase):
    def setUp(self) -> None:
        self.temp = tempfile.TemporaryDirectory()
        self.root = Path(self.temp.name)
        self.legacy = self.root / "old-repository" / "projects"
        self.private = self.root / "AppData" / "MathBoard" / "projects"
        self.legacy.mkdir(parents=True)

    def tearDown(self) -> None:
        self.temp.cleanup()

    def test_default_project_path_remains_inside_stable_storage_root(self) -> None:
        self.assertEqual(default_data_dir(), default_storage_root() / "projects")

    def test_storage_layout_adds_sibling_directories_without_touching_projects(self) -> None:
        existing = self.private / "keep-me.json"
        self.private.mkdir(parents=True)
        existing.write_text("user data", encoding="utf-8")
        folders = ensure_storage_layout(self.private.parent)
        self.assertEqual(set(folders), {"projects", "backups", "settings", "logs"})
        self.assertTrue(all(path.is_dir() for path in folders.values()))
        self.assertEqual(existing.read_text(encoding="utf-8"), "user data")

    def test_migration_copies_valid_project_and_keeps_source(self) -> None:
        source_store = ProjectStore(self.legacy)
        project = source_store.create("Старый проект", sample_board())
        source_file = self.legacy / f"{project['id']}.json"
        original = source_file.read_bytes()

        stats = migrate_legacy_projects(self.private, [self.legacy])

        self.assertEqual(stats["copied"], 1)
        self.assertEqual(stats["conflicts"], 0)
        self.assertTrue(source_file.is_file())
        self.assertEqual(source_file.read_bytes(), original)
        self.assertEqual(ProjectStore(self.private).get(project["id"])["name"], "Старый проект")

    def test_migration_is_idempotent_and_never_overwrites_destination(self) -> None:
        source_store = ProjectStore(self.legacy)
        project = source_store.create("Оригинал", sample_board())
        target_file = self.private / f"{project['id']}.json"
        self.private.mkdir(parents=True)
        changed = dict(project)
        changed["name"] = "Уже существующая версия"
        target_file.write_text(json.dumps(changed, ensure_ascii=False), encoding="utf-8")

        stats = migrate_legacy_projects(self.private, [self.legacy])

        self.assertEqual(stats["copied"], 0)
        self.assertEqual(stats["conflicts"], 1)
        self.assertEqual(ProjectStore(self.private).get(project["id"])["name"], "Уже существующая версия")
        self.assertEqual(source_store.get(project["id"])["name"], "Оригинал")

    def test_migration_ignores_standalone_exports_and_invalid_projects(self) -> None:
        (self.legacy / "физика.json").write_text(json.dumps(sample_board(), ensure_ascii=False), encoding="utf-8")
        invalid_id = "00000000-0000-4000-8000-000000000001"
        (self.legacy / f"{invalid_id}.json").write_text("{broken", encoding="utf-8")

        stats = migrate_legacy_projects(self.private, [self.legacy])

        self.assertEqual(stats["copied"], 0)
        self.assertEqual(stats["invalid"], 1)
        self.assertTrue((self.legacy / "физика.json").is_file())
        self.assertTrue((self.legacy / f"{invalid_id}.json").is_file())
        self.assertEqual(list(self.private.glob("*.json")), [])


class ApiTests(unittest.TestCase):
    def setUp(self) -> None:
        self.temp = tempfile.TemporaryDirectory()
        self.server = MathBoardServer(("127.0.0.1", 0), ProjectStore(Path(self.temp.name)), "", {"null"})
        self.thread = threading.Thread(target=self.server.serve_forever, daemon=True)
        self.thread.start()
        self.base = f"http://127.0.0.1:{self.server.server_port}"

    def tearDown(self) -> None:
        self.server.shutdown()
        self.server.server_close()
        self.thread.join(timeout=2)
        self.temp.cleanup()

    def request(self, path: str, method: str = "GET", body: dict | None = None):
        raw = None if body is None else json.dumps(body).encode("utf-8")
        req = urllib.request.Request(self.base + path, data=raw, method=method)
        if raw is not None:
            req.add_header("Content-Type", "application/json")
        with urllib.request.urlopen(req, timeout=3) as response:
            return response.status, json.loads(response.read().decode("utf-8"))

    def test_health_and_project_endpoints(self) -> None:
        status, health = self.request("/api/health")
        self.assertEqual(status, 200)
        self.assertEqual(health["api_version"], 1)
        status, project = self.request("/api/projects", "POST", {"name": "API test", "data": sample_board()})
        self.assertEqual(status, 201)
        project_id = project["id"]
        self.assertEqual(self.request(f"/api/projects/{project_id}")[1]["name"], "API test")
        self.assertEqual(self.request("/api/projects")[1]["projects"][0]["id"], project_id)
        status, deleted = self.request(f"/api/projects/{project_id}", "DELETE", {"expected_revision": project["revision"]})
        self.assertEqual(status, 200)
        self.assertTrue(deleted["deleted"])


    def test_accepts_localhost_origin(self) -> None:
        request = urllib.request.Request(
            self.base + "/api/health",
            headers={"Origin": self.base},
        )
        with urllib.request.urlopen(request, timeout=3) as response:
            self.assertEqual(response.status, 200)
            self.assertEqual(response.headers.get("Access-Control-Allow-Origin"), self.base)

    def test_rejects_dns_rebinding_host_origin(self) -> None:
        fake_host = f"attacker.example:{self.server.server_port}"
        request = urllib.request.Request(
            self.base + "/api/projects",
            headers={"Origin": f"http://{fake_host}", "Host": fake_host},
        )
        with self.assertRaises(urllib.error.HTTPError) as caught:
            urllib.request.urlopen(request, timeout=3)
        self.assertEqual(caught.exception.code, 403)

    def test_head_does_not_expose_repository_files(self) -> None:
        request = urllib.request.Request(self.base + "/server.py", method="HEAD")
        with self.assertRaises(urllib.error.HTTPError) as caught:
            urllib.request.urlopen(request, timeout=3)
        self.assertEqual(caught.exception.code, 404)

    def test_rejects_foreign_origin(self) -> None:
        request = urllib.request.Request(
            self.base + "/api/projects",
            data=json.dumps({"name": "blocked", "data": sample_board()}).encode("utf-8"),
            method="POST",
            headers={"Content-Type": "application/json", "Origin": "https://evil.example"},
        )
        with self.assertRaises(urllib.error.HTTPError) as caught:
            urllib.request.urlopen(request, timeout=3)
        self.assertEqual(caught.exception.code, 403)

    def test_api_uses_optimistic_revision_check(self) -> None:
        _, created = self.request("/api/projects", "POST", {"name": "Versioned API", "data": sample_board()})
        project_id = created["id"]
        _, updated = self.request(
            f"/api/projects/{project_id}", "PUT",
            {"name": "Versioned API", "data": sample_board(), "expected_revision": 1},
        )
        self.assertEqual(updated["revision"], 2)
        stale = urllib.request.Request(
            self.base + f"/api/projects/{project_id}",
            data=json.dumps({"name": "Stale", "expected_revision": 1}).encode("utf-8"),
            method="PATCH",
            headers={"Content-Type": "application/json"},
        )
        with self.assertRaises(urllib.error.HTTPError) as caught:
            urllib.request.urlopen(stale, timeout=3)
        self.assertEqual(caught.exception.code, 409)

    def test_rejects_invalid_json_board(self) -> None:
        request = urllib.request.Request(
            self.base + "/api/projects",
            data=json.dumps({"name": "Bad", "data": {"nodes": [{"id": 1, "x": float("nan"), "y": 0}], "edges": [], "nextId": 2, "nextEdgeId": 1}}).encode("utf-8"),
            method="POST",
            headers={"Content-Type": "application/json"},
        )
        with self.assertRaises(urllib.error.HTTPError) as caught:
            urllib.request.urlopen(request, timeout=3)
        self.assertEqual(caught.exception.code, 400)


if __name__ == "__main__":
    unittest.main()
