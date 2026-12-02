# 20261202-plugin-dev — 对标 lumos 的插件能力，补齐 OpenBuddy「插件开发者面板」

> **日期**：2026-12-02
> **参考实现**：`/Users/louloulin/pix/lumos`（插件页 / `PluginDeveloperPanel` / `NewPluginDialog` / `/api/plugins`）
> **目标工程**：OpenBuddy `main`
> **前序**：`20261130-buddy.md`（B1 统一插件体系、B2 Plugin Creator）
> **实施状态（2026-12-02）**：✅ P1–P6 全部完成并通过真机 IPC 验证（见 §5）。

---

## §0 结论先行

1. **OpenBuddy 的插件「管理」已对齐 lumos**：已安装/市场/我创建的、插件详情（组成部分 / 权限与信任 / 使用 / 版本 / 文件）、启停、信任、卸载、回滚、更新、分享、迁移、AI 对话创建、9 种模板、npm/git/zip/文件夹安装。宿主命令：`plugins_list` / `plugins_inspect` / `plugins_action` / `plugins_usage_get` / `plugins_export` / `marketplace_*`。
2. **真正的缺口是「开发者面板」**。lumos 提供：注册开发目录、脚手架新建（模板 / 名称 / 描述）、对任意插件目录做校验并展示 errors / warnings、打开目录。OpenBuddy 的 `PluginCreator.scaffold/validate` 目前**只作为 AI 工具**（`ob_plugin_scaffold` / `ob_plugin_validate`）存在，渲染端拿不到；`PluginStudio` 也只暴露了草稿 list/get/read/write/validate，没有 create。
3. **本计划只补这一块**，复用现有 `PluginCreator.scaffold` 与 `PluginStudio.validate`，新增一个 `plugin_draft_create` 命令与「开发」页签，做到与 lumos 的开发者面板等价（边界：OpenBuddy 用 `<appData>/plugins/drafts/` 作为开发工作区，替代 lumos 的 dev 目录注册）。

---

## §1 现状与差距（证据）

| 能力 | lumos | OpenBuddy 现状 |
|---|---|---|
| 插件列表/详情 | PluginList / PluginDetail | ✅ `PluginsTab` / `PluginDetail` |
| 启停/更新/卸载/回滚 | ✅ | ✅ `plugins_action` |
| 市场 / 来源 | ✅ | ✅ `marketplace_*` |
| AI 对话创建 | ✅ | ✅ `startCreateByChat` + `plugin-creator` 工具 |
| 模板 | 8 种 | ✅ 9 种（`PLUGIN_TEMPLATE_OPTIONS`） |
| **脚手架到磁盘** | `/api/plugins/scaffold` | ❌ 仅 AI 工具 `ob_plugin_scaffold` |
| **校验任意目录** | `/api/plugins/validate` | ⚠️ 仅 AI 工具 + `plugin_draft_validate`（限草稿） |
| **开发者面板 UI** | `PluginDeveloperPanel` | ❌ |
| 开发目录注册 | `/api/plugins/dev` | ❌（以 drafts 目录替代） |

**结论**：新增 `plugin_draft_create`（脚手架）+ 开发面板 UI（新建/列表/校验/打开）。

---

## §2 设计

- **协议**：`plugin-studio.ts` 增加 `plugin_draft_create` 命令与模板白名单（与 `packages/services/src/plugins/templates.ts` 的 `PLUGIN_TEMPLATES` 一致）；同步 `commands.ts` 的 `COMMANDS`。
- **服务**：`PluginStudio.create()` 委托 `PluginCreator.scaffold()`（只写 `<plugins>/drafts/<id>/`，沿用其路径与大小防护）。
- **宿主**：`discover` 模块新增 `plugin_draft_create`。
- **客户端**：`api/discover.ts` 增加 `pluginDraftCreate()`。
- **UI**：新增 `PluginDeveloperPanel`（新建表单 + 草稿列表 + 校验结果面板 + 打开目录），`PluginsTab` 增加第四个页签「开发」。
- **复用**：模板选择直接复用 `PLUGIN_TEMPLATE_OPTIONS`（id 与服务端模板一一对应）。

**边界与安全**：只写 drafts；沿用 `PluginCreator` 的 id 校验、`..`/绝对路径/符号链接拒绝与单文件大小上限；不新增任意路径写。

---

## §3 里程碑

