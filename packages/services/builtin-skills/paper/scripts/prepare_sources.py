#!/usr/bin/env python3
"""任务一：登记用户材料并生成规范侧阅读面。

做两件事：
    1. 写 `input_manifest.json`，把这次的模板、格式规范和学生稿分别登记清楚；
    2. 对 Word 规范来源拉全文快照和批注，写 `template_brief.txt`（文本框、批注都挂在锚点段落下）。

学生稿在本任务只登记路径，不打开、不拉取，也不产出任何学生侧文件——任务一的
结论必须只依赖规范来源，学生稿长什么样不能影响 spec。

用法：
    python3 scripts/prepare_sources.py \
      --output-dir "$paper_dir" \
      --workspace "$workspace" \
      --request-id "<uuid>" \
      --template <绝对路径>[:kind=template|format_spec][:id=<source_id>] \
      [--student <学生稿绝对路径>] \
      [--user-prompt "<用户原话>"]

`--template` 可以给多次，多个 Word 来源都会写进同一份 `template_brief.txt`。
所有 Word 来源的段落、单元格、脚注/尾注和页眉页脚可见文本均完整写出。
PDF / TXT 来源只登记进 manifest，由模型直接阅读。
"""
from __future__ import annotations
import argparse
import os
import sys
from typing import Any, Dict, List
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from doc_snapshot import get_document_content
from editor_open import mcp, resolve_file_id
from paper_pipeline import dump_json, read_text
from reading_surface import build_profile, write_template_brief
MEDIA_BY_EXT = {".docx": "docx", ".doc": "doc", ".pdf": "pdf", ".txt": "txt", ".md": "txt"}
WORD_MEDIA = {"docx", "doc"}
def parse_source(raw: str, index: int) -> Dict[str, Any]:
    parts = raw.split(":")
    path = parts[0]
    kind = ""
    source_id = ""
    for extra in parts[1:]:
        if extra.startswith("kind="):
            kind = extra[len("kind="):]
        elif extra.startswith("id="):
            source_id = extra[len("id="):]
        else:
            path = f"{path}:{extra}"
    path = os.path.abspath(os.path.expanduser(path))
    if not os.path.isfile(path):
        raise SystemExit(f"来源文件不存在：{path}")
    media = MEDIA_BY_EXT.get(os.path.splitext(path)[1].lower(), "txt")
    if not kind:
        kind = "template" if media in WORD_MEDIA else "format_spec"
    if not source_id:
        source_id = f"src-{index}-{os.path.splitext(os.path.basename(path))[0][:24]}"
    return {"id": source_id, "kind": kind, "media_type": media, "path": path}
def fetch_comments(file_id: str) -> List[Dict[str, Any]]:
    try:
        payload = mcp("doc_get_comments", {"file_id": file_id})
    except Exception as exc:
        print(f"[warn] 取批注失败，按无批注继续：{exc}", file=sys.stderr, flush=True)
        return []
    comments = payload.get("comments") if isinstance(payload, dict) else None
    if not isinstance(comments, list):
        return []
    return [c for c in comments if isinstance(c, dict)]
def main() -> int:
    parser = argparse.ArgumentParser(description="任务一：登记材料并生成规范阅读面")
    parser.add_argument("--output-dir", required=True, help="$paper_dir 绝对路径")
    parser.add_argument("--workspace", default="", help="会话注入的 workspace 绝对路径")
    parser.add_argument("--request-id", default="", help="本次请求 id，后两个任务沿用")
    parser.add_argument("--template", action="append", default=[], help="规范来源，可重复")
    parser.add_argument("--student", default="", help="学生稿绝对路径；只登记不打开")
    parser.add_argument("--user-prompt", default="", help="用户原话")
    parser.add_argument("--user-prompt-file", default="", help="用户原话文件，与上面二选一")
    args = parser.parse_args()
    output_dir = os.path.abspath(os.path.expanduser(args.output_dir))
    os.makedirs(output_dir, exist_ok=True)
    sources = [parse_source(raw, i) for i, raw in enumerate(args.template)]
    if not sources:
        raise SystemExit("至少要给一个 --template 来源；完全没有规范来源时改用通用兜底预设")
    student_path = ""
    if args.student:
        student_path = os.path.abspath(os.path.expanduser(args.student))
        if not os.path.isfile(student_path):
            raise SystemExit(f"学生稿不存在：{student_path}")
    user_prompt = args.user_prompt
    if args.user_prompt_file:
        user_prompt = read_text(os.path.abspath(os.path.expanduser(args.user_prompt_file)))
    dump_json(
        os.path.join(output_dir, "input_manifest.json"),
        {
            "schema_version": 1,
            "request_id": args.request_id,
            "workspace": os.path.abspath(os.path.expanduser(args.workspace)) if args.workspace else "",
            "paper_dir": output_dir,
            "user_prompt": user_prompt,
            "requirement_sources": sources,
            "has_student": bool(student_path),
            "student": {"path": student_path} if student_path else None,
        },
    )
    print(f"[manifest] 登记 {len(sources)} 个规范来源" + ("，学生稿已登记未打开" if student_path else ""), flush=True)
    entries: List[Dict[str, Any]] = []
    for source in sources:
        if source["media_type"] not in WORD_MEDIA:
            print(f"[skip] {source['id']} 是 {source['media_type']}，由模型直接阅读原文", flush=True)
            continue
        file_id = resolve_file_id(source["path"], kind="template")
        content = get_document_content(file_id, include_properties=True)
        content.setdefault("file_id", file_id)
        snapshot = os.path.join(output_dir, f"source_{source['id']}_content_snapshot.json")
        dump_json(snapshot, content)
        profile = build_profile(content, kind="template")
        comments = fetch_comments(file_id)
        entries.append(
            {
                "source": source,
                "content": content,
                "profile": profile,
                "comments": comments,
            }
        )
        source["snapshot"] = snapshot
        print(
            f"[snapshot] {source['id']}：sections={len(profile.get('sections') or [])} "
            f"blocks={len(profile.get('blocks') or [])} comments={len(comments)}",
            flush=True,
        )
    brief_path = os.path.join(output_dir, "template_brief.txt")
    if entries:
        write_template_brief(brief_path, entries)
        print(f"[brief] {brief_path}", flush=True)
    else:
        open(brief_path, "w", encoding="utf-8").write("# 没有 Word 规范来源\n")
    manifest_path = os.path.join(output_dir, "input_manifest.json")
    from paper_pipeline import load_json
    manifest = load_json(manifest_path)
    manifest["requirement_sources"] = sources
    dump_json(manifest_path, manifest)
    print("[done] 任务一阅读面就绪：template_brief.txt", flush=True)
    return 0
if __name__ == "__main__":
    sys.exit(main())
