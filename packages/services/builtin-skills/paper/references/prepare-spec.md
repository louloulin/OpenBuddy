---
description: "任务一：判别用户材料，提取模板与规范，并编译与学生稿无关的 paper_spec.json。"
---

# 准备规范

目标：把用户 prompt、Word 模板和 Word/PDF/TXT 规范压缩成唯一的 `paper_spec.json`。

本任务只处理“论文应该是什么样”。可以登记学生稿路径，但禁止打开、读取学生稿。

## 输入

- 用户 prompt；
- 用户提供的全部文件；
- 会话工作目录。

`$workspace` 取会话上下文注入的 `Workspace Folder` / `Workspace Path` 绝对路径。先生成 `request_id`，再创建本次工作目录：

```bash
skill_root="<技能列表给出的 SKILL.md 路径去掉末尾 /SKILL.md>"
workspace="<会话上下文中的 Workspace Folder / Workspace Path>"
request_id=$(python3 -c 'import uuid; print(uuid.uuid4())')
paper_dir="$workspace/output/$request_id/paper"
mkdir -p "$paper_dir"
printf '%s\n%s\n' "$paper_dir" "$skill_root" > "/tmp/paper_dir_${request_id}.txt"
echo "$request_id"
```


## 输出

- `input_manifest.json`：本次材料清单与用户原话；后两个任务只用它取路径，不回头重读规范来源。
- `template_brief.txt`：Word 规范来源的完整可见文本与结构事实，本任务编译 spec 的阅读材料。
- `paper_spec.json`：与学生稿无关的论文完整规范。

## 1. 判别材料

确定各文件职责：

- `student`：用户已有论文；
- `template`：包含可复用结构、固定区域或格式样本的 Word；
- `format_spec`：以文字说明要求为主的 Word、PDF 或 TXT。

`requirement_sources` 是“决定论文应该写什么、长什么样”的材料集合，只包含 `template`、`format_spec` 和用户确认使用的 `general_default`，和学生稿无关。

一份说明性 Word 可以同时提供少量可复制区域，但它的职责仍记录为 `format_spec`，可复制能力在后续 copy binding 中描述。

每个 requirement source 包含：

- `id`：本次请求内唯一的稳定引用；
- `kind`：`template` / `format_spec` / `general_default`；
- `media_type`：`docx` / `doc` / `pdf` / `txt` / `builtin`；
- `path`：原始文件绝对路径；`general_default` 可以改用 `preset_id`。

用户 prompt 也参与编译规范，但保存在 `user_prompt` 字段，不伪装成文件型 requirement source；写入 `paper_spec.sources` 时再登记为 `kind=user_prompt` 的来源。

学生稿只能根据用户说明或明确的文件职责识别。判断不清时询问用户，不通过打开正文、文件名、文件顺序或主观印象猜测。

识别完成后，只打开 `requirement_sources`。`student.path` 在整个任务中保持未读。

用户没有提供任何模板或规范时，先说明通用排版不保证符合学校或期刊的正式提交要求。用户确认接受后，把通用规范登记为 `kind=general_default` 的 requirement source，后续流程不变；不得静默启用。

这条只管"整份套用通用规范"。有模板或规范、只是个别对象缺依据时，按下文「缺依据时的兜底 role」处理：同样要先问用户，同意后才从预设里拷指定 role；预设只登记进 `paper_spec.sources`，不写进 `requirement_sources`。

启用通用兜底时，直接复制预设作为 spec 起点，不要自己重新生成一套通用格式：

```bash
request_id="<本任务生成的 request_id>"
paper_dir=$(sed -n '1p' "/tmp/paper_dir_${request_id}.txt")
skill_root=$(sed -n '2p' "/tmp/paper_dir_${request_id}.txt")
cp "$skill_root/references/general-default-spec.json" "$paper_dir/paper_spec.json"
```

随后只按用户 prompt 增补 `paper.title` / `paper_type` / `task_requirement` 等本次信息，并删除本次确实不适用的可选 component（例如课程论文不需要 `publications`）。删除可选 component 时保留基础必备 component，把它标成 `required=false`，在它的 `content.text_requirement` 里写明为什么不需要。预设的格式基线不绑定任何学校，不得对外声称套用了某校规范。

写 `input_manifest.json`：

