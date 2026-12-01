#!/usr/bin/env python3
"""改字工作面校验：模型改完的工作面 vs 导出事实（``fill_src.json``），同时算出写回计划。

属于 ``paper_fill_md`` 这一组模块。只做校验和计划，不碰 Word：
  - ``check_fill``：逐块核对标记行、``[^tbN]`` / ``⟦…⟧`` / ``<br>`` 只删不加不挪、表格结构不变，
    产出 ``plan = {delete: [drawing_id], edits: [...]}``；
  - ``run_check``：读 ``fill_src.json`` + ``student_fill.md`` 跑一遍并打印报告。
"""
from __future__ import annotations
import html
import os
import re
from typing import Any
from paper_fill_model import (
    CELL_BR,
    CELL_BR_RE,
    FILL_MD,
    SCHEMA_VERSION,
    SRC_NAME,
    block_key,
    load_json,
)
from paper_fill_surface import CELL_TAG_PROBLEM, parse_fill_md, parse_html_table, parse_table_lines, drawing_header
from paper_table_view import CELL_PARA_SEP, html_cell_attrs
TB_MARK_RE = re.compile(r"\[\^tb(?P<n>\d+)\]")
SEP_RE = re.compile(r"\[\^tb\d+\]|⟦[^⟦⟧]*⟧")
CELL_SEP_RE = re.compile(r"\[\^tb\d+\]|⟦[^⟦⟧]*⟧|<br>")
class Report:
    def __init__(self) -> None:
        self.errors: list[str] = []
        self.warnings: list[str] = []
        self.notes: list[str] = []
    def error(self, where: str, msg: str) -> None:
        self.errors.append(f"[{where}] {msg}")
    def warn(self, where: str, msg: str) -> None:
        self.warnings.append(f"[{where}] {msg}")
    def render(self) -> str:
        lines = [f"# {FILL_MD} 校验", ""]
        lines.append(f"## ERROR（{len(self.errors)}）" + ("修完才能写回" if self.errors else ""))
        lines += [f"- {item}" for item in self.errors]
        lines += ["", f"## WARN（{len(self.warnings)}）" + ("写回前逐条判断" if self.warnings else "")]
        lines += [f"- {item}" for item in self.warnings]
        lines += ["", "## 统计"]
        lines += [f"- {item}" for item in self.notes] or ["- 无"]
        return "\n".join(lines) + "\n"
def check_marks(where: str, body: str, allowed: list[int], rep: Report) -> list[int]:
    found = [int(n) for n in TB_MARK_RE.findall(body)]
    if len(set(found)) != len(found):
        rep.error(where, f"[^tbN] 重复：{found}")
    unknown = [n for n in found if n not in allowed]
    if unknown:
        rep.error(where, f"不能新增或挪来 [^tb{unknown[0]}]：本处原有 {[f'tb{n}' for n in allowed] or '无'}")
    kept = [n for n in found if n in allowed]
    if kept != [n for n in allowed if n in kept]:
        rep.error(where, "[^tbN] 不能调换顺序，只能删除")
    return kept
def kept_seps(entry: dict[str, Any], kept: list[int]) -> list[str]:
    out: list[str] = []
    for sep in entry["seps"]:
        if "token" in sep:
            out.append(sep["token"])
        elif sep["mark"] in kept:
            out.append(f"[^tb{sep['mark']}]")
    return out
def merged_segments(entry: dict[str, Any], kept: list[int]) -> list[dict[str, Any]]:
    segs = entry["segments"]
    merged = [{"text": str(segs[0]["text"]), "locked": bool(segs[0].get("locked"))}]
    for index, sep in enumerate(entry["seps"]):
        nxt = segs[index + 1]
        if "token" in sep or sep["mark"] in kept:
            merged.append({"text": str(nxt["text"]), "locked": bool(nxt.get("locked"))})
        else:
            merged[-1]["text"] += str(nxt["text"])
            merged[-1]["locked"] = merged[-1]["locked"] or bool(nxt.get("locked"))
    for seg in merged:
        seg["locked"] = seg["locked"] and not seg["text"]
    return merged
def sep_text(sep: dict[str, Any]) -> str:
    if "token" in sep:
        return str(sep["token"])
    if sep.get("br"):
        return CELL_BR
    return f"[^tb{sep['mark']}]"
