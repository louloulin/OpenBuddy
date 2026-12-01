#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""manage/mention_confirm.py —— 用户确认后，给被 @ 的人「授权 + 通知」。

服务端写入 <Mention> 时不授权也不通知。本脚本把确认后的两步固化下来，避免
靠模型自觉：

    1. POST /space/api/agent/v1/collaborators        查谁已有访问权
    2. POST /space/api/agent/v1/set-member-permission 只给「没有任何角色」的人授 reader
    3. POST /space/api/agent/v1/send-mention-notice   只通知已具备访问权的人

关键约束（代码保证，不依赖提示词）：
    - 已具备访问权的人绝不调用授权接口。set-member-permission 按传入角色直接覆盖，
      对 editor 授 reader 会降级。
    - 「已具备访问权」= 成员级条目是访问角色，**或**该节点存在 uid 为空的整档可见
      条目（public_permission / space_permission）。只看成员条目会把靠整档档位拿到
      角色的人误判成无权限，确认后写 reader 即降级。myRole 是调用者自己的角色，
      不参与收件人判定。
    - 授权失败的人不通知（通知点开会 403）。

分层确认（是否要问用户由代码判定，不靠模型自觉）：
    - 所有人都已有权限 → 本次只发通知、不开任何权限。通知是 @ 的应有之义，
      且没有权限变更，故无需 --user-confirmed，静默完成。
    - 有人需要新授权 → 必须带 --user-confirmed，否则报错退出且不发任何通知。
      开权限不可逆、易扩散，这一层保留人工确认。
    判定发生在授权之前：脚本先查角色算出需要授权的人，再决定要不要拦。

stdout：单行 JSON
    {"mode":"notify-only|grant-and-notify","requiresConfirmation":bool,
     "granted":[id...],"alreadyHadAccess":[id...],"notified":[id...],
     "skippedSelf":[id...],"failed":[{"id":"...","step":"grant|notify","error":"..."}]}
