#!/usr/bin/env python3
"""流水线公共件（库，无 CLI）。

`scripts/` 下分两类文件：

- 新 skill 自己的入口和库：`prepare_sources` / `export_restructure` /
  `apply_restructure` / `run_roles` / `validate_*` / `reading_surface` /
  本文件；
- 排版执行库：`run_roles` 的依赖、`paper_restructure_md`、快照库
  `doc_snapshot`、MCP 通道 `editor_open` / `localapi_http`。执行器只管怎么动
  Word，产物形状由新 skill 这一侧决定。

这里放大家都要用的路径、子进程调用和 JSON 读写。
"""
from __future__ import annotations
import copy
import json
import os
import subprocess
import sys
from typing import Any, Dict, List, Optional, Tuple
SKILL_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SCRIPTS_DIR = os.path.join(SKILL_ROOT, "scripts")
def run_script(name: str, args: List[str], *, check: bool = True, echo: bool = True) -> int:
    path = os.path.join(SCRIPTS_DIR, name)
    if not os.path.isfile(path):
        raise FileNotFoundError(f"缺少脚本：{path}")
    cmd = [sys.executable, path] + args
    if echo:
        print("$ " + " ".join(f'"{p}"' if " " in p else p for p in cmd), flush=True)
    proc = subprocess.run(cmd, cwd=SCRIPTS_DIR)
    if check and proc.returncode != 0:
        raise SystemExit(proc.returncode)
    return proc.returncode
def load_json(path: str) -> Dict[str, Any]:
    with open(path, "r", encoding="utf-8") as fh:
        return json.load(fh)
def dump_json(path: str, data: Any) -> None:
    os.makedirs(os.path.dirname(os.path.abspath(path)) or ".", exist_ok=True)
    with open(path, "w", encoding="utf-8") as fh:
        json.dump(data, fh, ensure_ascii=False, indent=1)
        fh.write("\n")
def read_text(path: str) -> str:
    with open(path, "r", encoding="utf-8") as fh:
        return fh.read()
def write_text(path: str, text: str) -> None:
    os.makedirs(os.path.dirname(os.path.abspath(path)) or ".", exist_ok=True)
    with open(path, "w", encoding="utf-8") as fh:
        fh.write(text)
def as_dict(value: Any) -> Dict[str, Any]:
    return value if isinstance(value, dict) else {}
def as_list(value: Any) -> List[Any]:
    return value if isinstance(value, list) else []
def role_name(role: Dict[str, Any]) -> str:
    label = str(role.get("label") or "").strip()
    return label or str(role.get("id") or "").strip()
def component_slot(component: Dict[str, Any]) -> str:
    label = str(component.get("label") or "").strip()
    return label or str(component.get("id") or "").strip()
def find_spec(output_dir: str, explicit: Optional[str] = None) -> str:
    path = explicit or os.path.join(output_dir, "paper_spec.json")
    if not os.path.isfile(path):
        raise SystemExit(f"找不到 paper_spec.json：{path}（任务一必须先产出并通过校验）")
    return path
def word_source_snapshot(
    manifest: Dict[str, Any], source_id: str = ""
) -> Optional[Dict[str, Any]]:
    words = [
        s
        for s in (as_dict(x) for x in as_list(manifest.get("requirement_sources")))
        if s.get("media_type") in {"docx", "doc"} and s.get("snapshot")
    ]
    if source_id:
        for source in words:
            if str(source.get("id")) == source_id:
                return source
        raise SystemExit(
            f"paper_spec 引用的 Word 来源 {source_id!r} 在 input_manifest 里没有快照；"
            "请确认任务一的 prepare_sources.py 登记过这份来源。"
        )
    if len(words) > 1:
        raise SystemExit(
            f"input_manifest 里有 {len(words)} 份 Word 来源，无法判断该用哪份。"
            "请在 paper_spec 的 binding 上用 source_id 指明来源。"
        )
    return words[0] if words else None
