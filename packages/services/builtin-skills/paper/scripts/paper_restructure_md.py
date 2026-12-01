#!/usr/bin/env python3
# Copyright (c) 2026, Tencent Inc.
"""学生稿结构整理（markdown 工作面）：导出 / 分类 diff / 按 diff 调 MCP。

行为：从 ``student_content_snapshot.json`` 导出带锚点的 ``student_restructure.md``
（纯文本段全文、简单表为 markdown 表、图为 ``⟦P{n}⟧`` 原子块；
含公式的段导出成普通段，正文里写 ``[math] latex``，可拆开）。
模型只改这份 md。``check`` 把改前/改后按段对齐：拆合、补短标题、删段、
搬纯文本段（含把表题从桌后挪到表前、按模板顺序搬致谢、致谢跨过正文标题和图片）、
新增简单 Markdown 表、修改简单表单元格和行列、同一锚点改字
（去章号可与删假目录同一趟）、以及
``<!-- paper:copy component=… binding=… -->`` 都通过。段内 ``page_break`` 与纯分页空段
（整段只有一个分页符）在 src 侧标 ``drop_break``，工作面不显示；check 即使全 keep 也会
追加清除操作，apply 对有正文的段在分页符处拆段再删空分页半段、对纯分页空段整段删除
（``doc_replace_text`` 会拒 ``0x0C``；不要 Agent 自己 MCP）。
与论文无关的原子块
（测试图等）整块删可通过。copy 替换区内的原块（含图/表）按删除处理。insert
仍不能造图（字面量 ``⟦P…⟧``）；整块挪位置走同文档 ``doc_move_content``
（图/表/公式/混排段都可以）。
``apply`` 在学生副本上从后往前调 MCP，不把 md 灌进新文档。Word 源区跨文档 copy，
正文搬段原子 move，并把贴上的 copy 区 role 留空；脚本自动把
``copy_paste_para_idx`` 和源节覆盖关系 ``copy_regions`` 写入
``student_roles.json`` / brief。封面占位由模型在 apply 之后自己调 MCP 填。
``paragraph_id`` / 冻结 range / ``doc_version`` 只在当前打开实例内有效：
export → apply 不要关档重开；中途 MCP 失败则对 live 重拉 snapshot，覆盖
``student_restructure.md`` / ``restructure_src.json``，不回滚、不按段预检正文。
apply 写路径（拆段 rewrite、插段落锚点、搬移、删段）用 live 坐标，不用冻结 range。
``<!-- paper:start-new-page component=… role=… -->`` 只记录下一文本段必须从新页
开始；apply 不写 Word 分页符，而是把归属原样写进
``sections_layout.page_start_intents`` 交给 Stage 5 分类。
``doc_find_and_set`` / 同文档 move 可能换新 ``paragraph_id``；rewrite 后按改前
live start 回绑 ``orig["id"]``，不能再拿导出时的旧 id 查表。

对齐算法见 ``align_blocks`` 上方的相位说明：配对 → 定序 → 落点 → 改字 → 组装，
五个相位单向推进，每个出口都有断言。``restructure_diff.txt`` 里的
``moves`` / ``min_moves`` 就是定序相位的结果与其理论下界，便于核对计划规模。
脚注：export 在正文留 ``[^fn:id]`` / ``[^en:id]``，文末 ``<!-- paper:footnotes -->`` sidecar。
apply 删注走 ``doc_delete_footnote``，改正文走 sidecar 范围 ``doc_replace_text``，
新注走 ``doc_insert_footnote``；段内 ``doc_find`` 只用可见字，不含 markdown 标记。
残留目录域结果行（可见字含 HYPERLINK/PAGEREF）export 标 ``field_pageref``；改 md 时删掉
该块，要「目录」标题另写无注释新段，不要 keep 原锚点。脚本不会自动拆域。

工作面标记只有 ``paper:`` 一种写法（``paper:p`` / ``paper:copy`` /
``paper:start-new-page`` / ``paper:footnotes``，属性无序），模型读写的和执行器解析
的是同一份文本，中间没有翻译层；公式 token 导出时编号成 ``[math:n]`` 供校验器识别，
执行器比对前归一回 ``[math]``。

CLI：
  export   --student-content … --output-dir …
  check    --output-dir …
  apply    --output-dir … --student-path … [--template-path …] [--dry-run]
           （两个 path 都给绝对路径，脚本按路径 open_file 并自己解析 file_id；
             md 含 copy 注释时才需要 --template-path）
  stamp-copy  MCP 路径在自己 copy 之后调用：按 dest_range 或 Word 源 role
           预填 copy_paste_para_idx / copy_regions（role 留空；须在重拉 brief 之前）
"""
from __future__ import annotations
import argparse
import json
import os
import re
import shutil
import sys
from typing import Any
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from editor_open import (
    DocumentNotOpenError,
    mcp,
    pinned_file_id,
    pooled_file_id,
    require_document_in_pool,
    resolve_file_id,
    snapshot_file_id,
)
from doc_snapshot import (
    fetch_content_by_file_id,
    load_content_json,
    paragraph_has_image,
    paragraph_has_math,
    paragraph_has_field_pageref,
    paragraph_is_blank,
    content_to_profile,
)
from paper_pipeline import PaperContract, find_spec, load_json
import paper_complex_table as ctable
from paper_role_runs import (
    MATH_TEXT_MARKER,
    concat_run_texts,
    extract_runs_from_snapshot_block,
    stamp_copy_paste_roles,
)
SCHEMA_VERSION = 1
MD_NAME = "student_restructure.md"
SRC_NAME = "restructure_src.json"
DIFF_TXT = "restructure_diff.txt"
APPLY_JSON = "restructure_apply.json"
AUTHORED_BACKUP_NAME = f"{MD_NAME}.authored.bak"
ATOMIC_TOKEN_RE = re.compile(r"⟦P(\d+)⟧")
MATH_EXPORT_RE = re.compile(re.escape(MATH_TEXT_MARKER) + r"(?:\s+\S+)?")
MARKER_RE = re.compile(
    r"<!--\s*paper:(?P<name>p|copy|start-new-page)(?P<attrs>\s[^>]*?)?\s*-->"
)
MARKER_ATTR_RE = re.compile(r"(?P<key>[a-z_]+)=(?P<value>\S+)")
STALE_MARKER_RE = re.compile(
    r"<!--\s*(?:p=\d+|copy\s+template\s+(?:slot|role)=|start-new-page\s*-->|footnotes\s*-->)"
)
MATH_NUMBERED_RE = re.compile(re.escape(MATH_TEXT_MARKER.rstrip("]")) + r":\d+\]")
COVER_SLOT_ROLES = {"封面", "封面图片"}
DECLARE_SLOT_PREFIXES = (
    "声明",
    "承诺书",
    "授权书",
    "版权声明",
    "原创性",
    "独创性",
    "签名行",
    "日期行",
    "保密",
)
SEP_CHARS = "：: \t\u3000\xa0"
HEADING_MARK_RE = re.compile(r"^(#{1,6}|\*|-|\d+\.)\s+")
NOTE_MARK_RE = re.compile(r"\[\^(?P<prefix>fn|en):(?P<id>[^\]]+)\]")
def write_json(path: str, payload: Any) -> None:
    with open(path, "w", encoding="utf-8") as handle:
        json.dump(payload, handle, ensure_ascii=False, indent=2)
        handle.write("\n")
def extract_doc_version(payload: dict[str, Any] | None) -> int | None:
    if not isinstance(payload, dict):
        return None
    for key in ("version", "doc_version"):
        val = payload.get(key)
        if isinstance(val, bool):
            continue
        if isinstance(val, int):
            return val
        if isinstance(val, str) and val.isdigit():
            return int(val)
    content = payload.get("content")
    if isinstance(content, dict):
        for key in ("base_version", "version"):
            val = content.get(key)
            if isinstance(val, bool):
                continue
            if isinstance(val, int):
                return val
    return None
def student_snapshot_path(output_dir: str, student_content: str = "") -> str:
    return student_content or os.path.join(output_dir, "student_content_snapshot.json")
def write_export_pair(output_dir: str, md: str, src: dict[str, Any]) -> None:
    os.makedirs(output_dir, exist_ok=True)
    md_path = os.path.join(output_dir, MD_NAME)
    with open(md_path, "w", encoding="utf-8") as handle:
        handle.write(md)
    write_json(os.path.join(output_dir, SRC_NAME), src)
    print(
        f"saved {md_path} blocks={len(src.get('blocks') or [])} doc_version={src.get('doc_version')}",
        flush=True,
    )
def backup_authored_markdown(output_dir: str) -> str:
    source = os.path.join(output_dir, MD_NAME)
    target = os.path.join(output_dir, AUTHORED_BACKUP_NAME)
    if not os.path.isfile(source):
        raise RuntimeError(f"apply 缺少工作面: {source}")
    shutil.copy2(source, target)
    print(f"saved authored backup -> {target}", flush=True)
    return target
def snapshot_blocks(content_doc: dict[str, Any]) -> list[dict[str, Any]]:
    return list((content_doc.get("content") or {}).get("blocks") or [])
def block_range(block: dict[str, Any]) -> dict[str, int]:
    rng = block.get("range") or {}
    start = rng.get("start", block.get("idx", block.get("para_begin", 0)))
    end = rng.get("end", block.get("end_idx", start))
    return {"start": int(start or 0), "end": int(end or 0)}
def paragraph_text(block: dict[str, Any]) -> str:
    runs = extract_runs_from_snapshot_block(block)
    text = concat_run_texts(runs)
    if text:
        return text
    return str(block.get("text") or "")
def collect_notes_from_snapshot(content_doc: dict[str, Any]) -> dict[str, dict[str, Any]]:
    out: dict[str, dict[str, Any]] = {}
    roots = [content_doc]
    nested = content_doc.get("content")
    if isinstance(nested, dict):
        roots.append(nested)
    for root in roots:
        for bucket, kind in (("footnotes", "footnote"), ("endnotes", "endnote")):
            for item in root.get(bucket) or []:
                if not isinstance(item, dict):
                    continue
                note_id = str(item.get("id") or "").strip()
                if not note_id or note_id in out:
                    continue
                rng = item.get("range") or {}
                out[note_id] = {
                    "id": note_id,
                    "kind": str(item.get("type") or kind),
                    "text": str(item.get("text") or "").replace("\n\n", "\n"),
                    "index": item.get("index"),
                    "begin": rng.get("start"),
                    "end": rng.get("end"),
                }
    return out
def _slot_export_text(slot: dict[str, Any]) -> str:
    stype = str(slot.get("type") or "")
    if stype == "text":
        return str(slot.get("t") or slot.get("text") or "")
    if stype == "hyperlink":
        return str(slot.get("display_text") or slot.get("t") or slot.get("text") or "")
    if stype == "math":
        latex = str(slot.get("latex") or "").strip()
        return f"{MATH_TEXT_MARKER} {latex}" if latex else MATH_TEXT_MARKER
    if stype == "footnote":
        note_id = str(slot.get("note_id") or "").strip()
        return f"[^fn:{note_id}]" if note_id else ""
    if stype == "endnote":
        note_id = str(slot.get("note_id") or "").strip()
        return f"[^en:{note_id}]" if note_id else ""
    return ""
def paragraph_export_text(block: dict[str, Any]) -> str:
    slots = block.get("runs") or []
    if not isinstance(slots, list):
        return paragraph_text(block)
    chunks: list[str] = []
    for slot in slots:
        if not isinstance(slot, dict):
            continue
        stype = str(slot.get("type") or "")
        if stype in {"page_break", "section_break", "unknown", "image", "drawing"}:
            continue
        piece = _slot_export_text(slot)
        if piece:
            chunks.append(piece)
    text = "".join(chunks)
    if text:
        return text
    return paragraph_text(block)
def note_refs_in_block(block: dict[str, Any]) -> list[str]:
    refs: list[str] = []
    for slot in block.get("runs") or []:
        if not isinstance(slot, dict):
            continue
        if str(slot.get("type") or "") not in {"footnote", "endnote"}:
            continue
        note_id = str(slot.get("note_id") or "").strip()
        if note_id:
            refs.append(note_id)
    return refs
def format_footnotes_md(notes: dict[str, dict[str, Any]], referenced_ids: set[str]) -> str:
    if not referenced_ids:
        return ""
    lines = ["", "<!-- paper:footnotes -->"]
    for note_id in sorted(referenced_ids):
        item = notes.get(note_id)
        if not item:
            continue
        prefix = "en" if item.get("kind") == "endnote" else "fn"
        text = str(item.get("text") or "").strip()
        lines.append(f"[^{prefix}:{note_id}]: {text}")
    if len(lines) <= 2:
        return ""
    return "\n".join(lines) + "\n"
def visible_para_text(text: str) -> str:
    return NOTE_MARK_RE.sub("", str(text or ""))
def note_type_arg(kind: str) -> int:
    return 1 if str(kind or "") in {"endnote", "en"} else 0
def iter_note_marks(text: str) -> list[dict[str, str]]:
    out: list[dict[str, str]] = []
    raw = str(text or "")
    for match in NOTE_MARK_RE.finditer(raw):
        note_id = str(match.group("id") or "").strip()
        if not note_id:
            continue
        prefix = str(match.group("prefix") or "fn")
        out.append(
            {
                "id": note_id,
                "kind": "endnote" if prefix == "en" else "footnote",
                "prefix": prefix,
                "before_visible": visible_para_text(raw[: match.start()]),
            }
        )
    return out
def orig_note_ids(orig: dict[str, Any]) -> list[str]:
    refs = [str(item).strip() for item in (orig.get("note_refs") or []) if str(item).strip()]
    if refs:
        return refs
    return [item["id"] for item in iter_note_marks(str(orig.get("text") or ""))]
def split_md_and_notes(md: str) -> tuple[str, dict[str, dict[str, Any]]]:
    match = re.search(r"(?:\A|\n)<!--\s*paper:footnotes\s*-->[ \t]*\n", md, re.I)
    if not match:
        return md, {}
    body = md[: match.start()]
    rest = md[match.end() :]
    notes: dict[str, dict[str, Any]] = {}
    for line in rest.splitlines():
        item = re.match(r"\[\^(fn|en):([^\]]+)\]:\s*(.*)$", line.strip())
        if not item:
            continue
        prefix, note_id, text = item.group(1), item.group(2).strip(), item.group(3).strip()
        if not note_id:
            continue
        notes[note_id] = {
            "id": note_id,
            "kind": "endnote" if prefix == "en" else "footnote",
            "text": text,
        }
    return body, notes
def note_kind_in_block(block: dict[str, Any], note_id: str) -> str:
    for slot in block.get("runs") or []:
        if not isinstance(slot, dict):
            continue
        if str(slot.get("note_id") or "") != note_id:
            continue
        return "endnote" if str(slot.get("type") or "") == "endnote" else "footnote"
    return "footnote"
def bind_orig_identity(orig: dict[str, Any], live_block: dict[str, Any]) -> None:
    new_id = str(live_block.get("id") or "")
    if new_id:
        orig["id"] = new_id
    table_id = str(live_block.get("table_id") or "")
    if table_id:
        orig["table_id"] = table_id
    rng = block_range(live_block)
    orig["range"] = {"start": int(rng["start"]), "end": int(rng["end"])}
def live_block_at_start(content: dict[str, Any], start: int) -> dict[str, Any] | None:
    for block in snapshot_blocks(content):
        if int(block_range(block)["start"]) == start:
            return block
    return None
def escape_md_cell(text: str) -> str:
    return str(text or "").replace("\n", " ").replace("|", "\\|")
def table_has_merged_cells(block: dict[str, Any]) -> bool:
    table = block.get("table") or {}
    cells = table.get("cells")
    if not isinstance(cells, list):
        return False
    for cell in cells:
        if not isinstance(cell, dict):
            continue
        try:
            grid_span = int(cell.get("grid_span") or 1)
        except (TypeError, ValueError):
            grid_span = 1
        if (
            cell.get("is_merge_continue")
            or grid_span > 1
            or str(cell.get("v_merge") or "")
        ):
            return True
    return False
def table_to_markdown(block: dict[str, Any]) -> str | None:
    table = block.get("table") or {}
    rows = int(table.get("row_count") or 0)
    cols = int(table.get("col_count") or 0)
    cells = table.get("cells")
    if (
        rows <= 0
        or cols <= 0
        or not isinstance(cells, list)
        or table_has_merged_cells(block)
    ):
        return None
    grid = [["" for _ in range(cols)] for _ in range(rows)]
    for cell in cells:
        if not isinstance(cell, dict):
            continue
        row = cell.get("row")
        col = cell.get("col")
        if not isinstance(row, int) or not isinstance(col, int):
            return None
        r = row - 1 if row >= 1 else row
        c = col - 1 if col >= 1 else col
        if r < 0 or c < 0 or r >= rows or c >= cols:
            return None
        grid[r][c] = escape_md_cell(str(cell.get("text") or ""))
    header = "| " + " | ".join(grid[0]) + " |"
    sep = "| " + " | ".join("---" for _ in range(cols)) + " |"
    body = ["| " + " | ".join(row) + " |" for row in grid[1:]]
    return "\n".join([header, sep, *body])
