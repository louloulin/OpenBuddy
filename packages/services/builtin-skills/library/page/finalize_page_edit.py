#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""检查、上传并提交一次已有 Page 编辑事务。"""

from __future__ import annotations

import argparse
import difflib
import hashlib
import json
import re
import sys
from collections.abc import Mapping
from pathlib import Path, PurePosixPath
from typing import Any

_PAGE_DIR = Path(__file__).resolve().parent
_LIB_DIR = _PAGE_DIR.parent
for _path in (str(_PAGE_DIR), str(_LIB_DIR)):
    if _path not in sys.path:
        sys.path.insert(0, _path)

from _common import HttpError, error_exit, http_request, safe_print, unwrap_data  # noqa: E402
from commit_page_transaction import commit_transaction  # noqa: E402
from lint_hosted_page_edit import lint_hosted_edit  # noqa: E402
from lint_database_sdk_usage import (  # noqa: E402
    database_sdk_fingerprint,
    lint_database_sdk_usage_multi,
    referenced_database_ids,
)
from upload_page_artifact import _normalize_msys_path, upload_artifact  # noqa: E402

_GET_DATABASE_PATH = "/space/api/agent/v1/get-database"
_PREPARE_MANIFEST_NAME = ".page-edit.json"
_DIFF_MAX_LINES = 80
_DIFF_MAX_LINE_CHARS = 500


def _safe_rel_path(raw: str) -> str:
    value = (raw or "").replace("\\", "/").strip()
    pure = PurePosixPath(value)
    if not value or pure.is_absolute() or any(part in ("", ".", "..") for part in pure.parts):
        return ""
    return str(pure)


def _resolve_work_dir(raw: str) -> Path:
    value = (raw or "").strip()
    if not value:
        raise ValueError("work-dir 缺失")
    path = Path(_normalize_msys_path(value)).expanduser().resolve()
    if not path.is_dir():
        raise ValueError("work-dir 不存在")
    if path == Path(path.anchor) or path == Path.home().resolve() or len(path.parts) < 3:
        raise ValueError("work-dir 非法")
    return path


def _read_schema(path: str) -> dict[str, Any] | None:
    if not path:
        return None
    data = json.loads(Path(path).read_text(encoding="utf-8"))
    if not isinstance(data, dict):
        raise ValueError("schema 必须是 JSON object")
    return data


def _schema_database_id(schema: dict[str, Any]) -> str:
    return str(
        schema.get("id")
        or schema.get("database_id")
        or schema.get("databaseId")
        or ""
    ).strip()


def _read_database_schemas(
    specs: list[str],
) -> dict[str, dict[str, Any]]:
    schemas: dict[str, dict[str, Any]] = {}
    for spec in specs:
        database_id, separator, path = (spec or "").partition("=")
        database_id = database_id.strip()
        path = path.strip()
        if not separator or not database_id or not path:
            raise ValueError("--database-schema 必须为 <database_id>=<schema.json>")
        schema = _read_schema(path)
        if schema is None:
            raise ValueError(f"schema 文件为空: {path}")
        schemas[database_id] = schema
    return schemas


def _fetch_database_schema(database_id: str) -> dict[str, Any]:
    data = unwrap_data(
        http_request(
            "POST",
            _GET_DATABASE_PATH,
            body={"databaseId": database_id},
            timeout=15.0,
        )
    )
    properties = data.get("properties")
    if not isinstance(properties, list):
        raise ValueError(f"Database schema 响应格式非法: {database_id}")
    return dict(data)


def _read_prepare_manifest(work_dir: Path) -> dict[str, Any]:
    path = work_dir / _PREPARE_MANIFEST_NAME
    if not path.is_file():
        return {}
    data = json.loads(path.read_text(encoding="utf-8"))
    if not isinstance(data, dict):
        raise ValueError("Page 编辑准备清单格式非法")
    return data


