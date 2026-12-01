#!/usr/bin/env python3
"""任务二第一步：创建学生副本并导出 Markdown 工作面。

做四件事：
    1. 把原始学生稿复制到 `$paper_dir`，后续只改这一份副本；
    2. 打开副本并拉全文快照；
    3. 导出带锚点的 `student_restructure.md`；
    4. 留一份 `student_restructure.md.export.bak` 作为写回前校验的基线。

导出文本由 `paper_restructure_md.py` 生成，它直接写工作面写法（`paper:` 前缀标记、
带序号的公式 token），中间没有翻译层。

本步不产出 `student_brief.txt`：任务二不读学生 brief，它由写回结束后重建。

用法：
    python3 scripts/export_restructure.py \
      --output-dir "$paper_dir" \
      [--student-source "<原始学生稿绝对路径>"] \
      [--student-copy "<副本绝对路径>"]
"""
from __future__ import annotations
import argparse
import os
import shutil
import sys
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from paper_pipeline import load_json, read_text, run_script, write_text
MD_NAME = "student_restructure.md"
BASELINE_NAME = MD_NAME + ".export.bak"
def main() -> int:
    parser = argparse.ArgumentParser(description="任务二：建副本并导出 Markdown 工作面")
    parser.add_argument("--output-dir", required=True, help="$paper_dir 绝对路径")
    parser.add_argument("--student-source", default="", help="原始学生稿；默认取 input_manifest")
    parser.add_argument("--student-copy", default="", help="副本路径；默认 $paper_dir/<名>_排版后.docx")
    parser.add_argument("--force-copy", action="store_true", help="副本已存在时也重新覆盖")
    args = parser.parse_args()
    output_dir = os.path.abspath(os.path.expanduser(args.output_dir))
    os.makedirs(output_dir, exist_ok=True)
    source = args.student_source
    if not source:
        student = load_json(os.path.join(output_dir, "input_manifest.json")).get("student") or {}
        source = str(student.get("path") or "")
    if not source:
        raise SystemExit("没有学生稿路径：给 --student-source，或让 input_manifest.student.path 有值")
    source = os.path.abspath(os.path.expanduser(source))
    if not os.path.isfile(source):
        raise SystemExit(f"学生稿不存在：{source}")
    student_copy = args.student_copy
    if student_copy:
        student_copy = os.path.abspath(os.path.expanduser(student_copy))
    else:
        stem = os.path.splitext(os.path.basename(source))[0]
        student_copy = os.path.join(output_dir, f"{stem}_排版后.docx")
    if student_copy == source:
        raise SystemExit("副本路径不能和原始学生稿相同；原稿全程只读")
    from editor_open import close_path_if_open, resolve_file_id
    if args.force_copy:
        close_path_if_open(student_copy)
    if args.force_copy or not os.path.isfile(student_copy):
        shutil.copy2(source, student_copy)
        print(f"[copy] {source} -> {student_copy}", flush=True)
        done_marker = os.path.join(output_dir, ".work", "stage5_done")
        if os.path.isfile(done_marker):
            os.remove(done_marker)
    else:
        print(f"[copy] 复用已存在的副本 {student_copy}", flush=True)
    from doc_snapshot import get_document_content
    from paper_pipeline import dump_json
    file_id = resolve_file_id(student_copy, kind="student")
    content = get_document_content(file_id, include_properties=True, include_cell_paragraphs=True)
    content.setdefault("file_id", file_id)
    snapshot = os.path.join(output_dir, "student_content_snapshot.json")
    dump_json(snapshot, content)
    print(f"[snapshot] {snapshot}", flush=True)
    run_script(
        "paper_restructure_md.py",
        ["export", "--student-content", snapshot, "--output-dir", output_dir],
    )
    md_path = os.path.join(output_dir, MD_NAME)
    new_md = read_text(md_path)
    write_text(os.path.join(output_dir, BASELINE_NAME), new_md)
    anchors = sum(1 for line in new_md.splitlines() if line.startswith("<!-- paper:p "))
    print(f"[done] {md_path}（{anchors} 个已有块）", flush=True)
    print(f"[done] 校验基线 {os.path.join(output_dir, BASELINE_NAME)}", flush=True)
    return 0
if __name__ == "__main__":
    sys.exit(main())
