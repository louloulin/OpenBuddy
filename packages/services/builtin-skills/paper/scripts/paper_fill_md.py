#!/usr/bin/env python3
"""任务二 copy 区改字写回：导出只含复制区的改字工作面 → 校验 → 写回学生副本。

第一轮写回（``apply_restructure.py``）把模板区域整块复制进学生副本后，复制区里还是
模板占位文字和填写说明框。本脚本把复制区（``student_roles.copy_regions[].para_idx``）
单独导出成 ``student_fill.md``，模型只改字、删说明框，脚本校验后用最小改动写回。

工作面写法（标记行独占一行，模型不改标记行）::

    <!-- paper:fill-p para_idx=12 -->                段落：紧跟的下一行是正文，只能一行
    论文题目[^tb1]
    <!-- paper:fill-p para_idx=13 -->
    姓名⟦unknown⟧张三                                 ⟦…⟧：公式、图片、制表符等不可编辑的槽，原样保留，两侧可改
    <!-- paper:fill-p para_idx=14 readonly=line_break -->  只读段：不能改字，只能删 [^tbN]
    ……
    <!-- paper:fill-table para_idx=20 -->            表格：原生 markdown 表，第一行是表格第 1 行，
    | 姓名 | □□□[^tb2] |                              分隔行 | --- | 只是语法；只改格子里的字，不增删行列
    | --- | --- |
    | 学号 | 说明一↵说明二 |                           格内多段用 ↵ 分隔：段数不能改，某段字删空 = 删掉这段
    <!-- paper:fill-table para_idx=30 format=html -->  含合并单元格或行宽不一：<table> + colspan / rowspan，
    <table>                                           一个 <tr> 一行（短行少几个 <td>）；同样只改格子里的字，不动结构
    <tr><td>导师</td><td colspan="2" rowspan="2">题目<br>（说明）</td></tr>   <br> 是软回车：可删不可加
    <tr><td>学号</td></tr>
    </table>                                          两种表格内文字都按 HTML 转义 & < >
    <!-- paper:textboxes -->                         文末 sidecar：文本框 / 形状
    [^tb1]: 矩形 59（textbox）                        框头行，只读
    [^tb1.1]: 框内第 1 段文字                         框内段落，可改

``[^tbN]`` 是本工作面内的别名。真实 drawing_id（VML 的 id 形如 ``vml:组合 710``，带冒号和
空格，不适合直接写进标记）和框内段落的 paragraph_id 存在 ``fill_src.json``。删掉正文里的
``[^tbN]``、并同时删掉 sidecar 里它的框头行和全部段落行 = 删除这个文本框 / 形状。

写回顺序：写前核对 live 与导出时一致 → ``doc_delete_shapes`` 按 drawing_id 删框 → 重拉
live 核对旧字并定位全部改动 → 从后往前写。旧字非空用 ``doc_find_and_set`` 在精确区间内
替换 / 删除（引擎按公共前后缀做最小改动，前后没变的字保留原格式），旧字为空用
``doc_insert_text`` 在段首 / 锚点后插入。单元格按格内段落（快照 ``cells[].paragraphs``，需要
``include_cell_paragraphs``）逐段同样处理；删软回车用 ``doc_find_and_set`` action=delete 不传 text 删整段
区间，格内非末段被清空用 ``doc_delete_paragraph`` 删段。中途失败不回滚，按 live 重导工作面。

CLI::

  export --output-dir D [--student-content S]
  check  --output-dir D
  apply  --output-dir D --student-path P [--dry-run]
"""
from __future__ import annotations
import argparse
import os
import shutil
import sys
from typing import Any
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from doc_snapshot import fetch_content_by_file_id
from editor_open import (
    DocumentNotOpenError,
    mcp,
    pinned_file_id,
    pooled_file_id,
    require_document_in_pool,
    snapshot_file_id,
)
from paper_fill_apply import (
    execute_op,
    live_model_for,
    locate_edits,
    recolor_filled_text,
    verify_live_matches_src,
)
from paper_fill_check import Report, check_fill, run_check
from paper_fill_model import (
    APPLY_NAME,
    BASELINE_NAME,
    FILL_MD,
    ROLES_NAME,
    SCHEMA_VERSION,
    SNAPSHOT_NAME,
    SRC_NAME,
    DrawingBook,
    block_key,
    blocks_by_para_idx,
    build_fill_model,
    cell_paragraphs,
    copy_region_para_indices,
    load_json,
    paragraph_entry,
    snapshot_blocks,
    write_json,
)
from paper_fill_surface import parse_fill_md, render_fill_md
def write_fill_surface(output_dir: str, model: dict[str, Any], doc_version: Any) -> dict[str, Any]:
    md = render_fill_md(model)
    src = {"schema_version": SCHEMA_VERSION, "doc_version": doc_version, **model}
    with open(os.path.join(output_dir, FILL_MD), "w", encoding="utf-8") as handle:
        handle.write(md)
    shutil.copyfile(os.path.join(output_dir, FILL_MD), os.path.join(output_dir, BASELINE_NAME))
    write_json(os.path.join(output_dir, SRC_NAME), src)
    stale = os.path.join(output_dir, APPLY_NAME)
    if os.path.isfile(stale):
        os.remove(stale)
    return src
