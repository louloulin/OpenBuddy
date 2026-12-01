#!/usr/bin/env python3
# Copyright (c) 2026, Tencent Inc.
"""文档快照库（无 CLI）：拉全文、查询快照、把快照整理成 profile。

这一层是排版执行器（``run_roles.py`` / ``paper_restructure_md.py`` 及其依赖）
共用的底座，只回答"文档现在长什么样"，不负责"这一轮要产出什么"。新 skill
对外的阅读面（``template_brief.txt`` / ``student_brief.txt`` /
``student_roles.json``）按新契约由 ``reading_surface.py`` 生成，不走这里。

主要入口：

- ``get_document_content(file_id, include_properties=True)``：经 localapi 拉全文；
  大文档可能落在返回的 ``content_json_path``；
- ``fetch_content_by_file_id`` / ``load_content_json``：取快照；
- ``paragraph_has_image`` / ``paragraph_has_math`` / ``paragraph_is_blank`` /
  ``paragraph_has_field_pageref`` /
  ``collect_page_breaks``：快照谓词；
- ``content_to_profile``：执行器 copy 流程内部要回读的旧形状 profile。

snapshot 很大：禁止整读，只许按 ``para_idx`` 查询，禁止修改。
"""
from __future__ import annotations
import json
import os
import re
import sys
from typing import Any
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from localapi_http import localapi_post
from paper_role_notes import attach_profile_notes
from paper_role_runs import (
    concat_run_texts,
    extract_runs_from_snapshot_block,
)
CAPTION_RE = re.compile(r"^(图|表|Figure|Table)\b", re.IGNORECASE)
def get_document_content(
    file_id: str,
    *,
    include_properties: bool = True,
    include_cell_paragraphs: bool = False,
    timeout: int = 300,
) -> dict[str, Any]:
    data = localapi_post(
        "doc/get_document_content",
        {
            "file_id": file_id,
            "include_properties": include_properties,
            "include_cell_paragraphs": include_cell_paragraphs,
        },
        timeout=timeout,
        label="doc/get_document_content",
    )
    if not isinstance(data, dict):
        raise RuntimeError(f"get_document_content 返回异常: {type(data)}")
    path = data.get("content_json_path")
    if isinstance(path, str) and path and os.path.isfile(path):
        with open(path, encoding="utf-8") as handle:
            loaded = json.load(handle)
        if isinstance(loaded, dict):
            if "version" not in loaded and "version" in data:
                loaded = dict(loaded)
                loaded["version"] = data["version"]
            return loaded
    if "content" in data:
        return data
    raise RuntimeError(f"get_document_content 缺少 content: keys={list(data)[:20]}")
def load_content_json(path: str) -> dict[str, Any]:
    with open(path, encoding="utf-8") as handle:
        payload = json.load(handle)
    if "content" not in payload:
        raise RuntimeError(f"{path} is not a get_document_content snapshot")
    return payload
def make_block_id(section_prefix: str, block_type: str, idx: int | str) -> str:
    prefix = section_prefix.removesuffix("-")
    if isinstance(idx, int):
        idx_text = f"{idx:06d}"
    else:
        idx_text = str(idx)
    type_prefix = {
        "paragraph": "p",
        "table": "t",
        "image": "img",
    }.get(block_type, block_type)
    return f"{prefix}-{type_prefix}-{idx_text}"
def snapshot_sections(content_doc: dict[str, Any]) -> list[dict[str, Any]]:
    raw = content_doc.get("sections")
    if isinstance(raw, list) and raw:
        return [item for item in raw if isinstance(item, dict)]
    page_layout = content_doc.get("page_layout")
    if isinstance(page_layout, dict):
        nested = page_layout.get("sections")
        if isinstance(nested, list) and nested:
            return [item for item in nested if isinstance(item, dict)]
    return []
def block_anchor(block: dict[str, Any]) -> int:
    if "para_begin" in block:
        return int(block["para_begin"])
    if "idx" in block:
        return int(block["idx"])
    block_range = block.get("range") or {}
    return int(block_range.get("start", 0))
