---
description: "paper_spec.json 骨架：定义论文规范、组成部分、角色、模板绑定与版面要求的归属。"
---

# paper_spec.json

`paper_spec.json` 是与具体学生稿无关的论文规范。

## 谁读这份文件

同一份 JSON 里躺着两类内容，写法要求不一样，先分清再动手。

**一类被脚本解析，直接决定 Word 结果**，字段名和取值必须严格照本文写，写错会在 `validate_paper_spec.py` 报错：

- `sources[]` 的 `id` / `kind` / `media_type` / `path`；
- `document` 的 `defaults` / `page` / `sections[]` / `toc` / 各节 `header_footer`；
- `components[]` 的 `id` / `label` / `roles[]` / `render` / `layout` / `bindings[]`（只有 copy 区域用）；
- `roles[]` 的 `id` / `label` / `kind` / `format` / `layout`。

其中两处 `label` 不只是给人看的名字：`explicit` role 的 `label` 会成为注册进 Word 的样式名（缺省才退回 `id`；`sample` role 沿用模板真实样式名），copy component 的 `label` 会成为复制区 slot 名。

**另一类脚本只检查有没有、不解释内容，真正的读者是后面执行这些要求的模型**，要写成人能直接执行的中文要求：

- `paper` 下的全部字段；
- `roles[].content.text_requirement` / `components[].content.text_requirement`（会原样带进内容写回和排版阶段，供模型执行和自检，脚本不消费）。

内容要求来自模板说明、用户文件或用户 prompt 时，`text_requirement` 里直接引用原文，例如"摘要字数一般不超过800字（规范原文）"；格式依据（样本位置、样式名）已经在 `format.target` 里，不用再写。

顶层结构：

```json
{
  "schema_version": 1,
  "paper": {},
  "sources": [],
  "document": {},
  "components": [],
  "roles": []
}
```

## `paper`

记录论文级语义要求：

```json
{
  "title": "",
  "paper_type": "",
  "topic_requirement": "",
  "task_requirement": "",
  "global_content_requirements": []
}
```

- `title`：用户明确给出的题目；没有则留空，不从学生稿补。
- `paper_type`：本科论文、硕士学位论文、课程论文等。
- `topic_requirement`：论文研究对象、范围和必须回答的问题。
- `task_requirement`：生成、修改、扩写、仅排版等用户授权。
- `global_content_requirements`：无法归入单个 component 或 role 的内容要求。全局**格式**要求不写这里（没有执行者），写进 `document.defaults.properties` 或对应 role 的 `properties`。

## `sources`

只记录规范依据，不记录学生稿内容：

```json
{
  "id": "school-template",
  "kind": "template",
  "media_type": "docx",
  "path": "/absolute/path/template.docx"
}
```

`kind`：

- `template`
- `format_spec`
- `user_prompt`
- `general_default`

用户 prompt 来源可以没有 `path`，改写为 `text`；`general_default` 用 `preset_id` 代替 `path`。每个 `id` 必须唯一。

**取样和复制只能用同一份 Word 来源。**排版执行器一次只读一份模板快照，不同 Word 的 `para_idx` 各编各的，跨来源采样会让坐标落到另一份文档上。`sources` 里可以同时登记多份 Word（比如一份模板加一份 Word 格式规范文件），但只能挑一份去采样和复制；另一份只能当文字依据，把要求写成 explicit properties 或 `text_requirement`。校验器会拦。

只有 `media_type` 是 `docx` / `doc` 的来源能被取样或复制。PDF、TXT 和 `general_default` 提供的是文字依据，只能写成 explicit properties 或 `text_requirement`，不能作格式采样、样式迁移或区域复制的来源。

## `document`

放置不能归属于单个 role 的要求：

```json
{
  "defaults": {
    "properties": {
      "paragraph_style": {},
      "run_style": {}
    }
  },
  "page": {},
  "sections": [],
  "toc": {}
}
```

页眉、页脚与页码只写在 `document.sections[].header_footer`，不要放在 `document` 顶层。

### `defaults`

全文默认段落和字符格式。**有 Word 模板时执行器总是迁移模板的主题字体（Theme Font Scheme）和文档默认格式（`docDefaults`，原样整体替换学生稿的，模板没写的语言、字号、段距也一并清掉），不用写任何来源字段。** `defaults` 只有一个 `properties`：