def export_fill(output_dir: str, snapshot_path: str = "") -> dict[str, Any] | None:
    roles_path = os.path.join(output_dir, ROLES_NAME)
    if not os.path.isfile(roles_path):
        raise RuntimeError(f"缺少 {roles_path}：先跑完第一轮写回")
    para_indices = copy_region_para_indices(load_json(roles_path))
    if not para_indices:
        print("student_roles.json 没有 copy_regions，不需要改字写回", flush=True)
        return None
    content = load_json(snapshot_path or os.path.join(output_dir, SNAPSHOT_NAME))
    model = build_fill_model(blocks_by_para_idx(content, para_indices))
    src = write_fill_surface(output_dir, model, content.get("version"))
    html_tables = [e["para_idx"] for e in model["blocks"] if e.get("tag") == "table" and e.get("format") == "html"]
    print(
        f"saved {os.path.join(output_dir, FILL_MD)} blocks={len(model['blocks'])} "
        f"drawings={len(model['drawings'])} html_tables={html_tables}",
        flush=True,
    )
    return src
def refresh_after_failure(output_dir: str, file_id: str, src: dict[str, Any]) -> str:
    try:
        content = fetch_content_by_file_id(file_id, include_properties=True, include_cell_paragraphs=True)
        by_key = {block_key(b): b for b in snapshot_blocks(content)}
        blocks = [by_key[block_key(e)] for e in src["blocks"] if block_key(e) in by_key]
        shutil.copyfile(os.path.join(output_dir, FILL_MD), os.path.join(output_dir, FILL_MD + ".authored"))
        write_fill_surface(output_dir, build_fill_model(blocks), content.get("version"))
        return ""
    except RuntimeError as exc:
        return str(exc)