失败：{"error":"<脱敏原因>"}，exit 0（与本库其它脚本一致）。
"""

import argparse
import json
import sys
from pathlib import Path
from typing import Any, Dict, Iterable, List, Optional

_LIB_DIR = Path(__file__).resolve().parents[1]
if str(_LIB_DIR) not in sys.path:
    sys.path.insert(0, str(_LIB_DIR))

from _common import HttpError, error_exit, http_request, safe_print, unwrap_data  # noqa: E402

COLLABORATORS_PATH = "/space/api/agent/v1/collaborators"
SET_PERMISSION_PATH = "/space/api/agent/v1/set-member-permission"
NOTICE_PATH = "/space/api/agent/v1/send-mention-notice"
HTTP_TIMEOUT = 30.0
# 与服务端单次上限一致。
MAX_RECEIVERS = 20
# 具备访问权的角色；invalid 表示已被移除，视为没有权限。
ACCESS_ROLES = {"reader", "editor", "admin", "owner"}


class JsonErrorArgumentParser(argparse.ArgumentParser):
    def error(self, message: str) -> None:
        error_exit("参数解析失败")


def _build_parser() -> argparse.ArgumentParser:
    p = JsonErrorArgumentParser(
        description="Authorize (reader, never downgrade) and notify mentioned members after user confirmation.",
    )
    p.add_argument("--space-id", required=True)
    p.add_argument("--node-id", required=True)
    p.add_argument("--mention-block-id", default="", help="包含 @ 的 block id；缺省时通知摘要为文档标题。")
    p.add_argument(
        "--receiver-ids",
        required=True,
        help='JSON 字符串数组，元素为 <Mention id="..."> 里的 id。',
    )
    p.add_argument(
        "--user-confirmed",
        action="store_true",
        help="有人需要新授权时必须传入（表示用户已同意）；所有人已有权限时可省略，脚本只通知不授权。",
    )
    return p


def _raw_uid(uid: str) -> str:
    """去掉 uid@entId 的企业后缀，仅用于比较，不用于落库。"""
    return uid.split("@", 1)[0]


def _parse_receivers(raw: str) -> List[str]:
    try:
        value = json.loads(raw)
    except ValueError:
        error_exit("--receiver-ids 不是合法 JSON")
        return []
    if not isinstance(value, list) or not value:
        error_exit("--receiver-ids 必须是非空字符串数组")
        return []
    out: List[str] = []
    for item in value:
        if not isinstance(item, str) or not item.strip():
            error_exit("--receiver-ids 中的元素必须是非空字符串")
            return []
        uid = item.strip()
        if uid not in out:
            out.append(uid)
    if len(out) > MAX_RECEIVERS:
        error_exit("一次最多处理 %d 个接收者" % MAX_RECEIVERS)
        return []
    return out


def _call(path: str, body: Dict[str, Any]) -> Dict[str, Any]:
    return unwrap_data(http_request("POST", path, body=body, timeout=HTTP_TIMEOUT))


class AccessSnapshot:
    """节点当前的可见性快照。

    by_uid: 成员级角色（uid -> role）。
    node_wide: uid 为空的条目角色，即 public_permission / space_permission 这类
        「整节点可见」档位。服务端 buildMembers / currentLatestPublicSpace 把它们
        映射成 uid 为空的条目，且 agent/v1 的 CollaboratorItem 不带 type 字段，
        所以「uid 为空」就是唯一的整档信号：靠这两个档位拿到 reader/editor 的人，
        在 collaborators 里根本没有以自己 uid 列出的条目。漏掉它就会把已能打开
        文档的人判成无权限，进而在确认后对其写 reader —— 那是降级，不是授权。
    truncated: 上游列表被容量截断，by_uid 不完整，不能据此断言某人没有权限。
    """

    def __init__(self, by_uid: Dict[str, str], node_wide: set, truncated: bool) -> None:
        self.by_uid = by_uid
        self.node_wide = node_wide
        self.truncated = truncated

    def has_access(self, uid: str) -> bool:
        """该 uid 是否已被判定具备访问权（成员级优先，其次整档可见）。"""
        return self._role(uid) in ACCESS_ROLES

    def _role(self, uid: str) -> str:
        role = self.by_uid.get(_raw_uid(uid))
        if role is not None:
            # 有成员级条目就只认它：invalid 是显式移除，整档可见不覆盖该结论。
            return role
        # 无本人条目 → 看整档档位（任一档位给到访问角色即视为可见）。
        return next(iter(sorted(self.node_wide)), "") if self.node_wide else ""


def _access_snapshot(space_id: str, node_id: str) -> AccessSnapshot:
    data = _call(COLLABORATORS_PATH, {"spaceId": space_id, "nodeId": node_id})
    by_uid: Dict[str, str] = {}
    node_wide: set = set()
    for item in data.get("collaborators") or []:
        if not isinstance(item, dict):
            continue
        role = str(item.get("role") or "").strip().lower()
        uid = str(item.get("uid") or "").strip()
        if not uid:
            if role in ACCESS_ROLES:
                node_wide.add(role)
            continue
        by_uid[_raw_uid(uid)] = role
    return AccessSnapshot(by_uid, node_wide, bool(data.get("truncated")))


def main(argv: Optional[Iterable[str]] = None) -> None:
    args = _build_parser().parse_args(list(argv) if argv is not None else None)
    receivers = _parse_receivers(args.receiver_ids)

    try:
        access = _access_snapshot(args.space_id, args.node_id)
    except HttpError as e:
        # 查不到协作者就无法保证不降级，整体中止，不做任何授权。
        error_exit(f"查询协作成员失败，已中止（未授权、未通知）: {e}", traceid=e.traceid)
        return

    # 分层确认：在任何写操作之前先算出谁需要新授权。
    #  - 无人需要 → 本次只是通知，不开权限，无需用户确认，静默完成。
    #  - 有人需要 → 开权限不可逆，必须拿到 --user-confirmed，否则整体中止。
    need_grant = [uid for uid in receivers if not access.has_access(uid)]
    if need_grant and not args.user_confirmed:
        # 列表被截断时「没有成员条目」不等于「没有权限」，不能把断言交给模型转述。
        if access.truncated and not access.node_wide:
            reason = (
                "无法确认其中 %d 人是否已具备访问权限（协作者列表不完整），需向用户确认"
                % len(need_grant)
            )
        else:
            reason = "需要为 %d 人开通访问权限" % len(need_grant)
        error_exit(
            "%s，必须先向用户确认后加 --user-confirmed（未授权、未通知）" % reason
        )
        return

    result: Dict[str, Any] = {
        "mode": "grant-and-notify" if need_grant else "notify-only",
        "requiresConfirmation": bool(need_grant),
        "granted": [],
        "alreadyHadAccess": [],
        "notified": [],
        "skippedSelf": [],
        "failed": [],
    }
    notify_ids: List[str] = []
    for uid in receivers:
        if access.has_access(uid):
            result["alreadyHadAccess"].append(uid)
            notify_ids.append(uid)
            continue
        try:
            _call(SET_PERMISSION_PATH, {"nodeId": args.node_id, "uid": uid, "role": "reader"})
        except HttpError as e:
            result["failed"].append({"id": uid, "step": "grant", "error": str(e)})
            continue
        result["granted"].append(uid)
        notify_ids.append(uid)

    if notify_ids:
        body: Dict[str, Any] = {
            "spaceId": args.space_id,
            "nodeId": args.node_id,
            "receiverIds": notify_ids,
        }
        if args.mention_block_id:
            body["mentionBlockId"] = args.mention_block_id
        try:
            data = _call(NOTICE_PATH, body)
        except HttpError as e:
            for uid in notify_ids:
                result["failed"].append({"id": uid, "step": "notify", "error": str(e)})
        else:
            skipped = [str(x) for x in data.get("skippedSelf") or []]
            result["skippedSelf"] = skipped
            result["notified"] = [uid for uid in notify_ids if uid not in skipped]

    safe_print(json.dumps(result, ensure_ascii=False, separators=(",", ":")))


if __name__ == "__main__":
    try:
        main()
    except SystemExit:
        raise
    except Exception:
        error_exit("未预期的异常")
