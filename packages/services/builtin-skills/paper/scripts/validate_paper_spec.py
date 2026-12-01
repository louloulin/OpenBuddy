#!/usr/bin/env python3
"""paper_spec.json 校验器。

这是任务一「准备规范」的硬性退出门禁：三个任务通常跑在同一个会话里，
纪律拦不住模型的记忆，所以隔离只能靠"规范必须落到产物里并通过校验"来保证。
校验器把 references/paper-spec.md 的「最低一致性要求」概述的规则变成可执行检查（规则以本文件为准）。

用法：
    python3 scripts/validate_paper_spec.py --output-dir "$paper_dir"

行为：
    - 成功时 stdout 只输出 ``PASS``（exit 0）；
    - 失败时 stdout 输出 ``FAIL`` 和简要 ERROR 列表（exit 1）；
    - 不写报告文件，不输出覆盖报告；WARN 仍会通过 exit 0 后的简短行提示。
"""
from __future__ import annotations
import argparse
import json
import os
import sys
from typing import Any, Dict, List, Optional, Tuple
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from paper_pipeline import FORMAT_TARGET_BINDING_SUFFIX, expand_format_targets
from paper_role_runs import extract_runs_from_snapshot_block
SOURCE_KINDS = {"template", "format_spec", "user_prompt", "general_default"}
SOURCE_MEDIA = {"docx", "doc", "pdf", "txt", "builtin", "text"}
WORD_MEDIA = {"docx", "doc"}
ROLE_KINDS = {"paragraph", "character", "table", "cell", "image", "footnote", "endnote"}
FORMAT_STRATEGIES = {"explicit", "sample", "table_style", "preserve"}
STRATEGY_PURPOSE = {
    "sample": "format_sample",
    "table_style": "table_style",
}
BINDING_PURPOSES = {"format_sample", "copy_region", "table_style"}
FORMAT_SAMPLE_REJECT_RUN_COLORS = {"FF0000"}
TARGET_TYPES = {
    "paragraph": ("para_idx",),
    "run": ("para_idx", "run_idx"),
    "paragraph_range": ("start_para_idx", "end_para_idx"),
    "table": ("table_idx",),
    "cell": ("table_idx",),
    "image": (),
    "section": ("section_id",),
    "style_name": ("style_name",),
}
COPY_TARGET_TYPES = {"paragraph_range", "section", "table"}
RENDER_STRATEGIES = {"compose", "copy_region"}
COPY_SECTION_ACTIONS = {"preserve", "rebuild"}
CONTENT_KEYS = {"text_requirement"}
SECTION_START_TYPES = {"continuous", "new_page", "new_column", "even_page", "odd_page"}
TOC_ACTIONS = {"auto", "skip"}
HF_PART_TYPES = {"text", "value", "ptab", "styleref"}
HF_ACTIONS = {"write", "clear", "skip"}
HF_BASES = {"template"}
HF_SLOT_KEYS = {
    "type",
    "text",
    "parts",
    "alignment",
    "text_format",
    "paragraph_border",
    "paragraph_format",
}
HF_FOOTER_SLOT_KEYS = {"type", "text", "alignment", "text_format"}
HF_PARAGRAPH_FORMAT_KEYS = {
    "indent_left",
    "indent_right",
    "indent_first_line",
    "indent_hanging",
    "spacing_before",
    "spacing_after",
    "spacing_line",
    "spacing_line_rule",
}
HF_LINE_RULES = {"auto", "exact", "atLeast"}
PAGE_NUMBER_FORMATS = {"decimal", "romanLower", "romanUpper", "alphaLower", "alphaUpper"}
PAGE_NUMBER_POSITIONS = {"center", "left", "right", "inside", "outside"}
PAGE_NUMBER_SCOPES = {"current_section", "from_here", "whole_doc"}
PAGE_NUMBER_FORMAT_HINTS = {
    "upper_roman": "romanUpper",
    "lower_roman": "romanLower",
    "upperroman": "romanUpper",
    "lowerroman": "romanLower",
    "roman_upper": "romanUpper",
    "roman_lower": "romanLower",
    "roman": "romanLower",
    "upper_letter": "alphaUpper",
    "lower_letter": "alphaLower",
    "upperletter": "alphaUpper",
    "lowerletter": "alphaLower",
    "alphabetic": "alphaLower",
    "arabic": "decimal",
}
HF_SLOT_KEY_ALIASES = {
    "horizontal_align": "alignment",
    "align": "alignment",
    "header_type": "type",
    "footer_type": "type",
    "pstyle": None,
    "style": None,
}
BASE_COMPONENTS = [
    ("cover", "封面"),
    ("declaration", "原创性或学术诚信声明"),
    ("authorization", "论文使用授权书"),
    ("abstract-zh", "中文摘要与关键词"),
    ("toc", "目录"),
    ("main-body", "正文"),
    ("references", "参考文献"),
    ("acknowledgements", "致谢"),
]
STUDENT_LEAK_KEYS = {
    "para_span",
    "student_para_idx",
    "student_para_span",
    "student_object_id",
    "para_idx",
    "object_id",
    "style_id",
}
class Report:
    def __init__(self) -> None:
        self.errors: List[str] = []
        self.warnings: List[str] = []
        self.notes: List[str] = []
    def error(self, where: str, msg: str) -> None:
        self.errors.append(f"[{where}] {msg}")
    def warn(self, where: str, msg: str) -> None:
        self.warnings.append(f"[{where}] {msg}")
    def note(self, msg: str) -> None:
        self.notes.append(msg)
def _as_dict(value: Any) -> Dict[str, Any]:
    return value if isinstance(value, dict) else {}
def _as_list(value: Any) -> List[Any]:
    return value if isinstance(value, list) else []
def _is_blank(value: Any) -> bool:
    if value is None:
        return True
    if isinstance(value, str):
        return value.strip() == ""
    if isinstance(value, (list, dict)):
        return len(value) == 0
    return False
def _properties_empty(props: Dict[str, Any]) -> bool:
    for value in props.values():
        if not _is_blank(value):
            return False
    return True
def _normalize_run_color(value: Any) -> str:
    if not isinstance(value, str):
        return ""
    return value.replace("#", "").strip().upper()
def _run_slot_color(slot: Dict[str, Any]) -> str:
    for key in ("rpr", "text_property", "text_property_explicit"):
        prop = slot.get(key)
        if isinstance(prop, dict):
            color = _normalize_run_color(prop.get("color"))
            if color:
                return color
    return ""