```json
{
  "schema_version": 1,
  "request_id": "<uuid>",
  "workspace": "/absolute/workspace",
  "has_student": true,
  "student": {
    "id": "student",
    "path": "/absolute/path/student.docx",
    "media_type": "docx"
  },
  "requirement_sources": [
    {
      "id": "school-template",
      "kind": "template",
      "path": "/absolute/path/template.docx",
      "media_type": "docx"
    }
  ],
  "user_prompt": "用户原始要求"
}
```

约束：

- 没有学生稿时写 `"has_student": false, "student": null`。
- `id` 在本次请求内唯一，后续 copy binding 的 `source_id`、多份 Word 时的 `format.source_id` 引用它。
- 所有路径使用绝对路径。
- `user_prompt` 保留用户原文；解析后的要求进入 `paper_spec.json`。

## 2. 提取规范阅读txt

把所有 requirement sources 转为 `template_brief.txt`；Word 来源的文本框和批注也写进 `template_brief.txt`，挂在锚点段落（表格里的文本框挂在格子）下。

```bash
request_id="<本任务生成的 request_id>"
paper_dir=$(sed -n '1p' "/tmp/paper_dir_${request_id}.txt")
skill_root=$(sed -n '2p' "/tmp/paper_dir_${request_id}.txt")
workspace="<会话上下文中的 Workspace Folder / Workspace Path>"
python3 "$skill_root/scripts/prepare_sources.py" \
  --output-dir "$paper_dir" \
  --workspace "$workspace" \
  --request-id "$request_id" \
  --template "<规范来源绝对路径>:kind=template:id=<source_id>" \
  --student "<学生稿绝对路径>" \
  --user-prompt "<用户原话>"
```

- `--template` 每个 requirement source 给一次，多个 Word 来源写进同一份 `template_brief.txt`；`kind=` 取 `template` 或 `format_spec`，`id=` 就是 spec 里的来源 id。省略时按扩展名猜 `kind`、按文件名生成 `id`，正式使用一律显式写。
- `--student` 只登记路径，脚本不会打开学生稿。
- 用户原话很长时改用 `--user-prompt-file <路径>`。
- PDF / TXT 来源也要用 `--template` 登记（`kind=format_spec`），脚本只把它记进 manifest，正文由模型直接读原文。

### brief 始终保留完整可见文本

拿到两份 Word 时，先根据完整 brief 判断第二份有没有一套足以驱动整篇结构和样式的可复用内容。只有局部区域（声明、授权书、封面）可复制的，可把它归类为 `kind=format_spec`，那些局部区域仍然可以作 copy binding 的来源。不要只凭文件名或"看起来像格式说明"就提前定 `kind`。

`template_brief.txt` 是本任务的完整阅读材料。读完它和用户 prompt 后，应当可以直接写 `paper_spec.json`，不再读取 snapshot 或原始 Word。

`template_brief.txt` 的分节和字段见 [brief-format.md](./brief-format.md)。多个 requirement source 写在同一个文件里，用来源头分隔，不能丢失出处。完整 snapshot 只供脚本按 brief 中的索引定位，模型不得读取。

读 brief 时要回答的是下面这些问题：

- 论文由哪些部分组成，顺序如何；
- 每部分写什么；
- 每个 role 的格式是什么；
- 页面、分节、目录、页眉页脚有什么要求；
- Word 中哪些位置可以作格式样本；
- 哪些连续区域适合整体复制。

几条容易出错的判读：

- `heading_level` 是模板标题层级的强结构证据，`pstyle` 只说明样本现状；
- `textbox` / `comment` 行挂在锚点段落下，锚点所在的那一段就是它的位置，但它仍可能在讲别处（例如整份论文的要求），要看文字本身判断；里面常混着页眉文案、role 格式和内容要求，编译 spec 时要分别归位；
- PDF/TXT 的文字要求只能写成 explicit 属性或 `text_requirement`，不能作格式采样或 copy binding 的来源。

### 从规范文本取格式

规范说明格式的写法通常有三种，处理方式不同。

**直接列出属性**（"中文摘要内容采用宋体，小四号，1.5 倍行距"）：写进对应 role 的 `format.properties`，`strategy=explicit`。只填写明的键，没提到的对齐、缩进、段距不要补猜。长度和中文字号的换算见 [format-properties.md](./format-properties.md)。

**指向样张**（"版权声明为全校统一格式、内容，请参见下文"，后面只贴范文、不列字体字号）：范文本身就是格式依据。标题、正文、签名行、日期行各自成 role，固定全文原样写进 `content.text_requirement`。

**只有汇编正文**：没有可用格式依据，不要从相邻页面反推。

按介质取值：

