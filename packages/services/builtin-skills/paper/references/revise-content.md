---
description: "任务二：只依据 paper_spec 修改 student_restructure.md，写回学生副本并重新生成学生 brief 与 role 骨架。"
---

# 修改内容

目标：把 `student_restructure.md` 调整为符合 `paper_spec.json` 的最终文本与结构，再写回学生副本。

本任务只处理内容和结构，不处理字体、字号、页边距、页眉页脚等排版属性，属性样式无需在这一步考虑（学生稿样式本就不可信），统一在后面处理。

## 任务输入

- `input_manifest.json`
- `paper_spec.json`

`input_manifest.json` 只用于取得 `has_student`、`student.path` 和工作目录。模型不得从中回到 requirement sources 重新解释规范。

## 任务输出

- 学生副本；
- `student_brief.txt`；
- 与最新文档结构对齐、role 留空的 `student_roles.json` 骨架；
- `component_values.json`（spec 有 `values[]` 时；值声明与取值规则见 [copy-content.md](./copy-content.md)）。

模型修改后的 `student_restructure.md` 是中间产物，不是本任务最终输出。

## 1. 准备学生文档

先取回上一任务建好的工作目录：

```bash
request_id="<本次请求的 request_id>"
paper_dir=$(sed -n '1p' "/tmp/paper_dir_${request_id}.txt")
skill_root=$(sed -n '2p' "/tmp/paper_dir_${request_id}.txt")
# 副本文件名固定：有学生稿用「原文件名_排版后.docx」，无学生稿用「论文.docx」，不要自己起名
student_source="<input_manifest.student.path；无学生稿时留空>"
if [ -n "$student_source" ]; then
  stem=$(basename "${student_source%.*}")
  student_copy="$paper_dir/${stem}_排版后.docx"
else
  student_copy="$paper_dir/论文.docx"
fi
printf '%s\n%s\n%s\n' "$paper_dir" "$skill_root" "$student_copy" > "/tmp/paper_dir_${request_id}.txt"
```

副本文件名一经选定就不要再改：用 `printf` 整份重写而不是 `>>` 追加，是为了返工时不会堆出第 4 行、`sed -n '3p'` 始终拿到当前值。

### 有学生稿

1. 把 `input_manifest.student.path` 复制到 `$paper_dir`，后续只修改这一份副本：

   ```bash
   request_id="<本次请求的 request_id>"
   paper_dir=$(sed -n '1p' "/tmp/paper_dir_${request_id}.txt")
   student_copy=$(sed -n '3p' "/tmp/paper_dir_${request_id}.txt")
   cp "<input_manifest.student.path>" "$student_copy"
   ```

2. 调用 `present_files` 打开 `$student_copy`，目标是为了用户能在侧边栏看到修改的过程。
3. 拉 snapshot 并导出工作面，同时留一份导出原稿 `student_restructure.md.export.bak` 作为后续校验的基线：

   ```bash
   request_id="<本次请求的 request_id>"
   paper_dir=$(sed -n '1p' "/tmp/paper_dir_${request_id}.txt")
   skill_root=$(sed -n '2p' "/tmp/paper_dir_${request_id}.txt")
   student_copy=$(sed -n '3p' "/tmp/paper_dir_${request_id}.txt")
   python3 "$skill_root/scripts/export_restructure.py" \
     --output-dir "$paper_dir" \
     --student-source "<input_manifest.student.path>" \
     --student-copy "$student_copy"
   ```

   `--student-source` 省略时取 `input_manifest.student.path`，`--student-copy` 省略时按原文件名加 `_排版后` 落在 `$paper_dir`。副本已存在时默认复用，要重来加 `--force-copy`（脚本会先关掉该路径的编辑器实例，再从 `student-source` 覆盖磁盘后重新打开，避免仍读到内存里的成品）。

### 无学生稿

这条路径要模型自己调编辑 MCP（有学生稿时全部由脚本完成，不用手调），规则只在这里适用：

