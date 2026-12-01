#!/usr/bin/env python3
"""student_restructure.md 工作面校验器。

这是任务二「修改内容」写回 Word 之前的硬性门禁。写回是一串有副作用的 MCP
调用，改坏的 md 往往到执行一半才暴露（伪造锚点、原子 token 被吃掉、脚注只删
了一侧、copy 占位指向不存在的 component），那时学生副本已经被改了一半，只能
重新拉工作面重做。校验器把这些问题提前到"还没动 Word"的时候。

它只比对三样东西，不需要打开 Word：
    - student_restructure.md            模型改完的工作面
    - student_restructure.md.export.bak 导出时的原稿（对齐基线）
    - paper_spec.json                   校验 copy 占位和新页意图的引用
    - restructure_src.json              复杂表（原子块）的格内文字校验：结构不能动

用法：
    python3 scripts/validate_restructure_md.py --output-dir "$paper_dir"

行为：
    - 在 $paper_dir 写 restructure_check.txt（ERROR / WARN / 统计）；
    - 有 ERROR 时 exit 1，不得写回；
    - 只有 WARN 时 exit 0，但 WARN 要当场判断是有意为之还是漏改。
"""
from __future__ import annotations
import argparse
import json
import os
import re
import sys
from collections import Counter
from typing import Any, Dict, List, Optional, Tuple
MD_NAME = "student_restructure.md"
BASELINE_SUFFIX = ".export.bak"
SPEC_NAME = "paper_spec.json"
SRC_NAME = "restructure_src.json"
REPORT_NAME = "restructure_check.txt"
POINT_TAGS = {"copy", "start-new-page"}
MARKER_RE = re.compile(r"^<!--\s*paper:(?P<tag>[a-z-]+)(?P<attrs>[^>]*?)-->\s*$")
STALE_MARKER_RE = re.compile(
    r"^<!--\s*(?:p=\d+|copy\s+template\s+(?:slot|role)=|start-new-page\s*-->|footnotes\s*-->)"
)
ATTR_RE = re.compile(r"(?P<key>[a-z_]+)=(?P<value>\S+)")
FLAG_RE = re.compile(r"(?<![=\w-])(field_pageref)(?![\w-])")
ATOMIC_TOKEN_RE = re.compile(r"⟦P(\d+)⟧")
MATH_TOKEN_RE = re.compile(r"\[math:(\d+)\]")
NOTE_REF_RE = re.compile(r"\[\^(?P<ns>fn|en):(?P<id>[A-Za-z0-9_-]+)\](?!:)")
NOTE_DEF_RE = re.compile(r"^\[\^(?P<ns>fn|en):(?P<id>[A-Za-z0-9_-]+)\]:\s*(?P<text>.*)$")
TABLE_ROW_RE = re.compile(r"^\s*\|.*\|\s*$")
TABLE_SEP_RE = re.compile(r"^\s*\|(?:\s*:?-{2,}:?\s*\|)+\s*$")
TOKEN_RULES = (
    (ATOMIC_TOKEN_RE, "⟦P{}⟧", "atomic", "原子 token", True, "原子块只能整块移动或删除"),
    (MATH_TOKEN_RE, "[math:{}]", "math", "公式", False, "公式只能随块移动、拆出来单独成段或整块删除"),
)
def _as_dict(value: Any) -> Dict[str, Any]:
    return value if isinstance(value, dict) else {}
def _anchored(blocks: List["Block"]) -> Dict[int, "Block"]:
    return {b.para_idx: b for b in blocks if b.tag == "p" and b.para_idx is not None}
def _by_id(items: Any) -> Dict[str, Dict[str, Any]]:
    return {item["id"]: item for item in items or [] if isinstance(item, dict) and item.get("id")}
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
class Block:
    def __init__(self, tag: str, attrs: Dict[str, str], flags: set, line_no: int) -> None:
        self.tag = tag
        self.attrs = attrs
        self.flags = flags
        self.line_no = line_no
        self.body: List[str] = []
    @property
    def para_idx(self) -> Optional[int]:
        raw = self.attrs.get("para_idx")
        try:
            return int(raw) if raw is not None else None
        except ValueError:
            return None
    @property
    def kind(self) -> str:
        return self.attrs.get("kind", "paragraph")
    @property
    def text(self) -> str:
        return "\n".join(self.body).strip()
    def where(self) -> str:
        if self.tag == "p":
            return f"L{self.line_no} para_idx={self.attrs.get('para_idx')}"
        return f"L{self.line_no} {self.tag}"