def _snapshot_blocks(content: Dict[str, Any]) -> List[Dict[str, Any]]:
    root = content.get("content") if isinstance(content.get("content"), dict) else content
    return [block for block in _as_list(root.get("blocks")) if isinstance(block, dict)]
def _snapshot_block_by_para_idx(content: Dict[str, Any], para_idx: int) -> Optional[Dict[str, Any]]:
    for block in _snapshot_blocks(content):
        if block.get("para_idx") == para_idx and str(block.get("type") or "paragraph") == "paragraph":
            return block
    return None
def _resolve_source_snapshot_path(output_dir: str, source: Dict[str, Any]) -> Optional[str]:
    snapshot = source.get("snapshot")
    if isinstance(snapshot, str) and os.path.isfile(snapshot):
        return snapshot
    sid = str(source.get("id") or "").strip()
    if not sid:
        return None
    candidate = os.path.join(output_dir, f"source_{sid}_content_snapshot.json")
    if os.path.isfile(candidate):
        return candidate
    manifest_path = os.path.join(output_dir, "input_manifest.json")
    if os.path.isfile(manifest_path):
        try:
            with open(manifest_path, "r", encoding="utf-8") as handle:
                manifest = json.load(handle)
        except json.JSONDecodeError:
            return None
        for item in _as_list(manifest.get("requirement_sources")):
            item = _as_dict(item)
            if item.get("id") != sid:
                continue
            snap = item.get("snapshot")
            if isinstance(snap, str) and os.path.isfile(snap):
                return snap
    return None
def _load_source_snapshot(
    output_dir: str,
    source: Dict[str, Any],
    cache: Dict[str, Dict[str, Any]],
) -> Optional[Dict[str, Any]]:
    sid = str(source.get("id") or "").strip()
    if not sid:
        return None
    if sid in cache:
        return cache[sid]
    path = _resolve_source_snapshot_path(output_dir, source)
    if not path:
        cache[sid] = {}
        return None
    try:
        with open(path, "r", encoding="utf-8") as handle:
            loaded = json.load(handle)
    except json.JSONDecodeError:
        cache[sid] = {}
        return None
    if not isinstance(loaded, dict):
        cache[sid] = {}
        return None
    cache[sid] = loaded
    return loaded
def _format_sample_target_run_slots(block: Dict[str, Any], target: Dict[str, Any]) -> List[Dict[str, Any]]:
    run_idx = target.get("run_idx")
    if not isinstance(run_idx, int):
        return []
    runs = extract_runs_from_snapshot_block(block, keep_rpr=True)
    return [run for run in runs if run.get("run_idx") == run_idx]
def check_paragraph_run_idx_with_char_roles(bindings: Dict[str, Dict[str, Any]], rep: Report) -> None:
    run_paras = {
        (str(b.get("source_id") or ""), _as_dict(b.get("target")).get("para_idx"))
        for b in bindings.values()
        if b.get("purpose") == "format_sample" and _as_dict(b.get("target")).get("type") == "run"
    }
    for bid, binding in bindings.items():
        target = _as_dict(binding.get("target"))
        if binding.get("purpose") != "format_sample" or target.get("type") != "paragraph" or "run_idx" not in target:
            continue
        if (str(binding.get("source_id") or ""), target.get("para_idx")) in run_paras:
            rep.warn(
                _binding_where(binding, bid),
                f"模板段 para_idx={target.get('para_idx')} 另有字符 role 绑了它的 run，段落 role 只拷段落格式，"
                "run_idx 不生效；这段的每种真实样例片段各建一个字符 role（如关键词的标签和内容），段落 binding 去掉 run_idx",
            )
def check_format_sample_run_colors(
    output_dir: str,
    sources: Dict[str, Dict[str, Any]],
    bindings: Dict[str, Dict[str, Any]],
    rep: Report,
) -> None:
    snapshot_cache: Dict[str, Dict[str, Any]] = {}
    for bid, binding in bindings.items():
        if binding.get("purpose") != "format_sample":
            continue
        target = _as_dict(binding.get("target"))
        ttype = str(target.get("type") or "")
        if ttype != "run" and not (ttype == "paragraph" and isinstance(target.get("run_idx"), int)):
            continue
        para_idx = target.get("para_idx")
        if not isinstance(para_idx, int):
            continue
        sid = str(binding.get("source_id") or "")
        source = sources.get(sid)
        if source is None or source.get("media_type") not in WORD_MEDIA:
            continue
        content = _load_source_snapshot(output_dir, source, snapshot_cache)
        where = _binding_where(binding, bid)
        if content is None:
            rep.error(
                where,
                f"找不到来源 {sid!r} 的快照，无法校验 format_sample 目标段颜色；"
                f"请先跑 prepare_sources，或把快照放到 "
                f"{os.path.join(output_dir, f'source_{sid}_content_snapshot.json')}",
            )
            continue
        block = _snapshot_block_by_para_idx(content, para_idx)
        if block is None:
            rep.error(
                where,
                f"format_sample 目标 para_idx={para_idx} 不在来源 {sid!r} 的快照里",
            )
            continue
        run_slots = _format_sample_target_run_slots(block, target)
        if not run_slots:
            rep.error(
                where,
                f"format_sample 目标 run {para_idx}:{target.get('run_idx')} 不在来源 {sid!r} 的快照里",
            )
            continue
        color = _run_slot_color(run_slots[0])
        if color in FORMAT_SAMPLE_REJECT_RUN_COLORS:
            rep.error(
                where,
                f"format_sample 目标 run {para_idx}:{target.get('run_idx')} 颜色为 {color} "
                f"（模板填写说明常用红色），不能作为字符样本；"
                "请把 target 改到同段的真实样例 run，或改用 strategy=explicit",
            )
