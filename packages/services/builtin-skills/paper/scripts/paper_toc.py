#!/usr/bin/env python3
# Copyright (c) 2026, Tencent Inc.
"""目录处理（库，无独立 CLI，由 run_roles.py 调用）。

行为：目录标题留下。标题之后到下一份学生正文之前的旧目录（域结果、
点线假条目、空白段）一律删掉，不要求学生标「目录条目」，也不把第一条
未标注的假目录行当成正文停点。分节空段保留，避免拆掉 Stage 5 刚插的节。
然后在目录标题段 \\r 之后 doc_insert_toc
（max_level 取 spec 的 document.toc.max_level，没写才读模板 TOC 域 \\o "1-n"，默认 3）。toc 1…max_level 只从模板第一份
连续挂 toc 样式的段落取样；缺的级别用 named style 定义补左缩进，run
继承第一份目录的正文 rPr，避免把 TOC 域 \\h 的 Hyperlink 生效色写进样式。
模板没有 toc 样式段则不 register。没有 doc_update_toc，插入后页码缓存可能是 0。

主要入口：
  apply_toc(
      student_file_id,          学生副本 file_id
      template_file_id,         模版 file_id（采 toc 样式）
      student_profile,          学生 roles json（目录标题；条目可空）
      template_content,         模版 snapshot（TOC 域 max_level、toc 样段）
      artifact_dir,             兼容旧参数；摘要进 write_plan.results.toc
  ) -> dict

  student_has_toc_title(student_profile) -> bool
      学生是否填了目录标题；run_roles 据此校验必备结构。

  apply_spec_text_toc(
      student_file_id, layout, artifact_dir, student_profile=None
  ) -> dict
      规范文本模式：由 sections_layout.toc 显式启用；已有 TOC 只更新
      toc 1/2/3，缺 TOC 时在目录标题段落后插空段再 insert_toc，标题段保留。
"""
from __future__ import annotations
import re
from pathlib import Path
from typing import Any
from editor_open import mcp
from doc_snapshot import get_document_content
from paper_role_format import normalize_paragraph_style, normalize_run_style
from paper_role_runs import (
    block_identity,
    is_toc_entry_role,
    paragraph_block_role,
    pick_live_paragraph,
    toc_title_role,
)
TOC_FIELD_RE = re.compile(r"TOC\s*\\o\s*\"(\d+)\s*-\s*(\d+)\"", re.IGNORECASE)
TOC_ANY_FIELD_RE = re.compile(r"\bTOC\b", re.IGNORECASE)
FAKE_TOC_LEADER_RE = re.compile(r"[.．·…﹒⋯]{2,}\s*\d{0,4}\s*$")
TOC_ROLES = ("toc 1", "toc 2", "toc 3")
def student_has_toc_title(student_profile: dict[str, Any]) -> bool:
    for block in student_profile.get("blocks") or []:
        if not isinstance(block, dict) or str(block.get("type") or "") != "paragraph":
            continue
        if paragraph_block_role(block) == toc_title_role():
            return True
    return False
def compact(text: str) -> str:
    return re.sub(r"\s+", "", text or "")
def para_blocks(content: dict[str, Any]) -> list[dict[str, Any]]:
    blocks = ((content.get("content") or {}).get("blocks") or [])
    return [b for b in blocks if isinstance(b, dict) and b.get("type") == "paragraph"]
def block_text(block: dict[str, Any]) -> str:
    return str(block.get("text") or block.get("preview") or "").strip()
def block_style(block: dict[str, Any]) -> str:
    para = block.get("para") or block.get("paragraph") or {}
    if not isinstance(para, dict):
        return ""
    return str(para.get("pstyle") or para.get("style") or para.get("p_style") or "").strip()
def block_range(block: dict[str, Any]) -> dict[str, int]:
    rng = block.get("range") or {}
    return {"begin": int(rng["start"]), "end": int(rng["end"])}