WARN = "[warn] "
FORMAT_TARGET_PURPOSE = {"sample": "format_sample", "table_style": "table_style"}
FORMAT_TARGET_BINDING_SUFFIX = "#format"
WORD_MEDIA_TYPES = {"docx", "doc"}
def default_word_source_id(spec: Dict[str, Any]) -> str:
    sources = {
        str(item.get("id")): item
        for item in as_list(spec.get("sources"))
        if isinstance(item, dict) and item.get("media_type") in WORD_MEDIA_TYPES
    }
    if len(sources) == 1:
        return next(iter(sources))
    used = {
        str(as_dict(binding).get("source_id") or "")
        for owner in [*as_list(spec.get("components")), *as_list(spec.get("roles"))]
        for binding in as_list(as_dict(owner).get("bindings"))
        if str(as_dict(binding).get("source_id") or "") in sources
    }
    if len(used) == 1:
        return used.pop()
    templates = [sid for sid, src in sources.items() if src.get("kind") == "template"]
    return templates[0] if len(templates) == 1 else ""
def expand_format_targets(spec: Dict[str, Any]) -> List[str]:
    problems: List[str] = []
    default_source = default_word_source_id(spec)
    for role in as_list(spec.get("roles")):
        if not isinstance(role, dict) or not isinstance(role.get("format"), dict):
            continue
        fmt = role["format"]
        role_id = str(role.get("id") or "")
        binding_id = role_id + FORMAT_TARGET_BINDING_SUFFIX
        written_bindings = [b for b in as_list(role.get("bindings")) if as_dict(b).get("id") != binding_id]
        if written_bindings or fmt.get("binding_id") not in (None, "", binding_id):
            problems.append(f"role={role_id!r} 不支持 format.binding_id / bindings[]，样本直接写 format.target")
            continue
        if "target" not in fmt or fmt.get("binding_id") == binding_id:
            continue
        strategy = str(fmt.get("strategy") or "")
        purpose = FORMAT_TARGET_PURPOSE.get(strategy)
        if purpose is None:
            problems.append(f"role={role_id!r} strategy={strategy!r} 不取样，不写 format.target")
            continue
        source_id = str(fmt.get("source_id") or default_source)
        if not source_id:
            problems.append(
                f"role={role_id!r} 的 format.target 找不到取样的 Word 来源："
                "没有 Word 来源时只能 explicit；有多份 Word 来源时在 format 里写 source_id"
            )
            continue
        role.setdefault("bindings", []).append(
            {"id": binding_id, "source_id": source_id, "purpose": purpose, "target": fmt["target"]}
        )
        fmt["binding_id"] = binding_id
    return problems
class PaperContract:
    def __init__(self, spec: Dict[str, Any]) -> None:
        self.spec = spec
        expand_format_targets(spec)
        self.roles = {
            str(item.get("id")): item
            for item in as_list(spec.get("roles"))
            if isinstance(item, dict)
        }
        self.components = {
            str(item.get("id")): item
            for item in as_list(spec.get("components"))
            if isinstance(item, dict)
        }
        self.sections = {
            str(item.get("id")): item
            for item in as_list(as_dict(spec.get("document")).get("sections"))
            if isinstance(item, dict)
        }
        self.sources = {
            str(item.get("id")): item
            for item in as_list(spec.get("sources"))
            if isinstance(item, dict)
        }
        for section_id, section in self.sections.items():
            role = self.roles.get(str(section.get("repeat_for_role_id") or ""))
            if role is not None:
                role.setdefault("layout", {}).setdefault("section_id", section_id)
        self.bindings: Dict[str, Dict[str, Any]] = {}
        for owner in [*self.roles.values(), *self.components.values()]:
            for binding in as_list(owner.get("bindings")):
                if isinstance(binding, dict) and binding.get("id"):
                    self.bindings[str(binding["id"])] = binding
    def role_name_of(self, role_id: str) -> str:
        role = self.roles.get(role_id)
        return role_name(role) if role else ""
    def copy_slots(self) -> Dict[str, str]:
        return {
            comp_id: component_slot(comp)
            for comp_id, comp in self.components.items()
            if as_dict(comp.get("render")).get("strategy") == "copy_region"
        }
    def copy_section_action_of(self, slot: str) -> str:
        for comp in self.components.values():
            render = as_dict(comp.get("render"))
            if (
                render.get("strategy") == "copy_region"
                and component_slot(comp) == slot
            ):
                return str(render.get("section_action") or "preserve")
        return "preserve"
    def word_source_id(self) -> str:
        seen: List[str] = []
        for binding in self.bindings.values():
            source_id = str(binding.get("source_id") or "")
            source = self.sources.get(source_id)
            if (
                source
                and source.get("media_type") in {"docx", "doc"}
                and source_id not in seen
            ):
                seen.append(source_id)
        if len(seen) > 1:
            raise RuntimeError(
                f"paper_spec 的 binding 引用了多份 Word 来源：{seen}。"
                "排版执行器一次只能使用一份模板快照"
            )
        if seen:
            return seen[0]
        words = [
            source_id
            for source_id, source in self.sources.items()
            if source.get("media_type") in {"docx", "doc"}
        ]
        return words[0] if len(words) == 1 else ""
    def copy_source_path(self) -> str:
        source = self.sources.get(self.word_source_id())
        return str(as_dict(source).get("path") or "")