- 文档编辑类 MCP 工具（`create_doc`、`doc_*`、`save_file`、`get_pool_status` 等）一律走 `workbuddy-local-office-edit` skill 自带的 `edsdk.py`：先 `python3 "$edsdk" schema <工具名>` 查参数，再 `python3 "$edsdk" call <工具名> --json '{...}'`，不凭记忆填参数。`$edsdk` 由技能列表里 `workbuddy-local-office-edit` 的 `SKILL.md` 路径推导：取该目录下的 `edsdk.py`，用绝对路径调用，不依赖 cwd。
- `present_files` 是宿主工具，不在 `edsdk.py` 里，直接调用。它是异步打开：返回后马上查 `get_pool_status` 可能未命中，隔 1 秒重查，最多等 5 秒；5 秒内仍没有再按 `doc-editor` 的未命中流程处理，不要直接 `open_file`。
- `file_id` 只从 pool 取：`python3 "$edsdk" call get_pool_status --json '{"file_path":"<绝对路径>"}'`，取 `editors[]` 里对应那条的 `file_id`（`create_doc` 建的文档可能是 `new_doc_` 开头，不必是 UUID 形态）。
- 编辑和保存都显式带 `file_path` 绝对路径，且与注册时字符串完全一致。

步骤：

1. 调 `create_doc` 建空白文档，再 `save_file` 到 `$student_copy` 的绝对路径，让产物落在 `$paper_dir`。此后一直用这次的 `file_path`。
2. 调用 `present_files` 打开 `$student_copy`，目标是为了用户能在侧边栏看到修改的过程，再按上面的规则轮询 `get_pool_status` 拿 `file_id`。
3. 在 `$paper_dir` 新建空白 `student_restructure.md`，按本文档的写法写全文。
4. 写完后把 Markdown 插入这份学生副本。顺序不能乱，`para_idx` 要等插入后重新拉取才算数：

   1. 插入前用 `doc_get_last_operable_pos` 取 `idx`，不要手猜；
   2. 用 `doc_insert_markdown` 插入。正文很长时传文件地址，不要把整篇塞进工具参数；
   3. 正文插入完成后，如有需要再对公式位置逐个调 `doc_insert_math`——Markdown 插入不带公式（从后往前插入避免idx偏移）；
   4. `save_file` 仍保存到 `$student_copy`。

两条路径在 `student_restructure.md` 准备好后合流。模型随后只读：

- `paper_spec.json`
- `student_restructure.md`

从导出工作面、写回、copy 到改字写回必须使用同一个学生副本编辑器实例；中途关闭、重开或覆盖文件后，所有 id 和 live range 失效（见 [SKILL.md](../SKILL.md) 执行纪律），必须重新拉取并导出工作面。

导出 `student_restructure.md` 后是模型第一次看到学生正文：若与 spec/模板在学校、学历层次、论文类型等上明显冲突，先向用户确认材料是否正确再改内容；这与本任务内一路做到底、不回改 spec 不冲突。

## 2. 只读边界

本任务不得重新读取：

- 原始模板；
- 原始格式规范；
- `template_brief.txt`；
- 学生稿的现有格式；
- 上一任务的分析过程。

