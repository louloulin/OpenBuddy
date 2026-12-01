#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""开启 Page 编辑事务，选择性下载产物并建立不可修改的 baseline。"""

from __future__ import annotations

import argparse
import hashlib
import json
import shutil
import sys
import tempfile
from concurrent.futures import ThreadPoolExecutor, as_completed
from pathlib import Path
from typing import Any

_PAGE_DIR = Path(__file__).resolve().parent
_LIB_DIR = _PAGE_DIR.parent
for _path in (str(_PAGE_DIR), str(_LIB_DIR)):
    if _path not in sys.path:
        sys.path.insert(0, _path)

from _common import HttpError, error_exit, safe_print  # noqa: E402
from create_page_transaction import (  # noqa: E402
    _safe_rel_path,
    create_page_transaction,
)
from download_page_artifacts import (  # noqa: E402
    DEFAULT_CONCURRENCY,
    _download_one,
    _normalize_msys_path,
)

_MANIFEST_NAME = ".page-edit.json"


def _resolve_work_dir(raw: str) -> tuple[Path, bool]:
    value = (raw or "").strip()
    if not value:
        return Path(tempfile.mkdtemp(prefix="workbuddy-page-edit-")).resolve(), True
    path = Path(_normalize_msys_path(value)).expanduser().resolve()
    if path == Path(path.anchor) or path == Path.home().resolve() or len(path.parts) < 3:
        raise ValueError("work-dir 非法")
    existed = path.exists()
    if existed and (not path.is_dir() or any(path.iterdir())):
        raise ValueError("work-dir 必须不存在或为空")
    path.mkdir(parents=True, exist_ok=True)
    return path, not existed


def _select_paths(transaction: dict[str, Any], raw_paths: list[str]) -> list[str]:
    files = transaction.get("files")
    html = transaction.get("html")
    if not isinstance(files, list) or not isinstance(html, list):
        raise ValueError("事务产物清单格式非法")
    available = {str(path) for path in files}
    if raw_paths:
        selected: list[str] = []
        seen: set[str] = set()
        for raw in raw_paths:
            rel = _safe_rel_path(raw)
            if not rel or rel not in available:
                raise ValueError(f"请求下载的产物不在事务清单中: {raw!r}")
            if rel in seen:
                raise ValueError(f"产物路径重复: {rel}")
            seen.add(rel)
            selected.append(rel)
        return selected
    if len(html) == 1:
        return [str(html[0])]
    if "index.html" in available:
        return ["index.html"]
    raise ValueError(
        "页面包含多个 HTML，必须用 --path 指定目标: "
        + ", ".join(str(path) for path in html)
    )


def prepare_page_edit(
    node_id: str,
    *,
    paths: list[str] | None = None,
    work_dir: str = "",
    concurrency: int = DEFAULT_CONCURRENCY,
) -> dict[str, Any]:
    if concurrency < 1 or concurrency > 8:
        raise ValueError("concurrency 必须在 1–8 之间")
    transaction = create_page_transaction(node_id)
    selected = _select_paths(transaction, paths or [])
    root, cleanup_on_failure = _resolve_work_dir(work_dir)
    baseline_root = root / ".baseline"
    baseline_root.mkdir(parents=True, exist_ok=False)
    try:
        with ThreadPoolExecutor(max_workers=min(concurrency, len(selected))) as executor:
            futures = {
                executor.submit(
                    _download_one,
                    str(transaction["url"]),
                    rel,
                    baseline_root,
                ): rel
                for rel in selected
            }
            for future in as_completed(futures):
                future.result()
        for rel in selected:
            source = baseline_root / rel
            target = root / rel
            target.parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(source, target)
        baseline_hashes = {
            rel: hashlib.sha256((baseline_root / rel).read_bytes()).hexdigest()
            for rel in selected
        }
        (root / _MANIFEST_NAME).write_text(
            json.dumps(
                {
                    "transactionId": transaction["transactionId"],
                    "baseVersion": transaction["baseVersion"],
                    "paths": selected,
                    "baseline_sha256": baseline_hashes,
                },
                ensure_ascii=False,
                separators=(",", ":"),
            ),
            encoding="utf-8",
        )
    except Exception:
        if cleanup_on_failure:
            shutil.rmtree(root, ignore_errors=True)
        else:
            for child in root.iterdir():
                if child.is_dir():
                    shutil.rmtree(child, ignore_errors=True)
                else:
                    child.unlink(missing_ok=True)
        raise
    return {
        "transactionId": transaction["transactionId"],
        "baseVersion": transaction["baseVersion"],
        "work_dir": str(root),
        "paths": selected,
        "html_candidates": transaction["html"],
    }


def main() -> None:
    parser = argparse.ArgumentParser(add_help=False)
    parser.add_argument("--node-id", dest="node_id", default="")
    parser.add_argument("--path", dest="paths", action="append", default=[])
    parser.add_argument("--work-dir", dest="work_dir", default="")
    parser.add_argument(
        "--concurrency",
        dest="concurrency",
        type=int,
        default=DEFAULT_CONCURRENCY,
    )
    try:
        args, _unknown = parser.parse_known_args()
    except SystemExit:
        error_exit("参数解析失败")
    try:
        result = prepare_page_edit(
            args.node_id,
            paths=args.paths,
            work_dir=args.work_dir,
            concurrency=args.concurrency,
        )
    except HttpError as exc:
        error_exit(f"准备 Page 编辑失败: {exc}", traceid=exc.traceid)
    except (OSError, ValueError) as exc:
        error_exit(str(exc))
    safe_print(
        "KS_PAGE_EDIT_PREPARED "
        + json.dumps(result, ensure_ascii=False, separators=(",", ":"))
    )


if __name__ == "__main__":
    main()
