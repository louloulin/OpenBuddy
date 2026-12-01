#!/usr/bin/env python3
# Copyright (c) 2026, Tencent Inc.
"""论文 roles json 的段落 / 表格 / run 分层（库，无独立 CLI）。

行为：段落、表格、run、格子都可以挂 role；空 role 表示
本轮不改（copy 区预填的段也留空）。段 role 注册 pstyle；run role 注册 rstyle（名加「字符」后缀）。
只打了段 role 时 pstyle 含 rpr。模型可按原文重切 runs[].text（只改
text/role）；realize_profile_run_splits 按 snapshot 字符匹配回填 range。
学生用到的非空 role 必须在模板 json 同一层出现。

主要入口：
  validate_student_roles_against_template(...)

  realize_profile_run_splits(
      profile,                  原地改 blocks[].runs
      content_doc,              对应 *_content_snapshot.json
      label="",                 日志前缀（student / template）
  ) -> list[str]                切分日志；拼不回原文则 raise RunPlanError

  realize_run_plan(source_runs, plan_runs) -> list[dict]
      单段切分：plan 的 {text, role} 在 snapshot runs 上从左切并回填 range。
      math/image 整枚不可切。

  live_visible_text_gcp_range(block, needle, hint_visible_start=None)
      在 live 段可见文本里找 needle，返回绝对 GCP。批注占位不算可见文本，
      禁止 live_begin + snapshot 相对偏移。

  configure_copy_region_roles / is_copy_region_role / is_preserve_role / is_skip_role /
  is_toc_entry_role
      复制区 role（``复制段`` 与 paper_spec 里 copy_region component 的 slot 名）
      不套 named style，格式跟着复制来源走。复制区由 component 模型决定，不按
      role 名称前缀判断；compose 出来的 role 一律照常注册并套用。
  character_style_role(role)    段 role → 「{role}字符」
  labeled_runs / labeled_cells / paragraph_block_role
  block_text_runs_fully_labeled(block)  段内有字文本 run 是否全部绑了字符 role
"""
from __future__ import annotations
import json
import os
from typing import Any, Iterable
SKIP_ROLES = {"", "复制段"}
COPY_PASTE_ROLE = "复制段"
TOC_TITLE_ROLE = "目录标题"
_TOC_TITLE_ROLE = TOC_TITLE_ROLE
TOC_ENTRY_ROLE = "目录条目"
CHARACTER_STYLE_SUFFIX = "字符"
FORMULA_ROLE = "公式"
VISIBLE_RUN_TYPES = {"text", "image", "math", "hyperlink"}
MATH_TEXT_MARKER = "[math]"
IMAGE_TEXT_MARKER = "[image]"
_COPY_REGION_ROLES: set[str] = set()
_PRESERVE_ROLES: set[str] = set()
def configure_copy_region_roles(names: Iterable[str]) -> None:
    _COPY_REGION_ROLES.clear()
    _COPY_REGION_ROLES.update(
        cleaned for name in names if (cleaned := str(name or "").strip())
    )
def configure_preserve_roles(names: Iterable[str]) -> None:
    _PRESERVE_ROLES.clear()
    _PRESERVE_ROLES.update(
        cleaned for name in names if (cleaned := str(name or "").strip())
    )
def is_preserve_role(role: str) -> bool:
    name = str(role or "").strip()
    return bool(name) and name in _PRESERVE_ROLES
def configure_toc_title_role(name: str) -> None:
    global _TOC_TITLE_ROLE
    _TOC_TITLE_ROLE = str(name or "").strip() or TOC_TITLE_ROLE
def toc_title_role() -> str:
    return _TOC_TITLE_ROLE
def is_copy_region_role(role: str) -> bool:
    name = str(role or "").strip()
    return bool(name) and (name == COPY_PASTE_ROLE or name in _COPY_REGION_ROLES)
def is_skip_role(role: str) -> bool:
    return role in SKIP_ROLES
def is_toc_entry_role(role: str) -> bool:
    return str(role or "").strip() == TOC_ENTRY_ROLE
def is_named_style_skip_role(role: str) -> bool:
    return (
        is_skip_role(role)
        or is_copy_region_role(role)
        or is_preserve_role(role)
        or is_toc_entry_role(role)
    )
def character_style_role(role: str) -> str:
    return f"{role}{CHARACTER_STYLE_SUFFIX}"