def cell_para_groups(para: dict[str, Any], raw: str) -> tuple[list[dict[str, Any]], str]:
    if "<" in CELL_SEP_RE.sub("", raw) or ">" in CELL_SEP_RE.sub("", raw):
        return [], CELL_TAG_PROBLEM
    got = CELL_SEP_RE.findall(raw)
    parts = [html.unescape(part) for part in CELL_SEP_RE.split(raw)]
    kept: list[bool] = []
    j = 0
    for sep in para["seps"]:
        if j < len(got) and got[j] == sep_text(sep):
            kept.append(True)
            j += 1
        elif "token" in sep:
            tokens = [s["token"] for s in para["seps"] if "token" in s]
            return [], f"⟦…⟧ 是原文里改不了的内容（公式、图片、制表符等），不能改、删、挪，这一段应为 {tokens}"
        else:
            kept.append(False)
    if j != len(got):
        return [], f"多出或挪了位置的 {got[j]}：{CELL_BR} 和 [^tbN] 只能删，不能加、不能挪"
    groups = [{"segs": [0], "dropped": [], "new": parts[0]}]
    for index, keep in enumerate(kept):
        if keep:
            groups.append({"segs": [index + 1], "dropped": [], "new": parts[len(groups)]})
        else:
            groups[-1]["segs"].append(index + 1)
            groups[-1]["dropped"].append(index)
    return groups, ""
def pair_table_cells(entry: dict[str, Any], lines: list[tuple[int, str]]) -> list[tuple[dict[str, Any], str, int]] | str:
    if entry.get("format") != "html":
        rows, problem = parse_table_lines(lines)
        if problem:
            return problem
        if len(rows) != entry["rows"] or any(len(values) != entry["cols"] for _no, values in rows):
            return f"表格不能增删行列：应为 {entry['rows']} 行 {entry['cols']} 列（不算分隔行）"
        return [
            (cell, rows[cell["row"] - 1][1][cell["col"] - 1], rows[cell["row"] - 1][0]) for cell in entry["cells"]
        ]
    rows, problem = parse_html_table(lines)
    if problem:
        return problem
    if len(rows) != entry["rows"]:
        return f"表格不能增删行：应为 {entry['rows']} 个 <tr>（被上方 rowspan 盖满的行是空的 <tr></tr>，也要保留）"
    by_row: dict[int, list[dict[str, Any]]] = {}
    for cell in entry["cells"]:
        by_row.setdefault(cell["row"], []).append(cell)
    paired: list[tuple[dict[str, Any], str, int]] = []
    for row, (line_no, tds) in enumerate(rows, start=1):
        want = by_row.get(row, [])
        if [(int(c["colspan"]), int(c["rowspan"])) for c in want] != [(cs, rs) for cs, rs, _t in tds]:
            shape = "".join(f"<td{html_cell_attrs(c)}>" for c in want) or "空行"
            return f"L{line_no} 表格结构不能改（<td> 个数、colspan / rowspan 都不能动）：第 {row} 行应为 {shape}"
        paired += [(cell, text, line_no) for cell, (_cs, _rs, text) in zip(want, tds)]
    return paired
