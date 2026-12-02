# 20261202-dataflare-kb-plugin — 把 Dataflare 知识库接入为 OpenBuddy 内置插件

> **日期**：2026-12-02
> **参考**：`/Users/louloulin/pix/lumos`（知识库 = 内嵌 Dataflare 站点 `https://aiwork-next.000878.xyz/`）
> **前序**：`20261201-kb.md`（应用内「发现」内嵌知识库）、`20261202-plugin-dev.md`（插件开发者面板）
> **实施状态（2026-12-02）**：✅ D1–D3 完成，真机 IPC 安装验证通过（见 §4）。

---

## §0 结论先行

1. **页面级接入已具备**：应用内「发现」页内嵌 Dataflare（`20261201-kb.md`），并处理了跨站 Cookie / 框架头 / CSP。
2. **本轮补的是「插件级接入」**：把 Dataflare 知识库封装成一个 OpenBuddy **内置插件**（含知识库技能 + 斜杠命令），随官方内置市场分发，可在插件页安装/启停，让智能体知道并会引导使用该知识库。
3. **不做的事**：Dataflare 的知识检索走的是私有 `/rpc` oRPC 协议（`kb.search`），且需要企业账号登录；在没有官方 API 文档与凭据的情况下，暂不实现直连检索（避免发布不可验证的猜测式客户端）。技能中明确「不直连私有接口、不保存密码，以页面原文为准」。
4. **可验证**：插件通过现有管线「内置市场 → 预检 → 安装 → 列出技能/命令」全链路可测。

---

## §1 现状与边界

| 能力 | 现状 |
|---|---|
| 应用内打开 Dataflare 知识库 | ✅ 「发现」内嵌页（含登录态落盘、框架头处理） |
| 浏览器打开 | ✅ 内嵌页「在新窗口打开」 |
| 智能体知道有这个知识库 | ❌（本轮补） |
| 一键命令引导使用 | ❌（本轮补） |
| 直连 `/rpc` 检索 | ⛔ 私有协议 + 需企业凭据，暂不做 |

---

## §2 设计

- **内置市场扩展**：`Example` 支持自定义文件集（`files`），用于非模板内容。
- **新增内置插件** `dataflare-kb`：
  - `.openbuddy-plugin/plugin.json`：`skills: "skills"`、`commands: "commands"`。
  - `skills/dataflare-kb/SKILL.md`：何时使用、怎么用（发现页 / 新窗口 / 登录）、边界（不直连私有接口、不保存密码、以原文为准）。
  - `commands/dataflare-kb.md`：`/dataflare-kb` 快捷引导。
- 纯文本、无可执行部分，安装后默认可信。

---

## §3 里程碑与验证

| 里程碑 | 内容 | 验收 |
|---|---|---|
| D1 | 内置市场支持自定义文件 + 注册 `dataflare-kb` | 单测：文件齐全、author/version 正确 |
| D2 | 从内置市场安装 `dataflare-kb` | 单测：manifest 的 skill/command 名称正确 |
| D3 | 回归 + 构建 | 双端 tsc、`pnpm build`、插件相关测试全绿 |

```bash
pnpm exec vitest run packages/services/test/plugins-sources.test.ts \
  packages/services/test/plugins.test.ts packages/services/test/plugins-skills.test.ts
pnpm exec tsc --noEmit -p tsconfig.json
pnpm exec tsc --noEmit -p apps/desktop/tsconfig.json
pnpm build && node apps/desktop/scripts/build-electron.mjs
```

---

## §4 实施与验证结果（2026-12-02）

### 4.1 落地

| 动作 | 文件 |
|---|---|
| 修改 | `packages/services/src/plugins/builtin-marketplace.ts` — `Example.files` 支持自定义文件；注册 `dataflare-kb`（技能 + 命令） |
| 修改 | `packages/services/test/plugins-sources.test.ts` — 新增内置 Dataflare 插件安装测试 |

**插件内容**（纯文本、无可执行部分、默认可信）：
- `.openbuddy-plugin/plugin.json`：`skills: "skills"`、`commands: "commands"`、`author: OpenBuddy`、`version: 1.0.0`
- `skills/dataflare-kb/SKILL.md`：何时使用 / 怎么用（「发现」页或新窗口 + 登录 + 检索）/ 边界（不直连私有接口、不保存密码、以原文为准）
- `commands/dataflare-kb.md`：`/dataflare-kb` 快捷引导

### 4.2 验证（真实执行）

| 验证 | 结果 |
|---|---|
| 插件服务/来源/技能回归 | ✅ 3 文件 / **31 tests passed** |
| Web / Electron `tsc` | ✅ 0 错误 |
| `pnpm build` + `build-electron.mjs` | ✅ 构建成功 |
| **真机 Electron IPC**：从内置市场 `openbuddy-official` 安装 `plugins/dataflare-kb` | ✅ `enabled=true`、`trusted=true`、`skillNames=["dataflare-kb"]`、`commandNames=["dataflare-kb"]`、`findings=[]`；**DATAFLARE_KB_PLUGIN_PASS** |

### 4.3 使用方式

- 插件页 → 市场 → 官方内置市场 → **Dataflare 知识库** → 安装。
- 安装后可在对话里 `/dataflare-kb` 调用；智能体会引导到「发现」页或浏览器登录并检索。
- 页面级接入沿用「发现」内嵌页（登录态落盘、跨站 Cookie 与框架头已处理）。

> 后续若要「智能体直接检索 Dataflare 文档」，需 Dataflare 提供可用的 API 凭据与接口说明（其内部为 `/rpc` oRPC 私有协议 `kb.search`），再按其协议实现连接器；本轮不做猜测式直连。