def run_role(run: dict[str, Any]) -> str:
    return str(run.get("role") or "").strip()
def labeled_runs(block: dict[str, Any]) -> list[dict[str, Any]]:
    runs = block.get("runs")
    if not isinstance(runs, list):
        return []
    return [run for run in runs if isinstance(run, dict)]
def labeled_cells(block: dict[str, Any]) -> list[dict[str, Any]]:
    cells = block.get("cells")
    if not isinstance(cells, list):
        return []
    return [cell for cell in cells if isinstance(cell, dict)]
def cell_role(cell: dict[str, Any]) -> str:
    return str(cell.get("role") or "").strip()
def paragraph_block_role(block: dict[str, Any]) -> str:
    return str(block.get("role") or "").strip()
def block_has_run_roles(block: dict[str, Any]) -> bool:
    return any(not is_skip_role(run_role(run)) for run in labeled_runs(block))
def block_text_runs_fully_labeled(block: dict[str, Any]) -> bool:
    text_runs = [
        run
        for run in labeled_runs(block)
        if str(run.get("type") or "text") in {"text", "hyperlink"}
        and str(run.get("text") or run.get("t") or "").strip()
    ]
    return bool(text_runs) and all(not is_skip_role(run_role(run)) for run in text_runs)
def block_roles(block: dict[str, Any]) -> list[str]:
    out: list[str] = []
    role = paragraph_block_role(block)
    if role:
        out.append(role)
    if str(block.get("type") or "paragraph") == "paragraph":
        for run in labeled_runs(block):
            run_name = run_role(run)
            if run_name:
                out.append(run_name)
    if str(block.get("type") or "") == "table":
        for cell in labeled_cells(block):
            name = cell_role(cell)
            if name:
                out.append(name)
    return out
def count_labeled_role_blocks(profile: dict[str, Any]) -> tuple[int, int]:
    blocks = [block for block in (profile.get("blocks") or []) if isinstance(block, dict)]
    notes = [
        item
        for key in ("footnotes", "endnotes")
        for item in (profile.get(key) or [])
        if isinstance(item, dict)
    ]
    labeled = 0
    for block in blocks:
        names = [name for name in block_roles(block) if name and not is_skip_role(name)]
        if names:
            labeled += 1
    for item in notes:
        role = str(item.get("role") or "").strip()
        if role and not is_skip_role(role):
            labeled += 1
    return len(blocks) + len(notes), labeled
def block_primary_role(block: dict[str, Any]) -> str:
    if str(block.get("type") or "paragraph") != "paragraph":
        return paragraph_block_role(block)
    para_role = paragraph_block_role(block)
    if para_role and not is_skip_role(para_role):
        return para_role
    roles = [role for role in block_roles(block) if not is_skip_role(role)]
    if FORMULA_ROLE in roles:
        return FORMULA_ROLE
    unique = {role for role in roles if not is_copy_region_role(role)}
    if len(unique) == 1:
        return next(iter(unique))
    if unique:
        for role in roles:
            if role in unique:
                return role
    return roles[0] if roles else ""
def paragraph_is_copy_region(block: dict[str, Any]) -> bool:
    if is_copy_region_role(str(block.get("role") or "").strip()):
        return True
    return any(is_copy_region_role(role) for role in block_roles(block))
def collect_roles_by_layer(profile: dict[str, Any]) -> dict[str, set[str]]:
    layers = {
        "paragraph": set(),
        "run": set(),
        "table": set(),
        "image": set(),
        "cell": set(),
        "footnote": set(),
        "endnote": set(),
    }
    for block in profile.get("blocks") or []:
        if not isinstance(block, dict):
            continue
        block_type = str(block.get("type") or "paragraph")
        role = paragraph_block_role(block)
        if role and not is_skip_role(role):
            if block_type == "table":
                layers["table"].add(role)
            elif block_type == "paragraph":
                layers["paragraph"].add(role)
            else:
                layers["image"].add(role)
        if block_type == "table":
            for cell in labeled_cells(block):
                name = cell_role(cell)
                if name and not is_skip_role(name):
                    layers["cell"].add(name)
        if block_type == "paragraph":
            for run in labeled_runs(block):
                run_name = run_role(run)
                if run_name and not is_skip_role(run_name):
                    layers["run"].add(run_name)
    for image in profile.get("images") or []:
        if not isinstance(image, dict):
            continue
        role = str(image.get("role") or "").strip()
        if role and not is_skip_role(role):
            layers["image"].add(role)
    for item in profile.get("footnotes") or []:
        if not isinstance(item, dict):
            continue
        role = str(item.get("role") or "").strip()
        if role and not is_skip_role(role):
            layers["footnote"].add(role)
    for item in profile.get("endnotes") or []:
        if not isinstance(item, dict):
            continue
        role = str(item.get("role") or "").strip()
        if role and not is_skip_role(role):
            layers["endnote"].add(role)
    return layers