- 规范明文、用户要求另有全局格式要求时写进来，迁移之后以它覆盖同名键；
- 没有模板（PDF / TXT 规范、通用兜底）时，全文默认格式只能来自这里；
- 没有依据时保持空属性，不把常见论文习惯当成规范。

常用段落属性包括对齐、缩进、段前段后和行距；常用字符属性包括中西文字体、字号、粗体和斜体。字段见 [format-properties.md](./format-properties.md)。

### `page`

全文页面基线 `{"properties": {…}}`，例如纸张、方向、页边距和装订线，主要给没有模板的情况用。有模板时页面按各 section 的 `page.section_id` 从模板节采样，这里一般不写；局部 section 与全文不同时，在对应 section 的 `page.properties` 覆盖，只覆盖明确键。页面属性不从学生当前 section 继承。

常用 properties：`page_width`、`page_height`、`orientation`、四边 margin、`header_distance`、`footer_distance`、`gutter`、首页不同和文档网格。长度统一为 pt。

### `sections`

描述抽象分节规则，不写学生段落坐标：

```json
{
  "id": "main-body",
  "components": ["chapter-body"],
  "start_type": "new_page",
  "page": {"section_id": "tpl-sec-5"},
  "header_footer": {}
}
```

一条 section 表示连续使用同一套页面、页眉页脚和页码规则的内容区，不等于论文的一章。

**spec 里有 Word 模板来源时，每个 section 都必须写指向模板节的 `page.section_id`**（页面设置、页眉页脚都按这个模板节采样），模板节 id 取自 `template_brief.txt` 的 `sections`。规范明文要求某项页面设置和模板不同时，在同一个 `page` 里加 `properties` 覆盖。这不是可选项：有 Word 来源时排版按模板节重建分节，模板节的归属标记和 `template_section_id` 都是采样时才生成的，漏写会在排版分节阶段失败。只有完全没有 Word 来源（纯规范文本套版）时才可以省略 `page`。

section 的页面设置使用来源模板节采样时：

```json
{
  "id": "front-matter",
  "components": ["cover", "abstract-zh"],
  "start_type": "new_page",
  "page": {"section_id": "tpl-sec-1"},
  "header_footer": {}
}
```

- 一个来源模板 `section_id` 只能对应一个 spec section，不能让两个 spec section 重复采样同一模板节；
- 模板中本来位于同一 OOXML 节、且共用页面/页眉页脚规则的多个 component，应列入同一个 spec section；
- 只要求另起一页、不改变节级规则时，用 component 的 `layout.start_new_page` 和 `page_starts[]`，不能为换页机械拆 section；
- 确实需要两个不同目标节时，第二个节必须使用自己的来源模板节，或按正式依据写 explicit 页面属性。

“不等于论文的一章”不是“禁止按章分节”。当来源模板以每章一个 OOXML 节实现章级页眉或其他节属性时，使用可重复 section：

```json
{
  "id": "main-body-chapter",
  "components": ["main-body"],
  "repeat_for_role_id": "heading-1",
  "start_type": "new_page",
  "page": {"section_id": "tpl-sec-5"},
  "header_footer": {}
}
```

- `repeat_for_role_id` 必须引用 `kind=paragraph` 的 role；
- 该 role 必须声明 `layout.start_new_page=true`（内容写回阶段按它为每章生成新页意图）；role 不用写 `layout.section_id`，归属由这里的 `repeat_for_role_id` 推出；
- task 3 按学生实际章标题个数展开 section 实例；同一个 spec section 可以展开多次，但每个实例要有唯一 `instance_id`；
- 若章间只有换页、没有不同节级规则，不写 `repeat_for_role_id`，只用 role 级新页意图。

### `toc`

目录是论文必备结构：`document.toc` 必填。目录插在目录标题 role 后面，不需要写坐标。

