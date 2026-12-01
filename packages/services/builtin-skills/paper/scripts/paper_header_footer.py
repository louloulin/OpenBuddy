#!/usr/bin/env python3
# Copyright (c) 2026, Tencent Inc.
"""按 sections_layout.desired_sections[].header_footer 写学生稿页眉页脚。

行为：须在分节对齐、且封面之后，由 run_roles.py 调用。
spec 没写 header_footer 的节由 ``paper_hf_template`` 按采样的模板节推导；写了的节
按模型填的槽（字段同 doc_insert_header：
header_type / text / parts / horizontal_align / text_format）。脚本补
file_id、section_index，并从模板 snapshot 抄页眉有效 ``text_format``、
``paragraph_border``（pBdr，如双线 thinThickSmallGap）与段落 ``alignment``。
字符格式与底边在槽上没有直接值时，抄 snapshot ``styles`` /
``header_footer.styles`` 里 ``header`` / ``页眉`` 样式；对齐不用翻样式——
snapshot 的 ``alignment`` 本身就是解析过样式链的有效值。三项都是模板打底、
spec 写了什么覆盖什么，模型不用重复填模板已有格式。
对齐必须始终下发：引擎新建页眉段会写死 jc=left，不传就把模板的居中按成左对齐。
封面空页眉仍写 ``none``，避免 MCP 给非空页眉补默认单线。
页码逐节下发且 ``scope=current_section``，不依赖 from_here 的跨节覆盖语义；
套版前会用 ``doc_copy_format_from``（``source_style_name``，只迁样式）把模板内置 ``footer`` /
``header`` 命名样式按名字迁进学生稿，依赖链与正文 role 迁入的样式按名字合并；页码段落再挂
``pStyle=footer`` 走样式链。仅当 footer 样式没迁成时，才回退为从模板页脚槽抄 ``text_format`` 直写 PAGE run。
``insert_footer`` 仍可从模板槽抄 ``text_format`` 打底。

新契约的 STYLEREF 先由 ``paper_sections`` 把 role_id 换成业务 role，再在这里
依据注册回执换成最终 Word 样式名；不能直接拿模板 brief 的「标题 1*」冒充
role。旧模板页眉自带的 STYLEREF 样式仍按来源 Word 样式处理。每节页眉只写
本节自己的标题 role。需要论文题目这类实例值时写 ``type="value"`` 的片段，
由 ``paper_sections`` 从 ``student_roles.component_values`` 解析。
STYLEREF 的 role 在学生稿里没有实例时，跳过该片段并把问题回传成 warnings，
由 run_roles 写进 apply_brief 的「降级跳过」，不中止整篇排版。

主要入口：
  apply_header_footer(...) -> dict
  write_hf_skip_artifact(...) -> dict
  layout_hf_has_styleref(layout) -> bool
"""
from __future__ import annotations
import copy
import re
from pathlib import Path
from typing import Any
from editor_open import mcp
from paper_pipeline import WARN as CONTRACT_WARN
HEADER_STYLE_NAMES = {"header", "页眉"}
FOOTER_STYLE_NAMES = {"footer", "页脚"}
HEADER_TYPES = ("default", "even", "first")
PART_MCP_KEYS = (
    "type",
    "text",
    "style",
    "code",
    "switches",
    "alignment",
    "relative_to",
    "leader",
    "text_format",
)
def mcp_safe(tool: str, args: dict[str, Any], *, timeout: int = 120) -> dict[str, Any]:
    try:
        return {"ok": True, "tool": tool, "arguments": args, "response": mcp(tool, args, timeout=timeout)}
    except RuntimeError as exc:
        msg = str(exc)
        if "ToCommands returned empty" in msg:
            return {"ok": False, "skipped": True, "tool": tool, "arguments": args, "error": msg}
        raise
def align_to_position(align: str) -> str:
    mapping = {
        "left": "left",
        "center": "center",
        "right": "right",
        "inside": "inside",
        "outside": "outside",
        "both": "center",
        "distribute": "center",
        "justify": "center",
    }
    return mapping.get(align or "center", "center")
def profile_role_names(*profiles: dict[str, Any] | None) -> set[str]:
    names: set[str] = set()
    for profile in profiles:
        if not isinstance(profile, dict):
            continue
        for block in profile.get("blocks") or []:
            if not isinstance(block, dict):
                continue
            role = str(block.get("role") or "").strip()
            if role:
                names.add(role)
            for run in block.get("runs") or []:
                if not isinstance(run, dict):
                    continue
                run_role = str(run.get("role") or "").strip()
                if run_role:
                    names.add(run_role)
            for cell in block.get("cells") or []:
                if not isinstance(cell, dict):
                    continue
                cell_role = str(cell.get("role") or "").strip()
                if cell_role:
                    names.add(cell_role)
        for image in profile.get("images") or []:
            if not isinstance(image, dict):
                continue
            image_role = str(image.get("role") or "").strip()
            if image_role:
                names.add(image_role)
    return names
def receipt_role_style_names(receipt: dict[str, Any] | None) -> dict[str, str]:
    out: dict[str, str] = {}
    for item in (receipt or {}).get("registered_styles") or []:
        if not isinstance(item, dict):
            continue
        if str(item.get("style_type") or "") != "paragraph":
            continue
        role = str(item.get("role") or "").strip()
        style_name = str(item.get("style_name") or role).strip()
        if role and style_name:
            out[role] = style_name
    return out
def is_template_header_style(style: str, role_names: set[str] | None) -> bool:
    name = (style or "").strip()
    if not name or role_names is None:
        return False
    return name not in role_names
