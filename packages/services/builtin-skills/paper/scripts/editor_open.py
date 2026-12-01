#!/usr/bin/env python3
# Copyright (c) 2026, Tencent Inc.
"""论文脚本共用的 editor_sdk 打开逻辑（库，无独立 CLI）。

行为：``get_pool_status(file_path=…)`` 在路径未打开时直接报错（不是空
列表），必须当成空池再扫全局。池中已有同路径实例时直接复用其 ``file_id``，
绝不能再调 ``open_file``；``open_with_existing`` 只按 file_id 字符串 key 匹配，
UUID 实例不会被路径 key 复用，叠开会夺走原实例的 ``file_path``。仅确认池中没有
同路径实例时才同步 ``open_file(wait=true)``。换学生副本前必须先 close 上一份。

主要入口：
  mcp(name, args, timeout=300) -> Any
      调 MCP 工具；内部走 localapi_http.mcp_call。

  resolve_file_id(file_path, kind="student") -> str
      按路径打开：pool 有则复用，没有则 open_file。
      kind=student 时先轮询 pool（见 wait_for_pooled_file_id），等宿主异步 present
      完成；轮询超时才警告并 open_file（无宿主 present 的环境，如本地调试）。

  wait_for_pooled_file_id(file_path, timeout=…) -> str
      轮询 pool，等宿主 present_files 异步打开的实例出现；超时返回空串。

  pooled_file_id(file_path) -> str
      只查询 pool，不打开文件；未打开时返回空串。

  snapshot_file_id(snapshot_path) -> str / pinned_file_id(file_path, pinned_id) -> str
      导出之后的步骤（apply / fill / 重拉 / run_roles）认 snapshot 里记的实例 id，
      不再按路径重新挑实例；该实例不在 pool 了就抛 DocumentNotOpenError。

  open_file_doc(file_path) -> str
      同步 open_file，导入完成后返回 file_id。

  close_file_doc(file_id, file_path=None, force=True)
      关掉一份已打开的文档。

  close_path_if_open(file_path)
      路径已在 pool 里则 force close。
"""
from __future__ import annotations
import ast
import json
import os
import re
import time
from pathlib import Path
from typing import Any
from localapi_http import mcp_call
_UUID_RE = re.compile(
    r"^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$"
)
def is_uuid_file_id(file_id: str) -> bool:
    return bool(_UUID_RE.fullmatch((file_id or "").strip()))
def norm_path(path: str) -> str:
    return str(Path(path).expanduser().resolve())
def unwrap_mcp_result(result: Any) -> Any:
    if not isinstance(result, dict):
        return result
    content = result.get("content")
    if not isinstance(content, list) or not content:
        return result
    first = content[0]
    if not isinstance(first, dict):
        return result
    text = first.get("text")
    if not isinstance(text, str) or not text:
        return result
    try:
        return json.loads(text)
    except json.JSONDecodeError:
        try:
            return ast.literal_eval(text)
        except (ValueError, SyntaxError):
            return {"raw": text}
def mcp(name: str, args: dict[str, Any], *, timeout: int = 300) -> Any:
    result = mcp_call(name, args, timeout=timeout)
    return unwrap_mcp_result(result)
def parse_pool_entries(data: Any) -> list[dict[str, Any]]:
    if isinstance(data, list):
        return [item for item in data if isinstance(item, dict)]
    if not isinstance(data, dict):
        return []
    for key in ("documents", "files", "pool", "items", "entries", "open_editors", "editors"):
        val = data.get(key)
        if isinstance(val, list):
            return [item for item in val if isinstance(item, dict)]
    if data.get("file_id"):
        return [data]
    return []
def _entry_path(entry: dict[str, Any]) -> str:
    fid = str(entry.get("file_id") or "")
    if fid and os.path.isabs(fid):
        try:
            return norm_path(fid)
        except (OSError, RuntimeError, ValueError):
            pass
    for key in ("file_path", "path", "absolute_path"):
        raw = entry.get(key)
        if isinstance(raw, str) and raw.strip():
            try:
                return norm_path(raw)
            except (OSError, RuntimeError, ValueError):
                continue
    return ""
def _pool_matches(entry: dict[str, Any], want: str) -> bool:
    fid = str(entry.get("file_id") or "")
    if not fid:
        return False
    if os.path.isabs(fid):
        try:
            if norm_path(fid) == want:
                return True
        except (OSError, RuntimeError, ValueError):
            pass
    return _entry_path(entry) == want
def _file_id_from_open(opened: Any, want: str) -> str:
    if isinstance(opened, dict):
        fid = str(opened.get("file_id") or "").strip()
        if fid:
            return fid
        raw = opened.get("raw")
        if isinstance(raw, str) and "file_id=" in raw:
            return raw.split("file_id=", 1)[1].strip().split()[0]
    if isinstance(opened, str):
        text = opened.strip()
        if "file_id=" in text:
            return text.split("file_id=", 1)[1].strip().split()[0]
        if text:
            return text
    return want
def _is_pool_miss(exc: BaseException) -> bool:
    msg = str(exc).lower()
    return "no editor open" in msg
def _is_document_not_open_error(exc: BaseException | str) -> bool:
    return "document is not open" in str(exc).lower()
class DocumentNotOpenError(RuntimeError):
    pass