| 介质 | 怎么取 | 能不能 copy |
|------|--------|-------------|
| 说明性 docx | 从完整 brief 定位"请参见下文"后的样张段；只作格式参考时 `strategy=sample` + `format.target`，不要查询实际属性 | 能。样张应作为最终内容或版式时整段做 `copy_region` binding；只作参考的样张按 `para_idx` 和可见文字提取要求 |
| PDF | 直接读样张页，由模型提取固定正文和字体、字号、对齐、缩进 | 不能。跨文档复制在技术上做不到 |
| TXT | 固定全文可以读取 | 不能 |

几条边界：

- PDF 是图片/扫描件时需要询问用户（非多模态模型无法读取）；
- TXT 不要用周边汇编正文去猜字号，取不到就向用户要 PDF/docx，或让这些 role 的格式键留空；
- 样张嵌在《××文件汇编》里时，只采样张自己多出来的文字样式（例如标题小二宋体居中），页眉、页边距和行距以规范"页面设置"的明文为准，不要采相邻说明页的汇编版式；
- 规范 Word 里即使有封面、声明等可原样复制的局部区域，它的职责仍是 `format_spec`，只是额外提供了 copy 能力。

## 3. 编译 `paper_spec.json`

读取：

- `input_manifest.json`
- `template_brief.txt`
- 用户 prompt
- [paper-spec.md](./paper-spec.md)
- [format-properties.md](./format-properties.md)
- 命中少数情况时才读 [special-cases.md](./special-cases.md)（页眉页脚局部覆盖或手写、自建多级列表、缺依据兜底 role）

不要读取学生相关的文件。

编译时一次解决：

1. 论文级题目、体裁和任务要求；
2. component 清单、顺序和必选性；
3. role 清单；
4. 每个 role 的 `content` 与 `format`；
5. 格式样本（role 的 `format.target`）和复制区域（component 的 `bindings`）；
6. 文档级页面、分节、目录和页眉页脚要求；
7. 要求来源和冲突结论。

`paper_spec.json` 必须是本次请求已经解析完成的规范，不能把多个互斥版本留给后续任务选择。无法确定适用分支时先问用户。

### 文档默认格式

有 Word 模板时，模板的主题字体和文档默认格式由执行器自动迁移，不用写。`document.defaults.properties` 只写规范明文或用户的全局格式要求（迁移后覆盖）；没有模板时全文默认格式只能来自这里。字段见 [paper-spec.md](./paper-spec.md) §`defaults`。

### 分节与章标题

划分 `document.sections[]` 时按来源 Word 的真实 OOXML 节处理：一个来源模板节只能供一个 spec section 采样。模板里同属一节的中英文封面、摘要等 component，如果页面、页眉页脚和页码规则相同，就放进同一个 spec section；仅需换页写 `layout.start_new_page`，不能为每个 component 各建一个 section 再重复引用同一 `tpl-sec-N`。

正文各章不能套用固定答案。必须同时检查规范明文和 `template_brief.txt` 的节结构：

1. 规范只要求“各章另起一页”，或模板章标题前只有同节硬分页、章与章之间页面/页眉页脚规则相同：给章标题 role 写 `layout.start_new_page=true`，后续每个实例生成一条新页意图，不拆 OOXML 节。
2. 模板中每章确实各占一个 OOXML 节，且节级规则有意义（例如页眉随章变化、奇偶页或页面属性不同）：建立带 `repeat_for_role_id` 的可重复 spec section，同时给章标题 role 写 `layout.start_new_page=true`。这条 section 在排版时按学生实际章数展开多个实例。
3. 模板只是偶然多了空节、章间节级规则没有差异，且规范没有按章分节要求：不要机械照抄旧节，只保留有依据的新页要求。
4. 规范明文和模板结构都没有证据时，必须询问用户“各章连续、另起一页，还是每章分节”，不能把“学位论文通常如此”静默写进 spec。

仅凭一个 `start_type=new_page` 还不足以判定“每章一节”；要对照多个章起点、节范围和该节页眉页脚。反过来，模板连续多个章节都以章标题开节，且页眉文字分别等于该章标题，是“章=节”的强结构证据，不能因为章都属于 `main-body` component 就合并掉。

### 页眉、页脚与页码

**有 Word 模板时，页眉页脚和页码默认整套沿用模板。** 执行器按每个 section 的 `page.section_id` 找到模板节，把这一节实际显示的页眉页脚（包括「链接到上一节」继承来的）搬过来：固定文字照抄，STYLEREF 保留成域，页码连同格式、起始值、续前节照模板，对齐、字体、边框也照模板。这一步你只判断能不能整套沿用，不用看槽上的格式字段，也不用读 `header_footer` 的字段规范。