def student_toc_title_texts(student_profile: dict[str, Any]) -> list[str]:
    out: list[str] = []
    for block in student_profile.get("blocks") or []:
        if not isinstance(block, dict) or str(block.get("type") or "") != "paragraph":
            continue
        if paragraph_block_role(block) != toc_title_role():
            continue
        text = str(block.get("text") or "").strip()
        if text:
            out.append(text)
    return out
def title_matches(block: dict[str, Any], title_texts: list[str]) -> bool:
    c = compact(block_text(block))
    if not c:
        return False
    return c in {compact(t) for t in title_texts}
def toc_entry_core(text: str) -> str:
    stripped = FAKE_TOC_LEADER_RE.sub("", text or "")
    stripped = re.sub(r"\s+\d{1,4}\s*$", "", stripped)
    return compact(stripped)
def looks_like_fake_toc_text(text: str, later_cores: set[str]) -> bool:
    raw = str(text or "").strip()
    if not raw:
        return False
    if FAKE_TOC_LEADER_RE.search(raw):
        return True
    core = toc_entry_core(raw)
    if core and core in later_cores and len(raw) <= 80 and not any(ch in raw for ch in "。！？"):
        return True
    return False
def later_toc_cores(blocks: list[dict[str, Any]], start: int) -> set[str]:
    cores: set[str] = set()
    for block in blocks[start:]:
        core = toc_entry_core(str(block.get("text") or ""))
        if core:
            cores.add(core)
    return cores
def student_toc_stop_anchor(student_profile: dict[str, Any]) -> dict[str, Any] | None:
    paras: list[dict[str, Any]] = []
    for block in student_profile.get("blocks") or []:
        if not isinstance(block, dict) or str(block.get("type") or "paragraph") != "paragraph":
            continue
        paras.append(block)
    after_title = False
    for i, block in enumerate(paras):
        role = paragraph_block_role(block)
        if role == toc_title_role():
            after_title = True
            continue
        if not after_title:
            continue
        if is_toc_entry_role(role):
            continue
        text = str(block.get("text") or "")
        if not compact(text):
            continue
        if looks_like_fake_toc_text(text, later_toc_cores(paras, i + 1)):
            continue
        return block
    return None
def paragraph_is_section_break_only(block: dict[str, Any]) -> bool:
    if compact(block_text(block)):
        return False
    return title_has_section_break(block)
def find_live_toc_stop(
    live_blocks: list[dict[str, Any]],
    *,
    title_end: int,
    anchor: dict[str, Any] | None,
) -> dict[str, Any] | None:
    if anchor is None:
        return None
    needle = compact(str(anchor.get("text") or ""))
    grouped: dict[str, list[dict[str, Any]]] = {}
    after_title: list[dict[str, Any]] = []
    for block in live_blocks:
        if block_range(block)["begin"] <= title_end:
            continue
        after_title.append(block)
        pid = block_identity(block)
        if pid:
            grouped.setdefault(pid, []).append(block)
    pid = str(anchor.get("para_id") or anchor.get("id") or "").strip()
    picked = pick_live_paragraph(grouped.get(pid), str(anchor.get("text") or ""))
    if picked is not None and block_range(picked)["begin"] > title_end:
        return picked
    if not needle:
        return None
    exact = [block for block in after_title if compact(block_text(block)) == needle]
    if exact:
        return exact[-1]
    return None
def looks_like_generated_toc(block: dict[str, Any]) -> bool:
    if toc_builtin_from_style(block_style(block)):
        return True
    text = block_text(block)
    if TOC_ANY_FIELD_RE.search(text) or "HYPERLINK" in text or "PAGEREF" in text:
        return True
    for slot in block.get("runs") or []:
        if not isinstance(slot, dict):
            continue
        code = str(slot.get("code") or slot.get("field_code") or "")
        if TOC_ANY_FIELD_RE.search(code) or "HYPERLINK" in code or "PAGEREF" in code:
            return True
        if str(slot.get("type") or "") in {"field", "toc"}:
            return True
    return False
