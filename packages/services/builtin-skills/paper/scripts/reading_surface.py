#!/usr/bin/env python3
"""模型阅读面生成（库，无 CLI）。

新 skill 对外的三份产物都在这里生成，一处定义、一处实现：

- `template_brief.txt`：任务一读，带格式事实（`heading_level` / `pstyle` / 节属性 /
  页眉页脚），契约见 references/brief-format.md；
- `student_brief.txt`：任务三读，只有客观结构事实，**不导出任何学生当前格式属性**，
  契约见 references/bind-and-render.md；
- `student_roles.json`：镜像最新学生 brief 的可绑定对象，`role_id` 留空。

两侧的不对称是有意的：规范侧的格式是判断依据，学生侧的格式只是他当时怎么排的，
不能影响结论。所以这里用两个独立的写出函数，而不是一个带开关的通用函数——避免
哪天给学生侧顺手打开了格式字段。

底层快照和 profile 由 `doc_snapshot.py` 提供，本模块只负责排版成文本。
"""
from __future__ import annotations
import os
import re
from typing import Any, Dict, List, Optional, Tuple
from doc_snapshot import content_to_profile
MAX_TEXT = 120
MAX_CELL = 40
MAX_ANCHOR = 40
PAGE_FIELD_RE = re.compile(r"PAGE\s*\\\*\s*MERGEFORMAT", re.IGNORECASE)
BIND_NOTE_RE = re.compile(r"此页的填写格式在单独的表格中有说明")
BREAK_FLAGS = ("page_break", "section_break", "column_break", "line_break")
def _clip(text: str, limit: int, *, full: bool = False) -> str:
    text = str(text or "").replace("\n", "\\n").replace("\t", "\\t")
    if full or len(text) <= limit:
        return text
    return text[:limit] + "..."
def _blocks(profile: Dict[str, Any]) -> List[Dict[str, Any]]:
    return [b for b in (profile.get("blocks") or []) if isinstance(b, dict)]
def _flags(block: Dict[str, Any]) -> List[str]:
    flags: List[str] = []
    if block.get("is_blank") is True:
        flags.append("blank")
    if block.get("has_image") is True:
        flags.append("image")
    if block.get("has_math") is True:
        flags.append("math")
    if block.get("has_field_pageref") is True:
        flags.append("field_pageref")
    for name in BREAK_FLAGS:
        if block.get(f"has_{name}") is True:
            flags.append(name)
    return flags
def _para_props(content: Dict[str, Any]) -> Dict[int, Dict[str, Any]]:
    out: Dict[int, Dict[str, Any]] = {}
    for block in (content.get("content") or {}).get("blocks") or []:
        if not isinstance(block, dict) or block.get("type") != "paragraph":
            continue
        para_idx = block.get("para_idx")
        para = block.get("para") or block.get("paragraph")
        if isinstance(para_idx, int) and isinstance(para, dict):
            out[para_idx] = para
    return out
def _as_dict(value: Any) -> Dict[str, Any]:
    return value if isinstance(value, dict) else {}
def _numbering_bit(para: Dict[str, Any]) -> str:
    numbering = para.get("numbering") if isinstance(para, dict) else None
    if not isinstance(numbering, dict) or not numbering:
        return ""
    level = numbering.get("level")
    bits = [f"num_id={numbering.get('num_id')}", f"lvl={level}"]
    levels = _as_dict(numbering.get("numbering_definition")).get("lvl")
    if isinstance(levels, dict) and isinstance(level, int) and not isinstance(level, bool):
        entry = _as_dict(levels.get(str(level - 1)))
        lvl_text = str(_as_dict(entry.get("lvlText")).get("val") or "")
        num_fmt = str(_as_dict(entry.get("numFmt")).get("val") or "")
        if entry and (not lvl_text or num_fmt.rsplit("_", 1)[-1] == "none"):
            return ""
        if lvl_text:
            bits.append(f"lvlText={lvl_text}")
    return "numbering=" + ",".join(bits)
def _table_line(block: Dict[str, Any]) -> str:
    summary = block.get("object_summary") or {}
    return (
        f"para_idx={block.get('para_idx')}\tpara_id={block.get('para_id')}\t"
        f"table_idx={block.get('table_idx')}\ttype=table\t"
        f"rows={summary.get('row_count')}\tcols={summary.get('col_count')}\t"
        f"table_id={block.get('table_id') or '-'}"
    )
