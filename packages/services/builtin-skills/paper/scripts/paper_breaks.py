#!/usr/bin/env python3
# Copyright (c) 2026, Tencent Inc.
"""空分页段识别 + Stage 3 空节清扫（库，无独立 CLI）。

行为：
  apply_planned_hard_page_breaks：目标前已有空分页段 / 段前分页 / 另起页
  分节时不重复设 page_break_before，否则会叠出空页。
  apply_page_break_cleanup 由 run_roles.py 在分节 / 页眉之后、目录之前
    调用：只处理「整节没有可见内容」的 new_page/odd/even 空节，以及紧挨
  下一节另起页起点的空分页段（分节已经换页，再留会多一页）。少删可以，
  多删不行。TOC field end 应在最后一条目录项上；旧稿仍可能把 end 放在
  尾随空段，故不能在插目录后删空分页。

不删：节中的章前分页、封面节、最后一节。不改写成 page_break_before，
也不插新分页符。

主要入口：
  apply_page_break_cleanup(...) -> dict
  decide_page_break_actions(...) -> list[dict]
  paragraph_is_page_break_only(block) -> bool
"""
from __future__ import annotations
from pathlib import Path
from typing import Any
from editor_open import mcp
from doc_snapshot import collect_page_breaks, get_document_content
from paper_role_runs import (
    COPY_PASTE_ROLE,
    copy_paste_para_indices,
    paragraph_block_role,
    paragraph_is_copy_region,
    pick_live_paragraph,
)
from paper_sections import is_cover_section_role
_BREAK_ONLY_MAX_WIDTH = 4
_BREAK_SLOT_TYPES = {"page_break", "section_break", "column_break"}
_VISIBLE_SLOT_TYPES = {"text", "math", "image", "hyperlink"}
_OPAQUE_SLOT_TYPES = {"unknown", "drawing"}
_PAGING_START_TYPES = {"new_page", "odd_page", "even_page"}
_BODY_BLOCK_TYPES = {"paragraph", "table"}
def wrapped_content(doc: dict[str, Any]) -> dict[str, Any]:
    inner = doc.get("content")
    if isinstance(inner, dict) and isinstance(inner.get("blocks"), list):
        return inner
    return doc
def collect_page_breaks_wrapped(doc: dict[str, Any]) -> list[int]:
    return collect_page_breaks(doc)
def live_sections(doc: dict[str, Any]) -> list[dict[str, Any]]:
    sections = doc.get("sections")
    if not isinstance(sections, list):
        sections = wrapped_content(doc).get("sections")
    if isinstance(sections, list):
        return [item for item in sections if isinstance(item, dict)]
    return []
def body_blocks(doc: dict[str, Any]) -> list[dict[str, Any]]:
    inner = wrapped_content(doc)
    blocks = inner.get("blocks") or []
    return [b for b in blocks if isinstance(b, dict) and b.get("type") in _BODY_BLOCK_TYPES]
def para_blocks(doc: dict[str, Any]) -> list[dict[str, Any]]:
    inner = wrapped_content(doc)
    blocks = inner.get("blocks") or []
    return [b for b in blocks if isinstance(b, dict) and b.get("type") == "paragraph"]
def block_range(block: dict[str, Any]) -> dict[str, int]:
    rng = block.get("range") or {}
    start = rng.get("start", block.get("idx", block.get("para_begin")))
    end = rng.get("end", block.get("end_idx"))
    if not isinstance(start, int):
        raise RuntimeError(f"block missing range.start: {block.get('id')}")
    if not isinstance(end, int) or end < start:
        end = start + 1
    return {"begin": start, "end": end}
def block_text(block: dict[str, Any]) -> str:
    return str(block.get("text") or block.get("preview") or "").strip()
def paragraph_has_slot(block: dict[str, Any], slot_type: str) -> bool:
    if block.get(f"has_{slot_type}") is True:
        return True
    for slot in block.get("runs") or []:
        if isinstance(slot, dict) and str(slot.get("type") or "") == slot_type:
            return True
    return False
def paragraph_page_break_before(block: dict[str, Any]) -> bool:
    para = block.get("para") or block.get("paragraph") or {}
    if isinstance(para, dict) and para.get("page_break_before") is True:
        return True
    return block.get("page_break_before") is True
def paragraph_is_section_break_only(block: dict[str, Any]) -> bool:
    if str(block.get("type") or "paragraph") != "paragraph":
        return False
    if block_text(block):
        return False
    if not paragraph_has_slot(block, "section_break"):
        return False
    if paragraph_has_slot(block, "page_break") or paragraph_has_slot(block, "column_break"):
        return False
    for slot in block.get("runs") or []:
        if isinstance(slot, dict) and slot.get("type") in _VISIBLE_SLOT_TYPES:
            return False
    return True
