#!/usr/bin/env python3
# Copyright (c) 2026, Tencent Inc.
"""任务三入口：按 paper_spec、学生 role 与 layout 对学生副本执行套版。

行为：校验学生 role ⊆ 模板同层 → 同步模板文档默认格式 → 按 snapshot 回填 run range →
register named style → 表 → 段落 pStyle → run rStyle → 脚注/尾注 substory → 分节 →
页眉页脚 → 清扫与分节/段前分页重复的空分页段 → 目录。
空 role 跳过。copy_region component 贴回的整块由 Stage 4 完成，其 role（模板侧是
component slot 名，学生侧是 ``复制段``）本脚本不删不贴；compose 出来的 role 一律
按 paper_spec 注册并套样式，封面也不例外。
页眉按 ``desired_sections[].header_footer`` 写 ``insert_header``，不要
``--skip-header-footer``。
动手前把学生副本拷到 ``$paper_dir/.work/student_copy.pre_stage5.docx``；
中途失败自动覆盖回去并重开。成功后不要再 MCP 改稿；成功会留下 ``.work/stage5_done``，
之后重跑必须先 ``reset_typeset.py`` 回到排版前，否则本脚本拒绝执行（避免在成品上叠加第二次排版）。

段 role 只打、run 全空：pstyle 含 rpr。段 + run 都打：段只注册 pPr，
run 注册 rstyle；apply 先 p 后 r。

只接收 paper skill 的公开参数：``--output-dir``、``--student-copy``、
可选 ``--spec``，以及 ``--compile-only`` / ``--dry-run``。模板路径、模板 snapshot、学生 role/layout 等都从
产物目录和 ``input_manifest.json`` 解析，不兼容旧四件套 CLI。
"""
from __future__ import annotations
import argparse
import atexit
import copy
import json
import os
import shutil
import sys
import zipfile
from collections import defaultdict
from datetime import datetime
from pathlib import Path
from typing import Any, Callable
from xml.etree import ElementTree as ET
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
SKIP_BLOCK_TYPES = {"table", "image"}
DEFAULT_ROLE_ALIASES: dict[str, str] = {}
W_NS = "http://schemas.openxmlformats.org/wordprocessingml/2006/main"
from editor_open import (
    DocumentNotOpenError,
    close_file_doc,
    close_path_if_open,
    mcp,
    open_file_doc,
    pinned_file_id,
    resolve_file_id,
)
from doc_snapshot import get_document_content
from paper_header_footer import (
    apply_header_footer,
    layout_hf_has_styleref,
    profile_role_names,
    write_hf_skip_artifact,
)
from paper_sections import (
    apply_non_cover_sections,
    apply_spec_text_sections,
    assert_sections_applied,
    block_range_by_idx,
    copy_section_action_map,
    layout_has_desired,
    paragraph_range_by_idx,
    section_plan_after_cover,
)
from paper_role_runs import (
    COPY_PASTE_ROLE,
    SKIP_ROLES,
    RunPlanError,
    absolute_run_range,
    block_has_run_roles,
    block_primary_role,
    block_text_runs_fully_labeled,
    cell_role,
    character_style_role,
    collect_roles_by_layer,
    configure_copy_region_roles,
    configure_preserve_roles,
    configure_toc_title_role,
    count_labeled_role_blocks,
    index_paragraphs_grouped,
    is_copy_region_role,
    is_named_style_skip_role,
    is_skip_role,
    is_toc_entry_role,
    labeled_cells,
    labeled_runs,
    live_visible_text_gcp_range,
    paragraph_block_role,
    paragraph_gcp_range,
    pick_live_paragraph,
    paragraph_is_copy_region,
    pick_character_prototype_run,
    realize_profile_run_splits,
    run_role,
    toc_title_role,
    validate_student_roles_against_template,
    restore_copy_paste_idx_from_apply,
    copy_regions,
    copy_paste_para_indices,
)
from paper_role_notes import (
    NOTE_KIND_ENDNOTE,
    NOTE_KIND_FOOTNOTE,
    apply_note_style_items,
    group_note_applies,
    pending_note_num_fmt,
    pick_note_samples,
)
from paper_role_format import (
    DEFAULT_TEXT_COLOR,
    apply_role_format_to_samples,
    force_default_text_color,
    load_role_format_roles,
    normalize_paragraph_style,
    normalize_run_style,
    sample_role_keys,
)
from paper_breaks import (
    apply_page_break_cleanup,
    apply_planned_hard_page_breaks,
    validate_page_start_intents,
)
from paper_toc import apply_spec_text_toc, apply_toc, spec_text_toc_config, student_has_toc_title
from paper_pipeline import (
    PaperContract,
    WARN as CONTRACT_WARN,
    as_dict,
    find_spec,
    infer_paragraph_roles_from_runs,
    mark_student_profile,
    mark_template_profile,
    unbound_paragraph_warnings,
    word_source_snapshot,
)
from reading_surface import build_profile
from paper_role_format import runtime_doc_defaults, runtime_role_format
from paper_sections import runtime_sections_layout
def _copy_slot_conflicts(index: PaperContract) -> List[str]:
    slots = set(index.copy_slots().values())
    return [
        f"role={name!r} 与 copy_region component 的名称相同，"
        "排版时会被当成复制区跳过样式；请改用其他 label"
        for role_id in index.roles
        if (name := index.role_name_of(role_id)) in slots
    ]
def prepare_runtime_contract(
    *,
    spec: Dict[str, Any],
    student_content: Dict[str, Any],
    student_roles: Dict[str, Any],
    student_layout: Dict[str, Any],
    template_content: Dict[str, Any] | None,
) -> Dict[str, Any]:
    index = PaperContract(spec)
    problems: List[str] = []
    configure_copy_region_roles(index.copy_slots().values())
    configure_preserve_roles(
        index.role_name_of(role_id)
        for role_id, role in index.roles.items()
        if str(as_dict(role.get("format")).get("strategy") or "") == "preserve"
    )
    title_role_id = str(
        as_dict(as_dict(index.spec.get("document")).get("toc")).get("title_role_id") or ""
    )
    if title_role_id:
        configure_toc_title_role(index.role_name_of(title_role_id))
    problems.extend(_copy_slot_conflicts(index))
    problems.extend(infer_paragraph_roles_from_runs(student_roles, index))
    student_profile, role_problems = mark_student_profile(
        student_roles,
        build_profile(student_content, kind="student"),
        index,
    )
    problems.extend(role_problems)
    problems.extend(unbound_paragraph_warnings(student_roles))
    if template_content is not None:
        template_profile, template_problems = mark_template_profile(
            index,
            build_profile(template_content, kind="template"),
        )
        problems.extend(template_problems)
    else:
        template_profile = copy.deepcopy(student_profile)
    sections_layout, layout_problems = runtime_sections_layout(
        index, student_layout, student_roles
    )
    problems.extend(layout_problems)
    return {
        "index": index,
        "student_profile": student_profile,
        "template_profile": template_profile,
        "sections_layout": sections_layout,
        "role_format": runtime_role_format(index),
        "doc_defaults": runtime_doc_defaults(index),
        "problems": problems,
    }
def student_wants_named_styles(student_profile: dict[str, Any]) -> bool:
    layers = collect_roles_by_layer(student_profile)
    para = {role for role in layers["paragraph"] if not is_named_style_skip_role(role)}
    return bool(
        para
        or layers["run"]
        or layers["table"]
        or layers["cell"]
        or layers.get("footnote")
        or layers.get("endnote")
    )
def validate_skip_dependencies(
    args: argparse.Namespace,
    *,
    has_desired_sections: bool,
) -> None:
    errors: list[str] = []
    applying_named_styles = not args.skip_table or not args.skip_named_style
    if args.skip_register and applying_named_styles and not args.receipt_json:
        errors.append(
            "--skip-register 后仍要套表格或段落/字符样式时，必须提供 --receipt-json"
        )
    if args.receipt_json and not args.skip_register:
        errors.append("--receipt-json 仅可与 --skip-register 一起使用")
    if args.skip_section and not args.skip_page_break:
        errors.append(
            "--skip-section 必须同时指定 --skip-page-break；"
            "硬分页补齐和空分页清扫依赖本轮生成的节映射"
        )
    if args.skip_section and has_desired_sections and not args.skip_header_footer:
        errors.append(
            "--skip-section 必须同时指定 --skip-header-footer；"
            "页眉页脚依赖本轮完成的分节及节映射"
        )
    if errors:
        raise ValueError("；".join(errors))
def docx_table_style_names(path: str) -> set[str]:
    if not path:
        return set()
    try:
        with zipfile.ZipFile(path) as zfile:
            root = ET.fromstring(zfile.read("word/styles.xml"))
    except (OSError, KeyError, zipfile.BadZipFile, ET.ParseError):
        return set()
    def q(name: str) -> str:
        return f"{{{W_NS}}}{name}"
    names: set[str] = set()
    for style in root.findall(q("style")):
        if style.get(q("type")) != "table":
            continue
        name = style.find(q("name"))
        value = name.get(q("val"), "").strip() if name is not None else ""
        if value:
            names.add(value)
    return names
def table_cell_text_role(table_role: str) -> str:
    return f"{table_role}文本"
def content_width_dxa_from_snapshot(content: dict[str, Any]) -> int:
    sections = content.get("sections")
    if not isinstance(sections, list):
        return 0
    for section in sections:
        if not isinstance(section, dict):
            continue
        page_size = section.get("page_size")
        page_margin = section.get("page_margin")
        if not isinstance(page_size, dict) or not isinstance(page_margin, dict):
            continue
        w_dxa = page_size.get("w_dxa")
        if not isinstance(w_dxa, (int, float)):
            continue
        left = page_margin.get("left_dxa", 0)
        right = page_margin.get("right_dxa", 0)
        width = int(w_dxa) - int(left or 0) - int(right or 0)
        return width if width > 0 else 0
    return 0
def _snapshot_table_blocks(content: dict[str, Any]) -> list[dict[str, Any]]:
    blocks = content.get("content", {}).get("blocks")
    if not isinstance(blocks, list):
        blocks = content.get("blocks")
    if not isinstance(blocks, list):
        return []
    return [block for block in blocks if isinstance(block, dict) and block.get("type") == "table"]
def _width_pct_from_snapshot_table_block(block: dict[str, Any]) -> float | None:
    table = block.get("table") if isinstance(block.get("table"), dict) else {}
    width_pct = table.get("width_pct")
    if isinstance(width_pct, (int, float)) and not isinstance(width_pct, bool):
        pct = float(width_pct)
        return pct if 0 < pct <= 100 else None
    return None
def table_width_pct_from_content_block(content: dict[str, Any], table_id: str) -> float | None:
    tid = str(table_id or "").strip()
    if not tid:
        return None
    for block in _snapshot_table_blocks(content):
        if str(block.get("id") or "") == tid:
            return _width_pct_from_snapshot_table_block(block)
    return None
def table_width_pct_from_content_idx(content: dict[str, Any], table_idx: int) -> float | None:
    if table_idx < 1:
        return None
    tables = _snapshot_table_blocks(content)
    if table_idx > len(tables):
        return None
    return _width_pct_from_snapshot_table_block(tables[table_idx - 1])
def template_table_width_pct_by_role(
    table_samples: list[dict[str, Any]],
    template_content: dict[str, Any],
) -> dict[str, float]:
    out: dict[str, float] = {}
    for item in table_samples:
        role = str(item.get("role") or "").strip()
        if not role:
            continue
        width_pct = None
        for key in (
            item.get("snapshot_table_id"),
            item.get("source_table_id"),
        ):
            width_pct = table_width_pct_from_content_block(
                template_content, str(key or "").strip()
            )
            if width_pct is not None:
                break
        if width_pct is None:
            source_idx = item.get("source_table_idx")
            if isinstance(source_idx, int) and not isinstance(source_idx, bool):
                width_pct = table_width_pct_from_content_idx(template_content, source_idx)
        if width_pct is not None:
            out[role] = width_pct
    return out
def resolve_table_width_dxa(width_pct: float, content_width_dxa: int) -> int:
    if content_width_dxa < 200 or width_pct <= 0:
        return 0
    return max(200, int(round(content_width_dxa * width_pct / 100.0)))
def apply_template_table_total_width(
    *,
    student_file_id: str,
    table_id: str,
    width_pct: float,
    content_width_dxa: int,
) -> dict[str, Any] | None:
    width_dxa = resolve_table_width_dxa(width_pct, content_width_dxa)
    if width_dxa < 200:
        return None
    print(
        f"[table] total-width width_pct={width_pct} content_dxa={content_width_dxa} "
        f"table_dxa={width_dxa}",
        flush=True,
    )
    return mcp(
        "doc_set_table_properties",
        {
            "file_id": student_file_id,
            "table_id": table_id,
            "width": {"type": "dxa", "value": width_dxa},
        },
    )
def listed_table_source_range(listed_table: dict[str, Any]) -> dict[str, int] | None:
    start = listed_table.get("table_start")
    end = listed_table.get("table_end")
    if isinstance(start, int) and isinstance(end, int) and end > start:
        return {"begin": start, "end": end}
    if isinstance(start, int):
        return {"begin": start, "end": start + 1}
    return first_cell_text_range(listed_table)
def first_cell_text_range(listed_table: dict[str, Any]) -> dict[str, int] | None:
    return table_cell_text_sample_range(listed_table, prefer_body=False)
def table_cell_text_sample_range(
    listed_table: dict[str, Any], *, prefer_body: bool = True
) -> dict[str, int] | None:
    cells = [cell for cell in (listed_table.get("editable_cells") or []) if isinstance(cell, dict)]
    cells.sort(key=lambda cell: (int(cell.get("row") or 10**9), int(cell.get("col") or 10**9)))
    ordered = cells
    if prefer_body:
        body = [cell for cell in cells if int(cell.get("row") or 0) > 1]
        ordered = body + cells
    for cell in ordered:
        start = cell.get("start")
        end = cell.get("end")
        if isinstance(start, int) and isinstance(end, int) and end > start:
            return {"begin": start, "end": end}
    return None
def listed_cell_range(cell: dict[str, Any]) -> dict[str, int] | None:
    start = cell.get("start")
    end = cell.get("end")
    if isinstance(start, int) and isinstance(end, int) and end > start:
        return {"begin": start, "end": end}
    return None
def listed_cell_at(listed_table: dict[str, Any], row: int, col: int) -> dict[str, Any] | None:
    cells = [cell for cell in (listed_table.get("editable_cells") or []) if isinstance(cell, dict)]
    for cell in cells:
        if int(cell.get("row") or -1) == row and int(cell.get("col") or -1) == col:
            return cell
    for cell in cells:
        if int(cell.get("row") or -1) == row - 1 and int(cell.get("col") or -1) == col - 1:
            return cell
    return None
def first_template_cell_for_role(
    template_profile: dict[str, Any], role: str
) -> tuple[dict[str, Any] | None, dict[str, Any] | None]:
    for block in template_profile.get("blocks") or []:
        if not isinstance(block, dict) or block.get("type") != "table":
            continue
        for cell in labeled_cells(block):
            if cell_role(cell) == role:
                return block, cell
    return None, None
def pick_table_cell_role_samples(
    template_file_id: str,
    template_profile: dict[str, Any],
    student_profile: dict[str, Any],
) -> tuple[list[dict[str, Any]], list[dict[str, Any]]]:
    samples: list[dict[str, Any]] = []
    skipped: list[dict[str, Any]] = []
    student_cell_roles = collect_roles_by_layer(student_profile)["cell"]
    if not student_cell_roles:
        return samples, skipped
    para_roles = collect_roles_by_layer(student_profile)["paragraph"]
    table_roles = collect_roles_by_layer(student_profile)["table"]
    listed = mcp("doc_list_tables", {"file_id": template_file_id})
    for role in sorted(student_cell_roles):
        if role in para_roles or role in table_roles:
            skipped.append({"role": role, "reason": "cell role collides with paragraph/table role"})
            continue
        block, cell = first_template_cell_for_role(template_profile, role)
        if block is None or cell is None:
            skipped.append({"role": role, "reason": "no template cell sample"})
            continue
        found = find_listed_table(
            listed,
            str(block.get("table_id") or ""),
            table_idx=block.get("table_idx"),
        )
        if found is None:
            skipped.append({"role": role, "reason": "template table not listed for cell role"})
            continue
        live = listed_cell_at(found, int(cell["row"]), int(cell["col"]))
        rng = listed_cell_range(live) if live else None
        if rng is None:
            skipped.append({"role": role, "reason": f"no live range for r{cell.get('row')}c{cell.get('col')}"})
            continue
        samples.append(
            {
                "role": role,
                "style_type": "paragraph",
                "source_file_id": template_file_id,
                "source_para_idx": None,
                "source_range": rng,
                "source_table_id": found.get("table_id") or block.get("table_id"),
                "source_table_idx": block.get("table_idx"),
                "source_cell": {"row": cell.get("row"), "col": cell.get("col")},
                "text": str(cell.get("text") or "")[:80],
                "used_by_student": True,
                "sample_blank": False,
            }
        )
        print(
            f"[register] sample cell role {role!r} from "
            f"r{cell.get('row')}c{cell.get('col')} range={rng} "
            f"live_id={found.get('table_id')!r}",
            flush=True,
        )
    return samples, skipped
