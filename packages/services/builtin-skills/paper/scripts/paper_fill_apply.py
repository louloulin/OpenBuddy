#!/usr/bin/env python3
"""改字工作面写回 live 文档：按校验产出的计划，在精确区间内做最小改动。

属于 ``paper_fill_md`` 这一组模块，也被整体改写工作面（``paper_restructure_md``）写复杂表格格内文字时复用：
  - ``live_model_for`` / ``verify_live_matches_src``：按 block_key 在 live 里找回导出时的块，核对没被改过；
  - ``locate_edits``：核对每处旧字与 live 一致并给出精确写入位置，任何一处对不上都不写；
  - ``execute_op``：旧字非空用 ``doc_find_and_set`` 在精确区间内替换 / 删除，旧字为空用 ``doc_insert_text``；
  - ``recolor_filled_text``：新写入的字若是红色占位格式，写完收成黑色。
"""
from __future__ import annotations
from typing import Any
from editor_open import mcp
from paper_fill_check import TB_MARK_RE, cell_para_groups
from paper_fill_model import block_key, build_fill_model, snapshot_blocks, u16len
def live_model_for(content: dict[str, Any], src: dict[str, Any]) -> dict[str, Any]:
    by_key = {block_key(block): block for block in snapshot_blocks(content)}
    blocks = []
    for entry in src.get("blocks") or []:
        block = by_key.get(block_key(entry))
        if block is None:
            raise RuntimeError(f"live 里找不到导出时的块 para_idx={entry['para_idx']} id={entry.get('id') or '-'}")
        blocks.append(block)
    return build_fill_model(blocks)
def entry_mark_ids(entry: dict[str, Any], drawings: list[dict[str, Any]]) -> list[str]:
    by_n = {int(item["n"]): item["drawing_id"] for item in drawings}
    return [by_n[n] for n in entry.get("marks") or []]
def cell_fingerprint(cell: dict[str, Any], drawings: list[dict[str, Any]]) -> tuple[Any, ...]:
    paras = tuple(TB_MARK_RE.sub("", para["preview"]) for para in cell.get("paras") or [])
    return cell["text"], paras, tuple(entry_mark_ids(cell, drawings))
def verify_live_matches_src(src: dict[str, Any], live: dict[str, Any]) -> None:
    problems: list[str] = []
    for want, got in zip(src["blocks"], live["blocks"]):
        where = f"para_idx={want['para_idx']}"
        if want["tag"] == "p":
            if (
                [s["text"] for s in want["segments"]] != [s["text"] for s in got["segments"]]
                or [s.get("token") for s in want["seps"]] != [s.get("token") for s in got["seps"]]
                or entry_mark_ids(want, src["drawings"]) != entry_mark_ids(got, live["drawings"])
            ):
                problems.append(f"{where} 段落内容变了")
            continue
        want_cells = {(c["row"], c["col"]): cell_fingerprint(c, src["drawings"]) for c in want["cells"]}
        got_cells = {(c["row"], c["col"]): cell_fingerprint(c, live["drawings"]) for c in got["cells"]}
        if want_cells != got_cells:
            problems.append(f"{where} 表格内容变了")
    live_drawings = {item["drawing_id"]: item for item in live["drawings"]}
    for item in src["drawings"]:
        got = live_drawings.get(item["drawing_id"])
        if got is None or [p["text"] for p in item["paragraphs"]] != [p["text"] for p in got["paragraphs"]]:
            problems.append(f"[^tb{item['n']}] {item['name'] or '-'} 框内容变了")
    if problems:
        raise RuntimeError("学生副本在导出改字工作面之后被改过：" + "；".join(problems[:5]) + "。重新 export 再改")
def find_hits(file_id: str, text: str) -> list[dict[str, Any]]:
    result = mcp("doc_find", {"file_id": file_id, "text": text})
    locations = result.get("locations") if isinstance(result, dict) else None
    return [loc for loc in locations or [] if isinstance(loc, dict)]
def textbox_paragraph_index(file_id: str) -> dict[tuple[str, str], dict[str, Any]]:
    listed = mcp("doc_list_text_boxes_shapes", {"file_id": file_id})
    out: dict[tuple[str, str], dict[str, Any]] = {}
    for item in (listed or {}).get("items") or []:
        if not isinstance(item, dict):
            continue
        drawing_id = str(item.get("drawing_id") or "")
        groups = [item.get("paragraphs")] + [c.get("paragraphs") for c in item.get("children") or [] if isinstance(c, dict)]
        for paragraphs in groups:
            for para in paragraphs or []:
                if isinstance(para, dict) and para.get("paragraph_id"):
                    out[(drawing_id, str(para["paragraph_id"]))] = para
    return out