def paragraph_is_page_break_only(block: dict[str, Any]) -> bool:
    if str(block.get("type") or "paragraph") != "paragraph":
        return False
    if block_has_visible_content(block):
        return False
    if paragraph_has_slot(block, "section_break") or paragraph_has_slot(block, "column_break"):
        return False
    if not paragraph_has_slot(block, "page_break"):
        return False
    return True
def gcp_in_ranges(pos: int, ranges: list[tuple[int, int]]) -> bool:
    return any(start <= pos < end for start, end in ranges)
def cover_gcp_ranges(
    sections: list[dict[str, Any]],
    section_plan: list[dict[str, Any]] | None,
) -> list[tuple[int, int]]:
    cover_idx: set[int] = set()
    for item in section_plan or []:
        if not isinstance(item, dict):
            continue
        if not is_cover_section_role(str(item.get("section_role") or "")):
            continue
        index = item.get("student_section_index")
        if isinstance(index, int):
            cover_idx.add(index)
    ranges: list[tuple[int, int]] = []
    for index, section in enumerate(sections):
        if index not in cover_idx:
            continue
        rng = section.get("range") or {}
        start, end = rng.get("start"), rng.get("end")
        if isinstance(start, int) and isinstance(end, int) and end > start:
            ranges.append((start, end))
    return ranges
def copy_region_para_idx_from_profile(student_profile: dict[str, Any] | None) -> set[int]:
    out: set[int] = set()
    if not isinstance(student_profile, dict):
        return out
    for block in student_profile.get("blocks") or []:
        if not isinstance(block, dict):
            continue
        para_idx = block.get("para_idx")
        if not isinstance(para_idx, int):
            continue
        if paragraph_is_copy_region(block):
            out.add(para_idx)
    out.update(copy_paste_para_indices(student_profile))
    return out
def paging_section_starts(sections: list[dict[str, Any]]) -> set[int]:
    starts: set[int] = set()
    for index, section in enumerate(sections):
        if index == 0:
            continue
        if str(section.get("start_type") or "") not in _PAGING_START_TYPES:
            continue
        start = (section.get("range") or {}).get("start")
        if isinstance(start, int):
            starts.add(start)
    return starts
def paging_section_first_begins(
    blocks: list[dict[str, Any]],
    sections: list[dict[str, Any]],
) -> set[int]:
    first_begin: dict[int, int] = {}
    for block in blocks:
        begin = block_range(block)["begin"]
        for index, section in enumerate(sections):
            rng = section.get("range") or {}
            start, end = rng.get("start"), rng.get("end")
            if not isinstance(start, int) or not isinstance(end, int):
                continue
            if start <= begin < end:
                first_begin.setdefault(index, begin)
                break
    starts: set[int] = set()
    for index, section in enumerate(sections):
        if index == 0:
            continue
        if str(section.get("start_type") or "") not in _PAGING_START_TYPES:
            continue
        begin = first_begin.get(index)
        if isinstance(begin, int):
            starts.add(begin)
    return starts
def section_index_of(begin: int, sections: list[dict[str, Any]]) -> int | None:
    for index, section in enumerate(sections):
        rng = section.get("range") or {}
        start, end = rng.get("start"), rng.get("end")
        if isinstance(start, int) and isinstance(end, int) and start <= begin < end:
            return index
    return None
def cover_section_indices(section_plan: list[dict[str, Any]] | None) -> set[int]:
    out: set[int] = set()
    for item in section_plan or []:
        if not isinstance(item, dict):
            continue
        if not is_cover_section_role(str(item.get("section_role") or "")):
            continue
        index = item.get("student_section_index")
        if isinstance(index, int):
            out.add(index)
    return out
def section_is_empty_paging(
    section: dict[str, Any],
    blocks: list[dict[str, Any]],
    *,
    section_index: int,
    section_count: int,
    cover_indices: set[int],
) -> bool:
    if section_index <= 0 or section_index in cover_indices:
        return False
    if section_index >= section_count - 1:
        return False
    if str(section.get("start_type") or "") not in _PAGING_START_TYPES:
        return False
    rng = section.get("range") or {}
    start, end = rng.get("start"), rng.get("end")
    if not isinstance(start, int) or not isinstance(end, int) or end <= start:
        return False
    for block in blocks:
        begin = block_range(block)["begin"]
        if start <= begin < end and block_has_visible_content(block):
            return False
    return True