def classify_snapshot_block(block: dict[str, Any]) -> dict[str, Any]:
    para_idx = int(block.get("para_idx") or 0)
    token = f"⟦P{para_idx}⟧"
    rng = block_range(block)
    item: dict[str, Any] = {
        "para_idx": para_idx,
        "id": str(block.get("id") or ""),
        "range": rng,
        "kind": "paragraph",
        "text": "",
        "preview": "",
        "table_id": "",
        "atomic_flags": [],
    }
    btype = str(block.get("type") or "")
    if btype == "table":
        md = table_to_markdown(block)
        item["table_id"] = str(block.get("id") or "")
        if md is None:
            item["kind"] = "atomic"
            item["atomic_flags"] = ["table"]
            item["text"] = token
            item["preview"] = f"table {para_idx}"
            entry = ctable.build_entry(block)
            item["table_entry"] = entry
            item["view"] = ctable.view_lines(entry)
        else:
            item["kind"] = "table"
            item["text"] = md
        return item
    text = paragraph_text(block)
    if paragraph_has_image(block):
        item["kind"] = "atomic"
        item["atomic_flags"] = ["image"]
        if paragraph_has_math(block):
            item["atomic_flags"].append("math")
        item["text"] = token
        item["preview"] = text.replace("\n", " ")
        return item
    has_math = paragraph_has_math(block)
    if has_math:
        item["kind"] = "paragraph"
        item["has_math"] = True
        item["math_rel_starts"] = math_rel_starts(block)
    elif paragraph_is_blank(block, text):
        item["kind"] = "blank"
        item["text"] = ""
        if _blank_page_break_paragraph(block):
            item["drop_break"] = True
        return item
    item["text"] = paragraph_export_text(block)
    refs = note_refs_in_block(block)
    if refs:
        item["note_refs"] = refs
    if snapshot_has_page_break_slot(block):
        item["drop_break"] = True
    if paragraph_has_field_pageref(block):
        item["has_field_pageref"] = True
    return item
def math_rel_starts(block: dict[str, Any]) -> list[int]:
    para = block_range(block)
    starts: list[int] = []
    for slot in block.get("runs") or []:
        if not isinstance(slot, dict) or slot.get("type") != "math":
            continue
        rng = slot.get("range") or {}
        start = rng.get("start")
        if not isinstance(start, int):
            continue
        if para["start"] <= start < para["end"]:
            start -= para["start"]
        starts.append(start)
    return starts
def snapshot_has_page_break_slot(block: dict[str, Any]) -> bool:
    if block.get("has_page_break") is True:
        return True
    for slot in block.get("runs") or []:
        if isinstance(slot, dict) and slot.get("type") == "page_break":
            return True
    return False
def page_break_slot_ranges(block: dict[str, Any]) -> list[dict[str, int]]:
    para = block_range(block)
    para_start = int(para["start"])
    para_end = int(para["end"])
    out: list[dict[str, int]] = []
    for slot in block.get("runs") or []:
        if not isinstance(slot, dict) or slot.get("type") != "page_break":
            continue
        rng = slot.get("range") or {}
        start, end = rng.get("start"), rng.get("end")
        if not isinstance(start, int) or not isinstance(end, int) or end <= start:
            continue
        if para_start <= start < para_end:
            begin, stop = start, end
        else:
            begin, stop = para_start + start, para_start + end
        if stop > begin:
            out.append({"begin": begin, "end": stop})
    out.sort(key=lambda item: item["begin"], reverse=True)
    return out
def export_comment(item: dict[str, Any]) -> str:
    flag = " field_pageref" if item.get("has_field_pageref") else ""
    return (
        f"<!-- paper:p para_idx={item['para_idx']} id={item['id']} "
        f"kind={item['kind']}{flag} -->"
    )
def block_to_md(item: dict[str, Any]) -> str:
    header = export_comment(item)
    kind = item["kind"]
    if kind == "blank":
        return header + "\n"
    if kind == "atomic":
        preview = str(item.get("preview") or "").strip()
        body = item["text"] if not preview else f"{item['text']} {preview}"
        view = "".join(f"{line}\n" for line in item.get("view") or [])
        return f"{header}\n{body}\n{view}"
    return f"{header}\n{item['text']}\n"
def export_from_snapshot(content_doc: dict[str, Any]) -> tuple[str, dict[str, Any]]:
    notes = collect_notes_from_snapshot(content_doc)
    items = [classify_snapshot_block(block) for block in snapshot_blocks(content_doc)]
    referenced_ids: set[str] = set()
    for item in items:
        for note_id in item.get("note_refs") or []:
            referenced_ids.add(str(note_id))
    body = "\n".join(block_to_md(item) for item in items).rstrip() + "\n"
    md = number_math_tokens(body + format_footnotes_md(notes, referenced_ids))
    src: dict[str, Any] = {"schema_version": SCHEMA_VERSION, "blocks": items}
    if notes:
        src["footnotes"] = notes
    doc_version = extract_doc_version(content_doc)
    if doc_version is not None:
        src["doc_version"] = doc_version
    return md, src
def strip_heading_marks(text: str) -> str:
    return HEADING_MARK_RE.sub("", text.strip())
def _body_chunks(body: str) -> list[str]:
    raw = body.strip("\n")
    if not raw.strip():
        return []
    return split_loose_chunks(raw)
def copy_block(slot: str, component_id: str = "", binding_id: str = "") -> dict[str, Any]:
    return {
        "kind": "copy",
        "slot": slot,
        "component_id": component_id,
        "binding_id": binding_id,
        "para_idx": None,
        "id": "",
        "text": "",
        "new": True,
    }
def marker_attrs(match: "re.Match[str]") -> dict[str, str]:
    raw = match.group("attrs") or ""
    attrs = {
        item.group("key"): item.group("value")
        for item in MARKER_ATTR_RE.finditer(raw)
    }
    for flag in ("field_pageref",):
        if re.search(r"(?:^|\s)" + re.escape(flag) + r"(?:\s|$)", raw):
            attrs[flag] = ""
    return attrs
def reject_stale_markers(md: str) -> None:
    match = STALE_MARKER_RE.search(md)
    if match:
        raise RuntimeError(
            f"工作面里有旧写法标记 {match.group(0)!r}；本执行器只认 paper: 前缀，"
            "请重新 export 工作面后再改"
        )
def number_math_tokens(md: str) -> str:
    counter = [0]
    def repl(_match: "re.Match[str]") -> str:
        counter[0] += 1
        return f"{MATH_TEXT_MARKER[:-1]}:{counter[0]}]"
    return re.compile(re.escape(MATH_TEXT_MARKER)).sub(repl, md)
def normalize_math_tokens(md: str) -> str:
    return MATH_NUMBERED_RE.sub(MATH_TEXT_MARKER, md)
def parse_comment_blocks(
    md: str, copy_slots: dict[str, str]
) -> list[dict[str, Any]] | None:
    matches = list(MARKER_RE.finditer(md))
    if not matches:
        return None
    out: list[dict[str, Any]] = []
    pending_page_start: dict[str, str] | None = None
    def append_block(block: dict[str, Any]) -> None:
        nonlocal pending_page_start
        if pending_page_start is not None:
            if block.get("kind") != "paragraph" or not str(block.get("text") or "").strip():
                raise RuntimeError("start-new-page 后必须紧跟一个非空文本段")
            block["start_new_page"] = True
            block["page_start_component_id"] = pending_page_start["component_id"]
            block["page_start_role_id"] = pending_page_start["role_id"]
            pending_page_start = None
        out.append(block)
    prefix = md[: matches[0].start()].strip()
    if prefix:
        for chunk in split_loose_chunks(prefix):
            append_block(chunk_to_new_block(chunk))
    for i, match in enumerate(matches):
        start = match.end()
        end = matches[i + 1].start() if i + 1 < len(matches) else len(md)
        name = match.group("name")
        attrs = marker_attrs(match)
        if name == "start-new-page":
            if pending_page_start:
                raise RuntimeError("连续 start-new-page 没有目标段")
            component_id = attrs.get("component", "")
            role_id = attrs.get("role", "")
            if not component_id and not role_id:
                raise RuntimeError("start-new-page 必须至少带 component 或 role")
            pending_page_start = {"component_id": component_id, "role_id": role_id}
            for chunk in _body_chunks(md[start:end]):
                append_block(chunk_to_new_block(chunk))
            continue
        if name == "copy":
            component_id = attrs.get("component", "")
            binding_id = attrs.get("binding", "")
            if not component_id or not binding_id:
                raise RuntimeError("copy 占位必须同时带 component 和 binding")
            slot = copy_slots.get(component_id, "")
            if not slot:
                raise RuntimeError(
                    f"copy 占位的 component={component_id!r} 在 paper_spec 里没有可复制的来源"
                )
            append_block(copy_block(slot, component_id, binding_id))
            for chunk in _body_chunks(md[start:end]):
                append_block(chunk_to_new_block(chunk))
            continue
        if "para_idx" not in attrs:
            raise RuntimeError("paper:p 锚点缺少 para_idx")
        para_idx = int(attrs["para_idx"])
        kind = attrs.get("kind") or "paragraph"
        orig_id = attrs.get("id", "")
        has_field_pageref = "field_pageref" in attrs
        chunks = _body_chunks(md[start:end])
        if not chunks:
            if kind == "blank":
                append_block(
                    {
                        "kind": "blank",
                        "para_idx": para_idx,
                        "id": orig_id,
                        "text": "",
                        "new": False,
                    }
                )
            continue
        for ci, chunk in enumerate(chunks):
            block = chunk_to_new_block(chunk)
            if ci == 0:
                block["new"] = False
                block["para_idx"] = para_idx
                block["id"] = orig_id
                if has_field_pageref:
                    block["has_field_pageref"] = True
                if kind == "atomic" or block["kind"] == "atomic":
                    block["kind"] = "atomic"
                    token_m = ATOMIC_TOKEN_RE.search(chunk)
                    pid = int(token_m.group(1)) if token_m else para_idx
                    block["para_idx"] = pid
                    block["text"] = f"⟦P{pid}⟧"
                    block["view"] = [ln.strip() for ln in chunk.split("\n")[1:] if ln.strip()]
                elif kind == "table":
                    block["kind"] = "table"
            else:
                block["new"] = True
                block["_split_of"] = para_idx
            append_block(block)
    if pending_page_start:
        raise RuntimeError("start-new-page 后缺少目标段")
    return out
def looks_like_table(text: str) -> bool:
    lines = [ln for ln in text.strip().splitlines() if ln.strip()]
    if len(lines) < 2:
        return False
    return all(ln.strip().startswith("|") for ln in lines[:2])
def parse_markdown_table(text: str) -> list[list[str]]:
    lines = [line.strip() for line in text.strip().splitlines() if line.strip()]
    if not looks_like_table(text) or len(lines) < 2:
        raise RuntimeError("不是有效的 Markdown 表")
    def split_row(line: str) -> list[str]:
        body = line[1:] if line.startswith("|") else line
        if body.endswith("|"):
            body = body[:-1]
        cells: list[str] = []
        current: list[str] = []
        escaped = False
        for char in body:
            if escaped:
                current.append(char)
                escaped = False
            elif char == "\\":
                escaped = True
            elif char == "|":
                cells.append("".join(current).strip())
                current = []
            else:
                current.append(char)
        if escaped:
            current.append("\\")
        cells.append("".join(current).strip())
        return cells
    header = split_row(lines[0])
    separator = split_row(lines[1])
    if not header or len(separator) != len(header) or any(not re.fullmatch(r":?-{3,}:?", cell) for cell in separator):
        raise RuntimeError("Markdown 表缺少与表头等宽的分隔行")
    rows = [header]
    for line in lines[2:]:
        row = split_row(line)
        if len(row) != len(header):
            raise RuntimeError("Markdown 表各行列数必须一致")
        rows.append(row)
    return rows
def split_loose_chunks(md: str) -> list[str]:
    parts = re.split(r"\n\s*\n", md.strip("\n"))
    return [p.strip("\n") for p in parts if p.strip() or p == ""]
def chunk_to_new_block(chunk: str) -> dict[str, Any]:
    text = chunk.strip("\n")
    token_m = ATOMIC_TOKEN_RE.search(text)
    if token_m:
        return {
            "kind": "atomic",
            "para_idx": int(token_m.group(1)),
            "id": "",
            "text": f"⟦P{token_m.group(1)}⟧",
            "new": True,
        }
    if looks_like_table(text.strip()):
        return {"kind": "table", "para_idx": None, "id": "", "text": text.strip(), "new": True}
    if not text.strip():
        return {"kind": "blank", "para_idx": None, "id": "", "text": "", "new": True}
    return {"kind": "paragraph", "para_idx": None, "id": "", "text": text, "new": True}
def parse_edited_md(
    md: str, copy_slots: dict[str, str] | None = None
) -> list[dict[str, Any]]:
    body, _ = split_md_and_notes(md)
    commented = parse_comment_blocks(body, copy_slots or {})
    if commented is not None:
        return commented
    return [chunk_to_new_block(chunk) for chunk in split_loose_chunks(body)]
def page_start_intents_from_blocks(blocks: list[dict[str, Any]]) -> list[dict[str, Any]]:
    intents: list[dict[str, Any]] = []
    for block_order, block in enumerate(blocks):
        if not block.get("start_new_page"):
            continue
        text = str(block.get("text") or "").strip()
        if block.get("kind") != "paragraph" or not text:
            raise RuntimeError("start-new-page 只能标在非空文本段之前")
        source_para_idx = block.get("para_idx")
        intents.append(
            {
                "intent_id": f"page-start-{len(intents)}",
                "target_text": text,
                "authored_block_order": block_order,
                "source_para_idx": (
                    source_para_idx
                    if isinstance(source_para_idx, int)
                    and not isinstance(source_para_idx, bool)
                    else None
                ),
                "student_para_idx": None,
                "component_id": str(block.get("page_start_component_id") or ""),
                "role_id": str(block.get("page_start_role_id") or ""),
                "role": "",
            }
        )
    return intents
def validate_anchored_blocks(origs: list[dict[str, Any]], news: list[dict[str, Any]]) -> list[dict[str, Any]]:
    failures: list[dict[str, Any]] = []
    by_para: dict[int, tuple[int, dict[str, Any]]] = {}
    for orig_i, orig in enumerate(origs):
        para_idx = orig.get("para_idx")
        if not isinstance(para_idx, int):
            failures.append({"reason": "invalid_snapshot_anchor", "orig": orig_i, "para_idx": para_idx})
            continue
        if para_idx in by_para:
            failures.append({"reason": "duplicate_snapshot_anchor", "para_idx": para_idx})
            continue
        by_para[para_idx] = (orig_i, orig)
    seen_anchors: set[int] = set()
    for new_i, new in enumerate(news):
        if new.get("kind") == "copy":
            continue
        if new.get("new") is True:
            if new.get("kind") == "atomic":
                failures.append(
                    {"reason": "unanchored_structural_block", "new": new_i, "kind": new.get("kind")}
                )
                continue
            if new.get("kind") == "paragraph" and ctable.STRAY_TABLE_RE.match(str(new.get("text") or "")):
                failures.append(
                    {
                        "reason": "stray_table_markup",
                        "new": new_i,
                        "text": str(new.get("text") or "")[:80],
                        "detail": "<table> 展示行必须紧跟 ⟦Pn⟧ 且中间不能有空行；要新建表请写 Markdown 表",
                    }
                )
                continue
            if new.get("kind") == "table":
                try:
                    parse_markdown_table(str(new.get("text") or ""))
                except RuntimeError as exc:
                    failures.append(
                        {
                            "reason": "invalid_new_table",
                            "new": new_i,
                            "detail": str(exc),
                        }
                    )
            if any(same_keep(orig, new) for orig in origs):
                failures.append(
                    {"reason": "unanchored_existing_block", "new": new_i, "text": str(new.get("text") or "")[:80]}
                )
            continue
        para_idx = new.get("para_idx")
        if not isinstance(para_idx, int) or para_idx not in by_para:
            failures.append({"reason": "unknown_anchor", "new": new_i, "para_idx": para_idx})
            continue
        orig_i, orig = by_para[para_idx]
        if para_idx in seen_anchors:
            failures.append({"reason": "duplicate_anchor", "new": new_i, "para_idx": para_idx})
            continue
        seen_anchors.add(para_idx)
        if new.get("kind") != orig.get("kind"):
            failures.append(
                {
                    "reason": "anchor_kind_mismatch",
                    "new": new_i,
                    "para_idx": para_idx,
                    "expected_kind": orig.get("kind"),
                    "actual_kind": new.get("kind"),
                }
            )
            continue
        if orig.get("kind") == "atomic" and not same_keep(orig, new):
            failures.append(
                {
                    "reason": "immutable_structural_block_changed",
                    "new": new_i,
                    "para_idx": para_idx,
                    "kind": orig.get("kind"),
                }
            )
            continue
        if orig.get("kind") == "atomic":
            table_errors, _ = complex_table_edit(orig, new)
            if table_errors:
                failures.append(
                    {
                        "reason": "invalid_complex_table_edit",
                        "new": new_i,
                        "para_idx": para_idx,
                        "detail": "；".join(table_errors)[:800],
                    }
                )
                continue
        new["_orig_index"] = orig_i
    return failures
