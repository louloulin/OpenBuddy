---
description: "任务二按需读取：收集 spec 声明的实例字段（封面题目、姓名等），复制 Word 固定区域后在脚本导出的改字工作面 student_fill.md 里填占位、删说明文本框和形状，再由脚本写回。"
---

# 实例字段与占位替换

两种情况要读本文件，做到的步骤不同：

- spec 里存在 `render.strategy=copy_region` 的 component：§1 收集值、§2 改字（填占位、删说明框）、§3 写回并重拉，全做；
- 只是有 component 声明了 `values[]`（例如 compose 封面的论文题目要被页眉引用，或 `replacements` 的 `target=header_footer` 要替换模板页眉里的占位）：只做 §1，值交给排版阶段的页眉页脚用，页眉页脚里的占位由排版脚本替换，这里不改。

目标：把 spec 声明的实例值取齐，并把模板占位替换为本次论文的实例值。

**取值属于本任务，和 component 走 copy 还是 compose 无关**：页眉页脚只能从这里取动态值，不能回头读学生正文。本文件的步骤嵌在内容写回里（整体流程见 [revise-content.md](./revise-content.md)）：§1 的取值必须早于删除学生原区域，§2、§3 在 `apply_restructure.py` 写回之后。

## component_values.json

```json
{
  "schema_version": 1,
  "components": {
    "cover": {
      "paper-title": "面向……的研究",
      "author": "张三",
      "student-id": "20260001"
    }
  }
}
```

值 id 必须来自 `paper_spec.components[].values[]`，不能临时创造同义值。脚本在每次重拉时把它并进 `student_roles.component_values`（幂等，同名字段以文件为准），模型不手改 `student_roles.json`。

## 1. 收集值

进入本说明时，待写回的 `student_restructure.md` 已经存在。

**取值必须发生在删除学生原区域之前。** 题目、姓名、学号、导师这些值往往只存在于学生自己那份封面或声明页里，一旦在工作面上把原区域换成 copy 占位或按 compose 要求改写过，值就没地方取了。

顺序固定为：

1. 从工作面上还没被动过的学生原区域提取值，写出 `component_values.json`；
2. 有 copy 区域时，再在 `student_restructure.md` 里删除原区域、写 copy 占位，然后写回并执行复制。

按这个顺序取值（值上写了 `value_sources` 时按它写的顺序）：

- `paper.*`：`paper_spec.paper` 里有同名字段（如论文题目 `paper.title`）且不为空时直接用；
- `student_restructure`：从工作面提取，此时原区域必须还在；
- `ask`：仍缺少 required 字段时询问用户。

字段只能来自 spec、工作面或用户回答，不得编造姓名、学号、导师或学校。取不到值、用户也没提供（包括用户说「先空着」）时，这个值不写进 `component_values.json`，复制区里对应的**模板占位原样保留**（只有格式说明、没有占位符的格改成「待填写」+ 字段名，见 §2「没有值的占位」），并记进交付说明；只有用户明确要求删掉占位时才删。这些字段一旦被页眉引用，排版阶段会跳过那个片段。

## 2. 改字：在 student_fill.md 里填占位、删说明框（有 copy 区域时）

`apply_restructure.py` 写回成功后，脚本自动把复制区导出成 `$paper_dir/student_fill.md`（导出原稿 `student_fill.md.export.bak`），并打印 `[next]` 提示。只改这份文件，不要用别的方式改字或删形状。工作面只含复制区；页眉页脚里的文本框不在这里，归排版阶段。

### md长什么样

```text
<!-- paper:fill-p para_idx=3 -->
论文题目

<!-- paper:fill-p para_idx=10 -->
姓名与学号⟦unknown⟧    □□□   3190101234   

<!-- paper:fill-p para_idx=12 -->
作者：[^tb1]XXX

<!-- paper:fill-p para_idx=21 readonly=break_only -->
⟦page_break⟧

<!-- paper:fill-table para_idx=68 -->
| 姓名 |  | 学号 |
| --- | --- | --- |
| 指导教师 | □□□教授[^tb2][^tb3] | 合作导师 |

<!-- paper:fill-table para_idx=75 format=html -->
<table>
<tr><td>学位类别</td><td colspan="3">论文题目（不超过20字）<br>（论文题目用楷体一号……）[^tb4]</td></tr>
<tr><td>导师&lt;副&gt;</td><td colspan="2" rowspan="2">□□□</td><td>职称</td></tr>
<tr><td>密级一般为公开↵如果涉密，须……</td><td></td></tr>
</table>

<!-- paper:fill-table para_idx=80 format=html -->
<table>
<tr><td>保密</td><td>□公开</td><td>□内部</td></tr>
<tr><td>备注</td></tr>
</table>

<!-- paper:textboxes -->
[^tb1]: 矩形 1（textbox）
[^tb1.1]: （姓名用楷体）
[^tb2]: 直接连接符 7（shape）
[^tb3]: 矩形 8（textbox）
[^tb3.1]: 无副导师不列此项
[^tb4]: 矩形 9（textbox）
[^tb4.1]: （楷体三号）
```

