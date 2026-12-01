#!/usr/bin/env python3
"""改字工作面的数据模型：snapshot 块 → 段落 / 表格 / 文本框条目。

属于 ``paper_fill_md`` 这一组模块（模型 → 渲染解析 → 校验 → 导出写回），本模块不依赖其余几个：
  - 文件名 / schema 版本常量、JSON 读写、UTF-16 长度等小工具；
  - ``DrawingBook``：按出现顺序给 drawing 锚点分配别名 ``[^tbN]``；
  - ``paragraph_entry`` / ``cell_paragraphs`` / ``table_entry``：把快照块拆成可改的 segments / seps / 单元格；
  - ``build_fill_model``：复制区块序列 → 改字模型（blocks + drawings）。

表格的版式（合并单元格、colspan / rowspan）由 ``paper_table_view`` 共用。
"""
from __future__ import annotations
import html
import json
import re
from typing import Any
from paper_table_view import CELL_PARA_SEP, table_grid
SCHEMA_VERSION = 5
FILL_MD = "student_fill.md"
BASELINE_NAME = FILL_MD + ".export.bak"
SRC_NAME = "fill_src.json"
APPLY_NAME = "fill_apply.json"
SNAPSHOT_NAME = "student_content_snapshot.json"
ROLES_NAME = "student_roles.json"
EDGE_BREAK_TYPES = {"page_break", "section_break", "column_break"}
CELL_BR = "<br>"
CELL_BR_RE = re.compile(r"<br\s*/?>", re.I)
STALE_SNAPSHOT_MSG = (
    "快照表格单元格没有 paragraphs：editor_sdk 太旧，或 snapshot 不是带 include_cell_paragraphs 拉的。"
    "升级并重启 editor_sdk 后重拉学生副本快照（apply_restructure 写回时会重拉），再 export"
)
POSITIONAL_TABLE_ID_PREFIX = "tbl:"
def write_json(path: str, payload: Any) -> None:
    with open(path, "w", encoding="utf-8") as handle:
        json.dump(payload, handle, ensure_ascii=False, indent=2)
        handle.write("\n")
def load_json(path: str) -> dict[str, Any]:
    with open(path, "r", encoding="utf-8") as handle:
        payload = json.load(handle)
    if not isinstance(payload, dict):
        raise RuntimeError(f"{path} 不是 JSON 对象")
    return payload
def u16len(text: str) -> int:
    return len(text.encode("utf-16-le")) // 2
def snapshot_blocks(content_doc: dict[str, Any]) -> list[dict[str, Any]]:
    content = content_doc.get("content")
    if not isinstance(content, dict):
        content = content_doc
    return [block for block in (content.get("blocks") or []) if isinstance(block, dict)]
def block_range(block: dict[str, Any]) -> tuple[int, int]:
    rng = block.get("range") or {}
    start = int(rng.get("start", block.get("idx", 0)) or 0)
    end = int(rng.get("end", block.get("end_idx", start)) or start)
    return start, end
def slot_abs_range(block_start: int, slot: dict[str, Any]) -> tuple[int, int] | None:
    rng = slot.get("range") or {}
    start, end = rng.get("start"), rng.get("end")
    if not isinstance(start, int) or not isinstance(end, int):
        return None
    return block_start + start, block_start + end
class DrawingBook:
    def __init__(self) -> None:
        self.items: list[dict[str, Any]] = []
        self.by_id: dict[str, dict[str, Any]] = {}
    def add(self, slot: dict[str, Any], where: str) -> int | None:
        drawing_id = str(slot.get("drawing_id") or "")
        if not drawing_id:
            return None
        if drawing_id in self.by_id:
            raise RuntimeError(
                f"复制区里 drawing_id={drawing_id} 出现两次（{self.by_id[drawing_id]['where']} 与 {where}），"
                "无法区分要改 / 删哪一个"
            )
        paragraphs: list[dict[str, Any]] = []
        def take(raw_paragraphs: Any, child_name: str) -> None:
            for para in raw_paragraphs or []:
                if not isinstance(para, dict):
                    continue
                text = str(para.get("text") or "")
                paragraph_id = str(para.get("paragraph_id") or "")
                readonly = ""
                if not paragraph_id:
                    readonly = "no_paragraph_id"
                elif "\n" in text or "\r" in text:
                    readonly = "line_break"
                paragraphs.append(
                    {
                        "k": len(paragraphs) + 1,
                        "paragraph_id": paragraph_id,
                        "text": text,
                        "child": child_name,
                        "readonly": readonly,
                    }
                )
        take(slot.get("paragraphs"), "")
        children: list[dict[str, str]] = []
        for child in slot.get("children") or []:
            if not isinstance(child, dict):
                continue
            name = str(child.get("name") or "")
            children.append({"kind": str(child.get("kind") or ""), "name": name})
            take(child.get("paragraphs"), name)
        item = {
            "n": len(self.items) + 1,
            "drawing_id": drawing_id,
            "kind": str(slot.get("kind") or ""),
            "name": str(slot.get("name") or ""),
            "children": children,
            "paragraphs": paragraphs,
            "where": where,
        }
        self.items.append(item)
        self.by_id[drawing_id] = item
        return int(item["n"])