`paper_spec.json` 已冻结。本任务发现 spec 不足、矛盾或样本 / 复制区不可执行时，按 [SKILL.md](../SKILL.md#规范冻结与返工) 处理：跳过那一项、其余照常做完，并记下留给交付说明。

## 3. 学生稿 Markdown 介绍

Markdown 表达了学生副本的全部可见正文和结构。学生稿里的每个段落、表格、图片和公式都是一个块，每个已有块前面有一行锚点：

```markdown
<!-- paper:p para_idx=17 id=ABCD kind=paragraph -->
摘要正文……
```

`para_idx` 是写回时的对齐键，`kind` 是块类型，两者都不能改；`id` 原样保留供脚本定位。

工作面只暴露客观结构事实：有哪些块、什么类型、可见文字是什么、顺序如何。学生当前的标题层级、样式名、字体字号一律不导出，也不要试图从别处取。

### 块形态

块按类型导出成不同形态，能做的改动也不同：

| 块 | md 形态 | 可做的改动 |
|----|---------|------------|
| 纯文本段 | 锚点 + 正文；脚注锚点写成 `[^fn:id]` | 改字、拆段、合段、整块移动、删除 |
| 含公式段 | 锚点 + 正文，公式位置写 `[math:n] latex` | 拆段、合段、整块移动、删除；见下面的公式规则 |
| 空段 | 锚点 + `kind=blank` | 整块移动或删除 |
| 简单表 | 锚点 + Markdown 表 | 整表移动、删除；改单元格文字、增删完整行列 |
| 图片、文本框 | 锚点 + `⟦P{n}⟧` 原子 token | 只能整块移动或删除 |
| 复杂表（含合并单元格或各行格子数不一） | 锚点 + `⟦P{n}⟧` + 紧跟的 `<table>` | 整块移动、删除；改格内文字（结构不能动） |

通用规则：

- 锚点必须来自导出，每个只能出现一次，不能伪造、不能改 `para_idx` 和 `kind`；
- 拆段时原锚点留给第一段，新拆出的段不加锚点；
- 合段时只保留一个作为写回目标的锚点，其余原段按删除处理；
- 新建普通段落直接写 Markdown 文本，不加锚点；
- 原子 token 必须连同所在块一起移动，不能改写 token 内容，也不能伪造新 token。

表格的边界：

- 简单表指没有合并单元格的矩形表，只有这类才导出成 Markdown 表；
- 可以改单元格文字、增删完整行列，不能合并或取消合并单元格；
- 含合并单元格的表（复杂表）是原子对象：整块移动或删除，不能改行列结构、不能增删或合并格子；
- 复杂表 token 后面紧跟 `<table>`（一个 `<tr>` 一行，`colspan` / `rowspan` 表示合并），格子里的**字可以改**，写法和 `student_fill.md` 的 `format=html` 表完全一样（见 `copy-content.md` 的「md长什么样」一节）：`↵` 分隔格内多段（段数不能改，不要的段把字删空）、`<br>` 是软回车（只能删不能加）、字面的 `&` `<` `>` 写作 `&amp;` `&lt;` `&gt;`、`⟦…⟧`（如格内图片）原样保留；
- 格内带文本框 / 形状的格子在展示里带 `[^tbN]`，这类格子只读，`[^tbN]` 不能删；
- 展示行不改就不会写回；整段删掉展示行等于没改，不会删表（要删表，整块删除锚点和 token）；
- `<table>` 必须紧跟 token 行、中间不能有空行，否则后半截会被当成新写的段落并被拒绝；`</table>` 之后同理，表题等文字要空一行再写，不能直接接在 `</table>` 下一行；
- 新建简单表直接写无锚点的 Markdown 表，第一行是表头、第二行是分隔行；
- 固定结构表优先从 Word 整块 copy，不要用 Markdown 重造。

公式的边界：`[math:n]` 是一个 OMML 对象的引用，和 `⟦P{n}⟧` 一样必须原样保留；token 后面跟着的 latex 只是给模型看的，改它不会生效。但**含公式的段是普通段，不是原子块**，所以：

- 可以把公式从正文大段里拆出来单独成段；
- 可以把紧随其后单独成段的编号合回公式段，直接拼接成 `[math:3] … （3.1）`，中间不要额外加空格；
- 不能改写含公式段的其他可见文字，改了不会生效；
- 不能把后面的公式段并进前一段；
- 要新增公式时，在正文插入完成后另行插入，不能在 Markdown 里造 token。

### copy component

需要整体复制的 component 写占位：

```markdown
<!-- paper:copy component=cover binding=cover-copy -->
```

- 占位独占一行，上下各留一个空行；它是点标记，不拥有下面的正文。
- `component` 必须存在于 spec，且 `render.strategy=copy_region`。
- `binding` 必须是该 component 唯一生效的 `copy_region` binding。
- 学生稿原有的同类区域应在同一次修改中删除，避免重复。
- **删除之前先把字段值取出来**（题目、姓名、学号等只存在于学生原封面里），规则见 [copy-content.md](./copy-content.md) §1。
- 写回时由脚本执行 Word 区域复制；模型不用 Markdown 重造。

spec 里任何 component 声明了 `values[]`（不管走 copy 还是 compose），或存在 `render.strategy=copy_region` 的 component，都要读 [copy-content.md](./copy-content.md)：在改 Markdown 之前把值取齐写进 `component_values.json`（页眉页脚的动态值只从这里取，漏取等于交付一个缺内容的页眉），有 copy 区域时还要填占位、删说明框。两者都没有时不要预读该文档。

### 新页意图

component 必须另起一页时，在其首个可见文本块前写：

```markdown
<!-- paper:start-new-page component=abstract-zh -->
```

role 声明 `layout.start_new_page=true` 时，在该 role 的**每个实际实例**前写：

```markdown
<!-- paper:start-new-page role=heading-1 -->
```

目标同时是 component 起点和 role 实例时可以合写：

```markdown
<!-- paper:start-new-page component=main-body role=heading-1 -->
```

这里只记录语义意图，不直接插入分页符。最终由 `student_layout.json` 决定使用分节还是段前分页。

- 标记独占一行，紧跟在目标文本块之前，它自己不拥有正文；
- 目标必须是有可见文字的段落，不能标在空段、表格、图片或 copy 占位上；
- 同一个 component 只标一次。
- 论文开头那个 component（`order` 最小的一个）不必标：文档开头本身就是新页，排版阶段按文首解析，不会插入分页符。标了也照常接受。
- `copy_region` component 同样不必标：复制回来的整块自带分节和分页。
- role 级规则必须逐实例标记，不能只在正文第一章标一次；例如有 6 个 `heading-1` 就必须有 6 条带 `role=heading-1` 的意图。
- `component` 与 `role` 属性没有书写顺序要求；执行器按属性名解析。
- 此处只声明“必须从新页开始”，不决定是硬分页还是 OOXML 分节。

### 脚注与尾注

正文里挂锚点，文末挂 sidecar，两侧用脚本导出的稳定 id 配对：

```markdown
<!-- paper:p para_idx=42 id=ABCD kind=paragraph -->
本文采用双盲评审[^fn:0000bd]，样本来自 2023 年问卷[^en:0000c2]。

<!-- paper:footnotes -->
[^fn:0000bd]: 详见附录 A。
[^en:0000c2]: 数据集编号 DS-2023-07。
```

- **删除注**：正文锚点和 sidecar 那一行同时删掉，不能只删可见上标；
- **改注正文**：只改 sidecar 那一行，id 不变；
- **新增注**：在要挂注的可见字后面写 `[^fn:新id]`，并在 sidecar 补一行；
- **移动**：整段搬移时锚点跟着段走；
- `<!-- paper:footnotes -->` 是 sidecar 区的分隔标记，不是正文段，不能拆合或当段落编辑；
- separator 是 Word 的分隔线，不是脚注正文，不出现在工作面，也不能绑定 role。

## 4. 内容处理顺序

先读取 `paper.paper_type`、`topic_requirement`、`task_requirement` 和 `global_content_requirements`，确定整篇论文的内容边界与用户授权，再处理 component 和 role。

### 4.0 改动范围

role 的 `content.text_requirement` 管的是"这个 role 该写成什么样、允许改到什么程度"，用户授权管的是"这一轮准不准改"。两者取交集，用户授权更小时以用户为准。

**用户说"只排版""不改正文"，或者压根没提内容改写时**，边界是不增删、不改写学生表达的实质内容，不是禁止调整结构。下面这些都属于套版整理，照做不算改正文：

- 拆开过长段落、合并被误拆的连续段落；
- 把公式从正文里独立成段；
- 调整标题、图表、公式等块的位置；
- 去掉将由 Word 样式自动生成的手写章号、节号和 `[n]` 前缀；
- 补 spec 要求的必需标题、修改标点符号、`关键词` / `Keywords:` 等固定标签和固定结构。

**字数上下限、摘要该包含哪些内容这类约束，默认只检查并在交付时反馈，不自行改写学生正文。** 超限就如实说"中文摘要 480 字，规范要求 300 字以内"，不要替他删。

**用户明确提了内容要求时，只在他指定的范围内动手**，例如"把摘要扩写两句并满足模板字数"——那就只改摘要，其余正文仍保持原文。没有被授权的部分不因为"顺手"一起改。

无稿路径不受这条限制：没有学生表达要保护，按 spec 生成即可，但仍不得虚构身份信息、实验数据、引用和结论。

### 4.1 component 完整性与顺序

按 `paper_spec.components`：

1. 过滤本次不适用的可选 component；
2. 检查 required 与 repeat；
3. 补齐缺失 component；
4. 删除明确多余的 component（涉及学生内容的，按 §4.5 先问用户，不能直接删）；
5. 按 `order` 调整顺序；
6. 写 copy placeholder 和新页意图。

### 4.2 role 内容要求

每个 role 的要求都在 `content.text_requirement` 这一段话里：该写什么、固定文字是什么、缺失时生成还是询问用户、这个 role 特有的改写边界。逐条对照学生稿执行，留空表示没有额外要求。

没有明确改写授权时，保留学生的实质观点、数据和结论。允许调整标题、固定标签、位置和不改变原意的段落拆合。

**参考文献著录格式**：参考文献 role 的 `text_requirement` 写了著录细则时（例如英文作者姓全大写、名缩写、标点、文献类型标识），逐条参考文献对照执行。这是格式整理，不是改写正文，「只排版」时也要做。

### 4.3 有稿与无稿

- 有稿：检查、补齐和整理已有内容。
- 无稿：从空白 Markdown 生成 spec 要求的结构和正文。

生成内容不得虚构身份信息、实验数据、引用或研究结论。`text_requirement` 要求缺失时询问用户的（封面各项信息尤其如此），先问再写。没有题目或大纲时先向用户取得，不要编一套完整论文冒充可提交稿。

从空白稿生成时，Markdown 只承载结构和文字：

- `#` / `##` / `###` 对应各级标题；章号节号不写进标题文字，由 spec 声明的 Word 自动编号生成；
- 不要用 `1.` / `-` 列表冒充标题；
- 目录只写标题一段，条目由排版阶段生成；
- 关键词一行，参考文献每条一段，简单表用 Markdown 表；
- 段落之间空一行即可，不要用连续空行、分页符或 `<br>` 模拟版面；
- 公式在正文插入完成后另行插入，不要用 Markdown 伪造。

正文很长时用文件地址传给插入工具，不要把整篇塞进工具参数。

### 4.4 旧版面痕迹

学生稿带过来的旧目录、手写编号、分页符、分节符和格式都按下面三类处理，不要让旧版面进成品。

**删掉**

- **旧目录**：`field_pageref` 标记的域结果段和手打的目录条目都整段删除，条目由排版阶段重新生成。留着 `field_pageref` 段会直接卡住写回（校验器报 ERROR），所以别只改文字不删段；这一段本身是「目录」标题、要留作普通标题时，先把锚点上的 `field_pageref` 去掉再改写。
- **图表题的叠号**：手写号写法多样（`图3-1`、`图 3-1`、`图3.1`、`Fig. 3.1`、`表 3-2`，后随空格 / 冒号），一个题里可能叠多套（「图3-1 图 3-1 xxx」），整串处理，不能只删第一套。删还是留只看 role 的 `text_requirement`：写「自动编号、题文不写号」就全删；写手写编号规则就只留一套正确号（见下面「手打图表号要核对」）。
- **手写编号**：删掉可见文本里的手写章号、节号、"图1-1""表3-1"这类图表号和 `[n]` 前缀。成品编号由 spec 决定，role 迁移模板编号来源时 role 里本来就没有 `numbering_*`，所以别把"没看到 `numbering_*`"当成"这处编号不用管"。只有 `content.text_requirement` 明说保留手写编号的（例如"续图题""续表题"，模板里本来就没有 `numbering=`、编号是手打的）才原样留着。两种情况都不要自己往标题、图表题里补编号。
- **手打图表号要核对**：`text_requirement` 写的是手写编号规则时，按它逐个核对图题、表题的号，对不上最终位置（章节被删、挪、重排）就直接改文本，正文引用（"见图3.1"）跟着改。规则是章号.序号时，号 = 所在章号 + 该章内第几个图 / 表（英文题、续表题沿用同一个号）；分隔符和前缀以 `text_requirement` 里写的示例为准（`图3-1` 就不能改成 `图3.1`）。

**补齐**

- **图表配套结构**：`text_requirement` 要求「每张图（表）都要有」或写明位置 / 中英成对时，对每个图表逐个核对：
  - 「图」包括图片、Word 图表（柱状图等）和绘制图形，即工作面里所有 `⟦P{n}⟧` 图形块；
  - 中文、英文图题是两个 role，分别核对，缺哪段补哪段；已在错误一侧的是挪位置，不新增；
  - 编号：自动编号的 role 题文不写号，手写编号的 role 按 `text_requirement` 示例写号；
  - 题文要写真内容：中文题文依据所在章节和正文对该图的描述来写，英文题文翻译中文题文、术语与摘要保持一致；依据不足或翻译拿不准时问用户；
  - 补的段不加锚点，交付说明列出补了哪些、依据是什么；配套段在文本框 / `[^tbN]` 里只读时，记入交付说明，不新建重复段。
- **重复内容**：同一图下紧邻、去号后文字完全相同的多段内容，只留带锚点的第一段，其余删除。中文图题与英文图题文字不同，不算重复。
- **目录标题**是必备结构：`student_roles.json` 里必须有且只有一段标成 spec `document.toc.title_role_id` 指向的 role（预设里是 `目录标题`），否则排版阶段会直接拒绝执行——它靠这一段定位 `insert_toc` 的落点。学生稿没有目录标题段时在本任务补一段。

**不用管**

- **跨页表格续页不重复表头**：这是 Word 的「标题行重复」行属性，现有工具没有（`doc_set_table_properties` 无此参数），做不到，记入交付说明。不要手工复制表头行或拆表模拟，分页位置排版后才定。
- **旧分页符**不出现在工作面上，也不需要你处理：写回器会一并清掉。另起一页用 `paper:start-new-page` 重新决定，工作面里的空段一律当普通留白段看。
- **分节符**不在本任务处理。
- **格式**不用管，也别用空格、空行、Markdown 粗体或手写分页去模拟它；字体、字号、缩进、行距、页边距和页眉页脚都归排版阶段。

### 4.5 删除学生内容前先问用户

**会让学生内容从成品里消失的删除，写回前都要先问用户**：删字，以及涉及学生内容的"多余 component"，以及部分你不确定的正文编辑。（删除不会导致学生原内容丢失，我们是在副本上更改）

不用问：空段；旧目录和手写编号（§4.4）；重复图题（§4.4）；合段拆段后并走的原文。

时机：校验通过后、`apply_restructure.py` 之前（写回一执行就改了 Word）。所有待删项合并成一次提问，每项写清位置、前几十个字和一句理由，给三个选项：

```text
以下内容我判断与论文规范无关，请决定怎么处理：
1. 「作者备注：此处待补充实验……」
   ① 删除
   ② 不删除，放在论文末尾，由您自行处理（不套格式）
   ③ 用户自行填写
```

用户选②：整块原样移到工作面最后，不改字。后续不套格式；交付说明列出"放在文末，需自行处理"
用户选③：按用户要求操作，后续尽可能按普通内容绑定 role

## 5. 校验工作面

改完整份 `student_restructure.md` 后先跑校验器，再写回。这是写回前的硬性门禁：

```bash
request_id="<本次请求的 request_id>"
paper_dir=$(sed -n '1p' "/tmp/paper_dir_${request_id}.txt")
skill_root=$(sed -n '2p' "/tmp/paper_dir_${request_id}.txt")
python3 "$skill_root/scripts/validate_restructure_md.py" --output-dir "$paper_dir"
```

它把编辑稿和导出原稿 `student_restructure.md.export.bak` 对齐，结论写进 `restructure_check.txt`。

- exit 0：可以写回；
- exit 1：ERROR 全部修完再重跑，不得带着 ERROR 写回。

无稿路径没有导出原稿，校验器按"工作面不应出现锚点"处理，仍然检查 copy 占位、新页意图、脚注和表格。

WARN 是需要模型确认的选择，不是错误，典型几条：删掉的块超过一半、copy 占位重复或紧贴正文、同一个 component 标了两次新页意图。逐条确认是有意为之还是漏改。

## 6. 写回学生副本

校验通过后一次性写回，copy placeholder 在本次写回中完成复制：

```bash
request_id="<本次请求的 request_id>"
paper_dir=$(sed -n '1p' "/tmp/paper_dir_${request_id}.txt")
skill_root=$(sed -n '2p' "/tmp/paper_dir_${request_id}.txt")
student_copy=$(sed -n '3p' "/tmp/paper_dir_${request_id}.txt")
python3 "$skill_root/scripts/apply_restructure.py" \
  --output-dir "$paper_dir" \
  --student-copy "$student_copy"
```

脚本自己会先跑一遍校验器，ERROR 不为零就停在写回之前，不动 Word。`--dry-run` 只做对齐检查，用来确认 copy 占位能不能落位。`--skip-validate` 只在调试时用。

写回成功后脚本重新拉取学生副本，按新契约重建 `student_brief.txt` 和 `student_roles.json`，排版阶段直接用。写回失败时停止，不进入排版阶段。

第一轮写回只执行一次（有 copy 区域时，另有一轮改字写回 `--fill`，见下节）。没有正文 / 结构变化、没有 copy、也没有新页意图时可以跳过写回，但导出步骤不产出 brief 和骨架，此时要手动跑 `rebuild_student_surface.py`（见 §7）。

### 有 copy_region 时，写回之后还有后续步骤

`apply_restructure.py` 只把模板区域整块复制过来，**复制进来的还是模板占位文字和填写说明框**。写回成功后脚本自动导出改字工作面 `student_fill.md`，填占位、删说明框，再跑 `apply_restructure.py --fill`，见 [copy-content.md](./copy-content.md) §2、§3。

### 写回失败怎么恢复

写回是一串有副作用的 MCP 调用，中途失败时学生副本已经改了一半，**旧的 `para_idx` 和 `para_id` 全部失效**。脚本会自己收拾现场：

- `student_restructure.md` 按当前 live 文档重新导出，这是唯一有效的基线；
- 你写的那份留在 `student_restructure.md.authored`，保持你的写法（`paper:` 标记、`[math:n]`）。

恢复步骤：**对照 `.authored` 逐条看哪些改动还没落地，把它们重新做到新导出的工作面上**，再跑一次校验和写回。

三件不能做的事：

- 不要把 `.authored` 整份覆盖回 `student_restructure.md`——里面的锚点指向失败前的坐标，覆盖上去等于拿废坐标重来；
- 不要拿失败前的 `para_idx` 直接重试 apply；
- 不要把学生副本关掉重开来"重置状态"——重开会换编辑器实例，反而要再走一遍导出。

报错里出现"学生稿不在当前 editor_sdk pool"时，说明副本被关掉或被覆盖过，编辑器实例已经不是原来那个。这时不能重试 apply，要从 `export_restructure.py` 重新开始：重新打开副本、重拉 snapshot、重新导出工作面，再按上面的办法把改动做回去。

## 7. 重新拉取

**写回成功后由 `apply_restructure.py` 自动完成第一次重拉，不用另跑脚本。**有 copy_region 时，改字写回 `apply_restructure.py --fill` 成功后会自动再重拉一次（见 [copy-content.md](./copy-content.md) §3）。**只有在这两个入口之外用 MCP 改过学生副本，或跳过了写回**，才需要手动跑 `rebuild_student_surface.py`（改过副本的要先 `save_file`）。

重拉由 `rebuild_student_surface.py` 完成，会覆盖 `student_content_snapshot.json`、`student_brief.txt`，并按最新结构生成 `student_roles.json` 骨架。写回前的段落坐标全部失效，排版阶段只能使用最新 brief / snapshot 中的坐标。

`student_brief.txt` 只写客观结构事实：按文档顺序排列的段落、表格、图片、单元格、脚注尾注和已复制区域标记，不含任何学生当前格式属性。本任务生成它，但不读它（字段由任务三文档说明）。

## 结束检查

- Markdown 已成功写回；有 copy 区域时改字写回 `apply_restructure.py --fill` 也已 exit 0（细则见 [copy-content.md](./copy-content.md) 结束检查）；
- `student_brief.txt` 来自写回后的学生副本；
- `student_roles.json` 与最新 brief 对齐且没有沿用旧 role；
- spec 有 `values[]` 时：实例值已取齐并写进 `component_values.json`（取值规则见 [copy-content.md](./copy-content.md)）；