def pick_table_cell_text_samples(
    template_file_id: str,
    table_samples: list[dict[str, Any]],
) -> tuple[list[dict[str, Any]], list[dict[str, Any]]]:
    samples: list[dict[str, Any]] = []
    skipped: list[dict[str, Any]] = []
    if not table_samples:
        return samples, skipped
    listed = mcp("doc_list_tables", {"file_id": template_file_id})
    for item in table_samples:
        role = str(item.get("role") or "").strip()
        cell_role = table_cell_text_role(role)
        found = find_listed_table(
            listed,
            str(item.get("source_table_id") or ""),
            table_idx=item.get("source_table_idx"),
        )
        if found is None:
            skipped.append({"role": cell_role, "reason": f"template table not listed for {role}"})
            continue
        rng = table_cell_text_sample_range(found, prefer_body=True)
        if rng is None:
            skipped.append({"role": cell_role, "reason": f"no text cell in template table for {role}"})
            continue
        first_texts = found.get("first_row_texts") or []
        text = str(first_texts[0] if first_texts else "")
        samples.append(
            {
                "role": cell_role,
                "style_type": "paragraph",
                "source_file_id": template_file_id,
                "source_para_idx": None,
                "source_range": rng,
                "source_table_role": role,
                "source_table_idx": item.get("source_table_idx"),
                "source_table_id": found.get("table_id"),
                "text": text,
                "used_by_student": True,
                "sample_blank": False,
            }
        )
        print(
            f"[register] sample {cell_role!r} from {role!r} body cell range={rng} "
            f"live_id={found.get('table_id')!r}",
            flush=True,
        )
    return samples, skipped
def block_is_blank(block: dict[str, Any]) -> bool:
    if block.get("is_blank") is True:
        return True
    summary = block.get("object_summary") or {}
    if summary.get("is_blank") is True:
        return True
    return not str(block.get("text") or "").strip()
def pick_template_samples(
    template_profile: dict[str, Any],
    student_profile: dict[str, Any],
    range_by_idx: dict[int, dict[str, int]],
) -> tuple[list[dict[str, Any]], list[dict[str, Any]]]:
    student_para_roles = collect_roles_by_layer(student_profile)["paragraph"]
    student_text_blocks: dict[str, list[dict[str, Any]]] = {}
    for block in student_profile.get("blocks") or []:
        if not isinstance(block, dict) or block.get("type") != "paragraph" or block_is_blank(block):
            continue
        student_text_blocks.setdefault(paragraph_block_role(block), []).append(block)
    student_split_roles = {
        role
        for role, blocks in student_text_blocks.items()
        if role and all(block_text_runs_fully_labeled(block) for block in blocks)
    }
    grouped: dict[str, list[dict[str, Any]]] = {}
    copy_skip_counts: dict[str, int] = {}
    for block in template_profile.get("blocks") or []:
        if not isinstance(block, dict) or block.get("type") != "paragraph":
            continue
        if paragraph_is_copy_region(block):
            key = paragraph_block_role(block) or block_primary_role(block) or COPY_PASTE_ROLE
            copy_skip_counts[key] = copy_skip_counts.get(key, 0) + 1
            continue
        role = paragraph_block_role(block)
        if role in SKIP_ROLES:
            continue
        grouped.setdefault(role, []).append(block)
    samples: list[dict[str, Any]] = []
    skipped: list[dict[str, Any]] = [
        {"role": role, "reason": "copy region keeps source format, not named style", "count": count}
        for role, count in sorted(copy_skip_counts.items())
    ]
    for role, blocks in grouped.items():
        if is_toc_entry_role(role):
            skipped.append(
                {
                    "role": role,
                    "reason": "toc entries register as toc 1/2/3 after insert_toc",
                    "count": len(blocks),
                }
            )
            continue
        if role not in student_para_roles:
            skipped.append({"role": role, "reason": "student did not label this paragraph role"})
            continue
        include_run_style = role not in student_split_roles and not any(
            block_has_run_roles(block) for block in blocks
        )
        non_blank = [block for block in blocks if not block_is_blank(block)]
        chosen = non_blank[0] if non_blank else blocks[0]
        para_idx = chosen.get("para_idx")
        if not isinstance(para_idx, int):
            skipped.append({"role": role, "reason": "missing para_idx"})
            continue
        rng = range_by_idx.get(para_idx)
        if rng is None:
            skipped.append({"role": role, "reason": f"para_idx {para_idx} not in template snapshot"})
            continue
        sample = {
            "role": role,
            "style_type": "paragraph",
            "source_para_idx": para_idx,
            "source_range": dict(rng),
            "source_block_id": chosen.get("block_id"),
            "source_pstyle": _paragraph_pstyle(chosen),
            "text": str(chosen.get("text") or "")[:80],
            "used_by_student": True,
            "sample_blank": block_is_blank(chosen),
            "include_run_style": include_run_style,
        }
        sample_run_idx = chosen.get("sample_run_idx")
        if sample_run_idx is not None:
            run = next(
                (r for r in chosen.get("runs") or [] if isinstance(r, dict) and r.get("run_idx") == sample_run_idx),
                None,
            )
            abs_rng = absolute_run_range(rng, run) if run else None
            if abs_rng is None:
                skipped.append({"role": role, "reason": f"sample run_idx={sample_run_idx} range not in template snapshot"})
                continue
            sample["run_source_begin"] = abs_rng["begin"]
        samples.append(sample)
    samples.sort(key=lambda item: item["role"])
    return samples, skipped
def pick_character_samples(
    template_profile: dict[str, Any],
    student_profile: dict[str, Any],
    range_by_idx: dict[int, dict[str, int]],
) -> tuple[list[dict[str, Any]], list[dict[str, Any]]]:
    student_run_roles = collect_roles_by_layer(student_profile)["run"]
    roles: set[str] = set()
    for block in template_profile.get("blocks") or []:
        if not isinstance(block, dict) or block.get("type") != "paragraph":
            continue
        if paragraph_is_copy_region(block):
            continue
        for run in labeled_runs(block):
            role = run_role(run)
            if role in SKIP_ROLES or is_copy_region_role(role):
                continue
            if role not in student_run_roles:
                continue
            roles.add(role)
    samples: list[dict[str, Any]] = []
    skipped: list[dict[str, Any]] = []
    for role in sorted(roles):
        proto = pick_character_prototype_run(template_profile, role)
        if proto is None:
            skipped.append({"role": character_style_role(role), "reason": "no text run sample"})
            continue
        block, run = proto
        para_idx = block.get("para_idx")
        if not isinstance(para_idx, int):
            skipped.append({"role": character_style_role(role), "reason": "missing para_idx"})
            continue
        rng = range_by_idx.get(para_idx)
        abs_rng = absolute_run_range(rng, run) if rng else None
        if abs_rng is None:
            skipped.append({"role": character_style_role(role), "reason": "run range not in template snapshot"})
            continue
        samples.append(
            {
                "role": character_style_role(role),
                "business_role": role,
                "style_type": "character",
                "source_para_idx": para_idx,
                "source_range": abs_rng,
                "source_block_id": block.get("block_id"),
                "text": str(run.get("text") or "")[:80],
                "used_by_student": True,
                "sample_blank": False,
            }
        )
    return samples, skipped
def pick_table_samples(
    template_profile: dict[str, Any],
    student_profile: dict[str, Any],
    template_file_id: str,
) -> tuple[list[dict[str, Any]], list[dict[str, Any]]]:
    student_roles = {
        str(block.get("role") or "").strip()
        for block in student_profile.get("blocks") or []
        if isinstance(block, dict) and block.get("type") == "table"
    }
    grouped: dict[str, list[dict[str, Any]]] = {}
    for block in template_profile.get("blocks") or []:
        if not isinstance(block, dict) or block.get("type") != "table":
            continue
        role = str(block.get("role") or "").strip()
        if role in SKIP_ROLES:
            continue
        if is_copy_region_role(role):
            continue
        grouped.setdefault(role, []).append(block)
    listed = mcp("doc_list_tables", {"file_id": template_file_id}) if grouped else {}
    samples: list[dict[str, Any]] = []
    skipped: list[dict[str, Any]] = []
    for role, blocks in grouped.items():
        if role not in student_roles:
            skipped.append({"role": role, "reason": "student did not label this table role"})
            continue
        chosen = blocks[0]
        found = find_listed_table(
            listed,
            str(chosen.get("table_id") or ""),
            table_idx=chosen.get("table_idx"),
        )
        if found is None:
            skipped.append({"role": role, "reason": "template table not listed"})
            continue
        rng = listed_table_source_range(found)
        if rng is None:
            skipped.append({"role": role, "reason": "no source_range for template table"})
            continue
        samples.append(
            {
                "role": role,
                "style_type": "table",
                "source_table_idx": chosen.get("table_idx"),
                "snapshot_table_id": chosen.get("table_id"),
                "source_table_id": found.get("table_id") or chosen.get("table_id"),
                "source_range": rng,
                "used_by_student": role in student_roles,
            }
        )
    samples.sort(key=lambda item: item["role"])
    return samples, skipped
def paragraph_style_from_query(data: dict[str, Any]) -> dict[str, Any]:
    out: dict[str, Any] = {}
    if "alignment" in data:
        out["alignment"] = data["alignment"]
    if "outline_lvl" in data:
        out["outline_lvl"] = int(data["outline_lvl"])
    for key in (
        "first_line_indent",
        "first_line_indent_chars",
        "left_indent",
        "right_indent",
        "hanging_indent",
        "hanging_indent_chars",
        "spacing_before",
        "spacing_after",
        "line_spacing",
        "line_spacing_rule",
    ):
        if key in data:
            out[key] = data[key]
    for key in (
        "keep_with_next",
        "keep_together",
        "page_break_before",
        "widow_control",
        "snap_to_grid",
        "adjust_right_indent",
    ):
        if key in data:
            out[key] = bool(data[key])
    if "tab_stops" in data:
        out["tab_stops"] = [
            {
                "position_pt": tab.get("position_pt", 0),
                "alignment": tab.get("alignment", "left"),
                "leader": tab.get("leader", "spaces"),
            }
            for tab in data.get("tab_stops") or []
        ]
    if data.get("is_numbering") or data.get("numbering_type") or data.get("num_id"):
        numbering_lvl = data.get("numbering_lvl")
        if isinstance(numbering_lvl, int) and numbering_lvl > 0:
            out["numbering_lvl"] = numbering_lvl
        definition = data.get("numbering_definition")
        if isinstance(definition, dict) and definition:
            out["numbering_definition"] = definition
        else:
            numbering_type = data.get("numbering_type")
            if isinstance(numbering_type, str) and numbering_type.strip():
                out["numbering_type"] = numbering_type
        source_id = data.get("numbering_source_id", data.get("num_id"))
        if isinstance(source_id, int) and source_id > 0:
            out["numbering_source_id"] = str(source_id)
        elif isinstance(source_id, str) and source_id.strip() and source_id.strip() != "0":
            out["numbering_source_id"] = source_id.strip()
    return out
def run_style_from_query(data: dict[str, Any]) -> dict[str, Any]:
    out: dict[str, Any] = {}
    for key in (
        "bold",
        "italic",
        "underline",
        "underline_style",
        "underline_color",
        "strikethrough",
        "double_strike",
        "small_caps",
        "color",
        "background_color",
        "highlight",
        "font_size",
        "font_family",
        "font_ascii",
        "font_east_asia",
        "vertical_align",
    ):
        if key in data:
            out[key] = data[key]
    return out
def snapshot_block_for_range(
    content: dict[str, Any], rng: dict[str, Any]
) -> dict[str, Any] | None:
    begin = int(rng.get("begin", rng.get("start", -1)))
    for block in content_blocks(content):
        if not isinstance(block, dict) or str(block.get("type") or "paragraph") != "paragraph":
            continue
        block_range = block.get("range") if isinstance(block.get("range"), dict) else {}
        start = int(block_range.get("start", block.get("idx", block.get("para_begin", -1))))
        end = int(block_range.get("end", block.get("end_idx", start)))
        if start <= begin < end:
            return block
    return None
def paragraph_style_from_snapshot(
    content: dict[str, Any], rng: dict[str, Any]
) -> dict[str, Any]:
    block = snapshot_block_for_range(content, rng)
    if not block:
        return {}
    para = block.get("para")
    if not isinstance(para, dict):
        para = block.get("paragraph")
    if not isinstance(para, dict):
        return {}
    flat: dict[str, Any] = {
        key: para[key]
        for key in (
            "alignment",
            "outline_lvl",
            "keep_with_next",
            "keep_together",
            "page_break_before",
            "widow_control",
            "snap_to_grid",
            "adjust_right_indent",
            "tab_stops",
        )
        if key in para
    }
    indent = para.get("indent")
    if isinstance(indent, dict):
        for source, target in (
            ("first_line_pt", "first_line_indent"),
            ("first_line_chars", "first_line_indent_chars"),
            ("left_pt", "left_indent"),
            ("right_pt", "right_indent"),
            ("hanging_pt", "hanging_indent"),
            ("hanging_chars", "hanging_indent_chars"),
        ):
            if source in indent:
                flat[target] = indent[source]
    spacing = para.get("spacing")
    if isinstance(spacing, dict):
        for source, target in (
            ("before_pt", "spacing_before"),
            ("after_pt", "spacing_after"),
            ("line", "line_spacing"),
            ("line_rule", "line_spacing_rule"),
        ):
            if source in spacing:
                flat[target] = spacing[source]
    numbering = para.get("numbering")
    if isinstance(numbering, dict):
        flat["is_numbering"] = True
        flat["numbering_lvl"] = numbering.get("level")
        flat["num_id"] = numbering.get("num_id")
        flat["numbering_source_id"] = numbering.get(
            "numbering_source_id", numbering.get("num_id")
        )
        if isinstance(numbering.get("numbering_definition"), dict):
            flat["numbering_definition"] = numbering["numbering_definition"]
        elif numbering.get("numbering_type"):
            flat["numbering_type"] = numbering["numbering_type"]
    return paragraph_style_from_query(flat)
def run_style_from_snapshot(
    content: dict[str, Any], rng: dict[str, Any]
) -> dict[str, Any]:
    block = snapshot_block_for_range(content, rng)
    if not block:
        return {}
    block_range = block.get("range") if isinstance(block.get("range"), dict) else {}
    block_start = int(block_range.get("start", block.get("idx", block.get("para_begin", 0))))
    begin = int(rng.get("begin", rng.get("start", block_start)))
    relative = begin - block_start
    fallback: dict[str, Any] | None = None
    for run in block.get("runs") or []:
        if not isinstance(run, dict) or str(run.get("type") or "text") != "text":
            continue
        prop = run.get("rpr")
        if not isinstance(prop, dict):
            prop = run.get("text_property")
        if not isinstance(prop, dict):
            prop = run.get("text_property_explicit")
        if not isinstance(prop, dict):
            continue
        if fallback is None:
            fallback = prop
        run_range = run.get("range") if isinstance(run.get("range"), dict) else {}
        start = int(run_range.get("start", -1))
        end = int(run_range.get("end", -1))
        if start <= relative < end or start <= begin < end:
            fallback = prop
            break
    if not fallback:
        return {}
    flat = dict(fallback)
    if "font_size" not in flat and "font_size_pt" in flat:
        flat["font_size"] = flat["font_size_pt"]
    underline = flat.get("underline")
    if isinstance(underline, dict):
        flat["underline"] = True
        if underline.get("style"):
            flat["underline_style"] = underline["style"]
        if underline.get("color"):
            flat["underline_color"] = underline["color"]
    return run_style_from_query(flat)
def merge_style_dicts(base: dict[str, Any], overlay: Any) -> dict[str, Any]:
    out = dict(base)
    if isinstance(overlay, dict):
        out.update(overlay)
    return out
def _paragraph_pstyle(block: dict[str, Any]) -> str:
    para = block.get("paragraph") or block.get("para") or {}
    return str(
        para.get("pstyle") or para.get("style") or para.get("p_style") or block.get("pstyle") or ""
    ).strip()
def _run_rstyle(slot: dict[str, Any]) -> str:
    return str(slot.get("rstyle") or slot.get("r_style") or "").strip()
def apply_template_doc_defaults(
    *,
    student_file_id: str,
    template_file_id: str,
    spec_doc_defaults: dict[str, Any] | None = None,
) -> dict[str, Any]:
    overlay = doc_defaults_json_to_set_payload(spec_doc_defaults or {})
    overlay.pop("page_style", None)
    print(
        "[doc-default] apply theme_font_scheme + docDefaults from template "
        f"overlay={sorted(overlay)}",
        flush=True,
    )
    result = mcp(
        "doc_set_document_style",
        {
            "file_id": student_file_id,
            "theme_source_file_id": template_file_id,
            "doc_defaults_source_file_id": template_file_id,
            **overlay,
        },
    )
    return {"ok": True, "overlay": overlay, "receipt": result}