def _template_section_span(
    template_profile: Dict[str, Any], section_id: str
) -> Tuple[int, int] | None:
    if not section_id:
        return None
    for section in as_list(template_profile.get("sections")):
        section = as_dict(section)
        if str(section.get("section_id") or "") != section_id:
            continue
        span = as_dict(section.get("para_span"))
        start, end = span.get("start"), span.get("end")
        if isinstance(start, int) and isinstance(end, int):
            return start, end
        return None
    return None
def mark_template_profile(
    index: PaperContract, template_profile: Dict[str, Any]
) -> Tuple[Dict[str, Any], List[str]]:
    problems: List[str] = []
    by_para: Dict[int, Dict[str, Any]] = {}
    by_table: Dict[int, Dict[str, Any]] = {}
    for block in as_list(template_profile.get("blocks")):
        if not isinstance(block, dict):
            continue
        if isinstance(block.get("para_idx"), int):
            by_para[int(block["para_idx"])] = block
        if isinstance(block.get("table_idx"), int):
            by_table[int(block["table_idx"])] = block
    def mark_block(block: Dict[str, Any], name: str) -> None:
        current = str(block.get("role") or "")
        if current and current != name:
            problems.append(
                f"模板 para_idx={block.get('para_idx')} 已被 role={current!r} 占用，"
                f"又被 {name!r} 采样"
            )
            return
        block["role"] = name
    template_sections = {
        str(item.get("section_id")): item
        for item in as_list(template_profile.get("sections"))
        if isinstance(item, dict)
    }
    used_source_sections: Dict[str, str] = {}
    for section_id, section in index.sections.items():
        page = as_dict(section.get("page"))
        source_section_id = str(page.get("section_id") or "")
        if not source_section_id:
            continue
        source_section = template_sections.get(source_section_id)
        if source_section is None:
            problems.append(
                f"section={section_id!r} 采样的模板节 "
                f"{source_section_id!r} 不在模板里"
            )
            continue
        previous = used_source_sections.get(source_section_id)
        if previous and previous != section_id:
            problems.append(
                f"模板节 {source_section_id!r} 已被 section={previous!r} 采样，"
                f"又被 {section_id!r} 采样；一个模板节只能对应一个 spec section"
            )
            continue
        used_source_sections[source_section_id] = section_id
        source_section["section_role"] = section_id
    for role in index.roles.values():
        name = role_name(role)
        fmt = as_dict(role.get("format"))
        strategy = str(fmt.get("strategy") or "")
        if strategy not in {"sample", "table_style"}:
            continue
        binding = index.bindings.get(str(fmt.get("binding_id") or ""))
        if not binding:
            problems.append(f"role={name!r} strategy={strategy} 但 binding_id 找不到")
            continue
        target = as_dict(binding.get("target"))
        target_type = str(target.get("type") or "")
        if strategy == "table_style":
            style_name = str(target.get("style_name") or "")
            if target_type != "style_name" or not style_name:
                problems.append(
                    f"role={name!r} 的 table_style binding 必须是 "
                    "target.type='style_name' + style_name"
                )
            elif style_name != name:
                problems.append(
                    f"表 role={name!r} 迁移 table style 时必须与来源样式同名，"
                    f"当前 style_name={style_name!r}"
                )
            continue
        if target_type == "paragraph":
            block = by_para.get(int(target.get("para_idx", -1)))
            if block is None:
                problems.append(
                    f"role={name!r} 的样本 para_idx={target.get('para_idx')} 不在模板里"
                )
            else:
                mark_block(block, name)
                if "run_idx" in target:
                    run_idx = target.get("run_idx")
                    hits = [
                        run
                        for run in as_list(block.get("runs"))
                        if isinstance(run, dict) and run.get("run_idx") == run_idx
                    ]
                    if not hits or str(hits[0].get("type") or "") != "text" or not str(
                        hits[0].get("text") or ""
                    ).strip():
                        problems.append(
                            f"role={name!r} 的样本 para_idx={target.get('para_idx')} "
                            f"run_idx={run_idx!r} 不是该段里有字的文本 run（见 template_brief.txt 该段的 run 行）"
                        )
                    else:
                        block["sample_run_idx"] = run_idx
        elif target_type in {"table", "cell"}:
            block = by_table.get(int(target.get("table_idx", -1)))
            if block is None:
                problems.append(
                    f"role={name!r} 的样本 table_idx={target.get('table_idx')} 不在模板里"
                )
            elif target_type == "table":
                mark_block(block, name)
            else:
                row, col = target.get("row"), target.get("col")
                hits = [
                    cell
                    for cell in as_list(block.get("cells"))
                    if isinstance(cell, dict)
                    and cell.get("row") == row
                    and cell.get("col") == col
                ]
                if not hits:
                    problems.append(
                        f"role={name!r} 的样本单元格 r{row}c{col} 不在模板表里"
                    )
                else:
                    hits[0]["role"] = name
        elif target_type == "run":
            block = by_para.get(int(target.get("para_idx", -1)))
            runs = [
                run
                for run in as_list(as_dict(block).get("runs"))
                if isinstance(run, dict)
            ]
            hits = [
                run for run in runs if run.get("run_idx") == target.get("run_idx")
            ]
            if not hits:
                problems.append(
                    f"role={name!r} 的样本 run "
                    f"{target.get('para_idx')}:{target.get('run_idx')} 不在模板里"
                )
            else:
                hits[0]["role"] = name
        elif target_type == "image":
            problems.append(
                f"{WARN}role={name!r} 使用图片样本，旧排版核心不采样图片格式"
            )
        else:
            problems.append(
                f"role={name!r} 的 sample target.type={target_type!r} 不支持"
            )
    for component_id, slot in index.copy_slots().items():
        component = index.components[component_id]
        for binding in as_list(component.get("bindings")):
            binding = as_dict(binding)
            if binding.get("purpose") != "copy_region":
                continue
            target = as_dict(binding.get("target"))
            target_type = str(target.get("type") or "")
            if target_type in {"paragraph_range", "section"}:
                if target_type == "section":
                    span = _template_section_span(
                        template_profile, str(target.get("section_id") or "")
                    )
                    if span is None:
                        problems.append(
                            f"component={component_id!r} 的 copy "
                            f"section_id={target.get('section_id')!r} 不在模板里"
                        )
                        continue
                    start, end = span
                else:
                    start = int(target.get("start_para_idx", -1))
                    end = int(target.get("end_para_idx", -1))
                hit = 0
                for para_idx in range(start, end + 1):
                    block = by_para.get(para_idx)
                    if block is None:
                        continue
                    block["role"] = slot
                    for cell in as_list(block.get("cells")):
                        if isinstance(cell, dict):
                            cell["role"] = slot
                    hit += 1
                if not hit:
                    problems.append(
                        f"component={component_id!r} 的 copy 区间 "
                        f"{start}..{end} 在模板里没有命中"
                    )
            elif target_type == "table":
                block = by_table.get(int(target.get("table_idx", -1)))
                if block is None:
                    problems.append(
                        f"component={component_id!r} 的 copy 表不在模板里"
                    )
                else:
                    block["role"] = slot
            else:
                problems.append(
                    f"component={component_id!r} 的 copy "
                    f"target.type={target_type!r} 不支持"
                )
        for image in as_list(template_profile.get("images")):
            if not isinstance(image, dict):
                continue
            nearby = image.get("nearby_para_idx")
            if isinstance(nearby, int) and by_para.get(nearby, {}).get("role") == slot:
                image["role"] = slot
    return template_profile, problems