def iter_layout_header_slots(layout: dict[str, Any] | None) -> list[dict[str, Any]]:
    slots: list[dict[str, Any]] = []
    for item in (layout or {}).get("desired_sections") or []:
        if not isinstance(item, dict):
            continue
        hf = item.get("header_footer") or {}
        if not isinstance(hf, dict):
            continue
        for slot in hf.get("headers") or []:
            if isinstance(slot, dict):
                slots.append(slot)
    return slots
def iter_layout_styleref_parts(layout: dict[str, Any] | None) -> list[dict[str, Any]]:
    parts: list[dict[str, Any]] = []
    for slot in iter_layout_header_slots(layout):
        for part in slot.get("parts") or []:
            if isinstance(part, dict) and part.get("type") == "styleref":
                parts.append(part)
    return parts
def layout_hf_has_styleref(layout: dict[str, Any] | None) -> bool:
    return bool(iter_layout_styleref_parts(layout))
def styleref_needs_quotes(style: str) -> bool:
    return any(ch.isspace() or ch == "*" or ord(ch) > 127 for ch in style)
BUILTIN_HEADING_STYLE = re.compile(r"^(?:heading|标题)\s*([1-9])$", re.IGNORECASE)
def styleref_target(style: str) -> str:
    matched = BUILTIN_HEADING_STYLE.match(str(style or "").strip())
    return matched.group(1) if matched else style
def styleref_code(style: str, switches: str = "") -> str:
    style = styleref_target(style)
    quoted = f'"{style}"' if styleref_needs_quotes(style) else style
    code = f"STYLEREF {quoted}"
    extra = (switches or "").strip()
    if extra:
        code = f"{code} {extra}"
    return code
def resolve_cover_live_style(student_file_id: str) -> str:
    try:
        para = mcp("doc_get_paragraph_property", {"file_id": student_file_id, "idx": 0})
    except Exception as exc:
        print(f"[hf] 封面 live 样式查询失败，沿用模板页眉 style: {exc}", flush=True)
        return ""
    if not isinstance(para, dict):
        return ""
    name = str(para.get("p_style") or para.get("paragraph_style") or "").strip()
    lowered = name.lower()
    if not name or lowered in {"normal", "正文", "normal indent"}:
        return ""
    print(f"[hf] 封面 live p_style={name!r}", flush=True)
    return name
def resolve_cover_theme_text(student_file_id: str) -> str:
    needle = "上海交通大学硕士学位论文"
    try:
        found = mcp(
            "doc_find",
            {"file_id": student_file_id, "text": needle},
            timeout=120,
        )
    except Exception as exc:
        print(f"[hf] 封面主题文本查询失败: {exc}", flush=True)
        return ""
    locs = list(found.get("locations") or []) if isinstance(found, dict) else []
    if not locs:
        return ""
    print(f"[hf] 封面主题 text={needle!r} hits={len(locs)}", flush=True)
    return needle
def ensure_cover_theme_style(student_file_id: str, style_name: str, theme_text: str) -> None:
    if not style_name or not theme_text:
        return
    try:
        found = mcp(
            "doc_find",
            {"file_id": student_file_id, "text": theme_text},
            timeout=120,
        )
    except Exception as exc:
        print(f"[hf] 封面主题段定位失败: {exc}", flush=True)
        return
    locs = list(found.get("locations") or []) if isinstance(found, dict) else []
    if not locs:
        print("[hf] 封面主题段未找到，跳过 apply 主题", flush=True)
        return
    loc = min(locs, key=lambda item: int(item.get("begin") or 0))
    payload: dict[str, Any] = {
        "file_id": student_file_id,
        "target_style_name": style_name,
        "ranges": [{"begin": int(loc["begin"]), "end": int(loc["end"])}],
    }
    try:
        mcp("doc_apply_named_style", payload, timeout=120)
    except RuntimeError as exc:
        print(f"[hf] apply 主题失败，继续写页眉: {exc}", flush=True)
        return
    print(
        f"[hf] applied {style_name!r} to cover theme rng={loc.get('begin')}:{loc.get('end')}",
        flush=True,
    )
def header_type_of(slot: dict[str, Any]) -> str:
    name = str(slot.get("header_type") or "default").strip()
    if name not in HEADER_TYPES:
        raise RuntimeError(f"header_type 必须是 default/even/first，收到 {name!r}")
    return name
def footer_type_of(slot: dict[str, Any]) -> str:
    name = str(slot.get("footer_type") or "default").strip()
    if name not in HEADER_TYPES:
        raise RuntimeError(f"footer_type 必须是 default/even/first，收到 {name!r}")
    return name
def slot_align(slot: dict[str, Any]) -> str:
    return str(slot.get("horizontal_align") or "").strip()
def _tpl_sec_index(template_section_id: str) -> int | None:
    raw = str(template_section_id or "").strip()
    if raw.startswith("tpl-sec-"):
        raw = raw[len("tpl-sec-") :]
    if raw.isdigit():
        return int(raw)
    return None
def _hf_slot_type(item: dict[str, Any]) -> str:
    raw = item.get("type") or item.get("header_type") or item.get("footer_type") or "default"
    return str(raw).strip() or "default"
def _hf_slot_has_visual(item: dict[str, Any]) -> bool:
    if str(item.get("text") or "").strip():
        return True
    for part in item.get("parts") or []:
        if not isinstance(part, dict):
            continue
        kind = str(part.get("type") or "")
        if kind in {"styleref", "field"}:
            return True
        if kind == "text" and str(part.get("text") or "").strip():
            return True
    return False
