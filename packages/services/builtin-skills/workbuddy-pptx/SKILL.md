---
name: workbuddy-pptx
version: "0.1.0"
description: 生成、理解和编辑本地 PPT 演示文稿（.ppt/.pptx/.pps/.pot）。当用户要做 PPT、演示文稿、汇报、路演、deck、幻灯片，或要求改封面、加一页、换主题、根据资料生成汇报时使用。生成唯一受支持入口是内置工具 ob_pptx（写入真实 16:9 .pptx，并在结构化输入时写同名 .deck.json 侧车）；理解优先读 .deck.json；编辑是读侧车改 DeckSpec 后用 ob_pptx 覆盖同一路径重生成。禁止解压 pptx 改 XML。
description_en: Generate, understand, and edit local PowerPoint decks (.ppt/.pptx/.pps/.pot). Use when the user wants a deck, slides, a readout, a pitch, or asks to change a cover, add a slide, switch the theme, or turn materials into a presentation. Generation goes through the built-in ob_pptx tool, which writes a real 16:9 .pptx and, for structured input, a sibling .deck.json sidecar. Understanding reads that sidecar first; editing reads the DeckSpec, changes it, and regenerates over the same path with ob_pptx. Never unzip a pptx to edit its XML.
license: Internal
allowed-tools:
disable: false
---

# WorkBuddy PPT（生成 / 理解 / 编辑）

## 一、适用范围与路由

- 本地 `.ppt` `.pptx` `.pps` `.pot`（含宏格式 `.pptm` 等，按 pptx 处理但不执行宏）的**生成、理解、编辑**都由本技能负责。
- **不要**把 PPT 任务交给 `workbuddy-local-office-edit`；`workbuddy-office-routing` 已把 PPT 统一路由到本技能。
- **不要**用 Python/Node 解压 `.pptx`、改 OOXML/XML、再打包。PPTX 的唯一写入通道是 `ob_pptx`。
- WPS 专属 `.dps` `.dpt` 不支持；请用户先用 WPS 另存为 `.pptx`。

## 二、生成：唯一受支持入口 `ob_pptx`

`ob_pptx` 把结构化描述渲染成真实 16:9 `.pptx`（Excel/Word 分别用 `ob_xlsx`/`ob_docx`，不要混用）。路径相对任务工作区解析；缺扩展名会自动补 `.pptx`；图片必须是工作区内相对路径（png/jpg/jpeg/gif）。

### 顶层参数

| 参数 | 说明 |
|---|---|
| `path`（必填） | 目标 `.pptx` 路径。 |
| `slides`（必填） | 幻灯片数组，见下方 slide / block schema。 |
| `title` / `subtitle` / `asOf` | 封面标题、副标题、数据截止日（`YYYY-MM-DD`）。 |
| `theme` | `business`（深蓝报告）/ `tech`（深色封面+青色）/ `academic`（酒红）/ `minimal`（黑白）。加上主题会出彩色封面和章节页、强调条、页码、KPI 卡；省略则为朴素版式。 |
| `template` | 可选第三方 `.pptx` 模板路径（工作区内）：只读取其 theme 配色/字体并映射到最接近的内置主题；仅在未显式给 `theme` 时生效。**只读主题，不合并版式/母版。** |
| `agenda` | 封面后插入「目录」页（需至少两个 `layout=section`）。 |
| `navigation` | 每个章节前插入章节导航页并高亮当前章（需至少两个 section）。 |
| `figureNumbering` | 图表题注编号为「图 n-m」，并把图表标题移到下方题注。 |
| `disclaimer` | 结尾「免责声明」页：字符串为声明内容，`true` 用默认文案。 |
| `sources` | 表格/图表 `sourceId` 引用的来源，作为该页脚注打印。元素 `{id,name,asOf,url?}`，`id/name/asOf` 必填。 |
| `rubric` / `missingEvidence` | 质检结果与缺口；**只写入 `.deck.json` 侧车供工作台预览，不参与渲染**。 |
| `schemaVersion` | 透传 UpUp DeckSpec 时原样带上的版本号。 |
| `autoLayout` | 默认 `true`：小表→卡片/KPI 卡/两栏对比，`A → B → C`→步骤链，结论 bullets→结论卡；设 `false` 严格按块渲染。 |

### Slide schema（`slides[]`）

| 字段 | 说明 |
|---|---|
| `title`（必填） | 本页标题。 |
| `layout` | `cover` / `section` / `content` / `comparison` / `table` / `chart` / `kpi`。首页若为 `layout=cover`，顶层 `title` 不再单独出封面。 |
| `kicker` / `takeaway` | 眉题；`takeaway` 是标题下的一句话结论。 |
| `bullets` | 字符串数组，等价于在 `blocks` 前插入一个 `bullets` 块。 |
| `blocks` | 类型化内容块数组，见下。 |
| `speakerNotes` / `evidenceIds` | 讲稿；证据 id。 |
| `evidence` / `caliber` / `contentBlocks` / `nav` | 证据清单、口径脚注、内容块 id（B1–B28）、三幕导航；**只透传到侧车，不渲染**。 |