def check_table_cells(
    entry: dict[str, Any],
    lines: list[tuple[int, str]],
    where: str,
    rep: Report,
    *,
    keep_marks: bool = False,
) -> tuple[list[dict[str, Any]], set[int], set[int]]:
    edits: list[dict[str, Any]] = []
    all_marks: set[int] = set()
    kept_all: set[int] = set()
    paired = pair_table_cells(entry, lines)
    if isinstance(paired, str):
        rep.error(where, paired)
        return edits, all_marks, kept_all
    for cell, value, line_no in paired:
        all_marks.update(cell["marks"])
        cell_where = f"L{line_no} para_idx={entry['para_idx']} r{cell['row']}c{cell['col']}"
        value = CELL_BR_RE.sub(CELL_BR, value).strip()
        kept = check_marks(cell_where, value, cell["marks"], rep)
        kept_all.update(kept)
        if cell.get("readonly"):
            if TB_MARK_RE.sub("", value) != TB_MARK_RE.sub("", cell["display"]).strip():
                rep.error(cell_where, f"只读单元格（{cell['readonly']}）不能改字，只能删 [^tbN]")
            continue
        if value == cell["display"].strip():
            continue
        parts = value.split(CELL_PARA_SEP)
        if len(parts) != len(cell["paras"]):
            rep.error(
                cell_where,
                f"{CELL_PARA_SEP} 是格内段落分隔，不能增删：这一格有 {len(cell['paras'])} 段"
                "（不要的段把字删空即可，空段写回时删掉）",
            )
            continue
        for k, (para, part) in enumerate(zip(cell["paras"], parts)):
            part = part.strip()
            if part == para["preview"].strip():
                continue
            groups, problem = cell_para_groups(para, part)
            if problem:
                rep.error(f"{cell_where} 第 {k + 1} 段", problem)
                continue
            for group in groups:
                segs = [para["segments"][i] for i in group["segs"]]
                changed = group["dropped"] or group["new"] != "".join(s["text"] for s in segs)
                if changed and all(s.get("locked") for s in segs):
                    rep.error(f"{cell_where} 第 {k + 1} 段", "这一截夹在两个没有坐标的 ⟦…⟧ 之间，定位不到，不能填字")
            edits.append(
                {
                    "target": "cell",
                    "para_idx": entry["para_idx"],
                    "block_key": block_key(entry),
                    "row": cell["row"],
                    "col": cell["col"],
                    "k": k,
                    "last": k == len(cell["paras"]) - 1,
                    "old": para["preview"],
                    "new": part,
                }
            )
    if keep_marks and all_marks - kept_all:
        rep.error(where, f"格内文本框 / 形状标记 [^tb{min(all_marks - kept_all)}] 不能删：本工作面只能改格内文字")
    return edits, all_marks, kept_all