def require_exact_hit(file_id: str, old: str, begin: int, end: int, where: str) -> None:
    hits = [h for h in find_hits(file_id, old) if h.get("begin") == begin and h.get("end") == end]
    if len(hits) != 1:
        raise RuntimeError(f"{where} doc_find 定位不到 [{begin},{end}) 的旧字 {old[:30]!r}")
def renumber_marks(text: str, src_drawings: list[dict[str, Any]], live_drawings: list[dict[str, Any]]) -> str:
    src_ids = {int(item["n"]): item["drawing_id"] for item in src_drawings}
    live_ns = {item["drawing_id"]: int(item["n"]) for item in live_drawings}
    def swap(match: "re.Match[str]") -> str:
        drawing_id = src_ids.get(int(match.group("n")))
        if drawing_id not in live_ns:
            raise RuntimeError(f"删框后 live 里找不到保留的 [^tb{match.group('n')}]（drawing_id={drawing_id}）")
        return f"[^tb{live_ns[drawing_id]}]"
    return TB_MARK_RE.sub(swap, text)
def segment_op(file_id: str, seg: dict[str, Any], new: str, where: str) -> dict[str, Any]:
    if seg.get("locked"):
        raise RuntimeError(f"{where} 这一截夹在两个没有坐标的 ⟦…⟧ 之间，定位不到")
    if seg["text"]:
        require_exact_hit(file_id, seg["text"], seg["begin"], seg["end"], where)
    return text_op(seg["text"], new, seg["begin"], seg["end"])
def cell_para_ops(file_id: str, para: dict[str, Any], raw: str, *, cleared: bool, last: bool, where: str) -> list[dict[str, Any]]:
    if cleared and not last:
        start = int(para["range"]["start"])
        return [{"op": "delete_paragraph", "idx": start, "pos": start}]
    groups, problem = cell_para_groups(para, raw)
    if problem:
        raise RuntimeError(f"{where} 删框后按 live 重新对段失败：{problem}")
    ops: list[dict[str, Any]] = []
    for group in groups:
        segs = [para["segments"][i] for i in group["segs"]]
        dropped = [para["seps"][i] for i in group["dropped"]]
        if any(not sep.get("br") for sep in dropped):
            raise RuntimeError(f"{where} 删框后 live 里还有工作面删掉的 [^tbN]")
        if not dropped:
            if segs[0]["text"] != group["new"]:
                ops.append(segment_op(file_id, segs[0], group["new"], where))
            continue
        if any(sep.get("range") is None for sep in dropped):
            raise RuntimeError(f"{where} 软回车没有坐标，删不了")
        if group["new"] == "".join(s["text"] for s in segs):
            for sep in dropped:
                begin, end = sep["range"]
                ops.append({"op": "delete_range", "begin": begin, "end": end, "pos": begin})
            continue
        if segs[-1].get("locked"):
            raise RuntimeError(f"{where} 这一截末尾定位不到")
        begin = int(dropped[0]["range"][0])
        ops.append({"op": "delete_range", "begin": begin, "end": int(segs[-1]["end"]), "pos": begin})
        if segs[0]["text"] != group["new"]:
            ops.append(segment_op(file_id, segs[0], group["new"], where))
    return ops
def text_op(old: str, new: str, begin: int, end: int) -> dict[str, Any]:
    if not old:
        return {"op": "insert", "idx": begin, "new": new, "pos": begin}
    return {"op": "delete" if not new else "replace", "begin": begin, "end": end, "old": old, "new": new, "pos": begin}