| 里程碑 | 内容 | 验收 |
|---|---|---|
| P1 协议 | `plugin_draft_create` + 模板白名单 + payload 校验；`COMMANDS` 同步 | protocol 单测：合法/非法 name、非法 template |
| P2 服务 | `PluginStudio.create()` | 单测：生成 `skill` 草稿，文件齐全 |
| P3 宿主 | `discover` 处理 `plugin_draft_create` | host 单测：create → list 含新草稿 → validate ok |
| P4 客户端 | `pluginDraftCreate()` | 类型检查 |
| P5 UI | `PluginDeveloperPanel` + `PluginsTab` 的「开发」页签 | 组件单测：新建调用、列表、校验面板 |
| P6 验证 | 单测 + 双端 tsc + 构建；必要时真机 | 全绿 |

---

## §4 验证命令

```bash
pnpm exec vitest run packages/protocol/test/plugin-studio.test.ts \
  packages/host/src/modules/discover.test.ts \
  apps/web/src/features/experts/plugins/__tests__/PluginDeveloperPanel.test.tsx
pnpm exec tsc --noEmit -p tsconfig.json
pnpm exec tsc --noEmit -p apps/desktop/tsconfig.json
pnpm build && node apps/desktop/scripts/build-electron.mjs
```

---

## §5 实施与验证结果（2026-12-02）

### 5.1 落地文件

| 动作 | 文件 |
|---|---|
| 修改 | `packages/protocol/src/plugin-studio.ts` — 新增 `plugin_draft_create`、`PLUGIN_STUDIO_TEMPLATES`、payload 校验 |
| 修改 | `packages/protocol/src/commands.ts` — `COMMANDS` 增加 `plugin_draft_create` |
| 修改 | `packages/services/src/plugins/studio.ts` — `PluginStudio.create()` 委托 `PluginCreator.scaffold()` |
| 修改 | `packages/host/src/modules/discover.ts` — `plugin_draft_create` 宿主命令 |
| 修改 | `packages/client/src/api/discover.ts` — `pluginDraftCreate()` + 导出 `PluginStudioTemplate` |
| 新增 | `apps/web/src/features/experts/plugins/PluginDeveloperPanel.tsx` — 新建表单 / 草稿列表 / 校验结果面板 / 打开目录 |
| 修改 | `apps/web/src/features/experts/plugins/PluginsTab.tsx` — 第四个页签「开发」 |
| 修改 | `apps/web/src/features/experts/plugins/plugins.css` — 开发者面板样式 |
| 新增 | `packages/protocol/test/plugin-studio.test.ts`（3 项） |
| 修改 | `packages/host/src/modules/discover.test.ts` — 新增 create→list→validate→重复创建拒绝（1 项） |
| 新增 | `apps/web/src/features/experts/plugins/__tests__/PluginDeveloperPanel.test.tsx`（3 项） |

### 5.2 验证（真实执行）

| 验证 | 结果 |
|---|---|
| 新功能单测（协议/宿主/UI） | ✅ 3 文件 / **11 tests passed** |
| 插件相关回归（协议全量 + 插件服务 + 插件 UI） | ✅ 23 文件 / **130 tests passed** |
| Web / Electron `tsc` | ✅ 0 错误 |
| `pnpm build` + `build-electron.mjs` | ✅ 构建成功；`dist-electron/preload.cjs` 已含 `plugin_draft_create` |
| **真机 Electron IPC 全链路** | ✅ `plugin_draft_create` → 落盘 `<appData>/plugins/drafts/ui-check-notes`；`plugin_drafts_list` 含该草稿；`plugin_draft_validate` **ok=true，0 errors / 0 warnings**；**PLUGIN_DEV_IPC_PASS** |

### 5.3 使用方式

插件页（专家·技能·连接器 → 插件）新增「开发」页签：
- 填写插件名 / 选模板（9 种，与 AI 创建同源）/ 可选描述 → **创建草稿**（写入 `plugins/drafts/<id>/`）。
- 草稿列表可 **校验**（复用创建器的规则：清单、front matter、名字冲突、文件大小、引用路径、安全扫描）与 **打开位置**。
- 「用对话创建」继续走 AI 创建流程。

> 与 lumos 的差异：lumos 用「注册 dev 目录」管理开发插件；OpenBuddy 以 `plugins/drafts/` 作为开发工作区，语义等价且不新增任意路径写入口。生产构建/打包后即可在真机使用。
