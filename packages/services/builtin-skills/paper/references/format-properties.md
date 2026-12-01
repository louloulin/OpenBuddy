---
description: "paper_spec format 契约：定义格式来源、显式 properties、overlay、编号、脚注和表格样式。"
---

# 格式来源与 properties

本文件由“准备规范”任务读取，用于填写 `paper_spec.roles[].format`。它只定义规范，不含学生坐标。

## 1. format 结构

```json
{
  "strategy": "sample",
  "target": {"type": "paragraph", "para_idx": 27},
  "properties": {
    "paragraph_style": {},
    "run_style": {},
    "table_style": {},
    "note_num_fmt": ""
  }
}
```

`properties` 是稀疏可执行属性：只写规范明文、用户要求、已确认通用默认明确给出的键，或用户同意后按「缺依据时的兜底 role」从预设原样拷来的整条 role。格式依据没有提到的对齐、缩进、段距、粗体等不能补猜。

## 2. 四种格式来源

### `sample`（模板里有样本时用）

**效果等同于 Python 的 `copy.deepcopy`：把模板样本的格式整份复制到学生对象上，产物和模板样本一模一样。** 具体是：

- 样式：样本用的样式连同依赖（`basedOn` / `link` / `next`、编号定义、theme 字体 token）按样式名迁进学生稿，**保留模板样式名**；学生稿已有同名样式整体替换；
- 直排：样本段的段落直排、样本 run 的字符直排原样写到学生对象上；学生对象原有的直排整体换掉（只保留 run 上的上下标，斜体、加粗等一律换成模板的）；
- 段落 role 拷段落格式和整段字符格式；段内另有字符 role 时，段落 role 只拷段落格式，字符 role 拷各自的 run。

所以写 spec 时不用查样本具体是什么属性。`properties` 只写规范明文要求、和模板不同的键：拷完之后**以直排覆盖**同名键，不改样式定义，所以共用同一个模板样式的多个 role 可以各有不同要求（例如摘要标题 `outline_lvl=9` 不进目录、绪论照样进目录）。写的段距、缩进会盖过模板里按「行」「字符」写的单位，写的颜色会盖过主题色；没写颜色时执行器补黑（模板常用彩色字写填写说明）。

**target：** 指向具体样本对象：段落 role 写 `{"type":"paragraph","para_idx":N}`，字符 role 写
`{"type":"run","para_idx":N,"run_idx":M}`，不按样式名寻址（各 type 写法见 [paper-spec.md](./paper-spec.md) §format「`target` 怎么写」）。
段落 role 的字符格式默认取样本段第一个正文字所在 run；样本段混着说明文字（尤其说明在前、样例在后）时，写 `{"type":"paragraph","para_idx":N,"run_idx":M}` 指定真实样例那个 run（只能是本段的 run）。校验器会拦下指向红色说明 run 的 `run_idx`。

**选哪一段当样本：** 拷的是样本自己的样式，所以样本选对了，样式就对了。brief 给 `pstyle` / `rstyle` 是让你确认样本段选得对不对，和说明文字对上要自己判断：

- 说明文字点名样式的说法不固定：「使用××样式」「用××」「选择××」「套××」都可能是在说样式名；
- 点名的名字和 `pstyle` / `rstyle` 常常字面对不上：「关键词」对 `关键词 Char`，「一级标题」「标题1」对内置的 `heading 1`，「论文-首行缩进」对 `论文正文-首行缩进`；按意思对，不要求逐字相同；
- 样本段的样式就是点名的那个，直接绑；明显不是时，在 brief 里另找一段样式对得上、内容也属于这个 role 的段来绑；模板里没有任何段用着点名的样式时，绑这个 role 自己的样本段，点名的格式要求能看出具体属性的写进 `properties`；
- 多个 role 共用同一个模板样式时（摘要标题、结论标题、致谢标题都用「非章节标题」），各自绑模板里自己那一段，不要都绑第一段：样式相同，各段的直排（去编号、段前距等）可能不同；
- 同一个来源对象只能当一个 role 的样本；某个 role 在模板里没有自己的样本时用 `explicit`。

### `explicit`（模板里没有样本时用）