def _cell_lines(
    block: Dict[str, Any],
    *,
    full: bool,
    cell_boxes: Optional[Dict[Tuple[int, int], List[Box]]] = None,
) -> List[str]:
    lines: List[str] = []
    for cell in block.get("cells") or []:
        if not isinstance(cell, dict):
            continue
        lines.append(
            f"  r{cell.get('row')}c{cell.get('col')}\ttext={_clip(cell.get('text'), MAX_CELL, full=full)}"
        )
        if cell_boxes:
            lines += _box_lines(cell_boxes.get((cell.get("row"), cell.get("col")), []), indent="    ")
    return lines
Box = Tuple[str, str, str]
def is_boilerplate(text: str) -> bool:
    stripped = (text or "").strip()
    if not stripped:
        return True
    if BIND_NOTE_RE.search(stripped):
        return True
    return bool(PAGE_FIELD_RE.search(stripped) and len(stripped) < 120)
def _drawing_boxes(slot: Dict[str, Any], group: str = "") -> List[Box]:
    boxes: List[Box] = []
    name = str(slot.get("name") or "")
    paragraphs = [str(p.get("text") or "").strip() for p in slot.get("paragraphs") or [] if isinstance(p, dict)]
    text = "\n".join(t for t in paragraphs if t)
    if text and not is_boilerplate(text):
        boxes.append((name, group, text))
    child_group = name if str(slot.get("kind") or "") == "group" else group
    for child in slot.get("children") or []:
        if isinstance(child, dict):
            boxes += _drawing_boxes(child, child_group)
    return boxes
def _slot_boxes(slots: Any) -> List[Box]:
    boxes: List[Box] = []
    for slot in slots or []:
        if isinstance(slot, dict) and slot.get("type", "drawing") == "drawing":
            boxes += _drawing_boxes(slot)
    return boxes
def _drawing_index(content: Dict[str, Any]) -> Tuple[Dict[int, List[Box]], Dict[Tuple[int, int, int], List[Box]]]:
    by_para: Dict[int, List[Box]] = {}
    by_cell: Dict[Tuple[int, int, int], List[Box]] = {}
    for block in (content.get("content") or {}).get("blocks") or []:
        if not isinstance(block, dict) or not isinstance(block.get("para_idx"), int):
            continue
        para_idx = block["para_idx"]
        if block.get("type") == "table":
            for cell in (block.get("table") or {}).get("cells") or []:
                if not isinstance(cell, dict):
                    continue
                slots = cell.get("drawings")
                if slots is None:
                    slots = [r for p in cell.get("paragraphs") or [] if isinstance(p, dict) for r in p.get("runs") or []]
                boxes = _slot_boxes(slots)
                if boxes:
                    by_cell[(para_idx, cell.get("row"), cell.get("col"))] = boxes
            continue
        boxes = _slot_boxes(block.get("runs"))
        if boxes:
            by_para[para_idx] = boxes
    return by_para, by_cell
def _box_lines(boxes: List[Box], *, indent: str) -> List[str]:
    lines: List[str] = []
    for name, group, text in boxes:
        bits = [f"{indent}textbox", f"name={name or '-'}"]
        if group:
            bits.append(f"group={group}")
        bits.append(f"text={_clip(text, MAX_TEXT, full=True)}")
        lines.append("\t".join(bits))
    return lines
def _block_span(block: Dict[str, Any]) -> Optional[Tuple[int, int]]:
    rng = block.get("range")
    if isinstance(rng, dict) and isinstance(rng.get("start"), int) and isinstance(rng.get("end"), int):
        return rng["start"], rng["end"]
    if isinstance(block.get("idx"), int) and isinstance(block.get("end_idx"), int):
        return block["idx"], block["end_idx"]
    return None
def _comment_index(
    content: Dict[str, Any], comments: List[Dict[str, Any]]
) -> Tuple[Dict[int, List[str]], List[str]]:
    spans = [
        (span, block["para_idx"])
        for block in (content.get("content") or {}).get("blocks") or []
        if isinstance(block, dict) and isinstance(block.get("para_idx"), int)
        for span in [_block_span(block)]
        if span
    ]
    by_para: Dict[int, List[str]] = {}
    loose: List[str] = []
    for comment in comments:
        text = str(comment.get("text") or "").strip()
        begin = comment.get("range_begin")
        if not text:
            continue
        hit = next((idx for (start, end), idx in spans if isinstance(begin, int) and start <= begin < end), None)
        if hit is None:
            loose.append(text)
        else:
            by_para.setdefault(hit, []).append(text)
    return by_para, loose
