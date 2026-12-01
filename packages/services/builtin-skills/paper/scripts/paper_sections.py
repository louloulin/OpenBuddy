#!/usr/bin/env python3
# Copyright (c) 2026, Tencent Inc.
"""按 sections_layout.json 把学生稿切成与模板对应的 OOXML 节。

行为：库，无独立 CLI，由 ``run_roles.py`` 在 named style 之后、封面之前调用。
必须在套 named style 之后、封面/页眉之前。
两种模式都读取 Stage 4 生成的 ``student_roles.copy_regions``，再按模型写入
``sections_layout.copy_section_actions`` 的 preserve/rebuild 决策处理分节。
显式 preserve 必须完整映射到 live ``desired_sections``，否则报错；rebuild
走「整篇 flatten 再 ``modify_section``」。
旧的模板套版产物没有 ``copy_regions`` 时，仍兼容
``student_roles.copy_paste_para_idx`` 对文首 copy 节的保留逻辑。
flatten 会删掉仅含分节符的空段，后续 live ``para_idx`` 前移，插入点必须按
snapshot 段 ``id`` 重绑，不能用 layout 里的旧 ``para_idx``。
贴封面后若节数变多，``remap_section_plan_after_cover`` 按有无可见内容
重写 ``student_section_index``，不把封面指到封面后那节空节上。
不会在插分节前删空分页段；没有正文的另起页空节由
``paper_breaks.apply_page_break_cleanup`` 在目录之前清（有正文的节不动）。
``save_file`` 由 ``run_roles.py`` 调用。

主要入口：
  apply_spec_text_sections(...) -> dict
  apply_non_cover_sections(...) -> dict
  assert_sections_applied(file_id, layout) -> None
  layout_has_desired(layout) -> bool
  section_plan_after_cover(...) -> list
"""
from __future__ import annotations
import json
import os
import sys
from pathlib import Path
from typing import Any, Dict, List, Tuple
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from editor_open import mcp
from doc_snapshot import get_document_content
from paper_pipeline import WARN, PaperContract, as_dict, as_list
COPY_FIELDS = (
    "orientation",
    "page_width",
    "page_height",
    "top_margin",
    "bottom_margin",
    "left_margin",
    "right_margin",
    "header_distance",
    "footer_distance",
    "gutter",
    "start_type",
    "different_first_page_header_footer",
    "doc_grid_type",
    "doc_grid_line_pitch",
    "doc_grid_char_space",
)
def load_json(path: Path) -> dict[str, Any]:
    with path.open(encoding="utf-8") as handle:
        payload = json.load(handle)
    if not isinstance(payload, dict):
        raise RuntimeError(f"{path} must contain a JSON object")
    return payload
def layout_has_desired(layout: dict[str, Any] | None) -> bool:
    if not isinstance(layout, dict):
        return False
    desired = layout.get("desired_sections") or []
    return isinstance(desired, list) and bool(desired)
def template_sections_by_id(template_profile: dict[str, Any]) -> dict[str, dict[str, Any]]:
    out: dict[str, dict[str, Any]] = {}
    for section in template_profile.get("sections") or []:
        if not isinstance(section, dict):
            continue
        section_id = str(section.get("section_id") or "").strip()
        if section_id:
            out[section_id] = section
    return out
def content_blocks(content_doc: dict[str, Any]) -> list[dict[str, Any]]:
    blocks = (content_doc.get("content") or {}).get("blocks") or content_doc.get("blocks") or []
    return [block for block in blocks if isinstance(block, dict)]
_FIELD_END_PREFIX_MAX = 2
def paragraph_insert_begin(block: dict[str, Any], para_begin: int) -> int:
    for run in block.get("runs") or []:
        if run.get("type") != "text":
            continue
        text = run.get("t") or run.get("text") or ""
        if not str(text):
            continue
        rel = (run.get("range") or {}).get("start")
        if isinstance(rel, int) and 0 < rel <= _FIELD_END_PREFIX_MAX:
            return para_begin + rel
        return para_begin
    return para_begin
def paragraph_id(block: dict[str, Any]) -> str:
    for key in ("id", "para_id", "paragraph_id"):
        value = block.get(key)
        if value is not None and str(value).strip():
            return str(value).strip()
    return ""
def paragraph_range_by_idx(content_doc: dict[str, Any]) -> dict[int, dict[str, Any]]:
    mapping: dict[int, dict[str, Any]] = {}
    for block in content_blocks(content_doc):
        if block.get("type") != "paragraph":
            continue
        para_idx = block.get("para_idx")
        if not isinstance(para_idx, int):
            continue
        rng = block.get("range") or {}
        start = rng.get("start", block.get("idx", block.get("para_begin")))
        end = rng.get("end")
        if not isinstance(start, int):
            continue
        if not isinstance(end, int) or end < start:
            end = start + 1
        entry: dict[str, Any] = {
            "begin": start,
            "end": end,
            "insert_begin": paragraph_insert_begin(block, start),
        }
        pid = paragraph_id(block)
        if pid:
            entry["para_id"] = pid
        mapping[para_idx] = entry
    return mapping
def block_range_by_idx(content_doc: dict[str, Any]) -> dict[int, dict[str, Any]]:
    mapping = paragraph_range_by_idx(content_doc)
    for block in content_blocks(content_doc):
        if block.get("type") != "table":
            continue
        para_idx = block.get("para_idx")
        if not isinstance(para_idx, int) or isinstance(para_idx, bool):
            continue
        rng = block.get("range") or {}
        start = rng.get("start", block.get("idx"))
        end = rng.get("end", block.get("end_idx"))
        if not isinstance(start, int):
            continue
        if not isinstance(end, int) or end <= start:
            end = start + 1
        entry: dict[str, Any] = {"begin": start, "end": end, "insert_begin": start}
        table_id = str(block.get("id") or "").strip()
        if table_id:
            entry["para_id"] = table_id
        mapping[para_idx] = entry
    return mapping
def live_range_by_para_id(content_doc: dict[str, Any]) -> dict[str, dict[str, Any]]:
    out: dict[str, dict[str, Any]] = {}
    for para_idx, rng in block_range_by_idx(content_doc).items():
        pid = str(rng.get("para_id") or "").strip()
        if not pid:
            continue
        entry = dict(rng)
        entry["para_idx"] = para_idx
        out[pid] = entry
    return out
def plan_start_para_id(rng: dict[str, Any] | None) -> str:
    if not isinstance(rng, dict):
        return ""
    value = rng.get("para_id")
    return str(value).strip() if value is not None and str(value).strip() else ""
