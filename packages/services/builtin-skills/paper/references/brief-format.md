---
description: "规范侧阅读面契约：定义 template_brief.txt 的阅读规则。"
---

# 规范阅读材料格式

本文件只讲规范侧阅读材料 `template_brief.txt`（全部 requirement sources（模板、规范 Word/PDF/TXT））。学生侧由后续处理，和本任务无关。

## 只有规范侧带格式事实

规范侧的格式事实**是依据**：模板段落的 `heading_level`、样本段的 `pstyle`、节属性和页眉页脚结构，都是判断"论文应该长什么样"的证据，所以这里要带这些字段。

学生侧不是：学生稿的标题层级、样式名、分页和分节反映的是他当时怎么排的，既不可信，也不该影响结论——这些东西本来就要按 spec 重新规划。所以 `student_brief.txt` 只写客观结构事实，不导出任何学生当前格式属性。

## `template_brief.txt`

纯文本，模型顺序全文阅读。多个 requirement source 写在同一个文件里，用来源头分隔：

```text
# source_id=school-template kind=template media_type=docx path=/abs/template.docx
```

每个来源头后按需出现下列小节。

### `## sections`

每行一个 OOXML 节：

- `section_id`：如 `tpl-sec-0`；
- `start_type`：`continuous` / `new_page` / `new_column` / `even_page` / `odd_page`；
- `para_idx`：该节覆盖的段落闭区间，表格也占 `para_idx`；
- `page_numbering`：该节的页码编号方案（Word 节属性 `pgNumType`）：`format=decimal|romanUpper|romanLower|alphaUpper|alphaLower`，`start=N` 表示本节从 N 重新起编，`continue_from_previous=true` 表示续前节编号。这里的 `format` 只取节属性；PAGE 域通常不带格式开关，此时罗马数字就靠它决定。PAGE 域自带 `\* ROMAN` 等开关时 Word 按域开关显示，那一节页脚槽的 `page_number` 已按域开关改写 `format`（见下文 `## header_footer`），两处不一致时以槽上的为准。`start` / `continue_from_previous` 只看这里。没有页脚槽的节（页脚链接到上一节）也照样有自己的编号方案；
- `from` / `to`：该节首尾可见文字的短锚点。

文档最后一节的 sectPr 可能没有独立的 `section_break` 段，以本节区间为准。

节结构本身也是规范证据：连续多个节都从一级标题开始、`start_type=new_page`，且页眉随该章标题变化时，应判断是否存在“每章一节”规则。不能只搜索规范原话里的“分页”二字，也不能反过来把模板中的每个偶然空节都当成目标规范；必须结合节范围和 `## header_footer` 判断。

### `## blocks`

段落行以 tab 分隔：

- `para_idx`：全文段落序号，从 0 开始，表格占一个号；
- `para_id`：当前打开实例内的段落 id；
- `heading_level`：标题层级，标题层级的强结构证据；
- `pstyle`：该段当前使用的 Word 样式名。拿该段作 `sample` 时产物就用这个样式；用来确认样本段选得对不对。说明文字点名的样式和它常常字面对不上（「一级标题」对 `heading 1`），怎么对见 [format-properties.md](./format-properties.md) 的 `sample`「选哪一段当样本」；
- `numbering`：该段挂着 Word 自动编号，形如 `numbering=num_id=14,lvl=1,lvlText=第%1章`，只有模板 brief 有；编号由 Word 渲染，不在 `text` 里，所以模板标题带不带章号看这一项。只写**会显示**的自动编号：该级 `numFmt=none` 或 `lvlText` 为空的列表（挂着但什么都不显示）不输出这一项，那种段落的编号是手打在 `text` 里的；
- `text`：完整可见文字，不截断；图片和公式显示为 `[image]` / `[math]`，原始换行和 Tab 转义为 `\n` / `\t`。

可选标记：`blank`、`image`、`math`、`page_break`、`section_break`、`column_break`、`line_break`、`field_pageref`（旧目录域结果）。

`# section=tpl-sec-N` 表示后续块属于哪一节。

段内 run 会按相邻同 `(type, rstyle, 直排字符格式差异)` 合并后展开，合出两段以上才有 run 行；展开只是拆分证据，不表示每个 run 都要成为 role。run 文字同样不截断。run 行只有 `run_idx`、`type`、可选的 `rstyle` 和 `span`（合并了多个物理 run 时的首-尾编号）和文字，**不写字体、字号、颜色等具体格式值**：格式来自样本拷贝或规范明文，不从 brief 抄。

- 直排格式差异只用来拆分：「关键词：」黑体、内容宋体这类靠直排区分的片段会分成独立的 run 行，字符 role 可以绑只含标签的那个 `run_idx`；
- 括号里讲格式要求的说明文字（常是红字）也会单独成行，它不是格式样例，不要拿它当 `format.target`；
- 只有模板 brief 按直排格式拆分，`student_brief.txt` 不拆也不带格式。