def validate_student_roles_against_template(
    student_profile: dict[str, Any],
    template_profile: dict[str, Any],
    extra_template: dict[str, set[str]] | None = None,
) -> list[str]:
    student = collect_roles_by_layer(student_profile)
    template = collect_roles_by_layer(template_profile)
    for layer, roles in student.items():
        student[layer] = {role for role in roles if not is_preserve_role(role)}
    if extra_template:
        for layer, roles in extra_template.items():
            template.setdefault(layer, set()).update(roles)
    layer_names = {
        "paragraph": "段落",
        "run": "run",
        "table": "表格",
        "image": "图片",
        "cell": "表格格子",
        "footnote": "脚注",
        "endnote": "尾注",
    }
    errors: list[str] = []
    for layer, student_roles in student.items():
        missing = sorted(student_roles - template.get(layer, set()))
        if missing:
            errors.append(
                f"学生{layer_names[layer]} role {missing} 未在模板 {layer} 层出现"
            )
    return errors
def copy_paste_para_indices(profile: dict[str, Any]) -> list[int]:
    raw = profile.get("copy_paste_para_idx")
    if isinstance(raw, list):
        return sorted(
            {
                int(i)
                for i in raw
                if isinstance(i, int) and not isinstance(i, bool)
            }
        )
    out: list[int] = []
    for block in profile.get("blocks") or []:
        if not isinstance(block, dict):
            continue
        if paragraph_block_role(block) != COPY_PASTE_ROLE:
            continue
        para_idx = block.get("para_idx")
        if isinstance(para_idx, int):
            out.append(para_idx)
    return sorted(set(out))
def copy_regions(profile: dict[str, Any]) -> list[dict[str, Any]]:
    raw = profile.get("copy_regions")
    if not isinstance(raw, list):
        return []
    return [dict(region) for region in raw if isinstance(region, dict)]
def restore_copy_paste_idx_from_apply(profile: dict[str, Any], apply_path: str) -> None:
    has_indices = bool(copy_paste_para_indices(profile))
    has_regions = bool(copy_regions(profile))
    if has_indices and has_regions:
        return
    if not apply_path or not os.path.isfile(apply_path):
        return
    try:
        with open(apply_path, encoding="utf-8") as handle:
            payload = json.load(handle)
    except (OSError, json.JSONDecodeError):
        return
    if not isinstance(payload, dict):
        return
    if not has_indices:
        raw = payload.get("copy_paste_para_idx")
        if isinstance(raw, list):
            indices = [
                int(i)
                for i in raw
                if isinstance(i, int) and not isinstance(i, bool)
            ]
            if indices:
                profile["copy_paste_para_idx"] = indices
    if not has_regions:
        regions = payload.get("copy_regions")
        if isinstance(regions, list) and regions:
            profile["copy_regions"] = [
                dict(region) for region in regions if isinstance(region, dict)
            ]
def stamp_copy_paste_roles(profile: dict[str, Any], para_indices: list[int]) -> None:
    wanted = sorted(
        {int(i) for i in para_indices if isinstance(i, int) and not isinstance(i, bool)}
    )
    profile["copy_paste_para_idx"] = wanted
    wanted_set = set(wanted)
    for block in profile.get("blocks") or []:
        if not isinstance(block, dict):
            continue
        para_idx = block.get("para_idx")
        if isinstance(para_idx, int) and para_idx in wanted_set:
            block["role"] = ""
    for image in profile.get("images") or []:
        if not isinstance(image, dict):
            continue
        nearby = image.get("nearby_para_idx")
        if isinstance(nearby, int) and nearby in wanted_set:
            image["role"] = ""
