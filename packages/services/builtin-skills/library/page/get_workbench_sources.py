#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""读取与 Page 事务 baseVersion 一致的私有源码；不向 stdout 输出源码。

用法：get_workbench_sources.py --node-id <id> --base-version <n> --out-dir <private_dir>
版本不一致时不写文件，调用方必须丢弃本轮基线，重新开启事务再读取。
"""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

_LIB_DIR = Path(__file__).resolve().parents[1]
if str(_LIB_DIR) not in sys.path:
    sys.path.insert(0, str(_LIB_DIR))

from _common import HttpError, error_exit, http_request, safe_print, unwrap_data  # noqa: E402

API_PATH = "/space/api/agent/v1/workbench-sources"


def main() -> None:
    parser = argparse.ArgumentParser(add_help=False)
    parser.add_argument("--node-id", default="")
    parser.add_argument("--base-version", type=int)
    parser.add_argument("--out-dir", default="")
    try:
        args, _unknown = parser.parse_known_args()
    except SystemExit:
        error_exit("参数解析失败")
    node_id = args.node_id.strip()
    if not node_id or args.base_version is None or not args.out_dir.strip():
        error_exit("node-id、base-version 和 out-dir 必须提供")

    try:
        data = unwrap_data(http_request("POST", API_PATH, body={"pageId": node_id}, timeout=30.0))
    except HttpError as e:
        error_exit(f"读取工作台源码失败: {e}", traceid=e.traceid)

    version = data.get("version")
    if isinstance(version, bool) or not isinstance(version, int):
        error_exit("源码响应缺少有效 version")
    if version != args.base_version:
        error_exit("源码版本与事务基线不一致；丢弃本轮临时目录，重新开启事务并读取源码")
    sources = data.get("sources")
    if not isinstance(sources, dict) or any(not isinstance(sources.get(name), str) for name in ("backend.js", "workbench.json")):
        error_exit("源码响应缺少 backend.js 或 workbench.json")

    raw_dir = args.out_dir.strip()
    if sys.platform == "win32" and len(raw_dir) >= 3 and raw_dir[0] == "/" and raw_dir[1].isalpha() and raw_dir[2] == "/":
        raw_dir = raw_dir[1] + ":" + raw_dir[2:]
    out_dir = Path(raw_dir).expanduser()
    try:
        out_dir.mkdir(parents=True, exist_ok=True)
        # Only these fixed private files are accepted; server keys are not paths.
        for name in ("backend.js", "workbench.json"):
            (out_dir / name).write_text(sources[name], encoding="utf-8")
    except (OSError, UnicodeError):
        error_exit("无法保存工作台私有源码，请使用本轮独立临时目录")

    safe_print("KS_WORKBENCH_SOURCES\t" + json.dumps({"version": version, "files": ["backend.js", "workbench.json"]}, separators=(",", ":")))


if __name__ == "__main__":
    main()
