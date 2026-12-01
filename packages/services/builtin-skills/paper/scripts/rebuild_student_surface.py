#!/usr/bin/env python3
"""任务二：按 live 学生副本重建任务三阅读面。

写回成功后 `apply_restructure.py` 会自动调一次；有 copy_region 时，改字写回
`apply_restructure.py --fill` 成功后再自动调一次，把磁盘上的 snapshot / brief / roles 与
live 文档对齐。绕过这两个入口改过 live 文档时要手动跑。

用法：
    python3 scripts/rebuild_student_surface.py \
      --output-dir "$paper_dir" \
      --student-copy "<学生副本绝对路径>"
"""
from __future__ import annotations
import argparse
import os
import sys
from typing import Any, Dict, List
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from doc_snapshot import get_document_content
from editor_open import pinned_file_id, resolve_file_id, snapshot_file_id
from paper_pipeline import as_dict, as_list, dump_json, load_json
from reading_surface import build_profile, build_student_roles, write_student_brief
def _merge_component_values(
    output_dir: str, preserved: Dict[str, Any]
) -> Dict[str, Any]:
    merged = {comp_id: dict(as_dict(values)) for comp_id, values in preserved.items()}
    path = os.path.join(output_dir, "component_values.json")
    if os.path.isfile(path):
        payload = as_dict(load_json(path))
        for comp_id, values in as_dict(payload.get("components")).items():
            item = dict(merged.get(comp_id) or {})
            item.update(as_dict(values))
            merged[comp_id] = item
    return {comp_id: values for comp_id, values in merged.items() if values}
def rebuild_student_surface(output_dir: str, student_copy: str) -> None:
    snapshot_path = os.path.join(output_dir, "student_content_snapshot.json")
    file_id = pinned_file_id(student_copy, snapshot_file_id(snapshot_path)) or resolve_file_id(
        student_copy, kind="student"
    )
    content = get_document_content(file_id, include_properties=True, include_cell_paragraphs=True)
    content.setdefault("file_id", file_id)
    dump_json(os.path.join(output_dir, "student_content_snapshot.json"), content)
    profile = build_profile(content, kind="student")
    stamped = os.path.join(output_dir, "student_roles.json")
    copy_regions: List[Dict[str, Any]] = []
    preserved_intents: List[Dict[str, Any]] = []
    preserved_component_values: Dict[str, Any] = {}
    if os.path.isfile(stamped):
        existing = load_json(stamped)
        copy_regions = as_list(existing.get("copy_regions"))
        preserved_intents = as_list(existing.get("page_start_intents"))
        preserved_component_values = as_dict(existing.get("component_values"))
    intents: List[Dict[str, Any]] = []
    layout_path = os.path.join(output_dir, "sections_layout.json")
    if os.path.isfile(layout_path):
        for order, item in enumerate(as_list(load_json(layout_path).get("page_start_intents"))):
            item = as_dict(item)
            intents.append(
                {
                    "intent_id": item.get("intent_id") or f"page-start-{order}",
                    "component_id": item.get("component_id", ""),
                    "role_id": item.get("role_id", ""),
                    "target_text": item.get("target_text", ""),
                }
            )
    elif preserved_intents:
        intents = preserved_intents
    write_student_brief(
        os.path.join(output_dir, "student_brief.txt"), content, profile, copy_regions=copy_regions
    )
    roles = build_student_roles(profile, copy_regions=copy_regions, page_start_intents=intents)
    component_values = _merge_component_values(output_dir, preserved_component_values)
    if component_values:
        roles["component_values"] = component_values
    dump_json(stamped, roles)
    for stale in ("template_roles.json", "template_content_snapshot.json", "sections_layout.json"):
        path = os.path.join(output_dir, stale)
        if os.path.isfile(path):
            os.remove(path)
    print(
        f"[done] student_brief.txt / student_roles.json 已按最新文档重建"
        f"（{len(profile.get('blocks') or [])} 块，copy 区域 {len(copy_regions)} 处，"
        f"新页意图 {len(intents)} 条，实例值 {len(component_values)} 个 component）",
        flush=True,
    )
def main() -> int:
    parser = argparse.ArgumentParser(description="按 live 学生副本重建任务三阅读面")
    parser.add_argument("--output-dir", required=True)
    parser.add_argument("--student-copy", required=True, help="学生副本绝对路径")
    args = parser.parse_args()
    output_dir = os.path.abspath(os.path.expanduser(args.output_dir))
    student_copy = os.path.abspath(os.path.expanduser(args.student_copy))
    rebuild_student_surface(output_dir, student_copy)
    return 0
if __name__ == "__main__":
    sys.exit(main())