def section_for_anchor(sections: list[dict[str, Any]], anchor: int) -> int | None:
    for order, section in enumerate(sections):
        section_range = section.get("range") or {}
        start = int(section_range.get("start", 0))
        end = int(section_range.get("end", start))
        if start <= anchor < end:
            return order
    return None
def paragraph_has_image(block: dict[str, Any]) -> bool:
    if block.get("contains_image") is True:
        return True
    para = block.get("para") or block.get("paragraph") or {}
    if isinstance(para, dict) and para.get("contains_image") is True:
        return True
    slots = block.get("runs") or []
    return any(isinstance(slot, dict) and slot.get("type") == "image" for slot in slots)
def paragraph_has_field_pageref(block: dict[str, Any]) -> bool:
    text = str(block.get("text") or "")
    return "HYPERLINK" in text or "PAGEREF" in text
def paragraph_has_math(block: dict[str, Any]) -> bool:
    slots = block.get("runs") or []
    return any(isinstance(slot, dict) and slot.get("type") == "math" for slot in slots)
BREAK_SLOT_TYPES = ("page_break", "section_break", "column_break", "line_break")
def paragraph_break_flags(block: dict[str, Any]) -> list[str]:
    present: set[str] = set()
    for slot in block.get("runs") or []:
        if not isinstance(slot, dict):
            continue
        stype = str(slot.get("type") or "")
        if stype in BREAK_SLOT_TYPES:
            present.add(stype)
    for stype in BREAK_SLOT_TYPES:
        if block.get(f"has_{stype}") is True:
            present.add(stype)
    return [stype for stype in BREAK_SLOT_TYPES if stype in present]
def collect_page_breaks(content_doc: dict[str, Any]) -> list[int]:
    content = content_doc.get("content")
    if not isinstance(content, dict):
        content = content_doc
    blocks = content.get("blocks") or []
    breaks: set[int] = set()
    for block in blocks:
        if not isinstance(block, dict) or block.get("type") != "paragraph":
            continue
        block_range = block.get("range") or {}
        block_start = block_range.get("start")
        if not isinstance(block_start, int):
            continue
        for slot in block.get("runs") or []:
            if not isinstance(slot, dict) or slot.get("type") not in {"page_break", "section_break"}:
                continue
            slot_range = slot.get("range") or {}
            slot_end = slot_range.get("end")
            breaks.add(block_start + slot_end if isinstance(slot_end, int) else block_start + 1)
    return sorted(breaks)
def paragraph_profile_text_from_runs(runs: list[dict[str, Any]]) -> str:
    return concat_run_texts(runs)
def paragraph_is_blank(block: dict[str, Any], text: str) -> bool:
    if paragraph_has_image(block):
        return False
    if paragraph_has_math(block):
        return False
    para = block.get("para") or block.get("paragraph") or {}
    if isinstance(para, dict) and para.get("is_blank") is True:
        return True
    if block.get("is_blank") is True:
        return True
    return text.strip() == ""
def table_object_summary(block: dict[str, Any]) -> dict[str, Any]:
    table = block.get("table") or {}
    return {
        "row_count": int(table.get("row_count", 0) or 0),
        "col_count": int(table.get("col_count", 0) or 0),
    }
def table_cells_skeleton(block: dict[str, Any]) -> list[dict[str, Any]]:
    table = block.get("table") or {}
    cells = table.get("cells")
    if not isinstance(cells, list):
        return []
    out: list[dict[str, Any]] = []
    for cell in cells:
        if not isinstance(cell, dict):
            continue
        row = cell.get("row")
        col = cell.get("col")
        if not isinstance(row, int) or not isinstance(col, int):
            continue
        out.append({
            "row": row,
            "col": col,
            "text": str(cell.get("text") or ""),
            "role": "",
        })
    out.sort(key=lambda item: (item["row"], item["col"]))
    return out
def block_in_section(block: dict[str, Any], section: dict[str, Any]) -> bool:
    anchor = block_anchor(block)
    section_range = section.get("range") or {}
    start = int(section_range.get("start", 0))
    end = int(section_range.get("end", start))
    return start <= anchor < end