def same_keep(orig: dict[str, Any], new: dict[str, Any]) -> bool:
    if orig["kind"] == "atomic":
        return new.get("kind") == "atomic" and new.get("text") == orig["text"]
    if orig["kind"] == "blank":
        return new.get("kind") == "blank" or not str(new.get("text") or "").strip()
    return str(new.get("text") or "").strip("\n") == str(orig.get("text") or "").strip("\n")
def complex_table_edit(orig: dict[str, Any], new: dict[str, Any]) -> tuple[list[str], list[dict[str, Any]]]:
    entry = orig.get("table_entry")
    view = new.get("view") or []
    if not entry or not view or view == (orig.get("view") or []):
        return [], []
    return ctable.check_view(entry, view)
def same_anchor(orig: dict[str, Any], new: dict[str, Any]) -> bool:
    orig_p = orig.get("para_idx")
    new_p = new.get("para_idx")
    if orig_p is None or new_p is None:
        return False
    try:
        return int(orig_p) == int(new_p)
    except (TypeError, ValueError):
        return False
def match_parts_to_orig(orig_text: str, parts: list[str]) -> bool:
    ptr = 0
    o = orig_text
    for i, part in enumerate(parts):
        if i > 0:
            while ptr < len(o) and o[ptr] in SEP_CHARS:
                ptr += 1
        if not o.startswith(part, ptr):
            return False
        ptr += len(part)
    while ptr < len(o) and o[ptr] in SEP_CHARS:
        ptr += 1
    return ptr == len(o)
def find_split(orig: dict[str, Any], news: list[dict[str, Any]]) -> int | None:
    if orig["kind"] not in {"paragraph", "blank"}:
        return None
    orig_text = str(orig.get("text") or "")
    max_k = min(12, len(news))
    for k in range(2, max_k + 1):
        parts_blocks = news[:k]
        if any(b.get("kind") not in {"paragraph", "blank"} for b in parts_blocks):
            continue
        parts = [str(b.get("text") or "") for b in parts_blocks]
        if any(p == "" and parts_blocks[i]["kind"] != "blank" for i, p in enumerate(parts)):
            continue
        if orig_text.strip() and any(not str(p).strip() for p in parts):
            continue
        if match_parts_to_orig(orig_text, parts):
            return k
    if news and same_anchor(orig, news[0]) and news[0].get("kind") in {"paragraph", "blank"}:
        n = 1
        while (
            n < len(news)
            and news[n].get("new") is True
            and news[n].get("kind") in {"paragraph", "blank"}
        ):
            n += 1
        if n >= 2:
            return n
    return None
def find_merge(origs: list[dict[str, Any]], new: dict[str, Any]) -> int | None:
    if new.get("kind") not in {"paragraph", "blank"}:
        return None
    new_text = str(new.get("text") or "")
    max_k = min(8, len(origs))
    for k in range(2, max_k + 1):
        chunk = origs[:k]
        if any(b["kind"] not in {"paragraph", "blank"} for b in chunk):
            continue
        parts = [str(b.get("text") or "") for b in chunk]
        if any(not str(p).strip() for p in parts):
            continue
        later_has_math = any(
            b.get("has_math") or MATH_TEXT_MARKER in str(b.get("text") or "")
            for b in chunk[1:]
        )
        if later_has_math:
            continue
        if match_parts_to_orig(new_text, parts) or "".join(parts) == new_text:
            return k
    return None
def slot_role_matches(slot: str, role: str) -> bool:
    role = str(role or "").strip()
    slot = str(slot or "").strip()
    if not slot or not role:
        return False
    if slot in {"封面", "cover"}:
        return role in COVER_SLOT_ROLES
    if slot in {"声明", "承诺书"}:
        return any(role == prefix or role.startswith(prefix) for prefix in DECLARE_SLOT_PREFIXES)
    return role == slot or role.startswith(slot)
def collect_slot_para_indices(template_roles: dict[str, Any], slot: str) -> list[int]:
    indices: list[int] = []
    for block in template_roles.get("blocks") or []:
        if not isinstance(block, dict):
            continue
        roles = [str(block.get("role") or "")]
        for run in block.get("runs") or []:
            if isinstance(run, dict):
                roles.append(str(run.get("role") or ""))
        if not any(slot_role_matches(slot, role) for role in roles):
            continue
        para_idx = block.get("para_idx")
        if isinstance(para_idx, int):
            indices.append(para_idx)
    for image in template_roles.get("images") or []:
        if not isinstance(image, dict):
            continue
        if not slot_role_matches(slot, str(image.get("role") or "")):
            continue
        nearby = image.get("nearby_para_idx")
        if isinstance(nearby, int):
            indices.append(nearby)
    return cluster_contiguous(indices)
def extend_to_terminal_section_break(
    template_roles: dict[str, Any],
    template_content: dict[str, Any],
    para_indices: list[int],
) -> list[int]:
    if not para_indices:
        return []
    indices = sorted(set(para_indices))
    lo, hi = indices[0], indices[-1]
    terminal_idx: int | None = None
    for section in template_roles.get("sections") or []:
        if not isinstance(section, dict):
            continue
        span = section.get("para_span") or {}
        start, end = span.get("start"), span.get("end")
        if start == lo and isinstance(end, int) and end == hi + 1:
            terminal_idx = end
            break
    if terminal_idx is None:
        return indices
    terminal = next(
        (
            block
            for block in snapshot_blocks(template_content)
            if isinstance(block, dict) and block.get("para_idx") == terminal_idx
        ),
        None,
    )
    if not isinstance(terminal, dict):
        return indices
    has_section_break = terminal.get("has_section_break") is True or any(
        isinstance(run, dict) and run.get("type") == "section_break"
        for run in (terminal.get("runs") or [])
    )
    if not has_section_break or not paragraph_is_blank(
        terminal, paragraph_text(terminal)
    ):
        return indices
    return [*indices, terminal_idx]
def cluster_contiguous(indices: list[int], gap: int = 3) -> list[int]:
    if not indices:
        return []
    ordered = sorted(set(indices))
    out = [ordered[0]]
    for value in ordered[1:]:
        if value - out[-1] <= gap:
            out.append(value)
        else:
            break
    return out
def gcp_closed_range(content_doc: dict[str, Any], para_indices: list[int]) -> dict[str, int]:
    if not para_indices:
        raise RuntimeError("copy role 没有对应 para_idx")
    lo = min(para_indices)
    hi = max(para_indices)
    starts: list[int] = []
    ends: list[int] = []
    for block in snapshot_blocks(content_doc):
        para_idx = block.get("para_idx")
        if not isinstance(para_idx, int) or para_idx < lo or para_idx > hi:
            continue
        rng = block_range(block)
        starts.append(int(rng["start"]))
        ends.append(int(rng["end"]))
    if not starts:
        raise RuntimeError(f"copy role para_idx {lo}-{hi} 在 Word 复制源 snapshot 里没有 range")
    return {"begin": min(starts), "end": max(ends)}
def source_section_geometry(
    template_roles: dict[str, Any],
    template_content: dict[str, Any],
    para_indices: list[int],
) -> dict[str, Any]:
    lo, hi = min(para_indices), max(para_indices)
    touched: list[dict[str, Any]] = []
    for section in template_roles.get("sections") or []:
        if not isinstance(section, dict):
            continue
        span = section.get("para_span") or {}
        start, end = span.get("start"), span.get("end")
        if not isinstance(start, int) or not isinstance(end, int):
            continue
        if end < lo or start > hi:
            continue
        if lo <= start and hi >= end:
            coverage = "full"
        elif lo > start and hi < end:
            coverage = "middle"
        elif lo <= start:
            coverage = "head"
        else:
            coverage = "tail"
        touched.append(
            {
                "section_id": str(section.get("section_id") or ""),
                "order": int(section.get("order") or 0),
                "para_span": {"start": start, "end": end},
                "coverage": coverage,
            }
        )
    touched.sort(key=lambda item: int(item["order"]))
    if touched and all(item["coverage"] == "full" for item in touched):
        relation = "full_sections"
    elif len(touched) > 1:
        relation = "cross_boundary"
    else:
        relation = "within_section"
    contains_section_break = relation == "cross_boundary"
    if not contains_section_break:
        for block in snapshot_blocks(template_content):
            para_idx = block.get("para_idx")
            if not isinstance(para_idx, int) or para_idx < lo or para_idx > hi:
                continue
            if block.get("has_section_break") is True or any(
                isinstance(slot, dict) and slot.get("type") == "section_break"
                for slot in (block.get("runs") or [])
            ):
                contains_section_break = True
                break
    if contains_section_break and relation == "within_section":
        relation = "cross_boundary"
    return {
        "section_relation": relation,
        "contains_section_break": contains_section_break,
        "source_sections": touched,
    }
def resolve_copy_slot(
    slot: str,
    template_roles: dict[str, Any],
    template_content: dict[str, Any],
) -> dict[str, Any]:
    para_indices = collect_slot_para_indices(template_roles, slot)
    if not para_indices:
        raise RuntimeError(f"template_roles 里找不到 copy role={slot!r} 对应的 role")
    para_indices = extend_to_terminal_section_break(
        template_roles, template_content, para_indices
    )
    source_range = gcp_closed_range(template_content, para_indices)
    geometry = source_section_geometry(template_roles, template_content, para_indices)
    source_section_ids = [
        str(item.get("section_id") or "")
        for item in geometry["source_sections"]
        if item.get("coverage") == "full" and str(item.get("section_id") or "").strip()
    ]
    return {
        "slot": slot,
        "para_indices": para_indices,
        "source_range": source_range,
        **geometry,
        "copy_kind": (
            "section"
            if geometry["section_relation"] == "full_sections"
            else "blocks"
        ),
        "source_section_ids": source_section_ids,
    }
def load_json_file(path: str) -> dict[str, Any]:
    with open(path, encoding="utf-8") as handle:
        payload = json.load(handle)
    if not isinstance(payload, dict):
        raise RuntimeError(f"{path} 不是 json object")
    return payload
def enrich_copy_ops(report: dict[str, Any], output_dir: str) -> None:
    copies = [op for op in report.get("structural_ops") or [] if op.get("op") == "copy"]
    if not copies:
        return
    roles_path = os.path.join(output_dir, "template_roles.json")
    snap_path = os.path.join(output_dir, "template_content_snapshot.json")
    if not os.path.isfile(roles_path) or not os.path.isfile(snap_path):
        report.setdefault("failures", []).append(
            {
                "reason": "copy_needs_template",
                "detail": "md 里有 copy，但缺少 Word 复制源的 template_roles.json / template_content_snapshot.json",
            }
        )
        report["ok"] = False
        return
    template_roles = load_json_file(roles_path)
    template_content = load_json_file(snap_path)
    for copy_order, op in enumerate(copies):
        slot = str(op.get("slot") or "")
        try:
            resolved = resolve_copy_slot(slot, template_roles, template_content)
        except RuntimeError as exc:
            report.setdefault("failures", []).append(
                {"reason": "copy_slot_unresolved", "slot": slot, "detail": str(exc)}
            )
            report["ok"] = False
            continue
        op["source_range"] = resolved["source_range"]
        op["template_para_indices"] = resolved["para_indices"]
        op["copy_id"] = f"copy-{copy_order}"
        op["copy_kind"] = resolved["copy_kind"]
        op["source_section_ids"] = resolved["source_section_ids"]
        op["section_relation"] = resolved["section_relation"]
        op["contains_section_break"] = resolved["contains_section_break"]
        op["source_sections"] = resolved["source_sections"]
def is_allowed_insert(block: dict[str, Any]) -> bool:
    if block.get("kind") in {"atomic", "copy"}:
        return False
    if block.get("has_math") or MATH_TEXT_MARKER in str(block.get("text") or ""):
        return False
    return True
def _is_nontext_block(orig: dict[str, Any]) -> bool:
    if orig.get("kind") in {"atomic", "table"}:
        return True
    if orig.get("has_math") or MATH_TEXT_MARKER in str(orig.get("text") or ""):
        return True
    return False
MOVE_COST_TABLE = 40
MOVE_COST_TEXT = 10
MOVE_COST_ATOMIC = 1
def move_cost(orig: dict[str, Any]) -> int:
    if orig.get("kind") == "table":
        return MOVE_COST_TABLE
    if _is_nontext_block(orig):
        return MOVE_COST_ATOMIC
    return MOVE_COST_TEXT
def _split_group(news: list[dict[str, Any]], j: int) -> list[int]:
    para_idx = news[j].get("para_idx")
    if para_idx is None:
        return []
    out: list[int] = []
    k = j + 1
    while k < len(news) and news[k].get("_split_of") == para_idx:
        out.append(k)
        k += 1
    return out
def match_blocks(
    origs: list[dict[str, Any]], news: list[dict[str, Any]]
) -> dict[str, Any]:
    matched: set[int] = {int(b["_orig_index"]) for b in news if "_orig_index" in b}
    pairs: list[dict[str, Any]] = []
    authored: list[int] = []
    absorbed: set[int] = set()
    consumed: set[int] = set()
    for j, new in enumerate(news):
        if j in consumed:
            continue
        if "_orig_index" not in new:
            authored.append(j)
            continue
        orig_i = int(new["_orig_index"])
        group = [j, *_split_group(news, j)]
        if len(group) > 1 and not same_keep(origs[orig_i], new):
            k = find_split(origs[orig_i], [news[x] for x in group]) or len(group)
            consumed.update(group[1:k])
            pairs.append(
                {
                    "orig": orig_i,
                    "new": j,
                    "parts": [str(news[x].get("text") or "") for x in group[:k]],
                    "merge_count": 0,
                }
            )
            continue
        count = find_merge(origs[orig_i:], new)
        if count is not None and all(
            (orig_i + step) not in matched for step in range(1, count)
        ):
            absorbed.update(range(orig_i + 1, orig_i + count))
            pairs.append({"orig": orig_i, "new": j, "parts": None, "merge_count": count})
            continue
        pairs.append({"orig": orig_i, "new": j, "parts": None, "merge_count": 0})
    dropped = sorted(set(range(len(origs))) - matched - absorbed)
    return {
        "pairs": pairs,
        "authored": authored,
        "absorbed": absorbed,
        "dropped": dropped,
    }
def order_blocks(
    origs: list[dict[str, Any]], pairs: list[dict[str, Any]]
) -> tuple[set[int], list[int]]:
    if not pairs:
        return set(), []
    costs = [move_cost(origs[item["orig"]]) for item in pairs]
    best: list[tuple[int, int]] = []
    prev: list[int] = [-1] * len(pairs)
    for a in range(len(pairs)):
        current = (costs[a], 1)
        for b in range(a):
            if pairs[b]["orig"] >= pairs[a]["orig"]:
                continue
            candidate = (best[b][0] + costs[a], best[b][1] + 1)
            if candidate > current:
                current = candidate
                prev[a] = b
        best.append(current)
    cursor = max(range(len(pairs)), key=lambda x: (best[x], -pairs[x]["orig"]))
    kept: set[int] = set()
    while cursor >= 0:
        kept.add(cursor)
        cursor = prev[cursor]
    return kept, [n for n in range(len(pairs)) if n not in kept]
def min_moves_lower_bound(pairs: list[dict[str, Any]]) -> int:
    if not pairs:
        return 0
    order = [item["orig"] for item in pairs]
    best = [1] * len(order)
    for a in range(len(order)):
        for b in range(a):
            if order[b] < order[a]:
                best[a] = max(best[a], best[b] + 1)
    return len(order) - max(best)
def anchor_after(
    news: list[dict[str, Any]], pairs: list[dict[str, Any]], kept: set[int]
) -> list[int | None]:
    kept_at: dict[int, int] = {pairs[n]["new"]: pairs[n]["orig"] for n in kept}
    table: list[int | None] = [None] * (len(news) + 1)
    carry: int | None = None
    for j in range(len(news) - 1, -1, -1):
        if j in kept_at:
            carry = kept_at[j]
        table[j] = carry
    return table
def _text_op(
    orig: dict[str, Any], new: dict[str, Any], orig_i: int, new_j: int
) -> dict[str, Any] | None:
    if same_keep(orig, new):
        edits = complex_table_edit(orig, new)[1] if orig.get("kind") == "atomic" else []
        if not edits:
            return None
        return {
            "op": "replace_complex_table",
            "orig": orig_i,
            "new": new_j,
            "edits": edits,
            "para_idx": orig["para_idx"],
        }
    op = "replace_table" if orig.get("kind") == "table" else "replace"
    return {
        "op": op,
        "orig": orig_i,
        "new": new_j,
        "text": str(new.get("text") or ""),
        "old_text": str(orig.get("text") or ""),
        "para_idx": orig["para_idx"],
    }
def _delete_op(orig: dict[str, Any], orig_i: int) -> dict[str, Any]:
    return {
        "op": "delete",
        "orig": orig_i,
        "para_idx": orig["para_idx"],
        "kind": orig["kind"],
        "text": str(orig.get("text") or orig.get("preview") or "")[:80],
    }