def _custom_runs(
    new_runs: List[Dict[str, Any]], old_runs: List[Dict[str, Any]]
) -> bool:
    if not new_runs:
        return False
    if any(item.get("run_idx") is None for item in new_runs):
        return True
    if len(new_runs) != len(old_runs):
        return True
    return any(
        str(new.get("text") or "") != str(old.get("text") or "")
        for new, old in zip(new_runs, old_runs)
    )
def unbound_paragraph_warnings(new_roles: Dict[str, Any], *, limit: int = 30) -> List[str]:
    in_copy: set = set()
    for region in as_list(new_roles.get("copy_regions")):
        if isinstance(region, dict):
            in_copy.update(i for i in as_list(region.get("para_idx")) if isinstance(i, int))
    found: List[Tuple[int, str]] = []
    for block in as_list(new_roles.get("blocks")):
        if not isinstance(block, dict) or block.get("type") != "paragraph":
            continue
        idx = block.get("para_idx")
        if not isinstance(idx, int) or idx in in_copy or str(block.get("role_id") or "").strip():
            continue
        if any(str(run.get("role_id") or "").strip() for run in as_list(block.get("runs")) if isinstance(run, dict)):
            continue
        text = str(block.get("text") or "")
        for token in ("[image]", "[math]"):
            text = text.replace(token, "")
        text = "".join(text.split())
        if text:
            found.append((idx, text[:12]))
    if not found:
        return []
    shown = "、".join(f"para_idx={i}「{t}」" for i, t in found[:limit])
    more = f" 等共 {len(found)} 个" if len(found) > limit else f"，共 {len(found)} 个"
    return [
        WARN
        + f"有可见文字的段落没有绑 role（复制区除外），排版时保持学生原格式：{shown}{more}。"
        "是填 student_roles.json 时漏绑就补 role_id 后重跑；spec 确实没有这类 role 就保持留空，并在交付说明里逐条登记。"
    ]