def _check_page_number_enums(rep: Report, where: str, page_number: Dict[str, Any]) -> None:
    fmt = page_number.get("format")
    if fmt is not None and fmt not in PAGE_NUMBER_FORMATS:
        hint = PAGE_NUMBER_FORMAT_HINTS.get(str(fmt).strip().lower())
        rep.error(
            where,
            f"format 非法：{fmt!r}，页码只认 {sorted(PAGE_NUMBER_FORMATS)}"
            + (f"，这里应写 {hint!r}" if hint else "")
            + "（脚注 note_num_fmt 的 upper_roman 等是另一套枚举）",
        )
    position = page_number.get("position")
    if position is not None and position not in PAGE_NUMBER_POSITIONS:
        rep.error(
            where,
            f"position 非法：{position!r}，允许 {sorted(PAGE_NUMBER_POSITIONS)}",
        )
    scope = page_number.get("scope")
    if scope is not None and scope not in PAGE_NUMBER_SCOPES:
        rep.error(
            where,
            f"scope 非法：{scope!r}，允许 {sorted(PAGE_NUMBER_SCOPES)}",
        )
def check_sources(spec: Dict[str, Any], rep: Report) -> Dict[str, Dict[str, Any]]:
    sources: Dict[str, Dict[str, Any]] = {}
    items = _as_list(spec.get("sources"))
    if not items:
        rep.error("sources", "至少要有一条来源；用户 prompt 也要登记为 kind=user_prompt")
    for idx, src in enumerate(items):
        src = _as_dict(src)
        sid = src.get("id")
        where = f"sources[{idx}]"
        if not isinstance(sid, str) or not sid:
            rep.error(where, "缺少 id")
            continue
        if sid in sources:
            rep.error(where, f"source id 重复：{sid}")
            continue
        sources[sid] = src
        kind = src.get("kind")
        if kind not in SOURCE_KINDS:
            rep.error(where, f"kind 非法：{kind!r}，允许 {sorted(SOURCE_KINDS)}")
        media = src.get("media_type")
        if media is not None and media not in SOURCE_MEDIA:
            rep.error(where, f"media_type 非法：{media!r}，允许 {sorted(SOURCE_MEDIA)}")
        if kind in {"template", "format_spec"}:
            if not src.get("path"):
                rep.error(where, f"{kind} 来源必须有绝对路径 path")
            elif not str(src["path"]).startswith("/"):
                rep.error(where, f"path 必须是绝对路径：{src['path']}")
        if kind == "user_prompt" and not src.get("text") and not src.get("path"):
            rep.error(where, "user_prompt 来源要保留 text")
    if not any(_as_dict(s).get("kind") in {"template", "format_spec", "general_default"}
               for s in items):
        rep.error("sources", "没有任何规范依据（template / format_spec / general_default）")
    return sources
def _binding_where(binding: Dict[str, Any], bid: str) -> str:
    owner_kind, owner_id = binding.get("_owner", ("binding", bid))
    if str(bid).endswith(FORMAT_TARGET_BINDING_SUFFIX):
        return f"{owner_kind}[{owner_id}].format.target"
    return f"{owner_kind}[{owner_id}].bindings[{bid}]"
def collect_bindings(
    spec: Dict[str, Any], sources: Dict[str, Dict[str, Any]], rep: Report
) -> Dict[str, Dict[str, Any]]:
    bindings: Dict[str, Dict[str, Any]] = {}
    def walk(owner_kind: str, owner_id: str, items: List[Any]) -> None:
        for idx, raw in enumerate(items):
            binding = _as_dict(raw)
            bid = binding.get("id")
            where = (
                f"{owner_kind}[{owner_id}].format.target"
                if isinstance(bid, str) and bid.endswith(FORMAT_TARGET_BINDING_SUFFIX)
                else f"{owner_kind}[{owner_id}].bindings[{idx}]"
            )
            if not isinstance(bid, str) or not bid:
                rep.error(where, "缺少 id")
                continue
            if bid in bindings:
                rep.error(where, f"binding id 重复：{bid}")
                continue
            purpose = binding.get("purpose")
            if purpose not in BINDING_PURPOSES:
                rep.error(where, f"purpose 非法：{purpose!r}，允许 {sorted(BINDING_PURPOSES)}")
            sid = binding.get("source_id")
            src = sources.get(sid) if isinstance(sid, str) else None
            if src is None:
                rep.error(where, f"source_id 不存在：{sid!r}")
            else:
                media = src.get("media_type")
                if media not in WORD_MEDIA:
                    rep.error(
                        where,
                        f"source {sid} 的 media_type={media!r} 不是 Word，"
                        "不能作格式采样、样式迁移或区域复制来源；这类依据只能写成 explicit 属性或 text_requirement",
                    )
            target = _as_dict(binding.get("target"))
            ttype = target.get("type")
            if ttype not in TARGET_TYPES:
                rep.error(where, f"target.type 非法：{ttype!r}，允许 {sorted(TARGET_TYPES)}")
            else:
                for key in TARGET_TYPES[ttype]:
                    if target.get(key) is None:
                        rep.error(where, f"target.type={ttype} 缺少 {key}")
                if ttype == "cell":
                    if target.get("row") is None or target.get("col") is None:
                        rep.error(where, "target.type=cell 缺少 row/col")
                if ttype == "paragraph" and "run_idx" in target:
                    if purpose != "format_sample" or not isinstance(target.get("run_idx"), int) or isinstance(
                        target.get("run_idx"), bool
                    ):
                        rep.error(
                            where,
                            "target.type=paragraph 的 run_idx 只用于 format_sample，必须是整数："
                            "取 template_brief.txt 该段 run 行里真实样例那一行的 run_idx",
                        )
            if purpose == "copy_region" and ttype not in COPY_TARGET_TYPES:
                rep.error(
                    where,
                    f"copy_region 必须指向连续区域（{sorted(COPY_TARGET_TYPES)}），当前 {ttype!r}",
                )
            binding["_owner"] = (owner_kind, owner_id)
            bindings[bid] = binding
    for comp in _as_list(spec.get("components")):
        comp = _as_dict(comp)
        walk("component", str(comp.get("id")), _as_list(comp.get("bindings")))
    for role in _as_list(spec.get("roles")):
        role = _as_dict(role)
        walk("role", str(role.get("id")), _as_list(role.get("bindings")))
    used = []
    for binding in bindings.values():
        sid = binding.get("source_id")
        src = sources.get(sid) if isinstance(sid, str) else None
        if src and src.get("media_type") in WORD_MEDIA and sid not in used:
            used.append(sid)
    if len(used) > 1:
        rep.error(
            "bindings",
            f"引用了多份 Word 来源：{used}。执行器一次只能读一份模板快照，"
            "来源之间 para_idx 不通用；请把采样和复制统一到同一份 Word 来源，"
            "另一份的要求改写成 explicit 属性或 text_requirement",
        )
    return bindings