def desired_section_plan_spec(
    layout: dict[str, Any],
    range_by_idx: dict[int, dict[str, Any]],
) -> list[dict[str, Any]]:
    desired = layout.get("desired_sections") or []
    if not isinstance(desired, list) or not desired:
        raise RuntimeError("sections_layout.json 没有 desired_sections")
    plan: list[dict[str, Any]] = []
    prev_end: int | None = None
    for index, item in enumerate(desired):
        if not isinstance(item, dict):
            raise RuntimeError(f"desired_sections[{index}] is not an object")
        if item.get("section_role") == "unmatched":
            raise RuntimeError(f"desired_sections[{index}] must not use unmatched")
        span = item.get("para_span") or {}
        start = span.get("start")
        end = span.get("end")
        if not isinstance(start, int) or not isinstance(end, int) or start > end:
            raise RuntimeError(f"desired_sections[{index}] has invalid para_span")
        if prev_end is not None and start <= prev_end:
            raise RuntimeError(f"desired_sections[{index}] overlaps previous para_span")
        rng = range_by_idx.get(start)
        if rng is None:
            raise RuntimeError(f"desired_sections[{index}] para_idx {start} not in student snapshot")
        section_role = str(item.get("section_role") or "").strip()
        if not section_role:
            raise RuntimeError(f"desired_sections[{index}] missing section_role")
        raw_props = item.get("section_props") or {}
        section_props = copyable_section_props(raw_props) if isinstance(raw_props, dict) else {}
        start_type = str(item.get("start_type") or ("continuous" if index == 0 else "new_page"))
        plan.append(
            {
                "student_section_index": index,
                "section_role": section_role,
                "para_span": {"start": start, "end": end},
                "insert_idx": int(rng["begin"]),
                "start_para_id": plan_start_para_id(rng),
                "start_type": start_type,
                "section_props": section_props,
            }
        )
        prev_end = end
    return plan
def copy_section_action_map(
    layout: dict[str, Any],
    copy_regions: list[dict[str, Any]] | None,
) -> tuple[dict[str, str], set[str]]:
    regions = [item for item in (copy_regions or []) if isinstance(item, dict)]
    by_id = {
        str(region.get("copy_id") or ""): region
        for region in regions
        if str(region.get("copy_id") or "").strip()
    }
    raw_actions = layout.get("copy_section_actions") or []
    if not isinstance(raw_actions, list):
        raise RuntimeError("sections_layout.copy_section_actions must be an array")
    actions: dict[str, str] = {}
    explicit: set[str] = set()
    for index, item in enumerate(raw_actions):
        if not isinstance(item, dict):
            raise RuntimeError(f"copy_section_actions[{index}] must be an object")
        copy_id = str(item.get("copy_id") or "").strip()
        action = str(item.get("action") or "").strip()
        if not copy_id or copy_id not in by_id:
            raise RuntimeError(
                f"copy_section_actions[{index}].copy_id {copy_id!r} "
                "not found in student_roles.copy_regions"
            )
        if copy_id in explicit:
            raise RuntimeError(f"copy_section_actions duplicate copy_id={copy_id!r}")
        if action not in {"preserve", "rebuild"}:
            raise RuntimeError(
                f"copy_section_actions[{index}].action must be preserve/rebuild"
            )
        relation = str(by_id[copy_id].get("section_relation") or "")
        if action == "preserve" and relation == "within_section":
            raise RuntimeError(
                f"copy_id={copy_id!r} is within_section and cannot preserve section properties"
            )
        actions[copy_id] = action
        explicit.add(copy_id)
    for copy_id, region in by_id.items():
        relation = str(region.get("section_relation") or "")
        if relation in {"cross_boundary", "full_sections"}:
            if copy_id not in explicit:
                raise RuntimeError(
                    f"copy_id={copy_id!r} section_relation={relation} requires "
                    "sections_layout.copy_section_actions preserve/rebuild"
                )
            continue
        if relation == "within_section":
            actions.setdefault(copy_id, "rebuild")
            continue
        actions.setdefault(
            copy_id,
            "preserve" if region.get("kind") == "section" else "rebuild",
        )
    return actions, explicit
def copy_section_plan_matches(
    plan: list[dict[str, Any]],
    live_sections: list[dict[str, Any]],
    range_by_idx: dict[int, dict[str, Any]],
    preserve_regions: list[dict[str, Any]],
) -> dict[str, set[int]]:
    if not preserve_regions or len(live_sections) != len(plan):
        return {}
    plan_indices: list[set[int]] = []
    for item, live_section in zip(plan, live_sections):
        span = item["para_span"]
        present = {
            para_idx
            for para_idx in range(span["start"], span["end"] + 1)
            if para_idx in range_by_idx
        }
        plan_indices.append(present)
        start_rng = range_by_idx.get(span["start"]) or {}
        end_rng = range_by_idx.get(span["end"]) or {}
        section_rng = live_section.get("range") or {}
        para_begin = start_rng.get("begin", start_rng.get("start"))
        para_end = end_rng.get("end")
        section_begin = section_rng.get("start", section_rng.get("begin"))
        section_end = section_rng.get("end")
        if not all(
            isinstance(value, int)
            for value in (para_begin, para_end, section_begin, section_end)
        ):
            return {}
        if para_begin < section_begin or para_end > section_end:
            return {}
        live_para_indices = []
        for para_idx, rng in range_by_idx.items():
            begin = rng.get("begin", rng.get("start"))
            end = rng.get("end")
            if not isinstance(begin, int) or not isinstance(end, int):
                continue
            if begin >= section_begin and end <= section_end:
                live_para_indices.append(para_idx)
        if (
            not live_para_indices
            or min(live_para_indices) != span["start"]
            or max(live_para_indices) != span["end"]
        ):
            return {}
    matches: dict[str, set[int]] = {}
    for region in preserve_regions:
        copy_id = str(region.get("copy_id") or "")
        copied = {
            int(value)
            for value in (region.get("para_idx") or [])
            if isinstance(value, int) and not isinstance(value, bool)
        }
        hit = {
            index
            for index, present in enumerate(plan_indices)
            if present and present.issubset(copied)
        }
        covered = set().union(*(plan_indices[index] for index in hit)) if hit else set()
        live_copied = {para_idx for para_idx in copied if para_idx in range_by_idx}
        if hit and live_copied.issubset(covered):
            matches[copy_id] = hit
    return matches
def preserved_copy_plan_indices(
    *,
    layout: dict[str, Any],
    plan: list[dict[str, Any]],
    live_sections: list[dict[str, Any]],
    range_by_idx: dict[int, dict[str, Any]],
    copy_regions: list[dict[str, Any]] | None,
) -> set[int]:
    regions = [item for item in (copy_regions or []) if isinstance(item, dict)]
    actions, explicit = copy_section_action_map(layout, regions)
    preserve_regions = [
        region
        for region in regions
        if actions.get(str(region.get("copy_id") or "")) == "preserve"
    ]
    matches = copy_section_plan_matches(
        plan,
        live_sections,
        range_by_idx,
        preserve_regions,
    )
    requested = {
        str(region.get("copy_id") or "")
        for region in preserve_regions
        if str(region.get("copy_id") or "").strip()
    }
    missing_explicit = (requested & explicit) - set(matches)
    if missing_explicit:
        raise RuntimeError(
            "copy section preserve does not align with live desired_sections: "
            + ", ".join(sorted(missing_explicit))
        )
    return set().union(*matches.values()) if matches else set()
def copy_region_gcp_spans(
    range_by_idx: dict[int, dict[str, Any]],
    regions: list[dict[str, Any]],
) -> list[dict[str, Any]]:
    spans: list[dict[str, Any]] = []
    for region in regions:
        starts: list[int] = []
        ends: list[int] = []
        for para_idx in region.get("para_idx") or []:
            if not isinstance(para_idx, int) or isinstance(para_idx, bool):
                continue
            rng = range_by_idx.get(para_idx) or {}
            begin = rng.get("begin", rng.get("start"))
            end = rng.get("end")
            if isinstance(begin, int) and isinstance(end, int):
                starts.append(begin)
                ends.append(end)
        if starts:
            spans.append(
                {
                    "copy_id": str(region.get("copy_id") or ""),
                    "begin": min(starts),
                    "end": max(ends),
                }
            )
    return spans