def collect_old_toc_paragraphs(
    live_blocks: list[dict[str, Any]],
    title_texts: list[str],
    student_profile: dict[str, Any],
) -> list[dict[str, Any]]:
    title_block = None
    for block in live_blocks:
        if title_matches(block, title_texts):
            title_block = block
            break
    if title_block is None:
        return []
    title_end = block_range(title_block)["end"]
    stop = find_live_toc_stop(
        live_blocks,
        title_end=title_end,
        anchor=student_toc_stop_anchor(student_profile),
    )
    out: list[dict[str, Any]] = []
    if stop is not None:
        stop_begin = block_range(stop)["begin"]
        for block in live_blocks:
            begin = block_range(block)["begin"]
            if begin < title_end:
                continue
            if begin >= stop_begin:
                break
            if paragraph_is_section_break_only(block):
                continue
            out.append(block)
        return out
    after_title = False
    for i, block in enumerate(live_blocks):
        if not after_title:
            if title_matches(block, title_texts):
                after_title = True
            continue
        if paragraph_is_section_break_only(block):
            continue
        text = block_text(block)
        if not compact(text):
            out.append(block)
            continue
        if looks_like_generated_toc(block):
            out.append(block)
            continue
        later_cores = {toc_entry_core(block_text(b)) for b in live_blocks[i + 1:]}
        later_cores.discard("")
        if looks_like_fake_toc_text(text, later_cores):
            out.append(block)
            continue
        break
    return out
def template_toc_max_level(template_content: dict[str, Any]) -> int:
    for block in para_blocks(template_content):
        for slot in block.get("runs") or []:
            if not isinstance(slot, dict):
                continue
            code = str(slot.get("code") or slot.get("field_code") or "")
            matched = TOC_FIELD_RE.search(code)
            if matched:
                return int(matched.group(2))
        text = block_text(block)
        matched = TOC_FIELD_RE.search(text)
        if matched:
            return int(matched.group(2))
    return 3
HYPERLINK_BLUE = "0000FF"
def toc_builtin_from_style(style: str) -> str | None:
    lowered = (style or "").strip().lower()
    matched = re.fullmatch(r"toc ?([1-9])", lowered)
    return f"toc {matched.group(1)}" if matched else None
def toc_level_roles(max_level: int) -> tuple[str, ...]:
    return tuple(f"toc {level}" for level in range(1, max(1, min(9, max_level)) + 1))
def _slot_abs_range(block: dict[str, Any], slot: dict[str, Any]) -> dict[str, int] | None:
    para = block_range(block)
    rel = slot.get("range") or {}
    start, end = rel.get("start"), rel.get("end")
    if not isinstance(start, int) or not isinstance(end, int) or end <= start:
        return None
    return {"begin": para["begin"] + start, "end": para["begin"] + end}
def _slot_looks_like_hyperlink_rpr(slot: dict[str, Any]) -> bool:
    rpr = slot.get("rpr") or {}
    if not isinstance(rpr, dict):
        return False
    color = str(rpr.get("color") or "").replace("#", "").upper()
    if color == HYPERLINK_BLUE:
        return True
    return bool(rpr.get("underline"))
def toc_text_sample_range(block: dict[str, Any]) -> dict[str, int]:
    fallback: dict[str, int] | None = None
    for slot in block.get("runs") or []:
        if not isinstance(slot, dict) or str(slot.get("type") or "") != "text":
            continue
        rng = _slot_abs_range(block, slot)
        if rng is None:
            continue
        if fallback is None:
            fallback = rng
        if not _slot_looks_like_hyperlink_rpr(slot):
            return rng
    return fallback if fallback is not None else block_range(block)
def first_toc_cluster(
    template_content: dict[str, Any],
) -> dict[str, dict[str, Any]]:
    found: dict[str, dict[str, Any]] = {}
    started = False
    for block in para_blocks(template_content):
        builtin = toc_builtin_from_style(block_style(block))
        if builtin:
            started = True
            if builtin not in found:
                found[builtin] = {"block": block, "range": toc_text_sample_range(block)}
            continue
        if started and compact(block_text(block)):
            break
    return found
