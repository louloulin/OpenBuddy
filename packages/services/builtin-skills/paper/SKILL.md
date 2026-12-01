---
name: paper
description: "论文生成、修改与排版：把用户 prompt、Word 模板、Word/PDF/TXT 格式规范编译为统一论文文本格式要求，再对学生稿执行内容修改、角色绑定和 Word 排版。适用于毕业论文、学位论文、论文模板套版、论文格式规范和论文正文生成。"
disable-model-invocation: true
user-invocable: false
author: Tencent Docs
version: "0.0.1"
---

# 论文生成、修改与排版

本 skill 只有一条数据流水线：

`准备规范 → 修改内容 → 绑定并排版`

模板、规范文本和学生稿是否存在，不改变这三个任务本身。

一次只执行一个任务。开始任务时只读该任务文档及其明确要求当场读取的说明；当前任务结束前禁止提前读取后续任务文档（为省上下文）。上一任务的原始材料、推理过程和临时判断不得带入下一任务，任务之间只靠产物文件（`paper_spec.json`、`input_manifest.json`、学生副本等）传递；会话里只记 `request_id`（见下节）。


## 工作目录与路径锚点

| 变量 | 值 |
|------|-----|
| `$skill_root` | 本 SKILL.md 所在目录的绝对路径；`scripts/`、`references/` 都挂在它下面。任务一写入句柄文件，后两个任务从文件读回，不自行推导 |
| `$workspace` | 会话上下文注入的 `Workspace Folder` / `Workspace Path` 绝对路径 |
| `$request_id` | 任务一生成，全程复用 |
| `$paper_dir` | `$workspace/output/<request_id>/paper/` 的绝对路径 |
| `$student_copy` | `$paper_dir` 下的学生稿 `.docx`；文件名固定（有学生稿：`<原文件名>_排版后.docx`；无学生稿：`论文.docx`），由任务二写入句柄文件第 3 行 |

每条要跑脚本的命令块都在开头把本块用到的变量取齐，不依赖上一条命令留下的 cwd 或变量。脚本用 "$skill_root/scripts/..." 绝对路径调用即可，无需 cd。

```bash
request_id="<任务一生成的 request_id>"
paper_dir=$(sed -n '1p' "/tmp/paper_dir_${request_id}.txt")
skill_root=$(sed -n '2p' "/tmp/paper_dir_${request_id}.txt")
python3 "$skill_root/scripts/validate_paper_spec.py" --output-dir "$paper_dir"
```

会话里只需记住 `request_id`。句柄文件 `/tmp/paper_dir_${request_id}.txt` 按行存跨任务锚点（第 1 行 `paper_dir`、第 2 行 `skill_root` 由任务一写入，第 3 行 `student_copy` 由任务二写入），入口命令块一律用 `sed -n '1p' / '2p' / '3p'` 取，不自己推导。所有中间产物和学生副本都写在 `$paper_dir`。

**句柄文件丢失时**才按固定规则重建，不要扫目录猜：`paper_dir` = `$workspace/output/<request_id>/paper`；`skill_root` = 技能列表给出的 SKILL.md 路径去掉末尾 `/SKILL.md`；`student_copy` = 按命名规则从 `input_manifest.json` 的 `student.path` 得到（`<paper_dir>/<原文件名>_排版后.docx`，没有学生稿是 `<paper_dir>/论文.docx`）。取不到 `$workspace` 或 `request_id` 时向用户确认。

## 核心产物

```text
input_manifest.json       用户材料分别是什么
template_brief.txt        模板与规范的紧凑模型阅读文件（含文本框、批注）
paper_spec.json           与学生稿无关的论文完整规范
student_restructure.md    模型修改学生文本与结构的工作面
restructure_check.txt     工作面校验结论
student_fill.md           有 copy 区域时：复制区改字工作面（填占位、删说明框、改表格格内字；含合并单元格的表是 HTML 表）
component_values.json     spec 有 values[] 时必写（任务二，写回前取齐）；实例值（封面题目等），脚本并进 student_roles
student_brief.txt         内容写回后的学生稿模型阅读面
student_content_snapshot.json  任务二写回后脚本拉取的学生稿快照（任务三排版用，模型不读）
student_roles.json        内容写回后重建骨架，排版前填写 role
student_layout.json       学生内容的分节坐标和新页坐标
role_style_map.json       执行后 role 到 Word 样式的映射（沿用模板样式的 role 带 format_blob）
<student_copy.docx>       最终论文
apply_brief.txt           排版执行回执
```

`paper_spec.json` 是模板、规范和用户 prompt 编译后的唯一规范源，骨架见 [paper-spec.md](./references/paper-spec.md)。`template_brief.txt` 的字段契约见 [brief-format.md](./references/brief-format.md)，`student_brief.txt` 的字段在任务三文档里讲，任务三才读。

## 任务一：准备论文规范要求

读取 [prepare-spec.md](./references/prepare-spec.md)。

职责：判别用户材料、读取模板与规范、编译 `paper_spec.json`。本任务可以把学生稿路径登记进 `input_manifest.json`，但不得打开、读取学生稿。

结束条件：`validate_paper_spec.py` 输出 `PASS`（exit 0）。后续任务不需要重新读取模板和规范。

## 任务二：修改学生稿内容

读取 [revise-content.md](./references/revise-content.md)。

职责：创建学生副本和 `student_restructure.md` 工作面，只依据 `paper_spec.json` 修改并写回；有 `values[]` 或 copy 区域时另按任务文档取值、填占位。本任务不再读取原始模板、格式规范或 `template_brief.txt`，也不读学生稿的现有格式属性和分节事实。

内部文件（`*.export.bak`、`fill_src.json`）是脚本的对照文件，模型不读不改；`*.authored` 只在写回失败时按任务文档的恢复步骤对照。