def _verify_prepare_manifest(
    manifest: dict[str, Any],
    files: list[tuple[str, Path, Path]],
) -> None:
    if not manifest:
        return
    prepared_paths = manifest.get("paths")
    if not isinstance(prepared_paths, list) or not all(
        isinstance(path, str) and path for path in prepared_paths
    ):
        raise ValueError("Page 编辑准备清单缺少 paths")
    allowed_paths = set(prepared_paths)
    hashes = manifest.get("baseline_sha256")
    if not isinstance(hashes, dict):
        raise ValueError("Page 编辑准备清单缺少 baseline_sha256")
    for rel, _final, baseline in files:
        if rel not in allowed_paths:
            raise ValueError(f"产物不在 Page 编辑准备清单中: {rel}")
        expected = str(hashes.get(rel) or "").strip()
        actual = hashlib.sha256(baseline.read_bytes()).hexdigest()
        if not expected or actual != expected:
            raise ValueError(f"baseline 已被修改或不属于当前事务: {rel}")


def _bounded_diff(
    baseline: str,
    final: str,
    rel: str,
) -> dict[str, Any]:
    lines: list[str] = []
    truncated = False
    for line in difflib.unified_diff(
        baseline.splitlines(),
        final.splitlines(),
        fromfile=f".baseline/{rel}",
        tofile=rel,
        n=2,
        lineterm="",
    ):
        if len(lines) >= _DIFF_MAX_LINES:
            truncated = True
            break
        if len(line) > _DIFF_MAX_LINE_CHARS:
            line = line[:_DIFF_MAX_LINE_CHARS] + "…"
            truncated = True
        lines.append(line)
    return {"lines": lines, "truncated": truncated}


def _resolve_edit_files(work_dir: Path, raw_paths: list[str]) -> list[tuple[str, Path, Path]]:
    work_dir = work_dir.resolve()
    if not raw_paths:
        raise ValueError("至少需要一个 --path")
    resolved: list[tuple[str, Path, Path]] = []
    seen: set[str] = set()
    for raw in raw_paths:
        rel = _safe_rel_path(raw)
        if not rel:
            raise ValueError(f"产物路径非法: {raw!r}")
        if rel in seen:
            raise ValueError(f"产物路径重复: {rel}")
        seen.add(rel)
        final = (work_dir / rel).resolve()
        baseline = (work_dir / ".baseline" / rel).resolve()
        if work_dir not in final.parents or work_dir not in baseline.parents:
            raise ValueError(f"产物路径越权: {rel}")
        if not final.is_file():
            raise ValueError(f"工作副本不存在: {rel}")
        if not baseline.is_file():
            raise ValueError(f"baseline 不存在: {rel}")
        final_bytes = final.read_bytes()
        if final_bytes == baseline.read_bytes():
            raise ValueError(f"产物没有变化: {rel}")
        if re.search(rb"(?m)^(?:<{7}|={7}|>{7})(?:\s|$)", final_bytes):
            raise ValueError(f"产物存在未解决的合并冲突标记: {rel}")
        resolved.append((rel, final, baseline))
    return resolved