def parse_md(text: str, rep: Optional[Report], src: str) -> List[Block]:
    blocks: List[Block] = []
    current: Optional[Block] = None
    for line_no, line in enumerate(text.splitlines(), start=1):
        stripped = line.strip()
        if not stripped:
            current = None
            continue
        if STALE_MARKER_RE.match(stripped):
            if rep is not None:
                rep.error(
                    f"{src} L{line_no}",
                    f"旧写法标记 {stripped}：工作面只认 paper: 前缀，请重新 export 后再改",
                )
            continue
        if stripped.startswith("<!--") and "paper:" in stripped:
            match = MARKER_RE.match(stripped)
            if not match:
                if rep is not None:
                    rep.error(f"{src} L{line_no}", f"标记语法不合法：{stripped}")
                continue
            tag = match.group("tag")
            raw_attrs = match.group("attrs") or ""
            attrs = {m.group("key"): m.group("value") for m in ATTR_RE.finditer(raw_attrs)}
            flags = {m.group(1) for m in FLAG_RE.finditer(raw_attrs)}
            block = Block(tag, attrs, flags, line_no)
            blocks.append(block)
            current = None if tag in POINT_TAGS else block
            continue
        if current is None:
            current = Block("authored", {}, set(), line_no)
            blocks.append(current)
        current.body.append(line)
    return blocks
def load_spec(path: str, rep: Report) -> Dict[str, Any]:
    if not os.path.isfile(path):
        rep.warn("spec", f"未找到 {SPEC_NAME}，跳过 copy 占位和新页意图的引用校验")
        return {}
    try:
        with open(path, "r", encoding="utf-8") as fh:
            return json.load(fh)
    except json.JSONDecodeError as exc:
        rep.error("spec", f"{SPEC_NAME} 不是合法 JSON：{exc}")
        return {}
def check_anchors(edited: List[Block], base: List[Block], rep: Report) -> Dict[int, Block]:
    base_by_idx = _anchored(base)
    kept: Dict[int, Block] = {}
    for block in edited:
        if block.tag != "p":
            continue
        idx = block.para_idx
        if idx is None:
            rep.error(block.where(), "锚点缺少合法的 para_idx")
            continue
        if idx in kept:
            rep.error(block.where(), f"para_idx={idx} 出现多次，锚点必须唯一")
            continue
        origin = base_by_idx.get(idx)
        if origin is None:
            rep.error(block.where(), f"para_idx={idx} 不在导出原稿里，不能伪造锚点")
            continue
        if block.kind != origin.kind:
            rep.error(
                block.where(),
                f"kind 被改写：导出为 {origin.kind}，现在是 {block.kind}",
            )
        if block.attrs.get("id") and origin.attrs.get("id") and block.attrs["id"] != origin.attrs["id"]:
            rep.error(block.where(), "id 与导出原稿不一致，不能改写或重新分配")
        if "field_pageref" in block.flags and "field_pageref" not in origin.flags:
            rep.error(block.where(), "导出没有 field_pageref，不能自己加")
        kept[idx] = block
    deleted = sorted(set(base_by_idx) - set(kept))
    if base_by_idx:
        ratio = len(deleted) / len(base_by_idx)
        if ratio > 0.5:
            rep.warn(
                "anchors",
                f"删除了 {len(deleted)}/{len(base_by_idx)} 个已有块（{ratio:.0%}），确认不是误删整段文档",
            )
    rep.note(f"已有块：导出 {len(base_by_idx)} 个，保留 {len(kept)} 个，删除 {len(deleted)} 个")
    return kept
def check_tokens(edited: List[Block], base: List[Block], kept: Dict[int, Block], rep: Report) -> None:
    base_by_idx = _anchored(base)
    edited_text = "\n".join("\n".join(b.body) for b in edited)
    base_text = "\n".join("\n".join(b.body) for b in base)
    for pattern, show, tag, noun, in_block, hint in TOKEN_RULES:
        base_tokens = set(pattern.findall(base_text))
        seen = Counter(pattern.findall(edited_text))
        for token, count in sorted(seen.items()):
            if token not in base_tokens:
                rep.error(tag, f"{show.format(token)} 不在导出原稿里，不能伪造{noun}")
            if count > 1:
                rep.error(tag, f"{show.format(token)} 出现 {count} 次，只能出现一次")
        for idx, block in kept.items():
            want = set(pattern.findall("\n".join(base_by_idx[idx].body)))
            got = set(pattern.findall("\n".join(block.body))) if in_block else set(seen)
            if want - got:
                names = "、".join(show.format(t) for t in sorted(want - got))
                rep.error(block.where(), f"保留的块丢了{noun} {names}；{hint}")
