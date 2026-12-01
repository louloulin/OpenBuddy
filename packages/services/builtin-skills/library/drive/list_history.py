#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""List drive-file history versions by node ID with marker pagination."""

from __future__ import annotations

import argparse
import json
import sys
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

_PATH = "/space/api/agent/v1/list-drive-history"
_DEFAULT_LIMIT = 20
_MAX_LIMIT = 100


def main() -> None:
    parser = argparse.ArgumentParser(add_help=False)
    parser.add_argument("--node-id", dest="node_id", default="")
    parser.add_argument("--marker", dest="marker", default="")
    parser.add_argument("--limit", dest="limit", default=str(_DEFAULT_LIMIT))
    try:
        args, _unknown = parser.parse_known_args()
    except SystemExit:
        error_exit("failed to parse arguments")

    node_id = (args.node_id or "").strip()
    if not node_id:
        error_exit("--node-id is required")
    try:
        limit = int(str(args.limit).strip() or str(_DEFAULT_LIMIT))
    except ValueError:
        error_exit("--limit must be a positive integer")
    if limit < 1:
        error_exit("--limit must be a positive integer")
    limit = min(limit, _MAX_LIMIT)

    body = {"nodeId": node_id, "limit": limit}
    marker = (args.marker or "").strip()
    if marker:
        body["marker"] = marker

    try:
        data = unwrap_data(http_request("POST", _PATH, body=body, timeout=15.0))
    except HttpError as e:
        error_exit(f"failed to list history versions: {e}")

    items = []
    for it in data.get("contents") or []:
        if not isinstance(it, dict):
            continue
        items.append({
            "history_id": str(it.get("id") or ""),
            "version": it.get("version") or 0,
            "name": it.get("name") or "",
            "size": it.get("size") or 0,
            "creation_time": it.get("creation_time") or "",
            "created_by": it.get("created_by") or "",
            "is_latest": bool(it.get("is_latest_version")),
        })

    out = {
        "node_id": node_id,
        "total_num": data.get("total_num"),
        "has_more": bool(data.get("has_more")),
        "next_marker": data.get("next_marker") or "",
        "items": items,
    }
    safe_print("KS_DRIVE_HISTORY " + json.dumps(out, ensure_ascii=False, separators=(",", ":")))


if __name__ == "__main__":
    main()
