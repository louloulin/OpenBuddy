#!/usr/bin/env python3
# Copyright (c) 2026, Tencent Inc.
"""任务三返工：把学生副本回到排版前，保留已填的 role / layout 绑定，之后可重新跑 run_roles.py。

用法（先改好 student_roles.json / student_layout.json 再跑）::

    python3 "$skill_root/scripts/reset_typeset.py" --output-dir "$paper_dir" --student-copy "$student_copy"

做的事：
1. 取 ``$paper_dir/.work/student_copy.pre_stage5.docx``（run_roles.py 动手前留的排版前副本）覆盖学生副本并重新打开；
2. 重拉阅读面（student_content_snapshot.json / student_brief.txt / student_roles.json 骨架）；
3. 把改好的 role 绑定按 ``para_idx`` + 文字搬回新骨架（文字对不上的段会列出来，需要重填）；
4. 删掉 ``.work/stage5_done``，run_roles.py 才允许重新执行。

没有排版前副本（还没跑过 run_roles.py）时什么都不做。
"""
from __future__ import annotations
import argparse
import copy
import os
import shutil
import sys
from typing import Any, Dict, List
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from editor_open import close_path_if_open, open_file_doc
from paper_pipeline import as_dict, as_list, dump_json, load_json
from rebuild_student_surface import rebuild_student_surface
from run_roles import stage5_backup_path, stage5_done_path
def carry_over_bindings(old: Dict[str, Any], new: Dict[str, Any]) -> List[str]:
    mismatched: List[str] = []
    old_blocks = {(b.get("type"), b.get("para_idx")): b for b in as_list(old.get("blocks")) if isinstance(b, dict)}
    for block in as_list(new.get("blocks")):
        if not isinstance(block, dict):
            continue
        source = old_blocks.get((block.get("type"), block.get("para_idx")))
        has_binding = bool(
            source
            and (
                source.get("role_id")
                or any(r.get("role_id") for r in as_list(source.get("runs")) if isinstance(r, dict))
                or any(c.get("role_id") for c in as_list(source.get("cells")) if isinstance(c, dict))
            )
        )
        if not source:
            continue
        if (source.get("text") or "") != (block.get("text") or ""):
            if has_binding:
                mismatched.append(f"para_idx={block.get('para_idx')}「{str(block.get('text') or '')[:12]}」")
            continue
        if source.get("role_id"):
            block["role_id"] = source["role_id"]
        if any(r.get("role_id") for r in as_list(source.get("runs")) if isinstance(r, dict)):
            block["runs"] = copy.deepcopy(source["runs"])
        old_cells = {(c.get("row"), c.get("col")): c for c in as_list(source.get("cells")) if isinstance(c, dict)}
        for cell in as_list(block.get("cells")):
            match = old_cells.get((cell.get("row"), cell.get("col")))
            if isinstance(cell, dict) and match and match.get("role_id"):
                cell["role_id"] = match["role_id"]
    old_images = {i.get("nearby_para_idx"): i for i in as_list(old.get("images")) if isinstance(i, dict)}
    for image in as_list(new.get("images")):
        match = old_images.get(image.get("nearby_para_idx")) if isinstance(image, dict) else None
        if match and match.get("role_id"):
            image["role_id"] = match["role_id"]
    for key in ("footnotes", "endnotes"):
        pending: Dict[str, List[Dict[str, Any]]] = {}
        for note in as_list(old.get(key)):
            if isinstance(note, dict) and (note.get("text") or "").strip():
                pending.setdefault(note["text"], []).append(note)
        for note in as_list(new.get(key)):
            if not isinstance(note, dict) or not (note.get("text") or "").strip():
                continue
            candidates = pending.get(note["text"])
            if candidates:
                match = candidates.pop(0)
                if match.get("role_id"):
                    note["role_id"] = match["role_id"]
    return mismatched
def main() -> int:
    parser = argparse.ArgumentParser(description="学生副本回到排版前，保留 role / layout 绑定")
    parser.add_argument("--output-dir", required=True)
    parser.add_argument("--student-copy", required=True, help="学生副本绝对路径")
    args = parser.parse_args()
    output_dir = os.path.abspath(os.path.expanduser(args.output_dir))
    student_copy = os.path.abspath(os.path.expanduser(args.student_copy))
    backup = stage5_backup_path(output_dir)
    if not backup.is_file():
        print("[reset] 没有排版前副本（还没跑过 run_roles.py），无需重置", flush=True)
        return 0
    roles_path = os.path.join(output_dir, "student_roles.json")
    old_roles = load_json(roles_path) if os.path.isfile(roles_path) else {}
    close_path_if_open(student_copy)
    shutil.copy2(str(backup), student_copy)
    print(f"[reset] 已用排版前副本覆盖 {student_copy}", flush=True)
    open_file_doc(student_copy)
    rebuild_student_surface(output_dir, student_copy)
    new_roles = load_json(roles_path)
    mismatched = carry_over_bindings(old_roles, new_roles)
    dump_json(roles_path, new_roles)
    bound = sum(1 for b in as_list(new_roles.get("blocks")) if as_dict(b).get("role_id"))
    print(f"[reset] 已搬回 role 绑定：{bound} 个段落", flush=True)
    if mismatched:
        print(
            f"[reset] 以下 {len(mismatched)} 段的文字和排版前对不上，绑定没搬，请在 student_roles.json 里重填："
            + "、".join(mismatched[:30]),
            flush=True,
        )
    done = stage5_done_path(output_dir)
    if done.is_file():
        done.unlink()
    return 0
if __name__ == "__main__":
    sys.exit(main())
