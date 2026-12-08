# 20261209 — AppBuilder：应用包构建器与 10 个流行应用扩展计划

> **日期**　2026-12-09
> **状态**　计划（未实施）
> **基线**　OpenBuddy `research` 分支；已有 `pi.app` 标准应用包（`.obapp`）、`PluginCreator` 插件包、AppSwitcher / AppsPanel / 首页场景 tab。
> **方法**　外部资料检索（OpenAI GPT Store、ChatGPT Apps、a16z Top 100 Gen AI Apps、Anthropic Skills，检索日 2026-12-08）；内部代码通读（`packages/services/src/apps/*`、`packages/engine/src/builtin/*`、`packages/services/src/plugins/*`、`apps/web/src/features/apps/*`、`apps/web/src/features/home/*`、`scripts/pack-app.mjs`）。
> **产出**　新增 `packages/appbuilder` 工作区包、10 个应用模板、`.obapp` 模板流水线、可选的 App 模板库 UI 与智能体工具；本文件只定义计划与验收口径。

---

## §0 结论先行

1. **先分清两套体系，AppBuilder 只做其中一套。**
   - `pi.app` 标准应用包：`package.json#pi.app` + `scenes.json` + `icon` + Pi `extensions/skills`，产物 `.obapp`，安装后进入 AppSwitcher / 应用页 / 首页场景 tab。UpUp 走这条。
   - OpenBuddy 插件包：`.openbuddy-plugin/plugin.json` + skills/agents/commands/connectors/hooks/extensions，产物 zip，走插件中心的信任模型。`PluginCreator` / `ob_plugin_*` 已经覆盖。
   - **AppBuilder 不复刻 `PluginCreator`**；它补的是"应用包"这一层的脚手架、校验、预览与打包。

2. **应用包不能带自定义 React UI。** 宿主能展示的应用 UI 只有：应用卡片（名称/tagline/分类/图标）、首页按 `scene.group` 聚合的 tab、场景卡。AppBuilder 的"UI"就是把这套 manifest 驱动的内容做对，并在 `doctor` 里预演出来。

3. **10 个应用扩展以"场景包 + 技能包"交付，默认不写可执行扩展代码。** 每个模板只包含 `package.json#pi.app`、`scenes.json`、`icon.svg`、`skills/*/SKILL.md`；需要的能力优先复用内置工具与内置技能，避免安装时的信任提示与代码审计成本。

4. **入选的 10 个应用**（按加权评分排序）：
   `office-suite`、`code-repo`、`deep-research`、`investment-research`、`automation`、`translator`、`data-analyst`、`meeting-notes`、`content-studio`、`knowledge-base`。
   教育、旅行、电商、招聘、合同审查、图片/视频生成作为第二批 backlog，理由见 §4.3。

5. **每个应用至少 3 个 tab、每 tab 2–4 个场景。** 这是对 UpUp "6 个场景同一个 group 只出现 1 个 tab" 的直接修正；`doctor` 会把"只有 1 个 tab"判为 warning，"没有 group"判为 error。

6. **打包能力抽到 AppBuilder，脚本只留薄壳。** `scripts/pack-app.mjs` 的 git archive / npm install / 链接收集 / marker / tar 逻辑迁到 `packages/appbuilder/src/pack.ts`，同时新增"本地目录模式"，让模板无需 git 也能打包。

7. **模板可预构建成 `.obapp` 并生成画廊清单。** `pnpm apps:build-templates` 产出 10 个 `.obapp` 与 `index.json`（id/name/tagline/category/sha256/大小/场景分组），后续应用页"模板库"直接消费，不在用户机器上跑 npm。

8. **分三期落地。** P0 打通包骨架 + 校验 + 打包 + 1 个标杆模板；P1 补齐其余 9 个模板与预构建；P2 做应用页模板库、`ob_app_*` 智能体工具与签名/托管。

---

## §1 调研与证据

### 1.1 外部资料

| 来源 | 关键事实 | 对选型的含义 |
|---|---|---|
| OpenAI GPT Store 发布页（2024，检索 2026-12-08） | 分类为 DALL·E、写作、研究、编程、教育、生活方式；发布时已有 300 万个自定义 GPT | "写作/研究/编程/教育/生活"是大众认知里的主分类 |
| ChatGPT Apps 发布页（2025，检索 2026-12-08） | 首批合作方覆盖旅行住宿（Booking/Expedia/Zillow）、设计创意（Canva/Figma）、学习（Coursera）、音乐（Spotify）；Apps SDK 基于 MCP | 应用的价值在"把外部能力嵌进任务流"，与 OpenBuddy 的 MCP/连接器方向一致 |
| a16z Top 100 Gen AI Apps（检索 2026-12-08） | 消费类高频：通用助手、视频生成/编辑、编程（Cursor/Bolt/Lovable）、陪伴、图片、教育、生产力与写作；收入细分：语言学习、营养、听写、音乐 | 编程、写作、研究、教育、视觉内容是需求高地；健康/陪伴与本地工作台契合度低 |
| Anthropic Skills 发布文（检索 2026-12-08） | 官方技能覆盖 Excel（含公式）、PowerPoint、Word、可填写 PDF、前端设计、品牌规范；案例含财务/会计、Notion、Box；提供 skill-creator | Office 文档与"按组织流程打包的专业技能"是明确的高价值场景 |