def check_notes(edited: List[Block], base: List[Block], rep: Report) -> None:
    refs: Dict[Tuple[str, str], int] = {}
    defs: Dict[Tuple[str, str], int] = {}
    in_sidecar = False
    for block in edited:
        if block.tag == "footnotes":
            in_sidecar = True
        for line in block.body:
            define = NOTE_DEF_RE.match(line.strip())
            if define:
                key = (define.group("ns"), define.group("id"))
                defs[key] = defs.get(key, 0) + 1
                if not in_sidecar:
                    rep.error(
                        block.where(),
                        f"[^{key[0]}:{key[1]}] 的 sidecar 写在 <!-- paper:footnotes --> 之前",
                    )
                if not define.group("text").strip():
                    rep.error(block.where(), f"[^{key[0]}:{key[1]}] 的 sidecar 正文为空")
                continue
            for match in NOTE_REF_RE.finditer(line):
                key = (match.group("ns"), match.group("id"))
                refs[key] = refs.get(key, 0) + 1
    for key, count in sorted(refs.items()):
        if count > 1:
            rep.error("notes", f"[^{key[0]}:{key[1]}] 正文锚点出现 {count} 次")
        if key not in defs:
            rep.error("notes", f"[^{key[0]}:{key[1]}] 有正文锚点但没有 sidecar")
    for key, count in sorted(defs.items()):
        if count > 1:
            rep.error("notes", f"[^{key[0]}:{key[1]}] 的 sidecar 出现 {count} 行")
        if key not in refs:
            rep.error("notes", f"[^{key[0]}:{key[1]}] 有 sidecar 但正文锚点已删；两侧必须同时删除")
    base_notes = set()
    for block in base:
        for line in block.body:
            define = NOTE_DEF_RE.match(line.strip())
            if define:
                base_notes.add((define.group("ns"), define.group("id")))
    added = sorted(set(defs) - base_notes)
    if added:
        rep.note("新增注：" + "、".join(f"[^{ns}:{nid}]" for ns, nid in added))
def check_copy(edited: List[Block], spec: Dict[str, Any], rep: Report) -> None:
    components = _by_id(spec.get("components"))
    seen: Dict[str, int] = {}
    for pos, block in enumerate(edited):
        if block.tag != "copy":
            continue
        nxt = edited[pos + 1] if pos + 1 < len(edited) else None
        if nxt is not None and nxt.tag == "authored" and nxt.line_no == block.line_no + 1:
            rep.warn(
                block.where(),
                "copy 占位下一行就是正文；占位标记要独占一行、上下各留空行，"
                "复制内容由脚本从来源取，不要手写",
            )
        comp_id = block.attrs.get("component")
        binding_id = block.attrs.get("binding")
        if not comp_id or not binding_id:
            rep.error(block.where(), "copy 占位必须同时写 component= 和 binding=")
            continue
        seen[comp_id] = seen.get(comp_id, 0) + 1
        if not spec:
            continue
        comp = components.get(comp_id)
        if comp is None:
            rep.error(block.where(), f"component={comp_id!r} 不存在于 paper_spec.components")
            continue
        strategy = (comp.get("render") or {}).get("strategy")
        if strategy != "copy_region":
            rep.error(
                block.where(),
                f"component={comp_id!r} 的 render.strategy 是 {strategy!r}，不是 copy_region",
            )
        own = [
            b
            for b in comp.get("bindings", [])
            if isinstance(b, dict) and b.get("purpose") == "copy_region"
        ]
        if binding_id not in {b.get("id") for b in own}:
            rep.error(
                block.where(),
                f"binding={binding_id!r} 不是 component={comp_id!r} 的 copy_region binding",
            )
    for comp_id, count in sorted(seen.items()):
        if count > 1:
            comp = components.get(comp_id) or {}
            if not comp.get("repeat"):
                rep.warn("copy", f"component={comp_id!r} 的 copy 占位出现 {count} 次，确认是否重复")
def _document_first_component(components: Dict[str, Any]) -> str:
    ordered = sorted(
        ((_as_dict(comp).get("order"), index, comp_id)
         for index, (comp_id, comp) in enumerate(components.items())
         if isinstance(_as_dict(comp).get("order"), (int, float))),
    )
    return ordered[0][2] if ordered else ""