_DOC_SET_LINE_RULE = {"auto": 1, "exact": 2, "atLeast": 3, "at_least": 3}
def doc_defaults_json_to_set_payload(doc_defaults: dict[str, Any]) -> dict[str, Any]:
    payload: dict[str, Any] = {}
    raw_text = doc_defaults.get("default_text_style")
    if isinstance(raw_text, dict) and raw_text:
        text_style = normalize_run_style(raw_text)
        if text_style:
            payload["default_text_style"] = text_style
    raw_para = doc_defaults.get("default_paragraph_style")
    if isinstance(raw_para, dict) and raw_para:
        norm = normalize_paragraph_style(raw_para)
        paragraph_style: dict[str, Any] = {}
        alignment = norm.get("alignment")
        if isinstance(alignment, str) and alignment.strip():
            paragraph_style["jc"] = alignment.strip()
        for key in (
            "first_line_indent",
            "left_indent",
            "right_indent",
            "hanging_indent",
            "spacing_before",
            "spacing_after",
            "keep_with_next",
            "keep_together",
            "widow_control",
            "page_break_before",
        ):
            if key in norm:
                paragraph_style[key] = norm[key]
        if "first_line_indent_chars" in norm:
            paragraph_style["first_line_indent_chars"] = norm["first_line_indent_chars"]
        line = norm.get("line_spacing")
        rule = norm.get("line_spacing_rule")
        if line is not None:
            paragraph_style["line_spacing"] = line
        if isinstance(rule, str):
            mapped = _DOC_SET_LINE_RULE.get(rule)
            if mapped is not None:
                paragraph_style["line_spacing_rule"] = mapped
        elif isinstance(rule, int):
            paragraph_style["line_spacing_rule"] = rule
        if paragraph_style:
            payload["default_paragraph_style"] = paragraph_style
    page_style = doc_defaults.get("page_style")
    if isinstance(page_style, dict) and page_style:
        payload["page_style"] = page_style
    return payload
def apply_doc_defaults_from_json(
    *,
    student_file_id: str,
    doc_defaults: dict[str, Any],
    skip_page_style: bool = False,
) -> dict[str, Any]:
    payload = doc_defaults_json_to_set_payload(doc_defaults)
    deferred_page_style = payload.pop("page_style", None) if skip_page_style else None
    if not payload:
        reason = (
            "page_style deferred to section apply"
            if deferred_page_style
            else "empty doc_defaults.json"
        )
        print(f"[doc-default] {reason}", flush=True)
        return {
            "ok": True,
            "skipped": True,
            "reason": reason,
            "deferred_page_style": deferred_page_style,
        }
    print(
        "[doc-default] apply from doc_defaults.json "
        f"text={sorted((payload.get('default_text_style') or {}).keys())} "
        f"paragraph={sorted((payload.get('default_paragraph_style') or {}).keys())} "
        f"page={sorted((payload.get('page_style') or {}).keys())}",
        flush=True,
    )
    result = mcp("doc_set_document_style", {"file_id": student_file_id, **payload})
    return {
        "ok": True,
        "payload": payload,
        "receipt": result,
        "deferred_page_style": deferred_page_style,
    }
def extra_template_roles_from_role_format(
    role_format: dict[str, Any] | None,
    student_profile: dict[str, Any],
    *,
    table_source_style_names: set[str] | None = None,
) -> dict[str, set[str]]:
    extra: dict[str, set[str]] = {
        "paragraph": set(),
        "run": set(),
        "table": set(),
        "image": set(),
        "cell": set(),
        "footnote": set(),
        "endnote": set(),
    }
    student = collect_roles_by_layer(student_profile)
    for role in student["table"]:
        if role in (table_source_style_names or set()):
            extra["table"].add(role)
    for spec in load_role_format_roles(role_format):
        role = str(spec.get("role") or "").strip()
        if not role or is_skip_role(role) or is_copy_region_role(role):
            continue
        format_strategy = str(spec.get("format_strategy") or "")
        is_explicit = format_strategy == "explicit"
        has_paragraph = isinstance(spec.get("paragraph_style"), dict) and bool(spec.get("paragraph_style"))
        has_run = isinstance(spec.get("run_style"), dict) and bool(spec.get("run_style"))
        has_table = isinstance(spec.get("table_style"), dict) and bool(spec.get("table_style"))
        has_note_overlay = bool(has_paragraph or has_run)
        if role == "脚注正文" and has_note_overlay and role in student.get("footnote", set()):
            extra["footnote"].add(role)
        if role == "尾注正文" and has_note_overlay and role in student.get("endnote", set()):
            extra["endnote"].add(role)
        if is_explicit and (has_paragraph or has_run):
            for layer in ("paragraph", "run", "cell", "image"):
                if role in student.get(layer, set()):
                    extra[layer].add(role)
        if (is_explicit or not format_strategy) and has_table and role in student["table"]:
            extra["table"].add(role)
    return extra
def ensure_explicit_samples_from_role_spec(
    samples: list[dict[str, Any]],
    table_samples: list[dict[str, Any]],
    student_profile: dict[str, Any],
    role_format: dict[str, Any] | None,
) -> None:
    student = collect_roles_by_layer(student_profile)
    def has_sample(role: str, style_type: str) -> bool:
        collection = table_samples if style_type == "table" else samples
        return any(
            (style_type == "table" or str(item.get("style_type") or "paragraph") == style_type)
            and role in sample_role_keys(item)
            for item in collection
        )
    for spec in load_role_format_roles(role_format):
        role = str(spec.get("role") or "").strip()
        if (
            not role
            or str(spec.get("format_strategy") or "") != "explicit"
            or is_skip_role(role)
            or is_copy_region_role(role)
        ):
            continue
        paragraph_style = normalize_paragraph_style(spec.get("paragraph_style"))
        run_style = normalize_run_style(spec.get("run_style"))
        table_style = spec.get("table_style") if isinstance(spec.get("table_style"), dict) else {}
        if role in student["table"] and table_style and not has_sample(role, "table"):
            table_samples.append(
                {
                    "role": role,
                    "style_type": "table",
                    "mode": "explicit",
                    "table_style": table_style,
                    "used_by_student": True,
                    "from_role_spec": True,
                }
            )
            print(f"[register] table {role!r} from role_spec explicit", flush=True)
        if (
            role in (student["paragraph"] | student["cell"] | student["image"])
            and (paragraph_style or run_style)
            and not has_sample(role, "paragraph")
        ):
            samples.append(
                {
                    "role": role,
                    "style_type": "paragraph",
                    "include_run_style": True,
                    "mode": "explicit",
                    "paragraph_style": paragraph_style,
                    "run_style": run_style,
                    "used_by_student": True,
                    "from_role_spec": True,
                }
            )
            print(f"[register] sample {role!r} from role_spec explicit", flush=True)
        if role in student["run"] and run_style and not has_sample(role, "character"):
            samples.append(
                {
                    "role": character_style_role(role),
                    "business_role": role,
                    "style_type": "character",
                    "mode": "explicit",
                    "run_style": run_style,
                    "used_by_student": True,
                    "from_role_spec": True,
                }
            )
            print(f"[register] run {role!r} from role_spec explicit", flush=True)
def ensure_note_samples_from_role_spec(
    samples: list[dict[str, Any]],
    student_profile: dict[str, Any],
    role_format: dict[str, Any] | None,
) -> None:
    have = {
        str(item.get("role") or "")
        for item in samples
        if str(item.get("style_type") or "paragraph") == "paragraph"
    }
    student = collect_roles_by_layer(student_profile)
    for spec in load_role_format_roles(role_format):
        role = str(spec.get("role") or "").strip()
        if role not in {"脚注正文", "尾注正文"} or role in have:
            continue
        layer = "footnote" if role == "脚注正文" else "endnote"
        if role not in student.get(layer, set()):
            continue
        paragraph_style = normalize_paragraph_style(spec.get("paragraph_style"))
        run_style = normalize_run_style(spec.get("run_style"))
        if not paragraph_style and not run_style:
            continue
        samples.append(
            {
                "role": role,
                "style_type": "paragraph",
                "include_run_style": True,
                "mode": "explicit",
                "paragraph_style": paragraph_style,
                "run_style": run_style,
                "used_by_student": True,
                "from_role_spec": True,
            }
        )
        have.add(role)
        print(f"[register] sample {role!r} from role_spec explicit", flush=True)
def apply_matching_table_source_styles(
    *,
    table_samples: list[dict[str, Any]],
    student_profile: dict[str, Any],
    table_source_style_names: set[str],
) -> None:
    student_table_roles = collect_roles_by_layer(student_profile)["table"]
    for role in sorted(student_table_roles & table_source_style_names):
        hits = [
            item
            for item in table_samples
            if str(item.get("style_type") or "") == "table"
            and str(item.get("role") or "") == role
        ]
        if not hits:
            hits = [{"role": role, "style_type": "table", "used_by_student": True}]
            table_samples.extend(hits)
        for item in hits:
            item.pop("source_range", None)
            item.pop("table_style", None)
            item["source_style_name"] = role
            item["clone_source_style"] = True
            item.pop("mode", None)
        print(f"[register] table role {role!r} matches source DOCX table style; clone raw style", flush=True)
def attach_sample_pstyles(samples: list[dict[str, Any]], template_content: dict[str, Any]) -> None:
    by_idx: dict[int, dict[str, Any]] = {}
    for block in content_blocks(template_content):
        para_idx = block.get("para_idx")
        if isinstance(para_idx, int):
            by_idx[para_idx] = block
    for item in samples:
        if str(item.get("style_type") or "paragraph") != "paragraph":
            continue
        if str(item.get("source_pstyle") or item.get("source_style_name") or "").strip():
            continue
        block = by_idx.get(item.get("source_para_idx"))
        if not isinstance(block, dict):
            continue
        name = _paragraph_pstyle(block)
        if name:
            item["source_pstyle"] = name
def _paragraph_register_entry(item: dict[str, Any]) -> dict[str, Any]:
    entry: dict[str, Any] = {"role": item["role"], "style_type": "paragraph"}
    if isinstance(item.get("paragraph_style"), dict) and "source_range" not in item:
        entry["paragraph_style"] = item["paragraph_style"]
        entry["run_style"] = item.get("run_style") if isinstance(item.get("run_style"), dict) else {}
        return entry
    rng = item["source_range"]
    if "sample_blank" in item:
        blank = bool(item.get("sample_blank"))
    else:
        blank = not str(item.get("text") or "").strip()
    pstyle_only = blank or item.get("include_run_style") is False
    if pstyle_only:
        raise RuntimeError(
            f"paragraph-only sample {item['role']!r} was not materialized from template snapshot"
        )
    else:
        entry["source_file_id"] = item["source_file_id"]
        entry["source_range"] = rng
    return entry
def materialize_paragraph_only_samples(
    samples: list[dict[str, Any]], template_content: dict[str, Any]
) -> None:
    for item in samples:
        if str(item.get("style_type") or "paragraph") != "paragraph":
            continue
        rng = item.get("source_range")
        if not isinstance(rng, dict):
            continue
        blank = bool(item.get("sample_blank")) if "sample_blank" in item else not str(
            item.get("text") or ""
        ).strip()
        if not blank and item.get("include_run_style") is not False:
            continue
        item["paragraph_style"] = paragraph_style_from_snapshot(template_content, rng)
        item["run_style"] = {}
        item.pop("source_range", None)
        item["mode"] = "explicit"
        item["role_format_mode"] = "explicit_paragraph_sample"
        reason = "blank" if blank else "pstyle-only (run roles present)"
        print(
            f"[register] {reason} {item['role']!r} snapshot pPr -> explicit empty run_style",
            flush=True,
        )
def _character_register_entry(item: dict[str, Any]) -> dict[str, Any]:
    if isinstance(item.get("run_style"), dict) and "source_range" not in item:
        return {
            "role": item["role"],
            "style_type": "character",
            "run_style": item["run_style"],
        }
    rng = item["source_range"]
    begin, end = rng.get("begin"), rng.get("end")
    if not isinstance(begin, int) or not isinstance(end, int) or end <= begin:
        raise RuntimeError(f"character sample invalid source_range={rng!r}")
    source_file_id = str(item.get("source_file_id") or "").strip()
    if not source_file_id:
        raise RuntimeError("character sample missing source_file_id")
    return {
        "role": item["role"],
        "style_type": "character",
        "source_file_id": source_file_id,
        "source_range": {"begin": begin, "end": end},
    }
def build_register_style_entries(
    samples: list[dict[str, Any]], table_samples: list[dict[str, Any]]
) -> tuple[list[dict[str, Any]], list[dict[str, Any]]]:
    styles: list[dict[str, Any]] = []
    failed: list[dict[str, Any]] = []
    seen: set[tuple[str, str]] = set()
    for item in samples:
        role = str(item.get("role") or "")
        style_type = str(item.get("style_type") or "paragraph")
        key = (role, style_type)
        if key in seen:
            continue
        try:
            if style_type == "character":
                styles.append(_character_register_entry(item))
            else:
                styles.append(_paragraph_register_entry(item))
            seen.add(key)
        except Exception as exc:
            failed.append({"role": role, "reason": str(exc)})
            print(f"[register] build entry failed {role!r}: {exc}", flush=True)
    for item in table_samples:
        role = str(item.get("role") or "")
        try:
            styles.append(_table_register_entry(item))
        except Exception as exc:
            failed.append({"role": role, "reason": str(exc)})
            print(f"[register] build entry failed {role!r}: {exc}", flush=True)
    return styles, failed
def _table_register_entry(item: dict[str, Any]) -> dict[str, Any]:
    if isinstance(item.get("table_style"), dict) and "source_range" not in item:
        return {
            "role": item["role"],
            "style_type": "table",
            "table_style": item["table_style"],
        }
    rng = item.get("source_range")
    if not isinstance(rng, dict):
        raise RuntimeError("table sample missing source_range")
    begin, end = rng.get("begin"), rng.get("end")
    if not isinstance(begin, int) or not isinstance(end, int) or end <= begin:
        raise RuntimeError(f"table sample invalid source_range={rng!r}")
    source_file_id = str(item.get("source_file_id") or "").strip()
    if not source_file_id:
        raise RuntimeError("table sample missing source_file_id")
    return {
        "role": item["role"],
        "style_type": "table",
        "source_file_id": source_file_id,
        "source_range": {"begin": begin, "end": end},
    }
def _coalesce_register_styles(styles: list[dict[str, Any]]) -> list[dict[str, Any]]:
    out: list[dict[str, Any]] = []
    by_key: dict[tuple[str, str], dict[str, Any]] = {}
    for raw in styles:
        entry = dict(raw)
        key = (str(entry.get("role") or ""), str(entry.get("style_type") or ""))
        existing = by_key.get(key)
        if existing is None:
            roles = entry.get("_business_roles")
            entry["_business_roles"] = list(roles) if isinstance(roles, list) else [key[0]]
            entry["_style_name"] = str(entry.get("_style_name") or key[0])
            by_key[key] = entry
            out.append(entry)
            continue
        wire_existing = {k: v for k, v in existing.items() if not k.startswith("_")}
        wire_entry = {k: v for k, v in entry.items() if not k.startswith("_")}
        if wire_existing != wire_entry:
            raise RuntimeError(
                f"same Word style {key[0]!r} has conflicting registration properties"
            )
        for role in entry.get("_business_roles") or [key[0]]:
            if role not in existing["_business_roles"]:
                existing["_business_roles"].append(role)
    return out
def _restore_business_roles(
    result: dict[str, Any], styles: list[dict[str, Any]]
) -> dict[str, Any]:
    mappings: dict[tuple[str, str], tuple[list[str], str]] = {}
    for entry in styles:
        register_role = str(entry.get("role") or "").strip()
        style_type = str(entry.get("style_type") or "").strip()
        roles = [
            str(role).strip()
            for role in entry.get("_business_roles") or [register_role]
            if str(role).strip()
        ]
        mappings[(register_role, style_type)] = (
            roles,
            str(entry.get("_style_name") or register_role),
        )
    registered: list[dict[str, Any]] = []
    role_style: dict[str, Any] = {}
    for raw in result.get("registered_styles") or []:
        if not isinstance(raw, dict):
            continue
        register_role = str(raw.get("role") or "").strip()
        style_type = str(raw.get("style_type") or "").strip()
        roles, style_name = mappings.get(
            (register_role, style_type), ([register_role], register_role)
        )
        for business_role in roles:
            item = dict(raw)
            item["role"] = business_role
            item["style_name"] = style_name
            registered.append(item)
            role_style[business_role] = item.get("style_id") or ""
    compact = result.get("role_style_receipt")
    if isinstance(compact, dict):
        for register_role, style_id in compact.items():
            matched = [
                value
                for (name, _style_type), value in mappings.items()
                if name == register_role
            ]
            if not matched:
                role_style[str(register_role)] = style_id
                continue
            for roles, _style_name in matched:
                for business_role in roles:
                    role_style[business_role] = style_id
    normalized = dict(result)
    normalized["registered_styles"] = registered
    normalized["registered_count"] = len(registered)
    normalized["role_style_receipt"] = role_style
    return normalized