def find_caption_para_idx(blocks: list[dict[str, Any]], table_block: dict[str, Any]) -> int | None:
    table_pos = blocks.index(table_block)
    candidate: dict[str, Any] | None = None
    for block in blocks[:table_pos]:
        if block.get("type") != "paragraph":
            continue
        text = str(block.get("text") or block.get("preview") or "").strip()
        if text and CAPTION_RE.search(text):
            candidate = block
    if candidate is None or candidate.get("para_idx") is None:
        return None
    return int(candidate["para_idx"])
def build_sections(
    *,
    raw_sections: list[dict[str, Any]],
    paragraph_blocks: list[dict[str, Any]],
    table_blocks: list[dict[str, Any]],
    section_prefix: str,
    include_section_role: bool,
) -> list[dict[str, Any]]:
    sections: list[dict[str, Any]] = []
    for order, raw in enumerate(raw_sections):
        section_id = f"{section_prefix}{order}"
        paras = [block for block in paragraph_blocks if block_in_section(block, raw)]
        tables = [block for block in table_blocks if block_in_section(block, raw)]
        para_refs = sorted(
            {int(block["para_idx"]) for block in paras + tables if block.get("para_idx") is not None}
        )
        table_refs = sorted({int(block["table_idx"]) for block in tables if block.get("table_idx") is not None})
        para_span = {"start": None, "end": None}
        if para_refs:
            para_span = {"start": para_refs[0], "end": para_refs[-1]}
        item: dict[str, Any] = {
            "section_id": section_id,
            "order": order,
            "start_type": raw.get("start_type") or "continuous",
            "para_span": para_span,
            "table_refs": table_refs,
        }
        page_numbering = raw.get("page_numbering")
        if isinstance(page_numbering, dict) and page_numbering:
            item["page_numbering"] = dict(page_numbering)
        if include_section_role:
            item["section_role"] = ""
        sections.append(item)
    return sections
def build_profile_blocks(
    *,
    blocks: list[dict[str, Any]],
    raw_sections: list[dict[str, Any]],
    section_prefix: str,
    paragraph_blocks: list[dict[str, Any]],
    include_template_metadata: bool,
) -> tuple[list[dict[str, Any]], list[dict[str, Any]]]:
    profile_blocks: list[dict[str, Any]] = []
    images: list[dict[str, Any]] = []
    table_counter = 0
    for block in blocks:
        block_type = block.get("type")
        section_order = section_for_anchor(raw_sections, block_anchor(block))
        section_id = f"{section_prefix}{section_order}" if section_order is not None else None
        if block_type == "paragraph":
            para_idx = block.get("para_idx")
            if para_idx is None:
                continue
            runs = extract_runs_from_snapshot_block(block, keep_rpr=include_template_metadata)
            text = paragraph_profile_text_from_runs(runs)
            item: dict[str, Any] = {
                "type": "paragraph",
                "block_idx": len(profile_blocks),
                "block_id": make_block_id(section_prefix, "paragraph", int(para_idx)),
                "para_id": str(block.get("id") or make_block_id(section_prefix, "paragraph", int(para_idx))),
                "para_idx": int(para_idx),
                "text": text,
                "role": "",
            }
            if include_template_metadata:
                item["section_id"] = section_id
                para = block.get("para") or block.get("paragraph") or {}
                heading_level = para.get("heading_level") if isinstance(para, dict) else None
                numbering = para.get("numbering") if isinstance(para, dict) else None
                numbering_level = numbering.get("level") if isinstance(numbering, dict) else None
                if (
                    type(heading_level) is int
                    and 1 <= heading_level <= 4
                    and type(numbering_level) is int
                    and numbering_level > 0
                ):
                    item["heading_level"] = heading_level
            item["runs"] = runs
            if paragraph_has_image(block):
                item["has_image"] = True
            if paragraph_has_math(block):
                item["has_math"] = True
            if paragraph_has_field_pageref(block):
                item["has_field_pageref"] = True
            for break_type in paragraph_break_flags(block):
                item[f"has_{break_type}"] = True
            if paragraph_is_blank(block, text):
                item["is_blank"] = True
            profile_blocks.append(item)
            for slot in block.get("runs") or []:
                if not isinstance(slot, dict) or slot.get("type") != "image":
                    continue
                image_item = {
                    "block_id": make_block_id(section_prefix, "image", int(para_idx)),
                    "nearby_para_idx": int(para_idx),
                    "alt_text": str(slot.get("alt_text") or ""),
                    "role": "",
                }
                if include_template_metadata:
                    image_item["section_id"] = section_id
                images.append(image_item)
            continue
        if block_type != "table":
            continue
        table_counter += 1
        table_id = str(block.get("id") or f"{section_prefix}tbl-{table_counter:03d}")
        item = {
            "type": "table",
            "block_idx": len(profile_blocks),
            "block_id": make_block_id(section_prefix, "table", table_counter),
            "para_id": str(block.get("id") or make_block_id(section_prefix, "table", table_counter)),
            "table_idx": table_counter,
            "table_id": table_id,
            "object_summary": table_object_summary(block),
            "role": "",
            "cells": table_cells_skeleton(block),
        }
        if include_template_metadata:
            item["section_id"] = section_id
        if block.get("para_idx") is not None:
            item["para_idx"] = int(block["para_idx"])
        caption_para_idx = find_caption_para_idx(blocks, block)
        if caption_para_idx is not None:
            item["caption_para_idx"] = caption_para_idx
        block["table_idx"] = table_counter
        profile_blocks.append(item)
    return profile_blocks, images
