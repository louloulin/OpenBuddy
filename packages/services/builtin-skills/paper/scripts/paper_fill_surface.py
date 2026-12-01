#!/usr/bin/env python3
"""改字工作面的渲染与解析：改字模型 ↔ ``student_fill.md`` 文本。

属于 ``paper_fill_md`` 这一组模块。只管文本形态，不碰 Word：
  - ``render_fill_md``：模型 → markdown（段落 / 原生表 / ``<table>`` / 文末 sidecar）；
  - ``parse_fill_md``：模型写完的 md → 块序列 + sidecar，结构性问题记进 errors，交给 ``paper_fill_check`` 统一报告；
  - ``parse_html_table`` / ``parse_table_lines``：两种表格写法的行列解析。
"""
from __future__ import annotations
import re
from typing import Any
from paper_fill_model import CELL_BR, CELL_BR_RE
from paper_table_view import CELL_PARA_SEP, table_html_lines
BLOCK_MARKER_RE = re.compile(r"^<!--\s*paper:fill-(?P<tag>p|table)(?P<attrs>(?:\s[^>]*?)?)\s*-->\s*$")
SIDECAR_RE = re.compile(r"^<!--\s*paper:textboxes\s*-->\s*$")
ANY_MARKER_RE = re.compile(r"^\s*<!--.*-->\s*$")
ATTR_RE = re.compile(r"(?P<key>[a-z_]+)=(?P<value>\S+)")
TABLE_SEP_CELL_RE = re.compile(r"^:?-{3,}:?$")
HTML_TR_RE = re.compile(r"<tr\s*>(?P<body>.*?)</tr\s*>", re.S)
HTML_TD_RE = re.compile(r"<td(?P<attrs>[^>]*)>(?P<text>.*?)</td\s*>", re.S)
HTML_SPAN_ATTR_RE = re.compile(r'\s+(?P<key>colspan|rowspan)\s*=\s*"?(?P<val>\d+)"?')
TB_HEAD_RE = re.compile(r"^\[\^tb(?P<n>\d+)\]:(?P<text>.*)$")
TB_PARA_RE = re.compile(r"^\[\^tb(?P<n>\d+)\.(?P<k>\d+)\]:(?P<text>.*)$")
CELL_TAG_PROBLEM = "格子里只能保留原有的 <br>，不能写别的标签（<b>、<p> 等）；字面的 < > & 写成 &lt; &gt; &amp;"
def _value(match: "re.Match[str]") -> str:
    text = match.group("text") or ""
    return text[1:] if text.startswith(" ") else text
def drawing_header(item: dict[str, Any]) -> str:
    kind = str(item.get("kind") or "")
    detail = kind
    children = item.get("children") or []
    if children:
        detail += "：" + "、".join(f"{c.get('name') or '-'} {c.get('kind') or '-'}" for c in children)
    readonly = [str(p["k"]) for p in item.get("paragraphs") or [] if p.get("readonly")]
    if readonly:
        detail += f"；只读段 {','.join(readonly)}"
    return f"{item.get('name') or '-'}（{detail}）"
def md_table_row(values: list[str]) -> str:
    return "| " + " | ".join(values) + " |"
def table_markdown_lines(entry: dict[str, Any]) -> list[str]:
    grid = [["" for _ in range(entry["cols"])] for _ in range(entry["rows"])]
    for cell in entry["cells"]:
        grid[cell["row"] - 1][cell["col"] - 1] = cell["display"].replace("|", "\\|")
    sep = md_table_row(["---"] * entry["cols"])
    return [md_table_row(grid[0]), sep, *(md_table_row(row) for row in grid[1:])]
