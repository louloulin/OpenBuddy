#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""P1 已有 Page 编辑聚合脚本纯函数测试。"""

from __future__ import annotations

import hashlib
import json
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parent))

import finalize_page_edit  # noqa: E402
import lint_hosted_page_edit  # noqa: E402
import lint_database_sdk_usage  # noqa: E402
import parse_html  # noqa: E402
import commit_page_transaction  # noqa: E402
import create_page_transaction  # noqa: E402
import prepare_page_edit  # noqa: E402
import upload_page_artifact  # noqa: E402


class HostedEditLintTest(unittest.TestCase):
    def test_unchanged_external_image_is_allowed(self):
        baseline = '<html><img src="https://images.example.com/a.png"><p>旧</p></html>'
        final = '<html><img src="https://images.example.com/a.png"><p>新</p></html>'
        result = lint_hosted_page_edit.lint_hosted_edit(baseline, final)
        self.assertTrue(result["ok"])
        self.assertEqual(result["introduced_images"]["external"], 0)

    def test_new_external_and_base64_images_fail(self):
        baseline = "<html><p>旧</p></html>"
        final = (
            '<html><img src="https://images.example.com/a.png">'
            '<img src="data:image/png;base64,AAAA"><p>新</p></html>'
        )
        result = lint_hosted_page_edit.lint_hosted_edit(baseline, final)
        self.assertFalse(result["ok"])
        self.assertEqual(result["introduced_images"]["external"], 1)
        self.assertEqual(result["introduced_images"]["base64"], 1)

    def test_css_font_url_is_not_treated_as_image(self):
        result = lint_hosted_page_edit.lint_hosted_edit(
            "<style></style>",
            "<style>@font-face{src:url('https://fonts.example.com/a.woff2')}</style>",
        )
        self.assertTrue(result["ok"])
        self.assertEqual(result["introduced_images"]["external"], 0)

    def test_base64_srcset_is_detected(self):
        result = lint_hosted_page_edit.lint_hosted_edit(
            "<html></html>",
            '<img srcset="data:image/png;base64,AAAA 1x">',
        )
        self.assertFalse(result["ok"])
        self.assertEqual(result["introduced_images"]["base64"], 1)

    def test_only_exact_upload_result_is_trusted(self):
        baseline = "<html></html>"
        uploaded_url = "https://future-private-cdn.example/image/a.png"
        trusted = lint_hosted_page_edit.lint_hosted_edit(
            baseline,
            f'<img src="{uploaded_url}">',
            trusted_image_urls=[uploaded_url],
        )
        not_declared = lint_hosted_page_edit.lint_hosted_edit(
            baseline,
            f'<img src="{uploaded_url}">',
        )
        different_url = lint_hosted_page_edit.lint_hosted_edit(
            baseline,
            '<img src="https://future-private-cdn.example/image/b.png">',
            trusted_image_urls=[uploaded_url],
        )
        self.assertTrue(trusted["ok"])
        self.assertEqual(trusted["introduced_images"]["trusted_upload"], 1)
        self.assertFalse(not_declared["ok"])
        self.assertFalse(different_url["ok"])

    def test_css_and_direct_js_image_references_are_checked(self):
        css = lint_hosted_page_edit.lint_hosted_edit(
            ".hero{}",
            ".hero{background:url(data:image/png;base64,AAAA),"
            "url('https://images.example.com/a.png')}",
            artifact_path="styles.css",
        )
        js = lint_hosted_page_edit.lint_hosted_edit(
            "const img = document.querySelector('img');",
            "const img = document.querySelector('img');"
            "img.src = 'https://images.example.com/a.png';",
            artifact_path="app.js",
        )
        self.assertFalse(css["ok"])
        self.assertEqual(css["introduced_images"]["external"], 1)
        self.assertEqual(css["introduced_images"]["base64"], 1)
        self.assertFalse(js["ok"])
        self.assertEqual(js["introduced_images"]["external"], 1)

    def test_js_background_image_url_is_checked(self):
        result = lint_hosted_page_edit.lint_hosted_edit(
            "const el = document.body;",
            "const el = document.body;"
            "el.style.backgroundImage = \"url('https://images.example.com/a.png')\";",
            artifact_path="app.js",
        )
        self.assertFalse(result["ok"])
        self.assertEqual(result["introduced_images"]["external"], 1)

    def test_database_sdk_without_schema_is_non_blocking_warning(self):
        baseline = "<html><script></script></html>"
        final = (
            "<html><script>var db=window.__SMART_PAGE__.database;"
            "db.query({databaseId:'db_1'});</script></html>"
        )
        result = lint_hosted_page_edit.lint_hosted_edit(baseline, final)
        self.assertTrue(result["ok"])
        self.assertTrue(any("HEDIT102" in item for item in result["warnings"]))

    def test_strict_database_without_schema_is_blocking(self):
        result = lint_hosted_page_edit.lint_hosted_edit(
            "<html><script></script></html>",
            "<html><script>var db=window.__SMART_PAGE__.database;"
            "db.query({databaseId:'db_1'});</script></html>",
            strict_database=True,
        )
        self.assertFalse(result["ok"])
        self.assertTrue(any("HEDIT102" in item for item in result["errors"]))

    def test_new_undefined_call_and_unhandled_database_write_warn(self):
        result = lint_hosted_page_edit.lint_hosted_edit(
            "<script></script>",
            "<script>refreshAnything();"
            "db.updateRecord({databaseId:'db_1',recordId:'r1',properties:{}});"
            "</script>",
        )
        self.assertTrue(any("HEDIT101 refreshAnything" in item for item in result["warnings"]))
        self.assertTrue(any("HEDIT104 updateRecord" in item for item in result["warnings"]))

    def test_declared_call_and_caught_database_write_do_not_warn(self):
        result = lint_hosted_page_edit.lint_hosted_edit(
            "<script></script>",
            "<script>function refreshAnything(){} refreshAnything();"
            "db.updateRecord({databaseId:'db_1',recordId:'r1',properties:{}})"
            ".catch(handleError);</script>",
        )
        self.assertFalse(any("HEDIT101 refreshAnything" in item for item in result["warnings"]))
        self.assertFalse(any("HEDIT104 updateRecord" in item for item in result["warnings"]))

    def test_existing_database_lint_debt_does_not_block_unrelated_edit(self):
        baseline = (
            "<html><h1>旧</h1><script>var db=window.__SMART_PAGE__.database;"
            "db.query({databaseId:'db_1'});</script></html>"
        )
        final = baseline.replace("<h1>旧</h1>", "<h1>新</h1>")
        result = lint_hosted_page_edit.lint_hosted_edit(
            baseline,
            final,
            schema={},
        )
        self.assertTrue(result["ok"])
        self.assertTrue(any("HEDIT103" in item for item in result["warnings"]))

    def test_strict_database_mode_blocks_existing_debt(self):
        baseline = (
            "<html><h1>旧</h1><script>var db=window.__SMART_PAGE__.database;"
            "db.query({databaseId:'db_1'});</script></html>"
        )
        final = baseline.replace("<h1>旧</h1>", "<h1>新</h1>")
        result = lint_hosted_page_edit.lint_hosted_edit(
            baseline,
            final,
            schema={},
            strict_database=True,
        )
        self.assertFalse(result["ok"])
        self.assertTrue(any("DSDK000" in item for item in result["errors"]))


