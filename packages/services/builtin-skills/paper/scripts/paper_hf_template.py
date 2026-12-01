#!/usr/bin/env python3
# Copyright (c) 2026, Tencent Inc.
"""spec section 没写 ``header_footer`` 时，按它采样的模板节推出页眉页脚。

产物与 ``paper_sections.runtime_sections_layout`` 编出的 ``header_footer`` 同形，
直接交给 ``paper_header_footer.build_hf_calls``，不另开写入路径。

规则（原先写在 prepare-spec.md 里由模型逐槽翻译，现在由这里机械执行）：

- 槽沿「链接到上一节」往回找生效内容，再显式写进学生节：学生稿的节和模板节
  不一一对应（缺节、按章重复），不能靠继承；
- 写哪些槽看模板：``default`` 总写，``even`` 仅当文档奇偶页不同，``first`` 仅当
  该模板节首页不同（titlePg 本身由分节阶段从模板节拷）；
- 槽的对齐 / 字符格式 / 底边框 / 缩进间距按实际生效的那个模板节取，写在槽上；
- STYLEREF：引用的样式在学生稿里有 role 套用时保留成域（sample role 沿用模板样式
  名，域原样可解析）；样式属于模板某个 role、但学生稿没有这类段时跳过并告警；
  其余（封面「主题」这类）按缓存文字写成固定文本；
- 页脚含 PAGE 域就写 ``page_number``：``format`` 先取槽上的值（PAGE 域开关），
  再取本节 ``page_numbering``；``start`` / 续前节只看本节 ``page_numbering``。

SDK 写不了的（页眉里的域、页脚里页码之外的文字）跳过该片段并告警。

局部覆盖两条路：``values[].replacements`` 里 ``target=header_footer`` 的占位替换推导出的
文本片段；``header_footer.base=template`` 的节以推导结果为底，叠上 spec 写的字段。

主要入口：
  derive_header_footer(...) -> (header_footer, warnings)
  merge_overrides(...) -> (header_footer, warnings)
  fill_template_header_footer(...) -> warnings
"""
from __future__ import annotations
import copy
import re
from typing import Any
from paper_header_footer import (
    _hf_slot_has_visual,
    _tpl_sec_index,
    align_to_position,
    pick_template_header_alignment,
    pick_template_header_paragraph_border,
    pick_template_header_paragraph_format,
    pick_template_header_text_format,
)
from paper_pipeline import WARN
from paper_role_runs import is_copy_region_role
HEADING_ALIAS = re.compile(r"^(?:标题|heading)\s*(\d)$", re.IGNORECASE)
PAGE_FIELD = re.compile(r"\bPAGE\b")
WHERE_TAG = re.compile(r"^\[(tpl-sec-\d+(?: \w+)?)\] ")
PAGE_FORMATS = {"decimal", "romanLower", "romanUpper", "alphaLower", "alphaUpper"}
PAGE_FORMAT_ALIASES = {
    "upperRoman": "romanUpper",
    "lowerRoman": "romanLower",
    "upperLetter": "alphaUpper",
    "lowerLetter": "alphaLower",
    "numberInDash": "decimal",
}
STYLEREF_SWITCH = re.compile(r"\\[a-zA-Z]\b")
def _style_key(name: str) -> str:
    text = str(name or "").strip().strip('"').strip()
    if text.isdigit():
        return f"heading {text}"
    matched = HEADING_ALIAS.match(text)
    if matched:
        return f"heading {matched.group(1)}"
    return text.lower()
def _styleref_switches(code: str) -> str:
    return " ".join(STYLEREF_SWITCH.findall(str(code or "")))
def _field_name(part: dict[str, Any]) -> str:
    code = str(part.get("code") or "").strip().split()
    return code[0].upper() if code else ""
def _textboxes(item: dict[str, Any] | None) -> list[dict[str, Any]]:
    return [
        entry
        for entry in (item or {}).get("content") or []
        if isinstance(entry, dict) and entry.get("kind") == "textbox"
    ]
def _textbox_text(entry: dict[str, Any]) -> str:
    return "".join(str(para.get("text") or "") for para in entry.get("paragraphs") or [] if isinstance(para, dict))
def _page_format(raw: str, *, where: str, warnings: list[str]) -> str:
    if raw in PAGE_FORMATS:
        return raw
    mapped = PAGE_FORMAT_ALIASES.get(raw, "decimal")
    warnings.append(
        WARN + f"{where} 页码格式 {raw!r} doc_set_page_number 写不了，按 {mapped!r} 写"
        + ("（两侧短横不保留）" if raw == "numberInDash" else "")
    )
    return mapped
def _template_sections(template_content: dict[str, Any]) -> list[dict[str, Any]]:
    return [item for item in template_content.get("sections") or [] if isinstance(item, dict)]
