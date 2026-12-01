#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""已有 Page 编辑专用检查：基线范围、Database SDK 与增量图片。"""

from __future__ import annotations

import argparse
import difflib
import json
import re
import sys
from html.parser import HTMLParser
from pathlib import Path
from typing import Any
from urllib.parse import urlparse

_LIB_DIR = Path(__file__).resolve().parents[1]
if str(_LIB_DIR) not in sys.path:
    sys.path.insert(0, str(_LIB_DIR))

from _common import safe_print  # noqa: E402
from lint_database_sdk_usage import lint_database_sdk_usage  # noqa: E402

_DATA_IMAGE_RE = re.compile(r"^data:image/[a-z0-9.+-]+;base64,", re.I)
_CSS_IMAGE_PROPERTY_RE = re.compile(
    r"\b(?:background(?:-image)?|list-style-image|content)\s*:",
    re.I,
)
_CSS_URL_RE = re.compile(r"url\(\s*(['\"]?)(.*?)\1\s*\)", re.I | re.S)
_JS_IMAGE_REF_RE = re.compile(
    r"(?:\.(?:src|poster|backgroundImage)\s*=|"
    r"\.setAttribute\(\s*['\"](?:src|srcset|poster)['\"]\s*,)\s*"
    r"(['\"`])((?:(?!\1).)*)\1",
    re.I | re.S,
)
_MERGE_MARKER_RE = re.compile(r"^(?:<{7}|={7}|>{7})(?:\s|$)", re.M)
_JS_BUILTIN_CALLS = {
    "Array", "Boolean", "Date", "Error", "FormData", "Map", "Number", "Object",
    "Promise", "Set", "String", "URL", "URLSearchParams", "alert", "atob", "btoa",
    "clearInterval", "clearTimeout", "confirm", "decodeURI", "decodeURIComponent",
    "encodeURI", "encodeURIComponent", "fetch", "isFinite", "isNaN", "parseFloat",
    "parseInt", "prompt", "queueMicrotask", "requestAnimationFrame",
    "setInterval", "setTimeout", "structuredClone",
}
_JS_CONTROL_WORDS = {"catch", "for", "function", "if", "switch", "while", "with"}
_DATABASE_SDK_RE = re.compile(
    r"(?:__SMART_PAGE__\.database|\bdb\.(?:query|addRecord|updateRecord|"
    r"deleteRecord|getRecord|getSchema|aggregate)\s*\()"
)
_DATABASE_WRITE_METHODS = ("addRecord", "updateRecord", "deleteRecord")
_SCRIPT_BLOCK_RE = re.compile(r"<script\b[^>]*>(.*?)</script\s*>", re.I | re.S)
_INLINE_HANDLER_RE = re.compile(
    r"\bon[a-z]+\s*=\s*(['\"])(.*?)\1",
    re.I | re.S,
)


class _ImageReferenceParser(HTMLParser):
    def __init__(self) -> None:
        super().__init__(convert_charrefs=True)
        self.references: set[str] = set()

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        attr_map = {str(k).lower(): str(v or "").strip() for k, v in attrs}
        tag = tag.lower()
        if tag in ("img", "source"):
            self._add(attr_map.get("src", ""))
            self._add_srcset(attr_map.get("srcset", ""))
        elif tag == "video":
            self._add(attr_map.get("poster", ""))

    def _add(self, value: str) -> None:
        if value:
            self.references.add(value)

    def _add_srcset(self, value: str) -> None:
        data_image = re.match(r"^(data:image/[a-z0-9.+-]+;base64,[^\s]+)", value, re.I)
        if data_image:
            self._add(data_image.group(1))
            return
        for item in value.split(","):
            candidate = item.strip().split(None, 1)[0] if item.strip() else ""
            self._add(candidate)


def _read_json_file(path: str) -> dict[str, Any]:
    data = json.loads(Path(path).read_text(encoding="utf-8"))
    if not isinstance(data, dict):
        raise ValueError("schema 必须是 JSON object")
    return data


def _css_image_references(content: str) -> set[str]:
    refs: set[str] = set()
    for property_match in _CSS_IMAGE_PROPERTY_RE.finditer(content):
        index = property_match.end()
        depth = 0
        quote = ""
        escaped = False
        while index < len(content):
            char = content[index]
            if quote:
                if escaped:
                    escaped = False
                elif char == "\\":
                    escaped = True
                elif char == quote:
                    quote = ""
            elif char in ("'", '"'):
                quote = char
            elif char == "(":
                depth += 1
            elif char == ")" and depth:
                depth -= 1
            elif depth == 0 and char in (";", "}"):
                break
            index += 1
        value = content[property_match.end():index]
        refs.update(match.group(2).strip() for match in _CSS_URL_RE.finditer(value))
    return refs