def content_to_profile(
    content_doc: dict[str, Any],
    *,
    profile_kind: str,
) -> dict[str, Any]:
    if profile_kind not in {"template_role_profile", "student_role_profile"}:
        raise ValueError(f"unsupported profile_kind: {profile_kind}")
    file_id = str(content_doc.get("file_id") or "")
    if not file_id:
        raise RuntimeError("content snapshot missing file_id")
    blocks = ((content_doc.get("content") or {}).get("blocks") or [])
    is_template = profile_kind == "template_role_profile"
    raw_sections = snapshot_sections(content_doc)
    if not raw_sections:
        raw_sections = [{"start_type": "continuous", "range": {"start": 0, "end": 10**12}}]
    section_prefix = "tpl-sec-" if is_template else "stu-p-"
    paragraph_blocks = [
        block
        for block in blocks
        if block.get("type") == "paragraph" and block.get("para_idx") is not None
    ]
    table_blocks = [block for block in blocks if block.get("type") == "table"]
    profile_blocks, images = build_profile_blocks(
        blocks=blocks,
        raw_sections=raw_sections,
        section_prefix=section_prefix,
        paragraph_blocks=paragraph_blocks,
        include_template_metadata=is_template,
    )
    profile: dict[str, Any] = {
        "schema_version": 2,
        "profile_kind": profile_kind,
        "blocks": profile_blocks,
        "images": images,
        "unknowns": [],
    }
    if is_template:
        sections = build_sections(
            raw_sections=raw_sections,
            paragraph_blocks=paragraph_blocks,
            table_blocks=table_blocks,
            section_prefix=section_prefix,
            include_section_role=True,
        )
        profile["sections"] = sections
        profile["table_style_samples"] = []
        profile["image_format_samples"] = []
    attach_profile_notes(profile, content_doc)
    return profile
def write_json(path: str, payload: dict[str, Any]) -> None:
    os.makedirs(os.path.dirname(path) or ".", exist_ok=True)
    with open(path, "w", encoding="utf-8") as handle:
        json.dump(payload, handle, ensure_ascii=False, indent=2)
        handle.write("\n")
def fetch_content_by_file_id(
    file_id: str, *, include_properties: bool, include_cell_paragraphs: bool = False
) -> dict[str, Any]:
    content = get_document_content(
        file_id,
        include_properties=include_properties,
        include_cell_paragraphs=include_cell_paragraphs,
    )
    if isinstance(content, dict) and not content.get("file_id"):
        content = dict(content)
        content["file_id"] = file_id
    return content