def check_section_page_sampling(
    spec: Dict[str, Any],
    sources: Dict[str, Dict[str, Any]],
    bindings: Dict[str, Dict[str, Any]],
    rep: Report,
) -> None:
    has_word_source = any(
        (src := sources.get(str(binding.get("source_id") or "")))
        and src.get("media_type") in WORD_MEDIA
        for binding in bindings.values()
    )
    if not has_word_source:
        return
    for idx, raw in enumerate(_as_list(_as_dict(spec.get("document")).get("sections"))):
        section = _as_dict(raw)
        sid = section.get("id")
        if not isinstance(sid, str) or not sid:
            continue
        page = _as_dict(section.get("page"))
        if page.get("section_id"):
            continue
        rep.error(
            f"document.sections[{sid}].page",
            "spec 有 Word 模板来源，分节按模板节重建，所以每个 section 都必须写指向模板节的 "
            "page.section_id（见 template_brief.txt 的 sections）；漏写会在排版分节阶段报 unknown template_section_id ''",
        )
def _snapshot_style_names(content: Dict[str, Any]) -> Dict[str, str]:
    out: Dict[str, str] = {}
    styles = content.get("styles")
    if not isinstance(styles, dict):
        return out
    for key, style in styles.items():
        if key == "document_default" or not isinstance(style, dict):
            continue
        name = str(style.get("name") or key).strip()
        if name:
            out[name] = str(style.get("type") or "")
    return out
def check_style_name_targets(
    output_dir: str,
    sources: Dict[str, Dict[str, Any]],
    bindings: Dict[str, Dict[str, Any]],
    rep: Report,
) -> None:
    cache: Dict[str, Dict[str, Any]] = {}
    for bid, binding in bindings.items():
        target = _as_dict(binding.get("target"))
        if str(target.get("type") or "") != "style_name" or binding.get("purpose") != "table_style":
            continue
        style_name = str(target.get("style_name") or "").strip()
        where = _binding_where(binding, bid)
        source = sources.get(str(binding.get("source_id") or ""))
        if not style_name or source is None or source.get("media_type") not in WORD_MEDIA:
            continue
        content = _load_source_snapshot(output_dir, source, cache)
        if not content:
            rep.error(where, f"找不到来源 {source.get('id')!r} 的快照，无法校验 style_name={style_name!r}")
            continue
        names = _snapshot_style_names(content)
        if style_name not in names:
            rep.error(where, f"style_name={style_name!r} 不是来源 Word 里的样式名")
        elif names[style_name] not in ("", "table"):
            rep.error(where, f"style_name={style_name!r} 不是 table style（类型 {names[style_name]!r}）")
def check_roles(
    spec: Dict[str, Any], bindings: Dict[str, Dict[str, Any]], rep: Report
) -> Dict[str, Dict[str, Any]]:
    roles: Dict[str, Dict[str, Any]] = {}
    sample_anchors: Dict[str, str] = {}
    for idx, raw in enumerate(_as_list(spec.get("roles"))):
        role = _as_dict(raw)
        rid = role.get("id")
        where = f"roles[{idx}]"
        if not isinstance(rid, str) or not rid:
            rep.error(where, "缺少 id")
            continue
        if rid in roles:
            rep.error(where, f"role id 重复：{rid}")
            continue
        roles[rid] = role
        where = f"role[{rid}]"
        kind = role.get("kind")
        if kind not in ROLE_KINDS:
            rep.error(where, f"kind 非法：{kind!r}，允许 {sorted(ROLE_KINDS)}")
        role_layout = _as_dict(role.get("layout"))
        if role_layout:
            if "start_new_page" in role_layout and not isinstance(
                role_layout.get("start_new_page"), bool
            ):
                rep.error(where, "layout.start_new_page 必须是 bool")
            if role_layout.get("start_new_page") is True and kind != "paragraph":
                rep.error(where, "只有 paragraph role 可以声明 layout.start_new_page")
            if role_layout.get("section_id"):
                rep.warn(
                    where,
                    "role 的 layout.section_id 不用写：由引用它的 document.sections[].repeat_for_role_id 推出",
                )
        content = _as_dict(role.get("content"))
        extra_keys = sorted(set(content) - CONTENT_KEYS)
        if extra_keys:
            rep.error(
                where,
                f"content 只接受 {sorted(CONTENT_KEYS)}，多余的键：{extra_keys}。"
                "该写什么、缺失时怎么办、允许改到什么程度，全部写成 text_requirement 一段话",
            )
        if not isinstance(content.get("text_requirement", ""), str):
            rep.error(where, "content.text_requirement 必须是字符串，一段话写清文本要求")
        fmt = _as_dict(role.get("format"))
        strategy = fmt.get("strategy")
        binding_id = fmt.get("binding_id")
        props = _as_dict(fmt.get("properties"))
        if strategy not in FORMAT_STRATEGIES:
            rep.error(where, f"format.strategy 非法：{strategy!r}，允许 {sorted(FORMAT_STRATEGIES)}")
            continue
        own_binding_ids = {
            str(_as_dict(b).get("id"))
            for b in _as_list(role.get("bindings"))
            if _as_dict(b).get("id")
        }
        if strategy in STRATEGY_PURPOSE:
            want_purpose = STRATEGY_PURPOSE[strategy]
            if not binding_id:
                rep.error(where, f"strategy={strategy} 必须写 format.target 指定模板里的样本（见 paper-spec.md §format）")
            elif binding_id not in bindings:
                rep.error(where, f"format.binding_id 不存在：{binding_id}")
            else:
                binding = bindings[binding_id]
                if binding.get("purpose") != want_purpose:
                    rep.error(
                        where,
                        f"strategy={strategy} 要求 binding.purpose={want_purpose}，"
                        f"实际 {binding.get('purpose')!r}",
                    )
                if binding_id not in own_binding_ids:
                    rep.error(where, f"format.binding_id={binding_id} 不在本 role 的 bindings[] 中")
                target = _as_dict(binding.get("target"))
                target_type = target.get("type")
                if strategy == "sample" and target_type == "style_name":
                    rep.error(
                        where,
                        "strategy=sample 不能按 style_name 寻址，必须绑具体样本对象（paragraph / run / table / cell）；"
                        "说明文字点名了样式时，在 template_brief.txt 里找 pstyle / rstyle 是该样式的段或 run 绑定",
                    )
                elif strategy == "sample":
                    anchor = json.dumps(
                        {
                            "source_id": binding.get("source_id"),
                            **{k: v for k, v in target.items() if k != "note"},
                        },
                        ensure_ascii=False,
                        sort_keys=True,
                    )
                    if anchor in sample_anchors:
                        rep.error(
                            where,
                            f"格式样本冲突：该对象已被 role {sample_anchors[anchor]} 采样。"
                            "一个来源对象只能当一个 role 的样本；"
                            "共用同一个模板样式的 role 各绑模板里自己那一段，"
                            "本 role 在模板里没有自己的样本时改用 strategy=explicit",
                        )
                    else:
                        sample_anchors[anchor] = rid
                if strategy == "table_style" and target_type != "style_name":
                    rep.error(
                        where,
                        'strategy=table_style 必须使用 target.type="style_name" + style_name，'
                        "不需要 table_idx 锚点",
                    )
                if strategy == "table_style":
                    style_name = str(target.get("style_name") or "")
                    role_name = str(role.get("label") or rid)
                    if style_name and style_name != role_name:
                        rep.error(
                            where,
                            f"旧排版核心要求 table role 与来源 table style 同名："
                            f"role={role_name!r}, style_name={style_name!r}",
                        )
        elif strategy == "explicit":
            if binding_id:
                rep.error(where, "strategy=explicit 不写 format.target")
        elif strategy == "preserve":
            if binding_id:
                rep.error(where, "strategy=preserve 不写 format.target")
            if not _properties_empty(props):
                rep.error(where, "strategy=preserve 不得声明非空 properties")
        if strategy in {"sample", "table_style"} and not _is_blank(props.get("table_style")):
            rep.warn(
                where,
                f"strategy={strategy} 已决定整表格式，properties.table_style 不会生效；"
                "确认要用显式表样式时改成 strategy=explicit",
            )
        if strategy == "table_style" and kind != "table":
            rep.error(where, "strategy=table_style 只能用于 kind=table")
        if not _is_blank(props.get("table_style")) and kind != "table":
            rep.error(where, "properties.table_style 只能出现在 kind=table 的 role 上")
        para_props = _as_dict(props.get("paragraph_style"))
        if "page_break_before" in para_props:
            rep.error(
                where,
                "paragraph_style 不得包含 page_break_before；"
                "component 首段新页写 component.layout.start_new_page，"
                "该 role 每个实例新页写 role.layout.start_new_page",
            )
    return roles