def character_role_hosts(index: PaperContract) -> Dict[str, str]:
    paragraph_samples: Dict[Tuple[str, int], str] = {}
    character_samples: Dict[str, Tuple[str, int]] = {}
    for role_id, role in index.roles.items():
        fmt = as_dict(role.get("format"))
        if fmt.get("strategy") != "sample":
            continue
        binding = as_dict(index.bindings.get(str(fmt.get("binding_id") or "")))
        target = as_dict(binding.get("target"))
        para_idx = target.get("para_idx")
        if not isinstance(para_idx, int):
            continue
        key = (str(binding.get("source_id") or ""), para_idx)
        if role.get("kind") == "paragraph" and target.get("type") == "paragraph":
            paragraph_samples[key] = role_id
        elif role.get("kind") == "character" and target.get("type") == "run":
            character_samples[role_id] = key
    return {
        role_id: paragraph_samples[key]
        for role_id, key in character_samples.items()
        if key in paragraph_samples
    }
def infer_paragraph_roles_from_runs(
    new_roles: Dict[str, Any], index: PaperContract, *, limit: int = 30
) -> List[str]:
    hosts = character_role_hosts(index)
    host_roles = set(hosts.values())
    inferred: List[Tuple[int, str]] = []
    unresolved: List[Tuple[int, str]] = []
    missing_runs: List[Tuple[int, str]] = []
    for block in as_list(new_roles.get("blocks")):
        if not isinstance(block, dict) or block.get("type", "paragraph") != "paragraph":
            continue
        idx = block.get("para_idx")
        run_roles = [
            str(run.get("role_id") or "").strip()
            for run in as_list(block.get("runs"))
            if isinstance(run, dict) and str(run.get("role_id") or "").strip()
        ]
        role_id = str(block.get("role_id") or "").strip()
        if role_id:
            if not run_roles and role_id in host_roles:
                missing_runs.append((idx, role_id))
            continue
        if not run_roles:
            continue
        candidates = {hosts.get(run_role, "") for run_role in run_roles}
        if len(candidates) == 1 and "" not in candidates:
            host = candidates.pop()
            block["role_id"] = host
            inferred.append((idx, host))
        else:
            unresolved.append((idx, "、".join(sorted(set(run_roles)))))
    problems: List[str] = []
    if inferred:
        shown = "、".join(f"para_idx={i}→{r}" for i, r in inferred[:limit])
        print(f"[roles] 按字符 role 补段落 role：{shown}（共 {len(inferred)} 个）", flush=True)
    if unresolved:
        shown = "、".join(f"para_idx={i}（{r}）" for i, r in unresolved[:limit])
        problems.append(
            WARN
            + f"段内绑了字符 role、段落 role 留空且推不出来，段落格式保持学生原样：{shown}，共 {len(unresolved)} 个。"
            "这些字符 role 在模板里没有共同的段落样本；在 student_roles.json 里给段落显式写 role_id"
        )
    if missing_runs:
        shown = "、".join(f"para_idx={i}（{r}）" for i, r in missing_runs[:limit])
        problems.append(
            WARN
            + f"段落 role 在模板里配有字符 role，但学生段没有绑任何 run：{shown}，共 {len(missing_runs)} 个。"
            "这类段落只拷段落格式、段内直排会被清掉；按 spec 把段内片段绑到对应字符 role"
        )
    return problems