def boundary_copy_ids(
    section_range: dict[str, Any],
    spans: list[dict[str, Any]],
) -> set[str]:
    start = section_range.get("start", section_range.get("begin"))
    end = section_range.get("end")
    if not isinstance(start, int) or not isinstance(end, int):
        return set()
    out: set[str] = set()
    for span in spans:
        begin = span.get("begin")
        stop = span.get("end")
        if not isinstance(begin, int) or not isinstance(stop, int):
            continue
        if begin < end and (end <= stop or start < stop):
            copy_id = str(span.get("copy_id") or "")
            if copy_id:
                out.add(copy_id)
    return out
def modern_copy_boundary_plan(
    *,
    layout: dict[str, Any],
    plan: list[dict[str, Any]],
    live_sections: list[dict[str, Any]],
    range_by_idx: dict[int, dict[str, Any]],
    copy_regions: list[dict[str, Any]] | None,
) -> dict[str, Any]:
    regions = [item for item in (copy_regions or []) if isinstance(item, dict)]
    actions, explicit = copy_section_action_map(layout, regions)
    preserve_regions = [
        region
        for region in regions
        if actions.get(str(region.get("copy_id") or "")) == "preserve"
    ]
    spans = copy_region_gcp_spans(range_by_idx, preserve_regions)
    preserved_start_indices: set[int] = set()
    preserved_section_indices: set[int] = set()
    keep_break_ends: set[int] = set()
    matched_copy_ids: set[str] = set()
    for live_index, live_section in enumerate(live_sections[:-1]):
        section_range = live_section.get("range") or {}
        copy_ids = boundary_copy_ids(section_range, spans)
        if not copy_ids:
            continue
        next_range = (live_sections[live_index + 1].get("range") or {})
        next_start = next_range.get("start", next_range.get("begin"))
        next_end = next_range.get("end")
        if not isinstance(next_start, int) or not isinstance(next_end, int):
            continue
        candidates = [
            index
            for index, item in enumerate(plan)
            if index > 0
            and index not in preserved_start_indices
            and isinstance(item.get("insert_idx"), int)
            and int(item["insert_idx"]) == next_start
        ]
        if not candidates:
            candidates = [
                index
                for index, item in enumerate(plan)
                if index > 0
                and index not in preserved_start_indices
                and isinstance(item.get("insert_idx"), int)
                and next_start <= int(item["insert_idx"]) < next_end
            ]
        if not candidates:
            continue
        start_index = min(candidates)
        end = section_range.get("end")
        if not isinstance(end, int):
            continue
        preserved_start_indices.add(start_index)
        preserved_section_indices.add(start_index - 1)
        keep_break_ends.add(end)
        matched_copy_ids.update(copy_ids)
    requested = {
        str(region.get("copy_id") or "")
        for region in preserve_regions
        if str(region.get("copy_id") or "").strip()
    }
    missing_explicit = (requested & explicit) - matched_copy_ids
    if missing_explicit:
        raise RuntimeError(
            "copy section preserve has no live break aligned to desired_sections: "
            + ", ".join(sorted(missing_explicit))
        )
    return {
        "preserved_start_indices": preserved_start_indices,
        "preserved_section_indices": preserved_section_indices,
        "keep_break_ends": keep_break_ends,
        "matched_copy_ids": matched_copy_ids,
    }
def apply_spec_text_sections(
    *,
    student_file_id: str,
    layout: dict[str, Any],
    range_by_idx: dict[int, dict[str, Any]],
    copy_regions: list[dict[str, Any]] | None = None,
    default_page_style: dict[str, Any] | None = None,
) -> dict[str, Any]:
    plan = desired_section_plan_spec(layout, range_by_idx)
    live = list_sections(student_file_id)
    has_modern_copy_policy = any(
        isinstance(region, dict)
        and region.get("section_relation")
        in {"within_section", "cross_boundary", "full_sections"}
        for region in (copy_regions or [])
    )
    boundary_plan: dict[str, Any] = {}
    if has_modern_copy_policy:
        refresh_plan_insert_idx(student_file_id, plan)
        boundary_plan = modern_copy_boundary_plan(
            layout=layout,
            plan=plan,
            live_sections=live,
            range_by_idx=range_by_idx,
            copy_regions=copy_regions,
        )
        preserved_indices = set(boundary_plan["preserved_section_indices"])
    else:
        preserved_indices = preserved_copy_plan_indices(
            layout=layout,
            plan=plan,
            live_sections=live,
            range_by_idx=range_by_idx,
            copy_regions=copy_regions,
        )
    reuse_live_sections = bool(preserved_indices)
    print(
        f"[section] spec-text student section_count before={len(live)} desired={len(plan)} "
        f"copy_sections={sorted(preserved_indices)} reuse_live={reuse_live_sections}",
        flush=True,
    )
    flattened: list[dict[str, Any]] = []
    inserted: list[dict[str, Any]] = []
    if has_modern_copy_policy:
        flattened = flatten_extra_sections(
            student_file_id,
            keep_break_ends=set(boundary_plan["keep_break_ends"]),
        )
        refresh_plan_insert_idx(student_file_id, plan)
        boundary_plan = modern_copy_boundary_plan(
            layout=layout,
            plan=plan,
            live_sections=list_sections(student_file_id),
            range_by_idx=range_by_idx,
            copy_regions=copy_regions,
        )
        preserved_indices = set(boundary_plan["preserved_section_indices"])
        inserted = insert_desired_breaks(
            student_file_id,
            plan,
            skip_start_indices=set(boundary_plan["preserved_start_indices"]),
        )
    elif not reuse_live_sections and len(live) > 1:
        flattened = flatten_extra_sections(student_file_id)
        live = list_sections(student_file_id)
        print(f"[section] flattened extra breaks n={len(flattened)} now={len(live)}", flush=True)
        if len(live) != 1:
            raise RuntimeError(
                f"flatten extra sections left {len(live)} sections; expected 1"
            )
    if not has_modern_copy_policy and not reuse_live_sections:
        refresh_plan_insert_idx(student_file_id, plan)
        inserted = insert_desired_breaks(student_file_id, plan)
    live_after = list_sections(student_file_id)
    if len(live_after) != len(plan):
        raise RuntimeError(f"student section_count {len(live_after)} != desired_sections {len(plan)}")
    applied: list[dict[str, Any]] = []
    for item, live_section in zip(plan, live_after):
        index = int(item["student_section_index"])
        if index in preserved_indices:
            print(
                f"[section] keep spec-text copy-paste student sec {index} "
                f"role={item.get('section_role')!r}",
                flush=True,
            )
            applied.append(
                {
                    "skipped": True,
                    "reason": "copy-paste section kept",
                    "student_section_index": index,
                    "section_role": item["section_role"],
                }
            )
            continue
        props = copyable_section_props(default_page_style or {})
        props.update(item.get("section_props") or {})
        if not props:
            print(
                f"[section] spec-text skip modify student sec {item['student_section_index']} "
                f"(no section_props)",
                flush=True,
            )
            applied.append(
                {
                    "skipped": True,
                    "reason": "no section_props",
                    "student_section_index": item["student_section_index"],
                    "section_role": item["section_role"],
                }
            )
            continue
        mcp(
            "doc_modify_section",
            {"file_id": student_file_id, "section_index": item["student_section_index"], **props},
        )
        applied.append(
            {
                "skipped": False,
                "student_section_index": item["student_section_index"],
                "section_role": item["section_role"],
                "live_range": live_section.get("range"),
                "props": props,
            }
        )
        print(
            f"[section] spec-text set student sec {item['student_section_index']} "
            f"role={item['section_role']!r}",
            flush=True,
        )
    return {
        "ok": True,
        "desired": plan,
        "flattened_breaks": flattened,
        "inserted_breaks": inserted,
        "applied": applied,
        "kept_copy_sections": len(preserved_indices),
        "reused_live_sections": reuse_live_sections,
    }