def close_file_doc(file_id: str, *, file_path: str | None = None, force: bool = True) -> None:
    args: dict[str, Any] = {"file_id": file_id, "force": force}
    if file_path:
        args["file_path"] = norm_path(file_path)
    try:
        mcp("close_file", args)
        print(f"  closed file_id={file_id!r}", flush=True)
    except Exception as exc:
        print(f"  warning: close_file failed file_id={file_id!r}: {exc}", flush=True)
def close_path_if_open(file_path: str) -> None:
    want = norm_path(file_path)
    for entry in pool_entries_for_path(want):
        if not _pool_matches(entry, want):
            continue
        fid = str(entry.get("file_id") or "")
        if fid:
            close_file_doc(fid, file_path=want)
def _reuse_pool_file_id(file_id: str, want: str, *, kind: str) -> str:
    label = "present UUID" if is_uuid_file_id(file_id) else "pool path"
    print(f"  reuse {kind} {label} file_id={file_id!r} path={want}", flush=True)
    return file_id
def pool_entries_for_path(file_path: str) -> list[dict[str, Any]]:
    want = norm_path(file_path)
    pool = parse_pool_entries(mcp("get_pool_status", {}))
    return [entry for entry in pool if _pool_matches(entry, want)]
def snapshot_file_id(snapshot_path: str) -> str:
    try:
        with open(snapshot_path, encoding="utf-8") as handle:
            data = json.load(handle)
    except (OSError, ValueError):
        return ""
    return str(data.get("file_id") or "").strip() if isinstance(data, dict) else ""
def pinned_file_id(file_path: str, pinned_id: str) -> str:
    pinned = (pinned_id or "").strip()
    if not pinned:
        return ""
    pool = parse_pool_entries(mcp("get_pool_status", {}))
    if any(str(entry.get("file_id") or "") == pinned for entry in pool):
        return pinned
    want = norm_path(file_path)
    others = [
        str(entry.get("file_id") or "")
        for entry in pool
        if _pool_matches(entry, want)
    ]
    raise DocumentNotOpenError(
        f"导出时的编辑器实例 file_id={pinned!r} 已不在 editor_sdk pool"
        f"（同路径现有实例：{others or '无'}）。换实例后 paragraph_id 全部重新分配，"
        "不能沿用旧 snapshot；请重新 export 后再继续。"
    )
def open_file_doc(file_path: str) -> str:
    want = norm_path(file_path)
    opened = mcp(
        "open_file",
        {
            "file_path": want,
            "file_type": "doc",
            "wait": True,
            "open_with_existing": True,
        },
    )
    fid = _file_id_from_open(opened, want)
    if not is_uuid_file_id(fid):
        fid = pooled_file_id(want)
    if not fid:
        raise RuntimeError(f"open_file 后 pool 中仍找不到文档 path={want!r}: {opened!r}")
    return fid
def pooled_file_id(file_path: str) -> str:
    want = norm_path(file_path)
    matched = [
        item for item in pool_entries_for_path(want) if _pool_matches(item, want)
    ]
    uuid_hits = [
        item
        for item in matched
        if is_uuid_file_id(str(item.get("file_id") or ""))
    ]
    path_hits = [
        item
        for item in matched
        if not is_uuid_file_id(str(item.get("file_id") or ""))
    ]
    chosen = uuid_hits[0] if uuid_hits else (path_hits[0] if path_hits else None)
    return str(chosen.get("file_id") or "") if chosen else ""
def require_document_in_pool(file_id: str) -> None:
    try:
        mcp("doc_get_last_operable_pos", {"file_id": file_id})
    except RuntimeError as exc:
        if _is_document_not_open_error(exc) or _is_pool_miss(exc):
            raise DocumentNotOpenError(
                f"学生稿不在当前 editor_sdk pool（file_id={file_id!r}）。"
                "不要直接重试 apply；请重新打开文件、重拉 get_doc_content 并 export，"
                "生成新的 snapshot 后再 apply。"
            ) from exc
        raise
PRESENT_WAIT_SEC = 5.0
PRESENT_POLL_INTERVAL_SEC = 0.5
def wait_for_pooled_file_id(
    file_path: str,
    *,
    timeout: float = PRESENT_WAIT_SEC,
    interval: float = PRESENT_POLL_INTERVAL_SEC,
) -> str:
    raw = os.environ.get("PAPER_PRESENT_WAIT_SEC", "").strip()
    if raw:
        try:
            timeout = max(0.0, float(raw))
        except ValueError:
            pass
    deadline = time.monotonic() + timeout
    while True:
        found = pooled_file_id(file_path)
        if found:
            return found
        if time.monotonic() >= deadline:
            return ""
        time.sleep(interval)
def resolve_file_id(file_path: str, *, kind: str = "student") -> str:
    want = norm_path(file_path)
    if kind == "student":
        existing = wait_for_pooled_file_id(want)
    else:
        existing = pooled_file_id(want)
    if existing:
        return _reuse_pool_file_id(existing, want, kind=kind)
    if kind == "student":
        print(
            "warning: 等待超时，pool 中仍没有学生副本，改用 open_file。"
            "宿主已 present 却走到这里时，侧边栏会与脚本改动脱节；"
            "确认 present_files 已在导出前调用。",
            flush=True,
        )
    print(f"  open_file {kind} path={want}", flush=True)
    return open_file_doc(want)