def finalize_page_edit(
    transaction_id: str,
    work_dir: Path,
    paths: list[str],
    message: str,
    *,
    pnid: str = "",
    schema: dict[str, Any] | None = None,
    schemas: dict[str, dict[str, Any]] | None = None,
    strict_database: bool = False,
    trusted_image_urls: list[str] | None = None,
    check_only: bool = False,
    cleanup: bool = True,
) -> dict[str, Any]:
    manifest = _read_prepare_manifest(work_dir)
    prepared_transaction_id = str(manifest.get("transactionId") or "").strip()
    supplied_transaction_id = (transaction_id or "").strip()
    if not check_only:
        if not manifest:
            raise ValueError("Page 编辑准备清单缺失，请重新运行 prepare_page_edit.py")
        if not prepared_transaction_id:
            raise ValueError("Page 编辑准备清单缺少 transactionId")
    if (
        supplied_transaction_id
        and prepared_transaction_id
        and supplied_transaction_id != prepared_transaction_id
    ):
        raise ValueError("transaction_id 与 Page 编辑准备清单不一致")
    effective_transaction_id = prepared_transaction_id
    if check_only:
        effective_transaction_id = supplied_transaction_id or prepared_transaction_id
    if not check_only:
        if not effective_transaction_id:
            raise ValueError("transaction_id 缺失")
        if not (message or "").strip():
            raise ValueError("message 缺失")
    files = _resolve_edit_files(work_dir, paths)
    _verify_prepare_manifest(manifest, files)
    lint_results: dict[str, dict[str, Any]] = {}
    diff_summaries: dict[str, dict[str, Any]] = {}
    errors: list[str] = []
    warnings: list[str] = []
    text_suffixes = (".html", ".htm", ".css", ".js", ".mjs", ".cjs")
    database_suffixes = (".html", ".htm", ".js", ".mjs", ".cjs")
    baseline_database_sources: list[str] = []
    final_database_sources: list[str] = []

    for rel, final, baseline in files:
        if rel.lower().endswith(text_suffixes):
            baseline_text = baseline.read_text(encoding="utf-8")
            final_text = final.read_text(encoding="utf-8")
            result = lint_hosted_edit(
                baseline_text,
                final_text,
                artifact_path=rel,
                schema=schema,
                strict_database=strict_database,
                trusted_image_urls=trusted_image_urls,
                check_database=False,
            )
            lint_results[rel] = result
            diff_summaries[rel] = _bounded_diff(baseline_text, final_text, rel)
            errors.extend(f"{rel}: {item}" for item in result["errors"])
            warnings.extend(f"{rel}: {item}" for item in result["warnings"])
            if rel.lower().endswith(database_suffixes):
                if rel.lower().endswith((".js", ".mjs", ".cjs")):
                    baseline_text = f'<script data-artifact="{rel}">{baseline_text}</script>'
                    final_text = f'<script data-artifact="{rel}">{final_text}</script>'
                baseline_database_sources.append(
                    f"\n<!-- artifact:{rel} -->\n{baseline_text}"
                )
                final_database_sources.append(f"\n<!-- artifact:{rel} -->\n{final_text}")

    baseline_database_source = "\n".join(baseline_database_sources)
    final_database_source = "\n".join(final_database_sources)
    baseline_fingerprint = database_sdk_fingerprint(baseline_database_source)
    final_fingerprint = database_sdk_fingerprint(final_database_source)
    database_boundary_changed = baseline_fingerprint[:3] != final_fingerprint[:3]
    database_source_changed = baseline_fingerprint != final_fingerprint
    final_database_ids = referenced_database_ids(final_database_source)
    has_database_sdk = bool(final_fingerprint[0])
    database_checked = False

    if has_database_sdk and (
        database_source_changed
        or strict_database
        or schema is not None
        or bool(schemas)
    ):
        effective_schemas = dict(schemas or {})
        if schema is not None:
            schema_id = _schema_database_id(schema)
            if schema_id:
                effective_schemas.setdefault(schema_id, schema)
            elif len(final_database_ids) == 1:
                effective_schemas.setdefault(next(iter(final_database_ids)), schema)
            else:
                raise ValueError(
                    "单个 --schema-file 缺少 database id，无法用于多 Database 页面"
                )
        for database_id in sorted(final_database_ids - effective_schemas.keys()):
            effective_schemas[database_id] = _fetch_database_schema(database_id)
        if not effective_schemas:
            effective_schemas["_sdk_without_database_id"] = {
                "properties": [{"name": "_placeholder"}]
            }
        database_failures = lint_database_sdk_usage_multi(
            effective_schemas,
            final_database_source,
        )
        database_checked = True
        if database_boundary_changed or strict_database:
            blocking_failures = database_failures
        else:
            baseline_failures = lint_database_sdk_usage_multi(
                effective_schemas,
                baseline_database_source,
            )
            baseline_failure_set = set(baseline_failures)
            blocking_failures = [
                failure
                for failure in database_failures
                if failure not in baseline_failure_set
            ]
            carried_failures = [
                failure
                for failure in database_failures
                if failure in baseline_failure_set
            ]
            if carried_failures:
                warnings.append(
                    "package: HEDIT103 _sdk: 保留了 "
                    f"{len(carried_failures)} 个 baseline 已存在的 Database SDK 问题"
                )
        errors.extend(
            f"package: HEDIT006 {rule} {target}: {reason}"
            for rule, target, reason in blocking_failures
        )

    if errors:
        raise ValueError("已有 Page 编辑检查失败: " + " | ".join(errors))

    summary: dict[str, Any] = {
        "files": [rel for rel, _, _ in files],
        "linted_artifacts": list(lint_results),
        "linted_html": [
            rel for rel in lint_results if rel.lower().endswith((".html", ".htm"))
        ],
        "changes": {
            rel: result["changed_lines"]
            for rel, result in lint_results.items()
        },
        "database_sdk": {
            "boundary_changed": database_boundary_changed,
            "source_changed": database_source_changed,
            "database_ids": sorted(final_database_ids),
            "checked": database_checked,
        },
        "warnings": warnings,
        "uploaded": [],
    }
    if check_only:
        summary["diffs"] = diff_summaries
        summary["status"] = "ready"
        return summary

    for rel, final, _baseline in files:
        size = upload_artifact(effective_transaction_id, rel, str(final))
        summary["uploaded"].append({"path": rel, "size": size})

    envelope = commit_transaction(
        effective_transaction_id,
        message,
        pnid=pnid,
        cleanup_dir=work_dir if cleanup else None,
    )
    data = envelope.get("data") or envelope.get("result") or {}
    if not isinstance(data, Mapping):
        data = {}
    summary.update(
        status="committed",
        new_version=data.get("newVersion"),
        url=str(data.get("url") or "").strip(),
    )
    return summary