def apply_fill(output_dir: str, student_path: str, *, dry_run: bool) -> int:
    rep, plan, src = run_check(output_dir)
    if rep.errors:
        print(f"{FILL_MD} 校验没过：先按上面的校验报告修 ERROR，本轮不动 Word", flush=True)
        return 1
    result: dict[str, Any] = {"ok": False, "plan": plan, "steps": []}
    if dry_run:
        result.update(ok=True, dry_run=True)
        write_json(os.path.join(output_dir, APPLY_NAME), result)
        print(f"[dry-run] 删除 {len(plan['delete'])} 个、改字 {len(plan['edits'])} 处，未修改 Word", flush=True)
        return 0
    try:
        file_id = pinned_file_id(
            student_path, snapshot_file_id(os.path.join(output_dir, SNAPSHOT_NAME))
        ) or pooled_file_id(student_path)
    except DocumentNotOpenError as exc:
        result["error"] = str(exc)
        write_json(os.path.join(output_dir, APPLY_NAME), result)
        print(f"apply 拒绝执行: {result['error']}", flush=True)
        return 1
    if not file_id:
        result["error"] = (
            "学生副本不在 editor_sdk pool：重新打开后 drawing_id / paragraph_id 会变，"
            "改字工作面作废。重新打开并重拉阅读面后再 export"
        )
        write_json(os.path.join(output_dir, APPLY_NAME), result)
        print(f"apply 拒绝执行: {result['error']}", flush=True)
        return 1
    try:
        require_document_in_pool(file_id)
        before = live_model_for(fetch_content_by_file_id(file_id, include_properties=True, include_cell_paragraphs=True), src)
        verify_live_matches_src(src, before)
    except (DocumentNotOpenError, RuntimeError) as exc:
        result["error"] = str(exc)
        write_json(os.path.join(output_dir, APPLY_NAME), result)
        print(f"apply 拒绝执行（未修改 Word）: {exc}", flush=True)
        return 1
    try:
        if plan["delete"]:
            deleted = mcp("doc_delete_shapes", {"file_id": file_id, "drawing_ids": plan["delete"]})
            result["steps"].append({"op": "delete_shapes", "drawing_ids": plan["delete"], "result": deleted})
        live = live_model_for(fetch_content_by_file_id(file_id, include_properties=True, include_cell_paragraphs=True), src)
        ops = locate_edits(file_id, plan, src, live)
        for op in sorted(ops, key=lambda item: int(item["pos"]), reverse=True):
            execute_op(file_id, op)
            recolor_filled_text(file_id, op)
            result["steps"].append({k: v for k, v in op.items() if k != "edit"} | {"target": op["edit"]["target"]})
        mcp("save_file", {"file_id": file_id, "file_path": student_path})
        result["saved"] = True
    except RuntimeError as exc:
        result["error"] = str(exc)
        refresh_error = refresh_after_failure(output_dir, file_id, src) if result["steps"] else ""
        result["refreshed"] = bool(result["steps"]) and not refresh_error
        if refresh_error:
            result["refresh_error"] = refresh_error
        write_json(os.path.join(output_dir, APPLY_NAME), result)
        if result["steps"]:
            print(
                f"[fail] 改字写回失败，学生副本已经改了一部分（{len(result['steps'])} 步）：{exc}\n"
                f"{FILL_MD} 已按 live 重新导出，你的编辑稿在 {FILL_MD}.authored；"
                "对照备份把没落地的改动重新做到新工作面上，再跑一次。",
                flush=True,
            )
        else:
            print(f"[fail] 改字写回失败，学生副本未修改：{exc}", flush=True)
        return 1
    result["ok"] = True
    write_json(os.path.join(output_dir, APPLY_NAME), result)
    print(
        f"fill apply ok：删除 {len(plan['delete'])} 个文本框 / 形状，改字 {len(ops)} 处，已保存 {student_path}",
        flush=True,
    )
    return 0
def main() -> int:
    parser = argparse.ArgumentParser(description="copy 区改字写回：export / check / apply")
    sub = parser.add_subparsers(dest="cmd", required=True)
    exp = sub.add_parser("export")
    exp.add_argument("--output-dir", required=True)
    exp.add_argument("--student-content", default="", help="默认 $output-dir/student_content_snapshot.json")
    chk = sub.add_parser("check")
    chk.add_argument("--output-dir", required=True)
    app = sub.add_parser("apply")
    app.add_argument("--output-dir", required=True)
    app.add_argument("--student-path", required=True, help="学生副本绝对路径")
    app.add_argument("--dry-run", action="store_true")
    args = parser.parse_args()
    output_dir = os.path.abspath(os.path.expanduser(args.output_dir))
    if args.cmd == "export":
        export_fill(output_dir, os.path.abspath(args.student_content) if args.student_content else "")
        return 0
    if args.cmd == "check":
        rep, _plan, _src = run_check(output_dir)
        return 1 if rep.errors else 0
    return apply_fill(output_dir, os.path.abspath(os.path.expanduser(args.student_path)), dry_run=args.dry_run)
if __name__ == "__main__":
    sys.exit(main())