def _slot_text(slot: dict[str, Any]) -> str:
    stype = str(slot.get("type") or "")
    if stype == "text":
        return str(slot.get("t") or "")
    if stype == "image":
        return IMAGE_TEXT_MARKER
    if stype == "math":
        latex = str(slot.get("latex") or "").strip()
        return f"{MATH_TEXT_MARKER} {latex}" if latex else MATH_TEXT_MARKER
    if stype == "hyperlink":
        return str(slot.get("display_text") or slot.get("address") or "[hyperlink]")
    return ""
def _copy_slot_range(slot: dict[str, Any]) -> dict[str, int] | None:
    rng = slot.get("range")
    if not isinstance(rng, dict):
        return None
    start, end = rng.get("start"), rng.get("end")
    if isinstance(start, int) and isinstance(end, int) and end >= start:
        return {"start": start, "end": end}
    return None
def extract_runs_from_snapshot_block(
    block: dict[str, Any], *, keep_rpr: bool = False
) -> list[dict[str, Any]]:
    runs: list[dict[str, Any]] = []
    slots = block.get("runs") or []
    for slot in slots:
        if not isinstance(slot, dict):
            continue
        stype = str(slot.get("type") or "")
        if stype not in VISIBLE_RUN_TYPES:
            continue
        run: dict[str, Any] = {
            "run_idx": len(runs),
            "type": stype,
            "text": _slot_text(slot),
            "role": "",
        }
        rng = _copy_slot_range(slot)
        if rng is not None:
            run["range"] = rng
        rstyle = str(slot.get("rstyle") or "").strip()
        if rstyle:
            run["rstyle"] = rstyle
        if keep_rpr and isinstance(slot.get("rpr"), dict) and slot["rpr"]:
            run["rpr"] = dict(slot["rpr"])
        runs.append(run)
    has_math = any(isinstance(slot, dict) and slot.get("type") == "math" for slot in slots)
    if has_math and not any(run.get("type") == "math" for run in runs):
        runs.append({"run_idx": len(runs), "type": "math", "text": MATH_TEXT_MARKER, "role": ""})
    if not runs:
        runs.append({"run_idx": 0, "type": "text", "text": "", "role": "", "blank": True})
    return runs
def run_is_blank(run: dict[str, Any]) -> bool:
    if run.get("blank") is True:
        return True
    if str(run.get("type") or "") != "text":
        return False
    return not str(run.get("text") or "").strip()
class RunPlanError(ValueError):
    pass
def concat_run_texts(runs: list[dict[str, Any]]) -> str:
    return "".join(str(run.get("text") or "") for run in runs if isinstance(run, dict))
def content_paragraphs_by_idx(content_doc: dict[str, Any]) -> dict[int, dict[str, Any]]:
    blocks = (content_doc.get("content") or {}).get("blocks") or content_doc.get("blocks") or []
    out: dict[int, dict[str, Any]] = {}
    for block in blocks:
        if not isinstance(block, dict) or str(block.get("type") or "") != "paragraph":
            continue
        para_idx = block.get("para_idx")
        if isinstance(para_idx, int):
            out[para_idx] = block
    return out
def _run_rel_range(run: dict[str, Any]) -> dict[str, int] | None:
    rng = run.get("range")
    if not isinstance(rng, dict):
        return None
    start, end = rng.get("start"), rng.get("end")
    if isinstance(start, int) and isinstance(end, int) and end >= start:
        return {"start": start, "end": end}
    return None
def _run_is_char_splittable(run: dict[str, Any]) -> bool:
    stype = str(run.get("type") or "text")
    if stype not in {"text", "hyperlink"}:
        return False
    rng = _run_rel_range(run)
    if rng is None:
        return False
    return len(str(run.get("text") or "")) == (rng["end"] - rng["start"])
def _mismatch_message(source_text: str, plan_text: str) -> str:
    idx = 0
    limit = min(len(source_text), len(plan_text))
    while idx < limit and source_text[idx] == plan_text[idx]:
        idx += 1
    src_ch = source_text[idx] if idx < len(source_text) else "<eof>"
    plan_ch = plan_text[idx] if idx < len(plan_text) else "<eof>"
    return (
        "runs[].text 拼接必须等于原文，禁止改字/改标点\n"
        f"  snapshot({len(source_text)}): {_truncate(source_text)!r}\n"
        f"  roles   ({len(plan_text)}): {_truncate(plan_text)!r}\n"
        f"  首次不同 @{idx} snapshot={src_ch!r} roles={plan_ch!r}"
    )