def next_non_section_break_block(
    block: dict[str, Any],
    blocks: list[dict[str, Any]],
) -> dict[str, Any] | None:
    begin = block_range(block)["begin"]
    later = sorted(
        (item for item in blocks if block_range(item)["begin"] > begin),
        key=lambda item: block_range(item)["begin"],
    )
    for item in later:
        if paragraph_is_section_break_only(item):
            continue
        return item
    return None
def page_break_redundant_with_section(
    block: dict[str, Any],
    blocks: list[dict[str, Any]],
    sections: list[dict[str, Any]],
) -> bool:
    paging_first = paging_section_first_begins(blocks, sections)
    begin = block_range(block)["begin"]
    if begin in paging_first:
        return True
    nxt = next_non_section_break_block(block, blocks)
    return nxt is not None and block_range(nxt)["begin"] in paging_first
def decide_page_break_actions(
    blocks: list[dict[str, Any]],
    sections: list[dict[str, Any]],
    *,
    cover_ranges: list[tuple[int, int]] | None = None,
    cover_para_idx: set[int] | None = None,
    cover_indices: set[int] | None = None,
) -> list[dict[str, Any]]:
    cover_ranges = list(cover_ranges or [])
    cover_para_idx = set(cover_para_idx or [])
    cover_indices = set(cover_indices or [])
    empty_paging = {
        index
        for index, section in enumerate(sections)
        if section_is_empty_paging(
            section,
            blocks,
            section_index=index,
            section_count=len(sections),
            cover_indices=cover_indices,
        )
    }
    decisions: list[dict[str, Any]] = []
    for block in blocks:
        if not paragraph_is_page_break_only(block):
            continue
        rng = block_range(block)
        para_idx = block.get("para_idx")
        rec: dict[str, Any] = {
            "para_idx": para_idx,
            "begin": rng["begin"],
            "end": rng["end"],
            "id": block.get("id"),
        }
        if paragraph_has_slot(block, "section_break"):
            rec.update({"action": "keep", "reason": "has_section_break"})
            decisions.append(rec)
            continue
        if gcp_in_ranges(rng["begin"], cover_ranges) or (
            isinstance(para_idx, int) and para_idx in cover_para_idx
        ):
            rec.update({"action": "keep", "reason": "cover"})
            decisions.append(rec)
            continue
        sec_i = section_index_of(rng["begin"], sections)
        rec["section_index"] = sec_i
        if sec_i in empty_paging:
            rec.update({"action": "delete", "reason": "empty_paging_section"})
            decisions.append(rec)
            continue
        if page_break_redundant_with_section(block, blocks, sections):
            rec.update({"action": "delete", "reason": "redundant_with_section_start"})
            decisions.append(rec)
            continue
        rec.update({"action": "keep", "reason": "content_section"})
        decisions.append(rec)
    return decisions
def block_has_visible_content(block: dict[str, Any]) -> bool:
    if str(block.get("type") or "") == "table":
        return True
    if block_text(block):
        return True
    para = block.get("paragraph") or block.get("para") or {}
    if isinstance(para, dict):
        if para.get("contains_textbox") is True or para.get("contains_image") is True:
            return True
        if para.get("is_blank") is False:
            return True
    for slot in block.get("runs") or []:
        if isinstance(slot, dict) and slot.get("type") in _VISIBLE_SLOT_TYPES:
            return True
    return False
def paragraph_is_plain_empty(block: dict[str, Any]) -> bool:
    if str(block.get("type") or "") != "paragraph":
        return False
    if block_text(block):
        return False
    para = block.get("paragraph") or block.get("para") or {}
    if isinstance(para, dict) and para.get("is_blank") is False:
        return False
    if block.get("is_blank") is False:
        return False
    for slot in block.get("runs") or []:
        if not isinstance(slot, dict):
            return False
        if str(slot.get("type") or "") != "text":
            return False
        if str(slot.get("text") or slot.get("t") or "").strip():
            return False
    return True
def profile_paragraph_by_idx(profile: dict[str, Any], para_idx: int) -> dict[str, Any] | None:
    for block in profile.get("blocks") or []:
        if (
            isinstance(block, dict)
            and block.get("type") == "paragraph"
            and block.get("para_idx") == para_idx
        ):
            return block
    return None
def profile_paragraph_has_page_break(block: dict[str, Any]) -> bool:
    return block.get("has_page_break") is True or paragraph_has_slot(block, "page_break")