def check_components(
    spec: Dict[str, Any],
    roles: Dict[str, Dict[str, Any]],
    bindings: Dict[str, Dict[str, Any]],
    section_ids: set,
    rep: Report,
) -> Dict[str, Dict[str, Any]]:
    components: Dict[str, Dict[str, Any]] = {}
    for idx, raw in enumerate(_as_list(spec.get("components"))):
        comp = _as_dict(raw)
        cid = comp.get("id")
        where = f"components[{idx}]"
        if not isinstance(cid, str) or not cid:
            rep.error(where, "缺少 id")
            continue
        if cid in components:
            rep.error(where, f"component id 重复：{cid}")
            continue
        components[cid] = comp
        where = f"component[{cid}]"
        if not isinstance(comp.get("order"), (int, float)):
            rep.error(where, "缺少数值型 order")
        if not isinstance(comp.get("required"), bool):
            rep.error(where, "required 必须是布尔值")
        comp_roles = _as_list(comp.get("roles"))
        for rid in comp_roles:
            if rid not in roles:
                rep.error(where, f"引用了不存在的 role：{rid!r}")
        is_copy_region = _as_dict(comp.get("render")).get("strategy") == "copy_region"
        if (
            comp.get("required") is True
            and not is_copy_region
            and not comp_roles
            and not _as_list(comp.get("values"))
        ):
            rep.error(where, "required component 既没有 roles 也没有 values，无法检查完整性")
        layout = _as_dict(comp.get("layout"))
        if layout.get("section_id"):
            rep.warn(where, "component 的 layout.section_id 不用写：component 归哪个 section 只看 document.sections[].components")
        render = _as_dict(comp.get("render"))
        strategy = render.get("strategy")
        if strategy not in RENDER_STRATEGIES:
            rep.error(where, f"render.strategy 非法：{strategy!r}，允许 {sorted(RENDER_STRATEGIES)}")
        own_copy = [
            _as_dict(b)
            for b in _as_list(comp.get("bindings"))
            if _as_dict(b).get("purpose") == "copy_region"
        ]
        if strategy == "copy_region":
            if comp_roles:
                rep.error(
                    where,
                    f"render.strategy=copy_region 不能再挂 roles（{comp_roles}）："
                    "复制已经带来格式，要逐字段组装就改成 strategy=compose",
                )
            if len(own_copy) != 1:
                rep.error(
                    where,
                    f"render.strategy=copy_region 必须恰好有 1 条 copy_region binding，当前 {len(own_copy)} 条",
                )
            section_action = render.get("section_action")
            if section_action is not None and section_action not in COPY_SECTION_ACTIONS:
                rep.error(
                    where,
                    f"render.section_action 非法：{section_action!r}，只能是 {sorted(COPY_SECTION_ACTIONS)}",
                )
        elif own_copy:
            rep.error(where, "非 copy_region 的 component 不应声明 copy_region binding")
        for vidx, raw_value in enumerate(_as_list(comp.get("values"))):
            value = _as_dict(raw_value)
            vwhere = f"{where}.values[{vidx}]"
            if not value.get("id"):
                rep.error(vwhere, "缺少 id")
            if "value_sources" in value and not _as_list(value.get("value_sources")):
                rep.error(vwhere, "value_sources 写了就不能为空；不写按默认顺序（paper 同名字段 → 学生稿 → 问用户）")
            for rep_item in _as_list(value.get("replacements")):
                rep_item = _as_dict(rep_item)
                bid = rep_item.get("binding_id")
                target = rep_item.get("target")
                if target is not None:
                    if target != "header_footer":
                        rep.error(vwhere, f"replacements.target 只能是 'header_footer'，当前 {target!r}")
                    if bid is not None:
                        rep.error(vwhere, "replacements 的 target 与 binding_id 二选一")
                    if not rep_item.get("placeholder"):
                        rep.error(vwhere, "replacements 缺少 placeholder")
                    continue
                if bid not in bindings:
                    rep.error(vwhere, f"replacements.binding_id 不存在：{bid!r}")
                elif bindings[bid].get("_owner") != ("component", cid):
                    rep.error(vwhere, f"replacements.binding_id={bid} 不属于本 component")
                if not rep_item.get("placeholder"):
                    rep.error(vwhere, "replacements 缺少 placeholder")
    for base_id, label in BASE_COMPONENTS:
        comp = components.get(base_id)
        if comp is None:
            rep.error(
                "components",
                f"缺少论文基础必备 component：{base_id}（{label}）。"
                "本次确实不需要时，仍要建立该 component 并写 required=false，"
                "在 content.text_requirement 里写明为什么不需要",
            )
        elif comp.get("required") is False and _is_blank(_as_dict(comp.get("content")).get("text_requirement")):
            rep.error(
                f"component[{base_id}]",
                "基础必备结构被标为 required=false，必须在 content.text_requirement 写明为什么不需要（引用原文）",
            )
    return components
