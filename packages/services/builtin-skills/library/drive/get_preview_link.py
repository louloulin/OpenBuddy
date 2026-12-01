#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Get a browser preview link for a drive node or one of its history versions."""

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

_PATH = "/space/api/agent/v1/preview-drive-file"


def main() -> None:
    parser = argparse.ArgumentParser(add_help=False)
    parser.add_argument("--node-id", dest="node_id", default="")
    parser.add_argument("--history-id", dest="history_id", default="")
    try:
        args, _unknown = parser.parse_known_args()
    except SystemExit:
        error_exit("failed to parse arguments")

    node_id = (args.node_id or "").strip()
    if not node_id:
        error_exit("--node-id is required")

    body = {"nodeId": node_id}
    history_id = (args.history_id or "").strip()
    if history_id:
        body["historyId"] = history_id

    try:
        data = unwrap_data(http_request("POST", _PATH, body=body, timeout=15.0))
    except HttpError as e:
        error_exit(f"failed to get preview link: {e}")

    url = (data.get("url") or "").strip()
    if not url:
        error_exit("web archive preview is not supported yet" if data.get("htmlPack") else "the server returned an empty preview link")

    out = {
        "node_id": node_id,
        "history_id": history_id,
        "ext": (data.get("ext") or "").strip(),
        "preview_url": url,
    }
    safe_print("KS_DRIVE_PREVIEW " + json.dumps(out, ensure_ascii=False, separators=(",", ":")))
    safe_print(f"KS_USER_REPLY\tPreview link (short-lived): {url}")


if __name__ == "__main__":
    main()
