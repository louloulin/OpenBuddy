#!/usr/bin/env python3
# Copyright (c) 2026, Tencent Inc.
"""脚注 / 尾注 role：snapshot 顶层 footnotes[] / endnotes[]，不进正文 blocks[]。

行为：stage1 写成 roles json 的 ``footnotes`` / ``endnotes`` 与 brief
``## footnotes``；run_roles 按 note_id 取样 substory range、注册
``脚注正文`` / ``尾注正文`` named style，再套到学生脚注。
编号样式（circled 等）是文档级 numFmt，不是段 role；SDK 暂无设置接口，只比对报告。
"""
from __future__ import annotations
import os
import re
import zipfile
from typing import Any, Callable
from paper_role_runs import (
    absolute_run_range,
    extract_runs_from_snapshot_block,
    is_skip_role,
    run_is_blank,
    run_role,
)
NOTE_KIND_FOOTNOTE = "footnote"
NOTE_KIND_ENDNOTE = "endnote"
NOTE_BODY_ROLES = {
    NOTE_KIND_FOOTNOTE: "脚注正文",
    NOTE_KIND_ENDNOTE: "尾注正文",
}
PROFILE_NOTE_KEYS = {
    NOTE_KIND_FOOTNOTE: "footnotes",
    NOTE_KIND_ENDNOTE: "endnotes",
}
SNAPSHOT_NOTE_KEYS = PROFILE_NOTE_KEYS
ApplyFn = Callable[..., Any]
NOTE_NUM_FMT_TO_OOXML = {
    "decimal": "decimal",
    "circled": "decimalEnclosedCircle",
    "paren": "decimalEnclosedParen",
    "chinese": "chineseCounting",
    "lower_roman": "lowerRoman",
    "upper_roman": "upperRoman",
    "lower_letter": "lowerLetter",
}
OOXML_TO_NOTE_NUM_FMT = {value: key for key, value in NOTE_NUM_FMT_TO_OOXML.items()}
_PR_TAG = {
    NOTE_KIND_FOOTNOTE: "w:footnotePr",
    NOTE_KIND_ENDNOTE: "w:endnotePr",
}
_WORD_DEFAULT_NOTE_NUM_FMT = {
    NOTE_KIND_FOOTNOTE: "decimal",
    NOTE_KIND_ENDNOTE: "lower_roman",
}
def snapshot_notes(content_doc: dict[str, Any] | None, kind: str) -> list[dict[str, Any]]:
    if not isinstance(content_doc, dict):
        return []
    key = SNAPSHOT_NOTE_KEYS.get(kind) or ""
    if not key:
        return []
    found: list[dict[str, Any]] = []
    for root in (content_doc, content_doc.get("content")):
        if not isinstance(root, dict):
            continue
        for item in root.get(key) or []:
            if isinstance(item, dict):
                found.append(item)
        if found:
            return found
    return []
def note_gcp_range(item: dict[str, Any]) -> dict[str, int] | None:
    rng = item.get("range")
    if not isinstance(rng, dict):
        begin, end = item.get("begin"), item.get("end")
    else:
        begin = rng.get("begin", rng.get("start"))
        end = rng.get("end")
    if isinstance(begin, int) and isinstance(end, int) and end > begin:
        return {"begin": begin, "end": end}
    return None
def note_visible_runs(item: dict[str, Any]) -> list[dict[str, Any]]:
    slots = item.get("runs") if isinstance(item.get("runs"), list) else []
    if any(isinstance(slot, dict) and slot.get("t") is not None for slot in slots):
        return extract_runs_from_snapshot_block(item)
    return [slot for slot in slots if isinstance(slot, dict)]
def note_body_sample_range(item: dict[str, Any]) -> dict[str, int] | None:
    para = note_gcp_range(item)
    if para is None:
        return None
    runs = note_visible_runs(item)
    nonempty = [
        run
        for run in runs
        if str(run.get("type") or "") == "text" and not run_is_blank(run)
    ]
    for run in nonempty or runs:
        abs_rng = absolute_run_range(para, run)
        if abs_rng is not None:
            return abs_rng
    return para
def note_body_apply_range(item: dict[str, Any]) -> dict[str, int] | None:
    para = note_gcp_range(item)
    if para is None:
        return None
    runs = note_visible_runs(item)
    nonempty = [
        run
        for run in runs
        if str(run.get("type") or "") == "text" and not run_is_blank(run)
    ]
    begins: list[int] = []
    ends: list[int] = []
    for run in nonempty:
        abs_rng = absolute_run_range(para, run)
        if abs_rng is None:
            continue
        begins.append(abs_rng["begin"])
        ends.append(abs_rng["end"])
    if not begins:
        return None
    return {"begin": min(begins), "end": max(ends)}
