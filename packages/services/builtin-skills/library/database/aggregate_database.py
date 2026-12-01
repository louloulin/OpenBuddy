#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Aggregate a database with count/sum/avg/max/min and optional filter/groupBy."""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

_LIB_DIR = Path(__file__).resolve().parents[1]
if str(_LIB_DIR) not in sys.path:
    sys.path.insert(0, str(_LIB_DIR))

from _common import HttpError, error_exit, http_request, safe_print, unwrap_data  # noqa: E402

_PATH_AGGREGATE_DATABASE = "/space/api/agent/v1/aggregate-database"


def db_post(url: str, body: dict, *, timeout: float = 30.0) -> dict:
    """Send a database POST request and unwrap its response envelope."""
    return unwrap_data(http_request("POST", url, body=body, timeout=timeout))


def main() -> None:
    parser = argparse.ArgumentParser(add_help=False)
    parser.add_argument("--database-id", dest="database_id", default="")
    parser.add_argument("--aggregates", dest="aggregates", default="")
    try:
        args, _ = parser.parse_known_args()
    except SystemExit:
        error_exit("failed to parse arguments")

    database_id = (args.database_id or "").strip()
    if not database_id:
        error_exit("database_id is required")

    raw = (args.aggregates or "").strip()
    if not raw:
        error_exit("aggregates is required")
    try:
        aggregates = json.loads(raw)
    except json.JSONDecodeError as e:
        error_exit(f"aggregates is not valid JSON: {e}")
    if not isinstance(aggregates, list) or not aggregates:
        error_exit("aggregates must be a non-empty array")

    body = {
        "databaseId": database_id,
        "aggregates": aggregates,
    }

    try:
        data = db_post(_PATH_AGGREGATE_DATABASE, body, timeout=30.0)
    except HttpError as e:
        error_exit(f"database aggregation failed: {e}", traceid=e.traceid)

    output = {
        "database_id": database_id,
        "results": data.get("results", []),
    }
    safe_print(json.dumps(output, ensure_ascii=False))


if __name__ == "__main__":
    main()