def _effective_slot(
    slots: list[dict[str, Any]], sec: int, slot_type: str
) -> tuple[dict[str, Any] | None, int]:
    by_sec = {
        int(item.get("section_index", -1)): item
        for item in slots
        if str(item.get("type") or "default") == slot_type
    }
    for index in range(sec, -1, -1):
        item = by_sec.get(index)
        if item is not None and not item.get("linked_to_previous"):
            return item, index
    return None, -1
def template_role_styles(
    template_profile: dict[str, Any] | None, template_content: dict[str, Any]
) -> set[str]:
    pstyle_by_para: dict[int, str] = {}
    for block in (template_content.get("content") or {}).get("blocks") or []:
        if not isinstance(block, dict) or not isinstance(block.get("para_idx"), int):
            continue
        para = block.get("para") or block.get("paragraph") or {}
        name = str(para.get("pstyle") or para.get("style") or "").strip() if isinstance(para, dict) else ""
        if name:
            pstyle_by_para[block["para_idx"]] = name
    out: set[str] = set()
    for block in (template_profile or {}).get("blocks") or []:
        if isinstance(block, dict) and block.get("role") and isinstance(block.get("para_idx"), int):
            if is_copy_region_role(str(block["role"])):
                continue
            name = pstyle_by_para.get(block["para_idx"])
            if name:
                out.add(_style_key(name))
    return out
def _header_parts(
    item: dict[str, Any],
    *,
    style_roles: dict[str, str],
    role_styles: set[str],
    where: str,
    warnings: list[str],
) -> list[dict[str, Any]]:
    parts: list[dict[str, Any]] = []
    for raw in item.get("parts") or []:
        if not isinstance(raw, dict):
            continue
        kind = str(raw.get("type") or "text")
        text = str(raw.get("text") or "")
        if kind == "text":
            parts.append({"type": "text", "text": text})
        elif kind == "ptab":
            parts.append({k: raw[k] for k in ("type", "alignment", "relative_to", "leader") if k in raw})
        elif kind == "styleref":
            style = str(raw.get("style") or "").strip()
            key = _style_key(style)
            role = style_roles.get(key)
            if role:
                part = {"type": "styleref", "role": role, "text": text}
                switches = _styleref_switches(str(raw.get("code") or ""))
                if switches:
                    part["switches"] = switches
                parts.append(part)
            elif key in role_styles:
                warnings.append(
                    WARN + f"{where} 页眉 STYLEREF {style!r} 在学生稿里没有套这个样式的段落，已跳过这个片段"
                )
            else:
                print(f"[hf-template] {where} STYLEREF {style!r} 不是 role 样式，按缓存文字写成固定文本", flush=True)
                parts.append({"type": "text", "text": text})
        else:
            warnings.append(
                WARN + f"{where} 页眉里的 {_field_name(raw) or kind} 域 doc_insert_header 写不了，已跳过（缓存 {text!r}）"
            )
    if not parts and str(item.get("text") or "").strip() and not item.get("parts"):
        parts.append({"type": "text", "text": str(item["text"])})
    return parts
def _header_slot(
    template_content: dict[str, Any],
    item: dict[str, Any] | None,
    source_sec: int,
    slot_type: str,
    *,
    style_roles: dict[str, str],
    role_styles: set[str],
    where: str,
    warnings: list[str],
) -> dict[str, Any]:
    empty = {"header_type": slot_type, "text": "", "clear": True}
    for entry in _textboxes(item):
        if _textbox_text(entry).strip():
            warnings.append(
                WARN + f"{where} 页眉里的文本框（{_textbox_text(entry).strip()[:20]!r}）doc_insert_header 写不了，没写"
            )
    if item is None or not _hf_slot_has_visual(item):
        return empty
    parts = _header_parts(item, style_roles=style_roles, role_styles=role_styles, where=where, warnings=warnings)
    if not any(p.get("type") != "ptab" for p in parts):
        return empty
    source_id = f"tpl-sec-{source_sec}"
    slot: dict[str, Any] = {"header_type": slot_type, "parts": parts}
    align = pick_template_header_alignment(template_content, template_section_id=source_id, header_type=slot_type)
    if align:
        slot["horizontal_align"] = align
    text_format = pick_template_header_text_format(
        template_content, template_section_id=source_id, header_type=slot_type
    )
    if text_format:
        slot["text_format"] = text_format
    border = pick_template_header_paragraph_border(
        template_content, template_section_id=source_id, header_type=slot_type
    )
    if border:
        slot["paragraph_border"] = border
    paragraph_format = pick_template_header_paragraph_format(
        template_content, template_section_id=source_id, header_type=slot_type
    )
    if paragraph_format:
        slot["paragraph_format"] = paragraph_format
    return slot