- 不读取模板样本或学生当前格式；
- 以空格式为底，只注册 `properties` 中明确写出的键，注册成以 role `label` 命名的样式；
- 未写键保持未指定，最终由 Word 文档默认值或样式继承处理。

适用于没有 Word 模板（PDF / TXT 规范）或模板里确实找不到该内容样本时。

### `table_style`

- 仅用于 `kind=table`；
- `target` 写 `{"type":"style_name","style_name":"<table style 名>"}`，指向来源 Word 中真实存在的 table style；
- table role 的 `label` 必须与来源 table style 的完整名称一致；执行器按名字把这个 table style 原样迁进学生稿；
- 不能因为规范文字出现了一个名称就假设源文件真的定义了该 table style；
- 与整表 `sample` 和 explicit `properties.table_style` 不合并，取舍见下面的「整表来源不做 overlay」。

### `preserve`

- 不注册、不迁移、不套用格式；
- 不写 `target`，不写非空 `properties`。

## 3. properties 怎么生效

段落和字符 role：

1. `sample`：拷完模板样本后 `properties` 以直排覆盖同名键，见上文 `sample`；
2. `explicit`：以空格式为底，`properties` 注册成 role 名样式；
3. 不允许把学生对象当前格式作为隐含底稿。相同 role 的不同学生实例得到同一份结果。

`page_break_before` 不写进 `properties`：另起一页属于结构要求，写在 role 或 component 的 `layout.start_new_page` 上（见 [paper-spec.md](./paper-spec.md) §components）。

## 4. 单位换算

所有长度统一写成 pt，不带单位后缀，不写中文字号名。规范文字里出现其它单位时先换算再填：

| 来源写法 | pt |
|----------|-----|
| 1 cm | 28.35 |
| 1 mm | 2.835 |
| 1 inch | 72 |
| 1 磅 | 1 |
| 1 字符（小四正文） | 12 |

中文字号换算：

| 字号 | pt | 字号 | pt |
|------|-----|------|-----|
| 初号 | 42 | 小初 | 36 |
| 一号 | 26 | 小一 | 24 |
| 二号 | 22 | 小二 | 18 |
| 三号 | 16 | 小三 | 15 |
| 四号 | 14 | 小四 | 12 |
| 五号 | 10.5 | 小五 | 9 |
| 六号 | 7.5 | 小六 | 6.5 |

几个例外单位不走 pt：

- `table_style` 里每条边的 `size` 单位是 1/8 pt（0.75 磅线写 6，1.5 磅线写 12）；
- `line_spacing` 配 `line_spacing_rule=auto` 时是倍数（1.5 倍行距写 1.5），配 `exact` / `atLeast` 时才是 pt；
- `first_line_indent_chars` 是字符数，和 `first_line_indent` 二选一；规范写"首行缩进 2 字符"优先用 chars，别自己折成 pt。

## 5. `paragraph_style`

常用字段：

- `alignment`：`left` / `center` / `right` / `both` / `distribute`；
- `outline_lvl`：0 起的大纲级别；`9` 表示不进入目录；
- `first_line_indent`：pt；
- `first_line_indent_chars`：字符数，与 `first_line_indent` 二选一；
- `left_indent` / `right_indent`：pt；
- `hanging_indent`：pt，不能与首行缩进同时写；
- `hanging_indent_chars`：悬挂字符数，同样不能与首行缩进同时写；规范写"悬挂缩进 4 字符"优先用 chars；
- `spacing_before` / `spacing_after`：pt；
- `line_spacing`；
- `line_spacing_rule`：`auto` / `exact` / `atLeast`；
- `keep_with_next`；
- `keep_together`；
- `widow_control`；
- `tab_stops[]`；
- `numbering_type`；
- `numbering_lvl`；
- `numbering_source_id`；
- `numbering_definition`。

悬挂缩进通常同时写同值的 `left_indent` 与 `hanging_indent`，避免正文整体越过左页边界。

### 自动编号

判据是 `template_brief.txt` 该段有没有 `numbering=`（编号由 Word 渲染，不在 `text` 里，两者同时有会显示两遍）：