读 `template_brief.txt` 文末 `## header_footer`，每个槽只看 `text=`（可见文字）和 `parts` 里有没有 STYLEREF / 页码，再对照规范明文和用户 prompt：

| 看到 | 结论 |
|------|------|
| 每篇论文都一样的文字：校名、「硕士学位论文」、统一的学院或专业名 | 沿用 |
| STYLEREF 片段（跟着章节标题变，或引用封面「主题」那一行） | 沿用，执行器自己解析 |
| 页码 | 沿用 |
| 本次论文才定的文字，模板里放的是占位或示例值：论文题目、作者姓名 | 沿用，再换占位 |
| 规范明文或用户要求和模板不一致：页码要罗马数字、某节页眉换字、某节不要页眉 | 该节局部覆盖 |
| 某节的页眉页脚跟模板完全不同 | 该节整节手写 |
| 没有 Word 模板（PDF / TXT 规范、通用兜底） | 整节手写 |

按结论落地：

- **全部沿用**：所有 section 都不写 `header_footer`，到此为止。
- **换占位**：仍不写 `header_footer`。在对应 component 的 `values[]` 声明这个值，`replacements` 写 `{"target": "header_footer", "placeholder": "<该槽 text= 里的占位原文>"}`；执行器推导完把各节页眉页脚文字里的占位换成学生值。只声明页眉页脚真用到的值。
- **局部覆盖 / 整节手写**：只有这时才读 [special-cases.md](./special-cases.md) §1，按那里的字段和翻译规则写这一节，其余节照旧不写。

推导做不到的片段（页眉里的 PAGE / NUMPAGES 等域、页脚里页码旁边的文字、STYLEREF 引用的标题学生稿里没有）执行器跳过并写进交付说明，不用为它们手写，除非规范明确要求那一块。

### component 与 role

- component 表示有完整性、顺序、分页或整体复制意义的区域，例如封面、声明、摘要、目录和正文。
- role 表示可以独立检查内容或应用格式的原子对象，例如摘要正文、一级标题、关键词标签和表头。
- 同一 component 可以包含多个 role；role 也可以被多个 component 复用。

默认只定义段落 role；什么情况下必须再建 `kind=character` role，按 [paper-spec.md](./paper-spec.md) 的「段落 role 与字符 role」判定，那一节是唯一出处。

### 为什么不用查模板格式

写 role 的 `format` 时，**不需要**查模板的实际属性，也不要把样本属性抄进 `properties`。只有两条路：

1. **模板里有对应样本**：`strategy=sample`，`format.target` 指向该 role 自己的样本段 / 样本 run（`paragraph` / `run`）。执行器把样本格式整份拷过去（等同 `copy.deepcopy`，见 [format-properties.md](./format-properties.md) 的 `sample`），不需要知道这一段具体是什么属性。
2. **模板里没有对应样本**：格式只能来自规范明文，写 `strategy=explicit`，把规范写明的属性填进 `properties`；没写明的键不要猜，也不要从相邻段反推。

规范同时给了样本和明文属性时，两个都填（`sample` + `properties` overlay），见下方「格式来源叠加」。PDF/TXT 没有可取样的 Word，只能走 `explicit`。

### copy 与格式采样

有 Word 模板时先做 **copy 候选清单**，再设计 compose role。按 `template_brief.txt ## sections` 逐节检查封面、声明、授权书、成果页、审批表和其他固定表单：只要来源存在完整、连续、适用于本次论文的区域，就优先 `copy_region`。不能先照通用预设写一套 compose role，再因为“能拼出来”而漏掉模板原有结构。

`copy_region` 的优先级是“保留完整固定结构”，不是“所有内容都复制”。复杂封面、声明、授权书、固定表单、文本框/勾选框组合尽可能 copy；摘要、正文、参考文献等学生内容仍 compose，只采格式。来源区域包含不适用版本、跨越无关内容或无法形成连续安全范围时才放弃 copy。

只需要字体、段落、编号或表格样式时用 role 的 `sample` 取样。强格式不等于需要复制，不能为了保留样式把模板示例正文复制到学生论文。

#### 封面、声明这类整块区域：copy 还是 compose

这两条路互斥，**同一个 component 只能走一条，不能一边写 `copy_region` 一边又列一串 compose role**。按来源实际情况二选一：