- `action`：`auto`（重建目录）/ `skip`；
- `title_role_id`：目录标题 role，必填，指向一个单独的 paragraph role（目录标题自己 `outline_lvl=9`，不收进目录）；
- `max_level`（`action=auto` 必填，1-9）：几级标题进目录。按这个顺序判断：
  1. 模板说明、批注或规范明文写了（「目录列至三级标题」）就照写；
  2. 没写时看模板现有目录条目：`template_brief.txt` 里 `pstyle=toc N` 的段出现到第几级就写几（目录缓存可能和域开关对不上，例如条目里有 `toc 4` 而域只收三级，以条目为准）；
  3. 模板目录是手打的纯文本（没有 `toc N` 样式），看目录条目写到了第几级（如出现 `1.2.1` 这种三级编号就是 3）就写几；
- `styles`：只在没有 Word 模板时写，`toc 1` / `toc 2` / `toc 3` 的 explicit properties；有模板时目录样式从模板目录条目取。

标题是否收录看它的大纲级别：不收录的标题 role 显式设置 `outline_lvl=9`；要收录但样本样式没有大纲级别的 role（brief 里无 `heading_level`）显式写 `outline_lvl=目录级别−1`，判断见 [format-properties.md](./format-properties.md) 末尾「要进目录的标题 role」。

### `header_footer`

**有 Word 模板时先按 [prepare-spec.md](./prepare-spec.md) 的「页眉、页脚与页码」判断能不能整套沿用模板，能沿用就不写本字段。** 三种写法：

- **不写**：执行器按 `page.section_id` 从模板节推导整节页眉页脚和页码；实例值占位用 `values[].replacements` 的 `target=header_footer` 替换；
- **`{"base": "template", …}`**：以模板推导为底，只写要覆盖的 `headers` / `footers` / `page_number`，不写 `action`；
- **整节手写**（不写 `base`）：执行器不再为这一节推导，页眉、页脚、页码要写全。

后两种的字段、局部覆盖规则、逐槽翻译表见 [special-cases.md](./special-cases.md) §1。`value_ref` 引用的实例值必须先在某个 component 的 `values[]` 里声明（见 §`components`）。

## 论文基础必备结构

编译 spec 时先建立完整结构清单，再解析模板、规范和用户要求对它的增减。不能因为学生稿没有某部分就把它判成可选。

完整论文的基础 component：

1. `cover`：封面；
2. `declaration`：原创性或学术诚信声明；
3. `authorization`：论文使用授权书；
4. `abstract-zh`：中文摘要与关键词；
5. `toc`：目录；
6. `main-body`：正文；
7. `references`：参考文献；
8. `acknowledgements`：致谢。

copy component 的占位值写入 `values[]`；compose component 中可独立排版或检查的可见对象写成 role。同一个语义不需要为了“值”和“role”各复制一套要求。

模板、规范或用户要求明确出现并适用于本次论文时，追加为 required component，例如：

- 英文摘要与英文关键词；
- 图目录、表目录、符号表；
- 附录；
- 个人简历；
- 攻读学位期间成果目录；
- 文献综述；
- AI 工具使用声明；
- 学校要求的评阅、答辩或过程表单。

处理规则：

- 正式规范明确某部分不放入论文正文、改为单独提交时，可以把该 component 标为 `required=false`，在它的 `content.text_requirement` 里引用规范原文说明。
- 模板同时提供本科/硕士/博士、学术型/专业型等互斥版本时，只保留本次适用的一组；无法判断先问用户。
- 学校专属声明、授权书和封面固定文案优先 copy 或使用规范原文；没有来源时不得编造。
- 通用默认规范可以提供非学校专属声明正文，但必须明确其来源为 `general_default`。
- 题目、作者、导师等字段值不属于论文规范；spec 只声明有哪些值和值来源策略，实际值由内容写回取得。

## `components`

component 是有顺序、完整性、分页或整体复制意义的论文组成部分：

```json
{
  "id": "abstract-zh",
  "label": "中文摘要",
  "required": true,
  "order": 30,
  "repeat": {"min": 1, "max": 1},
  "roles": ["abstract-title", "abstract-body", "keywords"],
  "values": [],
  "content": {},
  "layout": {
    "start_new_page": true
  },
  "render": {
    "strategy": "compose"
  },
  "bindings": []
}
```