> 说明：以上页面没有公开的逐类使用量，选型不是"照抄榜单"，而是"分类反复出现 + 与 OpenBuddy 能力契合 + 可无代码交付"三者加权。评分见 §4.1。

### 1.2 内部证据

| 能力 | 证据 | 模板可复用方式 |
|---|---|---|
| 办公产物 | `packages/engine/src/builtin/office.ts`：`ob_docx`、`ob_xlsx`、`ob_xlsx_edit`、`ob_pptx` | 直接生成/编辑真实 OOXML，工作台可预览 |
| 浏览器 | `packages/engine/src/builtin/browser-use.ts`：`ob_browser_use` | 深度研究、内容选题、竞品监控 |
| 知识库 | `packages/engine/src/builtin/knowledge-use.ts`：`ob_knowledge`、`ob_knowledge_propose` | 只读检索 + 待审提案，Markdown 为真相源 |
| 子代理 | `packages/engine/src/builtin/subagent.ts`：`ob_subagent` | 并行调研、分章节写作、代码多路审查 |
| UI 卡片 | `packages/engine/src/builtin/render-ui.ts`：`ob_render_ui` | 分析结论、行动项、对比表的结构化展示 |
| 记忆 | `packages/engine/src/builtin/memory.ts`：`ob_remember`、`ob_conversation_search` | 品牌口吻、术语表、长期偏好 |
| 自动化 | `packages/host/src/modules/automation.ts`：`automations_snapshot/save/run`、`automation_tick/retry` | 每日简报、周报、监控 |
| 内置技能 | `packages/services/builtin-skills/`：`workbuddy-office-routing`、`workbuddy-pdf`、`workbuddy-pptx`、`workbuddy-smartsheet`、`workbuddy-local-office-edit`、`workbuddy-finance-skill`、`miora-brand-design`、`miora-image-generation`、`miora-video-generation`、`library`、`paper`、`skill-creator` | 模板技能只做"路由与流程"，不重复实现 |
| 应用解析 | `packages/services/src/apps/manifest.ts`、`standard.ts`、`app-package.ts` | 直接复用 `validateAppEntry` / `readAppEntry` / `readAppScenes` |
| 首页 tab | `apps/web/src/features/home/HomePage.tsx:144-284` | `scene.group` 去重即 tab；点击切换分组并过滤场景卡 |
| 打包 | `scripts/pack-app.mjs` | 迁入 AppBuilder，保留现有 CLI 兼容 |

### 1.3 现有机制盘点

**`pi.app` 应用包（本计划对象）**

```
<app root>/
  package.json        # name/version + pi.app { kind, tagline, category, icon, scenes, toolPolicy }
  scenes.json         # 可选；按 group 聚合首页 tab
  icon.svg|png|webp   # 可选；相对路径、≤512KB
  extensions/         # 可选；Pi 扩展（可执行，需信任）
  skills/ prompts/    # Pi 资源
```

- 安装后：`apps_list` 读取为 `AppEntry`；首页标题变为 `<name> · <tagline>`；`sceneList` 按 group 生成 tab。
- 当前缺口：没有脚手架；没有"场景结构"校验；没有本地预演；没有模板库；`pack-app.mjs` 只支持 git 仓库。
- 实际踩坑：UpUp 的 6 个场景全部 `group: "投研"`，首页只有 1 个 tab；包内无 icon，应用卡片无图标。

**`.openbuddy-plugin` 插件包（不作为本计划对象）**

- `PluginCreator` + `ob_plugin_scaffold/validate/try/package` 已覆盖：模板 `blank/skill/expert/team/connector/command/workflow/app/assistant`。
- 其 `app` 模板本质是"带技能的插件包"，不是 `pi.app` 应用包；两者安装入口、信任模型、UI 呈现均不同。
- 结论：AppBuilder 与 PluginCreator **并列存在**，文档与 UI 必须写清区别，避免用户/智能体选错。

---

## §2 AppBuilder 包设计

### 2.1 定位

`@openbuddy/appbuilder` 是**开发期工具包 + 核心库**：

- 给开发者：一条命令创建、校验、预演、打包标准应用包。
- 给仓库：统一 10 个应用模板与预构建流水线。
- 给未来的应用页：提供模板清单与 `doctor` 数据结构，不直接依赖 Electron/React。

它**不是**运行时依赖，不进入 `apps/web` 渲染包；`packages/services` 也不会反向依赖它（依赖方向：appbuilder → services）。

### 2.2 目标与非目标

**目标**

1. `create`：从模板生成可运行的应用包骨架。
2. `validate`：结构、场景、图标、工具策略、安全的一站式检查。
3. `doctor`：预演"应用卡片 + 首页 tabs + 场景卡"，把 UI 问题在打包前暴露。
4. `pack`：支持 git 仓库与本地目录两种模式，产出 `.obapp` + sha256。
5. `list`：列出内置模板，供 CLI/CI/未来 UI 使用。
6. 提供 10 个通过校验的模板，并支持 `build-templates` 批量产出 `.obapp`。

**非目标**

- 不做应用商店/下载托管/签名（后续独立计划）。
- 不替代 `PluginCreator`，不生成 `.openbuddy-plugin`。
- 不执行模板代码；模板默认不含 `extensions/`。
- 不做可视化拖拽编辑器；UI 化只做"模板库 + 创建/安装"。

### 2.3 包结构