def _extract_image_references(content: str, artifact_path: str = "index.html") -> set[str]:
    suffix = Path(artifact_path).suffix.lower()
    refs: set[str] = set()
    if suffix in (".html", ".htm"):
        parser = _ImageReferenceParser()
        parser.feed(content)
        refs.update(parser.references)
    if suffix in (".html", ".htm", ".css", ".js", ".mjs", ".cjs"):
        refs.update(_css_image_references(content))
    if suffix in (".html", ".htm", ".js", ".mjs", ".cjs"):
        for match in _JS_IMAGE_REF_RE.finditer(content):
            value = match.group(2).strip()
            css_url = _CSS_URL_RE.fullmatch(value)
            refs.add(css_url.group(2).strip() if css_url else value)
    return {ref for ref in refs if ref}


def _normalize_trusted_image_urls(values: list[str] | tuple[str, ...] | set[str] | None) -> set[str]:
    trusted: set[str] = set()
    for raw in values or ():
        value = str(raw or "").strip()
        parsed = urlparse(value)
        if (
            parsed.scheme in ("http", "https")
            and bool(parsed.netloc)
            and parsed.username is None
            and parsed.password is None
        ):
            trusted.add(value)
    return trusted


def _is_external_image(ref: str, trusted_image_urls: set[str]) -> bool:
    value = ref.strip()
    if value.startswith("//"):
        value = "https:" + value
    parsed = urlparse(value)
    return (
        parsed.scheme in ("http", "https")
        and bool(parsed.netloc)
        and value not in trusted_image_urls
    )


def _is_local_absolute_reference(ref: str) -> bool:
    value = ref.strip()
    return (
        value.startswith(("file://", "/Users/", "/home/", "/var/", "/tmp/"))
        or bool(re.match(r"^[A-Za-z]:[\\/]", value))
    )


def _changed_line_counts(baseline: str, final: str) -> tuple[int, int]:
    added = deleted = 0
    for line in difflib.unified_diff(baseline.splitlines(), final.splitlines(), lineterm=""):
        if line.startswith(("+++", "---", "@@")):
            continue
        if line.startswith("+"):
            added += 1
        elif line.startswith("-"):
            deleted += 1
    return added, deleted


def _bare_call_names(source: str) -> set[str]:
    return {
        match.group(1)
        for match in re.finditer(r"(?<![\w$.])([A-Za-z_$][\w$]*)\s*\(", source)
        if match.group(1) not in _JS_CONTROL_WORDS
    }


def _javascript_source(content: str, artifact_path: str) -> str:
    suffix = Path(artifact_path).suffix.lower()
    if suffix in (".js", ".mjs", ".cjs"):
        return content
    if suffix not in (".html", ".htm"):
        return ""
    parts = [match.group(1) for match in _SCRIPT_BLOCK_RE.finditer(content)]
    parts.extend(match.group(2) for match in _INLINE_HANDLER_RE.finditer(content))
    return "\n".join(parts)


def _is_locally_declared(name: str, source: str) -> bool:
    escaped = re.escape(name)
    return bool(
        re.search(rf"\bfunction\s+{escaped}\s*\(", source)
        or re.search(rf"\bclass\s+{escaped}\b", source)
        or re.search(rf"\b(?:var|let|const)\s+{escaped}\s*=", source)
        or re.search(rf"\bimport\s+(?:[^;\n]*\b{escaped}\b)", source)
    )


def _undefined_helper_warnings(baseline: str, final: str) -> list[str]:
    """提示本轮新增的裸函数调用；仅告警，避免把合法宿主全局误判为硬错误。"""
    warnings: list[str] = []
    introduced = _bare_call_names(final) - _bare_call_names(baseline)
    for name in sorted(introduced):
        if name in _JS_BUILTIN_CALLS or _is_locally_declared(name, final):
            continue
        warnings.append(
            f"HEDIT101 {name}: 本轮新增了裸函数调用，但当前产物中未找到本地定义或 import"
        )
    return warnings


def _database_error_handling_warnings(baseline: str, final: str) -> list[str]:
    """提示本轮新增但没有可见失败分支的写调用；允许上层统一处理，故不硬阻断。"""
    warnings: list[str] = []
    for method in _DATABASE_WRITE_METHODS:
        call_re = re.compile(rf"\.{method}\s*\(", re.S)
        if len(call_re.findall(final)) <= len(call_re.findall(baseline)):
            continue
        has_promise_catch = bool(
            re.search(rf"\.{method}\s*\([^;]*?\)\s*\.catch\s*\(", final, re.S)
        )
        has_try_catch = bool(
            re.search(
                rf"\btry\s*\{{(?:(?!\}}\s*catch\b).)*\.{method}\s*\("
                rf"(?:(?!\}}\s*catch\b).)*\}}\s*catch\s*(?:\([^)]*\))?\s*\{{",
                final,
                re.S,
            )
        )
        if not has_promise_catch and not has_try_catch:
            warnings.append(
                f"HEDIT104 {method}: 本轮新增的 Database 写调用未发现 .catch 或 try/catch；"
                "请确认失败由调用方统一处理"
            )
    return warnings