- **有**：模板自带自动编号，role 用 `sample` 拷来源（编号定义随样式一起迁移），不写任何 `numbering_*`；某个 role 用同一个
  样式但不要编号时（如摘要标题共用章标题样式）才写 `numbering_type=null`，执行器写直排 `numId=0` 只去掉这一类段的编号；
- **没有**，编号就写在 `text` 里：模板没有（会显示的）自动编号，要按规范自建多级列表（写法见 [special-cases.md](./special-cases.md) §2），并在 `text_requirement` 写明"手写号由自动编号生成、正文不保留"。brief 不会为"挂着但不显示"的空列表（`numFmt=none` / `lvlText` 为空）输出 `numbering=`，所以 `text` 以 `5 结论`、`1.1 背景介绍` 这类手打号开头、又没有 `numbering=` 的，就是这一种；成品要显示成模板那样的 `1 绪论` / `1.1`，靠自建列表，不靠保留学生的手写号。

这条判据对所有带编号的段落 role 都成立，不只是章节标题。图题、表题的编号通常和章标题同属一个 `num_id` 的不同级（实测 `lvlText=图%1-%4`、`表%1-%5`），参考文献另起一套 `[%1]`；而"续图题""续表题"这类模板本来就不带 `numbering=`，编号是手打的，保持原样。

结论写进对应 role 的 `content.text_requirement`（如"表号由 Word 自动编号生成，表题文字不写表号"），靠它决定学生稿手打的章号、图表号删不删。

**图题、表题的编号分三种情况，都写进 `text_requirement`，任务二据此改文本：**

| 模板里 | `text_requirement` 写什么 | 任务二怎么处理 |
|--------|------------------------|----------------|
| 该段有 `numbering=`（Word 自动编号） | 「图号 / 表号由 Word 自动编号生成，题文不写号」 | 删掉学生手写的图号 / 表号 |
| 没有 `numbering=`，但模板有明文规则（如"图号按章编，章号.序号"） | 把规则原文写进去 | 按规则逐个核对学生图表号，不符就直接改文本 |
| 没有 `numbering=`，模板也没写规则 | 把 brief 里观察到的事实写成规则：「图号 / 表号为纯文本手写，写法保持示例原样（如 `图3-1`：前缀、连字符、有无空格都照抄），号 = 所在章号 + 该章内第几个图（表），随顺序编号」。模板示例只有一个号时，章号-序号和节号-序号两种读法都对得上，**默认章号-序号**；有多个示例号时，看同一章下的号怎么递增来判定，不要猜 | 同上 |

第二、三行写规则时，**分隔符和前缀必须照 brief 示例原样写进 `text_requirement`**（`图3-1` 与 `图3.1` 是两种写法），brief 里观察到的事实（有无 `numbering=`、示例号怎么写）也要写进 `text_requirement`，不能只转述模板的文字说明。

不能写成「学生已有的图号保留」：学生稿里的图表号可能因删段、挪段、章节重排而和最终位置对不上，保留等于把错号带进成品。

自建多级列表（模板没有自动编号、规范要求章节编号时）的写法见 [special-cases.md](./special-cases.md) §2。


## 6. `run_style`

常用字段：

- `bold` / `italic`；
- `underline` / `underline_style` / `underline_color`；
- `strikethrough` / `double_strike`；
- `small_caps`；
- `color` / `background_color` / `highlight`；
- `font_size`：pt；
- `font_east_asia`；
- `font_ascii`；
- `font_family`；
- `vertical_align`。

只要求中文字体时写 `font_east_asia`，不要用 `font_family` 覆盖西文字体槽。中英文字体分别要求时同时写 `font_east_asia` 和 `font_ascii`。

文字颜色不用写：脚本把段落/字符 role 的文字颜色统一收成黑色（模板样例是彩色字时照样收黑），只有规范明确要求非黑色时才写 `color`。

## 7. 表格

表对象、单元格和表题是三类不同对象：

- 表对象：`kind=table`，负责整表边框、底纹、内边距、垂直对齐和行高；
- 单元格：`kind=cell`，负责表头/表体中的段落与字符格式；
- 表题：普通 `kind=paragraph` role。

### 整表来源不做 overlay

整表格式按以下优先级取**一种**，不合并：