| 判据 | 策略 | 该怎么写 |
|------|------|----------|
| Word 来源里有完整可复制的该区域（模板封面页、声明页、授权书页） | `render.strategy=copy_region` | 一条 `purpose=copy_region` 的 binding 指向连续区域；**不要**列 `cover-title` / `cover-author` 这类 role；要替换的占位写进 `values[]`（带 `replacements`）；该区域独占一个 `document.sections` 条目 |
| 没有可复制来源，只有文字规范说明封面该有哪些项（PDF/TXT 规范，或走通用兜底） | `render.strategy=compose` | 每项单独建 role（`cover-title`、`cover-author`……）并列进 `roles[]`；页眉页脚要引用的实例值仍写进 `values[]`，没有要引用的就写空数组；格式来自 `explicit` 或规范里的样张 |

`values[]` 声明的是“这篇论文有哪些实例值”，和 component 走哪条路无关；`replacements[]` 写占位原文和替换目标：copy 区域写对应 `binding_id`，模板页眉页脚写 `target=header_footer`。声明一个值的依据是**有消费者**：要么被占位替换，要么被手写页眉页脚的 `value_ref` 引用。页眉页脚只认 `values[]` 里声明过的值：`value_ref` 引用一个没声明的值会被校验器直接拦下，因为内容写回阶段根本不会去取它，页眉写下去只能取到空。

判断顺序：先看 `template_brief.txt` 的 `## sections`，该区域是不是一个（或几个）完整独立的节；是，且内容基本是固定文字加占位，就走 copy。只有零散几行、混在正文节里、来源含互斥版本无法裁切，或复制会切穿内容控件等情况下才走 compose。

`references/general-default-spec.json` 的封面固定是 compose，因为通用兜底预设根本没有 Word 来源可复制。有模板时不要照抄它那套 `cover-*` role，那是无来源场景的写法。

声明、授权书、攻读学位期间成果等整页固定文本同理：模板里有就 copy，只有文字要求就 compose。

所有 copy region 必须是明确的连续来源区域。所有 format sample 必须指向具体 role 的样本对象。

采样约束：

- `heading_level` 是标题层级的强结构证据；
- 标题、图表题、参考文献的编号看 brief 该段有没有 `numbering=`，判定和写法见 [format-properties.md](./format-properties.md) 的「自动编号」；
- 说明文字所在的 run 本身不是格式样例，不拿它当 `target`；它写出的格式要求进入目标 role 的 `format.properties`，写出的内容要求连同原文进入目标 role 的 `text_requirement`。样本段混着说明文字和真实样例时，段落 role 的 `target` 写 `run_idx` 指向真实样例那个 run（写法见 [paper-spec.md](./paper-spec.md) 的「段落 role 与字符 role」中「样例段混着说明文字」）；判断哪个 run 是说明，看文字本身是不是在讲格式要求（括号注、「用×体×号」），brief 不给格式值；
- **图表配套结构**：模板示例图 / 表下（上）带了哪些配套段（图题、英文图题、图注，表题、英文表题、表注），就在这些 role 的 `text_requirement` 里写明「每张图（表）都要有，学生缺了就根据正文上下文补写，英文图题 / 表题缺了就翻译中文题文，拿不准时问用户」；模板说明文字写着「如无图注……」这类可选口径也照样要求补，以模板示例为准。任务二只看 `text_requirement` 决定补不补；中英成对、图题在图下这类位置要求同样写明，「图」包括 Word 图表和绘制图形，不只是图片；
- **著录与书写细则**：格式规范原文（不只是模板示例）里对文字写法的要求，逐条抄进对应 role 的 `text_requirement`，写成任务二可直接执行的具体规则。典型如参考文献「英文作者姓全大写、名缩写」（写进参考文献 role，并带一个正例 `DEVLIN J`）、图表号的写法（见 [format-properties.md](./format-properties.md) 的编号表）。任务二不回读规范和 brief，这里没写，它就不会做；
- 表格样本选择正文中的论文数据表，不能把封面信息表、声明勾选表当成三线表样本；
- 模板既没有给出论文数据表的格式/线型要求（包括表题附近的说明），也没有可用正文表格样本时，按下文「缺依据时的兜底 role」处理，不能自行留空或改成 `preserve`；
- 固定复杂表单适合 copy，新建论文数据表适合 table role；
- 样本段怎么选、说明文字点名的样式怎么和 brief 的 `pstyle` / `rstyle` 对上，见 [format-properties.md](./format-properties.md) 的 `sample`「选哪一段当样本」。