def desired_section_plan(
    layout: dict[str, Any],
    template_profile: dict[str, Any],
    range_by_idx: dict[int, dict[str, Any]],
) -> list[dict[str, Any]]:
    by_id = template_sections_by_id(template_profile)
    desired = layout.get("desired_sections") or []
    if not isinstance(desired, list) or not desired:
        raise RuntimeError("sections_layout.json 没有 desired_sections")
    plan: list[dict[str, Any]] = []
    prev_end: int | None = None
    for index, item in enumerate(desired):
        if not isinstance(item, dict):
            raise RuntimeError(f"desired_sections[{index}] is not an object")
        if item.get("section_role") == "unmatched":
            raise RuntimeError(f"desired_sections[{index}] must not use unmatched")
        span = item.get("para_span") or {}
        start = span.get("start")
        end = span.get("end")
        if not isinstance(start, int) or not isinstance(end, int) or start > end:
            raise RuntimeError(f"desired_sections[{index}] has invalid para_span")
        if prev_end is not None and start <= prev_end:
            raise RuntimeError(f"desired_sections[{index}] overlaps previous para_span")
        rng = range_by_idx.get(start)
        if rng is None:
            raise RuntimeError(f"desired_sections[{index}] para_idx {start} not in student snapshot")
        template_section_id = str(item.get("template_section_id") or "").strip()
        template_section = by_id.get(template_section_id)
        if template_section is None:
            raise RuntimeError(f"desired_sections[{index}] unknown template_section_id {template_section_id!r}")
        expected_role = template_section.get("section_role")
        actual_role = item.get("section_role")
        if actual_role != expected_role:
            raise RuntimeError(
                f"desired_sections[{index}] section_role {actual_role!r} != "
                f"{template_section_id}.section_role {expected_role!r}"
            )
        template_index = template_section.get("order")
        if not isinstance(template_index, int):
            raise RuntimeError(f"{template_section_id} missing integer order")
        plan.append(
            {
                "student_section_index": index,
                "section_role": actual_role,
                "template_section_id": template_section_id,
                "template_section_index": template_index,
                "para_span": {"start": start, "end": end},
                "insert_idx": int(rng["begin"]),
                "start_para_id": plan_start_para_id(rng),
                "start_type": str(template_section.get("start_type") or "new_page"),
            }
        )
        prev_end = end
    return plan
def list_sections(file_id: str) -> list[dict[str, Any]]:
    first = mcp("doc_get_section_property", {"file_id": file_id, "section_index": 0})
    count = int(first.get("section_count") or 1)
    sections = [first]
    for index in range(1, count):
        sections.append(mcp("doc_get_section_property", {"file_id": file_id, "section_index": index}))
    return sections
def copy_paste_gcp_end(
    range_by_idx: dict[int, dict[str, Any]],
    copy_paste_para_idx: list[int] | None,
) -> int | None:
    if not copy_paste_para_idx:
        return None
    ends: list[int] = []
    for para_idx in copy_paste_para_idx:
        rng = range_by_idx.get(para_idx)
        if not isinstance(rng, dict):
            continue
        end = rng.get("end")
        if isinstance(end, int):
            ends.append(end)
    return max(ends) if ends else None
def leading_copy_section_count(
    plan: list[dict[str, Any]],
    copy_paste_para_idx: list[int] | None,
) -> int:
    if not copy_paste_para_idx:
        return 0
    lo = min(copy_paste_para_idx)
    hi = max(copy_paste_para_idx)
    count = 0
    for item in plan:
        span = item.get("para_span") or {}
        start, end = span.get("start"), span.get("end")
        if not isinstance(start, int) or not isinstance(end, int):
            break
        if start >= lo and end <= hi:
            count += 1
            continue
        break
    return count
def section_break_belongs_to_copy(rng: dict[str, Any], preserve_end: int) -> bool:
    end = rng.get("end")
    start = rng.get("start")
    if not isinstance(end, int):
        return False
    if end <= preserve_end:
        return True
    return isinstance(start, int) and start < preserve_end
def flatten_extra_sections(
    file_id: str,
    *,
    preserve_end: int | None = None,
    keep_break_ends: set[int] | None = None,
) -> list[dict[str, Any]]:
    deleted: list[dict[str, Any]] = []
    if keep_break_ends is not None:
        initial = list_sections(file_id)
        for target in reversed(initial[:-1]):
            rng = target.get("range") or {}
            end = rng.get("end")
            if not isinstance(end, int):
                raise RuntimeError(
                    f"section {target.get('section_index')} missing range.end, cannot flatten"
                )
            if end in keep_break_ends:
                print(
                    f"[section] keep model-selected copy break idx={end}",
                    flush=True,
                )
                continue
            section_id = str(target.get("section_id") or "")
            if not section_id:
                raise RuntimeError(
                    f"section {target.get('section_index')} missing section_id, cannot flatten"
                )
            before = len(list_sections(file_id))
            mcp(
                "doc_delete_section_break",
                {"file_id": file_id, "section_id": section_id},
            )
            after = len(list_sections(file_id))
            if after >= before:
                raise RuntimeError(
                    f"doc_delete_section_break section_id={section_id!r} did not reduce section_count "
                    f"({before} -> {after})"
                )
            deleted.append(
                {
                    "section_index": target.get("section_index"),
                    "section_id": section_id,
                    "old_end": end,
                }
            )
            print(
                f"[section] deleted break section_id={section_id!r} "
                f"old_end={end} count {before}->{after}",
                flush=True,
            )
        return deleted
    while True:
        live = list_sections(file_id)
        if len(live) <= 1:
            return deleted
        target = live[-2]
        rng = target.get("range") or {}
        end = rng.get("end")
        if not isinstance(end, int):
            raise RuntimeError(
                f"section {target.get('section_index')} missing range.end, cannot flatten"
            )
        if preserve_end is not None and section_break_belongs_to_copy(rng, preserve_end):
            print(
                f"[section] keep copy-paste breaks (end={end} preserve_end={preserve_end} "
                f"start={rng.get('start')}) live={len(live)}",
                flush=True,
            )
            return deleted
        section_id = str(target.get("section_id") or "")
        if not section_id:
            raise RuntimeError(
                f"section {target.get('section_index')} missing section_id, cannot flatten"
            )
        before = len(live)
        mcp(
            "doc_delete_section_break",
            {"file_id": file_id, "section_id": section_id},
        )
        after = list_sections(file_id)
        if len(after) >= before:
            raise RuntimeError(
                f"doc_delete_section_break section_id={section_id!r} did not reduce section_count "
                f"({before} -> {len(after)})"
            )
        deleted.append(
            {
                "section_index": target.get("section_index"),
                "section_id": section_id,
                "old_end": end,
            }
        )
        print(
            f"[section] deleted break section_id={section_id!r} old_end={end} "
            f"(was section {target.get('section_index')}) "
            f"count {before}->{len(after)}",
            flush=True,
        )