def parse_html_table(lines: list[tuple[int, str]]) -> tuple[list[tuple[int, list[tuple[int, int, str]]]], str]:
    if not lines:
        return [], "HTML 表格不能删空：保留 <table> … </table>"
    first_line = lines[0][0]
    text = "\n".join(line for _no, line in lines)
    def line_of(offset: int) -> int:
        return first_line + text.count("\n", 0, offset)
    open_m = re.match(r"\s*<table\s*>", text)
    close_m = re.search(r"</table\s*>\s*$", text)
    if open_m and not close_m:
        tail = re.search(r"</table\s*>\s*(\S[^\n]*)", text)
        if tail:
            return [], (
                f"L{line_of(tail.start(1))} </table> 之后不能紧跟内容：{tail.group(1)[:40]!r}；"
                "要在表后写表题等文字，请空一行再写"
            )
    if not open_m or not close_m or close_m.start() < open_m.end():
        return [], "HTML 表格要以 <table> 开头、</table> 结尾"
    rows: list[tuple[int, list[tuple[int, int, str]]]] = []
    pos = open_m.end()
    for tr in HTML_TR_RE.finditer(text, open_m.end(), close_m.start()):
        if text[pos:tr.start()].strip():
            return [], f"L{line_of(pos)} <tr> 之外不能有别的内容：{text[pos:tr.start()].strip()[:40]!r}"
        pos = tr.end()
        tds: list[tuple[int, int, str]] = []
        body_start, body_end = tr.start("body"), tr.end("body")
        cursor = body_start
        for td in HTML_TD_RE.finditer(text, body_start, body_end):
            if text[cursor:td.start()].strip():
                return [], f"L{line_of(cursor)} <td> 之外不能有别的内容：{text[cursor:td.start()].strip()[:40]!r}"
            cursor = td.end()
            spans = {"colspan": 1, "rowspan": 1}
            attrs = td.group("attrs")
            for attr in HTML_SPAN_ATTR_RE.finditer(attrs):
                spans[attr.group("key")] = int(attr.group("val"))
            if HTML_SPAN_ATTR_RE.sub("", attrs).strip():
                return [], f"L{line_of(td.start())} <td> 上只能有 colspan / rowspan：{td.group(0)[:40]!r}"
            raw = CELL_BR_RE.sub(CELL_BR, td.group("text"))
            if "<" in CELL_BR_RE.sub("", raw) or ">" in CELL_BR_RE.sub("", raw):
                return [], f"L{line_of(td.start())} {CELL_TAG_PROBLEM}：{raw[:40]!r}"
            if "\n" in raw.strip():
                return [], f"L{line_of(td.start())} 格子里不能换行（段落分隔是 {CELL_PARA_SEP}，段数不能改）"
            tds.append((spans["colspan"], spans["rowspan"], raw.strip()))
        if text[cursor:body_end].strip():
            return [], f"L{line_of(cursor)} <td> 之外不能有别的内容：{text[cursor:body_end].strip()[:40]!r}"
        rows.append((line_of(tr.start()), tds))
    if text[pos:close_m.start()].strip():
        return [], f"L{line_of(pos)} <tr> 之外不能有别的内容：{text[pos:close_m.start()].strip()[:40]!r}"
    return rows, ""
def split_md_table_row(line: str) -> list[str] | None:
    parts: list[str] = []
    current: list[str] = []
    text = line.strip()
    index = 0
    while index < len(text):
        char = text[index]
        if char == "\\" and index + 1 < len(text) and text[index + 1] == "|":
            current.append("|")
            index += 2
            continue
        if char == "|":
            parts.append("".join(current))
            current = []
        else:
            current.append(char)
        index += 1
    parts.append("".join(current))
    if len(parts) < 3 or parts[0].strip() or parts[-1].strip():
        return None
    return [part.strip() for part in parts[1:-1]]