def _snapshot_rpr_to_run_style(rpr: dict[str, Any]) -> dict[str, Any]:
    out: dict[str, Any] = {}
    if "bold" in rpr:
        out["bold"] = bool(rpr["bold"])
    if rpr.get("font_size_pt") is not None:
        out["font_size"] = float(rpr["font_size_pt"])
    for src, dst in (
        ("font_family", "font_family"),
        ("font_ascii", "font_ascii"),
        ("font_east_asia", "font_east_asia"),
    ):
        if rpr.get(src):
            out[dst] = str(rpr[src])
    color = str(rpr.get("color") or "").replace("#", "").upper()
    if color and color != HYPERLINK_BLUE:
        out["color"] = color
    else:
        out["color"] = "000000"
    out["underline"] = False
    out["italic"] = bool(rpr.get("italic"))
    return out
def _snapshot_para_to_paragraph_style(para: dict[str, Any]) -> dict[str, Any]:
    out: dict[str, Any] = {"numbering_type": None}
    alignment = para.get("alignment")
    if isinstance(alignment, str) and alignment:
        out["alignment"] = alignment
    indent = para.get("indent") or {}
    if isinstance(indent, dict):
        if indent.get("left_pt") is not None:
            out["left_indent"] = float(indent["left_pt"])
        if indent.get("right_pt") is not None:
            out["right_indent"] = float(indent["right_pt"])
        if indent.get("first_line_pt") is not None:
            out["first_line_indent"] = float(indent["first_line_pt"])
    spacing = para.get("spacing") or {}
    if isinstance(spacing, dict):
        if spacing.get("before_pt") is not None:
            out["spacing_before"] = float(spacing["before_pt"])
        if spacing.get("after_pt") is not None:
            out["spacing_after"] = float(spacing["after_pt"])
        if spacing.get("line") is not None:
            out["line_spacing"] = spacing["line"]
        rule = spacing.get("line_rule")
        if isinstance(rule, str) and rule:
            out["line_spacing_rule"] = rule
    if "keep_together" in para:
        out["keep_together"] = bool(para["keep_together"])
    if "keep_with_next" in para:
        out["keep_with_next"] = bool(para["keep_with_next"])
    if "page_break_before" in para:
        out["page_break_before"] = bool(para["page_break_before"])
    if "widow_control" in para:
        out["widow_control"] = bool(para["widow_control"])
    tabs = para.get("tab_stops")
    if isinstance(tabs, list) and tabs:
        out["tab_stops"] = [
            {
                "position_pt": tab.get("position_pt", 0),
                "alignment": tab.get("alignment", "left"),
                "leader": tab.get("leader", "spaces"),
            }
            for tab in tabs
            if isinstance(tab, dict)
        ]
    return out
def _first_clean_run_style(block: dict[str, Any]) -> dict[str, Any]:
    for slot in block.get("runs") or []:
        if not isinstance(slot, dict) or str(slot.get("type") or "") != "text":
            continue
        rpr = slot.get("rpr") or {}
        if not isinstance(rpr, dict) or _slot_looks_like_hyperlink_rpr(slot):
            continue
        return _snapshot_rpr_to_run_style(rpr)
    return {"color": "000000", "underline": False}
def _style_left_indent_pt(style: dict[str, Any]) -> float | None:
    ppr = style.get("paragraph_property") or {}
    indent = ppr.get("indent") if isinstance(ppr, dict) else None
    if not isinstance(indent, dict) or indent.get("left") is None:
        return None
    return float(indent["left"]) / 20.0
def _style_tab_stops(style: dict[str, Any]) -> list[dict[str, Any]]:
    ppr = style.get("paragraph_property") or {}
    tabs = ppr.get("tab_stops") if isinstance(ppr, dict) else None
    if not isinstance(tabs, list):
        return []
    out: list[dict[str, Any]] = []
    for tab in tabs:
        if not isinstance(tab, dict):
            continue
        out.append(
            {
                "position_pt": tab.get("position_pt", 0),
                "alignment": tab.get("alignment", "left"),
                "leader": tab.get("leader", "spaces"),
            }
        )
    return out