def _emit_fragment(
    source: dict[str, Any],
    *,
    text: str,
    role: str,
    rel_start: int | None,
    rel_end: int | None,
) -> dict[str, Any]:
    out: dict[str, Any] = {
        "type": str(source.get("type") or "text"),
        "text": text,
        "role": role,
    }
    if source.get("blank") is True and not text:
        out["blank"] = True
    rng = _run_rel_range(source)
    if rng is not None:
        if rel_start is None or rel_end is None:
            out["range"] = {"start": rng["start"], "end": rng["end"]}
        else:
            out["range"] = {"start": rng["start"] + rel_start, "end": rng["start"] + rel_end}
    return out
def _merge_contiguous_fragments(fragments: list[dict[str, Any]]) -> list[dict[str, Any]]:
    if not fragments:
        return []
    merged: list[dict[str, Any]] = [fragments[0]]
    for item in fragments[1:]:
        prev = merged[-1]
        prev_rng = _run_rel_range(prev)
        cur_rng = _run_rel_range(item)
        same = (
            prev.get("type") == item.get("type")
            and run_role(prev) == run_role(item)
            and str(prev.get("type") or "text") in {"text", "hyperlink"}
            and prev_rng is not None
            and cur_rng is not None
            and prev_rng["end"] == cur_rng["start"]
        )
        if same:
            prev["text"] = str(prev.get("text") or "") + str(item.get("text") or "")
            prev["range"] = {"start": prev_rng["start"], "end": cur_rng["end"]}
        else:
            merged.append(item)
    return merged
def realize_run_plan(
    source_runs: list[dict[str, Any]],
    plan_runs: list[dict[str, Any]],
) -> list[dict[str, Any]]:
    source = [run for run in source_runs if isinstance(run, dict)]
    plan = [run for run in plan_runs if isinstance(run, dict)]
    if not plan:
        return [dict(run) for run in source]
    source_text = concat_run_texts(source)
    plan_text = concat_run_texts(plan)
    if source_text != plan_text:
        raise RunPlanError(_mismatch_message(source_text, plan_text))
    same_shape = len(plan) == len(source) and all(
        str(piece.get("text") or "") == str(src.get("text") or "")
        for piece, src in zip(plan, source)
    )
    if same_shape:
        out: list[dict[str, Any]] = []
        for idx, (piece, src) in enumerate(zip(plan, source)):
            item = dict(src)
            item["run_idx"] = idx
            item["role"] = run_role(piece)
            item["text"] = str(src.get("text") or "")
            out.append(item)
        return out
    out: list[dict[str, Any]] = []
    src_i = 0
    src_off = 0
    for piece in plan:
        piece_text = str(piece.get("text") or "")
        role = run_role(piece)
        if not piece_text:
            continue
        remaining = piece_text
        fragments: list[dict[str, Any]] = []
        while remaining:
            if src_i >= len(source):
                raise RunPlanError("切分指针超出 snapshot runs（内部错误）")
            src = source[src_i]
            src_text = str(src.get("text") or "")
            if src_off == len(src_text):
                src_i += 1
                src_off = 0
                continue
            avail = src_text[src_off:]
            if not _run_is_char_splittable(src):
                if src_off != 0:
                    raise RunPlanError(
                        f"不能从中间切开 type={src.get('type')} 的 run："
                        f"{_truncate(src_text, 40)!r}"
                    )
                if remaining.startswith(avail):
                    fragments.append(
                        _emit_fragment(src, text=avail, role=role, rel_start=None, rel_end=None)
                    )
                    remaining = remaining[len(avail) :]
                    src_i += 1
                    src_off = 0
                    continue
                if avail.startswith(remaining):
                    raise RunPlanError(
                        f"不能切开 type={src.get('type')} 的 run"
                        f"（非 text，或 text 长度与 range 不一致）：{_truncate(src_text, 40)!r}"
                    )
                raise RunPlanError(
                    f"切分与 snapshot run 错位：plan 剩余 {_truncate(remaining, 40)!r} "
                    f"对不上 {_truncate(avail, 40)!r}"
                )
            take = min(len(remaining), len(avail))
            chunk = remaining[:take]
            if avail[:take] != chunk:
                raise RunPlanError(
                    f"切分与 snapshot run 错位：plan {_truncate(chunk, 40)!r} "
                    f"对不上 {_truncate(avail[:take], 40)!r}"
                )
            fragments.append(
                _emit_fragment(
                    src,
                    text=chunk,
                    role=role,
                    rel_start=src_off,
                    rel_end=src_off + take,
                )
            )
            remaining = remaining[take:]
            src_off += take
            if src_off >= len(src_text):
                src_i += 1
                src_off = 0
        out.extend(_merge_contiguous_fragments(fragments))
    while src_i < len(source):
        leftover = str(source[src_i].get("text") or "")
        if src_off < len(leftover):
            raise RunPlanError("原文末尾未被 plan 吃完（内部错误）")
        src_i += 1
        src_off = 0
    for idx, run in enumerate(out):
        run["run_idx"] = idx
    return out
