---
name: workbuddy-office-routing
display_name_zh: Office 文件路由
display_name_en: Office Routing
description: Load first before reading, editing or creating local pdf, doc/docx/wps, ppt/pptx, mind maps (xmind/脑图/思维导图), writing a doc from supplied materials, or writing/formatting a thesis — routes to PDF, Office-edit, PPT, `tencent-xmind`, `paper` or DOCX. Spreadsheets go to `workbuddy-sheetagent`. Text outputs default to DOCX.
author: Tencent Docs
version: "0.1.13"
user-invocable: false
---

# Local Office/WPS Routing

> **This is the gate you MUST read before handling local files — reading, summarizing, searching, or answering questions about a PDF, or working with doc/docx/dot/wps/wpt, xls/xlsx/xlt/csv/tsv, ppt/pptx/pps/pot, or mind maps (`.xmind`) — AND before generating/creating any new local document, spreadsheet, presentation, or mind map.** This Skill only describes local file operations. It routes **content** work only — reading a document's content into context, editing, creating, transforming, and the like. Simply opening, previewing, or presenting a document for the user to *view* is the host's preview/present surface, not content work — call the host preview/present tool directly instead of routing it through this Skill.

**Load this Skill first** whenever the user uploads, mentions, previews, reads, edits, or asks to create a local file of these types (pdf, doc/docx/dot/wps/wpt, xls/xlsx/xlt/csv/tsv, ppt/pptx/pps/pot, xmind), and before creating any new local document, spreadsheet, presentation, or mind map. It decides which Skill handles the task:

- **PDF** (read / summarize / ask) → `workbuddy-pdf`
- **Existing doc single-file edits** → `workbuddy-local-office-edit`
- **All local spreadsheet tasks** (read / edit / analyze / create) → `workbuddy-sheetagent`
- **PPT** (generate / understand / edit) → `workbuddy-pptx`
- **Mind map** (generate / understand / edit `.xmind`) → `tencent-xmind`
- **Thesis / academic paper** (revise, or format to a Word template or school spec) → `paper`
- **DOCX** (create from scratch, generate / expand from materials, whole-document beautification) → `workbuddy-docx`

**Default output format**: text-based deliverables such as speech scripts, talking points, copywriting, summaries, reports, or meeting minutes default to local DOCX, unless the user explicitly specifies another local format such as markdown or plain text.

**Out of scope**: file types other than those above.

## Host document context

The host injects a `<tencent_docs_editor_context>` block that surfaces local documents (e.g. `<active_document type="local" .../>`, `<local_files>`). Route each surfaced document by the file-type rules below.