def _bottom_border_from_item(item: dict[str, Any] | None) -> dict[str, Any] | None:
    if not isinstance(item, dict):
        return None
    pb = item.get("paragraph_border")
    if not isinstance(pb, dict):
        return None
    bottom = pb.get("bottom")
    if not isinstance(bottom, dict):
        return None
    val = str(bottom.get("val") or "").strip()
    if not val:
        return None
    out: dict[str, Any] = {"val": val}
    if "sz" in bottom:
        out["sz"] = bottom["sz"]
    if "space" in bottom:
        out["space"] = bottom["space"]
    if bottom.get("color"):
        color = str(bottom["color"]).strip()
        if color.startswith("STHexColorAuto_") or color.lower() == "auto":
            out["color"] = "auto"
        else:
            out["color"] = color
    return out
def _iter_snapshot_styles(template_content: dict[str, Any] | None) -> list[tuple[str, dict[str, Any]]]:
    if not isinstance(template_content, dict):
        return []
    out: list[tuple[str, dict[str, Any]]] = []
    seen: set[int] = set()
    blobs: list[Any] = [template_content.get("styles")]
    hf = template_content.get("header_footer")
    if isinstance(hf, dict):
        blobs.append(hf.get("styles"))
    for blob in blobs:
        if not isinstance(blob, dict):
            continue
        for key, style in blob.items():
            if not isinstance(style, dict):
                continue
            ident = id(style)
            if ident in seen:
                continue
            seen.add(ident)
            out.append((str(key), style))
    return out
def _normalize_header_text_format(raw: dict[str, Any] | None) -> dict[str, Any]:
    if not isinstance(raw, dict):
        return {}
    out: dict[str, Any] = {}
    for key in (
        "bold",
        "italic",
        "underline",
        "strikethrough",
        "color",
        "background_color",
        "highlight",
        "vertical_align",
    ):
        if key in raw:
            out[key] = copy.deepcopy(raw[key])
    size = raw.get("font_size")
    if size is None:
        size = raw.get("font_size_pt")
    if size is None and raw.get("font_size_twips") is not None:
        try:
            size = float(raw["font_size_twips"]) / 20.0
        except (TypeError, ValueError):
            size = None
    if size is not None:
        try:
            out["font_size"] = float(size)
        except (TypeError, ValueError):
            pass
    fonts = raw.get("font_family")
    if isinstance(fonts, dict):
        east_asia = fonts.get("east_asia")
        ascii_font = fonts.get("ascii") or fonts.get("h_ansi") or fonts.get("cs")
        if east_asia:
            out["font_east_asia"] = str(east_asia)
        if ascii_font:
            out["font_ascii"] = str(ascii_font)
    elif isinstance(fonts, str) and fonts.strip():
        out["font_family"] = fonts.strip()
    for key in ("font_family", "font_ascii", "font_east_asia"):
        value = raw.get(key)
        if isinstance(value, str) and value.strip():
            out[key] = value.strip()
    return out
def _snapshot_style_lookup(
    template_content: dict[str, Any] | None,
) -> dict[str, dict[str, Any]]:
    lookup: dict[str, dict[str, Any]] = {}
    for key, style in _iter_snapshot_styles(template_content):
        for name in (key, style.get("style_id"), style.get("name")):
            text = str(name or "").strip()
            if text:
                lookup[text] = style
                lookup[text.lower()] = style
    return lookup
def _style_effective_text_format(
    template_content: dict[str, Any] | None,
    style_name: str,
) -> dict[str, Any]:
    lookup = _snapshot_style_lookup(template_content)
    current = lookup.get(style_name) or lookup.get(style_name.lower())
    chain: list[dict[str, Any]] = []
    seen: set[int] = set()
    while isinstance(current, dict) and id(current) not in seen:
        seen.add(id(current))
        chain.append(current)
        base = str(current.get("based_on") or "").strip()
        current = lookup.get(base) or lookup.get(base.lower()) if base else None
    out: dict[str, Any] = {}
    for style in reversed(chain):
        out.update(_normalize_header_text_format(style.get("text_property")))
    return out
def _hdr_ftr_slot_run_text_format(item: dict[str, Any]) -> dict[str, Any]:
    for run in item.get("content") or []:
        if not isinstance(run, dict):
            continue
        rpr = run.get("rpr")
        if not isinstance(rpr, dict) or not rpr:
            continue
        normalized = _normalize_header_text_format(rpr)
        if normalized:
            return normalized
    return {}
def _hf_style_text_format_from_snapshot(
    template_content: dict[str, Any] | None,
    style_names: set[str],
) -> dict[str, Any] | None:
    for key, style in _iter_snapshot_styles(template_content):
        name = str(style.get("name") or key or "").strip()
        if name.lower() not in style_names and name not in style_names:
            continue
        found = _style_effective_text_format(template_content, key)
        if found:
            return found
    return None
def header_style_text_format_from_snapshot(
    template_content: dict[str, Any] | None,
) -> dict[str, Any] | None:
    return _hf_style_text_format_from_snapshot(template_content, HEADER_STYLE_NAMES)
def footer_style_text_format_from_snapshot(
    template_content: dict[str, Any] | None,
) -> dict[str, Any] | None:
    return _hf_style_text_format_from_snapshot(template_content, FOOTER_STYLE_NAMES)
