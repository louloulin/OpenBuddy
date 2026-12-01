# mind（本地脑图/思维导图类）编辑接口

上级：[SKILL.md](./SKILL.md)。工具名带 `mind_` 前缀，作用于本机 `.xmind` 文件。

```bash
python3 edsdk.py list mind
python3 edsdk.py schema <mind_tool>
python3 edsdk.py call <mind_tool> file_id=<id> node_id=<nid> ...
```

完整工具清单和参数以服务端 `tools/list` / `schema` 实时返回为准；本文只记录 mind 特有的操作约定。

> 调用任何 `mind_*` 工具前，必须先执行 `python3 edsdk.py schema <工具名>` 确认必填参数与字段语义；下面的接口列表只用于选工具，不要凭记忆或摘要猜参数。复杂参数（如 `style`、`titles`、`node_ids`）用 `--json '{...}'`。

## 核心概念：tab 与节点 id

- 一个 `.xmind` 含**多个 tab（画布/子图）**，每个 tab 是一棵独立的节点树。
- 绝大多数工具带可选 `tab_id`：**省略时默认第一个 tab**。用 `mind_get_info` 查 tab 列表与各自 id。
- 新建 tab 用 `mind_add_tab`（返回新 `tab_id`，内含一个空白根节点「中心主题」，追加到 tab 栏末尾）；之后编辑该 tab 时把它作为 `tab_id` 传入。重命名/删除 tab 用 `mind_rename_tab` / `mind_remove_tab`（删除不能删最后一个 tab）。调整 tab 顺序用 `mind_move_tab`（`index` 为 0-based 目标位置）。
- 节点用 **`node_id`** 寻址（不是下标）。`node_id` 一律来自 `mind_get_info`（树里每个节点都带 id）或 `mind_get_node`——**先查再改**，不要凭空造 id。
- **根节点 id 不要写死 `root`**：`create_mind` / `mind_add_tab` 返回的根是 UUID（或其它生成 id）；只有部分 zen zip / 既有文件会碰巧用字面量 `root`。一律先 `mind_get_info` 读 `tree.id`。
- 新增节点的 id 由服务端生成并在返回里给出（`node_id` / `node_ids`）。

## 典型流程

0. **编辑已有文件**：先按 [SKILL.md](./SKILL.md) 的打开流程拿 `file_id`，再走下面的 `mind_*`。禁止自己写 Python / Node 脚本解压改 `content.json` / `content.xml` 再打包，也禁止用新 zip 覆盖原文件；大改同样用 `mind_add_nodes` / `mind_remove_nodes` / `node_ids`。**新建**且磁盘上还没有该文件：一次生成完整树 → 写 xmind-zen zip（`content.json`，禁止 `content.xml`）再 `present_files`，然后按打开流程拿 `file_id`。只要空白画布或创建后立刻连改 → `create_mind` 拿 `file_id`。文件一旦存在，禁止再改 zip / `content.json`。
1. `mind_get_info file_id=<id>`：拿到 tabs 列表 + 活动 tab 的节点树（含各节点 id/title）。
2. 需要某节点细节（样式/备注/子节点等）时再 `mind_get_node node_id=<nid>`。
3. 增删改：`mind_add_node` / `mind_set_text` / `mind_set_title_range_style` / `mind_add_node_image` / `mind_set_node_notes` / `mind_move_node` / `mind_remove_nodes` …
4. **编辑后要基于现状继续操作时，先重新 `mind_get_info` 读最新树**（增删会改变结构，旧 id 仍有效但父子关系可能已变）。
5. `save_file file_id=<id>`：落盘为 `.xmind`（省略 `file_path` 覆盖原文件）。到此即可，不要主动 `close_file`。

## 约定