def check_document(
    spec: Dict[str, Any],
    sources: Dict[str, Dict[str, Any]],
    rep: Report,
) -> set:
    document = _as_dict(spec.get("document"))
    section_ids: set = set()
    sampled_sections: Dict[Tuple[str, str], str] = {}
    for idx, raw in enumerate(_as_list(document.get("sections"))):
        section = _as_dict(raw)
        sid = section.get("id")
        where = f"document.sections[{idx}]"
        if not isinstance(sid, str) or not sid:
            rep.error(where, "缺少 id")
            continue
        if sid in section_ids:
            rep.error(where, f"section id 重复：{sid}")
            continue
        section_ids.add(sid)
        repeat_role_id = section.get("repeat_for_role_id")
        if repeat_role_id is not None and (
            not isinstance(repeat_role_id, str) or not repeat_role_id
        ):
            rep.error(
                f"document.sections[{sid}]",
                "repeat_for_role_id 必须是非空 role id",
            )
        start_type = section.get("start_type")
        if start_type is not None and start_type not in SECTION_START_TYPES:
            rep.error(
                f"document.sections[{sid}]",
                f"start_type 非法：{start_type!r}，允许 {sorted(SECTION_START_TYPES)}",
            )
        page = _as_dict(section.get("page"))
        if page.get("section_id"):
            source_key = ("", str(page.get("section_id") or ""))
            if source_key in sampled_sections:
                rep.error(
                    f"document.sections[{sid}].page",
                    f"来源模板节 {source_key[1]!r} 已被 "
                    f"section={sampled_sections[source_key]!r} 采样；"
                    "一个模板节只能对应一个 spec section",
                )
            else:
                sampled_sections[source_key] = str(sid)
        hf = _as_dict(section.get("header_footer"))
        if "base" in hf:
            if hf.get("base") not in HF_BASES:
                rep.error(
                    f"document.sections[{sid}].header_footer",
                    f"base 只能是 {sorted(HF_BASES)}，当前 {hf.get('base')!r}",
                )
            if "action" in hf:
                rep.error(
                    f"document.sections[{sid}].header_footer",
                    "base=template 时不写 action：写不写、清不清由模板推导决定，这里只写要覆盖的字段",
                )
            if not page.get("section_id"):
                rep.error(
                    f"document.sections[{sid}].header_footer",
                    "base=template 要求本节写 page.section_id 指定模板节",
                )
        elif hf and hf.get("action") not in HF_ACTIONS:
            rep.error(
                f"document.sections[{sid}]",
                f"header_footer.action 非法：{hf.get('action')!r}，允许 {sorted(HF_ACTIONS)}",
            )
        page_number = _as_dict(hf.get("page_number"))
        if page_number:
            if "continue_from_prev" in page_number:
                rep.error(
                    f"document.sections[{sid}].header_footer.page_number",
                    "paper_spec 使用 continue_from_previous；"
                    "continue_from_prev 是旧排版核心内部字段",
                )
            if (
                "continue_from_previous" in page_number
                and not isinstance(page_number.get("continue_from_previous"), bool)
            ):
                rep.error(
                    f"document.sections[{sid}].header_footer.page_number",
                    "continue_from_previous 必须是 bool",
                )
            _check_page_number_enums(rep, f"document.sections[{sid}].header_footer.page_number", page_number)
            if _as_list(hf.get("footers")):
                rep.error(
                    f"document.sections[{sid}].header_footer",
                    "page_number 与 footers 互斥：本节声明了页码，footers 不会被写入；"
                    "页脚只放页码就删掉 footers，页脚要写别的文字就去掉 page_number",
                )
    return section_ids