- `paper:fill-p`：一个段落，紧跟标记的下一行就是正文；
- `paper:fill-table`：一张表，用原生 markdown 表格展示。第一行就是表格的第 1 行（不是另加的表头），第二行 `| --- |` 只是 markdown 语法；格子里的 `|` 写作 `\|`，格子首尾的空格不保留；
- `paper:fill-table … format=html`：表里有合并单元格，或者各行格子数不一样，用 HTML 表格展示。一个 `<tr>` 一行表格，一个 `<td>` 一个格子；`colspan="N"` 表示这格横跨 N 列，`rowspan="N"` 表示往下跨 N 行，被上面格子跨过去的位置不再出 `<td>`，整行都被跨过时写成空的 `<tr></tr>`；有的行在 Word 里就比别的行短（例中 para_idx=80 第 2 行只有一格），这种行的 `<td>` 就少几个，照样只改字；
- 两种表格的格子里：`↵` 分隔格内原有的多段（例中"密级一般为公开↵如果涉密，须……"是两段），`<br>` 是段内的软回车（例中题目占位和后面的格式说明在同一段、中间换了行）；字面的 `&`、`<`、`>` 写作 `&amp;`、`&lt;`、`&gt;`；
- `[^tbN]`：文本框 / 形状 / 分组在正文或单元格里的锚点，`N` 只是本工作面里的编号；
- `⟦…⟧`：段里改不了的内容，比如 `⟦image⟧` 图片、`⟦math⟧` 公式、`⟦unknown⟧`（多半是标签和下划线之间的制表符）。它原样留在原位，两侧的文字照常改；
- `readonly=…`：整段只读，例如 `break_only`（只有分页 / 分节符）、`line_break`（段内有手动换行）；
- 文末 `<!-- paper:textboxes -->`：`[^tbN]: 名字（类型）` 是框头行；`[^tbN.K]: 文字` 是第 N 个框里的第 K 段，分组的子文本框按顺序连续编号，框头里列出了子项。

### 能做的事

1. **改字**：直接改段落正文、单元格文字、框内段落文字，值来自 `component_values.json`。只改占位那一截，别整段重写：例如"关键词：XXX"只把 XXX 换成实例值，标签"关键词："原样保留；整段重写时新字会统一沿用段首那个 run 的格式。模板里的占位常是红色字，脚本写完会把新字里的红色自动收成黑色，不用在意颜色。
2. **给空段 / 空单元格 / 空的框内段落填字**：直接在空值处写，markdown 表格和 HTML 表格的空格子都可以填（HTML 写在 `<td></td>` 中间）。
3. **删文本框 / 形状**：删掉正文或单元格里的 `[^tbN]`，同时删掉 sidecar 里它的框头行和全部 `[^tbN.K]` 行。只删框本身，它所在的段落不动；删完多出来的空段交给排版阶段处理。
4. **删单元格里的说明文字**：
   - 软回车后面跟着说明时，把 `<br>` 连同说明一起删掉，占位改成实例值。例：`论文题目（不超过20字）<br>（论文题目用楷体一号……）[^tb4]` → `基于多任务学习的文本情感分析研究[^tb4]`（这里同时删了框 tb4，sidecar 也要删）；
   - 整段都是说明时，把 `↵` 之间那段的字删空，`↵` 本身保留。例：`密级一般为公开↵如果涉密，须……` → `公开↵`。写回时删空的段整段删掉；格里最后一段删空后会留一个空段，不影响版面。

   模板中的"（论文题目用楷体一号……）"这类文字是给填表人的格式说明，应当删除，不是要执行的格式要求。
5. **没有值的占位**：`component_values.json` 里没有这个值时，占位**原样保留**，不改不删——删了学生就不知道该往哪填。例：`××××××××（学生姓名用Times New Roman 小四，居中对齐）` → `××××××××`，`XXX 教授`、`二〇XX年X月`、`Prof. ××××××` 原样不动。占位旁边的格式说明照第 4 条删。模板这一格**只有格式说明、没有占位符**的（例如姓名格里只写着「宋体四号」），把说明换成「待填写」+ 字段名，例如 `宋体四号` → `待填写姓名`、`（Times New Roman 小四）` → `待填写英文题目`；字段名取这一格的标签或 spec `values[]` 的 label。保留和改成「待填写」的每一项都写进交付说明「待填写」。
6. **勾选项**：按完整可见短语改，例如 `□公开论文` → `☑公开论文`。只改明确选择的项；用户没有提供选择时保持未勾选并询问，不自行判断。

### 不能做的