def _check_plan_invariants(
    origs: list[dict[str, Any]],
    ops: list[dict[str, Any]],
    matched: dict[str, Any],
    kept: set[int],
    lower_bound: int,
) -> None:
    pairs = matched["pairs"]
    kept_origs = {pairs[n]["orig"] for n in kept}
    if pairs and not kept:
        raise RuntimeError(
            f"对齐器内部不变量被破坏：{len(pairs)} 个配对块无一保留，"
            "保序骨架为空（非空序列的最大权保序子序列不可能为空）"
        )
    for op in ops:
        before = op.get("before_orig")
        if before is None:
            continue
        if int(before) not in kept_origs:
            raise RuntimeError(
                f"对齐器内部不变量被破坏：{op.get('op')} 的落点 "
                f"before_orig={before} 不是保留块；落点只能挂在保序骨架上"
            )
    covered: dict[int, str] = {}
    def claim(orig_i: int, role: str) -> None:
        if orig_i in covered:
            raise RuntimeError(
                f"对齐器内部不变量被破坏：orig={orig_i} 同时被 "
                f"{covered[orig_i]} 和 {role} 占用"
            )
        covered[orig_i] = role
    merge_heads = {int(op["orig"]) for op in ops if op.get("op") == "merge"}
    for op in ops:
        kind = op.get("op")
        if kind == "merge":
            start = int(op["orig"])
            for step in range(int(op["count"])):
                claim(start + step, "merge")
        elif kind in {"keep", "replace", "replace_table", "replace_complex_table", "split", "delete"}:
            claim(int(op["orig"]), kind)
        elif kind == "move":
            if int(op["orig"]) not in merge_heads:
                claim(int(op["orig"]), kind)
    missing = sorted(set(range(len(origs))) - set(covered))
    if missing:
        raise RuntimeError(
            f"对齐器内部不变量被破坏：原块未被计划覆盖 orig={missing[:20]}"
        )
    moves = len(pairs) - len(kept)
    if moves < lower_bound:
        raise RuntimeError(
            f"对齐器内部不变量被破坏：搬移 {moves} 次低于理论下界 {lower_bound}，"
            "保留集合不是保序子序列"
        )
def align_blocks(origs: list[dict[str, Any]], news: list[dict[str, Any]]) -> dict[str, Any]:
    failures = validate_anchored_blocks(origs, news)
    if failures:
        return {
            "ok": False,
            "ops": [],
            "structural_ops": [],
            "failures": failures,
            "kept": 0,
            "n_orig": len(origs),
            "n_new": len(news),
        }
    matched = match_blocks(origs, news)
    pairs = matched["pairs"]
    kept, moved = order_blocks(origs, pairs)
    anchors = anchor_after(news, pairs, kept)
    pair_at_news = {item["new"]: n for n, item in enumerate(pairs)}
    authored_news = set(matched["authored"])
    moved_set = set(moved)
    pending_delete = list(matched["dropped"])
    ops: list[dict[str, Any]] = []
    def anchor_pair(new_j: int) -> tuple[int | None, int | None]:
        before = anchors[new_j]
        return before, (origs[before]["para_idx"] if before is not None else None)
    def flush_deletes_before(orig_i: int) -> None:
        while pending_delete and pending_delete[0] < orig_i:
            ops.append(_delete_op(origs[pending_delete[0]], pending_delete[0]))
            pending_delete.pop(0)
    for j, new in enumerate(news):
        if j in authored_news:
            before, before_para = anchor_pair(j)
            if new.get("kind") == "copy":
                ops.append(
                    {
                        "op": "copy",
                        "slot": str(new.get("slot") or ""),
                        "new": j,
                        "before_orig": before,
                        "before_para_idx": before_para,
                    }
                )
                continue
            if not is_allowed_insert(new):
                failures.append(
                    {
                        "reason": "atomic_moved_or_mismatch"
                        if new.get("kind") == "atomic"
                        else "wording_or_unsupported",
                        "orig_para_idx": before_para,
                        "new_text": str(new.get("text") or "")[:80],
                    }
                )
                continue
            ops.append(
                {
                    "op": "insert",
                    "new": j,
                    "text": strip_heading_marks(str(new.get("text") or "")),
                    "kind": new.get("kind"),
                    "before_orig": before,
                    "before_para_idx": before_para,
                }
            )
            continue
        if j not in pair_at_news:
            continue
        pair_i = pair_at_news[j]
        item = pairs[pair_i]
        orig_i = int(item["orig"])
        orig = origs[orig_i]
        parts = item["parts"]
        merge_count = int(item.get("merge_count") or 0)
        if merge_count:
            flush_deletes_before(orig_i)
            ops.append(
                {
                    "op": "merge",
                    "orig": orig_i,
                    "count": merge_count,
                    "new": j,
                    "text": str(new.get("text") or ""),
                    "para_idx": orig["para_idx"],
                }
            )
            if pair_i not in moved_set:
                continue
        if pair_i in moved_set:
            before, before_para = anchor_pair(j)
            move_text = (
                str(orig.get("text") or "")
                if merge_count
                else str((parts[0] if parts else new.get("text")) or orig.get("text") or "")
            )
            move_op = {
                "op": "move",
                "orig": orig_i,
                "new": j,
                "text": move_text,
                "old_text": str(orig.get("text") or ""),
                "para_idx": orig["para_idx"],
                "before_orig": before,
                "before_para_idx": before_para,
                "kind": orig.get("kind"),
            }
            table_edits = complex_table_edit(orig, new)[1] if orig.get("kind") == "atomic" else []
            if table_edits:
                move_op["table_edits"] = table_edits
            ops.append(move_op)
            for part in (parts or [])[1:]:
                ops.append(
                    {
                        "op": "insert",
                        "new": j,
                        "text": strip_heading_marks(part),
                        "kind": "paragraph",
                        "before_orig": before,
                        "before_para_idx": before_para,
                    }
                )
            continue
        flush_deletes_before(orig_i)
        if parts:
            ops.append(
                {
                    "op": "split",
                    "orig": orig_i,
                    "new": j,
                    "parts": parts,
                    "para_idx": orig["para_idx"],
                }
            )
            continue
        text_op = _text_op(orig, new, orig_i, j)
        if text_op is None:
            ops.append({"op": "keep", "orig": orig_i, "new": j, "para_idx": orig["para_idx"]})
        else:
            ops.append(text_op)
    for orig_i in pending_delete:
        ops.append(_delete_op(origs[orig_i], orig_i))
    lower_bound = min_moves_lower_bound(pairs)
    if not failures:
        _check_plan_invariants(origs, ops, matched, kept, lower_bound)
    structural = [op for op in ops if op["op"] != "keep"]
    report = {
        "ok": not failures,
        "ops": ops,
        "structural_ops": structural,
        "failures": failures,
        "kept": sum(1 for op in ops if op["op"] == "keep"),
        "moves": len(moved),
        "min_moves": lower_bound,
        "n_orig": len(origs),
        "n_new": len(news),
    }
    attach_drop_page_break_ops(report, origs)
    return report
def deleted_orig_indexes(ops: list[dict[str, Any]]) -> set[int]:
    deleted: set[int] = set()
    for op in ops:
        kind = op.get("op")
        if kind == "delete" and not op.get("from_move"):
            deleted.add(int(op["orig"]))
        elif kind == "merge":
            start = int(op["orig"])
            count = int(op["count"])
            deleted.update(range(start + 1, start + count))
    return deleted
def attach_drop_page_break_ops(
    report: dict[str, Any],
    origs: list[dict[str, Any]],
) -> None:
    if not report.get("ok"):
        return
    deleted = deleted_orig_indexes(report.get("ops") or [])
    moved = {
        int(op["orig"])
        for op in report.get("ops") or []
        if op.get("op") == "move" and op.get("orig") is not None
    }
    cancelled_moves: set[int] = set()
    extra: list[dict[str, Any]] = []
    for orig_i, orig in enumerate(origs):
        if orig_i in deleted:
            continue
        if not orig.get("drop_break"):
            continue
        kind = orig.get("kind")
        para_idx = orig.get("para_idx")
        if not isinstance(para_idx, int):
            continue
        if kind == "blank":
            if orig_i in moved:
                cancelled_moves.add(orig_i)
            extra.append(_delete_op(orig, orig_i))
            continue
        if kind != "paragraph":
            continue
        extra.append({"op": "drop_page_break", "orig": orig_i, "para_idx": para_idx})
    if cancelled_moves:
        for key in ("ops", "structural_ops"):
            report[key] = [
                op
                for op in report.get(key) or []
                if not (op.get("op") == "move" and int(op["orig"]) in cancelled_moves)
            ]
        report["moves"] = max(0, int(report.get("moves") or 0) - len(cancelled_moves))
    if extra:
        report["structural_ops"] = list(report.get("structural_ops") or []) + extra
def attach_footnote_ops(
    report: dict[str, Any],
    src: dict[str, Any],
    news: list[dict[str, Any]],
    sidecar: dict[str, dict[str, Any]],
) -> None:
    if not report.get("ok"):
        return
    origs = [block for block in (src.get("blocks") or []) if isinstance(block, dict)]
    src_notes = src.get("footnotes") if isinstance(src.get("footnotes"), dict) else {}
    extra: list[dict[str, Any]] = []
    orig_by_para: dict[int, int] = {}
    for orig_i, orig in enumerate(origs):
        para_idx = orig.get("para_idx")
        if isinstance(para_idx, int):
            orig_by_para[para_idx] = orig_i
    marks_on_orig: dict[int, list[dict[str, str]]] = {i: [] for i in range(len(origs))}
    new_para_inserts: list[tuple[str, list[dict[str, str]]]] = []
    for block in news:
        text = str(block.get("text") or "")
        marks = iter_note_marks(text)
        if not marks:
            continue
        host_visible = visible_para_text(text)
        if block.get("new") is True:
            new_para_inserts.append((host_visible, marks))
            continue
        para_idx = block.get("para_idx")
        if isinstance(para_idx, int) and para_idx in orig_by_para:
            for mark in marks:
                item = dict(mark)
                item["host_visible"] = host_visible
                marks_on_orig[orig_by_para[para_idx]].append(item)
    deleted = deleted_orig_indexes(report.get("ops") or [])
    touched: set[int] = set(deleted)
    for op in report.get("ops") or []:
        kind = op.get("op")
        if op.get("orig") is None:
            continue
        orig_i = int(op["orig"])
        if kind in {"split", "merge"}:
            touched.add(orig_i)
        elif kind in {"replace", "move"} and visible_para_text(
            str(op.get("old_text") or "")
        ) != visible_para_text(str(op.get("text") or "")):
            touched.add(orig_i)
    for orig_i, orig in enumerate(origs):
        old_ids = orig_note_ids(orig)
        new_marks = [] if orig_i in deleted else marks_on_orig[orig_i]
        new_ids = [mark["id"] for mark in new_marks]
        rewrite_host = orig_i in touched
        for note_id in old_ids:
            if note_id in new_ids:
                continue
            meta = src_notes.get(note_id) if isinstance(src_notes.get(note_id), dict) else {}
            extra.append(
                {
                    "op": "delete_footnote",
                    "orig": orig_i,
                    "note_id": note_id,
                    "type": note_type_arg(str((meta or {}).get("kind") or "footnote")),
                    "para_idx": orig.get("para_idx"),
                }
            )
        if orig_i in deleted:
            continue
        old_set = set(old_ids)
        for mark in new_marks:
            note_id = mark["id"]
            content = str((sidecar.get(note_id) or src_notes.get(note_id) or {}).get("text") or "")
            if note_id not in old_set or rewrite_host:
                extra.append(
                    {
                        "op": "insert_footnote",
                        "orig": orig_i,
                        "note_id": note_id,
                        "kind": mark["kind"],
                        "type": note_type_arg(mark["kind"]),
                        "text": content,
                        "before_visible": mark.get("before_visible") or "",
                        "host_visible": mark.get("host_visible") or "",
                        "para_idx": orig.get("para_idx"),
                        "reinsert": note_id in old_set,
                    }
                )
                continue
            old_body = str((src_notes.get(note_id) or {}).get("text") or "").strip()
            new_body = str((sidecar.get(note_id) or {}).get("text") or old_body).strip()
            if new_body != old_body:
                extra.append(
                    {
                        "op": "replace_footnote",
                        "note_id": note_id,
                        "type": note_type_arg(mark["kind"]),
                        "text": new_body,
                        "old_text": old_body,
                        "para_idx": orig.get("para_idx"),
                    }
                )
    for host_visible, marks in new_para_inserts:
        for mark in marks:
            note_id = mark["id"]
            extra.append(
                {
                    "op": "insert_footnote",
                    "note_id": note_id,
                    "kind": mark["kind"],
                    "type": note_type_arg(mark["kind"]),
                    "text": str((sidecar.get(note_id) or {}).get("text") or ""),
                    "before_visible": mark.get("before_visible") or "",
                    "host_visible": host_visible,
                }
            )
    if extra:
        report["structural_ops"] = list(report.get("structural_ops") or []) + extra
def format_diff_txt(report: dict[str, Any]) -> str:
    lines = [
        f"ok={report['ok']}",
        f"kept={report['kept']} structural={len(report['structural_ops'])} "
        f"orig={report['n_orig']} new={report['n_new']}",
        f"moves={report.get('moves', 0)} min_moves={report.get('min_moves', 0)}",
        "",
    ]
    if report["failures"]:
        lines.append("## failures（脚本判定，不要自行改判为通过）")
        for item in report["failures"]:
            lines.append(json.dumps(item, ensure_ascii=False))
        lines.append("")
    lines.append("## structural_ops")
    if not report["structural_ops"]:
        lines.append("(none)")
    for op in report["structural_ops"]:
        lines.append(json.dumps(op, ensure_ascii=False))
    return "\n".join(lines) + "\n"
def cmd_export(args: argparse.Namespace) -> int:
    content = load_content_json(args.student_content)
    md, src = export_from_snapshot(content)
    write_export_pair(args.output_dir, md, src)
    return 0
def load_src(output_dir: str) -> dict[str, Any]:
    path = os.path.join(output_dir, SRC_NAME)
    with open(path, encoding="utf-8") as handle:
        src = json.load(handle)
    if not isinstance(src, dict) or not isinstance(src.get("blocks"), list):
        raise RuntimeError(f"{path} 缺少 blocks")
    return src
def load_copy_slots(output_dir: str) -> dict[str, str]:
    spec_path = os.path.join(output_dir, "paper_spec.json")
    if not os.path.isfile(spec_path):
        return {}
    return PaperContract(load_json(find_spec(output_dir))).copy_slots()
def cmd_check(args: argparse.Namespace) -> tuple[int, dict[str, Any]]:
    src = load_src(args.output_dir)
    md_path = os.path.join(args.output_dir, MD_NAME)
    with open(md_path, encoding="utf-8") as handle:
        md = handle.read()
    reject_stale_markers(md)
    body, sidecar = split_md_and_notes(normalize_math_tokens(md))
    news = parse_edited_md(body, load_copy_slots(args.output_dir))
    report = align_blocks(src["blocks"], news)
    report["page_start_intents"] = page_start_intents_from_blocks(news)
    attach_footnote_ops(report, src, news, sidecar)
    enrich_copy_ops(report, args.output_dir)
    txt = format_diff_txt(report)
    with open(os.path.join(args.output_dir, DIFF_TXT), "w", encoding="utf-8") as handle:
        handle.write(txt)
    print(txt, end="", flush=True)
    return (0 if report["ok"] else 1), report
def find_all(file_id: str, text: str) -> list[dict[str, Any]]:
    result = mcp("doc_find", {"file_id": file_id, "text": text})
    if not isinstance(result, dict):
        return []
    locations = result.get("locations")
    if not isinstance(locations, list):
        return []
    return [loc for loc in locations if isinstance(loc, dict)]
def find_unique_in_para(file_id: str, paragraph_id: str, text: str) -> dict[str, Any]:
    if not text:
        raise RuntimeError(f"doc_find 空串 para_id={paragraph_id}")
    all_hits = find_all(file_id, text)
    hits = [loc for loc in all_hits if str(loc.get("paragraph_id") or "") == paragraph_id]
    if len(hits) == 1:
        return hits[0]
    raise RuntimeError(
        f"doc_find 在 para_id={paragraph_id} 命中 {len(hits)} 次、全文 {len(all_hits)} 次 "
        f"text={text[:40]!r} ids={[h.get('paragraph_id') for h in all_hits[:6]]}"
    )
NOTE_STRUCTURAL_OPS = {"delete_footnote", "replace_footnote", "insert_footnote"}
def delete_footnote_mcp(file_id: str, note_id: str, kind: str) -> None:
    mcp(
        "doc_delete_footnote",
        {"file_id": file_id, "note_id": note_id, "type": note_type_arg(kind)},
    )
