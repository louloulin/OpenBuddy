#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""增量更新 Database 中的 1–100 条记录。"""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

_SELF_DIR = Path(__file__).resolve().parent
_LIB_DIR = _SELF_DIR.parent
for _path in (str(_SELF_DIR), str(_LIB_DIR)):
    if _path not in sys.path:
        sys.path.insert(0, _path)

from _common import (  # noqa: E402
    HttpError,
    error_exit,
    http_request,
    mention_confirm_hint,
    safe_print,
    unwrap_data,
)
from _db_types import (  # noqa: E402
    collect_person_ids,
    collect_record_person_ids,
    validate_properties,
)

_PATH_BATCH_UPDATE_RECORDS = "/space/api/agent/v1/batch-update-records"
_PATH_GET_RECORD = "/space/api/agent/v1/get-record"


def db_post(url: str, body: dict, *, timeout: float = 30.0) -> dict:
    """发送 Database POST 请求并解包业务信封。"""
    return unwrap_data(http_request("POST", url, body=body, timeout=timeout))


def _read_existing_person_ids(
    database_id: str, record_id: str, person_fields: list[str],
) -> dict[str, set[str]] | None:
    """按待写入的人员列读回旧值；无法核实差集时返回 None，禁止退化为全量通知。"""
    try:
        data = db_post(
            _PATH_GET_RECORD,
            {"databaseId": database_id, "recordId": record_id},
            timeout=15.0,
        )
    except HttpError:
        return None
    record = data.get("result") if isinstance(data, dict) else None
    if not isinstance(record, dict) or record.get("_id") != record_id:
        return None
    existing: dict[str, set[str]] = {}
    for field in person_fields:
        people = record.get(field)
        if isinstance(people, dict) and "person" in people:
            people = people["person"]
        # get-record 会省略空字段或返回 null；非空但不符合契约的值不能静默当空。
        if people is None:
            people = []
        if not isinstance(people, list) or any(
            not isinstance(person, dict) or not isinstance(person.get("id"), str)
            or not person["id"].strip() for person in people
        ):
            return None
        existing[field] = set(collect_record_person_ids({field: people}))
    return existing


def _read_input(args: argparse.Namespace) -> dict:
    if args.stdin:
        try:
            raw = sys.stdin.read()
            data = json.loads(raw) if raw and raw.strip() else None
        except (OSError, IOError, json.JSONDecodeError):
            return {}
        return data if isinstance(data, dict) else {}

    database_id = (args.database_id or "").strip()
    records_raw = (args.records or "").strip()
    if not database_id or not records_raw:
        return {}
    try:
        records = json.loads(records_raw)
    except json.JSONDecodeError:
        return {}
    return {"database_id": database_id, "records": records}


def main() -> None:
    parser = argparse.ArgumentParser(add_help=False)
    parser.add_argument("--database-id", dest="database_id", default="")
    parser.add_argument("--records", default="")
    parser.add_argument("--stdin", action="store_true")
    try:
        args, _ = parser.parse_known_args()
    except SystemExit:
        error_exit("参数解析失败")

    data = _read_input(args)
    if not data:
        error_exit("输入 JSON 为空或格式非法")

    database_id = data.get("database_id")
    if not isinstance(database_id, str) or not database_id.strip():
        error_exit("database_id 缺失")

    records = data.get("records")
    if not isinstance(records, list) or not 1 <= len(records) <= 100:
        error_exit("records 必须包含 1–100 个对象")

    validated_records = []
    for index, record in enumerate(records):
        if not isinstance(record, dict):
            error_exit(f"records[{index}] 必须是对象")

        record_id = record.get("record_id")
        if not isinstance(record_id, str) or not record_id.strip():
            error_exit(f"records[{index}].record_id 缺失")

        properties = validate_properties(record.get("properties"))
        if not properties:
            error_exit(f"records[{index}].properties 校验后为空，无有效字段")

        validated_records.append(
            {"recordId": record_id.strip(), "properties": properties}
        )

    # 提交前按单元格计算差集；旧值无法确认时停止，保留可重试的写入前基线。
    added_by_index: dict[int, list[str]] = {}
    for index, record in enumerate(validated_records):
        fields = {
            field: ids for field, value in record["properties"].items()
            if (ids := collect_person_ids({field: value}))
        }
        if not fields:
            continue
        existing = _read_existing_person_ids(database_id.strip(), record["recordId"], list(fields))
        if existing is None:
            error_exit("无法确认记录的原有人员，未提交、未授权、未通知；请重新读取记录后重试")
        added_by_index[index] = [
            uid for field, ids in fields.items() for uid in ids if uid not in existing[field]
        ]

    body = {"databaseId": database_id.strip(), "records": validated_records}
    try:
        response = db_post(
            _PATH_BATCH_UPDATE_RECORDS, body, timeout=15.0
        )
    except HttpError as exc:
        error_exit(f"批量更新记录请求失败: {exc}", traceid=exc.traceid)

    # 成功信封也可能包含逐条失败；仅使用明确成功且索引、记录 ID 匹配的结果。
    person_ids: list[str] = []
    results = response.get("results") if isinstance(response, dict) else None
    for result in results if isinstance(results, list) else []:
        if not isinstance(result, dict) or result.get("success") is not True:
            continue
        index = result.get("index")
        if type(index) is not int or index not in added_by_index:
            continue
        if result.get("id") == validated_records[index]["recordId"]:
            person_ids.extend(added_by_index[index])
    person_ids = list(dict.fromkeys(person_ids))
    if person_ids and isinstance(response, dict):
        response["_mentionHint"] = mention_confirm_hint(database_id.strip(), person_ids)

    safe_print(json.dumps(response, ensure_ascii=False))


if __name__ == "__main__":
    main()