def _page_number(
    item: dict[str, Any], page_numbering: dict[str, Any], *, where: str, warnings: list[str]
) -> dict[str, Any]:
    others = "".join(
        str(part.get("text") or "")
        for part in item.get("parts") or []
        if isinstance(part, dict) and _field_name(part) != "PAGE"
    ).strip()
    if others:
        warnings.append(WARN + f"{where} 页脚页码旁的文字 {others!r} doc_set_page_number 写不了，只写页码")
    if not _has_page_part(item):
        warnings.append(
            WARN + f"{where} 页码在页脚文本框里，按普通页脚页码写（文本框位置和框里的其他文字不保留）"
        )
    slot_numbering = item.get("page_number") if isinstance(item.get("page_number"), dict) else {}
    raw_format = str(slot_numbering.get("format") or page_numbering.get("format") or "decimal")
    out: dict[str, Any] = {
        "position": align_to_position(str(item.get("alignment") or slot_numbering.get("alignment") or "center")),
        "format": _page_format(raw_format, where=where, warnings=warnings),
    }
    start = page_numbering.get("start")
    if isinstance(start, int) and not isinstance(start, bool) and not page_numbering.get("continue_from_previous"):
        out["continue_from_prev"] = False
        out["start"] = start
    else:
        out["continue_from_prev"] = True
    return out
def _has_page_part(item: dict[str, Any] | None) -> bool:
    return bool(item) and any(
        isinstance(part, dict) and _field_name(part) == "PAGE" for part in item.get("parts") or []
    )
def _has_page_field(item: dict[str, Any] | None) -> bool:
    return _has_page_part(item) or any(PAGE_FIELD.search(_textbox_text(entry)) for entry in _textboxes(item))
def derive_header_footer(
    template_content: dict[str, Any],
    template_section_id: str,
    *,
    style_roles: dict[str, str],
    role_styles: set[str],
) -> tuple[dict[str, Any] | None, list[str]]:
    warnings: list[str] = []
    sec = _tpl_sec_index(template_section_id)
    sections = _template_sections(template_content)
    if sec is None or sec >= len(sections):
        return None, [WARN + f"模板节 {template_section_id!r} 不在模板快照里，该节页眉页脚不处理"]
    hf = template_content.get("header_footer") if isinstance(template_content.get("header_footer"), dict) else {}
    section = sections[sec]
    slot_types = ["default"]
    if hf.get("even_and_odd_headers"):
        slot_types.append("even")
    if section.get("different_first_page_header_footer"):
        slot_types.append("first")
    headers_src = [item for item in hf.get("headers") or [] if isinstance(item, dict)]
    footers_src = [item for item in hf.get("footers") or [] if isinstance(item, dict)]
    page_numbering = section.get("page_numbering") if isinstance(section.get("page_numbering"), dict) else {}
    headers: list[dict[str, Any]] = []
    footers: list[dict[str, Any]] = []
    page_number: dict[str, Any] | None = None
    for slot_type in slot_types:
        where = f"[{template_section_id} {slot_type}]"
        item, source_sec = _effective_slot(headers_src, sec, slot_type)
        headers.append(
            _header_slot(
                template_content,
                item,
                source_sec,
                slot_type,
                style_roles=style_roles,
                role_styles=role_styles,
                where=where,
                warnings=warnings,
            )
        )
        item, source_sec = _effective_slot(footers_src, sec, slot_type)
        if _has_page_field(item):
            if page_number is None:
                page_number = _page_number(item, page_numbering, where=where, warnings=warnings)
            continue
        text = str((item or {}).get("text") or "").strip()
        footers.append({"footer_type": slot_type, "text": text})
    if page_number is not None:
        dropped = [slot["text"] for slot in footers if slot["text"]]
        if dropped:
            warnings.append(
                WARN + f"[{template_section_id}] 本节页码和其他类型页脚的文字 {dropped!r} 只能二选一，写了页码"
            )
        footers = []
    has_content = page_number is not None or any(not slot.get("clear") for slot in headers) or any(
        slot["text"] for slot in footers
    )
    out: dict[str, Any] = {"action": "write" if has_content else "clear", "headers": headers}
    if footers:
        out["footers"] = footers
    if page_number is not None:
        out["page_number"] = page_number
    return out, warnings
def apply_replacements(hf: dict[str, Any], replacements: list[dict[str, str]]) -> list[str]:
    used: list[str] = []
    def swap(text: str) -> str:
        for item in replacements:
            if item["placeholder"] in text:
                text = text.replace(item["placeholder"], item["text"])
                used.append(item["placeholder"])
        return text
    for slot in hf.get("headers") or []:
        for part in slot.get("parts") or []:
            if part.get("type") == "text":
                part["text"] = swap(str(part.get("text") or ""))
        if "text" in slot and not slot.get("clear"):
            slot["text"] = swap(str(slot["text"]))
    for slot in hf.get("footers") or []:
        slot["text"] = swap(str(slot.get("text") or ""))
    return used