def _call_register(file_id: str, styles: list[dict[str, Any]]) -> dict[str, Any]:
    wire_styles = [{k: v for k, v in entry.items() if not k.startswith("_")} for entry in styles]
    result = mcp("doc_register_named_styles", {"file_id": file_id, "styles": wire_styles})
    if not isinstance(result, dict):
        raise RuntimeError(f"doc_register_named_styles unexpected result: {result!r}")
    if result.get("registered_styles") is None and result.get("role_style_receipt") is None:
        raise RuntimeError(f"doc_register_named_styles missing receipt: {result!r}")
    return _restore_business_roles(result, styles)
def merge_register_receipts(receipts: list[dict[str, Any]]) -> dict[str, Any]:
    registered: list[dict[str, Any]] = []
    role_style: dict[str, Any] = {}
    for receipt in receipts:
        for item in receipt.get("registered_styles") or []:
            if not isinstance(item, dict):
                continue
            registered.append(item)
            role = str(item.get("role") or "").strip()
            if role:
                role_style[role] = item.get("style_id") or role_style.get(role, "")
        compact = receipt.get("role_style_receipt")
        if isinstance(compact, dict):
            for role, style_id in compact.items():
                if isinstance(role, str) and role:
                    role_style[role] = style_id
    return {
        "message": "register_named_styles ok",
        "registered_count": len(registered),
        "role_style_receipt": role_style,
        "registered_styles": registered,
        "mode": "one_by_one",
    }
def try_mcp_register(
    file_id: str, samples: list[dict[str, Any]], table_samples: list[dict[str, Any]]
) -> dict[str, Any] | None:
    styles, build_failed = build_register_style_entries(samples, table_samples)
    styles = _coalesce_register_styles(styles)
    if not styles:
        return None
    try:
        result = _call_register(file_id, styles)
        result["mode"] = "batch"
        result["failed_styles"] = list(build_failed)
        return result
    except Exception as exc:
        print(f"[register] batch failed n={len(styles)}: {exc}", flush=True)
        print("[register] retry one-by-one", flush=True)
    receipts: list[dict[str, Any]] = []
    failed = list(build_failed)
    for entry in styles:
        role = str(entry.get("role") or "")
        try:
            one = _call_register(file_id, [entry])
            receipts.append(one)
            print(f"[register] one-by-one ok {role!r}", flush=True)
        except Exception as one_exc:
            failed.append({"role": role, "reason": str(one_exc)})
            print(f"[register] one-by-one failed {role!r}: {one_exc}", flush=True)
    if not receipts:
        return None
    merged = merge_register_receipts(receipts)
    merged["failed_styles"] = failed
    return merged
def table_role_receipt(receipt: dict[str, Any]) -> dict[str, dict[str, str]]:
    out: dict[str, dict[str, str]] = {}
    for item in receipt.get("registered_styles") or []:
        if not isinstance(item, dict):
            continue
        if str(item.get("style_type") or "") != "table":
            continue
        role = str(item.get("role") or "").strip()
        style_id = str(item.get("style_id") or "").strip()
        if role:
            style_name = str(item.get("style_name") or role).strip()
            out[role] = {"role": role, "style_id": style_id, "style_name": style_name}
    compact = receipt.get("role_style_receipt")
    if isinstance(compact, dict):
        for role, style_id in compact.items():
            if role in out or not isinstance(role, str):
                continue
            continue
    return out
def receipt_table_style(receipt: dict[str, Any], role: str) -> dict[str, Any]:
    items = receipt.get("registered_styles") or []
    if not isinstance(items, list):
        return {}
    for item in items:
        if not isinstance(item, dict):
            continue
        if str(item.get("style_type") or "") != "table":
            continue
        if str(item.get("role") or "").strip() != role:
            continue
        table_style = item.get("table_style")
        return table_style if isinstance(table_style, dict) else {}
    return {}
def receipt_table_mode(receipt: dict[str, Any], role: str) -> str:
    for item in receipt.get("registered_styles") or []:
        if not isinstance(item, dict):
            continue
        if str(item.get("style_type") or "") != "table":
            continue
        if str(item.get("role") or "").strip() == role:
            return str(item.get("mode") or "").strip()
    return ""
def table_style_has_borders(table_style: dict[str, Any]) -> bool:
    if not isinstance(table_style, dict) or not table_style:
        return False
    for key in ("borders",):
        borders = table_style.get(key)
        if isinstance(borders, dict) and borders:
            return True
    first_row = table_style.get("first_row")
    if isinstance(first_row, dict):
        borders = first_row.get("borders")
        if isinstance(borders, dict) and borders:
            return True
    last_row = table_style.get("last_row")
    if isinstance(last_row, dict):
        borders = last_row.get("borders")
        if isinstance(borders, dict) and borders:
            return True
    return False
def fill_receipt_table_styles(receipt: dict[str, Any], table_samples: list[dict[str, Any]]) -> None:
    by_role = {
        str(item.get("role") or ""): item.get("table_style")
        for item in table_samples
        if isinstance(item.get("table_style"), dict) and item.get("table_style")
    }
    if not by_role:
        return
    for item in receipt.get("registered_styles") or []:
        if not isinstance(item, dict):
            continue
        if str(item.get("style_type") or "") != "table":
            continue
        role = str(item.get("role") or "")
        current = item.get("table_style")
        if isinstance(current, dict) and table_style_has_borders(current):
            continue
        overlay = by_role.get(role)
        if not isinstance(overlay, dict):
            continue
        item["table_style"] = overlay
        print(f"[register] fill receipt table_style for {role!r} from role_spec", flush=True)
def _cell_border_spec(raw: Any) -> dict[str, Any] | None:
    if not isinstance(raw, dict):
        return None
    out: dict[str, Any] = {}
    style = raw.get("style")
    if isinstance(style, str) and style:
        out["style"] = style
    color = raw.get("color")
    if isinstance(color, str) and color:
        out["color"] = color
    size = raw.get("size")
    if isinstance(size, bool):
        pass
    elif isinstance(size, int):
        out["size"] = size
    elif isinstance(size, float):
        out["size"] = int(size)
    return out or None
def _cell_borders_payload(raw: Any) -> dict[str, Any] | None:
    if not isinstance(raw, dict):
        return None
    out: dict[str, Any] = {}
    for side in ("top", "left", "bottom", "right"):
        spec = _cell_border_spec(raw.get(side))
        if spec:
            out[side] = spec
    return out or None
def _listed_table_rc(listed_table: dict[str, Any]) -> tuple[int, int]:
    rows = int(listed_table.get("row_count") or 0)
    cols = int(listed_table.get("col_count") or 0)
    if rows > 0 and cols > 0:
        return rows, cols
    max_r = 0
    max_c = 0
    for cell in listed_table.get("editable_cells") or []:
        if not isinstance(cell, dict):
            continue
        max_r = max(max_r, int(cell.get("row") or 0))
        max_c = max(max_c, int(cell.get("col") or 0))
    return max_r, max_c
def _listed_editable_rc(listed_table: dict[str, Any]) -> list[tuple[int, int]]:
    seen: set[tuple[int, int]] = set()
    out: list[tuple[int, int]] = []
    for cell in listed_table.get("editable_cells") or []:
        if not isinstance(cell, dict):
            continue
        row = int(cell.get("row") or 0)
        col = int(cell.get("col") or 0)
        if row < 1 or col < 1 or (row, col) in seen:
            continue
        seen.add((row, col))
        out.append((row, col))
    if out:
        return out
    rows, cols = _listed_table_rc(listed_table)
    return [(row, col) for row in range(1, rows + 1) for col in range(1, cols + 1)]
def table_style_direct_cell_entries(
    listed_table: dict[str, Any],
    table_style: dict[str, Any],
) -> list[dict[str, Any]]:
    coords = _listed_editable_rc(listed_table)
    if not coords:
        return []
    rows, _cols = _listed_table_rc(listed_table)
    first_borders = _cell_borders_payload((table_style.get("first_row") or {}).get("borders"))
    last_borders = _cell_borders_payload((table_style.get("last_row") or {}).get("borders"))
    v_align = table_style.get("v_align")
    v_align = v_align if isinstance(v_align, str) and v_align else ""
    cells: list[dict[str, Any]] = []
    for row, col in coords:
        prop: dict[str, Any] = {"background_color": ""}
        if v_align:
            prop["vertical_align"] = v_align
        if row == 1 and first_borders:
            prop["borders"] = first_borders
        elif rows > 1 and row == rows and last_borders:
            prop["borders"] = last_borders
        cells.append({"row": row, "col": col, "property": prop})
    return cells
def _row_height_spec_dxa(spec: Any) -> int:
    if not isinstance(spec, dict):
        return 0
    raw_value = spec.get("value")
    if isinstance(raw_value, bool):
        dxa = 0
    elif isinstance(raw_value, int):
        dxa = raw_value
    elif isinstance(raw_value, float):
        dxa = int(raw_value)
    else:
        dxa = 0
    return dxa if dxa >= 200 else 0
def apply_table_style_direct_look(
    *,
    student_file_id: str,
    table_id: str,
    listed_table: dict[str, Any],
    table_style: dict[str, Any],
) -> dict[str, Any]:
    out: dict[str, Any] = {"cells": None, "row_height": None}
    cells = table_style_direct_cell_entries(listed_table, table_style)
    if cells:
        print(
            f"[table] direct-look cells n={len(cells)} clear_shd first_row_borders="
            f"{bool((table_style.get('first_row') or {}).get('borders'))}",
            flush=True,
        )
        out["cells"] = mcp(
            "doc_set_table_cells",
            {"file_id": student_file_id, "table_id": table_id, "cells": cells},
        )
    rows, _cols = _listed_table_rc(listed_table)
    whole_dxa = _row_height_spec_dxa(table_style.get("row_height"))
    first_dxa = _row_height_spec_dxa((table_style.get("first_row") or {}).get("row_height"))
    last_dxa = _row_height_spec_dxa((table_style.get("last_row") or {}).get("row_height"))
    heights = [0] * rows
    if whole_dxa > 0 and rows > 0:
        heights = [whole_dxa] * rows
    elif rows > 0:
        if first_dxa > 0:
            heights[0] = first_dxa
        if last_dxa > 0:
            heights[-1] = last_dxa
    layout_args: dict[str, Any] = {
        "file_id": student_file_id,
        "table_id": table_id,
        "row_height_auto": True,
    }
    if any(h >= 200 for h in heights):
        layout_args["mode"] = "manual"
        layout_args["row_heights_dxa"] = heights
        print(f"[table] direct-look row_height auto then dxa={heights}", flush=True)
    else:
        print("[table] direct-look row_height auto (template unspecified)", flush=True)
    out["row_height"] = mcp("doc_set_table_properties", layout_args)
    return out
def pick_student_tables(
    student_profile: dict[str, Any],
    role_map: dict[str, dict[str, str]],
) -> tuple[list[dict[str, Any]], list[dict[str, Any]]]:
    targets: list[dict[str, Any]] = []
    skipped: list[dict[str, Any]] = []
    for block in student_profile.get("blocks") or []:
        if not isinstance(block, dict) or block.get("type") != "table":
            continue
        role = str(block.get("role") or "").strip()
        table_id = str(block.get("table_id") or "").strip()
        label = str(block.get("block_id") or table_id or f"table_idx={block.get('table_idx')}")
        if role in SKIP_ROLES:
            skipped.append({"block_id": label, "role": role, "reason": "skip role"})
            continue
        mapped = role_map.get(role)
        if mapped is None:
            skipped.append({"block_id": label, "role": role, "reason": "role not in table receipt"})
            continue
        targets.append(
            {
                "block_id": label,
                "role": role,
                "table_id": table_id,
                "table_idx": block.get("table_idx"),
                "style_name": mapped["style_name"],
                "style_id": mapped["style_id"],
                "cells": labeled_cells(block),
            }
        )
    return targets, skipped
def find_listed_table(
    listed: dict[str, Any] | list[Any],
    table_id: str,
    *,
    table_idx: int | None = None,
) -> dict[str, Any] | None:
    if isinstance(listed, list):
        listed = {"tables": listed}
    if not isinstance(listed, dict):
        listed = {}
    tables = [item for item in (listed.get("tables") or []) if isinstance(item, dict)]
    for item in tables:
        if table_id and str(item.get("table_id") or "") == table_id:
            return item
    if isinstance(table_idx, int):
        for item in tables:
            live_idx = item.get("table_idx")
            if live_idx == table_idx or live_idx == table_idx - 1:
                return item
        if 1 <= table_idx <= len(tables):
            return tables[table_idx - 1]
        if 0 <= table_idx < len(tables):
            return tables[table_idx]
    if len(tables) == 1:
        return tables[0]
    return None
def load_json(path: Path) -> dict[str, Any]:
    with path.open(encoding="utf-8") as handle:
        payload = json.load(handle)
    if not isinstance(payload, dict):
        raise RuntimeError(f"{path} must contain a JSON object")
    return payload