def find_snapshot_hf_builtin_style_name(
    template_content: dict[str, Any] | None,
    builtin_names: set[str],
) -> str | None:
    lowered = {name.lower() for name in builtin_names}
    for key, style in _iter_snapshot_styles(template_content):
        for candidate in (style.get("name"), key):
            text = str(candidate or "").strip()
            if not text:
                continue
            if text in builtin_names or text.lower() in lowered:
                return text
    return None
def build_hf_builtin_style_copy_entries(
    template_file_id: str,
    template_content: dict[str, Any] | None,
) -> list[dict[str, Any]]:
    template_file_id = str(template_file_id or "").strip()
    if not template_file_id:
        return []
    entries: list[dict[str, Any]] = []
    for builtin, candidates in (
        ("footer", FOOTER_STYLE_NAMES),
        ("header", HEADER_STYLE_NAMES),
    ):
        exact = find_snapshot_hf_builtin_style_name(template_content, {builtin})
        if exact:
            entries.append({"role": builtin, "source_file_id": template_file_id, "source_style_name": exact})
            continue
        localized = find_snapshot_hf_builtin_style_name(template_content, candidates)
        if localized:
            entries.append(
                {
                    "role": builtin,
                    "skip": f"模板样式名是 {localized!r} 而不是 {builtin!r}，引擎写页眉页脚时用不上，改为抄有效格式",
                }
            )
    return entries
def ensure_hf_styles_from_template(
    *,
    student_file_id: str,
    template_file_id: str,
    template_content: dict[str, Any] | None,
) -> dict[str, Any]:
    entries = build_hf_builtin_style_copy_entries(template_file_id, template_content)
    if not entries:
        print("[hf] 模板 snapshot 无 footer/header 命名样式，跳过内置样式迁移", flush=True)
        return {"ok": True, "skipped": True, "registered": [], "failed": []}
    registered: list[str] = []
    failed: list[dict[str, Any]] = []
    for entry in entries:
        role = str(entry.get("role") or "")
        if entry.get("skip"):
            failed.append({"role": role, "reason": entry["skip"]})
            print(f"[hf] 内置样式 {role!r} 跳过：{entry['skip']}", flush=True)
            continue
        try:
            result = mcp(
                "doc_copy_format_from",
                {
                    "file_id": student_file_id,
                    "source_file_id": entry["source_file_id"],
                    "source_style_name": entry["source_style_name"],
                },
            )
            if not isinstance(result, dict):
                raise RuntimeError(f"unexpected result: {result!r}")
            registered.append(role)
            print(f"[hf] 内置样式 {role!r} 迁自模板 {entry['source_style_name']!r} ok", flush=True)
        except Exception as exc:
            failed.append({"role": role, "reason": str(exc)})
            print(f"[hf] 内置样式 {role!r} 迁移失败: {exc}", flush=True)
    ok = bool(registered) and not failed
    return {
        "ok": ok,
        "skipped": not registered and not failed,
        "registered": registered,
        "failed": failed,
    }
def _pick_template_hf_text_format(
    template_content: dict[str, Any] | None,
    *,
    slot_kind: str,
    template_section_id: str,
    slot_type: str,
    style_format: dict[str, Any] | None,
) -> dict[str, Any] | None:
    if not isinstance(template_content, dict):
        return copy.deepcopy(style_format) if style_format else None
    hf = template_content.get("header_footer")
    if not isinstance(hf, dict):
        return copy.deepcopy(style_format) if style_format else None
    slots = [item for item in (hf.get(slot_kind) or []) if isinstance(item, dict)]
    want_type = slot_type or "default"
    typed = [item for item in slots if _hf_slot_type(item) == want_type]
    def effective(item: dict[str, Any]) -> dict[str, Any] | None:
        out = dict(style_format or {})
        pstyle = str(item.get("pstyle") or "").strip()
        if pstyle:
            out.update(_style_effective_text_format(template_content, pstyle))
        out.update(_normalize_header_text_format(item.get("text_format")))
        out.update(_hdr_ftr_slot_run_text_format(item))
        return out or None
    sec = _tpl_sec_index(template_section_id)
    if sec is not None:
        exact = next(
            (item for item in typed if int(item.get("section_index", -1)) == sec),
            None,
        )
        if exact is not None:
            return effective(exact)
    for item in typed:
        if _hf_slot_has_visual(item):
            return effective(item)
    return copy.deepcopy(style_format) if style_format else None
def pick_template_header_text_format(
    template_content: dict[str, Any] | None,
    *,
    template_section_id: str,
    header_type: str,
    style_format: dict[str, Any] | None = None,
) -> dict[str, Any] | None:
    if style_format is None:
        style_format = header_style_text_format_from_snapshot(template_content)
    return _pick_template_hf_text_format(
        template_content,
        slot_kind="headers",
        template_section_id=template_section_id,
        slot_type=header_type,
        style_format=style_format,
    )
def pick_template_footer_text_format(
    template_content: dict[str, Any] | None,
    *,
    template_section_id: str,
    footer_type: str,
    style_format: dict[str, Any] | None = None,
) -> dict[str, Any] | None:
    if style_format is None:
        style_format = footer_style_text_format_from_snapshot(template_content)
    return _pick_template_hf_text_format(
        template_content,
        slot_kind="footers",
        template_section_id=template_section_id,
        slot_type=footer_type,
        style_format=style_format,
    )