def check_document_refs(
    spec: Dict[str, Any],
    components: Dict[str, Dict[str, Any]],
    roles: Dict[str, Dict[str, Any]],
    rep: Report,
) -> None:
    document = _as_dict(spec.get("document"))
    repeated_sections: Dict[str, str] = {}
    for section in _as_list(document.get("sections")):
        section = _as_dict(section)
        sid = section.get("id")
        for cid in _as_list(section.get("components")):
            if cid not in components:
                rep.error(f"document.sections[{sid}]", f"引用了不存在的 component：{cid!r}")
        repeat_role_id = str(section.get("repeat_for_role_id") or "")
        if repeat_role_id:
            repeated_sections[str(sid)] = repeat_role_id
            role = roles.get(repeat_role_id)
            if role is None:
                rep.error(
                    f"document.sections[{sid}]",
                    f"repeat_for_role_id 引用了不存在的 role：{repeat_role_id!r}",
                )
            elif role.get("kind") != "paragraph":
                rep.error(
                    f"document.sections[{sid}]",
                    f"repeat_for_role_id={repeat_role_id!r} 必须引用 paragraph role",
                )
            else:
                role_layout = _as_dict(role.get("layout"))
                if role_layout.get("start_new_page") is not True:
                    rep.error(
                        f"document.sections[{sid}]",
                        f"repeat_for_role_id={repeat_role_id!r} 的 role "
                        "必须声明 layout.start_new_page=true",
                    )
                if role_layout.get("section_id") and role_layout.get("section_id") != sid:
                    rep.error(
                        f"document.sections[{sid}]",
                        f"repeat_for_role_id={repeat_role_id!r} 的 role.layout.section_id "
                        f"写成了 {role_layout.get('section_id')!r}；这个字段不用写，由本 section 推出",
                    )
        hf = _as_dict(section.get("header_footer"))
        if hf.get("different_first_page") is True:
            has_first = any(
                _as_dict(slot).get("type") == "first"
                for slot in _as_list(hf.get("headers")) + _as_list(hf.get("footers"))
            )
            if not has_first:
                rep.warn(
                    f"document.sections[{sid}].header_footer",
                    'different_first_page=true 但没写 type="first" 的页眉/页脚，'
                    "该节首页会是空白页眉页脚；确认是有意为之，否则改成 false",
                )
        for slot_kind in ("headers", "footers"):
            for slot_index, raw_slot in enumerate(_as_list(hf.get(slot_kind))):
                slot = _as_dict(raw_slot)
                swhere = f"document.sections[{sid}].header_footer.{slot_kind}[{slot_index}]"
                allowed_keys = HF_FOOTER_SLOT_KEYS if slot_kind == "footers" else HF_SLOT_KEYS
                for key in sorted(slot):
                    if key in allowed_keys:
                        continue
                    if slot_kind == "footers" and key in HF_SLOT_KEYS:
                        rep.error(
                            swhere,
                            f"页脚槽不支持 {key!r}：doc_insert_footer 只接受 "
                            f"{sorted(HF_FOOTER_SLOT_KEYS)}；页码用 page_number，"
                            "页脚文字用 text",
                        )
                        continue
                    if key in HF_SLOT_KEY_ALIASES:
                        right = HF_SLOT_KEY_ALIASES[key]
                        rep.error(
                            swhere,
                            f"{key!r} 是执行器内部字段名，写在这里会被静默丢弃；"
                            + (f"改用 {right!r}" if right else "样式由脚本从模板迁移，不要在 spec 里写"),
                        )
                    else:
                        rep.error(
                            swhere,
                            f"未知字段 {key!r}；允许 {sorted(allowed_keys)}",
                        )
                for key in sorted(_as_dict(slot.get("paragraph_format"))):
                    if key not in HF_PARAGRAPH_FORMAT_KEYS:
                        rep.error(
                            f"{swhere}.paragraph_format",
                            f"未知字段 {key!r}；允许 {sorted(HF_PARAGRAPH_FORMAT_KEYS)}",
                        )
                line_rule = _as_dict(slot.get("paragraph_format")).get("spacing_line_rule")
                if line_rule is not None and line_rule not in HF_LINE_RULES:
                    rep.error(
                        f"{swhere}.paragraph_format",
                        f"spacing_line_rule 非法：{line_rule!r}，允许 {sorted(HF_LINE_RULES)}",
                    )
                for part_index, raw_part in enumerate(_as_list(slot.get("parts"))):
                    part = _as_dict(raw_part)
                    pwhere = (
                        f"document.sections[{sid}].header_footer."
                        f"{slot_kind}[{slot_index}].parts[{part_index}]"
                    )
                    part_type = part.get("type")
                    if part_type not in HF_PART_TYPES:
                        rep.error(
                            pwhere,
                            f"type 非法：{part_type!r}，允许 {sorted(HF_PART_TYPES)}",
                        )
                        continue
                    if part_type == "styleref":
                        role_id = str(part.get("role_id") or "")
                        if not role_id:
                            rep.error(
                                pwhere,
                                "styleref 必须填写 role_id；"
                                "paper_spec 不直接填写执行器内部的 style/code/role",
                            )
                        elif role_id not in roles:
                            rep.error(pwhere, f"styleref.role_id 不存在：{role_id!r}")
                        elif roles[role_id].get("kind") != "paragraph":
                            rep.error(pwhere, "styleref.role_id 必须引用 paragraph role")
                        for internal_key in ("style", "code", "role"):
                            if internal_key in part:
                                rep.error(
                                    pwhere,
                                    f"styleref.{internal_key} 是旧执行器内部字段；"
                                    "paper_spec 只写 role_id",
                                )
                    elif part_type == "value":
                        ref = str(part.get("value_ref") or "")
                        if not ref:
                            rep.error(pwhere, "value part 缺少 value_ref")
                            continue
                        keys = ref.split(".")
                        if len(keys) != 3 or keys[0] != "component_values":
                            rep.error(
                                pwhere,
                                "value_ref 格式应为 component_values.<component>.<值 id>，"
                                f"当前 {ref!r}",
                            )
                        elif keys[1] not in components:
                            rep.error(
                                pwhere,
                                f"value_ref={ref!r} 引用的 component 不在 spec.components 中",
                            )
                        else:
                            declared = {
                                str(_as_dict(raw).get("id") or "")
                                for raw in _as_list(
                                    _as_dict(components[keys[1]]).get("values")
                                )
                            }
                            if keys[2] not in declared:
                                rep.error(
                                    pwhere,
                                    f"value_ref={ref!r} 的值没有在 component "
                                    f"{keys[1]!r} 的 values[] 中声明",
                                )
    for role_id, role in roles.items():
        section_id = str(_as_dict(role.get("layout")).get("section_id") or "")
        if not section_id:
            continue
        if section_id in repeated_sections and repeated_sections.get(section_id) != role_id:
            rep.error(
                f"role[{role_id}]",
                f"layout.section_id={section_id!r} 必须指向 "
                f"repeat_for_role_id={role_id!r} 的 document section",
            )
    toc = _as_dict(document.get("toc"))
    if not toc:
        rep.error("document.toc", "缺少 toc：目录是论文必备结构，至少写 action 与 title_role_id")
    else:
        action = toc.get("action")
        if action not in TOC_ACTIONS:
            rep.error("document.toc", f"action 非法：{action!r}，允许 {sorted(TOC_ACTIONS)}")
        title_role = toc.get("title_role_id")
        if title_role not in roles:
            rep.error(
                "document.toc",
                f"title_role_id 不存在：{title_role!r}；"
                "目录标题必须单独建一个 paragraph role，任务二要把学生稿的目录标题段标成它",
            )
        elif _as_dict(roles[title_role]).get("kind") != "paragraph":
            rep.error("document.toc", "title_role_id 必须引用 paragraph role")
        if action == "auto":
            max_level = toc.get("max_level")
            if isinstance(max_level, bool) or not isinstance(max_level, int) or not 1 <= max_level <= 9:
                rep.error(
                    "document.toc",
                    f"max_level 必须是 1-9 的整数（几级标题进目录），当前 {max_level!r}；"
                    "按模板说明和模板现有目录条目判断，见 paper-spec.md §toc",
                )
        if "level_roles" in toc:
            rep.warn("document.toc", "level_roles 不用写：目录收录哪些段由标题 role 的大纲级别决定")
