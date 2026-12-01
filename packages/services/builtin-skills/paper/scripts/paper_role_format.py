#!/usr/bin/env python3
# Copyright (c) 2026, Tencent Inc.
"""把 role_spec.json（旧名 role_format.json）的格式字段盖到模板采样上（库，无独立 CLI）。

行为：模型可填稀疏 pPr/rPr。条目可以是扁平字段，或把格式放在 ``properties`` 下。
``text_requirement`` 只给模型自检，本模块不读。
strategy=sample 的段落 / 字符 role 走 doc_copy_format_from（拷模板样式 + 直排，``properties``
作直排 overlay），不经过本模块；这里只处理仍要注册 named style 的样本：explicit、表格、单元格、
脚注尾注，以模板同 role 样本为底稿，再把 ``properties`` 统一 overlay 上去。
未写的键不动。空 role / copy 区跳过。表格 role 有 ``source_range`` 时
始终优先使用纯样本模式，不同时下发 ``table_style``；没有源样本时才收成
纯 explicit。这个规则不受 overwrite 影响。
``page_break_before`` 即使写了也会丢掉，避免 named style 整 role 另起页。

主要入口：
  apply_role_format_to_samples(
      samples,                  本轮段落/字符采样列表（原地改）
      table_samples,            本轮表格采样；source_range 与 table_style 二选一
      role_format,              role_spec.json / 旧 role_format.json 或 None
      sample_paragraph_style,   (file_id, range) -> 生效 pPr
      sample_run_style,         (file_id, range) -> 生效 rPr
      overwrite=False,          True 时只用 role_format 键注册，不与采样 merge
  ) -> list[dict]               跳过说明

  force_default_text_color(samples, ...)
      注册的段落/字符样式文字颜色统一收黑（模板彩色填写说明不外溢）。
  normalize_paragraph_style(raw) / normalize_run_style(raw)
      把中文字号/对齐/行距别名收成脚本内部键。
"""
from __future__ import annotations
from typing import Any, Callable, Dict, List
from paper_pipeline import PaperContract, as_dict, role_name
from paper_role_runs import (
    CHARACTER_STYLE_SUFFIX,
    character_style_role,
    is_copy_region_role,
    is_skip_role,
)
QueryFn = Callable[[str, dict[str, Any]], dict[str, Any]]
CN_FONT_SIZE_PT: dict[str, float] = {
    "初号": 42,
    "小初": 36,
    "一号": 26,
    "小一": 24,
    "二号": 22,
    "小二": 18,
    "三号": 16,
    "小三": 15,
    "四号": 14,
    "小四": 12,
    "五号": 10.5,
    "小五": 9,
    "六号": 7.5,
    "小六": 6.5,
    "七号": 5.5,
    "八号": 5,
}
ALIGNMENT_ALIASES: dict[str, str] = {
    "left": "left",
    "start": "left",
    "right": "right",
    "end": "right",
    "center": "center",
    "both": "both",
    "justify": "both",
    "distribute": "distribute",
    "左对齐": "left",
    "右对齐": "right",
    "居中": "center",
    "居中对齐": "center",
    "两端对齐": "both",
    "分散对齐": "distribute",
}
LINE_SPACING_RULE_ALIASES: dict[str, str] = {
    "auto": "auto",
    "1": "auto",
    "exact": "exact",
    "2": "exact",
    "atleast": "atLeast",
    "at_least": "atLeast",
    "atLeast": "atLeast",
    "3": "atLeast",
}
PARAGRAPH_STYLE_KEYS = (
    "alignment",
    "outline_lvl",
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
    "keep_with_next",
    "keep_together",
    "page_break_before",
    "widow_control",
    "tab_stops",
    "numbering_type",
    "numbering_lvl",
    "numbering_source_id",
    "numbering_definition",
)
RUN_STYLE_KEYS = (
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
)
def flatten_role_spec_item(item: dict[str, Any]) -> dict[str, Any]:
    merged = dict(item)
    props = merged.pop("properties", None)
    if isinstance(props, dict):
        for key, value in props.items():
            if key in ("role", "text_requirement"):
                continue
            merged[key] = value
    return merged
