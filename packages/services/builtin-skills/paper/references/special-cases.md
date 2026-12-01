---
description: "少数情况才读：页眉页脚局部覆盖 / 整节手写的字段与翻译表、自建多级列表的写法、缺依据时的兜底 role。命中才读，常规路径不用读。"
---

# 少数情况的写法

本文件只在下面三种情况命中时读，常规路径（有 Word 模板、能整套沿用）不用读。

| 命中 | 读哪一节 |
|------|----------|
| 某节页眉页脚要局部覆盖、整节手写，或没有 Word 模板 | §1 页眉页脚 |
| 规范要求章节编号，但模板没有自动编号 | §2 自建多级列表 |
| 模板和规范对数据表、脚注尾注的格式都没给依据 | §3 缺依据时的兜底 role |

## 1. 页眉页脚：局部覆盖与整节手写

判断什么时候写，见 [prepare-spec.md](./prepare-spec.md)「页眉、页脚与页码」。字段写在 `paper_spec.document.sections[].header_footer`，三种写法：

- **不写**：执行器按 `page.section_id` 从模板节推导整节页眉页脚和页码；
- **`{"base": "template", …}`（局部覆盖）**：以模板推导为底，只写要改的 `headers` / `footers` / `page_number`，不写 `action`；
- **整节手写**（不写 `base`）：执行器不再为这一节推导，这一节的页眉、页脚、页码要写全。

### 字段

整节手写时按需写全，局部覆盖时只写要改的：

- `action`：`write` / `clear` / `skip`（只用于整节手写）；
- `different_first_page`：节级的「首页不同的页眉页脚」，默认 `false`。只有模板该节确实有 `type=first` 的槽（brief 里能看到那一行）才写 `true`，并把 `first` 槽一起写上，否则该节首页是空白页眉页脚（校验器 WARN）；
- `headers[]`：`default` / `even` / `first` 槽，只认 7 个字段：`type`、`text`、`parts`、`alignment`、`text_format`、`paragraph_border`、`paragraph_format`；
- `footers[]`：普通页脚文字，只认 4 个字段：`type`、`text`、`alignment`、`text_format`（不支持 `parts`、边框和缩进间距）；
- `page_number`：位置、编号格式、起始值和是否续前节（`continue_from_previous`），只作用于本节。取值原样交给 `doc_set_page_number`：`format` 只能是 `decimal` / `romanLower` / `romanUpper` / `alphaLower` / `alphaUpper`（大写罗马写 `romanUpper`，不是脚注 `note_num_fmt` 的 `upper_roman`；brief 槽上的 `page_number=` 和节上的 `page_numbering=` 已经用这套词）；`position` 只能是 `left` / `center` / `right` / `inside` / `outside`；`scope` 写 `current_section`。

**格式字段一般不写。** 有 Word 模板时，页眉的对齐、字符格式、底边框、缩进间距由执行器从模板同节页眉抄有效值（模板把居中写在 `页眉` 样式上也抄得到）；页脚只抄字符格式，对齐不写时沿用 `footer` 样式；页码字符格式来自按名字迁进学生稿的模板 `footer` 样式（迁不成时回退抄模板页脚的有效格式）。brief 里的 `align=` / `font=` / `size=` 是事实，不是要转录的参数；只有规范明文要求和模板不一样时才写 `alignment` / `text_format` 等覆盖。

`parts[].type` 只有四种：

- `text`：字面文字，`{"type":"text","text":"…"}`；
- `value`：本次论文的实例值，`{"type":"value","value_ref":"component_values.<component>.<值 id>"}`。必须先在某个 component 的 `values[]` 里声明（见 [paper-spec.md](./paper-spec.md) §`components`），校验器会拦下没声明的引用；取不到值时排版跳过该片段并写进 `apply_brief.txt`；
- `ptab`：制表位，`{"type":"ptab","alignment":"right","relative_to":"margin","leader":"none"}`；
- `styleref`：STYLEREF 域，只写 `{"type":"styleref","role_id":"heading-1","switches":"\\n"}` 这一种形式。`role_id` 必须是 paragraph role；`style`、`code`、`role` 是执行器内部字段，不写——执行器在样式迁入后把 `role_id` 换成真实样式名并生成域代码。章节标题这种跟着页面变的文字用它，不要写成 `value`。