def main() -> None:
    parser = argparse.ArgumentParser(add_help=False)
    parser.add_argument("--transaction-id", dest="transaction_id", default="")
    parser.add_argument("--work-dir", dest="work_dir", default="")
    parser.add_argument("--path", dest="paths", action="append", default=[])
    parser.add_argument("--message", default="")
    parser.add_argument("--pnid", default="")
    parser.add_argument("--schema-file", dest="schema_file", default="")
    parser.add_argument(
        "--database-schema",
        dest="database_schemas",
        action="append",
        default=[],
    )
    parser.add_argument("--strict-database", dest="strict_database", action="store_true")
    parser.add_argument(
        "--trusted-image-url",
        dest="trusted_image_urls",
        action="append",
        default=[],
    )
    parser.add_argument("--check-only", dest="check_only", action="store_true")
    parser.add_argument("--keep-work-dir", dest="keep_work_dir", action="store_true")
    try:
        args, _unknown = parser.parse_known_args()
    except SystemExit:
        error_exit("参数解析失败")

    try:
        work_dir = _resolve_work_dir(args.work_dir)
        schema = _read_schema(args.schema_file)
        schemas = _read_database_schemas(args.database_schemas)
        result = finalize_page_edit(
            args.transaction_id,
            work_dir,
            args.paths,
            args.message,
            pnid=args.pnid,
            schema=schema,
            schemas=schemas,
            strict_database=args.strict_database,
            trusted_image_urls=args.trusted_image_urls,
            check_only=args.check_only,
            cleanup=not args.keep_work_dir,
        )
    except HttpError as exc:
        error_exit(f"完成 Page 编辑失败: {exc}", traceid=exc.traceid)
    except (OSError, UnicodeError, ValueError, json.JSONDecodeError) as exc:
        error_exit(str(exc))

    prefix = "KS_PAGE_EDIT_READY" if args.check_only else "KS_PAGE_EDIT_FINALIZED"
    safe_print(prefix + " " + json.dumps(result, ensure_ascii=False, separators=(",", ":")))
    if not args.check_only and result.get("url"):
        safe_print(
            f"KS_PAGE_COMMIT\t{result.get('new_version', '-')}\t{result['url']}"
        )
        safe_print(f"KS_USER_REPLY\tAgent 已为您完成页面修改，点击查看：{result['url']}")


if __name__ == "__main__":
    main()