def check_page_starts(edited: List[Block], spec: Dict[str, Any], rep: Report) -> None:
    components = _by_id(spec.get("components"))
    roles = _by_id(spec.get("roles"))
    seen_components: Dict[str, int] = {}
    seen_roles: Dict[str, int] = {}
    for pos, block in enumerate(edited):
        if block.tag != "start-new-page":
            continue
        comp_id = block.attrs.get("component")
        role_id = block.attrs.get("role")
        if not comp_id and not role_id:
            rep.error(block.where(), "新页意图必须至少写 component= 或 role=")
        if comp_id:
            seen_components[comp_id] = seen_components.get(comp_id, 0) + 1
            comp = components.get(comp_id)
            if spec and comp is None:
                rep.error(block.where(), f"component={comp_id!r} 不存在于 paper_spec.components")
            elif comp is not None and _as_dict(comp.get("layout")).get("start_new_page") is not True:
                rep.error(
                    block.where(),
                    f"component={comp_id!r} 没有声明 layout.start_new_page=true",
                )
        if role_id:
            seen_roles[role_id] = seen_roles.get(role_id, 0) + 1
            role = roles.get(role_id)
            if spec and role is None:
                rep.error(block.where(), f"role={role_id!r} 不存在于 paper_spec.roles")
            elif role is not None:
                if role.get("kind") != "paragraph":
                    rep.error(block.where(), f"role={role_id!r} 不是 paragraph role")
                if _as_dict(role.get("layout")).get("start_new_page") is not True:
                    rep.error(
                        block.where(),
                        f"role={role_id!r} 没有声明 layout.start_new_page=true",
                    )
        nxt = edited[pos + 1] if pos + 1 < len(edited) else None
        if nxt is None:
            rep.error(block.where(), "新页意图后面没有块，必须紧挨目标文本块")
            continue
        if nxt.tag in POINT_TAGS or nxt.tag == "footnotes":
            rep.error(block.where(), f"新页意图后面是 {nxt.tag} 标记，必须紧挨目标文本块")
            continue
        if nxt.tag == "p" and nxt.kind != "paragraph":
            rep.error(
                block.where(),
                f"新页意图后面是 kind={nxt.kind} 的块，不能标在空段、表格或原子块上",
            )
            continue
        head = next((ln.strip() for ln in nxt.body if ln.strip()), "")
        if not head:
            rep.error(block.where(), "新页意图后面的块没有可见文字，不能标在空段上")
        elif TABLE_ROW_RE.match(head) or ATOMIC_TOKEN_RE.fullmatch(head):
            rep.error(block.where(), "新页意图不能标在表格或原子块上，要标在该 component 的首个文本块前")
    for comp_id, count in sorted(seen_components.items()):
        if count > 1:
            rep.warn("page-start", f"component={comp_id!r} 标了 {count} 次新页意图")
    first_component_id = _document_first_component(components)
    for comp_id, comp in components.items():
        layout = _as_dict(comp.get("layout"))
        render = _as_dict(comp.get("render"))
        if (
            layout.get("start_new_page") is not True
            or render.get("strategy") == "copy_region"
            or comp.get("required") is not True
            or comp_id == first_component_id
        ):
            continue
        repeat = _as_dict(comp.get("repeat"))
        minimum = repeat.get("min", 1)
        expected = minimum if isinstance(minimum, int) and minimum > 0 else 1
        if seen_components.get(comp_id, 0) < expected:
            rep.error(
                "page-start",
                f"component={comp_id!r} 要求另起一页，但只有 "
                f"{seen_components.get(comp_id, 0)} 条新页意图，至少需要 {expected} 条",
            )
    roles_in_required = {
        str(rid)
        for comp in components.values()
        if _as_dict(comp).get("required") is True
        for rid in (_as_dict(comp).get("roles") or [])
    }
    for role_id, role in roles.items():
        if role_id not in roles_in_required and not seen_roles.get(role_id):
            continue
        if _as_dict(role.get("layout")).get("start_new_page") is True and not seen_roles.get(role_id):
            rep.error(
                "page-start",
                f"role={role_id!r} 要求每个实例另起一页，但工作面没有任何对应新页意图",
            )
def check_tables(edited: List[Block], rep: Report) -> None:
    for block in edited:
        rows = [line for line in block.body if TABLE_ROW_RE.match(line)]
        if not rows:
            if block.kind == "table" and block.tag == "p":
                rep.error(block.where(), "table 块里没有 Markdown 表；要删表请整块删除")
            continue
        if len(rows) < 2 or not TABLE_SEP_RE.match(rows[1]):
            rep.error(block.where(), "Markdown 表第二行必须是 |---|---| 分隔行")
            continue
        widths = {len(row.strip().strip("|").split("|")) for row in rows}
        if len(widths) > 1:
            rep.error(block.where(), f"Markdown 表各行列数不一致：{sorted(widths)}")