def insert_desired_breaks(
    file_id: str,
    plan: list[dict[str, Any]],
    *,
    skip_leading: int = 0,
    skip_start_indices: set[int] | None = None,
) -> list[dict[str, Any]]:
    rest = plan[skip_leading:]
    inserted: list[dict[str, Any]] = []
    if len(rest) <= 1:
        return inserted
    skip = skip_start_indices or set()
    for item in reversed(rest[1:]):
        if int(item["student_section_index"]) in skip:
            continue
        idx = item["insert_idx"]
        start_type = item.get("start_type") or "new_page"
        mcp(
            "doc_insert_section_break",
            {"file_id": file_id, "idx": idx, "start_type": start_type},
        )
        inserted.append(
            {
                "idx": idx,
                "start_type": start_type,
                "template_section_id": item.get("template_section_id") or item.get("section_role"),
            }
        )
        print(
            f"[section] inserted break idx={idx} start_type={start_type} "
            f"for {item.get('template_section_id') or item.get('section_role')}",
            flush=True,
        )
    inserted.reverse()
    return inserted
def copyable_section_props(raw: dict[str, Any]) -> dict[str, Any]:
    props: dict[str, Any] = {}
    for key in COPY_FIELDS:
        if key in raw:
            props[key] = raw[key]
    return props
def fetch_template_props(template_file_id: str, plan: list[dict[str, Any]]) -> dict[int, dict[str, Any]]:
    needed = sorted({item["template_section_index"] for item in plan})
    out: dict[int, dict[str, Any]] = {}
    for index in needed:
        raw = mcp(
            "doc_get_section_property",
            {"file_id": template_file_id, "section_index": index},
        )
        props = copyable_section_props(raw)
        if not props:
            raise RuntimeError(f"template section {index} returned no copyable properties")
        out[index] = props
        print(
            f"[section] template sec {index}: start_type={props.get('start_type')} "
            f"margins={props.get('top_margin')}/{props.get('left_margin')}",
            flush=True,
        )
    return out
def resolve_plan_insert_range(
    item: dict[str, Any],
    live_ranges: dict[int, dict[str, Any]],
    live_by_id: dict[str, dict[str, Any]],
) -> tuple[dict[str, Any], str]:
    start = item["para_span"]["start"]
    pid = str(item.get("start_para_id") or "").strip()
    rng = live_by_id.get(pid) if pid else None
    if rng is not None:
        return rng, "para_id"
    rng = live_ranges.get(start)
    if rng is None:
        raise RuntimeError(
            f"live document missing insert paragraph for {item.get('section_role')!r} "
            f"para_idx={start} para_id={pid or '-'}"
        )
    return rng, "para_idx"
def refresh_plan_insert_idx(file_id: str, plan: list[dict[str, Any]]) -> None:
    live = get_document_content(file_id, include_properties=False)
    live_ranges = block_range_by_idx(live)
    live_by_id = live_range_by_para_id(live)
    for item in plan:
        start = item["para_span"]["start"]
        pid = str(item.get("start_para_id") or "").strip()
        rng, source = resolve_plan_insert_range(item, live_ranges, live_by_id)
        insert_idx = int(rng.get("insert_begin") or rng["begin"])
        item["insert_idx"] = insert_idx
        live_para_idx = rng.get("para_idx")
        if insert_idx != int(rng["begin"]):
            print(
                f"[section] skip field prefix {item.get('section_role')} "
                f"begin={rng['begin']} insert={insert_idx}",
                flush=True,
            )
        if source == "para_idx" and pid:
            print(
                f"[section] warning: para_id {pid} not in live; "
                f"fell back to para_idx {start} for {item.get('section_role')}",
                flush=True,
            )
        elif source == "para_id" and live_para_idx != start:
            print(
                f"[section] rebound {item.get('section_role')} "
                f"para_idx {start}->{live_para_idx} idx={item['insert_idx']}",
                flush=True,
            )
def is_cover_section_role(role: str) -> bool:
    return role == "cover" or role.startswith("cover_")
def _block_begin(block: dict[str, Any]) -> int | None:
    rng = block.get("range") or {}
    start = rng.get("start", block.get("idx", block.get("para_begin")))
    return start if isinstance(start, int) else None
def _block_has_visible_content(block: dict[str, Any]) -> bool:
    if str(block.get("type") or "") == "table":
        return True
    if str(block.get("text") or block.get("preview") or "").strip():
        return True
    para = block.get("para") or block.get("paragraph") or {}
    if isinstance(para, dict):
        if para.get("contains_textbox") is True or para.get("contains_image") is True:
            return True
        if para.get("is_blank") is False:
            return True
    return False
def section_has_visible_content(section: dict[str, Any], blocks: list[dict[str, Any]]) -> bool:
    rng = section.get("range") or {}
    start, end = rng.get("start"), rng.get("end")
    if not isinstance(start, int) or not isinstance(end, int) or end <= start:
        return False
    for block in blocks:
        begin = _block_begin(block)
        if not isinstance(begin, int) or not (start <= begin < end):
            continue
        if _block_has_visible_content(block):
            return True
    return False