class ParseHtmlCompatibilityTest(unittest.TestCase):
    def test_sdk_alias_and_database_constant_are_detected(self):
        html = """
        <script>
        var DATABASE_ID = 'db_1';
        var db = window.__SMART_PAGE__ && window.__SMART_PAGE__.database;
        db.query({ databaseId: DATABASE_ID, pageSize: 20 });
        </script>
        """
        result = parse_html._parse_html_sdk_calls(html)
        self.assertIsNotNone(result)
        self.assertEqual(result["existing_databases"], [{"id": "db_1"}])

    def test_required_marker_is_not_part_of_form_field_name(self):
        html = """
        <form id="signup">
          <label for="name">姓名<span>*</span></label>
          <input id="name" name="name">
        </form>
        """
        parsed = parse_html._parse_html_forms(html)
        self.assertEqual(parsed["tables"][0]["fields"][0]["description"], "姓名")


class MultiDatabaseLintTest(unittest.TestCase):
    def test_query_fields_are_checked_against_the_matching_database(self):
        schemas = {
            "db_people": {"properties": [{"name": "姓名"}, {"name": "部门"}]},
            "db_tasks": {"properties": [{"name": "任务"}, {"name": "状态"}]},
        }
        valid = """
        <script>
        db.query({databaseId:'db_people', fields:['姓名']});
        db.query({databaseId:'db_tasks', fields:['状态']});
        </script>
        """
        invalid = valid.replace("fields:['状态']", "fields:['部门']")
        self.assertFalse(
            any(
                rule == "DSDK009"
                for rule, _, _ in lint_database_sdk_usage.lint_database_sdk_usage_multi(
                    schemas, valid
                )
            )
        )
        self.assertTrue(
            any(
                rule == "DSDK009" and target == "部门"
                for rule, target, _ in lint_database_sdk_usage.lint_database_sdk_usage_multi(
                    schemas, invalid
                )
            )
        )
        wrong_row = """
        <script>
        db.query({databaseId:'db_people'}).then(function(res) {
          res.results.forEach(function(row) { console.log(row['状态']); });
        });
        </script>
        """
        self.assertTrue(
            any(
                rule == "DSDK006" and target == "状态"
                for rule, target, _ in lint_database_sdk_usage.lint_database_sdk_usage_multi(
                    schemas, wrong_row
                )
            )
        )