def build_toc_register_styles(
    template_content: dict[str, Any],
    template_file_id: str,
    max_level: int = 3,
) -> tuple[list[dict[str, Any]], dict[str, Any]]:
    cluster = first_toc_cluster(template_content)
    trace: dict[str, Any] = {"cluster_roles": list(cluster), "filled_from_style": []}
    if not cluster:
        print("[toc] 模板没有挂 toc 1/2/3 的段（纯文本目录也走这里），insert_toc 后不覆盖 toc 样式", flush=True)
        return [], trace
    styles_map = template_content.get("styles") or {}
    inherit_item = cluster.get("toc 1") or next(iter(cluster.values()))
    inherit_block = inherit_item["block"]
    inherit_para = _snapshot_para_to_paragraph_style(inherit_block.get("para") or {})
    inherit_run = dict(_first_clean_run_style(inherit_block))
    inherit_run["bold"] = False
    inherit_run["underline"] = False
    inherit_run["color"] = "000000"
    items: list[dict[str, Any]] = []
    for role in toc_level_roles(max_level):
        if role in cluster:
            items.append(
                {
                    "role": role,
                    "style_type": "paragraph",
                    "source_file_id": template_file_id,
                    "source_range": cluster[role]["range"],
                }
            )
            continue
        named = styles_map.get(role) if isinstance(styles_map, dict) else None
        if not isinstance(named, dict):
            print(f"[toc] 第一份目录和 styles 都没有 {role}，跳过", flush=True)
            continue
        para = dict(inherit_para)
        left = _style_left_indent_pt(named)
        if left is not None:
            para["left_indent"] = left
        tabs = _style_tab_stops(named)
        if tabs:
            para["tab_stops"] = tabs
        run = dict(inherit_run)
        text_prop = named.get("text_property") or {}
        if isinstance(text_prop, dict) and text_prop.get("bold"):
            run["bold"] = True
        items.append(
            {
                "role": role,
                "style_type": "paragraph",
                "paragraph_style": para,
                "run_style": run,
            }
        )
        trace["filled_from_style"].append(role)
        print(
            f"[toc] {role} 第一份目录没有样本，用 styles 定义 indent={para.get('left_indent')} + 已采 toc 段黑字",
            flush=True,
        )
    return items, trace
def find_title_insert_idx(live_content: dict[str, Any], title_texts: list[str]) -> int:
    if not title_texts:
        raise RuntimeError("student 目录标题 role 没有文本，无法 insert_toc")
    for block in para_blocks(live_content):
        if title_matches(block, title_texts):
            return block_range(block)["end"]
    raise RuntimeError("live 文档找不到目录标题段，无法 insert_toc")
def apply_toc(
    *,
    student_file_id: str,
    template_file_id: str,
    student_profile: dict[str, Any],
    template_content: dict[str, Any],
    artifact_dir: str | Path,
    max_level: int | None = None,
) -> dict[str, Any]:
    title_texts = student_toc_title_texts(student_profile)
    if not title_texts:
        raise RuntimeError("student 目录标题 role 没有文本，无法定位目录标题")
    live = get_document_content(student_file_id)
    live_blocks = para_blocks(live)
    fake = collect_old_toc_paragraphs(live_blocks, title_texts, student_profile)
    deleted: list[dict[str, Any]] = []
    if fake:
        print(f"[toc] delete old toc n={len(fake)}", flush=True)
        for block in reversed(fake):
            idx = block_range(block)["begin"]
            resp = mcp("doc_delete_paragraph", {"file_id": student_file_id, "idx": idx})
            deleted.append({"idx": idx, "text": block_text(block)[:60], "response": resp})
            print(f"  del idx={idx} {block_text(block)[:40]!r}", flush=True)
    else:
        print("[toc] no old toc paragraphs between 目录标题 and next body", flush=True)
    live2 = get_document_content(student_file_id)
    insert_idx = find_title_insert_idx(live2, title_texts)
    if not isinstance(max_level, int) or isinstance(max_level, bool) or not 1 <= max_level <= 9:
        max_level = template_toc_max_level(template_content)
    print(f"[toc] insert_toc idx={insert_idx} max_level={max_level}", flush=True)
    insert_result = mcp(
        "doc_insert_toc",
        {
            "file_id": student_file_id,
            "idx": insert_idx,
            "max_level": max_level,
            "hide_page_number": False,
        },
    )
    styles, sample_trace = build_toc_register_styles(template_content, template_file_id, max_level)
    toc_receipt: dict[str, Any] | None = None
    if styles:
        print(
            f"[toc] register {[item['role'] for item in styles]} after insert_toc "
            f"cluster={sample_trace.get('cluster_roles')} style_fill={sample_trace.get('filled_from_style')}",
            flush=True,
        )
        toc_receipt = mcp("doc_register_named_styles", {"file_id": student_file_id, "styles": styles})
    else:
        print("[toc] 模板没有 toc 1/2/3 样本，跳过第二次 register", flush=True)
    return {
        "ok": True,
        "insert_idx": insert_idx,
        "max_level": max_level,
        "deleted_count": len(deleted),
        "insert_result": insert_result,
        "toc_samples": sample_trace,
        "toc_register": styles,
        "toc_receipt": toc_receipt,
    }