- `required` 与 `repeat` 决定完整性检查。
- `order` 决定 component 的相对顺序；值之间允许留空档。
- `roles[]` 列出可出现在该 component 中的原子 role。
- `values[]` 声明这份论文有哪些实例值（题目、姓名、学号……）。**声明依据是有消费者**：该值要么被占位替换用到（copy 区域或模板页眉页脚，写 `replacements`），要么被手写页眉页脚的 `value_ref` 引用；用不到的值不要声明。
- `content` 放 component 整体要求，例如摘要由哪些部分组成。
- `layout` 放另起页要求（component 归哪个 section 只看 `document.sections[].components`，这里不写）。`start_new_page=true` 要求内容写回为该 component 写一条新页意图；`order` 最小的那个 component 和 `copy_region` component 例外，前者由文档开头满足，后者由复制回来的分节自带。
- `render.strategy` 只允许 `compose` 或 `copy_region`。
- `render.section_action` 只对 `copy_region` 有意义，取 `preserve` 或 `rebuild`，不写按 `preserve`：复制回来的块沿用来源的分节和页面属性，还是删掉节界按本文的 section 重建。

`copy_region` 必须通过 binding 指向一个 Word 来源中的连续区域，它的内容就是复制回来的整块，所以不需要 `roles`；`values[]` 只写需要替换占位的值（带 `replacements`），要被页眉页脚引用的值无论走 copy 还是 compose 都要声明。封面、声明和复杂表单等整体对象优先建 component，不使用 role 名称前缀表达父子关系。

哪些内容“格式跟着复制来源走、不再另套格式”由 component 模型决定：`copy_region`
component 的名称就是执行器里的复制区 role 名，它覆盖的段落不注册也不套样式。role 名称
本身不带这层语义，`封面学校`、`封面-学校` 这类 compose role 都会正常注册并套用格式。

唯一的约束是不能重名：某个 role 的 `label` 与 `copy_region` component 的名称相同时，
它会被整体当成复制区跳过样式，校验器直接报错，改用其他 `label` 即可。

`section_action=preserve`（含默认）时，该 component 必须独占一个 `document.sections` 条目。模板里各自独立成页的区域（成果页、声明页、致谢页）要拆成各自的 section，合并成一个"文后部分"会让保留下来的节界对不上边界，排版阶段直接失败。

role 也可以声明实例级分页规则：

```json
{
  "id": "heading-1",
  "kind": "paragraph",
  "layout": {
    "start_new_page": true
  }
}
```

- `start_new_page=true` 表示该 role 的**每个学生实例**都必须有新页意图；
- 目标可由已有分页 section 满足，否则执行器使用段前分页；
- 被某个 section 的 `repeat_for_role_id` 引用时，每个实例还必须展开为该可重复 section 的起点（由 section 推出，role 里不写）；
- role 的分页规则是结构语义，不属于 `format.properties.paragraph_style`。

值声明示例（`components[].values[]` 里的一项）：

```json
{
  "id": "paper-title",
  "label": "论文题目",
  "required": true,
  "replacements": [
    {
      "binding_id": "cover-copy",
      "placeholder": "论文题目"
    }
  ]
}
```

编译 spec 时只声明有哪些值和模板占位原文，不读取学生值。取值顺序默认是：`paper` 里的同名字段（如论文题目取 `paper.title`）→ 学生稿 → 问用户；只有要改这个顺序时才写 `value_sources`（如 `["ask"]` 只问用户）。内容写回创建学生工作面后才解析实际值；缺失 required 值时会询问用户。

`replacements[]` 是占位替换的可选块，两种目标：copy 区域写 `binding_id` + `placeholder`；模板推导的页眉页脚写 `{"target": "header_footer", "placeholder": "<模板页眉里的占位原文>"}`（不挂 binding，替换所有节页眉页脚里的文本片段）。没有占位可替换的值不写它。页眉页脚要引用某个实例值时也必须先在这里声明（此时通常不写 `replacements`），引用写法见 [special-cases.md](./special-cases.md) §1 的 `value`。

## `roles`

role 是可独立识别、检查和排版的原子语义类型：

```json
{
  "id": "abstract-body",
  "label": "摘要正文",
  "kind": "paragraph",
  "content": {
    "text_requirement": "中文摘要正文；缺失时根据正文归纳，不编造正文没有的结论或数据。"
  },
  "format": {
    "strategy": "sample",
    "target": {"type": "paragraph", "para_idx": 27},
    "properties": {}
  }
}
```