def pick_template_header_alignment(
    template_content: dict[str, Any] | None,
    *,
    template_section_id: str,
    header_type: str,
) -> str:
    if not isinstance(template_content, dict):
        return ""
    hf = template_content.get("header_footer")
    if not isinstance(hf, dict):
        return ""
    headers = [item for item in (hf.get("headers") or []) if isinstance(item, dict)]
    want_type = header_type or "default"
    typed = [item for item in headers if _hf_slot_type(item) == want_type]
    sec = _tpl_sec_index(template_section_id)
    if sec is not None:
        exact = next(
            (item for item in typed if int(item.get("section_index", -1)) == sec),
            None,
        )
        if exact is not None:
            return str(exact.get("alignment") or "").strip()
    for item in typed:
        if _hf_slot_has_visual(item):
            return str(item.get("alignment") or "").strip()
    return ""
HEADER_PARAGRAPH_FORMAT_KEYS = (
    "indent_left",
    "indent_right",
    "indent_first_line",
    "indent_hanging",
    "spacing_before",
    "spacing_after",
    "spacing_line",
    "spacing_line_rule",
)
def pick_template_header_paragraph_format(
    template_content: dict[str, Any] | None,
    *,
    template_section_id: str,
    header_type: str,
) -> dict[str, Any]:
    if not isinstance(template_content, dict):
        return {}
    hf = template_content.get("header_footer")
    if not isinstance(hf, dict):
        return {}
    headers = [item for item in (hf.get("headers") or []) if isinstance(item, dict)]
    want_type = header_type or "default"
    typed = [item for item in headers if _hf_slot_type(item) == want_type]
    def pick(item: dict[str, Any]) -> dict[str, Any]:
        raw = item.get("paragraph_format")
        if not isinstance(raw, dict):
            return {}
        return {key: raw[key] for key in HEADER_PARAGRAPH_FORMAT_KEYS if key in raw}
    sec = _tpl_sec_index(template_section_id)
    if sec is not None:
        exact = next(
            (item for item in typed if int(item.get("section_index", -1)) == sec),
            None,
        )
        if exact is not None:
            return pick(exact)
    for item in typed:
        if _hf_slot_has_visual(item):
            return pick(item)
    return {}
def header_style_bottom_border_from_snapshot(
    template_content: dict[str, Any] | None,
) -> dict[str, Any] | None:
    for key, style in _iter_snapshot_styles(template_content):
        name = str(style.get("name") or key or "").strip()
        if name.lower() not in HEADER_STYLE_NAMES and name not in HEADER_STYLE_NAMES:
            continue
        ppr = style.get("paragraph_property")
        if not isinstance(ppr, dict):
            continue
        found = _bottom_border_from_item({"paragraph_border": ppr.get("paragraph_border")})
        if found:
            return found
    return None
def pick_template_header_paragraph_border(
    template_content: dict[str, Any] | None,
    *,
    template_section_id: str,
    header_type: str,
    template_docx: str = "",
    style_bottom: dict[str, Any] | None = None,
) -> dict[str, Any] | None:
    del template_docx
    if style_bottom is None:
        style_bottom = header_style_bottom_border_from_snapshot(template_content)
    if not isinstance(template_content, dict):
        if style_bottom:
            return {"bottom": copy.deepcopy(style_bottom)}
        return None
    hf = template_content.get("header_footer")
    if not isinstance(hf, dict):
        if style_bottom:
            return {"bottom": copy.deepcopy(style_bottom)}
        return None
    headers = [item for item in (hf.get("headers") or []) if isinstance(item, dict)]
    want_type = header_type or "default"
    typed = [item for item in headers if _hf_slot_type(item) == want_type]
    def as_paragraph_border(
        bottom: dict[str, Any] | None,
        *,
        visual: bool,
    ) -> dict[str, Any]:
        if bottom:
            return {"bottom": copy.deepcopy(bottom)}
        if visual and style_bottom:
            return {"bottom": copy.deepcopy(style_bottom)}
        return {"bottom": {"val": "none"}}
    sec = _tpl_sec_index(template_section_id)
    if sec is not None:
        exact = next((item for item in typed if int(item.get("section_index", -1)) == sec), None)
        if exact is not None:
            return as_paragraph_border(
                _bottom_border_from_item(exact),
                visual=_hf_slot_has_visual(exact),
            )
    for item in typed:
        if _hf_slot_has_visual(item):
            return as_paragraph_border(_bottom_border_from_item(item), visual=True)
    return None
def remap_styleref_part(
    part: dict[str, Any],
    cover_live_style: str,
    role_names: set[str] | None,
    *,
    problems: list[str],
    cover_theme_text: str = "",
    role_style_names: dict[str, str] | None = None,
) -> dict[str, Any] | None:
    out = {key: copy.deepcopy(part[key]) for key in PART_MCP_KEYS if key in part}
    if out.get("type") != "styleref":
        return out
    business_role = str(part.get("role") or "").strip()
    style = str(out.get("style") or "").strip()
    if business_role:
        style = str((role_style_names or {}).get(business_role) or "").strip()
        if not style:
            problems.append(
                CONTRACT_WARN
                + f"页眉 STYLEREF 引用的 role {business_role!r} 没有注册后的段落样式"
                "（该 role 在学生稿里没有实例），已跳过这个片段"
            )
            return None
        out["style"] = style
        out.pop("code", None)
    elif is_template_header_style(style, role_names) and cover_live_style:
        print(
            f"[hf] 模板页眉 STYLEREF {style!r} -> 封面 live {cover_live_style!r}",
            flush=True,
        )
        style = cover_live_style
        out["style"] = style
        out.pop("code", None)
    switches = str(out.get("switches") or "").strip()
    if style:
        out["code"] = styleref_code(style, switches)
    if (
        cover_theme_text
        and cover_live_style
        and style == cover_live_style
        and not str(out.get("text") or "").strip()
    ):
        out["text"] = cover_theme_text
    return out