- `mind_*` 与 `doc_*` / `sheet_*` 一样：统一 dispatcher 先 `ResolveFileId`（`file_id` 缺省或 `_default` 时可只传 `file_path`），再把解析后的实例 id 交给工具。不要只把路径塞进 `file_path` 却指望 mind 内部再读一遍 `args.file_id`。
- `index` 全部 **0-based**，表示在同级 `attached` 子节点中的插入/目标位置；省略或 `-1` = 追加到末尾，超过末尾的值也钳到末尾。**`-1` 之外的负数会报错**——没有 Python 那种「`-2` = 倒数第二」的语义。
- **不能删除根节点**，也不能把节点移动到自己的子树里（`mind_move_node` 会拒绝）。`mind_move_node` 的目标父字段是 **`new_parent_id`**，不是 `parent_id`。
- `mind_set_node_style` 的 `style` 用 **camelCase** 键（如 `fill` / `color` / `fontSize` / `fontWeight` / `textAlign` / `borderColor` / `lineColor`）；**只覆盖你传的字段，没传的字段保留原值**（字段级 merge，不是整体替换）。要清掉某个样式得显式传该字段。
  - 注意值类型跟前端一致：`fontSize` 是数字（`20`），`fontWeight` 是**字符串**（`'bold'` / `'700'`，传数字 `700` 会报错）。
  - **字段名拼错会直接报错**（不再静默忽略），错误信息里会列出未识别的键和全部合法键名；枚举取值非法（如 `textAlign: 'middle'`）同样报错并列出合法值。
    合法键：`alpha` `nodeDrawType` `fill` `radius` `borderLineWidth` `borderColor` `borderLineStyle` `lineClass` `lineColor` `lineWidth`
    `lineDash` `lineDashOffset` `lineDashType` `padding` `lineAlpha` `lineArrowShape` `lineArrowBeginShape` `relationLineShape`
    `color` `placeholderColor` `fontFamily` `fontStyle` `fontWeight` `fontSize` `textAlign` `wordWrap` `breakWords` `wordWrapWidth`
    `deleteline` `underline` `textList` `lineHeight` `textObjectStyle` `sumaryLineRadius` `summaryLineOffset` `summaryLineShape`。
- 批量优先用批量工具：`mind_add_nodes`（一个父节点下按序加多个）、`mind_remove_nodes`（一次删多个）。
- **标题文字 vs 局部样式，别混**：
  - `mind_set_text` 会把整个 title **替换成纯文本**，原有分段 / 加粗 / 颜色会被抹掉。`mind_get_node` 返回 `title_is_rich: true` 时，改全文前先跟用户确认。
  - 用户只选了标题里**一段字**（选区 payload 带 `textSelection`，或明说「这几个字 / 把 XX 标红」）时，必须用 `mind_set_title_range_style`，**禁止**用 `mind_set_node_style`（那是整节点）。
  - 定位：优先用选区里的 `start`/`end`（UTF-16 码元）；没有偏移时用 `match_text=<那段文字>`（重复出现用 `occurrence`，0-based）。
  - `style` 用 run 级键：`color` / `fontFamily` / `background`（字符串）、`fontWeight` / `fontSize`（数字，fontWeight 如 `700`）、`italic` / `underline` / `strike`（布尔）。只有命中的那段会变。先 `schema mind_set_title_range_style`。
- **节点附加内容**（均可写入，先 `mind_get_info` / `mind_get_node` 再改）：
  - 图片：每节点最多一张。对齐 `slide_add_image`：`mind_add_node_image` 传 `image=<本地绝对路径>`（可选 `file://`）；没有落盘文件时才用 data URI。不支持 http(s)。宽高可省略，默认用图片像素尺寸。再插会替换旧图。不要自己 POST `/localapi/upload_image`。
  - 附件：每节点最多一个，`file` 同样用本地绝对路径。
  - 标记 / 标签：删改用 `mind_get_node` 返回的**实例 id**（`markers[].marker_id` / `labels[].label_id`）；删标记也可直接传 xmind key（如 `star-yellow`）。换图标颜色是先删后加带色 key（如 `star-green`），不另传 color。
  - 概要：`range` 为父节点 attached 子节点的闭区间 `[start, end]`；删除用 **`parent_id` + `summary_id`**（`topic_id` 是概要文本节点，只能拿去 `mind_set_text`）。
  - 外框：同样用 `range`；删除用 **`parent_id` + `boundary_id`**；改标题只用 `boundary_id`。
  - 关系线：`end1_id` / `end2_id` 必须是两个不同节点、且在同一 tab。改线样式用 `mind_set_relationship_style`（与节点样式同字段集、字段级 merge），改线上文字用 `mind_set_relation_title`。
  - 主题：`mind_set_theme` 至少传 `topic` / `structure` / `style` 之一；`fill` 空串清画布背景。不要和 `mind_set_node_structure` 混用（后者只改指定节点子树布局）。
  `mind_get_info` 会在树上标 `has_image` / `has_notes` / `href` / `marker_count` / `label_count`，并返回 `theme` 与 `relationships`。概要 / 外框是节点附加元素，不是子节点。
- `open_file` 打开 `.xmind` 时 **不要传 `password`**（脑图转换器没有解密能力，传了直接报错）；`open_with_existing=true`
  只在同一 `file_id` 已打开同一路径时复用实例，否则退回 fresh open（未存盘改动会丢，先 `save_file`）。