def _comment_lines(texts: List[str]) -> List[str]:
    return [f"  comment\ttext={_clip(text, MAX_TEXT, full=True)}" for text in texts]
def _note_lines(profile: Dict[str, Any], key: str, *, full: bool) -> List[str]:
    lines: List[str] = []
    for note in profile.get(key) or []:
        if not isinstance(note, dict):
            continue
        lines.append(
            f"note_id={note.get('note_id')}\tindex={note.get('index')}\t"
            f"text={_clip(note.get('text'), MAX_TEXT, full=full)}"
        )
    return lines
def _section_anchor(block: Dict[str, Any]) -> str:
    if str(block.get("type") or "") == "table":
        summary = block.get("object_summary") or {}
        return f"table {summary.get('row_count')}x{summary.get('col_count')}"
    text = str(block.get("text") or "")
    return text.replace("[image]", "").replace("[math]", "").strip()
def _section_endpoints(profile: Dict[str, Any], section_id: str) -> Tuple[str, str]:
    members = [b for b in _blocks(profile) if str(b.get("section_id") or "") == section_id]
    texts = [t for t in (_section_anchor(b) for b in members) if t]
    if not texts:
        return "", ""
    return _clip(texts[0], MAX_ANCHOR), _clip(texts[-1], MAX_ANCHOR)
def _kv_text(values: Dict[str, Any]) -> str:
    def text(value: Any) -> str:
        if isinstance(value, bool):
            return "true" if value else "false"
        return str(value)
    return ",".join(f"{k}={text(v)}" for k, v in sorted(values.items()))
def _header_footer_lines(content: Dict[str, Any]) -> List[str]:
    hf = content.get("header_footer")
    if not isinstance(hf, dict):
        return []
    lines = ["even_and_odd_headers=" + ("true" if hf.get("even_and_odd_headers") else "false")]
    for kind in ("headers", "footers"):
        for item in hf.get(kind) or []:
            if not isinstance(item, dict):
                continue
            bits = [
                f"section={item.get('section_index')}",
                f"kind={kind[:-1]}",
                f"type={item.get('type')}",
            ]
            if item.get("linked_to_previous"):
                bits.append("linked=true")
            if item.get("alignment"):
                bits.append(f"align={item['alignment']}")
            if item.get("pstyle"):
                bits.append(f"pstyle={item['pstyle']}")
            parts = item.get("parts")
            if parts:
                import json as _json
                bits.append("parts=" + _json.dumps(parts, ensure_ascii=False, separators=(",", ":")))
            page_number = item.get("page_number")
            if isinstance(page_number, dict):
                bits.append("page_number=" + _kv_text(page_number))
            font = _first_run_font(item)
            if font:
                bits.append(font)
            bits.append(f"text={_clip(item.get('text'), MAX_CELL, full=True)}")
            lines.append("\t".join(bits))
    return lines
def _first_run_font(item: Dict[str, Any]) -> str:
    for run in item.get("content") or []:
        if not isinstance(run, dict):
            continue
        rpr = run.get("rpr")
        if not isinstance(rpr, dict):
            continue
        bits = []
        if rpr.get("font_east_asia"):
            bits.append(f"font={rpr['font_east_asia']}")
        elif rpr.get("font_ascii"):
            bits.append(f"font={rpr['font_ascii']}")
        if rpr.get("font_size_pt"):
            bits.append(f"size={rpr['font_size_pt']}")
        if rpr.get("bold"):
            bits.append("bold=true")
        if bits:
            return " ".join(bits)
    return ""