def spec_text_toc_config(layout: dict[str, Any] | None) -> dict[str, Any] | None:
    if not isinstance(layout, dict) or "toc" not in layout:
        return None
    raw = layout.get("toc")
    if not isinstance(raw, dict):
        raise RuntimeError("sections_layout.toc 必须是对象")
    action = str(raw.get("action") or "auto").strip().lower()
    if action not in {"auto", "skip"}:
        raise RuntimeError("sections_layout.toc.action 必须是 auto 或 skip")
    max_level = raw.get("max_level", 3)
    if isinstance(max_level, bool) or not isinstance(max_level, int) or not 1 <= max_level <= 9:
        raise RuntimeError("sections_layout.toc.max_level 必须是 1 到 9 的整数")
    styles = raw.get("styles")
    if action == "skip":
        return {"action": action, "max_level": max_level, "styles": {}}
    if not isinstance(styles, dict):
        raise RuntimeError("sections_layout.toc.styles 必须是对象，且必须包含 toc 1/2/3")
    missing = [name for name in TOC_ROLES if not isinstance(styles.get(name), dict)]
    if missing:
        raise RuntimeError(f"sections_layout.toc.styles 缺少 {', '.join(missing)}")
    return {
        "action": action,
        "max_level": max_level,
        "styles": styles,
    }
def document_has_toc(content: dict[str, Any]) -> bool:
    for block in para_blocks(content):
        if toc_builtin_from_style(block_style(block)):
            return True
        for slot in block.get("runs") or []:
            if not isinstance(slot, dict):
                continue
            code = str(slot.get("code") or slot.get("field_code") or "")
            if TOC_ANY_FIELD_RE.search(code):
                return True
    return False
def spec_toc_register_styles(config: dict[str, Any]) -> list[dict[str, Any]]:
    raw_styles = config["styles"]
    styles: list[dict[str, Any]] = []
    for name in TOC_ROLES:
        raw = raw_styles[name]
        paragraph_style = normalize_paragraph_style(raw.get("paragraph_style"))
        run_style = normalize_run_style(raw.get("run_style"))
        if not paragraph_style and not run_style:
            raise RuntimeError(f"sections_layout.toc.styles.{name} 至少要有 paragraph_style 或 run_style")
        styles.append(
            {
                "role": name,
                "style_type": "paragraph",
                "paragraph_style": paragraph_style,
                "run_style": run_style,
            }
        )
    return styles
def block_paragraph_id(block: dict[str, Any]) -> str:
    return str(block.get("id") or block.get("para_id") or block.get("paragraph_id") or "").strip()
def title_has_section_break(block: dict[str, Any]) -> bool:
    if block.get("has_section_break") is True:
        return True
    for slot in block.get("runs") or []:
        if isinstance(slot, dict) and str(slot.get("type") or "") == "section_break":
            return True
    return False
def title_page_break_before(block: dict[str, Any]) -> bool:
    para = block.get("para") or block.get("paragraph") or {}
    if isinstance(para, dict) and para.get("page_break_before") is True:
        return True
    return block.get("page_break_before") is True
