#!/usr/bin/env python3
"""表格版式读取与 HTML 渲染：改字工作面（paper_fill_md）和整体改写工作面（paper_restructure_md）共用。

两个工作面都要把「含合并单元格、或行宽不一」的表画成 ``<table>`` + colspan / rowspan：
  - 改字工作面（student_fill.md）：格子里的字可改；
  - 整体改写工作面（student_restructure.md）：这类表是原子块 ``⟦Pn⟧``，整块移动或删除、结构不能动，
    格子里的字紧跟 token 展示，同样可改（经 ``paper_complex_table``）。
两边的格内逐段文字都由 fill 的条目（``paper_fill_model.table_entry``）算好后传进来。

本模块只做版式：快照单元格 → 起始格 + colspan / rowspan + 行列数，再按行输出 ``<tr>``。
格内文字怎么来、能不能改，由调用方决定。
"""
from __future__ import annotations
from typing import Any
CELL_PARA_SEP = "↵"
def is_continue_cell(cell: dict[str, Any]) -> bool:
    return bool(cell.get("mc") or cell.get("is_merge_continue")) or str(cell.get("v_merge") or "") == "continue"
def cell_spans(anchors: list[dict[str, Any]], continues: set[tuple[int, int]]) -> dict[tuple[int, int], tuple[int, int]]:
    h_covered: set[tuple[int, int]] = set()
    for cell in anchors:
        for offset in range(max(1, int(cell.get("grid_span") or 1))):
            h_covered.add((cell["row"], cell["col"] + offset))
    spans: dict[tuple[int, int], tuple[int, int]] = {}
    for cell in anchors:
        row, col = cell["row"], cell["col"]
        rowspan = 1
        if str(cell.get("v_merge") or "") == "restart":
            while (row + rowspan, col) in continues and (row + rowspan, col) not in h_covered:
                rowspan += 1
        spans[(row, col)] = (max(1, int(cell.get("grid_span") or 1)), rowspan)
    return spans
def grid_fully_covered(spans: dict[tuple[int, int], tuple[int, int]], rows: int, cols: int) -> bool:
    if not spans or rows <= 0 or cols <= 0:
        return False
    covered: set[tuple[int, int]] = set()
    for (row, col), (colspan, rowspan) in spans.items():
        for r in range(row, row + rowspan):
            for c in range(col, col + colspan):
                if (r, c) in covered or r > rows or c > cols:
                    return False
                covered.add((r, c))
    return len(covered) == rows * cols
def table_grid(table: dict[str, Any], where: str = "") -> dict[str, Any]:
    anchors: list[dict[str, Any]] = []
    continues: set[tuple[int, int]] = set()
    for cell in table.get("cells") or []:
        if not isinstance(cell, dict) or not isinstance(cell.get("row"), int) or not isinstance(cell.get("col"), int):
            continue
        key = (cell["row"], cell["col"])
        if is_continue_cell(cell):
            continues.add(key)
            continue
        if any((a["row"], a["col"]) == key for a in anchors):
            raise RuntimeError(f"表格 {where} 有两个 r{key[0]}c{key[1]} 单元格")
        anchors.append(cell)
    anchors.sort(key=lambda c: (c["row"], c["col"]))
    positions = {(c["row"], c["col"]) for c in anchors} | continues
    rows = int(table.get("row_count") or 0) or max((r for r, _c in positions), default=0)
    cols = int(table.get("col_count") or 0) or max((c for _r, c in positions), default=0)
    spans = cell_spans(anchors, continues)
    merged = any(span != (1, 1) for span in spans.values())
    return {
        "anchors": anchors,
        "rows": rows,
        "cols": cols,
        "spans": spans,
        "regular": not merged and grid_fully_covered(spans, rows, cols),
    }
def html_cell_attrs(cell: dict[str, Any]) -> str:
    attrs = ""
    if int(cell.get("colspan") or 1) > 1:
        attrs += f' colspan="{cell["colspan"]}"'
    if int(cell.get("rowspan") or 1) > 1:
        attrs += f' rowspan="{cell["rowspan"]}"'
    return attrs
def table_html_lines(rows: int, cells: list[dict[str, Any]]) -> list[str]:
    by_row: dict[int, list[dict[str, Any]]] = {}
    for cell in cells:
        by_row.setdefault(cell["row"], []).append(cell)
    lines = ["<table>"]
    for row in range(1, rows + 1):
        tds = "".join(f"<td{html_cell_attrs(cell)}>{cell['display']}</td>" for cell in by_row.get(row, []))
        lines.append(f"<tr>{tds}</tr>")
    lines.append("</table>")
    return lines
