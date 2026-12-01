#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""manage/search_members.py —— 把姓名解析成可 @ 的成员 id。

用途：在文档中 @人 时，`<Mention id="...">` 的 id 必须是真实成员标识。
Agent 禁止凭昵称臆造 id，所以需要 @ 谁先搜人，拿到 id 再写标签。

调用后端接口（spaceengine apispec）：
    POST <API_BASE>/space/api/agent/v1/search-members
    Body: {"keyword":"张三", "size":20}

返回的每一条都能直接用于 @：无法对齐到 WorkBuddy uid 的候选已在服务端过滤。

stdout 协议：
    # 命中：
    KS_SEARCH_MEMBERS\t<JSON>
    JSON 形如 {"keyword":"张三","truncated":false,"candidates":[{"id":"...","name":"张三"}]}

    # 未命中（不等于搜人失败，是确实没有这个人）：
    KS_SEARCH_MEMBERS_EMPTY\t<JSON>
    此时不要臆造 id，向用户确认姓名。

失败：stdout 输出单行 JSON {"error":"<脱敏原因>"}，exit 0（与本库其它脚本一致）。
"""

import argparse
import json
import sys
from pathlib import Path
from typing import Any, Dict, Iterable, List, Mapping, Optional

_LIB_DIR = Path(__file__).resolve().parents[1]
if str(_LIB_DIR) not in sys.path:
    sys.path.insert(0, str(_LIB_DIR))

from _common import HttpError, error_exit, http_request, safe_print, unwrap_data  # noqa: E402

API_PATH = "/space/api/agent/v1/search-members"
HTTP_TIMEOUT = 30.0
# 缺省 20：@人 场景通常只需在两三个同名候选里挑一个，返回太多反而增加误选。
DEFAULT_SIZE = 20
# 与服务端裁剪上限一致；超出由服务端再夹一次。
MAX_SIZE = 200


class JsonErrorArgumentParser(argparse.ArgumentParser):
    def error(self, message: str) -> None:
        error_exit("参数解析失败")


def _build_parser() -> argparse.ArgumentParser:
    p = JsonErrorArgumentParser(
        description="Search enterprise directory members by name and print @-able candidates.",
        add_help=True,
    )
    p.add_argument("keyword", help="姓名或姓名片段（必填）。")
    p.add_argument(
        "--size",
        type=int,
        default=DEFAULT_SIZE,
        help="返回条数上限（缺省 %d，最大 %d）。" % (DEFAULT_SIZE, MAX_SIZE),
    )
    return p


def _candidates(data: Mapping[str, Any]) -> List[Dict[str, str]]:
    """收敛成写 <Mention> 所需的最小字段集。

    id 为空一律丢弃：这样的候选无法 @，返回给模型只会诱导它写出空 id 的标签。
    """
    out: List[Dict[str, str]] = []
    for item in data.get("members") or []:
        if not isinstance(item, dict):
            continue
        uid = str(item.get("wbUid") or "").strip()
        if not uid:
            continue
        entry = {"id": uid, "name": str(item.get("name") or "").strip()}
        status = str(item.get("status") or "").strip()
        if status:
            entry["status"] = status
        out.append(entry)
    return out


def main(argv: Optional[Iterable[str]] = None) -> None:
    args = _build_parser().parse_args(list(argv) if argv is not None else None)
    keyword = (args.keyword or "").strip()
    if not keyword:
        error_exit("keyword 为空")

    size = args.size if args.size > 0 else DEFAULT_SIZE
    if size > MAX_SIZE:
        size = MAX_SIZE

    try:
        envelope = http_request(
            "POST", API_PATH, body={"keyword": keyword, "size": size}, timeout=HTTP_TIMEOUT
        )
        data = unwrap_data(envelope)
    except HttpError as e:
        error_exit(f"搜索成员失败: {e}", traceid=e.traceid)
        return

    result = {
        "keyword": keyword,
        "truncated": bool(data.get("truncated")),
        "candidates": _candidates(data),
    }
    payload = json.dumps(result, ensure_ascii=False, separators=(",", ":"))
    if not result["candidates"]:
        safe_print(f"KS_SEARCH_MEMBERS_EMPTY\t{payload}")
        return
    safe_print(f"KS_SEARCH_MEMBERS\t{payload}")


if __name__ == "__main__":
    try:
        main()
    except SystemExit:
        raise
    except Exception:
        error_exit("未预期的异常")