class FinalizePageEditTest(unittest.TestCase):
    def _write_manifest(
        self,
        root: Path,
        paths: list[str],
        transaction_id: str = "tx_1",
    ) -> None:
        hashes = {
            rel: hashlib.sha256((root / ".baseline" / rel).read_bytes()).hexdigest()
            for rel in paths
        }
        (root / ".page-edit.json").write_text(
            json.dumps(
                {
                    "transactionId": transaction_id,
                    "baseVersion": 1,
                    "paths": paths,
                    "baseline_sha256": hashes,
                }
            ),
            encoding="utf-8",
        )

    def _workspace(self, baseline: str, final: str, *, prepared: bool = False):
        tmp = tempfile.TemporaryDirectory()
        root = Path(tmp.name)
        (root / ".baseline").mkdir()
        (root / ".baseline" / "index.html").write_text(baseline, encoding="utf-8")
        (root / "index.html").write_text(final, encoding="utf-8")
        if prepared:
            self._write_manifest(root, ["index.html"])
        return tmp, root

    def test_check_upload_and_commit_are_aggregated(self):
        tmp, root = self._workspace("<p>旧</p>", "<p>新</p>", prepared=True)
        self.addCleanup(tmp.cleanup)
        with (
            patch.object(finalize_page_edit, "upload_artifact", return_value=10) as upload,
            patch.object(
                finalize_page_edit,
                "commit_transaction",
                return_value={"code": 0, "data": {"newVersion": 3, "url": "https://page"}},
            ) as commit,
        ):
            result = finalize_page_edit.finalize_page_edit(
                "tx_1",
                root,
                ["index.html"],
                "更新",
                cleanup=False,
            )
        self.assertEqual(result["status"], "committed")
        self.assertEqual(result["new_version"], 3)
        upload.assert_called_once()
        commit.assert_called_once()

    def test_lint_failure_prevents_upload(self):
        tmp, root = self._workspace(
            "<p>旧</p>",
            '<img src="https://images.example.com/new.png">',
            prepared=True,
        )
        self.addCleanup(tmp.cleanup)
        with patch.object(finalize_page_edit, "upload_artifact") as upload:
            with self.assertRaisesRegex(ValueError, "检查失败"):
                finalize_page_edit.finalize_page_edit(
                    "tx_1",
                    root,
                    ["index.html"],
                    "更新",
                    cleanup=False,
                )
        upload.assert_not_called()

    def test_check_only_needs_no_transaction(self):
        tmp, root = self._workspace("<p>旧</p>", "<p>新</p>")
        self.addCleanup(tmp.cleanup)
        result = finalize_page_edit.finalize_page_edit(
            "",
            root,
            ["index.html"],
            "",
            check_only=True,
        )
        self.assertEqual(result["status"], "ready")
        self.assertEqual(result["linted_artifacts"], ["index.html"])
        self.assertEqual(result["changes"]["index.html"], {"added": 1, "deleted": 1})
        self.assertTrue(result["diffs"]["index.html"]["lines"])
        self.assertFalse(result["diffs"]["index.html"]["truncated"])

    def test_write_requires_prepare_manifest(self):
        tmp, root = self._workspace("<p>旧</p>", "<p>新</p>")
        self.addCleanup(tmp.cleanup)
        with patch.object(finalize_page_edit, "upload_artifact") as upload:
            with self.assertRaisesRegex(ValueError, "准备清单缺失"):
                finalize_page_edit.finalize_page_edit(
                    "tx_1",
                    root,
                    ["index.html"],
                    "更新",
                    cleanup=False,
                )
        upload.assert_not_called()

    def test_write_requires_transaction_in_prepare_manifest(self):
        tmp, root = self._workspace("<p>旧</p>", "<p>新</p>")
        self.addCleanup(tmp.cleanup)
        self._write_manifest(root, ["index.html"], transaction_id="")
        with self.assertRaisesRegex(ValueError, "缺少 transactionId"):
            finalize_page_edit.finalize_page_edit(
                "tx_1",
                root,
                ["index.html"],
                "更新",
                cleanup=False,
            )

    def test_write_rejects_path_outside_prepare_manifest(self):
        tmp, root = self._workspace("<p>旧</p>", "<p>新</p>")
        self.addCleanup(tmp.cleanup)
        self._write_manifest(root, ["index.html"])
        manifest_path = root / ".page-edit.json"
        manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
        manifest["paths"] = ["other.html"]
        manifest_path.write_text(json.dumps(manifest), encoding="utf-8")
        with self.assertRaisesRegex(ValueError, "不在 Page 编辑准备清单"):
            finalize_page_edit.finalize_page_edit(
                "",
                root,
                ["index.html"],
                "更新",
                cleanup=False,
            )

    def test_database_boundary_change_fetches_schema_once(self):
        baseline = "<html><script></script></html>"
        final = (
            "<html><script>var db=window.__SMART_PAGE__.database;"
            "db.query({databaseId:'db_1',fields:['姓名']});</script></html>"
        )
        tmp, root = self._workspace(baseline, final)
        self.addCleanup(tmp.cleanup)
        with patch.object(
            finalize_page_edit,
            "_fetch_database_schema",
            return_value={"id": "db_1", "properties": [{"name": "姓名"}]},
        ) as fetch:
            result = finalize_page_edit.finalize_page_edit(
                "",
                root,
                ["index.html"],
                "",
                check_only=True,
            )
        self.assertTrue(result["database_sdk"]["boundary_changed"])
        self.assertTrue(result["database_sdk"]["checked"])
        self.assertEqual(result["database_sdk"]["database_ids"], ["db_1"])
        fetch.assert_called_once_with("db_1")

    def test_copy_only_edit_does_not_fetch_unchanged_database_schema(self):
        baseline = (
            "<html><h1>旧</h1><script>var db=window.__SMART_PAGE__.database;"
            "db.query({databaseId:'db_1',fields:['姓名']});</script></html>"
        )
        tmp, root = self._workspace(
            baseline,
            baseline.replace("<h1>旧</h1>", "<h1>新</h1>"),
        )
        self.addCleanup(tmp.cleanup)
        with patch.object(finalize_page_edit, "_fetch_database_schema") as fetch:
            result = finalize_page_edit.finalize_page_edit(
                "",
                root,
                ["index.html"],
                "",
                check_only=True,
            )
        self.assertFalse(result["database_sdk"]["boundary_changed"])
        self.assertFalse(result["database_sdk"]["checked"])
        fetch.assert_not_called()

    def test_non_boundary_script_edit_keeps_existing_database_debt_non_blocking(self):
        baseline = (
            "<html><script>var db=window.__SMART_PAGE__.database;"
            "function helper(){return 1;}"
            "db.query({databaseId:'db_1',fields:['旧字段']});</script></html>"
        )
        tmp, root = self._workspace(
            baseline,
            baseline.replace("return 1", "return 2"),
        )
        self.addCleanup(tmp.cleanup)
        with patch.object(
            finalize_page_edit,
            "_fetch_database_schema",
            return_value={"id": "db_1", "properties": [{"name": "姓名"}]},
        ):
            result = finalize_page_edit.finalize_page_edit(
                "",
                root,
                ["index.html"],
                "",
                check_only=True,
            )
        self.assertFalse(result["database_sdk"]["boundary_changed"])
        self.assertTrue(result["database_sdk"]["source_changed"])
        self.assertTrue(result["database_sdk"]["checked"])
        self.assertTrue(any("HEDIT103" in warning for warning in result["warnings"]))

    def test_css_lint_failure_prevents_upload(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        root = Path(tmp.name)
        (root / ".baseline").mkdir()
        (root / ".baseline" / "styles.css").write_text(".hero{}", encoding="utf-8")
        (root / "styles.css").write_text(
            ".hero{background:url('https://images.example.com/a.png')}",
            encoding="utf-8",
        )
        self._write_manifest(root, ["styles.css"])
        with patch.object(finalize_page_edit, "upload_artifact") as upload:
            with self.assertRaisesRegex(ValueError, "HEDIT003"):
                finalize_page_edit.finalize_page_edit(
                    "tx_1",
                    root,
                    ["styles.css"],
                    "更新",
                    cleanup=False,
                )
        upload.assert_not_called()

    def test_finalizer_accepts_exact_uploaded_image_url(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        root = Path(tmp.name)
        uploaded_url = "https://future-private-cdn.example/image/a.png"
        (root / ".baseline").mkdir()
        (root / ".baseline" / "styles.css").write_text(".hero{}", encoding="utf-8")
        (root / "styles.css").write_text(
            f".hero{{background:url('{uploaded_url}')}}",
            encoding="utf-8",
        )
        result = finalize_page_edit.finalize_page_edit(
            "",
            root,
            ["styles.css"],
            "",
            trusted_image_urls=[uploaded_url],
            check_only=True,
        )
        self.assertEqual(result["status"], "ready")

    def test_duplicate_declared_path_is_rejected(self):
        tmp, root = self._workspace("<p>旧</p>", "<p>新</p>")
        self.addCleanup(tmp.cleanup)
        with self.assertRaisesRegex(ValueError, "路径重复"):
            finalize_page_edit.finalize_page_edit(
                "",
                root,
                ["index.html", "index.html"],
                "",
                check_only=True,
            )


class PreparePageEditTest(unittest.TestCase):
    def test_windows_style_requested_path_is_normalized(self):
        transaction = {
            "files": ["sub/index.html"],
            "html": ["sub/index.html"],
        }
        self.assertEqual(
            prepare_page_edit._select_paths(transaction, [r"sub\index.html"]),
            ["sub/index.html"],
        )

    def test_create_transaction_reusable_function_keeps_protocol(self):
        with patch.object(
            create_page_transaction,
            "http_request",
            side_effect=[
                {"code": 0, "data": {"transactionId": "tx_1", "baseVersion": 7}},
                {
                    "code": 0,
                    "data": {
                        "url": "https://cdn.example/page",
                        "artifacts": [{"path": "index.html"}, {"path": "app.js"}],
                    },
                },
            ],
        ):
            result = create_page_transaction.create_page_transaction("page_1")
        self.assertEqual(result["transactionId"], "tx_1")
        self.assertEqual(result["url"], "https://cdn.example/page/")
        self.assertEqual(result["html"], ["index.html"])

    def test_prepare_downloads_selected_file_and_copies_immutable_baseline(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp) / "edit"

            def fake_download(_url, rel, out_dir):
                target = out_dir / rel
                target.parent.mkdir(parents=True, exist_ok=True)
                target.write_text("<p>baseline</p>", encoding="utf-8")

            with (
                patch.object(
                    prepare_page_edit,
                    "create_page_transaction",
                    return_value={
                        "transactionId": "tx_1",
                        "baseVersion": 7,
                        "url": "https://cdn.example/page/",
                        "files": ["index.html", "app.js"],
                        "html": ["index.html"],
                    },
                ),
                patch.object(prepare_page_edit, "_download_one", side_effect=fake_download),
            ):
                result = prepare_page_edit.prepare_page_edit(
                    "page_1",
                    work_dir=str(root),
                )
            self.assertEqual(result["paths"], ["index.html"])
            self.assertEqual(
                (root / "index.html").read_text(encoding="utf-8"),
                "<p>baseline</p>",
            )
            self.assertEqual(
                (root / ".baseline" / "index.html").read_text(encoding="utf-8"),
                "<p>baseline</p>",
            )
            manifest = json.loads((root / ".page-edit.json").read_text(encoding="utf-8"))
            self.assertEqual(manifest["transactionId"], "tx_1")
            self.assertIn("index.html", manifest["baseline_sha256"])
            (root / "index.html").write_text("<p>updated</p>", encoding="utf-8")
            with (
                patch.object(finalize_page_edit, "upload_artifact", return_value=14) as upload,
                patch.object(
                    finalize_page_edit,
                    "commit_transaction",
                    return_value={"code": 0, "data": {"newVersion": 8}},
                ) as commit,
            ):
                finalized = finalize_page_edit.finalize_page_edit(
                    "",
                    root,
                    ["index.html"],
                    "更新",
                    cleanup=False,
                )
            self.assertEqual(finalized["status"], "committed")
            upload.assert_called_once_with(
                "tx_1",
                "index.html",
                str((root / "index.html").resolve()),
            )
            commit.assert_called_once()


class LowLevelCompatibilityTest(unittest.TestCase):
    def test_upload_artifact_function_preserves_script_protocol(self):
        with tempfile.TemporaryDirectory() as tmp:
            artifact = Path(tmp) / "index.html"
            artifact.write_text("<p>new</p>", encoding="utf-8")
            with (
                patch.object(
                    upload_page_artifact,
                    "http_request",
                    return_value={
                        "code": 0,
                        "data": {"uploadUrl": "https://upload", "method": "PUT", "headers": {}},
                    },
                ),
                patch.object(upload_page_artifact, "_put_to_cos", return_value=True) as put,
            ):
                size = upload_page_artifact.upload_artifact(
                    "tx_1", "index.html", str(artifact)
                )
        self.assertEqual(size, len(b"<p>new</p>"))
        put.assert_called_once()

    def test_commit_transaction_cleans_successful_work_dir(self):
        tmp = tempfile.mkdtemp()
        work_dir = Path(tmp)
        with patch.object(
            commit_page_transaction,
            "_post_envelope",
            return_value={"code": 0, "data": {"newVersion": 3}},
        ) as post:
            result = commit_page_transaction.commit_transaction(
                "tx_1",
                "更新页面",
                pnid="pnid_1",
                cleanup_dir=work_dir,
            )
        self.assertEqual(result["code"], 0)
        self.assertFalse(work_dir.exists())
        post.assert_called_once_with(
            {"transactionId": "tx_1", "message": "更新页面", "pnid": "pnid_1"}
        )


if __name__ == "__main__":
    unittest.main()