def mark_student_profile(
    new_roles: Dict[str, Any],
    student_profile: Dict[str, Any],
    index: PaperContract,
) -> Tuple[Dict[str, Any], List[str]]:
    problems: List[str] = []
    def role_name_of(value: Any) -> str:
        role_id = str(value or "").strip()
        if not role_id:
            return ""
        name = index.role_name_of(role_id)
        if not name:
            problems.append(f"role_id={role_id!r} 不在 paper_spec.roles 里")
        return name
    by_para = {
        block.get("para_idx"): block
        for block in as_list(student_profile.get("blocks"))
        if isinstance(block, dict) and block.get("para_idx") is not None
    }
    for block in as_list(new_roles.get("blocks")):
        if not isinstance(block, dict):
            continue
        target = by_para.get(block.get("para_idx"))
        if target is None:
            problems.append(
                f"para_idx={block.get('para_idx')} 不在最新学生骨架里；坐标已过期"
            )
            continue
        target["role"] = role_name_of(block.get("role_id"))
        cells = {
            (cell.get("row"), cell.get("col")): cell
            for cell in as_list(target.get("cells"))
            if isinstance(cell, dict)
        }
        for cell in as_list(block.get("cells")):
            if not isinstance(cell, dict):
                continue
            hit = cells.get((cell.get("row"), cell.get("col")))
            if hit is None:
                problems.append(
                    f"para_idx={block.get('para_idx')} 没有单元格 "
                    f"r{cell.get('row')}c{cell.get('col')}"
                )
            else:
                hit["role"] = role_name_of(cell.get("role_id"))
        new_runs = [
            run for run in as_list(block.get("runs")) if isinstance(run, dict)
        ]
        old_runs = [
            run for run in as_list(target.get("runs")) if isinstance(run, dict)
        ]
        if _custom_runs(new_runs, old_runs):
            joined = "".join(str(run.get("text") or "") for run in new_runs)
            original = "".join(str(run.get("text") or "") for run in old_runs)
            if joined != original:
                problems.append(
                    f"para_idx={block.get('para_idx')} 自定义 run 拼接后与原文不一致"
                )
                continue
            target["runs"] = [
                {
                    "text": str(run.get("text") or ""),
                    "role": role_name_of(run.get("role_id")),
                }
                for run in new_runs
            ]
        else:
            runs = {run.get("run_idx"): run for run in old_runs}
            for run in new_runs:
                if run.get("run_idx") in runs:
                    runs[run.get("run_idx")]["role"] = role_name_of(
                        run.get("role_id")
                    )
    images = {
        image.get("block_id"): image
        for image in as_list(student_profile.get("images"))
        if isinstance(image, dict)
    }
    for image in as_list(new_roles.get("images")):
        if isinstance(image, dict) and image.get("object_id") in images:
            images[image["object_id"]]["role"] = role_name_of(
                image.get("role_id")
            )
    for key in ("footnotes", "endnotes"):
        notes = {
            note.get("note_id"): note
            for note in as_list(student_profile.get(key))
            if isinstance(note, dict)
        }
        for note in as_list(new_roles.get(key)):
            if isinstance(note, dict) and note.get("note_id") in notes:
                notes[note["note_id"]]["role"] = role_name_of(
                    note.get("role_id")
                )
    student_profile["copy_regions"] = as_list(new_roles.get("copy_regions"))
    return student_profile, problems