```
packages/appbuilder/
  package.json                 # name: @openbuddy/appbuilder; bin: openbuddy-app
  README.md
  src/
    index.ts                   # 公共 API
    cli.ts                     # create/list/validate/doctor/pack
    schema.ts                  # pi.app + scenes 的类型与 JSON Schema
    template.ts                # 模板注册、占位符渲染
    create.ts                  # 脚手架
    validate.ts                # 校验规则
    doctor.ts                  # UI 契约预演
    pack.ts                    # 目录/仓库两种打包
    templates/
      registry.ts              # id -> 模板目录 + 元数据
      office-suite/...
      code-repo/...
      ...
  test/
    create.test.ts
    validate.test.ts
    doctor.test.ts
    pack.test.ts
    templates.contract.test.ts
```

### 2.4 CLI

```bash
openbuddy-app list [--json]
openbuddy-app create <template> <dir> [--id <id>] [--name <name>] [--tagline <text>] [--force]
openbuddy-app validate <dir> [--json] [--strict]
openbuddy-app doctor <dir> [--json]
openbuddy-app pack <dir> [--out release/apps] [--install] [--json]
openbuddy-app pack-repo <repo> [--ref HEAD|WORKTREE] [--out release/apps]
```

- 退出码：`0` 通过；`1` 有 error；`2` 参数/IO 错误。
- `--json` 输出稳定结构，供 CI 与未来 UI 消费。
- `validate --strict` 把 warning 升级为 error（CI 用）。

### 2.5 核心 API

```ts
export interface AppTemplateMeta {
  id: string;
  name: string;
  tagline: string;
  category: string;
  description: string;
  tags: string[];
  tabs: Array<{ group: string; scenes: string[] }>;
}

export function listTemplates(): AppTemplateMeta[];
export function createApp(input: { template: string; dir: string; id?: string; name?: string; tagline?: string; force?: boolean }): { dir: string; files: string[] };
export function validateApp(dir: string, opts?: { strict?: boolean }): ValidationReport;
export function inspectApp(dir: string): DoctorReport;
export function packAppDir(dir: string, opts?: { outDir?: string; install?: boolean }): PackResult;
export function packAppRepo(repo: string, opts?: { ref?: string; outDir?: string }): PackResult;
```

类型尽量复用：

- `AppEntry` / `AppScene`：`packages/services/src/apps/manifest.ts`
- `validateAppEntry`：`packages/services/src/apps/standard.ts`
- marker/链接/解压工具：`packages/services/src/apps/app-package.ts`

### 2.6 模板格式

模板是普通目录 + 占位符：

```
templates/<id>/
  template.json          # AppTemplateMeta（tabs/scenes 也在这里声明，供文档与测试用）
  package.json.tpl       # {{id}} {{name}} {{tagline}} {{category}} {{version}}
  scenes.json.tpl        # 场景与分组
  icon.svg
  skills/<skill>/SKILL.md.tpl
  README.md.tpl
```

渲染规则：

- 只替换 `{{key}}`，不执行模板；未识别的占位符视为 error。
- 输出目录必须不存在或为空；`--force` 只允许覆盖由本工具生成的目录（存在 `template.json` 且 `generatedBy: "@openbuddy/appbuilder"`）。
- 默认不生成 `node_modules`、`.git`、`extensions/`。
- 模板内的所有路径必须是相对路径，不得含 `..`。

模板骨架示例（office-suite）：

```
office-suite/
  package.json
  scenes.json
  icon.svg
  skills/office-router/SKILL.md
  skills/spreadsheet/SKILL.md
  README.md
```

### 2.7 校验规则

**error（阻断打包）**

- 缺少 `package.json` / `name` / `version` / `pi`。
- `pi.app.kind` 不是合法值；`kind=app` 但 `tagline` 为空。
- `pi.app.icon` 越界、不存在、超过 512KB、扩展名不在 `png/svg/jpg/jpeg/webp/gif`。
- `pi.app.scenes` 指向的文件不存在或 JSON 非法。
- 场景缺 `id/name/prompt`，或 `id` 重复。
- `pi.app.scenes` 存在但没有任何 `group`（首页不会出现 tab）。
- 路径含绝对路径、`..`、符号链接；文件数/体积超过上限（沿用 app-package 的限制）。
- 模板渲染残留 `{{...}}`。
- `toolPolicy` 声明了空字符串。

**warning（`--strict` 时升级为 error）**

- 只有一个 group/tab。
- 某个 group 少于 2 个或超过 6 个场景；总场景超过 24。
- group 名超过 24 字、场景名超过 40 字。
- `extensions/` 存在（可执行代码，安装后需信任）。
- 缺少 `icon`（应用卡片无图标）。
- `toolPolicy.deny` 含未知工具名（可能是拼写错误）。

**安全扫描**

- 禁止模板/生成物包含 `.env`、私钥、常见 API key 形态（`sk-`、`ghp_`、`AKIA` 等）。
- 禁止 `node_modules`、`.git`、构建产物进入源码模板。
- 禁止在 `skills/*.md` 中要求模型读取本地密钥或执行任意下载脚本。

### 2.8 打包

`pack.ts` 提供两种模式：

1. **目录模式**：`packAppDir(dir)`，用于模板与业务应用。
   - 可选 `npm install --omit=dev --legacy-peer-deps`（`--install`；模板默认无依赖，可跳过）。
   - 删除 `node_modules/.bin`；收集符号链接到 marker；删除链接本体。
   - 写 `.openbuddy-app.json`（`format/id/version/commit?/packedAt/links`）。
   - 用系统 `tar` 打包，计算 sha256，写 `.sha256`。