def next_nonblank_profile_role(profile: dict[str, Any], para_idx: int) -> str:
    later = sorted(
        (
            block
            for block in profile.get("blocks") or []
            if isinstance(block, dict)
            and block.get("type") == "paragraph"
            and isinstance(block.get("para_idx"), int)
            and block["para_idx"] > para_idx
        ),
        key=lambda block: int(block["para_idx"]),
    )
    for block in later:
        if not block_text(block):
            continue
        return str(block.get("role") or "")
    return ""
def template_section_for_student_para(layout: dict[str, Any], para_idx: int) -> str:
    for item in layout.get("desired_sections") or []:
        if not isinstance(item, dict):
            continue
        span = item.get("para_span") or {}
        start, end = span.get("start"), span.get("end")
        if isinstance(start, int) and isinstance(end, int) and start <= para_idx <= end:
            return str(item.get("template_section_id") or "")
    return ""
def load_hard_page_break_plan_spec(
    layout: dict[str, Any],
    *,
    student_profile: dict[str, Any],
) -> list[dict[str, Any]]:
    raw = layout.get("hard_page_breaks") or []
    if not isinstance(raw, list):
        raise RuntimeError("sections_layout.hard_page_breaks must be an array")
    plan: list[dict[str, Any]] = []
    student_indices: set[int] = set()
    for index, item in enumerate(raw):
        if not isinstance(item, dict):
            raise RuntimeError(f"hard_page_breaks[{index}] must be an object")
        student_para_idx = item.get("student_para_idx")
        role = str(item.get("role") or "").strip()
        if (
            isinstance(student_para_idx, bool)
            or not isinstance(student_para_idx, int)
            or student_para_idx < 0
        ):
            raise RuntimeError(f"hard_page_breaks[{index}].student_para_idx must be a non-negative integer")
        if not role:
            raise RuntimeError(f"hard_page_breaks[{index}].role must be non-empty")
        if student_para_idx in student_indices:
            raise RuntimeError(f"hard_page_breaks has duplicate student_para_idx {student_para_idx}")
        student_indices.add(student_para_idx)
        student_block = profile_paragraph_by_idx(student_profile, student_para_idx)
        if student_block is None:
            raise RuntimeError(
                f"hard_page_breaks[{index}].student_para_idx {student_para_idx} not in student profile"
            )
        if str(student_block.get("role") or "") != role:
            raise RuntimeError(
                f"hard_page_breaks[{index}].student_para_idx {student_para_idx} role "
                f"{student_block.get('role')!r} != {role!r}"
            )
        if paragraph_is_copy_region(student_block):
            raise RuntimeError(f"hard_page_breaks[{index}] targets copy 区")
        para_id = str(student_block.get("para_id") or "").strip()
        if not para_id:
            raise RuntimeError(f"hard_page_breaks[{index}].student_para_idx {student_para_idx} missing para_id")
        plan.append(
            {
                "student_para_idx": student_para_idx,
                "student_para_id": para_id,
                "role": role,
                "target_text": block_text(student_block),
            }
        )
    return sorted(plan, key=lambda item: int(item["student_para_idx"]), reverse=True)
