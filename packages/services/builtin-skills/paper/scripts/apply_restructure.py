#!/usr/bin/env python3
"""任务二第二步：把 Markdown 工作面写回学生副本，并重建任务三的阅读面。

顺序：
    1. 先跑 `validate_restructure_md.py`；有 ERROR 直接停，不动 Word；
    2. 留一份模型编辑稿副本；工作面不做任何翻译，执行器读的就是 `paper:` 写法，
       copy 占位的 component 由执行器自己按 paper_spec 解析成来源 slot；
    3. 有 copy 时，按 spec 的 copy binding 铺好执行器要的模板输入；
    4. 调 `paper_restructure_md.py apply` 一次性写回；
    5. 重新拉取学生副本，按新契约生成 `student_brief.txt` 和 `student_roles.json`；
    6. 有复制区时导出改字工作面 `student_fill.md`（`paper_fill_md.py export`）。

写回是一串有副作用的 MCP 调用，所以第 1 步是硬门禁。

`--fill`：改字写回。模型改完 `student_fill.md` 后跑，内含校验（有 ERROR 不动 Word）→
删说明框 / 改字 → `save_file` → 重拉阅读面。

用法：
    python3 scripts/apply_restructure.py \
      --output-dir "$paper_dir" \
      --student-copy "<学生副本绝对路径>" \
      [--fill] [--skip-validate] [--dry-run]
"""
from __future__ import annotations
import argparse
import os
import subprocess
import sys
from typing import List
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from paper_pipeline import (
    PaperContract,
    SCRIPTS_DIR,
    dump_json,
    find_spec,
    load_json,
    mark_template_profile,
    read_text,
    run_script,
    word_source_snapshot,
    write_text,
)
from paper_fill_md import FILL_MD, export_fill
from reading_surface import build_profile
from rebuild_student_surface import rebuild_student_surface
MD_NAME = "student_restructure.md"
AUTHORED = MD_NAME + ".authored"
EXECUTOR_BACKUP = MD_NAME + ".authored.bak"
def run_validator(output_dir: str) -> None:
    cmd = [sys.executable, os.path.join(SCRIPTS_DIR, "validate_restructure_md.py"), "--output-dir", output_dir]
    print("$ " + " ".join(cmd), flush=True)
    if subprocess.run(cmd).returncode != 0:
        raise SystemExit("工作面校验没过：先按 restructure_check.txt 修 ERROR，本轮不动 Word")
def stage_template_inputs(output_dir: str, index: PaperContract) -> List[str]:
    manifest = load_json(os.path.join(output_dir, "input_manifest.json"))
    source = word_source_snapshot(manifest, index.word_source_id())
    if not source:
        return ["md 里有 copy 占位，但 input_manifest 里没有带快照的 Word 来源"]
    content = load_json(source["snapshot"])
    profile = build_profile(content, kind="template")
    profile, problems = mark_template_profile(index, profile)
    dump_json(os.path.join(output_dir, "template_roles.json"), profile)
    dump_json(os.path.join(output_dir, "template_content_snapshot.json"), content)
    return problems
def main() -> int:
    parser = argparse.ArgumentParser(description="任务二：写回学生副本并重建阅读面")
    parser.add_argument("--output-dir", required=True)
    parser.add_argument("--student-copy", required=True, help="学生副本绝对路径")
    parser.add_argument("--spec", default="", help="paper_spec.json 路径")
    parser.add_argument("--fill", action="store_true", help="改字写回：校验并写回 student_fill.md")
    parser.add_argument("--skip-validate", action="store_true", help="调试用，跳过工作面校验")
    parser.add_argument("--dry-run", action="store_true", help="只做对齐检查，不动 Word")
    args = parser.parse_args()
    output_dir = os.path.abspath(os.path.expanduser(args.output_dir))
    student_copy = os.path.abspath(os.path.expanduser(args.student_copy))
    if args.fill:
        return apply_fill_round(output_dir, student_copy, dry_run=args.dry_run)
    index = PaperContract(load_json(find_spec(output_dir, args.spec or None)))
    if not args.skip_validate:
        run_validator(output_dir)
    md_path = os.path.join(output_dir, MD_NAME)
    authored_md = read_text(md_path)
    has_copy = "<!-- paper:copy " in authored_md
    if has_copy:
        for problem in stage_template_inputs(output_dir, index):
            print(f"[copy-source] {problem}", flush=True)
    write_text(os.path.join(output_dir, AUTHORED), authored_md)
    apply_args = ["apply", "--output-dir", output_dir, "--student-path", student_copy]
    if has_copy:
        copy_source = index.copy_source_path()
        if not copy_source:
            raise SystemExit("md 里有 copy 占位，但 paper_spec 的 copy binding 没给出来源文件路径")
        apply_args += ["--template-path", copy_source]
    if args.dry_run:
        apply_args.append("--dry-run")
    code = run_script("paper_restructure_md.py", apply_args, check=False)
    executor_refreshed = read_text(md_path) != authored_md
    stale = os.path.join(output_dir, EXECUTOR_BACKUP)
    if os.path.isfile(stale):
        os.remove(stale)
    if code != 0:
        if executor_refreshed:
            print(
                "[fail] 写回失败，学生副本可能已经改了一半。"
                f"工作面 {MD_NAME} 已按当前 live 文档重新导出，你的编辑稿备份在 {AUTHORED}。"
                "恢复办法：对照备份，把还没落地的改动重新做到新工作面上，再跑一次校验和写回。"
                "不要把备份整份覆盖回工作面，也不要拿旧锚点重试——旧 para_idx 已经失效。"
                "失败前已经贴进文档的复制区执行器已经登记好了，重导后的工作面里看不出"
                "它们是复制来的，别再写 copy 占位，否则会复制第二遍。",
                flush=True,
            )
        else:
            print(
                f"[fail] 本轮没有写回，学生副本未被修改；工作面 {MD_NAME} 保持你的编辑稿，"
                f"副本仍在 {AUTHORED}。先按执行器上面那条报错处理：需要重新导出工作面时，"
                "按提示重新 export 再把编辑做回去，不要拿旧锚点直接重试。",
                flush=True,
            )
        return code
    if args.dry_run:
        print("[dry-run] 未修改 Word", flush=True)
        return 0
    rebuild_student_surface(output_dir, student_copy)
    if not has_copy:
        return 0
    try:
        exported = export_fill(output_dir)
    except RuntimeError as exc:
        print(f"[fail] 第一轮写回已成功，但改字工作面导出失败：{exc}", flush=True)
        return 1
    if exported:
        print(
            f"[next] 复制区改字工作面已导出：{os.path.join(output_dir, FILL_MD)}。"
            "按 copy-content.md 改字、删说明框，改完跑本脚本加 --fill。",
            flush=True,
        )
    return 0
def apply_fill_round(output_dir: str, student_copy: str, *, dry_run: bool) -> int:
    fill_args = ["apply", "--output-dir", output_dir, "--student-path", student_copy]
    if dry_run:
        fill_args.append("--dry-run")
    code = run_script("paper_fill_md.py", fill_args, check=False)
    if code != 0 or dry_run:
        return code
    rebuild_student_surface(output_dir, student_copy)
    return 0
if __name__ == "__main__":
    sys.exit(main())