def header_insert_args(
    *,
    student_file_id: str,
    section_index: int,
    slot: dict[str, Any],
    cover_live_style: str,
    role_names: set[str] | None,
    problems: list[str],
    paragraph_border: dict[str, Any] | None = None,
    template_text_format: dict[str, Any] | None = None,
    template_align: str = "",
    template_paragraph_format: dict[str, Any] | None = None,
    cover_theme_text: str = "",
    role_style_names: dict[str, str] | None = None,
) -> dict[str, Any] | None:
    args: dict[str, Any] = {
        "file_id": student_file_id,
        "section_index": section_index,
        "header_type": header_type_of(slot),
    }
    parts = slot.get("parts")
    if isinstance(parts, list) and parts:
        cleaned: list[dict[str, Any]] = []
        dropped = 0
        for part in parts:
            if not isinstance(part, dict):
                continue
            item = remap_styleref_part(
                part,
                cover_live_style,
                role_names,
                cover_theme_text=cover_theme_text,
                role_style_names=role_style_names,
                problems=problems,
            )
            if item is None:
                dropped += 1
                continue
            cleaned.append(item)
        if not cleaned:
            if dropped:
                return None
            raise RuntimeError("header parts 为空")
        args["parts"] = cleaned
    elif "text" in slot:
        args["text"] = str(slot.get("text") or "")
    else:
        raise RuntimeError("header 需要 text 或非空 parts（清空写 text=\"\"）")
    align = slot_align(slot) or template_align
    if align:
        args["horizontal_align"] = align
    tf = _merged_text_format(template_text_format, slot.get("text_format"))
    if tf:
        args["text_format"] = tf
    pb = slot.get("paragraph_border")
    if isinstance(pb, dict) and pb:
        args["paragraph_border"] = copy.deepcopy(pb)
    elif isinstance(paragraph_border, dict) and paragraph_border:
        args["paragraph_border"] = copy.deepcopy(paragraph_border)
    pf: dict[str, Any] = copy.deepcopy(template_paragraph_format or {})
    slot_pf = slot.get("paragraph_format")
    if isinstance(slot_pf, dict):
        pf.update(copy.deepcopy(slot_pf))
    if pf:
        args["paragraph_format"] = pf
    return args
def _merged_text_format(
    template_text_format: dict[str, Any] | None,
    slot_text_format: Any,
) -> dict[str, Any]:
    out: dict[str, Any] = copy.deepcopy(template_text_format or {})
    if isinstance(slot_text_format, dict):
        out.update(copy.deepcopy(slot_text_format))
    return out
def footer_insert_args(
    *,
    student_file_id: str,
    section_index: int,
    slot: dict[str, Any],
    template_text_format: dict[str, Any] | None = None,
) -> dict[str, Any]:
    if "text" not in slot:
        raise RuntimeError("footer 需要 text（清空写 text=\"\"；页码用 page_number，不要 insert_footer）")
    args: dict[str, Any] = {
        "file_id": student_file_id,
        "section_index": section_index,
        "footer_type": footer_type_of(slot),
        "text": str(slot.get("text") or ""),
    }
    align = slot_align(slot)
    if align:
        args["horizontal_align"] = align
    tf = _merged_text_format(template_text_format, slot.get("text_format"))
    if tf:
        args["text_format"] = tf
    return args
def page_number_args(
    *,
    student_file_id: str,
    section_index: int,
    spec: dict[str, Any],
    template_text_format: dict[str, Any] | None = None,
) -> dict[str, Any]:
    args: dict[str, Any] = {
        "file_id": student_file_id,
        "scope": str(spec.get("scope") or "current_section"),
        "section_index": int(spec.get("section_index") or section_index),
        "position": align_to_position(str(spec.get("position") or "center")),
        "format": str(spec.get("format") or "decimal"),
        "continue_from_prev": bool(spec.get("continue_from_prev", False)),
        "start": int(spec.get("start") or 1),
    }
    tf = _merged_text_format(template_text_format, spec.get("text_format"))
    if tf:
        args["text_format"] = tf
    return args
def paired_desired_and_plan(
    layout: dict[str, Any],
    section_plan: list[dict[str, Any]],
) -> list[tuple[dict[str, Any], dict[str, Any]]]:
    desired = layout.get("desired_sections") or []
    if not isinstance(desired, list) or not desired:
        raise RuntimeError("sections_layout.json 没有 desired_sections")
    if len(desired) != len(section_plan):
        raise RuntimeError(
            f"desired_sections n={len(desired)} 与 section_plan n={len(section_plan)} 不一致"
        )
    out: list[tuple[dict[str, Any], dict[str, Any]]] = []
    for i, (desired_item, plan_item) in enumerate(zip(desired, section_plan)):
        if not isinstance(desired_item, dict) or not isinstance(plan_item, dict):
            raise RuntimeError(f"desired_sections[{i}] / section_plan[{i}] 必须是对象")
        d_role = str(desired_item.get("section_role") or "")
        p_role = str(plan_item.get("section_role") or "")
        if d_role != p_role:
            raise RuntimeError(
                f"desired_sections[{i}] section_role {d_role!r} != section_plan {p_role!r}"
            )
        out.append((desired_item, plan_item))
    return out