一个 role 只有一套 `content` 和一套 `format`，被多个 component 复用时所有实例解析出同一份结果。因此**同一语义在不同 component 需要不同格式时，必须拆成不同 role**：正文和附录正文缩进不同就拆 `body-text` / `appendix-body`，正文标题和附录标题编号方式不同就拆 `heading-1` / `appendix-title`。不要复用一个 role 再指望在别处覆盖它，`format` 没有 component 级别的例外通道。

反过来，格式和内容要求完全一致的语义可以共用一个 role，例如声明和授权书的签名行。

### `kind`

初始取值：

- `paragraph`
- `character`
- `table`
- `cell`
- `image`
- `footnote`
- `endnote`

角色绑定对象必须与 `kind` 对应，不能把段落 role 标在表格或图片上。

### 段落 role 与字符 role

拆分判定只在这里定义，编译 spec 建 role、排版阶段绑定学生对象都按这一节执行。

**默认一段一个段落 role。** 只有一种情况要另建 `kind=character` role：同一段里有几种真实样例片段、字符格式各不相同，例如关键词段的标签「关键词：」和内容、段末公式编号，或规范只要求格式化其中一段文字。下面两种都不算：

- `template_brief.txt` 把一段展开成多个 run：物理 run 多只是 Word 的切分，整段字符格式一致就不拆；
- 段里混着说明文字（括号注、「用×体×号」、红字提示）：说明讲的是格式要求，不是格式样例，见下面「样例段混着说明文字」。

公式本体这类非文本对象不为凑角色新建字符 role。

**要拆时，spec 这样写**（以关键词段为例）：

- 一个段落 role，`target` 指向这一段（`{"type":"paragraph","para_idx":N}`，不写 `run_idx`），只管段落格式，`properties` 只写 `paragraph_style`；
- 每种片段一个字符 role，`target` 指向**同一段**里对应的 run（`{"type":"run","para_idx":N,"run_idx":M}`），`properties` 只写 `run_style`；段里的说明 run 不当样本；
- 段落 role 和字符 role 都列进所属 component 的 `roles[]`。

排版阶段学生段只需把片段绑到字符 role，段落 role 由执行器按「字符 role 的样本 run 在哪个段落 role 的样本段里」补上（见 [bind-and-render.md](./bind-and-render.md) §2「段落与字符」）。所以字符 role 的样本 run 必须和段落 role 的样本在同一段。

**样例段混着说明文字，不拆：** 段落 role 的 `target` 加 `run_idx` 指向真实样例那个 run（`{"type":"paragraph","para_idx":N,"run_idx":M}`，`M` 取该段 run 行），字符格式就从这个 run 取，说明文字自身的红色、加粗、字体不会被采进来；说明里写出的格式要求写进该 role 的 `format.properties`。不写 `run_idx` 时字符格式取段内第一个正文字，说明在段首就会被采进来。要拆的段（关键词段）里也有说明 run 时，说明 run 不当样本就行，段落 `target` 照旧不写 `run_idx`（段内有字符 role 时段落 role 只拷段落格式，写了也不生效，校验器会 WARN）。

### `content`

只有 `text_requirement` 一个字段：一段中文，写清这个 role 该写什么。读者是执行内容写回的模型，不是脚本，所以按人能直接执行的方式写，`content` 出现其他键校验会报错。

该说的都放进这一段话，不拆字段：

- 写什么、写多少、用什么体例，例如"关键词 3—5 个、词间用分号分隔"；
- 必须原样使用的文字，直接写进来，例如"缺失时新增固定标题「参考文献」"；
- 缺失时怎么办——生成、询问用户还是就当没有，例如"缺失时询问用户，不要编造"；
- 这个 role 特有的改写边界，例如"保留学生原有著录体例和顺序""公式本体不改写"。

没有特殊要求就留空字符串，不用凑话。改写授权的通用规则由内容写回统一执行（见 `revise-content.md`「改动范围」），不必每个 role 重复一遍——只写这个 role 不一样的地方。

### `format`

```json
{"strategy": "sample", "target": {"type": "paragraph", "para_idx": 27}, "properties": {}}
```