def check_copy_slot_names(
    components: Dict[str, Dict[str, Any]],
    roles: Dict[str, Dict[str, Any]],
    rep: Report,
) -> None:
    slots = {
        str(comp.get("label") or cid).strip(): cid
        for cid, comp in components.items()
        if _as_dict(comp.get("render")).get("strategy") == "copy_region"
    }
    for rid, role in roles.items():
        name = str(role.get("label") or rid).strip()
        if name in slots:
            rep.error(
                f"role[{rid}]",
                f"名称 {name!r} 与 copy_region component {slots[name]!r} 相同，"
                "排版时会被当成复制区跳过样式；改用其他 label",
            )
def check_student_leak(node: Any, path: str, rep: Report) -> None:
    if isinstance(node, dict):
        for key, value in node.items():
            if key == "target":
                continue
            if key in STUDENT_LEAK_KEYS:
                rep.error(path or "spec", f"出现学生实例字段 {key!r}，spec 必须与具体学生稿无关")
            check_student_leak(value, f"{path}.{key}" if path else key, rep)
    elif isinstance(node, list):
        for idx, item in enumerate(node):
            check_student_leak(item, f"{path}[{idx}]", rep)
def check_coverage(
    components: Dict[str, Dict[str, Any]],
    roles: Dict[str, Dict[str, Any]],
    sources: Dict[str, Dict[str, Any]],
    rep: Report,
) -> None:
    has_word_template = any(
        src.get("kind") == "template" and src.get("media_type") in WORD_MEDIA
        for src in sources.values()
    )
    used_roles = set()
    for comp in components.values():
        used_roles.update(_as_list(comp.get("roles")))
    for rid, role in roles.items():
        if rid not in used_roles:
            rep.warn(f"role[{rid}]", "没有被任何 component 引用，任务三无法绑定它")
        content = _as_dict(role.get("content"))
        fmt = _as_dict(role.get("format"))
        props = _as_dict(fmt.get("properties"))
        has_content = not _is_blank(content.get("text_requirement"))
        strategy = fmt.get("strategy")
        has_format = strategy in STRATEGY_PURPOSE or (
            strategy == "explicit" and not _properties_empty(props)
        )
        if not has_content and not has_format and strategy != "preserve":
            rep.warn(
                f"role[{rid}]",
                "既没有内容要求也没有可执行格式；确认是真的没有依据，还是漏读了规范",
            )
    for cid, comp in components.items():
        render = _as_dict(comp.get("render"))
        copy_candidate = cid in {"cover", "declaration", "authorization"} or bool(
            _as_list(comp.get("values"))
        )
        if (
            has_word_template
            and copy_candidate
            and comp.get("required") is True
            and render.get("strategy") == "compose"
        ):
            rep.warn(
                f"component[{cid}]",
                "存在 Word 模板且该 component 属于固定结构候选，却选择了 compose。"
                "必须先确认模板没有完整连续区域可 copy；有则改用 copy_region",
            )
def print_summary(rep: Report, *, max_errors: int = 20, max_warnings: int = 10) -> None:
    if rep.errors:
        print("FAIL")
        for item in rep.errors[:max_errors]:
            print(f"- {item}")
        if len(rep.errors) > max_errors:
            print(f"... 另有 {len(rep.errors) - max_errors} 条 ERROR")
        return
    print("PASS")
    for item in rep.warnings[:max_warnings]:
        print(f"WARN: {item}")
    if len(rep.warnings) > max_warnings:
        print(f"... 另有 {len(rep.warnings) - max_warnings} 条 WARN")
def main() -> int:
    parser = argparse.ArgumentParser(description="校验 paper_spec.json（任务一退出门禁）")
    parser.add_argument("--output-dir", required=True, help="$paper_dir 绝对路径")
    parser.add_argument("--spec", default=None, help="默认 $paper_dir/paper_spec.json")
    args = parser.parse_args()
    spec_path = args.spec or os.path.join(args.output_dir, "paper_spec.json")
    rep = Report()
    rep.note(f"spec={spec_path}")
    if not os.path.isfile(spec_path):
        print(f"FAIL: 找不到 {spec_path}", file=sys.stderr)
        return 1
    try:
        with open(spec_path, "r", encoding="utf-8") as handle:
            spec = json.load(handle)
    except json.JSONDecodeError as exc:
        print(f"FAIL: paper_spec.json 不是合法 JSON：{exc}", file=sys.stderr)
        return 1
    if not isinstance(spec, dict):
        print("FAIL: paper_spec.json 顶层必须是对象", file=sys.stderr)
        return 1
    if spec.get("schema_version") != 1:
        rep.error("spec", f"schema_version 必须为 1，当前 {spec.get('schema_version')!r}")
    for key in ("paper", "sources", "document", "components", "roles"):
        if key not in spec:
            rep.error("spec", f"缺少顶层字段 {key}")
    paper = _as_dict(spec.get("paper"))
    if _is_blank(paper.get("paper_type")):
        rep.warn("paper", "paper_type 为空；本科/硕士等类型会影响必备结构")
    if _is_blank(paper.get("task_requirement")):
        rep.error("paper", "task_requirement 为空：必须写清本次是生成、修改、扩写还是仅排版")
    sources = check_sources(spec, rep)
    section_ids = check_document(spec, sources, rep)
    for problem in expand_format_targets(spec):
        rep.error("roles", problem)
    bindings = collect_bindings(spec, sources, rep)
    check_format_sample_run_colors(args.output_dir, sources, bindings, rep)
    check_paragraph_run_idx_with_char_roles(bindings, rep)
    check_section_page_sampling(spec, sources, bindings, rep)
    roles = check_roles(spec, bindings, rep)
    check_style_name_targets(args.output_dir, sources, bindings, rep)
    components = check_components(spec, roles, bindings, section_ids, rep)
    check_document_refs(spec, components, roles, rep)
    check_copy_slot_names(components, roles, rep)
    check_student_leak(spec.get("components"), "components", rep)
    check_student_leak(spec.get("roles"), "roles", rep)
    check_student_leak(spec.get("document"), "document", rep)
    check_coverage(components, roles, sources, rep)
    print_summary(rep)
    return 1 if rep.errors else 0
if __name__ == "__main__":
    sys.exit(main())