### `textbox` / `comment` 行

Word 文本框常放着"摘要正文用小四宋体""封面姓名在这里填"这类要求，正文 run 里看不到。它们挂在**锚点段落**下面，缩进两格：

```text
para_idx=5	para_id=616CCDD8	...	text=本 科 生 毕 业 论 文（设计）
  textbox	name=文本框 394335212	group=组合 710	text=题目为宋体三号加粗，不得手写。\n题目字数一般不超过25个汉字
```

- 表格里的文本框挂在对应的 `r{行}c{列}` 子行下面，缩进四格；
- `name=` 是框名；`group=` 有值说明它是分组里的子文本框；`text=` 是框内全部段落，段间 `\n`；
- 位置只到锚点：它表示框锚在这一段（这一格），**不是页面坐标**，框实际落在页面哪里 brief 不给；
- 文本框正文不占 `para_idx`，所以 `para_idx` 编号和没有文本框时一致；
- 纯形状（箭头、装饰线）、空框、PAGE 域残渣和"此页的填写格式在单独的表格中有说明"这类装订位置说明不出现；
- 页眉页脚里的框不在这里；
- 文本框里出现 `姓名：xx` / `学号：xx` 这类，说明封面待填字段在文本框里，正文行看不到。

Word 批注常放着"目录列至三级标题"这类要求。`comment` 行同样挂在锚点段落下面，缩进两格：

```text
para_idx=7	para_id=...	text=……
  comment	text=如果和代理商签订合同，则需要表明具体的使用方
```

- 它只说明批注在这一段里，**不标是哪几个字**；批注挂在表格里时，`comment` 行放在整张表的格子行之后（表格没有格级坐标）；
- 批注不是正文，也不占 `para_idx`；多条批注按文档顺序排；
- 落不进任何段落或表格的批注（例如在文本框、脚注里）列在来源末尾的 `## comments` 里，位置未知。

### `## footnotes` / `## endnotes`

按 `note_id` 列出正文，不占 `para_idx`。`# separator` 是 Word 分隔线，不是脚注正文，不能绑定 role。

### `## header_footer`

按节列出页眉页脚槽。开头一行 `even_and_odd_headers=true|false`，之后每个有内容的槽一行，列之间用制表符分开：

- `section=` / `kind=header|footer` / `type=default|even|first`；
- `linked=true`：链接到上一节；
- `align=` / `pstyle=`：该槽的对齐与段落样式；
- `parts`：文本、PAGE 域、STYLEREF 等片段，每个片段带 `type`、可见文本，STYLEREF 还带 `code` / `style`；制表位片段是其中的 `type=ptab`，带 `alignment` / `relative_to` / `leader`；
- `page_number`：页码格式、起始值 / 续前节与对齐。`start` / `continue_from_previous` 取自该节 `## sections` 的 `page_numbering`；`format` 在 PAGE 域自带 `\* ROMAN` 等开关时取域开关，否则同样取 `page_numbering`；
- `font=` / `size=` / `bold=`：该槽首个 run 的字符格式；
- `text=`：该槽可见文本全貌（域显示的是缓存结果）。

**槽为空的节不出现在这里**：这一节要么本来就没有页眉页脚，要么是空槽。要区分“模板没写”和“模板明确留空”，回看模板自身的节结构，不要凭缺行猜。

`parts` 是来源事实：来源为纯文本就记录纯文本，来源确有 STYLEREF 才记录 STYLEREF。模型不得把固定文本页眉擅自解释成动态域。

`style` 是**模板 Word 里的样式名**，不是本次论文的 role 名。模板页眉里的 STYLEREF 指向标题类样式（`标题 1*`、`1`、`附录 1`）还是指向非标题样式（如 `主题`），含义不同，判断页眉页脚能不能整套沿用模板见 [prepare-spec.md](./prepare-spec.md) 的「页眉、页脚与页码」，逐槽翻译见 [special-cases.md](./special-cases.md) §1。

### 文本完整性

`template_brief.txt` 只有一种模式：每个 Word 来源都保留完整的段落、表格单元格、脚注/尾注和页眉页脚可见文本。`## sections` 的 `from` / `to` 只是定位用短锚点，不替代 `## blocks` 中的完整正文。可复制区域仍按 `## blocks` 的 `para_idx` 定位。

### PDF / TXT 来源

按页码、章节名或行号写入可见规范文本：

```text
# source_id=school-rules kind=format_spec media_type=pdf path=/abs/rules.pdf
## text
page=1 ...
```

这类来源的文字要求只能写成 explicit 属性或 `text_requirement`，不能作 Word 格式采样或 copy binding。