def load_role_format_roles(payload: dict[str, Any] | None) -> list[dict[str, Any]]:
    if not isinstance(payload, dict):
        return []
    roles = payload.get("roles")
    if not isinstance(roles, list):
        return []
    return [flatten_role_spec_item(item) for item in roles if isinstance(item, dict)]
def sample_role_keys(item: dict[str, Any]) -> set[str]:
    keys: set[str] = set()
    for field in ("role", "business_role"):
        value = str(item.get(field) or "").strip()
        if value:
            keys.add(value)
            if value.endswith(CHARACTER_STYLE_SUFFIX):
                keys.add(value[: -len(CHARACTER_STYLE_SUFFIX)])
    return keys
def normalize_font_size(value: Any) -> Any:
    if isinstance(value, bool) or value is None:
        return value
    if isinstance(value, (int, float)):
        return float(value)
    text = str(value).strip().replace(" ", "")
    if not text:
        return value
    if text in CN_FONT_SIZE_PT:
        return CN_FONT_SIZE_PT[text]
    for suffix in ("磅", "pt", "PT"):
        if text.endswith(suffix):
            text = text[: -len(suffix)]
            break
    if text in CN_FONT_SIZE_PT:
        return CN_FONT_SIZE_PT[text]
    try:
        return float(text)
    except ValueError:
        return value
def normalize_alignment(value: Any) -> Any:
    if not isinstance(value, str):
        return value
    text = value.strip()
    return ALIGNMENT_ALIASES.get(text, ALIGNMENT_ALIASES.get(text.lower(), text))
def normalize_line_spacing_rule(value: Any) -> Any:
    if value is None or isinstance(value, bool):
        return value
    if isinstance(value, int):
        return LINE_SPACING_RULE_ALIASES.get(str(value), value)
    if isinstance(value, float) and value.is_integer():
        return LINE_SPACING_RULE_ALIASES.get(str(int(value)), value)
    if isinstance(value, str):
        text = value.strip()
        return LINE_SPACING_RULE_ALIASES.get(text, LINE_SPACING_RULE_ALIASES.get(text.lower(), text))
    return value
def normalize_line_spacing(value: Any, rule: Any) -> Any:
    if isinstance(value, str):
        text = value.strip().replace(" ", "").replace("倍行距", "").replace("倍", "")
        try:
            value = float(text)
        except ValueError:
            return value
    if not isinstance(value, (int, float)) or isinstance(value, bool):
        return value
    number = float(value)
    if normalize_line_spacing_rule(rule) == "auto" and number >= 20:
        return number / 240.0
    return number
def normalize_paragraph_style(raw: Any) -> dict[str, Any]:
    if not isinstance(raw, dict):
        return {}
    out: dict[str, Any] = {}
    src = dict(raw)
    if "alignment" not in src and "jc" in src:
        src["alignment"] = src["jc"]
    rule = src.get("line_spacing_rule")
    for key in PARAGRAPH_STYLE_KEYS:
        if key not in src:
            continue
        value = src[key]
        if key == "alignment":
            value = normalize_alignment(value)
        elif key == "line_spacing_rule":
            value = normalize_line_spacing_rule(value)
        elif key == "line_spacing":
            value = normalize_line_spacing(value, rule)
        elif key == "font_size":
            value = normalize_font_size(value)
        elif key == "page_break_before":
            if value is True:
                print(
                    "[role-format] drop paragraph_style.page_break_before "
                    "(named style 不带段前分页)",
                    flush=True,
                )
            continue
        out[key] = value
    return out
def normalize_run_style(raw: Any) -> dict[str, Any]:
    if not isinstance(raw, dict):
        return {}
    out: dict[str, Any] = {}
    for key in RUN_STYLE_KEYS:
        if key not in raw:
            continue
        value = raw[key]
        if key == "font_size":
            value = normalize_font_size(value)
        out[key] = value
    return out