def parse_table_lines(lines: list[tuple[int, str]]) -> tuple[list[tuple[int, list[str]]], str]:
    if len(lines) < 2:
        return [], "表格缺分隔行 | --- |：表头行和分隔行都不能删"
    rows: list[tuple[int, list[str]]] = []
    for position, (line_no, line) in enumerate(lines):
        values = split_md_table_row(line)
        if values is None:
            return [], f"L{line_no} 表格块里只能有 markdown 表格行（| 格 | 格 |）：{line[:40]!r}"
        if position == 1:
            if not all(TABLE_SEP_CELL_RE.match(value) for value in values):
                return [], f"L{line_no} 第二行应是分隔行 | --- | --- |，不能改"
            continue
        rows.append((line_no, values))
    return rows, ""
def render_fill_md(model: dict[str, Any]) -> str:
    lines: list[str] = []
    for entry in model["blocks"]:
        para_idx = entry["para_idx"]
        if entry["tag"] == "p":
            attrs = f"para_idx={para_idx}"
            if entry.get("readonly"):
                attrs += f" readonly={entry['readonly']}"
            lines += [f"<!-- paper:fill-p {attrs} -->", entry["preview"], ""]
            continue
        readonly_cells = [f"r{c['row']}c{c['col']}" for c in entry["cells"] if c.get("readonly")]
        attrs = f"para_idx={para_idx}"
        if entry.get("format") == "html":
            attrs += " format=html"
        if readonly_cells:
            attrs += f" readonly_cells={','.join(readonly_cells)}"
        lines.append(f"<!-- paper:fill-table {attrs} -->")
        if entry.get("format") == "html":
            lines += table_html_lines(entry["rows"], entry["cells"])
        else:
            lines += table_markdown_lines(entry)
        lines.append("")
    if model["drawings"]:
        lines.append("<!-- paper:textboxes -->")
        for item in model["drawings"]:
            lines.append(f"[^tb{item['n']}]: {drawing_header(item)}")
            for para in item["paragraphs"]:
                lines.append(f"[^tb{item['n']}.{para['k']}]: {para['text']}")
    return "\n".join(lines).rstrip("\n") + "\n"
def parse_fill_md(text: str) -> dict[str, Any]:
    out: dict[str, Any] = {"blocks": [], "heads": {}, "paras": {}, "errors": []}
    in_sidecar = False
    current: dict[str, Any] | None = None
    for line_no, raw in enumerate(text.splitlines(), start=1):
        line = raw.rstrip("\r")
        if in_sidecar:
            if not line.strip():
                continue
            match = TB_PARA_RE.match(line)
            if match:
                key = (int(match.group("n")), int(match.group("k")))
                if key in out["paras"]:
                    out["errors"].append(f"L{line_no} [^tb{key[0]}.{key[1]}] 写了两次")
                out["paras"][key] = _value(match)
                continue
            match = TB_HEAD_RE.match(line)
            if match:
                n = int(match.group("n"))
                if n in out["heads"]:
                    out["errors"].append(f"L{line_no} [^tb{n}] 框头写了两次")
                out["heads"][n] = _value(match)
                continue
            out["errors"].append(f"L{line_no} sidecar 里只能有 [^tbN]: / [^tbN.K]: 行：{line[:40]!r}")
            continue
        if SIDECAR_RE.match(line):
            in_sidecar = True
            current = None
            continue
        match = BLOCK_MARKER_RE.match(line)
        if match:
            current = {
                "tag": match.group("tag"),
                "attrs": dict(ATTR_RE.findall(match.group("attrs") or "")),
                "line": line_no,
                "body": None,
                "extra": [],
                "lines": [],
            }
            out["blocks"].append(current)
            continue
        if ANY_MARKER_RE.match(line):
            out["errors"].append(f"L{line_no} 不认识的标记行：{line[:60]!r}")
            continue
        if current is None:
            if line.strip():
                out["errors"].append(f"L{line_no} 第一个标记之前不能有正文：{line[:40]!r}")
            continue
        if current["tag"] == "p":
            if current["body"] is None:
                current["body"] = line
            elif line.strip():
                current["extra"].append(line_no)
            continue
        if line.strip():
            current["lines"].append((line_no, line))
    for block in out["blocks"]:
        if block["body"] is None:
            block["body"] = ""
    return out