def build_hf_calls(
    *,
    student_file_id: str,
    layout: dict[str, Any],
    section_plan: list[dict[str, Any]],
    cover_live_style: str,
    role_names: set[str] | None,
    problems: list[str],
    template_content: dict[str, Any] | None = None,
    template_docx: str = "",
    cover_theme_text: str = "",
    role_style_names: dict[str, str] | None = None,
    hf_builtin_styles_registered: bool = False,
) -> list[dict[str, Any]]:
    del template_docx
    calls: list[dict[str, Any]] = []
    style_bottom = header_style_bottom_border_from_snapshot(template_content)
    if style_bottom:
        print(f"[hf] header style pBdr from template snapshot {style_bottom}", flush=True)
    style_text_format = header_style_text_format_from_snapshot(template_content)
    if style_text_format:
        print(
            f"[hf] header style text_format from template snapshot {style_text_format}",
            flush=True,
        )
    footer_style_text_format = footer_style_text_format_from_snapshot(template_content)
    if footer_style_text_format:
        print(
            f"[hf] footer style text_format from template snapshot {footer_style_text_format}",
            flush=True,
        )
    for desired_item, plan_item in paired_desired_and_plan(layout, section_plan):
        role = str(desired_item.get("section_role") or "")
        stu_sec = int(plan_item["student_section_index"])
        hf = desired_item.get("header_footer")
        if not isinstance(hf, dict):
            raise RuntimeError(f"desired_sections section_role={role!r} 缺少 header_footer")
        action = str(hf.get("action") or "write").strip() or "write"
        if action == "skip":
            print(f"[hf] skip section_role={role} student sec={stu_sec}", flush=True)
            continue
        if action not in {"write", "clear"}:
            raise RuntimeError(f"section_role={role!r} header_footer.action 必须是 write/clear/skip")
        headers = [slot for slot in (hf.get("headers") or []) if isinstance(slot, dict)]
        if hf.get("no_header"):
            headers = []
        elif action == "clear" and not headers:
            headers = [{"header_type": "default", "text": ""}, {"header_type": "first", "text": ""}]
            if layout.get("even_and_odd_headers"):
                headers = [{"header_type": "default", "text": ""}, {"header_type": "even", "text": ""}]
        for slot in headers:
            is_clear = action == "clear" or bool(slot.get("clear"))
            use = (
                {"header_type": header_type_of(slot), "text": ""}
                if is_clear
                else slot
            )
            if not is_clear and isinstance(use.get("parts"), list) and not use["parts"]:
                print(
                    f"[hf] 跳过片段全被忽略的页眉 section_role={role} "
                    f"type={header_type_of(use)}",
                    flush=True,
                )
                continue
            pb = None
            template_tf = None
            template_align = ""
            template_pf: dict[str, Any] = {}
            if not is_clear:
                pb = pick_template_header_paragraph_border(
                    template_content,
                    template_section_id=str(desired_item.get("template_section_id") or ""),
                    header_type=header_type_of(use),
                    style_bottom=style_bottom,
                )
                if pb:
                    print(
                        f"[hf] paragraph_border from template sec="
                        f"{desired_item.get('template_section_id')} "
                        f"type={header_type_of(use)} {pb}",
                        flush=True,
                    )
                template_tf = pick_template_header_text_format(
                    template_content,
                    template_section_id=str(desired_item.get("template_section_id") or ""),
                    header_type=header_type_of(use),
                    style_format=style_text_format,
                )
                if template_tf:
                    print(
                        f"[hf] text_format from template sec="
                        f"{desired_item.get('template_section_id')} "
                        f"type={header_type_of(use)} {template_tf}",
                        flush=True,
                    )
                template_align = pick_template_header_alignment(
                    template_content,
                    template_section_id=str(desired_item.get("template_section_id") or ""),
                    header_type=header_type_of(use),
                )
                if template_align:
                    print(
                        f"[hf] alignment from template sec="
                        f"{desired_item.get('template_section_id')} "
                        f"type={header_type_of(use)} {template_align}",
                        flush=True,
                    )
                template_pf = pick_template_header_paragraph_format(
                    template_content,
                    template_section_id=str(desired_item.get("template_section_id") or ""),
                    header_type=header_type_of(use),
                )
                if template_pf:
                    print(
                        f"[hf] paragraph_format from template sec="
                        f"{desired_item.get('template_section_id')} "
                        f"type={header_type_of(use)} {template_pf}",
                        flush=True,
                    )
            header_args = header_insert_args(
                student_file_id=student_file_id,
                section_index=stu_sec,
                slot=use,
                cover_live_style=cover_live_style,
                role_names=role_names,
                paragraph_border=pb,
                template_text_format=template_tf,
                template_align=template_align,
                template_paragraph_format=template_pf,
                cover_theme_text=cover_theme_text,
                role_style_names=role_style_names,
                problems=problems,
            )
            if header_args is None:
                print(
                    f"[hf] 跳过降级后的页眉 section_role={role} "
                    f"type={header_type_of(use)}",
                    flush=True,
                )
                continue
            calls.append({"tool": "doc_insert_header", "arguments": header_args})
        pn = hf.get("page_number")
        footers = [slot for slot in (hf.get("footers") or []) if isinstance(slot, dict)]
        if hf.get("no_footer"):
            footers = []
            pn = None
        tpl_sec_id = str(desired_item.get("template_section_id") or "")
        if isinstance(pn, dict) and pn:
            pn_tf = None
            if not hf_builtin_styles_registered:
                pn_tf = pick_template_footer_text_format(
                    template_content,
                    template_section_id=tpl_sec_id,
                    footer_type="default",
                    style_format=footer_style_text_format,
                )
                if pn_tf:
                    print(
                        f"[hf] page_number text_format fallback sec={tpl_sec_id} {pn_tf}",
                        flush=True,
                    )
            calls.append(
                {
                    "tool": "doc_set_page_number",
                    "arguments": page_number_args(
                        student_file_id=student_file_id,
                        section_index=stu_sec,
                        spec=pn,
                        template_text_format=pn_tf,
                    ),
                }
            )
            if footers:
                print(
                    f"[hf] section_role={role} 有 page_number，忽略 footers（与 insert_footer 互斥）",
                    flush=True,
                )
        else:
            if action == "clear" and not footers:
                footers = [{"footer_type": "default", "text": ""}, {"footer_type": "first", "text": ""}]
                if layout.get("even_and_odd_headers"):
                    footers = [{"footer_type": "default", "text": ""}, {"footer_type": "even", "text": ""}]
            for slot in footers:
                use = (
                    {"footer_type": footer_type_of(slot), "text": ""}
                    if action == "clear"
                    else slot
                )
                footer_tf = None
                if action != "clear":
                    footer_tf = pick_template_footer_text_format(
                        template_content,
                        template_section_id=tpl_sec_id,
                        footer_type=footer_type_of(use),
                        style_format=footer_style_text_format,
                    )
                    if footer_tf:
                        print(
                            f"[hf] footer text_format from template sec={tpl_sec_id} "
                            f"type={footer_type_of(use)} {footer_tf}",
                            flush=True,
                        )
                calls.append(
                    {
                        "tool": "doc_insert_footer",
                        "arguments": footer_insert_args(
                            student_file_id=student_file_id,
                            section_index=stu_sec,
                            slot=use,
                            template_text_format=footer_tf,
                        ),
                    }
                )
    return calls