def load_hard_page_break_plan(
    layout: dict[str, Any],
    *,
    template_profile: dict[str, Any],
    student_profile: dict[str, Any],
) -> list[dict[str, Any]]:
    raw = layout.get("hard_page_breaks") or []
    if not isinstance(raw, list):
        raise RuntimeError("sections_layout.hard_page_breaks must be an array")
    plan: list[dict[str, Any]] = []
    student_indices: set[int] = set()
    for index, item in enumerate(raw):
        if not isinstance(item, dict):
            raise RuntimeError(f"hard_page_breaks[{index}] must be an object")
        student_para_idx = item.get("student_para_idx")
        template_para_idx = item.get("template_para_idx")
        role = str(item.get("role") or "").strip()
        if (
            isinstance(student_para_idx, bool)
            or not isinstance(student_para_idx, int)
            or student_para_idx < 0
        ):
            raise RuntimeError(f"hard_page_breaks[{index}].student_para_idx must be a non-negative integer")
        if (
            isinstance(template_para_idx, bool)
            or not isinstance(template_para_idx, int)
            or template_para_idx < 0
        ):
            raise RuntimeError(f"hard_page_breaks[{index}].template_para_idx must be a non-negative integer")
        if not role:
            raise RuntimeError(f"hard_page_breaks[{index}].role must be non-empty")
        if student_para_idx in student_indices:
            raise RuntimeError(f"hard_page_breaks has duplicate student_para_idx {student_para_idx}")
        student_indices.add(student_para_idx)
        template_block = profile_paragraph_by_idx(template_profile, template_para_idx)
        if template_block is None or not profile_paragraph_has_page_break(template_block):
            raise RuntimeError(
                f"hard_page_breaks[{index}].template_para_idx {template_para_idx} "
                "is not a template page_break paragraph"
            )
        mapped_template_section = template_section_for_student_para(layout, student_para_idx)
        if mapped_template_section and template_block.get("section_id") != mapped_template_section:
            raise RuntimeError(
                f"hard_page_breaks[{index}] crosses template sections: "
                f"{template_block.get('section_id')!r} != {mapped_template_section!r}"
            )
        template_role = str(template_block.get("role") or "")
        if template_role != role and next_nonblank_profile_role(template_profile, template_para_idx) != role:
            raise RuntimeError(
                f"hard_page_breaks[{index}].role {role!r} does not match template page-break target"
            )
        student_block = profile_paragraph_by_idx(student_profile, student_para_idx)
        if student_block is None:
            raise RuntimeError(
                f"hard_page_breaks[{index}].student_para_idx {student_para_idx} not in student profile"
            )
        if str(student_block.get("role") or "") != role:
            raise RuntimeError(
                f"hard_page_breaks[{index}].student_para_idx {student_para_idx} role "
                f"{student_block.get('role')!r} != {role!r}"
            )
        if paragraph_is_copy_region(student_block):
            raise RuntimeError(
                f"hard_page_breaks[{index}] targets copy 区; copy already preserves its page breaks"
            )
        para_id = str(student_block.get("para_id") or "").strip()
        if not para_id:
            raise RuntimeError(f"hard_page_breaks[{index}].student_para_idx {student_para_idx} missing para_id")
        plan.append(
            {
                "student_para_idx": student_para_idx,
                "student_para_id": para_id,
                "template_para_idx": template_para_idx,
                "role": role,
                "target_text": block_text(student_block),
            }
        )
    return sorted(plan, key=lambda item: int(item["student_para_idx"]), reverse=True)
def live_paragraph_by_id(
    blocks: list[dict[str, Any]],
    para_id: str,
    target_text: str = "",
) -> dict[str, Any] | None:
    candidates = [
        block
        for block in blocks
        if block.get("type") == "paragraph"
        and str(block.get("id") or "") == para_id
    ]
    return pick_live_paragraph(candidates, target_text)
def target_starts_paging_section(
    target: dict[str, Any],
    blocks: list[dict[str, Any]],
    sections: list[dict[str, Any]],
) -> bool:
    target_begin = block_range(target)["begin"]
    section_index = section_index_of(target_begin, sections)
    if section_index is None:
        return False
    section = sections[section_index]
    if str(section.get("start_type") or "") not in _PAGING_START_TYPES:
        return False
    section_start = (section.get("range") or {}).get("start")
    if not isinstance(section_start, int):
        return False
    return not any(
        section_start <= block_range(block)["begin"] < target_begin and block_has_visible_content(block)
        for block in blocks
    )
def preceding_already_pages(target: dict[str, Any], blocks: list[dict[str, Any]]) -> bool:
    target_begin = block_range(target)["begin"]
    preceding = sorted(
        (block for block in blocks if block_range(block)["begin"] < target_begin),
        key=lambda block: block_range(block)["begin"],
        reverse=True,
    )
    for block in preceding:
        if paragraph_is_plain_empty(block):
            continue
        return (
            paragraph_is_page_break_only(block)
            or paragraph_has_slot(block, "page_break")
            or paragraph_page_break_before(block)
        )
    return False
def plain_empty_paragraphs_before(target: dict[str, Any], blocks: list[dict[str, Any]]) -> list[dict[str, Any]]:
    target_begin = block_range(target)["begin"]
    preceding = sorted(
        (block for block in blocks if block_range(block)["begin"] < target_begin),
        key=lambda block: block_range(block)["begin"],
        reverse=True,
    )
    out: list[dict[str, Any]] = []
    for block in preceding:
        if not paragraph_is_plain_empty(block):
            break
        out.append(block)
    return out
