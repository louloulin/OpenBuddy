#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""创建 Database、批量写入初始记录并读回核验。"""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path
from typing import Any

_DATABASE_DIR = Path(__file__).resolve().parent
_LIB_DIR = _DATABASE_DIR.parent
for _path in (str(_DATABASE_DIR), str(_LIB_DIR)):
    if _path not in sys.path:
        sys.path.insert(0, _path)

from _common import HttpError, error_exit, http_request, safe_print, unwrap_data  # noqa: E402
from _db_types import validate_properties  # noqa: E402
from create_database import _validate_properties  # noqa: E402

_PATH_CREATE_DATABASE = "/space/api/agent/v1/create-database"
_PATH_BATCH_ADD_RECORDS = "/space/api/agent/v1/batch-add-records"
_PATH_QUERY_DATABASE = "/space/api/agent/v1/query-database"
_PATH_NODE_INFO = "/space/api/agent/v1/node-info"


class SeedDatabaseError(Exception):
    def __init__(
        self,
        message: str,
        *,
        database_id: str = "",
        failed_indices: list[int] | None = None,
    ) -> None:
        super().__init__(message)
        self.database_id = database_id
        self.failed_indices = failed_indices or []


def _post(path: str, body: dict[str, Any], *, timeout: float = 15.0) -> dict[str, Any]:
    return unwrap_data(http_request("POST", path, body=body, timeout=timeout))


def _validate_payload(payload: dict[str, Any]) -> tuple[dict[str, Any], list[dict[str, Any]]]:
    schema = payload.get("schema")
    if not isinstance(schema, dict):
        raise ValueError("schema 缺失或格式非法")
    validated_props = _validate_properties(schema.get("properties", []))
    if isinstance(validated_props, str):
        raise ValueError(validated_props)
    if not validated_props:
        raise ValueError("properties 校验后为空")

    records = payload.get("records")
    if not isinstance(records, list) or not 1 <= len(records) <= 100:
        raise ValueError("records 必须包含 1–100 个对象")
    validated_records: list[dict[str, Any]] = []
    for index, record in enumerate(records):
        if not isinstance(record, dict):
            raise ValueError(f"records[{index}] 必须是对象")
        validated = validate_properties(record)
        if not validated:
            raise ValueError(f"records[{index}] 校验后为空，无有效字段")
        validated_records.append(validated)

    create_body: dict[str, Any] = {"properties": validated_props}
    for input_key, output_key in (
        ("title", "title"),
        ("space_id", "spaceId"),
        ("parent_id", "parentId"),
    ):
        value = schema.get(input_key)
        if isinstance(value, str) and value.strip():
            create_body[output_key] = value.strip()
    return create_body, validated_records


def create_database_with_records(payload: dict[str, Any]) -> dict[str, Any]:
    create_body, records = _validate_payload(payload)
    created = _post(_PATH_CREATE_DATABASE, create_body)
    database_id = str(created.get("id") or "").strip()
    if not database_id:
        raise SeedDatabaseError("创建响应缺少 database_id")
    authoritative_properties = created.get("properties")
    if not isinstance(authoritative_properties, list):
        raise SeedDatabaseError(
            "创建响应缺少权威 properties",
            database_id=database_id,
        )

    url = str(created.get("url") or "").strip()
    if not url:
        try:
            info = _post(_PATH_NODE_INFO, {"nodeId": database_id}, timeout=10.0)
            url = str((info.get("node") or {}).get("url") or "").strip()
        except HttpError:
            url = ""

    try:
        added = _post(
            _PATH_BATCH_ADD_RECORDS,
            {"databaseId": database_id, "records": records},
        )
    except HttpError as exc:
        raise SeedDatabaseError(
            f"批量写入失败: {exc}",
            database_id=database_id,
        ) from exc
    results = added.get("results")
    if not isinstance(results, list) or len(results) != len(records):
        raise SeedDatabaseError("批量写入结果数量异常", database_id=database_id)

    failed_indices: list[int] = []
    record_ids: list[str] = []
    for index, item in enumerate(results):
        if not isinstance(item, dict) or item.get("success") is not True:
            failed_indices.append(index)
            continue
        record_id = str(item.get("id") or "").strip()
        if not record_id:
            failed_indices.append(index)
            continue
        record_ids.append(record_id)
    if failed_indices:
        raise SeedDatabaseError(
            "部分初始记录写入失败",
            database_id=database_id,
            failed_indices=failed_indices,
        )

    try:
        queried = _post(
            _PATH_QUERY_DATABASE,
            {"databaseId": database_id, "pageSize": 100},
        )
    except HttpError as exc:
        raise SeedDatabaseError(
            f"读回核验失败: {exc}",
            database_id=database_id,
        ) from exc
    rows = queried.get("results")
    if not isinstance(rows, list):
        raise SeedDatabaseError("读回结果格式非法", database_id=database_id)
    read_ids = {
        str(row.get("_id") or "").strip()
        for row in rows
        if isinstance(row, dict) and str(row.get("_id") or "").strip()
    }
    missing = [record_id for record_id in record_ids if record_id not in read_ids]
    if missing:
        raise SeedDatabaseError(
            f"读回核验缺少 {len(missing)} 条记录",
            database_id=database_id,
        )

    return {
        "database_id": database_id,
        "space_id": str(created.get("spaceId") or created.get("space_id") or "").strip(),
        "property_count": len(create_body["properties"]),
        "properties": authoritative_properties,
        "record_count": len(record_ids),
        "verified_count": len(record_ids),
        "url": url,
    }


def _read_payload(args: argparse.Namespace) -> dict[str, Any]:
    if args.input:
        raw = Path(args.input).read_text(encoding="utf-8")
    elif args.stdin:
        raw = sys.stdin.read()
    else:
        return {}
    data = json.loads(raw)
    return data if isinstance(data, dict) else {}


def main() -> None:
    parser = argparse.ArgumentParser(add_help=False)
    parser.add_argument("--input", default="")
    parser.add_argument("--stdin", action="store_true")
    try:
        args, _unknown = parser.parse_known_args()
    except SystemExit:
        error_exit("参数解析失败")

    try:
        payload = _read_payload(args)
        if not payload:
            raise ValueError("输入 JSON 为空或格式非法")
        result = create_database_with_records(payload)
    except SeedDatabaseError as exc:
        error_payload: dict[str, Any] = {"error": str(exc)}
        if exc.database_id:
            error_payload["database_id"] = exc.database_id
        if exc.failed_indices:
            error_payload["failed_indices"] = exc.failed_indices
        safe_print(json.dumps(error_payload, ensure_ascii=False, separators=(",", ":")))
        return
    except HttpError as exc:
        error_exit(f"创建数据库请求失败: {exc}", traceid=exc.traceid)
    except (OSError, UnicodeError, ValueError, json.JSONDecodeError) as exc:
        error_exit(str(exc))

    safe_print(
        "KS_DATABASE_SEEDED "
        + json.dumps(result, ensure_ascii=False, separators=(",", ":"))
    )
    link_suffix = f"，点击查看：{result['url']}" if result.get("url") else ""
    safe_print(
        f"KS_USER_REPLY\t数据表已创建并写入 {result['record_count']} 条初始记录{link_suffix}"
    )


if __name__ == "__main__":
    main()