def apply_non_cover_sections(
    *,
    student_file_id: str,
    template_file_id: str,
    layout: dict[str, Any],
    template_profile: dict[str, Any],
    range_by_idx: dict[int, dict[str, Any]],
    copy_paste_para_idx: list[int] | None = None,
    copy_regions: list[dict[str, Any]] | None = None,
) -> dict[str, Any]:
    plan = desired_section_plan(layout, template_profile, range_by_idx)
    live = list_sections(student_file_id)
    has_modern_copy_policy = any(
        isinstance(region, dict)
        and region.get("section_relation")
        in {"within_section", "cross_boundary", "full_sections"}
        for region in (copy_regions or [])
    )
    boundary_plan: dict[str, Any] = {}
    if has_modern_copy_policy:
        refresh_plan_insert_idx(student_file_id, plan)
        boundary_plan = modern_copy_boundary_plan(
            layout=layout,
            plan=plan,
            live_sections=live,
            range_by_idx=range_by_idx,
            copy_regions=copy_regions,
        )
        preserved_indices = set(boundary_plan["preserved_section_indices"])
    else:
        preserved_indices = preserved_copy_plan_indices(
            layout=layout,
            plan=plan,
            live_sections=live,
            range_by_idx=range_by_idx,
            copy_regions=copy_regions,
        )
    reuse_live_sections = bool(preserved_indices)
    skip_leading = (
        0
        if has_modern_copy_policy
        else leading_copy_section_count(plan, copy_paste_para_idx)
    )
    preserve_end = (
        None
        if has_modern_copy_policy
        else copy_paste_gcp_end(range_by_idx, copy_paste_para_idx)
    )
    print(
        f"[section] student section_count before={len(live)} desired={len(plan)} "
        f"copy_sections={sorted(preserved_indices)} legacy_leading={skip_leading} "
        f"preserve_end={preserve_end}",
        flush=True,
    )
    flattened: list[dict[str, Any]] = []
    kept_copy = False
    if has_modern_copy_policy:
        flattened = flatten_extra_sections(
            student_file_id,
            keep_break_ends=set(boundary_plan["keep_break_ends"]),
        )
        refresh_plan_insert_idx(student_file_id, plan)
        boundary_plan = modern_copy_boundary_plan(
            layout=layout,
            plan=plan,
            live_sections=list_sections(student_file_id),
            range_by_idx=range_by_idx,
            copy_regions=copy_regions,
        )
        preserved_indices = set(boundary_plan["preserved_section_indices"])
        kept_copy = bool(preserved_indices)
        skip_leading = 0
    elif reuse_live_sections:
        kept_copy = True
        skip_leading = 0
    elif len(live) > 1:
        flattened = flatten_extra_sections(student_file_id, preserve_end=preserve_end)
        live = list_sections(student_file_id)
        print(f"[section] flattened extra breaks n={len(flattened)} now={len(live)}", flush=True)
        if skip_leading and len(live) >= 2:
            keep_n = min(skip_leading, len(live) - 1)
            if len(live) == skip_leading + 1:
                kept_copy = True
                print(
                    f"[section] kept {skip_leading} copy-paste sections, rebuild from {plan[skip_leading].get('section_role')!r}",
                    flush=True,
                )
            else:
                print(
                    f"[section] copy-paste section_count {len(live)} != {skip_leading}+1, "
                    f"keep {keep_n} leading copy sections and rebuild the rest",
                    flush=True,
                )
                skip_leading = keep_n
                kept_copy = True
        elif len(live) != 1:
            raise RuntimeError(
                f"flatten extra sections left {len(live)} sections; expected 1"
            )
    else:
        skip_leading = 0
    if not has_modern_copy_policy and not reuse_live_sections:
        refresh_plan_insert_idx(student_file_id, plan)
    template_props = fetch_template_props(template_file_id, plan)
    if has_modern_copy_policy:
        inserted = insert_desired_breaks(
            student_file_id,
            plan,
            skip_start_indices=set(boundary_plan["preserved_start_indices"]),
        )
    else:
        inserted = (
            []
            if reuse_live_sections
            else insert_desired_breaks(
                student_file_id,
                plan,
                skip_leading=skip_leading,
            )
        )
    live_after = list_sections(student_file_id)
    if len(live_after) != len(plan):
        raise RuntimeError(f"student section_count {len(live_after)} != desired_sections {len(plan)}")
    applied: list[dict[str, Any]] = []
    for item, live_section in zip(plan, live_after):
        index = int(item["student_section_index"])
        if index in preserved_indices or (
            kept_copy and not reuse_live_sections and index < skip_leading
        ):
            print(
                f"[section] keep copy-paste student sec {index} "
                f"role={item.get('section_role')!r}",
                flush=True,
            )
            applied.append(
                {
                    "skipped": True,
                    "reason": "copy-paste section kept",
                    "student_section_index": index,
                    "template_section_id": item["template_section_id"],
                    "section_role": item.get("section_role"),
                }
            )
            continue
        props = dict(template_props[item["template_section_index"]])
        mcp(
            "doc_modify_section",
            {"file_id": student_file_id, "section_index": index, **props},
        )
        applied.append(
            {
                "skipped": False,
                "student_section_index": index,
                "template_section_id": item["template_section_id"],
                "section_role": item.get("section_role"),
                "live_range": live_section.get("range"),
                "props": props,
            }
        )
        print(
            f"[section] set student sec {index} "
            f"role={item.get('section_role')!r} <- {item['template_section_id']}",
            flush=True,
        )
    return {
        "ok": True,
        "desired": plan,
        "flattened_breaks": flattened,
        "inserted_breaks": inserted,
        "applied": applied,
        "kept_copy_sections": (
            len(preserved_indices)
            if reuse_live_sections
            else (skip_leading if kept_copy else 0)
        ),
        "reused_live_sections": reuse_live_sections,
    }
def remap_section_plan_after_cover(file_id: str, plan: list[dict[str, Any]]) -> list[dict[str, Any]]:
    live = list_sections(file_id)
    live_n = len(live)
    plan_n = len(plan)
    if live_n == plan_n:
        return plan
    print(
        f"[section] after cover live={live_n} plan={plan_n}, remap student_section_index",
        flush=True,
    )
    if live_n < 1:
        raise RuntimeError("after cover: document has no sections")
    if live_n < plan_n:
        share = plan_n - live_n + 1
        for i, item in enumerate(plan):
            item["student_section_index"] = 0 if i < share else i - share + 1
    else:
        extra = live_n - plan_n
        live_doc = get_document_content(
            file_id, include_properties=True
        )
        blocks = content_blocks(live_doc)
        usable = [
            index
            for index, section in enumerate(live)
            if section_has_visible_content(section, blocks)
        ]
        print(f"  live non-empty sections={usable}", flush=True)
        if len(usable) >= plan_n:
            for i, item in enumerate(plan):
                item["student_section_index"] = usable[i]
        else:
            for i, item in enumerate(plan):
                item["student_section_index"] = i if i == 0 else i + extra
    for item in plan:
        print(
            f"  {item.get('template_section_id')} -> student sec {item['student_section_index']}",
            flush=True,
        )
    return plan
def section_plan_after_cover(
    *,
    student_file_id: str,
    layout: dict[str, Any],
    template_profile: dict[str, Any],
    range_by_idx: dict[int, dict[str, int]],
    results: dict[str, Any],
) -> list[dict[str, Any]]:
    section_plan = (results.get("section") or {}).get("desired") or []
    if not section_plan and layout_has_desired(layout):
        section_plan = desired_section_plan(layout, template_profile, range_by_idx)
    if section_plan and results.get("cover") and not results["cover"].get("skipped"):
        section_plan = remap_section_plan_after_cover(student_file_id, section_plan)
    return section_plan
def assert_sections_applied(file_id: str, layout: dict[str, Any]) -> None:
    desired = layout.get("desired_sections") or []
    if not isinstance(desired, list) or len(desired) <= 1:
        return
    live = list_sections(file_id)
    if len(live) < len(desired):
        raise RuntimeError(
            f"学生稿现有 {len(live)} 节，sections_layout.json 有 {len(desired)} 条 desired_sections。"
            "run_roles.py 必须跑过分节（不要 --skip-section）再写页眉。"
        )
def _declared_value_ids(index: PaperContract, component_id: str) -> set:
    component = index.components.get(component_id)
    if component is None:
        return set()
    declared = set()
    for raw in as_list(component.get("values")):
        value_id = str(as_dict(raw).get("id") or "")
        if value_id:
            declared.add(value_id)
    return declared