### 缺依据时的兜底 role

模板和规范对数据表（`table-3line`）、脚注尾注（`footnote-body` / `endnote-body`）都没给依据时，要先问用户再从通用预设拷 role，问法和拷法见 [special-cases.md](./special-cases.md) §3。

### 冲突处理

有两种情况看起来都像"冲突"，处理方式完全不同，先分清是哪一种。

**语义冲突：两处说法互斥，必须选一个。** 例如规范写摘要不超过 800 字、模板批注写不超过 500 字；或模板同时提供本科和硕士两套互斥版本。这类必须在本任务裁决，按以下优先级：

1. 用户对本次任务的明确要求；
2. 正式格式规范中的明文要求；
3. 模板正文、批注或文本框中的明文说明；
4. 模板样本的实际格式；
5. 通用默认值。

高优先级覆盖低优先级时，`text_requirement` 里只写最终采用的要求，并引用被采用那一方的原文。裁决会实质改变论文结构、内容或提交合规性时先问用户。spec 里不能留下两个互斥版本让后面的任务选。

**格式来源叠加：不是冲突，不需要裁决。** 同一个 role 既有模板样本、又有说明文字给出的明文属性时，两个都填：`strategy=sample` + `target` 指向样本，明文属性写进 `properties`。`properties` 在拷完之后覆盖同名键，其余保留模板的。模型不需要自己先算出合并结果，也不需要为此写"最终选择"。

表格是这条规则的例外。整表样本和显式 `table_style` 不做 overlay：两者都在时执行器采用样本，忽略 `properties.table_style`。原因是说明文字通常只写了线型，缺行高、列宽、内边距和垂直对齐，合并出来的表反而比整表采样更差。所以表 role 有真实样本时优先写 `sample` + `target`，确实没有样本时才写显式 `table_style`；两者都写不报错，但校验器会提示 `table_style` 不生效。

## 4. 校验

写完 `paper_spec.json` 后跑校验器。这是本任务的硬性退出门禁：

```bash
request_id="<本任务生成的 request_id>"
paper_dir=$(sed -n '1p' "/tmp/paper_dir_${request_id}.txt")
skill_root=$(sed -n '2p' "/tmp/paper_dir_${request_id}.txt")
python3 "$skill_root/scripts/validate_paper_spec.py" --output-dir "$paper_dir"
```

**循环：按本文档写 → 跑校验器 → 按 ERROR 改 → 重跑。** 参数名记不全时用 `--help`，字段规则以 ERROR 为准。

- `PASS` 且 exit 0：可以进入下一任务；若还有 `WARN:` 行，逐条判断是"确实没有依据"还是"漏读了规范"，后者要回去补 spec；
- `FAIL` 且 exit 1：按 ERROR 修完重跑，不得带着 ERROR 往下走。

校验器只能验结构一致性，验不了语义对不对。"模板明明写了但 spec 里没有"这种问题可能完全不报，仍要靠编译 spec 时对照 brief 自行确认。

## 结束检查

- 每份材料职责明确，学生稿从未被打开或读取；
- `template_brief.txt` 已保留来源，足以独立编译 spec，后续不需要重读原始模板和规范；
- 论文基础必备结构及本次追加结构都在 components 里；已逐节列过 copy 候选，完整的封面、声明、授权书、固定表单没有被误写成 compose；component 和 role、copy 和 format sample 没有混用；
- 已判断章标题是连续、逐章新页还是逐章分节；需要逐章新页时，章标题 role 写了 `layout.start_new_page`；
- 有 Word 模板时：能整套沿用的 section 没写 `header_footer`，实例值占位用 `replacements` 替换，每个 section 写了 `page.section_id`，`document.toc.max_level` 按模板说明和现有目录条目判断过；目录收录层级的标题 role 都有大纲级别（样本无 `heading_level` 的已显式写 `outline_lvl`）；
- 页眉页脚引用的实例值都已在 `values[]` 声明，没有多声明用不上的值；
- 每个 `sample` / `table_style` role 都写了 `format.target`，每个 copy component 有一条 copy binding；
- 互斥规范已经解析，spec 不含学生坐标或学生质量判断；
- `validate_paper_spec.py` 输出 `PASS` 且返回 0，`WARN:` 已逐条判断过。

通过门禁即冻结 `paper_spec.json`（返工边界见 [SKILL.md](../SKILL.md#规范冻结与返工)）。
