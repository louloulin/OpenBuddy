#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Set a page's public scope; use unpublish_page.py to take it offline."""

from __future__ import annotations

import argparse
import json
import sys
from collections.abc import Mapping
from pathlib import Path

_LIB_DIR = Path(__file__).resolve().parents[1]
if str(_LIB_DIR) not in sys.path:
    sys.path.insert(0, str(_LIB_DIR))

from _common import HttpError, error_exit, http_request, safe_print  # noqa: E402

API_PATH = "/space/api/agent/v1/set-public-scope"

_VALID_SCOPES = ("org_only", "org_and_public")

_SCOPE_LABEL = {
    "org_only": "organization only",
    "org_and_public": "organization and public internet",
}


def _post_envelope(body: dict, *, timeout: float = 30.0) -> dict:
    return http_request("POST", API_PATH, body=body, timeout=timeout)


def main() -> None:
    parser = argparse.ArgumentParser(add_help=False)
    parser.add_argument("--node-id", dest="node_id", default="")
    parser.add_argument("--scope", dest="scope", default="")
    try:
        args, _unknown = parser.parse_known_args()
    except SystemExit:
        error_exit("failed to parse arguments")

    node_id = (args.node_id or "").strip()
    if not node_id:
        error_exit("node_id is required")

    scope = (args.scope or "").strip()
    if scope not in _VALID_SCOPES:
        error_exit("scope must be org_only or org_and_public")

    body = {"nodeId": node_id, "scope": scope}

    try:
        envelope = _post_envelope(body)
    except HttpError as e:
        error_exit(f"failed to set the public scope: {e}", traceid=e.traceid)

    safe_print(json.dumps(envelope, ensure_ascii=False, separators=(",", ":")))

    code = envelope.get("code", envelope.get("retcode"))
    if code in (0, "0", "OK", "ok"):
        safe_print(f"KS_PAGE_SCOPE\t{scope}")
        safe_print(f"KS_USER_REPLY\tPage visibility is now {_SCOPE_LABEL[scope]}.")


if __name__ == "__main__":
    main()