def _resolve_value_ref(
    ref: str, student_roles: Dict[str, Any], index: PaperContract
) -> Tuple[str, str]:
    keys = ref.split(".")
    if len(keys) != 3 or keys[0] != "component_values":
        return "", (
            "value_ref 格式应为 component_values.<component>.<值 id>，"
            f"当前 {ref!r}"
        )
    component_id, value_id = keys[1], keys[2]
    if component_id not in index.components:
        return "", f"value_ref={ref!r} 引用的 component 不在 paper_spec.components 中"
    if value_id not in _declared_value_ids(index, component_id):
        return "", (
            f"value_ref={ref!r} 的值没有在 component {component_id!r} 的 "
            "values[] 中声明；要在页眉引用它，先在 spec 里声明该值"
        )
    values = as_dict(
        as_dict(student_roles.get("component_values")).get(component_id)
    )
    text = values.get(value_id)
    if text is None or not str(text).strip():
        return "", (
            WARN + f"value_ref={ref!r} 已在 spec 声明但取不到值，跳过该页眉片段"
        )
    return str(text), ""
def _header_slot(
    slot: Dict[str, Any],
    index: PaperContract,
    kind: str,
    student_roles: Dict[str, Any],
    problems: List[str],
) -> Dict[str, Any]:
    out: Dict[str, Any] = {f"{kind}_type": slot.get("type", "default")}
    if slot.get("alignment"):
        out["horizontal_align"] = slot["alignment"]
    if slot.get("text") is not None:
        out["text"] = slot["text"]
    parts: List[Dict[str, Any]] = []
    for raw_part in as_list(slot.get("parts")):
        part = dict(as_dict(raw_part))
        if part.get("type") == "styleref" and part.get("role_id"):
            part["role"] = index.role_name_of(str(part.pop("role_id")))
        elif part.get("type") == "value":
            text, problem = _resolve_value_ref(
                str(part.pop("value_ref", "")), student_roles, index
            )
            if problem:
                problems.append(problem)
                continue
            part["type"] = "text"
            part["text"] = text
        parts.append(part)
    if parts:
        out["parts"] = parts
    elif "parts" in slot and not str(slot.get("text") or "").strip():
        out["parts"] = []
    if slot.get("text_format"):
        out["text_format"] = slot["text_format"]
    if slot.get("paragraph_border"):
        out["paragraph_border"] = slot["paragraph_border"]
    if slot.get("paragraph_format"):
        out["paragraph_format"] = slot["paragraph_format"]
    return out
def _header_footer_replacements(
    index: PaperContract, student_roles: Dict[str, Any], problems: List[str]
) -> List[Dict[str, str]]:
    out: List[Dict[str, str]] = []
    values_by_component = as_dict(student_roles.get("component_values"))
    for component_id, component in index.components.items():
        for raw in as_list(component.get("values")):
            value = as_dict(raw)
            value_id = str(value.get("id") or "")
            for item in as_list(value.get("replacements")):
                item = as_dict(item)
                placeholder = str(item.get("placeholder") or "")
                if item.get("target") != "header_footer" or not placeholder:
                    continue
                text = as_dict(values_by_component.get(component_id)).get(value_id)
                if text is None or not str(text).strip():
                    problems.append(
                        WARN
                        + f"页眉页脚占位 {placeholder!r} 对应的 component_values.{component_id}.{value_id} "
                        "取不到值，页眉页脚保留模板原文"
                    )
                    continue
                out.append({"placeholder": placeholder, "text": str(text)})
    return out
def _student_role_by_para(
    student_roles: Dict[str, Any], para_idx: int
) -> str:
    for block in as_list(student_roles.get("blocks")):
        if isinstance(block, dict) and block.get("para_idx") == para_idx:
            return str(block.get("role_id") or "")
    return ""