def load_page_start_intents(
    layout: dict[str, Any],
    *,
    student_profile: dict[str, Any],
) -> list[dict[str, Any]]:
    raw = layout.get("page_start_intents") or []
    if not isinstance(raw, list):
        raise RuntimeError("sections_layout.page_start_intents must be an array")
    if raw and not (layout.get("desired_sections") or []):
        raise RuntimeError(
            "page_start_intents 非空时 sections_layout.desired_sections 不能为空"
        )
    intents: list[dict[str, Any]] = []
    intent_ids: set[str] = set()
    student_indices: set[int] = set()
    for index, item in enumerate(raw):
        if not isinstance(item, dict):
            raise RuntimeError(f"page_start_intents[{index}] must be an object")
        intent_id = str(item.get("intent_id") or "").strip()
        student_para_idx = item.get("student_para_idx")
        role = str(item.get("role") or "").strip()
        if not intent_id:
            raise RuntimeError(f"page_start_intents[{index}].intent_id must be non-empty")
        if intent_id in intent_ids:
            raise RuntimeError(f"page_start_intents has duplicate intent_id {intent_id!r}")
        intent_ids.add(intent_id)
        if (
            isinstance(student_para_idx, bool)
            or not isinstance(student_para_idx, int)
            or student_para_idx < 0
        ):
            raise RuntimeError(
                f"page_start_intents[{index}].student_para_idx "
                "必须由 Stage 5 按新 student_brief 回填"
            )
        if student_para_idx in student_indices:
            raise RuntimeError(
                f"page_start_intents has duplicate student_para_idx {student_para_idx}"
            )
        student_indices.add(student_para_idx)
        if not role:
            raise RuntimeError(
                f"page_start_intents[{index}].role 必须由 Stage 5 回填"
            )
        student_block = profile_paragraph_by_idx(student_profile, student_para_idx)
        if student_block is None:
            raise RuntimeError(
                f"page_start_intents[{index}].student_para_idx "
                f"{student_para_idx} not in student profile"
            )
        if str(student_block.get("role") or "") != role:
            raise RuntimeError(
                f"page_start_intents[{index}] role {role!r} != "
                f"student role {student_block.get('role')!r}"
            )
        expected_text = "".join(str(item.get("target_text") or "").split())
        actual_text = "".join(block_text(student_block).split())
        if expected_text and actual_text != expected_text:
            raise RuntimeError(
                f"page_start_intents[{index}] target_text "
                f"{item.get('target_text')!r} != student text "
                f"{block_text(student_block)!r}"
            )
        para_id = str(student_block.get("para_id") or "").strip()
        if not para_id:
            raise RuntimeError(
                f"page_start_intents[{index}].student_para_idx "
                f"{student_para_idx} missing para_id"
            )
        intents.append(
            {
                **item,
                "intent_id": intent_id,
                "student_para_idx": student_para_idx,
                "student_para_id": para_id,
                "role": role,
            }
        )
    return intents
def validate_page_start_intents(
    *,
    student_file_id: str,
    layout: dict[str, Any],
    student_profile: dict[str, Any],
) -> dict[str, Any]:
    intents = load_page_start_intents(layout, student_profile=student_profile)
    if not intents:
        return {"ok": True, "intents": [], "resolved": []}
    hard_indices = {
        item.get("student_para_idx")
        for item in (layout.get("hard_page_breaks") or [])
        if isinstance(item, dict)
        and isinstance(item.get("student_para_idx"), int)
        and not isinstance(item.get("student_para_idx"), bool)
    }
    live = get_document_content(student_file_id, include_properties=True)
    blocks = body_blocks(live)
    sections = live_sections(live)
    resolved: list[dict[str, Any]] = []
    errors: list[dict[str, Any]] = []
    for item in intents:
        target = live_paragraph_by_id(
            blocks,
            str(item["student_para_id"]),
            str(item.get("target_text") or ""),
        )
        if target is None:
            errors.append({**item, "error": "target paragraph no longer exists"})
            continue
        target_begin = block_range(target)["begin"]
        document_start = not any(
            block_range(block)["begin"] < target_begin
            and block_has_visible_content(block)
            for block in blocks
        )
        by_section = target_starts_paging_section(target, blocks, sections)
        by_hard_break = item["student_para_idx"] in hard_indices
        resolution_count = int(document_start or by_section) + int(by_hard_break)
        result = {
            **item,
            "document_start": document_start,
            "paging_section": by_section,
            "hard_page_break": by_hard_break,
        }
        if resolution_count != 1:
            result["error"] = (
                "新页意图必须恰好由分页分节或 hard_page_breaks 满足一次"
            )
            errors.append(result)
            continue
        result["resolution"] = (
            "hard_page_break"
            if by_hard_break
            else ("document_start" if document_start else "paging_section")
        )
        resolved.append(result)
    if errors:
        raise RuntimeError(
            "page_start_intents 未正确消费: "
            + "; ".join(
                f"{item.get('intent_id')}[{item.get('student_para_idx')}]:"
                f"{item.get('error')}"
                for item in errors
            )
        )
    return {"ok": True, "intents": intents, "resolved": resolved}