def write_json(path: Path, payload: dict[str, Any]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open("w", encoding="utf-8") as handle:
        json.dump(payload, handle, ensure_ascii=False, indent=2)
        handle.write("\n")
STAGE5_BACKUP_NAME = "student_copy.pre_stage5.docx"
def stage5_backup_path(artifact_dir: str | Path) -> Path:
    return Path(artifact_dir) / ".work" / STAGE5_BACKUP_NAME
STAGE5_DONE_NAME = "stage5_done"
def stage5_done_path(artifact_dir: str | Path) -> Path:
    return Path(artifact_dir) / ".work" / STAGE5_DONE_NAME
def backup_student_before_stage5(student_docx: str, artifact_dir: str) -> str:
    if not student_docx or not os.path.isfile(student_docx):
        raise RuntimeError(f"Stage 5 备份失败：找不到学生副本 {student_docx}")
    dest = stage5_backup_path(artifact_dir)
    dest.parent.mkdir(parents=True, exist_ok=True)
    shutil.copy2(student_docx, dest)
    print(
        f"[backup] pre_stage5={dest}（失败自动恢复；成功后修 json 再跑也用这份覆盖学生副本）",
        flush=True,
    )
    return str(dest)
def restore_student_from_stage5_backup(
    *,
    student_docx: str,
    backup_path: str,
    student_file_id: str = "",
) -> None:
    if not backup_path or not os.path.isfile(backup_path):
        print(f"[backup] 无备份可恢复 path={backup_path!r}", flush=True)
        return
    if student_file_id:
        close_file_doc(student_file_id, file_path=student_docx, force=True)
    elif student_docx:
        close_path_if_open(student_docx)
    shutil.copy2(backup_path, student_docx)
    print(f"[backup] restored {backup_path} -> {student_docx}", flush=True)
    open_file_doc(student_docx)
def content_blocks(content_doc: dict[str, Any]) -> list[dict[str, Any]]:
    blocks = (content_doc.get("content") or {}).get("blocks") or content_doc.get("blocks") or []
    return [block for block in blocks if isinstance(block, dict)]
def receipt_role_map(receipt: dict[str, Any]) -> dict[str, dict[str, str]]:
    out: dict[str, dict[str, str]] = {}
    items = receipt.get("registered_styles")
    if isinstance(items, list):
        for item in items:
            if not isinstance(item, dict):
                continue
            if str(item.get("style_type") or "paragraph") != "paragraph":
                continue
            role = str(item.get("role") or "").strip()
            style_id = str(item.get("style_id") or "").strip()
            if role:
                out[role] = {
                    "role": role,
                    "style_id": style_id,
                    "style_name": str(item.get("style_name") or role),
                }
    compact = receipt.get("role_style_receipt")
    character_roles = {
        str(item.get("role") or "").strip()
        for item in receipt.get("registered_styles") or []
        if isinstance(item, dict) and str(item.get("style_type") or "") == "character"
    }
    if isinstance(compact, dict):
        for role, style_id in compact.items():
            if not isinstance(role, str) or not role or role in character_roles:
                continue
            out.setdefault(
                role,
                {
                    "role": role,
                    "style_id": str(style_id or ""),
                    "style_name": role,
                },
            )
    if not out:
        raise RuntimeError("receipt has no paragraph registered_styles / role_style_receipt")
    return out
def receipt_character_role_map(receipt: dict[str, Any]) -> dict[str, dict[str, str]]:
    out: dict[str, dict[str, str]] = {}
    for item in receipt.get("registered_styles") or []:
        if not isinstance(item, dict):
            continue
        if str(item.get("style_type") or "") != "character":
            continue
        role = str(item.get("role") or "").strip()
        style_id = str(item.get("style_id") or "").strip()
        if role:
            out[role] = {
                "role": role,
                "style_id": style_id,
                "style_name": str(item.get("style_name") or role),
            }
    return out
def _shared_word_style_name(
    roles: dict[str, dict[str, Any]], group: list[str]
) -> str:
    for role in group:
        name = str(roles.get(role, {}).get("style_name") or "")
        if name and name not in group:
            return name
    for role in group:
        name = str(roles.get(role, {}).get("style_name") or "")
        if name:
            return name
    return group[0] if group else ""
def _canonical_business_role(
    roles: dict[str, dict[str, Any]], group: list[str]
) -> str:
    for role in group:
        name = str(roles.get(role, {}).get("style_name") or "")
        if name and name in group:
            return role
    return group[0] if group else ""
def role_style_map_from_receipt(receipt: dict[str, Any]) -> dict[str, Any]:
    roles: dict[str, dict[str, Any]] = {}
    for item in receipt.get("registered_styles") or []:
        if not isinstance(item, dict):
            continue
        role = str(item.get("role") or "").strip()
        if not role:
            continue
        style_type = str(item.get("style_type") or "paragraph")
        style_id = str(item.get("style_id") or "").strip()
        roles[role] = {
            "role": role,
            "style_id": style_id,
            "style_name": str(item.get("style_name") or role),
            "style_type": style_type,
        }
        if item.get("mode") == "copy_format":
            roles[role]["style_name"] = str(item.get("style_name") or "")
            for key in ("mode", "scope", "format_blob", "paragraph_overlay", "run_overlay"):
                roles[role][key] = item.get(key)
    compact = receipt.get("role_style_receipt")
    if isinstance(compact, dict):
        for role, style_id in compact.items():
            if not isinstance(role, str) or not role:
                continue
            sid = str(style_id or "").strip()
            if role in roles:
                if sid and not roles[role].get("style_id"):
                    roles[role]["style_id"] = sid
                continue
            roles[role] = {
                "role": role,
                "style_id": sid,
                "style_name": role,
                "style_type": "paragraph",
            }
    try:
        para_map = receipt_role_map(receipt)
    except RuntimeError:
        para_map = {}
    for role, info in para_map.items():
        dest = roles.setdefault(
            role,
            {
                "role": role,
                "style_id": info.get("style_id") or "",
                "style_name": info.get("style_name") or role,
                "style_type": "paragraph",
            },
        )
        if info.get("style_name"):
            dest["style_name"] = info["style_name"]
        if info.get("style_id") and not dest.get("style_id"):
            dest["style_id"] = info["style_id"]
    for role, info in table_role_receipt(receipt).items():
        dest = roles.setdefault(
            role,
            {
                "role": role,
                "style_id": info.get("style_id") or "",
                "style_name": info.get("style_name") or role,
                "style_type": "table",
            },
        )
        dest["style_type"] = "table"
        if info.get("style_id") and not dest.get("style_id"):
            dest["style_id"] = info["style_id"]
    by_id: dict[str, list[str]] = {}
    for role, info in roles.items():
        sid = str(info.get("style_id") or "").strip()
        if sid:
            by_id.setdefault(sid, []).append(role)
    merged_groups: list[dict[str, Any]] = []
    for sid, group in by_id.items():
        word_style_name = _shared_word_style_name(roles, group)
        if word_style_name:
            for role in group:
                roles[role]["style_name"] = word_style_name
        canonical_role = _canonical_business_role(roles, group)
        for role in group:
            roles[role]["canonical"] = role == canonical_role
            if role != canonical_role:
                roles[role]["merged_into"] = canonical_role
            else:
                roles[role].pop("merged_into", None)
        if len(group) > 1:
            merged_groups.append(
                {
                    "style_id": sid,
                    "canonical_role": canonical_role,
                    "roles": group,
                }
            )
    return {"roles": roles, "merged_groups": merged_groups}
def resolve_style_role(role: str, role_map: dict[str, dict[str, str]], aliases: dict[str, str]) -> str | None:
    if role in role_map:
        return role
    alias = aliases.get(role)
    if alias and alias in role_map:
        return alias
    return None
def _brief_style_results(label: str, style_results: dict[str, Any] | None) -> str:
    if not style_results:
        return f"- {label}: 跳过"
    ok_all = all(bool((v or {}).get("ok")) for v in style_results.values())
    total = sum(int((v or {}).get("count") or 0) for v in style_results.values())
    err_n = sum(1 for v in style_results.values() if (v or {}).get("errors"))
    flag = "ok" if ok_all else "有失败"
    tail = f"，{err_n} 个样式有错误" if err_n else ""
    return f"- {label}: {flag}（{len(style_results)} 个样式，套用 {total} 处{tail}）"
def build_apply_brief(
    *,
    results: dict[str, Any],
    skipped_blocks: list[dict[str, Any]],
    skipped_runs: list[dict[str, Any]],
    saved_docx: str,
    overall_ok: bool,
    spec_text_mode: bool,
    dry_run: bool,
    role_style_map_path: str,
    receipt: dict[str, Any] | None,
) -> str:
    lines: list[str] = []
    mode = "规范文本套版 (--spec-text-mode)" if spec_text_mode else "模板套版"
    if dry_run:
        status = "dry-run（未写盘）"
    elif overall_ok:
        status = "成功"
    else:
        status = "部分失败（未成功步骤已按备份回滚）"
    lines.append("# apply brief")
    lines.append("")
    lines.append(f"模式: {mode}")
    lines.append(f"状态: {status}")
    if saved_docx:
        lines.append(f"学生副本: {saved_docx}")
    if role_style_map_path:
        lines.append(f"role→style 索引: {role_style_map_path}")
    lines.append("")
    lines.append("## 各步结果")
    def step_line(name: str, key: str) -> str:
        r = results.get(key)
        if r is None:
            return f"- {name}: 跳过"
        ok = bool((r or {}).get("ok"))
        reason = (r or {}).get("reason") if not ok else None
        return f"- {name}: {'ok' if ok else '失败'}" + (f"（{reason}）" if reason else "")
    lines.append(step_line("文档默认", "doc_default"))
    reg = results.get("register")
    if reg is None:
        lines.append("- 注册样式: 跳过")
    else:
        rs = receipt.get("registered_styles") if receipt else None
        n = len(rs) if isinstance(rs, list) else 0
        lines.append(f"- 注册样式: {'ok' if reg.get('ok') else '失败'}（{n} 个 role）")
        if isinstance(rs, list):
            modes: dict[str, list[str]] = defaultdict(list)
            for item in rs:
                if not isinstance(item, dict):
                    continue
                mode_name = str(item.get("mode") or "unknown")
                modes[mode_name].append(str(item.get("role") or ""))
            if modes:
                mode_parts = []
                for mode_name, roles in sorted(modes.items()):
                    names = "、".join(repr(role) for role in roles[:5] if role)
                    if len(roles) > 5:
                        names += f" 等 {len(roles)} 个"
                    mode_parts.append(f"{mode_name}: {names or len(roles)}")
                lines.append("- 注册来源: " + "；".join(mode_parts))
        role_format_modes = receipt.get("role_format_modes") if receipt else None
        if isinstance(role_format_modes, dict):
            merged_roles = [
                str(role)
                for role, mode_name in role_format_modes.items()
                if mode_name == "explicit_overlay_from_source"
            ]
            if merged_roles:
                lines.append(
                    "- 模板样本合并后显式注册: "
                    + "、".join(repr(role) for role in merged_roles[:20])
                )
    copy_styles: dict[str, list[str]] = defaultdict(list)
    for item in (receipt or {}).get("registered_styles") or []:
        if isinstance(item, dict) and item.get("mode") == "copy_format":
            name = str(item.get("style_name") or "（样本 run 无字符样式，仅直排）")
            copy_styles[name].append(str(item.get("business_role") or item.get("role") or ""))
    if copy_styles:
        parts = [f"{name} ← {'、'.join(roles)}" for name, roles in sorted(copy_styles.items())]
        lines.append("- 沿用模板样式（样式 + 直排一起拷）: " + "；".join(parts))
    lines.append(_brief_style_results("段落样式", results.get("named_style")))
    lines.append(_brief_style_results("字符样式", results.get("character_style")))
    lines.append(_brief_style_results("脚注/尾注样式", results.get("note_style")))
    note_num_pending = results.get("note_num_fmt_pending")
    if note_num_pending:
        kind_names = {NOTE_KIND_FOOTNOTE: "脚注", NOTE_KIND_ENDNOTE: "尾注"}
        parts = [
            f"{kind_names.get(kind, kind)}要求 {info.get('want')}、当前 {info.get('current')}"
            for kind, info in note_num_pending.items()
        ]
        lines.append("- 脚注/尾注编号格式: 未改（SDK 暂不支持）；" + "；".join(parts))
    lines.append(step_line("表格样式", "table"))
    lines.append(step_line("表格单元格文本", "table_cell_text"))
    lines.append(step_line("分节", "section"))
    lines.append(step_line("新页意图校验", "page_start_intents"))
    lines.append(step_line("节内硬分页", "hard_page_break"))
    lines.append(step_line("页眉页脚/页码", "header_footer"))
    lines.append(step_line("清扫空分页", "page_break"))
    lines.append(step_line("目录", "toc"))
    if skipped_blocks:
        lines.append("")
        lines.append(f"## 跳过的段落（{len(skipped_blocks)}）")
        for item in skipped_blocks[:20]:
            lines.append(
                f"- {item.get('block_id') or item.get('para_idx')} "
                f"role={item.get('role')!r} reason={item.get('reason')}"
            )
        if len(skipped_blocks) > 20:
            lines.append(f"- …还有 {len(skipped_blocks) - 20} 条")
    if skipped_runs:
        lines.append("")
        lines.append(f"## 跳过的 run（{len(skipped_runs)}）")
        for item in skipped_runs[:20]:
            lines.append(
                f"- {item.get('block_id')} role={item.get('role')!r} reason={item.get('reason')}"
            )
    warn_lines: list[str] = []
    for step, r in results.items():
        if not isinstance(r, dict):
            continue
        for item in r.get("warnings") or []:
            text = str(item)
            if text.startswith(CONTRACT_WARN):
                text = text[len(CONTRACT_WARN):]
            warn_lines.append(f"{step}: {text}")
    if warn_lines:
        lines.append("")
        lines.append(f"## 降级跳过（{len(warn_lines)}）")
        for item in warn_lines[:20]:
            lines.append(f"- {item}")
    err_lines: list[str] = []
    for step, r in results.items():
        if not isinstance(r, dict):
            continue
        errs = r.get("errors")
        if isinstance(errs, list) and errs:
            err_lines.append(f"{step}: {errs[:3]}")
            continue
        for k, v in r.items():
            if isinstance(v, dict):
                ev = v.get("errors")
                if isinstance(ev, list) and ev:
                    err_lines.append(f"{step}/{k}: {ev[:3]}")
    if err_lines:
        lines.append("")
        lines.append("## 错误")
        for e in err_lines[:20]:
            lines.append(f"- {e}")
    lines.append("")
    lines.append("## 下一步")
    lines.append(
        "读这份 brief 后直接把结果回复用户：告诉用户排版已完成、学生副本路径、是否有跳过/失败。"
        "不要再跑脚本、不要再校验或修复。"
    )
    return "\n".join(lines) + "\n"
def group_paragraph_applies(
    student_profile: dict[str, Any],
    range_by_idx: dict[int, dict[str, int]],
    role_map: dict[str, dict[str, str]],
    aliases: dict[str, str],
) -> tuple[dict[str, list[dict[str, Any]]], list[dict[str, Any]]]:
    grouped: dict[str, list[dict[str, Any]]] = defaultdict(list)
    skipped: list[dict[str, Any]] = []
    for block in student_profile.get("blocks") or []:
        if not isinstance(block, dict):
            continue
        block_type = str(block.get("type") or "paragraph")
        para_idx = block.get("para_idx")
        label = str(block.get("block_id") or f"para_idx={para_idx}")
        if block_type in SKIP_BLOCK_TYPES:
            skipped.append({"block_id": label, "role": str(block.get("role") or ""), "reason": f"skip {block_type}"})
            continue
        if block_type != "paragraph":
            skipped.append({"block_id": label, "role": str(block.get("role") or ""), "reason": f"unsupported type {block_type}"})
            continue
        if paragraph_is_copy_region(block):
            skipped.append(
                {
                    "block_id": label,
                    "role": block_primary_role(block),
                    "reason": "skip copy region",
                }
            )
            continue
        role = paragraph_block_role(block)
        if role in SKIP_ROLES:
            skipped.append({"block_id": label, "role": role, "reason": "empty paragraph role"})
            continue
        if is_toc_entry_role(role):
            skipped.append({"block_id": label, "role": role, "reason": "toc entry not applied as named style"})
            continue
        style_role = resolve_style_role(role, role_map, aliases)
        if style_role is None:
            style_role = resolve_style_role(role, role_map, aliases)
        if style_role is None:
            skipped.append({"block_id": label, "role": role, "reason": "role not in receipt"})
            continue
        if not isinstance(para_idx, int):
            skipped.append({"block_id": label, "role": role, "reason": "missing para_idx"})
            continue
        rng = range_by_idx.get(para_idx)
        if rng is None:
            skipped.append({"block_id": label, "role": role, "reason": f"para_idx {para_idx} not in content snapshot"})
            continue
        grouped[style_role].append(
            {
                "block_id": label,
                "student_role": role,
                "para_idx": para_idx,
                "para_id": str(block.get("para_id") or block.get("id") or "").strip(),
                "range": rng,
                "text": str(block.get("text") or "")[:80],
            }
        )
    return grouped, skipped
def group_character_applies(
    student_profile: dict[str, Any],
    range_by_idx: dict[int, dict[str, int]],
    char_map: dict[str, dict[str, str]],
    aliases: dict[str, str],
) -> tuple[dict[str, list[dict[str, Any]]], list[dict[str, Any]]]:
    grouped: dict[str, list[dict[str, Any]]] = defaultdict(list)
    skipped: list[dict[str, Any]] = []
    for block in student_profile.get("blocks") or []:
        if not isinstance(block, dict) or str(block.get("type") or "paragraph") != "paragraph":
            continue
        para_idx = block.get("para_idx")
        label = str(block.get("block_id") or f"para_idx={para_idx}")
        if paragraph_is_copy_region(block):
            continue
        if not isinstance(para_idx, int):
            continue
        para_rng = range_by_idx.get(para_idx)
        if para_rng is None:
            continue
        for run in labeled_runs(block):
            role = run_role(run)
            run_label = f"{label} run_idx={run.get('run_idx')}"
            if role in SKIP_ROLES or is_copy_region_role(role):
                skipped.append({"block_id": run_label, "role": role, "reason": "skip role"})
                continue
            if str(run.get("type") or "") not in {"text", "hyperlink"}:
                skipped.append({"block_id": run_label, "role": role, "reason": f"skip {run.get('type')} rStyle"})
                continue
            char_role = character_style_role(role)
            style_role = resolve_style_role(char_role, char_map, aliases)
            if style_role is None:
                skipped.append({"block_id": run_label, "role": role, "reason": f"{char_role} not in receipt"})
                continue
            abs_rng = absolute_run_range(para_rng, run)
            if abs_rng is None:
                skipped.append({"block_id": run_label, "role": role, "reason": "missing run range"})
                continue
            rel = run.get("range") if isinstance(run.get("range"), dict) else {}
            style_id = char_map[style_role]["style_id"]
            grouped[style_id].append(
                {
                    "block_id": run_label,
                    "student_role": role,
                    "para_idx": para_idx,
                    "para_id": str(block.get("para_id") or block.get("id") or "").strip(),
                    "run_idx": run.get("run_idx"),
                    "run_rel": (
                        {"start": rel["start"], "end": rel["end"]}
                        if isinstance(rel.get("start"), int) and isinstance(rel.get("end"), int)
                        else None
                    ),
                    "range": abs_rng,
                    "text": str(run.get("text") or ""),
                }
            )
    return grouped, skipped
COPY_FORMAT_STYLE_PREFIX = "copy:"
def split_copy_format_samples(
    samples: list[dict[str, Any]],
    role_format: dict[str, Any] | None,
    *,
    enabled: bool,
) -> tuple[dict[str, dict[str, Any]], list[dict[str, Any]]]:
    if not enabled:
        return {}, samples
    specs = {
        str(spec.get("role") or "").strip(): spec
        for spec in load_role_format_roles(role_format)
        if str(spec.get("role") or "").strip()
    }
    plan: dict[str, dict[str, Any]] = {}
    rest: list[dict[str, Any]] = []
    for item in samples:
        style_type = str(item.get("style_type") or "paragraph")
        business_role = str(item.get("business_role") or item.get("role") or "")
        spec = specs.get(business_role) or {}
        rng = item.get("source_range")
        if (
            style_type not in {"paragraph", "character"}
            or str(spec.get("format_strategy") or "") != "sample"
            or not isinstance(rng, dict)
        ):
            rest.append(item)
            continue
        if style_type == "character":
            scope = "run_only"
        elif item.get("include_run_style") is False:
            scope = "paragraph_only"
        else:
            scope = "paragraph_and_run"
        paragraph_overlay = {} if scope == "run_only" else normalize_paragraph_style(spec.get("paragraph_style"))
        run_overlay = {} if scope == "paragraph_only" else normalize_run_style(spec.get("run_style"))
        if scope == "paragraph_only" and normalize_run_style(spec.get("run_style")):
            print(
                f"[copy-format] {business_role!r} run_style 由字符 role 负责，段落 role 只拷段落格式",
                flush=True,
            )
        if scope != "paragraph_only" and "color" not in run_overlay:
            run_overlay["color"] = DEFAULT_TEXT_COLOR
        plan[str(item["role"])] = {
            "role": business_role,
            "style_type": style_type,
            "scope": scope,
            "source_range": {"begin": int(rng["begin"]), "end": int(rng["end"])},
            "source_para_idx": item.get("source_para_idx"),
            "run_source_begin": item.get("run_source_begin"),
            "paragraph_overlay": paragraph_overlay,
            "run_overlay": run_overlay,
        }
        print(
            f"[copy-format] {item['role']!r} scope={scope} sample={plan[str(item['role'])]['source_range']} "
            f"para_overlay={sorted(paragraph_overlay)} run_overlay={sorted(run_overlay)}",
            flush=True,
        )
    return plan, rest
def copy_format_role_entries(
    copy_plan: dict[str, dict[str, Any]], style_type: str
) -> dict[str, dict[str, str]]:
    return {
        key: {"role": key, "style_id": COPY_FORMAT_STYLE_PREFIX + key, "style_name": ""}
        for key, item in copy_plan.items()
        if item.get("style_type") == style_type
    }
def copy_format_applier(
    student_file_id: str, template_file_id: str, item: dict[str, Any]
) -> Callable[[list[dict[str, int]]], Any]:
    def apply(ranges: list[dict[str, int]]) -> Any:
        args: dict[str, Any] = {"file_id": student_file_id, "ranges": ranges, "scope": item["scope"]}
        if item.get("format_blob"):
            args["format_blob"] = item["format_blob"]
        else:
            args["source_file_id"] = template_file_id
            args["source_range"] = item["source_range"]
            if item["style_type"] == "character":
                args["run_source_range"] = {"begin": item["source_range"]["begin"]}
            elif item.get("run_source_begin") is not None and item["scope"] != "paragraph_only":
                args["run_source_range"] = {"begin": int(item["run_source_begin"])}
        if item.get("paragraph_overlay"):
            args["paragraph_overlay"] = item["paragraph_overlay"]
        if item.get("run_overlay"):
            args["run_overlay"] = item["run_overlay"]
        result = mcp("doc_copy_format_from", args)
        if isinstance(result, dict):
            if result.get("format_blob"):
                item["format_blob"] = result["format_blob"]
            item["copy_receipt"] = {
                key: result.get(key) for key in ("paragraph_style", "run_style", "styles", "numbering_count")
            }
        return result
    return apply
def merge_copy_format_receipt(receipt: dict[str, Any], copy_plan: dict[str, dict[str, Any]]) -> None:
    registered = receipt.setdefault("registered_styles", [])
    compact = receipt.setdefault("role_style_receipt", {})
    for key, item in copy_plan.items():
        copy_receipt = item.get("copy_receipt")
        if not isinstance(copy_receipt, dict):
            continue
        ref_key = "run_style" if item["style_type"] == "character" else "paragraph_style"
        ref = copy_receipt.get(ref_key) if isinstance(copy_receipt.get(ref_key), dict) else {}
        entry = {
            "role": key,
            "business_role": item["role"],
            "style_type": item["style_type"],
            "style_id": str(ref.get("style_id") or ""),
            "style_name": str(ref.get("name") or ""),
            "mode": "copy_format",
            "scope": item["scope"],
            "format_blob": str(item.get("format_blob") or ""),
            "paragraph_overlay": item.get("paragraph_overlay") or {},
            "run_overlay": item.get("run_overlay") or {},
        }
        registered.append(entry)
        if entry["style_id"]:
            compact[key] = entry["style_id"]
def apply_named_style_payload(
    file_id: str,
    style_id: str,
    *,
    paragraph_ids: list[str] | None = None,
    ranges: list[dict[str, int]] | None = None,
) -> Any:
    payload: dict[str, Any] = {"file_id": file_id, "target_style_id": style_id}
    if paragraph_ids:
        payload["paragraph_ids"] = paragraph_ids
    elif ranges:
        payload["ranges"] = ranges
    else:
        raise RuntimeError("apply named style missing locator")
    return mcp("doc_apply_named_style", payload)
def apply_paragraph_style_items(
    file_id: str,
    style_id: str,
    items: list[dict[str, Any]],
    live_grouped: dict[str, list[dict[str, Any]]],
    apply_ranges: Callable[[list[dict[str, int]]], Any] | None = None,
) -> dict[str, Any]:
    if apply_ranges is None:
        apply_ranges = lambda ranges: apply_named_style_payload(file_id, style_id, ranges=ranges)
    if not style_id:
        return {"ok": False, "count": 0, "mode": "skip", "errors": ["missing style_id"], "applied": []}
    ranges: list[dict[str, int]] = []
    applied: list[dict[str, Any]] = []
    errors: list[str] = []
    for item in items:
        pid = str(item.get("para_id") or "").strip()
        block = pick_live_paragraph(live_grouped.get(pid), str(item.get("text") or ""))
        rng = paragraph_gcp_range(block) if block else None
        if rng is None:
            errors.append(f"{item.get('block_id')}: live para_id {pid or '-'} missing")
            print(
                f"[apply] skip paragraph {item.get('block_id')} role={item.get('student_role')!r} "
                f"para_id={pid or '-'}",
                flush=True,
            )
            continue
        snap = item.get("range") or {}
        if snap.get("begin") != rng["begin"] or snap.get("end") != rng["end"]:
            print(
                f"[apply] rebound {item.get('block_id')} "
                f"{snap.get('begin')}:{snap.get('end')} -> {rng['begin']}:{rng['end']}",
                flush=True,
            )
        updated = dict(item)
        updated["range"] = rng
        ranges.append(rng)
        applied.append(updated)
    if not ranges:
        return {"ok": True, "count": 0, "mode": "skip_missing", "errors": errors, "applied": []}
    try:
        result = apply_ranges(ranges)
        return {
            "ok": True,
            "count": len(ranges),
            "mode": "live_range",
            "result": result,
            "applied": applied,
            "errors": errors,
        }
    except Exception as exc:
        print(f"[apply] live_range failed style_id={style_id!r} n={len(ranges)}: {exc}", flush=True)
        one: list[dict[str, Any]] = []
        for item in applied:
            try:
                apply_ranges([item["range"]])
                one.append(item)
            except Exception as item_exc:
                errors.append(f"{item.get('block_id')}: {item_exc}")
        return {
            "ok": len(one) == len(applied),
            "count": len(one),
            "mode": "live_range_one_by_one",
            "errors": errors,
            "applied": one,
        }
def apply_character_style_items(
    file_id: str,
    style_id: str,
    items: list[dict[str, Any]],
    live_grouped: dict[str, list[dict[str, Any]]],
    apply_ranges: Callable[[list[dict[str, int]]], Any] | None = None,
) -> dict[str, Any]:
    if apply_ranges is None:
        apply_ranges = lambda ranges: apply_named_style_payload(file_id, style_id, ranges=ranges)
    if not style_id:
        return {"ok": False, "count": 0, "mode": "skip", "errors": ["missing style_id"], "applied": []}
    ranges: list[dict[str, int]] = []
    applied: list[dict[str, Any]] = []
    errors: list[str] = []
    for item in items:
        pid = str(item.get("para_id") or "").strip()
        block = pick_live_paragraph(live_grouped.get(pid), str(item.get("text") or ""))
        if block is None:
            errors.append(f"{item.get('block_id')}: live para_id {pid or '-'} missing")
            print(
                f"[apply-rstyle] skip {item.get('block_id')} role={item.get('student_role')!r} "
                f"para_id={pid or '-'}",
                flush=True,
            )
            continue
        hint = None
        rel = item.get("run_rel")
        if isinstance(rel, dict) and isinstance(rel.get("start"), int):
            hint = rel["start"]
        rng = live_visible_text_gcp_range(block, str(item.get("text") or ""), hint_visible_start=hint)
        if rng is None:
            errors.append(f"{item.get('block_id')}: visible text not found in live paragraph")
            print(
                f"[apply-rstyle] skip {item.get('block_id')} role={item.get('student_role')!r} "
                f"text={str(item.get('text') or '')[:20]!r}",
                flush=True,
            )
            continue
        snap = item.get("range") or {}
        if snap.get("begin") != rng["begin"] or snap.get("end") != rng["end"]:
            print(
                f"[apply-rstyle] rebound {item.get('block_id')} "
                f"{snap.get('begin')}:{snap.get('end')} -> {rng['begin']}:{rng['end']}",
                flush=True,
            )
        updated = dict(item)
        updated["range"] = rng
        ranges.append(rng)
        applied.append(updated)
    if not ranges:
        return {"ok": True, "count": 0, "mode": "skip_missing", "errors": errors, "applied": []}
    try:
        result = apply_ranges(ranges)
        return {"ok": True, "count": len(ranges), "mode": "live_text", "result": result, "applied": applied, "errors": errors}
    except Exception as exc:
        print(f"[apply-rstyle] batch failed style_id={style_id!r} n={len(ranges)}: {exc}", flush=True)
        one: list[dict[str, Any]] = []
        for item in applied:
            try:
                apply_ranges([item["range"]])
                one.append(item)
            except Exception as item_exc:
                errors.append(f"{item.get('block_id')}: {item_exc}")
        return {
            "ok": len(one) == len(applied),
            "count": len(one),
            "mode": "live_text_one_by_one",
            "errors": errors,
            "applied": one,
        }
def apply_role_ranges(file_id: str, style_id: str, items: list[dict[str, Any]]) -> dict[str, Any]:
    if not style_id:
        return {"ok": False, "count": 0, "mode": "skip", "errors": ["missing style_id"], "applied": []}
    ranges = [item["range"] for item in items]
    try:
        result = apply_named_style_payload(file_id, style_id, ranges=ranges)
        return {"ok": True, "count": len(items), "mode": "batch", "result": result, "applied": list(items)}
    except Exception as exc:
        print(f"[apply] batch failed style_id={style_id!r} n={len(items)}: {exc}", flush=True)
    applied: list[dict[str, Any]] = []
    errors: list[str] = []
    for item in items:
        try:
            apply_named_style_payload(file_id, style_id, ranges=[item["range"]])
            applied.append(item)
        except Exception as item_exc:
            errors.append(f"{item['block_id']}: {item_exc}")
    return {
        "ok": len(applied) == len(items),
        "count": len(applied),
        "mode": "one_by_one",
        "errors": errors,
        "applied": applied,
    }
def copy_table_source_styles(
    student_file_id: str, table_samples: list[dict[str, Any]]
) -> tuple[list[dict[str, Any]], list[dict[str, Any]], list[dict[str, Any]]]:
    copied: list[dict[str, Any]] = []
    rest: list[dict[str, Any]] = []
    skipped: list[dict[str, Any]] = []
    done: dict[str, dict[str, Any]] = {}
    for item in table_samples:
        if not item.get("clone_source_style"):
            rest.append(item)
            continue
        role = str(item.get("role") or "")
        source_file_id = str(item.get("source_file_id") or "").strip()
        style_name = str(item.get("source_style_name") or "").strip()
        if not source_file_id or not style_name:
            raise RuntimeError(f"table role {role!r} 迁移模板 table style 缺少 source_file_id / source_style_name")
        if isinstance(item.get("table_style"), dict) and item["table_style"]:
            skipped.append({"role": role, "reason": "模板 table style 整体迁移，不叠 role_spec 的 table_style"})
        ref = done.get(style_name)
        if ref is None:
            result = mcp(
                "doc_copy_format_from",
                {"file_id": student_file_id, "source_file_id": source_file_id, "source_style_name": style_name},
            )
            ref = result.get("style") if isinstance(result, dict) else None
            if not isinstance(ref, dict) or not ref.get("style_id"):
                raise RuntimeError(f"表格样式迁移失败，已停止套版：{style_name!r} 回执没有 style: {result!r}")
            done[style_name] = ref
            print(f"[register] table {role!r} 迁自模板 table style {style_name!r} -> {ref['style_id']!r}", flush=True)
        copied.append(
            {
                "role": role,
                "style_type": "table",
                "style_id": str(ref["style_id"]),
                "style_name": str(ref.get("name") or style_name),
                "mode": "source_style_clone",
            }
        )
    return copied, rest, skipped
def merge_table_copy_receipt(receipt: dict[str, Any], copied: list[dict[str, Any]]) -> None:
    registered = receipt.setdefault("registered_styles", [])
    compact = receipt.setdefault("role_style_receipt", {})
    for entry in copied:
        registered.append(dict(entry))
        compact[entry["role"]] = entry["style_id"]
def register_styles(
    *,
    student_file_id: str,
    template_file_id: str,
    source_style_file_id: str,
    table_source_style_names: set[str],
    template_profile: dict[str, Any],
    student_profile: dict[str, Any],
    template_content: dict[str, Any],
    role_format: dict[str, Any] | None = None,
    role_format_overwrite: bool = False,
) -> dict[str, Any]:
    extra_template = extra_template_roles_from_role_format(
        role_format,
        student_profile,
        table_source_style_names=table_source_style_names,
    )
    role_errors = validate_student_roles_against_template(
        student_profile, template_profile, extra_template=extra_template
    )
    if role_errors:
        raise RuntimeError("学生 role 校验失败:\n  " + "\n  ".join(role_errors))
    range_by_idx = paragraph_range_by_idx(template_content)
    samples, skipped = pick_template_samples(template_profile, student_profile, range_by_idx)
    char_samples, char_skipped = pick_character_samples(
        template_profile, student_profile, range_by_idx
    )
    samples.extend(char_samples)
    skipped.extend(char_skipped)
    copy_plan, samples = split_copy_format_samples(
        samples, role_format, enabled=not role_format_overwrite
    )
    table_samples, table_skipped = pick_table_samples(
        template_profile, student_profile, template_file_id
    )
    skipped.extend(table_skipped)
    cell_samples, cell_skipped = pick_table_cell_text_samples(
        template_file_id, table_samples
    )
    samples.extend(cell_samples)
    skipped.extend(cell_skipped)
    cell_role_samples, cell_role_skipped = pick_table_cell_role_samples(
        template_file_id, template_profile, student_profile
    )
    samples.extend(cell_role_samples)
    skipped.extend(cell_role_skipped)
    ensure_explicit_samples_from_role_spec(
        samples,
        table_samples,
        student_profile,
        role_format,
    )
    for kind in (NOTE_KIND_FOOTNOTE, NOTE_KIND_ENDNOTE):
        note_samples, note_skipped = pick_note_samples(template_profile, student_profile, kind)
        samples.extend(note_samples)
        skipped.extend(note_skipped)
    ensure_note_samples_from_role_spec(samples, student_profile, role_format)
    apply_matching_table_source_styles(
        table_samples=table_samples,
        student_profile=student_profile,
        table_source_style_names=table_source_style_names,
    )
    for item in samples:
        item["source_file_id"] = source_style_file_id if item.get("clone_source_style") else template_file_id
    for item in table_samples:
        item["source_file_id"] = source_style_file_id if item.get("clone_source_style") else template_file_id
    attach_sample_pstyles(samples, template_content)
    sample_paragraph_query = lambda _file_id, rng: paragraph_style_from_snapshot(
        template_content, rng
    )
    sample_run_query = lambda _file_id, rng: run_style_from_snapshot(template_content, rng)
    format_skipped = apply_role_format_to_samples(
        samples=samples,
        table_samples=table_samples,
        role_format=role_format,
        sample_paragraph_style=sample_paragraph_query,
        sample_run_style=sample_run_query,
        overwrite=role_format_overwrite,
    )
    skipped.extend(format_skipped)
    force_default_text_color(
        samples,
        sample_paragraph_style=sample_paragraph_query,
        sample_run_style=sample_run_query,
    )
    materialize_paragraph_only_samples(samples, template_content)
    if role_format_overwrite:
        missing_table_format = [
            str(item.get("role") or "")
            for item in table_samples
            if not item.get("clone_source_style")
            and not (
                isinstance(item.get("source_range"), dict)
                and bool(str(item.get("source_file_id") or "").strip())
            )
            and not (isinstance(item.get("table_style"), dict) and item.get("table_style"))
        ]
        if missing_table_format:
            raise RuntimeError(
                "规范文本套版的表格缺少可执行格式："
                + ", ".join(repr(role) for role in missing_table_format)
                + "；既没有 source_range，也没有可用的 table_style"
            )
    for item in samples:
        rng = item.get("source_range")
        extra = f"range={rng}" if rng else f"mode={item.get('mode') or item.get('role_format_mode') or 'explicit'}"
        print(
            f"[register] sample {item['role']!r} {extra}",
            flush=True,
        )
    for item in table_samples:
        rng = item.get("source_range")
        extra = (
            f"range={rng}"
            if rng
            else f"mode={item.get('mode') or item.get('role_format_mode') or 'explicit'}"
        )
        print(f"[register] table {item['role']!r} {extra}", flush=True)
    copied_tables, register_tables, copy_table_skipped = copy_table_source_styles(student_file_id, table_samples)
    skipped.extend(copy_table_skipped)
    if not samples and not register_tables:
        print(f"[register] nothing to register; copy_format roles={len(copy_plan)}", flush=True)
        receipt = {"registered_styles": [], "role_style_receipt": {}, "mode": "none"}
        merge_table_copy_receipt(receipt, copied_tables)
        return {
            "ok": True,
            "receipt": receipt,
            "samples": samples,
            "table_samples": table_samples,
            "copy_plan": copy_plan,
            "skipped": skipped,
            "mode": "none",
            "failed_styles": [],
        }
    result = try_mcp_register(student_file_id, samples, register_tables)
    if not result:
        raise RuntimeError("doc_register_named_styles failed (batch and one-by-one)")
    registered = result.get("registered_styles") or []
    failed = result.get("failed_styles") or []
    table_register_names = {
        str(item.get("source_style_name") or item.get("role") or "")
        for item in register_tables
    }
    failed_tables = [
        item
        for item in failed
        if isinstance(item, dict) and str(item.get("role") or "") in table_register_names
    ]
    if failed_tables:
        detail = "; ".join(
            f"{item.get('role')!r}: {item.get('reason')}" for item in failed_tables
        )
        raise RuntimeError(f"表格样式注册失败，已停止套版：{detail}")
    for item in failed:
        if not isinstance(item, dict):
            continue
        skipped.append(
            {
                "role": item.get("role"),
                "reason": f"register failed: {item.get('reason')}",
            }
        )
        print(f"[register] skip role={item.get('role')!r}: {item.get('reason')}", flush=True)
    if not registered:
        raise RuntimeError("doc_register_named_styles registered nothing")
    result["role_format_modes"] = {
        str(item.get("role") or ""): str(item.get("role_format_mode") or "")
        for item in [*samples, *register_tables]
        if str(item.get("role") or "") and str(item.get("role_format_mode") or "")
    }
    fill_receipt_table_styles(result, register_tables)
    merge_table_copy_receipt(result, copied_tables)
    mode = result.get("mode") or "batch"
    print(
        f"[register] ok count={len(registered)} mode={mode} failed={len(failed)}",
        flush=True,
    )
    return {
        "ok": True,
        "receipt": result,
        "samples": samples,
        "table_samples": table_samples,
        "copy_plan": copy_plan,
        "skipped": skipped,
        "mode": mode,
        "failed_styles": failed,
    }
def apply_student_tables(
    *,
    student_file_id: str,
    student_profile: dict[str, Any],
    receipt: dict[str, Any],
    table_samples: list[dict[str, Any]] | None = None,
    template_content: dict[str, Any] | None = None,
    student_content: dict[str, Any] | None = None,
) -> dict[str, Any]:
    role_map = table_role_receipt(receipt)
    targets, skipped = pick_student_tables(student_profile, role_map)
    if not targets:
        print("[table] no student tables with a registered table role", flush=True)
        return {"ok": True, "targets": [], "skipped": skipped, "results": []}
    width_pct_by_role: dict[str, float] = {}
    content_width_dxa = 0
    if isinstance(template_content, dict) and isinstance(table_samples, list) and table_samples:
        width_pct_by_role = template_table_width_pct_by_role(table_samples, template_content)
    if isinstance(student_content, dict):
        content_width_dxa = content_width_dxa_from_snapshot(student_content)
    listed = mcp("doc_list_tables", {"file_id": student_file_id})
    results: list[dict[str, Any]] = []
    for item in targets:
        listed_table = find_listed_table(listed, item["table_id"], table_idx=item.get("table_idx"))
        if listed_table is None:
            raise RuntimeError(f"cannot resolve table_id={item['table_id']!r}")
        table_id = str(listed_table.get("table_id") or "")
        table_style = receipt_table_style(receipt, item["role"])
        register_mode = receipt_table_mode(receipt, item["role"])
        if register_mode != "source_style_clone" and not table_style_has_borders(table_style):
            print(
                f"[table] warn {item['role']!r} table_style 无边框；"
                "检查 role_spec.table_style 是否进了注册，或源表本身没有 tblBorders",
                flush=True,
            )
        print(
            f"[table] apply {item['role']!r} live_id={table_id!r} style={item['style_name']!r}",
            flush=True,
        )
        prop_args: dict[str, Any] = {
            "file_id": student_file_id,
            "table_id": table_id,
            "style": item["style_name"],
        }
        v_align = table_style.get("v_align")
        if isinstance(v_align, str) and v_align:
            prop_args["cell_v_align"] = v_align
        applied = mcp("doc_set_table_properties", prop_args)
        if register_mode == "source_style_clone":
            look = {
                "skipped": True,
                "reason": "raw table source_style clone keeps its OOXML conditional formatting",
            }
        else:
            look = apply_table_style_direct_look(
                student_file_id=student_file_id,
                table_id=table_id,
                listed_table=listed_table,
                table_style=table_style,
            )
        width_pct = width_pct_by_role.get(item["role"])
        total_width = None
        if isinstance(width_pct, (int, float)) and content_width_dxa > 0:
            total_width = apply_template_table_total_width(
                student_file_id=student_file_id,
                table_id=table_id,
                width_pct=float(width_pct),
                content_width_dxa=content_width_dxa,
            )
        results.append(
            {
                "ok": True,
                "role": item["role"],
                "live_table_id": table_id,
                "result": applied,
                "direct_look": look,
                "total_width": total_width,
            }
        )
    return {"ok": True, "targets": targets, "skipped": skipped, "results": results}
def apply_student_table_cell_text(
    *,
    student_file_id: str,
    student_profile: dict[str, Any],
    receipt: dict[str, Any],
) -> dict[str, Any]:
    table_role_map = table_role_receipt(receipt)
    targets, skipped = pick_student_tables(student_profile, table_role_map)
    if not targets:
        print("[table-text] no student tables with a registered table role", flush=True)
        return {"ok": True, "targets": [], "skipped": skipped, "results": []}
    role_map = receipt_role_map(receipt)
    listed = mcp("doc_list_tables", {"file_id": student_file_id})
    grouped: dict[str, list[dict[str, Any]]] = defaultdict(list)
    for item in targets:
        fallback_role = table_cell_text_role(item["role"])
        listed_table = find_listed_table(listed, item["table_id"], table_idx=item.get("table_idx"))
        if listed_table is None:
            raise RuntimeError(f"cannot resolve table_id={item['table_id']!r} for cell text")
        by_rc = {
            (int(cell["row"]), int(cell["col"])): cell_role(cell)
            for cell in item.get("cells") or []
            if isinstance(cell.get("row"), int) and isinstance(cell.get("col"), int) and cell_role(cell)
        }
        live_cells = [
            cell for cell in (listed_table.get("editable_cells") or []) if isinstance(cell, dict)
        ]
        if not live_cells:
            skipped.append(
                {
                    "block_id": item.get("block_id"),
                    "role": item["role"],
                    "reason": "no editable cell ranges",
                }
            )
            continue
        matched = 0
        for live in live_cells:
            rng = listed_cell_range(live)
            if rng is None:
                continue
            live_row = int(live.get("row") or -1)
            live_col = int(live.get("col") or -1)
            style_role = (
                by_rc.get((live_row, live_col))
                or by_rc.get((live_row + 1, live_col + 1))
                or fallback_role
            )
            if style_role not in role_map:
                skipped.append(
                    {
                        "block_id": item.get("block_id"),
                        "role": style_role,
                        "reason": f"{style_role} not in receipt",
                    }
                )
                continue
            grouped[style_role].append(
                {
                    "block_id": item.get("block_id"),
                    "student_role": style_role,
                    "live_table_id": str(listed_table.get("table_id") or ""),
                    "table_idx": item.get("table_idx"),
                    "row": live_row,
                    "col": live_col,
                    "range": rng,
                }
            )
            matched += 1
        if matched == 0:
            skipped.append(
                {
                    "block_id": item.get("block_id"),
                    "role": item["role"],
                    "reason": "no editable cell ranges",
                }
            )
    results: dict[str, Any] = {}
    for style_role, items in grouped.items():
        style_id = role_map[style_role]["style_id"]
        print(f"[table-text] apply {style_role!r} style_id={style_id!r} n={len(items)}", flush=True)
        results[style_role] = apply_role_ranges(student_file_id, style_id, items)
        info = results[style_role]
        print(f"  -> ok={info['ok']} count={info['count']} mode={info['mode']}", flush=True)
    ok = all(item.get("ok") for item in results.values()) if results else True
    return {
        "ok": ok,
        "targets": targets,
        "skipped": skipped,
        "results": results,
        "grouped": dict(grouped),
    }
def main() -> int:
    parser = argparse.ArgumentParser(description="检查新契约并一次性排版学生副本")
    parser.add_argument("--output-dir", required=True)
    parser.add_argument("--student-copy", required=True, help="学生副本绝对路径")
    parser.add_argument("--spec", default="", help="默认读取 output-dir/paper_spec.json")
    parser.add_argument("--compile-only", action="store_true", help="只检查契约，不执行排版")
    parser.add_argument("--dry-run", action="store_true")
    args = parser.parse_args()
    artifact_dir = os.path.abspath(os.path.expanduser(args.output_dir))
    student_docx = os.path.abspath(os.path.expanduser(args.student_copy))
    spec_path = find_spec(artifact_dir, args.spec or None)
    manifest_path = os.path.join(artifact_dir, "input_manifest.json")
    student_roles_path = os.path.join(artifact_dir, "student_roles.json")
    student_layout_path = os.path.join(artifact_dir, "student_layout.json")
    student_content_path = os.path.join(artifact_dir, "student_content_snapshot.json")
    for path in (
        manifest_path,
        student_roles_path,
        student_layout_path,
        student_content_path,
    ):
        if not os.path.isfile(path):
            parser.error(f"缺少任务产物：{path}")
    spec_payload = load_json(Path(spec_path))
    contract_index = PaperContract(spec_payload)
    manifest = load_json(Path(manifest_path))
    source = word_source_snapshot(manifest, contract_index.word_source_id())
    spec_text_mode = source is None
    template_docx = str(source["path"]) if source else student_docx
    template_content_path = (
        str(source["snapshot"]) if source else student_content_path
    )
    source_style_docx = ""
    save_as = student_docx
    os.makedirs(artifact_dir, exist_ok=True)
    runtime_doc_defaults: dict[str, Any] | None = None
    student_content = load_json(Path(student_content_path))
    template_content = load_json(Path(template_content_path))
    runtime = prepare_runtime_contract(
        spec=spec_payload,
        student_content=student_content,
        student_roles=load_json(Path(student_roles_path)),
        student_layout=load_json(Path(student_layout_path)),
        template_content=None if spec_text_mode else template_content,
    )
    student_profile = runtime["student_profile"]
    template_profile = runtime["template_profile"]
    sections_layout = runtime["sections_layout"]
    role_format = runtime["role_format"]
    runtime_doc_defaults = runtime["doc_defaults"]
    contract_problems = list(runtime["problems"])
    if contract_problems:
        print(f"[contract] {len(contract_problems)} 条输入问题：", flush=True)
        for problem in contract_problems:
            print(f"  - {problem}", flush=True)
    contract_warnings = [
        problem for problem in contract_problems if problem.startswith(CONTRACT_WARN)
    ]
    blocking = [
        problem
        for problem in contract_problems
        if not problem.startswith(CONTRACT_WARN)
    ]
    if blocking:
        print(f"[contract] {len(blocking)} 条问题会让排版出错，已中止。", flush=True)
        return 1
    if contract_warnings:
        print(
            f"[contract] {len(contract_warnings)} 条问题已降级跳过，继续排版。",
            flush=True,
        )
    if args.compile_only:
        print("[contract] 新契约检查通过", flush=True)
        return 0
    layout_path = student_layout_path
    args.skip_doc_default = False
    args.skip_register = False
    args.skip_table = False
    args.skip_named_style = False
    args.skip_section = False
    args.skip_header_footer = False
    args.skip_toc = False
    args.skip_page_break = False
    args.register_only = False
    args.receipt_json = ""
    args.student_file_id = ""
    args.template_file_id = ""
    args.role_format_overwrite = spec_text_mode
    args.spec_text_mode = spec_text_mode
    args.student_profile = student_roles_path
    args.template_profile = spec_path
    args.student_content = student_content_path
    args.template_content = template_content_path
    args.paper_spec = spec_path
    restore_copy_paste_idx_from_apply(
        student_profile, str(Path(artifact_dir) / "restructure_apply.json")
    )
    restore_copy_paste_idx_from_apply(
        student_profile, str(Path(artifact_dir) / "stamp_copy.json")
    )
    print(f"[plan] sections_layout={layout_path}", flush=True)
    try:
        split_logs = realize_profile_run_splits(
            student_profile, student_content, label="student"
        )
        split_logs.extend(
            realize_profile_run_splits(template_profile, template_content, label="template")
        )
    except RunPlanError as exc:
        raise SystemExit(f"run 切分失败: {exc}") from exc
    for line in split_logs:
        print(f"[run-split] {line}", flush=True)
    if not layout_has_desired(sections_layout):
        args.skip_header_footer = True
    has_styleref = layout_hf_has_styleref(sections_layout)
    if has_styleref and layout_has_desired(sections_layout) and not args.register_only:
        if args.skip_header_footer:
            print(
                "[plan] 页眉含 styleref，但本轮 --skip-header-footer，结果进 apply_brief",
                flush=True,
            )
        else:
            print(
                "[plan] 由脚本按 desired_sections[].header_footer 写 insert_header；"
                "章节 STYLEREF 用 2.1 role，封面校名用模板页眉样式名并换成封面 live 名",
                flush=True,
            )
    if not student_wants_named_styles(student_profile):
        args.skip_table = True
        args.skip_named_style = True
        if not args.receipt_json:
            args.skip_register = True
        block_n, labeled_n = count_labeled_role_blocks(student_profile)
        print(
            "[plan] 本轮无 named-style role，跳过 table / apply named style",
            flush=True,
        )
        if block_n and labeled_n == 0:
            print(
                f"[plan] student_roles 中 {block_n} 段 role 均为空，确认 Stage 4 是否已完成"
                "（重拉 snapshot 会清标注，见 student_roles.json.bak）",
                flush=True,
            )
    spec_toc = spec_text_toc_config(sections_layout) if args.spec_text_mode else None
    if not student_has_toc_title(student_profile):
        parser.error(
            f"student_roles.json 必须有一段标成 {toc_title_role()!r}（即 paper_spec 的 "
            "document.toc.title_role_id 对应 role）；目录是论文必备结构，"
            "学生稿没有目录标题就在任务二补一段再标注"
        )
    if args.spec_text_mode:
        if spec_toc is None or spec_toc["action"] == "skip":
            args.skip_toc = True
    try:
        validate_skip_dependencies(
            args,
            has_desired_sections=layout_has_desired(sections_layout),
        )
    except ValueError as exc:
        parser.error(str(exc))
    range_by_idx = paragraph_range_by_idx(student_content)
    section_range_by_idx = block_range_by_idx(student_content)
    print(
        "[plan] order=doc_default → register → table → named_style → section → "
        "page_start_intent → hard_page_break → header_footer → page_break → toc",
        flush=True,
    )
    print(f"[plan] role_format={args.paper_spec} (direct)", flush=True)
    print(f"[plan] student_profile={args.student_profile}", flush=True)
    print(f"[plan] student_docx={student_docx}", flush=True)
    print(f"[plan] template_docx={template_docx}", flush=True)
    print(f"[plan] save_as={save_as}", flush=True)
    print(
        f"[plan] skip doc_default={args.skip_doc_default} register={args.skip_register} table={args.skip_table} "
        f"named_style={args.skip_named_style} "
        f"section={args.skip_section} "
        f"header_footer={args.skip_header_footer} "
        f"toc={args.skip_toc} page_break={args.skip_page_break}",
        flush=True,
    )
    skipped_ops: list[str] = []
    if args.skip_doc_default:
        skipped_ops.append("doc_default")
    if args.skip_register:
        skipped_ops.append("register")
    if args.skip_table:
        skipped_ops.append("table")
    if args.skip_named_style:
        skipped_ops.append("named_style")
    if args.skip_section:
        skipped_ops.append("section")
    if args.skip_header_footer:
        skipped_ops.append("header_footer")
    if args.skip_toc:
        skipped_ops.append("toc")
    if args.skip_page_break:
        skipped_ops.append("page_break")
    plan: dict[str, Any] = {
        "schema_version": 1,
        "created_at": datetime.now().isoformat(timespec="seconds"),
        "order": [
            "doc_default",
            "register",
            "table",
            "named_style",
            "section",
            "page_start_intents",
            "hard_page_break",
            "header_footer",
            "page_break",
            "toc",
        ],
        "student_profile": args.student_profile,
        "template_profile": args.template_profile,
        "sections_layout": layout_path,
        "student_content": args.student_content,
        "template_content": args.template_content,
        "role_format": args.paper_spec,
        "student_docx": student_docx,
        "template_docx": template_docx,
        "save_as": save_as,
        "skipped_ops": skipped_ops,
        "results": {},
    }
    if args.dry_run:
        plan["dry_run"] = True
        brief_path = Path(artifact_dir) / "apply_brief.txt"
        brief_text = build_apply_brief(
            results=plan.get("results") or {},
            skipped_blocks=[],
            skipped_runs=[],
            saved_docx=student_docx,
            overall_ok=True,
            spec_text_mode=bool(args.spec_text_mode),
            dry_run=True,
            role_style_map_path="",
            receipt=None,
        )
        brief_path.write_text(brief_text, encoding="utf-8")
        print(f"[plan] dry-run wrote {brief_path}", flush=True)
        return 0
    if save_as and student_docx and os.path.abspath(save_as) != student_docx:
        raise RuntimeError(
            "只在学生副本上就地写入；不要 --save-as 到另一份文件，也不要覆盖原稿。"
            f" student={student_docx} save_as={save_as}"
        )
    if stage5_done_path(artifact_dir).is_file():
        print(
            "[apply] 拒绝执行：这份学生副本已经排过版，再跑会在成品上叠加第二次排版。"
            "先跑 reset_typeset.py 回到排版前（保留 student_roles.json / student_layout.json 的绑定），再重新执行。",
            flush=True,
        )
        return 1
    backup_path = ""
    if student_docx:
        backup_path = backup_student_before_stage5(student_docx, artifact_dir)
        plan["pre_stage5_backup"] = backup_path
    else:
        print("[backup] 无学生副本路径，跳过 Stage 5 前备份", flush=True)
    stage5_state: dict[str, Any] = {
        "committed": False,
        "backup": backup_path,
        "docx": student_docx,
        "file_id": "",
    }
    def restore_stage5_on_abort() -> None:
        if stage5_state["committed"]:
            return
        if not stage5_state["backup"] or not stage5_state["docx"]:
            return
        print("[backup] 未正常结束，恢复 Stage 5 前副本", flush=True)
        try:
            restore_student_from_stage5_backup(
                student_docx=str(stage5_state["docx"]),
                backup_path=str(stage5_state["backup"]),
                student_file_id=str(stage5_state["file_id"] or ""),
            )
        except Exception as exc:
            print(f"[backup] restore 失败: {exc}", flush=True)
    atexit.register(restore_stage5_on_abort)
    template_file_id = args.template_file_id or resolve_file_id(template_docx, kind="template")
    source_style_file_id = (
        resolve_file_id(source_style_docx, kind="template") if source_style_docx else template_file_id
    )
    table_style_source_docx = source_style_docx or (template_docx if not args.spec_text_mode else "")
    table_source_style_names = docx_table_style_names(table_style_source_docx)
    try:
        student_file_id = (
            args.student_file_id
            or pinned_file_id(student_docx, str(student_content.get("file_id") or ""))
            or resolve_file_id(student_docx, kind="student")
        )
    except DocumentNotOpenError as exc:
        stage5_state["committed"] = True
        print(f"[apply] 拒绝执行: {exc}", flush=True)
        return 1
    stage5_state["file_id"] = student_file_id
    print(f"[apply] template_file_id={template_file_id}", flush=True)
    if source_style_file_id != template_file_id:
        print(f"[apply] source_style_file_id={source_style_file_id}", flush=True)
    if table_source_style_names:
        print(f"[apply] source table styles={sorted(table_source_style_names)}", flush=True)
    print(f"[apply] student_file_id={student_file_id}", flush=True)
    results: dict[str, Any] = {}
    if contract_warnings:
        results["contract"] = {"ok": True, "warnings": list(contract_warnings)}
    doc_defaults_path = Path(artifact_dir) / "doc_defaults.json"
    student_copy_regions = copy_regions(student_profile)
    copy_section_actions: dict[str, str] = {}
    if (
        layout_has_desired(sections_layout)
        and not args.skip_section
        and student_copy_regions
    ):
        copy_section_actions, _explicit_copy_actions = copy_section_action_map(
            sections_layout,
            student_copy_regions,
        )
    preserve_spec_copy_section = bool(
        args.spec_text_mode
        and layout_has_desired(sections_layout)
        and not args.skip_section
        and any(action == "preserve" for action in copy_section_actions.values())
    )
    deferred_spec_page_style: dict[str, Any] | None = None
    if args.spec_text_mode and (
        runtime_doc_defaults is not None or doc_defaults_path.is_file()
    ):
        doc_defaults = (
            runtime_doc_defaults
            if runtime_doc_defaults is not None
            else load_json(doc_defaults_path)
        )
        results["doc_default"] = apply_doc_defaults_from_json(
            student_file_id=student_file_id,
            doc_defaults=doc_defaults,
            skip_page_style=preserve_spec_copy_section,
        )
        deferred = results["doc_default"].get("deferred_page_style")
        if isinstance(deferred, dict):
            deferred_spec_page_style = deferred
    elif args.skip_doc_default:
        print("[doc-default] skipped", flush=True)
    else:
        results["doc_default"] = apply_template_doc_defaults(
            student_file_id=student_file_id,
            template_file_id=template_file_id,
            spec_doc_defaults=runtime_doc_defaults,
        )
    receipt: dict[str, Any] | None = None
    if args.skip_register:
        if args.receipt_json:
            receipt = load_json(Path(args.receipt_json))
            plan["receipt_json"] = args.receipt_json
            print(f"[register] skipped, receipt={args.receipt_json}", flush=True)
        else:
            receipt = {"registered_styles": [], "role_style_receipt": {}}
            print("[register] skipped, empty receipt", flush=True)
    else:
        results["register"] = register_styles(
            student_file_id=student_file_id,
            template_file_id=template_file_id,
            source_style_file_id=source_style_file_id,
            table_source_style_names=table_source_style_names,
            template_profile=template_profile,
            student_profile=student_profile,
            template_content=template_content,
            role_format=role_format,
            role_format_overwrite=bool(args.role_format_overwrite),
        )
        receipt = results["register"]["receipt"]
    if receipt is None:
        raise RuntimeError("receipt is missing")
    copy_plan: dict[str, dict[str, Any]] = (results.get("register") or {}).get("copy_plan") or {}
    role_style_map = role_style_map_from_receipt(receipt)
    role_style_map_path = str(Path(artifact_dir) / "role_style_map.json")
    write_json(Path(role_style_map_path), role_style_map)
    plan["role_style_map"] = role_style_map_path
    print(f"[apply] role_style_map={role_style_map_path}", flush=True)
    if args.skip_named_style:
        role_map = {}
        grouped, skipped = {}, []
        char_map: dict[str, dict[str, str]] = {}
        char_grouped, char_skipped = {}, []
    else:
        try:
            role_map = receipt_role_map(receipt)
        except RuntimeError:
            role_map = {}
        role_map.update(copy_format_role_entries(copy_plan, "paragraph"))
        grouped, skipped = group_paragraph_applies(
            student_profile,
            range_by_idx,
            role_map,
            DEFAULT_ROLE_ALIASES,
        )
        char_map = receipt_character_role_map(receipt)
        char_map.update(copy_format_role_entries(copy_plan, "character"))
        char_grouped, char_skipped = group_character_applies(
            student_profile, range_by_idx, char_map, DEFAULT_ROLE_ALIASES
        )
    plan["grouped"] = {role: items for role, items in grouped.items()}
    plan["character_grouped"] = {style_id: items for style_id, items in char_grouped.items()}
    plan["skipped_blocks"] = skipped
    plan["skipped_runs"] = char_skipped
    if not args.skip_table:
        table_samples_for_layout = (results.get("register") or {}).get("table_samples")
        if not isinstance(table_samples_for_layout, list):
            table_samples_for_layout, _ = pick_table_samples(
                template_profile, student_profile, template_file_id
            )
        results["table"] = apply_student_tables(
            student_file_id=student_file_id,
            student_profile=student_profile,
            receipt=receipt,
            table_samples=table_samples_for_layout,
            template_content=template_content,
            student_content=student_content,
        )
        results["table_cell_text"] = apply_student_table_cell_text(
            student_file_id=student_file_id,
            student_profile=student_profile,
            receipt=receipt,
        )
    if not args.skip_named_style:
        live_grouped = index_paragraphs_grouped(
            get_document_content(student_file_id, include_properties=False)
        )
        style_results: dict[str, Any] = {}
        for style_role, items in grouped.items():
            style_id = role_map[style_role]["style_id"]
            print(f"[apply] {style_role!r} style_id={style_id!r} n={len(items)}", flush=True)
            applier = (
                copy_format_applier(student_file_id, template_file_id, copy_plan[style_role])
                if style_role in copy_plan
                else None
            )
            style_results[style_role] = apply_paragraph_style_items(
                student_file_id, style_id, items, live_grouped, apply_ranges=applier
            )
            info = style_results[style_role]
            if info.get("errors"):
                for err in info["errors"][:8]:
                    print(f"  error {err}", flush=True)
            print(f"  -> ok={info['ok']} count={info['count']} mode={info['mode']}", flush=True)
        live_grouped = index_paragraphs_grouped(
            get_document_content(student_file_id, include_properties=False)
        )
        char_results: dict[str, Any] = {}
        for style_id, items in char_grouped.items():
            print(f"[apply-rstyle] style_id={style_id!r} n={len(items)}", flush=True)
            copy_key = style_id[len(COPY_FORMAT_STYLE_PREFIX):] if style_id.startswith(COPY_FORMAT_STYLE_PREFIX) else ""
            applier = (
                copy_format_applier(student_file_id, template_file_id, copy_plan[copy_key])
                if copy_key in copy_plan
                else None
            )
            char_results[style_id] = apply_character_style_items(
                student_file_id, style_id, items, live_grouped, apply_ranges=applier
            )
            info = char_results[style_id]
            if info.get("errors"):
                for err in info["errors"][:8]:
                    print(f"  error {err}", flush=True)
            print(f"  -> ok={info['ok']} count={info['count']} mode={info['mode']}", flush=True)
        live_notes = get_document_content(student_file_id, include_properties=False)
        note_results: dict[str, Any] = {}
        for kind in (NOTE_KIND_FOOTNOTE, NOTE_KIND_ENDNOTE):
            grouped_notes, skipped_notes = group_note_applies(
                student_profile, live_notes, role_map, kind
            )
            plan[f"skipped_{kind}s"] = skipped_notes
            for style_role, items in grouped_notes.items():
                style_id = str((role_map.get(style_role) or {}).get("style_id") or "")
                print(
                    f"[apply-{kind}] {style_role!r} style_id={style_id!r} n={len(items)}",
                    flush=True,
                )
                info = apply_note_style_items(
                    student_file_id, style_id, items, apply_named_style_payload
                )
                note_results[f"{kind}:{style_role}"] = info
                if info.get("errors"):
                    for err in info["errors"][:8]:
                        print(f"  error {err}", flush=True)
                print(f"  -> ok={info['ok']} count={info['count']} mode={info['mode']}", flush=True)
        results["named_style"] = style_results
        results["character_style"] = char_results
        results["note_style"] = note_results
        if copy_plan:
            merge_copy_format_receipt(receipt, copy_plan)
            role_style_map = role_style_map_from_receipt(receipt)
            write_json(Path(role_style_map_path), role_style_map)
    if layout_has_desired(sections_layout) and not args.skip_section:
        if args.spec_text_mode:
            results["section"] = apply_spec_text_sections(
                student_file_id=student_file_id,
                layout=sections_layout,
                range_by_idx=section_range_by_idx,
                copy_regions=student_copy_regions,
                default_page_style=deferred_spec_page_style,
            )
        else:
            results["section"] = apply_non_cover_sections(
                student_file_id=student_file_id,
                template_file_id=template_file_id,
                layout=sections_layout,
                template_profile=template_profile,
                range_by_idx=section_range_by_idx,
                copy_paste_para_idx=copy_paste_para_indices(student_profile),
                copy_regions=student_copy_regions,
            )
        print(f"[section] ok={results['section'].get('ok')}", flush=True)
    if not args.register_only:
        results["page_start_intents"] = validate_page_start_intents(
            student_file_id=student_file_id,
            layout=sections_layout,
            student_profile=student_profile,
        )
        print(
            "[page-start-intent] "
            f"resolved={len(results['page_start_intents'].get('resolved') or [])}",
            flush=True,
        )
    if not args.skip_page_break:
        results["hard_page_break"] = apply_planned_hard_page_breaks(
            student_file_id=student_file_id,
            layout=sections_layout,
            template_profile=template_profile,
            student_profile=student_profile,
            spec_text_mode=True,
        )
        print(
            f"[hard-page-break] ok={results['hard_page_break'].get('ok')} "
            f"applied={len(results['hard_page_break'].get('applied') or [])}",
            flush=True,
        )
    if layout_has_desired(sections_layout) and not args.skip_header_footer:
        assert_sections_applied(student_file_id, sections_layout)
    section_plan: list[dict[str, Any]] = []
    if layout_has_desired(sections_layout):
        section_plan = section_plan_after_cover(
            student_file_id=student_file_id,
            layout=sections_layout,
            template_profile=template_profile,
            range_by_idx=section_range_by_idx,
            results=results,
        )
        plan["section_plan"] = section_plan
    if not args.skip_header_footer:
        results["header_footer"] = apply_header_footer(
            student_file_id=student_file_id,
            student_profile=student_profile,
            section_plan=section_plan,
            receipt=receipt,
            artifact_dir=artifact_dir,
            sections_layout=sections_layout,
            template_profile=template_profile,
            template_content=template_content,
            template_docx=template_docx or args.template_file_id,
            role_format=role_format,
        )
        print(
            f"[hf] ok={results['header_footer'].get('ok')} "
            f"skipped={results['header_footer'].get('skipped')}",
            flush=True,
        )
    elif layout_has_desired(sections_layout) and not args.register_only:
        results["header_footer"] = write_hf_skip_artifact(
            artifact_dir=artifact_dir,
            section_plan=section_plan,
            sections_layout=sections_layout,
            reason="--skip-header-footer",
        )
    if not args.skip_page_break:
        results["page_break"] = apply_page_break_cleanup(
            student_file_id=student_file_id,
            section_plan=section_plan,
            student_profile=student_profile,
            artifact_dir=artifact_dir,
        )
        print(
            f"[page-break] ok={results['page_break'].get('ok')} "
            f"deleted={len(results['page_break'].get('deleted') or [])} "
            f"alarms={len(results['page_break'].get('empty_page_alarms') or [])}",
            flush=True,
        )
    if not args.skip_toc:
        if args.spec_text_mode:
            results["toc"] = apply_spec_text_toc(
                student_file_id=student_file_id,
                layout=sections_layout,
                artifact_dir=artifact_dir,
                student_profile=student_profile,
            )
        else:
            results["toc"] = apply_toc(
                student_file_id=student_file_id,
                template_file_id=template_file_id,
                student_profile=student_profile,
                template_content=template_content,
                artifact_dir=artifact_dir,
                max_level=as_dict(sections_layout.get("toc")).get("max_level"),
            )
        print(f"[toc] ok={results['toc'].get('ok')} insert_idx={results['toc'].get('insert_idx')}", flush=True)
    save_target = save_as or student_docx
    save_args: dict[str, Any] = {
        "file_id": student_file_id,
        "file_path": save_target,
    }
    save_resp = mcp("save_file", save_args)
    print(f"[apply] save_as={save_as} resp={save_resp}", flush=True)
    saved_docx = save_target
    if saved_docx:
        print(f"[apply] saved_docx={saved_docx}", flush=True)
        plan["saved_docx"] = saved_docx
        note_num = pending_note_num_fmt(
            saved_docx=saved_docx,
            template_docx=template_docx,
            role_format=role_format,
            spec_text_mode=bool(args.spec_text_mode),
        )
        if note_num:
            results["note_num_fmt_pending"] = note_num
            plan["note_num_fmt_pending"] = note_num
    plan["file_id"] = student_file_id
    plan["template_file_id"] = template_file_id
    plan["results"] = results
    ok = True
    if "doc_default" in results:
        ok = ok and bool(results["doc_default"].get("ok"))
    if "register" in results:
        ok = ok and bool(results["register"].get("ok"))
    if "table" in results:
        ok = ok and bool(results["table"].get("ok"))
    if "table_cell_text" in results:
        ok = ok and bool(results["table_cell_text"].get("ok"))
    if "named_style" in results:
        ok = ok and all(item.get("ok") for item in results["named_style"].values())
    if "character_style" in results:
        ok = ok and all(item.get("ok") for item in results["character_style"].values())
    if "note_style" in results:
        ok = ok and all(item.get("ok") for item in results["note_style"].values())
    if "section" in results:
        ok = ok and bool(results["section"].get("ok"))
    if "page_start_intents" in results:
        ok = ok and bool(results["page_start_intents"].get("ok"))
    if "header_footer" in results:
        ok = ok and bool(results["header_footer"].get("ok"))
    if "toc" in results:
        ok = ok and bool(results["toc"].get("ok"))
    if "hard_page_break" in results:
        ok = ok and bool(results["hard_page_break"].get("ok"))
    if "page_break" in results:
        ok = ok and bool(results["page_break"].get("ok"))
    if not ok and backup_path and student_docx:
        restore_student_from_stage5_backup(
            student_docx=student_docx,
            backup_path=backup_path,
            student_file_id=student_file_id,
        )
        print("[backup] Stage 5 未全部成功，已恢复备份", flush=True)
    elif ok and student_docx:
        stage5_done_path(artifact_dir).write_text("done\n", encoding="utf-8")
    stage5_state["committed"] = True
    brief_path = Path(artifact_dir) / "apply_brief.txt"
    brief_text = build_apply_brief(
        results=results,
        skipped_blocks=skipped,
        skipped_runs=char_skipped,
        saved_docx=saved_docx,
        overall_ok=bool(ok),
        spec_text_mode=bool(args.spec_text_mode),
        dry_run=False,
        role_style_map_path=role_style_map_path,
        receipt=receipt,
    )
    brief_path.write_text(brief_text, encoding="utf-8")
    print(f"[apply] brief={brief_path}", flush=True)
    return 0 if ok else 1
if __name__ == "__main__":
    raise SystemExit(main())