def build_profile_notes(content_doc: dict[str, Any], kind: str) -> list[dict[str, Any]]:
    out: list[dict[str, Any]] = []
    for index, item in enumerate(snapshot_notes(content_doc, kind)):
        note_id = str(item.get("id") or item.get("note_id") or "").strip()
        if not note_id:
            continue
        rng = note_gcp_range(item)
        note: dict[str, Any] = {
            "type": kind,
            "note_id": note_id,
            "index": item.get("index") if isinstance(item.get("index"), int) else index,
            "text": str(item.get("text") or ""),
            "role": "",
            "runs": extract_runs_from_snapshot_block(item),
        }
        if rng is not None:
            note["range"] = rng
        out.append(note)
    return out
def attach_profile_notes(profile: dict[str, Any], content_doc: dict[str, Any]) -> None:
    profile["footnotes"] = build_profile_notes(content_doc, NOTE_KIND_FOOTNOTE)
    profile["endnotes"] = build_profile_notes(content_doc, NOTE_KIND_ENDNOTE)
def profile_notes(profile: dict[str, Any] | None, kind: str) -> list[dict[str, Any]]:
    if not isinstance(profile, dict):
        return []
    key = PROFILE_NOTE_KEYS.get(kind) or ""
    return [item for item in (profile.get(key) or []) if isinstance(item, dict)]
def note_has_body_text(item: dict[str, Any]) -> bool:
    if str(item.get("text") or "").strip():
        return True
    return any(
        str(run.get("type") or "") == "text" and not run_is_blank(run)
        for run in note_visible_runs(item)
    )
def labeled_note_role(item: dict[str, Any]) -> str:
    role = str(item.get("role") or "").strip()
    return "" if is_skip_role(role) else role
def collect_note_roles(profile: dict[str, Any], kind: str) -> set[str]:
    return {labeled_note_role(item) for item in profile_notes(profile, kind) if labeled_note_role(item)}
def pick_note_samples(
    template_profile: dict[str, Any],
    student_profile: dict[str, Any],
    kind: str,
) -> tuple[list[dict[str, Any]], list[dict[str, Any]]]:
    student_roles = collect_note_roles(student_profile, kind)
    grouped: dict[str, list[dict[str, Any]]] = {}
    for item in profile_notes(template_profile, kind):
        role = labeled_note_role(item)
        if not role:
            continue
        grouped.setdefault(role, []).append(item)
    samples: list[dict[str, Any]] = []
    skipped: list[dict[str, Any]] = []
    for role, items in grouped.items():
        if role not in student_roles:
            skipped.append({"role": role, "reason": f"student did not label this {kind} role"})
            continue
        chosen = next((item for item in items if note_has_body_text(item)), None)
        if chosen is None:
            skipped.append({"role": role, "reason": f"template {kind} samples are separator/empty"})
            continue
        rng = note_body_sample_range(chosen)
        if rng is None:
            skipped.append({"role": role, "reason": f"template {kind} missing range"})
            continue
        samples.append(
            {
                "role": role,
                "style_type": "paragraph",
                "include_run_style": True,
                "source_note_id": chosen.get("note_id"),
                "source_note_kind": kind,
                "source_range": dict(rng),
                "text": str(chosen.get("text") or "")[:80],
                "used_by_student": True,
                "sample_blank": not str(chosen.get("text") or "").strip(),
            }
        )
    for role in sorted(student_roles):
        if role not in grouped:
            skipped.append({"role": role, "reason": f"no template {kind} sample"})
    samples.sort(key=lambda item: str(item.get("role") or ""))
    return samples, skipped
def live_notes_by_id(content_doc: dict[str, Any], kind: str) -> dict[str, dict[str, Any]]:
    out: dict[str, dict[str, Any]] = {}
    for item in snapshot_notes(content_doc, kind):
        note_id = str(item.get("id") or item.get("note_id") or "").strip()
        if note_id:
            out[note_id] = item
    return out