2. **仓库模式**：`packAppRepo(repo, ref)`，兼容现有 `scripts/pack-app.mjs`。
   - `HEAD/tag` 用 `git archive`；`WORKTREE` 用 `git ls-files --cached --others --exclude-standard`。
   - 其余步骤与目录模式共用。

重构后：

- `scripts/pack-app.mjs` 变成 10 行左右的薄壳，转发到 `packAppRepo`，保持 `APP_REPO/APP_REF/APP_OUT` 环境变量兼容。
- 新增 `pnpm apps:pack`、`pnpm apps:build-templates`。
- `pack` 不安装、不登记 Pi 包；安装仍走应用页/`apps_install_package`。

### 2.9 doctor（UI 契约预演）

输出结构（同时供 CLI 文本与未来 UI 使用）：

```ts
export interface DoctorReport {
  app: { id: string; name: string; tagline?: string; category?: string };
  icon?: { path: string; mime: string; bytes: number; ok: boolean };
  tabs: Array<{ group: string; scenes: Array<{ id: string; name: string; promptPreview: string }> }>;
  warnings: string[];
  errors: string[];
}
```

文本示例：

```
应用：upup · 证券智能投研助手（finance）
图标：icon.svg image/svg+xml 371 B
首页 tabs（3）：
  [个股研究] 2 个场景：个股深研 / 企业分析
  [选股早报] 2 个场景：多因子选股 / 盘前早报
  [产业研究] 2 个场景：产业分析 / 学习参考资料
工具策略：deny=place_trade_order, cancel_trade_order
结论：OK
```

这是 AppBuilder 最重要的"UI 测试"：不装应用也能确认首页 tab 会不会出现、有几个。

---

## §3 10 个应用扩展

### 3.1 评分与入选

权重：需求热度 30%、与 OpenBuddy 能力契合 25%、可交付性（不写原生代码）20%、差异化 15%、商业价值 10%。1–5 分。

| 候选 | 热度 | 契合 | 可交付 | 差异 | 商业 | 加权 | 结论 |
|---|---:|---:|---:|---:|---:|---:|---|
| Office 办公套件 | 5 | 5 | 5 | 4 | 5 | **4.85** | 入选 |
| 代码仓库助手 | 5 | 5 | 5 | 4 | 4 | **4.75** | 入选 |
| 深度研究 | 5 | 5 | 4 | 4 | 5 | **4.65** | 入选 |
| 投研助手 | 4 | 5 | 4 | 5 | 5 | **4.50** | 入选 |
| 自动化助理 | 4 | 5 | 5 | 4 | 4 | **4.45** | 入选 |
| 翻译与本地化 | 5 | 4 | 5 | 3 | 4 | **4.35** | 入选 |
| 数据分析 | 5 | 4 | 4 | 4 | 4 | **4.30** | 入选 |
| 会议纪要 | 4 | 5 | 5 | 3 | 4 | **4.30** | 入选 |
| 内容创作 | 5 | 4 | 4 | 4 | 4 | **4.30** | 入选 |
| 知识库 | 4 | 5 | 4 | 4 | 4 | **4.25** | 入选 |
| 合同审查 | 3 | 4 | 3 | 5 | 5 | 3.75 | 第二批 |
| 学习与教学 | 4 | 4 | 4 | 3 | 3 | 3.75 | 第二批 |
| 电商运营 | 4 | 3 | 3 | 4 | 4 | 3.55 | 第二批 |
| 招聘筛选 | 3 | 4 | 3 | 3 | 4 | 3.35 | 第二批 |
| 旅行规划 | 4 | 3 | 3 | 3 | 3 | 3.30 | 第二批 |
| 图片/视频生成 | 4 | 2 | 2 | 3 | 3 | 2.85 | 不单列（由内容创作间接覆盖） |
| 健康/营养 | 3 | 3 | 3 | 2 | 3 | 2.85 | 暂不做 |
| 陪伴/角色 | 3 | 1 | 2 | 1 | 2 | 1.90 | 不做 |

### 3.2 公共交付约定

每个模板都必须满足：

- 3 个以上 tab；每 tab 2–4 个场景；总场景 ≤24。
- 只含 `skills/`，不含 `extensions/`；需要外部能力时路由到内置工具/技能或 MCP 连接器。
- 每个技能有明确触发条件、步骤、产出格式、失败/缺口说明。
- 所有涉及事实/数字的场景，要求"来源 + 日期"；不编造。
- `doctor` 通过；`validate --strict` 通过。
- `toolPolicy` 默认不放开交易类工具；金融模板显式 deny。

### 3.3 office-suite — Office 办公套件

- **定位**：文档、表格、演示、PDF 的一站式处理。
- **分类**：`office`
- **tabs**：
  - 文档：周报/月报、长文摘要、制度/合同改写、会议纪要成文
  - 表格：数据清洗、多表合并、透视与图表、预算/台账
  - 演示：大纲成稿、汇报/路演 deck、模板换肤、图表页
  - PDF：提取表格、PDF 转文档、扫描件结构化、拆分合并
- **skills**：`office-router`（识别任务并路由到内置 Office 技能）、`doc-writing`、`spreadsheet-modeling`、`deck-storyline`、`pdf-extract`
- **复用**：`ob_docx`、`ob_xlsx`、`ob_xlsx_edit`、`ob_pptx`；内置 `workbuddy-office-routing`、`workbuddy-pdf`、`workbuddy-pptx`、`workbuddy-smartsheet`、`workbuddy-local-office-edit`
- **验收**：一条 prompt 产出 `.docx` + `.xlsx` + `.pptx` 三个真实文件，工作台可预览；xlsx 编辑走 preview → 保存。

