# -*- coding: utf-8 -*-
"""
database/_db_types.py —— database 品类内部共享的字段类型常量
"""

from __future__ import annotations

# Database 列/字段合法类型 key（PropertyConfig / PropertyValue 的 oneof 类型集合）。
# create_database / add_database_field / update_database_field /
# batch_add_database_records / batch_update_database_records
# 共用此白名单校验字段类型。新增列类型时**只改这一处**。
VALID_TYPE_KEYS = frozenset({
    "text", "number", "currency", "select", "multi_select",
    "date", "checkbox", "url", "email", "phone_number",
    "image", "attachment", "person",
})


def validate_properties(properties: object) -> dict:
    """校验并规范化 map<字段名, PropertyValue>；任一字段非法则整条拒绝。"""
    if not isinstance(properties, dict):
        return {}

    validated = {}
    for field_name, value in properties.items():
        if not isinstance(field_name, str) or not field_name.strip():
            return {}
        if not isinstance(value, dict):
            return {}

        type_keys = set(value.keys()) & VALID_TYPE_KEYS
        if len(type_keys) != 1:
            return {}

        type_key = next(iter(type_keys))
        validated[field_name.strip()] = {type_key: value[type_key]}

    return validated


def _iter_person_ids(people: object):
    """按序产出 `[{"id": "uid"}, ...]` 里的非空字符串 id（不负责去重）。"""
    if not isinstance(people, list):
        return
    for item in people:
        if not isinstance(item, dict):
            continue
        uid = item.get("id")
        if isinstance(uid, str) and uid.strip():
            yield uid.strip()


def collect_person_ids(properties: object) -> list[str]:
    """提取 properties 里所有 person 字段写入的成员 id（去重、保序）。

    写入结构为 `{"person": [{"id": "uid"}, ...]}`，见 params-reference.md
    §PropertyValue；`name` 由服务端回填，写入时不传。
    """
    if not isinstance(properties, dict):
        return []

    ids: list[str] = []
    seen: set[str] = set()
    for value in properties.values():
        if not isinstance(value, dict):
            continue
        for uid in _iter_person_ids(value.get("person")):
            if uid not in seen:
                seen.add(uid)
                ids.append(uid)
    return ids


def collect_record_person_ids(record: object) -> list[str]:
    """提取读回记录（get-record / query 的 result）里的成员 id（去重、保序）。

    读侧结构与写侧不同：记录是 `{"_id": rid, "<字段名>": <FieldValue>}`，person 的
    FieldValue 直接就是 `[{"id": "uid", "name": "..."}]`，没有 `{"person": ...}`
    这层包装（见 params-reference.md §FieldValue）。两种形态都兼容，避免上游换结构
    时静默退化成「一个 id 都读不到」。
    """
    if not isinstance(record, dict):
        return []

    ids: list[str] = []
    seen: set[str] = set()
    for value in record.values():
        people = value.get("person") if isinstance(value, dict) else value
        for uid in _iter_person_ids(people):
            if uid not in seen:
                seen.add(uid)
                ids.append(uid)
    return ids