def write_hf_skip_artifact(
    *,
    artifact_dir: str | Path,
    section_plan: list[dict[str, Any]],
    sections_layout: dict[str, Any] | None,
    reason: str,
) -> dict[str, Any]:
    styles = [
        str(part.get("style") or "")
        for part in iter_layout_styleref_parts(sections_layout)
        if str(part.get("style") or "").strip()
    ]
    plan_doc = {
        "skipped": True,
        "ok": True,
        "reason": reason,
        "section_plan": section_plan,
        "layout_styleref": styles,
        "instruction": "默认应由脚本按 desired_sections[].header_footer 写页眉。",
    }
    print(
        f"[hf] skipped ({reason}); section_plan n={len(section_plan)} styleref={styles}",
        flush=True,
    )
    return plan_doc
def apply_header_footer(
    *,
    student_file_id: str,
    student_profile: dict[str, Any],
    section_plan: list[dict[str, Any]],
    receipt: dict[str, Any] | None,
    artifact_dir: str | Path,
    sections_layout: dict[str, Any] | None = None,
    template_profile: dict[str, Any] | None = None,
    template_content: dict[str, Any] | None = None,
    template_docx: str = "",
    role_format: dict[str, Any] | None = None,
) -> dict[str, Any]:
    if not isinstance(sections_layout, dict):
        print("[hf] 无 sections_layout，跳过", flush=True)
        return {"ok": True, "skipped": True, "reason": "no sections_layout"}
    if not section_plan:
        return {"ok": True, "skipped": True, "reason": "no section_plan"}
    role_names = profile_role_names(student_profile, template_profile)
    role_style_names = receipt_role_style_names(receipt)
    cover_live_style = resolve_cover_live_style(student_file_id)
    cover_theme_text = resolve_cover_theme_text(student_file_id)
    if cover_live_style and cover_theme_text:
        ensure_cover_theme_style(student_file_id, cover_live_style, cover_theme_text)
    hf_style_reg = ensure_hf_styles_from_template(
        student_file_id=student_file_id,
        template_file_id=template_docx,
        template_content=template_content,
    )
    hf_builtin_ok = "footer" in (hf_style_reg.get("registered") or [])
    problems: list[str] = []
    from paper_hf_template import fill_template_header_footer
    sections_layout = copy.deepcopy(sections_layout)
    if not sections_layout.get("even_and_odd_headers"):
        template_hf = template_content.get("header_footer") if isinstance(template_content, dict) else None
        if isinstance(template_hf, dict) and template_hf.get("even_and_odd_headers"):
            sections_layout["even_and_odd_headers"] = True
    problems.extend(
        fill_template_header_footer(sections_layout, template_content, template_profile, role_style_names)
    )
    calls = build_hf_calls(
        student_file_id=student_file_id,
        layout=sections_layout,
        section_plan=section_plan,
        cover_live_style=cover_live_style,
        role_names=role_names,
        template_content=template_content,
        template_docx=template_docx,
        cover_theme_text=cover_theme_text,
        role_style_names=role_style_names,
        problems=problems,
        hf_builtin_styles_registered=hf_builtin_ok,
    )
    plan_doc = {
        "cover_live_style": cover_live_style,
        "calls": calls,
    }
    print(f"[hf] n_calls={len(calls)}", flush=True)
    steps: list[dict[str, Any]] = []
    for i, call in enumerate(calls):
        tool = call["tool"]
        args = call["arguments"]
        print(
            f"[hf {i + 1}/{len(calls)}] {tool} sec={args.get('section_index')} "
            f"{args.get('header_type') or args.get('footer_type') or args.get('scope')}",
            flush=True,
        )
        steps.append(mcp_safe(tool, args))
    ok = all(item.get("ok") or item.get("skipped") for item in steps)
    return {
        "ok": ok,
        "cover_live_style": cover_live_style,
        "hf_builtin_styles": hf_style_reg,
        "call_count": len(calls),
        "steps": steps,
        "warnings": list(problems),
    }