## 接口列表

| 工具 | 说明 |
|---|---|
| `mind_get_info` | 列出 tabs，并返回活动 tab 的节点树、theme、relationships |
| `mind_get_node` | 查单个节点详情：title/notes/href/style/标记与标签列表（含实例 id）/图片与附件计数/概要/外框 |
| `mind_get_theme` | 读当前 tab 的主题（topic / structureClass / 主题槽） |
| `mind_get_outline` | 导出 markdown 大纲（仅 attached 层级） |
| `mind_add_node` | 在某父节点下新增一个子节点，返回新 node_id |
| `mind_add_nodes` | 在某父节点下按序批量新增多个子节点，返回 node_ids |
| `mind_set_text` | 整段替换节点 title 为纯文本（会抹掉原有富文本格式） |
| `mind_set_title_range_style` | 只给标题里一段文字上样式（`start`/`end` 或 `match_text`；不要用 `mind_set_node_style`） |
| `mind_set_node_style` | 设置整节点样式（camelCase 键，只覆盖传入字段） |
| `mind_move_node` | 把节点移到新父（必填 `new_parent_id`，可指定位置） |
| `mind_reorder_children` | 同父下按全排列 `node_ids` 重排（必填 `parent_id`） |
| `mind_remove_nodes` | 按 id 删除一个或多个节点及其子树 |
| `mind_set_node_notes` | 设置或清空节点备注（空串清除） |
| `mind_set_node_href` | 设置或清空节点超链接（空串清除） |
| `mind_set_node_collapse` | 折叠（true）或展开（false）子节点 |
| `mind_set_node_structure` | 设置节点结构 / 布局（right / balanced / tree / fishbone / timeline 等） |
| `mind_add_node_image` | 插入或替换节点图片（每节点一张；`image` 用本地绝对路径，对齐 slide_add_image） |
| `mind_remove_node_image` | 删除节点图片 |
| `mind_update_node_image` | 调整节点图片显示宽高 |
| `mind_set_image_align` | 设置图片相对标题的位置（up/down/left/right） |
| `mind_add_node_attachment` | 插入或替换节点附件（每节点一个） |
| `mind_remove_node_attachment` | 删除节点附件 |
| `mind_add_marker` | 给节点加图标标记，返回实例 id |
| `mind_remove_marker` | 按实例 id 或 xmind key 删除标记 |
| `mind_add_label` | 给节点加文字标签 |
| `mind_remove_label` | 按实例 id 删除标签 |
| `mind_update_label` | 更新标签文字或颜色（必填 `node_id` + `label_id`） |
| `mind_add_summary` | 按 attached 子节点 range 添加概要（必填 `parent_id`） |
| `mind_remove_summary` | 按 `parent_id` + `summary_id` 删除概要 |
| `mind_add_boundary` | 按 attached 子节点 range 添加外框（必填 `parent_id`） |
| `mind_remove_boundary` | 按 `parent_id` + `boundary_id` 删除外框 |
| `mind_set_boundary_title` | 设置外框标题（按 `boundary_id`，无需 parent_id） |
| `mind_add_relationship` | 在两个节点间加关系线 |
| `mind_remove_relationship` | 按 `relationship_id` 删除关系线 |
| `mind_set_relationship_style` | 改关系线样式（与 `mind_set_node_style` 同字段集，merge） |
| `mind_set_relation_title` | 设置关系线标题 |
| `mind_add_detached_node` | 加分离 / 浮动主题（默认挂 root，可选画布坐标） |
| `mind_set_theme` | 设置 tab 主题 topic / structure / style |
| `mind_find_replace_text` | 全 tab 批量替换 title；富文本在片段内替换并保留样式 |
| `mind_get_dirty` | 只读：是否有未保存改动 + version |
| `mind_list_recent_ai_edits` | 只读：最近 MCP 写工具产生的 AI 编辑 |
| `mind_undo_ai_edit` | 撤销指定 `target_version`（先 list 再 undo） |
| `mind_add_tab` | 新建一个空白 tab（画布/子图），返回新 tab_id（含空白根节点「中心主题」） |
| `mind_rename_tab` | 重命名一个 tab（画布/子图） |
| `mind_remove_tab` | 删除整个 tab（画布/子图）及其所有节点（不能删最后一个） |
| `mind_move_tab` | 调整 tab（画布/子图）在 tab 栏中的顺序（`index` 为 0-based 目标位置，越界追加到末尾） |