def strip_live_notes(file_id: str, orig: dict[str, Any]) -> list[str]:
    live = fetch_content_by_file_id(file_id, include_properties=True)
    try:
        block = live_block_for_orig(live, orig)
    except RuntimeError:
        return []
    deleted: list[str] = []
    for note_id in list(note_refs_in_block(block)):
        delete_footnote_mcp(file_id, note_id, note_kind_in_block(block, note_id))
        deleted.append(note_id)
    if deleted:
        orig["note_refs"] = []
    return deleted
def live_note_content_range(
    content: dict[str, Any], note_id: str
) -> tuple[int, int, str, str] | None:
    item = collect_notes_from_snapshot(content).get(note_id)
    if not item:
        return None
    begin, end = item.get("begin"), item.get("end")
    if not isinstance(begin, int) or not isinstance(end, int) or end <= begin:
        return None
    inner_begin = begin + 1 if end - begin >= 2 else begin
    inner_end = end - 1 if end - begin >= 2 else end
    if inner_end < inner_begin:
        return None
    return inner_begin, inner_end, str(item.get("text") or ""), str(item.get("kind") or "footnote")
def find_live_host_for_note(
    live: dict[str, Any], op: dict[str, Any], origs: list[dict[str, Any]]
) -> dict[str, Any]:
    host = str(op.get("host_visible") or "")
    if host:
        want = compact_para_text(host)
        hits: list[dict[str, Any]] = []
        for block in snapshot_blocks(live):
            vis = compact_para_text(visible_para_text(paragraph_export_text(block)))
            if vis == want:
                hits.append(block)
        if len(hits) == 1:
            return hits[0]
        hits = []
        for block in snapshot_blocks(live):
            if compact_para_text(paragraph_text(block)) == want:
                hits.append(block)
        if len(hits) == 1:
            return hits[0]
    if op.get("orig") is not None:
        try:
            return live_block_for_orig(live, origs[int(op["orig"])])
        except RuntimeError:
            pass
    raise RuntimeError(
        f"insert_footnote 找不到宿主段 note_id={op.get('note_id') or '-'} "
        f"host={host[:40]!r}"
    )
def apply_delete_footnote(file_id: str, op: dict[str, Any]) -> None:
    kind = str(op.get("kind") or "")
    if not kind:
        kind = "endnote" if int(op.get("type") or 0) == 1 else "footnote"
    delete_footnote_mcp(file_id, str(op.get("note_id") or ""), kind)
def apply_replace_footnote(file_id: str, op: dict[str, Any]) -> None:
    note_id = str(op.get("note_id") or "")
    new_text = str(op.get("text") or "")
    live = fetch_content_by_file_id(file_id, include_properties=True)
    found = live_note_content_range(live, note_id)
    if found is None:
        raise RuntimeError(f"replace_footnote 找不到 note_id={note_id}")
    begin, end, old_text, _kind = found
    if old_text == new_text:
        return
    if end > begin:
        mcp(
            "doc_replace_text",
            {"file_id": file_id, "begin": begin, "end": end, "text": new_text},
        )
        return
    mcp("doc_insert_text", {"file_id": file_id, "idx": begin, "text": new_text})
def apply_insert_footnote(file_id: str, op: dict[str, Any], origs: list[dict[str, Any]]) -> None:
    live = fetch_content_by_file_id(file_id, include_properties=True)
    host = find_live_host_for_note(live, op, origs)
    para_id = str(host.get("id") or "")
    prefix = str(op.get("before_visible") or "")
    para_end = int(block_range(host)["end"])
    if prefix:
        needle = prefix if len(prefix) <= 40 else prefix[-40:]
        hit = find_unique_in_para(file_id, para_id, needle)
        idx = int(hit["end"])
        if idx >= para_end:
            idx = para_end - 1
    else:
        idx = int(block_range(host)["start"])
    mcp(
        "doc_insert_footnote",
        {
            "file_id": file_id,
            "idx": idx,
            "type": int(op.get("type") or note_type_arg(str(op.get("kind") or "footnote"))),
            "content": str(op.get("text") or ""),
        },
    )
def apply_split_rewrite(file_id: str, orig: dict[str, Any], parts: list[str]) -> list[str]:
    if orig.get("has_math") or any(MATH_TEXT_MARKER in part for part in parts):
        raise RuntimeError("含公式的段只能按导出文本拆开，不能改写公式")
    strip_live_notes(file_id, orig)
    live = fetch_content_by_file_id(file_id, include_properties=True)
    live_orig = live_block_for_orig(live, orig)
    idx = int(block_range(live_orig)["start"])
    delete_live_block(file_id, live_orig)
    log = [f"split rewrite delete idx={idx}"]
    tail_id = ""
    for i, part in enumerate(reversed(parts)):
        mcp(
            "doc_insert_paragraph_with_text",
            {"file_id": file_id, "idx": idx, "text": visible_para_text(part)},
        )
        log.append(f"split rewrite insert {visible_para_text(part)[:40]!r}")
        if i == 0:
            live = fetch_content_by_file_id(file_id, include_properties=True)
            tail = live_block_at_start(live, idx)
            tail_id = str((tail or {}).get("id") or "")
    if not tail_id:
        raise RuntimeError(
            f"split rewrite 插入后找不到末片 para_idx={orig.get('para_idx')} idx={idx}"
        )
    live = fetch_content_by_file_id(file_id, include_properties=True)
    tail_block = next(
        (block for block in snapshot_blocks(live) if str(block.get("id") or "") == tail_id),
        None,
    )
    if tail_block is None:
        raise RuntimeError(
            f"split rewrite 后末片消失 para_id={tail_id} para_idx={orig.get('para_idx')}"
        )
    bind_orig_identity(orig, tail_block)
    return log
def split_cut_idx(file_id: str, para_id: str, orig: dict[str, Any], next_part: str) -> int:
    starts = orig.get("math_rel_starts") or []
    stripped = next_part.lstrip()
    if stripped.startswith(MATH_TEXT_MARKER) and starts:
        live = fetch_content_by_file_id(file_id, include_properties=True)
        para_start = int(block_range(live_block_for_orig(live, orig))["start"])
        return para_start + int(starts[0])
    needle = MATH_EXPORT_RE.sub("", next_part).strip() or next_part
    if needle.startswith(MATH_TEXT_MARKER) and starts:
        live = fetch_content_by_file_id(file_id, include_properties=True)
        para_start = int(block_range(live_block_for_orig(live, orig))["start"])
        return para_start + int(starts[0])
    if MATH_TEXT_MARKER in needle:
        needle = needle.replace(MATH_TEXT_MARKER, "").strip()
    if not needle:
        raise RuntimeError(f"split 后半段没有可搜索的正文: {next_part[:40]!r}")
    if len(needle) > 40:
        needle = needle[:40]
    try:
        return int(find_unique_in_para(file_id, para_id, needle)["begin"])
    except RuntimeError as scoped_error:
        hits = find_all(file_id, needle)
        if len(hits) != 1:
            raise scoped_error
        return int(hits[0]["begin"])
def apply_split(file_id: str, orig: dict[str, Any], parts: list[str]) -> list[str]:
    orig_text = str(orig.get("text") or "")
    visible_orig = visible_para_text(orig_text)
    visible_parts = [visible_para_text(part) for part in parts]
    if orig_note_ids(orig) or any(iter_note_marks(part) for part in parts):
        strip_live_notes(file_id, orig)
    if not match_parts_to_orig(visible_orig, visible_parts):
        return apply_split_rewrite(file_id, orig, parts)
    para_id = str(orig.get("id") or "")
    log: list[str] = []
    cuts: list[tuple[str, str, str]] = []
    ptr = 0
    for i, part in enumerate(visible_parts[:-1]):
        if i > 0:
            while ptr < len(visible_orig) and visible_orig[ptr] in SEP_CHARS:
                ptr += 1
        if not visible_orig.startswith(part, ptr):
            raise RuntimeError(f"split 无法在原文定位 {part!r}")
        ptr += len(part)
        sep_at = ptr
        while ptr < len(visible_orig) and visible_orig[ptr] in SEP_CHARS:
            ptr += 1
        sep = visible_orig[sep_at:ptr]
        cuts.append((part, sep, visible_parts[i + 1]))
    for left_part, sep, next_part in reversed(cuts):
        insert_at = split_cut_idx(file_id, para_id, orig, next_part)
        mcp(
            "doc_insert_paragraph_with_text",
            {"file_id": file_id, "idx": insert_at, "text": ""},
        )
        log.append(f"split insert idx={insert_at}")
        if not sep:
            continue
        if MATH_TEXT_MARKER in left_part:
            continue
        label = left_part + sep
        hits = [loc for loc in find_all(file_id, label) if str(loc.get("paragraph_id") or "") != para_id]
        if len(hits) != 1:
            raise RuntimeError(
                f"split 去分隔符：{label!r} 在前半段命中 {len(hits)} 次（已排除后半段 {para_id}）"
            )
        left_id = str(hits[0].get("paragraph_id") or "")
        mcp(
            "doc_find_and_set",
            {
                "file_id": file_id,
                "action": "replace_text",
                "text": label,
                "new_text": left_part,
                "scope": {"type": "paragraph", "paragraph_id": left_id},
            },
        )
        log.append(f"split drop sep={sep!r} in {left_id} ({label!r} -> {left_part!r})")
    return log
def merge_suffix(old_text: str, extras: list[dict[str, Any]], new_text: str) -> str:
    if new_text.startswith(old_text):
        return new_text[len(old_text) :]
    joined = "".join(str(extra.get("text") or "") for extra in extras)
    if new_text.endswith(joined):
        return joined
    return joined
def _blank_page_break_paragraph(block: dict[str, Any]) -> bool:
    if str(block.get("type") or "paragraph") != "paragraph":
        return False
    if not snapshot_has_page_break_slot(block):
        return False
    for slot in block.get("runs") or []:
        if isinstance(slot, dict) and slot.get("type") in {"section_break", "column_break"}:
            return False
    if paragraph_has_image(block) or paragraph_has_math(block):
        return False
    return paragraph_is_blank(block, paragraph_text(block))
def _page_break_text_sibling(
    live: dict[str, Any], leftover: dict[str, Any], orig: dict[str, Any]
) -> dict[str, Any] | None:
    leftover_start = int(block_range(leftover)["start"])
    leftover_end = int(block_range(leftover)["end"])
    leftover_id = str(leftover.get("id") or "")
    orig_c = compact_para_text(visible_para_text(str(orig.get("text") or "")))
    adjacent: list[dict[str, Any]] = []
    for block in snapshot_blocks(live):
        if str(block.get("id") or "") == leftover_id:
            continue
        start = int(block_range(block)["start"])
        stop = int(block_range(block)["end"])
        if stop == leftover_start or start == leftover_end:
            adjacent.append(block)
    if orig_c:
        for block in adjacent:
            if compact_para_text(paragraph_text(block)) == orig_c:
                return block
        for block in snapshot_blocks(live):
            if str(block.get("id") or "") == leftover_id:
                continue
            if compact_para_text(paragraph_text(block)) == orig_c:
                return block
    for block in adjacent:
        if not _blank_page_break_paragraph(block):
            return block
    return None
def drop_live_page_breaks(file_id: str, orig: dict[str, Any]) -> list[dict[str, int]]:
    deleted: list[dict[str, int]] = []
    live = fetch_content_by_file_id(file_id, include_properties=True)
    live_block = live_block_for_orig(live, orig)
    while True:
        ranges = page_break_slot_ranges(live_block)
        if not ranges:
            bind_orig_identity(orig, live_block)
            return deleted
        rng = ranges[0]
        begin, end = int(rng["begin"]), int(rng["end"])
        para = block_range(live_block)
        para_end = int(para["end"])
        trailing = end >= para_end - 1
        split_at = begin if trailing else end
        mcp(
            "doc_insert_paragraph_with_text",
            {"file_id": file_id, "idx": split_at, "text": ""},
        )
        live = fetch_content_by_file_id(file_id, include_properties=True)
        leftover = None
        nearest = None
        for block in snapshot_blocks(live):
            if not _blank_page_break_paragraph(block):
                continue
            start = int(block_range(block)["start"])
            dist = abs(start - split_at)
            if nearest is None or dist < nearest[0]:
                nearest = (dist, block)
        if nearest is not None and nearest[0] <= 1:
            leftover = nearest[1]
        if leftover is None:
            try:
                cand = live_block_for_orig(live, orig)
            except RuntimeError:
                cand = None
            if cand is not None and _blank_page_break_paragraph(cand):
                leftover = cand
        if leftover is None:
            raise RuntimeError(
                f"drop_page_break 拆段后找不到空分页段 para_idx={orig.get('para_idx')} "
                f"split_at={split_at} range={rng}"
            )
        sibling = None
        leftover_id = str(leftover.get("id") or "")
        if leftover_id and leftover_id == str(orig.get("id") or ""):
            sibling = _page_break_text_sibling(live, leftover, orig)
        delete_live_block(file_id, leftover)
        deleted.append(rng)
        live = fetch_content_by_file_id(file_id, include_properties=True)
        live_block = None
        try:
            live_block = live_block_for_orig(live, orig)
        except RuntimeError:
            live_block = None
        if live_block is None and sibling is not None:
            sibling_id = str(sibling.get("id") or "")
            if sibling_id:
                orig["id"] = sibling_id
                try:
                    live_block = live_block_for_orig(live, orig)
                except RuntimeError:
                    live_block = live_block_at_start(live, int(block_range(sibling)["start"]))
        if live_block is None:
            orig_c = compact_para_text(visible_para_text(str(orig.get("text") or "")))
            if orig_c:
                for block in snapshot_blocks(live):
                    if compact_para_text(paragraph_text(block)) == orig_c:
                        live_block = block
                        break
        if live_block is None:
            raise RuntimeError(
                f"drop_page_break 后找不到正文段 para_id={orig.get('id') or '-'} "
                f"para_idx={orig.get('para_idx')}"
            )
        bind_orig_identity(orig, live_block)
def replace_paragraph_text(
    file_id: str,
    orig: dict[str, Any],
    old_text: str,
    new_text: str,
) -> None:
    old_vis = visible_para_text(old_text)
    new_vis = visible_para_text(new_text)
    if old_vis == new_vis:
        return
    if orig_note_ids(orig) or iter_note_marks(old_text):
        strip_live_notes(file_id, orig)
    live = fetch_content_by_file_id(file_id, include_properties=True)
    live_orig = live_block_for_orig(live, orig)
    para_id = str(live_orig.get("id") or orig.get("id") or "")
    if not para_id:
        raise RuntimeError("replace 缺少 paragraph_id")
    live_start = int(block_range(live_orig)["start"])
    find_unique_in_para(file_id, para_id, old_vis)
    mcp(
        "doc_find_and_set",
        {
            "file_id": file_id,
            "action": "replace_text",
            "text": old_vis,
            "new_text": new_vis,
            "scope": {"type": "paragraph", "paragraph_id": para_id},
        },
    )
    live = fetch_content_by_file_id(file_id, include_properties=True)
    refreshed = live_blocks_for_orig(live, orig)
    if refreshed:
        bind_orig_identity(orig, live_block_for_orig(live, orig))
        return
    at_start = live_block_at_start(live, live_start)
    if at_start is None:
        raise RuntimeError(
            f"replace 后找不到段 para_id={para_id} start={live_start} "
            f"para_idx={orig.get('para_idx')}"
        )
    bind_orig_identity(orig, at_start)
def apply_merge(
    file_id: str,
    first: dict[str, Any],
    extras: list[dict[str, Any]],
    old_text: str,
    new_text: str,
) -> None:
    later_has_math = any(
        extra.get("has_math") or MATH_TEXT_MARKER in str(extra.get("text") or "")
        for extra in extras
    )
    if later_has_math:
        raise RuntimeError("不能把后面的公式段合并进前一段（会写成 [math] 字面量）")
    for extra in reversed(extras):
        strip_live_notes(file_id, extra)
        live = fetch_content_by_file_id(file_id, include_properties=True)
        delete_live_block(file_id, live_block_for_orig(live, extra))
    old_vis = visible_para_text(old_text)
    new_vis = visible_para_text(new_text)
    if orig_note_ids(first) or iter_note_marks(old_text):
        strip_live_notes(file_id, first)
    if old_vis == new_vis:
        return
    extras_vis = [{**extra, "text": visible_para_text(str(extra.get("text") or ""))} for extra in extras]
    suffix = merge_suffix(old_vis, extras_vis, new_vis)
    if not suffix:
        return
    live = fetch_content_by_file_id(file_id, include_properties=True)
    first_live = live_block_for_orig(live, first)
    rng = block_range(first_live)
    end = int(rng["end"])
    start = int(rng["start"])
    insert_at = end - 1 if end > start else end
    mcp("doc_insert_text", {"file_id": file_id, "idx": insert_at, "text": suffix})
def live_blocks_for_orig(content: dict[str, Any], orig: dict[str, Any]) -> list[dict[str, Any]]:
    table_id = str(orig.get("table_id") or "")
    para_id = str(orig.get("id") or "")
    want_table = orig.get("kind") in {"table", "atomic"} and (
        table_id or "table" in (orig.get("atomic_flags") or [])
    )
    found: list[dict[str, Any]] = []
    seen: set[int] = set()
    for block in snapshot_blocks(content):
        bid = str(block.get("id") or "")
        hit = False
        if table_id and bid == table_id:
            hit = True
        elif want_table and str(block.get("type") or "") == "table" and bid == para_id:
            hit = True
        elif para_id and bid == para_id:
            hit = True
        if not hit:
            continue
        marker = id(block)
        if marker in seen:
            continue
        seen.add(marker)
        found.append(block)
    return found