结束条件：`validate_restructure_md.py` 无 ERROR，`apply_restructure.py` 写回成功（exit 0；有 copy 区域时 `--fill` 也 exit 0），`student_brief.txt` 与 `student_roles.json` 骨架已重新生成。没有任何正文 / 结构变化、copy 和新页意图时可以不写回，但仍要跑 `rebuild_student_surface.py` 生成 brief 和骨架。

## 任务三：绑定并排版学生稿

读取 [bind-and-render.md](./references/bind-and-render.md)。

职责：按最新学生 brief 填 `student_roles.json` 和 `student_layout.json`，先 `--compile-only` 检查契约，再正式跑 `run_roles.py`，读取 `apply_brief.txt` 并交付学生副本。本任务不得重新解释原始规范，也不得再修改论文内容。

结束条件：两份 JSON 已填好、`--compile-only` 无报错且 WARN 已处理，`run_roles.py` exit 0，学生副本已保存并生成 `apply_brief.txt`。

## 规范冻结与返工

任务一通过校验后 `paper_spec.json` 冻结。任务二、任务三已经读取学生稿，
不得再修改 spec 或回到任务一热修，否则学生当前的文字、结构和对象类型会污染论文规范。

| 发现的问题 | 处理 |
|------------|------|
| spec 缺失、解释错误或 role 的样本 / 复制区不可执行 | **不停**：把这一项在本任务内跳过（涉及的学生对象格式保持原样），其余照常做到底，产出一份登记了缺口的成品。`paper_spec.json` 一律不回改，也不得凭学生稿给 spec 新增 role。跳过哪些项、规范侧到底缺了什么依据，必须逐条写进交付说明——只保持原样而不登记，就是把问题藏起来 |
| 可见正文或结构不符合 spec | 在任务二重新导出工作面，改完重新写回并重拉 brief；旧坐标全部作废 |
| 绑定或 layout 填错，内容和 spec 都没问题 | 在任务三改好 `student_roles.json` / `student_layout.json`，先跑 `reset_typeset.py` 让学生副本回到排版前（保留已填的绑定），再重新跑 `run_roles.py`；不跑 reset 直接重跑会被脚本拒绝 |

只有用户明确新增或更改规范要求时，才能开启独立的新任务一轮次：生成新的 `request_id`、新建 `$paper_dir`，仅依据用户要求和 requirement sources 重新编译一份 spec，学生副本从用户原稿重新复制；不在旧 spec 上热修，也不得把当前学生稿中观察到的内容当作新规范依据。
交付前发现排版后的**内容**要返工时，任务二用 `export_restructure.py --force-copy` 从原稿重新复制副本再来一遍，不在成品上叠加第二次排版；句柄文件在交付后才删，返工期间一直有效。交付后用户的局部改动见「交付」末段。
每次退回任务二或在任务三跑 `reset_typeset.py` 各算一次返工，累计两次仍不能解决时，交付当前能跑出的最好成品，并把卡住的点、缺的依据一并说明，不要继续猜，也不要退回半成品状态。

## 执行纪律

- 每个任务只读该任务点名的产物。
- 模型不得解压 docx 或读取 OOXML。
- **schema 和硬规则不要通过读 `scripts/*.py` 获得。** 字段怎么填只看该任务的文档；写完直接跑校验器，ERROR 就是答案——它会逐条打出允许取值和修法。
- 禁止读取 `*_content_snapshot.json`，按 `para_idx` 抽查单个字段也不行。
- 禁止在排版后做二次验收：不转图片、不截图、不重读 snapshot 或 XML、不再跑一遍校验脚本。执行结果只看脚本 exit code 和 `apply_brief.txt`。
- `paragraph_id` / `table_id` / `drawing_id` / live range 只在当前打开的编辑器实例内稳定。关档、换进程或覆盖 `.docx` 后必须重新拉取，不得沿用旧 id。
- 模型调用的顶层脚本只收路径，不收 `file_id`（脚本自己按路径解析）；参数名以各任务文档给出的命令为准，不要按同类脚本的样子推断。

## 交付

排版完成后给出 `$student_copy` 的路径，并如实说明 `apply_brief.txt` 中的成功、跳过和失败项；**跳过的项要单独列出来，并写清规范侧缺了什么依据**，不能只丢一句"部分未处理"。任务二默认只检查不改写的内容问题（字数超限等）在这里一并如实反馈。用户在任务二确认过的删除也要列出：哪些已按确认删除、哪些放在文末需用户自行处理（未套格式）、哪些按用户要求另行处理。

交付时最后固定补一句提示：如果侧边栏里看到的还是修改前的文档，是预览与后台改动没同步，成品已保存在 `$student_copy`，请关闭该文档后重新打开即可。

交付后清掉工作目录句柄：

```bash
# `<request_id>` 处填任务一的实际 uuid，不要依赖 shell 变量
rm -f "/tmp/paper_dir_<request_id>.txt"
```

用户随后提出新增段落、改字等局部调整时，作为新任务转接 `workbuddy-local-office-edit` skill，按其 `SKILL.md` / `doc.md` 走 editor_sdk MCP 编辑并保存当前学生副本，不重跑本 skill 的任务三。需要给新段落套某个 role 的格式时，看 `role_style_map.json` 的 `roles.<role>`：

- 带 `format_blob`（`mode=copy_format`，沿用模板样式的 role）：调 `doc_copy_format_from`，传 `format_blob`、`scope` 和同一条目里的 `paragraph_overlay` / `run_overlay`，不需要再打开模板。只套 `style_id` 会丢掉模板直排，外观对不上；
- 不带 `format_blob`（注册的 role 样式）：用 `style_id` 调 `doc_apply_named_style`。
