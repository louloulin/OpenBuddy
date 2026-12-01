#!/usr/bin/env python3
"""复杂表格（含合并单元格 / 行宽不一）在整体改写工作面里的改字：导出、校验、写回。

整体改写工作面（``student_restructure.md``）里这类表是原子块 ``⟦Pn⟧``：整块移动或删除，表结构
不能动；但格子里的字可以改，写法和改字工作面（``student_fill.md``）的 ``format=html`` 表完全一致。
本模块只是把改字工作面那套机制接过来，不另写一套：

  - ``build_entry``：快照表块 → 改字条目（``paper_fill_model.table_entry``），格内带文本框 / 形状的格子设为只读；
  - ``view_lines``：条目 → 紧跟 token 的 ``<table>`` 行（``paper_table_view.table_html_lines``）；
  - ``check_view``：模型写回来的 ``<table>`` 行 vs 导出条目（``paper_fill_check.check_table_cells``），
    结构被改、格内段数不对等返回错误，合法返回逐段改字计划；
  - ``apply_edits``：按计划在 live 文档里最小改动写回（``paper_fill_apply.locate_edits`` / ``execute_op``），
    新写入的红色占位字收成黑色。
"""
from __future__ import annotations
import re
from typing import Any
from paper_fill_apply import execute_op, locate_edits, recolor_filled_text
from paper_fill_check import Report, check_table_cells
from paper_fill_model import build_fill_model
from paper_table_view import table_html_lines
READONLY_DRAWING = "drawing"
STRAY_TABLE_RE = re.compile(r"^\s*</?(?:table|tr|td)\b", re.I)
def build_entry(block: dict[str, Any]) -> dict[str, Any]:
    entry = build_fill_model([block])["blocks"][0]
    entry["format"] = "html"
    for cell in entry["cells"]:
        if cell["marks"] and not cell.get("readonly"):
            cell["readonly"] = READONLY_DRAWING
    return entry
def view_lines(entry: dict[str, Any]) -> list[str]:
    return table_html_lines(entry["rows"], entry["cells"])
def check_view(
    entry: dict[str, Any], lines: list[str], first_line: int = 1
) -> tuple[list[str], list[dict[str, Any]]]:
    rep = Report()
    numbered = [(no, line) for no, line in enumerate(lines, start=first_line) if line.strip()]
    where = f"para_idx={entry['para_idx']} 复杂表"
    edits, _marks, _kept = check_table_cells(entry, numbered, where, rep, keep_marks=True)
    return rep.errors, edits
def apply_edits(
    file_id: str,
    src_entry: dict[str, Any],
    edits: list[dict[str, Any]],
    live_block: dict[str, Any],
) -> int:
    live_entry = build_entry(live_block)
    live_entry["id"] = src_entry["id"]
    live_entry["para_idx"] = src_entry["para_idx"]
    src = {"blocks": [src_entry], "drawings": []}
    live = {"blocks": [live_entry], "drawings": []}
    ops = locate_edits(file_id, {"delete": [], "edits": edits}, src, live)
    for op in sorted(ops, key=lambda item: int(item["pos"]), reverse=True):
        execute_op(file_id, op)
        recolor_filled_text(file_id, op)
    return len(ops)