def values_equal(left: Any, right: Any) -> bool:
    if isinstance(left, bool) or isinstance(right, bool):
        return left is right if isinstance(left, bool) and isinstance(right, bool) else left == right
    if isinstance(left, (int, float)) and isinstance(right, (int, float)):
        return abs(float(left) - float(right)) < 0.051
    if isinstance(left, str) and isinstance(right, str):
        return left.strip() == right.strip()
    return left == right
def sampled_run_value(sampled: dict[str, Any], key: str) -> Any:
    if key in sampled:
        return sampled[key]
    if key in {"font_east_asia", "font_ascii"}:
        return sampled.get("font_family")
    return None
def overlay_matches(sampled: dict[str, Any], overlay: dict[str, Any], *, run: bool = False) -> bool:
    if not overlay:
        return True
    for key, want in overlay.items():
        have = sampled_run_value(sampled, key) if run else sampled.get(key)
        if have is None:
            return False
        if key == "alignment":
            have = normalize_alignment(have)
            want = normalize_alignment(want)
        elif key == "line_spacing_rule":
            have = normalize_line_spacing_rule(have)
            want = normalize_line_spacing_rule(want)
        elif key == "line_spacing":
            have = normalize_line_spacing(have, sampled.get("line_spacing_rule"))
            want = normalize_line_spacing(want, overlay.get("line_spacing_rule", sampled.get("line_spacing_rule")))
        elif key == "font_size":
            have = normalize_font_size(have)
            want = normalize_font_size(want)
        if not values_equal(have, want):
            return False
    return True
def merge_style_dicts(base: dict[str, Any], overlay: Any) -> dict[str, Any]:
    out = dict(base)
    if isinstance(overlay, dict):
        out.update(overlay)
    return out
def apply_role_format_to_samples(
    *,
    samples: list[dict[str, Any]],
    table_samples: list[dict[str, Any]],
    role_format: dict[str, Any] | None,
    sample_paragraph_style: QueryFn,
    sample_run_style: QueryFn,
    overwrite: bool = False,
) -> list[dict[str, Any]]:
    skipped: list[dict[str, Any]] = []
    specs = load_role_format_roles(role_format)
    if not specs:
        return skipped
    for spec in specs:
        role = str(spec.get("role") or "").strip()
        if not role or is_skip_role(role) or is_copy_region_role(role):
            if role:
                skipped.append({"role": role, "reason": "role_format skips empty / copy 区 role"})
            continue
        role_overwrite = overwrite or str(spec.get("format_strategy") or "") == "explicit"
        paragraph_overlay = normalize_paragraph_style(spec.get("paragraph_style"))
        run_overlay = normalize_run_style(spec.get("run_style"))
        table_overlay = spec.get("table_style") if isinstance(spec.get("table_style"), dict) else {}
        if not paragraph_overlay and not run_overlay and not table_overlay:
            continue
        para_hits = [
            item
            for item in samples
            if str(item.get("style_type") or "paragraph") == "paragraph" and role in sample_role_keys(item)
        ]
        char_hits = [
            item
            for item in samples
            if str(item.get("style_type") or "") == "character"
            and (role in sample_role_keys(item) or character_style_role(role) in sample_role_keys(item))
        ]
        table_hits = [item for item in table_samples if role in sample_role_keys(item)]
        if not para_hits and not char_hits and not table_hits:
            skipped.append({"role": role, "reason": "role_format role not in this round's samples"})
            continue
        applied = False
        if table_hits and table_overlay:
            for item in table_hits:
                _apply_table_overlay_to_sample(item, table_overlay, overwrite=role_overwrite)
                applied = True
        elif table_hits and not para_hits and not char_hits:
            skipped.append(
                {"role": role, "reason": "table role_format has no table_style; table still uses template sample"}
            )
            continue
        if para_hits:
            pstyle_only = any(item.get("include_run_style") is False for item in para_hits)
            para_run_overlay = {} if pstyle_only else run_overlay
            if pstyle_only and run_overlay and not char_hits:
                skipped.append(
                    {
                        "role": role,
                        "reason": "run_style given but paragraph sample is pstyle-only; put run_style on the run role",
                    }
                )
            for item in para_hits:
                _apply_overlay_to_sample(
                    item,
                    paragraph_overlay=paragraph_overlay,
                    run_overlay=para_run_overlay,
                    sample_paragraph_style=sample_paragraph_style,
                    sample_run_style=sample_run_style,
                    overwrite=role_overwrite,
                )
                applied = True
        elif paragraph_overlay:
            skipped.append({"role": role, "reason": "paragraph_style given but no paragraph sample"})
        if run_overlay and char_hits:
            for item in char_hits:
                _apply_overlay_to_sample(
                    item,
                    paragraph_overlay={},
                    run_overlay=run_overlay,
                    sample_paragraph_style=sample_paragraph_style,
                    sample_run_style=sample_run_style,
                    overwrite=role_overwrite,
                )
                applied = True
        if not applied and not paragraph_overlay and run_overlay and not char_hits:
            skipped.append({"role": role, "reason": "run_style given but no character/paragraph sample"})
    return skipped