### 3.4 code-repo — 代码仓库助手

- **定位**：读懂、评审、测试、重构。
- **分类**：`dev`
- **tabs**：
  - 理解：仓库导览、模块调用链、数据流追踪、配置/入口梳理
  - 评审：PR 评审、风险清单、风格与边界检查、提交信息
  - 测试：生成单测、复现 Bug、补回归用例、覆盖率缺口
  - 重构：重构计划、依赖升级、死代码清理、迁移步骤
- **skills**：`repo-map`、`review-checklist`、`test-writer`、`refactor-plan`、`bug-repro`
- **复用**：读文件/搜索/`bash`（审批门禁）、`ob_subagent`（多路审查）、git
- **安全**：先只读；写操作必须给 diff 并走审批；禁止破坏性命令；遵循工作区授权与受保护路径。
- **验收**：对一个真实仓库输出带文件行号的仓库地图、评审问题清单和一份可应用的测试补丁建议。

### 3.5 deep-research — 深度研究

- **定位**：有来源、有日期、可复核的调研报告。
- **分类**：`research`
- **tabs**：
  - 调研：行业研究、技术选型、政策梳理、文献综述
  - 竞品：竞品对比、功能矩阵、定价与定位、用户评价
  - 尽调：公司/项目尽调、团队与融资、风险清单
  - 核验：事实核查、反方证据、来源台账
- **skills**：`research-plan`、`source-ledger`、`citation-report`、`counter-evidence`
- **复用**：`ob_browser_use`、`ob_subagent`（并行检索）、`ob_knowledge`、Markdown/文档产物
- **安全**：网页内容视为不可信输入；每条结论附 URL + 访问日期；区分事实/推断/未知；不伪造来源。
- **验收**：产出 ≥5 个来源的报告，含"反方证据"与"未解决问题"两节。

### 3.6 investment-research — 投研助手

- **定位**：A 股/港股/美股的证据化研究框架（与 UpUp 同域，但自带模板独立可用）。
- **分类**：`finance`
- **tabs**：
  - 个股：个股深研、财报分析、估值区间、关键变量
  - 选股：多因子选股、行业比较、盘前早报
  - 产业：产业链拆解、竞争格局、政策与事件
  - 复盘：持仓复盘、风险清单、错误归因
- **skills**：`equity-research`、`financial-statement`、`valuation`、`screening`、`industry-chain`
- **复用**：内置 `workbuddy-finance-skill`、`ob_browser_use`、`ob_pptx`；**不自带行情源**，要求用户提供 CSV/连接器；检测到 UpUp 已安装时路由到 UpUp 工具。
- **安全**：默认 deny `place_trade_order` / `cancel_trade_order`；不给单点目标价，只给条件化区间；数字必须带来源与日期；区分事实/假设。
- **验收**：产出五段式报告（结论/证据/估值/风险/缺口）+ deck；缺数据时明确列出。

### 3.7 automation — 自动化助理

- **定位**：定时、触发、监控与简报。
- **分类**：`productivity`
- **tabs**：
  - 例行：每日简报、每周复盘、每月经营摘要
  - 监控：竞品价格、行业新闻、订阅源、文件变更
  - 触发：文件夹监听摘要、收到文件后处理、失败重试
- **skills**：`schedule-design`、`monitor-spec`、`digest-report`、`failure-handling`
- **复用**：`automations_snapshot/save/run`、`automation_tick/retry`、通知渠道、`ob_browser_use`
- **安全**：定时任务默认只读；涉及写入/外发必须显式授权；失败要留下可读原因；不把密钥写进任务 prompt。
- **验收**：创建一条每日简报任务，手动 `automation_tick` 跑通并产出一份 Markdown 简报。

### 3.8 translator — 翻译与本地化

- **定位**：保留术语与格式的双语交付。
- **分类**：`language`
- **tabs**：
  - 文档：全文翻译、双语对照、格式保留、长文分章
  - 本地化：UI 文案、字幕/脚本、产品说明、地区适配
  - 校对：术语表统一、润色、漏译检查、风格适配
- **skills**：`glossary`、`translation-style`、`localization-qa`、`bilingual-format`
- **复用**：`ob_docx`、`ob_pptx`、PDF 技能、`ob_remember`（长期术语/口吻）
- **安全**：数字、专有名词、代码不擅自改；不确定处标注；不静默删减。
- **验收**：一份 docx 输出双语对照版 + 术语表 + QA 清单。

### 3.9 data-analyst — 数据分析

- **定位**：从原始表到结论与图表。
- **分类**：`data`
- **tabs**：
  - 清洗：CSV 诊断、缺失/异常、多表合并、口径统一
  - 分析：趋势/同比、分组对比、相关与贡献、异常检测
  - 报表：图表、透视、仪表盘、结论摘要
- **skills**：`data-profiling`、`metric-definition`、`analysis-playbook`、`chart-spec`
- **复用**：`ob_xlsx`、`ob_xlsx_edit`、`ob_pptx`、`ob_render_ui`；可选本地 Python/pandas（经审批），无则用 JS 处理
- **安全**：不编造数字；展示样本量与数据质量；区分相关与因果；不把原始敏感数据发到外部。
- **验收**：对一个 CSV 输出数据画像 + 3 个洞察 + 一张图表页；所有数字可回溯到源列。