def check_complex_tables(
    edited: List[Block], kept: Dict[int, Block], src_path: str, rep: Report
) -> None:
    import paper_complex_table as ctable
    for block in edited:
        if block.tag == "authored" and ctable.STRAY_TABLE_RE.match(block.text):
            rep.error(
                f"L{block.line_no}",
                "<table> 展示行必须紧跟 ⟦Pn⟧ 且中间不能有空行；要新建表请写 Markdown 表",
            )
    if not os.path.isfile(src_path):
        return
    with open(src_path, "r", encoding="utf-8") as fh:
        src = json.load(fh)
    entries = {
        int(item["para_idx"]): item
        for item in src.get("blocks") or []
        if isinstance(item, dict) and item.get("table_entry") and isinstance(item.get("para_idx"), int)
    }
    if not entries:
        return
    for idx, block in kept.items():
        item = entries.get(idx)
        if item is None or block.kind != "atomic":
            continue
        view = [ln.strip() for ln in block.body[1:] if ln.strip()]
        if not view or view == item.get("view"):
            continue
        errors, _edits = ctable.check_view(item["table_entry"], view, first_line=block.line_no + 2)
        for message in errors:
            rep.error(block.where(), message)
def check_leftovers(kept: Dict[int, Block], rep: Report) -> None:
    pageref = [b for b in kept.values() if "field_pageref" in b.flags]
    if pageref:
        where = "、".join(f"para_idx={b.para_idx}" for b in pageref[:8])
        rep.error(
            "leftover",
            f"{len(pageref)} 个旧目录域结果段仍在（{where}），必须整段删除；"
            "确要改写成普通段落时，去掉锚点上的 field_pageref",
        )
def build_report(rep: Report) -> str:
    lines: List[str] = ["# student_restructure.md 校验", ""]
    if rep.errors:
        lines.append(f"## ERROR（{len(rep.errors)}）修完才能写回")
        lines.extend(f"- {item}" for item in rep.errors)
    else:
        lines.append("## ERROR（0）")
    lines.append("")
    if rep.warnings:
        lines.append(f"## WARN（{len(rep.warnings)}）写回前逐条判断")
        lines.extend(f"- {item}" for item in rep.warnings)
    else:
        lines.append("## WARN（0）")
    lines.append("")
    lines.append("## 统计")
    if rep.notes:
        lines.extend(f"- {item}" for item in rep.notes)
    else:
        lines.append("- 无")
    lines.append("")
    return "\n".join(lines)
def main() -> int:
    parser = argparse.ArgumentParser(description="校验 student_restructure.md 能否安全写回")
    parser.add_argument("--output-dir", required=True, help="$paper_dir 绝对路径")
    parser.add_argument("--md", default=None, help="工作面路径，默认 $paper_dir/student_restructure.md")
    parser.add_argument("--baseline", default=None, help="导出原稿路径，默认在工作面旁找 .export.bak")
    parser.add_argument("--spec", default=None, help="paper_spec.json 路径")
    args = parser.parse_args()
    out_dir = os.path.abspath(args.output_dir)
    md_path = args.md or os.path.join(out_dir, MD_NAME)
    base_path = args.baseline or (md_path + BASELINE_SUFFIX)
    spec_path = args.spec or os.path.join(out_dir, SPEC_NAME)
    rep = Report()
    if not os.path.isfile(md_path):
        print(f"找不到工作面：{md_path}", file=sys.stderr)
        return 2
    with open(md_path, "r", encoding="utf-8") as fh:
        edited_text = fh.read()
    if os.path.isfile(base_path):
        with open(base_path, "r", encoding="utf-8") as fh:
            base_text = fh.read()
    else:
        base_text = ""
        rep.note(f"没有导出原稿 {os.path.basename(base_path)}，按无稿路径校验：工作面不应出现锚点")
    edited = parse_md(edited_text, rep, "md")
    base = parse_md(base_text, None, "baseline")
    if not edited:
        rep.error("md", "工作面是空的")
    spec = load_spec(spec_path, rep)
    kept = check_anchors(edited, base, rep)
    check_tokens(edited, base, kept, rep)
    check_notes(edited, base, rep)
    check_copy(edited, spec, rep)
    check_page_starts(edited, spec, rep)
    check_tables(edited, rep)
    check_complex_tables(edited, kept, os.path.join(out_dir, SRC_NAME), rep)
    check_leftovers(kept, rep)
    report = build_report(rep)
    report_path = os.path.join(out_dir, REPORT_NAME)
    os.makedirs(out_dir, exist_ok=True)
    with open(report_path, "w", encoding="utf-8") as fh:
        fh.write(report)
    print(report)
    print(f"报告写入：{report_path}")
    return 1 if rep.errors else 0
if __name__ == "__main__":
    sys.exit(main())