def toc_insert_idx_before_title_mark(block: dict[str, Any]) -> int:
    rng = block_range(block)
    begin, end = rng["begin"], rng["end"]
    if end - begin >= 1:
        return end - 1
    return end
def restore_toc_title_after_split(
    *,
    student_file_id: str,
    title_block: dict[str, Any],
    page_break_before: bool,
) -> None:
    para_id = block_paragraph_id(title_block)
    args: dict[str, Any] = {
        "file_id": student_file_id,
        "target_style_name": toc_title_role(),
    }
    if para_id:
        args["paragraph_ids"] = [para_id]
    else:
        args["ranges"] = [block_range(title_block)]
    mcp("doc_apply_named_style", args)
    if page_break_before and para_id:
        mcp(
            "doc_modify_paragraph",
            {
                "file_id": student_file_id,
                "paragraph_id": para_id,
                "page_break_before": True,
            },
        )
def find_spec_text_title_block(
    live_content: dict[str, Any],
    student_profile: dict[str, Any] | None,
) -> dict[str, Any]:
    title_texts = student_toc_title_texts(student_profile or {})
    if not title_texts:
        raise RuntimeError("学生必须标注目录标题 role，无法 insert_toc")
    for block in para_blocks(live_content):
        if title_matches(block, title_texts):
            return block
    raise RuntimeError("live 文档找不到目录标题段，无法 insert_toc")
def prepare_spec_text_toc_slot(
    *,
    student_file_id: str,
    student_profile: dict[str, Any] | None,
) -> int:
    live = get_document_content(student_file_id)
    title_block = find_spec_text_title_block(live, student_profile)
    if title_has_section_break(title_block):
        keep_page_break = title_page_break_before(title_block)
        slot = toc_insert_idx_before_title_mark(title_block)
        mcp(
            "doc_insert_paragraph_with_text",
            {"file_id": student_file_id, "idx": slot, "text": ""},
        )
        live2 = get_document_content(student_file_id)
        title_block2 = find_spec_text_title_block(live2, student_profile)
        restore_toc_title_after_split(
            student_file_id=student_file_id,
            title_block=title_block2,
            page_break_before=keep_page_break,
        )
        return block_range(title_block2)["end"]
    insert_at = block_range(title_block)["end"]
    mcp(
        "doc_insert_paragraph_with_text",
        {"file_id": student_file_id, "idx": insert_at, "text": ""},
    )
    return insert_at
def apply_spec_text_toc(
    *,
    student_file_id: str,
    layout: dict[str, Any],
    artifact_dir: str | Path,
    student_profile: dict[str, Any] | None = None,
) -> dict[str, Any]:
    config = spec_text_toc_config(layout)
    if config is None:
        return {"ok": True, "skipped": True, "reason": "sections_layout.toc 未声明"}
    if config["action"] == "skip":
        return {"ok": True, "skipped": True, "reason": "sections_layout.toc.action=skip"}
    live = get_document_content(student_file_id)
    existed = document_has_toc(live)
    insert_result: dict[str, Any] | None = None
    insert_idx: int | None = None
    if existed:
        print("[toc] spec-text 保留学生已有目录，仅更新 toc 1/2/3", flush=True)
    else:
        insert_idx = prepare_spec_text_toc_slot(
            student_file_id=student_file_id,
            student_profile=student_profile,
        )
        print(f"[toc] spec-text no existing TOC; insert_toc idx={insert_idx} max_level={config['max_level']}", flush=True)
        insert_result = mcp(
            "doc_insert_toc",
            {
                "file_id": student_file_id,
                "idx": insert_idx,
                "max_level": config["max_level"],
                "hide_page_number": False,
            },
        )
    styles = spec_toc_register_styles(config)
    receipt = mcp("doc_register_named_styles", {"file_id": student_file_id, "styles": styles})
    return {
        "ok": True,
        "mode": "preserve" if existed else "insert",
        "inserted": not existed,
        "insert_idx": insert_idx,
        "max_level": config["max_level"],
        "insert_result": insert_result,
        "toc_register": styles,
        "toc_receipt": receipt,
    }