def group_note_applies(
    student_profile: dict[str, Any],
    live_content: dict[str, Any],
    role_map: dict[str, dict[str, str]],
    kind: str,
) -> tuple[dict[str, list[dict[str, Any]]], list[dict[str, Any]]]:
    live = live_notes_by_id(live_content, kind)
    grouped: dict[str, list[dict[str, Any]]] = {}
    skipped: list[dict[str, Any]] = []
    for item in profile_notes(student_profile, kind):
        note_id = str(item.get("note_id") or "").strip()
        role = labeled_note_role(item)
        label = f"{kind}:{note_id or '-'}"
        if not role:
            skipped.append({"block_id": label, "role": "", "reason": "empty note role"})
            continue
        if not note_has_body_text(item):
            skipped.append({"block_id": label, "role": role, "reason": "separator/empty note"})
            continue
        if role not in role_map:
            skipped.append({"block_id": label, "role": role, "reason": "role not in receipt"})
            continue
        live_item = live.get(note_id)
        rng = note_body_apply_range(live_item) if live_item is not None else None
        if rng is None:
            skipped.append({"block_id": label, "role": role, "reason": "live note missing"})
            continue
        grouped.setdefault(role, []).append(
            {
                "block_id": label,
                "student_role": role,
                "note_id": note_id,
                "kind": kind,
                "range": rng,
                "text": str(item.get("text") or "")[:80],
            }
        )
    return grouped, skipped
def apply_note_style_items(
    file_id: str,
    style_id: str,
    items: list[dict[str, Any]],
    apply_named_style: ApplyFn,
) -> dict[str, Any]:
    if not style_id:
        return {"ok": False, "count": 0, "mode": "skip", "errors": ["missing style_id"], "applied": []}
    ranges = [item["range"] for item in items if isinstance(item.get("range"), dict)]
    if not ranges:
        return {"ok": True, "count": 0, "mode": "skip_missing", "errors": [], "applied": []}
    try:
        result = apply_named_style(file_id, style_id, ranges=ranges)
        return {
            "ok": True,
            "count": len(ranges),
            "mode": "live_range",
            "result": result,
            "applied": items,
            "errors": [],
        }
    except Exception as exc:
        errors = [str(exc)]
        applied: list[dict[str, Any]] = []
        for item in items:
            try:
                apply_named_style(file_id, style_id, ranges=[item["range"]])
                applied.append(item)
            except Exception as item_exc:
                errors.append(f"{item.get('block_id')}: {item_exc}")
        return {
            "ok": len(applied) == len(items),
            "count": len(applied),
            "mode": "live_range_one_by_one",
            "errors": errors,
            "applied": applied,
        }
def normalize_note_num_fmt(raw: Any) -> str | None:
    text = str(raw or "").strip()
    if not text:
        return None
    if text in NOTE_NUM_FMT_TO_OOXML:
        return text
    return OOXML_TO_NOTE_NUM_FMT.get(text)
def role_spec_note_num_fmt(role_format: dict[str, Any] | None, kind: str) -> str | None:
    from paper_role_format import load_role_format_roles
    want_role = NOTE_BODY_ROLES.get(kind) or ""
    for spec in load_role_format_roles(role_format):
        if str(spec.get("role") or "").strip() == want_role:
            return normalize_note_num_fmt(spec.get("note_num_fmt"))
    return None
def read_docx_note_num_fmt(path: str, kind: str = NOTE_KIND_FOOTNOTE) -> str | None:
    if not path or not os.path.isfile(path):
        return None
    tag = _PR_TAG.get(kind) or ""
    try:
        with zipfile.ZipFile(path) as zfile:
            names = set(zfile.namelist())
            blobs: list[str] = []
            if "word/settings.xml" in names:
                blobs.append(zfile.read("word/settings.xml").decode("utf-8"))
            if "word/document.xml" in names:
                blobs.append(zfile.read("word/document.xml").decode("utf-8"))
    except (OSError, zipfile.BadZipFile, UnicodeDecodeError):
        return None
    pattern = re.compile(rf"<{tag}\b[^>]*>.*?<w:numFmt\b[^>]*w:val=\"([^\"]+)\"", re.S)
    for blob in blobs:
        match = pattern.search(blob)
        if match:
            return normalize_note_num_fmt(match.group(1))
    return None
def pending_note_num_fmt(
    *,
    saved_docx: str,
    template_docx: str = "",
    role_format: dict[str, Any] | None = None,
    spec_text_mode: bool = False,
) -> dict[str, dict[str, str]]:
    pending: dict[str, dict[str, str]] = {}
    for kind in (NOTE_KIND_FOOTNOTE, NOTE_KIND_ENDNOTE):
        want = role_spec_note_num_fmt(role_format, kind)
        if not want and not spec_text_mode:
            want = read_docx_note_num_fmt(template_docx, kind)
        if not want:
            continue
        current = read_docx_note_num_fmt(saved_docx, kind) or _WORD_DEFAULT_NOTE_NUM_FMT[kind]
        if current != want:
            pending[kind] = {"want": want, "current": current}
            print(f"[note-num] {kind} want={want} current={current}，SDK 暂不支持，未改", flush=True)
    return pending