同一节的 `page_number` 与 `footers[]` 互斥：声明了 `page_number` 就只写页码，`footers[]` 整条丢弃。页码与其他文字混排在同一页脚（如「第 1 页」「— 1 —」）写不出来：优先写 `page_number`，缺的装饰文字交付时说明。

### 局部覆盖怎么写

- `page_number` 按键覆盖：只写 `format` 就只改格式；
- `headers` / `footers` 按 `type` 对上模板的槽，写了 `text` 或 `parts` 就换内容，没写的对齐、字体、边框保留模板的；
- 模板页脚是页码时写 `footers` 不生效（页码和页脚文字互斥），要改页码写 `page_number`。

### 整节手写怎么写

模板套版时对照 `template_brief.txt` 的 `## header_footer` 逐槽翻译（字段读法见 [brief-format.md](./brief-format.md)，槽为空的节不出现在那里，别当成“没有要求”）；没有模板时只按规范明文和用户 prompt 写。`parts` 里的 `style` / `code` 是来源事实：来源是纯文本就只记纯文本，**不能把固定文本页眉改写成 STYLEREF，也不能发明来源里没有的域**。

| brief / 规范里看到 | spec 怎么写 |
|--------------------|-------------|
| `text=` 是固定文字，每篇论文都一样 | `text`，照抄该槽可见文本 |
| `parts` 有 `type=styleref`，指向标题类样式（`标题 1*`、`1`、`附录 1`…） | `styleref` + 对应标题 role；要“第 N 章”加 `"switches":"\\n"`；不要抄模板样式名 |
| `parts` 有 `type=styleref`，指向非标题样式（如 `主题`，缓存文本是校名这类固定文字） | 按该槽 `text=` 写成 `text` |
| 该槽文字每篇论文都不同（论文题目、姓名…） | `value`，并在 component `values[]` 声明 |
| `parts` 有 `code=PAGE`，或该槽有 `page_number=` | 写 `page_number`：`start` / `continue_from_previous` 照抄对应模板节 `## sections` 行的 `page_numbering`；`format` 优先抄该槽 `page_number=`（PAGE 域带 `\* ROMAN` 等开关时它已改写），没有槽的节抄自己那行 `page_numbering`，页脚链接到上一节且两者不一致时照上一节槽写。不再写 `footers[]` |
| `parts` 有 `type=ptab` | `ptab` |
| 该节没有槽，或 `linked=true` | 前面几节写 `action=clear`；跟上一节同一套的，按上一节**再写一遍**，每个 OOXML 节各写自己的 |

手写时的三条约束：

1. **只声明真正要用的值**：页眉只用到论文题目，就不要把封面其余项都声明一遍；
2. **每个 section 的 STYLEREF 只引本节自己的标题 role**：摘要节引摘要标题、参考文献节引参考文献标题，不要所有节都引一级标题；引用的 role 在学生稿里没有实例时那个片段会被跳过；
3. **页码逐节声明**：每个要编页码的 section 自己写一条 `page_number`，不存在“写一次往后都生效”。

这里不写学生 section index、段落坐标或 Word 内部样式名。


## 2. 自建多级列表

模板没有自动编号、规范又要求章节编号时用（判断见 [format-properties.md](./format-properties.md)「自动编号」）。

自建多级列表时，一级/二级/三级标题共用同一个 `numbering_source_id` 和**同一份** `numbering_definition`，只改各自 `numbering_lvl`（1/2/3，对应 `lvl` 的 `"0"` / `"1"` / `"2"`）。三级都要填。