def apply_planned_hard_page_breaks(
    *,
    student_file_id: str,
    layout: dict[str, Any],
    template_profile: dict[str, Any],
    student_profile: dict[str, Any],
    spec_text_mode: bool = False,
) -> dict[str, Any]:
    if spec_text_mode:
        plan = load_hard_page_break_plan_spec(layout, student_profile=student_profile)
    else:
        plan = load_hard_page_break_plan(
            layout,
            template_profile=template_profile,
            student_profile=student_profile,
        )
    applied: list[dict[str, Any]] = []
    errors: list[dict[str, Any]] = []
    for item in plan:
        live = get_document_content(student_file_id, include_properties=True)
        blocks = body_blocks(live)
        target = live_paragraph_by_id(
            blocks,
            str(item["student_para_id"]),
            str(item.get("target_text") or ""),
        )
        if target is None:
            errors.append({**item, "error": "target paragraph no longer exists"})
            continue
        blank_before = plain_empty_paragraphs_before(target, blocks)
        already_paged = (
            paragraph_page_break_before(target)
            or paragraph_has_slot(target, "page_break")
            or target_starts_paging_section(target, blocks, live_sections(live))
            or preceding_already_pages(target, blocks)
        )
        result: dict[str, Any] = {**item, "deleted_blank_paragraphs": []}
        if already_paged:
            result["action"] = "keep_existing_page_boundary"
        else:
            try:
                result["response"] = mcp(
                    "doc_modify_paragraph",
                    {
                        "file_id": student_file_id,
                        "paragraph_id": item["student_para_id"],
                        "page_break_before": True,
                    },
                )
                result["action"] = "set_page_break_before"
            except Exception as exc:
                errors.append({**item, "error": str(exc)})
                continue
        for blank in blank_before:
            try:
                idx = block_range(blank)["begin"]
                mcp("doc_delete_paragraph", {"file_id": student_file_id, "idx": idx})
                result["deleted_blank_paragraphs"].append(
                    {"para_idx": blank.get("para_idx"), "idx": idx}
                )
            except Exception as exc:
                errors.append({**item, "error": f"delete blank paragraph: {exc}"})
                break
        applied.append(result)
    return {"ok": not errors, "plan": plan, "applied": applied, "errors": errors}
def collect_empty_page_alarms(
    doc: dict[str, Any],
    *,
    cover_ranges: list[tuple[int, int]] | None = None,
) -> list[dict[str, Any]]:
    cover_ranges = list(cover_ranges or [])
    sections = live_sections(doc)
    breaks = collect_page_breaks_wrapped(doc)
    blocks = body_blocks(doc)
    if not breaks:
        return []
    bounds = list(breaks)
    if bounds[0] != 0:
        bounds = [0, *bounds]
    last_end = 0
    for block in blocks:
        last_end = max(last_end, block_range(block)["end"])
    doc_end = last_end
    odd_even_starts: list[int] = []
    for index, section in enumerate(sections):
        if index == 0:
            continue
        if str(section.get("start_type") or "") not in {"odd_page", "even_page"}:
            continue
        start = (section.get("range") or {}).get("start")
        if isinstance(start, int):
            odd_even_starts.append(start)
    alarms: list[dict[str, Any]] = []
    for page_index, start in enumerate(bounds):
        end = bounds[page_index + 1] if page_index + 1 < len(bounds) else doc_end
        if end <= start:
            continue
        members = [block for block in blocks if start <= block_range(block)["begin"] < end]
        if any(block_has_visible_content(block) for block in members):
            continue
        if gcp_in_ranges(start, cover_ranges):
            continue
        likely_intentional = any(start < pos <= end for pos in odd_even_starts)
        alarms.append(
            {
                "page_index": page_index,
                "gcp_start": start,
                "gcp_end": end,
                "likely_intentional": likely_intentional,
                "reason": "no_visible_text",
            }
        )
    return alarms