def merge_overrides(
    derived: dict[str, Any], overrides: dict[str, Any], *, where: str
) -> tuple[dict[str, Any], list[str]]:
    warnings: list[str] = []
    out = copy.deepcopy(derived)
    for kind in ("headers", "footers"):
        type_key = "header_type" if kind == "headers" else "footer_type"
        slots = out.setdefault(kind, [])
        for override in overrides.get(kind) or []:
            slot_type = str(override.get(type_key) or "default")
            current = next((slot for slot in slots if slot.get(type_key) == slot_type), None)
            if current is None:
                slots.append(copy.deepcopy(override))
                continue
            if "text" in override or "parts" in override:
                for key in ("text", "parts", "clear"):
                    current.pop(key, None)
            current.update(copy.deepcopy(override))
    if overrides.get("footers") and out.get("page_number") and not overrides.get("page_number"):
        warnings.append(
            WARN + f"{where} 模板这节页脚是页码，footers 覆盖与页码互斥，没有生效；要改页码写 page_number"
        )
        out.pop("footers", None)
    if overrides.get("page_number"):
        page_number = dict(out.get("page_number") or {})
        page_number.update(copy.deepcopy(overrides["page_number"]))
        out["page_number"] = page_number
        out.pop("footers", None)
    has_content = bool(out.get("page_number")) or any(
        not slot.get("clear") for slot in out.get("headers") or []
    ) or any(str(slot.get("text") or "") for slot in out.get("footers") or [])
    out["action"] = "write" if has_content else "clear"
    if not out.get("footers"):
        out.pop("footers", None)
    return out, warnings
def merge_section_warnings(warnings: list[str]) -> list[str]:
    order: list[str] = []
    places: dict[str, list[str]] = {}
    for warning in warnings:
        body = warning[len(WARN):] if warning.startswith(WARN) else warning
        matched = WHERE_TAG.match(body)
        key = (WARN if warning.startswith(WARN) else "") + (body[matched.end():] if matched else body)
        if key not in places:
            order.append(key)
            places[key] = []
        if matched:
            places[key].append(matched.group(1))
    out = []
    for key in order:
        where = places[key]
        if len(where) == 1:
            prefix, text = (WARN, key[len(WARN):]) if key.startswith(WARN) else ("", key)
            out.append(f"{prefix}[{where[0]}] {text}")
        elif where:
            out.append(f"{key}（涉及 {'、'.join(where)}）")
        else:
            out.append(key)
    return out
def fill_template_header_footer(
    layout: dict[str, Any],
    template_content: dict[str, Any] | None,
    template_profile: dict[str, Any] | None,
    role_style_names: dict[str, str],
) -> list[str]:
    if not isinstance(template_content, dict):
        return []
    style_roles: dict[str, str] = {}
    for role, style in sorted(role_style_names.items()):
        style_roles.setdefault(_style_key(style), role)
    role_styles = template_role_styles(template_profile, template_content)
    replacements = [
        item
        for item in layout.get("header_footer_replacements") or []
        if isinstance(item, dict) and item.get("placeholder")
    ]
    used: set[str] = set()
    warnings: list[str] = []
    for item in layout.get("desired_sections") or []:
        if not isinstance(item, dict):
            continue
        overrides = item.get("header_footer")
        if isinstance(overrides, dict) and overrides.get("base") != "template":
            continue
        template_section_id = str(item.get("template_section_id") or "")
        if not template_section_id:
            continue
        derived, problems = derive_header_footer(
            template_content, template_section_id, style_roles=style_roles, role_styles=role_styles
        )
        warnings.extend(problems)
        if derived is None:
            if isinstance(overrides, dict):
                item["header_footer"] = {
                    **{key: value for key, value in overrides.items() if key != "base"},
                    "action": "write",
                }
            continue
        used.update(apply_replacements(derived, replacements))
        if isinstance(overrides, dict):
            derived, problems = merge_overrides(
                derived, overrides, where=f"[{item.get('section_role')}]"
            )
            warnings.extend(problems)
        item["header_footer"] = derived
        print(
            f"[hf-template] section_role={item.get('section_role')} <- {template_section_id} "
            f"action={derived['action']} overrides={sorted(k for k in (overrides or {}) if k != 'base')} "
            f"headers={len(derived['headers'])} footers={len(derived.get('footers') or [])} "
            f"page_number={derived.get('page_number')}",
            flush=True,
        )
    for item in replacements:
        if item["placeholder"] not in used:
            warnings.append(
                WARN + f"页眉页脚占位 {item['placeholder']!r} 在模板推导出的页眉页脚文本里没找到，没有替换"
            )
    return merge_section_warnings(warnings)