1. `sample`：从 `target` 指向的完整表样本采样；
2. `table_style`：迁移来源 Word 中真实存在的同名 table style；
3. `explicit`：使用 `properties.table_style`。

这是段落和字符 overlay 规则的例外。表 role 同时有样本和显式 `table_style` 时，执行器采用样本，忽略 `properties.table_style`——说明文字通常只写了线型，缺行高、列宽、内边距和垂直对齐，合并出来的表反而比整表采样更差。所以有真实样本时优先写 `sample` + `target`；两者都写不报错，但校验器会提示 `table_style` 不生效。

采样时把边框、底纹、内边距、垂直对齐和行高作为整体迁移；模板样本的 `width_pct` 用于设置目标表总宽，列宽比例保持学生表原布局。

表格的水平文字对齐不写在整表 `table_style` 中，写入 `kind=cell` role 的 `paragraph_style.alignment`。

### explicit `table_style`

常用字段：

- `borders`：`top` / `bottom` / `left` / `right` / `inside_h` / `inside_v`；
- 每条边：`style` 与 `size`，`size` 单位为 1/8 pt，`style=nil` 表示无边框；
- `v_align`：`top` / `center` / `bottom`；
- `first_row.borders`；
- `cell_margin`；
- 规范明确支持时的底纹和行高属性。

三线表的中线写在 `first_row.borders.bottom`，不能写成整表 `inside_h`，否则每一行都会出现横线。

论文数据表的整表格式按上面的优先级取：有正文数据表样本用 `sample`；明确要求某个真实 table style 用 `table_style`；规范明文给了线型写 `explicit`；三者都没有时不能自行留空或写 `preserve`，要问用户是否用通用规范（见 [special-cases.md](./special-cases.md) §3）。固定复杂表单、封面信息表和声明勾选表用各自的 sample / copy 策略，不套三线表，也不能当样本。

## 8. 脚注与尾注

- 脚注/尾注正文 role 使用 `paragraph_style` 和 `run_style`；
- 模板有带正文的脚注/尾注时用 `sample`，规范明文给出格式时写 `explicit`；两者都没有时，问用户是否用通用规范，同意就从 `general-default-spec.json` 原样拷 `footnote-body` / `endnote-body`，不同意写 `preserve`，见 [special-cases.md](./special-cases.md) §3；
- 应用对象是 note substory 正文，不占正文 `para_idx`；
- 正文引用符和 separator 不绑定正文 role；
- `note_num_fmt` 与正文格式独立，允许值包括 `circled`、`decimal`、`paren`、`chinese`、`lower_roman`、`upper_roman`、`lower_letter`；
- explicit `note_num_fmt` 优先，模板套版未写时参考模板的 footnote/endnote 编号定义；
- 执行器目前**不改**编号格式（SDK 没有改已有文档编号格式的接口，存盘后改 XML 会和编辑器实例不同步），只把「要求 ≠ 学生当前」写进 `apply_brief` 的「脚注/尾注编号格式」，学生编号保持原样；规范有要求照常写 `note_num_fmt`，供报告和后续接入使用；
- 无编号依据时不报告，也不通过字体样式顺带修改编号。

不收录进目录的标题 role 显式写 `outline_lvl=9`（目录标题自身通常也是 9）；目录收录几级、条目样式见 [paper-spec.md](./paper-spec.md) §toc。

**要进目录的标题 role，也要确保有大纲级别。** 目录由 `insert_toc` 按大纲级别生成，样本拷来的样式本身没有 `outlineLvl` 时，这一级不会进目录。判断：目录收录的每一级标题 role（层级看编号 `lvl` 或 role 在标题体系里的级别），看它的样本段在 `template_brief.txt` 里有没有 `heading_level`：

- 有：样式自带大纲级别，不用写；
- 没有，但模板目录里有对应层级的 `toc N` 条目（模板用域开关 `\t "样式名,级别"` 按样式名把它收进目录，不靠大纲级别）：显式写 `outline_lvl = 目录级别 − 1`（目录第 2 级写 `1`）。例：样本段 `pstyle=一级节标题2.3`、`numbering=lvl=2`、无 `heading_level`，目录里有 `toc 2` → 该 role 写 `{"paragraph_style": {"outline_lvl": 1}}`。