def collapse_empty_paging_sections(
    student_file_id: str,
    *,
    section_plan: list[dict[str, Any]] | None,
    errors: list[dict[str, Any]] | None = None,
) -> list[dict[str, Any]]:
    collapsed: list[dict[str, Any]] = []
    cover_indices = cover_section_indices(section_plan)
    while True:
        live = get_document_content(student_file_id, include_properties=True)
        sections = live_sections(live)
        blocks = body_blocks(live)
        target: tuple[int, int] | None = None
        for index in range(len(sections) - 2, 0, -1):
            if not section_is_empty_paging(
                sections[index],
                blocks,
                section_index=index,
                section_count=len(sections),
                cover_indices=cover_indices,
            ):
                continue
            start = (sections[index].get("range") or {}).get("start")
            if isinstance(start, int):
                target = (index, start)
                break
        if target is None:
            return collapsed
        index, idx = target
        discarded_section_index = index - 1
        before = len(sections)
        print(
            f"[page-break] collapse empty section {index} by deleting "
            f"section_index={discarded_section_index} terminator",
            flush=True,
        )
        resp = mcp(
            "doc_delete_section_break",
            {
                "file_id": student_file_id,
                "section_index": discarded_section_index,
            },
        )
        after_live = get_document_content(
            student_file_id, include_properties=True
        )
        after = len(live_sections(after_live))
        collapsed.append(
            {
                "section_index": index,
                "discarded_section_index": discarded_section_index,
                "old_start": idx,
                "count_before": before,
                "count_after": after,
                "response": resp,
            }
        )
        if after >= before:
            failure = {
                "section_index": index,
                "discarded_section_index": discarded_section_index,
                "old_start": idx,
                "count_before": before,
                "count_after": after,
                "error": "doc_delete_section_break did not reduce section_count",
            }
            if errors is not None:
                errors.append(failure)
            print(
                f"  error: section_count {before}->{after} after deleting "
                f"section_index={discarded_section_index}, stop",
                flush=True,
            )
            return collapsed
        cover_indices = {
            section_index - 1 if section_index > index else section_index
            for section_index in cover_indices
        }
def apply_page_break_cleanup(
    *,
    student_file_id: str,
    section_plan: list[dict[str, Any]] | None = None,
    student_profile: dict[str, Any] | None = None,
    cover_applied: bool = False,
    artifact_dir: str | Path | None = None,
) -> dict[str, Any]:
    live = get_document_content(student_file_id, include_properties=True)
    sections = live_sections(live)
    blocks = body_blocks(live)
    cover_ranges = cover_gcp_ranges(sections, section_plan)
    cover_para_idx = (
        set() if cover_applied else copy_region_para_idx_from_profile(student_profile)
    )
    cover_indices = cover_section_indices(section_plan)
    decisions = decide_page_break_actions(
        blocks,
        sections,
        cover_ranges=cover_ranges,
        cover_para_idx=cover_para_idx,
        cover_indices=cover_indices,
    )
    to_delete = [item for item in decisions if item.get("action") == "delete"]
    print(
        f"[page-break] candidates={len(decisions)} delete={len(to_delete)} "
        f"keep={len(decisions) - len(to_delete)}",
        flush=True,
    )
    deleted: list[dict[str, Any]] = []
    errors: list[dict[str, Any]] = []
    for item in reversed(to_delete):
        idx = item.get("begin")
        if not isinstance(idx, int):
            errors.append({"item": item, "error": "missing begin"})
            continue
        print(
            f"[page-break] delete idx={idx} para_idx={item.get('para_idx')} "
            f"reason={item.get('reason')}",
            flush=True,
        )
        try:
            resp = mcp("doc_delete_paragraph", {"file_id": student_file_id, "idx": idx})
        except Exception as exc:
            errors.append({"idx": idx, "error": str(exc)})
            print(f"  error idx={idx} {exc}", flush=True)
            continue
        deleted.append(
            {
                "idx": idx,
                "para_idx": item.get("para_idx"),
                "reason": item.get("reason"),
                "response": resp,
            }
        )
    collapsed: list[dict[str, Any]] = []
    try:
        collapsed = collapse_empty_paging_sections(
            student_file_id,
            section_plan=section_plan,
            errors=errors,
        )
    except Exception as exc:
        errors.append({"error": f"collapse: {exc}"})
        print(f"[page-break] collapse error {exc}", flush=True)
    after = get_document_content(student_file_id, include_properties=True)
    after_cover_ranges = cover_gcp_ranges(live_sections(after), section_plan)
    empty_pages = collect_empty_page_alarms(after, cover_ranges=after_cover_ranges)
    for alarm in empty_pages:
        tag = "likely_intentional" if alarm.get("likely_intentional") else "blank"
        print(
            f"[page-break] alarm {tag} page={alarm.get('page_index')} "
            f"gcp=[{alarm.get('gcp_start')},{alarm.get('gcp_end')})",
            flush=True,
        )
    report = {
        "ok": not errors,
        "decisions": decisions,
        "deleted": deleted,
        "collapsed_sections": collapsed,
        "errors": errors,
        "empty_page_alarms": empty_pages,
        "cover_ranges": [{"start": start, "end": end} for start, end in cover_ranges],
        "cover_para_idx": sorted(cover_para_idx),
        "cover_applied": bool(cover_applied),
        "section_count_after": len(live_sections(after)),
    }
    return report