| 规范写法 | 屏幕上应显示 | 填什么 |
|----------|--------------|--------|
| "1 绪论"（章号只有数字加空格） | 1 | lvl0：`lvlText=%1`，`numFmt=decimal`，`suff=space` |
| "第一章 引言" | 第一章 | lvl0：`lvlText=第%1章`，`numFmt=STNumberFormat_chineseCounting` |
| "第1章 引言" | 第1章 | lvl0：`lvlText=第%1章`，`numFmt=STNumberFormat_decimal` |
| "2.1 实验方法" | **2.1**（不是"二.1"） | lvl1：`lvlText=%1.%2`，`numFmt=decimal`，且 `isLgl.val=true` |
| "2.1.1 …" | 2.1.1 | lvl2：`lvlText=%1.%2.%3`，同样 decimal + `isLgl` |

`%1` 套用章那一级的 `numFmt`：章级是 `chineseCounting` 时，节级不加 `isLgl` 就会显示成"二.1"。`isLgl` 只影响该级显示，章标题仍是"第X章"。"第一章"不是 `chinese_numbering` preset，那个 preset 出来的是"一、二、"。

"第一章"+"2.1"这套规范的完整写法，一级标题 role 的 `properties`：

```json
{
  "paragraph_style": {
    "alignment": "center",
    "outline_lvl": 0,
    "numbering_lvl": 1,
    "numbering_source_id": "chapter",
    "numbering_definition": {
      "lvl": {
        "0": {
          "ilvl": 0,
          "start": {"val": 1},
          "numFmt": {"val": "STNumberFormat_chineseCounting"},
          "lvlText": {"val": "第%1章"},
          "lvlJc": {"val": "STJcWml_left"},
          "suff": {"val": "STLevelSuffix_space"}
        },
        "1": {
          "ilvl": 1,
          "start": {"val": 1},
          "numFmt": {"val": "STNumberFormat_decimal"},
          "lvlText": {"val": "%1.%2"},
          "lvlJc": {"val": "STJcWml_left"},
          "suff": {"val": "STLevelSuffix_space"},
          "isLgl": {"val": true}
        },
        "2": {
          "ilvl": 2,
          "start": {"val": 1},
          "numFmt": {"val": "STNumberFormat_decimal"},
          "lvlText": {"val": "%1.%2.%3"},
          "lvlJc": {"val": "STJcWml_left"},
          "suff": {"val": "STLevelSuffix_space"},
          "isLgl": {"val": true}
        }
      }
    }
  }
}
```

二级标题 role 用同一份 `numbering_definition`，只把 `numbering_lvl` 改成 `2`；三级改成 `3`。规范没有章号要求就三项都不写。

## 3. 缺依据时的兜底 role

模板和规范对以下对象都没给任何依据时（有依据就照依据写，不拿预设补缺的键），要问用户：

- `table-3line`：没有数据表格式要求（含表题附近说明），也没有正文数据表样本；
- `footnote-body` / `endnote-body`：没有脚注/尾注格式要求，brief 的 `## footnotes` / `## endnotes` 里也没有带正文的样本。

跑校验器前把命中项合成一问：「材料没给出 X、Y 的格式要求，是否用通用规范设置？不接受则保留原稿格式。」按项处理回答：

- **接受**：从 `general-default-spec.json` 按 id 整条原样拷，字段和数值都不改（脚本按 `label` 认 role，脚注必须叫 `脚注正文` / `尾注正文`）。`sources` 加上预设那条 `general-default` 来源；
- **不接受**：照预设的 `id` / `label` / `kind` 建 role，`strategy=preserve`、`properties` 留空。不建的话学生对象会被当成 spec 漏项。

两种情况都把 role 加进正文 component 的 `roles[]`。预设里的其它 role 是无模板场景的写法，不要拷。

