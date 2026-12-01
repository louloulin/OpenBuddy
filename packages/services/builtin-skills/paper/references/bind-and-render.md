---
description: "任务三：按最新学生 brief 绑定 role 与 layout，并依据 paper_spec 一次性完成 Word 排版。"
---

# 绑定并排版

目标：把最新学生文档绑定到 `paper_spec.json`，再一次性执行排版。

本任务不修改论文的可见正文和结构，`paper_spec.json` 也已冻结。发现问题（spec 缺 role、样本 / 复制区不可执行、正文结构不符合 spec、绑定填错）按 [SKILL.md](../SKILL.md#规范冻结与返工) 处理，不在本任务里打补丁。

学生对象找不到对应 role 时：spec 真的漏了就把 `role_id` 留空、继续排版（它们的格式保持学生原样），并把这些对象和缺失的 role 逐条登记进交付说明，不能只保持原样而不登记；学生缺 spec 要求的块（如目录标题）或多出内容，属于结构不符合 spec，回任务二处理（删学生内容要先问用户，见 [revise-content.md](./revise-content.md) §4.5）。`role_id` 留空也用于 spec 明确要求保留原格式的对象。

## 输入

- `paper_spec.json`
- 最新 `student_brief.txt`
- 与最新 brief 对齐、从内容写回阶段带来的 `student_roles.json`（`role_id` 仍为空，本任务 §2 填好后再排版）
- 学生副本

## 输出

- 填好的 `student_roles.json`
- `student_layout.json`
- `role_style_map.json`
- 排版后的学生副本
- `apply_brief.txt`

沿用已有工作目录和学生副本，不新建也不重新生成 `request_id`（变量取法见下面 §6 的命令）。

## 只读边界

本任务允许读取：

- `paper_spec.json`
- 最新 `student_brief.txt`
- `student_roles.json`

本任务不得重新读取：

- 原始模板和格式规范的可见内容；
- `template_brief.txt`；
- `student_restructure.md`；
- 前两项任务的分析过程。

执行器按 spec 里的来源、样本和复制区使用源文件，模型不重新解释源文件。

## `student_brief.txt`

纯文本，按文档顺序列出内容写回后的学生稿。

`## blocks` 每行一个块，tab 分隔：

- `para_idx`：全文块序号，从 0 开始，表格占一个号；这是本任务所有坐标的唯一依据；
- `para_id`：当前打开实例内的段落 id；
- `text`：可见文字；图片和公式显示为 `[image]` / `[math]`。

可选标记：`blank`、`image`、`math`、`table`。表格行另给 `table_idx`、`rows`、`cols`、`table_id`，随后 `r{行}c{列}` 子行显示单元格文字。`## footnotes` / `## endnotes` 按 `note_id` 列出注正文，不占 `para_idx`。`## copy_regions` 标出内容写回阶段复制产生的区域，本任务据此跳过重复套样式。

它没有的东西同样重要：

- 没有 `## sections`。学生稿的旧分节不是依据，目标分节由 `student_layout.sections` 重建。
- 没有 `heading_level`、`pstyle` 和任何格式属性。学生当时怎么排的不参与绑定判断，role 归属只看 spec 和可见文字。

写回前的坐标全部失效，只能用这一份。关档、覆盖文件或重新打开后必须重拉。

## 1. `student_roles.json`

`student_roles.json` 镜像最新学生 brief 的可绑定对象，只增加实例到 role id 的映射：

```json
{
  "schema_version": 1,
  "blocks": [
    {
      "object_id": "p-000017",
      "type": "paragraph",
      "para_idx": 17,
      "text": "摘　要",
      "role_id": "abstract-title",
      "runs": []
    }
  ],
  "images": [],
  "footnotes": [],
  "endnotes": [],
  "copy_regions": [],
  "page_start_intents": [
    {
      "intent_id": "page-start-0",
      "component_id": "main-body",
      "role_id": "heading-1",
      "target_text": "第一章 绪论"
    }
  ],
  "component_values": {}
}
```

- `object_id`、`para_idx`、run、cell 和 note id 来自最新 brief，模型不得自造。
- `role_id` 引用 `paper_spec.roles[].id`，空字符串表示不处理。
- `copy_regions[]` 由内容写回脚本记录，描述 component id 和 copy 后学生区域。
- `page_start_intents[]` 是必须逐条消费的源意图；`component_id` / `role_id` 原样保留声明来源。
- `component_values` 是本任务的只读输入：内容写回阶段取到的实例值（论文题目、作者等）由脚本在重拉阅读面时从 `component_values.json` 并进来，spec 里页眉页脚的 `value_ref` 和占位替换从这里取值。本任务只往同一份 JSON 里填 `role_id` 和其他映射字段，`component_values` 原样保留，不改写、不代填；声明了但值是空的，排版会跳过那个片段并记进 `apply_brief`，不要自己去学生正文里取值补上。

## 2. 绑定 role

对照最新学生 brief，把段落、字符片段、表格与单元格、图片、脚注和尾注绑定到 `paper_spec.roles`。约束：

- 只能使用 spec 已定义的 role；
- 整体复制区域内部不重复套普通 role 格式；
- 同一对象只绑定与其层级匹配的 role；
- 不创造学生文档中不存在的 role。

### 判据

判断一个对象属于哪个 role，依据是它落在哪个 component、可见文字是什么，以及 spec 对该 role 的 `content` 描述。

不能用的判据：

- 学生稿原有的标题层级和样式名——brief 里没有，也不该有；
- 手写章号、节号前缀——内容写回阶段已经删干净了，`1.2`、`第三章` 这类前缀不会再出现；
- role 的名字读起来像什么。

### 段落与字符

拆不拆由 spec 决定，不由学生稿当前的 run 切分决定：spec 只给该段定义了段落 role 就只绑段落；spec 另外定义了配套的 `kind=character` role，就把段内片段逐个绑到字符 role，不能因为学生段当前只有一个 run 就省略。判定依据见 [paper-spec.md](./paper-spec.md) 的「段落 role 与字符 role」。

拆 run 的段**只绑字符 role 即可**，段落 `role_id` 可以留空：执行器按字符 role 在模板里的样本段补上对应的段落 role（例如「关键词：」「日常抵抗；个性表达」分别绑标签、内容字符 role，段落自动按关键词段落 role 排）。显式写了段落 `role_id` 时以写的为准。补不出来（这些字符 role 在模板里没有共同的段落样本）或反过来段落 role 配有字符 role、段内却一个 run 都没绑，契约检查都会给 WARN。

自定义 run 的文本必须按顺序完整拼回原段可见文本；run 坐标由后续脚本计算，模型不手写绝对 range。学生原稿已有的零碎 run 切分不是语义证据，默认忽略。

### 表格

- 表对象绑定 `kind=table` 的 role；
- 单元格绑定 `kind=cell` 的 role；
- 表题是普通段落 role，不代替表对象 role；
- 表 role 与 cell role 使用不同 id，不能让一个 role 同时绑定两种对象；
- copy region 内的复杂表格保持未绑定。

### 图片、脚注和尾注

- 图片只在 spec 有 `kind=image` role 且存在可执行格式来源时绑定，否则留空保留；
- 脚注与尾注使用各自集合中的稳定 note id，不占正文 `para_idx`；
- 正文中的脚注引用符不绑定 role。
- note separator 留空，不套正文样式。

### 未识别对象

没有对应 role 或 spec 要求保留原格式时，`role_id` 留空。

复制区域是其中最常见的一类：`student_brief.txt` 的 `## copy_regions` 标出的段落、表格和图片，`role_id` 全部保持空串，**这是正确终态，不要补绑**。它们的格式跟着复制一起从模板带过来了，执行器按 `copy_regions` 整块跳过套样式；`copy_paste_para_idx` 是脚本预填的复制落点记录，不是待办事项。

## 3. `student_layout.json`

`student_layout.json` 把 spec 中的抽象 component 和 section 映射到这份学生文档：

```json
{
  "schema_version": 1,
  "sections": [
    {
      "section_id": "front-matter",
      "para_span": {"start": 0, "end": 32}
    }
  ],
  "page_starts": [
    {
      "intent_id": "page-start-0",
      "para_idx": 17,
      "role_id": "abstract-title",
      "target_text": "摘　要"
    }
  ],
  "copy_section_actions": []
}
```

`paper_spec.json` 保存抽象规范，`student_layout.json` 只保存这份学生文档的具体坐标：哪段属于哪个 section、哪些段另起一页。页面设置、页眉页脚、目录配置都由 spec 决定，layout 里写了会被忽略（WARN）；`section_props`、`hard_page_breaks`、`unmatched_sections` 这类内部字段写了契约检查直接报错。

只有一种情况要额外写顶层 `"even_and_odd_headers": true`：spec 里整节手写了页眉页脚（不是沿用模板），而且要求奇偶页页眉不同。沿用模板的节跟着模板走，不用写。

### `sections[]` 字段速查

| 字段 | 必填 | 写法 |
|------|------|------|
| `section_id` | 是 | 指向 `paper_spec.document.sections[].id`。同一个 id 只能出现一次，除非该 spec section 声明了 `repeat_for_role_id` |
| `instance_id` | 可重复 section 必填 | 本文件内唯一的实例名，例如 `chapter-sec-3` |
| `para_span` | 是 | `{"start": a, "end": b}`，最新 `student_brief.txt` 的 `para_idx` 闭区间，`a <= b`。各 section 不得重叠，按 `start` 递增连续覆盖全文。表格也占 `para_idx`，节可以从表格开始（如封面表）|
| `start_type` | 否 | 不写，继承 spec section（spec 也没写时第一条 `continuous`、其余 `new_page`） |

"某个 section 对不上模板节"只能回规范编译阶段在 spec 里修，`student_layout` 里补不了。

### section 映射

- 每个 spec section 映射到一段连续学生范围；
- section 边界按 component 语义划分，不沿用学生稿旧分节；
- 页面属性、页眉页脚和页码都从 spec section 取；
- 同一版面规则下的连续 component 共用一个 section；但 spec section 声明了 `repeat_for_role_id` 时，必须按该 role 的每个实例展开，不能把章级节合并回一个 `main-body` 节。

可重复 section 的学生映射示例：

```json
{
  "section_id": "main-body-chapter",
  "instance_id": "main-body-chapter-3",
  "para_span": {"start": 87, "end": 121}
}
```

- `instance_id` 在本份 `student_layout.json` 内唯一；
- `para_span.start` 必须正好绑定 `repeat_for_role_id` 指定的 role；
- 每章只是换页而不是换节时，不展开 section，改由 `page_starts[]` 产生段前分页。

按章重复的 section：章标题 role 的每个实例既要出现在 `page_starts[]` 里（role 声明了 `start_new_page`），也要是一条 `sections[]` 的 `para_span.start`，少一边都会在动 Word 前报错。不会因此分两次页：节起点自己就换页，段前分页只加给不在节起点上的意图。

### copy 分节

copy 带回的分节符和页面属性怎么处置（`preserve` 保留来源的节界和页面设置 / `rebuild` 删掉节界按 `student_layout.sections` 重建），由 spec 的 `components[].render.section_action` 决定，本文件不用写（`copy_section_actions` 留空数组）。

**`preserve` 的硬性前提：该 copy 区域必须自己占满一个 spec section。** 对不上时执行器在动 Word 前就中止，不会留下半截分节。所以模板里"成果页 / 声明页 / 致谢页"这种各自独立成页的区域，spec 里要拆成各自的 section，不能合并成一个 `back-matter`；copy 区跨了两个 spec section 同理。学生副本改过字后要先重拉阅读面（见 [revise-content.md](./revise-content.md) §7），否则坐标过期会让这一步失败。

### 新页意图

`student_roles.page_start_intents[]` 必须逐条落到 `page_starts[]`，不能只保留空数组。每条字段：

- `intent_id`：原样复制源 intent 的稳定 id；每个源 intent 恰好出现一次，不能新增、遗漏或重复；
- 源 intent 带 `role_id` 时，`page_starts[].role_id` 必须与它一致；不能在本任务把某章意图改绑到另一类标题；
- `para_idx`：对照最新 `student_brief.txt` 回填目标段的最终坐标，不能沿用内容写回前的旧坐标；
- `role_id`：目标段在 `student_roles.blocks[]` 中已经绑定的段落 role；必填，且必须与同一 `para_idx` 的 `role_id` 完全一致；
- `target_text`：保留源 intent 的目标文字，供执行器校验坐标没有绑到同名或相邻错误段。

目标是分页 section 的起点时由 section 满足，否则转为段前分页，一个意图只满足一次。脚本在动 Word 前检查：intent 是否逐条消费、坐标是否合法、role 是否一致；role 声明了 `start_new_page=true` 时还会反查它的每个学生实例是否都有 intent，漏掉任意一章都会失败。`continuous` 和 `new_column` 不满足新页意图，不要按文本长度猜分页。

### 目录与页眉页脚

目录标题绑它的 role（自身 `outline_lvl=9`），目录条目由执行器生成，不从学生旧目录文本里绑；收录几级由 spec 的 `document.toc` 和各标题 role 的 `outline_lvl` 决定。页眉、页脚、页码也完全由 spec 的 `header_footer` 决定（没写就按模板节推导），本任务不写；页眉里的实例值只读 `component_values`，不去学生正文里取。声明了但值是空的、STYLEREF 引用的 role 在学生稿里没有实例，对应片段会被跳过并写进 `apply_brief.txt`，其余照常排版。

## 5. 排版时执行器怎么处理 role

模型不用做这一步，只用知道结果，判断 `apply_brief.txt` 里的跳过项是否合理：

- role 的格式由 spec 的 `format.strategy` 决定：`sample` 拷模板样本、`table_style` 迁模板表格样式、`explicit` 只用 `properties`、`preserve` 保持学生原样；没有可执行格式的保留学生格式并记录跳过。具体语义见 [format-properties.md](./format-properties.md)；
- 整表只取一种来源（`sample` > `table_style` > explicit `table_style`），不合并；样本 `width_pct` 只设置表总宽，不改学生表的列宽比例；表头、表体的水平对齐和文字格式由 `kind=cell` role 另行套用；
- 脚注、尾注样式套到 note 正文，不套正文里的引用符和 separator；`note_num_fmt` 只比对不执行（见 [format-properties.md](./format-properties.md) §脚注与尾注）；
- 只为学生实际使用的 role 注册样式；复制区内的对象和 `role_id` 为空的对象跳过。

## 6. 一次性执行

`student_roles.json` 和 `student_layout.json` 都写好后，**先跑 `--compile-only` 检查契约，通过且 WARN 都处理完，再去掉该参数正式排版**。`--compile-only` 只读 JSON、不动 Word：

```bash
python3 "$skill_root/scripts/run_roles.py" --output-dir "$paper_dir" --student-copy "$student_copy" --compile-only
```

确认无报错、WARN 都已确认后跑正式排版：

```bash
request_id="<本次请求的 request_id>"
paper_dir=$(sed -n '1p' "/tmp/paper_dir_${request_id}.txt")
skill_root=$(sed -n '2p' "/tmp/paper_dir_${request_id}.txt")
student_copy=$(sed -n '3p' "/tmp/paper_dir_${request_id}.txt")
python3 "$skill_root/scripts/run_roles.py" \
  --output-dir "$paper_dir" \
  --student-copy "$student_copy"
```

`run_roles.py` 是本任务的唯一入口，直接读取 `paper_spec.json`、`student_roles.json` 和 `student_layout.json`，在内存中整理后排版；不接收旧四件套参数。

- 契约检查会对**有可见文字、不在复制区、role 为空**的段落给一条 WARN（列出 `para_idx` 和开头文字）。WARN 不阻断，正式排版时这些段落会原样保留学生格式：`--compile-only` 看到列表里有该绑的（漏填）就补 `role_id` 再跑 `--compile-only`；确实是 spec 没有的 role 就保持留空，并逐条写进交付说明。图片 / 公式占位符、空段、复制区、已绑字符 role 的段不统计。拆 run 段的段落 role 补全和漏绑 run 的 WARN 见 §2「段落与字符」。
- `--dry-run` 走完流程但不落盘。
- 排版中途失败时脚本自动恢复到执行前的副本，不会留半截状态。
- 排版成功后发现绑定或 layout 填错：改好两份 JSON，先跑 `python3 "$skill_root/scripts/reset_typeset.py" --output-dir "$paper_dir" --student-copy "$student_copy"`（把副本还原到排版前、重拉阅读面、把已填的 role 绑定按坐标搬回，文字对不上的段会列出来要重填），再重新跑 `--compile-only` 和正式排版。不跑 reset 直接重跑，`run_roles.py` 会拒绝执行，避免在成品上叠第二次排版。

执行脚本只运行一次，失败时根据执行回执报告，不在脚本结束后继续调用工具修补成品。`apply_brief.txt` 记录各步结果、每个 copy section 的 preserve/rebuild 结论、所有跳过项和失败项，以及是否已经保存。

`role_style_map.json` 本轮不必读。它记录 role 到最终 Word 样式（`style_id` / `style_name`）的映射；沿用模板样式的 role 另带 `format_blob`（样式 + 直排的格式包），供交付后的局部编辑复用，用法见 [SKILL.md](../SKILL.md#交付)。

## 结束检查

- 读取 `apply_brief.txt` 判断成功、跳过和失败；
- 按 [SKILL.md](../SKILL.md#交付) 向用户交付学生副本路径，并如实说明跳过项和失败项。