`strategy` 决定格式来源，`target` 指向模板里的样本，`properties` 保存规范明文要求的可执行属性。编译 spec 时**不必查模板 live 属性**：有样本就 `sample` + `target` 交给执行器拷；没有样本就把规范明文写进 `properties` 用 `explicit`（见 [prepare-spec.md](./prepare-spec.md)「为什么不用查模板格式」）。

- `sample`：段落 / 字符 role 把 `target` 指向的模板样本格式整份拷到学生对象（等同 `copy.deepcopy`，见 [format-properties.md](./format-properties.md) 的 `sample`）；表 / 单元格 role 采整表 / 单元格实际属性；
- `explicit`：以空格式为底，只使用 `properties`，注册成 role 名样式；不写 `target`；
- `table_style`：迁移 `target` 指向的真实 Word table style；
- `preserve`：不主动修改格式，不写 `target` 和 `properties`。这类 role 照常绑定到学生对象——它的作用是认出对象并声明“别动”——执行器不为它注册样式，也不要求模板里有同层样本。

`sample` 的 `properties` 在拷完之后覆盖同名键；`explicit` 不与学生当前格式合并，未写键保持未指定。

表格是例外：整表 `sample`、真实 `table_style` 迁移和 `explicit properties.table_style` 三种来源不做 overlay，执行器按这个顺序取第一个可用的。两者都写不算矛盾，只是显式 `table_style` 不会生效。单元格文字和段落格式通过 `kind=cell` 的 role 单独处理。

论文数据表既没有明文格式/线型要求、也没有可用表样本时，不能自行写 `preserve`，按 [special-cases.md](./special-cases.md) §3 问用户后处理。

完整属性、编号、脚注和表格规则见 [format-properties.md](./format-properties.md)。

#### `target` 怎么写

坐标全部取自 `template_brief.txt`，是模板里的来源坐标，不是学生坐标。来源就是 spec 里那份 Word；登记了多份 Word 时执行器按复制区用的那份、再按 `kind=template` 那份推断，推不出来会报错，这时在 `format` 里加 `source_id`。

- `{"type":"paragraph","para_idx":N}`：段落样本；可加 `run_idx`（字符格式取本段哪个 run，取值见该段的 run 行；不写取段内第一个正文字）；
- `{"type":"run","para_idx":N,"run_idx":M}`：字符 role 的样本 run。什么时候该建字符 role 见「段落 role 与字符 role」；
- `{"type":"table","table_idx":N}`：表格样本；
- `{"type":"cell","table_idx":N,"row":R,"col":C}`：单元格样本；
- `{"type":"style_name","style_name":"三线表"}`：只用于 `table_style`，写来源 Word 里 table style 的完整名称。`sample` 不能用它，必须指向具体段 / run / 表 / 单元格。

同一个来源对象只能当一个 role 的样本。

### component 的 `bindings`

只有 `copy_region` component 用 binding 指向要整块复制的区域，一个 copy component 恰好一条：

```json
{
  "id": "cover-copy",
  "source_id": "school-template",
  "purpose": "copy_region",
  "target": {"type": "section", "section_id": "tpl-sec-1"}
}
```

target 只用 `paragraph_range`（`start_para_idx` + `end_para_idx`，闭区间，坐标取自 `template_brief.txt` 的 `## blocks`）、`section`（整节，`section_id` 取自 `## sections`）、`table`（`table_idx`）三种。区域跨节但不是整节时用 `paragraph_range`，并在 `render.section_action` 说明分节处置。复制是整块搬运：区间内的文本框和形状一并复制（批注不会），所以不必为避开模板的填写说明框缩小范围，任务二会在改字工作面里统一删。binding 的 `id` 会被 `values[].replacements[].binding_id` 和内容写回的 copy 占位引用。

## 与学生实例的边界

下面内容不得写进 `paper_spec.json`：

- 学生段落的 `para_idx`；
- 学生稿当前缺少哪些 role；
- 学生稿内容质量；
- 学生稿应该删除或移动的具体段落；
- 学生 copy 后产生的新坐标；
- 执行后生成的 Word `style_id`、格式包 `format_blob`。

它们分别属于 `student_brief.txt`、`student_roles.json`、`student_layout.json` 或执行回执。