def check_fill(src: dict[str, Any], edited: dict[str, Any]) -> tuple[Report, dict[str, Any]]:
    rep = Report()
    plan: dict[str, Any] = {"delete": [], "edits": []}
    for message in edited["errors"]:
        rep.error("md", message)
    src_blocks = src.get("blocks") or []
    ed_blocks = edited["blocks"]
    if len(ed_blocks) != len(src_blocks):
        rep.error("md", f"块数变了：导出 {len(src_blocks)} 块，现在 {len(ed_blocks)} 块；改字写回不能增删块")
    kept_all: set[int] = set()
    all_marks: set[int] = set()
    for entry, block in zip(src_blocks, ed_blocks):
        where = f"L{block['line']} para_idx={entry['para_idx']}"
        if block["tag"] != entry["tag"] or str(block["attrs"].get("para_idx")) != str(entry["para_idx"]):
            rep.error(where, f"标记行被改了或块顺序变了：应为 paper:fill-{entry['tag']} para_idx={entry['para_idx']}")
            continue
        if entry["tag"] == "p":
            all_marks.update(entry["marks"])
            if block["extra"]:
                rep.error(where, f"段落正文只能一行（不许换行、不许加段），多出的行：L{block['extra'][0]}")
            kept = check_marks(where, block["body"], entry["marks"], rep)
            kept_all.update(kept)
            visible = TB_MARK_RE.sub("", block["body"])
            if entry.get("readonly"):
                if visible != TB_MARK_RE.sub("", entry["preview"]):
                    rep.error(where, f"只读段（{entry['readonly']}）不能改字，只能删 [^tbN]")
                continue
            want_seps = kept_seps(entry, kept)
            got_seps = SEP_RE.findall(block["body"])
            want_tokens = [s for s in want_seps if s.startswith("⟦")]
            if [s for s in got_seps if s.startswith("⟦")] != want_tokens:
                rep.error(where, f"⟦…⟧ 是原文里改不了的内容（公式、图片、制表符等），不能改、删、挪，应为 {want_tokens}")
                continue
            if got_seps != want_seps:
                rep.error(where, "[^tbN] 不能挪过 ⟦…⟧ 标记")
                continue
            old_parts = merged_segments(entry, kept)
            new_parts = SEP_RE.split(block["body"])
            for seg, (old_seg, new) in enumerate(zip(old_parts, new_parts)):
                old = old_seg["text"]
                if old == new:
                    continue
                if old_seg["locked"]:
                    rep.error(where, f"第 {seg + 1} 截夹在两个没有坐标的 ⟦…⟧ 之间，定位不到，不能填字")
                    continue
                plan["edits"].append(
                    {
                        "target": "p",
                        "para_idx": entry["para_idx"],
                        "block_key": block_key(entry),
                        "seg": seg,
                        "old": old,
                        "new": new,
                    }
                )
            continue
        edits, marks, kept = check_table_cells(entry, block["lines"], where, rep)
        plan["edits"] += edits
        all_marks.update(marks)
        kept_all.update(kept)
    deleted = all_marks - kept_all
    heads, paras = edited["heads"], edited["paras"]
    known = {int(item["n"]) for item in src.get("drawings") or []}
    for n in sorted(set(heads) - known):
        rep.error("textboxes", f"多出不存在的框头 [^tb{n}]")
    for n, k in sorted(set(paras) - {(int(i["n"]), int(p["k"])) for i in src.get("drawings") or [] for p in i["paragraphs"]}):
        rep.error("textboxes", f"多出不存在的框内段落 [^tb{n}.{k}]")
    for item in src.get("drawings") or []:
        n = int(item["n"])
        where = f"[^tb{n}] {item['name'] or '-'}"
        own_paras = [key for key in paras if key[0] == n]
        if n in deleted:
            if n in heads or own_paras:
                rep.error(where, "正文里删了标记，sidecar 里的框头和段落行也要一起删（或者恢复正文里的标记）")
            plan["delete"].append(item["drawing_id"])
            continue
        if n not in heads:
            rep.error(where, "框头行不能删；要删这个框，先删正文里的 [^tbN] 标记，再删框头和段落行")
            continue
        if heads[n] != drawing_header(item):
            rep.error(where, "框头行只读，不能改")
        if str(item.get("kind") or "") == "shape":
            rep.warn(where, "保留了形状：论文一般不需要形状（装饰线、箭头），确认是有意保留")
        for para in item["paragraphs"]:
            key = (n, int(para["k"]))
            para_where = f"[^tb{n}.{para['k']}]"
            if key not in paras:
                rep.error(para_where, "框内段落行不能删；不要的字把值改成空")
                continue
            value = paras[key]
            if para.get("readonly"):
                if value != para["text"]:
                    rep.error(para_where, f"只读段（{para['readonly']}）不能改")
                continue
            if TB_MARK_RE.search(value):
                rep.error(para_where, "框内段落里不能写 [^tbN]")
                continue
            if value != para["text"]:
                plan["edits"].append(
                    {
                        "target": "tb",
                        "n": n,
                        "drawing_id": item["drawing_id"],
                        "paragraph_id": para["paragraph_id"],
                        "k": para["k"],
                        "old": para["text"],
                        "new": value,
                    }
                )
    if not rep.errors and not plan["edits"] and not plan["delete"]:
        rep.warn("md", "工作面没有任何改动：确认复制区里没有要填的占位和要删的说明框")
    counts = {"p": 0, "cell": 0, "tb": 0}
    for edit in plan["edits"]:
        counts[edit["target"]] += 1
    rep.notes += [
        f"块 {len(src_blocks)}，文本框 / 形状 {len(src.get('drawings') or [])}",
        f"改字：段落 {counts['p']} 处、单元格 {counts['cell']} 处、框内段落 {counts['tb']} 处",
        f"删除文本框 / 形状 {len(plan['delete'])} 个",
    ]
    return rep, plan
def run_check(output_dir: str) -> tuple[Report, dict[str, Any], dict[str, Any]]:
    src = load_json(os.path.join(output_dir, SRC_NAME))
    if src.get("schema_version") != SCHEMA_VERSION:
        raise RuntimeError(
            f"{SRC_NAME} schema_version={src.get('schema_version')}，脚本要 {SCHEMA_VERSION}：工作面格式变过，重新 export 再改"
        )
    with open(os.path.join(output_dir, FILL_MD), "r", encoding="utf-8") as handle:
        edited = parse_fill_md(handle.read())
    rep, plan = check_fill(src, edited)
    print(rep.render(), flush=True)
    return rep, plan, src