If the context block already injected a `file_id` for a document, follow the **Injected `file_id`** rule in [file_id resolution](#file_id-resolution-local-documents).

## Supported Local Formats

Use these extensions to decide whether this routing Skill applies:

| Type | Supported local file extensions |
|---|---|
| doc | `.doc` `.dot` `.wps` `.wpt` `.docx` `.dotx` `.docm` `.dotm` |
| sheet | `.xls` `.xlt` `.xlsx` `.xltx` `.xlsm` `.xltm` `.csv` `.tsv` |
| slide | `.ppt` `.pps` `.pot` `.pptx` `.ppsx` `.potx` `.pptm` `.ppsm` `.potm` |
| mind | `.xmind` |

Macro-enabled files (`.docm` `.dotm` `.xlsm` `.xltm` `.pptm` `.ppsm` `.potm`) can be opened as their corresponding doc/sheet/slide type, but macros are not executed. WPS-specific `.et` `.ett` `.dps` `.dpt` are not supported; ask the user to save them as `.xlsx` or `.pptx` first. Mind maps (`.xmind` / 脑图 / 思维导图) go through the **`tencent-xmind`** Skill — see [Local mind](#local-mind-generate--understand--edit). Editing a file that already exists uses editor_sdk `mind_*` only — do not unzip it and patch `content.json` with a script. A one-shot complete tree may be written as an **xmind-zen** zip only when that file is not on disk yet; a blank canvas prefers MCP `create_mind`.

## New Local File Creation

When the user asks to **generate / create / produce** a new document, spreadsheet, presentation, or mind map, produce a local Office/WPS-type file and route by file type. New local PPT (from scratch or from materials) uses **`workbuddy-pptx`** — see [Local PPT](#local-ppt-generate--understand--edit). New local mind map (`.xmind` / 脑图 / 思维导图) uses **`tencent-xmind`** — see [Local mind](#local-mind-generate--understand--edit). Do **not** force every new map through MCP `create_mind`.

### Format classification (prerequisite step)

When the output the user requests is essentially structured textual content — such as speech scripts, talking points, copywriting, summaries, reports, or meeting minutes — always classify it as a doc first, then apply the local DOCX creation path.
Do not default to Markdown or plain text.
Only when the user explicitly specifies another local non-DOCX format (e.g. "generate markdown" or "plain text is fine") is this rule overridden.
This rule does not affect outputs that clearly belong to sheet (e.g. "make a spreadsheet"), ppt (e.g. "make a PPT"), or mind (e.g. "make an xmind" / "做个脑图" / "生成思维导图").

## Existing Local Documents

> Note: This section applies to **existing local** documents that need to be read or edited. For **new** document creation, see "New Local File Creation" above.

Every task resolves by file type and task nature:

1. **Local PPT** — generate from scratch or from materials, understand / Q&A an existing deck, or edit an existing pptx (including follow-up edits after generation) → use the **`workbuddy-pptx`** Skill. Do **not** load `workbuddy-local-office-edit` for PPT.
2. **Local mind** — generate a new map, understand / Q&A an existing map, or edit an existing `.xmind` (including follow-up edits after generation) → use the **`tencent-xmind`** Skill. Editing a file that already exists goes through editor_sdk `mind_*`; do **not** write a Python/Node script that unzips and patches `content.json`. Do **not** load `workbuddy-local-office-edit` for mind when `tencent-xmind` is available. To style only a substring of a node title, that Skill uses `mind_set_title_range_style`, not whole-node `mind_set_node_style`.
3. **Paper revision / thesis formatting** (e.g. 毕业论文、学位论文、论文格式、按 Word 模板或学校格式规范改论文) → **invoke the `paper` skill** — call the Skill tool with the name `paper`. This wins over `workbuddy-docx` whenever an **existing** thesis is being revised or reformatted; writing a brand-new paper from zero (or from materials) still goes to `workbuddy-docx`.
4. **Local doc single-file edits** → load the **`workbuddy-local-office-edit`** Skill and operate through it.
5. **Local DOCX/Word creation from scratch, generating / expanding a new DOCX/Word file from supplied materials, or an abstract whole-document beautification of an existing DOCX/Word file** → use the **`workbuddy-docx`** plugin (from-scratch creation → `full_pipeline`; whole-document abstract beautification → `beauty_only`). See the DOCX/Word sections below for the exact triggers and out-of-scope cases.
6. **Creating a new workbook** — the user's intent is to produce a brand-new `.xlsx` file at a **new file path** (independent from any source file), regardless of whether reference materials are attached → use the **`workbuddy-sheetagent`** Skill, which decides the execution path internally.
7. **Any task that touches an existing workbook** — editing existing cells, **adding / removing / renaming sheets inside it**, analyzing, aggregating, cleaning, reformatting, or otherwise modifying the source workbook in place (the source `.xlsx` file itself is the deliverable) → follow the sheet routing rules below.
8. **Local PDF reading** — summarizing, searching, or answering questions about a PDF's content → use the **`workbuddy-pdf`** Skill. See [Local PDF](#local-pdf-read--understand) below.

## Local PDF (read / understand)

Reading, summarizing, searching, or answering questions about a local PDF's content → use the **`workbuddy-pdf`** Skill, handing it the file path and the user's request. That Skill owns the extraction and its page-level visual checks — do not extract the PDF by any other means.

Out of scope for this route: previewing a PDF for the user to view (the host's preview surface, per [Showing a document to the user](#showing-a-document-to-the-user-preview)), and **producing or editing PDF files — unsupported in this release: do not attempt it via browser printing, pip-installed converters, or any other tool; tell the user it is unsupported and offer a non-PDF deliverable instead.** When a PDF is attached as **material** for another route (e.g. `workbuddy-pptx` materials, `workbuddy-sheetagent` references, DOCX creation from source materials), hand it to that route's Skill — those Skills parse their own materials.

## Local PPT (generate / understand / edit)

All local PPT content work goes through `workbuddy-pptx`. Invoke that Skill and follow its routing table:

- **Generate from scratch** or **from source materials** (DOCX, XLSX, PPT, PDF, etc.) → `workbuddy-pptx`. When materials are supplied, that Skill has built-in material parsing; do not parse those materials by any other means.
- **Understand / Q&A** an existing PPT (what a page says, overall structure) → `workbuddy-pptx`.
- **Edit** an existing pptx (change a title, change one page, add/remove slides, follow-up edits after generation) → `workbuddy-pptx`.

Do **not** send PPT tasks to `workbuddy-local-office-edit`. Word / Excel edits stay on the doc and sheet routes below.

## Local mind (generate / understand / edit)

All local mind-map (`.xmind` / 脑图 / 思维导图) content work goes through `tencent-xmind`. Invoke that Skill and follow its path table. `tencent-xmind` counts as unavailable **only** if that Skill call itself fails with a not-found / unknown-skill error; only then fall back to the `workbuddy-local-office-edit` Skill and still follow the same create/edit split below.

- **Edit an existing `.xmind`** (change a title, restyle a node or a title substring, add/remove nodes, relationships, restructure, follow-up edits after generation — including a large change) → `tencent-xmind` `mind_*` through `edsdk.py` / editor_sdk. **Do not** write a Python or Node script that unzips the file, patches `content.json` / `content.xml`, and rezips it. **Do not** overwrite the file with a newly written zip. A big edit is still an edit: use `mind_add_nodes` / `mind_remove_nodes` / `node_ids` batch calls.
- **Generate a complete tree in one shot** only when the file does not exist yet (an outline, a weather/feature map, many nodes) → write an **xmind-zen** `.xmind` (zip of `manifest.json` + `metadata.json` + `content.json`). Then `present_files` so editor_sdk can open it. Do **not** emit XMind 8 `content.xml`. Do **not** put relationships / summaries / boundaries / title-range rich text into the zip — add those with `mind_*` after it is open. Do **not** use this path to replace a file the user already has.
- **Blank canvas, or create-then-immediately-edit** (empty map, only a center topic, user will watch nodes appear) → MCP `create_mind`, then `mind_*`. This is a blank-session factory, not a generation API — do not rebuild a large tree with dozens of `mind_add_node` when a zen zip would do.
- **Understand / Q&A** an existing map → `tencent-xmind` (`mind_get_info` / `mind_get_outline`). Do not unzip the file to read `content.json`.

Cloud / online 腾讯文档 mind maps (`create_mind_by_markdown`) are a different channel — do not use them for a local `.xmind`.

Do **not** send mind tasks to `workbuddy-local-office-edit` when `tencent-xmind` is available.

## Local DOCX/Word creation from scratch

Whenever the user asks to **produce a new DOCX/Word file from zero** — signaled by authoring verbs such as 生成 / 写 / 起草 / 撰写 / 新建 / 重写 (重写 is treated as from-scratch creation here) applied to a document — strictly use the `workbuddy-docx` plugin. This is not restricted to specialized verticals: it covers ordinary everyday documents as well as recognizable professional genres such as research report (研报), annual report (年报), academic paper (论文), official/government document (公文), contract (合同), business report (商务报告), meeting minutes (会议纪要). In every case the plugin produces a complete document with an auto-generated cover page and professional, context-appropriate layout/typography; avoid assembling such documents by any other means.

This route is for **from-scratch creation only** (no source materials supplied). If the user supplies source materials to be turned into, or expanded into, a new document, follow [Generating / expanding a DOCX from supplied materials](#generating--expanding-a-docx-from-supplied-materials) below instead. Editing an existing DOCX/Word file stays with `workbuddy-local-office-edit`.

Concretely, the Orchestrator inside `workbuddy-docx` MUST decide `full_pipeline` directly at Stage 0 — no deliberation, no extra intent probing, no detour through lighter stages.

## Generating / expanding a DOCX from supplied materials

When the user has provided **at least one** material file (`.docx` `.txt` `.md` `.pdf` `.csv` `.xlsx` `.json`) AND asks for **substantial new content** in a new DOCX/Word file — e.g. 扩写 / 续写 / 补充完善 / 基于资料撰写 / 根据这些材料写一篇 / 整理成一份 Word — use the `workbuddy-docx` plugin. Hand it the raw request and material paths; do **not** pre-parse the materials.

In this case the Orchestrator inside `workbuddy-docx` MUST decide `expand_writing` directly at Stage 0 — no deliberation, no detour through other stages.

Out of scope: localized edits (e.g. "第三章后加一句", "润色这一段") stay with `workbuddy-local-office-edit`; non-doc outputs follow their own routes.

## Whole-document beautification of an existing DOCX (abstract styling)

When the user has already provided a single content document A AND asks for an **abstract, whole-document** beautification — expressions like "美化一下" / "更专业" / "更好看" / "排版优化" that require the AI to make design decisions without naming specific style values — AND **no** separate independent style-reference document B is attached, AND the request does **not** scope the beautification to a specific part of the document (e.g. "美化这个表格" / "美化这一段" / "调整第 X 节的样式"), use the `workbuddy-docx` plugin.

In this case the Orchestrator inside `workbuddy-docx` MUST decide `beauty_only` directly at Stage 0 — no deliberation, no extra intent probing, no detour through other stages.

Out of scope for this route (do **not** send here):
- The user provided a style-reference document B alongside A (that is a different routing decision, not this one).
- The user scoped the beautification to a specific fragment — a named table, a paragraph, a section, a page, etc. Localized style edits stay with the `workbuddy-local-office-edit` Skill.
- The user specified concrete style values (fonts, sizes, colors, spacing, etc.) — that is a direct edit, not an abstract beautification.

## Sheet Files (spreadsheets)

Route all local **Excel workbook** content tasks (`.xlsx`, `.xls`, `.xlsm`, `.xlt`, `.xltx`, `.xltm`) to `workbuddy-sheetagent`, regardless of task complexity. This covers reading, editing, analyzing, cleaning, pivoting, formatting, adding/removing/renaming sheets, and creating workbooks from scratch or from materials. Use the same route for `.csv` and `.tsv` files as well.

Pass the original request and any file or material paths to that Skill without pre-reading or processing their contents. Let it choose the execution path; this routing Skill does not select subagents, generation workflows, or editing exceptions.

## file_id resolution (local documents)

`file_id` identifies an open local editor instance — never invent one from a path or filename. This section only fixes **when** each entry applies; the calling style, workflow, and error handling are owned by the routed Skill's own documentation.

- **Injected `file_id`** — if the context block already injected one (e.g. `<active_document type="local" ... file_id="..."/>`), use it directly. The document already has a live host-owned editor/preview instance — do **not** reopen or re-present it.
- **Existing PPT, no injected id** — resolve it through the **`workbuddy-pptx`** Skill's documented flow (`get_pool_status` / `present_files` / `open_file`), then do the content work through that Skill.
- **Existing mind, no injected id** — resolve it through the **`tencent-xmind`** Skill's documented flow (`present_files` / `get_pool_status` / `open_file`), then do the content work through that Skill.
- **Existing doc/sheet, no injected id** — resolve it through the **`workbuddy-local-office-edit`** Skill's documented flow (`get_pool_status` to find an already-open instance, `open_file` otherwise), then do the content work through that Skill.
- **Brand-new document (no file on disk yet)** — there is nothing to resolve; do **not** call `get_pool_status` / `open_file` on a path that does not exist. Creating the file and its first save are owned by the routed Skill (e.g. `workbuddy-pptx`, `tencent-xmind` zen-zip or `create_mind`, `workbuddy-sheetagent`) or the host's create flow; once the file exists on disk, subsequent PPT edits stay with `workbuddy-pptx`, subsequent mind edits stay with `tencent-xmind`, and subsequent doc/sheet edits re-enter here on the matching route above.

## Showing a document to the user (preview)

Previewing is the **host's preview surface**, not a content channel and not part of [file_id resolution](#file_id-resolution-local-documents). Present a local document to the user, per the host's preview instructions, whenever they should see it:

- **After creating a new local document** through a routed Skill (e.g. `workbuddy-pptx`, `tencent-xmind`, `workbuddy-sheetagent`), open it so the user can immediately see and work with the result.
- **After finishing edits** on a document that is not already visible to the user, once it is saved.

Do **not** re-preview a document the context block already injected with a live `file_id`: it already has a host-owned preview instance.