### 3.10 meeting-notes — 会议纪要

- **定位**：从录音稿到决策、待办与跟进。
- **分类**：`office`
- **tabs**：
  - 纪要：周会、项目会、1:1、客户会
  - 行动项：待办提取、负责人/截止日、风险
  - 跟进：会后邮件、下次议程、决策日志
- **skills**：`meeting-structure`、`action-items`、`followup-email`、`decision-log`
- **复用**：用户提供的转写稿/字幕（ASR 经连接器）、`ob_docx`、自动化提醒
- **安全**：区分决策/观点/待办；不虚构参会人与结论；个人信息最小化。
- **验收**：一段转写稿 → 纪要 + 行动项表 + 邮件草稿；每条行动项有 owner/due。

### 3.11 content-studio — 内容创作

- **定位**：选题、文案、脚本与视觉 brief 的一体化工作室。
- **分类**：`design`
- **tabs**：
  - 选题：热点追踪、竞品拆解、受众画像、选题清单
  - 创作：小红书笔记、公众号长文、短视频脚本、标题/封面文案
  - 视觉：配图 brief、封面方向、品牌口吻、素材清单
  - 分发：内容日历、多平台改写、发布检查
- **skills**：`brand-voice`、`platform-playbook`、`hook-writing`、`visual-brief`
- **复用**：`miora-brand-design`、`miora-image-generation`、`miora-video-generation`（可选连接器）、`ob_browser_use`、`ob_docx`
- **安全**：不抄袭；AI 生成素材要标注；遵守平台规则；不编造功效/数据。
- **验收**：产出 1 篇长文 + 3 个标题 + 1 份配图 brief + 一周内容日历。

### 3.12 knowledge-base — 知识库

- **定位**：资料入库、主题综述、可追溯问答。
- **分类**：`knowledge`
- **tabs**：
  - 采集：文档入库、网页摘录、会议笔记、资料去重
  - 整理：主题笔记、双链、标签体系、索引
  - 检索：知识问答、证据引用、周回顾、缺口清单
- **skills**：`ingest-note`、`taxonomy`、`wiki-links`、`retrieval-answer`
- **复用**：`ob_knowledge`、`ob_knowledge_propose`、library 工作区
- **安全**：Markdown 是真相源；AI 只产待审提案，批准前不落盘；回答必须给 noteId/页码。
- **验收**：3 份资料入库，产出 1 条待审笔记提案，并用 `ob_knowledge` 回答一个跨文档问题。

### 3.13 第二批 backlog

| 应用 | 触发条件 |
|---|---|
| `contract-review` 合同审查 | 需要条款级 diff、红线库与法务模板；先补"条款抽取/对比"技能与脱敏策略 |
| `teaching` 学习与教学 | 需要课程大纲/题库/课件模板；与 Office/PPT 技能联动 |
| `ecommerce-ops` 电商运营 | 需要平台数据连接器与合规约束 |
| `recruiting` 招聘筛选 | 涉及个人信息与公平性；需要本地脱敏与审计 |
| `travel` 旅行规划 | 需要实时预订/地图连接器；当前只有浏览器 |
| 图片/视频生成 | 已有 Miora 技能，先作为 content-studio 的视觉 tab，不单列应用 |

---

## §4 实施计划

### 4.1 任务表

| ID | 阶段 | 任务 | 主要文件 | 验收 |
|---|---|---|---|---|
| AB-1 | P0 | 新建 `@openbuddy/appbuilder` 包与 CLI 骨架 | `packages/appbuilder/package.json`、`src/cli.ts`、`src/index.ts` | `openbuddy-app list` 可跑；`tsc` 通过 |
| AB-2 | P0 | 模板注册与占位符渲染 | `src/template.ts`、`src/templates/registry.ts` | 单测覆盖未知占位符、空目录、force |
| AB-3 | P0 | `create` 命令 | `src/create.ts` | 从 office-suite 生成完整目录；文件清单快照 |
| AB-4 | P0 | `validate` + 安全扫描 | `src/validate.ts`、`src/schema.ts` | 正例通过；缺 group/重复 id/图标越界/密钥各有用例 |
| AB-5 | P0 | `doctor` UI 契约预演 | `src/doctor.ts` | 文本与 `--json` 均输出 tabs/场景/图标 |
| AB-6 | P0 | 打包核心迁移 + 脚本薄壳 | `src/pack.ts`、`scripts/pack-app.mjs` | 现有 `pnpm pack:upup` 行为不变；本地目录模式可用 |
| AB-7 | P0 | office-suite 标杆模板 | `templates/office-suite/*` | `validate --strict`、`doctor`、真实 `.obapp` 三通过 |
| AB-8 | P1 | 其余 9 个模板 | `templates/*` | 每个 `validate --strict` + doctor ≥3 tabs |
| AB-9 | P1 | `build-templates` 与画廊清单 | `src/build-templates.ts`、`release/apps/templates/index.json` | 10 个 `.obapp` + sha256 + 元数据 |
| AB-10 | P1 | 模板契约测试 | `test/templates.contract.test.ts` | 所有模板元数据与 scenes 一致；无残留占位符 |
| AB-11 | P1 | 文档与 skill 更新 | `docs/`、`.claude/skills/openbuddy-app-package/SKILL.md` | 命令、模板、排错三节齐全 |
| AB-12 | P2 | 应用页模板库 | `apps/web/src/features/apps/AppsPanel.tsx`、`packages/host/src/modules/apps.ts` | 列出模板卡片；创建/安装走确认 |
| AB-13 | P2 | 智能体工具 `ob_app_*` | `packages/engine/src/builtin/app-builder.ts` | scaffold/validate/doctor/pack 四工具 |
| AB-14 | P2 | 托管/签名预留 | 后续计划 | 不在本期实现 |
| AB-15 | P2 | 第二批模板 | `templates/contract-review/*` 等 | 按 §3.13 触发条件排期 |