def realize_profile_run_splits(
    profile: dict[str, Any],
    content_doc: dict[str, Any],
    *,
    label: str = "",
) -> list[str]:
    paragraphs = content_paragraphs_by_idx(content_doc)
    logs: list[str] = []
    errors: list[str] = []
    prefix = f"{label} " if label else ""
    for block in profile.get("blocks") or []:
        if not isinstance(block, dict) or str(block.get("type") or "paragraph") != "paragraph":
            continue
        plan = labeled_runs(block)
        if not plan:
            continue
        para_idx = block.get("para_idx")
        loc = f"{prefix}para_idx={para_idx} block_id={block.get('block_id') or '-'}"
        has_run_role = any(not is_skip_role(run_role(run)) for run in plan)
        if not isinstance(para_idx, int):
            if has_run_role:
                errors.append(f"{loc}: 缺 para_idx，无法按 snapshot 切 run")
            continue
        snap = paragraphs.get(para_idx)
        if snap is None:
            if has_run_role:
                errors.append(f"{loc}: snapshot 没有该段")
            continue
        source = extract_runs_from_snapshot_block(snap)
        try:
            new_runs = realize_run_plan(source, plan)
        except RunPlanError as exc:
            errors.append(f"{loc}: {exc}")
            continue
        geometry_changed = len(new_runs) != len(source) or any(
            str(left.get("text") or "") != str(right.get("text") or "")
            for left, right in zip(new_runs, source)
        )
        block["runs"] = new_runs
        if geometry_changed:
            logs.append(f"{loc}: {len(source)} run → {len(new_runs)} run")
    if errors:
        raise RunPlanError("run 切分失败:\n  " + "\n  ".join(errors))
    return logs
def pick_character_prototype_run(
    profile: dict[str, Any], role: str
) -> tuple[dict[str, Any], dict[str, Any]] | None:
    for block in profile.get("blocks") or []:
        if not isinstance(block, dict) or str(block.get("type") or "paragraph") != "paragraph":
            continue
        candidates: list[dict[str, Any]] = []
        for run in labeled_runs(block):
            if run_role(run) != role:
                continue
            if str(run.get("type") or "") != "text":
                continue
            if run_is_blank(run):
                continue
            rng = run.get("range")
            if not isinstance(rng, dict):
                continue
            if not isinstance(rng.get("start"), int) or not isinstance(rng.get("end"), int):
                continue
            if int(rng["end"]) <= int(rng["start"]):
                continue
            candidates.append(run)
        if candidates:
            chosen = max(candidates, key=lambda item: len(str(item.get("text") or "").strip()))
            return block, chosen
    return None
def absolute_run_range(
    para_range: dict[str, int], run: dict[str, Any]
) -> dict[str, int] | None:
    rel = run.get("range")
    if not isinstance(rel, dict):
        return None
    start, end = rel.get("start"), rel.get("end")
    begin = para_range.get("begin")
    if not isinstance(start, int) or not isinstance(end, int) or not isinstance(begin, int):
        return None
    abs_begin = begin + start
    abs_end = begin + end
    if abs_end <= abs_begin:
        return None
    return {"begin": abs_begin, "end": abs_end}
def block_identity(block: dict[str, Any]) -> str:
    for key in ("id", "para_id", "paragraph_id"):
        value = block.get(key)
        if value is not None and str(value).strip():
            return str(value).strip()
    return ""