def live_block_for_orig(
    content: dict[str, Any],
    orig: dict[str, Any],
) -> dict[str, Any]:
    matches = live_blocks_for_orig(content, orig)
    if not matches:
        raise RuntimeError(
            f"live 找不到块 para_id={str(orig.get('id') or '-')} "
            f"table_id={str(orig.get('table_id') or '-')} "
            f"para_idx={orig.get('para_idx')}"
        )
    orig_start = int((orig.get("range") or {}).get("start") or 0)
    return min(matches, key=lambda block: abs(int(block_range(block)["start"]) - orig_start))
def apply_table_cell_text(
    file_id: str, orig: dict[str, Any], new_text: str
) -> dict[str, int]:
    old_rows = parse_markdown_table(str(orig.get("text") or ""))
    new_rows = parse_markdown_table(new_text)
    old_row_count, new_row_count = len(old_rows), len(new_rows)
    old_col_count, new_col_count = len(old_rows[0]), len(new_rows[0])
    resized = old_row_count != new_row_count or old_col_count != new_col_count
    live: dict[str, Any] | None = None
    if resized:
        live = fetch_content_by_file_id(file_id, include_properties=True)
        if table_has_merged_cells(live_block_for_orig(live, orig)):
            raise RuntimeError("含合并单元格的表格不能增删行列；请保留原结构或从 Word 源整块 copy")
    table_id = str(orig.get("table_id") or orig.get("id") or "")
    locator: dict[str, Any] = {"file_id": file_id}
    if table_id and not table_id.startswith("tbl:"):
        locator["table_id"] = table_id
    else:
        live = live or fetch_content_by_file_id(file_id, include_properties=True)
        locator["idx"] = int(block_range(live_block_for_orig(live, orig))["start"])
    inserted_rows = max(0, new_row_count - old_row_count)
    deleted_rows = max(0, old_row_count - new_row_count)
    inserted_cols = max(0, new_col_count - old_col_count)
    deleted_cols = max(0, old_col_count - new_col_count)
    if inserted_rows:
        current_rows = old_row_count
        for _ in range(inserted_rows):
            mcp(
                "doc_insert_table_row",
                {**locator, "row": current_rows, "insert_below": True},
            )
            current_rows += 1
    else:
        for row in range(old_row_count, new_row_count, -1):
            mcp("doc_delete_table_row", {**locator, "row": row})
    if inserted_cols:
        current_cols = old_col_count
        for _ in range(inserted_cols):
            mcp(
                "doc_insert_table_column",
                {**locator, "col": current_cols, "inserted_back": True},
            )
            current_cols += 1
    else:
        for col in range(old_col_count, new_col_count, -1):
            mcp("doc_delete_table_column", {**locator, "col": col})
    cells = [
        {"row": row_i + 1, "col": col_i + 1, "text": new_value, "inherit": False}
        for row_i, new_row in enumerate(new_rows)
        for col_i, new_value in enumerate(new_row)
        if resized or old_rows[row_i][col_i] != new_value
    ]
    if cells:
        mcp("doc_set_table_cells", {**locator, "cells": cells})
    return {
        "changed_cells": len(cells),
        "inserted_rows": inserted_rows,
        "deleted_rows": deleted_rows,
        "inserted_cols": inserted_cols,
        "deleted_cols": deleted_cols,
    }
def apply_complex_table_edits(file_id: str, orig: dict[str, Any], edits: list[dict[str, Any]]) -> dict[str, int]:
    live = fetch_content_by_file_id(file_id, include_properties=True, include_cell_paragraphs=True)
    live_block = live_block_for_orig(live, orig)
    return {"changed_cells": ctable.apply_edits(file_id, orig["table_entry"], edits, live_block)}
def insert_markdown_table(file_id: str, idx: int, markdown: str) -> dict[str, Any]:
    rows = parse_markdown_table(markdown)
    row_count = len(rows)
    col_count = len(rows[0])
    inserted = mcp(
        "doc_insert_table",
        {
            "file_id": file_id,
            "idx": idx,
            "row_count": row_count,
            "col_count": col_count,
        },
    )
    table_info = inserted.get("table_info") if isinstance(inserted, dict) else None
    table_info = table_info if isinstance(table_info, dict) else {}
    table_id = str(table_info.get("id") or table_info.get("table_id") or "")
    table_idx = table_info.get("idx")
    target: dict[str, Any] = {"file_id": file_id}
    if table_id and not table_id.startswith("tbl:"):
        target["table_id"] = table_id
    elif isinstance(table_idx, int) and not isinstance(table_idx, bool):
        target["idx"] = table_idx
    else:
        raise RuntimeError(f"doc_insert_table 未返回可定位的新表格: {inserted!r}")
    target["cells"] = [
        {
            "row": row_i + 1,
            "col": col_i + 1,
            "text": value,
            "inherit": False,
        }
        for row_i, row in enumerate(rows)
        for col_i, value in enumerate(row)
    ]
    mcp("doc_set_table_cells", target)
    return {
        "table_id": table_id,
        "table_idx": table_idx,
        "rows": row_count,
        "cols": col_count,
    }
def delete_live_block(file_id: str, block: dict[str, Any]) -> None:
    if str(block.get("type") or "") == "table" or block.get("table_id"):
        mcp(
            "doc_delete_table",
            {"file_id": file_id, "table_id": str(block.get("id") or block.get("table_id") or "")},
        )
        return
    mcp(
        "doc_delete_paragraph",
        {"file_id": file_id, "idx": int(block_range(block)["start"])},
    )
def content_gcp_end(content_doc: dict[str, Any]) -> int:
    return max(
        (
            int(block_range(block)["end"])
            for block in snapshot_blocks(content_doc)
            if isinstance(block, dict)
        ),
        default=0,
    )
def copy_dest_range_from_growth(
    reported_range: dict[str, Any],
    before_content: dict[str, Any],
    after_content: dict[str, Any],
) -> dict[str, int]:
    begin = reported_range.get("begin")
    reported_end = reported_range.get("end")
    if (
        not isinstance(begin, int)
        or isinstance(begin, bool)
        or not isinstance(reported_end, int)
        or isinstance(reported_end, bool)
        or reported_end < begin
    ):
        raise RuntimeError(f"copy MCP 返回非法 dest_range: {reported_range!r}")
    length = content_gcp_end(after_content) - content_gcp_end(before_content)
    if length <= 0:
        raise RuntimeError(
            "copy 后文档长度未增长: "
            f"before={content_gcp_end(before_content)} "
            f"after={content_gcp_end(after_content)}"
        )
    return {"begin": begin, "end": begin + length}
def copied_block_ids_in_range(
    content_doc: dict[str, Any], copied_range: dict[str, int]
) -> list[str]:
    begin = int(copied_range["begin"])
    end = int(copied_range["end"])
    ids: list[str] = []
    for block in snapshot_blocks(content_doc):
        rng = block_range(block)
        start = int(rng["start"])
        stop = int(rng["end"])
        if start < begin or stop > end:
            continue
        block_id = str(
            block.get("id") or block.get("block_id") or block.get("table_id") or ""
        )
        if block_id:
            ids.append(block_id)
    return list(dict.fromkeys(ids))
def refresh_copy_dest_ranges(
    content_doc: dict[str, Any],
    dest_ranges: list[dict[str, Any]],
) -> list[dict[str, Any]]:
    by_id: dict[str, dict[str, Any]] = {}
    for block in snapshot_blocks(content_doc):
        block_id = str(
            block.get("id") or block.get("block_id") or block.get("table_id") or ""
        )
        if block_id:
            by_id[block_id] = block
    refreshed: list[dict[str, Any]] = []
    for item in dest_ranges:
        new_item = dict(item)
        raw_ids = new_item.pop("_copied_block_ids", [])
        copied_ids = [
            str(value)
            for value in raw_ids
            if isinstance(value, str) and value
        ]
        blocks = [by_id[value] for value in copied_ids if value in by_id]
        if copied_ids and len(blocks) == len(copied_ids):
            ranges = [block_range(block) for block in blocks]
            new_item["begin"] = min(int(rng["start"]) for rng in ranges)
            new_item["end"] = max(int(rng["end"]) for rng in ranges)
        refreshed.append(new_item)
    return refreshed
def apply_ops(
    *,
    file_id: str,
    origs: list[dict[str, Any]],
    structural_ops: list[dict[str, Any]],
    dry_run: bool,
    template_file_id: str = "",
    copy_dest_sink: list[dict[str, Any]] | None = None,
) -> dict[str, Any]:
    moved_orig = {
        int(op["orig"])
        for op in structural_ops
        if op.get("op") == "move"
    }
    deleted_orig = {
        int(op["orig"])
        for op in structural_ops
        if op.get("op") == "delete" and not op.get("from_move")
    }
    conflicting_orig = sorted(moved_orig & deleted_orig)
    if conflicting_orig:
        raise RuntimeError(
            "执行计划同时删除并搬移同一源块，已在修改 Word 前中止："
            f"orig={conflicting_orig}"
        )
    grouped: dict[int, list[dict[str, Any]]] = {}
    trailing: list[dict[str, Any]] = []
    flushed_inserts: set[int] = set()
    footnote_deletes = [op for op in structural_ops if op.get("op") == "delete_footnote"]
    footnote_replaces = [op for op in structural_ops if op.get("op") == "replace_footnote"]
    footnote_inserts = [op for op in structural_ops if op.get("op") == "insert_footnote"]
    def attach_insert(op: dict[str, Any]) -> None:
        key = op.get("before_orig")
        if key is None:
            trailing.append(op)
            return
        grouped.setdefault(int(key), []).append(op)
    for op in structural_ops:
        if op["op"] in NOTE_STRUCTURAL_OPS:
            continue
        if op["op"] in {"insert", "copy", "move"}:
            attach_insert(op)
            continue
        grouped.setdefault(int(op["orig"]), []).append(op)
    steps: list[dict[str, Any]] = []
    copy_dest_ranges: list[dict[str, Any]] = (
        copy_dest_sink if copy_dest_sink is not None else []
    )
    def shift_copy_dest_ranges(insert_at: int, length: int) -> None:
        shifted: list[dict[str, Any]] = []
        for item in copy_dest_ranges:
            begin = int(item["begin"])
            end = int(item["end"])
            if end <= insert_at:
                shifted.append(item)
                continue
            if begin >= insert_at:
                moved = dict(item)
                moved.update({"begin": begin + length, "end": end + length})
                shifted.append(moved)
                continue
            if begin < insert_at:
                before = dict(item)
                before.update({"begin": begin, "end": insert_at})
                shifted.append(before)
            after = dict(item)
            after.update({"begin": insert_at + length, "end": end + length})
            shifted.append(after)
        copy_dest_ranges[:] = shifted
    def run_insert(op: dict[str, Any], idx: int) -> None:
        raw_text = str(op.get("text") or "")
        if op.get("kind") == "table":
            rows = parse_markdown_table(raw_text)
            step: dict[str, Any] = {
                "op": "insert_table",
                "idx": idx,
                "rows": len(rows),
                "cols": len(rows[0]),
            }
            if not dry_run:
                step.update(insert_markdown_table(file_id, idx, raw_text))
            steps.append(step)
            return
        text = visible_para_text(raw_text)
        step = {"op": "insert", "idx": idx, "text": text[:80]}
        if not dry_run and text:
            mcp(
                "doc_insert_paragraph_with_text",
                {"file_id": file_id, "idx": idx, "text": text},
            )
        steps.append(step)
    def run_move(op: dict[str, Any], dest_idx: int) -> int:
        src = origs[int(op["orig"])]
        old_text = str(op.get("old_text") or src.get("text") or "")
        new_text = str(op.get("text") or "")
        step: dict[str, Any] = {
            "op": "move",
            "para_idx": src.get("para_idx"),
            "kind": src.get("kind"),
            "idx": dest_idx,
        }
        if dry_run:
            steps.append(step)
            return dest_idx
        live = fetch_content_by_file_id(file_id, include_properties=True)
        rng = block_range(live_block_for_orig(live, src))
        begin, end = int(rng["start"]), int(rng["end"])
        if end <= begin:
            raise RuntimeError(f"搬移源 range 无效 para_idx={src.get('para_idx')} {rng}")
        source_length = end - begin
        target_idx = dest_idx
        if (
            old_text != new_text
            and src.get("kind") not in {"atomic", "table"}
            and MATH_TEXT_MARKER not in old_text
            and MATH_TEXT_MARKER not in new_text
            and old_text
        ):
            replace_paragraph_text(file_id, src, old_text, new_text)
            step["rewritten"] = True
            live = fetch_content_by_file_id(file_id, include_properties=True)
            src_live = live_block_for_orig(live, src)
            rng = block_range(src_live)
            begin, end = int(rng["start"]), int(rng["end"])
            if begin < target_idx:
                target_idx += (end - begin) - source_length
        elif (old_text != new_text and src.get("kind") == "table") or op.get("table_edits"):
            if op.get("table_edits"):
                step.update(apply_complex_table_edits(file_id, src, op["table_edits"]))
            else:
                step.update(apply_table_cell_text(file_id, src, new_text))
            live = fetch_content_by_file_id(file_id, include_properties=True)
            src_live = live_block_for_orig(live, src)
            rng = block_range(src_live)
            begin, end = int(rng["start"]), int(rng["end"])
            if begin < target_idx:
                target_idx += (end - begin) - source_length
        if begin <= target_idx <= end:
            raise RuntimeError(
                f"move 落点落在源块自身区间内 para_idx={src.get('para_idx')} "
                f"target_index={target_idx} source_range={{'begin': {begin}, 'end': {end}}}"
            )
        mcp(
            "doc_move_content",
            {
                "file_id": file_id,
                "source_range": {"begin": begin, "end": end},
                "target_index": target_idx,
            },
        )
        moved_start = target_idx - (end - begin) if begin < target_idx else target_idx
        live = fetch_content_by_file_id(file_id, include_properties=True)
        moved = live_block_at_start(live, moved_start)
        if moved is None:
            moved = next(iter(live_blocks_for_orig(live, src)), None)
        if moved is None:
            raise RuntimeError(
                f"move 后找不到搬移块 para_idx={src.get('para_idx')} "
                f"moved_start={moved_start} target_index={target_idx} "
                f"source_range={{'begin': {begin}, 'end': {end}}}"
            )
        bind_orig_identity(src, moved)
        step["source_range"] = {"begin": begin, "end": end}
        step["target_index"] = target_idx
        steps.append(step)
        return moved_start
    def run_inserts_at(inserts: list[dict[str, Any]], dest_idx: int) -> None:
        current_dest = dest_idx
        for op in reversed(inserts):
            if op["op"] == "move":
                current_dest = run_move(op, current_dest)
                continue
            run_paste(op, current_dest)
    def live_start_of_orig(orig_i: int) -> int:
        orig = origs[orig_i]
        dest_idx = int((orig.get("range") or {}).get("start") or 0)
        if dry_run:
            return dest_idx
        live = fetch_content_by_file_id(file_id, include_properties=True)
        return int(block_range(live_block_for_orig(live, orig))["start"])
    def flush_inserts_before_orig(orig_i: int) -> None:
        if orig_i in flushed_inserts:
            return
        ops_here = grouped.get(orig_i) or []
        pending = [op for op in ops_here if op["op"] in {"insert", "copy", "move"}]
        flushed_inserts.add(orig_i)
        if not pending:
            return
        for op in pending:
            if op["op"] == "move":
                flush_inserts_before_orig(int(op["orig"]))
        rest = [op for op in ops_here if op["op"] not in {"insert", "copy", "move"}]
        will_delete = any(op["op"] == "delete" and not op.get("from_move") for op in rest)
        dest_idx = int((origs[orig_i].get("range") or {}).get("start") or 0)
        if not dry_run and not will_delete:
            dest_idx = live_start_of_orig(orig_i)
        run_inserts_at(pending, dest_idx)
    def run_copy(op: dict[str, Any], idx: int) -> None:
        if not template_file_id:
            raise RuntimeError("md 有 copy 注释，apply 需要 --template-path 指向 Word 复制源")
        source = op.get("source_range") or {}
        begin = int(source.get("begin") or 0)
        end = int(source.get("end") or 0)
        if end <= begin:
            raise RuntimeError(f"copy role={op.get('slot')!r} 缺少有效 source_range")
        step = {
            "op": "copy",
            "slot": op.get("slot"),
            "idx": idx,
            "source_range": {"begin": begin, "end": end},
        }
        if not dry_run:
            before_copy = fetch_content_by_file_id(file_id, include_properties=True)
            result = mcp(
                "doc_copy_content_from",
                {
                    "file_id": file_id,
                    "source_file_id": template_file_id,
                    "source_range": {"begin": begin, "end": end},
                    "target_index": idx,
                    "include_comments": False,
                    "include_textbox_and_shapes": True,
                    "paste_with_new_paragraph": True,
                },
            )
            dest_range = result.get("dest_range") if isinstance(result, dict) else None
            if not isinstance(dest_range, dict):
                raise RuntimeError(f"copy role={op.get('slot')!r} MCP 未返回 dest_range: {result!r}")
            after_copy = fetch_content_by_file_id(file_id, include_properties=True)
            actual_dest_range = copy_dest_range_from_growth(
                dest_range, before_copy, after_copy
            )
            paste_at = actual_dest_range["begin"]
            paste_end = actual_dest_range["end"]
            length = paste_end - paste_at
            shift_copy_dest_ranges(paste_at, length)
            copy_dest_ranges.append(
                {
                    "begin": paste_at,
                    "end": paste_end,
                    "_copied_block_ids": copied_block_ids_in_range(
                        after_copy, actual_dest_range
                    ),
                    "slot": op.get("slot"),
                    "copy_id": op.get("copy_id"),
                    "copy_kind": op.get("copy_kind") or "blocks",
                    "source_para_idx": list(op.get("template_para_indices") or []),
                    "source_section_ids": list(op.get("source_section_ids") or []),
                    "section_relation": op.get("section_relation") or "within_section",
                    "contains_section_break": bool(op.get("contains_section_break")),
                    "source_sections": list(op.get("source_sections") or []),
                }
            )
            if dict(dest_range) != actual_dest_range:
                step["reported_dest_range"] = dict(dest_range)
            step["dest_range"] = {"begin": paste_at, "end": paste_end}
        steps.append(step)
    def run_paste(op: dict[str, Any], idx: int) -> None:
        if op["op"] == "copy":
            run_copy(op, idx)
        else:
            run_insert(op, idx)
    for op in footnote_deletes:
        step = {"op": "delete_footnote", "note_id": op.get("note_id"), "para_idx": op.get("para_idx")}
        if not dry_run:
            apply_delete_footnote(file_id, op)
        steps.append(step)
    if trailing:
        for op in trailing:
            if op.get("op") == "move" and op.get("orig") is not None:
                flush_inserts_before_orig(int(op["orig"]))
    deferred_copy_groups: list[tuple[int, list[dict[str, Any]]]] = []
    for orig_i in sorted(grouped.keys(), reverse=True):
        orig = origs[orig_i]
        rng = orig["range"]
        ops_here = grouped[orig_i]
        inserts = [op for op in ops_here if op["op"] in {"insert", "copy", "move"}]
        rest = [op for op in ops_here if op["op"] not in {"insert", "copy", "move"}]
        rest.sort(
            key=lambda op: {
                "drop_page_break": 0,
                "split": 1,
                "merge": 2,
                "replace": 3,
                "replace_table": 3,
                "replace_complex_table": 3,
                "delete": 4,
            }.get(op["op"], 9)
        )
        already_flushed = orig_i in flushed_inserts
        if not already_flushed:
            for op in inserts:
                if op["op"] == "move":
                    flush_inserts_before_orig(int(op["orig"]))
        if already_flushed:
            inserts = []
        if (
            any(op["op"] == "copy" for op in inserts)
            and not any(op["op"] == "move" for op in inserts)
            and not any(op["op"] in {"split", "merge"} for op in rest)
        ):
            deferred_copy_groups.append((orig_i, inserts))
            inserts = []
        dest_idx = int(rng["start"])
        will_delete = any(op["op"] == "delete" and not op.get("from_move") for op in rest)
        if inserts and not dry_run and not will_delete:
            dest_idx = live_start_of_orig(orig_i)
        seen_delete = False
        for op in rest:
            if op["op"] == "drop_page_break":
                step = {"op": "drop_page_break", "para_idx": orig["para_idx"]}
                if dry_run:
                    steps.append(step)
                    continue
                step["deleted"] = drop_live_page_breaks(file_id, orig)
                steps.append(step)
                continue
            if op["op"] == "delete":
                if op.get("from_move"):
                    continue
                if seen_delete:
                    continue
                seen_delete = True
                step: dict[str, Any] = {
                    "op": "delete",
                    "para_idx": orig["para_idx"],
                    "kind": orig["kind"],
                }
                if not dry_run:
                    live = fetch_content_by_file_id(file_id, include_properties=True)
                    delete_live_block(file_id, live_block_for_orig(live, orig))
                steps.append(step)
                continue
            if op["op"] == "split":
                if dry_run:
                    steps.append({"op": "split", "para_idx": orig["para_idx"], "parts": op["parts"]})
                else:
                    log = apply_split(file_id, orig, op["parts"])
                    steps.append({"op": "split", "para_idx": orig["para_idx"], "log": log})
                continue
            if op["op"] == "replace":
                old_text = str(op.get("old_text") or orig.get("text") or "")
                new_text = str(op.get("text") or "")
                step = {"op": "replace", "para_idx": orig["para_idx"], "text": new_text[:80]}
                if not dry_run and old_text != new_text:
                    if old_text:
                        replace_paragraph_text(file_id, orig, old_text, new_text)
                    else:
                        live = fetch_content_by_file_id(file_id, include_properties=True)
                        live_orig = live_block_for_orig(live, orig)
                        live_start = int(block_range(live_orig)["start"])
                        mcp(
                            "doc_delete_paragraph",
                            {"file_id": file_id, "idx": live_start},
                        )
                        if new_text:
                            mcp(
                                "doc_insert_paragraph_with_text",
                                {
                                    "file_id": file_id,
                                    "idx": live_start,
                                    "text": visible_para_text(new_text),
                                },
                            )
                            live = fetch_content_by_file_id(file_id, include_properties=True)
                            rebound = live_block_at_start(live, live_start)
                            if rebound is None:
                                raise RuntimeError(
                                    f"replace 重插后找不到段 para_idx={orig['para_idx']} "
                                    f"idx={live_start}"
                                )
                            bind_orig_identity(orig, rebound)
                steps.append(step)
                continue
            if op["op"] == "replace_table":
                new_text = str(op.get("text") or "")
                step = {"op": "replace_table", "para_idx": orig["para_idx"], "changed_cells": 0}
                if not dry_run:
                    step.update(apply_table_cell_text(file_id, orig, new_text))
                steps.append(step)
                continue
            if op["op"] == "replace_complex_table":
                step = {"op": "replace_complex_table", "para_idx": orig["para_idx"], "changed_cells": 0}
                if not dry_run:
                    step.update(apply_complex_table_edits(file_id, orig, op["edits"]))
                steps.append(step)
                continue
            if op["op"] == "merge":
                count = int(op["count"])
                first = origs[int(op["orig"])]
                extras = origs[int(op["orig"]) + 1 : int(op["orig"]) + count]
                new_text = str(op.get("text") or "")
                old_text = str(first.get("text") or "")
                step = {"op": "merge", "para_idx": first["para_idx"], "count": count}
                if not dry_run:
                    apply_merge(file_id, first, extras, old_text, new_text)
                steps.append(step)
                continue
            raise RuntimeError(f"未知 op {op}")
        if seen_delete and any(op["op"] == "move" for op in inserts):
            raise RuntimeError(
                f"move 不能挂到同批已删除锚点 para_idx={orig['para_idx']}；"
                "对齐器应把目标挂到下一个保留块"
            )
        run_inserts_at(inserts, dest_idx)
    for orig_i, inserts in deferred_copy_groups:
        run_inserts_at(inserts, live_start_of_orig(orig_i))
    if trailing:
        end = int(origs[-1]["range"]["end"])
        if not dry_run:
            live = fetch_content_by_file_id(file_id, include_properties=True)
            end = content_gcp_end(live)
        run_inserts_at(trailing, end)
    for op in footnote_replaces:
        step = {"op": "replace_footnote", "note_id": op.get("note_id")}
        if not dry_run:
            apply_replace_footnote(file_id, op)
        steps.append(step)
    for op in reversed(footnote_inserts):
        step = {
            "op": "insert_footnote",
            "note_id": op.get("note_id"),
            "para_idx": op.get("para_idx"),
        }
        if not dry_run:
            apply_insert_footnote(file_id, op, origs)
        steps.append(step)
    return {"ok": True, "dry_run": dry_run, "steps": steps, "copy_dest_ranges": copy_dest_ranges}
