#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""@人授权/通知链路的纯函数单测：不访问网络，HTTP 全部打桩。

覆盖四块判定逻辑：
    - _db_types.collect_person_ids：去重、保序、非 dict / 非 list / 空 id 边界
    - manage/mention_confirm.py 分层确认：need_grant 计算、mode / requiresConfirmation 输出、
      需要授权但未带 --user-confirmed 时中止且不做任何写操作
    - doc/submit_doc_edit.py：更新及插入删除替换仅通知新增人员，基线错误时不提交
    - database/batch_update_database_records.py：按单元格预读差集，旧值不可读时不提交，
      仅成功写入记录的新增人员进入 _mentionHint
"""

from __future__ import annotations

import io
import json
import sys
import unittest
from contextlib import redirect_stdout
from pathlib import Path
from unittest import mock

_SELF_DIR = Path(__file__).resolve().parent
_LIB_DIR = _SELF_DIR.parent
_DB_DIR = _LIB_DIR / "database"
for _path in (str(_SELF_DIR), str(_LIB_DIR), str(_DB_DIR)):
    if _path not in sys.path:
        sys.path.insert(0, _path)

import batch_update_database_records  # noqa: E402
import mention_confirm  # noqa: E402
from _common import HttpError  # noqa: E402
from _db_types import collect_person_ids, collect_record_person_ids  # noqa: E402


def _envelope(data):
    return {"code": 0, "data": data}


def _person(*uids):
    """写侧 PropertyValue：{"person": [{"id": "u1"}]}。"""
    return {"person": [{"id": uid} for uid in uids]}


def _record(*uids, field="负责人"):
    """读侧记录：{"_id": rid, "<字段名>": [{"id": "u1", "name": "..."}]}。"""
    return {"_id": "r1", field: [{"id": uid, "name": "姓名"} for uid in uids]}


class CollectPersonIdsTest(unittest.TestCase):
    """写入 properties -> 人员 id 列表（去重、保序、脏数据边界）。"""

    def test_dedup_and_keep_order(self):
        props = {
            "负责人": _person("u2", "u1"),
            "成员": _person("u1", "u3", "u2"),
        }
        self.assertEqual(collect_person_ids(props), ["u2", "u1", "u3"])

    def test_non_dict_properties(self):
        for props in (None, "", 123, [], ["u1"], {"负责人": "u1"}):
            self.assertEqual(collect_person_ids(props), [], msg=repr(props))
        self.assertEqual(collect_person_ids({}), [])

    def test_person_not_list_or_item_not_dict(self):
        self.assertEqual(collect_person_ids({"a": {"person": "u1"}}), [])
        self.assertEqual(collect_person_ids({"a": {"person": ["u1", {"id": "u2"}]}}), ["u2"])
        self.assertEqual(collect_person_ids({"a": {"text": [{"id": "u1"}]}}), [])

    def test_skip_blank_and_non_string_ids(self):
        props = {
            "a": {"person": [
                {"id": "  "},
                {"id": 123},
                {"id": None},
                {},
                {"name": "张三"},
                {"id": " u1 "},
                {"id": ""},
            ]},
        }
        self.assertEqual(collect_person_ids(props), ["u1"])

    def test_non_person_fields_are_ignored(self):
        props = {"标题": {"text": "x"}, "负责人": _person("u1"), "数量": {"number": 1}}
        self.assertEqual(collect_person_ids(props), ["u1"])


class CollectRecordPersonIdsTest(unittest.TestCase):
    """读回记录（get-record result）-> 人员 id：读侧是 FieldValue，没有 person 包装。"""

    def test_field_value_shape(self):
        record = {
            "_id": "r1",
            "负责人": [{"id": "u1", "name": "张三"}, {"id": "u2", "name": "李四"}],
            "标题": "任务",
            "完成": True,
            "成员": None,
        }
        self.assertEqual(collect_record_person_ids(record), ["u1", "u2"])

    def test_dedup_across_fields_and_keeps_order(self):
        record = {
            "负责人": [{"id": "u2", "name": "b"}],
            "成员": [{"id": "u2", "name": "b"}, {"id": "u1", "name": "a"}],
        }
        self.assertEqual(collect_record_person_ids(record), ["u2", "u1"])

    def test_tolerates_property_value_shape(self):
        record = {"负责人": _person("u1", "u2")}
        self.assertEqual(collect_record_person_ids(record), ["u1", "u2"])

    def test_non_dict_and_junk(self):
        for record in (None, "", 12, [], {"_id": "r1", "负责人": "u1"}):
            self.assertEqual(collect_record_person_ids(record), [], msg=repr(record))
        self.assertEqual(collect_record_person_ids({}), [])
        self.assertEqual(
            collect_record_person_ids({"成员": ["u1", {"id": " "}, {"name": "x"}, {"id": 1}]}),
            [],
        )


class MentionConfirmTest(unittest.TestCase):
    """分层确认：谁需要授权由代码判定，未确认时不能有任何写操作。"""

    def _http(
        self,
        collaborators=None,
        grant_error_for=(),
        notify_error=False,
        notice_data=None,
        my_role="admin",
        truncated=False,
    ):
        calls = []

        def fake(method, path, *, params=None, body=None, timeout=30.0, extra_headers=None):
            calls.append((path, dict(body or {})))
            if path == mention_confirm.COLLABORATORS_PATH:
                return _envelope({
                    "myRole": my_role,
                    "truncated": truncated,
                    "collaborators": collaborators or [],
                })
            if path == mention_confirm.SET_PERMISSION_PATH:
                if body["uid"] in grant_error_for:
                    raise HttpError("grant failed", error_code="E_GRANT")
                return _envelope({})
            if path == mention_confirm.NOTICE_PATH:
                if notify_error:
                    raise HttpError("notify failed", error_code="E_NOTIFY")
                return _envelope(notice_data or {})
            raise AssertionError("unexpected path: " + path)

        return calls, fake

    def _argv(self, receivers, confirmed=False):
        argv = [
            "--space-id", "s1",
            "--node-id", "n1",
            "--receiver-ids", json.dumps(receivers),
        ]
        if confirmed:
            argv.append("--user-confirmed")
        return argv

    def _run(self, argv, fake):
        buf = io.StringIO()
        with mock.patch.object(mention_confirm, "http_request", fake):
            with redirect_stdout(buf):
                mention_confirm.main(argv)
        return json.loads(buf.getvalue().strip())

    def _run_aborted(self, argv, fake):
        buf = io.StringIO()
        with mock.patch.object(mention_confirm, "http_request", fake):
            with redirect_stdout(buf):
                with self.assertRaises(SystemExit):
                    mention_confirm.main(argv)
        return json.loads(buf.getvalue().strip())

    def test_notify_only_when_everyone_has_access(self):
        calls, fake = self._http(collaborators=[
            {"uid": "u1", "role": "reader"},
            {"uid": "u2", "role": "owner"},
        ])
        out = self._run(self._argv(["u1", "u2"]), fake)

        self.assertEqual(out["mode"], "notify-only")
        self.assertFalse(out["requiresConfirmation"])
        self.assertEqual(out["alreadyHadAccess"], ["u1", "u2"])
        self.assertEqual(out["notified"], ["u1", "u2"])
        self.assertEqual(out["granted"], [])
        self.assertEqual(out["failed"], [])
        # 已是协作者的人绝不调用授权接口：set-member-permission 会按传入角色覆盖。
        self.assertEqual([p for p, _ in calls], [
            mention_confirm.COLLABORATORS_PATH,
            mention_confirm.NOTICE_PATH,
        ])

    def test_ent_suffix_uid_matches_without_grant(self):
        calls, fake = self._http(collaborators=[{"uid": "u1@ent001", "role": "editor"}])
        out = self._run(self._argv(["u1"]), fake)

        self.assertEqual(out["mode"], "notify-only")
        self.assertEqual(out["alreadyHadAccess"], ["u1"])
        self.assertNotIn(mention_confirm.SET_PERMISSION_PATH, [p for p, _ in calls])

    def test_invalid_role_counts_as_no_access(self):
        calls, fake = self._http(collaborators=[{"uid": "u1", "role": "invalid"}])
        out = self._run_aborted(self._argv(["u1"]), fake)

        self.assertIn("user-confirmed", out["error"])
        self.assertIn("未授权、未通知", out["error"])
        self.assertEqual([p for p, _ in calls], [mention_confirm.COLLABORATORS_PATH])

    def test_missing_collaborator_requires_confirmation(self):
        calls, fake = self._http(collaborators=[{"uid": "u1", "role": "reader"}])
        out = self._run_aborted(self._argv(["u1", "u2"]), fake)

        self.assertIn("需要为 1 人开通访问权限", out["error"])
        # 判定发生在授权之前：拦下时一次写请求都没发。
        self.assertEqual([p for p, _ in calls], [mention_confirm.COLLABORATORS_PATH])

    def test_grant_and_notify_with_confirmation(self):
        calls, fake = self._http(collaborators=[{"uid": "u2", "role": "editor"}])
        out = self._run(self._argv(["u1", "u2"], confirmed=True), fake)

        self.assertEqual(out["mode"], "grant-and-notify")
        self.assertTrue(out["requiresConfirmation"])
        self.assertEqual(out["granted"], ["u1"])
        self.assertEqual(out["alreadyHadAccess"], ["u2"])
        self.assertEqual(out["notified"], ["u1", "u2"])
        grants = [b for p, b in calls if p == mention_confirm.SET_PERMISSION_PATH]
        self.assertEqual(grants, [{"nodeId": "n1", "uid": "u1", "role": "reader"}])

    def test_grant_failure_is_not_notified(self):
        calls, fake = self._http(collaborators=[], grant_error_for=("u1",))
        out = self._run(self._argv(["u1"], confirmed=True), fake)

        self.assertEqual(out["granted"], [])
        self.assertEqual(out["notified"], [])
        self.assertEqual(
            [(f["id"], f["step"]) for f in out["failed"]],
            [("u1", "grant")],
        )
        self.assertNotIn(mention_confirm.NOTICE_PATH, [p for p, _ in calls])

    def test_notify_failure_reports_every_receiver(self):
        _calls, fake = self._http(
            collaborators=[{"uid": "u1", "role": "admin"}, {"uid": "u2", "role": "admin"}],
            notify_error=True,
        )
        out = self._run(self._argv(["u1", "u2"]), fake)

        self.assertEqual(out["notified"], [])
        self.assertEqual(
            [(f["id"], f["step"]) for f in out["failed"]],
            [("u1", "notify"), ("u2", "notify")],
        )

    def test_skipped_self_is_excluded_from_notified(self):
        _calls, fake = self._http(
            collaborators=[{"uid": "u1", "role": "admin"}],
            notice_data={"skippedSelf": ["u1"]},
        )
        out = self._run(self._argv(["u1"]), fake)

        self.assertEqual(out["skippedSelf"], ["u1"])
        self.assertEqual(out["notified"], [])

    def test_collaborators_junk_entries_are_ignored(self):
        _calls, fake = self._http(collaborators=[
            {"uid": "u1", "role": "READER"},
            "junk",
            {"uid": ""},
            {"role": "admin"},
        ])
        out = self._run(self._argv(["u1"]), fake)

        self.assertEqual(out["mode"], "notify-only")
        self.assertEqual(out["alreadyHadAccess"], ["u1"])

    # —— 整节点可见（public_permission / space_permission）——
    # agent/v1 的 CollaboratorItem 没有 type 字段，这两个档位表现为 uid 为空的条目。

    def test_space_permission_entry_means_already_has_access(self):
        calls, fake = self._http(collaborators=[{"uid": "", "role": "reader"}])
        out = self._run(self._argv(["u1", "u2"]), fake)

        self.assertEqual(out["mode"], "notify-only")
        self.assertFalse(out["requiresConfirmation"])
        self.assertEqual(out["alreadyHadAccess"], ["u1", "u2"])
        self.assertEqual(out["notified"], ["u1", "u2"])
        # 关键回归：靠整档档位可见的人绝不能被写 reader（会把 editor 降级）。
        self.assertNotIn(mention_confirm.SET_PERMISSION_PATH, [p for p, _ in calls])

    def test_public_permission_entry_means_already_has_access(self):
        calls, fake = self._http(collaborators=[{"uid": "", "role": "editor"}])
        out = self._run(self._argv(["u1"]), fake)

        self.assertEqual(out["mode"], "notify-only")
        self.assertEqual(out["alreadyHadAccess"], ["u1"])
        self.assertNotIn(mention_confirm.SET_PERMISSION_PATH, [p for p, _ in calls])

    def test_invalid_node_wide_role_is_not_access(self):
        """invalid = 显式关闭整档可见，不能当成有权限。"""
        calls, fake = self._http(collaborators=[{"uid": "", "role": "invalid"}])
        out = self._run_aborted(self._argv(["u1"]), fake)

        self.assertIn("需要为 1 人开通访问权限", out["error"])
        self.assertEqual([p for p, _ in calls], [mention_confirm.COLLABORATORS_PATH])

    def test_member_entry_wins_over_node_wide(self):
        """有本人条目时只认它：invalid 是显式移除，整档可见不覆盖。"""
        _calls, fake = self._http(collaborators=[
            {"uid": "u1", "role": "invalid"},
            {"uid": "", "role": "reader"},
        ])
        out = self._run_aborted(self._argv(["u1"]), fake)

        self.assertIn("需要为 1 人开通访问权限", out["error"])

    def test_my_role_alone_does_not_grant_receivers_access(self):
        """myRole 是调用者自己的角色，不能反推收件人有权。"""
        _calls, fake = self._http(collaborators=[], my_role="admin")
        out = self._run_aborted(self._argv(["u1"]), fake)

        self.assertIn("user-confirmed", out["error"])

    def test_truncated_list_does_not_assert_missing_access(self):
        """列表被截断时，「没有条目」不等于「没有权限」，错误文案不能下断言。"""
        _calls, fake = self._http(collaborators=[], truncated=True)
        out = self._run_aborted(self._argv(["u1"]), fake)

        self.assertIn("无法确认", out["error"])
        self.assertNotIn("需要为 1 人开通访问权限", out["error"])

    def test_truncated_list_with_node_wide_still_silent(self):
        _calls, fake = self._http(
            collaborators=[{"uid": "", "role": "reader"}], truncated=True
        )
        out = self._run(self._argv(["u1"]), fake)

        self.assertEqual(out["mode"], "notify-only")
        self.assertFalse(out["requiresConfirmation"])

    def test_collaborators_query_failure_aborts_everything(self):
        def fake(method, path, *, params=None, body=None, timeout=30.0, extra_headers=None):
            raise HttpError("boom", error_code="E_COLLAB")

        out = self._run_aborted(self._argv(["u1"], confirmed=True), fake)
        self.assertIn("未授权、未通知", out["error"])

    def test_parse_receivers_dedupes_and_trims(self):
        self.assertEqual(mention_confirm._parse_receivers('["b", "b", " a "]'), ["b", "a"])

    def test_parse_receivers_rejects_bad_input(self):
        for raw in ("not-json", "[]", '"u1"', '[""]', '["  "]', "[1]", '{"a":1}'):
            with self.assertRaises(SystemExit, msg=raw):
                self._aborted_stdout(lambda: mention_confirm._parse_receivers(raw))

    def test_parse_receivers_caps_count(self):
        raw = json.dumps(["u%d" % i for i in range(mention_confirm.MAX_RECEIVERS + 1)])
        with self.assertRaises(SystemExit):
            self._aborted_stdout(lambda: mention_confirm._parse_receivers(raw))

    def _aborted_stdout(self, fn):
        buf = io.StringIO()
        with redirect_stdout(buf):
            fn()
        return buf.getvalue().strip()


class DocMentionDeltaTest(unittest.TestCase):
    """经过实际提交入口校验，仅将正文新增人员交给授权/通知链。"""

    def _run(self, actions, *, dry_run=False, failed=False, rejected=False):
        from doc import submit_doc_edit

        buf = io.StringIO()
        argv = ["--page-id", "page1", "--actions-json", json.dumps(actions)]
        if dry_run:
            argv.append("--dry-run")
        with mock.patch.object(submit_doc_edit, "http_request") as http:
            http.return_value = _envelope({"anchorBlockId": "blk1", "affectedBlockIds": ["blk1"]})
            if failed:
                http.side_effect = HttpError("submit failed")
            with redirect_stdout(buf):
                if failed or rejected:
                    with self.assertRaises(SystemExit):
                        submit_doc_edit.main(argv)
                else:
                    submit_doc_edit.main(argv)
            self.assertEqual(http.call_count, 0 if dry_run or rejected else 1)
            if http.call_count:
                self.assertTrue(all("old_content" not in a and "oldContent" not in a
                                    for a in http.call_args.kwargs["body"]["actions"]))
        return next(json.loads(line) for line in buf.getvalue().splitlines() if line.startswith("{"))

    def _update(self, new_ids, declared, *, camel=False):
        def content(ids):
            return '<Paragraph>' + ''.join(
                f'<Mention id="{uid}" name="{uid}" uniqueId="m-{uid}">@{uid}</Mention>'
                for uid in ids
            ) + '</Paragraph>'

        return {
            "type": "update", "id": "blk1",
            "oldContent" if camel else "old_content": content(["u1"]),
            "newContent" if camel else "new_content": content(new_ids),
            "newMentionIds" if camel else "new_mention_ids": declared,
        }

    def test_existing_person_is_not_notified_even_when_declared(self):
        for camel in (False, True):
            out = self._run([self._update(["u1", "u2"], ["u1", "u2", "unused"], camel=camel)])
            self.assertEqual(out["_mentionHint"]["writtenPersonIds"], ["u2"])

    def test_unchanged_mentions_do_not_produce_hint(self):
        out = self._run([self._update(["u1"], ["u1", "unused"])])
        self.assertNotIn("_mentionHint", out)

    def test_new_block_only_notifies_people_actually_written(self):
        action = self._update(["u1", "u2"], ["u1", "u2", "unused"])
        out = self._run([{
            "type": "insert_after", "content": action["new_content"],
            "new_mention_ids": action["new_mention_ids"],
        }])
        self.assertEqual(out["_mentionHint"]["writtenPersonIds"], ["u1", "u2"])

    def test_multiple_updates_deduplicate_new_recipients(self):
        action = self._update(["u1", "u2"], ["u1", "u2"])
        out = self._run([action, {**action, "id": "blk2"}])
        self.assertEqual(out["_mentionHint"]["writtenPersonIds"], ["u2"])

    def test_dry_run_and_failed_submit_never_produce_hint(self):
        action = self._update(["u1", "u2"], ["u2"])
        for options in ({"dry_run": True}, {"failed": True}):
            self.assertNotIn("_mentionHint", self._run([action], **options))


    def test_insert_delete_replacement_only_notifies_new_people(self):
        update = self._update(["u1", "u2"], ["u1", "u2"])
        for kind in ("insert_before", "insert_after", "1", "2"):
            for old_key in ("old_content", "oldContent"):
                insert = {
                    "type": kind, "id": "blk1", "content": update["new_content"],
                    old_key: update["old_content"].replace("<Paragraph>", '<Paragraph id="blk1">'),
                    "new_mention_ids": update["new_mention_ids"],
                }
                out = self._run([insert, {"type": "delete", "id": "blk1"}])
                self.assertEqual(out["_mentionHint"]["writtenPersonIds"], ["u2"])
                insert["content"] = update["old_content"]
                self.assertNotIn("_mentionHint", self._run([insert, {"type": "delete", "id": "blk1"}]))

    def test_replacement_requires_baseline_bound_to_deleted_anchor(self):
        update = self._update(["u1", "u2"], ["u1", "u2"])
        insert = {"type": "insert_after", "id": "blk1", "content": update["new_content"],
                  "new_mention_ids": update["new_mention_ids"]}
        delete = {"type": "delete", "id": "blk1"}
        self.assertIn("old_content", self._run([insert, delete], rejected=True)["error"])
        for old in (update["old_content"], '<Paragraph id="other">旧文</Paragraph>'):
            self.assertIn("error", self._run([{**insert, "old_content": old}, delete], rejected=True))
        self.assertIn("error", self._run([{
            **insert, "old_content": '<Paragraph id="blk1">旧文</Paragraph>',
        }], rejected=True))


class BatchUpdatePreReadTest(unittest.TestCase):
    """update 前按单元格预读旧值做差集；读不到时不提交、不通知。"""

    def _db_post(self, existing=None, unreadable=(), failed=()):
        calls = []

        def fake(url, body, *, timeout=30.0):
            calls.append((url, body))
            if url == batch_update_database_records._PATH_GET_RECORD:
                record_id = body["recordId"]
                if record_id in unreadable:
                    raise HttpError("get-record failed", error_code="E_GET")
                return {"result": (existing or {}).get(record_id, {"_id": record_id})}
            return {"results": [
                {"index": index, "id": record["recordId"], "success": index not in failed}
                for index, record in enumerate(body["records"])
            ]}

        return calls, fake

    def _run_main(self, payload, fake, *, aborted=False):
        buf = io.StringIO()
        with mock.patch.object(sys, "argv", ["batch_update_database_records.py", "--stdin"]), \
                mock.patch.object(sys, "stdin", io.StringIO(json.dumps(payload))), \
                mock.patch.object(batch_update_database_records, "db_post", fake), redirect_stdout(buf):
            if aborted:
                with self.assertRaises(SystemExit):
                    batch_update_database_records.main()
            else:
                batch_update_database_records.main()
        return json.loads(buf.getvalue().strip())

    def test_read_existing_returns_none_on_http_error(self):
        calls, fake = self._db_post(unreadable={"r1"})
        with mock.patch.object(batch_update_database_records, "db_post", fake):
            self.assertIsNone(
                batch_update_database_records._read_existing_person_ids("db1", "r1", ["负责人"])
            )
        self.assertEqual(len(calls), 1)

    def test_read_existing_handles_bad_payload(self):
        for payload in ({}, {"result": None}, {"result": "x"}, {"result": []}):
            with mock.patch.object(
                batch_update_database_records, "db_post", lambda *a, **k: payload
            ):
                self.assertIsNone(
                    batch_update_database_records._read_existing_person_ids("db1", "r1", ["负责人"]),
                    msg=repr(payload),
                )

    def test_read_existing_collects_person_ids(self):
        record = _record("u1", "u2")
        with mock.patch.object(
            batch_update_database_records, "db_post", lambda *a, **k: {"result": record}
        ):
            got = batch_update_database_records._read_existing_person_ids("db1", "r1", ["负责人"])
        self.assertEqual(got, {"负责人": {"u1", "u2"}})

    def test_hint_only_counts_new_person_ids(self):
        calls, fake = self._db_post(existing={
            "r1": _record("u1"),
            "r2": {"_id": "r2"},
        })
        payload = {
            "database_id": "db1",
            "records": [
                {"record_id": "r1", "properties": {"负责人": _person("u1", "u2")}},
                {"record_id": "r2", "properties": {"成员": _person("u2")}},
                {"record_id": "r3", "properties": {"标题": {"text": "无人"}}},
            ],
        }
        out = self._run_main(payload, fake)

        hint = out["_mentionHint"]
        self.assertEqual(hint["writtenPersonIds"], ["u2"])
        self.assertNotIn("personIdsUnverified", hint)
        # 没写人的记录不需要预读。
        reads = [b["recordId"] for u, b in calls if u == batch_update_database_records._PATH_GET_RECORD]
        self.assertEqual(reads, ["r1", "r2"])

    def test_preread_failure_aborts_entire_batch_before_write(self):
        calls, fake = self._db_post(
            existing={"r1": _record("u1")},
            unreadable={"r2"},
        )
        payload = {
            "database_id": "db1",
            "records": [
                {"record_id": "r1", "properties": {"负责人": _person("u1", "u2")}},
                {"record_id": "r2", "properties": {"成员": _person("u3", "u4")}},
            ],
        }
        out = self._run_main(payload, fake, aborted=True)
        self.assertIn("未提交", out["error"])
        self.assertNotIn("_mentionHint", out)
        self.assertTrue(all(url == batch_update_database_records._PATH_GET_RECORD for url, _ in calls))

    def test_bad_old_person_value_never_becomes_empty_baseline(self):
        for people in ("u1", [{"uid": "u1"}], [{"id": 123}], [{"id": ""}], {"unexpected": []}):
            with self.subTest(people=people):
                calls, fake = self._db_post(existing={"r1": {"_id": "r1", "负责人": people}})
                out = self._run_main({
                    "database_id": "db1", "records": [
                        {"record_id": "r1", "properties": {"负责人": _person("u1", "u2")}},
                    ],
                }, fake, aborted=True)
                self.assertNotIn("_mentionHint", out)
                self.assertEqual(len(calls), 1)

    def test_diff_is_per_cell_not_across_other_columns(self):
        calls, fake = self._db_post(existing={"r1": {
            "_id": "r1", "负责人": [{"id": "u1"}], "成员": [{"id": "u2"}],
        }})
        out = self._run_main({"database_id": "db1", "records": [
            {"record_id": "r1", "properties": {"负责人": _person("u1", "u2")}},
        ]}, fake)
        self.assertEqual(out["_mentionHint"]["writtenPersonIds"], ["u2"])
        self.assertEqual([url for url, _ in calls], [
            batch_update_database_records._PATH_GET_RECORD,
            batch_update_database_records._PATH_BATCH_UPDATE_RECORDS,
        ])

    def test_unchanged_reordered_or_removed_people_do_not_notify(self):
        for people in (("u1", "u2"), ("u2", "u1"), ("u1",), ()):
            _calls, fake = self._db_post(existing={"r1": _record("u1", "u2")})
            out = self._run_main({"database_id": "db1", "records": [
                {"record_id": "r1", "properties": {"负责人": _person(*people)}},
            ]}, fake)
            self.assertNotIn("_mentionHint", out)

    def test_failed_rows_are_excluded_from_notification(self):
        payload = {"database_id": "db1", "records": [
            {"record_id": "r1", "properties": {"负责人": _person("u1", "u2")}},
            {"record_id": "r2", "properties": {"负责人": _person("u3")}},
        ]}
        for failed, expected in (((0,), ["u3"]), ((1,), ["u2"]), ((0, 1), [])):
            _calls, fake = self._db_post(existing={"r1": _record("u1")}, failed=failed)
            out = self._run_main(payload, fake)
            self.assertEqual(out.get("_mentionHint", {}).get("writtenPersonIds", []), expected)

    def test_empty_old_cell_accepts_new_person(self):
        for record in ({"_id": "r1"}, {"_id": "r1", "负责人": None},
                       {"_id": "r1", "负责人": []}, {"_id": "r1", "负责人": _person("u1")}):
            _calls, fake = self._db_post(existing={"r1": record})
            out = self._run_main({"database_id": "db1", "records": [
                {"record_id": "r1", "properties": {"负责人": _person("u2")}},
            ]}, fake)
            self.assertEqual(out["_mentionHint"]["writtenPersonIds"], ["u2"])

    def test_no_hint_without_person(self):
        calls, fake = self._db_post()
        payload = {
            "database_id": "db1",
            "records": [{"record_id": "r1", "properties": {"标题": {"text": "x"}}}],
        }
        out = self._run_main(payload, fake)

        self.assertNotIn("_mentionHint", out)
        self.assertEqual(
            [u for u, _ in calls], [batch_update_database_records._PATH_BATCH_UPDATE_RECORDS]
        )


if __name__ == "__main__":
    unittest.main()