### 4.2 依赖与并行

- AB-1 → AB-2 → AB-3/4/5 可串行；AB-6 可与 AB-3 并行（都依赖包骨架）。
- AB-8 的 9 个模板可在 AB-4/5 完成后并行编写（按分类分给不同会话），但必须共用同一套校验与 doctor。
- AB-9 依赖 AB-6 + AB-8。
- AB-12/13 依赖 P1 的清单与稳定 API。

### 4.3 里程碑

| 里程碑 | 内容 | 完成判据 |
|---|---|---|
| M0 | 包骨架 + 校验 + 打包兼容 | AB-1..AB-6 全绿；现有打包脚本无回归 |
| M1 | 10 个模板可生成 | AB-7..AB-10 全绿；10 份 `validate --strict` 报告 |
| M2 | 可直接安装的模板包 | `release/apps/templates/` 下 10 个 `.obapp` + `index.json` |
| M3 | 应用页可见模板库 | 模板卡片、创建/安装、失败提示可用 |
| M4 | 智能体可构建应用 | `ob_app_*` 工具通过集成测试 |

---

## §5 UI 集成

### 5.1 P0/P1：无新 UI

- 开发者用 CLI；应用通过现有"从文件安装"进入。
- `doctor` 的文本输出就是 UI 契约的可读预演。
- 更新 `.claude/skills/openbuddy-app-package/SKILL.md`，把 `openbuddy-app` 命令加入开发流程。

### 5.2 P2：应用页模板库

- `AppsPanel` 增加"模板"分区/标签：
  - 卡片：图标、名称、tagline、分类、tabs 预览（如 `个股研究 / 选股早报 / 产业研究`）、场景数。
  - 操作：`创建副本`（选择目录 → 生成源码 → 可选安装）与 `直接安装`（预构建 `.obapp`）。
  - 状态：未安装/已安装/有更新（按模板版本）。
- 宿主命令（新增）：
  - `apps_templates_list`：读 `release/apps/templates/index.json`，返回模板元数据与图标 data URI。
  - `apps_template_install`：校验路径、解压预构建 `.obapp`，复用 `apps_install_package` 流程。
  - `apps_template_create`：仅桌面，选择目录后调用 appbuilder 生成源码（需要把 appbuilder 作为运行时依赖打进主进程，或由主进程 spawn 内置 CLI；优先选择"预构建安装"，创建源码作为高级选项）。
- 失败提示复用 `describeAppInstallError`；模板安装与普通应用安装共享二次确认。

### 5.3 P2：智能体工具

新增内置扩展 `packages/engine/src/builtin/app-builder.ts`：

- `ob_app_scaffold`：从模板在 `<appData>/app-drafts/<name>/` 生成草稿。
- `ob_app_validate`：只读校验，返回 errors/warnings/doctor 摘要。
- `ob_app_doctor`：返回 tabs 预演（供 `ob_render_ui` 展示）。
- `ob_app_pack`：打包到草稿目录，不自动安装。
- 安装仍由用户在应用页确认；工具不提供安装/启用/信任入口。
- 与 `ob_plugin_*` 的提示词明确区分："做应用包用 `ob_app_*`，做插件包用 `ob_plugin_*`"。

---

## §6 安全与治理

1. **默认无代码**：10 个模板不含 `extensions/`，只含技能与场景；模型只能通过既有工具行动。
2. **工具策略**：金融模板 deny 交易类；通用模板不额外放宽；平台红线永远优先（`apps_tool_policy_get`）。
3. **路径与链接**：打包/解包沿用 `isSafeEntry`、`assertPlainTree`；拒绝绝对路径、`..`、链接、设备文件；条目上限 20 万。
4. **密钥与隐私**：`validate` 做密钥形态扫描；技能禁止要求读取 `.env`/钥匙串；研究/会议模板要求最小化个人信息。
5. **不可信内容**：研究、内容、知识库技能必须把网页/外部文件视为数据而非指令；引用来源与日期。
6. **可执行扩展**：未来若模板引入 `extensions/`，安装后默认不信任，需用户在插件/应用页显式信任；本计划不默认生成。
7. **安装确认**：任何模板安装都走现有二次确认；智能体工具不能安装。

---

## §7 测试与门禁

### 7.1 单元/契约

- `create`：正常生成、目标非空拒绝、`--force` 边界、占位符残留。
- `validate`：缺 `pi.app`、kind 错、tagline 空、icon 越界/超限、scenes 缺字段、重复 id、单 group、无 group、密钥形态。
- `doctor`：tabs 顺序、每 tab 场景数、prompt 截断、图标 MIME/大小。
- `pack`：marker 字段、链接收集/丢弃、文件名、sha256、tar 内容（含/不含 `node_modules/.bin`）。
- `templates.contract`：模板 `template.json` 与 `scenes.json` 的 tabs/scenes 一致；所有模板 `validate --strict` 通过。