- 改标记行、增删块、调换顺序；增删表格的行或列，改分隔行；
- 改 HTML 表格的结构：增删 `<tr>` / `<td>`，改 `colspan` / `rowspan`，加别的属性（`style` 等），在 `<td>` 外面写字；一个 `<tr>` 必须写在一行里；
- 在格子里写标签（`<b>`、`<p>` 等）；`<br>` 只能删，不能新增；
- 换行或加段：一段只写一行；单元格里的 `↵` 不能增删（不要的段把字删空即可）；
- 新增或挪动 `[^tbN]`，改框头行；
- 改、删、挪 `⟦…⟧`，或者把 `[^tbN]` 挪到 `⟦…⟧` 的另一侧；两个 `⟦…⟧` 紧挨着时，它们中间没有坐标，不能往中间填字；
- 改 `readonly=…` 的段、表格标记里 `readonly_cells=` 列出的格（例如格里嵌着表格）、框头里标为"只读段"的框内段落——这些只能删掉其中的 `[^tbN]`。

### 判断删哪些框

按框头行的类型逐个判断：

- `shape`：全删。论文不需要形状，这类通常是模板的装饰框、连接线、指引箭头；保留时校验会给 WARN；
- `textbox`：看 `[^tbN.K]` 的文字决定：
  - 删：模板填写说明，如"（论文题目用楷体一号……）""此处填写……"、格式要求、提示语，以及空框；
  - 留：封面信息（题目、姓名、学号、导师等，改成实例值后保留），以及学生自己的内容；
- `group` / `canvas`：看框头里列出的子项。子项只有 `shape` 和说明类 `textbox` 时整组删；含 `picture`，或含需要保留的 `textbox` 时整组保留，改其中要保留的文字，交付时提示用户手工处理组内多余部分。

拿不准的文本框（看不出是说明还是信息）保留，记进交付说明，不要猜着删。

## 3. 写回并重拉（有 copy 区域时）

```bash
request_id="<本次请求的 request_id>"
paper_dir=$(sed -n '1p' "/tmp/paper_dir_${request_id}.txt")
skill_root=$(sed -n '2p' "/tmp/paper_dir_${request_id}.txt")
student_copy=$(sed -n '3p' "/tmp/paper_dir_${request_id}.txt")
python3 "$skill_root/scripts/apply_restructure.py" \
  --output-dir "$paper_dir" \
  --student-copy "$student_copy" \
  --fill
```

脚本先校验，校验报告（ERROR / WARN / 统计）直接打在命令输出里，不落文件：有 ERROR 时不动 Word，按报告改完再跑；WARN 当场判断是有意为之还是漏改。校验通过后脚本删框、改字、`save_file`，再自动重拉：覆盖 `student_content_snapshot.json`、`student_brief.txt`，按最新文档重建 `student_roles.json` 骨架（所有 `role_id` 留空；`copy_regions[]`、`page_start_intents[]` 和 `component_values` 从上一版保留，`component_values.json` 的实例值也在这一步并进去）。不用再另跑 `rebuild_student_surface.py`。`--dry-run` 只校验并打印计划，不动 Word。

失败时按脚本最后一条提示处理，通用的恢复原则见 [revise-content.md](./revise-content.md) 的「写回失败怎么恢复」，改字这一步特有的是：

- **没写就停了**（校验 ERROR，或写前发现学生副本在导出之后被改过）：学生副本未修改。校验 ERROR 就改工作面再跑；副本被改过时工作面已经过期，先重拉、再重新导出，把改动重新做一遍：

  ```bash
  python3 "$skill_root/scripts/rebuild_student_surface.py" --output-dir "$paper_dir" --student-copy "$student_copy"
  python3 "$skill_root/scripts/paper_fill_md.py" export --output-dir "$paper_dir"
  ```
- **写到一半失败**：`student_fill.md` 已按当前学生副本重新导出，你的编辑稿留在 `student_fill.md.authored`。对照它把还没落地的改动做到新工作面上，再跑 `--fill`；不要把 `.authored` 整份覆盖回去，已经删掉的框在新工作面里已经没有了。
- **学生副本不在 editor_sdk pool**：重开会换掉 drawing_id 和 paragraph_id，工作面作废。重新打开副本后按"副本被改过"的办法重拉、重导。

成功后页眉页脚需要论文题目等动态值时从 `student_roles.component_values` 引用，不再读学生正文。

## 结束检查

- 字段值在删除学生原区域之前取出并写入 `component_values.json`；required 字段都有值或已问用户，用户要求留空的已记进交付说明；
- 有 copy 区域时：有值的占位已在 `student_fill.md` 里改成实例值，没有值的占位原样保留（纯格式说明的格改成「待填写」+ 字段名）并记进交付说明；形状已全删、说明类文本框已删、封面信息文本框还在；拿不准而保留的框已记进交付说明；`apply_restructure.py --fill` exit 0。