### Block schema（`blocks[]`，`kind` 必填）

| kind | 必填/常用字段 |
|---|---|
| `bullets` | `items: string[]` |
| `paragraph` | `text` |
| `table` | `headers`, `rows`, `caption?`, `sourceId?` |
| `chart` | `chartType`（`column`/`line`/`area`/`pie`/`doughnut`/`radar`/`scatter`）、`title`、`categories`、`series:[{name,values,x?}]`、`unit?`、`sourceId?`、`caption?`、`referenceLines?`、`xTitle?`、`yTitle?`；radar 每个 category 一个轴，scatter 用 `series.x` 作横坐标 |
| `kpi` | `items:[{label,value,delta?}]` |
| `note` | `text`, `tone?`（`assumption`/`inference`/`disclaimer`） |
| `image` | `path`（工作区相对路径）, `alt?` |
| `mermaid` | `source`, `caption?`（流程图/漏斗等由内置布局渲染） |

### `.deck.json` 侧车

`ob_pptx` 在生成 pptx 的同时，若输入是**结构化 DeckSpec**（带 `schemaVersion`，或任一 slide 含 `blocks`），会写同名侧车 `<name>.deck.json`：含 `schemaVersion`、`generatedBy`、`pptx`、封面信息、`theme`、`agenda`/`navigation`/`figureNumbering`/`disclaimer`、`sources`、`slides`（标题/布局/块/讲稿/evidence/caliber/contentBlocks/nav）、`rubric`、`missingEvidence`。**纯 bullets 的简单 deck 不写侧车。** 侧车是后续「理解/编辑」的权威结构化来源。

## 三、理解 / 问答

1. **优先读同名 `.deck.json`**：用它回答每页标题、结构、要点、图表数据、来源、缺口。
2. **没有侧车**（例如纯 bullets 生成或第三方文件）：用宿主预览/文件读取能力查看；如实说明**无法保证还原原始版式**。
3. **不要解压 `.pptx` 读 XML**；不要凭文件名或封面猜测整份内容。

## 四、编辑

1. 读 `.deck.json`，在此基础上修改 DeckSpec（改标题、改某页、增删页、换主题、补来源等）。
2. 用 `ob_pptx` 以**同一 `path`** 覆盖重生成；**保留** `sources`、`rubric`、`missingEvidence` 等既有字段，不要无故丢弃。
3. 不要逐页改 pptx XML，也不要解压重打包。
4. **第三方 pptx 无侧车**：只能按现有内容**重建 DeckSpec** 再生成，**不支持无损 XML 编辑**，也不承诺像素级保真；需向用户说明这是重建而非原地修改。

## 五、资料转 PPT

- 资料先按**各自文件类型**走对应读取路由：PDF → `workbuddy-pdf`；docx/xlsx/pptx 等本地文档按其类型走对应读取技能（见 `workbuddy-office-routing`）。不要用解压 XML 的方式读资料。
- 把资料要点结构化为 DeckSpec（标题/结论/要点/表格/图表/KPI/来源）后再 `ob_pptx`。
- **不虚构数据**：只用用户提供或工具返回的数字；缺数据时写入 `note`（`tone=assumption`）或在 `missingEvidence` 记录缺口，而不是编造。

## 六、版式规范（对标样例）

- 16:9；**一页一个论点**。
- 标题优先写**结论句**（`takeaway`），不要只写主题名词。
- 每页 3–6 条要点，或 1 张表 / 1 张图；避免稀疏大表被撑出大片空白。
- 封面右栏放 2–3 个关键指标（从首个 KPI 块派生）。
- 稀疏要点用编号要点卡（① ② ③ 粗体判断 + 数字支撑）。
- 表格/图表配有「一句话结论」；数据页给出来源脚注。
- 按需开启 `agenda` / `navigation` / `figureNumbering` / `disclaimer` 与页码。

## 七、质量检查

- 生成后在工作台预览检查 `rubric`、`missingEvidence`、证据与版式；必要时修正 DeckSpec 后重新生成。
- **未实际检查前，不得声称「已通过」或「质量达标」。**

## 八、禁止事项

- ❌ 不解压 `.pptx`、不改内部 XML、不重打包。
- ❌ 不虚构工具名（唯一生成入口是 `ob_pptx`）。
- ❌ 不把任意第三方 pptx 说成「可无损编辑」。
- ❌ 不在没有数据依据时编造指标或来源。