def compact_para_text(text: str) -> str:
    return re.sub(r"\s+", "", str(text or ""))
_SPLIT_OFF_TITLES = frozenset({"摘要", "abstract", "目录"})
def is_split_off_title(text: str) -> bool:
    return compact_para_text(text).lower() in _SPLIT_OFF_TITLES
def leftover_text_match(live: str, orig: str) -> bool:
    live_c = compact_para_text(visible_para_text(live))
    orig_c = compact_para_text(visible_para_text(orig))
    if not live_c or not orig_c:
        return False
    if live_c == orig_c:
        return True
    if len(live_c) < 8:
        return False
    return orig_c.startswith(live_c) or orig_c.endswith(live_c) or live_c in orig_c
def normalize_dest_ranges(dest_ranges: list[dict[str, Any]]) -> list[dict[str, Any]]:
    out: list[dict[str, Any]] = []
    for item in dest_ranges:
        if not isinstance(item, dict):
            continue
        begin = item.get("begin")
        end = item.get("end")
        if isinstance(begin, int) and isinstance(end, int) and end > begin:
            out.append(item)
    return out
def leftover_student_cut_gcp(
    content_doc: dict[str, Any],
    dest_ranges: list[dict[str, Any]],
    orig_texts: dict[str, str] | None,
) -> int | None:
    ranges = [
        (int(item["begin"]), int(item["end"]))
        for item in normalize_dest_ranges(dest_ranges)
    ]
    if not ranges:
        return None
    dest_begin = min(begin for begin, _end in ranges)
    dest_end = max(end for _begin, end in ranges)
    blocks = [
        block
        for block in snapshot_blocks(content_doc)
        if isinstance(block, dict) and isinstance(block.get("para_idx"), int)
    ]
    blocks.sort(key=lambda block: int(block["para_idx"]))
    leftover_i: int | None = None
    title_i: int | None = None
    for i, block in enumerate(blocks):
        rng = block_range(block)
        start = int(rng["start"])
        stop = int(rng["end"])
        if not (start < dest_end and stop > dest_begin):
            continue
        if title_i is None and is_split_off_title(paragraph_text(block)):
            title_i = i
        if not orig_texts:
            continue
        block_id = str(block.get("id") or block.get("para_id") or "")
        orig = orig_texts.get(block_id) if block_id else None
        if orig is None:
            continue
        if leftover_text_match(paragraph_text(block), orig):
            leftover_i = i
            break
    if leftover_i is None:
        leftover_i = title_i
    elif title_i is not None and title_i < leftover_i:
        leftover_i = title_i
    if leftover_i is None:
        return None
    cut = int(block_range(blocks[leftover_i])["start"])
    i = leftover_i - 1
    while i >= 0:
        prev = blocks[i]
        prev_text = paragraph_text(prev)
        if not compact_para_text(prev_text):
            i -= 1
            continue
        if is_split_off_title(prev_text):
            cut = int(block_range(prev)["start"])
        break
    return cut
def clip_dest_ranges_to_cut(
    dest_ranges: list[dict[str, Any]], cut: int | None
) -> list[dict[str, Any]]:
    if cut is None:
        return list(normalize_dest_ranges(dest_ranges))
    clipped: list[dict[str, Any]] = []
    for item in normalize_dest_ranges(dest_ranges):
        begin = int(item["begin"])
        end = int(item["end"])
        if cut <= begin:
            continue
        new_item = dict(item)
        if cut < end:
            new_item["end"] = cut
        if int(new_item["end"]) > begin:
            clipped.append(new_item)
    return clipped
def clip_dest_ranges_by_copy(
    content_doc: dict[str, Any],
    dest_ranges: list[dict[str, Any]],
    orig_texts: dict[str, str] | None,
) -> list[dict[str, Any]]:
    grouped: dict[str, list[dict[str, Any]]] = {}
    order: list[str] = []
    for index, item in enumerate(normalize_dest_ranges(dest_ranges)):
        key = str(item.get("copy_id") or f"legacy-{index}")
        if key not in grouped:
            grouped[key] = []
            order.append(key)
        grouped[key].append(item)
    clipped: list[dict[str, Any]] = []
    for key in order:
        items = grouped[key]
        cut = leftover_student_cut_gcp(content_doc, items, orig_texts)
        part = clip_dest_ranges_to_cut(items, cut)
        if cut is not None:
            print(f"stamp-copy clip {key} dest end -> {cut} ranges={part}", flush=True)
        clipped.extend(part)
    return clipped
def copied_para_indices_from_ranges(
    content_doc: dict[str, Any],
    dest_ranges: list[dict[str, Any]],
    orig_ids: set[str] | None = None,
    orig_texts: dict[str, str] | None = None,
) -> list[int]:
    _ = orig_ids
    texts = orig_texts
    ranges = clip_dest_ranges_to_cut(
        dest_ranges, leftover_student_cut_gcp(content_doc, dest_ranges, texts)
    )
    return para_indices_intersect_ranges(content_doc, ranges)
def para_indices_intersect_ranges(
    content_doc: dict[str, Any],
    ranges: list[dict[str, Any]],
) -> list[int]:
    hits: list[int] = []
    pairs = [
        (int(item["begin"]), int(item["end"]))
        for item in normalize_dest_ranges(ranges)
    ]
    if not pairs:
        return []
    for block in snapshot_blocks(content_doc):
        para_idx = block.get("para_idx")
        if not isinstance(para_idx, int):
            continue
        rng = block_range(block)
        start = int(rng["start"])
        stop = int(rng["end"])
        if any(start < end and stop > begin for begin, end in pairs):
            hits.append(para_idx)
    return sorted(set(hits))
def copy_regions_from_ranges(
    content_doc: dict[str, Any],
    dest_ranges: list[dict[str, Any]],
) -> list[dict[str, Any]]:
    grouped: dict[str, list[dict[str, Any]]] = {}
    order: list[str] = []
    for index, item in enumerate(normalize_dest_ranges(dest_ranges)):
        key = str(item.get("copy_id") or f"legacy-{index}")
        if key not in grouped:
            grouped[key] = []
            order.append(key)
        grouped[key].append(item)
    order.sort(key=lambda key: min(int(item["begin"]) for item in grouped[key]))
    regions: list[dict[str, Any]] = []
    for key in order:
        items = grouped[key]
        para_indices = para_indices_intersect_ranges(content_doc, items)
        if not para_indices:
            continue
        first = items[0]
        source_indices = [
            int(value)
            for value in (first.get("source_para_idx") or [])
            if isinstance(value, int) and not isinstance(value, bool)
        ]
        region: dict[str, Any] = {
            "copy_id": key,
            "role": str(first.get("slot") or ""),
            "section_relation": str(
                first.get("section_relation") or "within_section"
            ),
            "contains_section_break": bool(first.get("contains_section_break")),
            "kind": (
                "section"
                if first.get("copy_kind") == "section"
                else "blocks"
            ),
            "para_idx": para_indices,
        }
        if source_indices:
            region["source_para_span"] = {
                "start": min(source_indices),
                "end": max(source_indices),
            }
        source_section_ids = [
            str(value)
            for value in (first.get("source_section_ids") or [])
            if value is not None and str(value).strip()
        ]
        if source_section_ids:
            region["source_section_ids"] = source_section_ids
        source_sections = [
            dict(value)
            for value in (first.get("source_sections") or [])
            if isinstance(value, dict)
        ]
        if source_sections:
            region["source_sections"] = source_sections
        regions.append(region)
    return regions
def stack_dest_range_at_zero(
    dest_ranges: list[dict[str, Any]],
    length: int,
    slot: str,
    metadata: dict[str, Any] | None = None,
) -> list[dict[str, Any]]:
    if length <= 0:
        return list(dest_ranges)
    shifted: list[dict[str, Any]] = []
    for item in dest_ranges:
        moved = dict(item)
        moved.update(
            {
                "begin": int(item["begin"]) + length,
                "end": int(item["end"]) + length,
            }
        )
        shifted.append(moved)
    inserted = {"begin": 0, "end": length, "slot": slot}
    if metadata:
        inserted.update(metadata)
    shifted.append(inserted)
    return shifted
def dest_ranges_from_template_slots(output_dir: str) -> list[dict[str, Any]]:
    roles_path = os.path.join(output_dir, "template_roles.json")
    snap_path = os.path.join(output_dir, "template_content_snapshot.json")
    if not os.path.isfile(roles_path) or not os.path.isfile(snap_path):
        return []
    roles = load_json_file(roles_path)
    snap = load_json_file(snap_path)
    dest_ranges: list[dict[str, Any]] = []
    for copy_order, slot in enumerate(("声明", "封面")):
        try:
            resolved = resolve_copy_slot(slot, roles, snap)
        except RuntimeError:
            continue
        src = resolved["source_range"]
        length = int(src["end"]) - int(src["begin"])
        dest_ranges = stack_dest_range_at_zero(
            dest_ranges,
            length,
            slot,
            {
                "copy_id": f"copy-{copy_order}",
                "copy_kind": resolved["copy_kind"],
                "source_para_idx": resolved["para_indices"],
                "source_section_ids": resolved["source_section_ids"],
                "section_relation": resolved["section_relation"],
                "contains_section_break": resolved["contains_section_break"],
                "source_sections": resolved["source_sections"],
            },
        )
    return dest_ranges