def locate_edits(file_id: str, plan: dict[str, Any], src: dict[str, Any], live: dict[str, Any]) -> list[dict[str, Any]]:
    deleted = set(plan["delete"])
    live_by_key = {block_key(entry): entry for entry in live["blocks"]}
    src_by_key = {block_key(entry): entry for entry in src["blocks"]}
    live_drawings = {item["drawing_id"]: item for item in live["drawings"]}
    tb_index: dict[tuple[str, str], dict[str, Any]] | None = None
    ops: list[dict[str, Any]] = []
    for edit in plan["edits"]:
        target = edit["target"]
        if target == "p":
            entry = live_by_key[edit["block_key"]]
            want_ids = [d for d in entry_mark_ids(src_by_key[edit["block_key"]], src["drawings"]) if d not in deleted]
            if entry_mark_ids(entry, live["drawings"]) != want_ids or entry.get("readonly"):
                raise RuntimeError(f"para_idx={edit['para_idx']} 删框后 live 锚点对不上：{want_ids}")
            seg = entry["segments"][edit["seg"]]
            if seg["text"] != edit["old"]:
                raise RuntimeError(f"para_idx={edit['para_idx']} 第 {edit['seg']} 段旧字对不上：live={seg['text'][:30]!r}")
            if seg.get("locked"):
                raise RuntimeError(f"para_idx={edit['para_idx']} 第 {edit['seg']} 段删框后夹在两个没有坐标的 ⟦…⟧ 之间，定位不到")
            if edit["old"]:
                hits = [h for h in find_hits(file_id, edit["old"]) if h.get("begin") == seg["begin"] and h.get("end") == seg["end"]]
                if len(hits) != 1:
                    raise RuntimeError(f"para_idx={edit['para_idx']} doc_find 定位不到 [{seg['begin']},{seg['end']}) 的旧字 {edit['old'][:30]!r}")
            ops.append({**text_op(edit["old"], edit["new"], seg["begin"], seg["end"]), "edit": edit})
        elif target == "cell":
            entry = live_by_key[edit["block_key"]]
            cell = next((c for c in entry["cells"] if (c["row"], c["col"]) == (edit["row"], edit["col"])), None)
            where = f"para_idx={edit['para_idx']} r{edit['row']}c{edit['col']} 第 {edit['k'] + 1} 段"
            paras = (cell or {}).get("paras") or []
            if cell is None or cell.get("readonly") or edit["k"] >= len(paras):
                raise RuntimeError(f"{where} 删框后 live 里这一格对不上（段数或只读状态变了）")
            para = paras[edit["k"]]
            if TB_MARK_RE.sub("", para["preview"]) != TB_MARK_RE.sub("", edit["old"]):
                raise RuntimeError(f"{where} 旧字对不上：live={para['preview'][:30]!r}")
            raw = renumber_marks(edit["new"], src["drawings"], live["drawings"])
            cleared = not raw and bool(edit["old"])
            for op in cell_para_ops(file_id, para, raw, cleared=cleared, last=bool(edit["last"]), where=where):
                ops.append({**op, "edit": edit})
        else:
            item = live_drawings.get(edit["drawing_id"])
            para = next((p for p in (item or {}).get("paragraphs") or [] if p["paragraph_id"] == edit["paragraph_id"]), None)
            where = f"[^tb{edit['n']}.{edit['k']}]"
            if para is None or para["text"] != edit["old"]:
                raise RuntimeError(f"{where} 框内段落旧字对不上：live={(para or {}).get('text', '')[:30]!r}")
            if tb_index is None:
                tb_index = textbox_paragraph_index(file_id)
            listed = tb_index.get((edit["drawing_id"], edit["paragraph_id"]))
            if listed is None or str(listed.get("text") or "") != edit["old"]:
                raise RuntimeError(f"{where} doc_list_text_boxes_shapes 里找不到 paragraph_id={edit['paragraph_id']}")
            start = int(listed["start"])
            op = text_op(edit["old"], edit["new"], start, start + u16len(edit["old"]))
            if edit["old"]:
                op["paragraph_id"] = edit["paragraph_id"]
            ops.append({**op, "edit": edit})
    return ops
def execute_op(file_id: str, op: dict[str, Any]) -> None:
    if op["op"] == "insert":
        mcp("doc_insert_text", {"file_id": file_id, "idx": int(op["idx"]), "text": op["new"]})
        return
    if op["op"] == "delete_paragraph":
        mcp("doc_delete_paragraph", {"file_id": file_id, "idx": int(op["idx"])})
        return
    if op["op"] == "delete_range":
        scope = {"type": "range", "begin": int(op["begin"]), "end": int(op["end"])}
        mcp("doc_find_and_set", {"file_id": file_id, "action": "delete", "scope": scope})
        return
    if op.get("paragraph_id"):
        scope = {"type": "paragraph", "paragraph_id": op["paragraph_id"]}
    else:
        scope = {"type": "range", "begin": int(op["begin"]), "end": int(op["end"])}
    args: dict[str, Any] = {"file_id": file_id, "text": op["old"], "scope": scope}
    if op["op"] == "delete":
        args["action"] = "delete"
    else:
        args.update({"action": "replace_text", "new_text": op["new"]})
    mcp("doc_find_and_set", args)
PLACEHOLDER_RED = "FF0000"
FILLED_TEXT_COLOR = "000000"
def recolor_filled_text(file_id: str, op: dict[str, Any]) -> None:
    new = str(op.get("new") or "")
    if op["op"] not in ("insert", "replace") or not new:
        return
    if op.get("paragraph_id"):
        scope = {"type": "paragraph", "paragraph_id": op["paragraph_id"]}
    else:
        begin = int(op["idx"] if op["op"] == "insert" else op["begin"])
        scope = {"type": "range", "begin": begin, "end": begin + u16len(new)}
    mcp(
        "doc_find_and_set",
        {
            "file_id": file_id,
            "action": "update_property",
            "scope": scope,
            "match": {"color": PLACEHOLDER_RED},
            "property": {"color": FILLED_TEXT_COLOR},
        },
    )
