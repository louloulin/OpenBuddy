#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
page/upload_page_artifact.py —— 把本地改动文件上传到 Page 事务工作区

用法：
    python3 page/upload_page_artifact.py \\
      --transaction-id "<tx_id>" --path "index.html" --file /tmp/edit/index.html

约定:
    - --path 必须是产物相对路径，禁止绝对路径 / ..
    - --file 必须是已存在的本地文件；不要上传 .baseline/ 下的副本
    - 单文件上限 50 MiB，与 import_html.py 对齐
    - --target backend：私有上传，仅 backend.js（10 MiB）/ workbench.json（256 KiB）
      脚本计算 sha256/size，携带响应的签名 headers；不输出上传 URL 或请求头
"""

from __future__ import annotations

import argparse
import hashlib
import sys
import urllib.error
import urllib.request
from pathlib import Path

_LIB_DIR = Path(__file__).resolve().parents[1]
if str(_LIB_DIR) not in sys.path:
    sys.path.insert(0, str(_LIB_DIR))

from _common import (  # noqa: E402
    HttpError,
    error_exit,
    http_request,
    safe_print,
    unwrap_data,
)

API_PATH = "/space/api/agent/v1/get-page-upload-url"
MAX_UPLOAD_BYTES = 50 * 1024 * 1024
MAX_BACKEND_BYTES = {"backend.js": 10 * 1024 * 1024, "workbench.json": 256 * 1024}
PUT_TIMEOUT = 60


def _safe_rel_path(raw: str) -> str:
    path = (raw or "").replace("\\", "/").strip()
    if not path or path.startswith("/") or "\x00" in path:
        return ""
    parts = [p for p in path.split("/") if p not in ("", ".")]
    if not parts or any(p == ".." for p in parts):
        return ""
    return "/".join(parts)


def _normalize_msys_path(p: str) -> str:
    if sys.platform == "win32" and len(p) >= 3 and p[0] == "/" and p[1].isalpha() and p[2] == "/":
        return p[1] + ":" + p[2:]
    return p


def _is_baseline_file(path: Path) -> bool:
    return ".baseline" in path.parts


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def _put_to_cos(upload_url: str, body: bytes, headers: dict[str, str], *, private: bool = False) -> bool:
    """预签名 URL 自带鉴权；不注入 WorkBuddy 头，也不把 URL 写进错误文案。"""
    if not upload_url or not body:
        return False
    try:
        req = urllib.request.Request(url=upload_url, data=body, headers=headers, method="PUT")
        open_url = urllib.request.build_opener(_NoRedirect()).open if private else urllib.request.urlopen
        with open_url(req, timeout=PUT_TIMEOUT) as resp:
            return 200 <= getattr(resp, "status", 200) < 300
    except (
        urllib.error.HTTPError,
        urllib.error.URLError,
        TimeoutError,
        OSError,
        ValueError,
    ):
        return False
    except Exception:  # noqa: BLE001
        return False


def upload_artifact(
    transaction_id: str,
    path: str,
    file_path: str,
    *,
    target: str = "frontend",
) -> int:
    """校验并上传一个事务产物，成功返回字节数。"""
    tx_id = (transaction_id or "").strip()
    rel = _safe_rel_path(path)
    file_arg = (file_path or "").strip()
    if not tx_id:
        raise ValueError("transaction_id 缺失")
    if not rel:
        raise ValueError("path 缺失或非法")
    if not file_arg:
        raise ValueError("file 缺失")
    if target not in ("frontend", "backend"):
        raise ValueError("target 仅支持 frontend/backend")
    private = target == "backend"
    if private and rel not in MAX_BACKEND_BYTES:
        raise ValueError("后端只支持 backend.js 和 workbench.json")

    local = Path(_normalize_msys_path(file_arg)).expanduser()
    try:
        local = local.resolve()
    except OSError:
        raise ValueError("本地文件路径无效")
    if not local.is_file():
        raise ValueError("本地文件不存在")
    if _is_baseline_file(local):
        raise ValueError("禁止上传 .baseline 副本")

    try:
        size = local.stat().st_size
    except OSError:
        raise ValueError("无法读取本地文件")
    if size <= 0:
        raise ValueError("文件为空")
    max_bytes = MAX_BACKEND_BYTES[rel] if private else MAX_UPLOAD_BYTES
    if size > max_bytes:
        raise ValueError("文件超出大小上限")

    try:
        body = local.read_bytes()
    except OSError:
        raise ValueError("读取本地文件失败")
    if len(body) != size:
        raise ValueError("读取本地文件失败")

    upload_request = {"transactionId": tx_id, "path": rel}
    if private:
        upload_request.update(target="backend", sha256=hashlib.sha256(body).hexdigest(), size=len(body))
    data = unwrap_data(
        http_request(
            "POST",
            API_PATH,
            body=upload_request,
            timeout=15.0,
        )
    )

    upload_url = str(data.get("uploadUrl") or "").strip()
    method = str(data.get("method") or "PUT").strip().upper() or "PUT"
    if not upload_url:
        raise ValueError("上传凭证响应缺少 uploadUrl")
    if method != "PUT":
        raise ValueError("不支持的上传方法")
    headers = data.get("headers", {})
    if not isinstance(headers, dict) or any(not isinstance(k, str) or not isinstance(v, str) for k, v in headers.items()):
        raise ValueError("上传凭证响应的 headers 无效")
    if private and not headers:
        raise ValueError("私有上传响应缺少签名请求头")

    if not _put_to_cos(upload_url, body, headers, private=private):
        raise ValueError("上传产物失败")
    return len(body)


def main() -> None:
    parser = argparse.ArgumentParser(add_help=False)
    parser.add_argument("--transaction-id", dest="transaction_id", default="")
    parser.add_argument("--path", dest="path", default="")
    parser.add_argument("--file", dest="file", default="")
    parser.add_argument("--target", choices=("frontend", "backend"), default="frontend")
    try:
        args, _unknown = parser.parse_known_args()
    except SystemExit:
        error_exit("参数解析失败")

    try:
        size = upload_artifact(
            args.transaction_id,
            args.path,
            args.file,
            target=args.target,
        )
    except HttpError as e:
        error_exit(f"获取 Page 上传 URL 失败: {e}", traceid=e.traceid)
    except ValueError as e:
        error_exit(str(e))

    safe_print(f"KS_PAGE_UPLOAD\t{_safe_rel_path(args.path)}\t{size}")


if __name__ == "__main__":
    main()