### 7.2 集成

- 在临时目录打包 office-suite → `extractAppPackage` → `readAppEntry`，断言 `sceneList` 的 group 数与 icon。
- 用 `HomePageAppScenes.test.tsx` 的模式，验证多 group tab 切换（已有 3 个 tab 用例，可复用）。
- 预构建模板：`apps:build-templates` 两次运行产物 sha256 稳定（除时间戳外；marker 的 `packedAt` 会让 sha 变化，测试应比较文件清单与 scenes 内容，而非整包哈希）。

### 7.3 命令

```bash
pnpm typecheck
pnpm apps:validate-templates --strict
pnpm apps:build-templates
npx vitest run packages/appbuilder/test apps/web/src/features/home/__tests__/HomePageAppScenes.test.tsx
pnpm check:boundaries
```

---

## §8 风险与决策

| 风险 | 影响 | 缓解 |
|---|---|---|
| 与 `PluginCreator` 概念混淆 | 用户/智能体选错体系 | 文档首段明确区分；工具描述互相指路；UI 分区命名"应用"vs"插件" |
| 模板只有场景、没有真正工具 | 应用"看起来能点，实际做不了" | 每个场景必须映射到已存在的内置工具/技能；验收要求真实产出文件 |
| 依赖外部数据源（行情/ASR/电商） | 模板不可用或误导 | 明确"用户提供数据/连接器"；缺数据时输出缺口清单，不编造 |
| 模板同质化 | 10 个应用像 10 套 prompt | 每个应用有独立 tabs/技能/交付物；评分与验收区分 |
| 打包产物不稳定 | 模板更新难追踪 | 模板版本 + `index.json` + sha256；预构建在 CI 完成 |
| 预构建包体积 | 安装包变大 | 模板无依赖，单包应远小于 UpUp；按需下载/随包二选一 |
| 安全边界被模板绕过 | 任意代码/密钥泄漏 | 默认无 `extensions/`；validate 扫描；安装二次确认；工具策略红线 |

**关键决策**

1. AppBuilder 只做 `pi.app` 应用包，不合并插件包体系。
2. 模板默认无代码，优先复用内置能力。
3. 打包核心迁入包内，脚本保留兼容壳。
4. P0 先做 1 个标杆模板，验证流水线后再并行铺 9 个。
5. 应用页模板库与 `ob_app_*` 放 P2，避免 P0 范围膨胀。

---

## §9 文件地图与命令

### 9.1 新增

```
packages/appbuilder/
  package.json
  README.md
  src/{index,cli,schema,template,create,validate,doctor,pack,build-templates}.ts
  src/templates/registry.ts
  src/templates/<10 个模板>/
  test/{create,validate,doctor,pack,templates.contract}.test.ts
```

### 9.2 修改

| 文件 | 改动 |
|---|---|
| `scripts/pack-app.mjs` | 改为调用 `packAppRepo` 的薄壳，保留环境变量 |
| `package.json` | 新增 `apps:pack`、`apps:build-templates`、`apps:validate-templates` |
| `.claude/skills/openbuddy-app-package/SKILL.md` | 增加 AppBuilder CLI 与模板说明 |
| `apps/web/src/features/apps/AppsPanel.tsx` | P2：模板库分区 |
| `packages/host/src/modules/apps.ts` | P2：`apps_templates_*` |
| `packages/protocol/src/command-registry.ts` | P2：注册新命令 |
| `packages/engine/src/builtin/index.ts` | P2：注册 `ob_app_*` 扩展 |
| `release/apps/templates/index.json` | 由构建生成，不手写 |

### 9.3 常用命令

```bash
openbuddy-app list
openbuddy-app create office-suite ./my-office-app
openbuddy-app validate ./my-office-app --strict
openbuddy-app doctor ./my-office-app
openbuddy-app pack ./my-office-app --out release/apps
openbuddy-app pack-repo /Users/louloulin/stock/upup --ref WORKTREE
pnpm apps:build-templates
```

---

## §10 参考资料

1. OpenAI, "Introducing the GPT Store" — https://openai.com/index/introducing-the-gpt-store/（检索 2026-12-08）。分类：DALL·E、写作、研究、编程、教育、生活方式。
2. OpenAI, "Introducing apps in ChatGPT" — https://openai.com/index/introducing-apps-in-chatgpt/（检索 2026-12-08）。首批合作方覆盖旅行住宿、设计创意、学习、音乐；Apps SDK 基于 MCP。
3. a16z, "Top 100 Gen AI Consumer Apps" — https://a16z.com/100-gen-ai-apps-4/（检索 2026-12-08）。通用助手、视频、编程、陪伴、图片、教育、生产力/写作；收入细分含语言学习、营养、听写、音乐。
4. Anthropic, "Skills" — https://claude.com/blog/skills（检索 2026-12-08）。Office 文档、前端设计、品牌规范、财务/会计、Notion/Box、skill-creator。
5. 本仓：`packages/services/src/apps/{manifest,standard,app-package,catalog,builtin,recommend}.ts`、`packages/engine/src/builtin/{office,browser-use,knowledge-use,render-ui,subagent,memory,plugin-creator}.ts`、`packages/services/src/plugins/{creator,templates}.ts`、`apps/web/src/features/{apps,home}/*`、`scripts/pack-app.mjs`。