def template_brief_lines(
    source: Dict[str, Any],
    content: Dict[str, Any],
    profile: Dict[str, Any],
    comments: Optional[List[Dict[str, Any]]] = None,
) -> List[str]:
    lines = [
        f"# source_id={source.get('id')} kind={source.get('kind')} "
        f"media_type={source.get('media_type')} path={source.get('path')}"
    ]
    lines += ["", "## sections"]
    for section in profile.get("sections") or []:
        if not isinstance(section, dict):
            continue
        span = section.get("para_span") or {}
        section_id = str(section.get("section_id") or "")
        head, tail = _section_endpoints(profile, section_id)
        page_numbering = section.get("page_numbering")
        numbering = ""
        if isinstance(page_numbering, dict) and page_numbering:
            numbering = "\tpage_numbering=" + _kv_text(page_numbering)
        lines.append(
            f"section_id={section_id}\tstart_type={section.get('start_type')}\t"
            f"para_idx={span.get('start')}-{span.get('end')}{numbering}\t"
            f"from={head}\tto={tail}"
        )
    lines += ["", "## blocks", "# 坐标以 para_idx 为准；表格占一个 para_idx"]
    props = _para_props(content)
    boxes_by_para, boxes_by_cell = _drawing_index(content)
    comments_by_para, loose_comments = _comment_index(content, comments or [])
    last_section: Optional[str] = None
    for block in _blocks(profile):
        section_id = str(block.get("section_id") or "").strip()
        if section_id and section_id != last_section:
            lines.append(f"# section={section_id}")
            last_section = section_id
        if str(block.get("type") or "") == "table":
            lines.append(_table_line(block))
            cell_boxes = {
                (row, col): boxes
                for (idx, row, col), boxes in boxes_by_cell.items()
                if idx == block.get("para_idx")
            }
            lines += _cell_lines(block, full=True, cell_boxes=cell_boxes)
            lines += _comment_lines(comments_by_para.get(block.get("para_idx"), []))
            continue
        bits = [f"para_idx={block.get('para_idx')}", f"para_id={block.get('para_id')}"]
        if type(block.get("heading_level")) is int:
            bits.append(f"heading_level={block['heading_level']}")
        para = props.get(block.get("para_idx")) or {}
        if para.get("pstyle") and block.get("is_blank") is not True:
            bits.append(f"pstyle={para['pstyle']}")
        numbering_bit = _numbering_bit(para)
        if numbering_bit:
            bits.append(numbering_bit)
        flags = _flags(block)
        if flags:
            bits.append("+".join(flags))
        bits.append(f"text={_clip(block.get('text'), MAX_TEXT, full=True)}")
        lines.append("\t".join(bits))
        lines += _run_lines(block, full=True, by_format=True)
        lines += _box_lines(boxes_by_para.get(block.get("para_idx"), []), indent="  ")
        lines += _comment_lines(comments_by_para.get(block.get("para_idx"), []))
    for key, title in (("footnotes", "## footnotes"), ("endnotes", "## endnotes")):
        note_lines = _note_lines(profile, key, full=True)
        if note_lines:
            lines += ["", title] + note_lines
    hf_lines = _header_footer_lines(content)
    if hf_lines:
        lines += ["", "## header_footer"] + hf_lines
    if loose_comments:
        lines += ["", "## comments"]
        lines += [f"comment\ttext={_clip(text, MAX_TEXT, full=True)}" for text in loose_comments]
    return lines
_RPR_KEYS = ("font_east_asia", "font_ascii", "font_size_pt", "bold", "italic", "underline")
def _rpr_fingerprint(run: Dict[str, Any]) -> tuple:
    rpr = run.get("rpr")
    if not isinstance(rpr, dict):
        return ()
    items = [(k, rpr.get(k)) for k in _RPR_KEYS if rpr.get(k) not in (None, "", False)]
    color = str(rpr.get("color") or "").upper()
    if color and color not in ("000000", "AUTO"):
        items.append(("color", color))
    return tuple(items)
def _run_lines(block: Dict[str, Any], *, full: bool = False, by_format: bool = False) -> List[str]:
    runs = [r for r in (block.get("runs") or []) if isinstance(r, dict) and not r.get("blank")]
    if len(runs) < 2:
        return []
    groups: List[Dict[str, Any]] = []
    for run in runs:
        fingerprint = _rpr_fingerprint(run) if by_format else ()
        key = (str(run.get("type") or "text"), str(run.get("rstyle") or ""), fingerprint)
        if groups and groups[-1]["key"] == key:
            groups[-1]["text"] += str(run.get("text") or "")
            groups[-1]["last"] = run.get("run_idx")
            continue
        groups.append(
            {
                "key": key,
                "run_idx": run.get("run_idx"),
                "last": run.get("run_idx"),
                "text": str(run.get("text") or ""),
            }
        )
    if len(groups) < 2:
        return []
    lines = []
    for group in groups:
        bits = [f"  run_idx={group['run_idx']}", f"type={group['key'][0]}"]
        if group["key"][1]:
            bits.append(f"rstyle={group['key'][1]}")
        if group["last"] != group["run_idx"]:
            bits.append(f"span={group['run_idx']}-{group['last']}")
        bits.append(_clip(group["text"], MAX_TEXT, full=full))
        lines.append("\t".join(bits))
    return lines