def lint_hosted_edit(
    baseline: str,
    final: str,
    *,
    artifact_path: str = "index.html",
    schema: dict[str, Any] | None = None,
    strict_database: bool = False,
    trusted_image_urls: list[str] | tuple[str, ...] | set[str] | None = None,
    check_database: bool = True,
) -> dict[str, Any]:
    errors: list[str] = []
    warnings: list[str] = []
    added, deleted = _changed_line_counts(baseline, final)

    if baseline == final:
        errors.append("HEDIT001 _diff: 工作副本与 baseline 没有差异")
    if _MERGE_MARKER_RE.search(final):
        errors.append("HEDIT002 _html: 存在未解决的合并冲突标记")

    baseline_images = _extract_image_references(baseline, artifact_path)
    final_images = _extract_image_references(final, artifact_path)
    introduced = final_images - baseline_images
    trusted = _normalize_trusted_image_urls(trusted_image_urls)
    external = sorted(ref for ref in introduced if _is_external_image(ref, trusted))
    trusted_count = sum(1 for ref in introduced if ref in trusted)
    base64_count = sum(1 for ref in introduced if _DATA_IMAGE_RE.match(ref))
    local_count = sum(1 for ref in introduced if _is_local_absolute_reference(ref))
    if external:
        errors.append(
            f"HEDIT003 _images: 新增了 {len(external)} 个未托管的第三方图片引用"
        )
    if base64_count:
        errors.append(
            f"HEDIT004 _images: 新增了 {base64_count} 个 base64 图片引用"
        )
    if local_count:
        errors.append(
            f"HEDIT005 _images: 新增了 {local_count} 个本机绝对路径图片引用"
        )

    has_database_sdk = bool(_DATABASE_SDK_RE.search(final))
    database_failures: list[tuple[str, str, str]] = []
    if has_database_sdk and check_database:
        if schema is None:
            message = "HEDIT102 _schema: 产物包含 Database SDK；未提供权威 schema，无法检查字段映射"
            if strict_database:
                errors.append(message)
            else:
                warnings.append(message + "，已跳过")
        else:
            database_failures = lint_database_sdk_usage(schema, final)
            baseline_failures = (
                lint_database_sdk_usage(schema, baseline)
                if _DATABASE_SDK_RE.search(baseline)
                else []
            )
            baseline_failure_set = set(baseline_failures)
            blocking_failures = (
                database_failures
                if strict_database
                else [failure for failure in database_failures if failure not in baseline_failure_set]
            )
            carried_failures = [
                failure for failure in database_failures if failure in baseline_failure_set
            ]
            errors.extend(
                f"HEDIT006 {rule} {target}: {reason}"
                for rule, target, reason in blocking_failures
            )
            if carried_failures and not strict_database:
                warnings.append(
                    "HEDIT103 _sdk: 保留了 "
                    f"{len(carried_failures)} 个 baseline 已存在的 Database SDK 问题；"
                    "本轮未新增，未阻断无关编辑"
                )

    baseline_js = _javascript_source(baseline, artifact_path)
    final_js = _javascript_source(final, artifact_path)
    warnings.extend(_undefined_helper_warnings(baseline_js, final_js))
    warnings.extend(_database_error_handling_warnings(baseline_js, final_js))
    return {
        "ok": not errors,
        "artifact_path": artifact_path,
        "changed_lines": {"added": added, "deleted": deleted},
        "introduced_images": {
            "total": len(introduced),
            "external": len(external),
            "trusted_upload": trusted_count,
            "base64": base64_count,
            "local_absolute": local_count,
        },
        "database_sdk_checked": has_database_sdk and check_database and schema is not None,
        "errors": errors,
        "warnings": warnings,
    }


def main() -> int:
    parser = argparse.ArgumentParser(add_help=False)
    parser.add_argument("--baseline", default="")
    parser.add_argument("--html", default="")
    parser.add_argument("--artifact-path", dest="artifact_path", default="index.html")
    parser.add_argument(
        "--trusted-image-url",
        dest="trusted_image_urls",
        action="append",
        default=[],
    )
    parser.add_argument("--schema-file", dest="schema_file", default="")
    parser.add_argument("--strict-database", dest="strict_database", action="store_true")
    try:
        args, _unknown = parser.parse_known_args()
    except SystemExit:
        safe_print('{"error":"参数解析失败"}')
        return 1

    if not args.baseline or not args.html:
        safe_print('{"error":"baseline/html 缺失"}')
        return 1
    try:
        baseline = Path(args.baseline).read_text(encoding="utf-8")
        final = Path(args.html).read_text(encoding="utf-8")
        schema = _read_json_file(args.schema_file) if args.schema_file else None
    except (OSError, UnicodeError, ValueError, json.JSONDecodeError) as exc:
        safe_print(json.dumps({"error": str(exc)}, ensure_ascii=False))
        return 1

    result = lint_hosted_edit(
        baseline,
        final,
        artifact_path=args.artifact_path,
        schema=schema,
        strict_database=args.strict_database,
        trusted_image_urls=args.trusted_image_urls,
    )
    safe_print(
        "KS_HOSTED_EDIT_LINT "
        + json.dumps(result, ensure_ascii=False, separators=(",", ":"))
    )
    return 0 if result["ok"] else 2


if __name__ == "__main__":
    raise SystemExit(main())