def orig_text_map_from_blocks(blocks: list[dict[str, Any]]) -> dict[str, str]:
    out: dict[str, str] = {}
    for block in blocks:
        if not isinstance(block, dict):
            continue
        block_id = str(block.get("id") or block.get("para_id") or "")
        if not block_id:
            continue
        out[block_id] = paragraph_text(block)
    return out
def orig_text_map_from_snapshot(path: str) -> dict[str, str]:
    if not path or not os.path.isfile(path):
        return {}
    return orig_text_map_from_blocks(snapshot_blocks(load_json_file(path)))
def write_copy_paste_student_roles(
    *,
    output_dir: str,
    file_id: str,
    dest_ranges: list[dict[str, Any]],
    snapshot_path: str,
    orig_ids: set[str] | None = None,
    orig_texts: dict[str, str] | None = None,
) -> list[int]:
    _ = orig_ids
    content = fetch_content_by_file_id(file_id, include_properties=True)
    os.makedirs(os.path.dirname(snapshot_path) or ".", exist_ok=True)
    write_json(snapshot_path, content)
    texts = orig_texts
    clipped = clip_dest_ranges_by_copy(content, dest_ranges, texts)
    indices = para_indices_intersect_ranges(content, clipped)
    if not indices:
        if texts:
            raise RuntimeError(
                "copy dest_range 裁完 leftover 后对不上任何段。"
                "若已经重拉过 brief，stamp-copy 加 --skip-orig-filter，并带准确 --dest-range"
            )
        raise RuntimeError("copy dest_range 在 live snapshot 里对不上任何段")
    profile = content_to_profile(content, profile_kind="student_role_profile")
    roles_path = os.path.join(output_dir, "student_roles.json")
    stamp_copy_paste_roles(profile, indices)
    copy_regions = copy_regions_from_ranges(content, clipped)
    if copy_regions:
        profile["copy_regions"] = copy_regions
    write_json(roles_path, profile)
    print(
        f"prefilled copy_paste_para_idx n={len(indices)} para_idx={indices[0]}-{indices[-1]} (role 留空)",
        flush=True,
    )
    print(
        "copy_regions="
        + json.dumps(copy_regions, ensure_ascii=False, separators=(",", ":")),
        flush=True,
    )
    return indices
def register_copy_regions(
    *,
    output_dir: str,
    file_id: str,
    dest_ranges: list[dict[str, Any]],
    snapshot_path: str,
    orig_texts: dict[str, str] | None,
) -> dict[str, Any]:
    if not dest_ranges:
        return {"copy_dest_ranges": [], "copy_paste_para_idx": [], "copy_regions": []}
    live = fetch_content_by_file_id(file_id, include_properties=True)
    refreshed = refresh_copy_dest_ranges(live, dest_ranges)
    indices = write_copy_paste_student_roles(
        output_dir=output_dir,
        file_id=file_id,
        dest_ranges=refreshed,
        snapshot_path=snapshot_path,
        orig_texts=orig_texts,
    )
    stamped = load_json_file(os.path.join(output_dir, "student_roles.json"))
    return {
        "copy_dest_ranges": refreshed,
        "copy_paste_para_idx": indices,
        "copy_regions": stamped.get("copy_regions") or [],
    }
def refresh_working_surface(output_dir: str, file_id: str, snapshot_path: str) -> dict[str, Any]:
    content = fetch_content_by_file_id(file_id, include_properties=True, include_cell_paragraphs=True)
    os.makedirs(os.path.dirname(snapshot_path) or ".", exist_ok=True)
    write_json(snapshot_path, content)
    md, src = export_from_snapshot(content)
    write_export_pair(output_dir, md, src)
    print(f"refreshed snapshot -> {snapshot_path}", flush=True)
    return src
def finish_apply_failure(
    *,
    output_dir: str,
    file_id: str,
    snapshot_path: str,
    error: str,
    copy_dest_ranges: list[dict[str, Any]] | None = None,
    orig_texts: dict[str, str] | None = None,
) -> int:
    print(f"apply 失败: {error}", flush=True)
    payload: dict[str, Any] = {"ok": False, "error": error, "refreshed": False}
    pending_copies = [item for item in (copy_dest_ranges or []) if isinstance(item, dict)]
    if pending_copies:
        try:
            registered = register_copy_regions(
                output_dir=output_dir,
                file_id=file_id,
                dest_ranges=pending_copies,
                snapshot_path=snapshot_path,
                orig_texts=orig_texts,
            )
            payload.update(registered)
            print(
                f"已登记失败前完成的复制区 {len(registered['copy_regions'])} 处；"
                "这些内容已经在文档里，重做编辑时不要再写 copy 占位，否则会复制第二遍",
                flush=True,
            )
        except RuntimeError as exc:
            payload["copy_register_error"] = str(exc)
            payload["copy_dest_ranges_raw"] = [
                {k: v for k, v in item.items() if k != "_copied_block_ids"}
                for item in pending_copies
            ]
            print(f"复制区登记失败: {exc}", flush=True)
    try:
        src = refresh_working_surface(output_dir, file_id, snapshot_path)
        payload["refreshed"] = True
        payload["doc_version"] = src.get("doc_version")
        payload["blocks"] = len(src.get("blocks") or [])
    except RuntimeError as exc:
        payload["refresh_error"] = str(exc)
        print(f"重拉 snapshot/md 失败: {exc}", flush=True)
    write_json(os.path.join(output_dir, APPLY_JSON), payload)
    return 1
def write_page_start_intents(
    output_dir: str, intents: list[dict[str, Any]]
) -> None:
    path = os.path.join(output_dir, "sections_layout.json")
    if os.path.isfile(path):
        payload = load_json_file(path)
    else:
        payload = {
            "schema_version": 1,
            "desired_sections": [],
            "copy_section_actions": [],
            "hard_page_breaks": [],
        }
    payload["page_start_intents"] = [
        dict(item) for item in intents if isinstance(item, dict)
    ]
    write_json(path, payload)
    print(
        f"saved page_start_intents n={len(payload['page_start_intents'])} -> {path}",
        flush=True,
    )
def cmd_apply(args: argparse.Namespace) -> int:
    authored_backup = ""
    if not args.dry_run:
        authored_backup = backup_authored_markdown(args.output_dir)
    if not getattr(args, "student_file_id", "") and getattr(args, "student_path", ""):
        student_path = os.path.abspath(args.student_path)
        try:
            existing = pinned_file_id(
                student_path,
                snapshot_file_id(
                    student_snapshot_path(
                        args.output_dir, getattr(args, "student_content", "")
                    )
                ),
            ) or pooled_file_id(student_path)
        except DocumentNotOpenError as exc:
            error = str(exc)
            print(f"apply 拒绝执行: {error}", flush=True)
            write_json(
                os.path.join(args.output_dir, APPLY_JSON),
                {
                    "ok": False,
                    "error": error,
                    "refreshed": False,
                    "recovery_required": "reopen_snapshot_export_check",
                },
            )
            return 1
        if existing:
            args.student_file_id = existing
        else:
            reopened_file_id = resolve_file_id(student_path, kind="student")
            error = (
                "apply 检测到学生副本原本不在 editor_sdk pool，现已通过 open_file 重新打开；"
                "重新打开后 paragraph_id / table_id 可能变化，旧 snapshot 与 Markdown 锚点失效。"
                "请重新拉取 get_doc_content 并 export，以新工作面为基线，根据 "
                f"{authored_backup or AUTHORED_BACKUP_NAME} 恢复编辑和修复锚点后再 apply。"
            )
            print(f"apply 拒绝执行: {error}", flush=True)
            write_json(
                os.path.join(args.output_dir, APPLY_JSON),
                {
                    "ok": False,
                    "error": error,
                    "reopened": True,
                    "reopened_file_id": reopened_file_id,
                    "authored_backup": authored_backup,
                    "recovery_required": "refresh_snapshot_export_restore_authored_edits",
                },
            )
            return 1
    if not getattr(args, "student_file_id", ""):
        print("apply 需要学生副本：给 --student-path（绝对路径，脚本按路径打开）", flush=True)
        return 1
    if not getattr(args, "template_file_id", "") and getattr(args, "template_path", ""):
        template_path = os.path.abspath(os.path.expanduser(args.template_path))
        args.template_file_id = resolve_file_id(template_path, kind="template")
    code, report = cmd_check(args)
    if code != 0:
        print("check 未通过，拒绝 apply", flush=True)
        return 1
    src = load_src(args.output_dir)
    if not report["structural_ops"]:
        payload = {"ok": True, "skipped": True, "reason": "no structural ops"}
        if not args.dry_run:
            write_page_start_intents(
                args.output_dir, report.get("page_start_intents") or []
            )
            payload["page_start_intents"] = report.get("page_start_intents") or []
        write_json(os.path.join(args.output_dir, APPLY_JSON), payload)
        print("no structural ops; skip MCP", flush=True)
        return 0
    snapshot_path = student_snapshot_path(args.output_dir, args.student_content)
    if not args.dry_run:
        try:
            require_document_in_pool(args.student_file_id)
        except DocumentNotOpenError as exc:
            error = str(exc)
            print(f"apply 拒绝执行: {error}", flush=True)
            write_json(
                os.path.join(args.output_dir, APPLY_JSON),
                {
                    "ok": False,
                    "error": error,
                    "refreshed": False,
                    "recovery_required": "reopen_snapshot_export_check",
                },
            )
            return 1
    landed_copies: list[dict[str, Any]] = []
    orig_texts = orig_text_map_from_blocks(
        [block for block in (src.get("blocks") or []) if isinstance(block, dict)]
    )
    try:
        result = apply_ops(
            file_id=args.student_file_id,
            origs=src["blocks"],
            structural_ops=report["structural_ops"],
            dry_run=bool(args.dry_run),
            template_file_id=str(getattr(args, "template_file_id", "") or ""),
            copy_dest_sink=landed_copies,
        )
        if not args.dry_run:
            save_args: dict[str, Any] = {"file_id": args.student_file_id}
            if args.student_path:
                save_args["file_path"] = os.path.abspath(args.student_path)
            mcp("save_file", save_args)
            result["saved"] = True
            dest_ranges = [item for item in landed_copies if isinstance(item, dict)]
            if dest_ranges:
                result.update(
                    register_copy_regions(
                        output_dir=args.output_dir,
                        file_id=args.student_file_id,
                        dest_ranges=dest_ranges,
                        snapshot_path=snapshot_path,
                        orig_texts=orig_texts,
                    )
                )
            elif any(step.get("op") == "copy" for step in result.get("steps") or []):
                raise RuntimeError("copy 成功但没有 dest_range，无法预填 copy_paste_para_idx")
            write_page_start_intents(
                args.output_dir, report.get("page_start_intents") or []
            )
            result["page_start_intents"] = report.get("page_start_intents") or []
    except RuntimeError as exc:
        if args.dry_run:
            raise
        return finish_apply_failure(
            output_dir=args.output_dir,
            file_id=args.student_file_id,
            snapshot_path=snapshot_path,
            error=str(exc),
            copy_dest_ranges=landed_copies,
            orig_texts=orig_texts,
        )
    write_json(os.path.join(args.output_dir, APPLY_JSON), result)
    print(
        f"apply dry_run={args.dry_run} steps={len(result['steps'])} -> {os.path.join(args.output_dir, APPLY_JSON)}",
        flush=True,
    )
    return 0
def parse_dest_range_arg(raw: str) -> dict[str, Any]:
    parts = [item.strip() for item in str(raw or "").split(",") if item.strip()]
    if len(parts) < 2:
        raise RuntimeError(f"dest-range 须为 begin,end[,slot]：{raw}")
    begin, end = int(parts[0]), int(parts[1])
    if end <= begin:
        raise RuntimeError(f"dest-range 无效：{raw}")
    item: dict[str, Any] = {"begin": begin, "end": end}
    if len(parts) >= 3:
        item["slot"] = parts[2]
    return item
def cmd_stamp_copy(args: argparse.Namespace) -> int:
    if not getattr(args, "student_file_id", "") and getattr(args, "student_path", ""):
        args.student_file_id = resolve_file_id(os.path.abspath(args.student_path), kind="student")
    if not getattr(args, "student_file_id", ""):
        print("stamp-copy 需要学生副本：给 --student-path 或 --student-file-id", flush=True)
        return 1
    dest_ranges: list[dict[str, Any]] = [
        parse_dest_range_arg(raw) for raw in list(args.dest_range or [])
    ]
    if not dest_ranges:
        dest_ranges = dest_ranges_from_template_slots(args.output_dir)
    if not dest_ranges:
        raise RuntimeError("stamp-copy 没有 dest_range，且无法从 Word 源 role 估算")
    orig_path = args.orig_content or student_snapshot_path(args.output_dir, None)
    orig_texts: dict[str, str] | None = None
    if not bool(args.skip_orig_filter):
        orig_texts = orig_text_map_from_snapshot(orig_path) or None
    snapshot_path = student_snapshot_path(args.output_dir, args.student_content)
    idxs = write_copy_paste_student_roles(
        output_dir=args.output_dir,
        file_id=args.student_file_id,
        dest_ranges=dest_ranges,
        snapshot_path=snapshot_path,
        orig_texts=orig_texts,
    )
    payload = {
        "ok": True,
        "dest_ranges": dest_ranges,
        "copy_paste_para_idx": idxs,
        "copy_regions": (
            load_json_file(os.path.join(args.output_dir, "student_roles.json")).get(
                "copy_regions"
            )
            or []
        ),
        "orig_content": orig_path,
        "orig_id_count": len(orig_texts or ()),
        "skip_orig_filter": bool(args.skip_orig_filter),
    }
    write_json(os.path.join(args.output_dir, "stamp_copy.json"), payload)
    print(
        f"stamp-copy paras={len(idxs)} dest={dest_ranges} -> {os.path.join(args.output_dir, 'student_roles.json')}",
        flush=True,
    )
    return 0
def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(description="学生稿 md 结构整理：导出 / 检查 / 写回")
    sub = parser.add_subparsers(dest="cmd", required=True)
    exp = sub.add_parser("export")
    exp.add_argument("--student-content", required=True)
    exp.add_argument("--output-dir", required=True)
    chk = sub.add_parser("check")
    chk.add_argument("--output-dir", required=True)
    app = sub.add_parser("apply")
    app.add_argument("--output-dir", required=True)
    app.add_argument("--student-path", default="", help="学生副本绝对路径；脚本按路径打开并解析 file_id")
    app.add_argument(
        "--template-path",
        default="",
        help="Word 复制源绝对路径；md 有 copy 注释时必填（模板或说明性规范 docx）",
    )
    app.add_argument("--student-file-id", default="", help="兼容旧参数；给了就不再按路径打开")
    app.add_argument("--template-file-id", default="", help="兼容旧参数；给了就不再按路径打开")
    app.add_argument(
        "--student-content",
        default="",
        help="学生 snapshot 路径；默认 $output-dir/student_content_snapshot.json",
    )
    app.add_argument("--dry-run", action="store_true")
    st = sub.add_parser("stamp-copy")
    st.add_argument("--output-dir", required=True)
    st.add_argument("--student-file-id", default="", help="学生副本 file_id；省略则按 --student-path 打开")
    st.add_argument("--student-path", default="", help="学生副本绝对路径；省略 file_id 时按此 open_file")
    st.add_argument(
        "--dest-range",
        action="append",
        default=[],
        help="贴上后的 GCP begin,end[,slot]，可重复；省略则按模板 声明+封面估",
    )
    st.add_argument(
        "--orig-content",
        default="",
        help="copy 前的学生 snapshot；默认 $output-dir/student_content_snapshot.json",
    )
    st.add_argument(
        "--student-content",
        default="",
        help="写入 live snapshot 的路径；默认 $output-dir/student_content_snapshot.json",
    )
    st.add_argument(
        "--skip-orig-filter",
        action="store_true",
        help="snapshot 已是 copy 后 live 时不要用 orig 正文裁 dest（须带准确 --dest-range）",
    )
    return parser
def main() -> int:
    parser = build_parser()
    args = parser.parse_args()
    if getattr(args, "output_dir", ""):
        args.output_dir = os.path.abspath(os.path.expanduser(args.output_dir))
        os.makedirs(args.output_dir, exist_ok=True)
    if getattr(args, "student_path", ""):
        args.student_path = os.path.abspath(os.path.expanduser(args.student_path))
    for name in ("student_content", "orig_content"):
        val = getattr(args, name, "")
        if val:
            setattr(args, name, os.path.abspath(os.path.expanduser(val)))
    if args.cmd == "export":
        return cmd_export(args)
    if args.cmd == "check":
        code, _ = cmd_check(args)
        return code
    if args.cmd == "apply":
        return cmd_apply(args)
    if args.cmd == "stamp-copy":
        return cmd_stamp_copy(args)
    return 2
if __name__ == "__main__":
    raise SystemExit(main())