def paragraph_entry(
    block: dict[str, Any], book: DrawingBook, *, where: str = "", cell: bool = False
) -> dict[str, Any]:
    para_idx = int(block.get("para_idx") or 0)
    start, end = block_range(block)
    runs = [slot for slot in (block.get("runs") or []) if isinstance(slot, dict)]
    reason = "" if block.get("id") else "no_paragraph_id"
    if str(block.get("type") or "paragraph") != "paragraph":
        reason = reason or str(block.get("type") or "unknown")
    content_at = [i for i, slot in enumerate(runs) if str(slot.get("type") or "") not in EDGE_BREAK_TYPES]
    if runs and not content_at:
        reason = reason or "break_only"
    seps: list[dict[str, Any]] = []
    sep_ranges: list[tuple[int, int] | None] = []
    groups: list[list[tuple[int, int, str]]] = [[]]
    marks: list[int] = []
    preview: list[str] = []
    first_begin = start
    content_end = end - 1
    for index, slot in enumerate(runs):
        stype = str(slot.get("type") or "")
        if stype in EDGE_BREAK_TYPES and content_at and (index < content_at[0] or index > content_at[-1]):
            brk = slot_abs_range(start, slot)
            if brk is None:
                reason = reason or "break_without_range"
            elif index < content_at[0]:
                first_begin = brk[1]
            elif content_end == end - 1:
                content_end = min(content_end, brk[0])
            continue
        if stype == "text":
            text = str(slot.get("t") or slot.get("text") or "")
            if "\n" in text or "\r" in text or "\x0b" in text:
                reason = reason or "line_break"
            rng = slot_abs_range(start, slot)
            if rng is None:
                reason = reason or "text_without_range"
                rng = (first_begin, first_begin)
            groups[-1].append((rng[0], rng[1], text))
            preview.append(html.escape(text, quote=False) if cell else text)
            continue
        n = book.add(slot, where or f"para_idx={para_idx}") if stype == "drawing" else None
        if n is not None:
            marks.append(n)
            seps.append({"mark": n})
            preview.append(f"[^tb{n}]")
        elif cell and stype == "line_break":
            brk = slot_abs_range(start, slot)
            if brk is None:
                reason = reason or "break_without_range"
            seps.append({"br": True, "range": list(brk) if brk else None})
            preview.append(CELL_BR)
        else:
            token = f"⟦{stype or 'unknown'}⟧"
            seps.append({"token": token})
            preview.append(token)
        sep_ranges.append(slot_abs_range(start, slot))
        groups.append([])
    segments: list[dict[str, Any]] = []
    for k, group in enumerate(groups):
        text = "".join(t for _b, _e, t in group)
        if group:
            segments.append({"text": text, "begin": group[0][0], "end": group[-1][1]})
            continue
        left = first_begin if k == 0 else (sep_ranges[k - 1][1] if sep_ranges[k - 1] else None)
        right = content_end if k == len(groups) - 1 else (sep_ranges[k][0] if sep_ranges[k] else None)
        pos = left if left is not None else right
        if pos is None:
            segments.append({"text": "", "begin": -1, "end": -1, "locked": True})
        else:
            segments.append({"text": "", "begin": pos, "end": pos})
    if not reason and not runs and str(block.get("text") or ""):
        reason = "text_without_runs"
    if not reason:
        for seg in segments:
            if not seg.get("locked") and seg["end"] - seg["begin"] != u16len(seg["text"]):
                reason = "range_mismatch"
                break
    fallback = str(block.get("text") or "")
    return {
        "tag": "p",
        "para_idx": para_idx,
        "id": str(block.get("id") or ""),
        "range": {"start": start, "end": end},
        "readonly": reason,
        "marks": marks,
        "seps": seps,
        "segments": segments,
        "preview": "".join(preview) if runs else (html.escape(fallback, quote=False) if cell else fallback),
    }