def write_template_brief(path: str, entries: List[Dict[str, Any]]) -> None:
    lines: List[str] = []
    for entry in entries:
        if lines:
            lines.append("")
        lines += template_brief_lines(
            entry["source"],
            entry["content"],
            entry["profile"],
            entry.get("comments"),
        )
    _write(path, lines)
def write_student_brief(
    path: str,
    content: Dict[str, Any],
    profile: Dict[str, Any],
    copy_regions: Optional[List[Dict[str, Any]]] = None,
) -> None:
    _ = content
    lines = [
        "## blocks",
        "# 坐标以 para_idx 为准；表格占一个 para_idx。这里不含任何格式属性：",
        "# 学生稿当前的标题层级、样式名和分节不是排版依据，目标格式只看 paper_spec。",
    ]
    for block in _blocks(profile):
        if str(block.get("type") or "") == "table":
            lines.append(_table_line(block))
            lines += _cell_lines(block, full=False)
            continue
        bits = [f"para_idx={block.get('para_idx')}", f"para_id={block.get('para_id')}"]
        flags = _flags(block)
        if flags:
            bits.append("+".join(flags))
        bits.append(f"text={_clip(block.get('text'), MAX_TEXT)}")
        lines.append("\t".join(bits))
        lines += _run_lines(block)
    for key, title in (("footnotes", "## footnotes"), ("endnotes", "## endnotes")):
        note_lines = _note_lines(profile, key, full=False)
        if note_lines:
            lines += ["", title] + note_lines
    regions = copy_regions or profile.get("copy_regions") or []
    if regions:
        lines += ["", "## copy_regions", "# 这些区域由任务二整块复制而来，任务三不再逐段套普通 role"]
        for region in regions:
            if not isinstance(region, dict):
                continue
            idxs = [i for i in (region.get("para_idx") or []) if isinstance(i, int)]
            span = f"{min(idxs)}-{max(idxs)}" if idxs else "?"
            lines.append(
                f"copy_id={region.get('copy_id')}\tslot={region.get('role')}\t"
                f"para_idx={span}\tsection_relation={region.get('section_relation')}"
            )
    _write(path, lines)
def build_student_roles(
    profile: Dict[str, Any],
    *,
    copy_regions: Optional[List[Dict[str, Any]]] = None,
    page_start_intents: Optional[List[Dict[str, Any]]] = None,
) -> Dict[str, Any]:
    blocks: List[Dict[str, Any]] = []
    for block in _blocks(profile):
        item: Dict[str, Any] = {
            "object_id": block.get("block_id"),
            "type": block.get("type"),
            "para_idx": block.get("para_idx"),
            "text": block.get("text", ""),
            "role_id": "",
        }
        if str(block.get("type") or "") == "table":
            item["table_idx"] = block.get("table_idx")
            item["cells"] = [
                {"row": c.get("row"), "col": c.get("col"), "text": c.get("text", ""), "role_id": ""}
                for c in block.get("cells") or []
                if isinstance(c, dict)
            ]
        else:
            item["runs"] = [
                {
                    "run_idx": r.get("run_idx"),
                    "type": r.get("type"),
                    "text": r.get("text", ""),
                    "role_id": "",
                }
                for r in block.get("runs") or []
                if isinstance(r, dict) and not r.get("blank")
            ]
        blocks.append(item)
    def notes(key: str) -> List[Dict[str, Any]]:
        return [
            {"note_id": n.get("note_id"), "text": n.get("text", ""), "role_id": ""}
            for n in profile.get(key) or []
            if isinstance(n, dict)
        ]
    return {
        "schema_version": 1,
        "blocks": blocks,
        "images": [
            {"object_id": i.get("block_id"), "nearby_para_idx": i.get("nearby_para_idx"), "role_id": ""}
            for i in profile.get("images") or []
            if isinstance(i, dict)
        ],
        "footnotes": notes("footnotes"),
        "endnotes": notes("endnotes"),
        "copy_regions": copy_regions if copy_regions is not None else (profile.get("copy_regions") or []),
        "page_start_intents": page_start_intents or [],
        "component_values": {},
    }
def build_profile(content: Dict[str, Any], *, kind: str) -> Dict[str, Any]:
    profile_kind = "template_role_profile" if kind == "template" else "student_role_profile"
    return content_to_profile(content, profile_kind=profile_kind)
def _write(path: str, lines: List[str]) -> None:
    os.makedirs(os.path.dirname(os.path.abspath(path)) or ".", exist_ok=True)
    with open(path, "w", encoding="utf-8") as fh:
        fh.write("\n".join(lines).rstrip() + "\n")