def _apply_table_overlay_to_sample(
    item: dict[str, Any],
    table_overlay: dict[str, Any],
    *,
    overwrite: bool = False,
) -> None:
    has_source = isinstance(item.get("source_range"), dict) and bool(item.get("source_file_id"))
    if overwrite:
        item.pop("source_range", None)
        item["table_style"] = dict(table_overlay)
        item["mode"] = "explicit"
        item["role_format_mode"] = "explicit_overwrite"
    elif has_source:
        item.pop("table_style", None)
        item["mode"] = "source_sample"
        item["role_format_mode"] = "source_sample"
    else:
        item["table_style"] = merge_style_dicts(item.get("table_style") or {}, table_overlay)
        item["mode"] = "explicit"
        item["role_format_mode"] = "explicit_overlay"
    print(
        f"[role-format] {'overwrite' if overwrite else 'overlay'} {item.get('role')!r} "
        f"table_style -> {item['role_format_mode']}"
        + (f" keys={sorted(item['table_style'])}" if isinstance(item.get("table_style"), dict) else ""),
        flush=True,
    )
def _include_run_style(item: dict[str, Any]) -> bool:
    style_type = str(item.get("style_type") or "paragraph")
    if style_type == "character":
        return True
    return item.get("include_run_style") is not False
def _apply_overlay_to_sample(
    item: dict[str, Any],
    *,
    paragraph_overlay: dict[str, Any],
    run_overlay: dict[str, Any],
    sample_paragraph_style: QueryFn,
    sample_run_style: QueryFn,
    overwrite: bool = False,
) -> None:
    style_type = str(item.get("style_type") or "paragraph")
    include_run = _include_run_style(item)
    if style_type == "character":
        paragraph_overlay = {}
    if not include_run:
        run_overlay = {}
    if not paragraph_overlay and not run_overlay:
        return
    if overwrite:
        if style_type != "character":
            item["paragraph_style"] = dict(paragraph_overlay)
        if include_run:
            item["run_style"] = dict(run_overlay)
        elif style_type == "paragraph":
            item["run_style"] = {}
        item.pop("source_range", None)
        item["mode"] = "explicit"
        item["role_format_mode"] = "explicit_overwrite"
        print(
            f"[role-format] overwrite {item.get('role')!r} -> explicit "
            f"para_keys={sorted(paragraph_overlay)} run_keys={sorted(run_overlay)}",
            flush=True,
        )
        return
    already_explicit = "source_range" not in item
    base_paragraph = dict(item.get("paragraph_style") or {}) if already_explicit else {}
    base_run = dict(item.get("run_style") or {}) if already_explicit else {}
    rng = item.get("source_range") if isinstance(item.get("source_range"), dict) else None
    source_file_id = str(item.get("source_file_id") or "")
    if rng and source_file_id and not already_explicit:
        if style_type != "character":
            base_paragraph = sample_paragraph_style(source_file_id, rng)
        if include_run:
            base_run = sample_run_style(source_file_id, rng)
        elif style_type != "character":
            base_run = {}
    para_ok = overlay_matches(base_paragraph, paragraph_overlay, run=False)
    run_ok = overlay_matches(base_run, run_overlay, run=True)
    if para_ok and run_ok:
        item["role_format_mode"] = "source_range" if rng and not already_explicit else item.get("mode") or "explicit"
        print(f"[role-format] keep {item.get('role')!r} source_range (already matches)", flush=True)
        return
    sampled_base = bool(rng and source_file_id and not already_explicit)
    if style_type != "character":
        item["paragraph_style"] = merge_style_dicts(base_paragraph, paragraph_overlay)
    if include_run:
        item["run_style"] = merge_style_dicts(base_run, run_overlay)
        if sampled_base and "color" not in run_overlay:
            item["run_style"].pop("color", None)
    elif style_type == "paragraph":
        item["run_style"] = {}
    item.pop("source_range", None)
    item["mode"] = "explicit"
    item["role_format_mode"] = "explicit"
    print(
        f"[role-format] overlay {item.get('role')!r} -> explicit "
        f"para_keys={sorted(paragraph_overlay)} run_keys={sorted(run_overlay)}",
        flush=True,
    )