def cell_paragraphs(cell: dict[str, Any], para_idx: int, book: DrawingBook) -> dict[str, Any]:
    raw_paras = cell.get("paragraphs")
    if not isinstance(raw_paras, list):
        raise RuntimeError(f"para_idx={para_idx} r{cell['row']}c{cell['col']}：{STALE_SNAPSHOT_MSG}")
    where = f"para_idx={para_idx} r{cell['row']}c{cell['col']}"
    paras: list[dict[str, Any]] = []
    readonly = ""
    for raw in raw_paras:
        if not isinstance(raw, dict):
            continue
        if str(raw.get("type") or "") == "table":
            readonly = readonly or "nested_table"
            continue
        shim = {
            "type": "paragraph",
            "id": raw.get("paragraph_id"),
            "para_idx": para_idx,
            "range": raw.get("range"),
            "runs": raw.get("runs"),
            "text": raw.get("text"),
        }
        entry = paragraph_entry(shim, book, where=where, cell=True)
        readonly = readonly or entry["readonly"]
        paras.append(entry)
    if not paras:
        readonly = readonly or "no_paragraphs"
    return {
        "paras": paras,
        "marks": [n for para in paras for n in para["marks"]],
        "display": CELL_PARA_SEP.join(para["preview"] for para in paras),
        "readonly": readonly,
    }
def table_entry(block: dict[str, Any], book: DrawingBook) -> dict[str, Any]:
    para_idx = int(block.get("para_idx") or 0)
    start, end = block_range(block)
    table = block.get("table") or {}
    grid = table_grid(table, f"para_idx={para_idx}")
    rows, cols, spans = grid["rows"], grid["cols"], grid["spans"]
    cells: list[dict[str, Any]] = []
    for cell in grid["anchors"]:
        row, col = cell["row"], cell["col"]
        colspan, rowspan = spans[(row, col)]
        item = {
            "row": row,
            "col": col,
            "colspan": colspan,
            "rowspan": rowspan,
            "text": str(cell.get("text") or ""),
        }
        item.update(cell_paragraphs(cell, para_idx, book))
        cells.append(item)
    return {
        "tag": "table",
        "para_idx": para_idx,
        "id": str(block.get("id") or ""),
        "range": {"start": start, "end": end},
        "format": "md" if grid["regular"] else "html",
        "rows": rows,
        "cols": cols,
        "cells": cells,
    }
def build_fill_model(blocks: list[dict[str, Any]]) -> dict[str, Any]:
    book = DrawingBook()
    entries: list[dict[str, Any]] = []
    for block in blocks:
        if str(block.get("type") or "") == "table":
            entries.append(table_entry(block, book))
        else:
            entries.append(paragraph_entry(block, book))
    return {"blocks": entries, "drawings": book.items}
def copy_region_para_indices(roles: dict[str, Any]) -> list[int]:
    indices: set[int] = set()
    for region in roles.get("copy_regions") or []:
        if not isinstance(region, dict):
            continue
        for value in region.get("para_idx") or []:
            if isinstance(value, int) and not isinstance(value, bool):
                indices.add(value)
    return sorted(indices)
def blocks_by_para_idx(content_doc: dict[str, Any], para_indices: list[int]) -> list[dict[str, Any]]:
    by_idx = {int(block.get("para_idx") or 0): block for block in snapshot_blocks(content_doc)}
    missing = [idx for idx in para_indices if idx not in by_idx]
    if missing:
        raise RuntimeError(f"copy_regions 的 para_idx 在 snapshot 里找不到：{missing[:10]}")
    return [by_idx[idx] for idx in para_indices]
def block_key(block: dict[str, Any]) -> str:
    block_id = str(block.get("id") or "")
    if block_id and not block_id.startswith(POSITIONAL_TABLE_ID_PREFIX):
        return block_id
    return f"#{int(block.get('para_idx') or 0)}"