def paragraph_gcp_range(block: dict[str, Any]) -> dict[str, int] | None:
    rng = block.get("range") or {}
    start = rng.get("start", block.get("idx", block.get("para_begin")))
    end = rng.get("end")
    if not isinstance(start, int):
        return None
    if not isinstance(end, int) or end < start:
        end = start + 1
    return {"begin": start, "end": end}
def index_paragraphs_grouped(content_doc: dict[str, Any]) -> dict[str, list[dict[str, Any]]]:
    blocks = (content_doc.get("content") or {}).get("blocks") or content_doc.get("blocks") or []
    out: dict[str, list[dict[str, Any]]] = {}
    for block in blocks:
        if not isinstance(block, dict) or block.get("type") != "paragraph":
            continue
        pid = block_identity(block)
        if pid:
            out.setdefault(pid, []).append(block)
    return out
def pick_live_paragraph(candidates: list[dict[str, Any]] | None, text: str) -> dict[str, Any] | None:
    if not candidates:
        return None
    if len(candidates) == 1:
        return candidates[0]
    needle = (text or "").strip()
    if not needle:
        return candidates[0]
    def _visible(block: dict[str, Any]) -> str:
        return str(block.get("text") or "").strip()
    exact = [block for block in candidates if _visible(block) == needle]
    if len(exact) == 1:
        return exact[0]
    prefix = [
        block
        for block in candidates
        if (visible := _visible(block))
        and (visible.startswith(needle) or needle.startswith(visible))
    ]
    if len(prefix) == 1:
        return prefix[0]
    contains = [block for block in candidates if needle in _visible(block)]
    if len(contains) == 1:
        return contains[0]
    ranked = exact or prefix or contains
    if ranked:
        return max(ranked, key=lambda block: len(_visible(block)))
    return candidates[0]
def live_visible_text_gcp_range(
    block: dict[str, Any],
    needle: str,
    *,
    hint_visible_start: int | None = None,
) -> dict[str, int] | None:
    if not needle:
        return None
    para = paragraph_gcp_range(block)
    if para is None:
        return None
    para_begin = para["begin"]
    visible = ""
    pieces: list[tuple[int, int, int, int]] = []
    for run in labeled_runs(block):
        if str(run.get("type") or "") not in {"text", "hyperlink"}:
            continue
        text = str(run.get("t") or run.get("text") or "")
        if not text:
            continue
        rel = run.get("range") if isinstance(run.get("range"), dict) else {}
        rel_s, rel_e = rel.get("start"), rel.get("end")
        if not isinstance(rel_s, int) or not isinstance(rel_e, int) or rel_e <= rel_s:
            continue
        vis_s = len(visible)
        visible += text
        vis_e = len(visible)
        pieces.append((vis_s, vis_e, para_begin + rel_s, para_begin + rel_e))
    if not pieces or not visible:
        return None
    n = len(needle)
    idx = -1
    if (
        isinstance(hint_visible_start, int)
        and hint_visible_start >= 0
        and hint_visible_start + n <= len(visible)
        and visible[hint_visible_start : hint_visible_start + n] == needle
    ):
        idx = hint_visible_start
    else:
        idx = visible.find(needle)
    if idx < 0:
        return None
    end = idx + n
    gcp_begin: int | None = None
    gcp_end: int | None = None
    pos = idx
    while pos < end:
        matched = False
        for vis_s, vis_e, gcp_s, gcp_e in pieces:
            if not (vis_s <= pos < vis_e):
                continue
            vis_len = vis_e - vis_s
            gcp_len = gcp_e - gcp_s
            off = pos - vis_s
            take = min(end, vis_e) - pos
            if vis_len != gcp_len:
                if vis_s == idx and vis_e == end:
                    return {"begin": gcp_s, "end": gcp_e}
                return None
            if gcp_begin is None:
                gcp_begin = gcp_s + off
            gcp_end = gcp_s + off + take
            pos += take
            matched = True
            break
        if not matched:
            return None
    if gcp_begin is None or gcp_end is None or gcp_end <= gcp_begin:
        return None
    return {"begin": gcp_begin, "end": gcp_end}
def _truncate(text: str, limit: int = 80) -> str:
    if len(text) > limit:
        return text[: limit - 3] + "..."
    return text