DEFAULT_TEXT_COLOR = "000000"
DEFAULT_TEXT_COLOR_ALIASES = {"", "AUTO", DEFAULT_TEXT_COLOR}
def _is_default_text_color(value: Any) -> bool:
    return value is None or str(value).replace("#", "").strip().upper() in DEFAULT_TEXT_COLOR_ALIASES
def force_default_text_color(
    samples: list[dict[str, Any]],
    *,
    sample_paragraph_style: QueryFn,
    sample_run_style: QueryFn,
) -> None:
    for item in samples:
        if not _include_run_style(item):
            continue
        rng = item.get("source_range") if isinstance(item.get("source_range"), dict) else None
        if rng is None:
            run_style = dict(item.get("run_style") or {})
            run_style.setdefault("color", DEFAULT_TEXT_COLOR)
            item["run_style"] = run_style
            continue
        source_file_id = str(item.get("source_file_id") or "")
        if _is_default_text_color(sample_run_style(source_file_id, rng).get("color")):
            continue
        _apply_overlay_to_sample(
            item,
            paragraph_overlay={},
            run_overlay={"color": DEFAULT_TEXT_COLOR},
            sample_paragraph_style=sample_paragraph_style,
            sample_run_style=sample_run_style,
        )
KIND_STYLE_TYPE = {
    "paragraph": "paragraph",
    "character": "character",
    "table": "table",
    "cell": "paragraph",
    "image": "paragraph",
    "footnote": "paragraph",
    "endnote": "paragraph",
}
def runtime_role_format(index: PaperContract) -> Dict[str, Any]:
    roles: List[Dict[str, Any]] = []
    for role in index.roles.values():
        name = role_name(role)
        if not name:
            continue
        fmt = as_dict(role.get("format"))
        strategy = str(fmt.get("strategy") or "")
        props = {
            key: value
            for key, value in as_dict(fmt.get("properties")).items()
            if value not in (None, {}, "", [])
        }
        style_type = KIND_STYLE_TYPE.get(
            str(role.get("kind") or "paragraph"), "paragraph"
        )
        if style_type != "paragraph":
            props["style_type"] = style_type
        entry: Dict[str, Any] = {
            "role": name,
            "format_strategy": strategy,
            "properties": props,
        }
        requirement = str(
            as_dict(role.get("content")).get("text_requirement") or ""
        ).strip()
        if requirement:
            entry["text_requirement"] = requirement
        roles.append(entry)
    return {"schema_version": 1, "roles": roles}
def runtime_doc_defaults(index: PaperContract) -> Dict[str, Any]:
    document = as_dict(index.spec.get("document"))
    defaults = as_dict(document.get("defaults"))
    props = as_dict(defaults.get("properties"))
    page = as_dict(as_dict(document.get("page")).get("properties"))
    out: Dict[str, Any] = {"schema_version": 1}
    if props.get("run_style"):
        out["default_text_style"] = props["run_style"]
    if props.get("paragraph_style"):
        out["default_paragraph_style"] = props["paragraph_style"]
    if page:
        out["page_style"] = page
    return out
