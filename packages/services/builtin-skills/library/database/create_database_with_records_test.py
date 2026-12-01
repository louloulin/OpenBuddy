#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""create_database_with_records 纯函数测试，不访问网络。"""

from __future__ import annotations

import sys
import unittest
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parent))

import create_database_with_records as subject  # noqa: E402


def _payload():
    return {
        "schema": {
            "title": "报名",
            "space_id": "space_1",
            "properties": {
                "姓名": {"text": ""},
                "部门": {"select": {"options": [{"text": "研发", "id": "rd"}]}},
            },
        },
        "records": [
            {"姓名": {"text": "甲"}, "部门": {"select": "rd"}},
            {"姓名": {"text": "乙"}, "部门": {"select": "rd"}},
        ],
    }


class CreateDatabaseWithRecordsTest(unittest.TestCase):
    def test_create_seed_and_read_back(self):
        responses = [
            {
                "id": "db_1",
                "spaceId": "space_1",
                "url": "https://database",
                "properties": [{"id": "field_1", "name": "姓名", "type": "text"}],
            },
            {
                "results": [
                    {"index": 0, "id": "row_1", "success": True},
                    {"index": 1, "id": "row_2", "success": True},
                ]
            },
            {"results": [{"_id": "row_1"}, {"_id": "row_2"}], "hasMore": False},
        ]
        with patch.object(subject, "_post", side_effect=responses) as post:
            result = subject.create_database_with_records(_payload())
        self.assertEqual(result["database_id"], "db_1")
        self.assertEqual(result["record_count"], 2)
        self.assertEqual(result["verified_count"], 2)
        self.assertEqual(
            [call.args[0] for call in post.call_args_list],
            [
                subject._PATH_CREATE_DATABASE,
                subject._PATH_BATCH_ADD_RECORDS,
                subject._PATH_QUERY_DATABASE,
            ],
        )

    def test_partial_batch_failure_reports_recovery_database(self):
        responses = [
            {
                "id": "db_1",
                "url": "https://database",
                "properties": [{"id": "field_1", "name": "姓名", "type": "text"}],
            },
            {
                "results": [
                    {"index": 0, "id": "row_1", "success": True},
                    {"index": 1, "success": False, "error": "bad row"},
                ]
            },
        ]
        with patch.object(subject, "_post", side_effect=responses):
            with self.assertRaises(subject.SeedDatabaseError) as caught:
                subject.create_database_with_records(_payload())
        self.assertEqual(caught.exception.database_id, "db_1")
        self.assertEqual(caught.exception.failed_indices, [1])

    def test_read_back_must_contain_every_created_record(self):
        responses = [
            {
                "id": "db_1",
                "url": "https://database",
                "properties": [{"id": "field_1", "name": "姓名", "type": "text"}],
            },
            {
                "results": [
                    {"index": 0, "id": "row_1", "success": True},
                    {"index": 1, "id": "row_2", "success": True},
                ]
            },
            {"results": [{"_id": "row_1"}], "hasMore": False},
        ]
        with patch.object(subject, "_post", side_effect=responses):
            with self.assertRaisesRegex(subject.SeedDatabaseError, "缺少 1 条"):
                subject.create_database_with_records(_payload())

    def test_rejects_empty_records_before_network(self):
        payload = _payload()
        payload["records"] = []
        with patch.object(subject, "_post") as post:
            with self.assertRaisesRegex(ValueError, "1–100"):
                subject.create_database_with_records(payload)
        post.assert_not_called()


if __name__ == "__main__":
    unittest.main()