def runtime_sections_layout(
    index: PaperContract,
    layout: Dict[str, Any],
    student_roles: Dict[str, Any],
) -> Tuple[Dict[str, Any], List[str]]:
    problems: List[str] = []
    desired: List[Dict[str, Any]] = []
    section_counts: Dict[str, int] = {}
    seen_instance_ids: set[str] = set()
    section_starts: Dict[Tuple[str, int], str] = {}
    paging_section_starts: set[int] = set()
    mapped_section_starts: List[int] = []
    for section_index, raw_item in enumerate(as_list(layout.get("sections"))):
        item = as_dict(raw_item)
        section_id = str(item.get("section_id") or "")
        spec_section = index.sections.get(section_id)
        if spec_section is None:
            problems.append(
                f"student_layout section_id={section_id!r} 不在 paper_spec 中"
            )
            continue
        if "section_props" in item:
            problems.append(
                f"student_layout.sections[{section_index}].section_props "
                "是旧排版核心内部字段；新契约使用 page.properties"
            )
            continue
        repeat_role_id = str(spec_section.get("repeat_for_role_id") or "")
        section_counts[section_id] = section_counts.get(section_id, 0) + 1
        if section_counts[section_id] > 1 and not repeat_role_id:
            problems.append(
                f"student_layout section_id={section_id!r} 重复映射"
            )
            continue
        instance_id = str(item.get("instance_id") or "")
        if repeat_role_id:
            if not instance_id:
                problems.append(
                    f"student_layout.sections[{section_index}] 重复 section_id={section_id!r} "
                    "必须填写唯一 instance_id"
                )
                continue
            if instance_id in seen_instance_ids:
                problems.append(
                    f"student_layout section instance_id={instance_id!r} 重复"
                )
                continue
            seen_instance_ids.add(instance_id)
        span = as_dict(item.get("para_span"))
        start, end = span.get("start"), span.get("end")
        if (
            isinstance(start, bool)
            or not isinstance(start, int)
            or isinstance(end, bool)
            or not isinstance(end, int)
            or start > end
        ):
            problems.append(
                f"student_layout section={section_id!r} 缺少合法 para_span"
            )
            continue
        if repeat_role_id:
            actual_start_role = _student_role_by_para(student_roles, start)
            if actual_start_role != repeat_role_id:
                problems.append(
                    f"student_layout section instance_id={instance_id!r} 从 para_idx={start} "
                    f"开始，但该段 role_id={actual_start_role!r}，"
                    f"应为 repeat_for_role_id={repeat_role_id!r}"
                )
                continue
        section_starts[(section_id, start)] = instance_id or section_id
        entry: Dict[str, Any] = {
            "section_role": section_id,
            "para_span": {"start": start, "end": end},
        }
        start_type = (
            item.get("start_type")
            or spec_section.get("start_type")
            or ("continuous" if section_index == 0 else "new_page")
        )
        entry["start_type"] = start_type
        mapped_section_starts.append(start)
        if start_type in {"new_page", "odd_page", "even_page"}:
            paging_section_starts.add(start)
        if as_dict(item.get("page")):
            problems.append(
                WARN
                + f"student_layout.sections[{section_index}].page 已不再使用，忽略；"
                "页面设置由 paper_spec 决定，要改去改 spec 的 document.sections[].page"
            )
        page = as_dict(spec_section.get("page"))
        if page.get("section_id"):
            entry["template_section_id"] = page["section_id"]
        if as_dict(page.get("properties")):
            entry["section_props"] = page["properties"]
        if as_dict(item.get("header_footer")):
            problems.append(
                WARN
                + f"student_layout.sections[{section_index}].header_footer 已不再使用，忽略；"
                "页眉页脚由 paper_spec 决定，要改去改 spec 的 document.sections[].header_footer"
            )
        header_footer = as_dict(spec_section.get("header_footer"))
        if header_footer:
            from_template = header_footer.get("base") == "template"
            compiled: Dict[str, Any] = (
                {"base": "template"}
                if from_template
                else {"action": header_footer.get("action", "write")}
            )
            if header_footer.get("different_first_page") is not None:
                props = dict(as_dict(entry.get("section_props")))
                props["different_first_page_header_footer"] = bool(
                    header_footer["different_first_page"]
                )
                entry["section_props"] = props
            headers = [
                _header_slot(
                    as_dict(slot), index, "header", student_roles, problems
                )
                for slot in as_list(header_footer.get("headers"))
            ]
            footers = [
                _header_slot(
                    as_dict(slot), index, "footer", student_roles, problems
                )
                for slot in as_list(header_footer.get("footers"))
            ]
            if headers:
                compiled["headers"] = headers
            if footers:
                compiled["footers"] = footers
            page_number = as_dict(header_footer.get("page_number"))
            if page_number:
                mapped = {
                    key: value
                    for key, value in page_number.items()
                    if key not in {"type", "continue_from_previous"}
                }
                if "continue_from_previous" in page_number or not from_template:
                    mapped["continue_from_prev"] = bool(
                        page_number.get("continue_from_previous", False)
                    )
                if page_number.get("type"):
                    mapped["footer_type"] = page_number["type"]
                compiled["page_number"] = mapped
            entry["header_footer"] = compiled
        desired.append(entry)
    source_intents = {
        str(item.get("intent_id")): as_dict(item)
        for item in as_list(student_roles.get("page_start_intents"))
        if as_dict(item).get("intent_id")
    }
    intents: List[Dict[str, Any]] = []
    seen_intents: set[str] = set()
    for idx, raw_item in enumerate(as_list(layout.get("page_starts"))):
        item = as_dict(raw_item)
        intent_id = str(item.get("intent_id") or "")
        if not intent_id:
            problems.append(f"student_layout.page_starts[{idx}] 缺少 intent_id")
            continue
        if intent_id in seen_intents:
            problems.append(f"student_layout.page_starts intent_id={intent_id!r} 重复")
            continue
        seen_intents.add(intent_id)
        if intent_id not in source_intents:
            problems.append(
                f"student_layout.page_starts intent_id={intent_id!r} "
                "不在 student_roles.page_start_intents 中"
            )
        para_idx = item.get("para_idx")
        role_id = str(item.get("role_id") or "")
        if (
            isinstance(para_idx, bool)
            or not isinstance(para_idx, int)
            or para_idx < 0
        ):
            problems.append(
                f"student_layout.page_starts[{intent_id}] 必须回填最终 para_idx"
            )
            continue
        if not role_id:
            problems.append(
                f"student_layout.page_starts[{intent_id}] 必须回填 role_id"
            )
            continue
        role = index.role_name_of(role_id)
        if not role:
            problems.append(
                f"student_layout.page_starts[{intent_id}] role_id={role_id!r} "
                "不在 paper_spec.roles 中"
            )
            continue
        actual_role_id = _student_role_by_para(student_roles, para_idx)
        if actual_role_id != role_id:
            problems.append(
                f"student_layout.page_starts[{intent_id}] role_id={role_id!r} "
                f"与 para_idx={para_idx} 的学生 role_id={actual_role_id!r} 不一致"
            )
            continue
        source = source_intents.get(intent_id, {})
        declared_role_id = str(source.get("role_id") or "")
        if declared_role_id and declared_role_id != role_id:
            problems.append(
                f"student_layout.page_starts[{intent_id}] role_id={role_id!r} "
                f"与任务二意图声明的 role_id={declared_role_id!r} 不一致"
            )
            continue
        intents.append(
            {
                "intent_id": intent_id,
                "student_para_idx": para_idx,
                "role": role,
                "target_text": item.get("target_text")
                or source.get("target_text")
                or "",
            }
        )
    missing_intents = sorted(set(source_intents) - seen_intents)
    if missing_intents:
        problems.append(
            "student_layout.page_starts 未逐条消费新页意图："
            + ", ".join(missing_intents)
        )
    for legacy_key in ("hard_page_breaks", "unmatched_sections"):
        if legacy_key in layout:
            problems.append(
                f"student_layout.{legacy_key} 是旧排版核心内部字段，"
                "新契约不得填写"
            )
    resolved_role_starts = {
        (int(item["student_para_idx"]), str(source_intents.get(item["intent_id"], {}).get("role_id") or ""))
        for item in intents
        if isinstance(item.get("student_para_idx"), int)
    }
    for block in as_list(student_roles.get("blocks")):
        block = as_dict(block)
        para_idx = block.get("para_idx")
        role_id = str(block.get("role_id") or "")
        role_spec = index.roles.get(role_id)
        if (
            not isinstance(para_idx, int)
            or isinstance(para_idx, bool)
            or not role_spec
            or as_dict(role_spec.get("layout")).get("start_new_page") is not True
        ):
            continue
        if (para_idx, role_id) not in resolved_role_starts:
            problems.append(
                f"role={role_id!r} 的 para_idx={para_idx} 要求每个实例另起一页，"
                "但任务二没有为该实例生成并消费新页意图"
            )
        required_section_id = str(
            as_dict(role_spec.get("layout")).get("section_id") or ""
        )
        if required_section_id and (
            required_section_id,
            para_idx,
        ) not in section_starts:
            problems.append(
                f"role={role_id!r} 的 para_idx={para_idx} 必须作为 "
                f"section_id={required_section_id!r} 的实例起点"
            )
    document_start = min(mapped_section_starts) if mapped_section_starts else None
    hard_page_breaks = [
        {
            "student_para_idx": int(item["student_para_idx"]),
            "role": str(item["role"]),
        }
        for item in intents
        if item.get("student_para_idx") != document_start
        and item.get("student_para_idx") not in paging_section_starts
    ]
    overrides = {
        str(as_dict(item).get("copy_id")): as_dict(item)
        for item in as_list(layout.get("copy_section_actions"))
    }
    copy_actions: List[Dict[str, Any]] = []
    for region in as_list(student_roles.get("copy_regions")):
        region = as_dict(region)
        copy_id = str(region.get("copy_id") or "")
        if not copy_id or str(region.get("section_relation") or "") not in {
            "cross_boundary",
            "full_sections",
        }:
            continue
        if copy_id in overrides:
            copy_actions.append(overrides[copy_id])
        else:
            copy_actions.append(
                {
                    "copy_id": copy_id,
                    "action": index.copy_section_action_of(
                        str(region.get("role") or "")
                    ),
                }
            )
    out: Dict[str, Any] = {
        "schema_version": 1,
        "even_and_odd_headers": bool(layout.get("even_and_odd_headers")),
        "page_start_intents": intents,
        "desired_sections": desired,
        "copy_section_actions": copy_actions,
        "hard_page_breaks": hard_page_breaks,
    }
    hf_replacements = _header_footer_replacements(index, student_roles, problems)
    if hf_replacements:
        out["header_footer_replacements"] = hf_replacements
    if as_dict(layout.get("toc")):
        problems.append(WARN + "student_layout.toc 已不再使用，忽略；目录配置由 paper_spec 的 document.toc 决定")
    toc = as_dict(as_dict(index.spec.get("document")).get("toc"))
    if toc:
        out["toc"] = runtime_toc(toc, index)
    return out, problems
def runtime_toc(toc: Dict[str, Any], index: PaperContract) -> Dict[str, Any]:
    out = dict(toc)
    out.pop("title_role_id", None)
    out.pop("level_roles", None)
    return out
